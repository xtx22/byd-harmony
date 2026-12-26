import abilityAccessCtrl from "@ohos:abilityAccessCtrl";
import type common from "@ohos:app.ability.common";
import wantAgent from "@ohos:app.ability.wantAgent";
import type { Permissions } from "@ohos:abilityAccessCtrl";
import access from "@ohos:bluetooth.access";
import backgroundTaskManager from "@ohos:resourceschedule.backgroundTaskManager";
import workScheduler from "@ohos:resourceschedule.workScheduler";
import notificationManager from "@ohos:notificationManager";
import type { BusinessError } from "@ohos:base";
import notification from "@ohos:notification";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { Preferences, KEYS } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { BydAccount } from "@normalized:N&&&entry/src/main/ets/common/BydAccount&";
import { SettingsBus } from "@normalized:N&&&entry/src/main/ets/common/SettingsBus&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { CmdLogStore, fmtTime } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import type { CmdLogEntry } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import { initWidgetBridge, pushWidgetsOnLaunch } from "@normalized:N&&&entry/src/main/ets/widget/WidgetBridge&";
import { SoundPlayer } from "@normalized:N&&&entry/src/main/ets/common/SoundPlayer&";
import { Haptics } from "@normalized:N&&&entry/src/main/ets/common/Haptics&";
import { statusBrief, statusValid, statusFresh, statusAgeSec, dataTimeMs, judgeUsable, YES, NO } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
import { BleScanner } from "@normalized:N&&&entry/src/main/ets/ble/BleScanner&";
import { FoundDevices } from "@normalized:N&&&entry/src/main/ets/ble/FoundDevices&";
import { CarEmitter } from "@normalized:N&&&entry/src/main/ets/ble/CarEmitter&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { LegacyAuth, LegacyAuthImpl } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { CcpProbe } from "@normalized:N&&&entry/src/main/ets/service/CcpProbe&";
import { BleDownlink } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { ProximityEngine, ProxState } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityEngine&";
import { ProximityConfig } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityConfig&";
import { DkCarController } from "@normalized:N&&&entry/src/main/ets/controller/DkCarController&";
import { CloudController } from "@normalized:N&&&entry/src/main/ets/controller/CloudController&";
import { AdvParams } from "@normalized:N&&&entry/src/main/ets/proximity/AdvParams&";
import { PocketSense } from "@normalized:N&&&entry/src/main/ets/proximity/PocketSense&";
import { DoorStartWatcher } from "@normalized:N&&&entry/src/main/ets/service/DoorStartWatcher&";
import { BgScanPause } from "@normalized:N&&&entry/src/main/ets/service/BgScanPause&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import { LockState } from "@normalized:N&&&entry/src/main/ets/proximity/LockState&";
import { MicroSwitch } from "@normalized:N&&&entry/src/main/ets/proximity/MicroSwitch&";
import { CarPower } from "@normalized:N&&&entry/src/main/ets/proximity/CarPower&";
import { CarOpenMemo } from "@normalized:N&&&entry/src/main/ets/proximity/CarOpenMemo&";
import { MediaBtProbe } from "@normalized:N&&&entry/src/main/ets/service/MediaBtProbe&";
import { WirelessCharge } from "@normalized:N&&&entry/src/main/ets/service/WirelessCharge&";
import { MagSense } from "@normalized:N&&&entry/src/main/ets/service/MagSense&";
import { BeaconSense } from "@normalized:N&&&entry/src/main/ets/service/BeaconSense&";
import { TempAway } from "@normalized:N&&&entry/src/main/ets/service/TempAway&";
import { InCarSuppress } from "@normalized:N&&&entry/src/main/ets/service/InCarSuppress&";
import { DaemonStat } from "@normalized:N&&&entry/src/main/ets/core/store/DaemonStat&";
import { ControlChannel } from "@normalized:N&&&entry/src/main/ets/controller/ControlChannel&";
import { CloudCmdQueue } from "@normalized:N&&&entry/src/main/ets/controller/CloudCmdQueue&";
import { CmdReceipt, expectedFieldOf } from "@normalized:N&&&entry/src/main/ets/cloud/CmdReceipt&";
import type { Receipt } from "@normalized:N&&&entry/src/main/ets/cloud/CmdReceipt&";
import { RssiRecorder } from "@normalized:N&&&entry/src/main/ets/proximity/RssiRecorder&";
import { ScopeRecorder } from "@normalized:N&&&entry/src/main/ets/proximity/ScopeRecorder&";
import { Forensics } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
import { GuardStore, GUARD_BEAT_WRITE_MS } from "@normalized:N&&&entry/src/main/ets/service/GuardStore&";
/**
 * 后台守护（等效安卓 BleScanService + ServiceWatchdog + CarCompanion）。
 *
 * 编排：扫描(发现/重连) → GATT 连接探针(RSSI 数据源) → ProximityEngine 判定 → 自动锁车/解锁。
 * 后台存活：长时任务 + 持久通知（鸿蒙无「前台服务」概念，用 continuousTask 等效）。
 * 扫描自愈：监控最后一次回调，超时即重建（对应安卓 ensureScanAlive）。
 *
 * ⚠ 鸿蒙后台扫描配额/管控以真机为准，阈值沿用安卓实测经验值（50s 自愈）。
 */
const NOTIFICATION_ID = 1;
const ALARM_NOTIFICATION_ID = 2;
// ★ 2026-10-25 长时任务暂停提醒通知（suspend 8 分钟未恢复时发，点击回 App 重新布防）
const SUSPEND_ALERT_ID = 3;
// ★ 2026-10-25 自愈周期 work 的固定 id（stopWork 旧任务 / 注销都要用它）
const GUARD_WORK_ID = 20001;
/**
 * ★ 2026-10-26（用户：「出现多次云端锁车指令」）：自动锁车成功后的**长静默期**。
 *
 * 背景：当时的「两次锁车间隔」（H5 scan.lockCooldownMs，默认 30s；2026-11-15 已删除）太短，挡不住
 * 「闪连→断开→再锁」的循环（当时由「断连 30s 即锁」触发）。10-26 一天 34 次云端上锁，
 * 其中 32 次云端回执「下发前已是该状态，无需执行」——车一整天停着没动。
 * ★ 2026-10-27 断连锁车触发已删除；静默期继续保留，用来防 RSSI 判远在阈值边缘
 *   反复「走远 → 锁车」的抖动。
 *
 * 15 分钟内的重复锁车一律跳过，只有两种证据能放行：
 *   ① 期间有过成功解锁（lastUnlockOkAt 晚于上次锁车）—— 自己刚开的车必须能再锁；
 *   ② 车况明确显示未锁且数据新鲜 —— 防「别人用钥匙开门/车真的没锁」时被静默期漏掉。
 */
const AUTO_LOCK_QUIET_MS = 15 * 60 * 1000;
/**
 * ★★ 2026-11-13（用户：「自动锁车动作不再判断 15 分钟静默期内不重复锁车」）：
 *   总开关，**当前为关**。置 false 后 `AUTO_LOCK_QUIET_MS` 那条判据整段旁路
 *   （2026-11-15 已连「锁车间隔」一起删除，本段只剩这句留档）原判据与三条放行例外
 *   原样留在 autoAction 里，日后要恢复只需把本常量改回 true。
 */
const AUTO_LOCK_QUIET_ENABLE = false;
/**
 * ★ 2026-11-08（用户：「实测与媒体蓝牙断开一瞬间就会执行一遍自动解锁，增加一条机制：
 *   当车辆处于启动状态时**且 BLE 蓝牙还在连接状态下**不执行自动解锁」）：
 *   判定「车辆启动」时车况可用的最大年龄。
 *
 * 为什么需要这条闸（现场还原）：
 *   媒体抑制（MediaBtProbe.inCar()）看的是「**现在还**连着车机媒体」。它与车机的连接态
 *   靠轮询 + 60s 缓存维护，**断开的一瞬间缓存就翻成"不在车里"**，抑制作用随即消失；
 *   而同一瞬间恰好又是链路失联 30s 的 transitFar('lost') 与重连的 FAR→NEAR ——
 *   一个由"断连"制造的假「走近」。于是人在车里、车还启动着，却收到一帧解锁。
 *
 * 为什么用「启动」而不是「媒体连接」：车况是**独立于媒体蓝牙**的第二路证据。
 *   powerGear=3（READY）说明车通着电、人几乎不可能"刚从远处回来开车门"。
 *   本闸与「行驶中拦截」同源但更宽：不要求车速 —— 原地怠速/开空调停车时车速恒 0，
 *   那正是本场景（行驶中那条判据在这里恒不成立）。
 *
 * ★ 2026-11-08 二次收紧：再加「**BLE 链路还连着**」这个必要条件（用户明确要求）。
 *   只判「启动」时有一个合法场景会被误拦：临时下车没熄火（开着空调），人走开十几米
 *   再回来 —— 车还"启动着"，但他是真的要上车，理应自动解锁。
 *   加上「链路还连着」这条就把两者分开了：
 *     · 人在车里坐着 ⇒ BLE 连着 ⇒ 假「走近」→ 拦；
 *     · 真走远又回来 ⇒ 中途 BLE 必断（超距/失联），回来时是新的一次建链，
 *       假往返不再成立 ⇒ 放行（而且这条判据本身不成立，等于不拦）。
 *   代价：BLE 覆盖能到二三十米，若人拿着手机在车头附近来回，仍可能被判"还在连"而拦下 ——
 *   手动解锁始终可用，这个代价可接受。
 *
 * 5 分钟：只认这个窗口内的车况。更旧的帧可能还写着"启动着"而车早熄了，
 *   此时拦下解锁等于把用户关在车外 —— **宁可漏拦，不可误拦**（手动解锁永远可用）。
 */
const ENGINE_RUN_FRESH_MS = 5 * 60 * 1000;
/**
 * ★★ 2026-11-13（用户：「不再判断『车辆启动状态且 BLE 仍连着』就不自动解锁」）：
 *   总开关，**当前为关**。置 false 后 autoAction 不再调用
 *   `blockAutoUnlockByEngineLink()`（判据函数与日志原样保留，恢复只需改回 true）。
 *
 * 关掉的后果（如实记录）：人坐在车里、车通着电、BLE 连着时，车内多径造成的
 *   「走近」会真的下发解锁（闸没了，后面的行驶中/已解锁判据仍会拦一部分）。
 *   行驶中（STOP_CONFIRM_MS 内有 >3km/h 证据且非明确停车）那条**仍然生效**。
 */
const AUTO_UNLOCK_ENGINE_LINK_BLOCK = false;
/**
 * ★ 2026-10-28：「刚开过车」的可信窗口 —— 这段时间内车况 locked=YES 不作数。
 *
 * 行驶中车门会自动落锁，云端回报的 locked 字段因此是 YES；人停车下车开门后，
 * 车况（每 15s 轮询、车端测量时刻也"新鲜"）仍然是那帧 locked=YES。旧实现据此
 * 判定「已锁」跳过上锁 → **每次开完车离开都不锁车**，台账还显示成功
 * （真机实证 2026-10-28 18:10:30：车况 72s 前更新、车端测量 74s 前、locked=YES，
 *  而那 74s 前车辆还在以 16km/h 行驶）。
 *
 * 20 分钟：覆盖「到家/到目的地 → 下车 → 后备箱取物 → 走开」的常见拖尾，
 * 又不会让长期停放的车（movingAt 早已过期）失去「已锁跳过」的省电效果。
 */
const DRIVE_TRUST_MS = 20 * 60 * 1000;
/**
 * ★ 2026-11-10（用户：「洗车模式打开后，识别到车辆行驶状态自动关闭洗车模式」）：
 * 洗车/小憩模式自动关闭的行驶证据确认窗。证据（车速>3 / movingAt 90s 内 / READY）
 * 需持续这么久才真正落闸，防云端脏帧/缓存合并帧单次误触发。
 */
const DRIVE_OFF_CONFIRM_MS: number = 10 * 1000;
/**
 * ★ 2026-11-12（用户：「洗车模式开启后，判断到车辆行驶状态自动关闭，ble 蓝牙断开连接 10s 后也自动关闭」）：
 * 洗车/小憩模式的**断链自愈**窗口 —— 模式开着期间车机链路断开并持续这么久没回连，
 * 自动把模式关掉。
 *
 * 为什么与行驶自愈并存：行驶自愈只覆盖「人上车开走」；洗完车人直接走开、把车扔在
 * 洗车位（或手机蓝牙被掐），模式会一直挂着，回家再靠近车时**不会自动解锁**，
 * 且第二天上车开走前的一段路自动链仍静音。断开 10 秒是「人确实离开车边」的
 * 最低成本证据：洗车时人一直在车旁 2 米内，链路通常不会连续断 10 秒。
 *
 * ⚠ 只认「本次模式开启期间**连过**再断」：从未连上（车机休眠 / 手机蓝牙没开 /
 *   刚起守护还在建链）不算 —— 否则车不在跟前时一开模式就被自己的定时器关掉。
 */
const CAR_WASH_UNLINK_OFF_MS: number = 10 * 1000;
/**
 * ★ 2026-11-13：旧「单档复核」延时（12s）**已停用** —— 复核改成
 * `LOCK_VERIFY_STEPS_MS` 的 3s 首采 + 每 2s 共 5 次多档确认（见 verifyLockAfterChain）。
 * 常量保留只为让后来者看得到这段历史，不要再引用来判时序。
 */
/**
 * ★ 2026-11-10（用户：「动作结束『结算期』8s：清空 farStreak/窗口，期间不产生 far 迁移」）：
 * 每次自动动作（解锁/锁车）结束后的判远结算期。
 *
 * 由来：控车占用期里样本与概率窗口照常累积（v53 的设计），而解锁下发那 5~6 秒
 * 人还站在车边、信号却被身体遮挡/口袋补偿压下去 —— far 证据早已攒满，占用一释放
 * 就立刻兑现。今日实测「解锁后 2s / 5s / 9s / 30s / 32s / 46s 反手锁车」共 6 次。
 * 现在动作一结束就清空证据并静默这么久：真实走远只晚 8s 锁车（证据继续累积，
 * 到期立刻补锁），抖动则被彻底吃掉。
 */
const SETTLE_AFTER_ACTION_MS: number = 8 * 1000;
/* ★★★ 2026-11-15（用户：「反向间隔（锁→解）、（解→锁）改为『一个字不加』，反向还清冷却，
 *   同时删除相应设置项」）：原 `REVERSE_ACTION_GAP_MS`（15s，2026-11-10 引入）已删除。
 *   对齐安卓 3.23.69 —— 反向根本不设间隔，且反向时清掉同方向冷却（见 autoAction 里那段说明）。
 *   反向的安全性由既有护栏兜底：锁车方向有车况「已锁」跳过（两次锁车间隔已于 2026-11-15 删除）
 *   + 15 分钟静默期（总开关仍为关）；解锁方向有 near 多轮确认 + 5s 锁车确认窗。
 *   + 车况「已锁」跳过；解锁方向有 near 多轮确认 + 5s 锁车确认窗。
 */
/* ★ 1.88（移植群友稳定版 2026-10-27 解冻自愈层）：
 *   THAW_GAP_MS —— 主循环静默超过该值判定「刚从进程冻结中醒来」。冻结期间
 *   Date.now() 照走但定时器不触发、解冻后同一拍集中补跑，「两次主循环的间隔」
 *   是比任何系统事件都可靠的冻结信号；
 *   HEAL_MIN_GAP_MS —— 长时任务自愈尝试最小间隔（防解冻后集中补跑反复申请）。 */
const THAW_GAP_MS: number = 12 * 1000;
const HEAL_MIN_GAP_MS: number = 120 * 1000;
/**
 * ★ 2026-11-12：把「基础模式」任务升级回 CAR_KEY 子模式的最小间隔。
 *   升级 = stop + start，通知会闪一下；只有"后台重建出基础模式任务"这一种情况
 *   才需要，理论上一天也就几次。10 分钟节流是为了防「CAR_KEY 申请持续失败 →
 *   每次回前台都折腾一遍」的死循环。
 */
const TASK_UPGRADE_GAP_MS: number = 10 * 60 * 1000;
/**
 * ★ 2026-10-28（用户：「日志中的锁车动作改为自动锁车，解锁改为自动解锁，手动点击改为上锁/解锁」）：
 * 台账展示名按**触发来源**区分，不再一律用命令名：
 *   · 自动触发（走近/离开）→「自动解锁」「自动锁车」—— 一眼看出这是 App 自己干的；
 *   · 手动点按 → 沿用命令名「上锁」「解锁」—— 与按钮文案一致；
 *   · 其它动作（熄火/关车窗/闪灯…）保持 commandLabel。
 */
function logLabelFor(action: CarAction, trigger: string): string {
    if (trigger.indexOf('自动') === 0) {
        if (action === 'lock') {
            return '自动锁车';
        }
        if (action === 'unlock') {
            return '自动解锁';
        }
    }
    return commandLabel(action);
}
/**
 * ★ 2026-10-28（用户：「执行成功后括号里边的字不再显示」）：
 * 台账文案去协议噪音 —— 去掉「（0x24E5 code=1）」「（0x24E5 code=1，counter=2）」
 * 这类回执细节。运行日志（Logger）仍保留原文，诊断不受影响。
 */
function tidyLogText(s: string): string {
    if (!s) {
        return s;
    }
    return s
        .replace(/（0x24E5[^）]*）?/g, '')
        .replace(/\(0x24E5[^)]*\)?/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}
/**
 * 一次控车指令的执行结局（回传给 Web 桥 → H5 onCmd）。
 *
 * ★ 三态与 H5 onCmd 的判据严格对应（app.js:2794）：
 *   confirmed=false → 黄色「已下发，未确认」；uncertain=true → 黄色「指令已发出，未收到回执」；
 *   其余 ok=true → 绿色成功；ok=false → 红色失败（detail 里含"重新扫码"还会自动唤起扫码窗）。
 */
export interface ControlOutcome {
    ok: boolean;
    detail: string;
    via: string;
    confirmed?: boolean;
    uncertain?: boolean;
}
// ★ v52 控车结果通知：单调 id（不再取模循环）
// ★ v53 修复：旧实现 `BASE + (seq++ % 5)` 会让第 6 条覆盖第 1 条，
//   而回执是**异步完成**的（可能几秒后才发）—— 5s 内有多次回执完成时，
//   下拉栏里的结论顺序会与实际操作顺序不一致。现在改成单调递增 id（上限封顶 400），
//   保证每条通知都独立可见、顺序可追。
const RESULT_NOTIFICATION_ID_BASE = 100;
const RESULT_NOTIFICATION_ID_MAX = 400;
let resultNotifySeq = 0;
const CHANNEL_ID = 'qinl_ble_service';
const ALARM_CHANNEL_ID = 'qinl_lock_alarm';
const HEARTBEAT_MS = 30 * 1000;
/**
 * ★ 2026-10-17 定版：前台快档轮询上限（秒）。
 *   App 在前台时车况最多这个间隔一帧，车辆卡四胶囊（云在线/已锁车/已启动/空调）
 *   跟着云端真值走；退后台再回落到用户设置间隔 + 夜间窗，省电不受影响。
 *
 * ★ 2026-11-07（用户：「改第 1 条」= 前台 15s → 10s）：15 → **10**。
 *   对齐安卓 3.21.47 的前台刷新密度（前端 5s 问一次 + 原生 5s 缓存兜）。
 *   ⚠ **必须与 CloudController.STATUS_THROTTLE_MS 一起看**：那个闸从 12s 降到 8s，
 *     否则轮询排到 10s 一拍时会被 12s 闸挡掉一半，改了等于没改。
 *     现在的关系是「节流(8s) < 快档(10s)」，每一拍都能真取到云端。
 *   代价：前台请求量 +50%（12s→8s 闸）/ 帧率 +50%（15s→10s 帧）。
 *   仅前台生效；退后台走用户设置（默认 120s）与夜间 900s，功耗口径不变。
 *
 * ★★ 3.06.36（用户「前端轮询节拍与安卓对齐」）：10s → **5s**。
 *     安卓 `app.js` 就是 5 秒一拍（`syncCloudPoll` 的 setInterval = 5000ms），
 *     且它读的是 `STATUS_CACHE_MS(5s)` 缓存窗 ⇒ 稳态 = 每 5 秒真抓一次。
 *     本端配套把 `CloudController.STATUS_THROTTLE_MS` 也调到 5s，
 *     关系变成「节流(5s) ≤ 快档(5s)」，每一拍都能真取到云端（不再是"读缓存"）。
 *   ⚠ 这正是此前被明令"不动"的那块：本轮是用户明确要求对齐安卓才改。
 *     若现场 224 变密，把 `STATUS_THROTTLE_MS` 调回 8s 即可自动降频（轮询每拍读缓存）。
 *   后台：安卓原生侧是 60s 一拍（`BydLocal` 注释「本地直连每 5 秒（后台 60 秒）」），
 *     本端由 `desiredPollSec()` 的 BG_POLL_SEC 同步到 60s 上限。
 */
const FG_POLL_SEC: number = 5;
/** ★ 3.06.36：后台轮询上限（对齐安卓 60s；夜间 900s 档保留，那是本端独有的省电档）。 */
const BG_POLL_SEC: number = 60;
/**
 * ★ 2026-11-12（用户：「一起挪到 3 秒」）：前后台切换后「重建车况轮询」的合并窗口
 *   1500 → 3000ms，与回前台那次强制拉取（`MainAbility.onForeground` 的 3s）同拍。
 *
 *   原本 1.5s 的用意是「系统切前后台会连抛回调，1.5s 内抖回来就一次都不重建」，这条不变；
 *   改的理由是**两者必须同拍**：定时器若仍在 1.5s 落地，`startStatusTimer` 的 setInterval
 *   不立即执行 ⇒ 首拍落在 11.5s，与 3s 那拍只隔 8.5s（比设定 10s 密），而且 1.5s 这一刻
 *   正压在界面重建尾巴上（22:09 THREAD_BLOCK_6S 的 MemAllocator 窗口）。
 *   现在 3s 落地 ⇒ 首拍 13s，与 3s 那拍正好隔 10s，一拍不多一拍不少。
 *
 *   ⚠ 退后台也走这个窗口，所以降频会晚 3 秒生效（最多多打一拍前台快档，无害）。
 */
const POLL_RESTART_MERGE_MS: number = 3000;
/**
 * ★ 2026-11-13（P0-2）：判近瞬间并行云端预唤醒的节流间隔。
 *   预唤醒用 `force=true`（会把 224 冷却与空壳退避一起归零），连续触发等于绕过所有
 *   云端节流 —— 一次真实走近场景只需要一次，60s 足够，且不会与 3s 回前台强刷叠加。
 */
const PREWAKE_MIN_MS: number = 60 * 1000;
/** 广播样本新鲜期（对齐安卓 45s：车机约 30s 一帧广播，窗太短会让波形断流、判定冻结）。 */
// ★ 2026-10-17：广播帧新鲜期改为「波形采样调整」的 scan.advFallbackMs（默认 45s），
//   不再写死常量 —— 卡片上调多少，这里的口径就是多少。
// ★ 锁后复核改成**分段探测**（对应安卓 3.14.130 的演进版）：
//   原来只有一个 60 秒定时器 —— 用户点了锁车后要整整一分钟才知道成没成，
//   体验上等同于"没反应"。现在 1.5s / 4s / 12s / 30s 逐级加码：
//   真秒回的车机 1.5 秒就有结论；确实需要时间执行的（关窗联动）还有后面几档兜底，
//   一旦某档确认锁上立即收口，不再空等；全部档位走完仍未确认才告警。
// ★ 2026-11-15（用户「I3 与安卓对齐」）：复核节奏改成安卓口径 ——
//   联动链跑完后 **3s 首采、之后每 2s 一次共 5 次**（`RECHECK_FIRST_MS=3000` /
//   `RECHECK_GAP_MS=2000` / `RECHECK_SAMPLES=5`）。原来是 1.5/4/12/30s 四档，
//   给熄火留了 30s 的空等；安卓用 11s 一轮、失败步骤补发一次就收尾。
const LOCK_VERIFY_STEPS_MS: number[] = [3000, 5000, 7000, 9000, 11000];
/**
 * ★★ 2026-11-16：蓝牙动作回执（0x24E5）之后，0x3D 帧最多滞后多久仍按"旧帧"处理。
 *   门锁（0x07）与关窗都走这条容忍窗。
 *   0x3D 没有时间戳，车端上报滞后 3~8s 是常态（00:00:28 实测那条报"未锁"的帧，
 *   内容其实是 00:00:24 上锁**之前**的状态）。这 8s 内即使帧还报未锁，也认回执；
 *   超过 8s 帧仍报未锁 ⇒ 帧说了算（人真回来解锁，另有 lastUnlockOkAt 护栏兜底）。
 */
const ACTION_ACK_FRAME_GRACE_MS: number = 8000;
/**
 * ★ 2026-11-15（用户「A5 与安卓对齐」）：服务刚重建的静默期（安卓 `REBUILD_SILENT_MS=3000`）。
 *   重建瞬间的判定输入是断续的（扫描刚注册、链路刚恢复、状态刚从盘上读回来），
 *   这段时间里任何自动动作都不该执行 —— 判定照常跑，只是不下发。
 */
const REBUILD_SILENT_MS: number = 3000;
/**
 * ★ 2026-11-15（用户「D2 与安卓对齐」）：两次**成功**自动锁车的最小间隔
 *   （安卓 `scan.lockCooldownMs` 默认 60000，0=不限制）。
 *   防的是"两个判定路径各判一次，把锁车+熄火+关窗连做两遍"。
 */
const AUTO_LOCK_COOLDOWN_MS: number = 60 * 1000;
/**
 * ★ 2026-11-15（D5 完全移植安卓）：**云端动作冷却** 15s（安卓 `AUTO_ACTION_COOLDOWN_MS`）。
 *   只作用于「自动触发 + 实际走云端」那一条路：蓝牙是实时判定 + 状态门控，不需要冷却；
 *   云端一次下发要唤醒车机、还要吃配额，两次连发没有意义还会撞 224。
 *   安卓原注释同义（`BleScanService.kt:6633`）。
 */
const AUTO_CLOUD_COOLDOWN_MS: number = 15 * 1000;
// 未认车时主循环是 0.5s 一轮，窗口扫自身要跑 2s。若不节流就变成「扫 2s 停 0.5s」的准连续扫描，
// 完全失去"低功耗"意义。设为 8s：扫 2s + 歇 6s。
const WINDOW_SCAN_GAP_MS = 8 * 1000;
// 锁车失败告警：每 10s 响两声，直到确认锁上或用户停掉
const ALARM_RING_GAP_MS = 10 * 1000;
/** ★ v56：告警自熄上限——云端滞后时无限循环蜂鸣太扰人（19:28 实测连响不止）。 */
const ALARM_MAX_MS = 2 * 60 * 1000;
/**
 * ★ 2026-11-08（用户：「将控车卡片在通知栏的位置修改为图片中的位置」）：
 * 长时任务**子模式**开关 —— 它决定系统给这张「BYD 控车」常驻卡的分组与优先级。
 *
 *   true  = SUBMODE_CAR_KEY_NORMAL_NOTIFICATION（车钥匙专用卡）
 *           · 文案由系统给：「关闭卡片后无感车钥匙将失效」
 *           · 实测（本机 03:18 截图）系统会把它**置顶并标「优先」**
 *   false = SUBMODE_NORMAL_NOTIFICATION（普通长时任务卡，通用文案）
 *
 * 目标：让常驻卡落在通知栏的「更多通知」分组（用户给的图片位置），而不是抢占顶部。
 *
 * ⚠ 2026-11-08 03:24 实测结论（本机 HarmonyOS 7.0.0.111 / API 26，PLR-AL30）：
 *   切到 false 后，卡片**照样置顶、照样带「优先」标**，只有正文变成系统通用文案
 *   「正在运行蓝牙相关任务，删除通知后任务将停止」——
 *   ⇒ 置顶/优先是系统对**所有长时任务通知**的统一处理，与子模式无关；
 *   SDK 的 ContinuousTaskRequest 也只有 combinedTaskNotification / continuousTaskId，
 *   **没有**优先级或分组字段 → App 侧没有“把它降进更多通知”的接口。
 *   所以维持 true（车钥匙子模式）：位置一样，但文案说明了后果，比通用文案更贴场景。
 *   （用户图片里那张之所以在“更多通知”，是 10-30 的旧系统行为，系统升级后变成置顶了。）
 */
const CTASK_USE_CAR_KEY_SUBMODE: boolean = true;
// ★ 2026-10-25（保活加固）：长时任务 suspend/cancel 监听「模块级」注册标志。
//   实例级标志挡不住模块被多个 Ability 加载域各持一份单例 → 监听重复注册
//   （2026-10-25 实测同一秒 suspend 回调 3 次）。模块级只此一份，跨域生效。
let taskListenersRegistered = false;
// HarmonyOS NEXT(API 12+) 用 ACCESS_BLUETOOTH 取代了 BLUETOOTH_SCAN / BLUETOOTH_CONNECT / BLUETOOTH_ADVERTISE，
// 后三者在 SDK 预定义权限清单中不存在，写了会直接构建失败（00303221 Configuration Error）。
// 必须显式标注为 Permissions[]：requestPermissionsFromUser 收的是 Array<Permissions>
// （字符串字面量联合类型），写成 string[] 会类型不匹配。
const PERMS: Permissions[] = [
    'ohos.permission.ACCESS_BLUETOOTH',
    'ohos.permission.LOCATION',
    'ohos.permission.APPROXIMATELY_LOCATION',
];
class BleDaemonImpl {
    private ctx: common.UIAbilityContext | null = null;
    private engine = new ProximityEngine();
    private scanner = new BleScanner();
    // ★ 2026-10-09 v10：必须用 GattProbe.getInstance()（真单例）。
    //   此前 new GattProbe() 造出第二个实例：连接/认证跑在它身上，
    //   而 static getDevice()/getSendChar() 读的是类内私有 instance（僵尸）
    //   → 车控按钮永远拿不到 dev/send，解锁/锁车必然失败。
    private gatt = GattProbe.getInstance();
    // ★ v11（2026-10-09）：蓝牙控车通道从 BydBleKey（.so 占位，恒未就绪）
    //   换成 DkCarController —— DK 协议真机通关路径（布防认证 + sendCtrl）。
    private bleKey = new DkCarController();
    // ★ 2026-10-17 定版：改用全局单例 —— 守护线程的状态轮询、H5 手动控车
    //   （ControlChannel）、调试页三者共享同一份 lastStatus 缓存与限流冷却，
    //   避免「锁车已执行但卡片胶囊被另一实例的旧车况打回已启动」。
    private cloud = CloudController.shared();
    private userStopped = false;
    private isRunning = false;
    private actionBusy = false;
    /** ★ 2026-10-17：息屏取样本（H5 采样调整卡 swDiagKeep）。开 = 息屏/后台也持续记波形。 */
    private diagMode: boolean = Preferences.diagMode();
    /** 后台稀释采样时上一次落点时刻。 */
    private lastScopeBgAt: number = 0;
    /**
     * ★ 2026-11-15（用户「按 1→3 落地」）：上一次**下波形点**用的样本时刻。
     *   旧实现每 250ms 无条件 `ScopeRecorder.add`，而采样 500ms 一次 ⇒ 一半的点是
     *   "同一个读数的重复点"，曲线在视觉上就是一串小平台（同值密集点）。
     *   安卓 `BleScanService.kt:4829-4835` 只在 `newFrame && judged != null` 时下点 —— 这里对齐。
     */
    private lastScopeSampleAt: number = 0;
    /** 本拍判定所用样本的时刻（连接态读数 / 广播帧；波形下点用，见 lastScopeSampleAt）。 */
    private curSampleAt: number = 0;
    /** ★ 2026-10-17：最近一次目标车机**广播帧** RSSI / 时刻（波形与判定的第二数据源）。 */
    private advRssi: number = -100;
    private advAt: number = 0;
    /**
     * ★ fix87：GATT 已连接、但**连接 RSSI 读不出有效值**的起始时刻（0 = 正常）。
     *
     * 真机现象（用户：「蓝牙已绑定，显示等待车机广播，采不到样」）：
     *   GATT 连上（isConnected=true）后主循环按设计停掉扫描，此后波形只剩
     *   「连接 RSSI」一条数据源；可车机并不总是回 getRssiValue（认证未完成 /
     *   链路挂起时读到 100 这个无效哨兵）⇒ 无样本 ⇒ 波形空白。而扫描已停，
     *   广播兜底（advRssi）也断了，蓝牙页列表空着还显示「等待本车广播」。
     *   这里记下「连接读数断档」的起点，超过迟滞窗就把扫描重新拉起来兜底。
     */
    private connRssiMissAt: number = 0;
    /** 连接读数断档多久后恢复扫描兜底（ms）——留迟滞，避免单帧抖动反复起停扫描。 */
    private static readonly CONN_RSSI_MISS_MS: number = 6000;
    /**
     * ★★★ 2026-11-22（诊断包实证 `getRssiValue 2900099` 18 次/小时）：
     * 读取失败后这么久内，**判定改用扫描帧 RSSI**（连接读数不再当作"这一拍的好数据"）。
     * 取 2.5s ≈ 两个采样周期：单次毛刺只丢一拍，连续失败才切源，避免来回跳。
     */
    private static readonly CONN_RSSI_FAIL_GRACE_MS: number = 2500;
    /** ★ 2026-11-22：上一次「读数失败→扫描帧兜底」的上报时刻（日志 30s 去重）。 */
    private advFallbackLogAt: number = 0;
    /** ★ 3.06.48：判定源显式化的上一次状态键与上报时刻（对齐安卓「源=连接/广播」每 1s 一条）。 */
    private lastSrcKey: string = '';
    private srcLogAt: number = 0;
    /**
     * ★ 3.06.70：磁力闸门重算的上一次时刻。
     *   闸门输入（GATT 连上 / DK 就绪 / 信标裁决）是随时变的，而 `MagSense.refresh()` 原来只在
     *   「开关变化」「进程初始化」两处调用 —— 打开开关那一刻闸门没开就永远不采了。
     *   现场：21:19:42 打开「碰磁铁临时下车」→ 未开启（蓝牙未认证且信标未判车内）→ 碰磁铁毫无反应。
     */
    private magRefreshAt: number = 0;
    /** 目标车机的"当前信号"：连接 RSSI 优先，其次新鲜广播帧，都没有 → -100（无效）。 */
    advRssiNow(): number {
        if (this.gatt.isConnected()) {
            const r: number = this.gatt.getLastConnRssi();
            if (r >= -127 && r <= -1) {
                return r;
            }
        }
        if (Date.now() - this.advAt < ProximityConfig.ADV_FALLBACK_MS) {
            return this.advRssi;
        }
        return -100;
    }
    /** ★ v15 防重：上一次 runAction 的动作与时刻。 */
    private lastRunAction: string = '';
    private lastRunAt: number = 0;
    /** ★ v21 修复 3：最近一次解锁成功时刻（0=本次运行未解锁过）。
     *  护栏 2 的"解锁冷却"依据——自己刚开的车，车况缓存必然过时。 */
    private lastUnlockOkAt: number = 0;
    /**
     * ★ 2026-11-14（用户：「刚走开执行完自动锁车（蓝牙还连着）发现东西没拿，回去之后就会
     *   出现复核补锁」）：锁车复核的**作废代次**。
     *
     * 为什么不能只靠时刻比较（lastUnlockOkAt > since）：
     *   判据是"档醒来、拉完云端车况"那一刻评估的，评估通过到 `runAction('lock')` 真正发帧
     *   之间还有蓝牙队列排队 / 会话等待（实测 200~500ms，极端时更久）。解锁若落在这段里，
     *   0x07 还是会出去，把刚打开的车再锁上。
     *   ⇒ 改成"事件作废"：任何一次解锁成功（含手动、含云端）都 ++，复核每档醒来、
     *     以及**补锁发帧前**各比一次，变了就直接收手，不依赖任何时间窗。
     */
    private lockVerifyGen: number = 0;
    /** ★ 2026-11-13（P0-2）：上一次判近预唤醒云端的时刻（0 = 从未，节流见 PREWAKE_MIN_MS）。 */
    private lastPreWakeAt: number = 0;
    /** 最近一次**成功**自动锁车的时刻（★ 2026-11-15 起用于 60s 锁车间隔，见 AUTO_LOCK_COOLDOWN_MS）。 */
    private lastAutoLockOkAt: number = 0;
    /** ★ 2026-11-15（D5 完全移植安卓）：上次**云端**控车时刻（15s 动作冷却，跨重启有效）。 */
    private lastCloudActionAt: number = 0;
    /**
     * ★ 2026-11-15（用户「A5 与安卓对齐」）：服务刚重建的静默期截止时刻（0 = 不在静默期）。
     *   由 start() 写入，autoAction 入口检查（判定照常跑，只是不下发）。
     */
    private rebuildSilentUntil: number = 0;
    /**
     * ★ 2026-11-15（用户「D5 与安卓对齐」）：动作链**取消代次**。
     *
     *   安卓 `autoAction` 反向时 `activeActionJob?.cancel()` 真把协程杀掉；TS 杀不掉 Promise，
     *   所以用代次协作式取消：方向一反转就 ++，旧链在每个检查点（isSuperseded）发现自己
     *   的代次过期就立刻收手 —— 效果等价于"真取消"，而不是只靠 activeDir 比较。
     */
    private chainCancelGen: number = 0;
    /** ★ 2026-11-15（D2）：记「刚刚成功自动锁车」——内存 + **落盘**（安卓 `KEY_LAST_AUTO_LOCK_AT`）。 */
    private markAutoLockOk(): void {
        this.lastAutoLockOkAt = Date.now();
        Preferences.setAutoLockOkAt(this.lastAutoLockOkAt);
    }
    /** ★ 2026-11-15（D5）：每个方向各自最后一次开链时拿到的代次（与全局代次比不匹配即作废）。 */
    private chainGens: Map<string, number> = new Map();
    /**
     * ★ 2026-11-03：最近一次**成功**锁车的时刻（**手动 + 自动、蓝牙 + 云端全都算**）。
     *
     * 与 lastAutoLockOkAt 的区别：那个只记"自动触发"的锁车（冷却基准），
     * 这里记的是"车现在确实是锁着的"这个事实，供解锁方向「已解锁就跳过」判定 ——
     * 用户手动点过锁车、或用钥匙锁过，都意味着下一次走近应该照常解锁。
     */
    private lastLockOkAt: number = 0;
    /**
     * ★★ 2026-11-16（用户：「复核第 1 档认刚拿到的 0x24E5 蓝牙回执」）：
     * **蓝牙锁回执（0x24E5 cmdEcho=0x07 code=1）成功的时刻**，只在这里写 ——
     * 与 lastLockOkAt 严格分开：那个还包含"云端已受理"（unconfirmed 也算），
     * 不能拿来证明"车真的锁上了"。复核拿它当门锁证据，前提是回执之后没有更新帧。
     */
    private lastBleLockAckAt: number = 0;
    /**
     * ★★ 2026-11-16（用户：「车窗也认蓝牙关窗回执」）：**蓝牙关窗回执成功的时刻**。
     *   与门锁同一套判据：回执之后没有更新帧（或未过容忍窗）就按回执判「车窗已达成」，
     *   避免 00:03:37 那种「云端已受理关窗、帧还停在关窗前」被反复补发。
     */
    private lastBleWindowAckAt: number = 0;
    /**
     * ★★ 2026-11-16（用户：「熄火也放一档回执」）：**蓝牙熄火回执成功的时刻**。
     *   原来是「熄火只认云端新鲜帧，回执不算」（11-14 20:14:54 事故：0x24E5 code=1 只是受理）。
     *   现在放一档：回执后 ACTION_ACK_FRAME_GRACE_MS 内没有更新帧就按回执判已熄火；
     *   超过容忍期帧还报 READY ⇒ 帧说了算（真没熄火 → 走补发熄火）。
     */
    private lastBleStallAckAt: number = 0;
    /**
     * ★ 2026-11-10（用户：「洗车模式打开后，识别到车辆行驶状态自动关闭洗车模式」）：
     * 首次观测到行驶证据的时刻（0 = 当前无证据）。
     *
     * 为什么不"一帧命中就关"：云端偶发脏帧（车机休眠回停车前旧 speed、缓存合并帧）
     * 可能瞬时报出车速>3，洗车工位上被误关一次，人还以为开关自己坏了。
     * 所以要求证据**持续** DRIVE_OFF_CONFIRM_MS 才落闸 —— 主循环 2~5s 一拍，
     * 也就是连续 2~5 拍都见到行驶证据；真在开车/被拖走时这个延迟无感。
     */
    private carWashDriveSince: number = 0;
    /**
     * ★ 2026-11-12（用户：「…ble 蓝牙断开连接 10s 后也自动关闭」）：
     * 断链自愈的两个状态位。
     *   · carWashLinkUp —— 本次模式开启期间**是否连上过车机**。从没连过就不判断链
     *     （车机休眠 / 手机蓝牙没开 / 刚起守护还在建链时，一开模式就被关掉是荒谬的）；
     *   · carWashUnlinkSince —— 首次观测到「连过、现在断了」的时刻（0 = 没在断链状态）。
     * 模式关闭时两者一起清零，下次开模式重新累积。
     */
    private carWashLinkUp: boolean = false;
    private carWashUnlinkSince: number = 0;
    /**
     * ★ 2026-11-03 起为「临时下车一次性模式」配套；2026-11-14 随口径调整改为「只上锁」软静默。
     *
     * 场景：临时下车 → 人走开（只锁车，不熄火/不关窗）→ 走回（解锁成功，开关自动关闭）。
     *   这时人往往还在车边走动/装东西，RSSI 极易再抖出一个「远离」。
     *   开关若此刻立刻失效，下一次「远离」就走完整三件套 = **刚回来就被熄火/关窗**。
     *   所以自动关闭后留 90s 软静默：这段时间内的离开判定照常走，发一条锁车，
     *   但**不熄火、不关窗**（与临时下车本体同口径）。
     * 只作用于「临时下车」这条链路，普通自动锁车一秒都不变。
     */
    private tempParkGraceUntil: number = 0;
    /** ★ 2026-10-17：本轮回执核对是否已撞到 224（撞了就停止绕过节流，避免放大风控）。 */
    private receiptThrottled: boolean = false;
    private lastTickAt = 0;
    /** ★ 1.90：最近一次「刚从冻结中解冻」的时刻（扫描判死冷却用）。 */
    private lastThawAt = 0;
    /** ★ v55：标定生效日志只打一次的标记。 */
    private calLogDone = false;
    private lastWindowScanAt = 0;
    /** ★ 2026-11-17（对齐安卓 3.23.98 `SPARSE_TRIGGER_MS`）：直连不 LIVE 且这么久没有本车帧 ⇒ 起稀疏采样档。 */
    private static readonly SPARSE_TRIGGER_MS: number = 15000;
    /** 「稀疏采样已启动」日志限频水位（安卓同款 60s；否则主循环每 0.5s 一条把日志打爆）。 */
    private lastSparseLogAt = 0;
    /**
     * ★ v53：最近一次收到车机下行帧的时刻（epoch ms，0=从未）。
     * BOOTSTRAP 判远的三条件之一 ——「车机在线且链路真实」的客观证据。
     * 不能用"连接状态"代替：连接活着但车机休眠时同样不会有帧。
     */
    private lastFrameAt = 0;
    /** ★ v53：暂停态主动扫描的防抖时刻（避免反复拉起扫描）。 */
    private lastSuspendScanAt = 0;
    private mainTimer: number | null = null;
    private watchdogTimer: number | null = null;
    private lockVerifyTimer: number | null = null;
    private statusTimer: number | null = null;
    /** 前后台切换的「延迟重建」句柄（一个合并窗口内多次切换合并为一次重建，避免丢拍）。 */
    private pollRestartTimer: number | null = null;
    /** 当前车况轮询定时器实际生效的间隔（秒，0=未开启）；间隔未变时**不重建**定时器。 */
    private statusSec: number = -1;
    private alarmTimer: number | null = null;
    private alarmStopTimer: number | null = null;
    private alarming = false;
    // 动作链互斥 / 最新意向覆盖
    private activeDir = '';
    private activeJob: Promise<void> | null = null;
    /** 用户是否正打开「附近设备」列表——开着时主循环让位给持续扫，避免两个扫描器互相覆盖回调。 */
    private pickerOpen = false;
    /** ★ 1.74：扫描命中日志降噪（同一台设备 30s 内只记一行）。 */
    private lastHitDev: string = '';
    private lastHitLogAt: number = 0;
    init(ctx: common.UIAbilityContext): void {
        this.ctx = ctx;
        Preferences.init(ctx);
        // ★ 2026-10-27：锁车动作三件套的一次性播种（1.62 删过该功能，设备上可能残留空值）
        Preferences.seedLockStepsOnce().catch((e: Error) => {
            Logger.add('[设置] 锁车动作播种失败：' + e.message);
        });
        Logger.setFilePath(ctx.filesDir + '/app.log');
        // ★ 1.75：提示音通道注入（解锁/锁车播 rawfile 官方 mp3 要用 resourceManager）
        SoundPlayer.init(ctx);
        // ★ v53：结构化诊断日志。★ v56d 起改为**常开**（用户决定）——不再读开关，
        //   守护每次启动都自动记录，随时可 hdc 拉取离线复盘；UI 开关已删。
        //   取证纪律不变：只打键名与数值枚举（见 Forensics.ts 头注释），无敏感值。
        // ★ 1.74 降噪（仍常开，只是不再写爆）：TICK 由 4 行/秒降为 1 行/秒（状态切换必记），
        //   TICK 不再双写进 app.log，CSV 超 8MB 滚动成 forensics.1.csv。
        Forensics.setup(ctx.filesDir, true);
        CmdLogStore.init(ctx);
        RssiRecorder.init();
        BleDownlink.init(ctx);
        initWidgetBridge(ctx);
        // ★ 2026-10-23：autoAction 改为 async（临时下车豁免需要现拉一次真实车况，见下），
        //   回调里 fire-and-forget + 兜异常，避免未处理 rejection。
        this.engine.onNear = () => { this.autoAction('unlock').catch((e: Error) => { Logger.add('[自动动作] 异常：' + e.message); }); };
        this.engine.onFar = () => { this.autoAction('lock').catch((e: Error) => { Logger.add('[自动动作] 异常：' + e.message); }); };
        // ★ v50：启动兜底推送 —— 系统定时刷新是 30 分钟档，冷启动先把缓存里的
        //   最近车况推给已添加的卡片（无卡片/无缓存时静默跳过）。
        pushWidgetsOnLaunch(ctx);
        Logger.add('后台守护初始化完成');
    }
    /** 按设置决定是否自动起守护（MainAbility.onForeground 调用）。 */
    autoStartIfEnabled(): void {
        // ★ 2026-11-16：磁力/信标的注入点必须在守护起来**之前**挂好 ——
        //   否则开关已开但传感器/判据没接，用户先看到的是"开了没反应"。
        this.bindMagicSenses();
        if (!Preferences.autoStartEnabled()) {
            Logger.add('已关闭自动启动，等待手动开启守护');
            return;
        }
        this.ensureStarted();
    }
    /**
     * ★ 2026-11-16（用户：「磁力跟信标从安卓源码中移植」）：四个注入点，幂等，每次调用都重挂。
     *
     *   ① `MagSense.gate / gateText`：磁力**采样省电闸门**，逐条对齐安卓 3.24.00
     *      `InCarProbe.magGateOpen()`：`isLive()`（蓝牙已认证、能直发控车帧）或
     *      `beaconVerdict()=="in"`（信标判在车内，**不看**车内外拦截开关）。
     *      本端 `isLive()` 的等价物 = `magLive()`（GATT 已建链 + DK 密钥就绪）。
     *      ⚠ 已弃用旧口径 `carSignalFresh()`——那是安卓 `isConnected()` 那一档（"连上都算"），偏松。
     *   ② `MagSense.beaconInCar / beaconWhy`：碰磁铁时"手势让位给临停"的分流依据。
     *   ③ `MagSense.onGesture`：真正发动作。走 `manualControl`（手动语义）——
     *      磁力是用户**主动**碰出来的意图，不该被"车内抑制"（那是拦自动判据的）挡住；
     *      但行驶中拦截照常生效（`manualControl` 自带，安全）。
     *   ④ `MagSense.refresh()`：按当前开关决定要不要立刻开传感器。
     */
    /**
     * ★ 2026-11-16（M5）：安卓 `BleDirectSession.isLive()` 的本端等价 ——
     *   「能直发控车帧」的链路态：GATT 已建链 **且** 本次会话 DK 密钥已就绪。
     *   安卓的反面参照是 `isConnected()`（注释明写"连上即可、不要求已认证"），
     *   所以磁力闸门只能按本方法判，不能拿"收到过广播/连上就行"来凑。
     */
    private magLive(): boolean {
        try {
            if (!this.gatt.isConnected()) {
                return false;
            }
            return this.bleKey.isReady();
        }
        catch (e) {
            return false;
        }
    }
    private bindMagicSenses(): void {
        MagSense.gate = (): boolean => {
            // ★ 2026-11-16（用户：「M5 与安卓对齐」）逐条对齐 `InCarProbe.magGateOpen()`（3.24.00 L1244-1253）：
            //   ① 蓝牙**已认证**（安卓 `BleDirectSession.isLive()` = enabled && phase==LIVE && 未在暂停期）
            //      ⇒ 本端等价 = GATT 已建链 **且** 本次会话 DK 密钥已就绪（"能直发控车帧"）；
            //   ② 信标判在车内（安卓 `beaconVerdict()=="in"`）—— **不看**「车内外拦截」开关，
            //      那个管的是"拦不拦动作"，采不采磁力是省电问题，两件事不能混。
            //   旧实现用 `carSignalFresh()`（扫到车机帧 60s 内）—— 那是安卓 `isConnected()` 那一档
            //   （"连上都算"），拿来开磁力闸门偏松，已按用户要求换掉。
            return this.magLive() || BeaconSense.verdict() === 'in';
        };
        MagSense.gateText = (): string => {
            if (MagSense.isSuspended()) {
                return '休眠中';
            }
            if (this.magLive()) {
                return '蓝牙已认证';
            }
            return BeaconSense.verdict() === 'in' ? '信标判在车内' : '蓝牙未认证且信标未判车内';
        };
        MagSense.beaconInCar = (): boolean => BeaconSense.inCar();
        MagSense.beaconWhy = (): string => BeaconSense.guardWhy();
        /* ★ 2026-11-22（对齐安卓 3.24.72）：磁力手势的"手机在不在车边"读数。
           真源用连接态 RSSI（HCI 层，不需要认证、不占扫描配额，安卓那边也是这条）；
           无效值 `INVALID_RSSI=100` 归成 **0 = 没有样本**，交给 MagSense 放行。 */
        MagSense.rssiNow = (): number => {
            let r: number = 0;
            try {
                r = this.gatt.getLastConnRssi();
            }
            catch (e) {
                r = 0;
            }
            return (r > -1 && r < 10) ? r : 0;
        };
        // ★ 3.06.14（对齐安卓 3.24.37）：磁力分流要知道"信标到底判出了什么"——
        //   判不出（扫描没就绪）时不能再让手势随便锁/解锁，改走安全动作优先。
        MagSense.beaconVerdict = (): string => BeaconSense.verdict();
        // ★ 2026-11-16（B1）：信标看门狗"重建一路扫描"的出口（安卓 L688-704）。
        BeaconSense.rebuildScan = (): boolean => this.scanner.restartForBeacon();
        // ★ 2026-11-17（对齐安卓 `BleDirectSession.lastAliveAt`）：连接态也算"车在附近"的活证据。
        //   ⚠ 用 isConnected()（不是 isLinkUsable()）：刚连上、服务还没发现时车就在旁边，
        //     这个时刻恰恰最需要判据继续收数；链路可用与否由控车那条路自己把关。
        BeaconSense.linkFresh = (): boolean => this.gatt.isConnected();
        // ★ 2026-11-17（对齐安卓 `statusJson` 的 `bcnScanOn = bgScanning`）：判据"需要扫" ≠ "真的在扫"。
        //   安卓能区分「常驻运行中」和「未运行 —— 检查蓝牙/权限」；本端补上真实的注册状态。
        BeaconSense.scanAlive = (): boolean => this.scanner.isRegistered();
        // ★ 2026-11-17（建链优先）：GattProbe 发起 connect 前把扫描让出来，避免 LOW_POWER
        //   稀疏档把连接交握窗口挤掉（诊断包 21 代 gen 全停在 state=1 的直接对策）。
        // ★★★ 2026-11-22 停用（对齐安卓 3.24.67 的连接拓扑）：安卓 `connectGatt` 与扫描交给
        //   同一个系统栈排队，两者**并行** —— 现场 9 分钟 RSSI 往返 4~16ms、扫描 3.6Hz 同时跑。
        //   鸿蒙侧 11-17 之后已按 1116 口径撤回稀疏档（未连时一律 LOW_LATENCY 常驻），
        //   连接交握不会再被低占空比窗口挤掉，所以这里**不再调用** suspendForConnect；
        //   注入保留只为兼容旧调用点，不要再接回（接了就是"扫描与建链互斥"，与安卓相反）。
        this.gatt.holdScanForConnect = (ms: number): void => this.scanner.suspendForConnect(ms);
        this.gatt.releaseScanAfterConnect = (why: string): void => this.scanner.resumeAfterConnect(why);
        // ★ 3.06.48：连接拓扑一句话（对齐安卓 3.24.67 的四条结构口径），进程启动时留证。
        Logger.add('[通道] 活链路=1（单探针）｜目标池=多路台账（真身认车、跟脸见 [发射器]）'
            + '｜扫描与建链并行（未连 LOW_LATENCY 常驻；连上且读数健康才停扫）'
            + '｜槽=连接/扫描两条（安卓的托管通道鸿蒙没有）');
        MagSense.onGesture = (dir: string, hit: number): void => {
            // ★ 2026-11-16（M3）对齐安卓两处 `BleDirectSession.isLive()` 判定
            //   （`BleScanService.kt` L6663-6668 命中后一次、L6725-6734 `autoAction(fromMag)` 再判一次）：
            //   磁力是**本地推断**，只允许蓝牙；未直连就放弃，绝不回落云端
            //   —— 安卓 3.23.10 定案，用户在磁铁边碰一下不该惊动云端下发指令。
            const want: string = dir === 'unlock' ? '解锁' : '上锁';
            if (!this.gatt.isConnected()) {
                // ★ 3.06.25（第 3 条·哨兵预升）：碰磁铁是**明确意图**，但链路还没建好。
                //   旧实现直接"跳过"—— 用户碰了一下，什么都没发生（正是"没反应"的手感）。
                //   现在先用哨兵把链路催起来（升档 + 近场窗 + 当场建链），2.5s 内连上就照常下发；
                //   仍连不上才判失败（仍不回落云端，磁力语义不变）。
                Logger.add('[磁力手势] 蓝牙未直连 → 哨兵催建链（最多等 2.5s）· 命中 '
                    + hit + ' μT → ' + want);
                this.scanner.ensureContinuous(this.onScanHit);
                this.gatt.noteNearSentinel('磁力手势');
                setTimeout((): void => { this.runMagGesture(dir, hit, want, true); }, 2500);
                return;
            }
            this.runMagGesture(dir, hit, want, false);
        };
        MagSense.refresh();
    }
    /**
     * ★ 3.06.25：磁力手势的实际下发（拆出来是为了"先等链路建好再发"）。
     * @param waited true = 已经等过 2.5s 哨兵窗口（失败文案要区分）
     */
    private runMagGesture(dir: string, hit: number, want: string, waited: boolean): void {
        if (!this.gatt.isConnected()) {
            Logger.add('[磁力手势] ' + (waited ? '等了 2.5s 仍未连上' : '蓝牙未直连')
                + ' → 放弃（磁力只允许蓝牙，不回落云端）· 命中 ' + hit + ' μT → ' + want);
            return;
        }
        const act: CarAction = dir === 'unlock' ? 'unlock' : 'lock';
        Logger.add('[磁力手势] 碰磁铁 ' + hit + ' μT → 下发' + want
            + (waited ? '（哨兵催连后成功建链）' : '') + '（手动语义，不受车内抑制拦）');
        this.manualControl(act, (o: ControlOutcome): void => {
            Logger.add('[磁力手势] ' + want + (o.ok ? '成功' : ('失败：' + o.detail)));
        });
    }
    /** ★ 1.87：守护是否已在本进程初始化（扩展复活通道判断要不要最小引导）。 */
    isInited(): boolean {
        return this.ctx !== null;
    }
    /** ★ 3.06.14：守护现在到底跑没跑（界面只读用 —— 示波器"停采原因"要它）。 */
    isRunningNow(): boolean {
        return this.isRunning;
    }
    /**
     * ★ 1.87（用户：「修改为自动恢复守护」）WorkScheduler 扩展复活通道。
     *
     * 背景（2026-10-30 真机取证）：BLE 断连 → CAR_KEY 长时任务 suspend → 宽限窗
     * 耗尽任务被取消 → 系统终止 Ability → 进程被杀，通知授权未开时整夜躺尸；
     * 即便授权已开，「一键恢复」也要用户手点。扩展与 UIAbility 同模块默认同进程，
     * work 到期拉起进程执行 onWorkStart 时**直接把守护拉起来**（无需用户操作）：
     *   - 主进程被杀 → 全新单例（isInited=false）：调用方先做最小引导，这里
     *     ensureStarted = 完整复活；
     *   - 进程活着但守护僵死（isRunning=true 而心跳陈旧，冻结后扫描器被系统掐死）
     *     → 软重启定时器与扫描。⚠ 不走 teardown：不注销自愈 work、不取消云端队列，
     *     只重建循环；
     *   - 复活动作任何一步失败都不抛（扩展进程内崩了会连累 work 回调）。
     * 调用方（GuardWorkScheduler）已做过 GuardStore/Preferences 初始化与心跳判死。
     */
    reviveNow(): void {
        this.userStopped = false;
        if (this.isRunning) {
            Logger.add('[自愈] 心跳陈旧但守护仍在跑 → 软重启（疑似冻结后扫描器被掐）');
            if (this.mainTimer !== null) {
                clearInterval(this.mainTimer);
                this.mainTimer = null;
            }
            if (this.watchdogTimer !== null) {
                clearInterval(this.watchdogTimer);
                this.watchdogTimer = null;
            }
            if (this.lockVerifyTimer !== null) {
                clearInterval(this.lockVerifyTimer);
                this.lockVerifyTimer = null;
            }
            if (this.statusTimer !== null) {
                clearInterval(this.statusTimer);
                this.statusTimer = null;
            }
            this.statusSec = -1;
            if (this.pollRestartTimer !== null) {
                clearTimeout(this.pollRestartTimer);
                this.pollRestartTimer = null;
            }
            try {
                this.stopLockAlarm();
            }
            catch (e) { /* ignore */ }
            try {
                this.gatt.stop();
            }
            catch (e) { /* ignore */ }
            try {
                this.scanner.stopContinuous();
            }
            catch (e) { /* ignore */ }
            try {
                MicroSwitch.stop();
            }
            catch (e) { /* ignore */ }
            this.isRunning = false;
            AppState.daemonRunning = false;
        }
        Logger.add('[自愈] 自动恢复守护…（WorkScheduler 复活通道，无需用户操作）');
        Forensics.task('revive', true);
        this.ensureStarted().catch((e: Error) => {
            Logger.add('[自愈] 复活失败：' + e.message);
        });
        // 立即续心跳（beat 会把 running=true 一并写入），防下一个 work 周期误判
        GuardStore.beat();
    }
    /**
     * ★ 1.74：回前台时的"重新武装"（MainAbility.onForeground 调用）。
     *
     * 为什么需要：切前后台是系统掐扫描的高发点 —— 旧实现只有 50s 一级看门狗，
     * 掐掉后要 50s 才发现，体感是「回到 App 走到车边没反应」。
     * 这里起一个 6s 预热窗（扫描无回调即判卡住并重建），同时把建链退避清零
     * （人刚打开 App，多半正准备用车，不该让省电退避挡着）。
     */
    onAppForeground(): void {
        this.scanner.armWarmup();
        this.gatt.noteCarNearby();
        // ★ 2026-11-12（鸿蒙 7.0 适配）：前台是唯一「必定申请成功」的窗口，顺手巡检长时任务。
        this.inspectTaskOnForeground();
    }
    /**
     * ★ 2026-11-12（鸿蒙 7.0 / API 26）：回前台巡检长时任务真值。
     *
     * 7.0 的硬规则（真机实证：Mate 70 Pro · app.log 19:41:55 →
     * `9800005 The continuous task are not allowed to be applied on background`）：
     * **后台不允许新建带子模式的长时任务**。任务一旦在后台丢掉，后台那几条自愈路径
     * （取消后 30s 补申请 / 解冻自愈 / 暂停态重申）全都只能退化到老接口，
     * 而 suspend 宽限窗一过，连老接口都可能被拒。前台是唯一"必定能申请成功"的时机，
     * 所以每次切回前台都把任务真值查一遍 —— active=0 立刻补，不等下一轮后台自愈。
     *
     * 静默策略：正常（有 active 任务）时一行日志都不打，避免每次切 Tab 都刷屏；
     * 只有发现异常才记录。60 秒节流，防 onForeground 被连抛（权限弹窗、点通知、
     * 从桌面转场）时反复查。
     */
    private async inspectTaskOnForeground(): Promise<void> {
        if (!this.ctx || !this.isRunning)
            return;
        const now: number = Date.now();
        if (this.lastFgTaskCheckAt > 0 && now - this.lastFgTaskCheckAt < 60 * 1000)
            return;
        this.lastFgTaskCheckAt = now;
        try {
            const list: backgroundTaskManager.ContinuousTaskInfo[] = await backgroundTaskManager.getAllContinuousTasks(this.ctx, true);
            let active: number = 0;
            let suspended: number = 0;
            for (const t of list) {
                if (t.suspendState) {
                    suspended = suspended + 1;
                }
                else {
                    active = active + 1;
                }
            }
            if (active > 0) {
                // ★ 2026-11-12（用户：「通知文案恢复，关闭卡片后无感车钥匙将失效」）：
                //   任务活着，但可能是后台重建出来的「基础模式」——顺手升级回 CAR_KEY 子模式，
                //   通知文案与置顶位一起恢复。失败也不影响任务本身（startContinuousTask 内部有回退）。
                await this.tryUpgradeTaskToCarKey(list);
                return;
            }
            Logger.add('[长时任务] 前台巡检：active=0（suspended=' + suspended +
                '，共 ' + list.length + ' 条）→ 趁前台补申请');
            this.lastHealAt = now;
            await this.applyTaskIfNone('前台巡检', true);
        }
        catch (e) {
            Logger.add('[长时任务] 前台巡检查询失败：' + (e as Error).message);
        }
    }
    /**
     * ★ 2026-11-12（用户：「通知文案恢复『关闭卡片后无感车钥匙将失效』」）：
     * 把「基础模式」长时任务升级回 CAR_KEY 子模式。
     *
     * 为什么需要：7.0 不允许在后台用新接口带子模式申请（9800005），所以后台自愈只能
     * 落老接口 —— 任务能活，但通知退化成通用文案「正在运行蓝牙相关任务，删除通知后
     * 任务将停止」，也不再置顶。回前台是唯一能重新申请 CAR_KEY 的时机。
     *
     * 为什么必须 stop + start：CAR_KEY 子模式**不支持** `updateBackgroundRunning`
     * 更新（官方注释写明），只能停掉重来。
     *
     * 三道保险：
     *   ① `taskUpgrading` 标志 —— 主动 stop 同样会抛 cancel 回调，不挡住的话回调里
     *      的「30s 后补申请」会与本流程撞车（叠任务或踩掉刚建好的那条）；
     *   ② 流程结束后 8 秒才复位标志 —— cancel 回调可能晚到；
     *   ③ 3 秒后查真值兜底 —— 万一 CAR_KEY 与老接口双双失败（任务归零），由
     *      `applyTaskIfNone` 补一条回来，绝不把保活搞丢。
     *
     * 判定依据：`backgroundSubModes` 为空数组 = 老接口建的（没带子模式）。
     * 只要有一条带子模式就认为已达标，直接返回 —— 升级成功后不会再来第二次。
     */
    private async tryUpgradeTaskToCarKey(list: backgroundTaskManager.ContinuousTaskInfo[]): Promise<void> {
        if (!this.ctx || !CTASK_USE_CAR_KEY_SUBMODE || !AppState.appForeground) {
            return;
        }
        const now: number = Date.now();
        if (this.lastUpgradeAt > 0 && now - this.lastUpgradeAt < TASK_UPGRADE_GAP_MS) {
            return;
        }
        let plainId: number = -1;
        let seen: string = '';
        for (const t of list) {
            if (t.suspendState) {
                continue;
            }
            const subs: string[] = t.backgroundSubModes;
            seen = seen + '[id=' + t.continuousTaskId + ' subs=' +
                (subs.length === 0 ? '空' : subs.join('/')) + ']';
            if (subs.length === 0 && plainId < 0) {
                plainId = t.continuousTaskId;
            }
        }
        if (plainId < 0) {
            return;
        }
        this.lastUpgradeAt = now;
        this.taskUpgrading = true;
        Logger.add('[长时任务] 前台升级：发现基础模式任务 id=' + plainId + '（现场 ' + seen +
            '）→ 停掉，改用 CAR_KEY 重新申请');
        try {
            await backgroundTaskManager.stopBackgroundRunning(this.ctx, plainId);
        }
        catch (e) {
            Logger.add('[长时任务] 前台升级：停止基础任务失败，保持现状：' + (e as Error).message);
            this.taskUpgrading = false;
            return;
        }
        await this.startContinuousTask();
        Logger.add('[长时任务] 前台升级完成（通知文案应恢复为「关闭卡片后无感车钥匙将失效」）');
        setTimeout((): void => {
            this.taskUpgrading = false;
        }, 8000);
        // 兜底：两条申请路径都失败时任务会归零，必须补回来
        setTimeout((): void => {
            this.applyTaskIfNone('升级后校验').catch((e: Error): void => {
                Logger.add('[长时任务] 升级后校验异常：' + e.message);
            });
        }, 3000);
    }
    /**
     * ★ 2026-11-09（用户：「息屏分支：亮屏瞬间清退避、立刻催一次连接」）：
     * 屏幕点亮 → 清建链退避 + 当场催一次连接（见 GattProbe.noteScreenOn）。
     *
     * 与 onAppForeground 分开：回前台是"整个 App 被切回来"（可能只是切了个 Tab），
     * 亮屏是"人把手机拿出来了"，两者都可能单独发生（应用在前台时灭屏再亮屏不触发
     * onForeground），所以必须各自接一遍。扫描预热窗一并武装：亮屏也是系统掐扫描的高发点。
     */
    onScreenOn(): void {
        if (!this.isRunning)
            return;
        this.scanner.armWarmup();
        // ★ 3.06.25（第 3 条）：亮屏是最便宜的"人在往车走"证据 —— 直接升到 LOW_LATENCY，
        //   并让 GattProbe 开近场窗（在途宽限 9s）+ 当场发起一次建链。
        //   ⚠ 只在未连上时升档：连着时停扫省电的旧口径不变。
        if (!this.gatt.isConnected()) {
            this.scanner.ensureContinuous(this.onScanHit);
        }
        this.gatt.noteScreenOn();
        this.gatt.noteNearSentinel('亮屏');
    }
    /** 当前控车通道说明（UI 展示）。★ 显示仲裁结果与原因，不再笼统报"蓝牙直控"。 */
    channelHint(): string {
        const d = ControlChannel.decide();
        if (d.id === 'none')
            return '无通道';
        // 有备用通道时明确提示"蓝牙不通会自动落云"，让用户知道容错存在
        return d.fallbackId !== null ? d.label + '（不通则落云）' : d.label;
    }
    /** 仲裁详情（通道 + 原因 + 是否可回落），供设置页/蓝牙页解释。 */
    channelDetail(): string {
        const d = ControlChannel.decide();
        return d.label + '：' + d.why;
    }
    /**
     * 登录比亚迪官方云并刷新车况（设置页调用）。
     * 返回提示文案（成功/失败原因）。
     */
    async loginAccount(): Promise<string> {
        const msg: string = await this.cloud.loginAndRefresh();
        if (msg.startsWith('登录成功')) {
            // 车况已由loginAndRefresh 推给 AppState，这里补推一次确保 UI 刷新
            this.pushState();
            this.refreshNotification();
        }
        return msg;
    }
    /** 退出登录。 */
    logoutAccount(): void {
        this.cloud.logoutAccount();
    }
    async ensureStarted(): Promise<void> {
        if (this.userStopped)
            return;
        if (this.isRunning)
            return;
        // 申请权限（缺权限扫描/连接会失败，但流程不阻塞）
        await this.requestPerms();
        await this.startContinuousTask();
        // ★ 1.88（移植）：蓝牙适配器开关监听——关/开蓝牙的冻结-解冻循环辅助自愈路径
        this.watchBtState();
        this.isRunning = true;
        AppState.daemonRunning = true;
        // ★ 2026-11-15（用户「A5 与安卓对齐」）：服务刚重建 ⇒ 3s 内不执行任何自动控车。
        this.rebuildSilentUntil = Date.now() + REBUILD_SILENT_MS;
        Logger.add('[守护] 服务刚重建 → ' + (REBUILD_SILENT_MS / 1000) +
            's 内不执行自动控车（判定照常跑，动作静音）');
        // ★ 2026-11-15（用户「D2 未落盘，恢复对齐安卓端」）：把跨重启状态从偏好读回来 ——
        //   安卓这三项都在 `statePrefs` 里，进程重启后 60s 锁车间隔 / 15s 云端冷却仍然有效。
        this.lastAutoLockOkAt = Preferences.autoLockOkAt();
        this.lastCloudActionAt = Preferences.lastCloudActionAt();
        if (this.lastAutoLockOkAt > 0 || this.lastCloudActionAt > 0) {
            const lockS: number = this.lastAutoLockOkAt > 0
                ? Math.floor((Date.now() - this.lastAutoLockOkAt) / 1000) : -1;
            const cloudS: number = this.lastCloudActionAt > 0
                ? Math.floor((Date.now() - this.lastCloudActionAt) / 1000) : -1;
            Logger.add('[守护] 读回跨重启状态：上次成功锁车=' +
                (lockS >= 0 ? lockS + 's 前' : '无') + '，上次云端控车=' +
                (cloudS >= 0 ? cloudS + 's 前' : '无') + '，已上报状态=' +
                (Preferences.lastReportedState().length > 0 ? Preferences.lastReportedState() : '无'));
        }
        // ★ 1.74：起守护即武装 6s 预热窗（扫描刚注册，若系统没真启动要在 6s 内发现）
        this.scanner.armWarmup();
        // ★ 2026-10-27（用户：「删除断连 30s 自动锁车设置项」）：
        //   断连锁车触发（30s 计时 + 闩锁 + 驻留复位）已整体移除。断连回调现在只做两件事：
        //   断连时：常连模式下立即恢复扫描（受限机型不让扫描停太久）；回连时撤掉长时任务暂停提醒。
        //   离开自动锁车只走 RSSI 判远一条路径（ProximityEngine，概率窗口 + 连续 N 轮）。
        if (!this.connHookInstalled) {
            this.connHookInstalled = true;
            this.gatt.onDisconnected = (): void => {
                // ★ 2026-11-09 夜（用户：「锁位有效期改成连接期间一直有效，断开才清」）：
                //   0x3D 是事件驱动（静止时长时间无帧），连接期间最后一帧一直有效；
                //   断开就作废 —— 断链期间车可能被钥匙改了状态。
                Frame3dProbe.noteLinkDown();
                // ★ 2026-11-15：原这里调 `onDisconnectFastRecover()`（常连模式专属的快恢复），
                //   随常连模式一起删除 —— 断链扫描恢复交给主循环既有路径。
                // ★ 1.90 功能②：断连 → 若在后台则停轮询（按此刻应有效隔重建，后台+未连接=0）
                this.applyStatusPolling(true);
            };
            this.gatt.onConnected = (): void => {
                // ★ 2026-11-09 夜：开一个新"连接窗口"——上一连接留下的槽位不再采信，
                //   本连接收到的第一条有效 0x3D 才开始算数（`Frame3dProbe.frameUsable`）。
                Frame3dProbe.noteLinkUp();
                // ★ 2026-11-17（对齐安卓）：连接建立 = 车就在旁边 ⇒ 刷新信标判据的"车钥匙信号新鲜度"。
                //   安卓这一格由 `readRemoteRssi` 成功回调维持（`BleDirectSession.lastAliveAt`），
                //   本端没有等价回调，就用"连接成立"这件事本身（车机连着 = 一定在射频范围内）。
                try {
                    BeaconSense.carAliveByLink();
                }
                catch (e) { /* 不阻塞建链 */ }
                // ★ 2026-10-25：回连 = 长时任务从暂停态自动恢复 → 撤掉暂停提醒通知
                this.clearSuspendAlert('蓝牙已回连，长时任务恢复');
                // ★ 1.90 功能②：回连 → 恢复后台轮询（按此刻应有效隔重建）
                this.applyStatusPolling(true);
            };
            Logger.add('[守护] 蓝牙钩子已挂：断连 → 作废锁位帧 + 后台停轮询；回连 → 撤暂停提醒' +
                '（断连不触发自动锁车）');
        }
        // ★ v15 A1：启动即自动布防——布防的真实语义是"每个连接窗口自动跑 DK
        //   认证"（只建会话，不主动控车，零副作用），本就该常开。
        //   12:25-14:50 实测账本：v11 重启后布防标志归零无人再开 → 蓝牙通道
        //   全程"无会话"，8 次控车 0 次 BLE 直发。
        if (!GattProbe.isAutoProbeArmed()) {
            GattProbe.armAutoProbe(true);
            Logger.add('[守护] 已自动布防（连接窗口自动跑 DK 认证，随控随用）');
        }
        this.publishPersistentNotification(false);
        // 主循环：每 0.5s 一轮
        this.mainTimer = setInterval(this.mainLoop, ProximityConfig.SCAN_ROUND_MS) as unknown as number;
        this.watchdogTimer = setInterval(this.watchdog, HEARTBEAT_MS) as unknown as number;
        // ★ 2026-10-18：走统一的 applyStatusPolling（带防抖），不再直接 startStatusTimer。
        //   原因：onForeground → autoStartIfEnabled → ensureStarted 这条同步路径会**立刻**
        //   建定时器，绕过合并窗口；紧接着 MainAbility 里 scheduleStatusPollingRestart
        //   又来一次 → 真机日志出现「前台快档 15s」紧跟一句「夜间省电 900s」。
        this.statusSec = this.desiredPollSec();
        this.applyStatusPolling(true);
        Logger.add('后台守护已启动（长时任务 + 持久通知）');
        // ★ 2026-11-07（用户：「移植口袋遮挡补偿」）：距离/光感传感器常驻监听。
        //   硬件中断型、μA 级功耗，不需要额外权限；本机没有传感器时模块内部自行降级为"不补偿"。
        PocketSense.onFlip = (inPocket: boolean): void => {
            Logger.add('[口袋] ' + (inPocket ? '进入遮挡态 → 判定阈值下移' : '解除遮挡 → 阈值还原') +
                '（补偿 ' + PocketSense.effectiveOffsetDb() + 'dB）');
        };
        PocketSense.start();
        // ★★★ 2026-11-24（微动板块移植）：起守护即挂微动节拍。
        //   原 3.06.74 这里是空的（2026-11-11 把 `MicroPressGate` 四个回调一并删了）。
        //   新节拍只做三件事：状态帧订阅（0x23/0x32/0x36，方案 1 加 0x28）、
        //   遥控通道 0x10 点亮/2 分钟 0x43 退出、微动按压 → 发相反指令（详见 MicroSwitch 文件头）。
        //   微动开关未开时它只是 500ms 的空转（不写任何帧，不做任何动作）。
        MicroSwitch.start();
        // ★ 2026-11-07 恢复「媒体蓝牙抑制」：起守护时报一次状态（开关/绑定/当前连接态），
        //   让日志能直接回答"这个功能现在到底生效没、为什么没生效"。
        MediaBtProbe.resetLogGate();
        MediaBtProbe.refreshLink();
        MediaBtProbe.syncState();
        // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`MicroPressGate.sink` /
        //   `onForceStop` / `onEmptyAck` / `onFrameTick` 四个回调注册一并移除 ——
        //   微动判定链路（0xFB 事件 → 补发解锁、0x40 通道自动进出）已整体下线。
        // ★ 2026-11-07 拉门自动上电（对齐安卓 DoorStartWatcher.kt）：
        //   ① 云端判据的车况取数由这里注入 —— DoorStartWatcher 只负责"什么时候问、问到什么算命中"，
        //      不直接依赖 CloudController，避免 service ↔ controller 双向依赖；
        //   ② 命中后的下发也由这里执行，`lock` 决定通道走向（'ble' 只走蓝牙 / 'cloud' 只走云端）。
        DoorStartWatcher.onCloudPoll = (): Promise<CarStatus | null> => {
            // 绕过节流：布防窗只有 60s，8s 的地板会把「每 2s 一次」压成「每 8s 一次」，
            // 那就退化成"比普通轮询快不了多少"。限流（224）退避在 statusInternal 里，
            // 不在这条节流上，所以绕过节流不会把自己送进风控。
            // ★★★ 3.06.23（用户实测：40 拍只有 2 次真取数）：光设 `bypassThrottle` **不够** ——
            //   它只掀掉 8s 状态闸，扫码会话自己那条 `120s/300s` 取数闸依旧生效。
            //   现在显式传 `bypass=true`，那一段也认（见 CloudController.statusInternal 头注）。
            CloudController.bypassThrottle = true;
            return this.cloud.statusInternal(false, false, false, true);
        };
        // ★ 3.06.23：布防作废（判据不可用 / 车端数据不刷新 / 窗走完没命中）必须让用户看见。
        //   旧实现只写日志，碰上通知权限被禁（`code=1600004`）＝完全静默，体感就是"拉了门没反应"。
        DoorStartWatcher.onAbort = (text: string): void => {
            const nameCn: string = DoorStartWatcher.cmdCn();
            Logger.add('[拉门上电] ' + nameCn + ' 未执行（判据作废）：' + text);
            this.notifyResult(false, '拉门·' + nameCn + ' 未执行', text);
        };
        // ★ 3.06.94（对齐安卓 3.26.262）：上电方式=开空调时，刹车上电改派到这里
        //   （蓝牙 0x03，失败不转云端 —— 与拉门/解锁那条同口径）。
        MicroSwitch.onAcAlternative = (): void => {
            this.runAction('acOn', '自动·刹车', (o: ControlOutcome): void => {
                if (!o.ok) {
                    Logger.add('[刹车上电] 开空调 未执行：' + o.detail);
                    this.notifyResult(false, '刹车·开空调 未执行', o.detail);
                }
                else {
                    Logger.add('[刹车上电] 开空调 ✓ ' + o.detail);
                }
            }).catch((e: Error): void => {
                Logger.add('[刹车上电] 开空调 异常：' + e.message);
            });
        };
        DoorStartWatcher.onFire = (cmd: string, lock: string): void => {
            const act: CarAction = cmd === 'ac_on' ? 'acOn' : 'start';
            const nameCn: string = cmd === 'ac_on' ? '开空调' : '上电';
            // ★ 3.06.22（对齐安卓 3.24.00）：拉门这条链锁死通道，失败**不回落** ——
            //   所以必须把"为什么没执行"明确抛给用户（通知 + 台账），否则体感就是"拉了门毫无反应"。
            this.runAction(act, '自动·拉门', (o: ControlOutcome): void => {
                if (!o.ok) {
                    Logger.add('[拉门上电] ' + nameCn + ' 未执行（通道=' + lock + '）：' + o.detail);
                    this.notifyResult(false, '拉门·' + nameCn + ' 未执行', o.detail);
                }
                else {
                    Logger.add('[拉门上电] ' + nameCn + ' ✓ ' + o.detail);
                }
            }, false, undefined, lock)
                .catch((e: Error): void => {
                Logger.add('[拉门上电] 下发异常：' + e.message);
            });
        };
        // 起守护即拉一次车况，首页不用等下一轮轮询
        this.refreshStatusQuiet();
        // ★ 3.16.29 对齐安卓 LoginService：本地存有账号密码但尚未登录（重装 /
        //   清数据 / 会话被清）时，**冷启动自动静默重登** —— 不再要求用户每次
        //   手动到设置页点「保存账户并测试」。失败不阻塞守护，只记日志。
        const acc0: string = Preferences.get(KEYS.BYD_ACCOUNT, '');
        const pwd0: string = Preferences.get(KEYS.BYD_PASSWORD, '');
        if (acc0.length > 0 && pwd0.length > 0 && !this.cloud.accountReady()) {
            Logger.add('[云] 本地存有账号凭据但未登录 → 冷启动自动重登（对齐安卓）');
            this.loginAccount().then((msg: string): void => {
                Logger.add('[云] 冷启动自动登录：' + msg);
            }).catch((e: Error): void => {
                Logger.add('[云] 冷启动自动登录失败：' + e.message);
            });
        }
    }
    /**
     * 前台/后台切换后重建车况轮询定时器。
     * ★ 2026-10-18：保留兼容，内部改走**防抖**路径（见 applyStatusPolling 注释）。
     */
    restartStatusPolling(): void {
        this.scheduleStatusPollingRestart();
    }
    /**
     * ★ 1.90 功能②：回前台立即拉一次车况。
     *   后台且蓝牙未连接时轮询已停（见 desiredPollSec），「打开 App 才刷新」
     *   的即时体感就靠这一拍；15s 快档定时器由 scheduleStatusPollingRestart 重建。
     *   守护未运行时静默跳过（autoStartIfEnabled 若拉起守护，启动流程自带首拉）。
     *
     * ★ 2026-11-09（用户：「给回前台加 force 穿透（对齐 statusResume）」）：
     *   **这一拍必须 force** —— 否则三种情况下它等于没做：
     *     ① 上一次成功在 8 秒内 → 被 `STATUS_THROTTLE_MS` 挡回旧值；
     *     ② 昨晚撞过 224、冷却剩 4 分钟 → 一打开 App 就显示"限流冷却中"；
     *     ③ 车机休眠留下 60 秒空壳退避 → 回前台仍不请求。
     *   安卓 3.14.71 就是为这个场景加的 `statusResume() → force=true`
     *   （用户原话：「APP 后台待了一段时间，切回前台获取不到车况了，一直是 20 分钟前的」）。
     *   force 会清掉熔断/退避并把 8s 闸一起跳过，但**不跳过单飞**（在途请求直接复用）。
     */
    refreshStatusOnForeground(): void {
        if (!this.isRunning) {
            return;
        }
        Logger.add('[车况] 回前台 → 强制拉一次车况（跳过 8s 闸 / 224 冷却 / 空壳退避）');
        this.refreshStatusQuiet(true);
    }
    // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`onMicroPressed(preLock)` 整段删除。
    //   它曾是 0xFB 事件的业务门（开关 → 洗车模式 → 按压前已锁 → 距离保险 → 补发 unlock）。
    //   删除依据是三天实测的决定性负结果：唐L 车机对按把手既不推 0x3D、也不推 0x25/TCP 态帧，
    //   0x40 只回空受理（累计 0xFB=0 / 0x25=0 / 0x27=0）—— 业务门再严密也没有输入。
    /**
     * 前后台切换后「延迟重建」定时器。
     *
     * ★ 2026-10-18：真机日志出现 `前台快档 15s` 与 `夜间省电 900s` 在同一分钟内多次交替
     *   ——系统在切后台/回前台时会连续抛 onBackground → onForeground（卡片、通知、
     *   权限弹窗都会触发），每次都重建定时器就白白丢掉一拍。
     *   这里把重建推迟一个合并窗口：窗口内若又切回来，最后一次状态说了算，
     *   只重建一次。App 真正在后台时这点延迟对 120s/900s 的间隔毫无影响。
     * ★ 2026-11-12（用户：「一起挪到 3 秒」）：窗口 1.5s → 3s，与回前台强制拉取同拍，
     *   见 POLL_RESTART_MERGE_MS 的注释（首拍落点 13s，与 3s 那拍正好隔 10s）。
     */
    scheduleStatusPollingRestart(): void {
        if (!this.isRunning) {
            return;
        }
        this.armPollRestart();
    }
    /** 3s 合并窗口：多次调用只保留最后一次。 */
    private armPollRestart(): void {
        if (this.pollRestartTimer !== null) {
            clearTimeout(this.pollRestartTimer);
            this.pollRestartTimer = null;
        }
        this.pollRestartTimer = setTimeout(() => {
            this.pollRestartTimer = null;
            // ★★ 1.97 真 bug 修复：这里必须是 immediate=true —— 传 false 会在
            //   applyStatusPolling 里发现「间隔不同 → armPollRestart()」→ 又一个窗口后
            //   回到这里 → **每次自我重排，永远不落地**。
            //   实证（2026-10-30 app-196.log）：全日志「夜间省电：车况轮询」0 次 ——
            //   退后台从未真的降到 120s/夜间 900s、1.90 的「后台+蓝牙未连接停轮询」
            //   也只在那次断连钩子（立即重建路径）生效过一次，后台一直在 15s 拉云端。
            this.applyStatusPolling(true);
        }, POLL_RESTART_MERGE_MS) as unknown as number;
    }
    /**
     * 按「此刻应有的间隔」调整车况轮询定时器 —— **所有**重建入口都走这里。
     *
     * ★ 2026-10-18 防抖改写（用户：「夜间窗内只要在前台就保持 15 秒」）：
     *   旧实现每次前后台回调都 clearInterval + setInterval，虽然间隔算对了，但
     *   ① 一 clean 就丢半拍（15s 定时器被打断 → 实际 20~30s 才刷）；
     *   ② 系统切前后台会连抛回调，日志里 15s/900s 反复交替，看着像"没生效"。
     *   现在 **只有间隔真的变了才重建**；并且如果前后台在合并窗口内抖动回原态，
     *   则一次都不重建。切后台时保留在途的一拍也无害（最多多打一次云端）。
     */
    private applyStatusPolling(immediate: boolean): void {
        if (!this.isRunning) {
            return;
        }
        const want: number = this.desiredPollSec();
        if (want === this.statusSec && this.statusTimer !== null) {
            // 间隔没变：什么都不做（抖回来就完全无感）
            if (this.pollRestartTimer !== null) {
                clearTimeout(this.pollRestartTimer);
                this.pollRestartTimer = null;
            }
            return;
        }
        if (!immediate) {
            // 状态确实变了，但仍先等抖动窗口结束再落地
            this.armPollRestart();
            return;
        }
        this.startStatusTimer(want);
    }
    /**
     * 算出「此刻应有的车况轮询间隔（秒）」。定时器建立与每拍复核**必须**共用这一个函数，
     * 否则两处判定不一致就会反复重建定时器（每次 clearInterval 都会漏掉一拍）。
     *
     * 优先级（★ 2026-10-18 用户：「加一条夜间窗内只要在前台就保持 15 秒的优先判定」）：
     *   ① 用户设为 0            → 0（关闭，不轮询）
     *   ② **在前台**            → min(用户设置, 15s) —— 前台永远走快档，
     *                             夜间窗**不再**把它放宽到 900s（人正看着界面就该实时）
     *   ③ 后台 + 夜间窗         → max(用户设置, 900s)（省电）
     *   ④ 后台 + 非夜间         → 用户设置
     * 真机病灶：旧实现两处都先判 `appForeground` 再判夜间，`appForeground` 在前后台切换
     *   瞬间抖动时会在 15s ↔ 900s 之间来回跳，日志出现连续多次「前台快档…」「夜间省电…」
     *   交替重建。现在判定收敛到一处且前台优先，跨夜间窗时前台设备不会被打断。
     */
    private desiredPollSec(): number {
        const userSec = Preferences.statusPollSec();
        if (userSec <= 0) {
            return 0;
        }
        // ★ 1.90 功能②（用户：「无蓝牙连接时仅在打开 APP 时才刷新」）：
        //   后台 + 蓝牙未连接 → 停轮询。人不在车边时云端数据没有消费者：
        //     · 失联锁车不依赖车况；已锁跳过本来就要求蓝牙连接才生效；
        //     · 行驶拦截/静默期例外在车况陈旧时全走「放行照锁」保守分支（安全方向）；
        //     · 锁车复核/兜底熄火/锁后校验都是事件驱动独立拉取，不受轮询停止影响。
        //   恢复入口：蓝牙回连钩子 / 回前台（立即拉一次 + 快档重建），见 gatt.onConnected。
        //   2026-11-07 起不再有「后备箱防夹」这条残余风险（自动锁车已不判后备箱状态，
        //   见 autoAction）；此处历史上曾顾虑"走远后看不到后备箱被打开"，已随该规则一并作废。
        if (!AppState.appForeground && !this.gatt.isConnected()) {
            return 0;
        }
        // ② 前台优先：夜间窗内也保持快档
        if (AppState.appForeground) {
            return Math.min(userSec, FG_POLL_SEC);
        }
        // ③ 后台 + 夜间窗：放宽到至少 15 分钟（本端独有省电档，安卓没有这一层）
        if (Preferences.isNightNow()) {
            return Math.max(userSec, 900);
        }
        // ★ 3.06.36：后台（非夜间）对齐安卓 60s 上限；用户设得比 60 更慢就尊重用户
        return Math.min(userSec, BG_POLL_SEC);
    }
    /** 车况轮询（设置里可改间隔，0 = 不轮询）。★ v53 夜间窗内自动放宽到 ≥15min（前台除外）。 */
    private startStatusTimer(sec: number): void {
        if (this.statusTimer !== null) {
            clearInterval(this.statusTimer);
            this.statusTimer = null;
        }
        const userSec = Preferences.statusPollSec();
        if (sec !== userSec) {
            if (sec === 0) {
                // 落到下面统一打印「已关闭」
            }
            else if (AppState.appForeground) {
                Logger.add('前台快档：车况轮询 ' + userSec + 's → ' + sec + 's（前台优先，夜间窗内同样保持）');
            }
            else {
                Logger.add('夜间省电：车况轮询 ' + userSec + 's → ' + sec + 's');
            }
        }
        if (sec <= 0) {
            this.statusSec = 0;
            // ★ 1.90 功能②：区分「用户关闭」与「蓝牙未连接自动暂停」，排障不再混淆
            if (userSec > 0 && !AppState.appForeground && !this.gatt.isConnected()) {
                Logger.add('蓝牙未连接：后台暂停车况轮询（打开 App / 蓝牙回连自动恢复）');
            }
            else {
                Logger.add('车况轮询已关闭');
            }
            return;
        }
        this.statusSec = sec;
        this.statusTimer = setInterval(() => {
            this.refreshStatusQuiet();
            // 每拍复核：跨进/跨出夜间窗、前后台切换时按新间隔重建。
            // 与建立时同一个判定函数 ⇒ 不会出现"建立用 15s、复核算 900s"的互相打架。
            // ★ 复核同样走防抖：只有当 want 确实不同于当前 sec 才会排重建。
            this.applyStatusPolling(false);
        }, sec * 1000) as unknown as number;
        Logger.add('车况轮询已开启（每 ' + sec + 's）');
    }
    /**
     * 后台轮询用：静默刷新，只记日志。
     *⚠ 不能直接 `this.refreshStatus()` 裸调 —— 它现在会返回 Promise，
     *   定时器/启动流程里 fire-and-forget 一旦抛错就是**未处理的 rejection**，
     *   鸿蒙上会打警告甚至影响稳定性。这里统一兜住。
     */
    private refreshStatusQuiet(force: boolean = false): void {
        this.refreshStatus(false, force).catch((e: Error) => {
            Logger.add('车况轮询异常：' + e.message);
        });
    }
    /**
     * 刷新车型名/车牌并推给 UI（Hero 卡顶部显示）。
     * 不抛异常 —— 取不到就保持现状，Hero 卡退回占位车型名。
     */
    async refreshVehProfile(): Promise<string> {
        try {
            const r: string = await this.cloud.refreshVehProfile();
            this.pushState();
            return r;
        }
        catch (e) {
            Logger.add('车型档案刷新失败：' + (e as Error).message);
            return 'fail';
        }
    }
    /**
     * 拉一次车况并推给 UI（首页车况面板 + 通知文案都读它）。
     *
     * @param isManual true = 用户主动点刷新（允许唤醒休眠的车机；节流口径见下）
     *                 false = 后台轮询/守护/判定探针（严守 STATUS_THROTTLE_MS）
     * @param force    ★ 2026-11-09：true = 回前台强制档 —— 跳过 8s 节流、224 冷却、空壳退避
     *                 （对齐安卓 `statusResume()`）。只有 `refreshStatusOnForeground` 传 true。
     * ★ 2026-11-07 口径更新（原注释写的"手动 30 秒节流 / 后台 5 分钟节流"已作废）：
     *   后台 → CloudController.STATUS_THROTTLE_MS（8s，控车后 90s 热窗内 3s）；
     *   手动 → CloudController.MANUAL_MIN_GAP_MS（8s 独立地板，对齐安卓 MIN_REFRESH_MS）。
     *   两条闸互相独立，改一条不影响另一条。
     * @return 给 UI 的一句话结果（成功带数值 / 失败带原因）。
     * ★ 必须回结果：原来只 `void`，首页点「刷新车况」只能弹个「正在刷新…」，
     *   之后无论成功失败都没下文，用户完全不知道发生了什么。
     */
    /**
     * ★ 2026-11-13（P0-2「判近瞬间并行云端预唤醒」，用户：「后台息屏状态下蓝牙解锁速度慢」）：
     *
     * 判近那一刻同时起两件事：① 蓝牙解锁链（runAction）；② 这次云端实时查询。
     *
     * 为什么要并行：ControlChannel 在蓝牙未连时是**串行**回落的 —— 先把蓝牙预算
     * （判近 6s）烧完才发云端，而云端那边"车机休眠 → 发唤醒 → 2.5s 后重取"还要再等一轮。
     * 后台息屏时蓝牙建链经常 10~20s，等于人站在车边看着它一层层重试。
     *
     * 现在：蓝牙还在建链的时候，云端已经在唤醒车机。三种结局都划算 ——
     *   · 蓝牙成功：这次查询顺带把车况刷新了（本来解锁成功后 3s 也要刷一次，属于提前）；
     *   · 蓝牙失败降级云端：云端会话已热、唤醒已发，少等 2.5s 以上；
     *   · 两者都失败：与改造前行为一致，只多一条日志。
     *
     * 三个口径：
     *   · **只读**：这是车况查询，不下发任何控车指令（控车仍只走 runAction/manualControl）；
     *   · **不阻塞**：不 await，失败只记日志，绝不影响解锁链；
     *   · **节流 60s**：`force=true` 会把 224 冷却/空壳退避一起归零，连续触发会放大云端请求量，
     *     所以一分钟内只预唤醒一次（一次真实的走近场景本来也只需要一次）。
     */
    private preWakeCloud(trig: string): void {
        const now: number = Date.now();
        if (this.lastPreWakeAt > 0 && now - this.lastPreWakeAt < PREWAKE_MIN_MS) {
            return;
        }
        this.lastPreWakeAt = now;
        Logger.add('[预唤醒] ' + trig + ' → 与蓝牙解锁并行打一次云端实时查询（只读，不控车）');
        this.refreshStatus(false, true)
            .then((msg: string): void => {
            Logger.add('[预唤醒] 云端返回：' + msg);
        })
            .catch((e: Error): void => {
            Logger.add('[预唤醒] 云端异常：' + e.message);
        });
    }
    async refreshStatus(isManual: boolean = false, force: boolean = false): Promise<string> {
        try {
            let s: CarStatus | null = await this.cloud.statusInternal(isManual, force);
            // ★ 自动重登后的补拉：落盘会话过期时，statusInternal 内部会用设置页账号
            //   自动重登再取一次；但**冷启动首轮**经常赶在重登完成之前就查了，
            //   于是拿到 code=22、车况判空，首页四个指标一直停在"--"，
            //   而日志里明明紧跟着就有"自动重登成功"（真机 07:12:58 实测）。
            //   这里检测到"没取到但通道已就绪"就等一下再拉一次，避免用户白等5 分钟轮询。
            if (s === null && this.cloud.isReady()) {
                const why: string = this.cloud.lastStatusHint();
                if (why.indexOf('会话已失效') >= 0 || why.indexOf('登录') >= 0) {
                    Logger.add('[车况] 首轮未取到（' + why + '），等待自动重登后补拉一次');
                    await sleep(2500);
                    // ★ 2026-11-09：补拉沿用同一档 —— force（回前台）时也不要被刚刚那次
                    //   失败留下的空壳退避挡住，否则"回前台强刷"会被自己的补拉逻辑吃掉。
                    s = await this.cloud.statusInternal(true, force);
                }
            }
            if (s === null) {
                const why: string = this.cloud.lastStatusHint();
                Logger.add('车况未取到：' + why);
                // ★ v53：车况拉不到 → 立刻走自愈播种链（进 BOOTSTRAP 纯 BLE 降级），
                //   不能像 v52 那样只在成功路径播种（失败 = 永不播种 = 永久瘫痪）。
                this.selfHealSeed('refreshFail');
                this.pushState();
                return '未取到车况：' + why;
            }
            AppState.updateCarStatus(s);
            // ★ 2026-11-07 拉门自动上电改版（对齐安卓 DoorStartWatcher.kt）：
            //   不再在这里判「四门关→有门开」的沿 —— 那套"每次车况更新就判一次"的做法
            //   没有布防窗概念，冷却靠 90s 计时，与安卓的「解锁后布防 60 秒、一次布防只发一次」
            //   语义不同。现在布防由 runAction 的解锁成功点触发，判据（cloud 时）由
            //   DoorStartWatcher 自己的轮询驱动，这里只负责把车况落库。
            this.pushState();
            this.refreshNotification();
            this.seedNearIfUnlocked();
            const brief: string = statusBrief(s);
            // ★ fix101（用户：「显示刷新于 21:23:23，刷新不了」）：
            //   "刷新成功"但车端时刻没动 = 车机在休眠、云端在重发旧帧，不是刷新失灵。
            //   必须把这件事说清楚，否则用户只会反复下拉、以为 App 坏了。
            const dtMs: number = dataTimeMs(s);
            const lagMin: number = (dtMs > 0 && s.updateAt > 0)
                ? Math.floor((s.updateAt - dtMs) / 60000) : 0;
            if (lagMin >= 2) {
                // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器给啥就显示啥…不再提示：
                //   车机休眠中：车端数据滞后20分钟，已尝试唤醒，稍后再刷新」）：
                //   数值**照常显示**（上面 updateCarStatus 已经落库，一个字段都不过滤），
                //   提示改成一句**缓存说明**：看到的是缓存、缓存了多久。
                //   不再劝"已尝试唤醒，稍后再刷新" —— 车机睡多久不归用户管，反复下拉也变不出
                //   新帧；唤醒动作本身仍在（见 BydAccount.fetchStatus），只是不再当提示词说。
                Logger.add('车况更新：' + brief + '（车端数据滞后 ' + lagMin + ' 分钟，云端在重发旧帧 → 显示缓存）');
                return '显示缓存车况 · 车端数据 ' + lagMin + ' 分钟前';
            }
            Logger.add('车况更新：' + brief);
            return '车况已更新 · ' + brief;
        }
        catch (e) {
            const msg: string = (e as Error).message;
            Logger.add('车况刷新异常：' + msg);
            return '刷新失败：' + msg;
        }
    }
    /**
     * ★ 2026-10-23（对齐上游 3.16.29）：判定用「现拉一次真实车况」，带超时。
     * 走 statusInternal(true)（手动档节流 30s，防止与后台轮询叠加造成请求放大）；
     * 超时或异常一律返回 null —— 调用方（临时下车豁免）对 null 的处置是
     * 「不豁免、照常锁车」，即拉不到绝不阻塞落锁。
     */
    private async fetchFreshStatus(timeoutMs: number): Promise<CarStatus | null> {
        try {
            const fetchP: Promise<CarStatus | null> = this.cloud.statusInternal(true)
                .catch((e: Error) => {
                Logger.add('[临时下车] 实时车况拉取异常：' + e.message);
                return null;
            });
            const timeoutP: Promise<CarStatus | null> = new Promise<CarStatus | null>((resolve) => {
                setTimeout(() => resolve(null), timeoutMs);
            });
            return await Promise.race([fetchP, timeoutP]);
        }
        catch (e) {
            return null;
        }
    }
    /**
     * ★ v53 自愈播种链（重写 v52 的 seedNearIfUnlocked）。
     *
     * ## v52 的缺陷（P0 级，导致「永不锁车也永不解锁」）
     *   ① 只在 refreshStatus() 成功后才调用；车况拉不到（未登录/224）就永不播种；
     *   ② statusValid 只检查 updateAt>0 → **10 小时前的缓存也算有效**，
     *      对一辆真锁着的车会播种 NEAR，随后 FAR 判定可触发**误锁**；
     *   ③ 单一来源。云端一断，引擎永远停在 UNKNOWN（吸收态）→ 整套自动化失效。
     *
     * ## v53 三级降级播种（按可靠度降序，全部不触发动作）
     *   a. 本地记录的最近一次成功解锁 → 人大概率还在车附近（不依赖网络，最可靠）；
     *   b. 云端车况，**加 5 分钟新鲜度门槛**（statusFresh，陈旧缓存不采信）；
     *   c. 都不行 → BOOTSTRAP 降级态：改用纯 BLE 判定，锁车需满足
     *      「连续远 + 车机帧新鲜 + 无控车」三条件（见 ProximityConfig）。
     *
     * ★ 关键改进：(c) 把「车况拉不到」从**永久瘫痪**降级为「退化为纯 BLE 方案」。
     */
    private selfHealSeed(reason: string): void {
        if (this.engine.currentState !== ProxState.UNKNOWN &&
            this.engine.currentState !== ProxState.BOOTSTRAP) {
            return;
        }
        // ① 最近一次成功解锁 → 人大概率还在车附近（纯本地判断）
        if (this.lastUnlockOkAt > 0 && Date.now() - this.lastUnlockOkAt < 30 * 60 * 1000) {
            this.engine.seed(ProxState.NEAR, 'unlock');
            Logger.add('[守护] 播种 NEAR（来源：' + Math.floor((Date.now() - this.lastUnlockOkAt) / 1000) +
                's 前刚解锁过）');
            return;
        }
        // ② 云端车况（**必须新鲜**，v53 新增 statusFresh 门槛）
        // ★ v53.1 修复：旧版"statusValid 但陈旧"分支直接 return，把 ③ BOOTSTRAP
        //   降级也一并短路了 —— 结果是"有过一次旧缓存 + 云端持续不可用"时引擎
        //   永远停在 UNKNOWN，恰是本函数注释里宣称要修的 v52 缺陷 ③ 的残留。
        //   现在陈旧缓存只意味着"不据此播种"，继续落到 ③ 降级。
        const cs: CarStatus = AppState.carStatus;
        if (statusValid(cs)) {
            const age: number = statusAgeSec(cs);
            if (!statusFresh(cs, 5 * 60 * 1000)) {
                Logger.add('[守护] 车况 ' + age + 's 前更新（>5 分钟）→ 陈旧不采信，转 BOOTSTRAP 降级');
            }
            else if (cs.locked === YES) {
                this.engine.seed(ProxState.FAR, 'cloud');
                Logger.add('[守护] 车况新鲜（' + age + 's 前）且显示已锁 → 播种 FAR');
                return;
            }
            else if (cs.locked === NO) {
                this.engine.seed(ProxState.NEAR, 'cloud');
                Logger.add('[守护] 车况新鲜（' + age + 's 前）且显示未锁 → 播种 NEAR');
                return;
            }
            else {
                Logger.add('[守护] 车况新鲜但锁定态未知 → 无法据此播种，转 BOOTSTRAP 降级');
            }
        }
        // ③ 兜底：BOOTSTRAP 纯 BLE 降级态
        this.engine.toBootstrap(reason);
        // BOOTSTRAP 判远需要车机帧作三条件之一，而车机帧要靠认证会话 → 主动布防
        GattProbe.armCaptureIfConnected();
        Logger.add('[守护] 已进 BOOTSTRAP 降级态 → 纯 BLE 判定可用');
    }
    /** 兼容旧调用点（内部转调 selfHealSeed）。 */
    private seedNearIfUnlocked(force: boolean = false): void {
        this.selfHealSeed(force ? 'cloud' : 'refresh');
    }
    /**
     * 申请长时任务（等效安卓前台服务）。
     *
     * ⚠ API 26 事实（已按本机 SDK 核对）：不存在 startContinuousTask/stopContinuousTask，
     * 正确写法是 startBackgroundRunning(context, bgMode, wantAgent)，且**必须**带 WantAgent
     * （系统要用它把通知点击回跳到本应用）。BLUETOOTH_INTERACTION 对应 module.json5 里的
     * backgroundModes: ["bluetoothInteraction"]。
     *
     * ★ v52 保活加固（依据华为官方《长时任务》文档）：
     *   1) 申请 CAR_KEY 子模式（API16+，官方蓝牙车钥匙场景，仅 bluetoothInteraction 下生效）；
     *   2) 注册 on('continuousTaskSuspend')：蓝牙断连时任务进**暂停态**（宽限最长10分钟）
     *      而不是被直接取消 —— 2026-10-10 08:43 实测：走远断连 → 系统终止 Ability；
     *   3) 注册 on('continuousTaskCancel')：任务被取消（含用户滑掉通知）时打日志并
     *      30s 后自动重新申请 —— 等效"通知不可删除"。
     */
    private lastTaskReapplyAt: number = 0;
    /* ===== ★ 1.88 解冻自愈（移植群友稳定版 2026-10-27 层）===== */
    /** 主循环最后一次跑的时刻（解冻检测基准）。 */
    private lastLoopAt: number = 0;
    /** 上次长时任务自愈尝试时刻（HEAL_MIN_GAP_MS 节流）。 */
    private lastHealAt: number = 0;
    /** ★ 2026-11-12：上次回前台巡检长时任务的时刻（60s 节流，见 inspectTaskOnForeground）。 */
    private lastFgTaskCheckAt: number = 0;
    /** ★ 2026-11-12：上次把基础模式任务升级回 CAR_KEY 的时刻（10 分钟节流）。 */
    private lastUpgradeAt: number = 0;
    /**
     * ★ 2026-11-12：升级窗口标志。
     *   升级靠 `stopBackgroundRunning(id)` + 重新申请，而**主动 stop 同样会抛
     *   `continuousTaskCancel` 回调**——回调里原有的逻辑会「安排 30s 后补申请」，
     *   与本流程撞车（可能叠出第二条任务，或把刚建好的 CAR_KEY 任务又踩一遍）。
     *   所以升级期间置位，回调见了就只记一行、直接返回；流程结束后延迟 8 秒复位
     *   （cancel 回调可能晚到，不能立刻清）。
     */
    private taskUpgrading: boolean = false;
    /** 蓝牙适配器开关监听是否已注册。 */
    private btStateWatched: boolean = false;
    /** ★ 1.88：本次 suspend 宽限期内是否已重申过长时任务（每集暂停期只重申一次，防叠加）。 */
    private suspendReappliedOnce: boolean = false;
    /* ===== ★ 1.89 锁后兜底熄火（移植群友稳定版 + 用户要求可开关/分钟可调）===== */
    /** 兜底检查定时器句柄。 */
    private postLockPowerTimer: number | null = null;
    /** 排检查时的锁车成功时刻（豁免②「期间又解锁过」的基准）。 */
    private postLockAt: number = 0;
    /* ===== ★ 2026-11-15 熄火结果核实（用户「仅做1」：熄火必须核实，回执 code=1 不算）=====
     *   ★ 2026-11-15 二次改造（用户：「帧到即判 + 云端兜底」）：
     *   0x3D 电源位已标定（b5 bit0-1=powerGear / bit3-4=readyLight，见 CarPower 文件头）
     *   ⇒ 链路还在时**不用等 8 秒**，车机执行完推下一帧就能定案；
     *   只有拿不到帧（车机下电断链 / 车机不推）才走云端 statusForce 兜底。
     */
    /** 核实定时器句柄（400ms 轮询帧 / 补发后 +10s 再核 / 无帧时 6s 转云端）。 */
    private stallVerifyTimer: number | null = null;
    /** 本次锁车链的起始时刻：只认 dataTime 晚于它的云端帧，旧帧一律不作证据。 */
    private stallVerifySince: number = 0;
    /** 帧证据门槛：熄火**下发那一刻**（比链起点晚，避免拿上锁期间的 READY 帧误判"没熄火"）。 */
    private stallVerifyFrmSince: number = 0;
    /** 本次熄火核实的触发标签（台账/日志用）。 */
    private stallVerifyTrig: string = '';
    /** 是否已经补发过一次熄火（只补一次，防打爆 224）。 */
    private stallVerifyRetried: boolean = false;
    /** 已核实的次数。 */
    private stallVerifyRound: number = 0;
    /** 正在做云端现拉（防轮询重入）。 */
    private stallVerifyBusy: boolean = false;
    /**
     * ★ 2026-11-22：本次核实的**令牌**。强制现拉是两个 setTimeout（1.2s / 3.2s）触发的，
     * 核实可能在这之前就结案（帧到即判）—— 令牌不等号即视为过期，避免"早已判完还去发帧"。
     */
    private stallVerifyToken: number = 0;
    /** 帧判定前的最小等待：车机执行熄火要时间，太早看到 READY 是正常的。 */
    private static readonly STALL_FRAME_GRACE_MS: number = 3000;
    /** 多久没有帧证据就转云端兜底。 */
    private static readonly STALL_FRAME_WAIT_MS: number = 6000;
    /**
     * ★★★ 2026-11-15（A 修订 · 13:52 真机实证）：「下电判据」的静默门限。
     *
     *   13:52:07.6 熄火 0x09 车机受理（0x24E5 code=1）后，0x3D **从 13:52:08.6 起一条都不再推**，
     *   直到 13:52:43（人回车边、解锁）才恢复。于是「帧里的电源位」这个唯一判据在熄火后**恰好**
     *   失效 —— 越熄火越没帧，越没帧越判不出，最后只能写「未证实」。
     *
     *   新判据：**链路仍在（GATT connected）+ 0x3D 静默 ≥8s + 最后帧电源位不是 READY** ⇒ 判熄火。
     *   为什么敢把「停推」当证据：上电/READY 态下车机是持续推帧的（实测 0.25~0.5s 一条），
     *   连 8s 一条不推只可能是车机下电；而「链路仍连着」排除了「人走远/信号断了」那种假静默
     *   （12:xx 那种断链场景 GATT 已 false，仍按原路径走云端兜底）。
     *   只在熄火核实窗口内生效（onStallVerifyTick），不污染其它判定。
     */
    private static readonly STALL_POWEROFF_SILENCE_MS: number = 8000;
    // ★ 2026-10-25：守护心跳上次写盘时刻（30s 节流，见 loopOnce）
    private lastBeatAt: number = 0;
    // ★ 2026-10-27：蓝牙断连/回连钩子是否已挂（GattProbe 是单例，挂一次即可）
    private connHookInstalled: boolean = false;
    // ★ 2026-11-07 恢复常连模式 → ★ 2026-11-15 删除：常连态日志翻转记录一并移除（设置已下线）。
    /**
     * ★ 2026-11-15（用户：「常连 / 趋势的键与读代码一并删」）：`onDisconnectFastRecover()`
     *   整段删除 —— 它唯一的作用是"常连模式下断链瞬间立即拉起持续扫描"，常连模式已下线，
     *   断链扫描恢复统一走主循环既有路径（`refreshScanMode()` 的 FAR 分支）。
     */
    private async startContinuousTask(): Promise<void> {
        if (!this.ctx)
            return;
        try {
            const info: wantAgent.WantAgentInfo = {
                wants: [
                    {
                        bundleName: 'com.tangl.car.hmos',
                        abilityName: 'MainAbility',
                    },
                ],
                actionType: wantAgent.OperationType.START_ABILITY,
                requestCode: 0,
                wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
            };
            const agent = await wantAgent.getWantAgent(info);
            this.registerTaskListeners();
            // 优先走 API16+ 的 CAR_KEY 子模式（ContinuousTaskRequest 形态）
            // ★ 2026-11-08：由 CTASK_USE_CAR_KEY_SUBMODE 控制（见文件头注释）——
            //   CAR_KEY 会被系统置顶+标「优先」，用户希望常驻卡落到「更多通知」，正在 A/B。
            //
            // ★★ 2026-11-12（鸿蒙 7.0 / API 26 适配）：**带子模式的申请只在前台做**。
            //   真机实证（Mate 70 Pro · 7.0.0.111 · API 26，app.log 19:41:55）：
            //     CAR_KEY 子模式 → 9800005「Continuous Task verification failed.
            //       The continuous task are not allowed to be applied on background」
            //     同一秒回退老接口 startBackgroundRunning(ctx, BackgroundMode, agent) → 成功。
            //   ⇒ 7.0 禁止在**后台**新建「新接口（ContinuousTaskRequest）带子模式」的长时任务，
            //     老接口（BackgroundMode 枚举形态）不受此限。
            //   旧写法在后台必然"先失败一次再回退"：白搭一个 IPC 往返、每次两条日志，
            //   还浪费掉「暂停宽限 10 分钟」里的宝贵一次重申额度。现在后台直接走老接口一次到位。
            const fg: boolean = AppState.appForeground;
            if (CTASK_USE_CAR_KEY_SUBMODE && fg) {
                try {
                    // ContinuousTaskRequest 是 class（API21），必须 new 后逐字段赋值
                    const request = new backgroundTaskManager.ContinuousTaskRequest();
                    request.backgroundTaskModes =
                        [backgroundTaskManager.BackgroundTaskMode.MODE_BLUETOOTH_INTERACTION];
                    request.backgroundTaskSubmodes =
                        [backgroundTaskManager.BackgroundTaskSubmode.SUBMODE_CAR_KEY_NORMAL_NOTIFICATION];
                    request.wantAgent = agent;
                    await backgroundTaskManager.startBackgroundRunning(this.ctx, request);
                    Logger.add('长时任务已申请（BLUETOOTH_INTERACTION + CAR_KEY 子模式）');
                    this.registerSelfHealWork();
                    this.clearSuspendAlert('长时任务重新申请成功');
                    return;
                }
                catch (e) {
                    Logger.add('[长时任务] CAR_KEY 子模式申请失败，回退基础模式：' + (e as Error).message);
                }
            }
            else if (fg) {
                // ★ 2026-11-08 A/B：显式用「普通通知」子模式（不抢置顶/「优先」标）。
                //   申请失败就往下走基础模式（不带子模式），行为与旧版一致。
                // ★ 2026-11-12：加了 `fg` 门 —— 后台连普通子模式也不试（新接口后台必被 9800005 拒），
                //   直接落到下面的老接口。省掉一次注定失败的 IPC。
                try {
                    const plain = new backgroundTaskManager.ContinuousTaskRequest();
                    plain.backgroundTaskModes =
                        [backgroundTaskManager.BackgroundTaskMode.MODE_BLUETOOTH_INTERACTION];
                    plain.backgroundTaskSubmodes =
                        [backgroundTaskManager.BackgroundTaskSubmode.SUBMODE_NORMAL_NOTIFICATION];
                    plain.wantAgent = agent;
                    await backgroundTaskManager.startBackgroundRunning(this.ctx, plain);
                    Logger.add('长时任务已申请（BLUETOOTH_INTERACTION + 普通通知子模式）');
                    this.registerSelfHealWork();
                    this.clearSuspendAlert('长时任务重新申请成功');
                    return;
                }
                catch (e) {
                    Logger.add('[长时任务] 普通通知子模式申请失败，回退基础模式：' + (e as Error).message);
                }
            }
            await backgroundTaskManager.startBackgroundRunning(this.ctx, backgroundTaskManager.BackgroundMode.BLUETOOTH_INTERACTION, agent);
            Logger.add('长时任务已申请（BLUETOOTH_INTERACTION）');
            this.registerSelfHealWork();
            this.clearSuspendAlert('长时任务重新申请成功');
        }
        catch (e) {
            Logger.add('长时任务启动失败（可在设置中允许后台运行）：' + (e as Error).message);
        }
    }
    /**
     * ★ 2026-10-25（保活加固）：suspend/cancel 监听去重。
     *   实测（2026-10-25 05:23:33 日志）同一秒 suspend 回调重复 3 次 —— 实例级
     *   taskListenersRegistered 挡不住模块被多个 Ability 加载域各持一份单例的场景。
     *   改为**模块级**标志（本文件只此一份）+ suspend 处理 10s 节流双保险。
     */
    private lastSuspendHandledAt: number = 0;
    // ★ 2026-10-25 长时任务暂停提醒：suspend 起点与提醒状态（8 分钟未恢复 → 发提醒通知）
    private suspendSinceAt: number = 0;
    private suspendAlertSent: boolean = false;
    private lastSuspendCheckAt: number = 0;
    /**
     * ★ 2026-11-12（鸿蒙 7.0 / API 26）：把 `detailedReason` 翻成人话。
     *
     * 为什么值得单独写一个函数：`reason` 只有 1/2/3 三个值（用户取消 / 系统取消 /
     * 用户删通知），分不清「用户把常驻卡片滑了」和「系统判定你没在用蓝牙」。
     * API 26 才补上 `detailedReason`，而这恰恰决定后续该做什么：
     *   3  → 该提示用户别滑通知（他以为在省电，其实把保活关了）；
     *   9  → 该加强蓝牙连接证据（只扫不连在 7.0 眼里可能"没在用蓝牙"）；
     *   11 → 该检查申请的类型和实际业务是否对得上；
     *   14 → 特殊场景模式没拿到用户授权。
     * 低版本系统（compatibleSdkVersion 24）没有这个字段，读出来是 undefined，
     * 降级成一句「无详细原因」，不影响原有流程。
     */
    private cancelDetailText(info: backgroundTaskManager.ContinuousTaskCancelInfo): string {
        const d: backgroundTaskManager.ContinuousTaskDetailedCancelReason | undefined = info.detailedReason;
        if (d === undefined) {
            return '无详细原因（系统低于 7.0 或未提供）';
        }
        switch (d) {
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.USER_CANCEL_REMOVE_NOTIFICATION:
                return '用户滑掉了常驻通知';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_DATA_TRANSFER_LOW_SPEED:
                return '数据传输速率过低';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_AUDIO_PLAYBACK_NOT_RUNNING:
                return '音频未在播放';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_AUDIO_RECORDING_NOT_RUNNING:
                return '未在录音';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_NOT_USE_LOCATION:
                return '未在使用定位';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_NOT_USE_BLUETOOTH:
                return '系统判定未在使用蓝牙';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_NOT_USE_MULTI_DEVICE:
                return '未在使用多设备连接';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_USE_ILLEGALLY:
                return '任务类型与实际业务不符';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_DATA_TRANSFER_NOT_UPDATE:
                return '数据传输长时间未更新进度';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_VOIP_NOT_RUNNING:
                return 'VOIP 无音视频流';
            case backgroundTaskManager.ContinuousTaskDetailedCancelReason.SYSTEM_CANCEL_USER_UNAUTHORIZED:
                return '用户未授权特殊场景';
            default:
                return '未知原因(' + String(d) + ')';
        }
    }
    private registerTaskListeners(): void {
        if (taskListenersRegistered)
            return;
        taskListenersRegistered = true;
        try {
            backgroundTaskManager.on('continuousTaskSuspend', (info: backgroundTaskManager.ContinuousTaskSuspendInfo) => {
                // ★ 10s 节流：同一秒重复回调只处理第一拍（日志 + 救援动作都只走一次）。
                const now = Date.now();
                if (now - this.lastSuspendHandledAt < 10 * 1000) {
                    return;
                }
                this.lastSuspendHandledAt = now;
                Logger.add('[长时任务] 被系统暂停（蓝牙断连宽限中，恢复连接后自动重新保活）reason=' + info.suspendReason);
                Forensics.task('suspend', true);
                // ★ 2026-10-25：记暂停起点（主循环 8 分钟检查点用它判"宽限窗口快耗尽"）
                this.suspendSinceAt = Date.now();
                this.suspendAlertSent = false;
                // ★ 1.88：新的一轮暂停期 → 允许重申一次长时任务（见 onSuspendRescue）
                this.suspendReappliedOnce = false;
                // ★ v53 关键补齐：官方文档（华为开发者联盟 0208223506380880879）明确
                //   「断连后系统允许满足条件的应用在**最长约 10 分钟**内恢复连接时重新保活，
                //    但应用必须**自己 startScan 主动扫描 + connect 恢复**，
                //    否则系统检测不到'蓝牙恢复连接'，10 分钟窗口白白浪费」。
                //   旧代码注释宣称"恢复后自动重新保活"却没有任何 resume 动作 —— 靠等是等不来的。
                this.onSuspendRescue();
            });
        }
        catch (e) {
            Logger.add('[长时任务] 注册暂停监听失败：' + (e as Error).message);
        }
        /* ★ 1.88（移植）：本 SDK **有** 'continuousTaskActive'（API 20+，ContinuousTaskActiveInfo.id）。
         *   旧注释称"无 resume 事件"有误（事件名不是 Resume 而是 Active）。
         *   用户回前台/蓝牙恢复时系统自动把暂停任务恢复为 active，收到即视为
         *   "刚经历过暂停/冻结"——BLE 栈按新鲜度条件重建，并撤暂停提醒。 */
        try {
            backgroundTaskManager.on('continuousTaskActive', (info: backgroundTaskManager.ContinuousTaskActiveInfo) => {
                Logger.add('[长时任务] 被系统恢复为 active（id=' + info.id + '）→ 条件重建 BLE 栈');
                Forensics.task('resume', true);
                this.suspendSinceAt = 0;
                this.suspendAlertSent = false;
                this.suspendReappliedOnce = false;
                this.clearSuspendAlert('长时任务恢复 active');
                this.rebuildBleStack('任务恢复');
            });
        }
        catch (e) {
            Logger.add('[长时任务] 注册恢复监听失败：' + (e as Error).message);
        }
        try {
            backgroundTaskManager.on('continuousTaskCancel', (info: backgroundTaskManager.ContinuousTaskCancelInfo) => {
                /* ★ 1.88（移植）诊断日志：区分「回调没送达」还是「送达但定时器没跑」还是
                   「跑了但申请失败」——① 有 CANCEL-ENTER → 回调送达；② 有 TIMER-FIRE → 定时器执行；
                   ③ 有 REAPPLY-RET → 申请有返回。 */
                const detail: string = this.cancelDetailText(info);
                // ★ 2026-11-12：升级窗口内的取消是**我们自己 stop 的**，不能当故障处理
                //   （否则会排一个 30s 后的补申请，跟正在重建的 CAR_KEY 任务撞车）。
                if (this.taskUpgrading) {
                    Logger.add('[长时任务] 升级中主动停止 → 忽略本次取消回调（reason=' + info.reason +
                        '，' + detail + '）');
                    return;
                }
                Logger.add('[任务诊断] CANCEL-ENTER t=' + Date.now() + ' reason=' + info.reason +
                    ' detail=' + detail + ' isRunning=' + this.isRunning);
                Logger.add('[长时任务] 被系统取消（reason=' + info.reason + '，' + detail +
                    '）→ 30s 后查真值补申请');
                this.reapplyTaskAfterCancel();
            });
        }
        catch (e) {
            Logger.add('[长时任务] 注册取消监听失败：' + (e as Error).message);
        }
    }
    /* ================= ★ 1.88 解冻自愈（移植群友稳定版 2026-10-27 层）================= */
    /**
     * 解冻回调：主循环静默超过 THAW_GAP_MS 即判定「刚从冻结里出来」。
     * 冻结期间 Date.now() 照走，但定时器不触发，解冻后一次性补齐——
     * 所以「两次主循环的时间差」是唯一可靠信号。
     */
    private onThawed(gapMs: number): void {
        const sec: number = Math.round(gapMs / 1000);
        Logger.add('[自愈] 检测到解冻：主循环静默 ' + sec + ' 秒（冻结期间 JS 未执行）→ 条件重建 BLE 栈');
        Forensics.task('thaw', true);
        DaemonStat.markThaw(gapMs);
        // ★ 1.100：解冻窗口 = 系统刚给了执行机会（真机实证：亮屏那一秒就解冻）。
        //   若正卡在 60s 退避里，这一拍立刻重试一次（内部 2 分钟节流，防冻结抖动弹成风暴）。
        this.gatt.noteAppResume();
        this.rebuildBleStack('解冻');
        this.selfHealContinuousTask('解冻').catch((e: Error): void => {
            Logger.add('[自愈] 自愈流程异常：' + e.message);
        });
    }
    /**
     * 解冻/任务恢复后的 BLE 栈恢复——**条件重建，不动还在工作的链路**。
     * （群友版 2026-10-27 21:38 实测：无条件重建会把刚连上的链路拆掉，制造连断
     *   抖动并打断 RSSI 累计，靠近判定拖了 14 秒。链路"新鲜"就跳过。）
     */
    private rebuildBleStack(tag: string): void {
        const connected: boolean = this.gatt.isConnected();
        const ageMs: number = connected ? (Date.now() - this.gatt.getLastAliveAt()) : -1;
        const fresh: boolean = connected && ageMs >= 0 && ageMs < 30000;
        if (fresh) {
            Logger.add('[自愈] ' + tag + '：链路仍新鲜（' + Math.round(ageMs / 1000) + 's 前有心跳），跳过重建');
            return;
        }
        try {
            this.scanner.stopContinuous();
        }
        catch (e) { /* 冻结后句柄可能已失效，忽略 */ }
        try {
            this.scanner.ensureContinuous(this.onScanHit);
            this.gatt.ensureStarted();
            Logger.add('[自愈] ' + tag + '：扫描/连接已重建（wasConnected=' + connected +
                '，心跳年龄=' + (ageMs < 0 ? 'N/A' : Math.round(ageMs / 1000) + 's') + '）');
        }
        catch (e) {
            Logger.add('[自愈] ' + tag + '：重建 BLE 栈失败 ' + (e as Error).message);
        }
    }
    /**
     * 长时任务自愈入口：HEAL_MIN_GAP_MS 节流后走 applyTaskIfNone 查真值补申请。
     * ⚠ 不能盲目 startBackgroundRunning：该 API 是**新建**任务（单应用上限 10 条），
     *   群友版实测盲补一天叠了 30 条任务；且蓝牙恢复时系统会自动 resume 原任务。
     */
    private async selfHealContinuousTask(reason: string): Promise<void> {
        if (!this.ctx) {
            return;
        }
        const now: number = Date.now();
        if (this.lastHealAt > 0 && now - this.lastHealAt < HEAL_MIN_GAP_MS) {
            Logger.add('[自愈] ' + reason + '：距上次自愈 ' +
                Math.round((now - this.lastHealAt) / 1000) + 's（< ' + (HEAL_MIN_GAP_MS / 1000) +
                's），跳过');
            return;
        }
        this.lastHealAt = now;
        await this.applyTaskIfNone('解冻自愈·' + reason);
    }
    /**
     * ★ 1.88 真正的「补申请」入口：先查任务真值，**一条都没有**才申请。
     *
     * 所有补申请路径（取消定时器 / 解冻自愈 / 暂停态重申）都必须走这里，
     * 避免「冻结-解冻」与反复取消造成的重复建任务（单应用上限 10 条）。
     *
     * @param reason 触发来源（日志用）
     * @param allowSuspendedOnly 暂停态重申语义：任务记录存在但全部处于暂停态时，
     *   仍允许申请一次以尝试解除暂停（1.87 暂停态重申先例；active 存在则绝不重复申请）。
     */
    private async applyTaskIfNone(reason: string, allowSuspendedOnly: boolean = false): Promise<void> {
        if (!this.ctx) {
            return;
        }
        let total: number = 0;
        let active: number = 0;
        let suspended: number = 0;
        let queryOk: boolean = false;
        try {
            const list: backgroundTaskManager.ContinuousTaskInfo[] = await backgroundTaskManager.getAllContinuousTasks(this.ctx, true);
            queryOk = true;
            total = list.length;
            for (const t of list) {
                if (t.suspendState) {
                    suspended = suspended + 1;
                }
                else {
                    active = active + 1;
                }
            }
        }
        catch (e) {
            Logger.add('[长时任务] 查询任务真值失败，跳过申请（' + reason + '）：' + (e as Error).message);
        }
        if (!queryOk) {
            return;
        }
        if (total === 0) {
            Logger.add('[长时任务] 无任何任务记录 → 补申请（' + reason + '）');
            Forensics.task('selfheal', true);
            await this.startContinuousTask();
            DaemonStat.markReapply();
            Logger.add('[任务诊断] REAPPLY-RET（' + reason + '）');
            return;
        }
        if (allowSuspendedOnly && active === 0 && suspended > 0) {
            Logger.add('[长时任务] ' + total + ' 条任务全部处于暂停态 → 重申一次以尝试解除（' + reason + '）');
            await this.startContinuousTask();
            Logger.add('[任务诊断] REAPPLY-RET suspend-redeclare（' + reason + '）');
            return;
        }
        Logger.add('[长时任务] 已有 ' + total + ' 条任务（active=' + active +
            ' suspended=' + suspended + '）→ 交给系统 resume，不重复申请（' + reason + '）');
    }
    /**
     * 蓝牙适配器开关监听（辅助自愈路径）。
     * ⚠ 冻结期间该回调是否会被补发无法保证（群友版实测），只作辅助兜底；
     *   真正的判据是主循环解冻检测。
     */
    private watchBtState(): void {
        if (this.btStateWatched) {
            return;
        }
        this.btStateWatched = true;
        try {
            access.on('stateChange', (state: access.BluetoothState) => {
                Logger.add('[自愈] 蓝牙状态变更 → state=' + state +
                    '（' + (state === access.BluetoothState.STATE_ON ? 'ON' : '非 ON') + '）');
                if (state === access.BluetoothState.STATE_ON) {
                    this.rebuildBleStack('蓝牙开启');
                    this.selfHealContinuousTask('蓝牙开启').catch((e: Error): void => {
                        Logger.add('[自愈] 蓝牙开启自愈异常：' + e.message);
                    });
                }
            });
            Logger.add('[自愈] 蓝牙状态监听已注册');
        }
        catch (e) {
            Logger.add('[自愈] 注册蓝牙状态监听失败：' + (e as Error).message);
        }
    }
    /**
     * ★ v53：暂停态救援 —— 主动扫描找车机。
     *
     * 依据：华为官方《长时任务》说明，断连进入 suspend 后，系统给应用
     * **最长约 10 分钟**的恢复窗口，但**必须应用自己 startScan + connect**，
     * 系统检测到"蓝牙恢复连接"才重新激活暂停的任务。
     * 旧代码只打了个日志 → 窗口到期即被 cancel，等于放弃保活。
     *
     * 节流：60s 一次（扫描本身耗电，10 分钟窗口内扫 10 次足够）。
     */
    private onSuspendRescue(): void {
        const now = Date.now();
        if (now - this.lastSuspendScanAt < 60 * 1000) {
            return;
        }
        this.lastSuspendScanAt = now;
        try {
            if (Preferences.bleTargetMac().length > 0) {
                // 已有绑定目标 → 持续扫 + 让 GattProbe 走重连，两个都要（主循环可能被冻结）
                this.scanner.ensureContinuous(this.onScanHit);
                this.gatt.ensureStarted();
            }
            else {
                this.scanner.lowPowerWindowScan(this.onScanHit, 2000);
            }
            Logger.add('[长时任务] 暂停态主动扫描已拉起（吃官方 10 分钟恢复窗口）');
            Forensics.task('rescan', true);
            // ★ 1.87→1.88（自动恢复守护 + 防任务叠加）：暂停态下重申长时任务。
            //   改动：① 每轮暂停宽限期只重申一次（suspendReappliedOnce，suspend 回调复位）——
            //   1.87 版每 60s 重申一次，而 startBackgroundRunning 是**新建**任务，
            //   10 分钟宽限窗最多可叠 10 条（单应用上限 10 条，叠满后真申请全失败）；
            //   ② 走 applyTaskIfNone 查真值：已有 active 任务不申请（系统已自动 resume），
            //   全部暂停态才重申一次（1.87 的 23:55:33 重申成功先例保留）。
            if (!this.suspendReappliedOnce) {
                this.suspendReappliedOnce = true;
                this.applyTaskIfNone('暂停态重申', true).catch((e2: Error) => {
                    Logger.add('[长时任务] 暂停态重申异常：' + e2.message);
                });
            }
        }
        catch (e) {
            Logger.add('[长时任务] 暂停态主动扫描异常：' + (e as Error).message);
            Forensics.task('rescan', false);
        }
    }
    /**
     * ★ 2026-11-10（用户：「洗车模式打开后，识别到车辆行驶状态自动关闭洗车模式」）：
     * 洗车/小憩模式的**行驶自愈**——模式开着期间车真的动起来（人在开、被拖走、
     * 洗车机输送带带着走），自动把模式关掉，自动解锁/上锁随即恢复。
     *
     * 为什么必须有：模式的设计是「不自动关闭，必须手动关」，但这恰恰留下一个
     * 危险尾巴 —— 用户洗完车忘了关，上车直接开走，全程自动链都在静音：
     *   · 下车走开**不会自动落锁**（车整段行程门没锁）；
     *   · 到目的地走回车边**不会自动解锁**；
     *   · 长期静音还会污染防重时间戳的语义。行驶中知道模式还开着，就该替用户关掉。
     *
     * 行驶证据（任一成立，且车况缓存 updateAt 在 2 分钟内 —— 休眠旧帧不采信）：
     *   ① speedKmh > 3 —— 最直接的车速实测；
     *   ② movingAt 在 90s 内 —— movingAt 只在「dataTime 前进的新鲜帧 + 车速>3」刷新，
     *      涵盖「上一帧在动、这一帧恰好停等红灯」的间隙；
     *   ③ powerGear === 3（READY）—— 起步瞬间车速还没上来就能命中
     *      （与 10-27 手动熄火漏拦同源的滞后，提前关比等速度证据更稳）。
     *
     * 防误关：证据要**持续** DRIVE_OFF_CONFIRM_MS（10s）才落闸（见 carWashDriveSince 注释）。
     */
    private watchCarWashDriving(): void {
        if (!Preferences.carWashEnabled()) {
            this.carWashDriveSince = 0;
            return;
        }
        const now = Date.now();
        const cs: CarStatus = AppState.carStatus;
        const fresh: boolean = cs.updateAt > 0 && (now - cs.updateAt) < 2 * 60 * 1000;
        const speedNow: boolean = fresh && cs.speedKmh > 3;
        const movedRecently: boolean = fresh && cs.movingAt > 0 && (now - cs.movingAt) < 90 * 1000;
        const ready: boolean = fresh && cs.powerGear === 3;
        if (!speedNow && !movedRecently && !ready) {
            this.carWashDriveSince = 0;
            return;
        }
        const why: string = speedNow ? ('实测 ' + Math.round(cs.speedKmh) + 'km/h')
            : (movedRecently ? (Math.floor((now - cs.movingAt) / 1000) + 's 前实测过车速>3')
                : ('powerGear=3（READY）'));
        if (this.carWashDriveSince === 0) {
            this.carWashDriveSince = now;
            Logger.add('[洗车/小憩] 检测到车辆行驶状态（' + why + '）→ 持续 ' +
                (DRIVE_OFF_CONFIRM_MS / 1000) + 's 将自动关闭本模式');
            return;
        }
        if (now - this.carWashDriveSince < DRIVE_OFF_CONFIRM_MS) {
            return;
        }
        this.carWashDriveSince = 0;
        Logger.add('[洗车/小憩] 车辆行驶中（' + why + '）→ 自动关闭洗车/小憩模式，' +
            '自动解锁/上锁已恢复（手动按钮始终可用）');
        SettingsBus.setCarWash(false);
    }
    /**
     * ★ 2026-11-12（用户：「…ble 蓝牙断开连接 10s 后也自动关闭」）：
     * 洗车/小憩模式的**断链自愈**——模式开着期间车机 BLE 链路断开并持续 10 秒没回连，
     * 自动关掉模式。
     *
     * 与行驶自愈互补，覆盖的是另一条遗忘路径：
     *   · 行驶自愈管「人洗完车直接开走 / 被输送带拖走」→ 车速/READY 证据；
     *   · 本函数管「人洗完车走人、车扔在洗车位」「手机蓝牙被系统掐掉」——车不会动，
     *     行驶证据永远不出现，模式就一直挂着。回家再靠近车**不会自动解锁**，
     *     第二天开走前的一段路自动链也全静音。
     *
     * 判据是「连过再断」而不是「现在没连」（见字段注释）：carWashLinkUp 只在本次模式
     * 开启期间真的连上过车机时才置真，从没连上时不启动计时，避免车不在跟前时
     * 一开模式就被自己关掉。
     *
     * ⚠ 排在他人的主动停扫之后（历史上是停采判定之后）：那类断开不是人走远，
     *   判了等于洗车时每隔 10 秒关一次模式。★ 2026-11-15 停采已拆除，本判据仍在所有停扫决策之后执行。
     */
    private watchCarWashLinkLost(): void {
        if (!Preferences.carWashEnabled()) {
            this.carWashLinkUp = false;
            this.carWashUnlinkSince = 0;
            return;
        }
        // 未认车：没有"连接"可言，不参与判断（也不能拿别的车当证据）。
        if (Preferences.bleTargetMac().length === 0) {
            this.carWashUnlinkSince = 0;
            return;
        }
        const now = Date.now();
        if (this.gatt.isConnected()) {
            this.carWashLinkUp = true;
            this.carWashUnlinkSince = 0;
            return;
        }
        if (!this.carWashLinkUp) {
            return;
        }
        if (this.carWashUnlinkSince === 0) {
            this.carWashUnlinkSince = now;
            Logger.add('[洗车/小憩] 蓝牙已断开 → 持续 ' + (CAR_WASH_UNLINK_OFF_MS / 1000) +
                's 未回连将自动关闭本模式（防忘关后整段行程自动链静音）');
            return;
        }
        if (now - this.carWashUnlinkSince < CAR_WASH_UNLINK_OFF_MS) {
            return;
        }
        this.carWashLinkUp = false;
        this.carWashUnlinkSince = 0;
        Logger.add('[洗车/小憩] 蓝牙断开超过 ' + (CAR_WASH_UNLINK_OFF_MS / 1000) +
            's 未回连 → 自动关闭洗车/小憩模式，自动解锁/上锁已恢复（手动按钮始终可用）');
        SettingsBus.setCarWash(false);
    }
    /**
     * ★ 2026-10-25 长时任务暂停提醒（每 30s 检查，挂在主循环）。
     *
     * 背景：suspend 进入暂停态后系统只给约 10 分钟宽限（实测约 3 分钟就被回收），
     * 此前被回收前用户**毫无感知**。现在 suspend 持续 8 分钟仍未回连 →
     * 发一条可点击提醒通知（赶在窗口耗尽前），用户点击回 App 即可重新布防。
     * 恢复路径（任一）：蓝牙回连（onConnected）/ 长时任务重新申请成功 → 清状态撤通知。
     */
    private checkSuspendAlert(): void {
        if (this.suspendSinceAt === 0)
            return;
        const now = Date.now();
        if (now - this.lastSuspendCheckAt < 30 * 1000)
            return;
        this.lastSuspendCheckAt = now;
        if (this.gatt.isConnected()) {
            this.clearSuspendAlert('蓝牙已回连，长时任务恢复');
            return;
        }
        if (this.suspendAlertSent)
            return;
        if (now - this.suspendSinceAt < 8 * 60 * 1000)
            return;
        this.suspendAlertSent = true;
        this.publishSuspendAlert();
    }
    /** 发暂停提醒通知（带 wantAgent，点击冷启动 MainAbility）。失败静默。 */
    private async publishSuspendAlert(): Promise<void> {
        Logger.add('[长时任务] 暂停已 8 分钟未恢复 → 发提醒通知（窗口约剩 2 分钟）');
        try {
            const info: wantAgent.WantAgentInfo = {
                wants: [{ bundleName: 'com.tangl.car.hmos', abilityName: 'MainAbility' }],
                actionType: wantAgent.OperationType.START_ABILITY,
                requestCode: 0,
                wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
            };
            const agent = await wantAgent.getWantAgent(info);
            const req: notificationManager.NotificationRequest = {
                id: SUSPEND_ALERT_ID,
                content: {
                    contentType: notification.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
                    normal: {
                        title: '蓝牙钥匙已暂停',
                        text: '走近车辆未自动恢复连接 · 点击打开 App 重新布防（保活窗口即将耗尽）'
                    }
                },
                wantAgent: agent
            };
            await notificationManager.publish(req);
        }
        catch (e) {
            Logger.add('[长时任务] 暂停提醒通知发布失败：' + (e as Error).message);
        }
    }
    /** 清暂停提醒状态并撤通知（回连 / 长时任务重新申请成功 / 停守护时调用）。 */
    private clearSuspendAlert(reason: string): void {
        if (this.suspendSinceAt === 0 && !this.suspendAlertSent)
            return;
        this.suspendSinceAt = 0;
        this.suspendAlertSent = false;
        try {
            notificationManager.cancel(SUSPEND_ALERT_ID);
        }
        catch (e) { /* ignore */ }
        Logger.add('[长时任务] 暂停提醒已解除：' + reason);
    }
    /**
     * ★ v53：收到车机帧时记时刻（BOOTSTRAP 判远的证据）。
     * 由 BleDownlink 水位线变化推断，挂在主循环里最省事且零侵入。
     */
    private noteFrameProgress(): void {
        const c: number = BleDownlink.rxCursor();
        if (c !== this.lastFrameCursor) {
            this.lastFrameCursor = c;
            this.lastFrameAt = Date.now();
        }
    }
    private lastFrameCursor: number = -1;
    /**
     * 被取消后自动补申请（30s 去抖，等效「通知不可删除」）。
     *
     * ★ v53 修复（P1 级）：旧实现 `lastTaskReapplyAt = now` 写在**设定定时器时**，
     *   不是实际执行时。后果：30s 内被取消两次（用户滑通知 + 系统回收叠加）→
     *   第二次直接 return 且**不再排新定时器** → 长时任务彻底丢失，
     *   守护进程随时被冻结。现在改为**执行时**才写时间戳，且每次都重新排定时器，
     *   保证「无论取消多少次，总有一次会在 30s 后生效」。
     */
    private reapplyTaskAfterCancel(): void {
        const now = Date.now();
        if (now - this.lastTaskReapplyAt < 30 * 1000) {
            Logger.add('[长时任务] 30s 内已补申请过 → 仍会再排一个定时器（v53：不丢重试）');
        }
        else {
            Logger.add('[长时任务] 安排 30s 后自动重新申请');
        }
        const scheduledAt: number = now;
        setTimeout(() => {
            const firedAt: number = Date.now();
            // ★ 1.88（移植）诊断：定时器真的执行了就一定有这行（区分「没排上」与「迟到」）
            Logger.add('[任务诊断] TIMER-FIRE t=' + firedAt + ' 迟到=' +
                Math.max(0, Math.round((firedAt - scheduledAt - 30 * 1000) / 1000)) + 's isRunning=' + this.isRunning);
            if (!this.isRunning)
                return;
            // ★ 执行时才写时间戳（v53）
            this.lastTaskReapplyAt = Date.now();
            /* ★ 1.88（移植）：取消后的补申请也先查任务真值——冻结期间定时器不执行、
               解冻后集中补跑时系统很可能已自动 resume 原任务，盲补只会凭空叠一条
               （群友版实测一天叠 30 条，单应用上限 10 条）。 */
            this.applyTaskIfNone('取消定时器').catch((e: Error): void => {
                Logger.add('[任务诊断] REAPPLY-THROW ' + e.message);
            });
        }, 30 * 1000);
    }
    private stopContinuousTask(): void {
        if (!this.ctx)
            return;
        try {
            backgroundTaskManager.stopBackgroundRunning(this.ctx);
        }
        catch (e) {
            /* ignore */
        }
    }
    /**
     * ★ 2026-10-25 WorkScheduler 周期自检（保活·死后复活层）。
     *
     * 注册持久化周期 work（isRepeat + isPersisted 跨重启，20 分钟 SDK 硬下限）：
     * 主进程被系统回收后，系统仍会按时拉起 GuardWorkScheduler 扩展 →
     * 读 GuardStore 心跳判活 → 疑似被杀则 2s 快扫判车在场 → 发一键恢复通知。
     */
    /**
     * 注册 WorkScheduler 自愈 work（20 分钟周期 · 持久化跨重启）。
     * ★ 2026-10-25 改为 public + App 启动即调用：兜底不再依赖长时任务申请成功——
     *   即使守护从未启动/首次申请失败，进程死后也有周期判活通道。
     *   守护未运行时扩展读心跳 running=0 秒退，不会误打扰。
     */
    registerSelfHealWork(): void {
        if (!Preferences.guardSelfHealEnabled())
            return;
        if (!this.ctx)
            return;
        try {
            // WorkInfo 的 bundleName/abilityName 是必填字段（v132 SDK 实测）——
            // 指向 GuardWorkScheduler 扩展，系统拉活时按它定位扩展进程。
            const old: workScheduler.WorkInfo = {
                workId: GUARD_WORK_ID,
                bundleName: this.ctx.abilityInfo.bundleName,
                abilityName: 'GuardWorkScheduler',
                // ★ 2026-11-16：stopWork 也走同一套 WorkInfo 校验 —— 条件字段必须带上，
                //   否则系统同样报 401「workinfo condition cannot be empty」（即使只是停任务）。
                isCharging: false,
                batteryStatus: workScheduler.BatteryStatus.BATTERY_STATUS_LOW_OR_OKAY,
                storageRequest: workScheduler.StorageRequest.STORAGE_LEVEL_LOW_OR_OKAY
            };
            try {
                workScheduler.stopWork(old);
            }
            catch (e) { /* 首次注册时没有旧 work */ }
            const work: workScheduler.WorkInfo = {
                workId: GUARD_WORK_ID,
                bundleName: this.ctx.abilityInfo.bundleName,
                abilityName: 'GuardWorkScheduler',
                isRepeat: true,
                isPersisted: true,
                repeatCycleTime: 20 * 60 * 1000,
                parameters: { 'purpose': 'guard_self_heal' },
                // ★★★ 2026-11-16（用户：「顺手补一个 condition 来消掉这段红字」）：
                //   ⚠ 本 SDK 的 WorkInfo **没有** `condition` / `WorkCondition` 字段
                //   （逐行核对 @ohos.resourceschedule.workScheduler.d.ts:38-192，全 SDK 对
                //   `WorkCondition` 0 命中），写成 condition: { workId, conditionType, condition:'' }
                //   只会编译失败。系统那句 401「workinfo condition cannot be empty」的真实含义是：
                //   **每个** WorkInfo 都至少要带一个触发条件字段（startWork / stopWork 共用同一套校验）；
                //   只给 workId/isRepeat/repeatCycleTime 会被判「条件为空」而拒收，最终由 system 侧
                //   映射成 970000501，被下面的 try/catch 显示成「已存在」。
                //   实测（342 首版 13:23）：只给 startWork 的 work 补条件，红字仍有 4 行 ——
                //   另外 2 次来自 stopWork(old) 与注销路径的 WorkInfo；两处都补上后归 0。
                //   ⇒ 这里补齐三个**最宽**的条件，等价于「不附加任何门槛」：
                //     isCharging=false         不要求充电；
                //     batteryStatus=LOW_OR_OKAY 低电也照跑；
                //     storageRequest=LOW_OR_OKAY 存储紧也照跑。
                //   ⚠ 故意不写 networkType —— NETWORK_TYPE_ANY 仍意味着「得联网」，
                //   断网时自愈会被白白推迟；这三分句都不含联网前提。
                isCharging: false,
                batteryStatus: workScheduler.BatteryStatus.BATTERY_STATUS_LOW_OR_OKAY,
                storageRequest: workScheduler.StorageRequest.STORAGE_LEVEL_LOW_OR_OKAY
            };
            workScheduler.startWork(work);
            Logger.add('[自愈] 已注册系统拉活（20 分钟周期 · 持久化跨重启）');
        }
        catch (e) {
            // 自愈注册失败不影响守护本体（长时任务照常）。
            // ★ v132 经验：`9700005 already added` 是**正常**的——work 已持久化注册、
            //   跨重启有效，降级为一行提示，不当故障。
            const msg: string = (e as Error).message;
            if (msg.indexOf('9700005') >= 0 || msg.indexOf('already added') >= 0) {
                Logger.add('[自愈] 已存在（正常，持久化注册仍有效）');
            }
            else {
                Logger.add('[自愈] 注册失败（不影响守护本体）：' + msg);
            }
        }
    }
    private unregisterSelfHealWork(): void {
        if (!this.ctx)
            return;
        try {
            const work: workScheduler.WorkInfo = {
                workId: GUARD_WORK_ID,
                bundleName: this.ctx.abilityInfo.bundleName,
                abilityName: 'GuardWorkScheduler',
                isCharging: false,
                batteryStatus: workScheduler.BatteryStatus.BATTERY_STATUS_LOW_OR_OKAY,
                storageRequest: workScheduler.StorageRequest.STORAGE_LEVEL_LOW_OR_OKAY
            };
            workScheduler.stopWork(work);
            Logger.add('[自愈] 已注销系统拉活');
        }
        catch (e) {
            /* ignore */
        }
    }
    private async requestPerms(): Promise<void> {
        if (!this.ctx)
            return;
        try {
            // 鸿蒙没有 UIAbilityContext.requestPermissionsFromUser，
            // 要走 abilityAccessCtrl 的 AtManager（ATM）。
            const atManager = abilityAccessCtrl.createAtManager();
            const res = await atManager.requestPermissionsFromUser(this.ctx, PERMS);
            const granted = res.authResults.every((r: number) => r === 0);
            Logger.add(granted ? '蓝牙/定位权限已授权' : '部分权限未授权：后台扫描可能受限');
        }
        catch (e) {
            Logger.add('申请权限异常：' + (e as Error).message);
        }
    }
    /** 用户主动停止（对应安卓 BleScanService.stop）。 */
    stop(): void {
        this.userStopped = true;
        this.teardown();
    }
    /**
     * 用户手动「立即连接 / 重新连接」：**强制重启**守护（含扫描）。
     *
     * ★ 2026-10-17 真机修复（用户「蓝牙不能启动扫描」）：
     *   旧实现 keeperStart 只申请长时任务、proximityStart 只 ensureStarted()，
     *   而 ensureStarted 遇 `userStopped` 直接 return、遇 `isRunning` 也直接 return ——
     *   只要守护被停过一次（或扫描栈被系统掐掉），用户再点「立即连接」永远没反应，
     *   扫描/连接再也起不来。这里复位 userStopped 并 teardown 后重建，
     *   保证点一次就一定重新走「申请长时任务 → 开扫 → 建链」全流程。
     */
    restartFromUser(): void {
        this.userStopped = false;
        // ★★★ 2026-11-17（现场证据）：用户在车边看到「待命」会连点「立即连接」，
        //   而这里 teardown() 会把 GattProbe 的客户端整个销毁（hilog 里就是
        //   `BTA_GATTC_AppDeregister` + `CANCEL_OPEN`）——正在进行的 12s 建链被亲手撤掉。
        //   诊断包实测：09:49:09、09:49:18、09:50:26 三次点击，每次都把在途建链撕一次，
        //   于是「点得越勤 → 越连不上」，形成负面循环。
        //   对策：建链在途时**不拆客户端**，只把退避清零、催一次（等于"再等等"）。
        if (this.gatt.hasInflightConnect()) {
            Logger.add('[守护] 用户点「连接」→ 建链已在途，不拆客户端（避免亲手撤掉 CANCEL_OPEN）');
            this.gatt.noteAppResume();
            // ★ 3.06.25：点「连接」= 明确要用车 → 开近场窗（在途宽限 9s），别 5s 一到就重开一代。
            this.gatt.noteNearSentinel('用户点连接');
            return;
        }
        if (this.isRunning) {
            Logger.add('[守护] 用户点「连接」→ 强制重启扫描与连接');
            this.teardown();
        }
        this.ensureStarted();
    }
    /**
     * UI 手动控车：任意指令（不受自动化开关限制）。
     *
     * ★ 2026-10-17 真机修复（"车辆控制功能还未走通"）：
     *   安卓 WebBridge.cmd 执行完会 `push("onCmd", {...})` —— H5 的 onCmd 是**唯一**结果出口：
     *   解除按钮 busy、弹成功/失败、刷新车况、失败时唤起扫码窗。鸿蒙侧此前从不推 onCmd，
     *   于是界面永远"点了没反应、按钮一直转圈"。这里把执行结果回传给桥层。
     */
    manualControl(action: CarAction, onDone?: (o: ControlOutcome) => void): void {
        // ★ 2026-10-23（对齐上游 CarStateGate「speed>0 拒绝一切远程控制」，
        //   用户「按建议动作清单补正」第 3 条）：手动指令补上**行驶中拦截**。
        //   此前车速门控只拦自动锁车，手动在行驶中也能发锁车/关窗/熄火等指令。
        //   判据复用 movingAt 机制（只在「新鲜帧 + dataTime 前进 + 车速>3」时刷新，
        //   停车后 75s 自然放行，车机休眠旧帧不会误拦），并保留「明确停车证据」
        //   （powerGear=1 且同帧无车速）的立即放行 —— 与自动锁车同一套口径。
        const cs: CarStatus = AppState.carStatus;
        const movingRecently: boolean = cs.movingAt > 0 &&
            (Date.now() - cs.movingAt) < ProximityConfig.STOP_CONFIRM_MS;
        const parkedEvidence: boolean = cs.powerGear === 1 && cs.speedKmh <= 3;
        if (movingRecently && !parkedEvidence) {
            const agoS: number = Math.floor((Date.now() - cs.movingAt) / 1000);
            this.manualBlocked(action, onDone, agoS + 's 前实测 ' + Math.round(cs.speedKmh) + 'km/h');
            return;
        }
        // ★ 2026-10-27（用户：「行驶过程中手动点熄火实际是拦截的，参考行驶过程中点击
        //   锁车的提示进行提示」）：补上**起步瞬间漏拦**。
        //   实证（10-27 01:25）：走近解锁后 73s 内车况停在旧帧「停车」；01:25:38 行驶中
        //   点熄火 → movingAt 还没记录（云端新帧 01:25:44 才到）→ 判据全过 → 指令直通
        //   云端下发；01:25:47 再点锁车时 movingAt 已记录 → 才被拦截。同一次行驶，
        //   熄火漏拦、锁车被拦 —— 用户看到的「提示不一致」本质是这一条数据滞后。
        //   复核条件（三者同时成立才拉，避免正常场景每次手动都多等一次网络）：
        //     ① 蓝牙仍连接（人在车边/车内；停车过夜 BLE 早断，不会触发）；
        //     ② 车况缓存 updateAt 已超 60s（正常前台轮询 15s 一拍，超时即已断供）；
        //     ③ 上面的既有判据没拦（拦了就不用复核）。
        //   复核动作：现拉一次实时车况（8s 超时，复用临时下车的 fetchFreshStatus），
        //     实测车速>3 → 拦截（提示与锁车拦截**同一句式**：车辆行驶中（实时 xkm/h），已拦截）；
        //     拉不到/非行驶 → 照常执行（不因网络差卡死手动操作）。
        const staleMs: number = cs.updateAt > 0 ? (Date.now() - cs.updateAt) : -1;
        if (this.gatt.isConnected() && staleMs > 60 * 1000) {
            const ageS: number = Math.floor(staleMs / 1000);
            Logger.add('[控车] 车况已 ' + ageS + 's 未更新（刚起步时行驶证据可能还没记进来）' +
                '→ 现拉实时车况复核后再执行');
            this.fetchFreshStatus(8000).then((fetched: CarStatus | null): void => {
                if (!this.isRunning) {
                    return;
                }
                if (fetched !== null && fetched.speedKmh > 3) {
                    this.manualBlocked(action, onDone, '实时 ' + Math.round(fetched.speedKmh) + 'km/h');
                    return;
                }
                if (fetched !== null) {
                    Logger.add('[控车] 实时车况 speed=' + fetched.speedKmh + 'km/h → 非行驶，放行');
                }
                else {
                    Logger.add('[控车] 实时车况拉取超时/失败 → 不阻塞手动操作，照常执行');
                }
                this.runAction(action, '手动', onDone).catch((e: Error) => {
                    Logger.add('[控车] 手动指令异常：' + e.message);
                    if (onDone) {
                        onDone({ ok: false, detail: '执行异常：' + e.message, via: '' });
                    }
                });
            }).catch((e: Error) => {
                Logger.add('[控车] 行驶复核异常（按放行处理）：' + e.message);
                this.runAction(action, '手动', onDone).catch((e2: Error) => {
                    Logger.add('[控车] 手动指令异常：' + e2.message);
                    if (onDone) {
                        onDone({ ok: false, detail: '执行异常：' + e2.message, via: '' });
                    }
                });
            });
            return;
        }
        this.runAction(action, '手动', onDone).catch((e: Error) => {
            Logger.add('[控车] 手动指令异常：' + e.message);
            if (onDone) {
                onDone({ ok: false, detail: '执行异常：' + e.message, via: '' });
            }
        });
    }
    /**
     * 手动指令的「行驶中拦截」统一出口（★ 2026-10-27）。
     *
     * 三件事一次做完：
     *   ① 运行日志（排障用）；
     *   ② 台账记一条 skipped=true「未执行」—— 之前拦截只弹 toast 不进操作日志，
     *      toast 2.6 秒就消失，错过就什么痕迹都没有（用户诉求「参考锁车的提示」，
     *      锁车被拦能查日志、熄火被拦却查不到，这条补齐）；
     *   ③ onDone 回推 H5 → toast「xx失败：车辆行驶中（…），已拦截」，
     *      锁车/解锁/熄火/关窗共用同一句式。
     */
    private manualBlocked(action: CarAction, onDone?: (o: ControlOutcome) => void, evidence: string = ''): void {
        Logger.add('[控车] 车辆行驶中（' + evidence + '）→ 拦截手动指令');
        this.logSkip(action, '手动', '车辆行驶中（' + evidence + '），已拦截');
        if (onDone) {
            onDone({ ok: false, via: '',
                detail: '车辆行驶中（' + evidence + '），已拦截' });
        }
    }
    onAppDestroy(): void {
        this.teardown();
    }
    private teardown(): void {
        this.isRunning = false;
        AppState.daemonRunning = false;
        // ★ 2026-10-25：守护停了 → 心跳 running 标志置 0（WorkScheduler 扩展不再打扰）+ 注销自愈 work
        GuardStore.setRunning(false);
        this.unregisterSelfHealWork();
        this.clearSuspendAlert('守护已停止');
        // ★ 2026-10-26：守护停了 → 云端队列里还没下发的条目如实取消（不让它们空等到 30s 超时）
        CloudCmdQueue.clear('后台守护已停止');
        if (this.mainTimer !== null) {
            clearInterval(this.mainTimer);
            this.mainTimer = null;
        }
        if (this.watchdogTimer !== null) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
        if (this.statusTimer !== null) {
            clearInterval(this.statusTimer);
            this.statusTimer = null;
        }
        this.statusSec = -1;
        if (this.pollRestartTimer !== null) {
            clearTimeout(this.pollRestartTimer);
            this.pollRestartTimer = null;
        }
        this.stopLockAlarm();
        // ★ 1.89：守护停了 → 撤掉锁后兜底熄火检查
        this.cancelPostLockPowerCheck();
        // ★ 2026-11-07：守护停了 → 拉门布防一并撤销（连同云端轮询定时器），
        //   否则布防窗内还会继续打云端，且下次启动会拿陈旧基线判一次。
        DoorStartWatcher.reset();
        // ★ 2026-11-24：微动节拍随守护一起停（它只在有 GATT 会话时才有意义）
        MicroSwitch.stop();
        this.gatt.stop();
        this.scanner.stopContinuous();
        this.stopContinuousTask();
        try {
            notificationManager.cancel(NOTIFICATION_ID);
        }
        catch (e) { /* ignore */ }
        Logger.add('后台守护已停止');
    }
    private mainLoop = (): void => {
        // ★ 1.88（移植群友稳定版 2026-10-27）：解冻检测。冻结期间 JS 全停，
        //   解冻后定时器在同一拍集中触发——用「两次主循环的间隔」判断是否刚从
        //   冻结里出来，比任何系统事件都可靠。
        const now: number = Date.now();
        const gap: number = this.lastLoopAt > 0 ? now - this.lastLoopAt : 0;
        this.lastLoopAt = now;
        if (gap > THAW_GAP_MS) {
            this.lastThawAt = now;
            this.onThawed(gap);
        }
        // ★ 1.90：冻结感知喂给 GATT 探针 —— 在途建链遇冻结重新计时，
        //   防止解冻第一拍把正在建立的链误判「超时」杀掉（10-30 真机实证）。
        this.gatt.noteLoopGap(gap);
        // ★ 2026-11-22（「1+2」第 2 条）：按本车帧计时的扫描命中自愈 ——
        //   必须放主循环里：扫描"看起来在跑、附近也一直有别的设备帧"时，restart() 不会被调用，
        //   只在 restart() 里评估等于没评估（11-21 全天 `退回全量` 0 条就是这么来的）。
        try {
            this.scanner.checkCarHitSelfHeal();
        }
        catch (e2) {
            /* 自愈失败不影响主循环 */
        }
        try {
            this.loopOnce();
        }
        catch (e) {
            Logger.add('主循环异常：' + (e as Error).message);
        }
    };
    private loopOnce(): void {
        // ★ 2026-10-25：守护心跳（30s 节流写盘）——WorkScheduler 扩展判活依据。
        //   心跳停更 ≥3 分钟 → 扩展侧判定守护疑似被杀，快扫发一键恢复通知。
        const beatNow = Date.now();
        if (beatNow - this.lastBeatAt >= GUARD_BEAT_WRITE_MS) {
            this.lastBeatAt = beatNow;
            GuardStore.init(this.ctx);
            GuardStore.beat();
        }
        // ★ 2026-11-09 夜（用户：「媒体蓝牙一断开，说明人正在下车。断开后 10 秒内不再
        //   自动解锁、也不再布防『拉门上电』」）：
        //   周期采样媒体蓝牙连接态，只为捕捉「连着 → 不连」的**断开边沿**（内部 5s 节流）。
        MediaBtProbe.sampleLink();
        // ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
        //   「人在车内」判定的周期采样（内部 1.5s 节流）。它只读电源类型这一个系统字段，
        //   与上面的媒体蓝牙采样各自独立：媒体看"车机通不通电"，无线充电看"手机在不在车里"。
        //   位置放在任何停扫决策**之前** —— 人可能正坐在车里，这个状态需要一直新鲜。
        WirelessCharge.sample();
        // ★ 2026-11-15：WiFi 连接态改用异步接口刷进缓存（3s 节流），
        //   车内抑制的 WiFi 证据与 WiFi 开关读数都读这份缓存 —— 同步接口真机上会间歇读空，
        //   一拍读空就翻成"未命中"，翻的那一拍放行自动解锁/上锁。
        BgScanPause.refreshLinked();
        // ★ 2026-11-10（用户：「洗车模式打开后，识别到车辆行驶状态自动关闭洗车模式」）：
        //   行驶自愈检查。
        this.watchCarWashDriving();
        // ★ 2026-11-15（用户：「彻底拆掉 `BgScanPause` 的停扫分支」）：
        //   这里原来有一段「家用 WiFi / 定时时段 / 充电中 → 后台停采」，命中就 `stopContinuous()` 并
        //   `return`，整条判定链（发动作 / 布防 / 熄火）都不跑。该判定已随「删除后台停采」下线，
        //   服务层也一并拆掉（`shouldPause()` 已删除）—— 此后不再存在"因为连了 WiFi 就停止判定"这件事。
        //   车内抑制（WiFi 证据）不受影响：它拦的是**自动动作**，由上面的 `InCarSuppress.active()` 负责。
        // ★ 2026-11-12（用户：「…ble 蓝牙断开连接 10s 后也自动关闭」）：
        //   断链自愈。只有"真的在扫、真的该连着"的时候断开才算数。
        this.watchCarWashLinkLost();
        // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`MicroChannel.tick()` 已移除 ——
        //   它是遥控通道 3s 时间驱动节拍的唯一调用点，通道功能下线后没有任何订阅者了。
        // ★ 2026-10-25：长时任务暂停提醒检查（30s 节流，8 分钟未恢复发提醒）
        this.checkSuspendAlert();
        const mac = Preferences.bleTargetMac();
        if (mac.length === 0) {
            // ★ 2026-11-17（对齐安卓 3.23.98 `ensureContinuousScan(idle=true)`）：
            //   未认车从「2s 窗口扫 + 间隔」改成 **BALANCED 常驻扫（一直不停）**。
            //   安卓 3.16.x 的定案写在 `startScanning` 里：「未认车 = 用户正站在车边配对，
            //   恰恰是最不该按省电逻辑跑的阶段」；窗口扫每 5s 一轮 startScan，一家就把
            //   4 次/30s 的配额吃满，把真正有用的重建全挡在门外。
            //   ★ 用户主动打开「附近设备」列表时会切全量持续扫（见 pickerOpen），此时不要抢。
            if (!this.pickerOpen) {
                this.scanner.ensureIdle(this.onScanHit);
            }
        }
        else {
            // ★ 3.16.28「常连模式」→ ★ 2026-11-15 删除（用户：「常连 / 趋势的键与读代码一并删」）：
            //   常连开 = 连接后不停扫。该选项连同 `always_conn` 一起下线，判定固定为
            //   「连接着且读数健康 ⇒ 停扫省电」，与安卓默认态一致。
            // ★ 另一条独立判据（fix87 断档兜底）：连接读数超过 CONN_RSSI_MISS_MS 没刷新
            //   ⇒ 连接这条源实际不可用 ⇒ 扫描也不能停（属数据源健康，与常连无关，保留）。
            const gattLinked: boolean = this.gatt.isConnected();
            // ★ fix87：连接读数是否还在刷新（100 是 GattProbe.INVALID_RSSI 哨兵）。
            const connR: number = this.gatt.getLastConnRssi();
            const connReadable: boolean = gattLinked && connR >= -127 && connR <= -1;
            if (!gattLinked) {
                this.connRssiMissAt = 0;
            }
            else if (connReadable) {
                // 读数回来了 → 立刻恢复「连接优先、停扫省电」的原形态
                this.connRssiMissAt = 0;
            }
            else if (this.connRssiMissAt === 0) {
                this.connRssiMissAt = Date.now();
            }
            // 断档超窗 ⇒ 连接这条数据源实际不可用，扫描不能停（否则连广播兜底都没了）
            const connRssiDead: boolean = this.connRssiMissAt > 0
                && Date.now() - this.connRssiMissAt >= BleDaemonImpl.CONN_RSSI_MISS_MS;
            if (gattLinked) {
                if (connRssiDead) {
                    this.scanner.ensureContinuous(this.onScanHit);
                }
                else {
                    this.scanner.stopContinuous();
                }
            }
            else {
                // ★ 2026-11-17（用户：「扫描侧 2 与 1116 对齐」）：**未连时一律 LOW_LATENCY 常驻**。
                //   1116 就是这么干的（`baseline-v30357/service/BleDaemon.ts:2444-2446`）：
                //   `scanner.ensureContinuous()` + `gatt.ensureStarted()`，没有稀疏档。
                //   我们上一轮对齐安卓 3.23.98，加了「直连不 LIVE + 15s 无本车帧 → LOW_POWER 稀疏档」，
                //   稀疏档是芯片低占空比（约 500ms 窗 / 4.5s 间隔），AP 侧几乎没有 BLE 事件 ——
                //   系统「长时任务活动检查」因此判我们不在用蓝牙，长时任务的蓝牙豁免到期 →
                //   Doze 冻结 → 卡片被摘（今天 20 次）。所以这条差异按 1116 撤回。
                this.scanner.ensureContinuous(this.onScanHit);
                this.gatt.ensureStarted();
            }
            const tickAt = Date.now();
            const roundGapMs = this.lastTickAt > 0 ? tickAt - this.lastTickAt : ProximityConfig.SCAN_ROUND_MS;
            this.lastTickAt = tickAt;
            // ★ v55：阈值解析统一走标定层 —— 标定生效时用锚点相对阈值（enter=锚点-12dB），
            //   未标定时原样返回用户手调值。日志只在标定态首次生效时打一条。
            const th = Preferences.resolveThresholds();
            if (th.calibrated && !this.calLogDone) {
                this.calLogDone = true;
                Logger.add('[邻近] ★ 标定生效：锚点 ' + th.anchor + ' → enter=' + th.enter +
                    ' / exit=' + th.exit + '（锚点相对阈值）');
            }
            else if (!th.calibrated) {
                this.calLogDone = false;
            }
            // ★ 2026-10-17：广播帧兜底 —— GATT 未连接（钥匙会话没建立/车机休眠）但
            //   5 秒内扫到过车机广播时，用广播 RSSI 继续判定与画波形（对齐安卓：
            //   安卓的主要数据源就是扫描回调的广播 RSSI，不依赖 GATT 连接）。
            //   连接 RSSI 永远优先（它更准、更连续），广播只在连接缺席时补位。
            const gattOk: boolean = this.gatt.isConnected();
            const gattRssi: number = this.gatt.getLastConnRssi();
            // ★ 广播新鲜期 45s，对齐安卓 3.15.90 的修复（实测车机约每 30s 才广播一帧，
            //   新鲜期取 3.5s/5s 这种短窗会让两次广播之间 25s+ 被判无样本 ⇒ 波形断流、判定冻结）。
            const advFresh: boolean = Date.now() - this.advAt < ProximityConfig.ADV_FALLBACK_MS;
            // ★ fix87：不只是「没连上」才用广播 —— 连上但读数无效（车机不回 RSSI）
            //   同样要广播补位，否则波形/判定会整段空白（真机复现：已绑定 + 已连接，
            //   蓝牙页「信号」格与示波器全空，而广播其实一直收得到）。
            const gattRssiOk: boolean = gattOk && gattRssi >= -127 && gattRssi <= -1;
            const advUsable: boolean = advFresh && this.advRssi >= -120 && this.advRssi <= -1;
            // ★★★ 2026-11-22（三件套第 1 条）：连接读数**读取失败**时改用扫描帧兜底。
            //   旧实现在 getRssiValue 失败时只打日志、lastConnRssi 仍保留上一次的真实值，
            //   于是 gattRssiOk 一直为真 ⇒ 广播兜底永远不触发，判定继续吃 -95~-97 的旧读数。
            //   现在：失败窗口（2.5s）内只要有新鲜广播帧，就按广播 RSSI 判定/画波形。
            const readFailed: boolean = this.gatt.readFailedWithin(BleDaemonImpl.CONN_RSSI_FAIL_GRACE_MS);
            const preferAdv: boolean = readFailed && advUsable;
            if (preferAdv && Date.now() - this.advFallbackLogAt >= 30000) {
                this.advFallbackLogAt = Date.now();
                Logger.add('[采样] 连接读数读取失败（getRssiValue 2900099 类）→ 改用扫描帧兜底：'
                    + this.advRssi + 'dBm（' + Math.round((Date.now() - this.advAt) / 1000) + 's 前）');
            }
            const useAdv: boolean = preferAdv || (!gattRssiOk && advUsable);
            const primaryRssi: number = gattRssiOk ? gattRssi : (useAdv ? this.advRssi : -100);
            // ★ 3.06.48（对齐安卓 3.24.67 连接拓扑口径）：判定源**显式化**。
            //   安卓每 1s 一条 `方案=阈值(纯直连)｜直连=LIVE/新鲜｜源=连接｜…｜路=4/最强-66dBm｜各路=…`
            //   （诊断包 9 分钟 497 条，源=连接 483 / 源=广播 14）。鸿蒙本来就是「连接优先、
            //   陈旧才降级」，只是没写出来；这里按同一格式输出，并把多路台账与通道分账挂上去。
            //   只在有活样本时打，否则白白刷屏、把别的日志挤出诊断包。
            if (gattRssiOk || advUsable) {
                const srcKey: string = (useAdv ? 'A' : 'C') + (gattOk ? '1' : '0') + (readFailed ? '1' : '0');
                if (srcKey !== this.lastSrcKey || Date.now() - this.srcLogAt >= 1000) {
                    this.lastSrcKey = srcKey;
                    this.srcLogAt = Date.now();
                    const connAge: number = this.gatt.getLastConnRssiAt() > 0
                        ? Math.round((Date.now() - this.gatt.getLastConnRssiAt()) / 1000) : -1;
                    const srcTxt: string = useAdv
                        ? ('源=广播｜直连=' + (gattOk ? 'LIVE' : 'DOWN') + '/陈旧' + connAge + 's'
                            + '（原因=' + (readFailed ? '读失败' : '读数无效') + '）')
                        : ('源=连接｜直连=' + (gattOk ? 'LIVE' : 'DOWN') + '/新鲜');
                    // 通道分账：鸿蒙同一段射频只有「连接」「扫描」两条，安卓的「托管」通道这里没有
                    const slotTxt: string = '槽=连' + (gattOk ? '1' : '0') + '/扫'
                        + (this.scanner.tierNow().length > 0 ? '1' : '0') + '/托管-';
                    Logger.add('[判定源] 方案=阈值(纯直连)｜' + srcTxt
                        + '｜RSSI=' + (primaryRssi > -127 ? primaryRssi : '无效')
                        + '｜' + CarEmitter.digest() + '｜' + slotTxt);
                }
            }
            // 本拍用到的那个样本的**采样时刻**（连接态读 / 广播帧；两路都是自带时间戳的真样本）
            const _sampleAt: number = useAdv ? this.advAt : this.gatt.getLastConnRssiAt();
            this.curSampleAt = _sampleAt;
            // ★ 3.06.70：磁力闸门每秒重算一次。闸门三条输入（GATT 连上 / DK 就绪 / 信标裁决）
            //   都会在"用户已经打开开关之后"才变成真 —— 不在这里补算，那一次错过就永远不采。
            //   `MagSense.refresh()` 幂等（need === started 时直接返回），不会反复开关传感器。
            if (Date.now() - this.magRefreshAt >= 1000) {
                this.magRefreshAt = Date.now();
                MagSense.refresh();
            }
            // ★ 2026-11-15（C2/C3）：每拍采一次门/箱长记忆（纯读，帧/云端都新鲜才写）。
            CarOpenMemo.sample();
            this.engine.tick({
                connected: gattRssiOk || useAdv,
                connRssi: primaryRssi,
                // ★ 2026-11-15（用户「按 1→3 落地」）：带上这条读数自己的采样时刻。
                //   主循环 250ms、RSSI 采样 500ms —— 引擎靠它做到"同一物理样本只喂一次滤器"；
                //   广播兜底时用广播帧时刻（否则会把上一拍的连接态样本当成新样本再喂一遍）。
                connSampleAt: _sampleAt,
                lastAliveAt: useAdv ? this.advAt : this.gatt.getLastAliveAt(),
                actionBusy: this.actionBusy,
                enterThreshold: th.enter,
                exitThreshold: th.exit,
                roundGapMs,
                // ★ v53：接通 debounceN（此前是死配置 —— UI 能调、引擎不读，调了没效果）
                // ★ v54：拆开"单值双用"遗留 —— UI 的去抖 N 只管解锁确认（nearConfirm）；
                //   锁车确认固定走引擎常量 CONN_FAR_CONFIRM（引擎侧本来就取两者 max，
                //   旧写法让用户把 N 调小会连带把锁车快速兜底也放松，语义混乱）。
                nearConfirm: Preferences.debounceN(),
                // ★ 2026-10-26：锁车确认轮数仍由 CONN_FAR_CONFIRM 承载（真源是蓝牙页
                //   「波形采样调整」卡的 scan.farConfirmMs，AdvParams.apply() 已换算成轮），
                //   设置页只是同一份值的另一种口径，见 AdvParams.lockConfirmRounds()。
                farConfirm: ProximityConfig.CONN_FAR_CONFIRM,
                // ★ 2026-10-26：锁车概率窗口（24 轮内命中数）改为可调，默认 15 与原常量一致。
                farWindowHits: Preferences.lockWindowHits(),
                // ★ v53：BOOTSTRAP 判远三条件所需证据
                lastFrameAt: this.lastFrameAt,
                pendingAction: this.actionBusy || this.activeDir.length > 0,
                // ★ 3.06.26（对齐安卓 3.24.39「恢复直通」护栏）：人在车内就不启用直通。
                //   与自动动作那两道 gate 同一口径：车内抑制（充电 / 媒体 / WiFi）或信标判在车内。
                inCar: InCarSuppress.active() || BeaconSense.inCar(),
            });
        }
        this.ensureScanAlive();
        // ★ 无条件喂给标定器：mark()（手动打点）要随时能取到"当前读数"，
        //   与其等录制开始后才开始攒，不如每轮都同步一份。
        //   push 只在 recording=true 时才留样本，所以放在这里是安全的；
        //   录制入口也因此不再依赖「谁在订阅 AppState」（原先只有 Debug 页在订阅时才录，
        //   在蓝牙页点开始录制是收不到样本的）。
        this.noteFrameProgress();
        RssiRecorder.observe(this.engine.lastRssi, this.engine.proximity);
        RssiRecorder.push(this.engine.lastRssi, this.engine.lastRssiAvg, this.engine.proximity);
        // ★ 2026-10-17：示波器波形历史（H5 的 scopeHistory 数据源）。
        //   只在**有活样本**时喂点：断开后引擎把 lastRssi 压成 -100 哨兵值，
        //   照写就会在波形底部拉出一条假平线（安卓 3.15.113 用户明确报过这个现象）。
        //   息屏取样本关着时，后台只记"够画趋势"的低频点（每 3s 一个），省电又不至于断流。
        const _bgThin: boolean = !AppState.appForeground && !this.diagMode;
        // ★ 2026-11-15（用户「按 1→3 落地」）：**只在有新物理样本时下点** ——
        //   旧实现每 250ms 无条件 add，而采样 500ms 一次 ⇒ 一半是同一读数的重复点，
        //   曲线看着就是一串小平台。安卓 `BleScanService.kt:4829-4835` 同口径
        //   （`newFrame && judged != null` 才 scopeAddPoint），失联时段不落点 ⇒ 由
        //   BleView.restoreHistory 的格映射自然断线（等价于安卓插 (0,0) 断点）。
        if (this.engine.lastRssi > -100 && this.curSampleAt !== this.lastScopeSampleAt) {
            this.lastScopeSampleAt = this.curSampleAt;
            if (!_bgThin || Date.now() - this.lastScopeBgAt >= 3000) {
                this.lastScopeBgAt = Date.now();
                // ★ 2026-11-16（B5 对齐安卓 `scopeAddPoint` 的融合采样）：
                //   每个点都带上增强信标的实时读数（`bcnOutRssi()`），波形画第二条曲线。
                //   没配增强信标 / 6s 无帧时是 0 ⇒ 图上断开一截，不画假平线。
                ScopeRecorder.add(Date.now(), this.engine.lastRssi, this.engine.lastSmooth, BeaconSense.outRssi());
            }
        }
        this.pushState();
    }
    /** 扫描命中（目标 MAC 或 BYD 车机）：确保 GattProbe 已起（它要 MAC 才能连）。 */
    /** ★ 3.06.25：近场预热认证的去抖时刻（15s 内最多一次）。 */
    private lastPrewarmAt: number = 0;
    /** ★ 3.06.25：近场预热认证门槛（强广播 ≥ 此值即视为"人在往车边走"）。 */
    private static readonly PREWARM_RSSI: number = -88;
    /**
     * ★★★ 3.06.25（走近提速 · 第 2 条「预热认证」）：
     *
     * 目标：把 Legacy 认证那 4~5s **藏进用户走路的那几秒**，而不是等他站到门把手前才开始跑。
     *
     * 触发：扫到本车广播且 ≥ PREWARM_RSSI（-88dBm），或磁力/亮屏哨兵命中 —— 这些证据说明
     *   人已经在往车这边走，意图还没到"要开门"，但会话可以在这一刻先备好。
     * 不做什么：
     *   · 不伪造动作、不发控车帧（纯建会话，零副作用，与 DK 的 autoProbe 同语义）；
     *   · 不绕门闸（busy 短退避 / 冷却照旧生效，3.06.46 起冷却 1 分钟、60s 不重跑已归零）——
     *     预热只是"把首轮提前"，绝不制造重连风暴；
     *   · 认证失败不进 failCount 的额外惩罚（recordFail 已分级，37 只短退避）。
     */
    private prewarmLegacy(reason: string): void {
        const now: number = Date.now();
        if (now - this.lastPrewarmAt < 15000) {
            return;
        }
        if (!this.gatt.isConnected()) {
            return;
        }
        const dev = GattProbe.getDevice();
        const send = GattProbe.getSendChar();
        if (dev === null || send === null) {
            return;
        }
        if (LegacyAuth.hasSession() || LegacyAuth.isRunning()) {
            return;
        }
        if (LegacyAuth.isCoolingDown() || LegacyAuth.isBusyBackoff()) {
            return;
        }
        if (!LegacyAuthImpl.hasCreds()) {
            return;
        }
        if (Preferences.resolveKeyFamily().family === 'dk') {
            return;
        }
        if (GattProbe.isSubscribing()) {
            Logger.add('[预热] ' + reason + '：下行订阅在途 → 本拍不抢 ATT（下拍再来）');
            return;
        }
        this.lastPrewarmAt = now;
        Logger.add('[预热] ' + reason + ' → 提前跑 Legacy 认证（把 4~5s 藏进走路时间）');
        LegacyAuth.run(dev, send).then((out) => {
            Logger.add('[预热] 结果：' + out.title
                + (out.ok ? '（会话已备好，到车边只发控车帧）' : ''));
        }).catch((e: Error) => {
            Logger.add('[预热] 异常：' + e.message);
        });
    }
    private onScanHit = (deviceId: string, rssi: number): void => {
        // ★ 1.74：命中日志降噪 —— 车机约每 30s 一帧、附近设备更多，
        //   旧实现每命中一行（还带一次落盘）。同一台设备 30s 内只记第一帧。
        const hitKey: string = deviceId;
        const hitNow: number = Date.now();
        if (hitKey !== this.lastHitDev || hitNow - this.lastHitLogAt >= 30000) {
            this.lastHitDev = hitKey;
            this.lastHitLogAt = hitNow;
            Logger.add('[扫描] 命中 ' + deviceId + ' ' + rssi + 'dBm');
        }
        // ★ 2026-10-17：命中**目标车机**时记下广播 RSSI —— 它是示波器/判定的第二数据源。
        //   安卓的波形主要就吃广播帧（车钥匙不必保持 GATT 连接也能测距）；
        //   鸿蒙旧实现只吃 GATT 连接态 RSSI ⇒ 钥匙会话没建立时波形永远是空的。
        // ★★★ 3.06.27（BLE5 多发射器）：回调进来的本车帧**不一定**是当前主路地址 ——
        //   同车其它发射器各用各的轮换地址。所以这里不再按 deviceId 与绑定地址比对
        //   （那样第二路及轮换后的帧会被全丢掉），而是直接认：扫描层已按真身判过"是本车"。
        //   （未绑定时 onHit 也会被 BYD 设备触发，由 hasBinding 挡掉。）
        if (CarEmitter.hasBinding()) {
            this.advRssi = rssi;
            this.advAt = Date.now();
            // ★ 1.74：车机广播出现 = 车就在附近 → 建链退避清零（省电只在车不在时生效）
            // ★ 1.97：必须带 RSSI —— 极弱广播（-100 以下）不再清零退避，否则「一帧就
            //   把退避打回零」就是远距离 41 分钟 956 次建链失败的风暴源头。
            this.gatt.noteCarNearby(rssi);
            // ★ 3.06.25（第 2 条）：近场强广播 = 人在往车边走 → 提前把会话备好。
            if (rssi >= BleDaemonImpl.PREWARM_RSSI) {
                this.prewarmLegacy('扫到本车广播 ' + rssi + 'dBm');
            }
        }
        // ★ 只有已绑定（真身或地址）时才起探针。没绑定就起也没用 ——
        //   GattProbe.start() 读不到目标地址会直接 return，等于白起。
        //   ★ 3.06.27：真身绑定时，"活地址"是 CarEmitter 在扫描回调里当场写下的
        //   （写之前 start() 会判 isIdentityOnly 不盲连），这里照旧拉起即可。
        if (CarEmitter.hasBinding()) {
            this.gatt.ensureStarted();
        }
    };
    // ══════════════ 设备选择（自主选车机）══════════════
    /**
     * 打开设备列表：未绑定时强制持续扫，让附近的设备源源不断进来。
     *
     * ★ 解决"看起来扫不到设备"的假象：未绑定时主循环只跑窗口扫
     *   （扫 2s 歇 6s），用户点开列表多半落在间歇期。
     * ★ 2026-10-24（用户：「绑定了蓝牙就不再扫描其他蓝牙，仅显示已配对设备，
     *   除非手动断开才再次重新扫描」，对齐官方 App）：**已绑定时不再全量扫** ——
     *   主循环的 ScanFilter 本就只收本车广播（直连模式的"广播监听"），
     *   列表里只会出现已配对那台车；解绑后再打开列表才回到全量发现扫。
     * ⚠ 2026-11-07 曾有个例外：蓝牙页「多发射器信号」开着时，绑定期主循环扫描本身
     *   就是全量收包（否则拿不到第二发射器的广播）。
     *   ★ 2026-11-11（用户：「在不影响其它功能的前提下删除这个功能」）：融合链路整体删除，
     *   例外彻底消失 —— 绑定期恒「只收本车广播」，上面这句打印重新是准确的。
     */
    openPicker(forceDiscovery: boolean = false): void {
        this.pickerOpen = true;
        // ★ fix77：断开重绑模式（forceDiscovery=true）即使已绑定也全量扫，
        //   否则「断开 → 重新扫描绑定」走不通（列表永远只剩本车、还扫不到新目标）。
        if (!forceDiscovery && Preferences.bleTargetMac().length > 0) {
            Logger.add('[发现] 打开设备列表 → 已绑定，仅监听本车广播（不全量扫描）');
            return;
        }
        this.scanner.forceDiscoveryScan(this.onScanHit);
        Logger.add('[发现] 打开附近设备列表 → 强制全量扫');
    }
    /** ★ fix77：弹层「重新扫描」—— 守护被 stop() 过（userStopped）也能拉起来：
     *  先 restartFromUser 复位标志并重建扫描栈，扫描栈就绪后再强制全量扫。
     *  旧链路 ensureStarted 遇 userStopped 直接 return，点「重新扫描」永远没反应。 */
    rescanForPicker(): void {
        this.restartFromUser();
        this.ensureStarted().then((): void => {
            if (this.pickerOpen) {
                this.scanner.forceDiscoveryScan(this.onScanHit);
                Logger.add('[发现] 重新扫描 → 强制全量扫');
            }
        });
    }
    /** 关闭设备列表：交回主循环调度（省电）。 */
    closePicker(): void {
        if (!this.pickerOpen)
            return;
        this.pickerOpen = false;
        this.scanner.endDiscoveryScan();
        Logger.add('[发现] 关闭附近设备列表');
    }
    isPickerOpen(): boolean { return this.pickerOpen; }
    /**
     * 绑定指定 MAC 并立即连接 —— 一键完成"选车机 + 连车机"。
     *
     * ★ 为什么必须重启整个探针而不是只调 connect：
     *   `GattProbe` 在 `start()` 时把 MAC 存进 `this.mac`，之后 `reconnectLoop`
     *   只按 `this.mac` 判断"用户是否换了 MAC"，
     *   换绑时必须走 stop() → start() 让新 MAC 生效，
     *   否则会出现"界面显示已换车，实际还在连旧车"的幽灵状态。
     *
     * @param mac 目标车机 MAC
     * @param label 设备名（仅用于日志）
     * @returns 是否成功（MAC 格式非法时返回 false）
     */
    async bindDevice(mac: string, label: string): Promise<boolean> {
        // ★★ 必须用 toConnectId（补全/保留冒号），**不能用 normalizeDeviceId**。
        //   SDK 要求 deviceId 形如 "11:22:33:AA:BB:FF"（带冒号）。
        //   之前用 normalizeDeviceId 把 `AA:BB:CC:DD:EE:FF` 去成了 `AABBCCDDEEFF`，
        //   createGattClientDevice 直接抛 `BusinessError 401: Invalid parameter`，
        //   每 2 秒失败一次、永不连上 —— 界面上只显示"连接失败"，看不出任何原因。
        const m: string = BydBleConstants.toConnectId(mac);
        if (!BydBleConstants.isUsableDeviceId(m)) {
            Logger.add('[绑定] ✗ 设备标识不可用：raw=' + mac + '（原始长度 ' + mac.length + '）');
            return false;
        }
        // 与系统实际给的形式对齐：落盘带冒号形式，扫描过滤与建连才都对得上
        Logger.add('[绑定] 用户选定：' + label + '｜raw=' + mac + ' → 建连键=' + m);
        // ★★★ 3.06.27（BLE5 多发射器）：绑定对象必须是**真身**，不是此刻的广播地址。
        //   车机地址是 RPA（10~20s 换一次），绑地址 ⇒ 下一秒就认不出；
        //   真身（厂商数据 6 字节身份）恒定，地址只当"这一次连哪一路"。
        //   老车那帧若没有真身 → 清空真身键，行为退回按地址认（与改前完全一致）。
        const identity: string = FoundDevices.identityTextOf(mac).trim();
        if (identity.length > 0) {
            await Preferences.setBleTargetId(identity);
            Logger.add('[绑定] 真身 = ' + identity + '（地址只作本次主路，轮换后自动跟随）');
        }
        else {
            await Preferences.setBleTargetId('');
            Logger.add('[绑定] 该帧未带真身 → 按地址认车（传统广播路径）');
        }
        CarEmitter.reset();
        // 1) 落盘
        await Preferences.setBleTargetMac(m);
        // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
        //   名称和 MAC 必须**一起落盘**。旧实现只有 H5 桥（CarNativeBridge.bleBindDevice）
        //   写 BLE_TARGET_NAME，原生选车走这里只存了 MAC ⇒ Preferences.bleTargetName() 恒空，
        //   界面所有「已绑定 XXX」只能回退显示 MAC。
        //   占位名（未知设备/未命名/unknown）不入库，让 UI 走「比亚迪车机」兜底。
        const nm: string = BleDaemonImpl.usableDeviceLabel(label);
        if (nm.length > 0) {
            await Preferences.setBleTargetName(nm);
        }
        else {
            Logger.add('[绑定] 设备名是占位符（' + label + '）→ 不落盘，界面走 BYD 兜底');
        }
        // 2) 探针整重建，让新 MAC 生效
        this.gatt.stop();
        this.gatt.ensureStarted();
        // 3) 已连接就停扫，省电；没连上则继续扫着等命中
        //    ★ 常连模式已下线（2026-11-15），这里固定按「连接着 ⇒ 停扫」处理。
        if (this.gatt.isConnected()) {
            this.scanner.stopContinuous();
        }
        else {
            this.scanner.ensureContinuous(this.onScanHit);
        }
        Logger.add('[绑定] ✓ 已绑定 ' + m + ' → 主动连接已发起');
        return true;
    }
    /**
     * ★ 2026-11-03：设备名可用性判定 —— 占位名不入库。
     *   `(未命名)` / `未知设备` / `unkNown` / 纯 MAC 一律视为无效，
     *   让界面统一走「比亚迪车机」兜底，而不是把占位符或地址当名字显示。
     */
    private static usableDeviceLabel(raw: string): string {
        const s: string = (raw || '').trim();
        if (s.length === 0) {
            return '';
        }
        const bare: string = s.replace(/[()（）\s]/g, '').toLowerCase();
        if (bare === '未命名' || bare === '未命名设备' || bare === '未知设备' ||
            bare === 'unknown' || bare === 'null') {
            return '';
        }
        // 纯 MAC（6 组十六进制 + 分隔符）= 没拿到名字，别把它当名称存
        if (/^[0-9a-f]{2}([:-]?[0-9a-f]{2}){5}$/i.test(s)) {
            return '';
        }
        return s;
    }
    /** 解绑当前车机（回到"自己挑"状态）。
     *  ★ fix80（用户：「点断开强制清除配对信息，重新配对」）：由「只清 MAC」
     *    升级为**硬解绑**。配对信息本来就只是 App 自己记的（BLE 直连不走系统
     *    bond，系统蓝牙里没有记录），所以清的时候必须连名称和旧车机的 DK 会话号
     *    一起清 —— 只清 MAC 的话，重新选车后仍带着上一台的 key_no 去算认证帧。
     *  ⚠ 不动「钥匙授权」材料（KEY_TOKEN / scan_token / dk / pwd / phone 等）：
     *    那是账号级授权，换车重绑还要用；清掉等于逼用户重新扫码授权。
     */
    async unbind(): Promise<void> {
        Logger.add('[绑定] 用户解绑当前车机 → 强制清除配对信息');
        this.gatt.stop();
        await Promise.all([
            Preferences.setBleTargetMac(''),
            Preferences.setBleTargetName(''),
            // ★ 3.06.27：真身一并清 —— 否则解绑后 CarEmitter 还拿旧真身认车
            Preferences.setBleTargetId(''),
            // 旧车机的 DK 钥匙会话号：属于上一台车，换车必须重算
            Preferences.scanPut('key_no', ''),
        ]).then((): void => { });
        CarEmitter.reset();
        this.advRssi = -100;
        this.advAt = 0;
        this.lastWindowScanAt = 0; // 让主循环立刻跑一轮窗口扫
        Logger.add('[绑定] ✓ 配对信息已清除 → 回到未绑定状态（需重新扫描选车）');
    }
    /**
     * 扫描自愈（对应安卓 ensureScanAlive）。
     *
     * ⚠ 只在**持续扫描模式**下判断卡住：窗口扫本来就是「扫 2s 歇 6s」，
     *   间歇期没有回调是设计如此，拿 50s 阈值去判它会每轮都误触发重建，
     *   结果是既费电又抢栈（而且会把 lowPowerWindowScan 的 windowBusy 锁打乱）。
     */
    private ensureScanAlive(): void {
        // ★ 1.90：解冻后 15s 冷却——冻结期间扫描回调堆积/停摆是正常现象，
        //   解冻第一拍就判死重建会形成风暴（10-30 真机：每 20~30s 一次重建抢射频，
        //   干扰同期在途的 GATT 建链）。冷却期内真死了下一拍 watchdog 也会兜住。
        if (this.lastThawAt > 0 && Date.now() - this.lastThawAt < 15 * 1000) {
            return;
        }
        if (this.scanner.mode_() !== 'continuous')
            return;
        // ★ 1.97 远场待机：人车远离（信号持续 < -95dBm）时把「扫描卡住」阈值放宽到 90s。
        //   极弱信号下广播帧本就稀疏（30~60s 一帧），拿 50s 判死会每 20~50s 重建一次扫描
        //   （10-30 真机 11:56-12:00 实测），既白耗射频又被系统记进耗电账本。
        this.scanner.setFarMode(this.gatt.isFarField());
        if (this.scanner.isStalled()) {
            this.scanner.restart(this.onScanHit);
        }
    }
    private watchdog = (): void => {
        this.ensureScanAlive();
        this.refreshNotification();
        // ★ 2026-11-16（B1/B2）：信标看门狗 + 60s 心跳 + 手动测试读数窗的节拍入口。
        //   粒度 = HEARTBEAT_MS(30s)，90s 零回调判定最晚 120s 触发，可接受；
        //   测试读数窗期间 `BeaconSense` 自己会起 1s 定时器，不受这个粒度限制。
        try {
            BeaconSense.tick();
        }
        catch (e) {
            Logger.add('[信标] 节拍异常：' + (e as Error).message);
        }
    };
    /**
     * 息屏取样本开关（H5 蓝牙页「波形采样调整」卡首行）。
     * 开 = 息屏/后台也按前台同样的节奏记波形点；关 = 后台稀释到每 3 秒一个点（省电）。
     */
    setDiagMode(on: boolean): void {
        this.diagMode = on;
        Logger.add('[采样] 息屏取样本 ' + (on ? '已开启（后台持续采样）' : '已关闭（后台稀释采样）'));
    }
    private pushState(): void {
        AppState.rssi = this.engine.lastRssi;
        AppState.rssiAvg = this.engine.lastRssiAvg;
        // ★ 判定实际用的净化值（EMA）。示波器的「信号」格与「判定曲线」都读它。
        AppState.rssiFilt = this.engine.lastSmooth;
        AppState.proximity = this.engine.proximity;
        // ★ fix94（用户：「蓝牙界面的连接状态、信号值、判定状态显示不准确」）：
        //   「连接」不能再拿 handshakeVerified（= 本轮有可用读数）当替身 ——
        //   它把「连着但读不到 RSSI」说成未连接、把「只收到广播」说成已连接。
        //   这里按链路实体分档：GATT 建链 = 已连接；没有链路但有新鲜广播 = 仅广播。
        const linked: boolean = Preferences.bleTargetMac().length > 0 && this.gatt.isConnected();
        const advFresh: boolean = this.advAt > 0
            && Date.now() - this.advAt < ProximityConfig.ADV_FALLBACK_MS;
        AppState.linkState = linked ? 2 : (advFresh ? 1 : 0);
        // 「信号」格的真伪：rssiFilt 是上一轮 EMA 的残留时（断开/断流），
        // 界面要显示 -- 而不是一个看着像实时的化石值。
        AppState.sampleAgeSec = this.engine.sampleAgeSec();
        AppState.handshakeVerified = this.engine.handshakeVerified;
        AppState.keyReady = this.bleKey.isReady() || this.cloud.isReady();
        AppState.scanHealth = this.scanHealthText();
        AppState.linkError = this.gatt.getLastError();
        // ★ fix87：广播新鲜度透出 —— 蓝牙页「无样本」提示据此区分
        //   「从未收到广播」与「广播稀疏（最后一帧 Ns 前）」，现场排查不用再翻日志。
        AppState.advAgeSec = this.advAt > 0
            ? Math.floor((Date.now() - this.advAt) / 1000)
            : -1;
        AppState.channelHint = this.channelHint();
        // 车型名/车牌（Hero 卡用）。每次都从 Preferences 读 —— 车型刷新在通道层
        // 异步完成，读落盘值最省事，也不必在这里再等一次 IO。
        AppState.vehModel = Preferences.vehModel();
        AppState.vehPlate = Preferences.vehPlate();
        AppState.push();
    }
    /**
     * 扫描健康度文案。
     *
     * ⚠★ 原来这里只有两个分支，导致**未认车时永远显示「注册未生效（正在重建）」**：
     *   未填车机 MAC → 主循环走低功耗窗口扫（扫 2s 歇 6s）→ 每轮结束
     *   `teardownScan()` 把 `scanRegistered` 置 false → 两轮之间的间歇期
     *   `isRegistered()` 就是 false → 报"正在重建"。
     *   那是**低功耗窗口扫的正常形态**，不是故障 —— 文案在骗人，用户以为蓝牙坏了。
     *   现在按 [ScanMode] 分别如实描述。
     */
    private scanHealthText(): string {
        const mode = this.scanner.mode_();
        // 未认车 =窗口扫模式：这一栏要说明"在等车出现"，而不是报警
        if (Preferences.bleTargetMac().length === 0 || mode === 'window') {
            const idleS: number = Math.floor(this.scanner.windowIdleMs() / 1000);
            if (mode === 'window')
                return '扫描：低功耗窗口扫进行中';
            if (idleS <= 12)
                return '扫描：低功耗窗口扫（每 8s 一次，等车机广播）';
            return '扫描：等待下次窗口扫（' + (idleS < 60 ? idleS + 's' : '1 分钟内') + '后）';
        }
        if (mode === 'idle')
            return '扫描：未启动（已连接车机，无需扫描）';
        // 持续扫描模式：这里才谈得上"卡住/重建"
        if (!this.scanner.isRegistered()) {
            return '扫描：未收到广播（刚启动或系统在省电，请稍候）';
        }
        const idle = this.scanner.scanIdleMs();
        if (idle <= 10000)
            return '扫描：正常（' + Math.floor(idle / 1000) + 's 前收到广播）';
        if (idle < 50 * 1000)
            return '扫描：无广播（附近可能没有蓝牙设备）';
        return '扫描：异常（' + Math.floor(idle / 1000) + 's 无回调，正在重建）';
    }
    // ───────────────── 自动锁车 / 解锁（对应安卓 autoAction）─────────────────
    /**
     * 记一条「本该动作、但被门槛挡下」的台账（★ 2026-10-17）。
     *
     * 为什么补：autoAction 里的每个 return（开关关 / 临时下车 /
     * 车况守卫 / 已锁跳过 / 链互斥）以前**只写运行日志**，账户页「操作日志」里一片空白 ——
     * 用户只看到「走近了没解锁」，不知道是被谁挡的（用户原话：「操作日志没有记录」）。
     * 台账四态里这类记 skipped=true（界面灰色「未执行」），不算失败。
     */
    /**
     * ★ 2026-11-05（用户：「阈值行移动到第2行触发方式后，格式修改为：触发阈值 -xxdBm」）：
     * 自动触发的台账行在触发方式右侧附带**判定阈值** —— 取**触发那一刻**引擎落笔的值
     * （不是当前配置：用户随时能改邻近判定，事后复盘必须按当时的档位看）。
     *   解锁行：触发阈值 -72dBm
     *   锁车行：触发阈值 -81dBm
     * 旧版「阈值 进入 -72dBm · 触发信号 -70dBm」中的 EMA 触发信号按新格式精简掉
     * （rssi 字段仍照常落库，CSV/数据里不丢）。手动路径返回空串（与信号无关）。
     */
    private thrTag(trigger: string, isUnlock: boolean): string {
        if (trigger.indexOf('自动') !== 0) {
            return '';
        }
        const enter: number = this.engine.lastTriggerEnter;
        const exit: number = this.engine.lastTriggerExit;
        // 阈值为负 dBm；非负只可能是"从未触发过"的初值 0。
        if (!(enter < 0) && !(exit < 0)) {
            return '';
        }
        let thr: number = isUnlock ? enter : exit;
        if (!(thr < 0)) {
            thr = isUnlock ? exit : enter;
        }
        return '触发阈值 ' + (thr < 0 ? String(thr) : '--') + 'dBm';
    }
    private logSkip(action: CarAction, trigger: string, why: string): void {
        // ★ 2026-10-31（用户：「每次因为蓝牙信号触发执行的阈值显示在最后」）：
        // 自动触发的 skip 台账同样带上触发信号值（判定达成瞬间的 EMA）；
        // 手动路径（trigger='手动'）不带 —— 手动与信号无关。
        const autoRssi: number = trigger.indexOf('自动') === 0 ? this.engine.lastTriggerEma : 0;
        const entry: CmdLogEntry = {
            ts: Date.now(),
            action: action,
            label: logLabelFor(action, trigger),
            trigger: trigger,
            // ★ 2026-11-03（fix105）：channel 字段回归语义——只填通道名。
            //   以前把「未执行（原因）」整串塞进来，台账页把 channel 做成胶囊后会把整行撑爆；
            //   原因本就有 detail 承载（下面 detail: why），这里不再重复。
            channel: '无通道',
            ok: false,
            detail: why,
            costMs: 0,
            skipped: true,
            rssi: autoRssi,
            thr: this.thrTag(trigger, action === 'unlock'),
        };
        CmdLogStore.add(entry);
    }
    /**
     * ★ 2026-10-19（对齐上游 v58a）：本链是否已被反方向新意向取代。
     *
     * 对齐安卓 autoAction 的 `activeActionJob?.cancel()`（转向时取消旧链）——
     * TS 的 Promise 不可强杀，改为**协作式取消**：runAction 在三个关键点自查
     * （抓基线前 / 抓基线后 / 指令发出后），发现被取代就让位中止。
     *
     * 典型事故（本版此前没有这道判定）：
     *   人走远 → 自动锁车下发成功，正在等回执；
     *   人又走回来 → 自动解锁链执行并成功；
     *   上一轮锁车链这时才继续跑「补熄火 / 关窗」→ 刚解锁的车被熄火关窗。
     *
     * ⚠ 只对**自动链**生效：手动控车（H5/卡片点按）不参与方向取代 ——
     *   activeDir 会残留上一次自动方向，若手动也参与，点「解锁」会被判"被锁车取代"。
     */
    private isSuperseded(action: CarAction, trigger: string): boolean {
        if (trigger.indexOf('自动') !== 0) {
            return false;
        }
        // ★ 2026-11-15（用户「D5 与安卓对齐」）：除方向比较外，再加**取消代次** ——
        //   安卓反向时直接 cancel 协程；本端没有可杀的句柄，用代次让旧链在下一个检查点
        //   立即收手（比"等它自己发现 activeDir 变了"更早、更确定）。
        //   ⚠ 链内子步骤（window / acOff…）没有自己的代次登记，按"未登记 = 不作废"处理。
        const g: number | undefined = this.chainGens.get(action);
        if (g !== undefined && g !== this.chainCancelGen) {
            return true;
        }
        return this.activeDir.length > 0 && this.activeDir !== action;
    }
    // ★ 2026-11-15（用户「B7 与安卓对齐」）：`unlockBlockedBy()` /
    //   `blockAutoUnlockByEngineLink()` 随「启动 + BLE 连着」闸一起删除（安卓无此判据）。
    // ★ 2026-10-23：改为 async —— 「临时下车」豁免判定需要对齐上游 3.16.29：
    //   内存车况不新鲜时**现拉一次真实车况**再定豁免（见下方判定块）。
    // ★ 2026-10-27（用户：「离开自动锁车，锁车、熄火、关窗不再受车辆行驶状态限制，
    //   直接执行」）：bypassMoving 参数已删除 —— 现在**所有**离开锁车路径都不判行驶状态，
    //   没必要再区分"跳不跳过"。真正的执行交给 runLeaveLockChain（三件套）。
    private async autoAction(action: CarAction): Promise<void> {
        const isUnlock = action === 'unlock';
        const trig = isUnlock ? '自动·走近' : '自动·离开';
        // ★ 2026-11-16（磁力移植）：临停留了到期时刻的，到这里先收 ——
        //   对齐安卓 `cancelTempAway("speed")`：车速 ≥ 5 km/h 或窗口到期即结束，
        //   但**只收"带期限"的那次**，用户手动打开、没有期限的临停不动（意图要尊重）。
        TempAway.checkExpire(AppState.carStatus.speedKmh);
        // ★ 2026-10-17：波形上的「解锁/上锁」竖线在这里标注 —— 对齐安卓 scopeAddTrigger 口径：
        //   记的是**判定达成**这个事实，与后面是否真发起控车（开关关 / 临时下车 /
        //   车况门控…）**解耦**。放在所有 return 之前，否则被挡下的动作在波形上就"没有线"，
        //   看起来像判定没生效。
        ScopeRecorder.addTrigger(Date.now(), isUnlock ? 'unlock' : 'lock');
        // ★ 2026-10-31（用户：「操作日志中每次因为蓝牙信号触发执行的阈值显示在最后」）：
        // 判定达成瞬间（onNear/onFar 回调前）引擎已把触发 EMA 写进 lastTriggerEma，
        // 这里立刻捕获快照并随动作链透传 —— 链是异步的，中途可能被反方向触发覆盖
        // （实测 21:20:12 锁车链执行中被 21:20:14 解锁转向），必须用参数传值而不是
        // 执行中途再读引擎字段，否则合并台账可能挂上**另一次触发**的信号值。
        const trigRssi: number = this.engine.lastTriggerEma;
        // ★ 2026-11-15（用户「A5 与安卓对齐」）：服务刚重建的 3s 内不下发任何自动动作
        //   （安卓 `REBUILD_SILENT_MS`）。重建瞬间扫描/链路/状态都是断续的，
        //   这一拍判出来的"走远/走近"没有复现性。判定本身继续跑，撒手只是一次动作。
        if (Date.now() < this.rebuildSilentUntil) {
            const leftMs: number = this.rebuildSilentUntil - Date.now();
            Logger.add('[守护] 服务刚重建（还剩 ' + leftMs + 'ms 静默期）→ 本次' +
                (isUnlock ? '自动解锁' : '自动锁车') + '不下发');
            this.logSkip(action, trig, '服务刚重建，静默期内不下发自动指令');
            return;
        }
        // 开关：走近解锁 / 离开锁车可单独关
        // ★ 3.06.83（用户：「手动关闭自动锁车和自动解锁未执行时，台账不显示未执行，直接跳过不显示」）：
        //   用户自己关掉的开关，不该在台账里刷「未执行」—— 那不是"动作失败"，是"没让它干"。
        //   只保留 app.log 一行说明，台账一条都不写（其它闸门类跳过仍照旧记 skipped）。
        if (isUnlock && !Preferences.autoNearEnabled()) {
            Logger.add('走近自动解锁已关闭，跳过（不记台账）');
            return;
        }
        if (!isUnlock && !Preferences.autoFarEnabled()) {
            Logger.add('离开自动锁车已关闭，跳过（不记台账）');
            return;
        }
        // ★★★ 2026-11-08（用户：「增加洗车/小憩模式，打开之后所有自动指令均不下发，手动关闭后恢复」）：
        //   洗车/小憩模式 = **两个方向**的自动指令全静音。
        //
        //   为什么必须在判定入口就 return（而不是只靠 runAction 那道兜底）：
        //     这条链在下发前还有「两次动作间隔 / 锁车间隔 / 15 分钟静默 / 已锁跳过 / 已解锁跳过」
        //     一串防重复判据，它们读的都是"上一次动作"的时间戳。洗车期间一个指令都不发，
        //     就不该让这些判据先 return 并写出「距上次自动动作…」这种误导性理由，
        //     更不该刷新任何时间戳（否则洗完车第一次离开会被自己的闸门挡掉）。
        //   为什么两个方向都拦：洗车时人绕着车走，水枪冲门把手、抹布蹭车身都会造出
        //     假的「走近/远离」。车在洗车工位被人莫名解开，比不落锁更危险。
        //   ⚠ 与临时下车的分工：临时下车只拦「离开」方向、且解锁成功后自动关闭；
        //     本模式平时不自动关闭，必须手动关 —— 但车辆**行驶中会自动关闭**
        //     （watchCarWashDriving，见 2026-11-10：洗完车忘关直接开走时自动恢复自动链）。
        if (Preferences.carWashEnabled()) {
            Logger.add('[洗车/小憩] 已开启 → 本次' + (isUnlock ? '自动解锁' : '自动锁车') +
                '不下发（所有自动指令静音，手动按钮不受影响）');
            this.logSkip(action, trig, isUnlock ? '洗车/小憩模式已开启，不自动解锁'
                : '洗车/小憩模式已开启，不执行上锁/熄火/关窗');
            return;
        }
        // ★★★ 2026-11-14（用户：「打开临时下车开关时：离开自动锁车时仅锁车，走近自动解锁正常执行，
        //   且走近解锁后自动关闭临时下车功能」）：口径第 4 次调整 ——
        //   **不再整条静音**，改成「只上锁，跳过熄火/关窗」：临时下车期间至少让车落锁（车不会裸放），
        //   但绝不熄火、绝不关窗（车内有人休息 / 还要取物 / 折后视镜会打断取物）。
        //   走近方向完全不受影响（照常自动解锁），解锁成功后开关自动关闭（见本方法末尾的 then 回调）。
        //
        //   历史口径演进（都在这里，避免以后又改回去时找不到原因）：
        //     · 3.16.29（-2026-11-02）：车未熄火 ⇒ 整条离开动作不执行；代价是每次判定都要
        //       现拉一次云端车况（8s），且车一直开着也不落锁；
        //     · 2026-11-03 定稿：改为「只上锁、跳过熄火/关窗」；
        //     · 2026-11-07：用户要求连上锁也不要 → 整条不执行；
        //     · 2026-11-14（本次）：用户要求回到「只上锁」—— 但这次留着开关、只跳过熄火/关窗，
        //       并把「解锁成功自动关闭」保留成一次性模式的闭环。
        //
        //   位置仍排在所有"防重复下发"闸门（两次动作间隔 / 锁车间隔 / 同向冷却）之前判，
        //   但不再 return —— 因为这一次真的会发一条锁车指令，必须照常受冷却闸约束。
        let leaveLockOnly: boolean = false;
        let leaveLockOnlyWhy: string = '';
        if (!isUnlock && Preferences.tempParkEnabled()) {
            leaveLockOnly = true;
            leaveLockOnlyWhy = '临时下车已开启';
            Logger.add('[临时下车] 已开启 → 本次离开按临停动作勾选下发（"=' + Preferences.tempParkActionsSel() +
                '"；未勾的步骤跳过，默认只锁车）' +
                '（走近自动解锁不受影响；解锁成功后开关自动关闭）');
        }
        // ★ 2026-11-03 / 2026-11-14 改口径：软静默 —— 刚解锁成功、开关已自动关闭后的 90s 内，
        //   人还在车边走动/装东西，RSSI 极易再抖出一个"远离"；此刻若恢复完整三件套，
        //   就是"刚回来就被熄火/关窗"。所以这 90s 内同样按「只上锁」处理（不整体静音，
        //   车该锁还是锁；只是不熄火、不关窗）。
        if (!isUnlock && Date.now() < this.tempParkGraceUntil) {
            const leftS: number = Math.ceil((this.tempParkGraceUntil - Date.now()) / 1000);
            leaveLockOnly = true;
            leaveLockOnlyWhy = '临时下车刚结束（' + leftS + 's 软静默内）';
            Logger.add('[临时下车] 刚解锁自动关闭开关，仍在 ' + leftS +
                's 软静默内 → 本次离开仍按临停勾选执行（"=' + Preferences.tempParkActionsSel() + '"）');
        }
        // ★ 2026-10-25（用户：「行车过程中蓝牙信号突变会造成行驶过程车辆解锁」）：
        //   自动解锁补上**行驶中拦截** —— 此前车速门控只拦自动锁车（整个行驶判定块
        //   包在 if (!isUnlock) 里）与手动指令（manualControl），走近解锁是唯一漏网方向。
        //   成因：行车中多径反射/手机位置变化会让 RSSI 瞬时跳变 10~20dB，状态机在
        //   FAR→NEAR 往返间一次向上的尖峰就会误判「走近」→ 发解锁。
        //   判据与手动/自动锁车完全同一套口径（movingAt 75s 宽限 + powerGear 停车证据）：
        //     · movingRecently：STOP_CONFIRM_MS(75s) 内确实观测到过车速>3（movingAt 只在
        //       dataTime 前进的新鲜帧刷新，车停后 75s 自然放行，休眠旧帧不误拦）；
        //     · parkedEvidence：powerGear=1（OFF）且同帧无车速 → 明确停车，立即放行。
        //   正常走近解锁不受影响：走到车边时车必已熄火停车，powerGear=1 同帧放行。
        if (isUnlock) {
            // ★ 2026-11-07 恢复「媒体蓝牙抑制」（安卓 3.16.12 定案）：
            //   「如果媒体蓝牙已连接，就不执行自动解锁」。
            //   物理含义：手机还挂在车机的 A2DP/HFP 上 ⇒ 车机还通着电、人大概率在车里或
            //   刚下车没走远 ⇒ 此时"走近"多半是多径反射造成的假触发，解锁没有意义。
            //   ★ 放在所有车况判据**之前**：它是零网络、零等待的本地事实，
            //     比"车况显示行驶中"（云端 5~20s 延迟）更即时、更可信。
            //   ★ 只拦**自动**解锁：手动点「解锁」是明确意图，不受抑制
            //     （autoAction 只会由 onNear/onFar 触发，手动走 manualControl）。
            // ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
            //   手机放在车机无线充电板上 = 人在车内。此时"走近"只可能是车机下电、车门开合、
            //   人体遮挡造成的 RSSI 跳变 —— 人本来就在车里坐着，再解锁一次没有任何收益，
            //   反而可能在锁着车的状态下把门打开。
            //   为什么排在媒体抑制**之前**：这是物理位置证据（手机正贴着车机充电板），
            //   比"媒体蓝牙还连着"更硬；两条同时命中时，台账里也应该先看到这一条。
            // ★ 2026-11-15（用户：「第一行车内抑制…开关打开时一键抑制自动解锁/上锁」）：
            //   三条证据（充电 / 媒体蓝牙 / 家庭 WiFi）合成一个判断，开关也按证据分，
            //   任一命中即整块抑制 —— 解锁方向：不自动解锁（手动解锁不受影响）。
            // ★ 2026-11-16（用户：「抑制中放…车内抑制」「信标从安卓源码中移植」）：
            //   信标裁决也接在这一处 —— 安卓 `suppressUnlockNow() = inCarNow()` 本来就是
            //   "判在车内 ⇒ 不自动解锁"，只不过它的 `inCarNow` 除了充电/媒体还包含信标。
            //   本端保持两条独立证据（现有三证据 `InCarSuppress` + 信标 `BeaconSense`），
            //   任一命中就拦；`CABIN_GUARD`（车内外拦截）关掉时信标这条不生效。
            const bcnIn: boolean = BeaconSense.inCar();
            if (InCarSuppress.active() || bcnIn) {
                const whyIn: string = bcnIn
                    ? ('信标判在车内（' + BeaconSense.hitDetail() + '）')
                    : InCarSuppress.why();
                Logger.add('[自动解锁] ' + whyIn + ' → 不执行自动解锁（手动解锁不受影响）');
                this.logSkip(action, trig, whyIn + '，车内抑制不自动解锁');
                return;
            }
            // ★ 2026-11-13（用户：「只在解锁方向把'无线充电刚断开'当下车过渡期处理，参考媒体
            //   蓝牙抑制的策略加退出宽限 10s，锁车方向保持立即恢复」）：
            //   车内充电期间车身屏蔽常把 RSSI 压下去（引擎可能已迁 FAR）；拿起手机的一瞬间
            //   屏蔽消失、RSSI 回升，引擎判 NEAR 发解锁 —— 而上面的 inCar() 已随充电断开
            //   立即翻 false，拦不住这一下。与媒体蓝牙 `justUnlinked` 同构：用「刚断开」
            //   这个独立物理事实把下车过渡期（10s）整段挡住。
            //   ⚠ 位置必须在 `inCar()` **之后**：边沿由 `WirelessCharge.sample()` 周期捕捉，
            //     与本处调用顺序无关，但排在一起便于对照两条物理证据（充电 / 媒体）。
            //   ⚠ 锁车方向**没有**对应闸 —— 用户明确要求那边保持退出立即生效（迟恢复=漏锁）。
            if (WirelessCharge.justPickedUp()) {
                const whyP: string = WirelessCharge.pickedUpWhy();
                Logger.add('[自动解锁] ' + whyP + ' → 视为「人正在下车」，不执行自动解锁' +
                    '（断开后 ' + (WirelessCharge.PICKUP_GRACE_MS / 1000) + 's 内解锁与布防一并抑制；' +
                    '锁车方向不受影响）');
                this.logSkip(action, trig, whyP + '，人在下车的过渡期，不自动解锁也不布防拉门上电');
                return;
            }
            if (MediaBtProbe.justUnlinked()) {
                const whyU: string = MediaBtProbe.unlinkWhy();
                Logger.add('[自动解锁] ' + whyU + ' → 视为「人正在下车」，不执行自动解锁' +
                    '（断开后 ' + (MediaBtProbe.UNLINK_GRACE_MS / 1000) + 's 内解锁与布防一并抑制）');
                this.logSkip(action, trig, whyU + '，人在下车的过渡期，不自动解锁也不布防拉门上电');
                return;
            }
            // ★★★ 2026-11-15（用户「B7 与安卓对齐」）：**整块删除**「车辆启动 + BLE 仍连着
            //   ⇒ 延迟 2s 复判」这道闸，以及 `AUTO_UNLOCK_ENGINE_LINK_BLOCK` /
            //   `ENGINE_RUN_FRESH_MS` / `blockAutoUnlockByEngineLink()` / `unlockBlockedBy()`。
            //
            //   安卓 3.21.82 没有这条：它只在"行驶中（speed>2）"拦自动解锁，停车通电/开空调
            //   一概不拦。本端留着它时总开关是关的（2026-11-13 用户要求关），等于死代码；
            //   现在为了让两侧口径一致，连代码一起删 —— 将来若要恢复，按下面三个输入重写即可：
            //     ① 车况 powerGear===3（READY）且 judgeUsable 且帧龄 < 5min；
            //     ② `this.gatt.isConnected()`；
            //     ③ 命中后 sleep(2000) 复判一次（期间引擎离开 NEAR 即放弃）。
            //   代价（已如实留档）：人坐车里、车通着电时，多径造出的"走近"会真下发解锁；
            //   后面仍有「行驶中拦截」与车端/云端锁态判据兜一部分。
            const csU: CarStatus = AppState.carStatus;
            const movingRecently: boolean = csU.movingAt > 0 &&
                (Date.now() - csU.movingAt) < ProximityConfig.STOP_CONFIRM_MS;
            const parkedEvidence: boolean = csU.powerGear === 1 && csU.speedKmh <= 3;
            if (movingRecently && !parkedEvidence) {
                const agoS: number = Math.floor((Date.now() - csU.movingAt) / 1000);
                Logger.add('[自动解锁] ' + agoS + 's 前实测车速 ' + csU.speedKmh +
                    'km/h（车辆仍在行驶，疑似信号突变误判走近）→ 拦截自动解锁');
                this.logSkip(action, trig, '车辆行驶中（' + agoS + 's 前实测 ' +
                    Math.round(csU.speedKmh) + 'km/h），不自动解锁');
                return;
            }
            // ★ 2026-11-15（用户：「删除这两项限制并对应删除设置项」）：原来的「已解锁就跳过」
            //   （UNLOCK_DEDUP_MS = 90s 防抖）已整体删除 —— 连续走近不再因「刚解锁过」被吞，
            //   每次判近都会真的下发一帧解锁。
        }
        // ★ 2026-11-15（用户：「删除这两项限制并对应删除设置项」）：原来的「同方向动作间隔」
        //   （scan.autoActionCooldownMs：解→解 / 锁→锁）已删除。它在本机运行值只有 2000ms，
        //   实际一直被 runAction 的「自动动作同指令 10s 防重」覆盖，删除后行为不变；
        //   反向（解↔锁）本来就没有任何间隔。
        // ★ 2026-11-15（用户：「删除这两项限制并对应删除设置项」）：原来的「两次锁车间隔」
        //   （scan.lockCooldownMs / LOCK_COOLDOWN_MS）已整体删除 —— 自动锁车不再因为「上次刚锁过」
        //   而被吞掉。同一条指令 10s 内的重复下发仍由 runAction 的防重闸拦住。
        // ★★★ 2026-10-26（用户：「出现多次云端锁车指令」）：锁车成功后的 15 分钟静默期。
        //   当时那条「两次锁车间隔」默认只有 30s（已于 2026-11-15 删除），挡不住「弱信号闪连 → 断开 → 再锁一次」
        //   的循环（10-26 实测一天 34 次云端上锁，32 次回执「下发前已是该状态」）。
        //   断连锁车触发已于 2026-10-27 删除，静默期现在防 RSSI 判远抖动；窗口仍是 15 分钟。
        //   两个必须放行的例外（宁可多问一次车况，也不漏锁）：
        //     ① 上次锁车后有过成功解锁 → 自己刚开的车，必须允许再锁；
        //     ② 车况明确「未锁」且数据新鲜 → 门真开着（含他人用钥匙解锁），照锁。
        if (AUTO_LOCK_QUIET_ENABLE && !isUnlock && this.lastAutoLockOkAt > 0
            && Date.now() - this.lastAutoLockOkAt < AUTO_LOCK_QUIET_MS) {
            const sinceLockS: number = Math.floor((Date.now() - this.lastAutoLockOkAt) / 1000);
            const openedAfter: boolean = this.lastUnlockOkAt > this.lastAutoLockOkAt;
            const csQ: CarStatus = AppState.carStatus;
            const dtQ: number = csQ.dataTime > 0 ? (Date.now() / 1000 - csQ.dataTime) : -1;
            const clearlyUnlocked: boolean = statusValid(csQ) && csQ.locked === NO
                && (Date.now() - csQ.updateAt < 90 * 1000) && dtQ >= 0 && dtQ < 5 * 60;
            // 「可信已锁」才允许跳过：车况 90s 内更新过（云端轮询在线）+ 车端测量 30 分钟内。
            // 车况陈旧/未知一律放行 —— 锁车是安全动作，宁可多下一次也不能漏。
            const trustworthyLocked: boolean = statusValid(csQ) && csQ.locked === YES
                && (Date.now() - csQ.updateAt < 90 * 1000) && dtQ >= 0 && dtQ < 30 * 60;
            if (!openedAfter && !clearlyUnlocked && trustworthyLocked) {
                Logger.add('[自动锁车] ' + sinceLockS + 's 前刚成功锁过 → 15 分钟静默期内跳过' +
                    '（期间无解锁、车况可信已锁，防闪连重复补刀）');
                this.logSkip(action, trig, sinceLockS + 's 前已成功锁车，15 分钟静默期内不重复锁车');
                return;
            }
            Logger.add('[自动锁车] 静默期放行（' + (openedAfter ? '期间有成功解锁'
                : (clearlyUnlocked ? '车况明确未锁' : '车况已锁证据不足')) +
                '，距上次锁车 ' + sinceLockS + 's）→ 照常锁车');
        }
        // ★ 2026-11-07：`lockOnly`（临时下车只上锁）已删除 —— 现在临时下车与它的 90s 软静默
        //   都在本方法**开头**直接 return（不判任何车辆状态、不发任何指令），走不到这里。
        //   保留下面的注释只为留档：这条链路曾经在「只上锁」与「整条不执行」之间来回改过，
        //   以后再动之前请先看开头那段演进记录。
        // ★ 2026-10-27（用户：「删除媒体蓝牙抑制设置及相关代码」）：
        //   原「开了开关且已绑定车机媒体蓝牙、且 A2DP 连着 ⇒ 不执行自动解锁」的判据已整块删除。
        //   自动解锁不再看任何媒体蓝牙连接态，只看 RSSI 判近。
        // ★ v12/v21 护栏：车辆已是锁定状态 → 无需动作。
        //   ★ v21 修复 3：**5 分钟内有过成功解锁 → 不跳过**——18:01 实测：
        //   17:57 云端解锁成功（车已开），18:01 远离触发时车况缓存还是 4 分钟前
        //   的"已锁" → 误跳过 → 漏锁。自己刚开的车，缓存说什么都不能信。
        //   ★ 2026-11-07：本块现在只剩「已锁跳过」一条判据 —— 原先排在它前面的
        //     「后备箱防夹」「行驶中判定」都已按用户要求删除（见下方注释）。
        // ★ 2026-11-15（用户「C5 与安卓对齐」）：「已锁就跳过」整块删除 ⇒ 这里恒为 false。
        //   变量保留只为不动 runLeaveLockChain 的签名（跳过能力仍在，供将来单独开关使用）。
        const lockStepSkip: boolean = false;
        const lockSkipWhy: string = '';
        if (!isUnlock) {
            // ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
            //   人在车内被判"走远"，是车身屏蔽/车门开合造成的 RSSI 假下跌（人躺车里休息、
            //   手机在充电板上，这个场景实测过）。所以这次**整条离开链都不执行** ——
            //   不只是跳过「上锁」：勾选的熄火/关窗同样会把车里的人闷住、把空调关掉。
            //
            //   与下面媒体抑制的区别（为什么那条只跳上锁、这条整条跳）：
            //     · 媒体抑制的语义是"手机还挂在车机音响上"，人**可能**刚下车、手机还在车里，
            //       所以用户当时明确要求"仅跳过上锁，熄火/关窗照常"；
            //     · 无线充电是"手机正贴着车机的充电板在充电"，位置证据硬得多，
            //       判错的代价是"人还在车里，车已经熄火关窗锁死"。
            //
            //   ⚠ 为什么不排"过一会儿补锁"（旧版「反向间隔到期补锁」那种，2026-11-15 已随
            //     反向间隔一起删除；若将来重新引入必须重新论证）：
            //     补锁的触发点是"手机从充电板上拿开"，而**拿开手机 ≠ 下车**（人可能只是
            //     拿起来看导航）。到那时若引擎仍停在 FAR，一补锁就把车里的人锁死。
            //     宁可这一次真的漏锁（人带着手机下车后，下一次走近/走远会重新判），
            //     也不要在车内补一刀。
            // ★ 2026-11-15（用户：「将媒体蓝牙抑制、车内判断（充电）合并为车内抑制」）：
            //   方向开关拆成两个（抑制解锁 / 抑制上锁），本处是**离开方向** ⇒ `inCarLock()`。
            // ★ 2026-11-15（用户：「开关打开时一键抑制自动解锁/上锁」）：
            //   三条证据（充电 / 媒体蓝牙 / 家庭 WiFi）任一命中就整条离开链都不执行 ——
            //   不只是跳过「上锁」：勾选的熄火/关窗同样会把车里的人闷住、把空调关掉。
            //   ⚠ 已知代价（已告知用户）：媒体那条从旧版的「只跳上锁」改成了「整链不执行」，
            //     所以"手机落在车里、人已下车"那一刻不会自动熄火/关窗。
            // ★ 2026-11-16（信标移植）：与解锁方向同一套证据模型 —— 信标判在车内 ⇒
            //   本次离开**整条不执行**（不上锁/不熄火/不关窗），理由和充电那条一样：
            //   人还在车里被判"走远"多半是车身屏蔽/车门开合造成的假下跌。
            const bcnInLock: boolean = BeaconSense.inCar();
            if (InCarSuppress.active() || bcnInLock) {
                const whyIn: string = bcnInLock
                    ? ('信标判在车内（' + BeaconSense.hitDetail() + '）')
                    : InCarSuppress.why();
                Logger.add('[自动锁车] ' + whyIn + ' → 本次离开不执行任何自动动作' +
                    '（不上锁/不熄火/不关窗；手动指令不受影响）');
                this.logSkip(action, trig, whyIn + '，车内抑制，离开不执行上锁/熄火/关窗');
                return;
            }
            // ★ 2026-11-15：上面 `InCarSuppress.active()` 已经把媒体证据（以及充电 / WiFi 证据）
            //   整块拦掉了，旧的「媒体抑制只跳上锁」分支删除 —— 现在按用户要求统一成
            //   "任一证据命中 ⇒ 离开链整条不执行"，不会再走到这里。
            // ★★★ 2026-11-14 深夜（用户：「0xE7 常驻，替云端现拉做…临时下车判定」）：
            //   判"是不是本来就锁着"之前，先现拉一帧（1s 级、不走云端）。
            //   为什么值得：云端这条判据的旧值可达 2 分半（实测 cloudAgeS=152），而它判错的
            //   两个方向都疼 —— 把旧"已锁"当现状 ⇒ **漏锁**；把"其实已锁"当未锁 ⇒ 白锁一次
            //   （锁车链还带熄火/关窗）。现拉一次 1 秒就能定，且这段本来就在判 FAR 之后、
            //   蓝牙还连着，会话是活的。
            await this.primeLockFrame('离开·锁车判定');
            const cs: CarStatus = AppState.carStatus;
            // ★★★ 2026-11-15（用户「D2 与安卓对齐」）：两次**成功**自动锁车至少隔 60s
            //   （安卓 `scan.lockCooldownMs` 默认 60000，0=不限制）。
            //   防的是"两个判定路径各判一次，把锁车+熄火+关窗连做两遍"（安卓现场就是这么连锁的）。
            //   ⚠ 只认**成功**：失败的那次不进计时，否则连续失败也会被"冷却"掩盖成正常。
            if (this.lastAutoLockOkAt > 0 &&
                (Date.now() - this.lastAutoLockOkAt) < AUTO_LOCK_COOLDOWN_MS) {
                const sinceS: number = Math.floor((Date.now() - this.lastAutoLockOkAt) / 1000);
                const leftS: number = Math.ceil((AUTO_LOCK_COOLDOWN_MS -
                    (Date.now() - this.lastAutoLockOkAt)) / 1000);
                Logger.add('[自动锁车] ' + sinceS + 's 前刚成功锁过车（< ' +
                    (AUTO_LOCK_COOLDOWN_MS / 1000) + 's 最小间隔，还剩 ' + leftS + 's）→ 本次跳过');
                this.logSkip(action, trig, '距上次成功自动锁车 ' + sinceS +
                    's（不足 60s，还剩 ' + leftS + 's），本次不重复锁车');
                return;
            }
            // ★★★ 2026-11-15（用户「C2 / C3 与安卓对齐」）：**后备箱 / 车门没关好**闸。
            //   2026-11-07 曾按用户口径整块删掉（"照锁"），现按本次指令恢复安卓行为：
            //   只拦"新鲜车况明确开着"的证据；读不到/未知一律放行（不做无证据的拦截）。
            //   10s 验证窗、每 2s 现拉、信号回安全区取消、信号丢失 2s 直接锁 —— 见 carOpenLockGate。
            if (!(await this.carOpenLockGate(trig))) {
                return;
            }
            // 行驶中只留痕（2026-11-07 口径未变：锁车方向完全不看车速）
            if (cs.speedKmh > 3 || (cs.movingAt > 0 &&
                Date.now() - cs.movingAt < ProximityConfig.STOP_CONFIRM_MS)) {
                Logger.add('[自动锁车] 车况显示仍在行驶（speed=' + cs.speedKmh + 'km/h）→' +
                    ' 上锁/熄火/关窗照常执行（2026-11-14 起熄火已无任何前置判据，行驶状态也不再拦）');
            }
            // ★★★ 2026-11-15（用户「C5 与安卓对齐」）：**「已锁就跳过」整块删除**。
            //   安卓 3.20.17 / 2026-10-17 定案：「取消锁车/解锁前网络验证车辆锁车状态」，
            //   一律照发（车机幂等，重复锁无副作用；靠 15s 云端冷却 + 60s 锁车间隔防重复）。
            //   本端留着的代价实测过两次（10-28 / 11-15）：用旧"已锁"跳过上锁 ⇒ 车真没锁 ⇒ 漏锁。
            //   现在与安卓一致：不管车况说锁没锁，判定走远就发这一帧。
            Logger.add('[自动锁车] 2026-11-15 起不再判「已锁跳过」（对齐安卓）→ 照常下发上锁' +
                '（车况锁定态=' + (statusValid(cs) ? String(cs.locked) : '无效') + '，仅留痕）');
            if (cs.acOn === YES) {
                Logger.add('[自动锁车] 提示：本次只锁车、不熄火，空调会继续开着');
            }
        }
        // 动作链互斥 + 最新意向覆盖
        if (this.activeDir.length > 0 && this.activeDir !== action) {
            Logger.add('动作链转向：' + this.activeDir + ' → ' + action);
            // ★ 2026-11-15（用户「D5 与安卓对齐」）：方向反转 ⇒ 旧链**立刻作废**。
            //   安卓 `activeActionJob?.cancel()` 直接杀协程；本端用代次：++ 之后旧链持有的
            //   旧代次在每个检查点（isSuperseded）都不再匹配，等于立即收手。
            this.chainCancelGen++;
            // ★★★ 2026-11-15（用户「D5 完全移植安卓」）：安卓方向反转时做三件事
            //   （`BleScanService.kt:6144-6149`）：cancel 协程 + `lastCloudActionAt = 0` +
            //   `lastReportedStateClear()`（后者还会顺带清掉「上次自动锁车时刻」——
            //   3.15.108 原注释：「人走远→锁→人走近→解→人又走远」是完整的新意向，
            //   旧冷却不该挡住新的锁车）。
            //   本端三件一一对应：代次 ++、云冷却清零、已上报状态 + 锁车冷却清盘。
            this.lastCloudActionAt = 0;
            this.lastAutoLockOkAt = 0;
            Preferences.clearReportedStateAndLockCooldown();
            Preferences.setLastCloudActionAt(0);
            Logger.add('[动作链] 方向反转 → 取消旧链 + 清云端冷却 / 已上报状态 / 锁车冷却（对齐安卓）');
            this.activeDir = action;
        }
        else if (this.activeDir === action) {
            Logger.add('动作链已在执行（' + action + '），本次跳过以免重复控车');
            this.logSkip(action, trig, '上一次' + (isUnlock ? '解锁' : '锁车') + '还在执行，本次跳过防重复');
            return;
        }
        this.activeDir = action;
        this.chainGens.set(action, this.chainCancelGen);
        // ★ 2026-10-27：离开方向走三件套执行器（锁车 → 熄火 → 关车窗）；
        //   走近方向仍只发一条解锁。
        // ★ 2026-11-07：临时下车（含它刚结束的 90s 软静默）已在方法开头 return，
        //   能走到这里的离开动作一律执行**完整三件套**（按「锁车动作」勾选）。
        // ★ 2026-11-13（P0-2）：判近链路已通过全部闸门 ⇒ 真要走解锁流程了。
        //   在起蓝牙动作的同时并发一次云端实时查询：蓝牙慢（后台息屏常见 10~20s）时，
        //   车机已经被这次查询唤醒，降级到云端不用再等一轮"发唤醒 + 2.5s 重取"。
        //   只读、不阻塞、60s 节流，详见 preWakeCloud 注释。
        if (isUnlock) {
            this.preWakeCloud(trig);
        }
        const job = isUnlock ? this.runAction(action, trig, undefined, undefined, trigRssi)
            : this.runLeaveLockChain(trig, lockStepSkip, trigRssi, lockSkipWhy, leaveLockOnly, leaveLockOnlyWhy);
        // runAction 现在返回 Promise<boolean>（回执确认后的结果）；
        // 这里只把它当"占用标记"，用 .then 抹成 Promise<void>，不改变原有语义。
        // ★ 2026-10-23 修复（用户日志：「上一次解锁还在执行，本次跳过防重复」反复出现）：
        //   activeDir 只在发起时赋值、结束从不清理 ⇒ 残留成"方向闩锁"——同方向后续
        //   触发全被误判「还在执行」而跳过（进程存活期内一直拦）。动作结束必须释放占用：
        //   finally 里仅当方向没被新动作接管时清空；防重复双发仍由 runAction 内
        //   10s 同指令防重 + actionBusy（begin/endAction 配对）兜底，语义不受影响。
        this.activeJob = job.then((ok: boolean): void => {
            // ★ 2026-11-03（用户：「走近解锁后自动关闭临时下车开关」）：
            //   一次性模式的核心闭环 —— 人回到车边、解锁成功，本模式即完成使命，自动关掉。
            //   否则用户忘记关，就会一直"离开不落锁"，属于隐性安全缺口。
            //   只认**解锁成功**：解锁失败（超时/被拒）时人还没上车，保持开关有效更合理。
            if (isUnlock && ok && Preferences.tempParkEnabled()) {
                SettingsBus.setTempPark(false);
                // 90s 软静默：见 tempParkGraceUntil 注释（防"刚回来就被下一次远离熄火/关窗"）
                this.tempParkGraceUntil = Date.now() + 90 * 1000;
                Logger.add('[临时下车] 走近解锁成功 → 自动关闭临时下车开关' +
                    '（90s 内若再判离开，仍按临停勾选执行；之后恢复普通「锁车动作」）');
            }
        }).finally(() => {
            if (this.activeDir === action) {
                this.activeDir = '';
                Logger.add('[动作链] ' + (action === 'unlock' ? '解锁' : '锁车') + '动作结束，占用已释放');
            }
        });
    }
    /**
     * 执行一条控车指令（所有指令的唯一出口）。
     * 通道选择：蓝牙直控优先 → 云端兜底 → 无通道（只记台账，不静默失败）。
     * 无论成败都写台账（CmdLogStore），UI 历史页可复盘。
     *
     * ★ 受理成功 ≠ 执行成功：所以开了「车身反馈回执」后，会再拉一次车况
     *   核对车门/门锁/车窗/空调/电源是否真的变了（见 cloud/CmdReceipt），
     *   回执结论并进台账详情。返回给调用方的 ok 是**回执修正后**的结果。
     */
    /** ★ v11：按触发场景给 BLE 等待预算（三态动态的上限值）。 */
    private bleBudgetFor(trigger: string): number {
        if (trigger === '自动·离开') {
            // 信号弱型（连接活着，RSSI 弱判定）= 4s；失联型（连接已断）= 0.5s 快试。
            // 失联型多等无益：人越走越远，重连不可能成功，立刻让位云端。
            return this.gatt.isConnected()
                ? DkCarController.BUDGET_AUTO_LOCK
                : DkCarController.BUDGET_NO_SIGNAL;
        }
        // 手动 / 自动·走近：人在车边，连接由自动重连维持，值得等满一窗
        return DkCarController.BUDGET_MANUAL;
    }
    /**
     * ★ 2026-10-27（用户：「离开自动锁车会发三条日志，上锁、熄火、关车窗，
     *   将同一次自动锁车动作合并为一条操作日志」）：链级台账缓冲。
     *
     * 非 null 期间（即 runLeaveLockChain 三件套执行中），runAction(锁车) 与
     * runChainStep(熄火/关窗) 的 CmdLogStore.add 一律改为推进此缓冲，
     * 由 runLeaveLockChain 在链结束时经 flushChainLog() 合成**一条**台账落库。
     *
     * 为什么 runAction 里用局部常量捕获引用而不是每次读 this.chainLogBuf：
     *   锁车的「车身反馈回执」是异步的（最快 1.2s、最多 7s），可能晚于链结束才到；
     *   若那时回退到 CmdLogStore.patchLast，会把台账末条 —— 也就是合并后的
     *   三件套记录 —— 覆写成只有锁车的信息。捕获引用后，晚到的回执只改缓冲里
     *   那个已脱离 store 的对象，无害；链结束前到的回执则正常并入合并结果。
     */
    private chainLogBuf: CmdLogEntry[] | null = null;
    /**
     * ★ 2026-10-27：把链缓冲里的各步台账合成**一条**写入（见 chainLogBuf 注释）。
     *
     * 合成规则：
     *   · label 固定「锁车动作」，trigger 沿用链触发源（自动·离开）；
     *   · channel = 各步实际通道去重后用「 + 」连接（如「蓝牙 + 云端」）；
     *   · **ok 只看锁车这一步**（★ 2026-10-27 修正）：锁车成功 ⇒ 整条成功；附加步骤
     *     （熄火/关车窗）**执行后失败** ⇒ partial=true（橙「部分完成」）、ok 仍为 true；
     *     锁车本身失败 ⇒ ok=false（红「失败」）；
     *   · ★ 2026-11-15（用户定稿）：**因车况已达成而跳过（已锁/已关窗/已熄火）⇒ 算成功**，
     *     不计 partial。整链每一步都被跳过（buf 空、备注全是跳过、链未中止）也算成功；
     *     只有「链被中止/链被取代」才置 skipped=true（灰「未执行」），不冒充成功也不算失败；
     *   · detail = 各步「标签 ✓/✗ 详情」按序拼接，跳过的步骤、未完成的步骤与中止原因附在尾部；
     *   · 缓冲为空且没有跳过备注 → 不写（与旧行为一致：整链没发出指令就不留痕）。
     */
    private flushChainLog(trig: string, chainStart: number, skipNotes: string[], aborted: boolean, 
    // ★ 2026-10-31：触发时刻信号 EMA（>0 写进合并台账 rssi，H5 详情尾部显示）。
    trigRssi: number = 0): void {
        const buf = this.chainLogBuf;
        if (buf === null || (buf.length === 0 && skipNotes.length === 0)) {
            return;
        }
        // 先把通道去重算完，再拼各段 —— 否则「单通道还是多通道」的判断会随遍历漂移
        const chans: string[] = [];
        // ★★★ 2026-10-27 修正（用户：「合并为一条日志后，会显示失败，或者不锁车」）：
        //   旧实现 ok = 「所有步骤都成功」，于是**关车窗云端抖一下就整条变红失败**。
        //   真机台账实证（18:15:55 / 18:32:56 / 18:55:23 三轮同形）：
        //     上锁 ✓ 蓝牙 0x24E5 · 熄火 ✓ 蓝牙 0x24E5 · 关车窗 ✗ 云端拿不到 requestSerial
        //   ⇒ 车已锁好、已熄火，界面上却是「失败」。用户看到的红标 = 错误结论「没锁车」。
        //   新口径：**ok 只由锁车这一步决定**；熄火/关窗失败只降级为 partial（橙「部分完成」）。
        //   锁车本身失败 → 仍然是红「失败」，不做任何粉饰。
        let lockOk = true;
        let lockSeen = false;
        const failedSteps: string[] = [];
        for (const e of buf) {
            if (chans.indexOf(e.channel) < 0) {
                chans.push(e.channel);
            }
            if (e.action === 'lock') {
                lockSeen = true;
                lockOk = e.ok;
            }
            else if (!e.ok) {
                failedSteps.push(e.label);
            }
        }
        // ★ 2026-11-05（用户定稿格式，第二轮）：
        //     「锁车√成功(蓝牙)/熄火√已熄火跳过/关窗√车窗已关跳过」
        //   · 动作名用短名（锁车/熄火/关窗），`√`/`✗` 后不留空格；
        //   · 每步各自带通道括号（不再用「多通道才标」的旧规则）；
        //   · 成功文案统一：蓝牙 → 成功，云端 → 云端成功（精简掉「执行/已」）；
        //   · 段与段之间用斜杠「/」连接（旧版分号「;」）；
        //   · 跳过项自成一段「动作√原因」（旧版是「跳过〇…」合并段 + 「、」分隔）；
        //     未完成/失败保留原始原因，不粉饰。
        const segs: string[] = [];
        for (const e of buf) {
            segs.push(BleDaemonImpl.chainStepText(e));
        }
        // ★ 2026-11-05（用户定稿：「…/跳过〇熄火（车况已熄火，跳过）、关车窗(已关跳过)」
        //   → 「…/熄火√已熄火跳过/关窗√车窗已关跳过」）：
        //   跳过项**不再**合并成一段「跳过〇」+ 「、」拼接，而是各自成段，
        //   段内文案在 push 处就已写成「动作√原因」（见 runLeaveLockChain 各 push 点），
        //   段间连接符仍是「/」—— 一条链每一步恰好一段，顺序 = 执行顺序。
        for (const n of skipNotes) {
            segs.push(n);
        }
        if (failedSteps.length > 0) {
            segs.push('未完成：' + failedSteps.join('、'));
        }
        if (aborted && buf.length > 0) {
            segs.push('锁车未成功 → 未执行熄火/关车窗');
        }
        // lockSeen=false ⇒ 锁车那步被「已锁」跳过。
        // ★ 2026-11-15（用户：「把自动上锁因车况本身就已锁或已关窗或已熄火跳过的判定为成功，
        //   不再当做部分完成」）：**跳过 = 目标本已达成 ⇒ 算成功**，不再降级为 partial。
        //   口径要点：
        //     · 跳过只发生在「目标已达成」这一种情形（已锁 / 已关窗 / 已熄火），
        //       命令没发出去不代表事情没做到，把它记成橙色「部分完成」是错误结论；
        //     · 跳过的判据已在锁车前用**车端帧优先**核过（见锁车动作上游「车端帧优先」分支，
        //       2026-11-15 修），不会再把云端旧值当真而漏锁；
        //     · 真正的降级只剩一种：附加步骤**执行了但失败**（failedSteps 非空）→ 仍记 partial；
        //     · 整链每一步都被「车况已达成」挡下（buf 为空、skipNotes 全是跳过备注、链没中止）
        //       → 同样算成功（事情本来就做到了），不再记灰色「未执行」。
        //       链被中止（人回车边中止）或没有任何跳过备注时，仍按老口径处理。
        let allSkippedByState: boolean = buf.length === 0 && skipNotes.length > 0 && !aborted;
        if (allSkippedByState) {
            for (const n of skipNotes) {
                if (n.indexOf('跳过') < 0) {
                    allSkippedByState = false;
                    break;
                }
            }
        }
        const ok: boolean = allSkippedByState ? true : (buf.length > 0 && (lockSeen ? lockOk : true));
        const entry: CmdLogEntry = {
            ts: chainStart,
            action: 'lock',
            // ★ 2026-10-28（用户：「锁车动作改为自动锁车」）：链只由「自动·离开」触发
            label: logLabelFor('lock', trig),
            trigger: trig,
            channel: chans.length > 0 ? chans.join(' + ') : '无通道',
            ok: ok,
            skipped: buf.length === 0 && !allSkippedByState,
            partial: ok && failedSteps.length > 0,
            detail: segs.join('/'),
            costMs: Date.now() - chainStart,
            rssi: trigRssi,
            // ★ 2026-11-04：合并台账同样在行尾带出触发阈值（链只由自动·离开触发）。
            thr: this.thrTag(trig, false),
        };
        CmdLogStore.add(entry);
        Logger.add('[锁车动作] 台账已合并为一条（' +
            (entry.skipped ? '未执行' : (entry.partial ? '部分完成' : (entry.ok ? '成功' : '失败'))) +
            '）：' + entry.detail);
    }
    /**
     * 合并台账里「单步」的显示文案 —— ★ 2026-11-05 用户定稿（第二轮）：
     *   锁车√成功(蓝牙)/熄火√已熄火跳过/关窗√车窗已关跳过
     *
     * 规则：
     *   · 动作名用**短名**（锁车/熄火/关窗），不是台账行标题的「自动锁车」——
     *     行标题已经写着「自动锁车」，段内再重复一遍是废话；
     *   · `√` 与后文**不留空格**（旧版是「√ 成功」，多一个空格）；
     *   · 成功：蓝牙通道写「成功」，云端通道写「云端成功」（云端 ok 只代表云端受理成功，
     *     真机未落地的情形仍会由后续复核/补锁发现）；
     *   · 失败：原样保留 detail（车机拒绝的 code、超时、未执行原因），绝不写成成功；
     *   · 通道括号一律附在段末，降级链路（蓝牙不通降级）也如实带出；
     *   · 段间连接符由 flushChainLog 统一用「/」。
     */
    private static chainStepText(e: CmdLogEntry): string {
        const via: string = e.channel.length > 0 ? e.channel : '无通道';
        const isCloud: boolean = via.indexOf('云端') === 0;
        let body: string;
        if (e.ok) {
            body = isCloud ? '云端成功' : '成功';
        }
        else {
            const d: string = (e.detail || '').trim();
            body = d.length > 0 ? d : '未成功（无详情）';
        }
        return BleDaemonImpl.chainShortName(e.action, e.label) + (e.ok ? '√' : '✗') + body +
            '(' + via + ')';
    }
    /**
     * 合并条里的短动作名（★ 2026-11-05 用户定稿：锁车 / 熄火 / 关窗）。
     *   只影响 detail 里的单步文案；台账行标题仍走 logLabelFor（自动锁车 / 自动解锁）。
     */
    private static chainShortName(action: string, fallback: string): string {
        if (action === 'lock') {
            return '锁车';
        }
        if (action === 'stall') {
            return '熄火';
        }
        if (action === 'window') {
            return '关窗';
        }
        return fallback;
    }
    /**
     * ★ 2026-10-27（用户：「离开自动锁车，锁车、熄火、关窗不再受车辆行驶状态限制，直接执行」）：
     * 离开自动锁车的**三件套执行器**。
     *
     * ── 顺序：锁车 → 熄火 → 关车窗 ──────────────────────────────────────────
     *   · 锁车排第一：安全动作最快落地（有蓝牙时 0x07 直控，1~2 秒），
     *     后面两条即使云端慢/失败，车已经是锁好的；
     *   · 熄火排在关窗前：云端 CLOSEWINDOW 在车仍上电时会回 code=283（早期真机实证），
     *     必须先把车熄掉再关窗 —— 这一点也与旧「锁车动作」界面注释一致；
     *   · 关窗排最后：所有动作做完再关窗，不影响车门落锁结论。
     *
     * ── 与 1.62 之前「联动补漏」的区别（这次要的是确定性，不是"看情况补"）────────
     *   · **上锁不看车速/行驶状态**：旧实现有「最近 75s 观测到车速>3 就放弃锁车」的硬规则，
     *     2026-10-27 已整块删除；现在走到这里就执行。
     *   · 只在「车况 60s 内新鲜且明确已满足」时跳过单步（已熄火 / 四窗已关）——
     *     否则每次离开都要白发两条云端指令，是 224 限流的放大器。
     *   · 勾选即执行、未勾选不执行：界面「锁车动作」三枚复选框是唯一开关。
     *
     * ── 安全边界（刻意保留）────────────────────────────────────────────────
     *   · 锁车失败 → 不再连着发熄火/关窗：同一时刻通道都不通，连发只会把台账刷满；
     *   · 每一步前检查动作方向：人回来了（方向被「解锁」取代）立即收手，
     *     绝不在用户走回车边时熄火/关窗。
     *   · ★ 2026-11-14（用户：「自动锁车不再识别车辆启动/熄火状态，只要执行自动锁车
     *     必执行熄火，不再跳过」）：熄火**没有任何前置判据** —— 行驶中、READY+BLE 近区、
     *     已熄火跳过 三条全部删除；下发后由 `beginStallVerify` 做结果核实。
     *     上锁仍然"判定走远就执行"。
     */
    private async runLeaveLockChain(trig: string, skipLock: boolean, 
    // ★ 2026-10-31：自动·离开触发时刻的信号 EMA，随链透传到合并台账（见 autoAction 注释）。
    trigRssi?: number, 
    // ★ 2026-11-12：跳过上锁的原因（空 = 老口径「已锁跳过」）。
    skipLockWhy?: string, 
    // ★ 2026-11-14：临时下车「只上锁」模式 —— 跳过熄火/关窗，只发锁车。
    lockOnly?: boolean, lockOnlyWhy?: string): Promise<boolean> {
        const chainRssi: number = trigRssi != null ? trigRssi : 0;
        // ★ 2026-11-15：新一条锁车链开始 ⇒ 作废上一次的「熄火核实」（已换目标时刻，旧核实无意义）。
        this.cancelStallVerify();
        const onlyLock: boolean = lockOnly === true;
        const onlyWhy: string = (lockOnlyWhy != null && lockOnlyWhy.length > 0) ? lockOnlyWhy : '临时下车';
        const sel: string = Preferences.lockStepsSel();
        // ★★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
        //   这里锁车也更改为可选」）：
        //   · 临停（onlyLock）时动作**改读自己的勾选**（`temp_park_act`），不再写死"只上锁"；
        //   · 锁车可去 —— 没勾就等于「跳过上锁」，但原因必须写成"临时下车未勾锁车"，
        //     否则台账会把它误记成「上锁√已锁跳过」（复盘时分不清是车已锁还是用户没让发）。
        const tpSel: string = onlyLock ? Preferences.tempParkActionsSel() : '';
        const tpNoLock: boolean = onlyLock && tpSel.indexOf('lock') < 0;
        // ★ 3.06.12（用户：「临时下车执行动作按照勾选动作执行，不勾选则什么都不执行」）：
        //   临停一枚都没勾 ⇒ **离开方向一条指令都不发**（上锁/熄火/关窗全跳过），
        //   门锁也不再事后复核补发（补发同样是"发了指令"，会违背用户意图）。
        const tpIdle: boolean = onlyLock && tpSel.length === 0;
        let lockSkip: boolean = skipLock;
        let lockSkipWhy: string = (skipLockWhy != null && skipLockWhy.length > 0) ? skipLockWhy : '';
        if (tpNoLock) {
            lockSkip = true;
            lockSkipWhy = tpIdle ? onlyWhy + '未勾任何动作' : onlyWhy + '未勾「锁车」';
        }
        // 只上锁模式下的"计划不含熄火/关窗"不再固定 false —— 按临停动作勾选算；
        // 未勾的步骤照旧记成「跳过」，台账与运行日志同口径。
        const wantStall: boolean = onlyLock ? tpSel.indexOf('off') >= 0 : sel.indexOf('off') >= 0;
        const wantWindow: boolean = onlyLock ? tpSel.indexOf('windows') >= 0 : sel.indexOf('windows') >= 0;
        const cs: CarStatus = AppState.carStatus;
        const fresh: boolean = statusValid(cs) && (Date.now() - cs.updateAt < 60 * 1000);
        const chainStart: number = Date.now();
        // ★ 2026-10-27：开启链级台账缓冲 —— 下面各步的落账先进 chainLogBuf，
        //   finally 里 flushChainLog 合成一条写入；skipNotes 收集「跳过/中止」的步骤。
        const skipNotes: string[] = [];
        this.chainLogBuf = [];
        // ★★★ 2026-10-28（用户：「显示车机上锁成功，但实际没有锁车」）：
        //   跳过上锁时**必须**留一条「跳过」备注 —— 旧实现只在运行日志写「(已锁，跳过锁车)」，
        //   台账 detail 里连「上锁」两个字都没有，整条还判 ok=true → 用户看到「成功」，
        //   实际车没锁，且没有任何线索指出"上锁没发"。这是最坏的一类假成功。
        if (lockSkip) {
            // ★ 2026-11-05（用户定稿）：跳过项直出成段「动作√原因」，不再走「跳过〇」前缀。
            // ★ 2026-11-12：原因不再写死"车况已锁" —— 媒体蓝牙抑制也会走到这里，
            //   台账必须说清是哪一条把上锁跳掉的（否则复盘时会以为是车本来就锁着）。
            // ★ 2026-11-15（用户定稿）：普通跳过统一写「上锁√已锁跳过」（车端帧=已锁 / 云端=已锁都归这一句，
            //   核实用的是哪路证据只在运行日志里写，台账不区分）；
            //   媒体蓝牙抑制仍单独写原因（那不是"车已锁"，混进去会让人误判）。
            // ★ 3.06.12：临时下车没勾「锁车」/ 一枚都没勾时，原因串由上面 lockSkipWhy 带过来。
            const whySkip: string = (lockSkipWhy.length > 0) ? lockSkipWhy : '已锁跳过';
            skipNotes.push('上锁√' + whySkip);
        }
        // ★ 2026-11-14 / 3.06.11：临停模式下，锁车动作卡里勾了但临停没勾的步骤，
        //   一律记成「跳过」并写明原因（复盘时能看到"是临时下车挡掉的，不是没勾选"）。
        if (onlyLock && !tpIdle) {
            if (sel.indexOf('off') >= 0 && !wantStall) {
                skipNotes.push('熄火√' + onlyWhy + '未勾「熄火」跳过');
            }
            if (sel.indexOf('windows') >= 0 && !wantWindow) {
                skipNotes.push('关车窗√' + onlyWhy + '未勾「关车窗」跳过');
            }
        }
        // ★ 3.06.12：一枚都没勾的临停 —— 台账只留一句总括（上面三条跳过已经在列，
        //   再逐条堆"未勾熄火/未勾关窗"会显得像三次独立失败）。
        if (tpIdle) {
            // 前面 lockSkip 已推入「上锁√临时下车未勾任何动作」，这里把"本链一条都没发"说明清楚即可。
            skipNotes.push('临时下车√未勾任何动作，本次离开不执行');
            Logger.add('[临时下车] 执行动作一枚都没勾 → 本次离开**一条指令都不发**' +
                '（上锁/熄火/关窗全不做，也不做锁后复核补发；走近解锁照常，解锁成功后本开关自动关闭）');
        }
        // ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
        //   对齐安卓 CredentialManager.lockChainOrder —— 两种顺序，**关车窗永远最后一步**：
        //     · 'lock'（默认）：锁车 → 熄火 → 关车窗（= 3.16.87 起的老行为）
        //     · 'off'         ：熄火 → 锁车 → 关车窗
        //   为什么关窗必须最后：云端关窗的前置校验要求整车已熄火，排在熄火前固定回 code=283；
        //   而且关窗是收尾动作，夹在中间等于把刚睡下的车又叫醒一次（与安卓注释同口径）。
        const lockOrder: string = Preferences.lockOrder();
        const orderOff: boolean = lockOrder === 'off';
        const lockTxt: string = lockSkip
            ? '(跳过上锁：' + (lockSkipWhy.length > 0 ? lockSkipWhy : '已锁') + ')'
            : '锁车';
        const seqTxt: string[] = [];
        if (orderOff) {
            if (wantStall) {
                seqTxt.push('熄火');
            }
            seqTxt.push(lockTxt);
            if (wantWindow) {
                seqTxt.push('关车窗');
            }
        }
        else {
            seqTxt.push(lockTxt);
            if (wantStall) {
                seqTxt.push('熄火');
            }
            if (wantWindow) {
                seqTxt.push('关车窗');
            }
        }
        Logger.add('[锁车动作] 本链计划（执行顺序 ' + (orderOff ? '先熄火' : '先锁车') + '）：' +
            seqTxt.join(' → ') +
            (onlyLock ? '（★' + onlyWhy + '：动作按临停勾选="' + tpSel + '"，未勾的步骤本链跳过）' : '') +
            '（锁车动作勾选="' + sel + '"；临停动作勾选="' + (onlyLock ? tpSel : '-') +
            '"；上锁不判行驶状态，熄火无前置判据、下发后再做结果核实）');
        let lockOk = true;
        // ★★★ 2026-11-13（真机实测 23:20:19 暴露）：`wantStall` 表示"计划里含熄火"，
        //   而链里熄火仍可能被行驶中硬闸、方向翻转或临时下车「只锁车」跳过。
        //   旧代码把 wantStall 直接传给复核 ⇒ 23:20:25 起四档全程写「熄火=未知」，
        //   明明只锁车不熄火却判"三项证据不全"，跑满 30s 后报"未确认"。
        //   ⇒ 复核只查**真正执行成功过**的那几步。声明放在函数作用域（复核在 try 之外）。
        let stallRan: boolean = false;
        let windowRan: boolean = false;
        /** ★ 2026-11-15：熄火 0x09 **真正下发**的时刻（核实的帧门槛用它，不用核实启动时刻）。 */
        let stallSentAt: number = 0;
        try {
            // 按顺序生成待执行清单（'lock' 也进清单 —— 顺序可调后它不再是「永远第一」）
            const plan: CarAction[] = [];
            if (orderOff) {
                if (wantStall) {
                    plan.push('stall');
                }
                if (!lockSkip) {
                    plan.push('lock');
                }
                if (wantWindow) {
                    plan.push('window');
                }
            }
            else {
                if (!lockSkip) {
                    plan.push('lock');
                }
                if (wantStall) {
                    plan.push('stall');
                }
                if (wantWindow) {
                    plan.push('window');
                }
            }
            // ★★ 2026-11-15（用户「1、移植 linkage.stepGapMs」）：
            //   旧实现里「锁车成功 → 熄火」是**背靠背连发**（中间一个 await 都没有）。
            //   安卓同名键注释实证：刚锁完立刻发第二条常被车机回 `0x41 车端操作失败`，
            //   500ms 往往还不够、1000~2000 才稳。这里按面板值在每两步之间等一段。
            const stepGapMs: number = AdvParams.stepGapMs();
            let stallJustRan: boolean = false;
            let sentAny: boolean = false;
            for (let si = 0; si < plan.length; si++) {
                const a: CarAction = plan[si];
                // 协作式取消：方向被「自动·走近」接管 ⇒ 人已经回来了，后面的步骤不能再做。
                // ⚠ 'lock' 本身就是方向，不做这条中止判断（与老实现同口径：锁车永远先试）。
                if (a !== 'lock' && this.activeDir.length > 0 && this.activeDir !== 'lock') {
                    Logger.add('[锁车动作] 动作方向已转为「' + this.activeDir + '」→ 中止后续 ' +
                        commandLabel(a) + '（人已回车边，不再熄火/关窗）');
                    skipNotes.push(BleDaemonImpl.chainShortName(a, commandLabel(a)) + '√人已回车边中止');
                    break;
                }
                // 间隔：上一条指令刚发过才等（跳过上锁又是第一步时不等，与老实现一致）
                if (stepGapMs > 0 && sentAny) {
                    Logger.add('[锁车动作] 联动步骤间隔 ' + stepGapMs + 'ms → 再发 ' + commandLabel(a) +
                        '（安卓 linkage.stepGapMs 口径：刚锁完立刻发第二条常被回 0x41 车端操作失败）');
                    await sleep(stepGapMs);
                }
                if (a === 'lock') {
                    lockOk = await this.runAction('lock', trig, undefined, undefined, chainRssi);
                    sentAny = true;
                    // ★★★ 2026-10-27（用户：「合并为一条日志后……或者不锁车」；台账实证 18:32:56 那条）：
                    //   上锁 ✗ 蓝牙未就绪（等了 3235ms 无会话）→ 云端也失败（拿不到 requestSerial）
                    //   ⇒ 车真的没锁，而之后不再有新的 far 事件来补救 = 整趟漏锁。
                    //   现在锁车失败后补试**一次**（4s 后，仅当方向仍是 lock、人没回来）：
                    //     蓝牙会话刚断通常几秒内可重连，云端串号也会很快刷新 —— 一次补试就能救回。
                    //   补试用 force=true 绕过 runAction 内部的「同指令 10s 防重」，否则会被自己拦掉。
                    if (!lockOk && this.activeDir === 'lock') {
                        Logger.add('[锁车动作] 锁车未成功 → 4s 后补试一次（会话/云端串号瞬时不可用，' +
                            '一次补试常能救回；期间人回来则放弃）');
                        await sleep(4000);
                        if (this.activeDir === 'lock') {
                            lockOk = await this.runAction('lock', trig, undefined, true, chainRssi);
                            Logger.add('[锁车动作] 补试结果：' + (lockOk ? '✓ 成功' : '✗ 仍失败'));
                        }
                        else {
                            Logger.add('[锁车动作] 补试前方向已转为「' + this.activeDir + '」→ 放弃补试');
                        }
                    }
                    if (!lockOk) {
                        Logger.add('[锁车动作] 锁车未成功 → 不再执行' +
                            (orderOff ? '关车窗' : '熄火/关车窗') + '（同一时刻通道不通，连发无意义）');
                        break;
                    }
                    continue;
                }
                // ★★★ 2026-11-14 晚（用户：「执行自动锁车必执行熄火，不再跳过，**也不判断车辆行驶状态**，
                //   且执行完自动锁车后状态调整为已熄火」）：
                //   熄火这一步现在**没有任何前置判据** —— 原来那两条（行驶中 speed>3、READY+BLE+近区）
                //   连同「已熄火跳过」全部删除。
                //   （完整理由见上一版注释：判远走的判据在行驶中凑不齐；READY 是滞后 5~20s 的云端
                //     powerGear 在拦当前动作；重复发 0x09 对车机幂等。）
                if (a === 'window' && fresh && cs.winKnownN > 0 && cs.winOpenN === 0) {
                    Logger.add('[锁车动作] 车况显示四窗已关（' + cs.winKnownN + ' 扇明确上报）→ 跳过关车窗');
                    // ★ 2026-11-05（用户定稿）：「关车窗（四窗已关，跳过）」→「关窗√车窗已关跳过」，
                    //   前缀「跳过〇」不再由 flushChainLog 拼，跳过项自己就是一段。
                    skipNotes.push('关窗√车窗已关跳过');
                    continue;
                }
                // ★★★ 2026-10-28（真机 app.log 实证 18:10:30）：熄火 0x09 刚回 code=1，
                //   400ms 后关车窗云端就回 code=283「关闭车窗失败，请在车辆熄火状态下使用
                //   远程关闭功能」—— 指令确实是在"熄火状态"下发的，但**车机还没完成熄火切换**，
                //   云端/车端判定仍在上电态。给车辆 4s 进入熄火态再关窗，一次就能成。
                if (a === 'window' && stallJustRan) {
                    Logger.add('[锁车动作] 熄火刚执行成功 → 等 4s 让车辆进入熄火态再关车窗' +
                        '（否则云端回 code=283）');
                    await sleep(4000);
                }
                const stepAt: number = Date.now(); // 本步指令下发时刻（供熄火核实当帧门槛）
                const stepOk: boolean = await this.runChainStep(a, trig);
                sentAny = true;
                if (a === 'stall') {
                    stallRan = stepOk;
                    stallSentAt = stepAt;
                }
                else if (a === 'window') {
                    windowRan = stepOk;
                }
                stallJustRan = (a === 'stall');
            }
            // ★★★ 2026-11-15（用户「仅做1和3」·真机事故 11-14 20:14:54 复盘）：
            //   熄火**不再乐观落账**，改为「下发 → 8s/20s 用云端 force 现拉核实 → 未生效则补发一次再核」。
            //   （顺序可调后，熄火可能先于锁车执行，核实条件仍是「执行过且是自动触发」。）
            if (stallRan && trig.indexOf('自动') >= 0) {
                // ★★★ 2026-11-15（13:52 真机实证 · 决定性修复）：把**熄火下发时刻**一起传进去，
                //   否则核实启动那一刻（13:52:08.812）会把 13:52:08.053 那条「b5=0x55 ⇒ pg=1 已熄火」
                //   的帧挡在门槛外（早 759ms），「帧到即判」永远看不到它 → 只能等 6s 超时 → 云端旧快照
                //   → 写「未证实」。传下发时刻后，同一场景 13:52:08.9 就能判「熄火√」。
                this.beginStallVerify(trig, chainStart, stallSentAt);
            }
        }
        finally {
            this.flushChainLog(trig, chainStart, skipNotes, !lockOk, chainRssi);
            this.chainLogBuf = null;
        }
        // ★★★ 2026-10-28（用户：「显示车机上锁成功，但实际没有锁车」）：
        //   「锁车」是我们唯一无法用回执证明的承诺 —— 0x24E5 code=1 是**车机对指令的应答**，
        //   不等于车门真的落锁（门未关好 / 熄火切换中 / 上锁与下电交叉时都可能答了没做）。
        //   这里在链结束后异步做一次**车身复核**（不阻塞链路）：只认车端测量时刻晚于本次
        //   下发的新鲜帧，明确 locked=NO 就补发一次上锁，并在台账里留痕。
        //   旧帧（车机休眠/TBox 断连时的残留）一律不触发，避免误补、避免打爆云端限流。
        // ★ 3.06.12：临停一枚都没勾 ⇒ 链里一条指令都没发，复核也没有对象，直接跳过
        //   （否则 it 会按"门锁未达成"去补发上锁，等于替用户发了他不让发的指令）。
        if (!tpIdle) {
            this.verifyLockAfterChain(trig, chainStart, stallRan, windowRan, !lockSkip);
        }
        return lockOk;
    }
    /**
     * ★★★ 2026-11-14 晚（用户：「执行完自动锁车后状态调整为已熄火」）：
     *   **本地乐观切「已熄火」** —— 自动锁车链里熄火下发后立刻调。
     *
     * 为什么必须乐观（不是偷懒）：
     *   · 车端执行 → TBox 上报 → 云端 realtime 刷新 = 5~20s，锁完车那十几秒卡片还写「已启动」；
     *   · 0x3D 帧里没有电源位（见 CarPower 文件头），蓝牙这条路补不上这个显示；
     *   · 安卓官方 App 同样这么做（`CloudController.applyLocalAction` 的对位实现，
     *     它调 `markLocal`、再用 `stabilize()` 防旧帧回弹）。
     *
     * 做法：
     *   ① 走 `applyLocalAction('stall')` —— 顺手挂上 2 分钟「防回弹 hold」，
     *      期间早于本次动作的云端旧帧不会把 engineOn 打回「已启动」；
     *   ② 显式把 `powerGear` 置 1（applyLocalAction 只动 engineOn/AC）——
     *      `CarPower.powerGear()` 读的就是它，不置会一直停在 3；
     *   ③ `AppState.updateCarStatus()` 是车况唯一入口（赋值 + 推 UI + 服务卡片）；
     *   ④ `CarPower.noteEngineOffLocal()` 同步粘滞缓存，否则 `readyLight()` 仍返回上一次云端值。
     * 等云端真值帧（dataTime 晚于本次动作）回来，`stabilize()` 会自动解除 hold 并覆盖。
     */
    private markEngineOffLocally(why: string): void {
        let c: CarStatus | null = null;
        try {
            c = this.cloud.applyLocalAction('stall');
        }
        catch (e) {
            c = null;
        }
        if (c === null) {
            c = JSON.parse(JSON.stringify(AppState.carStatus)) as CarStatus;
            c.engineOn = NO;
            c.acOn = NO;
        }
        c.powerGear = 1;
        c.updateAt = Date.now();
        AppState.updateCarStatus(c);
        CarPower.noteEngineOffLocal();
        Logger.add('[锁车动作] 本地状态已切「已熄火」（' + why +
            ' · 熄火已下发；等云端帧校正，期间旧帧不会打回「已启动」）');
    }
    /**
     * ★★ 2026-11-19（P0-1）：锁/解锁被确认后，把锁位钉成「本地权威」120s。
     *
     * 与 `applyLocalAction('lock')` 的区别见 `CloudController.markLocalLock`：
     * 那条只拦「dataTime 早于动作」的帧；本入口专治「新时刻的旧内容」。
     * 粘滞只是显示兜底，任何异常都不允许影响控车链路本身，所以整段 try/catch。
     */
    private markLockAuthority(action: CarAction, ok: boolean, via: string): void {
        if (!ok) {
            return;
        }
        try {
            if (action === 'lock') {
                this.cloud.markLocalLock(true, '锁车成功（' + via + '）');
                // ★ 3.06.89：把「我方期望的新锁位」记进 LockState，供微动方向判定用（帧可能几十秒后才回）
                LockState.noteSent(1);
            }
            else if (action === 'unlock') {
                this.cloud.markLocalLock(false, '解锁成功（' + via + '）');
                LockState.noteSent(0);
            }
        }
        catch (e) {
            Logger.add('[云] 本地权威粘滞写入异常（忽略）：' + (e as Error).message);
        }
    }
    /* ===== ★ 2026-11-15 熄火结果核实（用户「仅做1」）=====
     *
     * 事故依据（11-14 20:14:54）：锁车链里熄火 0x09 回 `0x24E5 code=1`，本地判「已熄火」，
     * 但 25s 后云端 `powerGear=3 / engineOn=1`，车根本没熄——**车机 ACK ≠ 执行**。
     * 复核里 `engV` 只认「指令之后的云端帧」，那次三档全是"未知"，最后台账却写「熄火√成功」。
     *
     * 现在改成：熄火下发后**不落账、不乐观切换**，8s 后强制现拉一次云端电源态：
     *   · 明确熄火（pg=1 / engineOn=0，且 dataTime 晚于本链）→ 核实通过，落本地「已熄火」；
     *   · 明确 READY（pg=3 / engineOn=1）→ 判「受理未执行」：补发一次 0x09，10s 后再核，
     *     仍 READY 则台账写失败 + 通知 + 不切「已熄火」（界面保持「启动中」是诚实的）；
     *   · 拿不到新鲜帧（车机休眠/空壳）→ 20s 再核一次，两次都不行才按「已受理·未证实」收尾
     *     （此时仍乐观切「已熄火」，但日志与台账写明"未证实"）。
     *
     * 为什么不看 `CarPower.readyLight()`：它带粘滞缓存，`noteEngineOffLocal()` 一调就返回 0，
     * 正好把要核实的失败掩盖掉。这里直接读 `cloud.statusForce()` 的原始字段。
     */
    private beginStallVerify(trig: string, since: number, sentAt: number = 0): void {
        this.cancelStallVerify();
        this.stallVerifySince = since;
        // ★★★ 2026-11-15（A'）：帧门槛 = 熄火**真正下发那一刻**（sentAt>0 时），不是核实启动时刻。
        //   否则「熄火后车机下电前最后几条帧」全部落在门槛之外，而熄火恰好会让车机停止推帧，
        //   ⇒ 唯一能证明熄火的帧被自己丢掉，「未证实」就成了必然结果。
        this.stallVerifyFrmSince = sentAt > 0 ? sentAt : Date.now();
        this.stallVerifyTrig = trig;
        this.stallVerifyRetried = false;
        this.stallVerifyRound = 0;
        this.stallVerifyBusy = false;
        Logger.add('[熄火核实] 熄火已下发（' + trig + '）→ 帧到即判：等 0x3D 电源位（b5 bit0-1）报「熄火」，' +
            '3s 内仍是 READY 才判没熄；' + Math.floor(BleDaemonImpl.STALL_FRAME_WAIT_MS / 1000) +
            's 内没有帧则看「下电判据」：链路仍在（GATT connected）+ 0x3D 静默 ≥' +
            Math.floor(BleDaemonImpl.STALL_POWEROFF_SILENCE_MS / 1000) +
            's + 最后帧非 READY ⇒ 直接判熄火；链路已断或最后帧仍 READY 才走云端现拉兜底');
        this.scheduleStallVerifyTick(150);
        // ★★★ 2026-11-22（用户「按 1、2 条先落一版」）：熄火核实**内建强制现拉**。
        //   熄火成功后车机随整车下电、不再推 0x3D；云端往往未登录 ⇒ `0xE7` 这一帧是唯一可能
        //   拿到「指令之后电源位」的通道。旧版这里走 `primeLockFrame`，开关一关就 `return false`
        //   （连日志都不留：11-21 18:57 就是这样，三条取证通道全空 ⇒「未证实」）。
        //   现在：无视开关（emergency）、必发两拍（1.2s 趁车机还没断电 / 3.2s 补一次），
        //   失败**绝不改开关**（开关归用户）。
        const token: number = ++this.stallVerifyToken;
        setTimeout((): void => {
            if (this.stallVerifyToken === token) {
                this.primeStallFrame('熄火核实现拉');
            }
        }, 1200);
        setTimeout((): void => {
            if (this.stallVerifyToken === token) {
                this.primeStallFrame('熄火核实补拉');
            }
        }, 3200);
    }
    private cancelStallVerify(): void {
        // ★ 2026-11-22：令牌自增 ⇒ 已排期的强制现拉自动作废（结案后不再往车机发帧）。
        this.stallVerifyToken++;
        if (this.stallVerifyTimer !== null) {
            clearTimeout(this.stallVerifyTimer);
            this.stallVerifyTimer = null;
        }
        this.stallVerifyBusy = false;
    }
    private scheduleStallVerifyTick(ms: number): void {
        if (this.stallVerifyTimer !== null) {
            clearTimeout(this.stallVerifyTimer);
            this.stallVerifyTimer = null;
        }
        this.stallVerifyTimer = setTimeout((): void => {
            this.stallVerifyTimer = null;
            this.onStallVerifyTick();
        }, ms) as unknown as number;
    }
    /**
     * 每 400ms 看一眼**帧证据**：
     *   · 明确熄火（pg=1 且 READY=0）→ 当场收工（这就是「帧到即判」，通常比云端快 5~8s）；
     *   · 明确 READY 且已过 3s 宽限 → 走一次判定（会补发）；
     *   · 一直没有新帧 → 6s 后先看「下电判据」（链路在 + 静默 8s + 最后帧非 READY ⇒ 判熄火），
     *     判不了才转云端现拉。
     */
    private onStallVerifyTick(): void {
        if (this.stallVerifyBusy) {
            return;
        }
        const elapsed: number = Date.now() - this.stallVerifyFrmSince;
        const ev: string = CarPower.frameEvidence(this.stallVerifyFrmSince);
        if (ev === 'off') {
            this.finishStallOff('帧', '（' + CarPower.frameText() + '）');
            return;
        }
        if (ev === 'on' && elapsed >= BleDaemonImpl.STALL_FRAME_GRACE_MS) {
            this.verifyStall('帧').catch((e: Error): void => {
                Logger.add('[熄火核实] 异常：' + e.message);
            });
            return;
        }
        if (elapsed >= BleDaemonImpl.STALL_FRAME_WAIT_MS) {
            // ★★★ 2026-11-15（A）：6s 到点先看「下电判据」—— 判得出来就当场结案，
            //   比等云端快 20s 以上（车机休眠时云端也拿不到新帧，13:52 那次云端给的是 76s 前旧快照）。
            const noFrameFor: number = CarPower.frameAgeMs(); // -1 = 从来没收到过合法帧
            const linkUp: boolean = this.gatt.isConnected();
            // 必须有"刚还在推、现在停了"这个反差才算下电证据：最后帧太旧（>120s，说明早就没在推，
            // 不能用它证明"这一下熄火") 或者压根没帧 → 都不算。
            const lastFrameFresh: boolean = noFrameFor > 0 && noFrameFor <= 120000;
            // 静默不足 6s（STALL_FRAME_WAIT_MS）说明帧其实还在来（只是电源位没解出来）→ 不算下电，
            // 否则会在这里 400ms 无限自己续命、永远轮不到云端兜底。
            const reallySilent: boolean = ev === 'none' && noFrameFor >= BleDaemonImpl.STALL_FRAME_WAIT_MS;
            const lastNotReady: boolean = CarPower.frameValue() !== 3;
            const powerOffEvidence: boolean = reallySilent && linkUp && lastFrameFresh && lastNotReady;
            if (powerOffEvidence) {
                if (noFrameFor >= BleDaemonImpl.STALL_POWEROFF_SILENCE_MS) {
                    Logger.add('[熄火核实] 下电判据成立：链路仍在（GATT connected）、0x3D 已静默 ' +
                        Math.floor(noFrameFor / 1000) + 's（门限 ' +
                        Math.floor(BleDaemonImpl.STALL_POWEROFF_SILENCE_MS / 1000) + 's）、最后帧非 READY（' +
                        CarPower.frameText() + '）→ 判熄火');
                    this.finishStallOff('下电', '（链路仍在、0x3D 静默 ' + Math.floor(noFrameFor / 1000) + 's，' +
                        CarPower.frameText() + '）');
                    return;
                }
                // 未满门限：继续 400ms 轮询等它满 8s（先等这一个门限，比立刻打云端更便宜也更准）。
                this.scheduleStallVerifyTick(400);
                return;
            }
            // 链路已断（人走远/信号没了）或最后帧仍报 READY → 只能走云端现拉兜底
            this.verifyStall('云端兜底').catch((e: Error): void => {
                Logger.add('[熄火核实] 异常：' + e.message);
            });
            return;
        }
        this.scheduleStallVerifyTick(400);
    }
    /** 熄火已确认：落本地「已熄火」，日志写明证据来源。 */
    private finishStallOff(src: string, detail: string): void {
        const trig: string = this.stallVerifyTrig;
        this.cancelStallVerify();
        Logger.add('[熄火核实] ✓ 熄火确认生效（证据=' + src + detail + '）');
        this.markEngineOffLocally(trig);
    }
    /**
     * 一次判定：帧优先，拿不到结论才现拉云端。
     *
     * @param src 触发来源（只影响日志措辞）：`帧` / `云端兜底`
     */
    private async verifyStall(src: string): Promise<void> {
        if (this.stallVerifyBusy) {
            return;
        }
        this.stallVerifyBusy = true;
        try {
            this.stallVerifyRound++;
            const round: number = this.stallVerifyRound;
            const trig: string = this.stallVerifyTrig;
            let verdict: number = -1; // 0 = 已熄火 / 1 = 仍 READY / -1 = 判不出
            let pg: number = -1;
            let eo: number = -1;
            let why: string = '';
            // ① 帧证据（最实时）
            const ev: string = CarPower.frameEvidence(this.stallVerifyFrmSince);
            if (ev === 'off') {
                this.finishStallOff('帧', '（' + CarPower.frameText() + '）');
                return;
            }
            if (ev === 'on') {
                verdict = 1;
                pg = CarPower.frameValue();
                why = '帧侧（' + CarPower.frameText() + '）';
            }
            else {
                // ② 云端兜底：只认 dataTime 晚于本链的帧
                let s: CarStatus | null = null;
                try {
                    // ★★ 2026-11-19（P0-1）：判定必须读**原始**车况 —— statusForce 会带上
                    //   「本地权威粘滞（熄火=已熄火）」，读它等于自己给自己确认，熄火核实形同虚设。
                    s = await this.cloud.statusRawForJudge();
                }
                catch (e) {
                    s = null;
                }
                const fresh: boolean = s !== null && statusValid(s) && dataTimeMs(s as CarStatus) > this.stallVerifySince;
                if (fresh) {
                    const st: CarStatus = s as CarStatus;
                    pg = st.powerGear;
                    eo = st.engineOn;
                    if (eo === YES || pg === 3) {
                        verdict = 1;
                    }
                    else if (eo === NO || pg === 1) {
                        verdict = 0;
                    }
                    why = '云端（pg=' + pg + ' engineOn=' + eo + '）';
                }
                else {
                    why = '帧与云端都拿不到「指令之后」的电源态（无帧/空壳/旧快照）';
                }
            }
            if (verdict === 0) {
                Logger.add('[熄火核实] 第 ' + round + ' 次 ✓ 已报熄火（' + why + '）→ 熄火确认生效');
                this.finishStallOff(src, '（' + why + '）');
                return;
            }
            if (verdict === 1) {
                Logger.add('[熄火核实] 第 ' + round + ' 次 ✗ 仍报 READY（' + why + '）→ ' +
                    '0x24E5 code=1 只是受理，车没熄火');
                if (!this.stallVerifyRetried) {
                    this.stallVerifyRetried = true;
                    const okRetry: boolean = await this.retryStallOnce();
                    Logger.add('[熄火核实] 补发熄火' + (okRetry ? ' ✓ 已受理' : ' ✗ 下发失败') +
                        ' → 10s 后再核一次（只补一次，防打爆 224）');
                    // 补发之后要重新算帧门槛：只认补发**之后**到达的帧
                    this.stallVerifyFrmSince = Date.now();
                    this.stallVerifyBusy = false;
                    this.scheduleStallVerifyTick(400);
                    return;
                }
                Logger.add('[熄火核实] ⚠ 补发后仍 READY → 熄火未生效，按失败收尾（不写「成功」，本地状态保持「启动中」）');
                // ★★ 2026-11-19（P0-1）：撤销熄火的本地权威粘滞 —— 车真的还 READY，
                //   界面必须如实显示「启动中」，不能被粘滞继续顶成「已熄火」120s。
                this.cloud.clearLocalEngineOff('熄火核实：补发后仍 READY');
                CmdLogStore.add({
                    ts: Date.now(),
                    action: 'stall',
                    label: commandLabel('stall'),
                    trigger: '自动·熄火核实',
                    channel: src === '帧' ? '蓝牙(0x3D 帧核对)' : '云端(force现拉核对)',
                    ok: false,
                    detail: '熄火未生效：车机受理(code=1)但车辆仍 READY（' + why + '），已补发 1 次仍无效',
                    costMs: 0,
                });
                AppState.lastReceipt = '⚠ 熄火未生效（车机受理未执行）';
                this.notifyResult(false, '熄火未生效', '车机已受理熄火，但车辆仍处于启动态，已补发 1 次仍无效。常见原因：挡位不在 P / 车内有人 / 车未停稳');
                this.pushState();
                this.refreshNotification();
                this.cancelStallVerify();
                return;
            }
            // 判不出：再来一次就按「已受理·未证实」收尾
            if (round < 2) {
                Logger.add('[熄火核实] 第 ' + round + ' 次 ' + why + ' → 20s 后再核一次');
                this.stallVerifyBusy = false;
                this.scheduleStallVerifyTick(20000);
                return;
            }
            Logger.add('[熄火核实] 两次都拿不到电源态 → 按「已受理·未证实」收尾：' +
                '本地暂按已熄火显示，等真值帧校正（日志/台账已写明未证实）');
            // ★★★ 2026-11-15（B 修订 · 13:52 真机实证）：熄火的 0x24E5 code=1 是**车机受理**，
            //   拿不到回证只等于「未证实」，不等于「失败」。旧代码写 ok:false ⇒ 台账画红 ✗ 并弹
            //   「熄火失败」，而 13:52 那次车其实已经熄了（13:52:52 帧 pg=1/engineOn=0 可证）。
            //   ⇒ 三态分开记：ok=true（已受理） + detail 里明写「未证实」。真失败仍走上面
            //   verdict===1 那条（车还 READY / 补发后仍 READY）。
            CmdLogStore.add({
                ts: Date.now(),
                action: 'stall',
                label: commandLabel('stall'),
                trigger: '自动·熄火核实·未证实',
                channel: '蓝牙/云端',
                ok: true,
                detail: '熄火√已受理·未证实：车机回 code=1，两次都拿不到指令之后的电源态' +
                    '（无帧/空壳/车机休眠），已按下电判据与后续真值帧校正',
                costMs: 0,
            });
            const trigUnknown: string = trig + '·未证实';
            this.cancelStallVerify();
            this.markEngineOffLocally(trigUnknown);
        }
        finally {
            this.stallVerifyBusy = false;
        }
    }
    /** 补发一次熄火（0x09），只用于「核实发现仍在 READY」的场景。 */
    private async retryStallOnce(): Promise<boolean> {
        const t0: number = Date.now();
        let ok = false;
        let detail = '';
        let via = '蓝牙';
        try {
            const r = await ControlChannel.run('stall', this.bleBudgetFor(this.stallVerifyTrig), false);
            ok = r.ok;
            detail = r.detail;
            via = r.id === 'ble' ? '蓝牙' : '云端';
            if (r.switched) {
                // ★ 2026-11-19（C 改）：按原因分三种措辞，只有链路不可用才叫"蓝牙不通降级"。
                via = via + ControlChannel.switchTag(r.switchKind);
            }
        }
        catch (e) {
            detail = (e as Error).message;
        }
        Logger.add('[熄火核实] 补发熄火 ' + (ok ? '✓ ' : '✗ ') + via + ' · ' + detail);
        CmdLogStore.add({
            ts: t0,
            action: 'stall',
            label: commandLabel('stall'),
            trigger: '自动·熄火核实重试',
            channel: via,
            ok: ok,
            detail: tidyLogText(detail),
            costMs: Date.now() - t0,
        });
        return ok;
    }
    /**
     * ★★★ 2026-11-14 深夜（用户：「把 0xE7 从一次性探针升级成常驻『现拉车况』，
     * 用来替云端现拉做锁车复核和临时下车判定」）：
     *
     * **现拉一帧车端车况**（0xE7 查询 → 车机回 0x3D，实测 1.0s；云端现拉是 8s 量级）。
     *
     * 返回值语义：
     *   true  = 手上已经有了 `since` 之后的**新鲜 0x3D 帧** ⇒ 调用方可以据此判门锁/车窗，
     *           不必再打云端（这正是复核四档最缺的东西 —— 云端常常只有 2 分半前的旧值，
     *           实测 `cloudAgeS=152`）。
     *   false = 开关关 / 限流没过 / 车机没回 / 帧不够新 ⇒ 调用方**照旧走云端**，与改前一致。
     *
     * @param since 只认"晚于这个时刻"的帧（传 0 = 只要手上帧新鲜即可）
     * @param force ★ 2026-11-15：无视 `scan.ccpQueryMinMs` 限流，本拍必发
     *        （锁车复核查门锁是否已达成时用 —— 1.5s 的第 1 档最容易被限流挡住，
     *        拿到的是链开始之前那帧，可能正是"未锁"的中间态）
     */
    private async primeLockFrame(why: string, since: number = 0, force: boolean = false): Promise<boolean> {
        if (!CcpProbe.isEnabled()) {
            return false;
        }
        const hit: boolean = await CcpProbe.queryNow(why, force);
        if (!hit) {
            return false;
        }
        const age: number = Frame3dProbe.validAgeMs();
        if (age < 0) {
            return false;
        }
        const at: number = Date.now() - age;
        if (since > 0 && at < since) {
            Logger.add('[车况现拉] 现拉成功但帧早于本次判定起点（' + why + '）→ 不采信，回退云端');
            return false;
        }
        return true;
    }
    /**
     * ★★★ 2026-11-22（用户「18:57 熄火未证实 → 按 1、2 条先落一版」）：熄火核实的**强制现拉**。
     *
     * 与 `primeLockFrame` 的区别只有一个，但是决定性的：
     *   `primeLockFrame` 先判 `CcpProbe.isEnabled()`，开关关闭就**静默返回 false**；
     *   这里走 `emergency` 通道 —— **无视开关照发一帧**，且失败不改开关。
     *
     * 依据（11-21 18:57 现场）：那天 0x3D 最后一帧在 14:10:44，18:56:58 熄火后一帧都没有；
     * 开关又在 11-16 被误判自动关掉 ⇒ 1.2s 那次现拉在 `primeLockFrame` 里直接 return，
     * 日志连一行都不留，三条取证通道（0x3D 被动 / 0xE7 主动 / 云端）全空 ⇒「未证实」。
     * 而 11-15 同一台车的 0xE7 现拉成功过 29 次（每次 ~1s 回 0x3D）—— 通道本来是通的。
     */
    private primeStallFrame(why: string): void {
        const since: number = this.stallVerifyFrmSince;
        if (since <= 0) {
            return;
        }
        CcpProbe.queryNow(why, true, true).then((hit: boolean): void => {
            if (!hit) {
                return;
            }
            const age: number = Frame3dProbe.validAgeMs();
            if (age < 0) {
                return;
            }
            const at: number = Date.now() - age;
            if (at < since) {
                Logger.add('[车况现拉] 强制现拉到的帧早于熄火下发（' + why + '）→ 不采信');
                return;
            }
            Logger.add('[熄火核实] 强制现拉拿到「指令之后」的 0x3D（' + CarPower.frameText() +
                '）→ 立即按帧判');
            this.onStallVerifyTick();
        }).catch((e: Error): void => {
            Logger.add('[车况现拉] 强制现拉异常（忽略，不影响核实）：' + e.message);
        });
    }
    /**
     *
     * 安卓 `CarStateGate` 的原始口径（3.16.x → 3.21.16）：
     *   · 后备箱开着 / 五门有没关好的 ⇒ **硬拦锁车**，并进 10s 验证窗；
     *   · 验证窗里每 2s 现拉一次车况：**新鲜车况明确说关好了** ⇒ 立即放行继续锁；
     *   · 窗内「信号回到离开阈值 +2dB 以上」⇒ 取消这次锁（人又回到车边了）；
     *   · 信号丢失 ≥2s ⇒ **不等了，直接锁**（宁可锁上，不因为一个读不到的箱子拖延）；
     *   · 10s 走完还没关好 ⇒ 取消本次锁车（不回落云端硬锁）。
     *
     * 本端旧版把这条整块删掉、只留日志（2026-11-07 用户口径「照锁」）。现按用户
     * 「与安卓对齐」恢复：**只拦有证据的**（读不到/未知一律放行）。
     *
     * ★★★ 2026-11-15（用户「C2/C3 的 2 分钟门/箱长记忆给鸿蒙补上」）：
     *   判据从「只看 20s 新鲜车况」升级成安卓 `CarStateGate` 的**两层**：
     *     ① `CarOpenMemo` 的 2 分钟长记忆（`carstate.trunkMemoMs=120000`）——
     *        人已走远、车况停刷时仍然有效，这是"门控真的能拦得住"的前提；
     *     ② **新鲜优先**（`carstate.freshMs=20s`）：记忆说开着、但 20s 内车况明确说已关
     *        ⇒ 放行（否则关好门站在车边锁车会被旧值拦到 2 分钟）。
     *   读不到（记忆过期 + 车况不可用）仍然一律放行，不做无证据的拦截。
     *
     * @returns true = 可以继续锁车；false = 本次取消（已写台账）
     */
    private async carOpenLockGate(trig: string): Promise<boolean> {
        const judge = (): string => {
            // ★ 2026-11-15（C2/C3 记忆窗）：判据读**记忆**（2 分钟），而不是只看 20s 新鲜窗 ——
            //   要拦的正是「开门下车、人已走远」那一刻，那时车况必然早已停刷。
            //   **新鲜优先**（安卓 3.16.82）：记忆说开着，但 20s 内的车况明确说已关 ⇒ 放行，
            //   否则「关好门站在车边锁车」会被旧值拦到 2 分钟。
            CarOpenMemo.sample();
            const s: CarStatus = AppState.carStatus;
            const freshOk: boolean = statusValid(s) && judgeUsable(s) &&
                statusFresh(s, CarOpenMemo.FRESH_MS);
            // ★★★ 3.06.34（腾势 Z9 实证）：**帧新鲜读数直接参与判定**，不要再只认云端。
            //   Z9 的诊断包（diag-20261121-140624）里，云端那份 `trunk` 时有时无、间隔反复
            //   （14:05:40 写"关" → 14:06:00 写"开"），而唯一稳定的实时源是 0x3D 帧；
            //   旧判据要求「新鲜且云端明确说关」才放行，于是 10s 验证窗里 5 次现拉全部落空。
            const freshTrunk: number = Frame3dProbe.freshTrunkClosed(CarOpenMemo.FRESH_MS);
            const freshDoorN: number = Frame3dProbe.freshDoorOpenN(CarOpenMemo.FRESH_MS);
            const trunkMemo: number = CarOpenMemo.trunkOpenKnown();
            const trunkSaysClosed: boolean = freshTrunk === 1 || (freshOk && s.trunkClosed === YES);
            if (trunkMemo === 1 && !trunkSaysClosed) {
                return '后备箱仍开着';
            }
            const doorMemo: number = CarOpenMemo.doorOpenKnownN();
            const doorSaysClosed: boolean = freshDoorN === 0 || (freshOk && s.doorClosed === YES);
            if (doorMemo > 0 && !doorSaysClosed) {
                return '有车门没关好' + (doorMemo > 1 ? '（' + doorMemo + ' 扇）' : '');
            }
            return '';
        };
        const whyFirst: string = judge();
        if (whyFirst.length === 0) {
            return true;
        }
        const exitNow: number = this.engine.lastTriggerExit !== 0
            ? this.engine.lastTriggerExit : ProximityConfig.DEFAULT_EXIT;
        // ★★★ 2026-11-24（用户实测 08:46：验证窗 10s 走完取消锁车，而 0x3D 帧 08:46:02 才回「关」）：
        //   **10s → 22s**。0x3D 的推送周期实测 19s（08:45:43 → 08:46:02 中间没有第三帧），
        //   窗口比帧周期还短 ⇒ 窗内物理上不可能看到门/箱状态变化，只能靠云端现拉，
        //   而云端又受 8s 闸与数据滞后。延到 22s 覆盖一个完整帧周期，才有机会拿到真值。
        //   （日志显示现拉会被「最小间隔 8s」挡掉一部分，不会真的打 11 次云。）
        Logger.add('[自动锁车] 车况显示' + whyFirst + ' → 进入 22s 验证窗' +
            '（每 2s 现拉一次；关好即继续锁，信号回到 ' + (exitNow + 2) + 'dBm 以上则取消）');
        for (let i = 1; i <= 11; i++) {
            await sleep(2000);
            // ① 人又回到车边（信号回到离开阈值 +2 以上）⇒ 取消（安卓同口径）
            if (!isNaN(this.engine.lastSmooth) && this.engine.lastSmooth >= (exitNow + 2)) {
                Logger.add('[自动锁车] 验证窗第 ' + i + ' 次：信号回到 ' +
                    Math.round(this.engine.lastSmooth) + 'dBm ≥ ' + (exitNow + 2) +
                    ' → 人可能又回到车边，取消本次锁车');
                this.logSkip('lock', trig, '门/箱未关好，验证期间信号回到安全区，本次不锁车');
                return false;
            }
            // ② 信号丢失 ≥2s ⇒ 不等了，直接锁（安卓「信号丢失 2s 直接锁」）
            const seenAt: number = this.engine.lastSeenAtValue;
            if (seenAt > 0 && Date.now() - seenAt >= 2000) {
                Logger.add('[自动锁车] 验证窗第 ' + i + ' 次：信号已丢失 ' +
                    Math.round((Date.now() - seenAt) / 1000) + 's → 不再等门箱状态，直接锁车');
                return true;
            }
            // ③ 现拉一次车况（force：跳过 8s 闸/224 冷却，保证这一拍是新的）
            try {
                await this.refreshStatus(true, true);
            }
            catch (e) {
                Logger.add('[自动锁车] 验证窗第 ' + i + ' 次现拉车况失败（忽略）：' +
                    (e as Error).message);
            }
            const whyNow: string = judge();
            if (whyNow.length === 0) {
                Logger.add('[自动锁车] 验证窗第 ' + i + ' 次：新鲜车况已确认门/箱关好 → 继续锁车');
                return true;
            }
        }
        Logger.add('[自动锁车] 验证窗 22s 走完，' + judge() + ' → 取消本次锁车' +
            '（不回落云端硬锁；关好后可手动补一次）');
        this.logSkip('lock', trig, judge() + '，22s 验证窗内仍未关好，本次不锁车');
        return false;
    }
    /**
     * 锁车动作结束后的车身复核（异步，不阻塞、不抛错）。
     *
     * ★★★ 2026-11-13（用户：「把真正值得抄过来的三条修改并装机」，对齐安卓 3.21.82）：
     *   ① **多档复核**：不再只等一个 12s 定时器。按 `LOCK_VERIFY_STEPS_MS` 的
     *      3s 首采 / 之后每 2s 共 5 次（11s 一轮，安卓 3.20.45 口径），每档都现拉一次车况；
   *      某档三项全达成即收工，
     *      不再空等后面几档（安卓 3.20.45 是「联动完成后 3s 首采、每 2s 共 5 次」，同理）。
     *   ② **复核覆盖三项**：门锁 + 熄火 + 车窗（只查本次链里真正计划执行的那几步），
     *      任何一项明确未达成都留痕 —— 旧实现只看 `locked`，熄火/关窗没落地完全无声。
     *      熄火项刻意**只认云端新鲜帧**：0x3D 帧没有标定电源位（见 CarStateBle 文件头），
     *      而 0x24E5 回执只代表"车机受理"（安卓 3.20.39 测试车17 实证：回执 result=1、
     *      十分钟后门还开着）—— 回执永远不能当达成。
     *   ③ **0x3D 帧进复核**：帧到达时刻晚于本次下发时，门锁/车窗直接拿帧当证据
     *      （LockState / Frame3dProbe 同口径）。安卓 3.20.70 实证「0x3D 证死全达成即收工」，
     *      这里补上的正是鸿蒙最缺的"秒级确认"：蓝牙连着时 1.5s 那一档就能出结论。
     *
     * 判据从严的部分保留：只认"指令之后"的证据（车端测量时刻 / 帧到达时刻晚于下发），
     * 旧帧与休眠残留一律丢弃；明确 `0/未达成` 才补发；未知一律不动。
     * ⚠ 旧实现的「没有更新的车况 → 按车机回执为准」已删除：那是把"受理"当"执行"，
     *   与安卓 3.20.39 的实证结论相反。现在没有新鲜证据就如实写「无法确认」。
     *
     * 补发范围（★ 2026-11-15 用户「I3 与安卓对齐」后）：门锁 / 车窗 / **熄火** 各最多补一次。
     * 熄火补发带三道护栏（仍 FAR、本次锁后没解锁过、反向动作不在途）；对齐前的版本刻意
     * 不补熄火（不可逆），本次按指令改成与安卓 `only=unmetSteps` 同口径。
     *
     * ★ 2026-11-13 第二次真机实测（23:44:16–23:44:45）暴露的收尾问题：
     *   那一链「锁车 ✓ → 熄火 ✓（BLE code=1）→ 关窗√四窗已关跳过」，复核正确地只查
     *   门锁 + 熄火（第①项修复生效），但四档全程「熄火=未知 / 无指令后云端帧」——
     *   熄火没有 BLE 侧证据（0x3D 无电源位、0x24E5 只代表受理），云端又迟迟不回传，
     *   于是白等 30s 再报"未确认"。而 23:47 那链第 4 档云端 1s 前帧一到就三项全达成。
     *   ⇒ 熄火项走「回执旁证」分级：12s 档仍拿不到云端帧、且熄火这一步确实执行成功时，
     *     按「已受理·未证实」收尾（不置 confirmed、不补发、如实记账）。
     * @param since    链开始时刻（只认晚于它的证据）
     * @param didStall 本次链**真正执行成功**了熄火（不是"计划里含熄火"）
     * @param didWindow 本次链**真正执行成功**了关窗
     */
    private async verifyLockAfterChain(trig: string, since: number, didStall: boolean, didWindow: boolean, didLock: boolean = true): Promise<void> {
        const t0: number = Date.now();
        // ★ 2026-11-14（① 硬作废）：进复核时记下代次；任何一次解锁成功都会把它 ++。
        const gen0: number = this.lockVerifyGen;
        let lockRetried: boolean = false;
        let windowRetried: boolean = false;
        let stallRetried: boolean = false;
        let confirmed: boolean = false;
        let voided: boolean = false;
        /**
         * ★ 2026-11-15（用户：「① 的云端兜底也走 force，只在撞 224 时降级缓存」）：
         * 复核的云端现拉原来走 `refreshStatus()` 默认档（isManual=false, force=false），
         * 于是被 8s 时间闸 / 224 冷却 / 空壳退避 / 失败退避层层挡住 —— 第 1.5s、4s 两档
         * 拿回的多半是同一份缓存（车端时刻早于 `since` ⇒ cloudFresh=false），等于白跑。
         * 这里与②的兜底熄火对齐：**默认 force**（跳过全部闸），撞到 224 才降级吃缓存。
         *
         * ⚠ 这里必须用 `refreshStatus(true, true)` 而不是 `cloud.statusForce()`：
         *   statusForce 只返回车况、**不写 AppState**，而下一行判据读的是
         *   `AppState.carStatus`——用错了会拿到上一次的旧值。
         */
        let cloudForce: boolean = true;
        /** 云端现拉连续失败次数（含 224）：≥2 就整体降级吃缓存，别把风控窗口越拉越长。 */
        let cloudFail: number = 0;
        const voidCheck = (why: string): boolean => {
            if (this.lockVerifyGen === gen0) {
                return false;
            }
            if (!voided) {
                voided = true;
                Logger.add('[锁车复核] 本次下发后已成功解锁（' + why + '）→ 复核整条作废，' +
                    '不再补发上锁/关窗（人已回车，未锁才是正确状态）');
                // ★ 2026-11-14（用户：「台账也不要显示"未执行·已作废"的记录，直接无感跳过」）：
                //   这里**不写台账**。复核本来就是后台兜底，作废是"本来就不该发生的事没发生"，
                //   往台账塞一条"未执行"只会把真正的操作记录淹没；只留运行日志供取证。
            }
            return true;
        };
        try {
            for (let i = 0; i < LOCK_VERIFY_STEPS_MS.length; i++) {
                const due: number = t0 + LOCK_VERIFY_STEPS_MS[i];
                const wait: number = due - Date.now();
                if (wait > 0) {
                    await sleep(wait);
                }
                // ① 每档醒来先比代次：等待期间锁定被人打开 ⇒ 整条复核没有意义了。
                if (voidCheck('档间等待中')) {
                    break;
                }
                // 每档都现拉一次：后台轮询 120s/900s 下缓存往往没有"指令之后"的车端帧
                // ★★★ 2026-11-14 深夜（用户：「0xE7 常驻，替云端现拉做锁车复核」）：
                //   **先走蓝牙现拉**（0xE7，实测 1.0s）。拿到"本次下发之后"的新鲜帧就直接用它判，
                //   跳过 8s 的云端现拉 —— 这就是复核四档真正缺的东西（云端常常只有 2 分半前的旧值，
                //   实测 cloudAgeS=152，等于白等）。现拉失败（开关关/限流/车机不答）才回云端，
                //   行为与改前完全一致，不会因为这条通道出问题而失去复核能力。
                // ★ 2026-11-15（用户：「复核第 1 档强制现拉一次（绕开 5s 节流）」）：
                //   第 1 档（+1.5s）最容易撞上 scan.ccpQueryMinMs（默认 5000ms）→ 被限流挡掉，
                //   于是只能拿链开始前那帧判门锁；实测 17:26:01 那帧 b7=0x55（未锁）⇒ 误补一次上锁。
                //   ⇒ 第 1 档 force=true 必发；第 2 档起恢复限流（多档之间本来就隔着 2.5~18s）。
                const frameFresh: boolean = await this.primeLockFrame('锁车复核第 ' + (i + 1) + ' 档', since, i === 0);
                if (voidCheck('现拉车况期间')) {
                    break;
                }
                if (frameFresh) {
                    Logger.add('[锁车复核] 第 ' + (i + 1) +
                        ' 档：蓝牙现拉成功（0xE7）→ 用新鲜帧判定，跳过云端现拉');
                }
                else {
                    try {
                        // ★ 2026-11-15：账号处于熔断期时**不强破**（force 会 breakLockForOneShot 一次，
                        //   四档都强破会把锁定档位越抬越高）—— 退回缓存档，让熔断照常生效。
                        if (cloudForce && !this.cloud.inLoginBlock()) {
                            // ★ 2026-11-15：force 档 —— 跳过 8s 闸 / 224 冷却 / 空壳退避 / 失败退避，
                            //   保证这一档真的打到云端（否则取回的还是旧缓存，判据恒为「无指令后云端帧」）。
                            await this.refreshStatus(true, true);
                        }
                        else {
                            await this.refreshStatus();
                        }
                        const hint: string = this.cloud.lastStatusHint();
                        if (hint.indexOf('code=224') >= 0 || hint.indexOf('限流') >= 0) {
                            cloudFail++;
                            if (cloudForce) {
                                cloudForce = false;
                                Logger.add('[锁车复核] 第 ' + (i + 1) +
                                    ' 档云端现拉撞 224 → 后续档改为读缓存（不再放大风控窗口）');
                            }
                        }
                    }
                    catch (e) {
                        cloudFail++;
                        if (cloudForce && cloudFail >= 2) {
                            cloudForce = false;
                            Logger.add('[锁车复核] 云端现拉连续失败 ' + cloudFail +
                                ' 次 → 后续档改为读缓存（避免每档白等 8s 且持续打云）');
                        }
                        Logger.add('[锁车复核] 第 ' + (i + 1) + ' 档拉取车况失败（忽略）：' + (e as Error).message);
                    }
                }
                // ① 拉车况要 8s 量级，回来再比一次（解锁完全可能落在这段时间里）。
                if (voidCheck('拉车况期间')) {
                    break;
                }
                const cs: CarStatus = AppState.carStatus;
                const measuredMs: number = cs.dataTime > 0 ? cs.dataTime * 1000 : 0;
                const cloudFresh: boolean = statusValid(cs) && measuredMs >= since;
                // 0x3D 帧没有时间戳，用到达时刻（now − 帧龄）与下发时刻比
                const frameAge: number = Frame3dProbe.validAgeMs();
                const frameAt: number = frameAge >= 0 ? Date.now() - frameAge : 0;
                const frameAfter: boolean = frameAt > 0 && frameAt >= since;
                // ① 门锁：**蓝牙回执 > 新鲜帧 > 云端新鲜帧**（按"证据谁更新"排序，不是固定帧优先）
                // ★★ 2026-11-16（用户：「复核第 1 档认刚拿到的 0x24E5 蓝牙回执」）：
                //   00:00:24 蓝牙上锁已回 0x24E5 code=1，00:00:28 第 1 档却拿一条 6s 前的 0x3D
                //   （b7=0x55 报"未锁"，其实是上锁前的旧帧）判「门锁未达成」→ 补锁撞缺口令 →
                //   整条复核 5 档走完记失败。与动作链同口径：0x24E5 code=1 是车机最高权威回执。
                //   但 0x3D **没有时间戳**（帧龄只能用到达时刻估），车端上报滞后 3~8s 是常态 ——
                //   所以回执之后 ACTION_ACK_FRAME_GRACE_MS 内的"未锁帧"仍算滞后帧，不推翻回执；
                //   超过这段容忍期帧还报未锁，就交回帧说了算（人真回来解锁时也由解锁护栏兜底）。
                const ackLockAt: number = this.lastBleLockAckAt;
                const ackLockFresh: boolean = ackLockAt >= since;
                let lockV: number = -1;
                let lockFrom: string = '';
                if (ackLockFresh) {
                    const frameAfterAck: boolean = frameAfter && frameAt >= ackLockAt;
                    const overGrace: boolean = Date.now() - ackLockAt >= ACTION_ACK_FRAME_GRACE_MS;
                    if (!frameAfterAck || !overGrace) {
                        lockV = 1;
                        lockFrom = frameAfterAck
                            ? '蓝牙回执（帧滞后 ' + Math.floor((frameAt - ackLockAt) / 1000) + 's 内）'
                            : '蓝牙回执';
                    }
                    else {
                        lockV = Frame3dProbe.freshLockFlag(LockState.FRESH_MS);
                        lockFrom = '帧（回执后超容忍期）';
                    }
                }
                else if (frameAfter) {
                    lockV = Frame3dProbe.freshLockFlag(LockState.FRESH_MS);
                    lockFrom = '帧';
                }
                if (lockV < 0 && cloudFresh && (cs.locked === YES || cs.locked === NO)) {
                    lockV = cs.locked;
                    lockFrom = '云端';
                }
                // ② 车窗（本次链真的关过窗时）：**蓝牙关窗回执 > 新鲜帧 > 云端新鲜帧**
                // ★★ 2026-11-16（用户：「车窗也认蓝牙关窗回执」）：00:03:34 云端已受理关窗、
                //   00:03:37 复核却因「帧 9s 前 / 无指令后云端帧」判车窗未达成 → 又补发一次。
                //   判据与门锁同一套，容忍窗同为 ACTION_ACK_FRAME_GRACE_MS。
                let winV: number = -1;
                let winFrom: string = '';
                if (didWindow) {
                    const ackWinAt: number = this.lastBleWindowAckAt;
                    const ackWinFresh: boolean = ackWinAt >= since;
                    if (ackWinFresh) {
                        const frameAfterWin: boolean = frameAfter && frameAt >= ackWinAt;
                        const overGraceWin: boolean = Date.now() - ackWinAt >= ACTION_ACK_FRAME_GRACE_MS;
                        if (!frameAfterWin || !overGraceWin) {
                            winV = 1;
                            winFrom = frameAfterWin
                                ? '蓝牙回执（帧滞后 ' + Math.floor((frameAt - ackWinAt) / 1000) + 's 内）'
                                : '蓝牙回执';
                        }
                        else {
                            winV = Frame3dProbe.freshWindowFlag(LockState.FRESH_MS);
                            winFrom = '帧（回执后超容忍期）';
                        }
                    }
                    else if (frameAfter) {
                        winV = Frame3dProbe.freshWindowFlag(LockState.FRESH_MS);
                        winFrom = '帧';
                    }
                    if (winV < 0 && cloudFresh && (cs.windowClosed === 0 || cs.windowClosed === 1)) {
                        winV = cs.windowClosed;
                        winFrom = '云端';
                    }
                }
                // ③ 熄火（本次计划含熄火时）：只认云端新鲜帧，回执不算
                //   ★ 2026-11-13：改读 CarPower.readyLight()（readyLight / powerGear / 空调 / 整车状态
                //   的统一取数口），口径与安卓 `readyLight` 一致：1=READY / 0=熄火 / -1=判不出。
                //   先卡 cloudFresh —— 粘滞缓存里的旧值不能充当"指令之后"的证据。
                let engV: number = -1;
                let engFrom: string = '';
                if (didStall) {
                    const ackStallAt: number = this.lastBleStallAckAt;
                    const ackStallFresh: boolean = ackStallAt >= since;
                    const frameAfterStall: boolean = frameAfter && frameAt >= ackStallAt;
                    const overGraceStall: boolean = ackStallFresh &&
                        Date.now() - ackStallAt >= ACTION_ACK_FRAME_GRACE_MS;
                    if (ackStallFresh && (!frameAfterStall || !overGraceStall)) {
                        // ★★ 2026-11-16（用户「熄火也放一档回执」）：0x24E5 code=1 先当一档证据，
                        //   但只在容忍窗内；熄火后 0x3D 常常整段不再推（13:52 实证），
                        //   于是「回执之后一条帧都没有」是最常见的正常态，这里必须认回执。
                        engV = 1;
                        engFrom = frameAfterStall
                            ? '蓝牙回执（帧滞后 ' + Math.floor((frameAt - ackStallAt) / 1000) + 's 内）'
                            : '蓝牙回执';
                    }
                    else if (frameAfterStall && overGraceStall) {
                        // 回执之后又来更新帧且已过容忍期 ⇒ 帧说了算（真没熄火就补发）
                        const ready: number = CarPower.readyLight();
                        if (ready === 1) {
                            engV = 0;
                        }
                        else if (ready === 0) {
                            engV = 1;
                        }
                        engFrom = '帧（回执后超容忍期）';
                    }
                    else if (cloudFresh) {
                        const ready: number = CarPower.readyLight();
                        if (ready === 1) {
                            engV = 0;
                        }
                        else if (ready === 0) {
                            engV = 1;
                        }
                        engFrom = '云端';
                    }
                }
                const word = (v: number): string => {
                    return v === 1 ? '已达成' : (v === 0 ? '未达成' : '未知');
                };
                const parts: string[] = [didLock
                        ? ('门锁=' + word(lockV) + (lockFrom.length > 0 ? '[' + lockFrom + ']' : ''))
                        : '门锁=未要求（本次未发上锁）'];
                if (didStall) {
                    parts.push('熄火=' + word(engV) + (engFrom.length > 0 ? '[' + engFrom + ']' : ''));
                }
                if (didWindow) {
                    parts.push('车窗=' + word(winV) + (winFrom.length > 0 ? '[' + winFrom + ']' : ''));
                }
                const srcTxt: string = (frameAfter
                    ? '帧 ' + Math.floor((Date.now() - frameAt) / 1000) + 's 前'
                    : '无指令后帧') +
                    (cloudFresh ? ' / 车端帧 ' + Math.floor((Date.now() - measuredMs) / 1000) + 's 前' : ' / 无指令后云端帧');
                Logger.add('[锁车复核] 第 ' + (i + 1) + ' 档（+' + (LOCK_VERIFY_STEPS_MS[i] / 1000) + 's）' +
                    parts.join(' · ') + '（' + srcTxt + '）');
                // ★ 3.06.12：本次根本没发上锁（临停未勾锁车 / 一枚都没勾）⇒ 复核不查门锁、
                //   更不补发 —— 补发上锁同样是"发了指令"，会违背"不勾就不执行"。
                const allKnown: boolean = (!didLock || lockV >= 0) &&
                    (!didStall || engV >= 0) && (!didWindow || winV >= 0);
                const allOk: boolean = (!didLock || lockV === 1) &&
                    (!didStall || engV === 1) && (!didWindow || winV === 1);
                if (allKnown && allOk) {
                    Logger.add('[锁车复核] ✓ 三项确认（' + (didLock ? '门锁' : '') + (didStall ? '/熄火' : '') +
                        (didWindow ? '/车窗' : '') + '）全部达成 → 收工，不补发');
                    confirmed = true;
                    break;
                }
                // ★★★ 2026-11-15（用户「I3 与安卓对齐」）：**取消"首档收工"与"熄火未知就收尾"**。
                //   安卓的复核判据是「用户勾选的每一步都达成」—— 熄火没证实就继续采，
                //   5 次采完仍没证实才按未确认收尾（它不拿"回执已受理"当结论）。
                //   本端原来给熄火开了两个早退口（门锁首档达成即收工 / 12s 后按「已受理·未证实」收尾），
                //   结果是熄火失败也永远看不到结论 —— 与本次对齐冲突，一并删除。
                if (didLock && lockV === 0 && !lockRetried) {
                    // ★★★ 2026-11-13 真机实测（23:20:54）：复核第 4 档判"门锁未达成"→ 补发上锁，
                    //   而同一秒自动解锁（0x05 回 code=1）也在执行 —— 人正走近回车，
                    //   复核看到的"未锁"其实是**解锁后的正确状态**，补发等于把刚开的人锁在外面。
                    //   ⇒ 链开始之后若已成功解锁（lastUnlockOkAt > since），或反向动作在途，
                    //     一律不补发，只留痕。
                    // ★ 2026-11-14：再加两道 —— ② 引擎已不在 FAR（人已走回 NEAR/NEAR_PENDING，
                    //   这就是"回去拿东西"的场景）；① 解锁代次在补发瞬间被判据之外的时间窗里变了。
                    if (voidCheck('补锁判据评估前')) {
                        break;
                    }
                    else if (this.lastUnlockOkAt > since) {
                        lockRetried = true;
                        Logger.add('[锁车复核] 本次下发后已成功解锁（' +
                            Math.floor((Date.now() - this.lastUnlockOkAt) / 1000) +
                            's 前）→ 不补发上锁（人已回车，未锁才是正确状态）');
                    }
                    else if (this.activeDir.length > 0 && this.activeDir !== 'lock') {
                        lockRetried = true;
                        Logger.add('[锁车复核] 反向动作「' + this.activeDir +
                            '」在途 → 不补发上锁（避免与自动解锁对撞）');
                    }
                    else if (this.engine.currentState !== ProxState.FAR) {
                        // ② 人已经走回来（引擎离开 FAR）⇒ 现在"未锁"是正常的，别把门再锁上。
                        // ★ 2026-11-14（用户）：这种作废同样**不写台账**，只留运行日志（无感跳过）。
                        lockRetried = true;
                        Logger.add('[锁车复核] 引擎状态已是「' + this.engine.currentState +
                            '」（人已回到车边）→ 不补发上锁（未锁是正确状态，台账不记录）');
                    }
                    else {
                        lockRetried = true;
                        Logger.add('[锁车复核] ⚠ 门锁明确未达成 → 补发上锁一次');
                        // ① 最后一道：判据全过了，发帧前再比一次代次（蓝牙队列排队期间人可能刚好回来）。
                        if (voidCheck('补锁发帧前')) {
                            continue;
                        }
                        await this.runAction('lock', trig + '·复核补锁', undefined, true);
                        continue;
                    }
                }
                if (winV === 0 && !windowRetried) {
                    windowRetried = true;
                    Logger.add('[锁车复核] ⚠ 车窗明确未关 → 补发关窗一次');
                    await this.runAction('window', trig + '·复核补关窗', undefined, true);
                    continue;
                }
                if (engV === 0 && !stallRetried) {
                    // ★★★ 2026-11-15（用户「I3 与安卓对齐」）：熄火明确未达成 → **补发一次**。
                    //   安卓 3.20.39 的补发范围是「只发勾过且失败的动作」（`only = unmetSteps`），
                    //   熄火也在其中；旧版本端刻意不补（不可逆动作），与本次对齐要求冲突。
                    //   护栏照旧：只在引擎仍 FAR、本次锁后没解锁过、反向动作不在途时补。
                    if (voidCheck('补熄火判据评估前')) {
                        break;
                    }
                    else if (this.lastUnlockOkAt > since) {
                        stallRetried = true;
                        Logger.add('[锁车复核] 熄火未达成，但本次下发后已成功解锁（人已回车）→ 不补熄火');
                    }
                    else if (this.activeDir.length > 0 && this.activeDir !== 'lock') {
                        stallRetried = true;
                        Logger.add('[锁车复核] 反向动作「' + this.activeDir + '」在途 → 不补熄火');
                    }
                    else if (this.engine.currentState !== ProxState.FAR) {
                        stallRetried = true;
                        Logger.add('[锁车复核] 引擎已是「' + this.engine.currentState +
                            '」（人已回车边）→ 不补熄火');
                    }
                    else {
                        stallRetried = true;
                        Logger.add('[锁车复核] ⚠ 熄火明确未达成（车端仍 READY）→ 补发熄火一次' +
                            '（对齐安卓：只补失败的那一步）');
                        if (voidCheck('补熄火发帧前')) {
                            continue;
                        }
                        await this.runAction('stall', trig + '·复核补熄火', undefined, true);
                        continue;
                    }
                }
                if (!allKnown) {
                    Logger.add('[锁车复核] 本档证据不全（有项未知）→ 继续加档');
                }
            }
            if (!confirmed) {
                Logger.add('[锁车复核] ⚠ ' + LOCK_VERIFY_STEPS_MS.length + ' 档走完仍未确认全部达成' +
                    '（→ 不把车机回执当成功，按未知处理）');
            }
        }
        catch (e) {
            Logger.add('[锁车复核] 异常（忽略）：' + (e as Error).message);
        }
    }
    /**
     * 三件套里的单步执行（熄火 / 关车窗）。
     *
     * 为什么不复用 runAction：runAction 会为每条指令抓基线 + 异步跑一整轮回执核对
     * （最多 4 轮 × 1.5s 打 realtime 端点）。跟着锁车连发两条，等于把云端请求量翻三倍，
     * 224 限流就是这么被打出来的。这里只做「下发 + 记台账 + 播报通道」，回执交给
     * 用户下一次自己看车况——反正锁车这一步已经有回执了。
     */
    private async runChainStep(a: CarAction, trig: string): Promise<boolean> {
        const label: string = commandLabel(a);
        const t0: number = Date.now();
        let ok = false;
        let detail = '';
        let via = '';
        try {
            // manual=false：自动路径 → 云端串行队列会套「同动作 3s 守卫 + 224 冷却 60s」
            let r = await ControlChannel.run(a, this.bleBudgetFor(trig), false);
            // ★★★ 2026-10-27（用户：「合并后显示失败，或者不锁车」→ 台账实证关窗总是这一条失败）：
            //   真机 3 轮同形：关车窗「拿不到车况串号（requestSerial），无法云控」。
            //   这不是车机离线，而是**云端会话串号刚过期/尚未刷新**的瞬时态 ——
            //   紧接着单独点关窗往往就成功了。链里只有一次机会太脆，这里补试一次（1.2s 后）。
            //   只对「串号/离线」这类**瞬时不可用**补试：224 限流、参数非法、车辆未就绪等
            //   重试无益，反而放大云端请求量，一律不补。
            if (!r.ok && r.detail.indexOf('requestSerial') >= 0) {
                Logger.add('[锁车动作] ' + label + ' 首次下发拿不到车况串号（云端会话瞬时不可用）→ ' +
                    '1.2s 后补试一次');
                await sleep(1200);
                r = await ControlChannel.run(a, this.bleBudgetFor(trig), false);
            }
            ok = r.ok;
            detail = r.detail;
            via = r.id === 'ble' ? '蓝牙' : '云端';
            // ★ 2026-11-19（C 改）：分原因措辞（车机未执行 / 无回执 / 蓝牙不通）。
            if (r.switched) {
                via = via + ControlChannel.switchTag(r.switchKind);
            }
        }
        catch (e) {
            detail = (e as Error).message;
        }
        Logger.add('[锁车动作] ' + label + (ok ? ' ✓ ' : ' ✗ ') +
            (via.length > 0 ? via + ' · ' : '') + detail);
        // ★★ 2026-11-19（P0-1）：链内步骤（熄火/关窗）一旦被受理/确认，同样挂本地权威粘滞 ——
        //   锁车链走完那 1~2 分钟，云端常还在写「已启动/车窗开」，界面会自相矛盾。
        //   （熄火若后续核实判「仍 READY」，`verifyStall` 会 clearLocalEngineOff 撤销它。）
        if (ok) {
            if (a === 'stall') {
                this.cloud.markLocalEngineOff('锁车链·熄火（' + (via.length > 0 ? via : '已受理') + '）');
            }
            else if (a === 'window') {
                this.cloud.markLocalWindowClosed('锁车链·关窗（' + (via.length > 0 ? via : '已受理') + '）');
            }
        }
        // ★ 2026-10-27：链缓冲非 null → 落进缓冲，由 flushChainLog 合成一条；
        //   null（理论不可达，runChainStep 只被三件套调用）→ 按原样直接落库。
        const stepEntry: CmdLogEntry = {
            ts: t0,
            action: a,
            label: label,
            trigger: trig + '·锁车动作',
            channel: via.length > 0 ? via : '无通道',
            ok: ok,
            detail: tidyLogText(detail),
            costMs: Date.now() - t0,
        };
        if (this.chainLogBuf !== null) {
            this.chainLogBuf.push(stepEntry);
        }
        else {
            CmdLogStore.add(stepEntry);
        }
        /* ★ 1.85（用户：「执行走近自动解锁时提示音播放解锁音效，执行离开自动锁车时
           提示音播放锁车音效，失败时播放原有提示音」）：
           · 走近自动解锁成功 → snd_unlock.mp3（runAction 成功分支已有，无需改）；
           · 离开自动锁车 → 锁车音效 snd_lock.mp3（锁车步 runAction 播放），
             链内附加步骤（熄火/关车窗）成功时不再各播一声合成蜂鸣 ——
             整条链的成功听感 = 一声锁车音效，不被后续蜂鸣冲掉；
           · 附加步骤失败 → 播原有失败提示音（err 两声低音），与锁/解锁失败口径一致。 */
        if (Preferences.soundEnabled() && !ok) {
            await SoundPlayer.err();
        }
        this.pushState();
        this.refreshNotification();
        return ok;
    }
    /**
     * ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，开关放在音量调节卡片中，
     *   音效开关不要影响振动开关」）：
     *
     *   只有**这两条自动触发**给触觉回执：`自动·走近` → 两短振，`自动·离开`（含链上
     *   `·复核补锁`）→ 一长振。手动按钮、微动补解锁、拉门自动上电、后台补核都不振 ——
     *   手按在屏幕上本来就有点按反馈，再多一震只会让人以为出了两件事。
     *
     *   ⚠ 判据挂在 trigger 上而不是"有没有声音"：本方法**不看 soundOn**，
     *     振动开关自己一把钥匙（Preferences.vibrateEnabled），两者互不连带。
     *
     *   调用点放在"指令确实被受理"的三处（蓝牙 0x24E5 确认 / 云端已受理 / 无回执成功），
     *   与提示音同位置 —— 那条链已经分叉成三个 return，各自都要振，
     *   但每条指令只会命中其中一处，不会重复振。
     */
    private hapticForAuto(action: CarAction, trigger: string, ok: boolean): void {
        if (!ok) {
            return;
        }
        const isUnlock: boolean = action === 'unlock';
        const isLock: boolean = action === 'lock';
        if (!isUnlock && !isLock) {
            return;
        }
        if (isUnlock) {
            // '自动·走近' 精确匹配：微动('自动·微动')、拉门('自动·拉门') 都不算
            if (trigger !== '自动·走近') {
                return;
            }
        }
        else if (trigger.indexOf('自动·离开') !== 0) {
            return;
        }
        Haptics.autoAction(isUnlock);
    }
    private async runAction(action: CarAction, trigger: string, onDone?: (o: ControlOutcome) => void, 
    // ★ 2026-10-27：force=true 表示「这是失败的**补试**」，跳过下面的同指令 10s 防重。
    //   只有 runLeaveLockChain 的锁车补试用它 —— 那次调用本身就是对上一次失败的重试，
    //   若仍被「10s 内已执行同一指令」拦掉，补试等于没做。
    force?: boolean, 
    // ★ 2026-10-31（用户：「操作日志中每次因为蓝牙信号触发执行的阈值显示在最后」）：
    // 自动触发时传入**判定达成时刻**的信号 EMA（>0 才写台账），落到每条台账的
    // rssi 字段，H5 详情行尾部显示「信号-83dBm」。手动路径不传（默认 0 = 不显示）。
    trigRssi?: number, 
    // ★ 2026-11-07（拉门自动上电，安卓 3.20.35「双向锁死」）：
    // 'ble' = 只走蓝牙、失败不转云端；'cloud' = 只走云端、一个蓝牙帧都不试；
    // 不传 = 保持「蓝牙优先、失败转云端」—— 首页按钮 / 锁屏卡 / 通知全走这条。
    chanLock?: string): Promise<boolean> {
        const rssiVal: number = trigRssi != null ? trigRssi : 0;
        // ★★★ 2026-11-08 洗车/小憩模式：**所有**自动链的统一兜底闸。
        //
        //   判据沿用本文件既有口径（同 isSuperseded / ControlChannel 的 manual 判定）：
        //   trigger 以「自动」开头 = 自动链。当前会走到这里的自动触发有：
        //     自动·走近 / 自动·离开 / 自动·离开·复核补锁 / 自动·拉门。
        //   autoAction 已在更上游拦过一次，这里是**第二道**（也是唯一覆盖拉门/复核补锁的
        //   那一层）—— 新增自动入口时不用再各自写一遍判断，只要 trigger 带「自动」前缀即可。
        //
        //   位置必须在 10s 同指令防重（会写 lastRunAt / lastRunAction）之前 ——
        //   洗车期间被拦的调用不该污染防重计时，否则洗完车刚关掉模式，
        //   第一次离开会被"刚刚已执行过"挡掉。
        if (Preferences.carWashEnabled() && trigger.indexOf('自动') === 0) {
            Logger.add('[洗车/小憩] 已开启 → ' + commandLabel(action) + '（' + trigger +
                '）不下发（所有自动指令静音，手动按钮不受影响）');
            // ★ 2026-11-15（用户：「所有动作都显示日志，跳过/失败/未执行/成功都要有」）：
            //   这道闸以前只打运行日志，台账里什么都不留 —— 链内步骤（复核补锁/兜底熄火）
            //   走到这里时，用户事后翻操作日志只能看到"什么都没有发生"。
            this.logSkip(action, trigger, '洗车/小憩模式已开启，自动指令不下发');
            if (onDone) {
                onDone({ ok: false, via: '', detail: '洗车/小憩模式已开启，自动指令不下发' });
            }
            return false;
        }
        // ★ 2026-10-27：三件套链执行期间台账先进链缓冲（见 chainLogBuf 注释）。
        //   入口捕获**引用**：锁车的回执异步晚到时，只改缓冲里那个（可能已脱离
        //   store 的）对象，绝不会覆写 flushChainLog 已合并进台账的那条记录。
        const chainBuf = this.chainLogBuf;
        // ★ v15 D：同 action 防重——靠近判定重复回调会双发（14:33:06/08 实录）
        //   ★ 2026-10-27：force（失败补试）不走这条门 —— 补试就是明知刚发过才发的。
        //   ★ 2026-10-26（A）随 carkey 移植：手动/自动分档。旧实现两者共用写死的 10s ⇒
        //     点一下解锁、10 秒内再点毫无反应（而前端只显示"已下发"，看着像蓝牙坏了）。
        //     现在：自动固定 10s（抖动防护）；手动读 scan.manualDedupMs（默认 2s，0=不限制）。
        const dedupMs: number = trigger === '手动' ? AdvParams.manualDedupMs() : 10 * 1000;
        const dedupGap: number = Date.now() - this.lastRunAt;
        if (!force && dedupMs > 0 && this.lastRunAction === action && dedupGap < dedupMs) {
            const leftS: number = Math.max(1, Math.ceil((dedupMs - dedupGap) / 1000));
            Logger.add('[防重] ' + commandLabel(action) + ' ' + (dedupMs / 1000) +
                's 内已执行（还剩 ' + leftS + 's），本次跳过');
            // ★ 这里必须报 ok:false —— 本次**没有下发**。旧实现报 ok:true + detail，
            //   前端 ok 分支只显示 note/「已下发」，于是"没发"被显示成"已下发"。
            // ★ 2026-11-15：同时落一条台账（未执行），否则"点了没反应"在操作日志里查不到原因。
            this.logSkip(action, trigger, '刚刚已执行过' + commandLabel(action) + '，' +
                leftS + ' 秒后可再操作');
            if (onDone) {
                onDone({ ok: false, via: '',
                    detail: '刚刚已执行过' + commandLabel(action) + '，' + leftS + ' 秒后可再操作' });
            }
            return false;
        }
        this.lastRunAction = action;
        this.lastRunAt = Date.now();
        this.receiptThrottled = false; // 新指令 → 回执重新允许绕过节流
        const t0 = Date.now();
        const isLock = action === 'lock';
        // ★ 2026-10-28：台账/通知用「自动锁车 / 自动解锁 / 上锁 / 解锁」的触发口径
        const label = logLabelFor(action, trigger);
        // ★ v11：BLE 等待预算按触发场景三态化（手动/靠近=6s、自动锁车=4s/0.5s）
        const bleBudget: number = this.bleBudgetFor(trigger);
        Forensics.action(action, trigger, bleBudget);
        // ★ 通道交给 ControlChannel 仲裁：支持 auto/锁定蓝牙/锁定云端三种偏好，
        //   且蓝牙失败会自动补一次云端（车机休眠是常态，不该让遥控钥匙"打不动"）。
        //   旧逻辑是硬二选一，且蓝牙失败直接判失败 —— 见 ControlChannel 头部注释。
        // ★ 2026-10-26（用户：「解除走近解锁只走蓝牙的限制」）：
        //   这里原本有一段**强制改路由**的补丁——只要触发源是「自动·走近」，就把
        //   route 改写成 { id:'ble', fallbackId:null }，并在未绑定车机时直接跳过本次解锁。
        //   当时的理由是「云端解锁仅限手动点击」，实际后果是：
        //     · 车机休眠 / GATT 没连上时，人已经走到车边，解锁要么干等重连（6s 预算用尽），
        //       要么直接判失败 —— 用户看到的就是"站着罚站、门不开"；
        //     · 未绑定车机（新机首次配对前）走近解锁永远不执行，日志里只有一句 skip。
        //   现在与手动解锁走**同一套仲裁**：蓝牙就绪且已连接 → 蓝牙直控；蓝牙未连接但有云端
        //   → 走云端（比等重连快）；蓝牙下发失败在 auto 偏好下还会自动补一次云端。
        //   走近的**判定依据**没变（GATT 连接 RSSI 优先、45s 内广播帧兜底），只是执行通道不再被焊死。
        //   想恢复"只走蓝牙"的旧行为：控车通道偏好选「锁定蓝牙」即可（全局生效、且不回落），
        //   比在每个调用点各写一份特例更清楚。
        let route = ControlChannel.decide();
        // ★ 3.06.43（对齐安卓 3.24.80「老钥匙车机不认 0x02 上电帧，原生会把判定与上电
        //   强制归到云端」）：老钥匙车机的 0x02 启动帧发了也白发 —— 安卓实测车机不认。
        //   所以「启动」在本车是老钥匙时一律强制云端，别浪费一次蓝牙往返再等超时。
        //   （判定链的「拉门上电」在安卓那边也随之归云端；本端拉门上电没走 0x02，不受影响。）
        if (action === 'start' && route.id === 'ble') {
            const kf = Preferences.resolveKeyFamily();
            if (kf.family === 'legacy') {
                Logger.add('[动作链] 启动：本车为老钥匙（车机不收 0x02 上电帧）→ 强制改走云端');
                route = ControlChannel.decide('cloud');
            }
        }
        // ★★★ 2026-11-15（用户「I1 与安卓对齐」）：**弱信号不必浪费一次蓝牙**。
        //   安卓 `autoAction` 的判据：锁车方向 && 广播 RSSI ≤ `BLE_USABLE_MIN=-85`
        //   && 云端账号可用 ⇒ 跳过蓝牙直接走云端（人已在远处，重连不可能成功，
        //   等 4s 预算是白等，还会挤掉云端那一发）。
        //   ⚠ 只在**锁车方向 + 自动触发 + 调用方没锁定通道**时生效；
        //     解锁方向不动（人就在车边，蓝牙是最快的那一跳）。
        if (isLock && chanLock === undefined && trigger.indexOf('自动') === 0 &&
            this.cloud.accountReady() && route.id === 'ble' &&
            !isNaN(this.engine.lastSmooth) && this.engine.lastSmooth <= -85) {
            Logger.add('[自动锁车] 信号 ' + Math.round(this.engine.lastSmooth) +
                'dBm ≤ -85 且云端可用 → 跳过蓝牙，直接走云端（对齐安卓）');
            route = ControlChannel.decide('cloud');
        }
        const useAny = route.id !== 'none';
        const autoTrig: boolean = trigger.indexOf('自动') === 0;
        // ★★★ 2026-11-15（用户「D5 完全移植安卓」）：**云端路径的两道闸**（安卓 6632-6655）：
        //   ① 云冷却 15s（`AUTO_ACTION_COOLDOWN_MS`）—— 云端下发要唤醒车机、还吃配额，
        //      两次连发没有意义；蓝牙是实时判定，不走这道闸（同安卓注释）。
        //   ② 「状态未变」——上次已上报 near/far 且本次同向 ⇒ 跳过，避免重复控车。
        //      这两个状态都由**动作链转向**清掉（见方向切换块），所以"走远→锁→走近→解"
        //      不会被旧状态挡住。
        //   ⚠ 只对主动作 lock/unlock 生效：锁车链里的熄火/关窗各有自己的节奏
        //     （`linkage.stepGapMs`），套 15s 冷教会把整条链拆散。
        if (autoTrig && route.id === 'cloud' && (action === 'lock' || action === 'unlock')) {
            const key: string = isLock ? 'far' : 'near';
            const nowMs: number = Date.now();
            if (this.lastCloudActionAt > 0 &&
                nowMs - this.lastCloudActionAt < AUTO_CLOUD_COOLDOWN_MS) {
                const coolS: number = Math.floor((nowMs - this.lastCloudActionAt) / 1000);
                Logger.add('[云端] ' + label + ' → 云端动作冷却中（' + coolS + 's/' +
                    (AUTO_CLOUD_COOLDOWN_MS / 1000) + 's），本次不下发');
                this.logSkip(action, trigger, '云端动作冷却中（' + coolS + 's/' +
                    (AUTO_CLOUD_COOLDOWN_MS / 1000) + 's），本次未执行');
                return false;
            }
            const rep: string = Preferences.lastReportedState();
            if (rep.length > 0 && rep === key) {
                Logger.add('[云端] ' + label + ' → 云端状态未变（' + key +
                    ' 已上报过），跳过以免重复控车');
                this.logSkip(action, trigger, '云端状态未变（' +
                    (isLock ? '已锁车' : '已解锁') + '过），本次未执行');
                return false;
            }
            this.lastCloudActionAt = nowMs;
            Preferences.setLastCloudActionAt(nowMs);
        }
        // ★ 基线必须在**下发前**抓：回执要靠"下发前是什么样"来判断命令是否生效。
        const needReceipt = Preferences.receiptEnabled();
        let baseline: CarStatus | null = null;
        // ★ 2026-11-08（用户：「微动解锁下发前不要等云端车况」）：
        //   这条基线**只有云端回执分支用得上**（见下方 CmdReceipt.confirm）。而微动走蓝牙时，
        //   车机 0x24E5 code=1 就是最高权威确认，直接进 bleConfirmed 分支 return，
        //   baseline 一个字节都没被读过 —— 等于每次微动都白等一次云端车况。
        //   实证（cmd_log.json）：14:38:45 那次 7309ms 里有 6.6s 花在"车休眠 → 唤醒 → 重取"，
        //   16:01:29 那次 3022ms 撞上「已有车况请求在途 → 复用」，22:29:19 那次恰好命中云端
        //   节流、零等待 ⇒ 507ms。三次微动识别本身（成对帧间隔 48~54ms）完全一致，
        //   **差别全在这道等待上**。手已经贴在门把手上了，几百毫秒就是"门开了"和"再按一次"。
        //   ⇒ 微动 + 蓝牙路由：**不 await**，改成后台先拉（baselineTask），
        //     只有真走到云端回执分支（BLE 没拿到 0x24E5）才去等它。
        //   ⚠ 走**云端**路由时仍然照旧阻塞等待：那次等待本身带着"唤醒车机"，
        //     砍掉它会让云端指令直接打空（车休眠时连指令都送不到）。这也是为什么按路由分，
        //     而不是按动作一刀切。
        // ★ 2026-11-11（用户：「仅修复第一条」→ 只做「解锁不等云端基线」）：
        //   上面 11-08 的这条优化当时只开了「微动」，条件写窄了。11-11 实测同一辆车：
        //     19:59:39 592ms / 20:02:21 496ms（车况新鲜、链路在线）
        //     19:54:02 5499ms / 08:02:43 6075ms（车机休眠，车况滞后 4 分钟）
        //   慢的那几次时间线完全一致：判近 → 云端取车况 → 车端滞后 4 分钟 →
        //   「已发唤醒指令，2.5s 后重取」→ 车况 OK 才发解锁帧。而这 5 秒里
        //   0x3D 推送是通的、BLE 早连上了 —— 等待纯粹白等。
        //   ⇒ 把「微动」放开为「蓝牙路由」：自动·走近、手动解锁与微动同待遇。
        //   安全性没有变化：走到 bleConfirmed 分支（detail 含 0x24E5）就 return，
        //   baseline 不会被读；只有蓝牙没拿到 0x24E5（含降级云端）时，
        //   才在下发「已下发」回执之后去 await baselineTask —— 那时 UI 早已解锁转圈。
        //   ⚠ 云端路由仍然阻塞等待：那次等待带着「唤醒车机」，砍掉会让指令打空。
        const bleDirect: boolean = route.id === 'ble';
        let baselineTask: Promise<CarStatus | null> | null = null;
        // ★ v58a 协作式取消·检查点①：等待期间出现新方向 → 本链让位，
        //   连基线都不抓（不为已放弃的链打云端请求）。
        if (this.isSuperseded(action, trigger)) {
            Logger.add('[动作链] ' + label + ' → 已被新方向（' + this.activeDir + '）取代，本链让位中止');
            // ★ 2026-11-15：让位也要留痕（未执行）—— 否则"人走回来了所以没锁"在操作日志里查不到。
            this.logSkip(action, trigger, '已被反向动作「' + this.activeDir + '」取代，本次未执行');
            return false;
        }
        if (needReceipt && useAny) {
            if (bleDirect) {
                // 后台拉，不占下发前的时间。grabBaseline 内部自己 try/catch，不会产生未捕获拒绝。
                baselineTask = this.grabBaseline();
                Logger.add('[回执] 蓝牙直控 → 不等云端基线（0x24E5 即最高权威确认），' +
                    '基线改为后台抓取，仅供万不得已的云端回执兜底（' + trigger + '）');
            }
            else {
                baseline = await this.grabBaseline();
                // ★ v58a：基线等待（网络往返）期间也可能被转向，再查一次
                if (this.isSuperseded(action, trigger)) {
                    Logger.add('[动作链] ' + label + ' 抓基线期间被新方向（' + this.activeDir +
                        '）取代 → 本链中止');
                    this.logSkip(action, trigger, '抓车况期间被反向动作「' + this.activeDir + '」取代，本次未执行');
                    return false;
                }
            }
        }
        this.beginAction();
        let ok = false;
        let detail = '';
        let via = '';
        /** ★ 2026-11-10：开空调实际下发的温度（-1 = 未带），台账最后一段「温度25℃」用它。 */
        let acTempC = -1;
        try {
            if (!useAny) {
                detail = route.why;
                via = '无通道';
            }
            else {
                // ★ 2026-10-27（用户：「删除熄火兜底」→「删除联动补漏」）：
                //   锁车动作已彻底瘦身为「只发一条 lock」—— 锁后 3 分钟兜底熄火、锁后
                //   异步补关窗/熄火（chainFollowUp）、云端 stall→window→lock 锁前链，三者
                //   全部删除。手动与自动锁车的行为因此完全一致，不再有隐藏的附加指令。
                // ★ 2026-10-26：把「手动 / 自动」一并透传给通道层 —— 云端下发走串行队列，
                //   队列对**自动**路径套「同动作 3s 守卫 + 撞 224 冷却 60s」，手动点按不受限。
                //   判据沿用既有口径：trigger 以「自动」开头即自动（自动·走近 / 自动·离开 / …）。
                // ★ 2026-11-10（用户：「只换说法：云端已受理·空调已开·温度25℃」）：
                //   温度必须在**下发前**抓 —— sign()/executeOnce 消费后会把待发参数清空。
                //   放在通道层执行之前取，云端直发、蓝牙回落两条路都覆盖得到。
                acTempC = action === 'acOn' ? BydAccount.pendingAcTempC() : -1;
                const r = await ControlChannel.run(action, bleBudget, trigger.indexOf('自动') !== 0, chanLock != null ? chanLock : '', trigger === '自动·离开' && action === 'lock');
                ok = r.ok;
                detail = r.detail;
                // ★ 3.06.90（用户：「台账注明云端(蓝牙未连)」）：自动·离开最终落云端且当时链路
                //   不可用 ⇒ 详情行前置这句，一眼能看出不是链路写失败，而是压根没连上。
                if (r.id === 'cloud' && trigger === '自动·离开' && action === 'lock'
                    && !GattProbe.getInstance().isLinkUsable()) {
                    detail = '（蓝牙未连）' + detail;
                }
                // 台账里写"实际走的通道 + 为什么"，事后能复盘
                via = r.id === 'ble' ? '蓝牙' : '云端';
                if (r.switched) {
                    // ★ 2026-11-19（C 改）：分原因措辞，只有链路不可用才叫"蓝牙不通降级"。
                    via = via + ControlChannel.switchTag(r.switchKind);
                    detail = route.why + '；' + r.narrative;
                }
                Logger.add('[通道] ' + route.label + ' · ' + route.why + ' → 实际 ' + via +
                    (r.switched ? '（发生切换）' : ''));
                Forensics.channel(route.id, r.id === 'ble' ? 'ble' : 'cloud', r.switched, r.ok);
                // ★ v58a 协作式取消·检查点②：指令已发出（无法撤回），但本链全部后续
                //   （回执/台账/通知/告警）交给新方向的链接管，这里静默收场——
                //   对齐安卓协程 cancel 语义（取消即无台账）；安全性由新方向的链兜住：
                //   如旧锁车失败而人已回来，新解锁链本就会执行。
                //   finally 会保证 endAction 配对，不泄漏 actionBusy。
                if (this.isSuperseded(action, trigger)) {
                    Logger.add('[动作链] ' + label + ' 指令已发出，但已被新方向（' + this.activeDir +
                        '）取代 → 本链后续（回执/播报）交给新链，静默收场');
                    // ★ 2026-11-15（用户「所有动作都要留痕」）：这条**指令真的发出去了**，
                    //   不能因为"后续交给新链"就在台账里消失 —— 记一条「已下发·未核对」（黄标），
                    //   既不谎报成功，也不让人以为根本没执行过。
                    const handEntry: CmdLogEntry = {
                        ts: t0,
                        action: action,
                        label: label,
                        trigger: trigger,
                        channel: via,
                        ok: true,
                        detail: '指令已发出，但被反向动作「' + this.activeDir + '」接管，未做车身核对',
                        costMs: Date.now() - t0,
                        uncertain: true,
                        rssi: rssiVal,
                        thr: this.thrTag(trigger, action === 'unlock'),
                    };
                    if (chainBuf !== null) {
                        chainBuf.push(handEntry);
                    }
                    else {
                        CmdLogStore.add(handEntry);
                    }
                    return ok;
                }
                // ★ v21 修复 3：解锁成功（蓝牙/云端皆可）→ 记录时刻（解锁冷却依据）。
                if (ok && action === 'unlock') {
                    this.lastUnlockOkAt = Date.now();
                    // ★ 2026-11-15：解锁成功 = 人已回车 ⇒ 作废在途的「熄火核实/补发熄火」，
                    //   不要在用户已经回到车边（可能正要开走）时还替他补熄火。
                    this.cancelStallVerify();
                    // ★ 2026-11-14：解锁成功 = 人已经回车 ⇒ 立刻作废所有在途的「锁车复核补锁」。
                    //   与 lastUnlockOkAt 的时刻比较互补：那个防"档醒来时人已回来"，这个防
                    //   "判据已过、帧还没发出去"的几百毫秒抢跑（见 lockVerifyGen 字段注释）。
                    this.lockVerifyGen++;
                    // ★ 2026-11-07（对齐安卓 DoorStartWatcher.arm）：解锁成功即布防 60 秒，
                    //   窗内命中「拉门」就发一次上电/开空调。
                    //   ⚠ 放在**解锁成功之后**而不是解锁指令下发之前：安卓也在 unlock 完成回调里布防，
                    //   提前布防会把「解锁本身导致的 0x3D 变化」误当成拉门。
                    DoorStartWatcher.arm(trigger.indexOf('自动') === 0 ? '自动解锁' : '手动解锁');
                }
                // ★ 2026-11-07：锁车成功 ⇒ 撤防。人在离开，布防窗留着只会白白占用云端查询配额。
                if (ok && action === 'lock') {
                    DoorStartWatcher.disarm('已锁车');
                }
            }
        }
        catch (e) {
            detail = (e as Error).message;
        }
        finally {
            this.endAction();
        }
        // ★ 2026-11-15（D5 完全移植安卓）：命令真的发出去了 ⇒ 记「已上报状态」。
        //   安卓在帧写出**之前**就写（`BleScanService.kt:6605`），所以它还需要一个
        //   `rollbackReportedState()` 兜「帧没写出去」的假状态；本端是**成功之后**才写，
        //   天然没有这个假状态问题，不需要回滚接口（差异仅此一处，语义等价）。
        if (ok && autoTrig && (action === 'lock' || action === 'unlock')) {
            Preferences.setLastReportedState(isLock ? 'far' : 'near');
            // 安卓 `setLastReportedState("near")` 内部会 `clearAutoLockCooldown`（3.16.54）：
            // 解锁成功 ⇒ 上一次锁车的 60s 冷却作废，否则人回来开走后立刻再走远会被旧冷却挡锁。
            if (!isLock) {
                this.lastAutoLockOkAt = 0;
            }
        }
        // ── 车身反馈回执（以车身状态为准，覆盖云端"已受理"）──
        //
        // ★ v21 修复 1：蓝牙直控成功（车机回 0x24E5 code=1）→ **跳过云端车况核对**。
        //   车机亲口确认执行成功是最高权威回执；云端车况有 TBox 上报延迟——
        //   18:12 实测：24E5 code=1 后云端 3 次核对仍报旧状态"已锁" → 误报
        //   "门锁已开未达成"。蓝牙通道用自己的执行回执，不再二次核对。
        const bleConfirmed: boolean = ok && via.indexOf('蓝牙') === 0 && detail.indexOf('0x24E5') >= 0;
        if (bleConfirmed) {
            // ★ v53.2：蓝牙直控路径此前不发任何 RECEIPT 事件（v21 设计跳过云端核对是对的，
            //   但取证 CSV 里因此整段缺失，离线分析无法区分"回执缺失"与"回执通过"）。
            //   补一条 bleAck 事件：车机 0x24E5 code=1 即最高权威确认，无需车况轮询。
            Forensics.receipt('confirmed', 'bleAck', -1, false, 1, Date.now() - t0, false, Date.now() - t0);
            const doneLine = trigger + '·' + label + ' → 蓝牙直控：车机执行成功';
            // ★ 2026-10-27：链缓冲非 null → 推进缓冲（flushChainLog 统一合成一条）
            const bleEntry: CmdLogEntry = {
                ts: t0,
                action: action,
                label: label,
                trigger: trigger,
                channel: '蓝牙',
                ok: true,
                detail: '车机执行成功',
                costMs: Date.now() - t0,
                rssi: rssiVal,
                thr: this.thrTag(trigger, action === 'unlock'),
            };
            if (chainBuf !== null) {
                chainBuf.push(bleEntry);
            }
            else {
                CmdLogStore.add(bleEntry);
            }
            AppState.lastCmd = this.stamp(doneLine);
            AppState.lastReceipt = '车机执行成功';
            // ★ 1.75：解锁/锁车播官方提示音 mp3，其余动作维持合成音
            if (Preferences.soundEnabled()) {
                SoundPlayer.forAction(action);
            }
            // ★ 2026-11-08：自动解锁/上锁的触觉回执（与提示音开关各自独立）
            this.hapticForAuto(action, trigger, true);
            this.notifyResult(true, label + ' ✓ 成功', '蓝牙直控 · 车机执行成功 · ' + trigger);
            this.pushState();
            this.refreshNotification();
            if (onDone) {
                onDone({ ok: true, detail: '车机执行成功', via: via });
            }
            // ★ 2026-10-23 修复（用户：「操作日志中每次解锁上锁都会有两条」）：
            //   本分支此前没有 return，记完台账/通知后掉到方法末尾的兜底台账又记一条
            //   ⇒ 蓝牙直控每条动作出现两条记录（真机 cmd_log.json 实证：ts 完全相同）。
            //   对齐 needReceipt 分支的 return true；自动锁车成功仍需记冷却基准。
            if (isLock && trigger.indexOf('自动') === 0) {
                this.markAutoLockOk();
            }
            // ★ 1.89：蓝牙直控锁车成功（0x24E5 已确认）→ 同样排兜底熄火检查
            //   （本分支提前 return，不排的话蓝牙锁车永远走不到末尾那处调度）
            // ★★ 2026-11-16：关窗 / 熄火的蓝牙回执（0x24E5）也记时刻，供锁车复核当证据
            if (!isLock && action === 'window') {
                this.lastBleWindowAckAt = Date.now();
            }
            else if (action === 'stall') {
                this.lastBleStallAckAt = Date.now();
            }
            if (isLock) {
                // ★ 2026-11-03：记「确实锁上了」的事实（解锁防抖护栏的放行依据之一）
                this.lastLockOkAt = Date.now();
                // ★★ 2026-11-16：蓝牙回执成功（0x24E5 code=1）→ 单独记时刻，供锁车复核当门锁证据
                this.lastBleLockAckAt = Date.now();
                this.schedulePostLockPowerCheck(via);
                // ★ 1.90 功能①：锁车成功 → 开热窗并主动刷新车况
                this.onLockOkRefresh(via);
            }
            return true;
        }
        else if (needReceipt && ok) {
            // ① 先落一条「已下发」（★ 2026-10-27：链缓冲非 null → 进缓冲，保留对象引用，
            //    异步回执直接改这个对象，见 chainBuf 注释）
            const ackLine = trigger + '·' + label + ' → ' + via + '：已下发（等待车身确认）';
            const ackEntry: CmdLogEntry = {
                ts: t0,
                action: action,
                label: label,
                trigger: trigger,
                channel: via,
                ok: true,
                detail: via + ' 已受理',
                costMs: Date.now() - t0,
                rssi: rssiVal,
                thr: this.thrTag(trigger, action === 'unlock'),
            };
            if (chainBuf !== null) {
                chainBuf.push(ackEntry);
            }
            else {
                CmdLogStore.add(ackEntry);
            }
            AppState.lastCmd = this.stamp(ackLine);
            AppState.lastReceipt = '正在核对车身状态…';
            // ★ 1.75：解锁/锁车播官方提示音 mp3，其余动作维持合成音
            if (Preferences.soundEnabled()) {
                SoundPlayer.forAction(action);
            }
            // ★ 2026-11-08：自动解锁/上锁的触觉回执（与提示音开关各自独立）
            this.hapticForAuto(action, trigger, true);
            this.pushState();
            this.refreshNotification();
            // 先回一条「已下发」把按钮 busy 收掉，回执出来再回最终结论（两次 onCmd，H5 都支持）
            if (onDone) {
                onDone({ ok: true, confirmed: false, detail: '已下发，正在核对车身状态…', via: via });
            }
            // ② 异步回执（★ v53 三态化，删掉了 v22/v35 那段「rejected 降级 unknown」的补丁）
            // ★ 2026-11-08：微动那条基线是**后台起的**（不占下发前的时间）。走到这个分支说明
            //   没有 0x24E5 直控确认（云端受理，或蓝牙下发但没拿到车机回执）—— 这才是真正
            //   需要"下发前车况"的地方，所以在这里才等它。上面「已下发」已经回给 UI，
            //   按钮不会因为这次等待再转圈。
            if (baseline === null && baselineTask !== null) {
                baseline = await baselineTask;
                baselineTask = null;
                Logger.add('[回执] 蓝牙直控未拿到 0x24E5 → 交回云端回执，基线' +
                    (baseline === null ? '不可用（只看终态）' : '已就绪'));
            }
            CmdReceipt.confirm(action, baseline, () => this.fetchStatusForReceipt()).then((r: Receipt) => {
                // ★ v53：判定已在 CmdReceipt 内完成（基线可信度 + 三态），这里只做展示与告警。
                //   注意 r.isFailure —— 只有**真 rejected** 才是失败；
                //   unconfirmed（224/404/字段缺失/基线不可信）一律不算失败、不响错误音。
                // ★ 2026-11-10：温度段只在"确实带着温度下发"时才拼 —— 云端失败回落蓝牙那条
                //   分支的 detail 已明说「温度设定未生效」，再拼「温度25℃」就是自相矛盾。
                const tempSeg: number = (detail.indexOf('温度设定未生效') >= 0 || detail.indexOf('不带温度') >= 0) ? -1 : acTempC;
                const merged: string = CmdReceipt.merge(detail, r, tempSeg);
                Logger.add('[回执] ' + label + ' → ' + r.verdict + '：' + r.text +
                    '（基线可信=' + r.baseTrusted + '）');
                AppState.lastReceipt = r.verdict === 'confirmed'
                    ? r.text
                    : (r.verdict === 'rejected' ? ('⚠ ' + r.text) : ('✓已下发（未确认）·' + r.text));
                // 就地改写，不新增记录。★ 2026-10-27：链缓冲非 null → 只改缓冲里
                // 「已下发」那条对象（flush 前到 → 并入合并台账；flush 后到 → 改的是
                // 已脱离 store 的对象，绝不覆写台账末条 = 合并后的三件套记录）。
                if (chainBuf !== null) {
                    ackEntry.detail = tidyLogText(merged);
                    ackEntry.ok = !r.isFailure;
                    ackEntry.costMs = Date.now() - t0;
                }
                else {
                    CmdLogStore.patchLast(tidyLogText(merged), !r.isFailure, Date.now() - t0);
                }
                AppState.lastCmd = this.stamp(trigger + '·' + label + ' → ' + via + '：' +
                    (r.verdict === 'confirmed' ? '成功' : (r.verdict === 'rejected' ? '失败' : '已下发（未确认）')) +
                    '（' + merged + '）');
                if (r.isFailure && Preferences.soundEnabled()) {
                    SoundPlayer.err();
                }
                // 车身已上报状态 → 顺手把 UI 的车况刷新一遍（用户看得到锁态变了）
                this.refreshStatusQuiet();
                this.pushState();
                this.refreshNotification();
                // 锁车且确认没锁上 → 立刻告警
                if (action === 'lock' && r.isFailure) {
                    this.startLockAlarm();
                }
                // ★ v53：通知文案统一由 CmdReceipt.notifyText 生成（全 App 唯一口径）
                const nt = CmdReceipt.notifyText(label, r);
                this.notifyResult(nt.ok, nt.title, via + ' · ' + r.text);
                // 回执最终结论 → Web（rejected 才算失败；unconfirmed 走中性档，不谎报成功也不说失败）
                if (onDone) {
                    if (r.verdict === 'rejected') {
                        onDone({ ok: false, detail: r.text, via: via });
                    }
                    else if (r.verdict === 'unconfirmed') {
                        onDone({ ok: true, uncertain: true, detail: r.text, via: via });
                    }
                    else {
                        onDone({ ok: true, confirmed: true, detail: r.text, via: via });
                    }
                }
                // ★ v46 后台补核：未确认（224 限流等）→ 延迟 2/5 分钟两次静默补查。
                //   ★ 2026-10-27：三件套链执行期间（chainBuf 非 null）不排补核 ——
                //     补核用 CmdLogStore.patchLast 改「台账末条」，而链结束时末条是
                //     flushChainLog 合并出的三件套记录，覆写会把熄火/关窗信息抹掉。
                //     合并台账里锁车段保留「已受理」口径，回执结论仍走通知/运行日志。
                if (r.verdict === 'unconfirmed' && via.indexOf('云端') === 0 && chainBuf === null) {
                    this.scheduleCloudRecheck(action);
                }
                // ★ v53：**锁后复核由回执序列本身承担**，不再另起一套定时器。
                //   旧实现 runAction 在 needReceipt 分支里 `return true`（早于 :943 的
                //   scheduleLockVerify），导致回执路径永远走不到锁后复核；而无回执路径
                //   又会起 scheduleLockVerify，与 CmdReceipt 并行打**同一个 realtime 端点**
                //   —— 两套序列 = 224 的直接放大器。现在只有回执序列在跑，请求数减半。
            }).catch((e: Error) => {
                Logger.add('[回执] 异常：' + e.message);
                AppState.lastReceipt = '回执异常：' + e.message;
                this.notifyResult(false, label + ' ✗ 回执异常', e.message);
            });
            // ★ 1.89：回执路径也是提前 return——锁车指令已受理（含 unconfirmed：
            //   车身状态只是没核对上，兜底检查到点会现场拉车况判断，不会误发）→ 排兜底
            if (isLock) {
                this.lastLockOkAt = Date.now(); // ★ 2026-11-03：同上，解锁防抖的放行依据
                this.schedulePostLockPowerCheck(via);
                // ★ 1.90 功能①：锁车受理成功 → 开热窗并主动刷新车况
                this.onLockOkRefresh(via);
            }
            // ★★ 2026-11-19（P0-1）：回执路径同样钉锁位 —— 11-19 22:58 那条
            //   「锁成功（云端回执 code=1）→ 24s 后被打回未锁 1 分 48 秒」就是走的这条路径。
            //   unconfirmed（只受理没核上）也算「已下发」，钉住后由 0x3D 帧与 120s 窗口兜底。
            this.markLockAuthority(action, true, via + ' 回执');
            return true;
        }
        const costMs = Date.now() - t0;
        const line = trigger + '·' + label + ' → ' + via + '：' + (ok ? '成功' : '失败') + '（' + detail + '）';
        Logger.add(line);
        // ★ 2026-10-27：链缓冲非 null → 推进缓冲（flushChainLog 统一合成一条）
        const fbEntry: CmdLogEntry = {
            ts: t0,
            action: action,
            label: label,
            trigger: trigger,
            channel: via,
            ok: ok,
            detail: tidyLogText(detail),
            costMs: costMs,
            rssi: rssiVal,
            thr: this.thrTag(trigger, action === 'unlock'),
        };
        if (chainBuf !== null) {
            chainBuf.push(fbEntry);
        }
        else {
            CmdLogStore.add(fbEntry);
        }
        AppState.lastCmd = this.stamp(line);
        // ★ v52 结果通知（无回执路径：手动云控/失败/无通道，直接给结论）
        this.notifyResult(ok, label + (ok ? ' ✓ 成功' : ' ✗ 失败'), via + ' · ' + detail + ' · ' + trigger);
        // 提示音：成功官方音（解锁/锁车 mp3）/ 失败两声低音（设置可关）
        if (Preferences.soundEnabled()) {
            if (ok) {
                SoundPlayer.forAction(action);
            }
            else {
                SoundPlayer.err();
            }
        }
        // ★ 2026-11-08：自动解锁/上锁的触觉回执（失败不振；与提示音开关各自独立）
        this.hapticForAuto(action, trigger, ok);
        // 自动锁车成功后安排云端复核 + 告警（手动锁车不复核，用户自己看得见结果）
        if (isLock && ok && trigger === '手动') {
            // 手动锁车：车身回执已经确认过，不需要再等 60 秒复核
        }
        else if (isLock && ok && bleConfirmed) {
            // ★ v56：车机 0x24E5 确认 = 最高权威「已锁」证据，不再跑云端复核。
            //   旧代码 bleConfirmed 分支没有 return，掉进 scheduleLockVerify ——
            //   云端车况上报滞后数分钟，连查 4 档全是「未锁」→ 19:28 误报循环告警。
            Logger.add('[锁后校验] 车机已 0x24E5 确认执行，跳过云端复核');
        }
        else if (isLock && ok) {
            this.scheduleLockVerify();
        }
        if (onDone) {
            onDone({ ok: ok, detail: detail, via: via });
        }
        // ★ 2026-11-15（D2 与安卓对齐）：自动锁车成功 ⇒ 记时刻（60s 锁车间隔，跨重启有效）。
        if (ok && isLock && trigger.indexOf('自动') === 0) {
            this.markAutoLockOk();
        }
        // ★ 1.89：任何一次锁车成功（含手动）都排「锁后兜底熄火」检查。
        //   手动锁车也在内——人锁了门就走、车还着着，N 分钟后自动替他熄掉。
        //   链里已勾熄火时这里仍会排队，但到点车况显示已熄火 → 豁免，不会重复发。
        if (ok && isLock) {
            this.lastLockOkAt = Date.now(); // ★ 2026-11-03：手动锁车同样算「确实锁上了」
            this.schedulePostLockPowerCheck(via);
            // ★ 1.90 功能①：锁车成功 → 开热窗并主动刷新车况
            this.onLockOkRefresh(via);
        }
        // ★★ 2026-11-19（P0-1）：锁/解锁成功 → 钉住锁位 120s（云端旧帧不得打回）
        this.markLockAuthority(action, ok, via);
        AppState.push();
        return ok;
    }
    /* ================= ★ 1.89 锁后兜底熄火（移植群友稳定版）================= */
    /* ================= ★ 1.90 车况刷新策略优化 ================= */
    /**
     * ★ 1.90 功能①：锁车成功（任意通道）→ 开云端热窗 + 主动刷新车况。
     *
     * 旧缺口：
     *   · 云端通道成功后只 markHot() 开 90s 热窗，但真正拉取仍要等下一个轮询拍
     *     （后台 120s / 夜间 900s），热窗大概率在下一拍前就过期 —— 卡片更新慢；
     *   · 蓝牙通道成功后 12s 的「锁车复核」只读本地缓存，不主动拉云端 ——
     *     12s 内没有轮询拍落进来就「无法复核，按车机回执为准」，补锁机制形同虚设
     *     （2026-10-28 事故链路）。
     *
     * 做法：markHot()（90s 内节流降到 3s）+ 延时 2.5s 主动拉一次。车端执行完到
     * TBox 上报通常 5~20s：2.5s 这拍先更一次，12s 复核前 verifyLockAfterChain
     * 还会主动补拉一次（同小节），复核不再空手而归。224 退避由 statusInternal
     * 内部处理，热窗内的只读拉取在风控安全区。
     */
    private onLockOkRefresh(via: string): void {
        if (!this.cloud.accountReady()) {
            Logger.add('[车况] 锁车成功（' + via + '）但云端未登录 → 跳过主动刷新');
            return;
        }
        this.cloud.markHot();
        setTimeout((): void => {
            Logger.add('[车况] 锁车成功（' + via + '）→ 开热窗主动刷新车况（3s 粒度）');
            this.refreshStatusQuiet();
        }, 2500) as unknown as number;
    }
    /**
     * 锁车成功后安排「兜底熄火」检查。
     *
     * ★★ 2026-11-14 晚（用户：「「锁后 3 分钟兜底熄火」改为可设置项，放在波形采样调整中」）：
     *   延迟改读 `AdvParams.postLockStallMs()`（毫秒；0 = 关闭）。旧的两个偏好键
     *   （开关 ble_post_lock_power / 分钟 ble_post_lock_power_min）降级为迁移来源，
     *   面板/设置页不再有它们的入口 —— 避免出现"两处都能改、谁后写谁生效"的假开关。
     *
     * 场景：人锁了门就走、车还着着且蓝牙已断 → N 毫秒后自动替他熄掉。
     */
    private schedulePostLockPowerCheck(via: string): void {
        const delay: number = AdvParams.postLockStallMs();
        if (delay <= 0) {
            Logger.add('[熄火兜底] 「锁后兜底熄火」为 0（关闭）→ 不安排检查');
            return;
        }
        // ★ 2026-11-07：临时下车期间不排兜底熄火（执行时还会再判一次，见 runPostLockPowerCheck）
        if (Preferences.tempParkEnabled()) {
            Logger.add('[熄火兜底] 临时下车已开启 → 不安排兜底熄火');
            return;
        }
        // ★ 2026-11-08：洗车/小憩模式同理 —— 洗完车人还在车边擦车，替他熄火/下电毫无道理
        if (Preferences.carWashEnabled()) {
            Logger.add('[熄火兜底] 洗车/小憩模式已开启 → 不安排兜底熄火');
            return;
        }
        this.cancelPostLockPowerCheck();
        this.postLockAt = Date.now();
        const delayText: string = delay >= 60000
            ? (Math.round(delay / 6000) / 10) + ' 分钟' : delay + 'ms';
        Logger.add('[熄火兜底] 锁车成功（' + via + '）→ ' + delayText +
            '后检查：只要车辆仍在启动就自动熄火（★ 2026-11-15 已删「蓝牙连着就豁免」，不看蓝牙）');
        this.postLockPowerTimer = setTimeout((): void => {
            this.postLockPowerTimer = null;
            this.runPostLockPowerCheck().catch((e: Error): void => {
                Logger.add('[熄火兜底] 检查异常：' + e.message);
            });
        }, delay) as unknown as number;
    }
    private cancelPostLockPowerCheck(): void {
        if (this.postLockPowerTimer !== null) {
            clearTimeout(this.postLockPowerTimer);
            this.postLockPowerTimer = null;
        }
        this.postLockAt = 0;
    }
    /** 兜底检查：三重豁免（蓝牙连着 / 期间又解锁过 / 车况取不到）+ 已熄火跳过。 */
    private async runPostLockPowerCheck(): Promise<void> {
        const lockAt: number = this.postLockAt;
        this.postLockAt = 0;
        // 豁免⓪：★ 2026-11-07（用户：「临时下车打开时不执行离开自动锁车动作（包含锁车、熄火、关窗）」）
        //   临时下车期间一个自动指令都不发。本检查是"锁车成功 N 分钟后"的异步定时器，
        //   期间用户可能才打开临时下车 ⇒ 必须在**执行时**再判一次开关，不能只在排程时判。
        if (Preferences.tempParkEnabled()) {
            Logger.add('[熄火兜底] 临时下车已开启 → 不执行兜底熄火');
            return;
        }
        // ★ 2026-11-08：洗车/小憩模式（执行时再判一次 —— 定时器排下之后用户才打开模式也要挡住）
        if (Preferences.carWashEnabled()) {
            Logger.add('[熄火兜底] 洗车/小憩模式已开启 → 不执行兜底熄火');
            return;
        }
        // ★★★ 2026-11-15（用户「仅做1」·11-14 20:14 事故）：
        //   原来这里有一条「蓝牙仍连接 → 不执行熄火」的豁免，事故正是被它放走的：
        //   20:18:03 检查时蓝牙连着（人就在车里），车其实还在 READY，唯一一次补救被跳过。
        //   现在删除该豁免：只要检查到车辆仍在启动，**不看蓝牙是否连着**，一律补熄火。
        // 豁免②：这中间解锁过 = 人回来了
        if (this.lastUnlockOkAt > lockAt) {
            Logger.add('[熄火兜底] 锁车后 ' + Math.floor((this.lastUnlockOkAt - lockAt) / 1000) +
                's 又解锁过（人已回来）→ 不执行熄火');
            return;
        }
        // 现场取一份车况再判——不能用 N 分钟前的缓存（那时车肯定还启动着，必误发）
        // ★ 2026-11-15：改用 statusForce（跳过 8s 时间闸 / 224 冷却 / 空壳退避），
        //   否则车机休眠期的空壳退避会让这次兜底取到"旧快照"而误判为已熄火。
        let s: CarStatus | null = null;
        try {
            // ★★ 2026-11-19（P0-1）：读**原始**车况 —— 带本地权威粘滞的版本会把
            //   「本地刚切好的已熄火」当成车端事实，兜底熄火就永远被豁免掉了。
            s = await this.cloud.statusRawForJudge();
        }
        catch (e) {
            s = null;
        }
        if (s === null || !statusValid(s)) {
            Logger.add('[熄火兜底] 车况取不到（车机休眠/云端不可用）→ 无法确认是否启动，不执行熄火');
            return;
        }
        // ★★ 2026-11-15（用户「要补」·对齐安卓 carstate.cloudStaleMs）：
        //   车端上报时刻旧于闸门 ⇒ 这份快照不可信（云端会把停车前的旧帧一帧帧重发，
        //   旧帧里 engineOn 可能还写着「启动中」也可能写着「已熄火」，两种都会误判）——
        //   按"取不到"处理：不补熄火，只留痕。
        if (!judgeUsable(s)) {
            Logger.add('[熄火兜底] 车况是缓存快照（dataTime 旧于闸门 ' +
                ProximityConfig.CLOUD_STALE_MS + 'ms）→ 不作为判据，不执行熄火');
            return;
        }
        // ★ 2026-11-15：口径与 CarPower.readyLight() 对齐 —— engineOn=YES **或** powerGear=3 都算在启动态，
        //   避免 engineOn 缺失(-1) 时把 pg=3 的车误判成「已熄火」。
        if (s.engineOn !== YES && s.powerGear !== 3) {
            Logger.add('[熄火兜底] 车况显示已熄火（powerGear=' + s.powerGear + ' engineOn=' + s.engineOn +
                '）→ 无需熄火');
            return;
        }
        Logger.add('[熄火兜底] 车辆仍在启动（powerGear=' + s.powerGear + ' engineOn=' + s.engineOn +
            '）→ 执行一键熄火（不看蓝牙是否连着）');
        const r = await this.cloud.execute('stall', undefined, false);
        Logger.add('[熄火兜底] 熄火' + (r.ok ? ' ✓ ' : ' ✗ ') + r.detail);
        // 补熄火是「自动兜底」，进台账便于事后复盘（用户可能在操作日志里追问为什么熄火了）
        CmdLogStore.add({
            ts: Date.now(),
            action: 'stall',
            label: commandLabel('stall'),
            trigger: '自动·锁后兜底',
            channel: '云端',
            ok: r.ok,
            detail: r.detail,
            costMs: 0,
        });
    }
    /**
     * 抓一份「下发前」的车况基线。   *
     * ⚠ 这里**不能**用 refreshStatus()：它会把 AppState / 通知 / 台账一起刷一遍，
     *   而基线只是给回执做对照的中间数据，抓不到就算了（返回 null，
     *   回执退化成"只看终态"，绝不为拿基线去制造额外的云端请求风暴）。
     */
    private async grabBaseline(): Promise<CarStatus | null> {
        try {
            const s: CarStatus | null = await this.cloud.status();
            return s;
        }
        catch (e) {
            Logger.add('[回执] 基线车况抓取失败（回执将只看终态）：' + (e as Error).message);
            return null;
        }
    }
    /**
     * 回执核对时拉一次车况（只取数据，不推 UI —— UI 由 refreshStatus 统一推）。
     *
     * ★ v36（方案 A）：失败时**改为上抛**，让 CmdReceipt 拿到失败原因。
     *   旧写法 `catch { return null }` 把失败原因丢在半路，回执只能笼统说
     *   "车机休眠/离线" —— 20:59 实测云端连续 3 次 code=224，回执却报
     *   "可能休眠/离线"，是**撒谎**：车没休眠，是比亚迪云限流，我们看不见车身数据。
     *
     *   注意 CloudController.statusInternal 内部已try/catch 并把失败原因写进
     *   statusHint（其中含 code=224 原文），所以这里读statusHint 作为归因，
     *   而不是指望异常能冒到上层。
     */
    private async fetchStatusForReceipt(): Promise<CarStatus | null> {
        // ★ 2026-10-17 真机修复（"熄火失败/解锁未确认"的真正原因之一）：
        //   回执核对要看的是**下发之后**的真实车况，而 statusInternal(false) 严守
        //   5 分钟节流 —— 11:23 熄火实录：9 次核对全部命中
        //   「后台车况轮询被节流（36s < 300s）→ 直接返回上次结果」，
        //   取到的是同一份缓存 ⇒ 「9 次核对值与基线恒等（数据疑似未刷新）」⇒ 降级 unconfirmed。
        //   用户看到的就是"指令发了但车没反应"。这里强制绕过节流（与限流探针同一机制），
        //   让每次核对都真的打到云端；若撞 224，CmdReceipt 会自动切拉稀节奏并延长窗口。
        //
        //   ★ 但限流是账号级的：一旦撞到 224 就**停止绕过**（后续吃缓存），
        //     避免 9 次核对把风控窗口越拉越长（11:26 实测：连续核对直接把 realtime 打成 224）。
        if (!this.receiptThrottled) {
            CloudController.bypassThrottle = true;
        }
        const s: CarStatus | null = await this.cloud.status();
        if (s === null) {
            // 把这次失败的真实原因（可能是 code=224 限流、也可能是车机休眠/未登录）
            // 抛给回执层，由它决定文案，不再一律说成"休眠/离线"。
            const hint: string = this.cloud.lastStatusHint();
            // 任何一次取数失败都停止绕过：限流期继续真打只会把风控窗口越拉越长
            // （statusHint 里未必带 "224" 字样，224 只出现在 CloudController 自己的日志里）
            this.receiptThrottled = true;
            Logger.add('[回执] 车况取数失败 → 本轮后续核对改为读缓存（不再放大风控）：' +
                (hint.length > 0 ? hint : '云端未返回车况数据'));
            throw new Error(hint.length > 0 ? hint : '云端未返回车况数据');
        }
        return s;
    }
    // ── ★ v46 后台补核：云端控车未确认 → 延迟 2/5 分钟两次静默补查 ──────────
    private recheckTimers: number[] = [];
    private recheckEntryTs: number = 0;
    private recheckAction: string = '';
    /**
     * 云端控车回执为「未确认」（224 限流等）时安排补核。
     *
     * 时机依据（2026-10-09 实测）：控车触发的云端风控脉冲约 100 秒，之后车况接口
     * 自动恢复（22:16/22:18/22:21/22:24 每 2-3 分钟一次成功解析）→
     * 2 分钟首查 + 5 分钟复查，两次大概率能命中恢复窗口。
     *
     * 防串台：补核回调先比对台账最后一条的 ts —— 若期间用户又发了新指令
     * （台账长了新记录），放弃本次补核，绝不把补核结果写到新指令的记录上。
     */
    private scheduleCloudRecheck(action: CarAction): void {
        // 新指令到来 → 取消上一轮未触发的补核定时器
        for (const t of this.recheckTimers) {
            clearTimeout(t);
        }
        this.recheckTimers = [];
        const exp = expectedFieldOf(action);
        if (exp === null) {
            return; // 瞬时动作（闪灯/寻车）无字段可核
        }
        this.recheckAction = action;
        this.recheckEntryTs = CmdLogStore.lastTs();
        const delays: number[] = [2 * 60 * 1000, 5 * 60 * 1000];
        for (let i = 0; i < delays.length; i++) {
            const round: number = i + 1;
            const t: number = setTimeout(() => {
                this.cloudRecheckOnce(round, exp.field, exp.want, exp.desc);
            }, delays[i]);
            this.recheckTimers.push(t);
        }
        Logger.add('[补核] 已安排后台补核（' + (delays[0] / 60000) + ' 分钟 / ' +
            (delays[1] / 60000) + ' 分钟各一次，指令=' + action + '）');
    }
    /** 单轮补核：拉一次车况，核对目标字段；命中 → 台账就地修正 + 更新首页回执。 */
    private async cloudRecheckOnce(round: number, field: string, want: number, desc: string): Promise<void> {
        // 防串台：期间用户又发了新指令 → 放弃
        if (CmdLogStore.lastTs() !== this.recheckEntryTs) {
            Logger.add('[补核] 第 ' + round + ' 轮跳过（期间有新指令，避免写错台账）');
            return;
        }
        let s: CarStatus | null = null;
        try {
            s = await this.fetchStatusForReceipt();
        }
        catch (e) {
            Logger.add('[补核] 第 ' + round + ' 轮取车况失败：' + (e as Error).message);
        }
        if (s === null) {
            if (round === 1) {
                Logger.add('[补核] 第 1 轮未取到 → 第 2 轮（5 分钟后）继续');
            }
            else {
                Logger.add('[补核] 两轮均未取到（云端持续限流）→ 可手动点「刷新车况」补看结果');
            }
            return;
        }
        const v: number = field === 'locked' ? s.locked
            : field === 'windowClosed' ? s.windowClosed
                : field === 'trunkClosed' ? s.trunkClosed
                    : field === 'acOn' ? s.acOn
                        : field === 'engineOn' ? s.engineOn : -2;
        if (v !== want) {
            if (round === 1) {
                Logger.add('[补核] 第 1 轮核对不符（' + desc + ' 未达成）→ 第 2 轮（5 分钟后）继续');
            }
            else {
                Logger.add('[补核] 两轮核对均不符 → 指令可能未生效，请实车确认');
                AppState.lastReceipt = '⚠ 补核未通过：' + desc + '未达成，请实车确认';
                this.pushState();
            }
            return;
        }
        // ★ 命中：台账就地修正 + 首页回执更新 + 提示音
        // ★ 2026-11-10：分隔符统一为不带空格的「·」（与「云端已受理·空调已开·温度25℃」同口径）
        const detail = '已下发·后台补核成功：' + desc + '（约 ' +
            (round === 1 ? '2' : '5') + ' 分钟后核对）';
        Logger.add('[补核] ★ 第 ' + round + ' 轮命中：' + desc + ' → 台账已修正');
        CmdLogStore.patchLast(detail, true, 0);
        AppState.lastReceipt = desc + '（后台补核确认）';
        if (Preferences.soundEnabled()) {
            // ★ 1.75：补核只服务于锁车复核 → 播官方锁车音
            SoundPlayer.forAction('lock');
        }
        this.pushState();
        this.refreshNotification();
    }
    private beginAction(): void { this.actionBusy = true; }
    private endAction(): void {
        this.actionBusy = false;
        // 占用期的「没扫到」不是信号变弱的证据，不能算进走远判定
        // ★★★ 2026-11-10（用户：「动作结束『结算期』8s：清空 farStreak/窗口，
        //   期间不产生 far 迁移」）：
        //   光"不算没扫到"不够 —— 占用期里**真实读到的弱信号**已经把 farStreak 和
        //   概率窗口攒满了（v53 刻意保留样本推进，本意是"结束后不用重新攒"，实际
        //   成了"结束后立刻兑现"）。今日 11:07:56 解锁 → 11:07:58 上锁（2 秒）、
        //   09:22:30 → 09:22:35（5 秒）、13:29:34 → 13:29:43（9 秒）都是这条路径。
        //   现在动作一结束就清空判远证据，并在 8s 结算期内不产生任何判远迁移。
        this.engine.settleAfterAction(SETTLE_AFTER_ACTION_MS);
    }
    // ───────────────── 锁后云端复核 + 持续告警（对应安卓 3.14.130）─────────────────
    private scheduleLockVerify(): void {
        if (this.lockVerifyTimer !== null) {
            clearTimeout(this.lockVerifyTimer);
            this.lockVerifyTimer = null;
        }
        let step = 0;
        let lastExplicitNo = false; // ★ v56：只有最后一档明确 NO 才告警
        const fire = (): void => {
            // ★ 2026-10-19（对齐上游 v60.1）：守护已停 → 复核链到此为止。
            //   teardown 清不掉「在途回执回调里重排的下一档」，不加这道门会出现：
            //   用户手动停了守护，几分钟后仍弹「⚠ 车没锁上」并响铃。
            if (!this.isRunning) {
                Logger.add('锁后校验：守护已停 → 中止复核链（不再告警）');
                return;
            }
            if (step >= LOCK_VERIFY_STEPS_MS.length) {
                if (lastExplicitNo) {
                    Logger.add('锁后校验：最后一档云端仍明确未锁 → 告警');
                    this.startLockAlarm();
                }
                else {
                    //   取不到车况（null）≠ 没锁（车机可能休眠/上报滞后）——旧代码全 null
                    //   也告警，12:44 实测车机离线被误报；云端滞后也是 19:28 误报帮凶。
                    Logger.add('锁后校验：全部档位走完仍未取得「未锁」的明确证据 → 不告警');
                }
                return;
            }
            const wait: number = LOCK_VERIFY_STEPS_MS[step];
            step++;
            this.lockVerifyTimer = setTimeout(() => {
                // 等待期间守护可能已被停止 → 连这一档云端查询也不必再打。
                if (!this.isRunning) {
                    Logger.add('锁后校验：等待期间守护已停 → 不再查询');
                    return;
                }
                this.queryLockedFromCloud().then((locked) => {
                    if (locked === null) {
                        // 车况取不到 ≠ 没锁（车机可能休眠）。继续下一档，别急着告警。
                        lastExplicitNo = false;
                        Logger.add('锁后校验：车况取不到（车机可能离线）→ 继续下一档');
                        fire();
                        return;
                    }
                    if (locked) {
                        Logger.add('锁后校验：车已锁 ✓（第 ' + step + ' 档，' + wait + 'ms）');
                        this.stopLockAlarm();
                        return;
                    }
                    lastExplicitNo = true;
                    Logger.add('锁后校验：第 ' + step + ' 档云端明确未锁 → 继续下一档确认');
                    fire();
                });
            }, wait) as unknown as number;
        };
        fire();
    }
    /** 锁后复核：真的去云端查一次车况（查不到返回 null，不能当成"没锁"）。 */
    private async queryLockedFromCloud(): Promise<boolean | null> {
        const s: CarStatus | null = await this.cloud.status();
        if (s === null)
            return null;
        AppState.updateCarStatus(s);
        if (s.locked === YES)
            return true;
        if (s.locked === NO)
            return false;
        return null; // 车况没带锁状态 → 未知，不告警
    }
    private startLockAlarm(): void {
        // ★ 2026-10-19（对齐上游 v60.1）：守护已停不再响铃/发告警。
        //   回执与复核都是异步的，落定时守护可能已被用户停止 —— 那种情况下
        //   再弹「车没锁上」纯属打扰（而且用户已经主动放弃自动守护了）。
        if (!this.isRunning) {
            Logger.add('告警：守护已停 → 不发告警（避免停用后仍然响铃）');
            return;
        }
        try {
            const req = {
                id: ALARM_NOTIFICATION_ID,
                // SlotType 合法值：UNKNOWN_TYPE / SOCIAL_COMMUNICATION / SERVICE_INFORMATION /
                // CONTENT_INFORMATION / LIVE_VIEW / CUSTOMER_SERVICE —— 没有 ALARM。
                slotType: notification.SlotType.SERVICE_INFORMATION,
                content: {
                    contentType: notification.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
                    normal: {
                        title: '⚠ 车没锁上',
                        text: '云端复核发现车辆仍未上锁，请检查。',
                    },
                },
            };
            notificationManager.publish(req)
                .catch((e: BusinessError) => Logger.add('告警通知发布失败：code=' + e.code + ' ' + e.message));
        }
        catch (e) {
            Logger.add('告警通知失败：' + (e as Error).message);
        }
        // 循环告警音（设置里「锁车失败告警音」关闭则只留通知）
        if (!Preferences.lockAlarmSoundEnabled() || !Preferences.soundEnabled()) {
            Logger.add('告警：提示音已关闭，仅保留通知');
            return;
        }
        if (this.alarmTimer !== null) {
            clearInterval(this.alarmTimer);
        }
        this.alarming = true;
        this.alarmTimer = setInterval(() => {
            SoundPlayer.beep(2);
        }, ALARM_RING_GAP_MS) as unknown as number;
        SoundPlayer.beep(2);
        // ★ v56：自熄——最多响 2 分钟自动停声（通知保留供查看），防云端滞后期间无限响。
        if (this.alarmStopTimer !== null) {
            clearTimeout(this.alarmStopTimer);
        }
        this.alarmStopTimer = setTimeout(() => {
            Logger.add('[告警] 已响 2 分钟 → 声音自熄（通知保留）');
            if (this.alarmTimer !== null) {
                clearInterval(this.alarmTimer);
                this.alarmTimer = null;
            }
            this.alarming = false;
        }, ALARM_MAX_MS) as unknown as number;
        Logger.add('告警：开始循环发声，锁上车或手动停止后自动停');
    }
    private stopLockAlarm(): void {
        if (this.alarmTimer !== null) {
            clearInterval(this.alarmTimer);
            this.alarmTimer = null;
        }
        if (this.alarmStopTimer !== null) {
            clearTimeout(this.alarmStopTimer);
            this.alarmStopTimer = null;
        }
        if (this.alarming) {
            this.alarming = false;
            Logger.add('告警已停止');
        }
        try {
            notificationManager.cancel(ALARM_NOTIFICATION_ID);
        }
        catch (e) { /* ignore */ }
    }
    /** 供 UI 一键停止告警。 */
    stopAlarmByUser(): void {
        this.stopLockAlarm();
        Logger.add('已手动停止告警');
    }
    // ───────────────── 持久通知（等效安卓前台服务通知）─────────────────
    /**
     * ★ v52.1 控车结果通知（用户要求：日志风格，标题带时间戳）。
     * 标题格式：[HH:mm:ss] 解锁 ✓ 成功；正文：通道 · 结果 · 触发源。
     * 循环 5 个 id，保留最近 5 条；失败默认不可清除需注意——这里允许清除，
     * 真正"不可清除"的是长时任务系统通知（由 cancel 监听自动补申请实现等效）。
     */
    /** v54.9：页面回执卡时间戳前缀（与 notifyResult 同款格式）。 */
    private stamp(line: string): string {
        return '[' + fmtTime(Date.now()) + '] ' + line;
    }
    /**
     * ★ v53：单调 id，不再取模循环（旧实现 5 条后覆盖，且异步回执会让顺序错乱）。
     */
    private notifyResult(ok: boolean, title: string, text: string): void {
        try {
            const id: number = RESULT_NOTIFICATION_ID_BASE +
                Math.min(resultNotifySeq, RESULT_NOTIFICATION_ID_MAX - RESULT_NOTIFICATION_ID_BASE);
            resultNotifySeq++;
            const req = {
                id: id,
                slotType: notification.SlotType.SERVICE_INFORMATION,
                content: {
                    contentType: notification.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
                    normal: {
                        title: '[' + fmtTime(Date.now()) + '] ' + title,
                        text: text,
                    },
                },
            };
            // ★ v57l publish 是 Promise，未授权被拒时异常在异步里——必须 catch 落日志
            notificationManager.publish(req)
                .catch((e: BusinessError) => Logger.add('结果通知发布失败：code=' + e.code + ' ' + e.message));
        }
        catch (e) {
            Logger.add('结果通知发布失败：' + (e as Error).message);
        }
    }
    private notificationText(): string {
        const mac = Preferences.bleTargetMac();
        if (mac.length === 0)
            return this.engine.proximity + ' · 未绑定车机';
        const avg = this.engine.lastRssiAvg;
        const cur = !Number.isNaN(avg) ? avg : (this.engine.lastRssi >= ProximityConfig.RSSI_VALID_MIN ? this.engine.lastRssi : null);
        // ★ v57m 信号量化成 5dB 一档：RSSI 实时 ±1 波动不再触发文本变化（配合发布去重）
        const sig = cur !== null
            ? this.engine.proximity + ' · 信号 ' + Math.round(cur / 5) * 5 + ' dBm'
            : this.engine.proximity + ' · 等待车机';
        // 有车况就顺带带一句（电量/锁态），锁屏一眼能看全
        if (statusValid(AppState.carStatus)) {
            return sig + ' · ' + statusBrief(AppState.carStatus) + ' · 守护中';
        }
        return sig + ' · 守护中';
    }
    /** ★ v57m 上次已发布的持久通知文本——内容没变就跳过 publish（频繁重发会震一下/闪横幅）。 */
    private lastPersistText: string = '';
    /**
     * ★ v57n 自建持久通知停用：CAR_KEY 子模式的长时任务已由**系统**渲染并托管常驻通知
     *   （SUBMODE_CAR_KEY_NORMAL_NOTIFICATION，滑掉会触发 continuousTaskCancel 自动补申请），
     *   自建那条（信号/锁态/守护中）纯属重复，且是频繁闪烁的来源。
     *   保留：系统长时任务通知 + 控车结果通知 + 锁车失败告警通知。
     */
    private publishPersistentNotification(alarmOnly: boolean): void {
        // ★ v57n 全量停用：常驻状态展示交给系统长时任务通知（CAR_KEY 子模式托管）。
        //   alarmOnly 参数历史上未被使用过（告警走独立的 ⚠ 通知），一并作废。
        return;
    }
    private refreshNotification(): void {
        this.publishPersistentNotification(false);
    }
}
export const BleDaemon = new BleDaemonImpl();
/** 等待（ms）。只在需要给云端一次异步重登留时间时用。 */
function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
        setTimeout(() => resolve(), ms);
    });
}
