import ble from "@ohos:bluetooth.ble";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { CarEmitter } from "@normalized:N&&&entry/src/main/ets/ble/CarEmitter&";
import { BleDownlink, BleDownlinkImpl } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { DkAuth } from "@normalized:N&&&entry/src/main/ets/ble/DkAuth&";
import { LegacyAuth, LegacyAuthImpl, LEGACY_KEEPALIVE_MS } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import type { LegacyOutcome } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { PhyProbe } from "@normalized:N&&&entry/src/main/ets/ble/PhyProbe&";
import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
import { ProximityConfig } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityConfig&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { AuthQuiet } from "@normalized:N&&&entry/src/main/ets/ble/AuthQuiet&";
import { VehicleProfile } from "@normalized:N&&&entry/src/main/ets/ble/VehicleProfile&";
/**
 * GATT 探针（忠实移植安卓 GattProbe）。
 *
 * 不"听车喊话"（扫广播），改成"跟车保持一通电话"（GATT 连接），
 * 用量到的信号强度当"离得多远"用。
 *
 * - 主动 connect + 每 500ms 读一次 RSSI（判定数据源）
 * - 心跳：每 6s 读一次 Device Name（ATT 读），让链路始终有包，破车机 24s 空闲断链
 * - 断连即 300ms 快重连
 * - 只读不写任何 BYD 私有特征：探针只量信号，绝不发认证/控车帧
 *
 * 对外读数（供 ProximityEngine 直接读）：isConnected / getLastConnRssi() / getLastAliveAt()。
 *
 * ⚠ API 26 要点（已按本机 SDK @ohos.bluetooth.ble.d.ts 核对，旧文档写法全部不成立）：
 *   - 没有模块级 ble.connect / getRssi / getDeviceService / readCharacteristicValue；
 *     必须先 ble.createGattClientDevice(mac) 拿到 GattClientDevice 对象再调方法。
 *   - RSSI 是 device.getRssiValue()（不是 getRssi）。
 *   - connect() 无参数；连接状态走 device.on('connectionStateChange')，
 *     状态字段是 .state（0 断开 / 1 连接中 / 2 已连接 / 3 断开中）。
 *   - 设备名心跳直接用 device.getDeviceName()，无需手工拼特征。
 */
const STATE_DISCONNECTED = 0;
const STATE_CONNECTED = 2;
export class GattProbe {
    // ★ 2026-11-07（用户：「把信号采样间隔做成面板项」）：原来这里是 readonly 500，
    //   现在真源搬到 ProximityConfig.RSSI_POLL_MS（蓝牙页「波形采样调整 → 信号采样间隔」
    //   可改，200~3000ms）。本类只读，不再持有自己的常量副本 —— 两个副本必然打架。
    private static readonly ALIVE_POLL_MS = 6000;
    /** 主循环节拍：只负责「看」（判在途超时、看退避到点没有），不是建链节拍。 */
    private static readonly RECONNECT_MS = 600;
    /**
     * ★ 2026-11-09（用户：「断连后的重连节奏换成安卓那种前密后疏的阶梯」）：
     * **真断连后的重建阶梯**（ms），对齐安卓 3.21.82 纯直连模式的盲连阶梯
     * 3/3/5/5/5/8/8/10/15/30/60/120。
     *
     * 为什么要换：旧口径是「断连第一拍立刻、失败后 1.5/3/6/12/30s 封顶」——
     *   头 60 秒只发得出 5 次（含 5s 在途），人从 20 米走到车门这 15 秒里只碰运气；
     *   而 30s 封顶又让「走远再回来」时很快恢复，等于两头都不讨好。
     * 新口径：头 60 秒 7 次（0/8/16/26/36/46/59s，含每次 5s 在途），越往后越稀（120s 封顶），
     *   走近的命中率上去、远离时的射频消耗下来 —— 与安卓实测口径一致。
     *
     * ⚠ 只用于「先连上过、再断开」这条线（见 dropStreak）：从没连上属于「车不在/被拒」，
     *   继续走 failStreak 的 1.5/3/6/12/30 表，那条线还要负责「连续 8 次 ⇒ 远场待机」。
     */
    private static readonly RECONNECT_LADDER_MS: number[] = [3000, 3000, 5000, 5000, 5000, 8000, 8000, 10000, 15000, 30000, 60000, 120000];
    /**
     * 阶梯的前台封顶：人正盯着「连接中」时，别让他等两分钟。
     * 后台才享受 120s 的省电尾巴（与建链放弃窗口 5s/30s 的前后台差异同一套口径）。
     */
    private static readonly RECONNECT_LADDER_FG_CAP_MS = 30000;
    /**
     * ★ 2026-11-09（用户：「读出去 8 秒没回调 = 链路已死」）：心跳读出无回调的判死窗口。
     * 安卓口径是「6s 一发 + 2s 余量」；本机心跳就是 6s 一拍，所以直接取 8s。
     * 超过 8s 连回调都没有 = ATT 队列卡死，链路只是在 HCI 层「挂着」，控车必然无回执。
     */
    private static readonly BEAT_TIMEOUT_MS = 8000;
    /**
     * ★ 2026-11-09（用户：「假 LIVE 判据」）：连接还在、但这么久没有一次 ATT 应答 ⇒ 假活。
     * 安卓 LIVE_STALE 同值 90s。典型形态：RSSI 每 500ms 都有读数（HCI 层），
     * 但读设备名/写帧永远没回信 —— 判定引擎会以为「人还在」，失联锁车永远数不满。
     */
    private static readonly LIVE_STALE_MS = 90 * 1000;
    /** ★ 2026-11-09：亮屏清退避的最小间隔（防亮屏抖动/连拍把建链弹成风暴）。 */
    private static readonly SCREEN_BUMP_MIN_MS = 5000;
    /**
     * ★★★ 2026-11-17：前台建链放弃窗口 5s → **12s**。
     *
     * 现场（09:19 用户车旁录屏）：车在 -37 dBm 强广播（几乎贴着车），
     * 全场 5546 次「发起连接」**0 次成功**，且全日志只出现过
     * `state=3` / `state=0` 两种回调，**一次 state=1/2 都没有** ——
     * 而这两类回调统统是「丢弃 gen=N 的过期连接事件」（1137 次）。
     * 含义：控制器的结果回调总是在我们 5s 放弃、gen++ 之后才回来，
     * 也就是说**这一代连接是被我们自己掐的**（放弃时 closeClient → disconnect
     * 会直接取消在途建链），而不是车机拒绝。
     * 安卓同一件事的口径是 `CONNECT_HANG_MS=12s`（BleDirectSession 注释：
     * 「1~2 秒 status=0，被拒 1~3 秒 133，5 秒已给了近两倍余量」），
     * 本端对齐成 12s，给车机（尤其刚唤醒/深睡边缘）留出足够的建链时间。
     */
    // ★ 2026-11-17（用户：「建链侧 7、8、11 与 1116 对齐」）：放弃窗口从 12s 回 **5s**。
    //   1116 是 5s（`baseline-v30357/ble/GattProbe.ts:79`），5s 一轮意味着每轮都会
    //   `closeClient + gen++ + createGattClientDevice` —— 蓝牙栈每 5s 就收到一次本进程的
    //   register/deregister，系统侧「蓝牙活动」连续，长时任务的蓝牙豁免不会断档（卡片才保得住）。
    //   12s 长窗反而把这段空窗拉长，是今天 20 次「被系统暂停」的助攻项之一。
    private static readonly CONNECT_GIVEUP_MS = 5000;
    /**
     * ★ 1.90（真机实证 2026-10-30 10:15-10:26）：后台/暂停态建链放弃窗口。
     *
     * 病灶：长时任务 suspended / 进程被冻结时（主循环静默 17~32s），connect()
     * 发起后冻结，解冻第一拍墙钟一算「超过 5s」→ 放弃 + closeClient ——
     * **把系统层面正在建立的链亲手杀掉**，再重发起 → 再冻结 → 死循环。
     * 用户走到车边也永远连不上，通知栏一直挂「蓝牙钥匙已暂停」。
     * 证据：10:15-10:18 任务 active 时 gen=26-32 连续「5s 放弃」6 轮后第 7 轮
     * 建链成功 + DK 认证通过 —— 链路本身没问题，是放弃判定太激进
     * （车机休眠边缘建链本来就慢，10-20s 常见）。
     *
     * 取值：后台 30s（覆盖冻结解冻 + 车机慢连）；前台仍 5s（人站车边，失败要快速
     * 反馈给 UI，且前台不冻结、5s 判定是准的）。
     */
    private static readonly CONNECT_GIVEUP_BG_MS = 30 * 1000;
    private static readonly ALIVE_RETRY_MS = 1500;
    private static readonly ALIVE_RETRY_MAX = 2;
    /**
     * ★★★ 2026-11-13（对齐安卓 3.20.84）：服务发现失败后的重试间隔与次数。
     *
     * 安卓实证（BleDirectSession.kt `DISCO_FAIL_REBUILD_AFTER = 2`）：服务发现失败
     * **不是"车不在"**（STATE_CONNECTED 都进了），而是这条连接的 ATT 通道本身废了
     * （服务缓存过期 / clientIf 状态脏）。交给"回连自愈"只会无限循环：
     * 连上 → 发现失败 → 断开 → 300ms → 又连上 → 又失败……
     * 本次真机日志正是这个形状：20 次「✓ 已连接」/ 0 次「服务表：3 个」。
     * 所以：失败先重试（一次 getServices 往返 100~300ms，给 800ms 很宽松），
     * 连续 2 次重试都失败 → 判本代链路废，直接重建客户端。
     */
    private static readonly DISCO_RETRY_GAP_MS = 800;
    private static readonly DISCO_RETRY_MAX = 2;
    /**
     * ★ 2026-11-13（P0-4「连接后协商 MTU」，用户：「后台息屏状态下蓝牙解锁速度慢」）：
     *
     * 默认 MTU 23 ⇒ 一次写只能带 20 字节。DK 认证帧/车控帧是整帧一次 writeCharacteristicValue
     * 交下去的（见 DkAuth.writeCtrl），超过 20 字节就由协议栈自己切片，
     * **每个分片占一个连接间隔**（后台连接间隔通常 30~50ms），一次认证要多花几十到几百毫秒。
     *
     * 247 是 BLE 4.2+ 的通用上限档（ATT_MTU 247 = 244 字节负载），车机侧支持就直接生效，
     * 不支持会由控制器回落到双方较小值 —— 失败只记一条日志，不影响建链与控车。
     * 为什么不是 517：部分车机/手机组合对 >247 的协商会直接断开，收益与风险不成比例。
     */
    private static readonly MTU_TARGET = 247;
    /**
     * ★ 2026-11-13 修复②：补做 MTU 协商要求的「ATT 空闲时长」。
     * 5s 比一条车控帧的最长占用（写 + 等回执 3s）还长一截，又与 6s 心跳节拍错开，
     * 保证协商落在真正没人用链路的空档里（见 maybeRaiseMtu）。
     */
    private static readonly MTU_IDLE_MS = 5000;
    /** ★ 2026-11-13 修复②：MTU 交换静默窗（HCI 超时 10s + 2s 余量）。见 mtuQuietUntil。 */
    private static readonly MTU_QUIET_MS = 12000;
    private static readonly INVALID_RSSI = 100;
    /**
     * ★★ 1.97 远场待机（真机实证 2026-10-30 11:20-12:01）。
     *
     * 病灶：手机离车极远（RSSI -103~-105，不可通信）时，旧逻辑仍按「车就在旁边」
     *   死磕：每次扫到一帧极弱广播（noteCarNearby）就把退避清零 → 1.5s 后又发 connect
     *   → 5s 放弃 + closeClient → 再扫到一帧 → 再清零 …… 41 分钟 956 条失败日志。
     *   系统长时任务检测（TASK_DETECTION）因此每轮判「声明了蓝牙交互却没真正用」
     *   （isTransfer:0 reason:disconnect）→ SuspendContinuousTask → 通知卡片被摘除
     *   → 回前台再恢复，卡片反复消失（用户看到的就是「卡片频繁被杀」）。
     *
     * 修法：连续 FAR_HOLD_MS 低于 FAR_RSSI 判为「人车不在可通信距离」→ 进入远场待机：
     *   · 建链退避拉到 60s（不再 1.5s 一次）
     *   · 极弱广播**不再清零退避**（必须 ≥ NEAR_RESET_RSSI 才算「走近了」）
     *   · 扫描判死阈值放宽（BleScanner.setStallMs，见 BleDaemon.ensureScanAlive）
     *   · 建链放弃窗口按后台口径 30s（减少 closeClient 抖动）
     * 回升到 NEAR_RSSI 立刻退出远场、清零退避，走近解锁响应不受影响。
     *
     * ★ 3.06.23：FAR_RSSI -95 → **-105**（同 `ProximityConfig.RSSI_VALID_MIN` 的实测理由：
     *   本机连接态读数整体偏低 10dB 以上）。旧值下 -96 的假读数会让"远场待机"动不动就进
     *   —— 本次日志 00:04 之后建链 86 次全败，正是退避被反复拉满的时段。
     */
    private static readonly FAR_RSSI = -105;
    private static readonly FAR_HOLD_MS = 3 * 60 * 1000;
    private static readonly NEAR_RSSI = -85;
    /** 广播/读数达到此强度才允许「清零退避、立即重连」（≈10m 内）。 */
    private static readonly NEAR_RESET_RSSI = -90;
    /**
     * ★★★ 2026-11-22（诊断包实证：145 次发起 / 4 次连上，广播 RSSI -89~-95）：
     * **弱广播也要当场试连一次**，别再干等退避。
     * 旧口径：`< -90dBm` 只当远场样本、直接 return（"弱广播不能清零退避"是对的，
     * 但连"试一次"都不做就变成了"车明明在广播，我们却在睡 60s 退避"）。
     * 新口径：`-100 ~ -90` 之间 → 当场 `openClient` 一次（**不清退避、不动远场**），
     * 失败就等下一帧；两次之间至少隔 `WEAK_KICK_GAP_MS`，避免打成连接风暴。
     */
    private static readonly WEAK_KICK_FLOOR = -100;
    private static readonly WEAK_KICK_GAP_MS = 5 * 1000;
    /**
     * ★★★ 3.06.25（走近提速 · 第 1 条「盲连」）：
     *
     * 车机广播是**稀疏**的（钥匙域常态 1~5s 一帧，深睡后更长），而 BLE 建链的物理前提就是
     * "控制器的 initiating 窗口里正好抓到一帧可连接广播"。所以"少等广播"的唯一现实做法是：
     *   **把一次 connect 的在途窗口拉长到覆盖一个以上的广播周期**，而不是 1~2s 就放弃、
     *   再重开一代（每次重开都重新排相位，等于把刚对准的窗口扔掉 —— 诊断包里
     *   "95 次发起 / 20 次连上 / 86 次建链失败"就是这个形态）。
     *
     * 近场窗（扫到 ≥ -90dBm 的广播、或亮屏/磁力/信标等哨兵命中）内的在途宽限从 5s 提到 9s，
     * 且**当场**发起（不等 600ms 主循环）。代价是"车不在时白占一条在途链路"，
     * 所以这个宽限只在 15s 的近场窗内生效，窗口一过立刻回到 5s / 后台 30s 的旧口径。
     */
    private static readonly NEAR_CONNECT_HOLD_MS = 9 * 1000;
    /** 近场窗有效期：哨兵/强广播命中后这么久内算"人在车边"。 */
    private static readonly NEAR_WINDOW_MS = 15 * 1000;
    /** 近场即时建链的最小间隔（防同一秒内多帧广播把 connect 打成风暴）。 */
    private static readonly NEAR_IMMEDIATE_GAP_MS = 1200;
    private static readonly FAR_BACKOFF_MS = 60 * 1000;
    /** 连续多久没连上就判远场（不依赖失败计数/广播帧，冻结态也可靠）。 */
    private static readonly FAR_NO_LINK_MS = 5 * 60 * 1000;
    /**
     * ★ 1.100：因信号回升退出远场后的「时间判据冷却期」。
     * 期内不被「连续 5 分钟未连上」重入远场（信号弱/连续失败两个入口仍然有效）。
     */
    private static readonly FAR_EXIT_COOLDOWN_MS = 5 * 60 * 1000;
    /** ★ 1.100：解冻/亮屏窗口清退避的最小间隔（防冻结抖动弹成建链风暴）。 */
    private static readonly WAKE_BUMP_MIN_MS = 2 * 60 * 1000;
    /**
     * ★★ 2.01 蓝牙保活节拍（2026-11-09 由「喂狗节拍」更名，行为不变）。
     *
     * 命名约定：对外（设置页、日志、提示）一律「蓝牙保活模式 / 保活节拍」；
     *   内部标识仍是 dogMode / dogFeedMs / DOG_*，改标识会让已装机的配置与历史日志
     *   对不上，收益为零 —— 只改称呼。
     *
     * 病灶（2026-10-30 12:33:25 / 12:34:11 hilog 实证）：
     *   系统 resource_schedule_service 的 TASK_DETECTION 每 ~60s 抽查一次
     *   「声明了 backgroundMode:5（蓝牙交互）的应用，这一分钟到底有没有在用蓝牙」，
     *   判据是**这个窗口内有没有属于本应用 uid 的 BLE 事件**（每次 connect 尝试会留下
     *   deregister→bt data transfer→register 三条账）。窗口内一条都没有 →
     *   `CheckNewTask fail` → `HandleDetectFailed: timer timeout, cancel continous task`
     *   → 长时任务通知卡片被摘除（用户看到的就是"卡片反复被杀"）。
     *
     *   而 1.74 的失败退避（上限 30s）+ 1.91 的后台建链超时 30s + 1.97 的远场 60s 退避
     *   三步叠加后，远离场景的实际尝试间隔变成 36~164s（日志实测），屡屡整窗空白。
     *   对照 1.60（群友稳定版）：无退避表，5s 一轮硬重试 ≈ 12 次/分钟 → 窗口永远有账，
     *   卡片从不被摘 —— 代价是日均 1.5 万次建链的射频消耗。
     *
     * 做法：后台 + 未连接 + 确实不在车边时，强制「每 1 个保活节拍（设置页可调，默认 30s）
     *   至少发起一次 connect」，且这次尝试只给 DOG_GIVEUP_MS 就放弃（不占满 60s 窗口，
     *   也不动失败档位上限），让每次系统抽查都能看到本应用的蓝牙事件。
     *   · 人车可能在一起时不进保活（lastNearAt 有近场证据 / 刚断开 2 分钟内 —— 保护车机休眠慢连）
     *   · 前台不进保活（检测只在后台做，前台纯浪费）
     *   · 连上即退出保活（真连接本身就是最硬的"在用蓝牙"证据）
     */
    /** ★ 2.02：保活节拍间隔改由设置页决定（Preferences.dogFeedSec，默认 30s，可调 15~120s）。
     *  这里只留一个兜底值，防止 preferences 未初始化时算出 0 导致 250ms 一轮轰炸。 */
    private static readonly DOG_FEED_DEFAULT_SEC = 30;
    /**
     * ★ 2026-11-13（P0-3「后台建链窗口 10s → 22s」，用户：「后台息屏状态下蓝牙解锁速度慢」）：
     *
     * 旧值 10s 的由来是「保活节拍只图给系统看到一次蓝牙事件」，不指望真连上。
     * 但真机日志（2026-11-13 11:15~12:33）显示：后台息屏走近时，车机从休眠边缘醒过来
     * 建链常见 10~20s，10s 放弃 = **每一代都在链快建立时被自己掐掉**，
     * 十几代 gen 全是「建链超时 → 5000ms 后再试」，用户感知就是"走到车边还要等十几秒"。
     *
     * 现在 22s：覆盖车机慢连的现实分布，同时给下一拍留 8s 间隔（默认节拍 30s）。
     * 实际取值还会被 `dogFeedMs()` 兜住（见 giveupMs），用户把节拍调到 15s 时按 15s 走，
     * 不会出现"放弃窗口比节拍还长 → 永远发不出下一次"的死锁。
     */
    private static readonly DOG_GIVEUP_MS = 22 * 1000;
    /** 距最后一次连上超过这么久，才认为"确实连不上"、可以进保活节拍。
     *  ★ 2.01 实测（13:05:57）：原来 2 分钟 → 切后台后头 2 分钟是裸奔，
     *    系统第一次抽查（60s 一拍）就落空。缩到 60s，把裸奔压到一个窗口内。 */
    private static readonly DOG_ARM_MS = 60 * 1000;
    /** 近场证据（≥ -90dBm 的读数/广播）在这么久内出现过，就不进保活节拍。 */
    private static readonly DOG_NEAR_QUIET_MS = 60 * 1000;
    /** ★ v53 夜间省电：夜间窗内断连后重试间隔（白天仍 600ms 节拍，行为不变）。 */
    private static readonly NIGHT_RETRY_MS = 60000;
    /** ★ v53 夜间省电：连接态 RSSI 轮询放宽间隔（白天走 ProximityConfig.RSSI_POLL_MS）。 */
    private static readonly RSSI_POLL_NIGHT_MS = 3000;
    // ★ 3.16.28「常连模式」的 `RSSI_POLL_ALWAYS_MS`（1.5s 放宽档）已随该设置一起删除
    //   （2026-11-15，用户：「常连 / 趋势的键与读代码一并删」）—— 白天采样固定走面板值。
    /**
     * ★ 1.74 耗电治理：建链失败退避表（ms）。
     *
     * 旧实现是「每 600ms 无条件发起一次 connect，5s 不成放弃，再立刻来一轮」——
     * 实测日均约 1.5 万次建链（车不在身边时全是白耗射频），车机侧也被反复打扰。
     * 现在按连续失败次数退避：600ms 的节拍只负责"看"，真正发 connect 由 nextAttemptAt 控制。
     *
     * ⚠ 刻意保留「真断连后第一拍立即重试」：人往车边走时链路刚断，快恢复比省电重要。
     * 车机广播一出现（noteCarNearby）也会把退避清零，不让人在车边干等。
     */
    private static backoffMs(streak: number): number {
        // ★ 2026-11-17（对齐安卓 `BleDirectSession.RECONNECT_FAST_MS = 1200`）：
        //   首档 1500 → 1200。安卓的实证：主动连接一次往返（发请求 → 车机在下一个 advertising event
        //   应答）实测 1~2 秒；比它更短的节拍 = 上一次还没出结果就又拆一次，正是"自己把自己踢死"的节拍。
        if (streak <= 1)
            return 1200;
        if (streak === 2)
            return 3000;
        if (streak === 3)
            return 6000;
        if (streak === 4)
            return 12000;
        return 30000;
    }
    /**
     * ★ 2026-11-09：真断连阶梯第 `streak` 步的等待（streak = dropStreak，1 = 立即）。
     * 前台封顶 30s：见 RECONNECT_LADDER_FG_CAP_MS。
     */
    private ladderWait(streak: number): number {
        if (streak <= 1)
            return 0;
        const i: number = streak - 2;
        const idx: number = i < GattProbe.RECONNECT_LADDER_MS.length
            ? i : GattProbe.RECONNECT_LADDER_MS.length - 1;
        let ms: number = GattProbe.RECONNECT_LADDER_MS[idx];
        if (AppState.appForeground && ms > GattProbe.RECONNECT_LADDER_FG_CAP_MS) {
            ms = GattProbe.RECONNECT_LADDER_FG_CAP_MS;
        }
        return ms;
    }
    private enabled = false;
    private connected = false;
    private mac = '';
    /** ★ v53 夜间窗内上一次发起建链的时刻（60s 节流；出夜间窗清零）。 */
    private lastNightAttemptAt = 0;
    /**
     * ★ 连接代次（generation）—— 本轮修复"重连风暴"的唯一关键。
     *
     * 现象：日志里 509 次「发起连接」只成功 79 次，且断开总是紧跟一次
     *   「发起连接」之后立刻又报「断开」。
     *
     * 根因：openClient() 第一步就是 closeClient()，而 closeClient() 里的
     *   disconnect() 是**异步**的，它触发的 `BLEConnectionStateChange(0)`
     *   回调会在**下一次 connect() 已经发出之后**才到达。onConnectionStateChange
     *   不认识这是"上一代连接的死信"，于是把刚建立的新连接又判成断开、
     *   再次排重连 —— 形成自激循环，车机侧看到的是每几百毫秒一次的
     *   建链/断链风暴，自然几乎连不上。
     *
     * 修法：每次建链自增 `gen`，回调闭包捕获自己那一代的gen；
     *   收到事件时若 gen !== 当前 gen，说明是上一代设备的死信，直接丢弃。
     */
    private gen = 0;
    /**
     * ★★★ 2026-11-17：「重挂登记」计数 —— 对齐安卓 3.20.80 的定案
     *   「兜底间隔只 connect()，绝不 close()」（`BleDirectSession.kt:387-395`）。
     *
     *   本端旧行为：每次超时（`openClient` 开头 `closeClient()`）→ disconnect + off + close
     *   + 新建客户端 + 重新 connect。安卓明写这条路是错的：`close()` 会把系统里的
     *   **连接登记一起删掉**，于是"刚发出去、正在建立"的那条链被自己撤掉，
     *   之后新客户端又从零排队 —— 现场表现就是 09:19 车在 -37 dBm 强广播、
     *   5546 次「发起连接」**0 次连上**，而回调里只有迟到的 state=0/3。
     *
     *   现在：前 2 次超时只对同一个客户端再 `connect()` 一次（gen 不变，
     *   迟到的回调仍然有效，不会再被死信闸门丢掉）；第 3 次才真正重建。
     */
    private rehangCount = 0;
    /** ★ 2026-11-17：最近一次「收到连接回调」的代次与时刻（诊断用，0=还没收到过）。 */
    private static lastCbGen = 0;
    private static lastCbAt = 0;
    /** ★ v35：蓝牙关闭（disabled）日志的去重时间戳——10s 内不重复报。 */
    private lastDisabledLogAt = 0;
    /** 上一次发起建链的时刻，0=当前无在途建链。用于给慢连接留出时间，避免重复 connect。 */
    private connectAt = 0;
    /** ★ 3.06.25：近场窗截止时刻（0 / 过期 = 不在窗内）。窗内建链在途宽限提到 9s。 */
    private nearUntil = 0;
    /** ★ 3.06.25：上一次"即时建链"的时刻（1.2s 节流，防同秒多帧广播打成风暴）。 */
    private lastImmediateAt = 0;
    private lastAliveAt = 0;
    private lastConnRssi = GattProbe.INVALID_RSSI;
    /**
     * ★ 2026-11-15（用户「按 1→3 落地」）：`lastConnRssi` 的**采样时刻**。
     *   判定引擎主循环 250ms 一拍、RSSI 采样 500ms 一次 —— 引擎必须靠这个时间戳判断
     *   "这一拍有没有新样本"，否则同一个读数被喂两遍、等效 α 翻倍、波形步长翻倍。
     *   0 = 还没有过有效读数。
     */
    private lastConnRssiAt = 0;
    /**
     * ★★★ 2026-11-22（诊断包实证：`getRssiValue 异常 2900099` 一小时 18 次）：
     * 最近一次**读取失败**的时刻。失败时旧实现只打日志、`lastConnRssi` 保留上一次的真实值，
     * 于是 BleDaemon 的 `gattRssiOk` 一直为真 ⇒ **广播帧兜底永远不触发**，判定继续吃陈旧读数。
     * 现在失败要留痕，由 BleDaemon 在失败窗口内改用扫描帧 RSSI。
     */
    private lastReadFailAt = 0;
    /** ★ 2026-11-22：上一次"弱广播当场试连"的时刻（弱信号下车就在旁边，别干等退避）。 */
    private lastWeakKickAt = 0;
    /** ★ v52 上一次"无会话重试认证"的时刻（60s 去抖，防止认证一直被车机无视时打爆）。 */
    private lastNoSessAuthAt = 0;
    /** ★ 1.74：连续建链失败次数（连上即清零）—— 退避档位。 */
    private failStreak = 0;
    /**
     * ★ 2026-11-09：真断连后的重建阶梯步数（0 = 不在阶梯里）。
     * 与 failStreak **分开记**：阶梯 47 秒就能攒够 8 次失败，若复用 failStreak，
     * 「连续 8 次失败 ⇒ 远场待机」这条省电判据会被瞬间打穿（原来要十几分钟）。
     * 清零时机：连上 / 走近（强广播 ≥ -90dBm）/ 亮屏催连 / 退出远场 / 解冻。
     */
    private dropStreak = 0;
    /** ★ 2026-11-09：心跳请求发出但还没回调的时刻（0 = 无在途）。8s 不回调即判链路已死。 */
    private beatPendingAt = 0;
    /** ★ 2026-11-09：最近一次 ATT 应答成功的时刻（假 LIVE 判据：90s 无一次应答 = 只有 RSSI 在动）。 */
    private lastAttOkAt = 0;
    /** ★ 2026-11-09：ATT 卡死标记 —— 真时 RSSI 不再给 lastAliveAt 续命（否则假活挡住失联锁车）。 */
    private attStuck = false;
    /** ★ 2026-11-09：本次连接建立的时刻（体检判死的前 15s 宽限用，见 checkLinkHealth）。 */
    private connAt = 0;
    /** ★ 2026-11-09：亮屏清退避的节流时刻。 */
    private lastScreenBumpAt = 0;
    /** ★ 1.74：早于此刻不发 connect（0 = 立即可发）。 */
    private nextAttemptAt = 0;
    /** ★ 1.97 远场待机：是否已判定「人车不在可通信距离」。 */
    private farField = false;
    /** ★ 1.97：本段「弱信号」的起始时刻（0 = 当前不是弱信号段）。 */
    private weakSince = 0;
    /** ★ 1.98：最后一次成功连上的时刻（0 = 从未）—— 「连续 5 分钟连不上」判远场用。 */
    private lastConnOkAt = 0;
    /**
     * ★ 1.100：最近一次「因信号回升而退出远场」的时刻。
     *
     * 真机 2026-10-30 12:42:31~32 实证的缺陷：信号回升到 -85 退出远场后，
     * **下一秒**又被「连续 5 分钟未建立连接」的时间判据踢了回去（那判据只看
     * lastConnOkAt，不因信号回升复位）→ 退避立刻被打回 60s，走近的信号红利当场作废。
     * 现在：退出后 FAR_EXIT_COOLDOWN_MS 内不再被时间判据重入；
     * 「信号持续 3 分钟弱」与「连续 8 次失败」两个入口保留，不会漏判真远离。
     */
    private farExitAt = 0;
    /** ★ 1.100：解冻/亮屏窗口清退避的节流时刻（每 2 分钟最多一次）。 */
    private lastWakeBumpAt = 0;
    /** ★ 2.01：上一次真正发起 connect 的时刻（保活节拍的基准，任何路径发起都在 openClient 里更新）。 */
    private lastAttemptAt = 0;
    /** ★ 2.01：最后一次「近场证据」时刻（读数/广播 ≥ -90dBm）—— 近场不进保活，保护慢连。 */
    private lastNearAt = 0;
    /** ★ 2.01：连续保活拍数（日志节流）+ 上一次是否处于保活节拍（模式切换时打一条）。 */
    private dogFeeds = 0;
    private dogModeOn = false;
    /** ★ 2.02：上一次打进日志的保活节拍（秒）—— 用户在设置页改节拍时补一条，避免"改了没生效"的错觉。 */
    private dogLoggedFeedSec = 0;
    /** ★ 1.74：RSSI 逐样本日志降噪 —— 上次落日志的时刻与值。 */
    private lastRssiLogAt = 0;
    private lastRssiLogged = GattProbe.INVALID_RSSI;
    private lastAliveLogged = true;
    /** ★ 2026-11-13（P0-4）：MTU 协商说明只打一条日志（每次连接都打会刷屏）。 */
    private mtuLogged = false;
    /**
     * ★★ 2026-11-13 修复②：**本代连接是否已经尝试过 MTU 协商**（按 gen 去重，一条连接只谈一次）。
     *   -1 = 本代没谈过。断链不清零也没关系（gen 会变），但清一下更省心（见 STATE_DISCONNECTED）。
     */
    private mtuTriedGen = -1;
    /**
     * ★★ 2026-11-13 修复②：MTU 交换**静默窗**截止时刻。
     *
     * 为什么需要：`setBLEMtuSize()` 一旦把 GATT 队列占住（实测 20:03~20:22 二十一次建链，
     * 服务发现稳定 10~11s 后返回空表 = 排在 MTU 后面的 ATT 请求全部等超时），
     * 那么同一窗口里发出去的心跳读会被 `checkLinkHealth()` 判成「8s 无回调 = ATT 卡死」
     * → 误杀刚建好的链路。所以协商期间主动停发心跳、也不做链路体检。
     * 12s = HCI 超时 10s + 2s 余量。
     */
    private mtuQuietUntil = 0;
    private device: ble.GattClientDevice | null = null;
    /** 上行特征（42590002）—— 发版本帧/KA 帧用它。 */
    private sendChar: ble.BLECharacteristic | null = null;
    /** 下行特征（42590003）—— 车机所有回信走这里。 */
    private recvChar: ble.BLECharacteristic | null = null;
    private rssiTimer: number | null = null;
    private aliveTimer: number | null = null;
    private reconnectTimer: number | null = null;
    private aliveRetry = 0;
    /** ★ 3.06.27：「只有真身、无活地址」的等待日志只打一次（主循环每拍都会 ensureStarted）。 */
    private identityWaitLogged = false;
    /** ★ 3.06.47：LIVE 期间车机换脸的日志节流（主循环 2s 一拍，不节流会淹日志）。 */
    private feignLogAt = 0;
    private serviceDiscovered = false;
    /** 服务表缓存：开抓取晚于建链时要靠它重新挑特征。 */
    private lastServices: Array<ble.GattService> = [];
    /** 下行监听是否已注册（防重复注册导致同帧被解析两次）。 */
    private rxSubscribed = false;
    /** ★ 2026-10-26（移植 B 方案）：本轮服务发现只自动重试订阅一次。 */
    private subRetried = false;
    /** ★ 2026-10-26：CCCD 是否已成功订阅（订阅重试判断用；断开/重连即复位）。 */
    private notifySubscribed = false;
    /** ★ 2026-10-26：订阅请求在途（防同一轮被 pickControlChars 与补订阅入口重复触发）。 */
    private notifyInFlight = false;
    /** 最近一次连接失败的原始错误（空串=无失败），供 UI 展示。 */
    private lastError: string = '';
    /**
     * ★ 2026-11-11：白名单外特征的通知"采样记录"节流（30s 一条）。
     *
     * 为什么要记：微动开关帧（0x25 / 帧头 `5B B5 D4`）是独立一套，车机把它放在
     * **哪条特征**上我方无任何实证。若它走的不是控车下行特征，旧代码会把它整条丢掉
     * 并只写一句"忽略非控车特征通知：xxxxxxxx"—— 用户到车边按把手，日志里什么都留不下。
     */
    private otherCharLogAt: number = 0;
    /** 幂等启动：被扫描回调高频调用也不重复初始化。 */
    ensureStarted(): void {
        if (this.enabled)
            return;
        this.start();
    }
    private start(): void {
        // ★ 3.06.27：把"链路是否 LIVE"注入给发射器台账 —— LIVE 时地址轮换只记账、不切主路，
        //   否则每换一次脸就重建连接，自己把认证会话打断（安卓 3.21.20 定案）。
        CarEmitter.setLiveCheck((): boolean => this.enabled && this.connected);
        // ★ 3.06.27（BLE5）：云端下发的 MAC 是「真身」，不是连接地址。
        //   拿真身去 createGattClientDevice 必然连不上（安卓 3.15.67「压根就不存在」同源）。
        //   ⇒ 这种状态下**不盲连**，等广播认出本车、CarEmitter 把活地址写进来再连。
        if (CarEmitter.isIdentityOnly()) {
            if (!this.identityWaitLogged) {
                this.identityWaitLogged = true;
                Logger.add('[GATT探针] 目标只有真身（' + CarEmitter.identityText()
                    + '），尚无活地址 → 等广播认出本车后再建连（不拿真身当地址盲连）');
            }
            return;
        }
        this.identityWaitLogged = false;
        const m = Preferences.bleTargetMac();
        if (m.length === 0) {
            Logger.add('[GATT探针] 等待认车机（MAC 未知）— 车机被扫到后会自动开始');
            return;
        }
        this.mac = BydBleConstants.toConnectId(m);
        this.enabled = true;
        this.aliveRetry = 0;
        this.lastConnRssi = GattProbe.INVALID_RSSI;
        this.lastAliveAt = 0;
        // ★ 1.98：记「最后一次连上的时刻」——5 分钟一直连不上也算远场（见 reconnectLoop）
        this.lastConnOkAt = Date.now();
        Logger.add('[GATT探针] ▶ 启动｜车机=' + m + '｜主动连接＋心跳喂连＋断开自动重连');
        this.openClient();
        this.reconnectTimer = setInterval(this.reconnectLoop, GattProbe.RECONNECT_MS) as unknown as number;
    }
    stop(): void {
        if (!this.enabled)
            return;
        this.enabled = false;
        this.stopPoll();
        this.stopAlive();
        if (this.reconnectTimer !== null) {
            clearInterval(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.closeClient();
        Logger.add('[GATT探针] ■ 已停止（连接已释放）');
    }
    /**
     * ★ 2026-10-23（对齐上游 3.16.77「谁要新建连接」补偿）：**强制重建连接**。
     *
     * 场景：控车复用长连接失败（写入失败/回执超时 = 链路假活，isConnected 撒谎）。
     * 车机只收一条连接，僵尸长连接上原地重发永远无回执 —— 必须新建连接：
     *   · 新连接会踢掉车机侧残留的旧连接（上游实证：踢掉时进程未必收到回调，
     *     所以这里同时把本地会话态作废，强制走完整重认证）；
     *   · openClient 首步 closeClient + gen++，旧连接的迟到死信全部作废；
     *   · 重建后的服务发现 → CCCD → 连接即认证 由既有自动链路接管，
     *     DkCarController 的 waitSession 会等到新会话再重发同一码。
     *
     * ⚠ 这是**补偿路径专用**：正常情况从不主动断开已认证的长连接（3.16.77 口径），
     *   只有复用失败的当下才允许重建。
     */
    forceRebuild(reason: string): void {
        if (!this.enabled)
            return;
        Logger.add('[GATT探针] ★ 复用失败 → 强制新建连接（' + reason + '；对齐上游 3.16.77）');
        // 旧会话建立在旧连接的 carRnd/appRnd 上，新连接必须重新握手 —— 立刻作废，
        // 防止 waitSession 拿着旧会话句柄在僵尸状态上"立即发送"。
        DkAuth.clearSession();
        // ★ 3.06.04（移植 3.03.57L）：老钥匙会话密钥由 KA 交换派生，绑定在**本次连接**上
        //   —— 断链/重建即失效，必须一并作废，否则 sendCtrl 会拿旧密钥去写新连接。
        LegacyAuth.clearSession();
        this.connectAt = 0;
        this.openClient();
    }
    isRunning(): boolean { return this.enabled; }
    isConnected(): boolean { return this.enabled && this.connected; }
    /**
     * ★ 2026-11-17：**是否有一轮建链正在途**（connectAt>0 且还没判超时）。
     *   UI「立即连接」据此决定能不能拆客户端 —— 拆了就等于亲手把在途建链撤掉
     *   （hilog：`BTA_GATTC_AppDeregister` + `CANCEL_OPEN`）。
     */
    hasInflightConnect(): boolean {
        if (!this.enabled || this.connected || this.connectAt <= 0)
            return false;
        return Date.now() - this.connectAt < GattProbe.CONNECT_GIVEUP_MS;
    }
    /**
     * ★★★ 2026-11-13：**链路是否"真的能用"**（不再只看 state==2）。
     *
     * 病灶：`isConnected()` 只看 `connected`（= 系统回调 STATE_CONNECTED），而 BLE 存在
     * 「链路层连上、ATT 层没有对端」的假连接（本次日志 20:18:29 一条：
     * 「✗ 已连接但 95s 没有一次 ATT 应答（假 LIVE：只有 RSSI 在动）」）。
     * 路由层若只看 isConnected()，就会判「蓝牙已连接，优先直控」，
     * 于是每次控车都要先空转 6s 等会话、再降级云端 —— 本次台账 4 次全是这个形状。
     *
     * 真链路必须同时满足：已连接 + 服务表拉到 + 上下行特征就位。
     * （CCCD 与认证由 DkAuth 负责，那两层再失败会走 DkReuseError 重建，不必这里再拦。）
     */
    isLinkUsable(): boolean {
        return this.enabled && this.connected && this.serviceDiscovered
            && this.sendChar !== null && this.recvChar !== null;
    }
    /**
     * ★ 2026-10-25：断连回调（BleDaemon：常连模式断链快恢复）。
     * 在 connectionStateChange 的 STATE_DISCONNECTED 分支末尾触发，**仅真断连**；
     * 手动断开（closeClient 路径）不走这里。
     * ★ 2026-10-27：不再用于断连锁车（该触发已删除）。
     */
    public onDisconnected: (() => void) | null = null;
    /**
     * ★ 2026-10-25：回连回调（BleDaemon：撤掉长时任务暂停提醒）。
     * 在 connectionStateChange 的 STATE_CONNECTED 分支触发。
     */
    public onConnected: (() => void) | null = null;
    /**
     * ★ 2026-11-17（用户：「扫描侧 3 与 1116 对齐」）：建链退场**已撤除**。
     *   1116 建链全程不动扫描；本轮曾用 14s 退场换交握窗口，代价是每轮 14s 零蓝牙活动，
     *   被系统「长时任务活动检查」判成不在用蓝牙（hilog `MaliciousContinuousTaskActivityCheck`）。
     *   注入口保留（`holdScanForConnect` / `releaseScanAfterConnect` 仍由 BleDaemon 注入），
     *   但这里不再主动调用；`releaseScan()` 仍在关闭/连上时调用，只为清掉可能残留的窗口。
     */
    public holdScanForConnect: ((ms: number) => void) | null = null;
    public releaseScanAfterConnect: ((why: string) => void) | null = null;
    private releaseScan(why: string): void {
        if (this.releaseScanAfterConnect === null)
            return;
        try {
            this.releaseScanAfterConnect(why);
        }
        catch (e) { /* 同上 */ }
    }
    getLastConnRssi(): number { return this.lastConnRssi; }
    /** ★ 2026-11-15：读数对应的采样时刻（引擎据此做到"同一样本只喂一次"）。 */
    getLastConnRssiAt(): number { return this.lastConnRssiAt; }
    /**
     * ★ 2026-11-22：最近 `ms` 内有没有发生过 `getRssiValue` 读取失败（2900099 等）。
     * BleDaemon 用它决定"这一拍要不要改用扫描帧 RSSI 兜底"。
     */
    readFailedWithin(ms: number): boolean {
        return this.lastReadFailAt > 0 && Date.now() - this.lastReadFailAt <= ms;
    }
    getLastAliveAt(): number { return this.lastAliveAt; }
    /**
     * ★ 3.06.90：最近一次**成功建链**的时刻（0 = 还没成功过）。
     * 路由层用它判断「60s 内刚连过」—— 自动·离开时若刚断链不久，
     * 车通常还在广播范围里，值得先等几秒蓝牙，而不是立刻落云端。
     */
    getLastConnOkAt(): number { return this.lastConnOkAt; }
    /**
     * 最近一次连接失败的**原始错误**（供 UI 如实展示）。
     *
     * ★ 为什么必须暴露到界面：
     *   `createGattClientDevice` / `connect()` 抛的是 BusinessError 401
     *   `Invalid parameter` 这类**没有业务含义**的原生错误 —— 日志里能看到，
     *   但界面只显示「连接失败」，用户完全无从判断是格式问题、设备休眠还是超出距离。
     *   本轮排查binding 失败就是卡在这里：日志已明写401 Invalid parameter，
     *   但界面没有任何线索，只能靠猜。
     *   空串 = 当前没有失败记录。
     */
    getLastError(): string { return this.lastError; }
    private openClient(): void {
        //★★ 建连前最后一道防线：无论落盘的是什么形态，一律转成SDK 要求的
        //   带冒号形式（"11:22:33:AA:BB:FF"）。
        //   这条不能省 —— 早期版本把去分隔符的值落了盘，
        //   createGattClientDevice 抛 `BusinessError 401: Invalid parameter`，
        //   每 2 秒一次、永不连上，而界面只显示"连接失败"，完全看不出是格式问题。
        const m: string = BydBleConstants.toConnectId(this.mac);
        if (m.length === 0)
            return;
        if (m !== this.mac) {
            Logger.add('[GATT探针] 建连键已补全为带冒号形式：' + this.mac + ' → ' + m);
            this.mac = m;
        }
        // ★★★ 2026-11-17（用户：「建链侧 7、8、11 与 1116 对齐」）：
        //   **恢复 1116 的「每轮先拆再建」**——1116 的 openClient 第一步就是
        //   `closeClient() + gen++ + createGattClientDevice`（见 `baseline-v30357/ble/GattProbe.ts:511-562`）。
        //   上一轮加的「前 2 次重挂只 connect、不 close」反而把每轮一次的
        //   register/deregister 对省掉了 —— 那两个事件正是系统判定「这个 App 还在用蓝牙」
        //   的凭据（hilog `HandleBluetoothEvent: register/deregister`、`is temporarily exempted`）。
        //   省掉它，长时任务的蓝牙豁免就会到期 → Doze 冻结 → 卡片被摘。
        //   ⇒ 这里退回 1116：不重挂，每轮重建。
        this.rehangCount = 0;
        this.closeClient();
        // ★ 自增代次：本 device 的所有回调都带上它自己的 gen。
        //   下一轮 closeClient 会再 +1，于是上一代设备的迟到事件全部作废。
        this.gen++;
        const myGen: number = this.gen;
        // ★ 2.01：所有发起路径（正常重连 / forceRebuild / 保活节拍）都从这里过，
        //   在这里记"上次真正发起时刻"，保活节拍才不会被别的路径打乱。
        this.lastAttemptAt = Date.now();
        try {
            const dev: ble.GattClientDevice = ble.createGattClientDevice(m);
            // ⚠ 事件名是 'BLEConnectionStateChange'（GattClientDevice），
            // 不是 'connectionStateChange' —— 后者属于 GattServer，写错会报 10505001 重载不匹配。
            dev.on('BLEConnectionStateChange', (s: ble.BLEConnectionChangeState) => {
                // ★ 2026-11-17：先记账再判代次 —— 放弃时分要能说清"这一代到底有没有回调"，
                //   否则"车机没反应"和"回调迟到被丢弃"永远分不开。
                GattProbe.lastCbGen = myGen;
                GattProbe.lastCbAt = Date.now();
                // 死信闸门：不是本代的连接事件一律不处理（见 gen 字段注释）
                if (myGen !== this.gen) {
                    Logger.add('[GATT探针] 丢弃 gen=' + myGen
                        + ' 的过期连接事件（当前 gen=' + this.gen + '）state=' + s.state);
                    return;
                }
                this.onConnectionStateChange(s);
            });
            // ★ 下行帧监听：车机的认证应答 / 执行结果都从这条事件冒出来。
            // ★★★ 2026-10-26（移植 B 方案）：**必须与「抓取」解耦、无条件注册**。
            //   旧实现只在 isCapturing() 时才挂监听 → 后台"无会话重试认证"不走抓取路径，
            //   等于聋着发 AppRnd：车机即使回了也收不到，8 次全超时后被误判成
            //   "keyNo 不对"（对照日志：47 次握手失败里 35 次是这种纯盲认证）。
            //   收包能力是认证的前提，不是调试功能。
            if (!this.rxSubscribed) {
                dev.on('BLECharacteristicChange', (ch: ble.BLECharacteristic) => {
                    this.onCharacteristicChange(ch);
                });
                this.rxSubscribed = true;
                // ★ 2026-11-04：debug 级 —— 每次重连都要重新注册（closeClient 会把标记打回 false），
                //   今日 1,603 次连接 = 1,603 行同样的"已注册"，纯噪音。
                Logger.debug('[GATT探针] 已注册下行帧监听');
            }
            this.device = dev;
            this.connectAt = Date.now();
            Logger.add('[GATT探针] 发起连接（gen=' + myGen + '）' + m);
            // ★★★ 2026-11-17：`connect()` 在当前 SDK 的 d.ts 里是 **void**（文档写 Promise），
            //   所以拿不到它的拒绝原因 —— 失败只剩"我们自己 5s 超时"这一种表述，
            //   这正是"5546 次发起连接、0 次成功却查不出原因"的根源之一。
            //   现在把能看见的都写进日志：中间态（1/3）与「未连上就收到 state=0」都留痕。
            this.powerConnect(dev);
        }
        catch (e) {
            const err: BusinessError = e as BusinessError;
            // ★ 原生错误码没有业务含义，必须带上上下文才有排查价值
            this.lastError = 'code=' + err.code + ' ' + err.message;
            // ★ v35：蓝牙总开关关闭（2900003 Bluetooth disabled）→ 10s 内不重复刷
            //   日志（20:33 实测每 5s 刷"发起连接+connect 异常"淹没整个日志）。
            const msg: string = this.lastError;
            if (msg.indexOf('Bluetooth disabled') >= 0) {
                if (Date.now() - this.lastDisabledLogAt > 10000) {
                    this.lastDisabledLogAt = Date.now();
                    Logger.add('[GATT探针] 蓝牙已关闭 → 暂停建链（10s 内不重复报；蓝牙恢复后自动续）');
                }
            }
            else {
                Logger.add('[GATT探针] connect 异常：' + this.lastError
                    + '｜建连键=' + m + '（长度 ' + m.length + '）');
            }
        }
    }
    /**
     * ★★★ 2026-11-17（用户：「建链侧 7、8、11 与 1116 对齐」）：**连上判据只认事件 `state=2`**。
     *
     *  1116 只有一条判据：`BLEConnectionStateChange` 收到 `state=2` 才 `linkUp()`
     *  （`baseline-v30357/ble/GattProbe.ts:1816` 一带）。
     *  上一轮把 `connect()` 的 Promise resolve 也当成「已连上」，结果是今天 18:18 诊断包：
     *  `✓ 已连接 = 10 次`、`state=2 = 0 次`，两边数字对不上 —— 说明有一批是**假连上**
     *  （17:23:32 报已连接，17:23:39 就 `✗ 断开`，`getRssiValue` 报 2900099）。
     *  假连上 → 假断开 → 再多一轮 deregister，既污染界面又喂给系统更多「传输结束」，
     *  所以这里退回 1116：Promise 只用来**留下拒绝原因**，不再冒充连上。
     */
    private powerConnect(dev: ble.GattClientDevice): void {
        // ★ 2026-11-17（用户：「扫描侧 3 与 1116 对齐」）：建链期间**不再让扫描退场**。
        //   1116 的 openClient 全程不动扫描（`baseline-v30357/ble/GattProbe.ts:511-562`），
        //   而我们上一轮加的 14s 退场正好制造了一段「零蓝牙活动」空窗 ——
        //  `MaliciousContinuousTaskActivityCheck` 最容易判在这里。
        const ret: unknown = dev.connect();
        const maybe: Promise<void> = ret as Promise<void>;
        try {
            if (maybe !== null && maybe !== undefined && typeof maybe.then === 'function') {
                maybe.then(() => {
                    // 只记录，不作为连上判据（连上仍然只等 state=2）
                    Logger.debug('[GATT探针] connect() resolve（仅记录，连上判据仍看 state=2）gen=' + this.gen);
                }).catch((e: BusinessError) => {
                    this.lastError = 'code=' + (e ? e.code : '?') + ' ' + (e ? e.message : '');
                    Logger.add('[GATT探针] connect 被拒（gen=' + this.gen + '）：' + this.lastError);
                });
            }
        }
        catch (e3) {
            /* 该 SDK 上 connect 不返回 Promise —— 纯事件口径 */
        }
    }
    private closeClient(): void {
        const d = this.device;
        this.device = null;
        this.rehangCount = 0;
        // ★ 2026-11-17：客户端被销毁 = 这一轮建链结束，扫描退场一并解除
        this.releaseScan('客户端重建');
        this.connected = false;
        this.lastConnRssi = GattProbe.INVALID_RSSI;
        this.serviceDiscovered = false;
        this.lastServices = [];
        this.connectAt = 0;
        // ★ 特征句柄随连接失效，必须清空 —— 否则重连后会拿着旧句柄去写，车机收不到。
        this.sendChar = null;
        this.recvChar = null;
        this.rxSubscribed = false;
        this.notifySubscribed = false;
        this.notifyInFlight = false;
        this.subRetried = false;
        if (d) {
            try {
                d.disconnect();
            }
            catch (e) {
                /* ignore */
            }
            try {
                d.off('BLEConnectionStateChange');
            }
            catch (e) {
                /* ignore */
            }
            try {
                d.close();
            }
            catch (e) {
                /* ignore */
            }
        }
    }
    /**
     * ★ 2.01：当前是否该走「蓝牙保活节拍」（后台 + 未连接 + 确实不在车边）。
     *
     * 三个必要条件，缺一不可：
     *   ① 后台（前台不做检测，保活是白耗电）；
     *   ② 没连上（连上本身就是"在用蓝牙"的最硬证据）；
     *   ③ 确实连不上车：（远场待机 或 距最后一次连上 > DOG_ARM_MS）
     *      且最近 DOG_NEAR_QUIET_MS 没有近场证据 —— 这一条专门保护
     *      「人站在车边、车机休眠慢连 10~20s」的场景不被 10s 短窗口反复杀掉
     *      （1.90 踩过这个坑：后台 5s 就放弃 → 人走到车边也永远连不上）。
     */
    /**
     * ★ 2026-11-17（用户：「保活节拍固化为 30S，不再可以设置，保留蓝牙保活模式开关即可」）：
     *   节拍从"用户可调 15~120s"改成**写死 30s**，设置页那行「保活节拍」整行删除。
     *   30s 是 22s 建链窗口（DOG_GIVEUP_MS）之上的最小安全间隔：拍与拍之间还留 8s，
     *   不会出现"这一代还没放弃、下一拍又压上来"的堆积。
     *   `Preferences.dogFeedSec()` 的旧键不删（历史值留着无害），但**不再参与计算** ——
     *   哪怕盘里存着 120，实际也按 30s 走。
     */
    private dogFeedMs(): number {
        return GattProbe.DOG_FEED_DEFAULT_SEC * 1000;
    }
    private isDogMode(now: number): boolean {
        if (!Preferences.dogModeEnabled())
            return false;
        if (this.connected || AppState.appForeground)
            return false;
        const noLinkLong: boolean = this.lastConnOkAt === 0
            || now - this.lastConnOkAt >= GattProbe.DOG_ARM_MS;
        const nearQuiet: boolean = this.lastNearAt === 0
            || now - this.lastNearAt >= GattProbe.DOG_NEAR_QUIET_MS;
        return (this.farField || noLinkLong) && nearQuiet;
    }
    /**
     * ★ 3.06.47：把建连地址换成 Preferences 里最新的目标地址。
     * **只在链路已断 / 未连时调用** —— LIVE 时换 this.mac 会打乱正在用的设备句柄。
     * 来由：LIVE 期间 CarEmitter 跟随换脸只更新了 Preferences，this.mac 仍是那张
     * 早已消失的旧 RPA；断链后若不换址，会拿旧地址白连 3 个失败周期才降级。
     */
    private adoptLatestTarget(why: string): void {
        const m: string = Preferences.bleTargetMac();
        if (m.length === 0)
            return;
        const norm: string = BydBleConstants.normalizeDeviceId(m);
        if (norm.length === 0 || norm === BydBleConstants.normalizeDeviceId(this.mac)) {
            return;
        }
        Logger.add('[GATT探针] ' + why + '改用最新目标地址：' + this.mac + ' → ' + m);
        this.mac = m;
    }
    private reconnectLoop = (): void => {
        if (!this.enabled)
            return;
        // 用户在设置页换了车机 MAC → 整个探针重建（调试/换车场景）
        // ★ 两侧都规范化再比：设置页手填可能带 ':' 分隔符或小写，
        //   裸字符串比会认为「没变」，于是探针不重建、界面显示新车机、
        //   实际还在连旧车 —— 幽灵状态的另一种来源。
        const cur = Preferences.bleTargetMac();
        const curNorm = BydBleConstants.normalizeDeviceId(cur);
        const curMac = BydBleConstants.normalizeDeviceId(this.mac);
        if (curNorm.length > 0 && curNorm !== curMac) {
            if (this.connected) {
                // ★ 3.06.47：LIVE 期间目标地址变了 = 车机**换脸**（CarEmitter 跟随更新的），
                //   不是用户改设置。此时**绝不能重建探针** —— stop()+start() 等于自己把
                //   认证会话打断（安卓 3.21.20 的定案：换脸只改地址、不动活链路）。
                //   新地址留给真断链后的重连用（见断开回调里的 adoptLatestTarget）。
                if (Date.now() - this.feignLogAt > 15000) {
                    this.feignLogAt = Date.now();
                    Logger.add('[GATT探针] 车机换脸（LIVE 中）' + this.mac + ' → ' + cur
                        + '：只记目标地址，不重建探针');
                }
                return;
            }
            Logger.add('[GATT探针] 车机已变更（' + this.mac + ' → ' + cur + '）→ 重建探针');
            this.stop();
            this.start();
            return;
        }
        if (!this.connected) {
            // ★ 1.98：连续 5 分钟一次都没连上 → 判远场。
            //   为什么还要这条：后台进程被系统冻结时，主循环一拍几十秒才跑一次、
            //   广播帧也稀疏，"连续 8 次失败"要攒十几分钟（12:09-12:15 实测只攒到 3 次）。
            //   时间判据不依赖 woken 频率，最可靠。
            //   ★ 1.100：刚因信号回升退出远场的 5 分钟内不再被本判据重入（见 farExitAt 注释）。
            const noLinkCooled: boolean = this.farExitAt === 0
                || Date.now() - this.farExitAt >= GattProbe.FAR_EXIT_COOLDOWN_MS;
            if (!this.farField && this.lastConnOkAt > 0 && noLinkCooled
                && Date.now() - this.lastConnOkAt >= GattProbe.FAR_NO_LINK_MS) {
                this.enterFarField('连续 ' + Math.round(GattProbe.FAR_NO_LINK_MS / 60000) + ' 分钟未建立连接');
            }
            // ★★★ P1（2026-10-27）：在途建链的「超时放弃」判定**必须**排在夜间节流之前。
            //   旧顺序是「先夜间节流 return、后判断 connectAt 是否超 5s」：只要命中夜间节流
            //   （23:00-06:30 且 App 在后台），节流分支直接 return，5s 放弃逻辑永远执行不到
            //   → connect() 一直挂在控制器上，直到 HCI 层 30s 连接超时；那条超时回调会被
            //   当成「车刚断线」（见下方 STATE_DISCONNECTED 的 wasConnected 判据）。
            //   注：10-26 23:57 本机事故时「夜间省电」是关的，但 reconnectLoop 在那 30s 里
            //   一次节拍都没有（日志可证），connect() 照样挂到了 30s 超时 —— 两种路径后果一致。
            //   把老化提到节流之前后，任何节流/停摆组合下都不会留下「在途 connect」残骸。
            // ★ 1.90：放弃窗口按前后台区分（后台 30s：覆盖进程冻结 + 车机休眠边缘慢连；
            //   前台 5s：不冻结、判定准，失败快速反馈）。另有 noteLoopGap 冻结感知兜底。
            // ★ 1.97：远场待机时也用 30s 口径 —— 远距离本来就连不上，5s 一 closeClient
            //   只会让系统持续看到 register/deregister 抖动（isTransfer:0 reason:disconnect）。
            // ★ 2.01：保活节拍判定（后台 + 未连接 + 确实不在车边），见 isDogMode。
            const dogMode: boolean = this.isDogMode(Date.now());
            if (dogMode !== this.dogModeOn) {
                this.dogModeOn = dogMode;
                if (dogMode) {
                    this.dogLoggedFeedSec = Math.round(this.dogFeedMs() / 1000);
                }
                Logger.add(dogMode
                    ? '[保活] 进入蓝牙保活节拍：每 ' + Math.round(this.dogFeedMs() / 1000)
                        + 's 一次轻量建链（' + Math.round(GattProbe.DOG_GIVEUP_MS / 1000)
                        + 's 即放弃），保证系统 TASK_DETECTION 每窗口都有蓝牙事件'
                    : '[保活] 退出蓝牙保活节拍（' + (this.connected ? '已连上'
                        : (Preferences.dogModeEnabled() ? '回前台/出现近场信号' : '设置里已关闭')) + '）');
            }
            else if (dogMode) {
                // ★ 2.02：设置页改了节拍 → 补一条日志，说明从下一拍起按新间隔走
                const feedSec: number = Math.round(this.dogFeedMs() / 1000);
                if (feedSec !== this.dogLoggedFeedSec) {
                    this.dogLoggedFeedSec = feedSec;
                    Logger.add('[保活] 保活节拍调整为每 ' + feedSec + 's 一次（设置页修改，立即生效）');
                }
            }
            const nearHold: boolean = !dogMode && this.isNearWindow();
            const giveupMs: number = dogMode
                // ★ 2026-11-13（P0-3）：放弃窗口不得超过保活节拍本身，否则下一次永远发不出来
                ? Math.min(GattProbe.DOG_GIVEUP_MS, this.dogFeedMs())
                : (nearHold
                    // ★ 3.06.25：近场窗内拉长到 9s —— 稀疏广播下必须让控制器的 initiating 窗口
                    //   跨过一个广播周期，否则 5s 一到就重开一代，相位永远对不上。
                    ? GattProbe.NEAR_CONNECT_HOLD_MS
                    : ((AppState.appForeground && !this.farField)
                        ? GattProbe.CONNECT_GIVEUP_MS : GattProbe.CONNECT_GIVEUP_BG_MS));
            if (this.connectAt > 0 && Date.now() - this.connectAt >= giveupMs) {
                // ★ 2026-11-17：放弃时必须说清"这一代到底有没有收到任何回调" ——
                //   这是"车机不理我们"与"回调迟到被自己丢掉"的唯一区分点（现场取证就卡在这）。
                const cbInfo: string = (GattProbe.lastCbGen === this.gen && GattProbe.lastCbAt > 0)
                    ? '本代有回调（' + (Date.now() - GattProbe.lastCbAt) + 'ms 前）' : '本代零回调';
                if (!dogMode || this.dogFeeds <= 3 || this.dogFeeds % 10 === 0) {
                    Logger.add('[GATT探针] 建链超过 '
                        + giveupMs + 'ms 未成功 → 放弃本轮，重新发起'
                        + (dogMode ? '（保活节拍·后台）' : (AppState.appForeground ? '' : '（后台口径）'))
                        + '｜' + cbInfo);
                }
                this.connectAt = 0;
                // ★ 1.74：放弃也算一次失败 —— 连着挂死说明车不在/被拒，按退避拉开
                this.noteConnectFailure('建链超时');
                // ★ 2026-11-17：放弃 → 解除扫描退场，别把扫描一直摁着
                this.releaseScan('建链超时放弃');
            }
            // ★ v53 夜间省电：夜间窗内不连续轰炸 —— 真机取证 04:00-07:00 每隔 ~8s 一次
            //   建链尝试全部失败（车不在身边），3 小时 1944 次白耗射频。夜间改为
            //   60s 试一次（走近车前首次尝试仍即时生效：夜间首次 attempt 不等待）。
            if (!dogMode && Preferences.isNightNow() && !AppState.appForeground) {
                const now = Date.now();
                if (this.lastNightAttemptAt === 0) {
                    this.lastNightAttemptAt = now; // 夜间窗第一拍：立即试一次，之后 60s 节流
                }
                else if (now - this.lastNightAttemptAt < GattProbe.NIGHT_RETRY_MS) {
                    return;
                }
                else {
                    this.lastNightAttemptAt = now;
                }
            }
            else {
                this.lastNightAttemptAt = 0;
            }
            // ★ 在途建链宽限：BLE 从 connect() 到 state=2 通常要 1~3s（实测日志里
            //   有2~4s 的慢连）。若不等就每 600ms 再发一次 connect()，车机侧看到的是
            //   连接请求堆积、且每次新 connect 都会触发上一台的 disconnect() 死信。
            //   只有超过宽限期仍未连上，才允许放弃这一轮重来（老化已在节流之前做过）。
            if (this.connectAt > 0) {
                return;
            }
            // ★ 1.74：退避闸门 —— 连续失败后不再每 600ms 敲一次车机（耗电大头就在这）。
            // ★ 2.01：保活节拍完全由「上次真正发起 + 一个节拍间隔」控制。
            //   实测（13:11:48 装包后）若沿用 min(退避, 30s)，失败档位 3~6s 会先到 → 放弃后
            //   立刻重开一个 gen，13:11:48→50→12:00→12:13 出现 10~23s 抖动：
            //   每次重开都 deregister+register 一次，等于亲手踢掉刚才那次还在建立的连接。
            //   现在保活期等满一个节拍再发，节奏可预测。
            //   ★ 2026-11-13（P0-3）：在途窗口 10s → 22s（默认节拍 30s ≈ 73% 占空比）——
            //     占空比升高的代价是射频更忙，换来的是"车机慢连那一代能活到连上"。
            let waitUntil: number = this.nextAttemptAt;
            if (dogMode) {
                waitUntil = this.lastAttemptAt === 0 ? 0 : (this.lastAttemptAt + this.dogFeedMs());
            }
            if (Date.now() < waitUntil)
                return;
            this.dogFeeds = dogMode ? (this.dogFeeds + 1) : 0;
            this.openClient();
        }
    };
    /** ★ 1.97：当前是否处于「远场待机」（人车远离，降频省电 + 减少系统判失败）。 */
    isFarField(): boolean {
        return this.farField;
    }
    /**
     * ★ 1.97 远场判定：喂一个真实信号读数（广播 RSSI 或连接 RSSI，-127~-1 之外忽略）。
     *
     * 进入：连续 3 分钟 ≤ -95dBm（不可通信下界）
     * 退出：任意读数回升到 ≥ -85dBm（人往回走了，立刻恢复快节奏）
     * 中间区（-95 ~ -85）：只清弱信号计时，不改变状态（防抖动）。
     */
    noteSignal(rssi: number): void {
        if (!(rssi >= -127 && rssi <= -1))
            return;
        const now: number = Date.now();
        // ★ 2.01：近场证据记账（保活节拍的"别杀慢连"护栏，见 isDogMode）。
        if (rssi >= GattProbe.NEAR_RESET_RSSI) {
            this.lastNearAt = now;
        }
        if (rssi >= GattProbe.NEAR_RSSI) {
            this.weakSince = 0;
            if (this.farField) {
                this.farField = false;
                this.failStreak = 0;
                this.nextAttemptAt = 0;
                // ★ 2026-11-09：远场退出 = 人回来了，阶梯也清零，重建从"立即"重新数
                this.dropStreak = 0;
                // ★ 1.100：记下退出时刻 —— 「连续 5 分钟未连上」判据在冷却期内不再把它踢回去
                this.farExitAt = now;
                Logger.add('[GATT探针] 信号回升 ' + rssi + 'dBm → 退出远场待机，恢复快节奏建链'
                    + '（5 分钟内不再被"长时间未连上"判据重入）');
            }
            return;
        }
        if (rssi > GattProbe.FAR_RSSI) {
            this.weakSince = 0;
            return;
        }
        if (this.weakSince === 0) {
            this.weakSince = now;
            return;
        }
        if (!this.farField && now - this.weakSince >= GattProbe.FAR_HOLD_MS) {
            this.enterFarField('信号持续 ' + Math.round((now - this.weakSince) / 60000)
                + ' 分钟低于 ' + GattProbe.FAR_RSSI + 'dBm');
        }
    }
    /**
     * ★ 1.100：解冻 / 亮屏窗口——把建链退避清零，立即重试一次。
     *
     * 为什么：真机 2026-10-30 12:40:05 实证，系统 `BEGIN_WAKE_UP`（亮屏）那一秒
     * 应用就被解冻了（主循环 16s 静默当场结束）。但 12:40:17 刚失败 3 次进了 60s
     * 退避，于是这个「用户掏出手机」的宝贵执行窗口被白白等掉。
     *
     * 现在：每次解冻若距上次清退避 ≥ WAKE_BUMP_MIN_MS（2 分钟），就把失败计数与
     * 下次尝试时刻清零 → 这一拍立刻允许一次建链。
     * 不做的事：不退出远场（解冻本身不是「走近」的证据，不能因此放弃省电），
     * 也不改扫描判死阈值——只把这一个窗口用起来。
     */
    noteAppResume(): void {
        const now: number = Date.now();
        if (this.lastWakeBumpAt > 0 && now - this.lastWakeBumpAt < GattProbe.WAKE_BUMP_MIN_MS)
            return;
        if (this.failStreak === 0 && this.nextAttemptAt === 0) {
            // 本来就没在退避，无需处理（但记时间，避免解冻抖动反复走这里）
            this.lastWakeBumpAt = now;
            return;
        }
        const had: number = this.failStreak;
        const waited: number = this.nextAttemptAt > now ? Math.round((this.nextAttemptAt - now) / 1000) : 0;
        this.failStreak = 0;
        this.nextAttemptAt = 0;
        this.dropStreak = 0; // ★ 2026-11-09：解冻 = 又有执行机会，阶梯一并清零
        this.lastWakeBumpAt = now;
        Logger.add('[GATT探针] 解冻/亮屏窗口 → 清空建链退避（此前失败 ' + had + ' 次'
            + (waited > 0 ? '，原需再等 ' + waited + 's' : '') + '）→ 立即重试一次');
    }
    /**
     * ★ 2026-11-09（用户：「息屏分支：亮屏瞬间清退避、立刻催一次连接」）：
     * **亮屏** = 用户把手机拿出来了，这一刻是全天最值得花一次建链的时机。
     *
     * 与 noteAppResume 的区别：那个由「进程解冻」驱动、2 分钟节流一次（防冻结抖动）；
     * 这个由「屏幕点亮」驱动、5s 节流（防连拍/抖动），而且**当场发一次 connect**，
     * 不等 600ms 主循环。亮屏时人往往正站在车边，等的就是这半秒。
     *
     * 不做的事：已连上就什么都不做（链路活着，没必要多打一次）；
     * 有在途建链也不打断（正在建立的链被 closeClient 踢掉，比不催更糟）；
     * 不退出远场（亮屏不是「走近」的证据，省电策略照旧）。
     */
    noteScreenOn(): void {
        const now: number = Date.now();
        // 先判"要不要动手"，再判节流：链路活着时的亮屏不该白白吃掉那 5s 窗口
        if (!this.enabled || this.connected)
            return;
        if (this.lastScreenBumpAt > 0 && now - this.lastScreenBumpAt < GattProbe.SCREEN_BUMP_MIN_MS)
            return;
        this.lastScreenBumpAt = now;
        const had: number = this.failStreak + (this.dropStreak > 0 ? this.dropStreak - 1 : 0);
        const waited: number = this.nextAttemptAt > now ? Math.round((this.nextAttemptAt - now) / 1000) : 0;
        this.failStreak = 0;
        this.dropStreak = 0;
        this.nextAttemptAt = 0;
        if (this.connectAt > 0) {
            Logger.add('[GATT探针] 亮屏 → 清空建链退避（此前失败 ' + had + ' 次），但已有在途建链 → 不重复发起');
            return;
        }
        Logger.add('[GATT探针] 亮屏 → 清空建链退避（此前失败 ' + had + ' 次'
            + (waited > 0 ? '，原需再等 ' + waited + 's' : '') + '）→ 立即催一次连接');
        this.openClient();
    }
    /**
     * 进入远场待机。
     *
     * 两个入口：① 信号持续 3 分钟低于 -95dBm（有读数时走这条）；
     * ② **连续建链失败 ≥ 8 次**（真机 2026-10-30 12:09-12:12 实证：人车远离时
     *   广播帧稀疏到几分钟一帧，后台进程还被系统冻结，根本攒不到 RSSI 样本——
     *   只有"一直连不上"是 100% 可靠、且不依赖进程醒着的证据）。
     */
    private enterFarField(reason: string): void {
        if (this.farField)
            return;
        this.farField = true;
        // 进入时顺手把下一次尝试推到 15s 后，避免刚判定完又立刻敲一次
        this.nextAttemptAt = Math.max(this.nextAttemptAt, Date.now() + 15000);
        Logger.add('[GATT探针] 进入远场待机（' + reason + '）→ 建链退避 60s，'
            + '弱广播不再清零，扫描判死放宽到 90s');
    }
    /** ★ 1.97：退避档位 —— 远场待机时按 60s 兜底，其余同 1.74 表。 */
    private backoffOf(streak: number): number {
        if (this.farField) {
            // ★ 2026-11-13（P0-3）：首档 5s → 8s。真机日志里远场档位是「5s 一发」的
            //   连续 gen 抖动（每次放弃都 deregister+register 一次，等于亲手踢掉刚才那次
            //   还在建立的连接）。8s 与后台建链窗口 22s 配成一轮 ≈ 30s，
            //   正好落在一个保活节拍里，不再和建链本身抢时间。
            if (streak <= 1)
                return 8000;
            if (streak === 2)
                return 15000;
            return GattProbe.FAR_BACKOFF_MS;
        }
        return GattProbe.backoffMs(streak);
    }
    /** ★ 1.74：记一次建链失败并按档位退避。 */
    private noteConnectFailure(why: string): void {
        // ★ 2026-11-09：真断连后走阶梯（安卓 3/3/5/5/5/8/8/10/15/30/60/120）。
        //   远场待机接管后交还给远场档位（见 backoffOf），所以这里加 !farField。
        if (this.dropStreak > 0 && !this.farField) {
            this.dropStreak++;
            const wait: number = this.ladderWait(this.dropStreak);
            this.nextAttemptAt = Date.now() + wait;
            if (this.dropStreak <= 4 || this.dropStreak % 5 === 0) {
                Logger.add('[GATT探针] 断连重建 ×' + (this.dropStreak - 1) + '（' + why + '）→ '
                    + wait + 'ms 后再试（重连阶梯）');
            }
            return;
        }
        this.failStreak++;
        // ★ 1.97：连续失败 ≥8 次 = 可靠「连不上」证据（不依赖进程醒着、不依赖广播帧）
        if (!this.farField && this.failStreak >= 8) {
            this.enterFarField('连续 ' + this.failStreak + ' 次建链失败');
            this.nextAttemptAt = 0; // 让下面按远场档位重算
        }
        const wait = this.backoffOf(this.failStreak);
        this.nextAttemptAt = Date.now() + wait;
        // ★ 2.01：保活节拍下闸门会被压到一个节拍间隔，日志按真实生效值报，别误导排查。
        const dog: boolean = this.isDogMode(Date.now());
        const realWait: number = dog ? Math.min(wait, this.dogFeedMs()) : wait;
        // 只在前几次和之后每 20 次报一句，避免把日志又刷爆
        if (this.failStreak <= 3 || this.failStreak % 20 === 0) {
            Logger.add('[GATT探针] 建链失败 ×' + this.failStreak + '（' + why + '）→ '
                + realWait + 'ms 后再试（' + (dog ? '保活节拍' : '退避省电' + (this.farField ? '·远场' : '')) + '）');
        }
    }
    /**
     * ★ 1.74：扫到本车广播 → 车就在附近，把失败退避清零，立刻允许一次建链。
     * 这是"退避不牺牲走近解锁"的关键：省电只在车不在时生效。
     *
     * ★★ 1.97 修正：**极弱广播不能清零**。旧实现在 -105dBm（20~30m 外/穿墙）
     *   也照样清零 → 1.5s 一次 connect 的风暴源头（见 FAR_RSSI 注释）。
     *   现在要求 ≥ -90dBm（≈10m 内）才清零；弱广播只当作远场判定样本。
     *   不传参 = 强制清零（回前台「要用车了」场景，见 BleDaemon.onAppForeground）。
     */
    noteCarNearby(rssi?: number): void {
        const r: number = (rssi === undefined) ? GattProbe.NEAR_RSSI : rssi;
        this.noteSignal(r);
        if (r < GattProbe.NEAR_RESET_RSSI) {
            // ★★★ 2026-11-22（诊断包：广播 -89~-95、145 次发起只连上 4 次）：
            //   弱广播仍**不清退避**（那是 1.97 的正确结论），但也不能"什么都不做" ——
            //   车正在广播就是最好的建链时机，当场试一次，失败等下一帧。
            this.kickWeakConnect(r);
            if (this.failStreak === 0 && this.nextAttemptAt === 0)
                return;
            // 弱广播：保持既有退避，不再「一帧就把退避打回零」
            return;
        }
        if (this.failStreak === 0 && this.nextAttemptAt === 0) {
            // ★ 3.06.25：退避本来就是零 —— 但"零退避 ≠ 已发起"。旧实现在这里直接 return，
            //   于是强广播只把闸门打开，真正 connect 还要等下一拍 600ms 主循环；
            //   稀疏广播下这半秒可能正好错过下一个广播周期。现在照样走即时发起。
            this.enterNearWindow(r, '扫到本车强广播');
            this.immediateConnect('扫到本车强广播（' + r + 'dBm）');
            return;
        }
        const had: number = this.failStreak;
        const hadDrop: number = this.dropStreak;
        this.failStreak = 0;
        this.nextAttemptAt = 0;
        // ★ 2026-11-09：车就在 10m 内（≥ -90dBm）→ 阶梯清零，重建节奏回到"前密"
        this.dropStreak = 0;
        Logger.add('[GATT探针] 扫到本车广播（' + r + 'dBm）→ 退避清零（此前连续失败 '
            + had + ' 次' + (hadDrop > 0 ? '，断连阶梯已走 ' + (hadDrop - 1) + ' 步' : '')
            + '），立即重试建链');
        // ★ 3.06.25：清退避后**当场**发起（原来只清闸门，等主循环那一拍）。
        this.enterNearWindow(r, '扫到本车强广播');
        this.immediateConnect('扫到本车强广播（' + r + 'dBm，清退避后即时发起）');
    }
    /**
     * ★★★ 2026-11-22：**弱广播到场 → 当场试连一次**（新口径，配合三件套第 3 条）。
     *
     * 为什么需要：诊断包（11-21 14:06）里本车广播只有 `-89/-91/-93/-95`，
     * 145 次发起连接只连上 4 次；旧口径把 `< -90` 的帧直接 return，
     * 连"趁它在广播时试一下"都没有，只能等退避（最远 60s）到点再撞一次。
     * 现在：只要帧在 `-100 ~ -90` 之间，就立刻 `openClient` 一次。
     * 三条护栏：① **不清退避、不动远场**（失败不影响省电节奏）；
     *          ② 两次之间 ≥ 5s；③ 远场待机 + 后台时不打扰（人不在车边）。
     */
    private kickWeakConnect(rssi: number): void {
        if (rssi < GattProbe.WEAK_KICK_FLOOR)
            return;
        if (!this.enabled || this.connected || this.connectAt > 0)
            return;
        if (this.farField && !AppState.appForeground)
            return;
        const now: number = Date.now();
        if (this.lastWeakKickAt > 0 && now - this.lastWeakKickAt < GattProbe.WEAK_KICK_GAP_MS)
            return;
        this.lastWeakKickAt = now;
        Logger.add('[GATT探针] 弱广播到场（' + rssi + 'dBm）→ 当场试连一次（不清退避，失败等下一帧）');
        this.immediateConnect('弱广播到场（' + rssi + 'dBm）');
    }
    /**
     * ★★★ 3.06.25（走近提速 · 第 3 条「哨兵预升」）：非广播类近场证据入口。
     *
     * 谁调：亮屏、磁力计命中、信标命中、回前台 —— 这些都是"人在往车那边走"的旁证，
     *   但它们本身不含 RSSI。传进来的 rssi 只用于决定**要不要进近场窗**（默认按 NEAR_RSSI）。
     * 做什么：① 进近场窗（在途宽限 9s、15s 有效）② 清退避 ③ 当场发起一次建链。
     * 不做什么：不伪造 RSSI 喂判定引擎（判定只吃真实读数，见 BleDaemon 主循环）。
     */
    noteNearSentinel(how: string, rssi?: number): void {
        const r: number = (rssi === undefined) ? GattProbe.NEAR_RSSI : rssi;
        if (!this.enabled || this.connected)
            return;
        this.enterNearWindow(r, how);
        const had: number = this.failStreak;
        this.failStreak = 0;
        this.dropStreak = 0;
        this.nextAttemptAt = 0;
        Logger.add('[GATT探针] 哨兵「' + how + '」→ 近场窗开启（在途宽限 '
            + (GattProbe.NEAR_CONNECT_HOLD_MS / 1000) + 's，'
            + (GattProbe.NEAR_WINDOW_MS / 1000) + 's 有效）'
            + (had > 0 ? '，清空 ' + had + ' 次失败退避' : ''));
        this.immediateConnect('哨兵「' + how + '」');
    }
    /** 近场窗内？（建链放弃窗口 / 日志用）。 */
    isNearWindow(): boolean {
        return this.nearUntil > 0 && Date.now() < this.nearUntil;
    }
    private enterNearWindow(rssi: number, how: string): void {
        const now: number = Date.now();
        const wasIn: boolean = this.isNearWindow();
        this.nearUntil = now + GattProbe.NEAR_WINDOW_MS;
        if (!wasIn) {
            Logger.add('[GATT探针] 近场窗开启（' + how + '，' + rssi + 'dBm）→ 建链在途宽限 '
                + (GattProbe.NEAR_CONNECT_HOLD_MS / 1000) + 's（覆盖稀疏广播的一个以上周期）');
        }
    }
    /**
     * 当场发起一次建链（不等 600ms 主循环那一拍）。
     * 闸门：无在途建链、未连上、MAC 就位、距上次即时发起 ≥ NEAR_IMMEDIATE_GAP_MS。
     */
    private immediateConnect(why: string): void {
        if (!this.enabled || this.connected || this.connectAt > 0)
            return;
        if (this.mac.length === 0)
            return;
        const now: number = Date.now();
        if (this.lastImmediateAt > 0 && now - this.lastImmediateAt < GattProbe.NEAR_IMMEDIATE_GAP_MS) {
            return;
        }
        this.lastImmediateAt = now;
        Logger.add('[GATT探针] 即时建链（' + why + '）→ 不等主循环，当场 openClient');
        try {
            this.openClient();
        }
        catch (e) {
            Logger.add('[GATT探针] 即时建链异常：' + (e as Error).message);
        }
    }
    /**
     * ★ 1.90：冻结感知——主循环每拍把 gap 喂进来。
     *
     * 在途建链期间进程被冻结（gap > 5s）时，墙钟计时被冻结时长污染：解冻第一拍
     * 一算「早已超过放弃窗口」→ closeClient 把可能正在建立的链杀掉（10-30 真机
     * 实证 gen=38-41 连续 4 轮全部死于这个模式）。这里在「connect 在途 + 刚解冻」
     * 时把 connectAt 基准重置为当前时刻 —— 相当于解冻后重新给一个完整放弃窗口，
     * 让系统层面正在进行的连接有机会跑完。
     */
    noteLoopGap(gapMs: number): void {
        if (gapMs > 5000 && this.connectAt > 0 && !this.connected) {
            this.connectAt = Date.now();
            Logger.add('[GATT探针] 检测到进程冻结（主循环停 ' + Math.round(gapMs / 1000)
                + 's）→ 在途建链重新计时，不判超时');
        }
    }
    private onConnectionStateChange(s: ble.BLEConnectionChangeState): void {
        const st = s.state;
        // ★★★ 2026-11-17：中间态（1=connecting / 3=disconnecting）原来**完全不打日志**，
        //   于是"根本没开始连"和"连到一半被踢"在日志里长得一模一样。
        //   本轮现场取证就卡在这里：全日志只有 state=0/3 的迟到事件、没有一条 state=1/2。
        if (st !== STATE_CONNECTED && st !== STATE_DISCONNECTED) {
            Logger.add('[GATT探针] 连接态变更 state=' + st + '（gen=' + this.gen
                + (this.connectAt > 0 ? ' 建连中用时 ' + (Date.now() - this.connectAt) + 'ms' : '') + '）');
            return;
        }
        if (st === STATE_CONNECTED) {
            this.connected = true;
            this.connectAt = 0;
            // ★ 2026-11-17：连上即清「重挂」计数，下次断链从重建开始（与安卓阶梯一致）
            this.rehangCount = 0;
            this.aliveRetry = 0;
            this.failStreak = 0;
            this.nextAttemptAt = 0;
            // ★ 2026-11-09：连上 = 阶梯清零；ATT 活性基线也从此刻开始算（假 LIVE 90s 判据）
            this.dropStreak = 0;
            this.attStuck = false;
            this.beatPendingAt = 0;
            // ★ 2026-11-13 修复②：新链路从干净状态开始谈 MTU（gen 已自增，去重键天然不同；
            //   静默窗必须清掉，否则上一代残留的窗口会白压掉新链路的头几个心跳）
            this.mtuQuietUntil = 0;
            // ★ 2026-11-13：新一代连接 = 新一轮服务发现，重试计数归零（见 onDiscoverFailed）
            this.discoRetried = 0;
            this.lastAttOkAt = Date.now();
            this.connAt = Date.now();
            // ★ 1.97：连上了就不算远场（远场只用于「连不上时降频」，不影响已建立的链路）
            this.farField = false;
            this.weakSince = 0;
            this.lastConnOkAt = Date.now();
            // ★ 2.01：连上 = 最强的"在用蓝牙"证据 → 退出保活节拍（改由真实链路给系统检测兜底）
            this.dogFeeds = 0;
            this.lastNearAt = Date.now();
            this.lastError = ''; // 连上了，清掉历史失败
            Logger.add('[GATT探针] ✓ 已连接（deviceId=' + s.deviceId + '）');
            // ★ 3.06.27：这一路建链成功 → 清"主路失活"计数，并把它标记为可连
            CarEmitter.noteLinkOk(s.deviceId);
            // ★ 2026-11-17：连上 → 解除扫描退场（主循环下一拍会按新状态重新决定扫不扫）
            this.releaseScan('已连上');
            // ★ 2026-10-25：通知守护层（回连 → 撤长时任务暂停提醒）
            try {
                if (this.onConnected !== null) {
                    this.onConnected();
                }
            }
            catch (e) { /* 不阻塞 */ }
            this.startPoll();
            this.startAlive();
            // ★★★ 2026-11-13 修复②（用户：「按第二项修复」）：**MTU 协商不再在这里同步发起**。
            //
            //   这一天 20:03~20:22 二十一次建链的实测结论（对照上午老包 09:34~09:44 八次
            //   服务发现 0~1s 就成功、直控 6 次成功）：
            //     · 新包每次「✓ 已连接」→ 稳定 10~11s 后才「服务表为空 / 服务发现异常 Operation failed」
            //     · 全天真机只出现过 1 次「MTU 协商 → 请求 247」（就是 20:03:30 首次建链那一拍）
            //     · 没有服务表 → 没有 42590002/42590003 特征 → 没有 CCCD → 没有会话
            //       → 控车全部降级云端（6.6~11.3s，还出现关窗失败）
            //   机制：`setBLEMtuSize(247)` 是同步接口，它把 GATT 队列占住直到控制器做完
            //   MTU 交换（失败时等满 10s HCI 超时）；300ms 后排队的 `getServices()`
            //   只能跟着一起超时 → 空表。**提速的调用把要提速的对象本身干掉了。**
            //   现在挪到「服务发现 + 特征就位 + CCCD 订阅 + DK 认证通过」之后，且要求链路
            //   空闲，见 maybeRaiseMtu()。
            // 稍等再发现服务，避免刚建链发 ATT 请求失败
            setTimeout(() => {
                if (!this.enabled || !this.connected)
                    return;
                this.discoverServices();
            }, 300);
            // ★ 2026-11-05：车端 BLE 版本一次性探针（详见 ble/PhyProbe.ts）。
            //   只在第一次成功建链后跑一次，跑完自动置 done，之后每次连接直接跳过；
            //   延后 1.5s 启动，避开服务发现 / CCCD 订阅的时序窗口，且与主流程完全解耦
            //   （内部自吞异常，绝不阻塞建链、认证与控车）。
            setTimeout(() => {
                if (!this.connected)
                    return;
                const probeDev: ble.GattClientDevice | null = this.device;
                if (probeDev === null)
                    return;
                PhyProbe.runOnce(probeDev, s.deviceId).catch((e: Error) => {
                    Logger.add('[PHY探针] 未捕获异常：' + e.message);
                });
            }, 1500);
        }
        else if (st === STATE_DISCONNECTED) {
            // ★★★ P1（2026-10-27）：只有「先连上、再断开」才算真断连。
            //   控制器在 connect() 超时（实测 30s）后同样会上报 STATE_DISCONNECTED ——
            //   此时 this.connected 从来就是 false，链路压根没建立过。
            //   旧实现不区分，把这条失败回调当成「车刚断线」→（当时）断连锁车武装 30s →
            //   人明明在家/在车里，车却被云端上锁（2026-10-26 23:58:19/23:58:49 实证）。
            //   ★ 2026-10-27 断连锁车已删除，但判据继续保留：建链失败不该触发
            //   onDisconnected（常连快恢复/日志语义都需要「真断连」这个前提）。
            const wasConnected: boolean = this.connected;
            // ★ 2026-11-13 修复②：MTU 刚发起就断链 —— 留一条嫌疑记录。
            //   这次改造后 MTU 只可能在「认证已过、链路空闲」时发出，若接在断链前一两拍，
            //   那就是"协商本身把链路谈崩"的直接证据（下一步就该整体删掉协商，选项①）。
            //   必须在清 mtuQuietUntil 之前判，否则永远为假。
            if (wasConnected && this.inMtuQuiet()) {
                Logger.add('[GATT探针] ⚠ 断链发生在本代 MTU 协商后的静默窗内'
                    + '（嫌疑：协商把链路谈崩 → 下版考虑放弃 MTU 协商，按默认 23 走）');
            }
            this.connected = false;
            // ★ 3.06.47：LIVE 期间车机换脸只改了 Preferences 里的目标，this.mac 还是那张
            //   已经消失的旧 RPA。链路已断 → 这里换成最新的地址，下一次重连直接命中新脸。
            this.adoptLatestTarget('断链后');
            // DK 会话态作废（SK/CK 由 carRnd/appRnd 派生，连接断了就必须重新握手认证）
            DkAuth.clearSession();
            // ★ 3.06.04（移植 3.03.57L）：老钥匙同理（TEA 会话密钥来自 16 位 DH，重连必换）
            LegacyAuth.clearSession();
            // 已断开即无在途建链，下一拍可立即重试（否则要干等满 5s 宽限期）
            this.connectAt = 0;
            // ★ 2026-11-09：链路没了，ATT 卡死/在途心跳一并作废
            this.attStuck = false;
            this.beatPendingAt = 0;
            // ★ 2026-11-13 修复②：MTU 的「谈过/静默窗」随链路作废，下次建链重来
            this.mtuTriedGen = -1;
            this.mtuQuietUntil = 0;
            this.stopPoll();
            this.stopAlive();
            this.serviceDiscovered = false;
            this.aliveRetry = 0;
            this.lastConnRssi = GattProbe.INVALID_RSSI;
            // 断开后特征句柄即失效（这条路径不走 closeClient，要自己清）
            this.sendChar = null;
            this.recvChar = null;
            this.rxSubscribed = false;
            this.notifySubscribed = false;
            this.notifyInFlight = false;
            this.subRetried = false;
            this.lastServices = [];
            Logger.add(wasConnected
                ? '[GATT探针] ✗ 断开（deviceId=' + s.deviceId + '）'
                : '[GATT探针] ✗ 建链失败（从未连上，deviceId=' + s.deviceId + '）→ 不算断连');
            // ★ 1.74：退避策略 —— 真断连允许下一拍立刻重试（人可能正在往车边走）；
            //   从未连上属于"车不在/被拒"，按连续失败次数拉开间隔（省电）。
            if (wasConnected) {
                this.failStreak = 0;
                // ★ 2026-11-09：进入重连阶梯（第 1 步 = 立即，之后 3/3/5/5/5/8/8/10/15/30/60/120s）
                this.dropStreak = 1;
                this.nextAttemptAt = 0;
                Logger.add('[GATT探针] 断连 → 进入重连阶梯（第 1 步立即，之后 3/3/5/5/5/8/8/10/15/30/60/120s）');
            }
            else {
                this.noteConnectFailure('从未连上');
                // ★ 3.06.27：同一路连续 3 次建不上 ⇒ 判"主路失活"，换台账里最强的那一路
                //   （对齐安卓「BLE5 多发射器 → 主路失活，改用 <addr>」）。
                CarEmitter.noteLinkFail(s.deviceId);
            }
            // ★ 2026-10-25：通知守护层（断链快恢复）—— 仅真断连才通知（P1）
            if (wasConnected) {
                try {
                    if (this.onDisconnected !== null) {
                        this.onDisconnected();
                    }
                }
                catch (e) { /* 不阻塞重连 */ }
            }
            // ★ 不再在这里另起快重连定时器。
            //   原实现在断开回调里 clearInterval + setTimeout(300ms) + 再建setInterval，
            //   与主reconnectLoop(2s) 抢占同一个 reconnectTimer 字段，互相覆盖，
            //   叠加上面的死信问题就变成建链风暴。
            //   现在统一由 reconnectLoop 一个节拍负责，状态单一、时序可预测。
        }
    }
    /**
     * ★★★ 2026-11-13 修复②（用户：「按第二项修复」）：**认证通过后、链路空闲时**补做 MTU 协商。
     *
     * 时机为什么是这里（而不是建链那一拍）：
     *   `setBLEMtuSize()` 是同步接口，会把 GATT 队列占住直到控制器做完 MTU 交换
     *   （失败时等满 10s HCI 超时）。旧实现建链后 0ms 就调它，300ms 后排队的
     *   `getServices()` 只能跟着超时 → 「服务表为空」→ 没有特征 → 没有 CCCD → 没有会话
     *   → 直控 100% 降级云端（2026-11-13 20:03~20:22 二十一次实录，对照上午老包
     *   无此代码时服务发现 0~1s、直控成功 6 次）。**提速的调用把要提速的对象干掉了。**
     *
     * 现在的四道闸（缺一不可，任一条不满足就等下一拍）：
     *   ① `mtuTriedGen !== gen` —— 一条连接只谈一次（谈崩了不反复折腾）；
     *   ② `DkAuth.hasSession()` —— 服务发现 + 特征就位 + CCCD + 认证都过了，
     *      说明这条链路是「能用」的，此时再提速不会破坏建立过程；
     *   ③ `!DkAuth.isRunning()` + `getAttIdleMs() >= 5000` —— 认证不在跑、且最近 5s
     *      没有车控帧。否则 MTU 交换会压在车控帧上，把 busy 重试（300/800/1500ms）
     *      耗尽 → DkReuseError → 上层"重建连接重发"，等于自己制造一次假死；
     *   ④ 本拍发起后设 12s 静默窗（`mtuQuietUntil`）：期间不发心跳、不做链路体检，
     *      否则心跳读排在 MTU 后面，8s 无回调就会被 `checkLinkHealth` 判成 ATT 卡死。
     *
     * 失败只记账、绝不抛：拿不到大 MTU 就按默认 23 走（= 改造前的行为），
     * 绝不能因为"提速失败"把一条好链路搞坏。
     *
     * @returns 本拍是否真的发起了协商（调用方据此跳过本拍心跳）
     */
    private maybeRaiseMtu(): boolean {
        // ★★★ 2026-11-13（用户：「对比安卓源码，直接修改并装机」）：
        //   **彻底放弃 MTU 协商 —— 不再调用 setBLEMtuSize()。**
        //
        // 依据是安卓上游 3.21.82 的实证（bluetooth/BleDirectSession.kt:2902-2909）：
        //   · 官方比亚迪 App 全程不请求 MTU（参考实现与公开资料全量 grep -i mtu 零匹配，
        //     连接回调里 STATE_CONNECTED 之后直接 discoverServices）；
        //   · 我们的帧最长 20B（认证各帧 len=7/20，控车帧 20B），MTU 23 的 ATT payload
        //     上限正好 20 ⇒ 不协商也一帧都不用分片；
        //   · 历史死因：车机 15 次里才回 1 次 onMtuChanged（284 连 / 18 回；28 连 / 1 回）
        //     ⇒ 协商不回就一直卡住，服务发现/认证永远不开始；
        //   · 安卓 3.16.68 还实测过"请求了但不等回调直接 discover"⇒ 133/空服务表。
        //
        // 鸿蒙这边的对应观测（本次真机日志 11-13）：全日志只出现 1 次「MTU 协商 → 请求 247」
        // （20:03:30），11 秒后（20:03:41）服务表为空，此后 20 次连接 0 次服务表。
        // `setBLEMtuSize()` 在鸿蒙是同步接口，会把 GATT 队列占住直到控制器做完交换
        // （失败等满 10s HCI 超时）—— 300ms 后排队的 getServices() 只能跟着超时。
        // **提速的调用把要提速的对象本身干掉了。**
        //
        // 所以这里保留函数签名（调用方不必改），但永不发起协商；
        // 常量 MTU_TARGET / MTU_IDLE_MS / MTU_QUIET_MS 一并作废。
        return false;
    }
    /** MTU 交换静默窗是否仍在生效（心跳与体检让路）。 */
    private inMtuQuiet(): boolean {
        return this.mtuQuietUntil > 0 && Date.now() < this.mtuQuietUntil;
    }
    /** ★ 2026-11-13：本代连接内服务发现已重试次数（空表/异常都算，见 onDiscoverFailed）。 */
    private discoRetried: number = 0;
    private discoverServices(): void {
        const d = this.device;
        if (!d)
            return;
        try {
            d.getServices().then((services: Array<ble.GattService>) => {
                if (!services || services.length === 0) {
                    this.onDiscoverFailed('服务表为空');
                    return;
                }
                const names = services.map((s: ble.GattService) => s.serviceUuid.substring(0, 8)).join(' ');
                Logger.add('[GATT探针] 服务表：' + services.length + ' 个 → ' + names);
                this.serviceDiscovered = true;
                this.lastServices = services;
                // ★ 服务表里已带 characteristics，无需另调接口（SDK 没有 getCharacteristics）。
                this.pickControlChars(services);
            }).catch((e: Error) => {
                this.onDiscoverFailed('服务发现异常：' + e.message);
            });
        }
        catch (e) {
            this.onDiscoverFailed('getServices 异常：' + (e as Error).message);
        }
    }
    /**
     * ★★★ 2026-11-13（对齐安卓 3.20.84 / 3.20.85）：服务发现失败 → 重试 → 判链路废。
     *
     * 旧行为（本次真机日志 20:00–20:25）：空表只记一句「后续心跳退化为重发服务发现」，
     * 于是每 6s 心跳重发一次空发现，20 次连接 0 次成功，一路耗到用户放弃。
     * 安卓实证：这种"连着但拉不到服务表"是**客户端 ATT 通道废了**，不是偶发，
     * 唯一出路是重建客户端 —— 连续 2 轮即重建（DISCO_FAIL_REBUILD_AFTER）。
     *
     * 这里：先给 2 次重试（每次 800ms，正常往返 100~300ms，足够看出是不是偶发 busy），
     * 仍失败 → forceRebuild()（会作废旧会话 + 新建干净客户端，DkCarController 的
     * waitSession 会等新会话重发同一码）。
     */
    private onDiscoverFailed(why: string): void {
        if (this.discoRetried < GattProbe.DISCO_RETRY_MAX && this.connected) {
            this.discoRetried++;
            Logger.add('[GATT探针] 服务发现失败（' + why + '）→ ' + GattProbe.DISCO_RETRY_GAP_MS +
                'ms 后重试（第 ' + this.discoRetried + '/' + GattProbe.DISCO_RETRY_MAX + ' 次）');
            setTimeout(() => {
                if (!this.enabled || !this.connected)
                    return;
                this.discoverServices();
            }, GattProbe.DISCO_RETRY_GAP_MS);
            return;
        }
        Logger.add('[GATT探针] ✗ 服务发现连续失败（' + why + '，已重试 ' + this.discoRetried +
            ' 次）→ 判本代链路 ATT 通道失效 → 重建连接（对齐安卓 3.20.84）');
        this.forceRebuild('服务发现连续失败：' + why);
    }
    /** 从服务表里挑出控车上下行特征（UUID 前缀 42590002 / 42590003）。 */
    private pickControlChars(services: Array<ble.GattService>): void {
        for (const svc of services) {
            const chars = svc.characteristics;
            if (!chars || chars.length === 0)
                continue;
            for (const c of chars) {
                const u: string = c.characteristicUuid;
                if (BleDownlinkImpl.isSendChar(u)) {
                    this.sendChar = c;
                    Logger.add('[GATT探针] ✓ 上行特征 42590002 已就位');
                }
                else if (BleDownlinkImpl.isRecvChar(u)) {
                    this.recvChar = c;
                    Logger.add('[GATT探针] ✓ 下行特征 42590003 已就位');
                }
            }
        }
        // ★ 3.06.54（腾势 Z9）：BYD 那两条特征没找齐、且当前是 Z9 档时，按**特征属性**回退：
        //   有 notify 的当收、有 write 的当发，并跳过 GAP/GATT 标准服务（1800/1801/180A/180F）。
        //   为什么不一上来就这么挑：唐L 及老钥匙车的特征是固定 UUID，按属性猜会误选到
        //   厂商自定义的旁路特征；只有明确选了 Z9 档（且 BYD 特征缺失）才允许猜。
        if (VehicleProfile.isDenza() && (!this.recvChar || !this.sendChar)) {
            this.pickByProperties(services);
        }
        // ★★★ 2026-10-26（移植 B 方案）：通知订阅与「抓取」解耦 ——
        //   DK 认证回包走 notify，不订阅就永远收不到；后台认证同样需要它。
        if (this.recvChar && !this.notifySubscribed) {
            this.subRetried = false;
            this.subscribeNotify();
        }
    }
    /**
     * ★ 3.06.54：按特征属性回退挑控车特征。
     *
     * 只在「Z9 档 + BYD 固定 UUID 缺失」时调用：有 notify 的当收（车机 → 手机）、
     * 有 write 的当发（手机 → 车机），跳开 GAP/GATT 标准服务（1800/1801/180A/180F）。
     * 挑错也不会把车弄坏 —— 只是写/订阅失败，日志会留下问的是哪个 UUID，
     * 到现场把真实 UUID 填进档案即可。
     */
    private pickByProperties(services: Array<ble.GattService>): void {
        const skip: string[] = ['00001800', '00001801', '0000180A', '0000180F'];
        for (const svc of services) {
            const su: string = (svc.serviceUuid || '').toUpperCase();
            let isStd: boolean = false;
            for (let i = 0; i < skip.length; i++) {
                if (su.indexOf(skip[i]) === 0) {
                    isStd = true;
                    break;
                }
            }
            if (isStd) {
                continue;
            }
            const chars = svc.characteristics;
            if (!chars || chars.length === 0) {
                continue;
            }
            for (const c of chars) {
                const p = c.properties;
                if (!p) {
                    continue;
                }
                if (this.recvChar === null && p.notify) {
                    this.recvChar = c;
                    Logger.add('[GATT探针] ✓ 下行特征（按 notify 属性回退）：' + c.characteristicUuid);
                }
                if (this.sendChar === null && (p.write || p.writeNoResponse) && !p.notify) {
                    this.sendChar = c;
                    Logger.add('[GATT探针] ✓ 上行特征（按 write 属性回退）：' + c.characteristicUuid);
                }
            }
        }
        if (this.recvChar === null || this.sendChar === null) {
            Logger.add('[GATT探针] 属性回退没凑齐（收=' + (this.recvChar !== null)
                + ' 发=' + (this.sendChar !== null) + '）→ 本车服务表与预期不同');
        }
    }
    /**
     * ★ 3.06.57（用户：「0x40 没用，订阅 0x23 / 0x32 / 0x36」）：
     * 测试台要的是"通知真的开着"，而不是"发一帧碰运气"。
     * 已订阅直接返回 true；未订阅则现场触发一次（清掉上次的重试标记，允许手动再来一次）。
     */
    ensureNotify(): boolean {
        if (this.notifySubscribed) {
            return true;
        }
        if (!this.device || !this.recvChar) {
            return false;
        }
        this.subRetried = false;
        this.subscribeNotify();
        return this.notifySubscribed;
    }
    /** 通知是否已订阅（异步写 CCCD 完成后才为 true）。 */
    isNotifySubscribed(): boolean {
        return this.notifySubscribed;
    }
    /** 下行（通知）特征是否已就位。 */
    hasRecvChar(): boolean {
        return this.recvChar !== null;
    }
    /**
     * 订阅下行特征通知。
     *
     * ⚠ 只调 setCharacteristicChangeNotification 不够 —— 车机的 CCCD（0x2902）
     *   必须显式写 1（使能 notify）。两步都做，失败也如实记下来，
     *   界面据此显示"未订阅"，而不是假装在抓。
     */
    private subscribeNotify(): void {
        const d = this.device;
        const rc = this.recvChar;
        if (!d || !rc)
            return;
        // ★ 2026-10-26：已订阅 / 在途 → 不再重复写 ATT（重复写会把车机惹毛）
        if (this.notifySubscribed || this.notifyInFlight)
            return;
        this.notifyInFlight = true;
        try {
            d.setCharacteristicChangeNotification(rc, true).then(() => {
                this.notifyInFlight = false;
                Logger.add('[GATT探针] setCharacteristicChangeNotification(true) 成功');
                this.writeCccd(rc);
            }).catch((e: Error) => {
                this.notifyInFlight = false;
                Logger.add('[GATT探针] 使能通知失败：' + e.message);
                BleDownlink.noteSubscription(false, 'setCharacteristicChangeNotification 失败：' + e.message);
                // ★ 2026-10-26（移植 B 方案）：订阅失败自动重试一次（500ms 后）。
                //   一次瞬态 busy 就废掉整轮握手太亏 —— 订阅不成就收不到认证回包。
                if (!this.subRetried) {
                    this.subRetried = true;
                    Logger.add('[GATT探针] 500ms 后自动重试订阅（1/1）');
                    setTimeout(() => {
                        if (this.connected && !this.notifySubscribed) {
                            this.subscribeNotify();
                        }
                    }, 500);
                }
            });
        }
        catch (e) {
            this.notifyInFlight = false;
            BleDownlink.noteSubscription(false, '调用异常：' + (e as Error).message);
        }
    }
    /** 写 CCCD 0x2902 = {01 00}（ENABLE_NOTIFICATION）。 */
    private writeCccd(rc: ble.BLECharacteristic): void {
        const d = this.device;
        if (!d)
            return;
        try {
            const desc: ble.BLEDescriptor = {
                serviceUuid: rc.serviceUuid,
                characteristicUuid: rc.characteristicUuid,
                descriptorUuid: BydBleConstants.UUID_CCCD,
                // ⚠ 字段名是 descriptorValue（不是 value），类型是 **ArrayBuffer**（不是 Uint8Array）。
                descriptorValue: new Uint8Array([0x01, 0x00]).buffer,
            };
            d.writeDescriptorValue(desc).then(() => {
                Logger.add('[GATT探针] ✓ CCCD 0x2902 已写入 0100（通知已真正开启）');
                this.notifySubscribed = true;
                BleDownlink.noteSubscription(true, 'CCCD 写入成功');
                // ★ 布防态：CCCD 一成功就立刻探测，抢在车机踢我们之前问那句话。
                //   实测车机给我们的存活窗口只有 ~25s（10:18:54 连上 → 10:19:19 断开），
                //   而重连本身要花 6~8s —— 靠人点按钮几乎必然错过窗口，只能自动触发。
                this.autoProbeIfArmed();
            }).catch((e: Error) => {
                Logger.add('[GATT探针] 写 CCCD 失败：' + e.message);
                this.notifySubscribed = false;
                BleDownlink.noteSubscription(false, 'CCCD 写入失败：' + e.message);
                // ★ 2026-10-26（移植 B 方案）：CCCD 写失败同样给一次 500ms 重试机会。
                if (!this.subRetried) {
                    this.subRetried = true;
                    Logger.add('[GATT探针] CCCD 失败 → 500ms 后重试订阅（1/1）');
                    setTimeout(() => {
                        if (this.connected && !this.notifySubscribed) {
                            this.subscribeNotify();
                        }
                    }, 500);
                }
            });
        }
        catch (e) {
            BleDownlink.noteSubscription(false, 'CCCD 调用异常：' + (e as Error).message);
        }
    }
    /** 下行帧回调 → 交给解析器。 */
    private onCharacteristicChange(ch: ble.BLECharacteristic): void {
        try {
            // ⚠ 字段名是 characteristicValue（不是 value），类型是 ArrayBuffer。
            const buf: ArrayBuffer = ch.characteristicValue;
            if (!buf || buf.byteLength === 0)
                return;
            // 必须是控车下行特征才解析，避免把别的特征通知误当成车机回信
            if (!BleDownlinkImpl.isRecvChar(ch.characteristicUuid)) {
                const raw: Uint8Array = new Uint8Array(buf);
                // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：0x25 微动帧在这里只**记一条日志**。
                //   为什么留着这段识别：它确实可能不走控车下行特征（协议文档 §1.5 说 0x25 是独立一套，
                //   帧头 `5B B5 D4`），而"被白名单一句话挡掉、连日志都不留"是最坏的观测姿态 ——
                //   将来换车机复验时，日志里有没有这一行就是有没有上报的唯一证据。
                if (raw.length >= 3 && raw[0] === 0x5B && raw[1] === 0xB5 && raw[2] === 0xD4) {
                    Logger.add('[GATT探针] 微动开关帧 0x25（非控车特征，仅记录）：' + BleDownlinkImpl.hexOf(raw));
                    return;
                }
                // 其它特征：30s 采一条原始前缀，够判断"是不是我们漏了一整条上报通道"。
                const now: number = Date.now();
                if (now - this.otherCharLogAt >= 30000) {
                    this.otherCharLogAt = now;
                    let head: string = '';
                    for (let i = 0; i < Math.min(12, raw.length); i++) {
                        const s: string = raw[i].toString(16).toUpperCase();
                        head += (s.length < 2 ? '0' + s : s);
                    }
                    Logger.add('[GATT探针] 忽略非控车特征通知：' + ch.characteristicUuid.substring(0, 8) +
                        '｜' + raw.length + 'B 前缀 ' + head);
                }
                return;
            }
            BleDownlink.parse(new Uint8Array(buf));
        }
        catch (e) {
            Logger.add('[GATT探针] 下行帧解析异常：' + (e as Error).message);
        }
    }
    // ── 对外：供半握手探测取用连接与上行特征 ─────────────────────────────
    // ★ 这几个必须 static：GattProbe 是被 BleDaemon 持有的**类**（不是单例导出），
    //   BlePage 只能按类名静态调用，拿不到实例。
    static getDevice(): ble.GattClientDevice | null { return GattProbe.instance.device; }
    /**
     * ★ 2026-11-08：链路是否**真的连着**。
     *
     * 为什么单开一个访问器：`getDevice()` 非 null 只说明"建过 GattClientDevice 对象"，
     * 断链后那个对象还在、`getServices()` 会直接抛 `Operation failed`（枚举按钮踩到过）。
     * 判"能不能读特征"必须看连接态，不能看对象在不在。
     */
    static isConnected(): boolean { return GattProbe.instance.connected; }
    static getSendChar(): ble.BLECharacteristic | null { return GattProbe.instance.sendChar; }
    /**
     * ★ 3.06.04（移植 3.03.57L）：CCCD 订阅是否在途。
     *
     * 老钥匙认证的 kick 必须避开这个窗口 —— 订阅写与认证写撞车会连出
     * 「The operation is busy」，整轮认证白跑（2.06L 02:59:04 实录三次）。
     */
    static isSubscribing(): boolean { return GattProbe.instance.notifyInFlight; }
    /** 连接信号强度（无效值=100），供 UI 在等连接时如实展示。 */
    static getLastConnRssi(): number { return GattProbe.instance.lastConnRssi; }
    /**
     * ★ v53：连接代数（gen，每次成功连接 +1）。
     * 供 DkCarController 的进展感知预算判断「重连有进展」——
     * 比"看连接状态"灵敏：状态没变但 gen 变了 = 确实刚重连上。
     */
    static getConnectionGen(): number { return GattProbe.instance.gen; }
    /** 最近一次连接失败的原始错误（空串=无），供 UI 提示排查。 */
    static getLastError(): string { return GattProbe.instance.lastError; }
    /**
     * 「布防」标记：为真时，**每次建链成功后自动跑一次半握手探测**。
     *
     * ★ 为什么必须有这个机制（实测数据）：
     *   车机对我们的存活窗口精确约 25s —— 10:18:54 连上并订阅成功，
     *   10:19:19 就主动断开；下一轮 10:19:27 连上、10:19:51 再断，周期稳定。
     *   而一次重连要6~8s（建链宽限 5000ms + 服务发现 + 订阅），
     *   等 UI 上"已订阅"亮起时已经过去 ~8s，用户再点按钮很可能落在
     *   下一个 25s 窗口之外 —— 表现为"点了没反应"或"偶发成功"。
     *
     *   所以时机不能交给用户点，必须由代码在 CCCD 就绪的那一刻自己抢。
     *   布防可由 UI 开关，用户仍能看到每次探测的完整结论。
     */
    private static autoProbeArmed = false;
    private static autoProbeBusy = false;
    /** 最近一次自动探测的结论，供 UI 读取展示。 */
    private static autoProbeResult: string = '';
    private static autoProbeDetail: string = '';
    static armAutoProbe(on: boolean): void {
        GattProbe.autoProbeArmed = on;
        Logger.add('[半握手] 布防 → ' + (on ? '开（每次连上自动探测）' : '关'));
    }
    static isAutoProbeArmed(): boolean { return GattProbe.autoProbeArmed; }
    static getAutoProbeResult(): string { return GattProbe.autoProbeResult; }
    static getAutoProbeDetail(): string { return GattProbe.autoProbeDetail; }
    /** ★ 2026-10-09 修复触发盲区：授权落盘/布防开启时若连接已建立，立即补跑一次
     *  DK 认证，不等下个连接窗口。
     *  实测场景：连接先建（当时 dk 为空 → autoProbeIfArmed 静默跳过），扫码授权
     *  成功落盘新 dk 后连接一直存活 —— 没有新的 CCCD 写入就不会再触发认证，
     *  出现"授权成功却永远认证不上"的假死。布防未开时本调用是无害空操作。
     *  ★ 先补订阅再触发：当前连接若还没注册下行监听/写 CCCD，盲发认证帧会
     *    收不到回信（假沉默）。armCaptureIfConnected 补订阅后，CCCD 写入成功的
     *    回调里会自然触发 autoProbeIfArmed，一个窗口都不浪费。 */
    static kickArmedProbe(): void {
        const inst: GattProbe = GattProbe.instance;
        if (!inst.connected || !inst.device)
            return;
        if (!inst.rxSubscribed || !inst.notifySubscribed) {
            GattProbe.armCaptureIfConnected();
            return;
        }
        inst.autoProbeIfArmed();
    }
    /**
     * 由 writeCccd 成功回调触发：布防中就立刻探测。
     * 用 setTimeout 推到下一拍，避免在 SDK 的 promise 回调栈里再发 ATT 请求。
     */
    /** ★ 诊断模式：用一把「历史钥匙」发认证帧，观察车机对它的反应。
     *  车机对这把已知旧钥匙的反应直接暴露钥匙表现状（2026-10-08 22:20 实验设计）：
     *    · 2BD8=01 → 旧钥匙至今有效 → 直接能控车（当前 dk 不是车机认的那把）
     *    · 2BD8=60 → 钥匙表还在（认识但过期）→ 没被刷机清空，缺口=注册/复活机制
     *    · 沉默/新挑战 → 连旧钥匙都不认识 → 钥匙表被清/换过（OTA 嫌疑升级）
     *
     *  ★ 2026-10-19（脱敏，对齐上游发布口径）：
     *   此处原本硬编码了开发者本人车辆的历史 DK（32 位 hex）。那是**真实车钥匙凭证**，
     *   只要源码包外发就等于把一把（历史）钥匙交出去。已置零：
     *   需要做这项诊断时，由使用者自行填入自己车辆的历史钥匙 hex，或用
     *   `scanSet('hist_dk', ...)` 从本地存储读入 —— 不要写回源码。
     */
    static histDkProbe: boolean = false;
    static readonly HIST_DK: string = '00000000000000000000000000000000';
    private autoProbeIfArmed(): void {
        // ★★★ 2026-10-21（用户：「蓝牙连接策略和官方app对齐——连接上后直接认证，
        //      指令直接走认证通道」）：**去掉布防（autoProbeArmed）门槛**。
        //   旧逻辑必须先在界面开「布防」才会认证，等于每次冷启动都要人手动拨一下，
        //   与官方 App「连上钥匙即认证」的行为不符。
        //   现在：CCCD 订阅就绪 → 只要本地有 dk（扫码授权过）就立刻跑 DK 握手认证；
        //   autoProbeBusy 继续做防重入；布防开关保留但不再拦截（开=行为不变，关=也自动认证）。
        if (GattProbe.autoProbeBusy)
            return;
        const dev = this.device;
        const send = this.sendChar;
        if (!dev || !send)
            return;
        GattProbe.autoProbeBusy = true;
        Logger.add('[DK] 订阅刚就绪 → 直接跑 DK 握手认证（连接即认证，对齐官方）');
        // ★ 推到下一拍再发，避免在 SDK 的 promise 回调栈里嵌套发 ATT 请求。
        //   用静态 import 而非 import()：ArkTS 不支持动态 import()。
        // ★ 2026-10-08：本车 authBluetoothProtocol=1（DK），明文 CRC 认证已被车机沉默证伪
        //   ——布防直接跑 DK 握手认证（WatchBleCrypto 纯软件算法，dk 云端已下发）。
        setTimeout(() => {
            // ★ 3.06.04（移植 3.03.57L）：先判协议族，再决定跑哪套认证。
            //   老钥匙车云端只下发 shared_bt_password（无 dk）—— 旧代码在这里
            //   `dkHex.length === 0` 直接 return，于是老钥匙车永远「连上了但解不开锁」。
            const fam = Preferences.resolveKeyFamily();
            if (fam.family !== 'dk' && LegacyAuthImpl.hasCreds()) {
                Logger.add('[老钥匙] 族判定=' + (fam.family.length > 0 ? fam.family : '未定')
                    + '（' + fam.source + '）→ 跑 Legacy 认证：' + fam.why);
                LegacyAuth.run(dev, send).then((out) => {
                    GattProbe.autoProbeResult = out.title;
                    GattProbe.autoProbeDetail = out.detail;
                    Logger.add('[老钥匙] ' + out.title + '（自动）');
                }).catch((e: Error) => {
                    GattProbe.autoProbeResult = 'Legacy 认证异常';
                    GattProbe.autoProbeDetail = e.message;
                    Logger.add('[老钥匙] 自动认证异常：' + e.message);
                }).finally(() => {
                    GattProbe.autoProbeBusy = false;
                });
                return;
            }
            let dkHex: string = Preferences.scanGet('dk').trim();
            if (GattProbe.histDkProbe) {
                dkHex = GattProbe.HIST_DK;
                // ★ 2026-10-19：发布版历史钥匙已脱敏置零 —— 没填就别拿全零去撞车机
                //   （车机会当作失败挑战，污染 2BD8 诊断结论）。
                if (dkHex === '00000000000000000000000000000000') {
                    GattProbe.autoProbeResult = '历史钥匙探测未启动：本版 HIST_DK 已脱敏置零';
                    GattProbe.autoProbeDetail = '如需该诊断，请自行在 GattProbe.HIST_DK 填入本车历史钥匙 hex。';
                    GattProbe.autoProbeBusy = false;
                    Logger.add('[DK] ⚠ 诊断模式已开，但 HIST_DK 是脱敏占位值 → 跳过（请自行填入）');
                    return;
                }
                Logger.add('[DK] ⚠ 诊断模式：改用自行填入的历史钥匙（前 6 位 ' +
                    dkHex.substring(0, 6) + '…）');
            }
            if (dkHex.length === 0) {
                GattProbe.autoProbeResult = '认证未启动：既没有 dk，也没有老钥匙凭据';
                GattProbe.autoProbeDetail = fam.family === 'legacy'
                    ? '老钥匙车（' + fam.why + '）但缺凭据：' + LegacyAuthImpl.credsHint()
                        + '。请先扫码授权（拿到蓝牙密码），或在「蓝牙」页填一次老钥匙手机号。'
                    : '请先扫码授权拿到钥匙材料（DK 的 dk / 老钥匙的蓝牙密码）。';
                GattProbe.autoProbeBusy = false;
                return;
            }
            DkAuth.run(dev, send, dkHex).then((out) => {
                GattProbe.autoProbeResult = out.title;
                GattProbe.autoProbeDetail = out.detail;
                Logger.add('[DK] ' + out.title + '（自动）');
            }).catch((e: Error) => {
                GattProbe.autoProbeResult = 'DK 认证异常';
                GattProbe.autoProbeDetail = e.message;
                Logger.add('[DK] 自动认证异常：' + e.message);
            }).finally(() => {
                GattProbe.autoProbeBusy = false;
            });
        }, 120);
    }
    static hasControlChars(): boolean {
        return GattProbe.instance.sendChar !== null && GattProbe.instance.recvChar !== null;
    }
    /**
     * 布防/开抓取时立即补订阅（若已连接）。
     *
     * 场景：用户先建链、后开布防 —— 这时连接早于监听注册，
     * 必须在布防瞬间补上订阅与事件注册，否则认证帧就是盲发。
     */
    static armCaptureIfConnected(): void {
        // ★ 2026-10-26（移植 B 方案）：删掉 isCapturing() 前置闸门。
        //   订阅已与「抓取」解耦，这里退化成"补订阅"入口：布防时若当前连接
        //   还没订阅成功（CCCD 失败/连接早于监听注册），必须补上再发认证帧，
        //   否则就是盲发（收不到 2AD6 → 误判 keyNo 不对）。
        const inst: GattProbe = GattProbe.instance;
        if (!inst.connected)
            return;
        const d = inst.device;
        if (!d)
            return;
        // ★ 必须防重复：同一 device 上注册两次，同一帧会被解析两次，台账里出现重影。
        if (!inst.rxSubscribed) {
            try {
                d.on('BLECharacteristicChange', (ch: ble.BLECharacteristic) => {
                    inst.onCharacteristicChange(ch);
                });
                inst.rxSubscribed = true;
                Logger.add('[GATT探针] 已注册下行帧监听（布防补注册）');
            }
            catch (e) {
                Logger.add('[GATT探针] 补注册监听异常：' + (e as Error).message);
            }
        }
        // 靠缓存的服务表重新挑特征
        if (inst.lastServices.length > 0) {
            inst.pickControlChars(inst.lastServices);
        }
        if (inst.recvChar && !inst.notifySubscribed) {
            inst.subscribeNotify();
        }
    }
    /** 单例（由 BleDaemon 持有）。 */
    private static instance: GattProbe = new GattProbe();
    /** ★ 2026-10-09 v10：对外暴露单例。
     *  此前 BleDaemon 自己 new GattProbe() 跑连接，而 static getDevice()/getSendChar()
     *  读的是本类私有的 instance —— 两个对象！车控按钮取设备/特征永远 null
     *  （10:01:57 埋点实录：session=true｜dev=false｜send=false）。
     *  BleDaemon 必须改用 getInstance() 拿同一个对象，静态读数才是活的。 */
    static getInstance(): GattProbe { return GattProbe.instance; }
    private startPoll(): void {
        this.stopPoll();
        const r = (): void => {
            if (!this.enabled || !this.connected)
                return;
            const d = this.device;
            if (d) {
                try {
                    d.getRssiValue().then((rssi: number) => {
                        // ★ v52 修复「走远不锁车」（2026-10-10 08:42 实测复盘）：
                        //   旧口径 rssi>=-127 就刷新 lastAliveAt，而判定引擎把 <-95 当无效样本，
                        //   结果 RSSI 落在 -96~-127 时：失联超时路径的 lastAliveAt 被持续刷新
                        //   （30s 永远数不到）+ 中位数路径样本无效被提前 return → 两条锁车路全堵死。
                        //   现在统一口径：lastAliveAt 只在 rssi >= RSSI_VALID_MIN（真正可通信）时刷新；
                        //   lastConnRssi 保留真实读数（-127~-1），供引擎做"极弱兜底"判定。
                        const readable = rssi >= -127 && rssi <= -1;
                        if (readable) {
                            // ★ 2026-11-22：这一拍读成功 → 清失败标记（BleDaemon 恢复"连接优先"）
                            this.lastReadFailAt = 0;
                        }
                        else {
                            // ★ 2026-11-22：读到无效哨兵（100 / -128）同样算"这一拍没有可用读数"
                            this.lastReadFailAt = Date.now();
                        }
                        // ★ 2026-11-09：ATT 卡死（假 LIVE）时 RSSI 不算"活" —— 否则链路明明已死，
                        //   判定引擎却被每 500ms 一刷的 lastAliveAt 骗着，失联锁车永远数不满。
                        const alive = readable && rssi >= ProximityConfig.RSSI_VALID_MIN && !this.attStuck;
                        if (readable) {
                            this.lastConnRssi = rssi;
                            this.lastConnRssiAt = Date.now();
                            // ★ 1.97：连接态读数同样喂给远场判定（真断连前那段 -97→-105 就是它先发现的）
                            this.noteSignal(rssi);
                            if (alive) {
                                this.lastAliveAt = Date.now();
                            }
                            // ★★★ 1.74 耗电治理：**不再逐样本落日志**。
                            //   旧实现每 500ms 一行「RSSI=-78dBm」→ 一天 17 万行，是 app.log 撑到
                            //   41MB 的主力，而 Logger 旧版每行还做一次 open/write/close。
                            //   现在只在「跨过 10dB 台阶 / 可通信态翻转 / 每 60s」时记一行，
                            //   排障足够（趋势看示波器与 forensics.csv，那里是逐轮采样）。
                            const nowMs = Date.now();
                            const aliveFlip: boolean = alive !== this.lastAliveLogged;
                            if (aliveFlip || nowMs - this.lastRssiLogAt >= 60000
                                || Math.abs(rssi - this.lastRssiLogged) >= 10) {
                                this.lastRssiLogAt = nowMs;
                                this.lastRssiLogged = rssi;
                                this.lastAliveLogged = alive;
                                // ★ 2026-11-04：只有「可通信态翻转」（进/出 -95 边界）仍记 info ——
                                //   那是判定口径的分界，必须留痕；稳态采样（含每 60s 那条）降 debug。
                                //   今日 762 行 RSSI 里绝大多数是稳态值，删掉不影响任何一次复盘的结论。
                                const msg = '[GATT探针] RSSI=' + rssi + 'dBm' + (alive ? '' : '（极弱，不可通信）');
                                if (aliveFlip) {
                                    Logger.add(msg);
                                }
                                else {
                                    Logger.debug(msg);
                                }
                            }
                        }
                        else {
                            if (this.lastConnRssi !== GattProbe.INVALID_RSSI) {
                                Logger.add('[GATT探针] RSSI 无效（' + rssi + 'dBm）→ 本拍不参与判定');
                                this.lastRssiLogged = GattProbe.INVALID_RSSI;
                                this.lastRssiLogAt = Date.now();
                            }
                            this.lastConnRssi = GattProbe.INVALID_RSSI;
                        }
                    }).catch((e: Error) => {
                        // ★ 2026-11-22：失败要留痕 —— 否则 BleDaemon 会把上一次的旧读数当成"这一拍的好数据"，
                        //   广播兜底永远不触发（诊断包里 -95~-97 却继续参与判定，就是这条漏的）。
                        this.lastReadFailAt = Date.now();
                        Logger.add('[GATT探针] getRssiValue 异常：' + e.message + '（这一拍无可用读数，交给扫描帧兜底）');
                    });
                }
                catch (e) {
                    this.lastReadFailAt = Date.now();
                    Logger.add('[GATT探针] getRssiValue 调用异常：' + (e as Error).message);
                }
            }
            // ★ v53 夜间省电：夜里车里没人动，RSSI 采样毫无必要 → 放宽到 3s。
            //   白天走 dayPollMs()：面板项 RSSI_POLL_MS（默认 500ms），常连模式下不低过 1.5s。
            // ★ 3.06.26（对齐安卓 3.24.67）：认证独占期把采样放宽到 1s —— 鸿蒙没有
            //   requestConnectionPriority，只能靠减少并发的 HCI 命令给认证帧让路（见 AuthQuiet）。
            let rssiMs: number = Preferences.isNightNow()
                ? GattProbe.RSSI_POLL_NIGHT_MS
                : this.dayPollMs();
            if (AuthQuiet.on() && rssiMs < AuthQuiet.AUTH_QUIET_POLL_MS) {
                rssiMs = AuthQuiet.AUTH_QUIET_POLL_MS;
            }
            this.rssiTimer = setTimeout(r, rssiMs) as unknown as number;
        };
        let firstMs: number = Preferences.isNightNow()
            ? GattProbe.RSSI_POLL_NIGHT_MS
            : this.dayPollMs();
        if (AuthQuiet.on() && firstMs < AuthQuiet.AUTH_QUIET_POLL_MS) {
            firstMs = AuthQuiet.AUTH_QUIET_POLL_MS;
        }
        this.rssiTimer = setTimeout(r, firstMs) as unknown as number;
    }
    /**
     * 白天（非夜间窗）的连接态 RSSI 采样间隔。
     *
     * ★ 常连模式的"链路常驻 1.5s 档"已随设置删除（2026-11-15），这里固定返回面板值
     *   `ProximityConfig.RSSI_POLL_MS`（200~3000 可调，默认 500ms）。
     *   每次递归都重读 —— 用户改完面板值，下一拍即生效，不用重启守护。
     */
    private dayPollMs(): number {
        return ProximityConfig.RSSI_POLL_MS;
    }
    private stopPoll(): void {
        if (this.rssiTimer !== null) {
            clearTimeout(this.rssiTimer);
            this.rssiTimer = null;
        }
    }
    private startAlive(): void {
        this.stopAlive();
        const r = (): void => {
            if (!this.enabled || !this.connected)
                return;
            const next = (): void => {
                this.aliveTimer = setTimeout(r, GattProbe.ALIVE_POLL_MS) as unknown as number;
            };
            // ★★★ 2026-11-13 修复②：认证通过后找一个空闲空档补做 MTU 协商（见 maybeRaiseMtu）。
            //   放在心跳节拍里的原因：认证有四个入口（CCCD 回调自动认证、控车通道按需认证、
            //   会话保鲜重认证、kickArmedProbe），逐个挂回调容易漏；这里按「会话已在手」
            //   统一收口，哪条路认证成功都会在下一拍（≤6s）被看到。
            //   本拍发起了协商 → 不发心跳、直接等下一拍（ATT 队列要让给 MTU 交换）。
            if (this.maybeRaiseMtu()) {
                next();
                return;
            }
            // MTU 交换静默窗内：既不读设备名，也不做"8s 无回调 = 卡死"的判定，
            // 否则会把排在 MTU 后面的心跳读误判成死链并重建。
            if (this.inMtuQuiet()) {
                next();
                return;
            }
            // ★ 2026-11-09：先体检再发心跳 —— 上一条读出去没回信且已超 8s，
            //   说明 ATT 队列卡死，这时候再发一次只会继续排队（等回包要等 30s HCI 超时）。
            //   认证在跑时整拍跳过：ATT 队列被 DkAuth 占着，读设备名只会拿到 busy。
            //   ★ 3.06.04：老钥匙认证同理会占 ATT 队列（KA 交换要等 0x20），同样跳过。
            if (!DkAuth.isRunning() && !LegacyAuth.isRunning() && !AuthQuiet.on()) {
                if (!this.checkLinkHealth()) {
                    this.beat();
                }
            }
            next();
        };
        this.aliveTimer = setTimeout(r, GattProbe.ALIVE_POLL_MS) as unknown as number;
    }
    /**
     * ★ 2026-11-09（用户：「ATT 回复超时判死 + 假 LIVE 判据」）：
     * 链路体检 —— 返回 true 表示**已判死并重建**，本拍不要再发心跳。
     *
     * 两道判据，都是旧实现缺的（旧实现只有「失败 → 1.5s 补发 2 次 → 记一句日志」）：
     *
     * ① **读出 8s 无回调** = ATT 卡死。
     *    安卓 CONNECT_HANG/读超时同口径（6s 发出 + 2s 余量）。BLE 的 ATT 事务是串行的：
     *    一次 getDeviceName 悬着不回，后面所有写帧都排在它后面 ⇒ 控车永远等不到回执，
     *    而 isConnected 还照样返回 true（HCI 层连着）。必须新建连接才能清队。
     *
     * ② **90s 没有一次 ATT 应答** = 假 LIVE。
     *    典型形态：RSSI 每 500ms 都有读数（HCI 事件，不走 ATT），但读设备名/写帧永远没回信。
     *    更阴的是：RSSI 一直在刷 lastAliveAt ⇒ 判定引擎以为人还在 ⇒ 失联锁车永远数不满。
     *    所以除了重建，还要置 attStuck，让 startPoll 停止用 RSSI 续命（见那里的注释）。
     *
     * 认证/控车写帧期间跳过：DkAuth 自己占着 ATT 队列，读不到设备名是正常排队，
     * 拿它判死会把正在跑的认证掐断（DkAuth 最长 15s，正好越过 8s 窗口）。
     */
    private checkLinkHealth(): boolean {
        if (!this.connected)
            return false;
        if (DkAuth.isRunning() || LegacyAuth.isRunning() || AuthQuiet.on()) {
            // 队列被认证占着，这一拍既不发心跳也不判死；把在途时刻清掉，免得认证结束后误判
            this.beatPendingAt = 0;
            return false;
        }
        const now: number = Date.now();
        // 建链头 15s 不判死：服务发现 + CCCD 写入本来就占着 ATT 队列，
        // 这段窗口里的"读不出设备名"是正常排队，不是链路死。（在途时刻保留，
        // 一旦过了宽限还没回调，下一拍照样按 8s 判据处理。）
        if (this.connAt > 0 && now - this.connAt < 15000) {
            return false;
        }
        if (this.beatPendingAt > 0 && now - this.beatPendingAt >= GattProbe.BEAT_TIMEOUT_MS) {
            const sec: number = Math.round((now - this.beatPendingAt) / 1000);
            this.attStuck = true;
            this.beatPendingAt = 0;
            Logger.add('[GATT探针] ✗ 心跳读出 ' + sec + 's 无任何回调 → 判链路已死（ATT 卡住）→ 重建连接');
            this.forceRebuild('心跳 ' + sec + 's 无应答');
            return true;
        }
        if (this.lastAttOkAt > 0 && now - this.lastAttOkAt >= GattProbe.LIVE_STALE_MS) {
            const sec: number = Math.round((now - this.lastAttOkAt) / 1000);
            this.attStuck = true;
            Logger.add('[GATT探针] ✗ 已连接但 ' + sec + 's 没有一次 ATT 应答（假 LIVE：只有 RSSI 在动）'
                + ' → 重建连接，并停止用 RSSI 续命');
            this.forceRebuild('假 LIVE ' + sec + 's 无 ATT 应答');
            return true;
        }
        return false;
    }
    /** 喂一次 ATT 流量，防止车机空闲断链。 */
    private beat(): void {
        const d = this.device;
        // ★ 3.06.07（对齐安卓 3.23.6）：老钥匙版本帧连续 2 轮无应答 ⇒ 断开重建。
        //   旧实现会在同一条 GATT 上反复重跑整套认证，而车机对重复的唤醒帧不保证复位
        //   状态机 ⇒ 越跑越歪（安卓日志里「版本帧 304 次只成功 7 次」就是这个形态）。
        if (this.connected && LegacyAuth.takeRebuildRequest()) {
            this.forceRebuild('老钥匙版本帧连续 2 轮无应答');
            return;
        }
        // ★ 3.06.04（移植 3.03.57L）：老钥匙会话保鲜 —— 与下面 DK 同一口径（闲置 5 分钟换新密钥）。
        //   GattProbe 必须自己管这一拍：老钥匙认证只有在这种"连接还活着"的窗口里能成功，
        //   全等用户点按钮的话，车机 25s 存活窗口早就过了。
        if (this.connected && this.sendChar !== null
            && LegacyAuth.hasSession() && !LegacyAuth.isRunning()
            && Date.now() - LegacyAuth.getLastAuthOkAt() > LEGACY_KEEPALIVE_MS) {
            const ldev = this.device;
            const lsend = this.sendChar;
            if (ldev !== null && lsend !== null) {
                LegacyAuth.keepaliveIfNeeded(ldev, lsend)
                    .then((sent: boolean) => {
                    Logger.add('[老钥匙] 保鲜' + (sent ? '已发 KA' : '跳过'));
                })
                    .catch((e: Error) => {
                    Logger.add('[老钥匙] 保鲜异常：' + e.message);
                });
                return; // 本拍让位给认证（KA 交换自带 ATT 流量）
            }
        }
        // ★ v27 会话保鲜：连接活着 + 会话闲置 >5min → 主动重新认证刷新车机会话。
        //   实证依据（18:47-18:57）：会话闲置 ~7 分钟后车机进入 24s 周期踢线模式
        //   （信号 -62~-79 照踢，与距离无关）——定期重新认证重置车机计时器。
        //   未连接时静默跳过（无通道可发，零影响）；布防关闭时尊重用户设置。
        if (this.connected && this.device !== null && this.sendChar !== null
            && DkAuth.hasSession()
            && Date.now() - DkAuth.getLastAuthOkAt() > 5 * 60 * 1000
            && !DkAuth.isRunning()
            && Preferences.scanGet('dk').length > 0) {
            Logger.add('[GATT探针] 会话闲置超 5 分钟 → 主动重新认证（保鲜，防周期踢线）');
            DkAuth.run(this.device, this.sendChar, Preferences.scanGet('dk').trim())
                .then((out: {
                title: string;
            }) => {
                Logger.add('[GATT探针] 保鲜认证：' + out.title);
            })
                .catch((e: Error) => {
                Logger.add('[GATT探针] 保鲜认证异常：' + e.message);
            });
            return; // 本拍让位给认证（认证自带 ATT 流量，无需再发心跳）
        }
        // ★ v52 布防加固（2026-10-10 08:26 实测缺口）：旧保鲜逻辑只在"已有会话且闲置
        //   超5min"时重认证；某窗口认证失败（车机没理）但连接未断时，hasSession()==false
        //   → 永远不会重试，要等断开重连才有下一次。这里补：已连接+无会话+有dk+布防开
        //   → 60s 去抖后主动重试认证。
        if (this.connected && this.device !== null && this.sendChar !== null
            && !DkAuth.hasSession() && !DkAuth.isRunning()
            && GattProbe.isAutoProbeArmed()
            && Preferences.scanGet('dk').trim().length > 0
            && Date.now() - this.lastNoSessAuthAt > 60 * 1000) {
            this.lastNoSessAuthAt = Date.now();
            Logger.add('[GATT探针] 已连接但无 DK 会话 → 主动重试认证（60s 去抖）');
            DkAuth.run(this.device, this.sendChar, Preferences.scanGet('dk').trim())
                .then((out: {
                title: string;
            }) => {
                Logger.add('[GATT探针] 无会话重试：' + out.title);
            })
                .catch((e: Error) => {
                Logger.add('[GATT探针] 无会话重试异常：' + e.message);
            });
            return;
        }
        // ★ 3.06.04（移植 3.03.57L）：老钥匙同一口径 —— 已连接 + 无 Legacy 会话 + 凭据齐 → 60s 去抖重试。
        //   老钥匙认证成功前 hasSession() 恒 false，不在这里补重试就要等下次重连。
        if (this.connected && this.device !== null && this.sendChar !== null
            && !LegacyAuth.hasSession() && !LegacyAuth.isRunning()
            && !LegacyAuth.isCoolingDown()
            && LegacyAuthImpl.hasCreds()
            && Preferences.resolveKeyFamily().family !== 'dk'
            && Date.now() - this.lastNoSessAuthAt > 60 * 1000) {
            this.lastNoSessAuthAt = Date.now();
            const ldev = this.device;
            const lsend = this.sendChar;
            if (ldev !== null && lsend !== null) {
                Logger.add('[GATT探针] 已连接但无老钥匙会话 → 主动重试 Legacy 认证（60s 去抖）');
                LegacyAuth.run(ldev, lsend)
                    .then((out: LegacyOutcome) => {
                    Logger.add('[GATT探针] 老钥匙重试：' + out.title);
                })
                    .catch((e: Error) => {
                    Logger.add('[GATT探针] 老钥匙重试异常：' + e.message);
                });
                return;
            }
        }
        this.beatOnce(d);
    }
    /** 心跳本体（原 beat 逻辑）。 */
    private beatOnce(d: ble.GattClientDevice | null): void {
        if (!d)
            return;
        if (!this.serviceDiscovered) {
            // 服务还没发现成功 → 用重发服务发现顶上（同样是 ATT 流量）
            this.discoverServices();
            return;
        }
        try {
            // ★ 2026-11-09：记下"读出去的这一刻"——8s 不回调即判链路已死（见 checkLinkHealth）
            this.beatPendingAt = Date.now();
            d.getDeviceName().then((name: string) => {
                this.onBeatResult(true, name);
            }).catch((e: Error) => {
                this.onBeatResult(false, '');
            });
        }
        catch (e) {
            this.onBeatResult(false, '');
        }
    }
    private onBeatResult(ok: boolean, name: string): void {
        // ★ 2026-11-09：有回调（成功或失败）就说明 ATT 队列还在流动
        this.beatPendingAt = 0;
        if (ok) {
            // ★ 2026-11-09：一次成功的 ATT 应答 = 链路真活的证据（假 LIVE 判据的基线）
            this.attStuck = false;
            this.lastAttOkAt = Date.now();
            // ★ 2026-11-04：抢救「心跳恢复」这一刻的留痕 —— 稳态 30s 一次的心跳走 debug
            //   （今日 2,850 行「♥ 心跳 OK」占日志 12%），但凡是从失败里恢复的，
            //   第一条仍记 info，这样"链路刚才断过又活了"在 app.log 里一眼可见。
            const recovered: boolean = this.aliveRetry > 0;
            this.aliveRetry = 0;
            // ★ 2026-10-19（对齐上游 v60.2）：心跳 OK **不再无条件续命** ——
            //   lastAliveAt 只在「RSSI 真正可通信」时刷新，与 startPoll 的 v52 口径统一。
            //
            //   why：RSSI 已跌破 -95（人确实走远了）但 ATT 还能读到设备名时，
            //   旧写法每 30s 一次心跳就把失联计时清零 ⇒ CONN_LOST_LOCK_MS(30s) 永远数不满
            //   ⇒ 「走远 → 失联超时锁车」这条路被彻底堵死，只剩阈值判定一条腿，
            //   信号抖动/反射时实测会漏锁。
            if (this.lastConnRssi !== GattProbe.INVALID_RSSI
                && this.lastConnRssi >= ProximityConfig.RSSI_VALID_MIN) {
                this.lastAliveAt = Date.now();
                const okMsg: string = '[GATT探针] ♥ 心跳 OK（' + name + '，RSSI=' + this.lastConnRssi +
                    '）→ 续命' + (recovered ? '（此前有失败，已恢复）' : '');
                if (recovered) {
                    Logger.add(okMsg);
                }
                else {
                    Logger.debug(okMsg);
                }
            }
            else {
                // 链路通但信号已弱到不可用：不续命，让失联计时继续走（该锁就锁）。
                Logger.add('[GATT探针] ♥ 心跳 OK 但信号不可通信（RSSI=' +
                    (this.lastConnRssi === GattProbe.INVALID_RSSI ? '无读数' : String(this.lastConnRssi)) +
                    '）→ 不续命，失联计时继续');
            }
            return;
        }
        this.aliveRetry++;
        if (this.aliveRetry <= GattProbe.ALIVE_RETRY_MAX) {
            Logger.add('[GATT探针] ♥ 心跳失败 → ' + GattProbe.ALIVE_RETRY_MS + 'ms 后补发第 ' + this.aliveRetry + ' 次');
            setTimeout(() => {
                if (this.enabled && this.connected) {
                    this.beat();
                }
            }, GattProbe.ALIVE_RETRY_MS);
        }
        else {
            Logger.add('[GATT探针] ♥ 心跳失败 → 已连补 ' + GattProbe.ALIVE_RETRY_MAX + ' 次仍不通，等断开通知走重连');
        }
    }
    private stopAlive(): void {
        if (this.aliveTimer !== null) {
            clearTimeout(this.aliveTimer);
            this.aliveTimer = null;
        }
    }
}
