if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import type { BeaconItem } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { MagSense } from "@normalized:N&&&entry/src/main/ets/service/MagSense&";
import { BeaconSense } from "@normalized:N&&&entry/src/main/ets/service/BeaconSense&";
import type { ScanRow } from "@normalized:N&&&entry/src/main/ets/service/BeaconSense&";
import { TempAway } from "@normalized:N&&&entry/src/main/ets/service/TempAway&";
import { SettingsBus } from "@normalized:N&&&entry/src/main/ets/common/SettingsBus&";
import { PocketParams } from "@normalized:N&&&entry/src/main/ets/proximity/PocketSense&";
import { DoorStartWatcher } from "@normalized:N&&&entry/src/main/ets/service/DoorStartWatcher&";
import { BgScanPause } from "@normalized:N&&&entry/src/main/ets/service/BgScanPause&";
import { MediaBtProbe } from "@normalized:N&&&entry/src/main/ets/service/MediaBtProbe&";
import type { PairedBtDev } from "@normalized:N&&&entry/src/main/ets/service/MediaBtProbe&";
import { WirelessCharge } from "@normalized:N&&&entry/src/main/ets/service/WirelessCharge&";
import { InCarSuppress } from "@normalized:N&&&entry/src/main/ets/service/InCarSuppress&";
import { ScopeRecorder, ScopeRecorderImpl, ScopePoint } from "@normalized:N&&&entry/src/main/ets/proximity/ScopeRecorder&";
import type { ScopeTrigger } from "@normalized:N&&&entry/src/main/ets/proximity/ScopeRecorder&";
import { MicroSwitch } from "@normalized:N&&&entry/src/main/ets/proximity/MicroSwitch&";
import { FoundDevices } from "@normalized:N&&&entry/src/main/ets/ble/FoundDevices&";
import type { FoundDevice } from "@normalized:N&&&entry/src/main/ets/ble/FoundDevices&";
import { CarEmitter } from "@normalized:N&&&entry/src/main/ets/ble/CarEmitter&";
import { ModelTitle } from "@normalized:N&&&entry/src/main/ets/app/widgets/ModelTitle&";
import { UiLife } from "@normalized:N&&&entry/src/main/ets/app/UiLife&";
import type { UiLifeWatcher } from "@normalized:N&&&entry/src/main/ets/app/UiLife&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { tabsCtl } from "@normalized:N&&&entry/src/main/ets/pages/MainTabs&";
/**
 * 蓝牙页。★ 2026-11-01（用户：「蓝牙tab页完全按照原H5方案进行移植」）：
 * 页面完全对齐 H5 index.html #page-ble 三卡结构：
 *   ① 示波器卡（展开）—— 标题「蓝牙信号波形」+ 右侧 MAC 徽标 / 波形画布 /
 *      三格图例（判定曲线·进入阈值·离开阈值）/ 操作提示 /
 *      连接·信号·判定 三列实时状态 / 「立即连接」主按钮（点按弹「选择蓝牙车机」层）。
 *      ★ 2026-11-03（用户：「删除蓝牙信号波形中的原始采样线及原始采样图例胶囊」）：
 *      波形只留判定曲线（filt 净化值）——原始 RSSI 的抖动毛刺本来就只为看清
 *      「净化前后差别」服务，两条线叠着反而更难读；数据照旧采集（samples 仍喂
 *      实时信号值/量程），只是不再画。图例随之从四格减到三格。
 *   ② 波形采样调整卡（默认折叠）—— 息屏取样本开关 + 「信号」4 参数 +
 *      「自动灵敏度」8 参数（名称+输入框+一句说明，真源 AdvParams，改完即生效）。
 *   ③ 控车设置卡（默认折叠）—— 走近自动解锁 / 离开自动锁车 / 口袋遮挡补偿 /
 *      锁车动作三件套 / 临时下车 /
 *      锁后兜底熄火（+延迟分钟）/ 趋势解锁（+趋势跨度）/ 常连模式 /
 *      媒体蓝牙抑制（+绑定）/ 拉门自动上电（判据来源 + 指令各二选一）/
 *      后台停采（主开关 + 连家庭 WiFi / 定时段 / 充电中三条子条件），
 *      每项带原 H5 同款说明文案。
 *      ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」+「删除后台停扫」）：
 *        「微动按压解锁」（开关 / 遥控通道读数 / 0x25 计数 / 进·退通道 / 原车实测）
 *        与「后台停采」（主开关 / WiFi 名称 / 定时段 / 充电停扫）两整段下线。
 *      ★ 2026-11-12（用户：「恢复 WiFi 抑制版块」→ 选「完整恢复三条」）：
 *        「后台停采」整段原样装回（微动不恢复）。
 *      ★ 2026-11-15（用户：「彻底拆掉 `BgScanPause` 的停扫分支」+「常连 / 趋势的键与读代码一并删」）：
 *        后台停采（含定时段 / 充电停扫 / WiFi 名单）与趋势解锁 / 常连模式从界面与服务层同时移除，
 *        `service/BgScanPause.ts` 只剩「WiFi 连接态读取」，文件头有拆解清单。
 *      ★ 2026-11-11（用户：「删除 0x3D 位活动诊断」）：原本的卡④ 整张卡下线，
 *        本页只剩波形 / 采样调整 / 控车设置三张。
 *      ★ 2026-11-08（用户：「删除多发生器信号（BLE5）选项」）：本卡里的
 *        「多发射器信号（BLE5）」标题行 +「融合同车其它发射器」开关曾整段删除，
 *        11-09 恢复，**11-11 按用户「在不影响其它功能的前提下删除这个功能」永久删除**
 *        （实测 132 次摘要只有 1 次真正认出同车源，收益≈0，代价是全量扫耗电）。
 *      ★ 2026-11-07：「常连模式」「媒体蓝牙抑制」先被删除、当晚按用户要求恢复移植。
 *      ★ 2026-11-07 晚：拉门自动上电对齐安卓——加「判据来源」（蓝牙车况/云端车况）
 *        与「拉门后发送」（上电/开空调），判据来源同时决定发指令的通道（双向锁死）。
 * 弹层「选择蓝牙车机」对齐 H5 #sheetBlePick：附近设备实扫列表（BYD 标签/
 * 信号/是否车机）、已绑定只显示本车、点一台即绑定并连接、断开/关闭收尾。
 * ★ 波形交互（fix48 实装）全部保留：Y 轴量程定死 -40~-100dBm；X 轴双指缩放
 *   15秒~10分钟（六档吸附）；双击还原；
 *   长按绿/橙阈值线上下拖动设定并落盘 Preferences；Y 轴绘图区 80% +
 *   X 轴自适应时间竖网格，网格线统一浅灰。
 */
/** X 轴窗口缩放档位（秒）：15s ~ 10min，双指缩放就近吸附到这些档位。 */
const WIN_STEPS: number[] = [15, 30, 60, 120, 300, 600];
/** ★ 2026-11-15（用户「与安卓对齐」）：默认视窗 2 分钟 —— 安卓 `SCOPE_VIEW_DEFAULT_MS`。 */
const SCOPE_DEFAULT_WIN_SEC: number = 120;
/** ★ fix94：信号格的样本新鲜期（秒）—— 超过它 rssiFilt 只是残留值，显示 -- 。 */
const SAMPLE_STALE_SEC: number = 15;
/** 缓冲区容量：与 ScopeRecorder 的 10 分钟 / 3600 点窗口一致。 */
const SCOPE_MAX_PTS: number = 3600;
/** 断点：相邻两点间隔超过它 ⇒ 中间那一段不连线（等价安卓 `(0,0)` 断点哨兵）。 */
const SCOPE_BREAK_MS: number = 5000;
/**
 * ★ 2026-11-17（对齐安卓 `SCOPE_GAP_MS`）：空窗判据 —— 相邻判定点间隔超过 5 秒
 * 就不再连直线（连起来那段是编出来的），并在中点画一根灰竖虚线标出"这里没数据"。
 * 安卓从 3000 改成 5000 是因为 4Hz 广播在车外偶尔掉 3~4 秒很常见，
 * 3 秒门槛会把正常抖动撕成一堆断口。
 */
const SCOPE_GAP_MS: number = 5000;
/**
 * ★ 2026-11-10（用户：「判断曲线卡顿，修复顺滑度」）：采样节拍与重绘节拍分离。
 *
 * 旧实现只有一个 500ms 定时器，**采样和重绘挤在同一拍**：曲线每 500ms 整格跳一次
 * （60s 窗口下约 3.9px），一秒两跳 —— 录屏里看就是一顿一顿的。
 * 现在拆成两个节拍：
 *   · `SCOPE_TICK_MS` 500ms —— 只负责从 ScopeRecorder 拉增量点（数据密度不变）；
 *   · `SCOPE_DRAW_MS` 33ms（约 30fps）—— 只负责重画，x 按真实时间戳算，
 *     右端恒跟「现在」，视觉上就是匀速滚动。
 * 33ms 而不是 16ms：720×140 的画布每帧要重画网格+刻度+文字+曲线，
 * 30fps 已经看不出跳，再快只是白烧电（这页常在车上长时间开着）。
 */
const SCOPE_TICK_MS: number = 500;
const SCOPE_DRAW_MS: number = 33;
/**
 * ★ 3.06.40（用户：「安卓的信号值变化是实时的」）：**实时读数**的刷新拍。
 *   三处读数（磁力格 μT / 判定格 / 当前 200ms 跳变）单独走这一拍 ——
 *   安卓 `app.js` L8968-8978 `startScopeLoop()` 就是 `setInterval(..., 200)`
 *   里调 `renderScope(call('bleState'))` 直读原生内存，数字 5Hz 跳；
 *   鸿蒙此前把它们塞在 `SCOPE_TICK_MS=500` 的主节拍里，只有 2Hz ——
 *   50Hz 采到的样本每 10 个才显示 1 个，磁铁快掠时峰值直接被抹平。
 *   这里对齐成 200ms（5Hz）：与安卓同速，且**不动**拉点/判据任何一环。
 */
const LIVE_MS: number = 200;
/**
 * ★ 2026-11-15（用户：「网格线绘制/显示方式、与安卓对齐」）：
 *   几何、量程、刻度档位**逐条抄**安卓 `assets/ui/app.js`：
 *   · L6550 `SCOPE_TOP=-20 / SCOPE_BOT=-110`（比旧版 -40~-100 更宽，贴车强信号不再被压平）
 *   · L6551-52 `SCOPE_PAD_L=34 / SCOPE_PAD_B=16`
 *   · L6725-6740 Y 档位 5/10/20dB 自适应（相邻数字间距 <12px 就放宽）
 *   · L6777-6784 X 档位 15/30/60/120/300/600s + **真实时钟 HH:MM:SS** 标签
 */
const SCOPE_PAD_L: number = 34;
const SCOPE_PAD_B: number = 16;
const SCOPE_TOP: number = -20;
const SCOPE_BOT: number = -110;
const SCOPE_Y_STEPS: number[] = [5, 10, 20];
const SCOPE_X_STEPS: number[] = [15, 30, 60, 120, 300, 600];
/**
 * ★ 2026-11-08（用户：「将控车设置中的选项也按照同样的方式进行设置」）：
 *   「控车设置」卡里每一项的说明文案。原来这些都以常驻灰字（`hintText`）挂在
 *   开关下面，13 项加起来把卡片撑成两三屏，真正要拨的开关反而被埋掉；
 *   现在全部收进**长按选项标题弹出的气泡**，与「波形采样调整」卡同一套手势。
 *
 * 为什么集中成常量而不是写在 build 里：这段文案每项都在 100~400 字，
 * 内联进 build 会让本来就长的 `ctrlCard()` 更难读；集中在这里也方便逐条校字。
 * 内容与原常驻文案**一字不差**（含 \n 换行），只是换了出场方式；
 * 原本次卡片里没有说明的几项（口袋补偿两枚子开关、锁车动作、
 * 拉门后发送/判据来源）这次照着代码语义补了短说明。
 * ★ 2026-11-11：微动补解锁与后台停采整段删除，对应的 `TIP_MICRO_*` / `TIP_BG*` 一并清除。
 */
const TIP_NEAR: string = '两种情况不会自动解锁：车辆处于启动状态、并且 BLE 蓝牙还连着' +
    '（人在车里坐着、车通着电，这次「走近」多半是断连/多径造的假往返）；手机还连着车机媒体蓝牙' +
    '（人大概率就在车里）。手动点「解锁」始终不受影响；启动着但 BLE 已断开（临时下车没熄火、' +
    '走开又回来）仍会正常自动解锁；车况超过 5 分钟没刷新时按「未启动」放行，避免把您挡在车外。\n' +
    '解锁成功会给一次「两短」振动，上锁成功「一长」；振动开关在首页点喇叭图标 5 次弹出的音量卡里，' +
    '和提示音开关互不影响。';
const TIP_FAR: string = '判定走远即执行锁车（含已勾选的熄火/关车窗），不再判断行车状态与后备箱是否关闭。' +
    '车上有人休息、洗车或正在取放物品时，请临时关掉本开关（或开「洗车/小憩模式」，让所有自动指令都不下发；' +
    '只想「锁车但不熄火、不关窗」则开「临时下车」）。\n上锁成功给一次长振动；同上，振动开关在首页音量卡里，与提示音开关独立。';
const TIP_POCKET_AUTO: string = '手机揣兜 / 放包里，同一位置会弱 10~15dB，固定阈值必然「兜里不解锁、';
'掏出来又嫌太宽」。开＝进/离阈值按实测遮挡量自动下移（还没学到时按 10dB 兜底，每次掏出手机自动重学），';
'掏出即还原；关＝全程用你设定的固定阈值。只在「熄屏 + 传感器被遮挡」时生效，不在口袋里不补偿；';
'翻转后 3 秒内两个方向都不判，防塞兜被当成走远而锁车。';
// ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`TIP_MICRO_ON` / `TIP_MICRO_CH`
//   两段说明文案随功能一并删除 —— 说明保留下来只会指向已经不存在的开关。
// ★★★ 2026-11-24（用户：「将安卓的微动版块移植到鸿蒙」）：文案照安卓 3.26.45 设置页重写。
const TIP_MICRO_ON: string = '微动解锁 = 手碰一下车门把手，车自己按当前锁位做相反动作' +
    '（已锁 → 解锁；未锁 → 上锁）。只有**熄火**、档位不在 R/D、且车在蓝牙范围内才会响应；\n' +
    '15 秒内最多动作一次（一次按压车机会连报几帧「微动=1」，不去重会连发好几条指令）。\n' +
    '⚠ 锁位未知（既没有 0x3D 帧也没有云端车况）时**不动** —— 宁可漏一次，也不能在不知道锁没锁时' +
    '把「已锁」当成「未锁」反而把车锁上，把人关在外面。\n' +
    '本功能会真的开门/关门，所以默认关，请自己确认后再打开。';
const TIP_MICRO_SCHEME: string = '【微动方案】\n' +
    '· 方案 1 · 被动（默认）：不发 0x10、不进遥控通道。触发用 0x23 的「微动位」' +
    '（本车唯一实测有效的按压信号）；0x28 自 3.06.91 起**只详录、不动作** —— ' +
    '它的按压位还没在真车定标，猜错一位就是误开门，等抓到你按压时的字节变化再开。\n' +
    '· 方案 2 · 0x10 主动：连接稳定 + 熄火 + 档位不在 R/D + 信号达到门槛 ⇒ 发一条 0x10 点亮遥控通道，' +
    '保活 2 分钟，到点发 0x43 退出；门把手被按时车机在 0x23 里把「微动位」置 1 ⇒ 发相反指令。\n' +
    '· 点亮后 ≤5 秒内被车机掐链、且该窗口 0x10 一次都没拿到受理回执，累计 3 次 ⇒ 只记「0x10 受理未知」，' +
    '**不再自动降级方案 1**（0x28 的 i14 实测恒 0，降级等于永不触发）。';
const TIP_MICRO_WIN: string = '微动判断为「未锁」而发上锁时，1.5 秒后再补一条 0x0C 关车窗' +
    '（等锁车回执落地，避免车机把两条指令当成并发 busy）。关 = 只上锁、车窗保持原样。';
const TIP_MICRO_GATE: string = '方案 2 点亮遥控通道的信号门槛（dBm），默认 -55。\n' +
    '· 比它强（数值更大，如 -50）才算「人就在车边」，才会点亮通道；\n' +
    '· 拿不到信号（连一次广播都没收到）或读数超过 15 秒不新鲜 ⇒ 不点亮；\n' +
    '· 范围 -90~-40，越负越宽松。按压动作本身不再卡信号 —— 能被按到就说明人在车边。';
const TIP_STATE_SUB: string = '车况状态帧订阅：认证会话建立后，各发 5 轮密封帧向车机订阅 0x23 主状态 / ' +
    '0x32 / 0x36 / 0x28（0x28 恒定订阅：档位主源，3.06.82 起不再只在方案 1 追加），之后车机每约 2 秒主动上报一次。\n' +
    '· 好处：档位、熄火位、门位、微动位变成实时的 —— 这几个量以前只能靠云端轮询（10~40 秒延迟）；\n' +
    '· 代价：每条连接多 15~20 条上行小帧（安卓 3.26.45 同口径、默认开）；\n' +
    '· 关掉的影响：微动方案 2 收不到 0x23 就永远不触发，档位也读不到（R/D 闸退化成不拦）。\n' +
    '⚠ 老钥匙（legacy）的订阅由车厂 so 密封，本端未移植 ⇒ 老钥匙下这条开关无论开关都不生效。';
const TIP_BRAKE_POWER: string = '刹车上电 = 坐进主驾、**踩一脚刹车** ⇒ 手机替你发一条 **0xFA** 给车上电。\n' +
    '· 判据来自 0x23 主状态的 i6（不允许原因）：bit3 = 0 且 i6 非 0 ⇒ 刹车踩下；\n' +
    '· 只认「松开 → 踩下」的沿：踩住不放不连发，20 秒内最多发一次；\n' +
    '· 闸门：必须**熄火**、档位不在 R/D、蓝牙会话就绪；已上电时踩刹车不会补发；\n' +
    '· 只走蓝牙，发不出去就记失败，**不回落云端**（上电是硬动作，不回退比"换个通道再来一次"安全）；\n' +
    '· 指令码是**0xFA**，与「拉门自动上电」那条 0x02 不是同一个码，两者互不影响。\n' +
    '⚠ 需要「车况状态帧订阅」开着：订阅关掉就收不到 0x23，判不了刹车。默认关，请自己确认后打开。';
const TIP_LOCK_STEPS: string = '锁车必选；「熄火」「关车窗」可多选，勾选后随自动上锁依次下发' +
    '（先锁车，再熄火、关车窗）。勾选即执行、未勾选不执行 —— 这两枚就是唯一的开关。';
// ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
//   安卓侧同一项是 CredentialManager.LOCK_ORDER（"lock" / "off"），三条通道共用；
//   鸿蒙只有蓝牙自动锁车这一条腿，值一样落 Preferences.LOCK_ORDER。
const TIP_LOCK_ORDER: string = '【执行顺序】自动离开锁车这条链里，先做锁车还是先做熄火。\n' +
    '· 先锁车（默认）：锁车 → 熄火 → 关车窗 —— 车先落锁，人已经在远处，熄火/关窗慢一点也无所谓。\n' +
    '· 先熄火：熄火 → 锁车 → 关车窗 —— 想让车先安静下来（比如车里还有人、或停在大太阳底下）时用这个。\n' +
    '⚠ 关车窗**永远最后一步**：云端关窗的前置校验要求整车已熄火，排在熄火之前会固定回 code=283 失败；' +
    '而且关窗是收尾动作，夹在中间等于把刚睡下的车又叫醒一次。\n' +
    '⚠ 顺序只影响「自动·离开锁车」这一条链；手动点锁车仍是单条锁车，不受影响。\n' +
    '⚠ 熄火是必做动作时（勾了「熄火」），「先熄火」会多一次 4s 等窗窗口；反之「先锁车」把锁车放在最前，' +
    '和安卓 3.20.39 的定案一致。';
// ★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
//   这里锁车也更改为可选」）：执行动作不再写死"只上锁"，改为三枚胶囊自由勾选。
const TIP_TEMP: string = '打开后离开方向严格按下面勾选的「执行动作」下发，**勾什么做什么、不勾就不做**。\n' +
    '· 锁车：可勾可去；去掉后离开方向一次锁都不发（只做你勾的熄火 / 车窗）。\n' +
    '· 熄火 / 关车窗：勾上才会做，顺序与「锁车动作」卡里的执行顺序一致，关车窗永远最后一步。\n' +
    '· 一枚都不勾 = 离开方向**什么都不执行**（不锁车、不熄火、不关窗，也不做锁后复核补发）。\n' +
    '走近自动解锁**照常触发**（不受本开关影响）；解锁成功后本开关自动关闭，回到车边即恢复普通模式。\n' +
    '关闭后的 90 秒内若又判离开，仍按上面勾选执行（防"刚回来就被熄火"）；之后恢复普通「锁车动作」。\n' +
    '适用：下车取快递、车内有人休息、洗车擦车这类"离开一会儿还要回来"的场景。手动按钮始终不受影响。';
// ★ 3.06.11（用户：「删除洗车小憩模式」）：TIP_WASH 长按说明随功能下线。
/**
 * ★ 2026-11-15 最终形态（用户：「第一行车内抑制（显示抑制状态）；1、充电抑制后加开关，
 *   开关下方小字注释充电状态；2、媒体抑制后加开关，下一行加选择媒体蓝牙名称；
 *   3、将家庭 WiFi 停扫移动至车内抑制列表内，抑制作用同上面两个一致，WiFi 抑制后加开关，
 *   下一行加选择 WiFi 名称。开关打开时一键抑制自动解锁/上锁」）：
 *   一个块、**三个按证据分的开关**（充电 / 媒体 / WiFi），每个开关同时抑制
 *   「自动解锁」与「自动上锁」。命中时离开链整条不执行（不上锁 / 不熄火 / 不关窗）。
 */
const TIP_INCAR: string = '「人在车内 / 车在家门口」时不做自动动作。三个开关各管一条证据，' +
    '任一开关开着且那条证据成立，就同时抑制「走近自动解锁」和「离开自动上锁」（含熄火/关窗）。\n' +
    '三条可以**同时**开：命中几条就报几条（如「媒体抑制·WiFi抑制」），互不排他。\n' +
    '① 充电：车内充电中（无线 或 USB 插线，AC 墙充不算）**且**与车机 GATT 链路已建立 —— ' +
    '手机就在车里。点烟器/12V 车充常被系统报成 AC，那种不算；开关下方小字「插头=」可查实报类型。\n' +
    '② 媒体：手机还连着车机媒体蓝牙（A2DP/HFP）—— 车机通着电，人大概率在车里或刚下车。需先在下一行选定车机。\n' +
    '③ WiFi：手机此刻连着 WiFi（不看是哪一张网）—— 人已经在家或某个已知网络上。\n' +
    '⚠ 已合并的旧行为：媒体那条以前是"只跳过上锁、熄火/关窗照常"，现在按"一键抑制"统一成' +
    '整条离开链都不执行 —— 代价是"手机落在车里、人已下车"那一刻不会自动熄火/关窗。\n' +
    '两条下车过渡窗（都是 10s）：媒体蓝牙刚断开、车内充电刚断开 ⇒ 视为「人正在下车」，' +
    '不解锁、不布防/不触发拉门上电（避免下车拉门被当成上车）。\n' +
    '⚠ 在家里插着充电线、且车停在蓝牙范围内时可能被误判成"在车内"（车不落锁）：把对应开关关掉。\n' +
    '⚠ 家庭 WiFi 那条的副作用：车停在家附近、手机仍连着家庭 WiFi 时，走近不会自动解锁、走远不会自动上锁。\n' +
    '手动点「解锁」「上锁」永远不受这三条影响。';
const TIP_INCAR_CHARGE: string = '开关下方小字是充电证据的实时读数，例如「USB 插线充电中 · 车机未连（不判定）」。\n' +
    '要同时满足三条才生效：系统报「无线」或「USB 插线」（AC 墙充/点烟器不算）、充电稳定 ≥3 秒、' +
    '与车机 GATT 链路已建立（手机在车边 10 米内）。\n' +
    '命中时同时抑制自动解锁与自动上锁（离开链整条不执行）。手动指令不受影响。';
const TIP_INCAR_MEDIA: string = '手机还连着车机媒体蓝牙（A2DP/HFP）时，同时抑制自动解锁与自动上锁。\n' +
    '媒体蓝牙是**经典(EDR)地址**，与控车 BLE 的车机地址是两套，必须在下一行单独选定（先在系统' +
    '「设置 → 蓝牙」与车机配对一次）。判据只看连接态：不看信号强度、不新增扫描、不额外耗电。\n' +
    '★ 媒体蓝牙一断开 = 人正在下车：之后 10 秒内不自动解锁、也不布防「拉门上电」。';
// ★ 3.06.11（用户：「把 wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）：
//   判据从"连没连任意一张网"升级为"连的是不是绑定的那几张网"；一张都没绑 = 任一张网仍抑制（兼容旧行为）。
const TIP_INCAR_WIFI: string = '手机连着下面**绑定的 WiFi 名称**时，同时抑制自动解锁与自动上锁。\n' +
    '· 绑了名称（可多选）：只有当前连的就是名单里的某一张网才命中；连公司 / 商场 / 热点都不算。\n' +
    '· 一张都没绑：等价于旧口径 —— 只要连着 WiFi（任一张网）就抑制。\n' +
    '名称来源：当前已连接的那张网（一键加入），或手动输入（区分大小写，与系统 SSID 完全一致才命中）。\n' +
    '判据只看系统连接态（30s 缓存防抖），开关下方那行小字就是当前读数（WiFi已连接（SSID）/ 未连接）。\n' +
    '★ 这个开关与「停扫」毫无关系：连 WiFi 只影响自动动作，扫描/判定照常。';
const TIP_DOOR: string = '解锁后布防 60 秒，窗内命中就发一次（命中即撤防）。三道闸与安卓 3.23.69 一致：\n' +
    '① 车已上电（READY）→ 不补发；\n' +
    '② 门在解锁前就开着、且门沿已过 5 秒 → 判为「本来就开着」不是刚拉的，不补发，等下一次「关→开」；\n' +
    '③ 布防那一刻门刚开（≤5 秒）且未上电 → 当场就发，不等下一帧（这条专治「先拉门、后解锁」）。\n' +
    '判据与通道绑死：选哪条判据就只走哪条通道，失败如实记，互不兜底。\n' +
    '· 云端车况：每 1.5 秒拉一次云端「主驾驶门」（60 秒窗最多 40 次，绕开 8 秒节流），可靠但慢 10~40 秒，常见表现是「人坐进去了才上电」。\n' +
    '· 蓝牙车况：读 0x3D 车况帧的 b6.0（主驾门，1 = 关 / 2 = 开），**只认「关→开」这一沿**' +
    '（门一直开着不重复触发）。该位映射已实车标定（主驾门开关 4 次，对应翻转 8 次）。\n延迟 = 车机推帧时机：0x3D 由事件驱动，门一开就推（同秒可连推数帧），所以是秒级；' +
    '静止时反而可能很久没有帧 —— 那是"没变化"，不是"没连上"。\n' +
    '⚠ 只标定了主驾门这一位。其它门的位号已在 b6.0~b6.3 上标定过（见项目文档），未参与判定。';
const TIP_UNLOCK: string = '★ 3.06.94（对齐安卓 3.24.13）：解锁成功就直接按「上电方式」发一次，不等拉门。\n' +
    '与「拉门自动上电」二选一互斥（开一个另一个自动关）。\n' +
    '上电档只走云端启动；开空调档只走蓝牙 0x03。';
const TIP_DOOR_CMD: string = '拉门命中后发哪条：只上电，或连空调一起开。二选一，一次命中只发一条。';
const TIP_DOOR_SRC: string = '选哪条判据就只走哪条通道，失败如实记，互不兜底。右边标着最终走哪条。';
class StepChip extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("label", (params && "label" in params) ? params.label : '');
        this.initParam("on", (params && "on" in params) ? params.on : false);
        this.initParam("locked", (params && "locked" in params) ? params.locked : false);
        this.initParam("onSelect", (params && "onSelect" in params) ? params.onSelect : (): void => { });
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("label", (params && "label" in params) ? params.label : '');
        this.resetParam("on", (params && "on" in params) ? params.on : false);
        this.resetParam("locked", (params && "locked" in params) ? params.locked : false);
        this.resetParam("onSelect", (params && "onSelect" in params) ? params.onSelect : (): void => { });
    }
    @Param
    readonly label: string;
    @Param
    readonly on: boolean;
    @Param
    readonly locked: boolean;
    /** ★ 2026-11-16（用户澄清：「不是边框改为绿色，而是勾选框改为 ✅ 这个样子」）：
     *   勾选成功 = 勾选框本身换成绿色打勾的 ✅，文字与边框维持常规样式 ——
     *   绿色是被点亮的勾选框给出的，不再把整枚胶囊描成绿边、绿字。 */
    @Param
    readonly onSelect: () => void;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 5 });
            Row.layoutWeight(1);
            Row.justifyContent(FlexAlign.Center);
            Row.height(38);
            Row.backgroundColor(theme.p.tintFaint);
            Row.borderRadius(10);
            Row.border({ width: 1, color: this.on ? '#402AD4EE' : theme.p.hairline });
            Row.opacity(this.locked ? 0.7 : 1);
            Row.onClick((): void => {
                if (!this.locked) {
                    this.onSelect();
                }
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16：勾选态 = ✅（绿底白勾），未勾仍为空框 ☐。
            //   emoji 自带配色，不受 fontColor 影响 —— 这里给 on 态也留 ok 色，只为非 emoji
            //   渲染环境（个别字体把 ✅ 画成单色）仍然发绿，不会退回灰。
            Text.create(this.on ? '✅' : '☐');
            // ★ 2026-11-16：勾选态 = ✅（绿底白勾），未勾仍为空框 ☐。
            //   emoji 自带配色，不受 fontColor 影响 —— 这里给 on 态也留 ok 色，只为非 emoji
            //   渲染环境（个别字体把 ✅ 画成单色）仍然发绿，不会退回灰。
            Text.fontSize(15);
            // ★ 2026-11-16：勾选态 = ✅（绿底白勾），未勾仍为空框 ☐。
            //   emoji 自带配色，不受 fontColor 影响 —— 这里给 on 态也留 ok 色，只为非 emoji
            //   渲染环境（个别字体把 ✅ 画成单色）仍然发绿，不会退回灰。
            Text.fontColor(this.on ? theme.p.ok : theme.p.textDim);
        }, Text);
        // ★ 2026-11-16：勾选态 = ✅（绿底白勾），未勾仍为空框 ☐。
        //   emoji 自带配色，不受 fontColor 影响 —— 这里给 on 态也留 ok 色，只为非 emoji
        //   渲染环境（个别字体把 ✅ 画成单色）仍然发绿，不会退回灰。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.label);
            Text.fontSize(13);
            Text.fontColor(theme.p.text);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("label" in params) {
            this.updateParam("label", params.label);
        }
        if ("on" in params) {
            this.updateParam("on", params.on);
        }
        if ("locked" in params) {
            this.updateParam("locked", params.locked);
        }
        if ("onSelect" in params) {
            this.updateParam("onSelect", params.onSelect);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
class ActBtn extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("label", (params && "label" in params) ? params.label : '');
        this.initParam("danger", (params && "danger" in params) ? params.danger : false);
        this.initParam("onSelect", (params && "onSelect" in params) ? params.onSelect : (): void => { });
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("label", (params && "label" in params) ? params.label : '');
        this.resetParam("danger", (params && "danger" in params) ? params.danger : false);
        this.resetParam("onSelect", (params && "onSelect" in params) ? params.onSelect : (): void => { });
    }
    @Param
    readonly label: string;
    @Param
    readonly danger: boolean;
    @Param
    readonly onSelect: () => void;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.label);
            Text.fontSize(13);
            Text.fontColor(this.danger ? theme.p.warn : theme.p.text);
            Text.textAlign(TextAlign.Center);
            Text.layoutWeight(1);
            Text.height(38);
            Text.backgroundColor(theme.p.tintFaint);
            Text.borderRadius(10);
            Text.border({ width: 1, color: theme.p.hairline });
            Text.onClick((): void => {
                this.onSelect();
            });
        }, Text);
        Text.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("label" in params) {
            this.updateParam("label", params.label);
        }
        if ("danger" in params) {
            this.updateParam("danger", params.danger);
        }
        if ("onSelect" in params) {
            this.updateParam("onSelect", params.onSelect);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
export class BleView extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.tempParkUi = false;
        this.tempParkSync = (on: boolean): void => {
            this.tempParkUi = on;
        };
        this.tempActLock = true;
        this.tempActOff = false;
        this.tempActWindows = false;
        this.swNear = true;
        this.swFar = true;
        this.stepOff = true;
        this.stepWindows = true;
        this.lockOrder = 'lock';
        this.pocketOn = true;
        this.doorStartOn = false;
        this.unlockStartOn = false;
        this.powerMode = 'power';
        this.doorStartCmd = 'power';
        this.doorStartSrc = 'ble';
        this.doorStartStatus = '';
        this.microOnUi = false;
        this.microSchemeUi = 1;
        this.microAutoWinUi = true;
        this.microGateUi = -55;
        this.microGateText = '';
        this.microStatusUi = '';
        this.microNo010Ui = false;
        this.stateSubOnUi = true;
        this.brakePowerOnUi = false;
        this.brakeStatusUi = '';
        this.bgWifiOn = false;
        this.wifiNote = '';
        this.wifiBoundList = [];
        this.wifiShowList = false;
        this.wifiPickText = '';
        this.chargeOn = true;
        this.mediaOn = false;
        this.mediaStatus = '';
        this.mediaBound = '';
        this.mediaMac = '';
        this.mediaShowList = false;
        this.mediaPairs = [];
        this.wirelessStatus = '';
        this.inCarStatus = '';
        this.foldCtrl = true;
        this.foldSuppress = false;
        this.foldMag = false;
        this.foldBeacon = false;
        this.ctrlTab = 0;
        this.magU = false;
        this.magL = false;
        this.magJump = 200;
        this.magTemp = false;
        this.tempTag = '未开启';
        this.jumpNowText = '当前 200ms 跳变：--（碰一下磁铁看它冲到多少，门槛取它的一半左右）';
        this.magHintText = '';
        this.magDiagText = '';
        this.magText = '';
        this.magJumpText = '';
        this.magRssiText = '';
        this.magRssiBase = -75;
        this.legacyPhoneShow = false;
        this.legacyPhoneText = '';
        this.legacyPhoneHint = '';
        this.tempJumpText = '';
        this.tempMinText = '';
        this.bcnRssiText = '';
        this.magJumpBase = 0;
        this.tempJumpBase = 0;
        this.tempMinBase = 0;
        this.magColText = '--';
        this.magColIsNum = false;
        this.judgeColText = '—';
        this.beaconOnUi = false;
        this.cabinGuardUi = false;
        this.beaconText = '';
        this.beaconRows = [];
        this.scanRowsUi = [];
        this.bcnVer = 0;
        this.bcnDataVer = 0;
        this.editBcn = '';
        this.bcnScanBtn = '开始扫描';
        this.bcnHint = '';
        this.bcnTag = '0 个';
        this.newBcnMac = '';
        this.newBcnRole = 'in';
        this.newBcnMode = 'sup';
        this.newBcnRssi = -70;
        this.tipKey = '';
        this.tipTimer = -1;
        this.tipDownX = 0;
        this.tipDownY = 0;
        this.sheetOpen = false;
        this.foundList = [];
        this.foundSummary = '';
        this.rebind = false;
        this.boundMac = '';
        this.boundName = '';
        this.foundTimer = -1;
        this.pts = [];
        this.pullCursor = 0;
        this.lastPullAt = 0;
        this.cvSettings = new RenderingContextSettings(true);
        this.cv = new CanvasRenderingContext2D(this.cvSettings);
        this.cvW = 0;
        this.cvH = 0;
        this.timer = -1;
        this.drawTimer = -1;
        this.liveTimer = -1;
        this.lastPaintAt = 0;
        this.winSec = SCOPE_DEFAULT_WIN_SEC;
        this.viewEndAbs = -1;
        this.pinchBaseWin = SCOPE_DEFAULT_WIN_SEC;
        this.pinchFrac = 0.5;
        this.pinchAnchorT = 0;
        this.dragLine = 0;
        this.dragStartDb = 0;
        this.enterLive = -62;
        this.exitLive = -78;
        this.lastTapUp = 0;
        this.lastMediaUiAt = 0;
        this.scopeAlive = false;
        this.scopePausedAt = 0;
        this.panning = false;
        this.panStartX = 0;
        this.panStartEnd = 0;
        this.touchDownX = 0;
        this.touchDownY = 0;
        this.axisXC = 34;
        this.lifeWatcher = {
            onAppBg: (): void => {
                this.pauseScope();
            },
            onAppFg: (): void => {
                this.resumeScope();
            }
        };
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.tempParkUi = false;
        this.tempActLock = true;
        this.tempActOff = false;
        this.tempActWindows = false;
        this.swNear = true;
        this.swFar = true;
        this.stepOff = true;
        this.stepWindows = true;
        this.lockOrder = 'lock';
        this.pocketOn = true;
        this.doorStartOn = false;
        this.unlockStartOn = false;
        this.powerMode = 'power';
        this.doorStartCmd = 'power';
        this.doorStartSrc = 'ble';
        this.doorStartStatus = '';
        this.microOnUi = false;
        this.microSchemeUi = 1;
        this.microAutoWinUi = true;
        this.microGateUi = -55;
        this.microGateText = '';
        this.microStatusUi = '';
        this.microNo010Ui = false;
        this.stateSubOnUi = true;
        this.brakePowerOnUi = false;
        this.brakeStatusUi = '';
        this.bgWifiOn = false;
        this.wifiNote = '';
        this.wifiBoundList = [];
        this.wifiShowList = false;
        this.wifiPickText = '';
        this.chargeOn = true;
        this.mediaOn = false;
        this.mediaStatus = '';
        this.mediaBound = '';
        this.mediaMac = '';
        this.mediaShowList = false;
        this.mediaPairs = [];
        this.wirelessStatus = '';
        this.inCarStatus = '';
        this.foldCtrl = true;
        this.foldSuppress = false;
        this.foldMag = false;
        this.foldBeacon = false;
        this.ctrlTab = 0;
        this.magU = false;
        this.magL = false;
        this.magJump = 200;
        this.magTemp = false;
        this.tempTag = '未开启';
        this.jumpNowText = '当前 200ms 跳变：--（碰一下磁铁看它冲到多少，门槛取它的一半左右）';
        this.magHintText = '';
        this.magDiagText = '';
        this.magText = '';
        this.magJumpText = '';
        this.magRssiText = '';
        this.legacyPhoneShow = false;
        this.legacyPhoneText = '';
        this.legacyPhoneHint = '';
        this.tempJumpText = '';
        this.tempMinText = '';
        this.bcnRssiText = '';
        this.magColText = '--';
        this.magColIsNum = false;
        this.judgeColText = '—';
        this.beaconOnUi = false;
        this.cabinGuardUi = false;
        this.beaconText = '';
        this.beaconRows = [];
        this.scanRowsUi = [];
        this.bcnVer = 0;
        this.bcnDataVer = 0;
        this.editBcn = '';
        this.bcnScanBtn = '开始扫描';
        this.bcnHint = '';
        this.bcnTag = '0 个';
        this.newBcnMac = '';
        this.newBcnRole = 'in';
        this.newBcnMode = 'sup';
        this.newBcnRssi = -70;
        this.tipKey = '';
        this.sheetOpen = false;
        this.foundList = [];
        this.foundSummary = '';
        this.rebind = false;
        this.boundMac = '';
        this.boundName = '';
    }
    aboutToAppear(): void {
        store.init();
        // 阈值线画布内拖拽用的实时副本（拖动中改这里，松手才落盘 Preferences）
        this.enterLive = Preferences.enterThreshold();
        this.exitLive = Preferences.exitThreshold();
        this.loadCtrl();
        // ★★ 2026-11-16（用户：「将波形采样调整移动至调试与日志页面」）：
        //   参数卡连同 `loadTune()` 一起搬去 `feature/debug/TuneCard.ets`，本页不再读 AdvParams。
        // ★ 2026-11-03：临时下车的 UI 镜像 —— 守护进程会在走近解锁成功后自动关闭开关，
        //   这条广播必须翻到本页的滑块上（Toggle 的 isOn 普通绑定只在创建时生效，
        //   必须走 $$ 双向绑定的 @Local 才能被外部改值刷新，实测踩坑）。
        this.tempParkUi = store.tempParkOn;
        SettingsBus.watchTempPark(this.tempParkSync);
        // ★ 3.06.11：临停动作三枚胶囊的起手值（默认只勾锁车，与旧行为一致）。
        const tpActs: string[] = Preferences.tempParkActions();
        this.tempActLock = tpActs.indexOf('lock') >= 0;
        this.tempActOff = tpActs.indexOf('off') >= 0;
        this.tempActWindows = tpActs.indexOf('windows') >= 0;
        // ★ 3.06.11（用户：「删除洗车小憩模式」）：carWashUi / carWashSync 整对下线。
        // ★ fix80：绑定态快照（断开清空后由 boundMac/boundName 驱动刷新）
        this.boundMac = Preferences.bleTargetMac();
        this.boundName = Preferences.bleTargetName();
        // ★ 2026-11-12：先登记前后台订阅，再起波形 —— 否则「进页面后立刻退后台」
        //   这一拍收不到 onAppBg，两个定时器会一路空转到页面销毁。
        this.scopeAlive = true;
        UiLife.addWatcher(this.lifeWatcher);
        // ★ 3.06.14（对齐安卓 3.24.40）：进页一律回到「跟随现在」——
        //   上次误触留下的回看定格不许跨页残留（安卓 scopeViewEnd=0）。
        this.viewEndAbs = -1;
        this.startScope();
        // ★ 3.06.38（对齐安卓 `setScopeRate`）：示波器可见 ⇒ 磁力采样切 50Hz；离开本页回到 16Hz。
        //   安卓是「磁力示波器卡片可见」触发，本端波形卡就是本页最上面的常驻卡，等价。
        MagSense.setScopeRate(true);
        // ★ 2026-11-17：四个数值框的**文本副本**（见 @Local 区注释）。必须在这里按落盘值起手，
        //   否则首帧是空串，用户看不出当前生效值。
        this.magJumpText = String(Preferences.magJumpUt());
        this.magRssiText = String(Preferences.magTrigRssi());
        this.refreshMagRssiUi();
        // ★ 3.06.43（对齐安卓 3.24.22 / 3.24.75）：老钥匙「车主手机号」补填行。
        //   显隐 = 本车是老钥匙 **或** 车机已经 code=40 拒过号（拒号时即使族判定还没落地也要让填）。
        const kf = Preferences.resolveKeyFamily();
        this.legacyPhoneShow = kf.family === 'legacy' || Preferences.legacyPhonePending();
        this.legacyPhoneText = Preferences.legacyOwnerPhone();
        if (Preferences.legacyPhonePending()) {
            this.legacyPhoneHint = '车机拒了当前手机号（code=40）：这台车是老钥匙，只认「车主本人」号。' +
                '填 11 位并保存，会立刻催一次重连。';
        }
        else if (this.legacyPhoneText.length === 11) {
            this.legacyPhoneHint = '当前用这个号做 uid11 认证。改了就重新排队重连。';
        }
        else {
            this.legacyPhoneHint = '老钥匙车机只认车主本人手机号；扫码/登录带来的是授权账号的号，可能被拒（code=40）。';
        }
        this.tempJumpText = String(Preferences.tempJumpUt());
        this.tempMinText = String(Preferences.tempAwayMin());
    }
    aboutToDisappear(): void {
        // ★ 2026-11-12：先置死 + 摘订阅，再停定时器 —— 顺序反了的话，
        //   恰好在销毁过程中收到 onAppBg/onAppFg 会把这个页面又拉起来。
        this.scopeAlive = false;
        UiLife.removeWatcher(this.lifeWatcher);
        this.stopScope();
        // ★ 3.06.38：离开本页 ⇒ 磁力采样回常态 16Hz（判据状态不动，同安卓 `reregisterMag`）。
        MagSense.setScopeRate(false);
        // 长按说明的 400ms 计时器：页面销毁前必须收掉，否则回调会回来改一个已销毁的 @Local
        this.disarmTip();
        // 页面销毁前摘掉广播监听（懒构建会反复销毁重建，不摘会越积越多）
        SettingsBus.unwatchTempPark(this.tempParkSync);
        // 弹层开着就离开页面：收掉强制扫描，别让 LOW_LATENCY 扫在后台白耗电
        this.closePickerSheet();
    }
    /** 临时下车开关的 UI 镜像 + 广播同步（见 aboutToAppear 注释）。 */
    @Local
    tempParkUi: boolean;
    private tempParkSync;
    // ★ 3.06.11：临时下车的执行动作（可多选，锁车也可去；默认只勾「锁车」）。
    @Local
    tempActLock: boolean;
    @Local
    tempActOff: boolean;
    @Local
    tempActWindows: boolean;
    // ★ 3.06.11（用户：「删除洗车小憩模式」）：carWashUi / carWashSync 已随开关一起删除。
    // ══════════════ 控车设置（卡③）状态 ══════════════
    @Local
    swNear: boolean;
    @Local
    swFar: boolean;
    @Local
    stepOff: boolean; // 锁车动作：熄火
    @Local
    stepWindows: boolean; // 锁车动作：关车窗
    /** ★ 2026-11-16：锁车动作执行顺序 —— 'lock'（先锁车，默认）/ 'off'（先熄火）。 */
    @Local
    lockOrder: string;
    // ★ 2026-11-03：临时下车是一次性模式（走近解锁成功由守护进程自动关闭），
    //   状态统一放在 store.tempParkOn，本页不再单独缓存，否则开关会"关不上"。
    // ★★ 2026-11-14 晚：锁后兜底熄火改为波形采样调整里的毫秒值，本页不再持有开关/分钟状态。
    // ★ 2026-11-07（口袋遮挡补偿）：开关 / 仅解锁 / 固定补偿量 / 只读读数
    @Local
    pocketOn: boolean;
    // ★ 2026-11-07（拉门自动上电）：开关 / 拉门后发送的指令 / 判据来源
    @Local
    doorStartOn: boolean;
    // ★ 3.06.94（对齐安卓 3.26.262）：解锁上电开关 + 三种自动上电共用的「上电方式」。
    @Local
    unlockStartOn: boolean;
    @Local
    powerMode: string;
    @Local
    doorStartCmd: string;
    @Local
    doorStartSrc: string;
    // ★ 2026-11-15（用户：「拉门自动上电的注释与开门自动执行的开关不同步」）：
    //   那一行注释原来是直接在 build 里调 `DoorStartWatcher.statusText()` —— 静态方法，
    //   读的是偏好（`door_start_enable`），既不随开关重绘，也不随布防/到期变化，
    //   于是开关一拨、注释还停在进页面那一刻的旧值（还有"剩余 Ns"永远不走）。
    //   改成 @Local + 开关回调里立即赋值 + 2s 心跳跟一次。
    @Local
    doorStartStatus: string;
    // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`microOn` / `microChStatus` /
    //   `microEvents` / `microProbeStatus` / `capStatus` 五个 @Local 全部移除 —— 面板、通道读数、
    //   0x25 计数、原车实测都随功能下线，留着只会让 2s 刷新空转。
    // ★★★ 2026-11-24（微动板块移植）：按安卓 3.26.45 重建 —— 这次是"开关 + 方案 + 门槛 + 状态行"，
    //   没有旧版的 0x25 计数 / 原车实测（那些属于已经被证伪的 0x3D 判据，不复活）。
    @Local
    microOnUi: boolean;
    /** 1 = 0x28 被动 / 2 = 0x10 主动（真实生效值，`microNo010` 时会退化成 1）。 */
    @Local
    microSchemeUi: number;
    @Local
    microAutoWinUi: boolean;
    /** 门槛的 UI 镜像（真实生效值；输入框校验/文字颜色用）。 */
    @Local
    microGateUi: number;
    /** ★ 3.06.93：输入框文本（与触发跳变同策略：合法才落盘、失焦 clamp 回填）。 */
    @Local
    microGateText: string;
    /** 只读状态行：方案 / 通道剩 Ns / 收到几帧 0x28（由 2s 心跳重算）。 */
    @Local
    microStatusUi: string;
    /** 本车不支持 0x10（自动置位后方案 2 置灰，不允许选）。 */
    @Local
    microNo010Ui: boolean;
    /** 车况状态帧订阅（0x23/0x32/0x36）开关的 UI 镜像。 */
    @Local
    stateSubOnUi: boolean;
    // ★ 2026-11-25（用户：「加入刹车上电选项，指令发送 0xfa」）
    @Local
    brakePowerOnUi: boolean;
    @Local
    brakeStatusUi: string;
    // ★ 2026-11-15（用户：「删除趋势解锁、常连模式、后台停采」+「彻底拆掉停扫分支」）：
    //   后台停采的主开关 / 定时段 / 起止时刻 / 充电停扫与状态行全部下线；服务层停扫判定也
    //   整体拆除，这里只剩「车内抑制 · WiFi 证据」这一个开关（`BgScanPause.wifiOn()`）。
    @Local
    bgWifiOn: boolean;
    // ★ 3.06.11（用户：「wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）：
    //   名单重新回来，但口径升级 —— 多选 + 只比"绑定的这几张网"；空名单 = 任一张网都抑制。
    @Local
    wifiNote: string;
    /** 已绑定的 WiFi 名称（多选，CSV 落在 `incar_wifi_ssids`）。 */
    @Local
    wifiBoundList: string[];
    /** 选择面板是否展开（对照上方媒体蓝牙的 `mediaShowList`）。 */
    @Local
    wifiShowList: boolean;
    /** 手动输入的名称（面板里那一行 TextInput 的文本副本）。 */
    @Local
    wifiPickText: string;
    // ★ 2026-11-07 恢复：车内抑制（2026-11-15 三条证据：充电 / 媒体 / WiFi）
    /** ① 充电抑制（`incar_suppress_charge`）：车内充电命中 ⇒ 不自动解锁、不自动上锁。 */
    @Local
    chargeOn: boolean;
    /** ② 媒体抑制（`incar_suppress_media`）：还连着车机媒体蓝牙 ⇒ 不自动解锁、不自动上锁。 */
    @Local
    mediaOn: boolean;
    /** WiFi 抑制复用 `bgWifiOn`（同一个开关兼「连家庭 WiFi 停扫」，见 @Local 定义处）。 */
    /** 媒体抑制开关下方那行注释（★ 2026-11-15 起 = 纯连接态，与 WiFi 那条同构）。 */
    @Local
    mediaStatus: string;
    @Local
    mediaBound: string;
    /** ★ 已绑定的媒体 MAC 提成 @Local：直接写 MediaBtProbe.carMac() 不参与状态追踪，
     *  绑定后那一行不会重算 —— 会一直显示「请先在系统设置配对」的引导文案（真机实测踩到），
     *  与本页 fix80 的 boundMac 是同一个坑。 */
    @Local
    mediaMac: string;
    @Local
    mediaShowList: boolean;
    @Local
    mediaPairs: PairedBtDev[];
    /**
     * ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
     * 开关 + 状态读数。
     *
     * 读数必须是 @Local（与 mediaStatus 同一个坑）：`statusText()` 是静态方法，
     * 直接写在 build 里不参与追踪 —— 手机放上充电板后界面永远显示"未在无线充电"，
     * 用户会以为功能没生效。放进 2s 心跳里取值、变了才赋值。
     */
    // ★ 2026-11-15：`wirelessOn`（旧「车内判定」总开关）与 `mediaLockOn` 已删除 ——
    //   开关改成按证据分（充电 / 媒体 / WiFi），两方向共用；充电证据的细节读数留在 `wirelessStatus`。
    @Local
    wirelessStatus: string;
    /** 车内抑制主行读数（例如「车内充电抑制」），由 2s 心跳算好写入。 */
    @Local
    inCarStatus: string;
    @Local
    foldCtrl: boolean;
    // ★ 3.06.05（用户：「参考安卓源码，将老钥匙集成在账号与授权中」）：
    //   老钥匙的凭据状态/补救入口已整体搬到「我的 → 账号与授权」页的授权卡内（对齐安卓账户页
    //   「钥匙授权」卡：本机钥匙 / 钥匙类型 / 当前车机），蓝牙页只留四个板块，不再挂第五张卡。
    // ★ 2026-11-16：抑制/磁力/信标三张卡的折叠状态。与控车卡（foldCtrl 默认 true）相反，
    //   这三张默认**展开**：用户切板块的目的就是看内容，再让他多点一下展开是多余的一步。
    @Local
    foldSuppress: boolean;
    @Local
    foldMag: boolean;
    @Local
    foldBeacon: boolean;
    // ══════════════ ★ 2026-11-16 四板块（参考安卓 3.24.00 控车设置）══════════════
    /** 0=控车 1=抑制 2=磁力 3=信标（对应安卓标签组 走近/离开/抑制/磁力/信标 的前三合一）。 */
    @Local
    ctrlTab: number;
    // 磁力（安卓 MediaBtProbe 的两个触发开关 + InCarProbe 的跳变阈值）
    @Local
    magU: boolean;
    @Local
    magL: boolean;
    @Local
    magJump: number;
    @Local
    magTemp: boolean;
    /** 临时下车角标（安卓 `#ipTempTag`：「未开启」/「剩 mm:ss」），2s 一拍。 */
    @Local
    tempTag: string;
    /** 磁力页实时跳变行（安卓 `#magJumpNow`），500ms 一拍（对齐安卓 3.23.78 的轮询）。 */
    @Local
    jumpNowText: string;
    /** 磁力页互斥提示（安卓 `#magExclHint` 每秒按实际配置重算，这里 500ms 一拍）。 */
    @Local
    magHintText: string;
    /** 磁力页诊断行（安卓 `#magDiag`）。 */
    @Local
    magDiagText: string;
    /** 磁力读数（1s 一拍刷新：采样状态 + 实时跳变）。 */
    @Local
    magText: string;
    /**
     * ★ 2026-11-17（用户：「触发跳变 / 时长 / 信标门槛改了不知是否生效」）：
     *   四个数值框原先都是 `TextInput({ text: String(Preferences.xxx()) })` **单向表达式** +
     *   onChange 里「不合法就静默 return」。后果：
     *     · 敲进来的字符串不回填、越界输入（如 50、5000、-10）既不落盘也不纠正，用户无从判断；
     *     · 信标门槛更糟：合法值每敲一键就 `beaconRows = Preferences.beacons()` 重建列表，
     *       输入框被落盘值顶回去，表现就是「根本打不进去」。
     *   现在四框各自持有一个 @Local 文本，onChange 只同步文本 + 尝试落盘（不重建列表），
     *   **失焦/回车时统一 clamp、回填、toast 确认**。
     */
    @Local
    magJumpText: string;
    /** ★ 3.06.38（对齐安卓 3.24.72 `inMagTrigRssi`）：磁力手势的车机信号门槛文本。 */
    @Local
    magRssiText: string;
    /** ★ 3.06.93：获得焦点时的落盘基准（用来判断这次提交到底改没改）。 */
    private magRssiBase: number;
    /** ★ 3.06.43（对齐安卓 3.24.22/3.24.75）：老钥匙「车主手机号」补填 —— 显隐 / 文本 / 说明。 */
    @Local
    legacyPhoneShow: boolean;
    @Local
    legacyPhoneText: string;
    @Local
    legacyPhoneHint: string;
    @Local
    tempJumpText: string;
    @Local
    tempMinText: string;
    /** 正在编辑的那台信标的门槛文本（配 `editBcn` 用）。 */
    @Local
    bcnRssiText: string;
    /** 三个数值框「进编辑前的落盘值」—— 失焦时用它判断到底改没改，没改就不弹提示。 */
    private magJumpBase: number;
    private tempJumpBase: number;
    private tempMinBase: number;
    /**
     * ★ 2026-11-17（用户：「波形图下方的磁力值不变化」）：
     *   示波器三格里「信号格」的**下行磁力值**与「判定格」原先直接调 `MagSense.magNowUt()` /
     *   `BeaconSense.verdict()` —— 都是**非响应式**的静态方法调用，V2 不会把它们当依赖：
     *   只要 store 的 RSSI / 链路态没变，整个 statusCol 子树就不重建，磁力即使每 20ms 在采
     *   也永远停在首帧那个数上。这里落成 @Local 由 500ms 主节拍推送，采样在跑就会跟着变。
     *   （同一格的 RSSI 因为是 `store.rssiFilt` 的 @Trace，重算时机被拖到"磁力也变了才有机会"，一并治好。）
     */
    @Local
    magColText: string;
    /** 磁力行是否是真读数（决定「μT」单位显不显示，安卓 3.23.76 同一口径）。 */
    @Local
    magColIsNum: boolean;
    /** 判定格文案（信标判车内/车外，判不出退回链路状态）——同上，必须响应式。 */
    @Local
    judgeColText: string;
    // 信标
    @Local
    beaconOnUi: boolean;
    @Local
    cabinGuardUi: boolean;
    @Local
    beaconText: string;
    @Local
    beaconRows: BeaconItem[];
    /** ★ 2026-11-16（信标页对齐）：扫描列表（安卓 `ipPaintList`），2s 一拍刷新。 */
    @Local
    scanRowsUi: ScanRow[];
    /** 信标实时读数/扫描列表的重绘节拍（2s +1）。 */
    @Local
    bcnVer: number;
    /**
     * ★ 2026-11-17（用户：「信标门槛不可设置」· 二轮定位）：
     *   条目 `ForEach` 原来把**实时读数节拍** `bcnVer` 编进 key —— 每 500ms 整行销毁重建。
     *   更致命的是 key 里还编了 `editBcn`：`onFocus` 里把 `editBcn` 置成该台 MAC，
     *   key 从 `MAC#123` 变成 `MAC`，**ForEach 当场销毁这个刚拿到焦点的 TextInput**，
     *   焦点随即丢失 —— 也就是「点进去、还没输入就被弹出来」，怎么点都设不进去。
     *   现在拆成两条：
     *     · `bcnVer` 只做**属性级依赖**（读数/颜色表达式显式读它 → 重算文本，不重建节点）；
     *     · `bcnDataVer` 只在**结构变化**（增删信标、改车内/车外用途）时 +1 → 该重建才重建。
     */
    @Local
    bcnDataVer: number;
    /** 正在编辑门槛输入框的那台 MAC —— 非空时该行不随节拍重建，避免输入框被重置。 */
    @Local
    editBcn: string;
    /** 信标卡「开始扫描 / 停止扫描 · Ns」按钮文案（`testActive()` 非响应式，靠 500ms 节拍推）。
     *  ★ 2026-11-17：Ns 改成**已扫秒数**（正计时），对齐安卓 `scanSec`（原来是我们自己的倒计时）。 */
    @Local
    bcnScanBtn: string;
    /** 判据扫描状态行（安卓 `bcnBgHint`）—— 它读的是 Preferences/BeaconSense，必须落成状态才刷新。 */
    @Local
    bcnHint: string;
    /** 信标卡头角标（安卓 `#ipBcnTag`：`已关` ghost / `N 个`）。 */
    @Local
    bcnTag: string;
    @Local
    newBcnMac: string;
    @Local
    newBcnRole: string;
    @Local
    newBcnMode: string;
    @Local
    newBcnRssi: number;
    /**
     * ★ 2026-11-08（用户：「将波形采样调整中所有选项的注释调整为长按选项标题文字时在目前位置
     *   显示，松手即隐藏」）：
     *
     *   卡② 原来每个参数行下面挂一行 10fp 灰字说明，12 行加起来近半屏 —— 用户只看得见
     *   「输框在哪」，看不清「这一项是什么」。现在说明改成**长按参数名就地弹出**：
     *   `tipKey` = 正在显示说明的那一项（空 = 没有），松手立刻清空。
     *
     *   放在 popup 而不是页面里的浮层：popup 由系统按锚点自动选上/下方位、
     *   超出屏幕自动翻边，且**不占布局**——松手后下面的行不会跳一下。
     */
    @Local
    tipKey: string;
    /** 长按判定：按下 400ms 才算（短按/滚动都不该弹）。 */
    private tipTimer: number;
    private tipDownX: number;
    private tipDownY: number;
    // ══════════════ 选择蓝牙车机弹层状态 ══════════════
    @Local
    sheetOpen: boolean;
    @Local
    foundList: FoundDevice[];
    @Local
    foundSummary: string;
    /** ★ fix77：断开重绑模式 —— 点「断开」后进入，列表回到全量发现扫、显示「重新扫描」，
     *  绑定成功（chooseDevice）后退出。解决「断开后不能重新扫描绑定」。 */
    @Local
    rebind: boolean;
    /** ★ fix80：绑定态（MAC / 名称）提为 @Local —— 本页是 Tabs 常驻组件，
     *  build 首帧后不会自动重跑，直接 Text(Preferences.bleTargetMac()) 在
     *  「断开清空绑定」后不会刷新，界面会一直显示旧 MAC / 已绑定。 */
    @Local
    boundMac: string;
    @Local
    boundName: string;
    private foundTimer: number;
    private loadCtrl(): void {
        this.swNear = Preferences.autoNearEnabled();
        this.swFar = Preferences.autoFarEnabled();
        const steps: string = Preferences.lockStepsSel();
        this.stepOff = steps.indexOf('off') >= 0;
        this.stepWindows = steps.indexOf('windows') >= 0;
        this.lockOrder = Preferences.lockOrder();
        // ★ 2026-11-24（微动移植）：起手值一律读落盘（开关可能被别处/上次会话改过）
        this.microOnUi = Preferences.microOn();
        this.microSchemeUi = Preferences.microScheme();
        this.microAutoWinUi = Preferences.microAutoWin();
        this.microGateUi = Preferences.microRssiGate();
        this.microGateText = String(this.microGateUi);
        this.microNo010Ui = Preferences.microNo010();
        this.microStatusUi = MicroSwitch.statusText();
        this.stateSubOnUi = Preferences.stateSubOn();
        // ★ 2026-11-25 刹车上电（0xFA）
        this.brakePowerOnUi = Preferences.brakePowerOn();
        this.brakeStatusUi = MicroSwitch.brakeStatusText();
        // ★★ 2026-11-14 晚：锁后兜底熄火不再是本页开关 + 分钟，改由
        //   「调试与日志 → 波形采样调整 → 锁后兜底熄火(ms)」这一行负责（TuneCard 里读 AdvParams）。
        // ★ 2026-11-07：口袋遮挡补偿的真源（Preferences 键，与安卓 pocket.* 同名口径）
        this.pocketOn = PocketParams.enabled();
        this.doorStartOn = DoorStartWatcher.enabled();
        this.unlockStartOn = DoorStartWatcher.enabledUnlock();
        this.powerMode = DoorStartWatcher.cmd();
        this.doorStartStatus = DoorStartWatcher.statusText();
        this.doorStartCmd = DoorStartWatcher.cmd();
        this.doorStartSrc = DoorStartWatcher.src();
        // ★ 2026-11-15：后台停采整段下线，这里只保留「WiFi 抑制」那个开关、绑定名单与下方读数。
        this.bgWifiOn = BgScanPause.wifiOn();
        this.wifiNote = this.wifiNoteText();
        this.wifiBoundList = Preferences.inCarWifiSsids();
        this.chargeOn = Preferences.inCarSuppressChargeEnabled();
        this.mediaOn = Preferences.inCarSuppressMediaEnabled();
        this.mediaStatus = MediaBtProbe.linkText();
        this.mediaBound = MediaBtProbe.boundLabel();
        this.mediaMac = MediaBtProbe.carMac();
        // 充电证据的小字读数（挂在「充电抑制」开关下方）
        this.wirelessStatus = WirelessCharge.statusText();
        this.inCarStatus = InCarSuppress.statusText();
        // ★ 2026-11-16 四板块：磁力/信标当真源读一次（开关可能被别处改过）
        this.magU = Preferences.magTrigUnlock();
        this.magL = Preferences.magTrigLock();
        this.magJump = Preferences.magJumpUt();
        this.magTemp = Preferences.magTempOn();
        this.magText = MagSense.briefText();
        this.beaconOnUi = Preferences.beaconOn();
        this.cabinGuardUi = Preferences.cabinGuard();
        this.beaconRows = Preferences.beacons();
        this.beaconText = BeaconSense.statusText();
    }
    /**
     * 「WiFi 抑制」开关下方那行注释（★ 2026-11-15 用户：「仅读取手机是否连接WiFi，
     *   后面注释WiFi已连接」；★ 3.06.11 追加绑定名单口径）。
     * 三种形态：未连 / 已连且在名单内（命中）/ 已连但不在名单（不成立）。
     */
    private wifiNoteText(): string {
        const ssid: string = BgScanPause.currentSsid();
        if (ssid.length === 0) {
            return 'WiFi未连接（该条不成立）';
        }
        const bound: string[] = Preferences.inCarWifiSsids();
        if (bound.length === 0) {
            return 'WiFi已连接（' + ssid + '）· 未绑定名单 ⇒ 任一张网都抑制';
        }
        if (bound.indexOf(ssid) >= 0) {
            return 'WiFi已连接（' + ssid + '）· 在绑定名单内 ⇒ 命中';
        }
        return 'WiFi已连接（' + ssid + '）· 不在绑定名单 ⇒ 本条不成立';
    }
    // ★ 2026-11-11（用户：「删除按门把手/后备箱补解锁」）：`enterMicroChannel()` /
    //   `exitMicroChannel()` 两个手动通道按钮的处理函数一并删除。
    private persistLockSteps(): void {
        const parts: string[] = [];
        if (this.stepOff) {
            parts.push('off');
        }
        if (this.stepWindows) {
            parts.push('windows');
        }
        Preferences.setLockStepsSel(parts.join(','));
    }
    /** ★ 2026-11-16：执行顺序落盘（'lock' 先锁车 / 'off' 先熄火）。 */
    private persistLockOrder(): void {
        Preferences.setLockOrder(this.lockOrder);
    }
    /** ★ 3.06.11 / 3.06.12：临停执行动作落盘（三枚全不勾 ⇒ 落盘空串 = 离开什么都不执行）。 */
    private persistTempAct(): void {
        const parts: string[] = [];
        if (this.tempActLock) {
            parts.push('lock');
        }
        if (this.tempActOff) {
            parts.push('off');
        }
        if (this.tempActWindows) {
            parts.push('windows');
        }
        Preferences.setTempParkActionsSel(parts.join(','));
    }
    // ══════════════ 选择蓝牙车机弹层（对齐 H5 #sheetBlePick）══════════════
    /** 立即连接：启动守护 + 打开弹层 + 强制发现扫（对齐 H5 btnBleConn）。 */
    private connectPick(): void {
        promptAction.showToast({ message: '正在启动蓝牙守护…', duration: 1500 });
        // ★ fix77：ensureStarted 遇 userStopped（点过「断开」）会直接 return，
        //   导致断开后点「立即连接」毫无反应 → 波形不采样、列表空。
        //   改用 restartFromUser：复位停止标志并强制重建扫描栈。
        BleDaemon.restartFromUser();
        this.openPickerSheet();
    }
    private openPickerSheet(): void {
        this.sheetOpen = true;
        // ★ fix77：重绑模式强制全量扫
        BleDaemon.openPicker(this.rebind);
        this.refreshFound();
        if (this.foundTimer < 0) {
            // 700ms 一刷：比设备广播周期(1s 左右)略快，条目及时出现又不刷屏
            this.foundTimer = setInterval((): void => {
                this.refreshFound();
            }, 700) as number;
        }
    }
    private closePickerSheet(): void {
        this.sheetOpen = false;
        if (this.foundTimer >= 0) {
            clearInterval(this.foundTimer);
            this.foundTimer = -1;
        }
        BleDaemon.closePicker();
    }
    /** 已绑定=只看本车；未绑定=全量发现列表（与 BlePage 同口径）。 */
    private refreshFound(): void {
        // ★ 2026-11-03：车机名可能被扫描自愈回填（FoundDevices.backfillBoundName），
        //   每次刷列表都重读一次，界面不会停在旧名字/空名字上。
        this.boundName = Preferences.bleTargetName();
        // ★ fix77：断开重绑模式 → 与未绑定同口径，回到全量发现列表
        if (this.rebind) {
            this.foundList = FoundDevices.list();
            this.foundSummary = FoundDevices.summary();
            return;
        }
        const bound: string = this.boundMac.trim().toUpperCase().replace(/:/g, '');
        if (bound.length > 0) {
            this.foundList = FoundDevices.list().filter((d: FoundDevice): boolean => d.mac.toUpperCase().replace(/:/g, '') === bound);
            // ★ fix80（用户：「没有配对蓝牙，为什么显示已配对？」）：口径纠正——
            //   App 判定依据是 Preferences 里记住的目标 MAC（App 侧绑定），
            //   控车走 BLE GATT + DK 认证，不做系统级配对（bond），系统蓝牙设置里
            //   本来就不会有记录 ⇒ 文案统一「已配对」→「已绑定」，不再误导。
            const nm: string = this.boundName;
            // ★ fix87（用户：「蓝牙已绑定，显示等待车机广播，采不到样」）：
            //   原来只要发现列表为空就写「等待本车广播」，可**已连上车机时扫描本来就停了**
            //   （列表必然为空），于是"已连接"和"等待广播"同时出现，自相矛盾还误导排查。
            //   现在按链路真实状态分三档：列表有货 → 已绑定；已认证连接 → 已连接；
            //   两者都没有才是真的在等广播。
            if (this.foundList.length > 0) {
                this.foundSummary = '已绑定 1 台车机' + (nm.length > 0 ? '（' + nm + '）' : '') +
                    '，指令走已认证蓝牙通道';
            }
            else if (store.handshakeVerified) {
                this.foundSummary = '已绑定' + (nm.length > 0 ? '（' + nm + '）' : '') +
                    '，链路已连接（连上后不再扫描，波形走连接信号）';
            }
            else {
                // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
                //   名称缺失时不再回退 MAC，统一走「本车车机」兜底。
                this.foundSummary = '已绑定 ' + (nm.length > 0 ? nm : '本车车机') +
                    '，正在监听本车广播…（车机休眠 / 超出范围时不广播）';
            }
            // ★ 3.06.27：绑定摘要补一句真身/发射器台账（BLE5 车"每 10~20 秒换地址"看得见，
            //   免得用户误判成"车机没广播"）。仅真身已认出来时才追加，老车界面不变。
            const em: string = CarEmitter.summary();
            if (em.indexOf('真身 ') === 0) {
                this.foundSummary = this.foundSummary + '｜' + em;
            }
            return;
        }
        this.foundList = FoundDevices.list();
        this.foundSummary = FoundDevices.summary();
    }
    /** 点一台设备 → 绑定 + 立即连接（对齐 H5 列表点选）。 */
    private async chooseDevice(d: FoundDevice): Promise<void> {
        const label: string = d.name.length > 0 ? d.name : (d.isByd ? 'BYD 车机' : '未知设备');
        const ok: boolean = await BleDaemon.bindDevice(d.mac, label);
        if (!ok) {
            promptAction.showToast({ message: '无法绑定该设备：标识 ' + d.mac + ' 不可用', duration: 2000 });
            return;
        }
        promptAction.showToast({ message: '已选 ' + label + '，正在连接…', duration: 1800 });
        this.rebind = false; // ★ fix77：绑定成功，退出重绑模式
        // ★ fix80：绑定态快照同步（弹层摘要 / MAC 徽标据此刷新）
        this.boundMac = Preferences.bleTargetMac();
        this.boundName = Preferences.bleTargetName();
        this.closePickerSheet();
    }
    /** 弹层「断开」：停守护 + **强制清除配对信息**，随后列表回到全量发现扫。
     *
     *  ★ fix80（用户：「点断开强制清除配对信息，重新配对」）：旧实现只停守护、
     *    保留绑定 MAC，于是断开后仍显示「已绑定 XXX」，选车列表也还带着上一台
     *    的痕迹。现在改硬解绑：清 MAC / 名称 / 旧车机 DK 会话号，
     *    弹层立刻回到未绑定全量发现，必须重新扫描选车才算重新配对。
     *    （钥匙授权令牌不动 —— 那是账号级授权，换车重绑还要用。）
     */
    private disconnectInSheet(): void {
        BleDaemon.stop();
        BleDaemon.unbind().then((): void => {
            // ★ fix80：清空后 @Local 归零 → 弹层摘要/MAC 徽标/重扫入口同步刷新
            this.boundMac = '';
            this.boundName = '';
            this.foundList = [];
            this.foundSummary = '';
            // ★ fix77 的重绑模式保留：清空后天然是全量口径，rebind 让「重新扫描」常显
            this.rebind = true;
            this.refreshFound();
            // 守护刚被 stop（userStopped），拉起来 + 强制全量扫，用户当场就能挑
            BleDaemon.rescanForPicker();
            promptAction.showToast({ message: '已清除配对信息，请重新扫描选择车机', duration: 2200 });
        });
    }
    /** 弹层「重新扫描」（未绑定模式显示）：重启一轮强制发现扫。 */
    private rescan(): void {
        // ★ fix77：restartFromUser 复活守护后再全量扫（stop 过也能扫）
        BleDaemon.rescanForPicker();
        this.refreshFound();
    }
    private distLabel(rssi: number): string {
        if (rssi >= -60) {
            return '很近';
        }
        if (rssi >= -72) {
            return '较近';
        }
        if (rssi >= -85) {
            return '中等';
        }
        if (rssi >= -95) {
            return '较远';
        }
        return '极弱';
    }
    /**
     * ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
     *   列表项名称取值的统一口径：
     *     ① 本次扫描拿到的广播名（最准，车机改名了也能跟上）
     *     ② 绑定时落盘的名称（车机休眠/不广播名称时兜底）
     *     ③ 「比亚迪车机」/「未命名设备」
     *   永远不回退成 MAC —— 地址对用户没有意义。
     */
    private deviceName(d: FoundDevice): string {
        if (d.name.length > 0) {
            return d.name;
        }
        if (this.isBoundMac(d.mac) && this.boundName.length > 0) {
            return this.boundName;
        }
        return d.isByd ? '比亚迪车机' : '未命名设备';
    }
    /** 这条 MAC 是不是当前已绑定的本车（忽略大小写与冒号差异）。 */
    private isBoundMac(mac: string): boolean {
        const b: string = this.boundMac.trim().toUpperCase().replace(/:/g, '');
        if (b.length === 0) {
            return false;
        }
        return mac.trim().toUpperCase().replace(/:/g, '') === b;
    }
    // ══════════════ 页面骨架 ══════════════
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create();
            Stack.width('100%');
            Stack.height('100%');
            Stack.onTouch((e?: TouchEvent): void => {
                if (e?.type === TouchType.Up) {
                    // ★ 在「点击结束」时失焦：若这次点击落在输入框上，up 已被输入框的
                    //   stopPropagation 拦住到不了这里，刚获的焦点不会被误清；
                    //   落在外部则到这里 clearFocus → 触发 onBlur 保存 + 收键盘。
                    //   （实测获焦发生在 down 阶段，down 时 clearFocus 会把刚获的焦清掉，故必须用 Up。）
                    this.getUIContext().getFocusController().clearFocus();
                }
            });
            Stack.bindSheet({ value: this.sheetOpen, changeEvent: newValue => { this.sheetOpen = newValue; } }, { builder: () => {
                    this.pickerSheet.call(this);
                } }, {
                height: 620,
                dragBar: true,
                backgroundColor: theme.p.card,
                onDisappear: (): void => {
                    // 下滑关闭 / chooseDevice 关闭都收口到同一处（幂等）
                    if (this.foundTimer >= 0) {
                        clearInterval(this.foundTimer);
                        this.foundTimer = -1;
                    }
                    BleDaemon.closePicker();
                }
            });
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.scrollBar(BarState.Off);
            Scroll.align(Alignment.Top);
            Scroll.width('100%');
            Scroll.height('100%');
            Scroll.backgroundColor(Color.Transparent);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.l });
            Column.width('100%');
            Column.padding({ left: SP.page, right: SP.page, top: 0, bottom: 104 });
        }, Column);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ fix120：标题行与车辆页同位（y=140 起），四页统一。
                    // ★ 2026-11-12：标题文字改成本页名（用户要求，不再跟随车型名）。
                    ModelTitle(this, { text: '蓝牙控车' }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 975, col: 11 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            text: '蓝牙控车'
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        text: '蓝牙控车'
                    });
                }
            }, { name: "ModelTitle" });
        }
        this.scopeCard.bind(this)();
        // ★ 2026-11-16（用户：「只需分为控车、抑制、磁力、信标四个板块」）：
        //   波形卡常驻顶部（安卓示波器也常驻），下面只切四张设置卡。
        this.boardTabs.bind(this)();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.ctrlTab === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.ctrlCard.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.ctrlTab === 1) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.suppressCard.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.ctrlTab === 2) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.magCard.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.ctrlTab === 3) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.beaconCard.bind(this)();
                });
            }
            // ★ 2026-11-11（用户：「删除 0x3D 位活动诊断」）：卡④ `diag3dCard()` 已下线。
            //   位标定五轮实车实验早已完成、结论写进正文注释，面板剩下的只是"日常复核"——
            //   而它的用途（开一扇窗看是不是 1→2）用首页车况胶囊就能代替。
            //   `Frame3dProbe` 本体**保留**：控车校验（`DkCarController`）和门位判据还在用它。
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Column.pop();
        Scroll.pop();
        Stack.pop();
    }
    // ══════════════ 卡① 示波器 ══════════════
    scopeCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 标题行：蓝牙信号波形 + 右侧 MAC 徽标（H5 #scopeMac：st.mac ?? '未绑定'）
            Row.create();
            // 标题行：蓝牙信号波形 + 右侧 MAC 徽标（H5 #scopeMac：st.mac ?? '未绑定'）
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('蓝牙信号波形');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-22（用户：「蓝牙信号波形后面仅显示已绑定车机，直接与安卓对齐，显示已绑定的蓝牙地址」）：
            //   改回显示**已绑定的蓝牙地址（MAC）** —— 安卓 `index.html` L766 `#scopeMac` +
            //   `app.js` L7995 `scopeSetTxt('scopeMac', st.mac ? String(st.mac) : '未绑定')`，
            //   未绑定时同样写「未绑定」。2026-11-03「不要写 MAC」的口径就此只在其他页面保留。
            Text.create(this.boundMac.length > 0 ? this.boundMac : '未绑定');
            // ★ 2026-11-22（用户：「蓝牙信号波形后面仅显示已绑定车机，直接与安卓对齐，显示已绑定的蓝牙地址」）：
            //   改回显示**已绑定的蓝牙地址（MAC）** —— 安卓 `index.html` L766 `#scopeMac` +
            //   `app.js` L7995 `scopeSetTxt('scopeMac', st.mac ? String(st.mac) : '未绑定')`，
            //   未绑定时同样写「未绑定」。2026-11-03「不要写 MAC」的口径就此只在其他页面保留。
            Text.fontSize(FS.cap);
            // ★ 2026-11-22（用户：「蓝牙信号波形后面仅显示已绑定车机，直接与安卓对齐，显示已绑定的蓝牙地址」）：
            //   改回显示**已绑定的蓝牙地址（MAC）** —— 安卓 `index.html` L766 `#scopeMac` +
            //   `app.js` L7995 `scopeSetTxt('scopeMac', st.mac ? String(st.mac) : '未绑定')`，
            //   未绑定时同样写「未绑定」。2026-11-03「不要写 MAC」的口径就此只在其他页面保留。
            Text.fontColor(theme.p.accent);
        }, Text);
        // ★ 2026-11-22（用户：「蓝牙信号波形后面仅显示已绑定车机，直接与安卓对齐，显示已绑定的蓝牙地址」）：
        //   改回显示**已绑定的蓝牙地址（MAC）** —— 安卓 `index.html` L766 `#scopeMac` +
        //   `app.js` L7995 `scopeSetTxt('scopeMac', st.mac ? String(st.mac) : '未绑定')`，
        //   未绑定时同样写「未绑定」。2026-11-03「不要写 MAC」的口径就此只在其他页面保留。
        Text.pop();
        // 标题行：蓝牙信号波形 + 右侧 MAC 徽标（H5 #scopeMac：st.mac ?? '未绑定'）
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ fix77：守护未运行时波形必然不采样（没有扫描就没有 RSSI）——
            //   给一行明确提示，用户不用猜「为什么不画线」。
            // ★ 2026-11-05（用户：「删除蓝牙信号波形卡片中的暂无信号样本…」）：
            //   「暂无信号样本 · <原因>」那一行整条删除（含 dryHint 的原因分诊），
            //   守护在跑但还没采到样时，波形区就是空的，不再额外压一行黄字。
            if (!store.daemonRunning) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('守护未运行 · 波形不采样 —— 点下方「立即连接」启动扫描');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.warn);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.create();
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.width('100%');
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.padding(6);
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.borderRadius(RAD.m);
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.backgroundColor(theme.p.well);
            // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
            // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
            Column.border({ width: 1, color: '#292AD4EE' });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Canvas.create(this.cv);
            Canvas.width('100%');
            Canvas.height(140);
            Canvas.borderRadius(8);
            Canvas.onAreaChange((o: Area, n: Area): void => {
                this.cvW = Number(n.width);
                this.cvH = Number(n.height);
                this.paint();
            });
            Canvas.onReady((): void => {
                this.paint();
            });
            Canvas.onTouch((e: TouchEvent): void => {
                if (e.type === TouchType.Down) {
                    tabsCtl.swipe(false);
                    this.panning = false;
                    const p0: TouchObject | undefined = e.touches.length > 0 ? e.touches[0] : undefined;
                    this.touchDownX = p0 !== undefined ? p0.x : 0;
                    this.touchDownY = p0 !== undefined ? p0.y : 0;
                    return;
                }
                if (e.type === TouchType.Move) {
                    const p: TouchObject | undefined = e.touches.length > 0 ? e.touches[0] : undefined;
                    if (p === undefined || e.touches.length > 1) {
                        return; // 双指交给 PinchGesture
                    }
                    const dx: number = p.x - this.touchDownX;
                    const dy: number = p.y - this.touchDownY;
                    // 长按已抓住阈值线（dragLine>0）时不抢平移；横向位移 >12 且横向为主才转平移
                    // （安卓 `initScopeGesture` ③④ 同一套判据）
                    if (this.dragLine === 0 && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
                        if (!this.panning) {
                            this.panning = true;
                            this.panStartX = p.x;
                            this.panStartEnd = this.curEndMs();
                        }
                        const f: number = (this.panStartX - p.x) / Math.max(1, this.plotW());
                        this.clampEnd(this.panStartEnd + f * (this.winSec * 1000));
                        this.paint();
                    }
                    return;
                }
                // Up / Cancel
                tabsCtl.swipe(true);
                this.panning = false;
                // 兜底落盘：长按抓线后无论走没走 Pan 的 onActionEnd，松手必定到这里。
                this.persistThresholds();
                // 自实现双击还原：两次抬起间隔 <300ms 即还原视图。
                const now: number = Date.now();
                if (e.type === TouchType.Up && now - this.lastTapUp < 300) {
                    this.resetView();
                    this.lastTapUp = 0;
                }
                else {
                    this.lastTapUp = now;
                }
            });
            globalThis.Gesture.create(GesturePriority.High);
            GestureGroup.create(GestureMode.Exclusive);
            PinchGesture.create({ fingers: 2 });
            PinchGesture.onActionStart((e: GestureEvent): void => {
                this.pinchBaseWin = this.winSec;
                // ★ 对齐安卓：锚点 = 双指中点下那一刻，缩放时那一刻不动
                const fl = e.fingerList;
                if (fl.length >= 2) {
                    const midX: number = (fl[0].localX + fl[1].localX) / 2;
                    const frac: number = Math.max(0, Math.min(1, (midX - this.axisXC) / Math.max(1, this.cvW - this.axisXC)));
                    this.pinchFrac = frac;
                    this.pinchAnchorT = this.curEndMs() - (1 - frac) * (this.winSec * 1000);
                }
            });
            PinchGesture.onActionUpdate((e: GestureEvent): void => {
                this.zoomTo(this.pinchBaseWin / e.scale);
                this.clampEnd(this.pinchAnchorT + (1 - this.pinchFrac) * (this.winSec * 1000));
                this.paint();
            });
            PinchGesture.pop();
            GestureGroup.create(GestureMode.Sequence);
            LongPressGesture.create({ repeat: false, duration: 350 });
            LongPressGesture.onAction((e: GestureEvent): void => {
                this.grabLine(e);
            });
            LongPressGesture.onActionEnd((): void => {
                this.persistThresholds();
            });
            LongPressGesture.pop();
            PanGesture.create({ fingers: 1, distance: 5 });
            PanGesture.onActionStart((): void => {
                this.dragStartDb = this.dragLine === 1 ? this.enterLive : this.exitLive;
            });
            PanGesture.onActionUpdate((e: GestureEvent): void => {
                this.dragThreshold(e.offsetY);
            });
            PanGesture.onActionEnd((): void => {
                this.persistThresholds();
            });
            PanGesture.pop();
            GestureGroup.pop();
            TapGesture.create({ count: 2 });
            TapGesture.onAction((): void => {
                this.resetView();
            });
            TapGesture.pop();
            GestureGroup.pop();
            globalThis.Gesture.pop();
        }, Canvas);
        Canvas.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 图例胶囊（H5 `.scope-legend` 胶囊，逐条对齐安卓 3.24.00 `index.html` L761-774）
            // ★ 2026-11-17（用户：「按安卓 3.24.00 复核」）：文案与色块形状都照安卓 ——
            //   采样的两条是**圆点**（安卓盖的是 6px 圆，不是横线），阈值两条才是线（离开那条虚线）。
            Row.create({ space: 6 });
            // 图例胶囊（H5 `.scope-legend` 胶囊，逐条对齐安卓 3.24.00 `index.html` L761-774）
            // ★ 2026-11-17（用户：「按安卓 3.24.00 复核」）：文案与色块形状都照安卓 ——
            //   采样的两条是**圆点**（安卓盖的是 6px 圆，不是横线），阈值两条才是线（离开那条虚线）。
            Row.width('100%');
            // 图例胶囊（H5 `.scope-legend` 胶囊，逐条对齐安卓 3.24.00 `index.html` L761-774）
            // ★ 2026-11-17（用户：「按安卓 3.24.00 复核」）：文案与色块形状都照安卓 ——
            //   采样的两条是**圆点**（安卓盖的是 6px 圆，不是横线），阈值两条才是线（离开那条虚线）。
            Row.margin({ top: 4 });
        }, Row);
        this.lgChip.bind(this)('采样点', '#D996B4DC', false, true);
        this.lgChip.bind(this)('判定曲线', '#F23B9EFF', false, false);
        this.lgChip.bind(this)('进入阈值', '#E63FD07F', false, false);
        this.lgChip.bind(this)('离开阈值', '#E6FFB454', true, false);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-16（B5）：车外增强信标（橙点）——安卓 `lgBcn` 无帧即 hidden，
            //   本端同样只在"这一屏真有橙点"时才出现（看 pts 里的 boost 读数）。
            if (this.boostLegendOn(this.bcnVer)) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.lgChip.bind(this)('车外信标', '#F2FF9F40', false, true);
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // 图例胶囊（H5 `.scope-legend` 胶囊，逐条对齐安卓 3.24.00 `index.html` L761-774）
        // ★ 2026-11-17（用户：「按安卓 3.24.00 复核」）：文案与色块形状都照安卓 ——
        //   采样的两条是**圆点**（安卓盖的是 6px 圆，不是横线），阈值两条才是线（离开那条虚线）。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 操作提示（H5 .scope-hint 原文）
            Text.create('双指缩放 15 秒 ~ 10 分钟 · 单指左右拖动看历史 · 双击还原 · 长按 绿/橙 阈值线上下拖动设定');
            // 操作提示（H5 .scope-hint 原文）
            Text.fontSize(10);
            // 操作提示（H5 .scope-hint 原文）
            Text.lineHeight(15);
            // 操作提示（H5 .scope-hint 原文）
            Text.fontColor(theme.p.textDim);
            // 操作提示（H5 .scope-hint 原文）
            Text.opacity(0.85);
            // 操作提示（H5 .scope-hint 原文）
            Text.width('100%');
            // 操作提示（H5 .scope-hint 原文）
            Text.margin({ top: 8 });
        }, Text);
        // 操作提示（H5 .scope-hint 原文）
        Text.pop();
        // 仪表屏容器（H5 .scope-chart：描边+渐变底，画布 140 高；
        // 几何对齐安卓：左轴按「-100」字宽反推（不再写死 34px）/ 底轴 16px / 量程 -20~-110）
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 三列实时状态（连接 / 信号 / 判定，H5 .scope-live）
            // ★ fix94（用户：「蓝牙界面的连接状态、信号值、判定状态显示不准确」）：
            //   旧写法 this.statusCol('信号', store.rssiFilt + ' dBm') —— 值在调用处算好、
            //   按值传进 @Builder。ArkUI V2 里 @Builder 的**值参数不是响应式的**：
            //   文本节点捕获的是创建时那个字符串，@Trace 变化不会重算（这正是现场
            //   「波形在动、三个数字钉死不动」的原因）。现在只传常量「列号」，
            //   文案与配色都在 builder 内部现读 store，刷新闭包才真正依赖到状态。
            Row.create();
            // 三列实时状态（连接 / 信号 / 判定，H5 .scope-live）
            // ★ fix94（用户：「蓝牙界面的连接状态、信号值、判定状态显示不准确」）：
            //   旧写法 this.statusCol('信号', store.rssiFilt + ' dBm') —— 值在调用处算好、
            //   按值传进 @Builder。ArkUI V2 里 @Builder 的**值参数不是响应式的**：
            //   文本节点捕获的是创建时那个字符串，@Trace 变化不会重算（这正是现场
            //   「波形在动、三个数字钉死不动」的原因）。现在只传常量「列号」，
            //   文案与配色都在 builder 内部现读 store，刷新闭包才真正依赖到状态。
            Row.width('100%');
            // 三列实时状态（连接 / 信号 / 判定，H5 .scope-live）
            // ★ fix94（用户：「蓝牙界面的连接状态、信号值、判定状态显示不准确」）：
            //   旧写法 this.statusCol('信号', store.rssiFilt + ' dBm') —— 值在调用处算好、
            //   按值传进 @Builder。ArkUI V2 里 @Builder 的**值参数不是响应式的**：
            //   文本节点捕获的是创建时那个字符串，@Trace 变化不会重算（这正是现场
            //   「波形在动、三个数字钉死不动」的原因）。现在只传常量「列号」，
            //   文案与配色都在 builder 内部现读 store，刷新闭包才真正依赖到状态。
            Row.margin({ top: SP.s });
        }, Row);
        this.statusCol.bind(this)(0);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.vertical(true);
            Divider.height(30);
            Divider.color(theme.p.hairline);
        }, Divider);
        this.statusCol.bind(this)(1);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.vertical(true);
            Divider.height(30);
            Divider.color(theme.p.hairline);
        }, Divider);
        this.statusCol.bind(this)(2);
        // 三列实时状态（连接 / 信号 / 判定，H5 .scope-live）
        // ★ fix94（用户：「蓝牙界面的连接状态、信号值、判定状态显示不准确」）：
        //   旧写法 this.statusCol('信号', store.rssiFilt + ' dBm') —— 值在调用处算好、
        //   按值传进 @Builder。ArkUI V2 里 @Builder 的**值参数不是响应式的**：
        //   文本节点捕获的是创建时那个字符串，@Trace 变化不会重算（这正是现场
        //   「波形在动、三个数字钉死不动」的原因）。现在只传常量「列号」，
        //   文案与配色都在 builder 内部现读 store，刷新闭包才真正依赖到状态。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.create('立即连接');
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.fontSize(FS.sub);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.fontWeight(FontWeight.Bold);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.fontColor(theme.p.onAccent);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.textAlign(TextAlign.Center);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.width('100%');
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.padding({ top: 13, bottom: 13 });
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.borderRadius(16);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.backgroundColor(theme.p.accent);
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.margin({ top: 10 });
            // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
            Text.onClick((): void => {
                this.connectPick();
            });
        }, Text);
        // 「立即连接」（H5 btnBleConn：主按钮，点按弹选择车机层）
        Text.pop();
        Column.pop();
    }
    /**
     * 图例里「车外信标」这一条出不出 —— 对齐安卓 3.24.00 `app.js` L7373-7377：
     *   安卓扫一遍 `scopeBuf` 找 `bcn`（0 = 这一拍没有信标读数），一个有就显示图例，
     *   一个都没有就 `display:none`，**不按"配了几个增强信标"来判断**（配了但今天没帧，
     *   橙点一个都没有，图例挂着只会让人以为画漏了）。
     * `_tick` 只用来在表达式里建立对 `bcnVer`（500ms 节拍）的依赖，值本身不参与判断。
     */
    boostLegendOn(_tick: number): boolean {
        const pts: Array<ScopePoint> = this.pts;
        for (let i = 0; i < pts.length; i++) {
            const b: number = pts[i].boost;
            if (b >= -127 && b <= -1) {
                return true;
            }
        }
        return false;
    }
    /** 图例胶囊：色块 + 文字，等宽居中。`dot` = 画成圆点（采样类），否则画成线。 */
    lgChip(label: string, lineColor: string, dashed: boolean, dot: boolean, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 4 });
            Row.layoutWeight(1);
            Row.justifyContent(FlexAlign.Center);
            Row.padding({ top: 3, bottom: 3 });
            Row.backgroundColor(theme.p.tintFaint);
            Row.borderRadius(999);
            Row.border({ width: 1, color: theme.p.hairline });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (dot) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create();
                        Row.width(6);
                        Row.height(6);
                        Row.borderRadius(3);
                        Row.backgroundColor(lineColor);
                    }, Row);
                    Row.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(dashed ? '┄' : '━');
                        Text.fontSize(10);
                        Text.fontColor(lineColor);
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(10);
            Text.fontColor(theme.p.textDim);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /**
     * 三列状态的单列：**只留加粗值，不再带小灰标签**（2026-11-16 用户：「未连接上部的
     * 连接标题、信号标题、判定标题删除」—— 波形卡底部三格只报值，标题一律去掉）。
     * ★ fix94：只收「列号」常量（0 连接 / 1 信号 / 2 判定），文案与颜色在内部
     *   现读 store —— 这样 Text 的刷新闭包才真正依赖到 store 的 @Trace 字段。
     *   之前把算好的字符串按值传进来，V2 不会把它当依赖，数值永远停在首帧。
     */
    /**
     * 三列实时状态 —— **逐格对齐安卓 3.24.00 的 H5 `.scope-live`**：
     *   · 连接格：主文案 + **同格小字**（安卓 `scope-live-why`：此刻在抑制什么）；
     *   · 信号格：上行蓝牙「值 + dBm」，下行磁力「值 + μT」；磁力没在采时下行改写中文原因
     *     （安卓 `MAG_STOP_CN`：充电/WiFi/定时/下车/蓝牙/手动/车外/未开，单位并隐藏）；
     *   · 判定格：信标判得出就写「车内 / 车外」，判不出才退回链路状态（安卓 3.23.55）。
     * 三格的小标签（连接/信号/判定）已按用户要求删除（安卓 3.23.25 同一句话）。
     */
    statusCol(kind: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Center);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (kind === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.colConnMain());
                        Text.fontSize(FS.body);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor(this.colColor(0));
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                });
            }
            else if (kind === 1) {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: 3 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.colRssiVal());
                        Text.fontSize(FS.body);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor(this.colColor(1));
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.colRssiVal() !== '--') {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('dBm');
                                    Text.fontSize(FS.cap);
                                    Text.fontColor(theme.p.textDim);
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: 3 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.magColText);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.magColIsNum) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('μT');
                                    Text.fontSize(FS.cap);
                                    Text.fontColor(theme.p.textDim);
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    Row.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(2, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.judgeColText);
                        Text.fontSize(FS.body);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor(this.colColor(2));
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        Column.pop();
    }
    /** 连接格主文案（安卓 `scopeConn`：已直连 / 待命 / 未连接 / 守护未开）。 */
    private colConnMain(): string {
        if (!store.daemonRunning) {
            return '守护未开';
        }
        if (store.linkState === 2) {
            return '已直连';
        }
        return store.linkState === 1 ? '待命' : '未连接';
    }
    /**
     * ★ 3.06.15：`colConnWhy()` 已删除 —— 用户要求连接格下方那行抑制小字整行去掉
     *   （原对齐安卓 `scope-live-why` 的「充电抑制 / WiFi 抑制 / 媒体抑制」）。
     */
    /**
     * 信号格上行（蓝牙判定值）。对齐安卓 3.23.84：`rssiFilt` 是 null 或 **0** 都当"没有读数"
     *   —— 蓝牙 RSSI 不存在 0 dBm，那是哨兵；旧版把 0 当读数，界面写出一个「0」看着像满格。
     *   3.23.84 之后安卓这格也不再写「在线·无采样」，没数就是 `--`。
     */
    private colRssiVal(): string {
        if (!Number.isFinite(store.rssiFilt) || store.rssiFilt === 0) {
            return '--';
        }
        if (store.sampleAgeSec < 0 || store.sampleAgeSec > SAMPLE_STALE_SEC) {
            return '--';
        }
        return String(Math.round(store.rssiFilt));
    }
    // ★ 2026-11-17：`colMagVal()` / `colMagUnit()` 已删除 —— 它们由 500ms 主节拍写进
    //   `magColText` / `magColIsNum` 两个 @Local（静态方法调用不参与 V2 依赖，值是冻的）。
    /** 判定格：信标判得出才是「车内 / 车外」，判不出才退回链路状态（安卓 3.23.55）。 */
    private colJudgeText(): string {
        if (!store.daemonRunning) {
            return '—';
        }
        const v: string = BeaconSense.verdict();
        if (v === 'in') {
            return '车内';
        }
        if (v === 'out') {
            return '车外';
        }
        return store.proximity;
    }
    /** 三列配色：连接态/靠近绿、仅广播黄、断开与无样本灰。 */
    private colColor(kind: number): string {
        if (kind === 0) {
            if (store.linkState === 2) {
                return theme.p.ok;
            }
            return store.linkState === 1 ? theme.p.warn : theme.p.textDim;
        }
        if (kind === 1) {
            return this.colRssiVal() !== '--' ? theme.p.text : theme.p.textDim;
        }
        if (!store.daemonRunning) {
            return theme.p.textDim;
        }
        const v: string = BeaconSense.verdict();
        if (v === 'in') {
            return theme.p.ok;
        }
        if (v === 'out') {
            return theme.p.text;
        }
        return store.proximity === '靠近' ? theme.p.ok : theme.p.text;
    }
    /**
     * 长按开始计时（400ms 后弹出说明）。
     * 记下按下点：手指一挪（滚动页面、想点输入框）就作废，避免"滚着滚着弹一串气泡"。
     */
    private armTip(key: string, ev?: TouchEvent): void {
        if (ev !== undefined && ev.touches.length > 0) {
            this.tipDownX = ev.touches[0].x;
            this.tipDownY = ev.touches[0].y;
        }
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
        }
        this.tipTimer = setTimeout((): void => {
            this.tipTimer = -1;
            this.tipKey = key;
        }, 400);
    }
    /**
     * 控车设置版「按下」：与 `armTip` 同一套计时，只是把 key 集中起来便于复用。
     *
     * ★ 为什么不把气泡文案也塞进一个 @Local 再统一读（曾经这么写过）：
     *   popup 的 `message` 是**渲染那一刻**取值的，一旦文案存在共享状态里，
     *   某个 popup 收尾/重建时就会读到「别人」的文案 —— 真机出现过
     *   「松手瞬间闪出相邻那一项的说明」。现在每个 Text 的 bindPopup 直接绑自己
     *   builder 的 `msg` 参数（静态常量），锚点与文案永远同源。
     */
    private tipDown(key: string, ev?: TouchEvent): void {
        this.armTip(key, ev);
    }
    /** 按下后手指移动超过 14vp（≈196 平方）→ 不是长按，取消（已弹出的也一起收）。 */
    private tipMove(ev: TouchEvent): void {
        if (ev.touches.length === 0) {
            return;
        }
        if (this.tipTimer < 0 && this.tipKey.length === 0) {
            return;
        }
        const dx: number = ev.touches[0].x - this.tipDownX;
        const dy: number = ev.touches[0].y - this.tipDownY;
        if (dx * dx + dy * dy > 196) {
            this.disarmTip();
        }
    }
    /** 抬手/取消：计时器与气泡一起收掉（用户要求「松手即隐藏」）。 */
    private disarmTip(): void {
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
            this.tipTimer = -1;
        }
        if (this.tipKey.length > 0) {
            this.tipKey = '';
        }
    }
    // ══════════════ 卡③ 控车设置（折叠） ══════════════
    ctrlCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width('100%');
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.padding(SP.l);
            Row.onClick((): void => {
                this.foldCtrl = !this.foldCtrl;
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16：有了四板块标签条，卡片标题不能再叫「控车设置」（会与整页同名混淆），
            //   按用户口径统一为板块名。
            Text.create('控车');
            // ★ 2026-11-16：有了四板块标签条，卡片标题不能再叫「控车设置」（会与整页同名混淆），
            //   按用户口径统一为板块名。
            Text.fontSize(FS.h3);
            // ★ 2026-11-16：有了四板块标签条，卡片标题不能再叫「控车设置」（会与整页同名混淆），
            //   按用户口径统一为板块名。
            Text.fontColor(theme.p.text);
            // ★ 2026-11-16：有了四板块标签条，卡片标题不能再叫「控车设置」（会与整页同名混淆），
            //   按用户口径统一为板块名。
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        // ★ 2026-11-16：有了四板块标签条，卡片标题不能再叫「控车设置」（会与整页同名混淆），
        //   按用户口径统一为板块名。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('▾');
            Text.fontSize(14);
            Text.fontColor(theme.p.textDim);
            Text.opacity(0.55);
            Text.rotate({ angle: this.foldCtrl ? -90 : 0 });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!this.foldCtrl) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: 0 });
                        Column.width('100%');
                        Column.padding({ left: SP.l, right: SP.l, bottom: SP.l });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                        //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                        Text.create('长按任一选项名可就地查看该项说明，松手收起。');
                        // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                        //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                        Text.fontSize(10);
                        // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                        //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                        Text.fontColor(theme.p.textDim);
                        // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                        //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                        Text.width('100%');
                        // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                        //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                        Text.margin({ bottom: 2 });
                    }, Text);
                    // ★ 2026-11-08：说明全部收进「长按标题」气泡，所以卡片里已经没有一行灰字了 ——
                    //   这里必须把手势讲明白，否则用户会以为说明被删掉。
                    Text.pop();
                    // ★ 2026-11-08（用户：「当车辆处于启动状态时且 BLE 蓝牙还在连接状态下不执行自动解锁」）：
                    //   拦截条件必须写在开关的说明里 —— 否则「人在车里/车启动着却没解锁」会被当成故障。
                    //   ★ 2026-11-08 晚：说明从常驻灰字改成长按标题气泡（见 TIP_NEAR）。
                    this.switchRow.bind(this)('near', TIP_NEAR, '走近自动解锁', this.swNear, (on: boolean): void => {
                        this.swNear = on;
                        Preferences.setAutoNear(on);
                    });
                    // ★ 2026-11-07：判定口径变了就必须说清 —— 见 TIP_FAR（原来这行是常驻灰字）。
                    this.switchRow.bind(this)('far', TIP_FAR, '离开自动锁车', this.swFar, (on: boolean): void => {
                        this.swFar = on;
                        Preferences.setAutoFar(on);
                    });
                    // ★ 2026-11-16（四板块重构）：「口袋遮挡补偿」已搬到「抑制」板块
                    //   （它拦的是"揣兜后阈值要不要下移"，属于抑制类，不是控车动作）。
                    // ★★★ 2026-11-24（用户：「将安卓的微动版块移植到鸿蒙」）：
                    //   3.06.74 这里原本是「整段删除」的注释（2026-11-11 判死的是"用 0x3D 补解锁"那套
                    //   旧判据）。现在按安卓 3.26.45 现行版本重建：开关 + 两方案 + 关窗 + 信号门槛 + 状态行，
                    //   逻辑在 proximity/MicroSwitch.ts（文件头写了全部安全闸与已知差异）。
                    this.switchRow.bind(this)('micro', TIP_MICRO_ON, '微动解锁（碰门把手）', this.microOnUi, (on: boolean): void => {
                        this.microOnUi = on;
                        Preferences.setMicroOn(on).then((): void => { }).catch((): void => { });
                        this.microStatusUi = MicroSwitch.statusText();
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.microOnUi) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Row.create();
                                    Row.width('100%');
                                    Row.margin({ top: 8 });
                                }, Row);
                                this.tipText.bind(this)('microScheme', TIP_MICRO_SCHEME, '微动方案', 12, true);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Blank.create();
                                }, Blank);
                                Blank.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(this.microSchemeUi === 2 ? '0x10 主动' : '被动（0x23 触发）');
                                    Text.fontSize(11);
                                    Text.fontColor(theme.p.textDim);
                                }, Text);
                                Text.pop();
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Row.create({ space: 8 });
                                    Row.width('100%');
                                    Row.margin({ top: 8 });
                                }, Row);
                                {
                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                        if (isInitialRender) {
                                            let componentCall = new StepChip(this, {
                                                label: '方案1 · 被动',
                                                on: this.microSchemeUi === 1,
                                                onSelect: (): void => {
                                                    this.microSchemeUi = 1;
                                                    Preferences.setMicroScheme(1).then((): void => { }).catch((): void => { });
                                                    this.microStatusUi = MicroSwitch.statusText();
                                                }
                                            }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1570, col: 15 });
                                            ViewV2.create(componentCall);
                                            let paramsLambda = () => {
                                                return {
                                                    label: '方案1 · 被动',
                                                    on: this.microSchemeUi === 1,
                                                    onSelect: (): void => {
                                                        this.microSchemeUi = 1;
                                                        Preferences.setMicroScheme(1).then((): void => { }).catch((): void => { });
                                                        this.microStatusUi = MicroSwitch.statusText();
                                                    }
                                                };
                                            };
                                            componentCall.paramsGenerator_ = paramsLambda;
                                        }
                                        else {
                                            this.updateStateVarsOfChildByElmtId(elmtId, {
                                                label: '方案1 · 被动',
                                                on: this.microSchemeUi === 1,
                                                onSelect: (): void => {
                                                    this.microSchemeUi = 1;
                                                    Preferences.setMicroScheme(1).then((): void => { }).catch((): void => { });
                                                    this.microStatusUi = MicroSwitch.statusText();
                                                }
                                            });
                                        }
                                    }, { name: "StepChip" });
                                }
                                {
                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                        if (isInitialRender) {
                                            let componentCall = new StepChip(this, {
                                                label: '方案2 · 0x10 主动',
                                                on: this.microSchemeUi === 2,
                                                locked: this.microNo010Ui,
                                                onSelect: (): void => {
                                                    if (this.microNo010Ui) {
                                                        return;
                                                    }
                                                    this.microSchemeUi = 2;
                                                    Preferences.setMicroScheme(2).then((): void => { }).catch((): void => { });
                                                    this.microStatusUi = MicroSwitch.statusText();
                                                }
                                            }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1579, col: 15 });
                                            ViewV2.create(componentCall);
                                            let paramsLambda = () => {
                                                return {
                                                    label: '方案2 · 0x10 主动',
                                                    on: this.microSchemeUi === 2,
                                                    locked: this.microNo010Ui,
                                                    onSelect: (): void => {
                                                        if (this.microNo010Ui) {
                                                            return;
                                                        }
                                                        this.microSchemeUi = 2;
                                                        Preferences.setMicroScheme(2).then((): void => { }).catch((): void => { });
                                                        this.microStatusUi = MicroSwitch.statusText();
                                                    }
                                                };
                                            };
                                            componentCall.paramsGenerator_ = paramsLambda;
                                        }
                                        else {
                                            this.updateStateVarsOfChildByElmtId(elmtId, {
                                                label: '方案2 · 0x10 主动',
                                                on: this.microSchemeUi === 2,
                                                locked: this.microNo010Ui,
                                                onSelect: (): void => {
                                                    if (this.microNo010Ui) {
                                                        return;
                                                    }
                                                    this.microSchemeUi = 2;
                                                    Preferences.setMicroScheme(2).then((): void => { }).catch((): void => { });
                                                    this.microStatusUi = MicroSwitch.statusText();
                                                }
                                            });
                                        }
                                    }, { name: "StepChip" });
                                }
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    If.create();
                                    if (this.microNo010Ui) {
                                        this.ifElseBranchUpdateFunction(0, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create('⚠ 0x10 未获受理（点亮 ≤5s 被掐且该窗口从未收到 0x10 受理回执，连续 2 次）—— 方案 2 暂置灰。'
                                                    + '下次点亮只要收到 0x24E5 cmdEcho=0x10 code=1，会自动清除并恢复方案 2。');
                                                Text.fontSize(10);
                                                Text.fontColor(theme.p.warn);
                                                Text.width('100%');
                                                Text.margin({ top: 6 });
                                            }, Text);
                                            Text.pop();
                                        });
                                    }
                                    else {
                                        this.ifElseBranchUpdateFunction(1, () => {
                                        });
                                    }
                                }, If);
                                If.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    If.create();
                                    if (this.microSchemeUi === 2) {
                                        this.ifElseBranchUpdateFunction(0, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与磁力门槛/触发跳变同一套 ——
                                                //   标签（单位进括号）— Blank — 右侧 .tune-input 输入框。
                                                //   键盘类型用 Normal（`InputType.Number` 没有负号，敲 65 会被夹成 -40，
                                                //   这就是 11-25「门槛值不能修改」的原始病灶），inputFilter 只放行数字与减号。
                                                Row.create();
                                                // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与磁力门槛/触发跳变同一套 ——
                                                //   标签（单位进括号）— Blank — 右侧 .tune-input 输入框。
                                                //   键盘类型用 Normal（`InputType.Number` 没有负号，敲 65 会被夹成 -40，
                                                //   这就是 11-25「门槛值不能修改」的原始病灶），inputFilter 只放行数字与减号。
                                                Row.width('100%');
                                                // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与磁力门槛/触发跳变同一套 ——
                                                //   标签（单位进括号）— Blank — 右侧 .tune-input 输入框。
                                                //   键盘类型用 Normal（`InputType.Number` 没有负号，敲 65 会被夹成 -40，
                                                //   这就是 11-25「门槛值不能修改」的原始病灶），inputFilter 只放行数字与减号。
                                                Row.margin({ top: 6 });
                                            }, Row);
                                            this.tipText.bind(this)('microGate', TIP_MICRO_GATE, '通道信号门槛（dBm）', 14, true);
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Blank.create();
                                            }, Blank);
                                            Blank.pop();
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                TextInput.create({ text: this.microGateText });
                                                TextInput.type(InputType.Normal);
                                                TextInput.inputFilter('[0-9-]');
                                                TextInput.maxLength(3);
                                                TextInput.width(118);
                                                TextInput.height(36);
                                                TextInput.fontSize(14);
                                                TextInput.fontWeight(FontWeight.Medium);
                                                TextInput.fontColor(this.microGateUi === -40 ? theme.p.warn : '#FFFFFF');
                                                TextInput.textAlign(TextAlign.End);
                                                TextInput.backgroundColor(theme.p.tintFaint);
                                                TextInput.borderRadius(10);
                                                TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                                TextInput.onChange((vv: string): void => {
                                                    this.microGateText = vv;
                                                    this.applyMicroGateInput(vv);
                                                });
                                                TextInput.onSubmit((): void => {
                                                    this.commitMicroGate();
                                                });
                                                TextInput.onBlur((): void => {
                                                    this.commitMicroGate();
                                                });
                                            }, TextInput);
                                            // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与磁力门槛/触发跳变同一套 ——
                                            //   标签（单位进括号）— Blank — 右侧 .tune-input 输入框。
                                            //   键盘类型用 Normal（`InputType.Number` 没有负号，敲 65 会被夹成 -40，
                                            //   这就是 11-25「门槛值不能修改」的原始病灶），inputFilter 只放行数字与减号。
                                            Row.pop();
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create('越负越宽松（-90 最松 / -40 最严，必须贴到车边才点亮）');
                                                Text.fontSize(10);
                                                Text.fontColor(theme.p.textDim);
                                                Text.width('100%');
                                                Text.margin({ top: 6 });
                                            }, Text);
                                            Text.pop();
                                        });
                                    }
                                    else {
                                        this.ifElseBranchUpdateFunction(1, () => {
                                        });
                                    }
                                }, If);
                                If.pop();
                                this.switchRow.bind(this)('microWin', TIP_MICRO_WIN, '微动锁车后自动关车窗', this.microAutoWinUi, (on: boolean): void => {
                                    this.microAutoWinUi = on;
                                    Preferences.setMicroAutoWin(on).then((): void => { }).catch((): void => { });
                                });
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.create(this.microStatusUi);
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.fontSize(10);
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.fontColor(theme.p.textDim);
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.opacity(0.85);
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.width('100%');
                                    // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                    Text.margin({ top: 6 });
                                }, Text);
                                // 只读状态行（2s 心跳重算）：方案 / 通道剩 Ns / 收到几帧 0x28
                                Text.pop();
                            });
                        }
                        // ★ 2026-11-24（微动移植配套）：车况状态帧订阅开关。
                        //   这是微动的数据源（0x23 微动位 / 0x28 就绪跳变），也是本端第一次拿到
                        //   实时的档位/熄火位 —— 以前只能等云端轮询。给一个明开关，免得"多发了几十条上行帧"
                        //   变成没人知道的黑箱行为。
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    // ★ 2026-11-24（微动移植配套）：车况状态帧订阅开关。
                    //   这是微动的数据源（0x23 微动位 / 0x28 就绪跳变），也是本端第一次拿到
                    //   实时的档位/熄火位 —— 以前只能等云端轮询。给一个明开关，免得"多发了几十条上行帧"
                    //   变成没人知道的黑箱行为。
                    this.switchRow.bind(this)('stateSub', TIP_STATE_SUB, '车况状态帧订阅（0x23/0x32/0x36）', this.stateSubOnUi, (on: boolean): void => {
                        this.stateSubOnUi = on;
                        Preferences.setStateSubOn(on).then((): void => { }).catch((): void => { });
                        Logger.add('[状态订阅] 用户' + (on ? '开启' : '关闭') + '：'
                            + (on ? '下次连接起恢复投 5 轮订阅帧' : '下次连接起不再投订阅帧（微动方案 2 将失效）'));
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 锁车动作（锁车必选 + 熄火/关车窗可多选）
                        Row.create();
                        // 锁车动作（锁车必选 + 熄火/关车窗可多选）
                        Row.width('100%');
                        // 锁车动作（锁车必选 + 熄火/关车窗可多选）
                        Row.margin({ top: 6 });
                    }, Row);
                    this.tipText.bind(this)('lockSteps', TIP_LOCK_STEPS, '锁车动作', 14, true);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('锁车必选 · 其余可多选');
                        Text.fontSize(12);
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    Text.pop();
                    // 锁车动作（锁车必选 + 熄火/关车窗可多选）
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: 8 });
                        Row.width('100%');
                        Row.margin({ top: 8, bottom: 4 });
                    }, Row);
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, { label: '锁车（必选）', on: true, locked: true }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1684, col: 13 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '锁车（必选）',
                                        on: true,
                                        locked: true
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '锁车（必选）', on: true, locked: true
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '熄火',
                                    on: this.stepOff,
                                    onSelect: (): void => {
                                        this.stepOff = !this.stepOff;
                                        this.persistLockSteps();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1685, col: 13 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '熄火',
                                        on: this.stepOff,
                                        onSelect: (): void => {
                                            this.stepOff = !this.stepOff;
                                            this.persistLockSteps();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '熄火',
                                    on: this.stepOff,
                                    onSelect: (): void => {
                                        this.stepOff = !this.stepOff;
                                        this.persistLockSteps();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '关车窗',
                                    on: this.stepWindows,
                                    onSelect: (): void => {
                                        this.stepWindows = !this.stepWindows;
                                        this.persistLockSteps();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1693, col: 13 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '关车窗',
                                        on: this.stepWindows,
                                        onSelect: (): void => {
                                            this.stepWindows = !this.stepWindows;
                                            this.persistLockSteps();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '关车窗',
                                    on: this.stepWindows,
                                    onSelect: (): void => {
                                        this.stepWindows = !this.stepWindows;
                                        this.persistLockSteps();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
                        //   对齐安卓 H5「锁车动作」卡里的两枚顺序按钮（先锁车 / 先熄火）。
                        //   值落 Preferences.LOCK_ORDER，蓝牙链执行前由 BleDaemon.runLeaveLockChain 读取。
                        Row.create();
                        // ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
                        //   对齐安卓 H5「锁车动作」卡里的两枚顺序按钮（先锁车 / 先熄火）。
                        //   值落 Preferences.LOCK_ORDER，蓝牙链执行前由 BleDaemon.runLeaveLockChain 读取。
                        Row.width('100%');
                        // ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
                        //   对齐安卓 H5「锁车动作」卡里的两枚顺序按钮（先锁车 / 先熄火）。
                        //   值落 Preferences.LOCK_ORDER，蓝牙链执行前由 BleDaemon.runLeaveLockChain 读取。
                        Row.margin({ top: 8 });
                    }, Row);
                    this.tipText.bind(this)('lockOrder', TIP_LOCK_ORDER, '执行顺序', 12, true);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.lockOrder === 'off' ? '熄火 → 锁车 → 关车窗' : '锁车 → 熄火 → 关车窗');
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                    // ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
                    //   对齐安卓 H5「锁车动作」卡里的两枚顺序按钮（先锁车 / 先熄火）。
                    //   值落 Preferences.LOCK_ORDER，蓝牙链执行前由 BleDaemon.runLeaveLockChain 读取。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: 8 });
                        Row.width('100%');
                        Row.margin({ top: 6, bottom: 4 });
                    }, Row);
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '先锁车',
                                    on: this.lockOrder === 'lock',
                                    onSelect: (): void => {
                                        this.lockOrder = 'lock';
                                        this.persistLockOrder();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1719, col: 13 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '先锁车',
                                        on: this.lockOrder === 'lock',
                                        onSelect: (): void => {
                                            this.lockOrder = 'lock';
                                            this.persistLockOrder();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '先锁车',
                                    on: this.lockOrder === 'lock',
                                    onSelect: (): void => {
                                        this.lockOrder = 'lock';
                                        this.persistLockOrder();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '先熄火',
                                    on: this.lockOrder === 'off',
                                    onSelect: (): void => {
                                        this.lockOrder = 'off';
                                        this.persistLockOrder();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 1727, col: 13 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '先熄火',
                                        on: this.lockOrder === 'off',
                                        onSelect: (): void => {
                                            this.lockOrder = 'off';
                                            this.persistLockOrder();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '先熄火',
                                    on: this.lockOrder === 'off',
                                    onSelect: (): void => {
                                        this.lockOrder = 'off';
                                        this.persistLockOrder();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    Row.pop();
                    // ★ 2026-11-16（四板块重构）：「临时下车 / 洗车·小憩 / 车内抑制」三块
                    //   已整体搬到「抑制」板块的 `suppressCard()` —— 控车板块只留四个控车动作。
                    // ── ★ 2026-11-07（用户：「移植拉门自动上电」/ 对齐安卓 DoorStartWatcher）──
                    //   ★ 3.06.80（用户：「仅保留拉门自动上电行，后面加开关」）：标题行 + 开关合成一行，
                    //     右侧状态字与下面「拉门后发送 / 判据来源」两段选择整段收掉 —— 版面只留一个开关。
                    //     底下配置不改：`DoorStartWatcher` 照旧读落盘值（默认 上电 / 蓝牙判据），长按标题气泡仍可看说明。
                    this.switchRow.bind(this)('doorStartOn', TIP_DOOR, '拉门自动上电', this.doorStartOn, (on: boolean): void => {
                        this.doorStartOn = on;
                        DoorStartWatcher.setEnabled(on);
                        // ★ 2026-11-15：注释与开关同一拍同步（`setEnabled` 是异步落盘，
                        //   这里不回头再读偏好，直接给确定值，避免"开关拨了注释没动"）。
                        this.doorStartStatus = on ? '已开启 · 等待解锁布防' : '未开启';
                    });
                    // ── ★ 3.06.94（对齐安卓 3.24.13 / 3.26.262）：解锁上电 —— 与拉门上电互斥，
                    //   解锁成功直接按「上电方式」发一次，不等拉门。──
                    this.switchRow.bind(this)('unlockStartOn', TIP_UNLOCK, '解锁上电', this.unlockStartOn, (on: boolean): void => {
                        this.unlockStartOn = on;
                        DoorStartWatcher.setUnlockEnabled(on).then((): void => {
                            // 互斥由原生保证：开了解锁上电就把拉门上电的 UI 同步灭掉
                            this.doorStartOn = DoorStartWatcher.enabled();
                        }).catch((): void => {
                        });
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ── ★ 3.06.94（对齐安卓 3.26.262）：三种自动上电（拉门/解锁/刹车）共用
                        //   一个「上电方式」二选一：上电 = 只走云端启动；开空调 = 只走蓝牙 0x03。
                        //   三颗开关任一开着才显示（安卓 anyOn 同口径）。──
                        if (this.doorStartOn || this.unlockStartOn || this.brakePowerOnUi) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Row.create({ space: SP.s });
                                    Row.width('100%');
                                    Row.alignItems(VerticalAlign.Center);
                                    Row.margin({ top: 6 });
                                }, Row);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('上电方式');
                                    Text.fontSize(FS.body);
                                    Text.fontColor(theme.p.text);
                                    Text.layoutWeight(1);
                                }, Text);
                                Text.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    ForEach.create();
                                    const forEachItemGenFunction = _item => {
                                        const o = _item;
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(o[1]);
                                            Text.fontSize(FS.cap);
                                            Text.fontColor(this.powerMode === o[0] ? theme.p.onAccent : theme.p.textSub);
                                            Text.padding({ left: SP.s, right: SP.s, top: 6, bottom: 6 });
                                            Text.borderRadius(RAD.pill);
                                            Text.backgroundColor(this.powerMode === o[0] ? theme.p.accent : Color.Transparent);
                                            Text.border({ width: 1, color: this.powerMode === o[0] ? theme.p.accent : theme.p.divider });
                                            Text.onClick((): void => {
                                                this.powerMode = o[0];
                                                DoorStartWatcher.setCmd(o[0]).then((): void => {
                                                }).catch((): void => {
                                                });
                                            });
                                        }, Text);
                                        Text.pop();
                                    };
                                    this.forEachUpdateFunction(elmtId, [['power', '上电'], ['ac_on', '开空调']], forEachItemGenFunction, (o: string[]): string => o[0], false, false);
                                }, ForEach);
                                ForEach.pop();
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(this.powerMode === 'power'
                                        ? '上电 = 只走云端启动指令；开空调 = 只走蓝牙 0x03（不转云端）。判据固定吃蓝牙订阅车况。'
                                        : '开空调 = 只走蓝牙 0x03（不转云端）；拉门/解锁/刹车三条自动上电共用这一档。');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                    Text.margin({ top: 4 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        // ── ★ 2026-11-25（用户：「加入刹车上电选项，指令发送 0xfa」）──
                        //   独立于「拉门自动上电」：那边是拉门触发、发 0x02；这边是踩刹车触发、发 0xFA。
                        //   判据只认 0x23 i6 bit3 的「松开→踩下」沿，所以必须开着状态帧订阅才可能工作。
                        //   ★ 3.06.80（用户：「刹车上电同理，并仅保留刹车上电四个字」）：
                        //     与「拉门自动上电」同款一行：只有「刹车上电」+ 开关；
                        //     右侧状态字、括号里的 0xFA 全去掉（说明挪进长按气泡）。
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    // ── ★ 2026-11-25（用户：「加入刹车上电选项，指令发送 0xfa」）──
                    //   独立于「拉门自动上电」：那边是拉门触发、发 0x02；这边是踩刹车触发、发 0xFA。
                    //   判据只认 0x23 i6 bit3 的「松开→踩下」沿，所以必须开着状态帧订阅才可能工作。
                    //   ★ 3.06.80（用户：「刹车上电同理，并仅保留刹车上电四个字」）：
                    //     与「拉门自动上电」同款一行：只有「刹车上电」+ 开关；
                    //     右侧状态字、括号里的 0xFA 全去掉（说明挪进长按气泡）。
                    this.switchRow.bind(this)('brakePowerOn', TIP_BRAKE_POWER, '刹车上电', this.brakePowerOnUi, (on: boolean): void => {
                        this.brakePowerOnUi = on;
                        Preferences.setBrakePowerOn(on).then((): void => { }).catch((): void => { });
                        this.brakeStatusUi = MicroSwitch.brakeStatusText();
                        Logger.add('[刹车上电] 用户' + (on ? '开启' : '关闭') + '：踩刹车 → 发 0xFA'
                            + (on ? '（需状态帧订阅开着才收得到 0x23）' : ''));
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.brakePowerOnUi && !this.stateSubOnUi) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('⚠ 状态帧订阅是关的：收不到 0x23 就判不了刹车，这条开多久都不会触发。');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.warn);
                                    Text.width('100%');
                                    Text.margin({ top: 6 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        // ── ★ 3.06.43（对齐安卓 3.24.22 / 3.24.75「老钥匙车主手机号补填」）──
                        //   老钥匙车机认的 uid11 是**车级车主号**；扫码/登录带回来的是授权账号自己的号，
                        //   11 位、形态完全合法，车机就是不认（回 code=40）。此时唯一出路是让用户填一次。
                        //   只在「本车是老钥匙」或「已经被 code=40 拒过」时露出来 —— 别的场景填了也用不上。
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ── ★ 3.06.43（对齐安卓 3.24.22 / 3.24.75「老钥匙车主手机号补填」）──
                        //   老钥匙车机认的 uid11 是**车级车主号**；扫码/登录带回来的是授权账号自己的号，
                        //   11 位、形态完全合法，车机就是不认（回 code=40）。此时唯一出路是让用户填一次。
                        //   只在「本车是老钥匙」或「已经被 code=40 拒过」时露出来 —— 别的场景填了也用不上。
                        if (this.legacyPhoneShow) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Row.create();
                                    Row.width('100%');
                                    Row.margin({ top: 10 });
                                }, Row);
                                this.tipText.bind(this)('ownerPhone', '老钥匙（legacy）车机只认「车主本人」的手机号，把它填在这里当认证用的 uid11。\n' +
                                    '扫码 / 登录通常只带回授权账号自己的号 —— 那个号车机不认，认证会回 code=40。\n' +
                                    '填 11 位后保存会立刻催一次重连；填错就还是 code=40，蓝牙控车会一直退回云端。\n' +
                                    '这个号只存本机（`scan_owner_phone`），不上传、不写日志明文。', '车主手机号', 14, true);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Blank.create();
                                }, Blank);
                                Blank.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    TextInput.create({ text: this.legacyPhoneText });
                                    TextInput.type(InputType.Number);
                                    TextInput.maxLength(11);
                                    TextInput.width(150);
                                    TextInput.height(36);
                                    TextInput.fontSize(14);
                                    TextInput.fontWeight(FontWeight.Medium);
                                    TextInput.fontColor('#FFFFFF');
                                    TextInput.textAlign(TextAlign.End);
                                    TextInput.backgroundColor(theme.p.tintFaint);
                                    TextInput.borderRadius(10);
                                    TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                    TextInput.onChange((vv: string): void => {
                                        this.legacyPhoneText = vv;
                                    });
                                    TextInput.onSubmit((): void => {
                                        this.commitLegacyPhone();
                                    });
                                    TextInput.onBlur((): void => {
                                        this.commitLegacyPhone();
                                    });
                                }, TextInput);
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(this.legacyPhoneHint);
                                    Text.fontSize(11);
                                    Text.fontColor(theme.p.textDim);
                                    Text.opacity(0.8);
                                    Text.width('100%');
                                    Text.margin({ top: 6 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Column.pop();
    }
    // ══════════════ ★ 2026-11-16 四板块：板块切换条 ══════════════
    /**
     * 对标安卓蓝牙页标签组（`ui/index.html` L824-833：`走近 / 离开 / 抑制 / 磁力 / 信标`）。
     * 安卓把「走近 + 离开」并成这里的第一块「控车」，剩下三块原样保留。
     * 波形卡不参与切换（安卓的示波器也是常驻顶部，标签只切下面的设置卡）。
     *
     * ⚠ 四个按钮各自写字，不抽成带参数的 @Builder：
     *   本页 StepChip 已经踩过「带值参数的 @Builder 在增量更新里不刷新」的坑（见 switchRow 注释），
     *   而这里每一格的高亮都依赖 `this.ctrlTab`，参数化后点一下不高亮是很典型的表现。
     */
    boardTabs(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.create({ space: 0 });
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.width('100%');
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.padding(4);
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.backgroundColor(theme.p.tintFaint);
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.borderRadius(12);
            // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
            //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
            //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
            //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
            //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
            Row.border({ width: 1, color: theme.p.hairline });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('控车');
            Text.fontSize(13);
            Text.fontWeight(this.ctrlTab === 0 ? FontWeight.Medium : FontWeight.Regular);
            Text.fontColor(this.ctrlTab === 0 ? theme.p.bg : theme.p.text);
            Text.layoutWeight(1);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor(this.ctrlTab === 0 ? theme.p.accent : Color.Transparent);
            Text.borderRadius(8);
            Text.onClick((): void => {
                this.ctrlTab = 0;
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('抑制');
            Text.fontSize(13);
            Text.fontWeight(this.ctrlTab === 1 ? FontWeight.Medium : FontWeight.Regular);
            Text.fontColor(this.ctrlTab === 1 ? theme.p.bg : theme.p.text);
            Text.layoutWeight(1);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor(this.ctrlTab === 1 ? theme.p.accent : Color.Transparent);
            Text.borderRadius(8);
            Text.onClick((): void => {
                this.ctrlTab = 1;
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('磁力');
            Text.fontSize(13);
            Text.fontWeight(this.ctrlTab === 2 ? FontWeight.Medium : FontWeight.Regular);
            Text.fontColor(this.ctrlTab === 2 ? theme.p.bg : theme.p.text);
            Text.layoutWeight(1);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor(this.ctrlTab === 2 ? theme.p.accent : Color.Transparent);
            Text.borderRadius(8);
            Text.onClick((): void => {
                this.ctrlTab = 2;
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('信标');
            Text.fontSize(13);
            Text.fontWeight(this.ctrlTab === 3 ? FontWeight.Medium : FontWeight.Regular);
            Text.fontColor(this.ctrlTab === 3 ? theme.p.bg : theme.p.text);
            Text.layoutWeight(1);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor(this.ctrlTab === 3 ? theme.p.accent : Color.Transparent);
            Text.borderRadius(8);
            Text.onClick((): void => {
                this.ctrlTab = 3;
            });
        }, Text);
        Text.pop();
        // ★ 2026-11-16（用户：「将四个胶囊合并为一个胶囊」）：
        //   由"四枚独立胶囊"改为**一枚分段胶囊**（segmented control）：
        //   外框只一层 `tintFaint` 底 + 1px `hairline` 边 + 圆角 12，内缩 4vp；
        //   四段等宽，选中那段自身铺一块 8 圆角的 `accent` 实底、字换成 `bg` 色（亮青上压白字看不清）。
        //   这样四段共用一根外轮廓，滑动观感是"一块滑块在里面走"，不再像四个互不相干的按钮。
        Row.pop();
    }
    // ══════════════ 板块②：抑制 ══════════════
    /**
     * 四项全部**已有实现**，这里只是把它们从「控车设置」卡里搬到独立板块（用户口径）：
     *   · 临时下车      → `Preferences.tempParkEnabled`（离开只上锁、跳熄火/关窗；解锁成功自动关）
     *   · 洗车/小憩模式 → `Preferences.carWashEnabled`（两个方向全静音；行驶/断链自愈关）
     *   · 车内抑制      → `InCarSuppress`（充电 / 媒体蓝牙 / WiFi 三证据）
     *   · 口袋遮挡补偿  → `PocketParams`（距离传感器 + 熄屏 ⇒ 阈值下移）
     * 磁力碰出来的临停窗口（到期/车速自动关）由 `TempAway.statusText()` 在这块头上显示。
     */
    suppressCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
            //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
            //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
            //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
            //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
            Column.create();
            // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
            //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
            //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
            //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
            //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
            Column.width('100%');
            // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
            //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
            //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
            //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
            //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
            Column.backgroundColor(theme.p.cardGlass);
            // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
            //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
            //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
            //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
            //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
            Column.borderRadius(RAD.card);
            // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
            //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
            //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
            //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
            //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.padding(SP.l);
            Row.onClick((): void => {
                this.foldSuppress = !this.foldSuppress;
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('抑制');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.create('▾');
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.fontSize(14);
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.fontColor(theme.p.textDim);
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.opacity(0.55);
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.margin({ left: 6 });
            // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
            //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
            Text.rotate({ angle: this.foldSuppress ? -90 : 0 });
        }, Text);
        // ★ 2026-11-16：临时下车已并入磁力板块，这里的 `TempAway.statusText()` 读数
        //   跟着搬过去（就近显示在那个开关左边），本卡不再显示临停窗口。
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!this.foldSuppress) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.s });
                        Column.width('100%');
                        Column.padding({ left: SP.l, right: SP.l, bottom: SP.l });
                    }, Column);
                    // ★ 2026-11-16（用户：「将抑制中的临时下车合并至磁力」）：
                    //   「临时下车」整行搬去磁力卡（和「碰磁铁进入临时下车」「临停时长」合成一处），
                    //   这里只留注释，避免以后又有人往抑制板块里补一遍。
                    //   注意：`store.tempParkOn` / `tempParkUi` 与 SettingsBus 广播**都不能删** ——
                    //   守护进程解锁成功会自动关这个开关，磁力卡那一行仍在用同一对状态。
                    // ★ 3.06.11（用户：「删除洗车小憩模式，车辆界面右上角的洗车小憩模式的开关图标对应删除」）：
                    //   「洗车/小憩模式」开关整行删除（首页 ic_wash 圆钮同步删除）。
                    //   存量 `car_wash=true` 由 `Preferences.migrateRemoveCarWash()` 在 init 里一次性复位为 false，
                    //   否则自动链会永久静音而界面上再没有地方能关掉它。
                    // 车内抑制（充电 / 媒体 / WiFi 三证据，整块 Builder 原样搬过来）
                    this.inCarSuppressBlock.bind(this)();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 口袋遮挡补偿（原控车卡里那一块，原样搬过来）
                        Row.create();
                        // 口袋遮挡补偿（原控车卡里那一块，原样搬过来）
                        Row.width('100%');
                        // 口袋遮挡补偿（原控车卡里那一块，原样搬过来）
                        Row.margin({ top: 10 });
                    }, Row);
                    this.tipHead.bind(this)('pocket', TIP_POCKET_AUTO, '口袋遮挡补偿');
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    // 口袋遮挡补偿（原控车卡里那一块，原样搬过来）
                    Row.pop();
                    this.switchRow.bind(this)('pocketOn', TIP_POCKET_AUTO, '自动调节信号', this.pocketOn, (on: boolean): void => {
                        this.pocketOn = on;
                        PocketParams.setEnabled(on);
                    });
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-11-16（用户：「把抑制磁力信标三个板块设置卡片参考控车设置卡片设置」）：
        //   外壳与「控车」卡同构 —— `cardGlass` 底 + `RAD.card` 圆角 + 1px `cardGlassStroke` 边；
        //   头部一行（标题 + 右侧读数 + ▾）单独 `padding(SP.l)` 且可点折叠；
        //   内容单独一层 `Column({space: SP.s})` + `padding({left,right,bottom: SP.l})`。
        //   区别只有一处：这三张默认**展开**（foldXxx=false），控车卡默认折叠。
        Column.pop();
    }
    // ══════════════ 板块③：磁力 ══════════════
    /**
     * 对齐安卓 `bleTabMag`（`index.html` L1431-1508）两张卡：
     *   卡1 磁力解锁 / 磁力上锁 + 触发跳变（μT/200ms）+ 实时跳变值；
     *   卡2 碰磁铁 → 临时下车（开关 + 时长 + 立即进入/结束）。
     * 判据算法在 `service/MagSense.ts`（跳变 + 缓进双通道取大、施密特重挂、2500ms 冷却）。
     */
    magCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.create();
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.width('100%');
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.backgroundColor(theme.p.cardGlass);
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.borderRadius(RAD.card);
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.padding(SP.l);
            Row.onClick((): void => {
                this.foldMag = !this.foldMag;
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('磁力');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.magText);
            Text.fontSize(10);
            Text.fontColor(theme.p.textDim);
            Text.maxLines(1);
            Text.constraintSize({ maxWidth: '58%' });
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('▾');
            Text.fontSize(14);
            Text.fontColor(theme.p.textDim);
            Text.opacity(0.55);
            Text.margin({ left: 6 });
            Text.rotate({ angle: this.foldMag ? -90 : 0 });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!this.foldMag) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.s });
                        Column.width('100%');
                        Column.padding({ left: SP.l, right: SP.l, bottom: SP.l });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-17（用户：「继续抹平」）：安卓磁力卡内第一行是分节标题 `sec-inline`「磁力触发」。
                        Row.create();
                        // ★ 2026-11-17（用户：「继续抹平」）：安卓磁力卡内第一行是分节标题 `sec-inline`「磁力触发」。
                        Row.width('100%');
                        // ★ 2026-11-17（用户：「继续抹平」）：安卓磁力卡内第一行是分节标题 `sec-inline`「磁力触发」。
                        Row.margin({ top: 8 });
                    }, Row);
                    this.tipHead.bind(this)('magTrig', '磁力手势：碰一下磁铁，按车锁状态分流 —— 锁着就解锁、开着就上锁。\n' +
                        '判据是 200ms 内的**磁场跳变量**（不是吸附强度）：手机硬铁偏移、车体干扰、地磁在窗口里都是常量，' +
                        '一减就没了，剩下"这 200ms 变了多少"才能跨手机通用。', '磁力触发');
                    // ★ 2026-11-17（用户：「继续抹平」）：安卓磁力卡内第一行是分节标题 `sec-inline`「磁力触发」。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.create(this.magHintText);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.fontSize(10);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.fontColor(theme.p.textDim);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.width('100%');
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.lineHeight(16);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.padding({ left: 8, right: 8, top: 6, bottom: 6 });
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.borderRadius(8);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.backgroundColor(theme.p.tintFaint);
                        // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                        //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                        Text.margin({ top: 6, left: SP.l, right: SP.l });
                    }, Text);
                    // ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：互斥提示 ——
                    //   安卓 `magExclHint`（`ipPaint` 每秒按实际配置重算文案），两种情况一字不改搬过来。
                    Text.pop();
                    this.switchRow.bind(this)('magU', '碰一下磁铁就解锁（判据 = 200ms 内磁场跳变，不是"吸附强度"）', '磁力解锁', this.magU, (on: boolean): void => {
                        this.magU = on;
                        Preferences.setMagTrigUnlock(on);
                        if (on && this.magTemp) {
                            // 没配信标时二者互斥（安卓 setMagU 里同样会写关另一颗，配了信标才允许共存）
                            if (!this.beaconSwActive()) {
                                this.magTemp = false;
                                Preferences.setMagTempOn(false);
                                this.magExclToast('磁力解锁');
                            }
                        }
                        // ★ 3.06.70：打开即给 20s 采样宽限（闸门没满足也先采，碰磁铁当场有读数）
                        MagSense.armGrace(0);
                    });
                    this.switchRow.bind(this)('magL', '碰一下磁铁就上锁（与"磁力解锁"按车锁状态分流：锁着就解、开着就锁）', '磁力上锁', this.magL, (on: boolean): void => {
                        this.magL = on;
                        Preferences.setMagTrigLock(on);
                        if (on && this.magTemp) {
                            if (!this.beaconSwActive()) {
                                this.magTemp = false;
                                Preferences.setMagTempOn(false);
                                this.magExclToast('磁力上锁');
                            }
                        }
                        // ★ 3.06.70：打开即给 20s 采样宽限（闸门没满足也先采，碰磁铁当场有读数）
                        MagSense.armGrace(0);
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ── 触发跳变（安卓「磁力触发」卡：标签 — 输入框 — 单位，仅任一方向开着才出现）──
                        // ★ 2026-11-16：安卓 3.23.23 的原话是「两颗都关着就不显示阈值行（"选了才出现"）」；
                        //   3.23.92 起这个数填的是**跳变量**（200ms 峰峰值），所以单位写作 μT/200ms。
                        if (this.magU || this.magL) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Row.create();
                                    Row.width('100%');
                                    Row.margin({ top: 8 });
                                }, Row);
                                // ★ 2026-11-17 二轮（用户：「将触发跳变输入框后的单位移动至项目名称后加括号显示，
                                //   同时将输入框右侧移动至卡片右侧，与下方胶囊右侧对齐」）：单位进标题括号，
                                //   行尾不再占一列 —— 输入框直接靠 `Blank()` 顶到卡片内容右端。
                                this.tipText.bind(this)('magJump', '灵敏度：200ms 内磁场变化多少 μT 算"碰了一下"。\n' +
                                    '安卓 3.23.92 起判据从"瞬时强度"改成"跳变量"——手机硬铁偏移、车体干扰、地磁在窗口里都是常量，' +
                                    '一减就没了，剩下的只有"这 200ms 变了多少"，门槛才能跨手机通用。\n' +
                                    '默认 200：快碰磁铁实测 800~2000，手持转动 <100，走路 <30 —— 两侧都有 4 倍余量。\n' +
                                    '范围 100~3000。数值越小越灵敏，也越容易误触。', '触发跳变（μT/200ms）', 14, true);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Blank.create();
                                }, Blank);
                                Blank.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.create({ text: this.magJumpText });
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.type(InputType.Number);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.width(118);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.height(36);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.fontSize(14);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.fontWeight(FontWeight.Medium);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.fontColor('#FFFFFF');
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.textAlign(TextAlign.End);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.backgroundColor(theme.p.tintFaint);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.borderRadius(10);
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.onChange((vv: string): void => {
                                        this.magJumpText = vv;
                                        this.applyMagJumpInput(vv);
                                    });
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.onFocus((): void => {
                                        this.magJumpBase = Preferences.magJumpUt();
                                    });
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.onSubmit((): void => {
                                        this.commitMagJump();
                                    });
                                    // ★ 2026-11-17（用户：「触发跳变及时长的输入框上下对齐，框内文字改为白色，
                                    //   输入框样式参考波形采样中的输入框样式」）：三处数值框统一成安卓 `.tune-input` 的形
                                    //   （118 宽 / 右对齐 / 14fp 600 白字 / 圆角 10 / 1px 描边）。
                                    //   右端对齐靠 `Blank()` 把框顶到卡片内容右边界（与下方「立即进入/结束」同一右缘）。
                                    TextInput.onBlur((): void => {
                                        this.commitMagJump();
                                    });
                                }, TextInput);
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ── ★ 3.06.38（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`#magTrigRssiRow`）──
                                    //   磁场跳变够了，还得「手机确实在车边」：当前车机信号 ≥ 这个值才执行解/锁。
                                    //   与安卓同口径：范围 -100~-40、默认 -75、落库即刻生效（判定每次读盘）、
                                    //   **没样本放行**（车机一串广播都没收到时不否决用户的手势）。
                                    Row.create();
                                    // ── ★ 3.06.38（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`#magTrigRssiRow`）──
                                    //   磁场跳变够了，还得「手机确实在车边」：当前车机信号 ≥ 这个值才执行解/锁。
                                    //   与安卓同口径：范围 -100~-40、默认 -75、落库即刻生效（判定每次读盘）、
                                    //   **没样本放行**（车机一串广播都没收到时不否决用户的手势）。
                                    Row.width('100%');
                                    // ── ★ 3.06.38（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`#magTrigRssiRow`）──
                                    //   磁场跳变够了，还得「手机确实在车边」：当前车机信号 ≥ 这个值才执行解/锁。
                                    //   与安卓同口径：范围 -100~-40、默认 -75、落库即刻生效（判定每次读盘）、
                                    //   **没样本放行**（车机一串广播都没收到时不否决用户的手势）。
                                    Row.margin({ top: 6 });
                                }, Row);
                                this.tipText.bind(this)('magRssi', '磁力手势的第二道闸：光有磁场跳变还不够，当前车机信号也要强于这个值，\n' +
                                    '才会真的发解锁 / 上锁。默认 -75 dBm。\n' +
                                    '用途：手机在家里桌上碰一下磁铁、车在楼下时，别白跑一趟控车链路。\n' +
                                    '拿不到车机信号（一次广播都没收到）时**放行** —— 没数据不否决用户的手势。\n' +
                                    '范围 -100~-40，数值越小（越负）越宽松。', '信号门槛（dBm）', 14, true);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Blank.create();
                                }, Blank);
                                Blank.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.create({ text: this.magRssiText });
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.type(InputType.Normal);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.inputFilter('[0-9-]');
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.maxLength(4);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.width(118);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.height(36);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.fontSize(14);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.fontWeight(FontWeight.Medium);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.fontColor('#FFFFFF');
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.textAlign(TextAlign.End);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.backgroundColor(theme.p.tintFaint);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.borderRadius(10);
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.onChange((vv: string): void => {
                                        this.magRssiText = vv;
                                        this.applyMagRssiInput(vv);
                                    });
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.onFocus((): void => {
                                        this.magRssiBase = Preferences.magTrigRssi();
                                    });
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.onSubmit((): void => {
                                        this.commitMagRssi();
                                    });
                                    // ★★★ 3.06.93（用户：「参考触发跳变的样式及策略」）：与「触发跳变」同一套排版 ——
                                    //   标签（单位进括号）— Blank — 右侧 .tune-input 形状的输入框。
                                    //   但这里有个坑：门槛是**负数**，`InputType.Number` 的键盘没有负号，敲 75 会被夹成 -40。
                                    //   所以类型用 Normal 让负号能打出来，再用 inputFilter 只放行数字与减号，
                                    //   长度限 4（"-100" 恰好四位）；落盘策略与触发跳变一致：框内只存合法值，失焦再 clamp 回填。
                                    TextInput.onBlur((): void => {
                                        this.commitMagRssi();
                                    });
                                }, TextInput);
                                // ── ★ 3.06.38（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`#magTrigRssiRow`）──
                                //   磁场跳变够了，还得「手机确实在车边」：当前车机信号 ≥ 这个值才执行解/锁。
                                //   与安卓同口径：范围 -100~-40、默认 -75、落库即刻生效（判定每次读盘）、
                                //   **没样本放行**（车机一串广播都没收到时不否决用户的手势）。
                                Row.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.create(this.magDiagText);
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.fontSize(11);
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.fontColor(theme.p.textDim);
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.opacity(0.75);
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.width('100%');
                                    // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                    // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                    //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                    //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                    Text.margin({ top: 8 });
                                }, Text);
                                // 诊断行：把本端真正读到的那几个开关值摆出来（安卓 3.23.66 `magDiag` 同一个用途）
                                // ★ 2026-11-17（用户：「继续抹平」）：安卓的 `#magDiag` 在 `#magTrigUtRow` 的 div **里面**
                                //   （`index.html` L1460-1466），跟着「触发跳变」那一行一起显隐；只有 `#magJumpNow`
                                //   （L1469）在 row 外面恒显示。这里按源码把诊断行放回条件块。
                                Text.pop();
                            });
                        }
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.create(this.jumpNowText);
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.fontSize(11);
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.fontColor(theme.p.textDim);
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.opacity(0.8);
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.width('100%');
                        // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                        // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                        Text.margin({ top: 6 });
                    }, Text);
                    // 实时跳变量（安卓 3.23.92 `magJumpNow`，恒显示）：门槛填的是一个看不见的量，必须能当场对照。
                    // ★ 2026-11-17：这一行由 500ms 轮询（`jumpNowText`）驱动，不再依赖别的状态顺带刷新。
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ── 卡2：临时下车（安卓「临时下车」卡：标题角标 + 开关 + 独立跳变 + 时长 + 两按钮）──
                        Row.create();
                        // ── 卡2：临时下车（安卓「临时下车」卡：标题角标 + 开关 + 独立跳变 + 时长 + 两按钮）──
                        Row.width('100%');
                        // ── 卡2：临时下车（安卓「临时下车」卡：标题角标 + 开关 + 独立跳变 + 时长 + 两按钮）──
                        Row.height(46);
                        // ── 卡2：临时下车（安卓「临时下车」卡：标题角标 + 开关 + 独立跳变 + 时长 + 两按钮）──
                        Row.margin({ top: 10 });
                    }, Row);
                    // ★ 2026-11-17（用户：「临时下车及碰磁铁进入临时下车设置项名称颜色统一为白色」）
                    this.tipText.bind(this)('tempPark', TIP_TEMP, '临时下车', 14, false);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.tempTag);
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                        Text.padding({ left: 6, right: 6, top: 2, bottom: 2 });
                        Text.borderRadius(8);
                        Text.backgroundColor(theme.p.tintFaint);
                        Text.margin({ right: 8 });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Toggle.create({ type: ToggleType.Switch, isOn: { value: this.tempParkUi, changeEvent: newValue => { this.tempParkUi = newValue; } } });
                        Toggle.selectedColor(theme.p.accent);
                        Toggle.onChange((v: boolean): void => {
                            if (v !== store.tempParkOn) {
                                store.setTempPark(v);
                            }
                            if (!v) {
                                TempAway.forget();
                            }
                        });
                    }, Toggle);
                    Toggle.pop();
                    // ── 卡2：临时下车（安卓「临时下车」卡：标题角标 + 开关 + 独立跳变 + 时长 + 两按钮）──
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
                        //   这里锁车也更改为可选」）：三枚胶囊都可勾可去，默认只勾「锁车」= 旧行为。
                        //   与「锁车动作」卡的区别：那边锁车恒选（离开必须锁），这里是临停场景，允许只熄火/只关窗。
                        Row.create();
                        // ★★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
                        //   这里锁车也更改为可选」）：三枚胶囊都可勾可去，默认只勾「锁车」= 旧行为。
                        //   与「锁车动作」卡的区别：那边锁车恒选（离开必须锁），这里是临停场景，允许只熄火/只关窗。
                        Row.width('100%');
                        // ★★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
                        //   这里锁车也更改为可选」）：三枚胶囊都可勾可去，默认只勾「锁车」= 旧行为。
                        //   与「锁车动作」卡的区别：那边锁车恒选（离开必须锁），这里是临停场景，允许只熄火/只关窗。
                        Row.margin({ top: 10 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('执行动作');
                        Text.fontSize(14);
                        Text.fontColor(theme.p.text);
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.tempActSummary());
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                    }, Text);
                    Text.pop();
                    // ★★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
                    //   这里锁车也更改为可选」）：三枚胶囊都可勾可去，默认只勾「锁车」= 旧行为。
                    //   与「锁车动作」卡的区别：那边锁车恒选（离开必须锁），这里是临停场景，允许只熄火/只关窗。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: 8 });
                        Row.width('100%');
                        Row.margin({ top: 6 });
                    }, Row);
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '锁车',
                                    on: this.tempActLock,
                                    onSelect: (): void => {
                                        this.tempActLock = !this.tempActLock;
                                        this.persistTempAct();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2284, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '锁车',
                                        on: this.tempActLock,
                                        onSelect: (): void => {
                                            this.tempActLock = !this.tempActLock;
                                            this.persistTempAct();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '锁车',
                                    on: this.tempActLock,
                                    onSelect: (): void => {
                                        this.tempActLock = !this.tempActLock;
                                        this.persistTempAct();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '熄火',
                                    on: this.tempActOff,
                                    onSelect: (): void => {
                                        this.tempActOff = !this.tempActOff;
                                        this.persistTempAct();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2292, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '熄火',
                                        on: this.tempActOff,
                                        onSelect: (): void => {
                                            this.tempActOff = !this.tempActOff;
                                            this.persistTempAct();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '熄火',
                                    on: this.tempActOff,
                                    onSelect: (): void => {
                                        this.tempActOff = !this.tempActOff;
                                        this.persistTempAct();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new StepChip(this, {
                                    label: '关车窗',
                                    on: this.tempActWindows,
                                    onSelect: (): void => {
                                        this.tempActWindows = !this.tempActWindows;
                                        this.persistTempAct();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2300, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '关车窗',
                                        on: this.tempActWindows,
                                        onSelect: (): void => {
                                            this.tempActWindows = !this.tempActWindows;
                                            this.persistTempAct();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '关车窗',
                                    on: this.tempActWindows,
                                    onSelect: (): void => {
                                        this.tempActWindows = !this.tempActWindows;
                                        this.persistTempAct();
                                    }
                                });
                            }
                        }, { name: "StepChip" });
                    }
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ── 磁铁触发：碰一下 = 打开「临时下车」 ──
                        Row.create();
                        // ── 磁铁触发：碰一下 = 打开「临时下车」 ──
                        Row.width('100%');
                        // ── 磁铁触发：碰一下 = 打开「临时下车」 ──
                        Row.margin({ top: 10 });
                    }, Row);
                    this.tipText.bind(this)('magTemp', '碰一下磁铁 = 打开「临时下车」（离开方向按「执行动作」勾选执行，未勾则不执行）。\n' +
                        '安卓 3.22.25 口径：「临时下车是要手机去触碰一下磁铁才开启，不是吸附就开启」。\n' +
                        '没配信标时与上面两颗「磁力手势」互斥：开了手势就是拿磁铁当开关，不再兼领临停。\n' +
                        '配了信标且开「车内外拦截」时两者可共存：信标判在车内 → 这一次按临停处理，手势让开。', '碰磁铁进入临时下车', 14, false);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Toggle.create({ type: ToggleType.Switch, isOn: { value: this.magTemp, changeEvent: newValue => { this.magTemp = newValue; } } });
                        Toggle.selectedColor(theme.p.accent);
                        Toggle.onChange((v: boolean): void => {
                            this.magTemp = v;
                            Preferences.setMagTempOn(v);
                            if (v && (this.magU || this.magL) && !this.beaconSwActive()) {
                                // 互斥：没配信标时开临停 ⇒ 关掉手势（对齐安卓设置页写入行为 + `ipMagExclToast` 文案）
                                this.magU = false;
                                this.magL = false;
                                Preferences.setMagTrigUnlock(false);
                                Preferences.setMagTrigLock(false);
                                this.magExclToast('碰磁铁进临时下车');
                            }
                            // ★ 3.06.70：打开即给 20s 采样宽限（闸门没满足也先采，碰磁铁当场有读数）
                            MagSense.armGrace(0);
                        });
                    }, Toggle);
                    Toggle.pop();
                    // ── 磁铁触发：碰一下 = 打开「临时下车」 ──
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-16：临停**自己的**触发跳变（安卓 `ipJumpPeakIn`，与手势阈值是两个键）
                        // ★ 2026-11-17 二轮：单位进标题括号，框靠卡片内容右端（与上方手势阈值、下方时长同列）。
                        Row.create();
                        // ★ 2026-11-16：临停**自己的**触发跳变（安卓 `ipJumpPeakIn`，与手势阈值是两个键）
                        // ★ 2026-11-17 二轮：单位进标题括号，框靠卡片内容右端（与上方手势阈值、下方时长同列）。
                        Row.width('100%');
                        // ★ 2026-11-16：临停**自己的**触发跳变（安卓 `ipJumpPeakIn`，与手势阈值是两个键）
                        // ★ 2026-11-17 二轮：单位进标题括号，框靠卡片内容右端（与上方手势阈值、下方时长同列）。
                        Row.margin({ top: 6 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('触发跳变（μT/200ms）');
                        Text.fontSize(14);
                        Text.fontColor(theme.p.text);
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        TextInput.create({ text: this.tempJumpText });
                        TextInput.type(InputType.Number);
                        TextInput.width(118);
                        TextInput.height(36);
                        TextInput.fontSize(14);
                        TextInput.fontWeight(FontWeight.Medium);
                        TextInput.fontColor('#FFFFFF');
                        TextInput.textAlign(TextAlign.End);
                        TextInput.backgroundColor(theme.p.tintFaint);
                        TextInput.borderRadius(10);
                        TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                        TextInput.onChange((vv: string): void => {
                            this.tempJumpText = vv;
                            this.applyTempJumpInput(vv);
                        });
                        TextInput.onFocus((): void => {
                            this.tempJumpBase = Preferences.tempJumpUt();
                        });
                        TextInput.onSubmit((): void => {
                            this.commitTempJump();
                        });
                        TextInput.onBlur((): void => {
                            this.commitTempJump();
                        });
                    }, TextInput);
                    // ★ 2026-11-16：临停**自己的**触发跳变（安卓 `ipJumpPeakIn`，与手势阈值是两个键）
                    // ★ 2026-11-17 二轮：单位进标题括号，框靠卡片内容右端（与上方手势阈值、下方时长同列）。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-16：时长也改成输入框（安卓 `ipTempMin`：min=1 max=60 step=1，单位「分」）
                        Row.create();
                        // ★ 2026-11-16：时长也改成输入框（安卓 `ipTempMin`：min=1 max=60 step=1，单位「分」）
                        Row.width('100%');
                        // ★ 2026-11-16：时长也改成输入框（安卓 `ipTempMin`：min=1 max=60 step=1，单位「分」）
                        Row.margin({ top: 6 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('时长（分）');
                        Text.fontSize(14);
                        Text.fontColor(theme.p.text);
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        TextInput.create({ text: this.tempMinText });
                        TextInput.type(InputType.Number);
                        TextInput.width(118);
                        TextInput.height(36);
                        TextInput.fontSize(14);
                        TextInput.fontWeight(FontWeight.Medium);
                        TextInput.fontColor('#FFFFFF');
                        TextInput.textAlign(TextAlign.End);
                        TextInput.backgroundColor(theme.p.tintFaint);
                        TextInput.borderRadius(10);
                        TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                        TextInput.onChange((vv: string): void => {
                            this.tempMinText = vv;
                            this.applyTempMinInput(vv);
                        });
                        TextInput.onFocus((): void => {
                            this.tempMinBase = Preferences.tempAwayMin();
                        });
                        TextInput.onSubmit((): void => {
                            this.commitTempMin();
                        });
                        TextInput.onBlur((): void => {
                            this.commitTempMin();
                        });
                    }, TextInput);
                    // ★ 2026-11-16：时长也改成输入框（安卓 `ipTempMin`：min=1 max=60 step=1，单位「分」）
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-17（用户：「立即进入和结束按钮删除勾选框」）：改用纯按钮 ActBtn，不再带 ☐。
                        Row.create({ space: 8 });
                        // ★ 2026-11-17（用户：「立即进入和结束按钮删除勾选框」）：改用纯按钮 ActBtn，不再带 ☐。
                        Row.width('100%');
                        // ★ 2026-11-17（用户：「立即进入和结束按钮删除勾选框」）：改用纯按钮 ActBtn，不再带 ☐。
                        Row.margin({ top: 6, bottom: 2 });
                    }, Row);
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new ActBtn(this, {
                                    label: '立即进入',
                                    onSelect: (): void => {
                                        TempAway.enter(Preferences.tempAwayMin(), 'manual');
                                        this.tempParkUi = true;
                                        this.applyTempMinRefresh();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2410, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '立即进入',
                                        onSelect: (): void => {
                                            TempAway.enter(Preferences.tempAwayMin(), 'manual');
                                            this.tempParkUi = true;
                                            this.applyTempMinRefresh();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '立即进入',
                                    onSelect: (): void => {
                                        TempAway.enter(Preferences.tempAwayMin(), 'manual');
                                        this.tempParkUi = true;
                                        this.applyTempMinRefresh();
                                    }
                                });
                            }
                        }, { name: "ActBtn" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new ActBtn(this, {
                                    label: '结束',
                                    onSelect: (): void => {
                                        TempAway.forget();
                                        store.setTempPark(false);
                                        this.tempParkUi = false;
                                        this.applyTempMinRefresh();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2418, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '结束',
                                        onSelect: (): void => {
                                            TempAway.forget();
                                            store.setTempPark(false);
                                            this.tempParkUi = false;
                                            this.applyTempMinRefresh();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '结束',
                                    onSelect: (): void => {
                                        TempAway.forget();
                                        store.setTempPark(false);
                                        this.tempParkUi = false;
                                        this.applyTempMinRefresh();
                                    }
                                });
                            }
                        }, { name: "ActBtn" });
                    }
                    // ★ 2026-11-17（用户：「立即进入和结束按钮删除勾选框」）：改用纯按钮 ActBtn，不再带 ☐。
                    Row.pop();
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
        Column.pop();
    }
    // ══════════════ 板块④：信标 ══════════════
    /**
     * 对齐安卓 `bleTabBcn`（`index.html` L1511-1533）+ `InCarProbe` 的多信标裁决：
     *   · 启用信标判据 = `beaconOn`（总开关，关掉时 `verdict()` 恒空）；
     *   · 车内外拦截 = `cabinGuard`（判"车内"才去抑制自动解/锁，安卓 `CabinPresence.isInterceptOn`）；
     *   · 每条信标 = 车内/车外 + RSSI 门槛 + 抑制/增强；
     *   · 车外优先于车内；增强（boost）不设门槛、不参判，只喂波形采样。
     * ⚠ 与 H5 文案的差异（以 Kotlin 3.23.81 为准，H5 那句"增强优先于抑制"是旧写法）：
     *   增强信标**不参与**车内外判定。
     */
    beaconCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.create();
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.width('100%');
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.backgroundColor(theme.p.cardGlass);
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.borderRadius(RAD.card);
            // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.padding(SP.l);
            Row.onClick((): void => {
                this.foldBeacon = !this.foldBeacon;
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('信标');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.create(this.bcnTag);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.fontSize(10);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.fontColor(theme.p.textDim);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.maxLines(1);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.padding({ left: 6, right: 6, top: 2, bottom: 2 });
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.borderRadius(8);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.backgroundColor(theme.p.tintFaint);
            // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
            //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
            Text.margin({ right: 6 });
        }, Text);
        // ★ 2026-11-17（用户：「继续抹平」）：安卓卡头是角标 `#ipBcnTag`（`已关` ghost / `N 个`），
        //   完整状态串搬到卡内（说明段下方那行），不再挤在标题右侧。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('▾');
            Text.fontSize(14);
            Text.fontColor(theme.p.textDim);
            Text.opacity(0.55);
            Text.margin({ left: 6 });
            Text.rotate({ angle: this.foldBeacon ? -90 : 0 });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!this.foldBeacon) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.s });
                        Column.width('100%');
                        Column.padding({ left: SP.l, right: SP.l, bottom: SP.l });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.create('可加多个信标，每个单独设「装在哪（车内 / 车外）」「信号门槛」「命中后（抑制 / 增强）」。\n' +
                            '增强不收门槛、不做车内外判定，只把读数并进采样；车外信标优先于车内信标。');
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.fontSize(10);
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.fontColor(theme.p.textDim);
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.width('100%');
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.lineHeight(16);
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.padding({ left: 8, right: 8, top: 6, bottom: 6 });
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.borderRadius(8);
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.backgroundColor(theme.p.tintFaint);
                        // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                        //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                        Text.margin({ top: 4 });
                    }, Text);
                    // ★ 2026-11-16（用户：「信标页设置项与安卓完全对齐」）：安卓 `bleTabBcn` 的整段说明。
                    //   按 3.23.81 用户口径收口：**增强不收门槛、不参判**（H5 那句"增强优先于抑制"是旧写法）。
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.create(this.beaconText);
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.fontSize(10);
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.fontColor(theme.p.textDim);
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.opacity(0.8);
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.width('100%');
                        // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                        Text.margin({ top: 2 });
                    }, Text);
                    // 完整判据状态（原来挤在卡头，现在按安卓放到卡内说明段下面）
                    Text.pop();
                    this.switchRow.bind(this)('beaconOn', '信标判据：任一"车内"信标命中就认为人在车内（配合「抑制」板块里的「车内外拦截」才拦自动动作）', '启用信标判据', this.beaconOnUi, (on: boolean): void => {
                        this.beaconOnUi = on;
                        Preferences.setBeaconOn(on);
                        BeaconSense.refreshScanNeed();
                    });
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ★ 2026-11-17（用户：「一并抹平」）：安卓信标页**没有**「车内外拦截」这颗开关，
                        //   它在抑制卡里（`index.html` L1347 `#rowCabinGuard`，位置在「媒体抑制」标签上方）。
                        //   已搬到 `inCarSuppressBlock()` 顶部 —— 信标本页只留「判据」这件事。
                        // ── 已配置的信标（安卓 `.scene` 卡：名称 + 实时读数 / MAC / 两态按钮 / 车内门槛 / 移除）──
                        if (this.beaconRows.length === 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('还没有信标。在下方扫描列表里点一台加入。');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                    Text.margin({ top: 4 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    ForEach.create();
                                    const forEachItemGenFunction = _item => {
                                        const b = _item;
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Column.create({ space: 4 });
                                            Column.width('100%');
                                            Column.padding({ top: 8, bottom: 8, left: 8, right: 8 });
                                            Column.borderRadius(10);
                                            Column.backgroundColor(theme.p.tintFaint);
                                            Column.margin({ top: 6 });
                                        }, Column);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            // 首行：名称 + 右上实时读数（安卓 `ipPaintBcnNow`：0 = 最近 6s 没收到 ⇒「未扫到」）
                                            Row.create();
                                            // 首行：名称 + 右上实时读数（安卓 `ipPaintBcnNow`：0 = 最近 6s 没收到 ⇒「未扫到」）
                                            Row.width('100%');
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(b.name.length > 0 ? b.name : '（无名称）');
                                            Text.fontSize(13);
                                            Text.fontColor(theme.p.text);
                                            Text.layoutWeight(1);
                                            Text.maxLines(1);
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(this.bcnNowText(b.mac, this.bcnVer));
                                            Text.fontSize(11);
                                            Text.fontColor(this.bcnNowColor(b, this.bcnVer));
                                            Text.maxLines(1);
                                        }, Text);
                                        Text.pop();
                                        // 首行：名称 + 右上实时读数（安卓 `ipPaintBcnNow`：0 = 最近 6s 没收到 ⇒「未扫到」）
                                        Row.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Row.create();
                                            Row.width('100%');
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('MAC');
                                            Text.fontSize(10);
                                            Text.fontColor(theme.p.textDim);
                                            Text.margin({ right: 6 });
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(b.mac);
                                            Text.fontSize(10);
                                            Text.fontColor(theme.p.textDim);
                                            Text.layoutWeight(1);
                                            Text.maxLines(1);
                                        }, Text);
                                        Text.pop();
                                        Row.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.create(this.bcnFpText(b));
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.fontSize(10);
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.fontColor(b.fp && b.fp.length > 0 ? theme.p.textDim : theme.p.warn);
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.opacity(b.fp && b.fp.length > 0 ? 0.8 : 0.9);
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.width('100%');
                                            // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                            //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                            Text.maxLines(1);
                                        }, Text);
                                        // ★ 3.06.79：指纹行 —— 告诉用户"这台靠什么被固定认出来"，
                                        //   空串就明说"换地址会掉线"，别再让人靠重绑去试。
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            // 两态一组（安卓 `seg-row`：`车内 · 抑制` / `车外 · 增强`，一次只可能选中一边）
                                            Row.create({ space: 6 });
                                            // 两态一组（安卓 `seg-row`：`车内 · 抑制` / `车外 · 增强`，一次只可能选中一边）
                                            Row.width('100%');
                                            // 两态一组（安卓 `seg-row`：`车内 · 抑制` / `车外 · 增强`，一次只可能选中一边）
                                            Row.margin({ top: 2 });
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('车内 · 抑制');
                                            Text.fontSize(12);
                                            Text.fontColor(this.bcnIsOut(b) ? theme.p.textDim : theme.p.text);
                                            Text.textAlign(TextAlign.Center);
                                            Text.layoutWeight(1);
                                            Text.height(32);
                                            Text.borderRadius(8);
                                            Text.backgroundColor(this.bcnIsOut(b) ? theme.p.tintFaint : theme.p.accent);
                                            Text.onClick((): void => {
                                                this.setBcnUse(b.mac, false);
                                            });
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('车外 · 增强');
                                            Text.fontSize(12);
                                            Text.fontColor(this.bcnIsOut(b) ? theme.p.text : theme.p.textDim);
                                            Text.textAlign(TextAlign.Center);
                                            Text.layoutWeight(1);
                                            Text.height(32);
                                            Text.borderRadius(8);
                                            Text.backgroundColor(this.bcnIsOut(b) ? theme.p.accent : theme.p.tintFaint);
                                            Text.onClick((): void => {
                                                this.setBcnUse(b.mac, true);
                                            });
                                        }, Text);
                                        Text.pop();
                                        // 两态一组（安卓 `seg-row`：`车内 · 抑制` / `车外 · 增强`，一次只可能选中一边）
                                        Row.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            If.create();
                                            if (!this.bcnIsOut(b)) {
                                                this.ifElseBranchUpdateFunction(0, () => {
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        // 车内：门槛输入框（安卓 `input.tune-input` -110~-20 step 1）+「≥ 此值判在车内」
                                                        Row.create();
                                                        // 车内：门槛输入框（安卓 `input.tune-input` -110~-20 step 1）+「≥ 此值判在车内」
                                                        Row.width('100%');
                                                    }, Row);
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('信号门槛');
                                                        Text.fontSize(11);
                                                        Text.fontColor(theme.p.textDim);
                                                    }, Text);
                                                    Text.pop();
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Blank.create();
                                                    }, Blank);
                                                    Blank.pop();
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.create({ text: this.editBcn === b.mac ? this.bcnRssiText : String(b.rssi) });
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.width(64);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.height(30);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.fontSize(12);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.fontColor('#FFFFFF');
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.textAlign(TextAlign.End);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.backgroundColor(theme.p.tintFaint);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.borderRadius(6);
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.onFocus((): void => {
                                                            this.editBcn = b.mac;
                                                            this.bcnRssiText = String(b.rssi);
                                                        });
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.onBlur((): void => {
                                                            this.commitBcnRssi(b.mac, b.rssi);
                                                        });
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.onSubmit((): void => {
                                                            this.commitBcnRssi(b.mac, b.rssi);
                                                        });
                                                        // ★ 2026-11-17（用户：「信标中的信号门槛值不可设置，输入框数字改白色」）：
                                                        //   ① 数字补白色（原来没写 fontColor，走默认暗色，看不清）；
                                                        //   ② 编辑期间读 `bcnRssiText` 而不是 `String(b.rssi)` —— 旧实现每敲一键就
                                                        //      `beaconRows = Preferences.beacons()` 重建列表，输入框被落盘值顶回去，
                                                        //      表现为「根本打不进去」。现在 onChange 只写盘不重建，失焦再统一纠正/回填。
                                                        TextInput.onChange((vv: string): void => {
                                                            this.bcnRssiText = vv;
                                                            this.setBcnRssi(b.mac, vv);
                                                        });
                                                    }, TextInput);
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('dBm');
                                                        Text.fontSize(10);
                                                        Text.fontColor(theme.p.textDim);
                                                        Text.margin({ left: 4 });
                                                    }, Text);
                                                    Text.pop();
                                                    // 车内：门槛输入框（安卓 `input.tune-input` -110~-20 step 1）+「≥ 此值判在车内」
                                                    Row.pop();
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('≥ 此值判在车内');
                                                        Text.fontSize(10);
                                                        Text.fontColor(theme.p.textDim);
                                                        Text.opacity(0.75);
                                                        Text.width('100%');
                                                    }, Text);
                                                    Text.pop();
                                                });
                                            }
                                            else {
                                                this.ifElseBranchUpdateFunction(1, () => {
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        // 车外：不设门槛，只并入采样（安卓原文）
                                                        Text.create('用途：不设门槛、不判断车内外；只把读数并进采样，和车钥匙信号取更强的那一路上报，' +
                                                            '用来把解锁波形和判定门槛调得更贴手');
                                                        // 车外：不设门槛，只并入采样（安卓原文）
                                                        Text.fontSize(10);
                                                        // 车外：不设门槛，只并入采样（安卓原文）
                                                        Text.fontColor(theme.p.textDim);
                                                        // 车外：不设门槛，只并入采样（安卓原文）
                                                        Text.width('100%');
                                                        // 车外：不设门槛，只并入采样（安卓原文）
                                                        Text.lineHeight(16);
                                                    }, Text);
                                                    // 车外：不设门槛，只并入采样（安卓原文）
                                                    Text.pop();
                                                });
                                            }
                                        }, If);
                                        If.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Row.create();
                                            Row.width('100%');
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Blank.create();
                                        }, Blank);
                                        Blank.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('移除');
                                            Text.fontSize(11);
                                            Text.fontColor(theme.p.warn);
                                            Text.padding({ left: 10, right: 2, top: 4, bottom: 2 });
                                            Text.onClick((): void => {
                                                this.removeBeacon(b.mac);
                                            });
                                        }, Text);
                                        Text.pop();
                                        Row.pop();
                                        Column.pop();
                                    };
                                    this.forEachUpdateFunction(elmtId, this.beaconRows, forEachItemGenFunction, (b: BeaconItem): string => b.mac + '#' + this.bcnDataVer, false, false);
                                }, ForEach);
                                ForEach.pop();
                            });
                        }
                    }, If);
                    If.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.create(this.bcnHint);
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.fontSize(10);
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.fontColor(theme.p.textDim);
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.opacity(0.8);
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.width('100%');
                        // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                        //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                        //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                        // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                        Text.margin({ top: 6 });
                    }, Text);
                    // ★ 2026-11-16（对齐安卓）：安卓的添加入口只有「下方扫描列表里点一台」，
                    //   没有手填 MAC / 选位置 / 选模式的表单 —— 那套表单会拼出「车外 + 抑制」这种无意义组合。
                    //   本端照此收口：加入一律按「车内 · 抑制 / 门槛 -70」起手，加入后再点两态改用途、填门槛。
                    // ── 判据扫描状态行（安卓 `bcnBgHint`）+ 两个按钮 ──
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-17（用户：「开始扫描和清空全部信标修改为按钮形式，样式参考立即进入和结束按钮」）
                        Row.create({ space: 8 });
                        // ★ 2026-11-17（用户：「开始扫描和清空全部信标修改为按钮形式，样式参考立即进入和结束按钮」）
                        Row.width('100%');
                        // ★ 2026-11-17（用户：「开始扫描和清空全部信标修改为按钮形式，样式参考立即进入和结束按钮」）
                        Row.margin({ top: 4 });
                    }, Row);
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new ActBtn(this, {
                                    label: this.bcnScanBtn,
                                    onSelect: (): void => {
                                        if (BeaconSense.testActive()) {
                                            BeaconSense.stopTest();
                                        }
                                        else {
                                            // ★ 2026-11-17（对齐安卓 `startScan()`）：手动扫描**不限时长**，
                                            //   一直扫到用户点停或 30s 零帧被接管 —— 原来传 30000 是固定窗口，已去掉。
                                            BeaconSense.forceTest();
                                        }
                                        this.beaconText = BeaconSense.statusText();
                                        this.scanRowsUi = BeaconSense.scanRows();
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2683, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: this.bcnScanBtn,
                                        onSelect: (): void => {
                                            if (BeaconSense.testActive()) {
                                                BeaconSense.stopTest();
                                            }
                                            else {
                                                // ★ 2026-11-17（对齐安卓 `startScan()`）：手动扫描**不限时长**，
                                                //   一直扫到用户点停或 30s 零帧被接管 —— 原来传 30000 是固定窗口，已去掉。
                                                BeaconSense.forceTest();
                                            }
                                            this.beaconText = BeaconSense.statusText();
                                            this.scanRowsUi = BeaconSense.scanRows();
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: this.bcnScanBtn,
                                    onSelect: (): void => {
                                        if (BeaconSense.testActive()) {
                                            BeaconSense.stopTest();
                                        }
                                        else {
                                            // ★ 2026-11-17（对齐安卓 `startScan()`）：手动扫描**不限时长**，
                                            //   一直扫到用户点停或 30s 零帧被接管 —— 原来传 30000 是固定窗口，已去掉。
                                            BeaconSense.forceTest();
                                        }
                                        this.beaconText = BeaconSense.statusText();
                                        this.scanRowsUi = BeaconSense.scanRows();
                                    }
                                });
                            }
                        }, { name: "ActBtn" });
                    }
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new ActBtn(this, {
                                    label: '清空全部信标',
                                    danger: true,
                                    onSelect: (): void => {
                                        const before: number = Preferences.beacons().length;
                                        Preferences.setBeacons([]);
                                        Logger.add('[信标] 已清空全部信标（原 ' + before + ' 台）');
                                        this.beaconRows = [];
                                        this.bcnDataVer = this.bcnDataVer + 1;
                                        BeaconSense.clearDevs();
                                        BeaconSense.refreshScanNeed();
                                        this.beaconText = BeaconSense.statusText();
                                        this.scanRowsUi = [];
                                    }
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/ble/BleView.ets", line: 2697, col: 9 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        label: '清空全部信标',
                                        danger: true,
                                        onSelect: (): void => {
                                            const before: number = Preferences.beacons().length;
                                            Preferences.setBeacons([]);
                                            Logger.add('[信标] 已清空全部信标（原 ' + before + ' 台）');
                                            this.beaconRows = [];
                                            this.bcnDataVer = this.bcnDataVer + 1;
                                            BeaconSense.clearDevs();
                                            BeaconSense.refreshScanNeed();
                                            this.beaconText = BeaconSense.statusText();
                                            this.scanRowsUi = [];
                                        }
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    label: '清空全部信标',
                                    danger: true,
                                    onSelect: (): void => {
                                        const before: number = Preferences.beacons().length;
                                        Preferences.setBeacons([]);
                                        Logger.add('[信标] 已清空全部信标（原 ' + before + ' 台）');
                                        this.beaconRows = [];
                                        this.bcnDataVer = this.bcnDataVer + 1;
                                        BeaconSense.clearDevs();
                                        BeaconSense.refreshScanNeed();
                                        this.beaconText = BeaconSense.statusText();
                                        this.scanRowsUi = [];
                                    }
                                });
                            }
                        }, { name: "ActBtn" });
                    }
                    // ★ 2026-11-17（用户：「开始扫描和清空全部信标修改为按钮形式，样式参考立即进入和结束按钮」）
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ── 扫描列表（安卓 `ipList`：名称 + N dBm / MAC + 「N s 前 · N 次」，点一台加入）──
                        if (this.scanRowsUi.length === 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(BeaconSense.testActive() ? '正在扫描…（列表为空）' : '未开始扫描');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                    Text.margin({ top: 2, bottom: 2 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                    //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                    //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                    Text.create(BeaconSense.scanHintText().length > 0
                                        ? BeaconSense.scanHintText()
                                        : ('可见 ' + this.scanRowsUi.length + ' 台'
                                            + (BeaconSense.ibCount() > 0 ? ' · 其中 ' + BeaconSense.ibCount() + ' 台 iBeacon' : '')));
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                    //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                    //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                    Text.fontSize(10);
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                    //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                    //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                    Text.fontColor(theme.p.textDim);
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                    //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                    //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                    Text.width('100%');
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                    //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                    //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                    Text.margin({ top: 2, bottom: 2 });
                                }, Text);
                                // ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：把原生三个计数摆出来 ——
                                //   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」。
                                //   安卓为什么要摆：旧版「扫描没跑起来」和「跑起来了但设备没在发」长得一模一样。
                                Text.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    ForEach.create();
                                    const forEachItemGenFunction = _item => {
                                        const d = _item;
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Column.create({ space: 2 });
                                            Column.width('100%');
                                            Column.padding({ top: 6, bottom: 6, left: 8, right: 8 });
                                            Column.borderRadius(8);
                                            Column.backgroundColor(theme.p.tintFaint);
                                            Column.margin({ top: 4 });
                                            Column.onClick((): void => {
                                                this.addBeaconFromRow(d);
                                            });
                                        }, Column);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Row.create({ space: 4 });
                                            Row.width('100%');
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create((d.name.length > 0 ? d.name : '（无名称）') + (d.sel ? ' · 已选' : ''));
                                            Text.fontSize(12);
                                            Text.fontColor(theme.p.text);
                                            Text.layoutWeight(1);
                                            Text.maxLines(1);
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            If.create();
                                            // ★ 3.06.79：这一帧被"指纹"认出来了 ⇒ 明示「指纹认出」，说明换 MAC 也能认回。
                                            if (d.fpMatch) {
                                                this.ifElseBranchUpdateFunction(0, () => {
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('指纹认出');
                                                        Text.fontSize(9);
                                                        Text.fontColor(theme.p.accent);
                                                        Text.padding({ left: 4, right: 4, top: 1, bottom: 1 });
                                                        Text.borderRadius(4);
                                                        Text.backgroundColor(theme.p.tintFaint);
                                                    }, Text);
                                                    Text.pop();
                                                });
                                            }
                                            // ★ 3.06.26（对齐安卓 3.24.62）：名称缺失也要能认出是 iBeacon。
                                            else {
                                                this.ifElseBranchUpdateFunction(1, () => {
                                                });
                                            }
                                        }, If);
                                        If.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            If.create();
                                            // ★ 3.06.26（对齐安卓 3.24.62）：名称缺失也要能认出是 iBeacon。
                                            if (d.ibUuid.length > 0) {
                                                this.ifElseBranchUpdateFunction(0, () => {
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('iBeacon');
                                                        Text.fontSize(9);
                                                        Text.fontColor(theme.p.accent);
                                                        Text.padding({ left: 4, right: 4, top: 1, bottom: 1 });
                                                        Text.borderRadius(4);
                                                        Text.backgroundColor(theme.p.tintFaint);
                                                    }, Text);
                                                    Text.pop();
                                                });
                                            }
                                            else {
                                                this.ifElseBranchUpdateFunction(1, () => {
                                                });
                                            }
                                        }, If);
                                        If.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(d.rssi + ' dBm');
                                            Text.fontSize(10);
                                            Text.fontColor(d.rssi <= -85 ? theme.p.textDim : theme.p.text);
                                        }, Text);
                                        Text.pop();
                                        Row.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Row.create();
                                            Row.width('100%');
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('MAC ' + d.mac);
                                            Text.fontSize(10);
                                            Text.fontColor(theme.p.textDim);
                                            Text.layoutWeight(1);
                                            Text.maxLines(1);
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(d.ageSec + 's 前 · ' + d.hits + ' 次');
                                            Text.fontSize(10);
                                            Text.fontColor(theme.p.textDim);
                                        }, Text);
                                        Text.pop();
                                        Row.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            If.create();
                                            // ★ 3.06.26（对齐安卓 3.24.62）：iBeacon 身份行 —— UUID 缩略 · Major/Minor · 1m 标称。
                                            //   用户照规格书或配置 App 上一眼就能对上，不用再拿 MAC 一位一位比。
                                            if (d.ibUuid.length > 0) {
                                                this.ifElseBranchUpdateFunction(0, () => {
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Row.create({ space: 4 });
                                                        Row.width('100%');
                                                    }, Row);
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create('iBeacon');
                                                        Text.fontSize(10);
                                                        Text.fontColor(theme.p.textDim);
                                                    }, Text);
                                                    Text.pop();
                                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                        Text.create(this.ibShort(d.ibUuid) + ' · M' + d.ibMajor + '/' + d.ibMinor
                                                            + (d.ibTx !== 0 ? ' · ' + d.ibTx + 'dBm@1m' : ''));
                                                        Text.fontSize(10);
                                                        Text.fontColor(theme.p.text);
                                                        Text.layoutWeight(1);
                                                        Text.maxLines(1);
                                                    }, Text);
                                                    Text.pop();
                                                    Row.pop();
                                                });
                                            }
                                            else {
                                                this.ifElseBranchUpdateFunction(1, () => {
                                                });
                                            }
                                        }, If);
                                        If.pop();
                                        Column.pop();
                                    };
                                    this.forEachUpdateFunction(elmtId, this.scanRowsUi, forEachItemGenFunction, (d: ScanRow): string => {
                                        // ★ 3.06.26（对齐安卓 3.24.62「iBeacon 身份也进签名，否则扫到一台 iBeacon 后
                                        //   这几行文字永远不刷新」）：iBeacon 身份参与行 key。
                                        return d.mac + '@' + d.rssi + '#' + this.bcnVer
                                            + (d.ibUuid.length > 0 ? '|' + d.ibUuid + '/' + d.ibMajor + '/' + d.ibMinor : '');
                                    }, false, false);
                                }, ForEach);
                                ForEach.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanTip`「扫不到？」三条）：
                                    //   "扫不到"九成是信标自己的配置问题，跟手机没关系 —— 不写清楚，用户会一直怀疑 App。
                                    //   文案逐条照安卓（含 02~0A / C8 / 发射功率 3 这些具体值）。
                                    Column.create({ space: 2 });
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanTip`「扫不到？」三条）：
                                    //   "扫不到"九成是信标自己的配置问题，跟手机没关系 —— 不写清楚，用户会一直怀疑 App。
                                    //   文案逐条照安卓（含 02~0A / C8 / 发射功率 3 这些具体值）。
                                    Column.width('100%');
                                    // ★ 3.06.38（对齐安卓 3.24.62 `ipScanTip`「扫不到？」三条）：
                                    //   "扫不到"九成是信标自己的配置问题，跟手机没关系 —— 不写清楚，用户会一直怀疑 App。
                                    //   文案逐条照安卓（含 02~0A / C8 / 发射功率 3 这些具体值）。
                                    Column.margin({ top: 8 });
                                }, Column);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('扫不到？');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.fontWeight(FontWeight.Medium);
                                    Text.width('100%');
                                }, Text);
                                Text.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('① 确认信标已插电（USB 供电，拔掉就停）');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                }, Text);
                                Text.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('② 广播间隔设 02~0A（100~500ms）—— 设成 C8（10 秒）时，扫 10 秒才收到 1 帧');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                }, Text);
                                Text.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('③ 发射功率至少 3（0dBm）—— 1 是 -23dBm，隔着车门基本收不到');
                                    Text.fontSize(10);
                                    Text.fontColor(theme.p.textDim);
                                    Text.width('100%');
                                }, Text);
                                Text.pop();
                                // ★ 3.06.38（对齐安卓 3.24.62 `ipScanTip`「扫不到？」三条）：
                                //   "扫不到"九成是信标自己的配置问题，跟手机没关系 —— 不写清楚，用户会一直怀疑 App。
                                //   文案逐条照安卓（含 02~0A / C8 / 发射功率 3 这些具体值）。
                                Column.pop();
                            });
                        }
                    }, If);
                    If.pop();
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-11-16：外壳/头部/折叠与「控车」卡同构（口径同 suppressCard 注释）。
        Column.pop();
    }
    // ══════════════ 四板块用到的几个小动作 ══════════════
    /** 有"信标 + 车内外拦截"在生效？——决定磁力手势与临停是否允许共存（对齐安卓分流前提）。 */
    private beaconSwActive(): boolean {
        return Preferences.cabinGuard() && Preferences.beacons().length > 0;
    }
    private applyMagJump(v: number): void {
        let n: number = Math.floor(v);
        if (n < 100) {
            n = 100;
        }
        if (n > 3000) {
            n = 3000;
        }
        this.magJump = n;
        Preferences.setMagJumpUt(n);
        MagSense.refresh();
    }
    /**
     * 磁力页互斥 toast（安卓 `ipMagExclToast` 原文）：
     * 「没配信标：磁铁只能干一件事 —— 已自动关掉另一个，现在按 X 走」。
     */
    private magExclToast(keep: string): void {
        promptAction.showToast({ message: '没配信标：磁铁只能干一件事 —— 已自动关掉另一个，现在按「' + keep + '」走' });
    }
    /** 磁力页互斥提示（安卓 `magExclHint` 原文，`ipPaint` 按"配没配信标 + 判据开没开"实时切换）。 */ private magExclHint(): string {
        const has: boolean = Preferences.beaconOn() && Preferences.beacons().length > 0;
        return has
            ? '已配信标：车内碰磁铁 ⇒ 进「临时下车」；车外碰磁铁 ⇒ 按车锁状态解 / 锁。两个开关可以同时开。'
            : '没配信标：分不清你在车内还是车外 ⇒「碰磁铁进临时下车」和「磁力解锁 / 上锁」只能选一个，打开一个会自动关掉另一个。';
    }
    /** 诊断行的 开/关（安卓 `ipDiag` 的 `yn()` 同款）。 */
    private yn(v: boolean): string {
        return v ? '开' : '关';
    }
    /**
     * ★ 3.06.93（用户：「参考触发跳变的样式及策略」）：磁力信号门槛的落盘 ——
     *   **只在落在范围里才写**（与 `applyMagJumpInput` 同一策略）。
     *
     * 负数输入的现实问题：`InputType.Number` 的数字键盘没有负号，用户清空后敲 75
     * 会被提交时的 clamp 夹成 -40（最严，几乎不可能满足 → 磁力上锁永远不执行，
     * 真机 prefs 已经实证卡在 -40）。所以输入框改用 Normal + inputFilter，
     * 框里允许打负号；这里只负责"合法才落盘"，越界值留到失焦时统一纠正。
     */
    private applyMagRssiInput(s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < -100 || n > -40) {
            return;
        }
        if (n !== Preferences.magTrigRssi()) {
            Logger.add('[磁力] 信号门槛落盘=' + n + ' dBm');
        }
        Preferences.setMagTrigRssi(n);
        this.magRssiText = String(n);
    }
    /** 磁力门槛失焦/回车收尾：clamp -100~-40 + 回填 + toast（与 `commitMagJump` 同套路）。 */
    private commitMagRssi(): void {
        let n: number = Math.floor(Number(this.magRssiText));
        let fixed: boolean = false;
        if (!isFinite(n)) {
            n = Preferences.magTrigRssi();
            fixed = true;
        }
        else if (n < -100) {
            n = -100;
            fixed = true;
        }
        else if (n > -40) {
            n = -40;
            fixed = true;
        }
        this.applyMagRssiInput(String(n));
        this.magRssiText = String(n);
        if (n !== this.magRssiBase || fixed) {
            Logger.add('[输入] 磁力信号门槛提交：' + n + ' dBm' + (fixed ? '（已按范围纠正）' : ''));
            promptAction.showToast({
                message: fixed
                    ? ('范围 -100~-40，已改为 ' + n
                        + (n === -40 ? '（最严：几乎不可能满足，建议 -75）' : ''))
                    : ('磁力手势：强于 ' + n + ' dBm 才执行'),
            });
        }
    }
    /** 同步门槛文本 + 端点提示（-40/-100 两个端点要说清后果）。 */
    private refreshMagRssiUi(): void {
        this.magRssiText = String(Preferences.magTrigRssi());
    }
    /**
     * ★ 3.06.43（对齐安卓 3.24.22 `setLegacyPhone`）：车主手机号提交。
     *
     * 只收规范 11 位（1 开头）；不是 11 位就**不落盘**、只改提示 —— 安卓那边同样是
     * 「只收规范 11 位，写完立刻催重连」。落盘后清掉 code=40 的 pending 标记，
     * 再点一次「立即连接」让认证换号重跑一遍。
     */
    private commitLegacyPhone(): void {
        const d: string = Preferences.setLegacyOwnerPhone(this.legacyPhoneText);
        this.legacyPhoneText = d;
        if (d.length !== 11) {
            this.legacyPhoneHint = '要 11 位、1 开头的手机号，当前没保存。';
            promptAction.showToast({ message: '车主手机号要 11 位（1 开头），未保存' });
            return;
        }
        const masked: string = d.substring(0, 3) + '****' + d.substring(7);
        Logger.add('[老钥匙] 车主手机号落盘=' + masked + ' → 催一次重连（对齐安卓 setLegacyPhone）');
        this.legacyPhoneHint = '已保存 ' + masked + '：重连后再认证一次，code=40 就会消失。';
        promptAction.showToast({ message: '车主手机号已保存：' + masked });
        // 立刻催一次连接：认证候选表的第一位已换成这个号（见 LegacyFrames.resolveUid11Cands）。
        BleDaemon.restartFromUser();
    }
    /**
     * ★ 3.06.93（用户：「参考触发跳变的样式及策略」）：通道门槛输入框的落盘 ——
     *   只有落在 -90~-40 才写（同 `applyMagJumpInput`），越界值留给失焦时统一纠正。
     *   输入框用 Normal 键盘 + inputFilter，负号能打出来；用 Number 键盘会被夹成 -40。
     */
    private applyMicroGateInput(s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < -90 || n > -40) {
            return;
        }
        if (n !== this.microGateUi) {
            Logger.add('[微动] 通道信号门槛落盘=' + n + ' dBm');
        }
        this.microGateUi = n;
        Preferences.setMicroRssiGate(n).then((): void => { }).catch((): void => { });
        this.microStatusUi = MicroSwitch.statusText();
    }
    /** 通道门槛失焦/回车收尾：clamp -90~-40、回填、toast。 */
    private commitMicroGate(): void {
        let n: number = Math.floor(Number(this.microGateText));
        let fixed: boolean = false;
        if (!isFinite(n)) {
            n = this.microGateUi;
            fixed = true;
        }
        else if (n < -90) {
            n = -90;
            fixed = true;
        }
        else if (n > -40) {
            n = -40;
            fixed = true;
        }
        this.applyMicroGateInput(String(n));
        this.microGateText = String(n);
        Logger.add('[输入] 通道信号门槛提交：' + n + ' dBm' + (fixed ? '（已按范围纠正）' : ''));
        promptAction.showToast({
            message: fixed
                ? ('范围 -90~-40，已改为 ' + n + (n === -40 ? '（最严：需贴到车边才点亮）' : ''))
                : ('通道门槛 = ' + n + ' dBm' + (n === -40 ? '（最严）' : n === -90 ? '（最松）' : '')),
        });
    }
    /**
     * 触发跳变输入框的落盘（安卓 `input type=number min=100 max=3000 step=10`）。
     * 只在落在范围内才写：否则用户刚敲下的「1」「15」会被 clamp 成 100，输入框当场跳数。
     */
    private applyMagJumpInput(s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < 100 || n > 3000) {
            return;
        }
        if (n !== Preferences.magJumpUt()) {
            Logger.add('[磁力] 触发跳变落盘=' + n);
        }
        this.magJump = n;
        Preferences.setMagJumpUt(n);
        MagSense.refresh();
    }
    /**
     * ★ 2026-11-17：手势跳变**失焦/回车**统一收尾（clamp + 回填 + toast）。
     * 旧实现越界静默 return，用户敲 50 或 5000 时既不落盘也不提示、框里还留着那个数，
     * 于是「不知是否生效」。安卓是 `input type=number min=100 max=3000`，浏览器会自己纠正并在失焦后生效。
     */
    private commitMagJump(): void {
        let n: number = Math.floor(Number(this.magJumpText));
        let fixed: boolean = false;
        if (!isFinite(n)) {
            n = Preferences.magJumpUt();
            fixed = true;
        }
        else if (n < 100) {
            n = 100;
            fixed = true;
        }
        else if (n > 3000) {
            n = 3000;
            fixed = true;
        }
        this.applyMagJumpInput(String(n));
        this.magJumpText = String(n);
        if (n !== this.magJumpBase || fixed) {
            Logger.add('[输入] 触发跳变提交：' + n + (fixed ? '（已按范围纠正）' : ''));
            promptAction.showToast({
                message: fixed ? ('范围 100~3000，已改为 ' + n) : ('触发跳变已保存：' + n + ' μT/200ms'),
            });
        }
    }
    /** 临停触发跳变输入框（独立键，安卓 `ipJumpPeakIn`）。 */
    private applyTempJumpInput(s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < 100 || n > 3000) {
            return;
        }
        if (n !== Preferences.tempJumpUt()) {
            Logger.add('[磁力] 临停触发跳变落盘=' + n);
        }
        Preferences.setTempJumpUt(n);
        MagSense.refresh();
    }
    /** ★ 2026-11-17：临停跳变失焦/回车收尾（clamp + 回填 + toast）。 */
    private commitTempJump(): void {
        let n: number = Math.floor(Number(this.tempJumpText));
        let fixed: boolean = false;
        if (!isFinite(n)) {
            n = Preferences.tempJumpUt();
            fixed = true;
        }
        else if (n < 100) {
            n = 100;
            fixed = true;
        }
        else if (n > 3000) {
            n = 3000;
            fixed = true;
        }
        this.applyTempJumpInput(String(n));
        this.tempJumpText = String(n);
        if (n !== this.tempJumpBase || fixed) {
            Logger.add('[输入] 临停触发跳变提交：' + n + (fixed ? '（已按范围纠正）' : ''));
            promptAction.showToast({
                message: fixed ? ('范围 100~3000，已改为 ' + n) : ('临停触发跳变已保存：' + n + ' μT/200ms'),
            });
        }
    }
    /** 临停时长输入框（安卓 `ipTempMin`：min=1 max=60，单位「分」）。 */
    private applyTempMinInput(s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < 1 || n > 60) {
            return;
        }
        if (n !== Preferences.tempAwayMin()) {
            Logger.add('[磁力] 临停时长落盘=' + n + ' 分');
        }
        Preferences.setTempAwayMin(n);
        this.applyTempMinRefresh();
    }
    /** ★ 2026-11-17：临停时长失焦/回车收尾（clamp + 回填 + toast）。 */
    private commitTempMin(): void {
        let n: number = Math.floor(Number(this.tempMinText));
        let fixed: boolean = false;
        if (!isFinite(n)) {
            n = Preferences.tempAwayMin();
            fixed = true;
        }
        else if (n < 1) {
            n = 1;
            fixed = true;
        }
        else if (n > 60) {
            n = 60;
            fixed = true;
        }
        this.applyTempMinInput(String(n));
        this.tempMinText = String(n);
        if (n !== this.tempMinBase || fixed) {
            Logger.add('[输入] 临停时长提交：' + n + ' 分' + (fixed ? '（已按范围纠正）' : ''));
            promptAction.showToast({
                message: fixed ? ('范围 1~60 分，已改为 ' + n) : ('临停时长已保存：' + n + ' 分'),
            });
        }
    }
    private applyTempMin(v: number): void {
        let n: number = Math.floor(v);
        if (n < 1) {
            n = 1;
        }
        if (n > 60) {
            n = 60;
        }
        Preferences.setTempAwayMin(n);
        this.applyTempMinRefresh();
    }
    /** 时长选中态依赖 `Preferences.tempAwayMin()` 的返回值 —— 落盘后必须让本页重算一次。 */
    private applyTempMinRefresh(): void {
        this.magTemp = Preferences.magTempOn();
        this.magText = MagSense.briefText();
    }
    /** 临时下车角标（安卓 `#ipTempTag`：未开启 ghost / 剩 mm:ss），与长句状态分开省横向空间。 */
    private tempTagText(): string {
        if (!Preferences.tempParkEnabled()) {
            return '未开启';
        }
        if (!TempAway.active()) {
            return '开（无期限）';
        }
        const s: number = TempAway.remainSec();
        const mm: number = Math.floor(s / 60);
        const ss: number = s % 60;
        return '剩 ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
    }
    /** 该信标是不是「车外 · 增强」（安卓 `isOut = mode==='boost' || role==='out'`）。 */
    private bcnIsOut(b: BeaconItem): boolean {
        return b.mode === 'boost' || b.role === 'out';
    }
    /**
     * 实时读数文本（安卓 `ipPaintBcnNow`：`parseInt(nowRssi)` 非负 = 最近 6s 没收到 ⇒「未扫到」）。
     * ★ `tick` 只用于在属性表达式里**建立对 `bcnVer` 的依赖**（值本身不用）：
     *   每拍重算文本即可，**不能靠重建整行** —— 重建会毁掉正在输入的门槛框。
     */
    private bcnNowText(mac: string, tick: number): string {
        if (tick < 0) {
            return '';
        }
        const r: number = BeaconSense.liveOf(mac);
        if (r >= 0) {
            // ★ 2026-11-17（对齐安卓 `ipPaintBcnNow` + `rssiOf`）：0 = 最近 **3s** 没收到这台信标的帧
            //   （安卓 `nowRssi` 与判据同一个新鲜期 `BEACON_FRESH_MS=3000`，不是 6s）。
            //   「没收到」有两种完全不同的处境：
            //     ① 扫描根本没跑（`needScan` 要求车机帧 60s 内新鲜，车不在附近就不扫）→「未扫（等车机信号）」
            //     ② 扫描在跑、就是这台没帧 → 「未扫到」（安卓原文案）
            if (BeaconSense.needScanReason() === 'on' || BeaconSense.testActive()) {
                return '未扫到';
            }
            return '未扫（等车机信号）';
        }
        return r + ' dBm';
    }
    /** 实时读数配色：未扫到灰 / 命中亮 / ≤-85 弱化变灰（安卓 `.hit` 白、`.weak` 暗）。`tick` 同 `bcnNowText`，只建依赖。 */
    private bcnNowColor(b: BeaconItem, tick: number): string {
        if (tick < 0) {
            return theme.p.textDim;
        }
        const r: number = BeaconSense.liveOf(b.mac);
        if (r >= 0) {
            return theme.p.textDim;
        }
        if (!this.bcnIsOut(b) && r >= b.rssi) {
            return theme.p.text;
        }
        return r <= -85 ? theme.p.textDim : theme.p.accent;
    }
    /** 两态切换（安卓 `data-bcnuse` 点击 = 同时写 role + mode，杜绝「车外 + 抑制」这种组合）。 */
    private setBcnUse(mac: string, out: boolean): void {
        const list: BeaconItem[] = Preferences.beacons();
        const key: string = BeaconSense.norm(mac);
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) === key) {
                list[i].role = out ? 'out' : 'in';
                list[i].mode = out ? 'boost' : 'sup';
            }
        }
        Preferences.setBeacons(list);
        this.beaconRows = Preferences.beacons();
        // 结构变了（用途切换）→ 让条目按新数据重建一次（节拍不再重建，见 `bcnDataVer` 注释）。
        this.bcnDataVer = this.bcnDataVer + 1;
        BeaconSense.refreshScanNeed();
        this.beaconText = BeaconSense.statusText();
    }
    /** 门槛输入框（安卓 `input.tune-input` min=-110 max=-20 step=1）：只有合法负数才落盘。 */
    private setBcnRssi(mac: string, s: string): void {
        const n: number = Math.floor(Number(s));
        if (!isFinite(n) || n < -110 || n > -20) {
            return;
        }
        const list: BeaconItem[] = Preferences.beacons();
        const key: string = BeaconSense.norm(mac);
        let changed: boolean = false;
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) === key && list[i].rssi !== n) {
                list[i].rssi = n;
                changed = true;
            }
        }
        if (changed) {
            Preferences.setBeacons(list);
            // ★ 2026-11-17：**刻意不 `this.beaconRows = Preferences.beacons()`** ——
            //   那个赋值会让 ForEach 拿到新数组、把正在输入的 TextInput 顶回落盘值，
            //   用户每敲一个数字就被重置一次（旧版「门槛不可设置」的真因）。
            //   列表刷新统一挪到失焦那一刻（`commitBcnRssi`）。
            this.beaconText = BeaconSense.statusText();
        }
    }
    /**
     * ★ 2026-11-17：门槛输入框**失焦/回车**统一收尾 —— clamp 到 -110~-20、写盘、回填、刷新列表、toast。
     * `oldRssi` 是进来时的落盘值（编辑期间被清掉时用它回填，不至于把行卡在空文本上）。
     */
    private commitBcnRssi(mac: string, oldRssi: number): void {
        const raw: number = Math.floor(Number(this.bcnRssiText));
        // ★ 越界/空值**回滚原值**，不 clamp：门槛是逐台手配的评测值（-110~-20），
        //   手滑多敲一位就把某台门槛钉死在 -110 反而更难发现；iOS/安卓 H5 的 number 框同样不代填。
        const ok: boolean = isFinite(raw) && raw >= -110 && raw <= -20;
        const final: number = ok ? raw : oldRssi;
        // ★ 只在"真的改了"或"被越界纠正"时提示：点一下框又点开、反复失焦不该刷 toast / 刷日志。
        const changed: boolean = ok && final !== oldRssi;
        if (ok) {
            this.setBcnRssi(mac, String(final));
        }
        this.bcnRssiText = String(final);
        this.editBcn = '';
        this.beaconRows = Preferences.beacons();
        // 失焦后重建一次，把刚保存的门槛显示成新值（编辑期间不重建，否则焦点必丢）。
        this.bcnDataVer = this.bcnDataVer + 1;
        this.beaconText = BeaconSense.statusText();
        if (changed || !ok) {
            Logger.add('[输入] 信标门槛提交：' + mac + ' = ' + final + ' dBm' + (ok ? '' : '（越界已回滚）'));
            promptAction.showToast({
                message: ok ? ('信号门槛已保存：' + final + ' dBm')
                    : ('超出 -110~-20，已恢复 ' + final + ' dBm'),
            });
        }
    }
    /** 从扫描列表点一台加入（安卓：`在下方扫描列表里点一台加入`），起手「车内 · 抑制 / -70」。 */
    private addBeaconFromRow(d: ScanRow): void {
        const list: BeaconItem[] = Preferences.beacons();
        const key: string = BeaconSense.norm(d.mac);
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) === key) {
                promptAction.showToast({ message: '这台信标已经在列表里了' });
                return;
            }
        }
        list.push({
            mac: d.mac,
            name: d.name,
            rssi: -70,
            role: 'in',
            mode: 'sup',
            // ★ 3.06.79（用户：「信标 Mac 地址不固定」）：绑定时把**广播指纹**一起落盘。
            //   这是"固定识别同一颗"的关键——以后它换 MAC 了，靠指纹就能认回来，不用重绑。
            fp: d.fp,
        });
        Preferences.setBeacons(list);
        // ★ 2026-11-17（对齐安卓 `addBeacon`）：加入也留痕（含用途与门槛，便于以后核对"是不是被人加过"）。
        Logger.add('[信标] 已加入 ' + d.mac + '（车内 · 抑制 · 门槛 -70，共 ' + list.length + ' 台' +
            '，指纹 ' + (d.fp.length > 0 ? d.fp : '无 · 只能按 MAC 认') + '）');
        this.beaconRows = list;
        this.bcnDataVer = this.bcnDataVer + 1;
        BeaconSense.refreshScanNeed();
        this.beaconText = BeaconSense.statusText();
        promptAction.showToast({ message: '已加入信标（点「车内 · 抑制 / 车外 · 增强」改用途）' });
        if (d.fp.length === 0) {
            promptAction.showToast({ message: '这台广播里没有可固定识别的指纹，换 MAC 后需重新绑定' });
        }
    }
    /** 信标卡头角标（安卓 `#ipBcnTag`：判据关 ⇒ `已关`，开着 ⇒ `N 个`）。 */
    private bcnTagText(): string {
        if (!Preferences.beaconOn()) {
            return '已关';
        }
        return Preferences.beacons().length + ' 个';
    }
    /**
     * ★ 3.06.79：每台信标的"固定识别"依据（指纹）。
     *   iBeacon 直接摊开 UUID/Major/Minor（这本来就是最稳的身份）；
     *   普通 BLE 只显示 AD 摘要的前几位（完整串太长，界面上放不下也没人读）。
     */
    private bcnFpText(b: BeaconItem): string {
        const fp: string = b.fp ? b.fp : '';
        if (fp.length === 0) {
            return '固定识别：未记指纹 · 只按 MAC，换地址会掉线（下次扫到同名会自动补记）';
        }
        if (fp.startsWith('IB:')) {
            return '固定识别：iBeacon ' + fp.substring(3);
        }
        const hex: string = fp.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
        return '固定识别：广播指纹 ' + (hex.length > 12 ? hex.substring(0, 12) + '…' : hex) +
            '（换 MAC 也能认回）';
    }
    /** 判据扫描状态（安卓 `bcnBgHint` 四选一）。 */
    /**
     * ★ 3.06.26（对齐安卓 3.24.62）：iBeacon UUID 缩略。
     *   安卓原逻辑：长度 ≥12 时取前 8 + `…` + 后 4（`8075…9b3f`），否则原样。
     */
    private ibShort(u: string): string {
        if (u.length >= 12) {
            return u.substring(0, 8) + '…' + u.substring(u.length - 4);
        }
        return u;
    }
    private bcnScanText(): string {
        // ★ 2026-11-17（用户：「启用信标判据，显示未扫到」）：按 `needScanReason()` 的真实原因分条说，
        //   尤其把「等车机信号」单独拎出来 —— 这是真机上最常遇到的一条（车不在附近就不扫，
        //   锅里没有车机帧，条目自然一直「未扫」）。
        const rs: string = BeaconSense.needScanReason();
        if (rs === 'test') {
            return '判据扫描：手动测试中（强制扫，不看车机信号）';
        }
        if (rs === 'nobeacon') {
            return '判据扫描：未配置信标';
        }
        if (rs === 'off') {
            return '判据扫描：判据与增强都关着';
        }
        if (rs === 'on') {
            // ★ 2026-11-17（对齐安卓 `bcnScanOn`）：需要扫但扫描器实际没注册 → 「未运行 —— 检查蓝牙」。
            if (!BeaconSense.scanAliveNow()) {
                return '判据扫描：未运行 —— 检查蓝牙是否打开 / 扫描权限';
            }
            return '判据扫描：常驻运行中（离开本页也在扫）';
        }
        if (rs === 'waitcar') {
            return '判据扫描：等车机信号 —— 60s 内没扫到车机帧就先不扫（车在附近即自动开扫）';
        }
        return '判据扫描：看门狗停扫（重建失败多次）→ 扫到车机帧即恢复';
    }
    private addBeacon(): void {
        const mac: string = BeaconSense.norm(this.newBcnMac);
        if (mac.length < 6) {
            promptAction.showToast({ message: '先填信标 MAC（蓝牙地址）' });
            return;
        }
        const list: BeaconItem[] = Preferences.beacons();
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) === mac) {
                promptAction.showToast({ message: '这台信标已经在列表里了' });
                return;
            }
        }
        list.push({
            mac: this.newBcnMac.trim().toUpperCase(),
            name: '',
            rssi: this.newBcnRssi,
            role: this.newBcnRole,
            mode: this.newBcnMode,
        });
        Preferences.setBeacons(list);
        this.beaconRows = list;
        this.newBcnMac = '';
        this.bcnDataVer = this.bcnDataVer + 1;
        BeaconSense.refreshScanNeed();
        this.beaconText = BeaconSense.statusText();
        promptAction.showToast({ message: '已添加信标' });
    }
    private removeBeacon(mac: string): void {
        const list: BeaconItem[] = Preferences.beacons();
        const keep: BeaconItem[] = [];
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) !== BeaconSense.norm(mac)) {
                keep.push(list[i]);
            }
        }
        Preferences.setBeacons(keep);
        // ★ 2026-11-17（对齐安卓 `removeBeacon`）：移除必须留痕。
        //   上一轮排查「信标配置莫名变空」时，就是卡在"移除/清空都不打日志" —— 看不出是谁动的。
        Logger.add('[信标] 已移除 ' + mac + '（剩 ' + keep.length + ' 台）');
        this.beaconRows = keep;
        this.bcnDataVer = this.bcnDataVer + 1;
        BeaconSense.refreshScanNeed();
        this.beaconText = BeaconSense.statusText();
    }
    /**
     * 开关行（H5 .kv.switch-row），★ 2026-11-08：说明改为「长按标题就地弹出」。
     *
     * 与卡② 参数行同一套手势（`tipDown`/`tipMove`/`disarmTip`）与同一个气泡样式，
     * 所以两张卡的交互一致：按住标题 400ms 出气泡、抬手即收、滚页面不误弹。
     * ★ 为什么气泡的 Text 直接写在这里、不抽成子 Builder：带值参数的 @Builder
     *   再套一层，内层对 `tipKey` 的读取容易在增量更新里被跳过（本页 StepChip 踩过同款坑）。
     */
    // ── ★ 2026-11-15（用户：「WiFi抑制不再显示列表，仅读取手机是否连接WiFi」）──
    //   原来这里的「WiFi 名称选择」整套（openSsidPick / refreshSsidOptions /
    //   isSsidSelected / ssidHint / toggleSsidPick / ssidRow）连同 @Local 状态一起删掉了：
    //   判据只剩"手机连没连 WiFi"，界面上没有可选项，也就没有可维护的名单。
    switchRow(key: string, msg: string, label: string, on: boolean, cb: (v: boolean) => void, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(46);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(14);
            Text.fontColor(theme.p.text);
            Text.onTouch((e?: TouchEvent): void => {
                if (e === undefined) {
                    return;
                }
                if (e.type === TouchType.Down) {
                    this.tipDown(key, e);
                }
                else if (e.type === TouchType.Move) {
                    this.tipMove(e);
                }
                else {
                    this.disarmTip();
                }
            });
            Text.bindPopup(this.tipKey === key, {
                message: msg,
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Toggle.create({ type: ToggleType.Switch, isOn: on });
            Toggle.selectedColor(theme.p.accent);
            Toggle.onChange((v: boolean): void => {
                cb(v);
            });
        }, Toggle);
        Toggle.pop();
        Row.pop();
    }
    /**
     * 可长按看说明的普通标题（控车设置里那些「标题 + 右侧读数/按钮」行）。
     * @param fs 字号：14 = 普通设置项；12 = 分节标题（配合 tipHead 用一致）
     * @param dim true = 次要色（补偿量 / 延迟 / 跨度这类子参数）
     */
    tipText(key: string, msg: string, label: string, fs: number, dim: boolean, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
            //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
            Text.create(label);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
            //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
            Text.fontSize(fs);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
            //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
            Text.fontColor(dim ? theme.p.textDim : theme.p.text);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
            //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
            Text.onTouch((e?: TouchEvent): void => {
                if (e === undefined) {
                    return;
                }
                if (e.type === TouchType.Down) {
                    this.tipDown(key, e);
                }
                else if (e.type === TouchType.Move) {
                    this.tipMove(e);
                }
                else {
                    this.disarmTip();
                }
            });
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
            //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
            Text.bindPopup(this.tipKey === key, {
                message: msg,
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：
        //   行尾 `?` 圆标撤掉，回到「长按标题就地弹说明」。
        Text.pop();
    }
    /** 分节标题（12fp 加粗 accent）——同样支持长按看说明。 */
    tipHead(key: string, msg: string, label: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.create(label);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.fontSize(12);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.fontWeight(FontWeight.Bold);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.fontColor(theme.p.accent);
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.onTouch((e?: TouchEvent): void => {
                if (e === undefined) {
                    return;
                }
                if (e.type === TouchType.Down) {
                    this.tipDown(key, e);
                }
                else if (e.type === TouchType.Move) {
                    this.tipMove(e);
                }
                else {
                    this.disarmTip();
                }
            });
            // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
            Text.bindPopup(this.tipKey === key, {
                message: msg,
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        // ★ 2026-11-17（用户：「删除 ? 说明图标，继续沿用原来的长按显示说明」）：分节标题同理，只留长按。
        Text.pop();
    }
    /** 带加粗片段的说明文案（H5 .hint 的 <b> 片段）。 */
    hintText(parts: HintPart[], parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create();
            Text.width('100%');
            Text.margin({ top: 4, bottom: 6 });
        }, Text);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = _item => {
                const p = _item;
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Span.create(p.t);
                    Span.fontSize(11);
                    Span.lineHeight(17);
                    Span.fontColor(theme.p.textDim);
                    Span.fontWeight(p.b ? FontWeight.Bold : FontWeight.Normal);
                }, Span);
            };
            this.forEachUpdateFunction(elmtId, parts, forEachItemGenFunction, (p: HintPart) => p.t, false, false);
        }, ForEach);
        ForEach.pop();
        Text.pop();
    }
    // ══════════════ 车内抑制（2026-11-15 合并：媒体蓝牙抑制 + 车内判定（充电））══════════════
    /**
     * 「车内抑制」整块：标题 + 读数 + 两个方向开关 + 媒体蓝牙绑定行 + 已配对列表 + 充电读数。
     *
     * ★ 2026-11-15（用户：「将媒体蓝牙抑制、车内判断（充电）合并为车内抑制」）：
     *   原来两块（媒体蓝牙抑制 / 车内判定（充电））语义都是"人在车内 ⇒ 不做自动动作"，
     *   只是**证据**不同（媒体蓝牙连接态 / 车内充电 + GATT 链路）。合并后：
     *     · 一个读数行（`inCarStatus`，2s 刷新）说清命中哪条证据；
     *     · 两个方向开关（抑制解锁 / 抑制上锁）对两条证据统一生效；
     *     · 媒体蓝牙绑定行搬到这里（充电证据不要求绑定，只要求 GATT 链路）。
     * ★ 为什么无参：内部直接读 this.* 的 @Local，
     *   带值参数的 @Builder 不建立依赖，改了不重绘（本页踩过两次）。
     * ★ 为什么绑定要单独走一次：媒体蓝牙是**经典(EDR)地址**，与控车 BLE 的
     *   车机地址是两套（dual-mode 车机两个地址不一致），不能复用 ble_target_mac。
     */
    inCarSuppressBlock(parent = null) {
        // ★ 2026-11-17（用户：「一并抹平」+「继续抹平」）：安卓把「车内外拦截」放在抑制卡的最上方
        //   （`index.html` L1347 `#rowCabinGuard`，在「媒体抑制」标签之前、抑制卡里第一条设置），
        //   信标页里没有这颗开关。它管的是"信标判在车内时拦不拦"，不吃「车内抑制」那三条证据，
        //   所以摆在「车内抑制」分组标题**之前**，不塞进分组里。
        this.switchRow.bind(this)('cabinGuard', '判在车内 ⇒ 不自动解锁、离开时整条链不执行（不上锁/不熄火/不关窗）。手动按钮不受影响。\n' +
            '判据只来自信标：任一「车内 · 抑制」信标命中即算在车内。', '车内外拦截', this.cabinGuardUi, (on: boolean): void => {
            this.cabinGuardUi = on;
            Preferences.setCabinGuard(on);
            this.magText = MagSense.briefText();
        });
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.margin({ top: 12 });
        }, Row);
        this.tipHead.bind(this)('incar', TIP_INCAR, '车内抑制');
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.inCarStatus);
            Text.fontSize(10);
            Text.fontColor(this.inCarStatus.indexOf('未') === 0 ? theme.p.textDim : '#FFFFFF');
            Text.layoutWeight(1);
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
            Text.textAlign(TextAlign.End);
            Text.margin({ left: 8 });
        }, Text);
        Text.pop();
        Row.pop();
        // ── ① 充电抑制：开关 + 下方小字（充电状态）──
        this.switchRow.bind(this)('incarCharge', TIP_INCAR_CHARGE, '充电抑制', this.chargeOn, (on: boolean): void => {
            this.chargeOn = on;
            Preferences.setInCarSuppressCharge(on).then((): void => {
                WirelessCharge.resetLogGate();
                WirelessCharge.syncState();
                InCarSuppress.syncState();
                this.wirelessStatus = WirelessCharge.statusText();
                this.inCarStatus = InCarSuppress.statusText();
            });
        });
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // 用户要求：「充电抑制后加开关，开关下方小字注释充电状态」
            // ★ 2026-11-15 互斥改造后与另两条同构：开关关着就不显示这行读数。
            if (this.chargeOn) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create();
                        Row.width('100%');
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.wirelessStatus);
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.layoutWeight(1);
                        Text.maxLines(2);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                        Text.margin({ left: 2, bottom: 2 });
                    }, Text);
                    Text.pop();
                    Row.pop();
                });
            }
            // ── ② 媒体抑制：开关 + 下一行选媒体蓝牙名称 ──
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ── ② 媒体抑制：开关 + 下一行选媒体蓝牙名称 ──
        this.switchRow.bind(this)('incarMedia', TIP_INCAR_MEDIA, '媒体抑制', this.mediaOn, (on: boolean): void => {
            this.mediaOn = on;
            Preferences.setInCarSuppressMedia(on).then((): void => {
                MediaBtProbe.resetLogGate();
                MediaBtProbe.refreshLink();
                MediaBtProbe.syncState();
                InCarSuppress.syncState();
                this.mediaStatus = MediaBtProbe.linkText();
                this.inCarStatus = InCarSuppress.statusText();
            });
            // 关掉时收起列表：留着展开态看起来像"这个功能还在用"
            if (!on) {
                this.mediaShowList = false;
            }
        });
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-15（用户：「蓝牙名称标签改为打开时显示，关闭时隐藏」）：
            //   媒体抑制关着时，绑定行与列表整段隐藏 —— 开关关着，"绑哪台车机"没有意义，
            //   留着反而像这个功能还在生效。
            if (this.mediaOn) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 媒体蓝牙名称选择行（「已绑定：X / 更换 / 解绑」+ 展开已配对列表）
                        Row.create({ space: 8 });
                        // 媒体蓝牙名称选择行（「已绑定：X / 更换 / 解绑」+ 展开已配对列表）
                        Row.width('100%');
                        // 媒体蓝牙名称选择行（「已绑定：X / 更换 / 解绑」+ 展开已配对列表）
                        Row.padding({ top: 10, bottom: 6 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: 2 });
                        Column.layoutWeight(1);
                        Column.alignItems(HorizontalAlign.Start);
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.mediaBound.length > 0 ? ('已绑定：' + this.mediaBound) : '未绑定车机媒体蓝牙');
                        Text.fontSize(13);
                        Text.fontColor(theme.p.text);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.mediaMac.length > 0
                            ? (this.mediaMac + ' · ' + this.mediaStatus)
                            : '先在系统「设置 → 蓝牙」与车机配对一次，再回这里选');
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    Text.pop();
                    Column.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.mediaShowList ? '收起' : (this.mediaBound.length > 0 ? '更换' : '绑定'));
                        Text.fontSize(12);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor('#FFFFFF');
                        Text.padding({ left: 12, right: 12, top: 6, bottom: 6 });
                        Text.borderRadius(RAD.s);
                        Text.backgroundColor(theme.p.accent);
                        Text.onClick((): void => {
                            this.mediaShowList = !this.mediaShowList;
                            if (this.mediaShowList) {
                                // 展开时才查已配对列表：getPairedDevices 是同步 binder，不展开不必查
                                this.mediaPairs = MediaBtProbe.pairedDevices();
                            }
                        });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.mediaBound.length > 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('解绑');
                                    Text.fontSize(12);
                                    Text.fontColor(theme.p.textDim);
                                    Text.padding({ left: 10, right: 10, top: 6, bottom: 6 });
                                    Text.borderRadius(RAD.s);
                                    Text.border({ width: 1, color: theme.p.cardGlassStroke });
                                    Text.onClick((): void => {
                                        MediaBtProbe.bind('', '').then((): void => {
                                            this.mediaBound = '';
                                            this.mediaMac = '';
                                            this.mediaStatus = MediaBtProbe.linkText();
                                            this.mediaShowList = false;
                                            promptAction.showToast({ message: '已解绑车机媒体蓝牙', duration: 1400 });
                                        });
                                    });
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    // 媒体蓝牙名称选择行（「已绑定：X / 更换 / 解绑」+ 展开已配对列表）
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.mediaShowList) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    If.create();
                                    if (this.mediaPairs.length === 0) {
                                        this.ifElseBranchUpdateFunction(0, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create('没有已配对的蓝牙设备。请先在系统「设置 → 蓝牙」里与车机配对（车机名通常以 BYD 开头），再回来这里选择。');
                                                Text.fontSize(11);
                                                Text.lineHeight(17);
                                                Text.fontColor(theme.p.textDim);
                                                Text.width('100%');
                                                Text.margin({ bottom: 6 });
                                            }, Text);
                                            Text.pop();
                                        });
                                    }
                                    else {
                                        this.ifElseBranchUpdateFunction(1, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Column.create({ space: 6 });
                                                Column.width('100%');
                                                Column.margin({ bottom: 6 });
                                            }, Column);
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                ForEach.create();
                                                const forEachItemGenFunction = _item => {
                                                    const d = _item;
                                                    this.mediaPairRow.bind(this)(d);
                                                };
                                                this.forEachUpdateFunction(elmtId, this.mediaPairs, forEachItemGenFunction, (d: PairedBtDev) => d.mac, false, false);
                                            }, ForEach);
                                            ForEach.pop();
                                            Column.pop();
                                        });
                                    }
                                }, If);
                                If.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                });
            }
            // ── ③ WiFi 抑制：开关 + 绑定名单（多选，交互参照上方媒体蓝牙的「列表选择」）──
            // ★ 3.06.11（用户：「把 wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            } // ← if (this.mediaOn)
        }, If);
        If.pop();
        // ── ③ WiFi 抑制：开关 + 绑定名单（多选，交互参照上方媒体蓝牙的「列表选择」）──
        // ★ 3.06.11（用户：「把 wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）
        this.switchRow.bind(this)('incarWifi', TIP_INCAR_WIFI, 'WiFi 抑制', this.bgWifiOn, (on: boolean): void => {
            this.bgWifiOn = on;
            BgScanPause.setWifiOn(on).then((): void => {
                this.wifiNote = this.wifiNoteText();
                InCarSuppress.syncState();
                this.inCarStatus = InCarSuppress.statusText();
            });
        });
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.bgWifiOn) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // —— 一、已绑定名称（chip 列表，点 × 即解绑；空 = 未绑定）——
                        Row.create({ space: 6 });
                        // —— 一、已绑定名称（chip 列表，点 × 即解绑；空 = 未绑定）——
                        Row.width('100%');
                        // —— 一、已绑定名称（chip 列表，点 × 即解绑；空 = 未绑定）——
                        Row.padding({ top: 6, left: 2 });
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.wifiBoundList.length === 0 ? '绑定的 WiFi：未绑定（任一张网都抑制）'
                            : '绑定的 WiFi（' + this.wifiBoundList.length + '）');
                        Text.fontSize(11);
                        Text.fontColor(theme.p.textDim);
                        Text.layoutWeight(1);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.wifiShowList ? '收起' : '选择');
                        Text.fontSize(11);
                        Text.fontColor(theme.p.text);
                        Text.padding({ left: 8, right: 8, top: 4, bottom: 4 });
                        Text.borderRadius(RAD.s);
                        Text.border({ width: 1, color: theme.p.cardGlassStroke });
                        Text.onClick((): void => {
                            this.wifiShowList = !this.wifiShowList;
                            if (this.wifiShowList) {
                                // 打开面板时把当前连着的 SSID 预填进输入框（手输兜底也从这里起步）
                                const cur: string = BgScanPause.currentSsid();
                                if (this.wifiPickText.length === 0 && cur.length > 0) {
                                    this.wifiPickText = cur;
                                }
                            }
                        });
                    }, Text);
                    Text.pop();
                    // —— 一、已绑定名称（chip 列表，点 × 即解绑；空 = 未绑定）——
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.wifiBoundList.length > 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Flex.create({ wrap: FlexWrap.Wrap });
                                    Flex.width('100%');
                                    Flex.padding({ left: 2, bottom: 2 });
                                }, Flex);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    ForEach.create();
                                    const forEachItemGenFunction = _item => {
                                        const s = _item;
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Row.create({ space: 4 });
                                            Row.padding({ left: 8, right: 8, top: 4, bottom: 4 });
                                            Row.borderRadius(RAD.s);
                                            Row.backgroundColor(theme.p.cardGlass);
                                            Row.border({ width: 1, color: theme.p.cardGlassStroke });
                                            Row.margin({ right: 6, top: 6 });
                                            Row.onClick((): void => {
                                                Preferences.toggleInCarWifiSsid(s).then((list: string[]): void => {
                                                    this.wifiBoundList = list;
                                                    this.wifiNote = this.wifiNoteText();
                                                    InCarSuppress.syncState();
                                                    this.inCarStatus = InCarSuppress.statusText();
                                                });
                                            });
                                        }, Row);
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create(s);
                                            Text.fontSize(11);
                                            Text.fontColor(BgScanPause.currentSsid() === s ? '#3FD07F' : theme.p.text);
                                            Text.maxLines(1);
                                            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                                            Text.constraintSize({ maxWidth: 180 });
                                        }, Text);
                                        Text.pop();
                                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                                            Text.create('×');
                                            Text.fontSize(11);
                                            Text.fontColor(theme.p.textDim);
                                        }, Text);
                                        Text.pop();
                                        Row.pop();
                                    };
                                    this.forEachUpdateFunction(elmtId, this.wifiBoundList, forEachItemGenFunction, (s: string) => s, false, false);
                                }, ForEach);
                                ForEach.pop();
                                Flex.pop();
                            });
                        }
                        // —— 二、选择面板：当前已连接（一键加入）+ 手动输入（区分大小写）——
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // —— 二、选择面板：当前已连接（一键加入）+ 手动输入（区分大小写）——
                        if (this.wifiShowList) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    If.create();
                                    // ① 当前已连接的这张网
                                    if (BgScanPause.wifiConnected()) {
                                        this.ifElseBranchUpdateFunction(0, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Row.create({ space: 8 });
                                                Row.width('100%');
                                                Row.padding({ top: 8, bottom: 6 });
                                            }, Row);
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Column.create({ space: 2 });
                                                Column.layoutWeight(1);
                                                Column.alignItems(HorizontalAlign.Start);
                                            }, Column);
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create(BgScanPause.currentSsid());
                                                Text.fontSize(13);
                                                Text.fontColor(theme.p.text);
                                                Text.maxLines(1);
                                                Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                                            }, Text);
                                            Text.pop();
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create('当前已连接');
                                                Text.fontSize(10);
                                                Text.fontColor('#3FD07F');
                                            }, Text);
                                            Text.pop();
                                            Column.pop();
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create(this.wifiBoundList.indexOf(BgScanPause.currentSsid()) >= 0 ? '已绑定' : '加入');
                                                Text.fontSize(12);
                                                Text.fontWeight(FontWeight.Bold);
                                                Text.fontColor(this.wifiBoundList.indexOf(BgScanPause.currentSsid()) >= 0
                                                    ? theme.p.textDim : '#FFFFFF');
                                                Text.padding({ left: 10, right: 10, top: 5, bottom: 5 });
                                                Text.borderRadius(RAD.s);
                                                Text.backgroundColor(this.wifiBoundList.indexOf(BgScanPause.currentSsid()) >= 0
                                                    ? theme.p.cardGlass : theme.p.accent);
                                                Text.onClick((): void => {
                                                    const cur: string = BgScanPause.currentSsid();
                                                    if (cur.length === 0 || this.wifiBoundList.indexOf(cur) >= 0)
                                                        return;
                                                    Preferences.toggleInCarWifiSsid(cur).then((list: string[]): void => {
                                                        this.wifiBoundList = list;
                                                        this.wifiNote = this.wifiNoteText();
                                                        InCarSuppress.syncState();
                                                        this.inCarStatus = InCarSuppress.statusText();
                                                        promptAction.showToast({ message: '已绑定 WiFi：' + cur, duration: 1500 });
                                                    });
                                                });
                                            }, Text);
                                            Text.pop();
                                            Row.pop();
                                        });
                                    }
                                    else {
                                        this.ifElseBranchUpdateFunction(1, () => {
                                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                                Text.create('当前没有连 WiFi —— 可以先连上再回来加入，或直接手动输入名称。');
                                                Text.fontSize(11);
                                                Text.lineHeight(17);
                                                Text.fontColor(theme.p.textDim);
                                                Text.width('100%');
                                                Text.padding({ top: 6, bottom: 4 });
                                            }, Text);
                                            Text.pop();
                                        });
                                    }
                                }, If);
                                If.pop();
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    // ② 手动输入：SSID 区分大小写，必须与系统里显示的名称完全一致才命中
                                    Row.create({ space: 8 });
                                    // ② 手动输入：SSID 区分大小写，必须与系统里显示的名称完全一致才命中
                                    Row.width('100%');
                                    // ② 手动输入：SSID 区分大小写，必须与系统里显示的名称完全一致才命中
                                    Row.padding({ bottom: 2 });
                                }, Row);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    TextInput.create({ text: this.wifiPickText, placeholder: '手动输入 WiFi 名称（区分大小写）' });
                                    TextInput.height(34);
                                    TextInput.fontSize(12);
                                    TextInput.fontColor('#FFFFFF');
                                    TextInput.backgroundColor(theme.p.tintFaint);
                                    TextInput.borderRadius(RAD.s);
                                    TextInput.border({ width: 1, color: theme.p.cardGlassStroke });
                                    TextInput.layoutWeight(1);
                                    TextInput.onChange((vv: string): void => {
                                        this.wifiPickText = vv;
                                    });
                                    TextInput.onSubmit((): void => {
                                        this.addWifiSsid();
                                    });
                                }, TextInput);
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create('加入');
                                    Text.fontSize(12);
                                    Text.fontWeight(FontWeight.Bold);
                                    Text.fontColor('#FFFFFF');
                                    Text.padding({ left: 12, right: 12, top: 6, bottom: 6 });
                                    Text.borderRadius(RAD.s);
                                    Text.backgroundColor(theme.p.accent);
                                    Text.onClick((): void => {
                                        this.addWifiSsid();
                                    });
                                }, Text);
                                Text.pop();
                                // ② 手动输入：SSID 区分大小写，必须与系统里显示的名称完全一致才命中
                                Row.pop();
                            });
                        }
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.create(this.wifiNote);
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.fontSize(10);
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.lineHeight(16);
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.fontColor(BgScanPause.wifiHit() ? theme.p.text : theme.p.textDim);
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.width('100%');
                        // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                        Text.padding({ left: 2, bottom: 4 });
                    }, Text);
                    // —— 三、实时读数（未连接 / 在名单内命中 / 不在名单不成立）——
                    Text.pop();
                });
            }
            else /** ★ 3.06.11 / 3.06.12：临停动作的中文摘要（贴在「执行动作」行右侧，按锁车顺序拼）。 */ {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
    }
    /** ★ 3.06.11 / 3.06.12：临停动作的中文摘要（贴在「执行动作」行右侧，按锁车顺序拼）。 */
    private tempActSummary(): string {
        const order: string = Preferences.lockOrder();
        const seq: string[] = [];
        if (order === 'off') {
            if (this.tempActOff) {
                seq.push('熄火');
            }
            if (this.tempActLock) {
                seq.push('锁车');
            }
        }
        else {
            if (this.tempActLock) {
                seq.push('锁车');
            }
            if (this.tempActOff) {
                seq.push('熄火');
            }
        }
        if (this.tempActWindows) {
            seq.push('关车窗');
        }
        // ★ 3.06.12（用户：「不勾选则什么都不执行」）：一枚都没勾时如实说"什么都不做"，
        //   不再像 3.06.11 那样回落成"只锁车"（那会让界面与实际行为对不上）。
        return seq.length === 0 ? '未勾选（离开不执行任何动作）' : seq.join(' → ');
    }
    /** ★ 3.06.11：把输入框里的名称加入绑定名单（空串忽略；重复加入会被 toggle 移除，这里先挡掉）。 */
    private addWifiSsid(): void {
        const s: string = (this.wifiPickText || '').trim();
        if (s.length === 0) {
            promptAction.showToast({ message: '请先输入 WiFi 名称', duration: 1400 });
            return;
        }
        if (this.wifiBoundList.indexOf(s) >= 0) {
            promptAction.showToast({ message: '这个名称已经在名单里了', duration: 1400 });
            return;
        }
        Preferences.setInCarWifiSsids(this.wifiBoundList.concat([s])).then((): void => {
            this.wifiBoundList = Preferences.inCarWifiSsids();
            this.wifiPickText = '';
            this.wifiNote = this.wifiNoteText();
            InCarSuppress.syncState();
            this.inCarStatus = InCarSuppress.statusText();
            promptAction.showToast({ message: '已绑定 WiFi：' + s, duration: 1500 });
        });
    }
    /** 已配对设备一行：名称 + 地址 + 状态，点按即绑定为「车机媒体蓝牙」。 */
    mediaPairRow(d: PairedBtDev, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 8 });
            Row.width('100%');
            Row.padding({ top: 8, bottom: 8, left: 10, right: 10 });
            Row.borderRadius(RAD.s);
            Row.backgroundColor(theme.p.cardGlass);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(d.name);
            Text.fontSize(13);
            Text.fontColor(theme.p.text);
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(d.mac);
            Text.fontSize(10);
            Text.fontColor(theme.p.textDim);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.create(d.connected ? '已连接' : (d.bound ? '已绑定' : ''));
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.fontSize(10);
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.fontColor(d.connected ? '#3FD07F' : theme.p.textDim);
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.padding({ left: 6, right: 6, top: 2, bottom: 2 });
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.borderRadius(4);
            // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
            Text.backgroundColor(theme.p.cardGlass);
        }, Text);
        // 状态胶囊：已连接优先显示（最能证明"选它是对的"）
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(d.bound ? '当前' : '选它');
            Text.fontSize(12);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(d.bound ? theme.p.textDim : '#FFFFFF');
            Text.padding({ left: 10, right: 10, top: 5, bottom: 5 });
            Text.borderRadius(RAD.s);
            Text.backgroundColor(d.bound ? theme.p.cardGlass : theme.p.accent);
            Text.onClick((): void => {
                if (d.bound)
                    return;
                MediaBtProbe.bind(d.mac, d.name).then((): void => {
                    this.mediaBound = MediaBtProbe.boundLabel();
                    this.mediaMac = MediaBtProbe.carMac();
                    this.mediaStatus = MediaBtProbe.linkText();
                    this.mediaShowList = false;
                    promptAction.showToast({ message: '已绑定媒体蓝牙：' + d.name, duration: 1500 });
                });
            });
        }, Text);
        Text.pop();
        Row.pop();
    }
    // ══════════════ 弹层：选择蓝牙车机（H5 #sheetBlePick）══════════════
    pickerSheet(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 10 });
            Column.width('100%');
            Column.height('100%');
            Column.padding(16);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('选择蓝牙车机');
            Text.fontSize(16);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(theme.p.text);
            Text.width('100%');
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 附近蓝牙设备 + 计数/摘要（H5 #bleScanCount）
            // ★ fix80：标题与摘要拆成两行——原 Row{标题, Blank, 摘要} 在绑定态
            //   摘要很长（"已绑定 F9:45…，等待本车广播…"），12px 折行会压到
            //   左侧标题上，真机截图可见文字重叠。
            Text.create(this.boundMac.length > 0 && !this.rebind ? '已绑定车机' : '附近蓝牙设备');
            // 附近蓝牙设备 + 计数/摘要（H5 #bleScanCount）
            // ★ fix80：标题与摘要拆成两行——原 Row{标题, Blank, 摘要} 在绑定态
            //   摘要很长（"已绑定 F9:45…，等待本车广播…"），12px 折行会压到
            //   左侧标题上，真机截图可见文字重叠。
            Text.fontSize(14);
            // 附近蓝牙设备 + 计数/摘要（H5 #bleScanCount）
            // ★ fix80：标题与摘要拆成两行——原 Row{标题, Blank, 摘要} 在绑定态
            //   摘要很长（"已绑定 F9:45…，等待本车广播…"），12px 折行会压到
            //   左侧标题上，真机截图可见文字重叠。
            Text.fontColor(theme.p.textDim);
            // 附近蓝牙设备 + 计数/摘要（H5 #bleScanCount）
            // ★ fix80：标题与摘要拆成两行——原 Row{标题, Blank, 摘要} 在绑定态
            //   摘要很长（"已绑定 F9:45…，等待本车广播…"），12px 折行会压到
            //   左侧标题上，真机截图可见文字重叠。
            Text.width('100%');
        }, Text);
        // 附近蓝牙设备 + 计数/摘要（H5 #bleScanCount）
        // ★ fix80：标题与摘要拆成两行——原 Row{标题, Blank, 摘要} 在绑定态
        //   摘要很长（"已绑定 F9:45…，等待本车广播…"），12px 折行会压到
        //   左侧标题上，真机截图可见文字重叠。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.foundSummary.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.foundSummary);
                        Text.fontSize(12);
                        Text.lineHeight(17);
                        Text.fontColor(theme.p.accent);
                        Text.width('100%');
                        Text.margin({ top: 2 });
                    }, Text);
                    Text.pop();
                });
            }
            // 设备列表
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // 设备列表
            if (this.foundList.length === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.boundMac.length > 0
                            ? '已绑定本车，等待车机广播恢复…（车机休眠/超出范围时不广播，靠近或唤醒后自动恢复）'
                            : '正在扫描…请靠近车门（BLE 有效距离通常 10~30m）。\n若长时间没有设备：确认蓝牙已开启、蓝牙权限已授予本应用。');
                        Text.fontSize(11.5);
                        Text.lineHeight(17);
                        Text.fontColor(theme.p.textDim);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: 6 });
                        Column.width('100%');
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        ForEach.create();
                        const forEachItemGenFunction = _item => {
                            const d = _item;
                            this.deviceRow.bind(this)(d);
                        };
                        this.forEachUpdateFunction(elmtId, this.foundList, forEachItemGenFunction, (d: FoundDevice) => d.mac, false, false);
                    }, ForEach);
                    ForEach.pop();
                    Column.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ fix76（用户：「蓝牙列表放到附近蓝牙设备的下一行」）：重新扫描从列表上方挪到列表下方，
            //   让「附近蓝牙设备」行紧接设备列表，扫到的车机第一眼就能看到。
            //   ★ fix77：断开重绑模式也显示（旧逻辑已绑定时隐藏，断开后没有重扫入口）。
            if (this.rebind || this.boundMac.length === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('重新扫描');
                        Text.fontSize(FS.sub);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor(theme.p.text);
                        Text.textAlign(TextAlign.Center);
                        Text.width('100%');
                        Text.padding({ top: 11, bottom: 11 });
                        Text.borderRadius(14);
                        Text.backgroundColor(theme.p.wellStrong);
                        Text.border({ width: 1, color: theme.p.hairlineStrong });
                        Text.onClick((): void => {
                            this.rescan();
                        });
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 底部动作：断开（ghost）+ 关闭（primary），与 H5 sheet-actions 同排
            Row.create({ space: 10 });
            // 底部动作：断开（ghost）+ 关闭（primary），与 H5 sheet-actions 同排
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('断开');
            Text.fontSize(FS.sub);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(theme.p.text);
            Text.textAlign(TextAlign.Center);
            Text.layoutWeight(1);
            Text.padding({ top: 12, bottom: 12 });
            Text.borderRadius(14);
            Text.backgroundColor(theme.p.wellStrong);
            Text.border({ width: 1, color: theme.p.hairlineStrong });
            Text.onClick((): void => {
                this.disconnectInSheet();
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('关 闭');
            Text.fontSize(FS.sub);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(theme.p.onAccent);
            Text.textAlign(TextAlign.Center);
            Text.layoutWeight(1);
            Text.padding({ top: 12, bottom: 12 });
            Text.borderRadius(14);
            Text.backgroundColor(theme.p.accent);
            Text.onClick((): void => {
                this.closePickerSheet();
            });
        }, Text);
        Text.pop();
        // 底部动作：断开（ghost）+ 关闭（primary），与 H5 sheet-actions 同排
        Row.pop();
        Column.pop();
    }
    /** 单条设备行（BYD 标签 / 名称 / MAC+信号+距离 / 车机特征 / 连接按钮）。 */
    deviceRow(d: FoundDevice, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.padding(10);
            Row.backgroundColor(theme.p.well);
            Row.borderRadius(10);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 6 });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (d.isByd) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('BYD');
                        Text.fontSize(9.5);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor('#FFFFFF');
                        Text.backgroundColor('#3FD07F');
                        Text.padding({ left: 5, right: 5, top: 1, bottom: 1 });
                        Text.borderRadius(4);
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.deviceName(d));
            Text.fontSize(13);
            Text.fontColor(theme.p.text);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
            //   本车（已绑定）那一行不再露 MAC —— 用户在列表里只关心「是哪台车 + 信号多好」。
            //   未绑定时的扫描列表仍保留地址，多台设备同型号时靠它区分。
            Text.create(this.isBoundMac(d.mac)
                ? (d.rssi + 'dBm · ' + this.distLabel(d.rssi))
                : (d.mac + '　' + d.rssi + 'dBm · ' + this.distLabel(d.rssi)));
            // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
            //   本车（已绑定）那一行不再露 MAC —— 用户在列表里只关心「是哪台车 + 信号多好」。
            //   未绑定时的扫描列表仍保留地址，多台设备同型号时靠它区分。
            Text.fontSize(10.5);
            // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
            //   本车（已绑定）那一行不再露 MAC —— 用户在列表里只关心「是哪台车 + 信号多好」。
            //   未绑定时的扫描列表仍保留地址，多台设备同型号时靠它区分。
            Text.fontColor(theme.p.textDim);
        }, Text);
        // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
        //   本车（已绑定）那一行不再露 MAC —— 用户在列表里只关心「是哪台车 + 信号多好」。
        //   未绑定时的扫描列表仍保留地址，多台设备同型号时靠它区分。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(d.isByd ? ('车机特征：' + d.reason) : ('未识别为车机（' + d.reason + '）'));
            Text.fontSize(10);
            Text.fontColor(theme.p.textDim);
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 3.06.27（BLE5 多发射器）：真身是唯一不随地址轮换的身份 ——
            //   绑定/换绑时用户看到的这一行，就是之后"认车"的真正依据。
            if (d.idText.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('真身 ' + d.idText + (d.idPayload.length > 0 ? '（' + d.idPayload + '）' : ''));
                        Text.fontSize(10);
                        Text.fontColor(theme.p.textDim);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('连接');
            Text.fontSize(12);
            Text.fontWeight(FontWeight.Medium);
            Text.fontColor('#FFFFFF');
            Text.backgroundColor(theme.p.accent);
            Text.padding({ left: 12, right: 12, top: 7, bottom: 7 });
            Text.borderRadius(8);
            Text.onClick((): void => {
                this.chooseDevice(d);
            });
        }, Text);
        Text.pop();
        Row.pop();
    }
    // ══════════════ 波形数据与交互（fix48 实装）══════════════
    /**
     * ★ 2026-11-15 说明：波形的数据模型已整体换成「真实时间戳点列」，
     *   `samples / filtSamples` 那套 500ms 定网格数组已删除（历史说明留在这里备查）：
     *   ・原始 RSSI 与判定 EMA 都来自同一个点列 `pts`（元素 = {t, raw, filt}）；
     *   ・点列来源唯一 = `ScopeRecorder`（守护只在真帧时落点），不再自补点；
     *   ・断点语义对齐安卓：相邻点间隔 > `SCOPE_BREAK_MS` 或分量无值（-100）都不连线。
     */
    /**
     * ★ 2026-11-15（用户：「数据来源与持久化与安卓对齐」）：
     *   数据源**唯一** = `ScopeRecorder`（守护只在真帧时落点、落盘 `scope_history.json`），
     *   这里不再自补点、不再按 500ms 网格量化 —— 与安卓一致：
     *     · 进页面：全量读历史（`restoreHistory`）；
     *     · 之后每 500ms 按 `pullCursor` 拉**增量**，点保留真实时间戳（画图时按时间戳定位）；
     *   `pts` 元素 = { t, raw, filt }，`raw/filt = -100` 表示该分量无值（对齐安卓 0 断点语义：
     *   相邻点间隔 > `SCOPE_BREAK_MS` 或值为 -100 都不连线）。
     */
    private pts: Array<ScopePoint>;
    /** 增量拉取游标：已拉到的最后一个原生点时间戳（0 = 未对齐）。 */
    private pullCursor: number;
    /** 上一次拉取时刻（`SCOPE_TICK_MS` 节流）。 */
    private lastPullAt: number;
    private cvSettings: RenderingContextSettings;
    private cv: CanvasRenderingContext2D;
    private cvW: number;
    private cvH: number;
    /** 采样定时器（500ms）。 */
    private timer: number;
    /** ★ 2026-11-10：重绘定时器（33ms）。与采样分离，见 SCOPE_DRAW_MS。 */
    private drawTimer: number;
    /** ★ 3.06.40：实时读数定时器（200ms，对齐安卓 `startScopeLoop`）。 */
    private liveTimer: number;
    /** ★ 2026-11-10：最近一次真正重绘的时刻（无数据时降频用）。 */
    private lastPaintAt: number;
    /** 当前 X 轴窗口（秒），15~600，档位见 WIN_STEPS；★ 与安卓一致默认 2 分钟。 */
    private winSec: number;
    /** 回看锚点：-1 = 实时跟随。★ fix82 起单指横拖回看已删除，此值恒为 -1
     *  （绘制里的「回看」分支留作兜底，不再有入口改动它）。 */
    private viewEndAbs: number;
    /** 双指缩放的起始窗口。 */
    private pinchBaseWin: number;
    /** ★ 2026-11-17（对齐安卓捏合锚点）：中点占比 + 锚定时刻（ms）。 */
    private pinchFrac: number;
    private pinchAnchorT: number;
    /** 阈值拖拽：0=无 1=进入(绿) 2=离开(橙)；dragStartDb=按下时阈值。 */
    private dragLine: number;
    private dragStartDb: number;
    /** 阈值实时副本（拖拽中画布读它，松手才写 Preferences）。 */
    private enterLive: number;
    private exitLive: number;
    /** 自实现双击：上一次抬起时刻（0=无待配对）。 */
    private lastTapUp: number;
    /** ★ 2026-11-07：媒体蓝牙读数上次刷新时刻（2s 节流，见 startScope）。 */
    private lastMediaUiAt: number;
    /** ★ 2026-11-12：页面是否还活着（aboutToAppear 置真、aboutToDisappear 置假）。 */
    private scopeAlive: boolean;
    /** ★ 2026-11-12：最近一次因退后台停掉波形的时刻（0 = 没停过），回前台打日志用。 */
    private scopePausedAt: number;
    /** ★ 2026-11-17（对齐安卓 `initScopeGesture`）：单指横拖平移窗口用的起点。 */
    private panning: boolean;
    private panStartX: number;
    private panStartEnd: number;
    private touchDownX: number;
    private touchDownY: number;
    /** 左轴 x（`paint()` 里实测出来的），缩放手势算锚点要用。 */
    private axisXC: number;
    /**
     * ★ 2026-11-12（用户：「先修改第一条」，即后台停波形重绘）：前后台订阅。
     *
     *   为什么不能只在 `paint()` 开头判一下前后台了事 ——
     *   `drawTimer` 是 33ms 一拍的 `setInterval`，判了只是不画，
     *   定时器照样每 33ms 把主线程唤醒一次（后台 10 小时 = 108 万次唤醒）。
     *   要省就得**真的 clearInterval**，所以必须在切后台那一刻收到通知。
     *
     *   注册/摘除严格成对（aboutToAppear / aboutToDisappear）：UiLife 持有这个
     *   对象的引用，不摘掉的话下次进页面会多订阅一份，回调打进已销毁的组件。
     */
    private lifeWatcher: UiLifeWatcher;
    /**
     * ★ 2026-11-12：退后台立刻停掉两个波形定时器。
     *
     *   原来这两个定时器只在 `aboutToDisappear` 里被 `stopScope()` 收掉，
     *   而**退到后台只走 MainAbility.onBackground，不触发 aboutToDisappear**——
     *   于是蓝牙页停在后台时仍在：
     *     · 每 500ms 读一次 RSSI，并 `slice()` 两个 1200 长数组；
     *     · 每 33ms（30fps）调一次 `paint()`，整块画布 clearRect + 重画网格 /
     *       阈值线 / 曲线 / 触发标注，全部要过 Skia 生成绘制命令。
     *   后台没人看，这些活儿纯属白烧 CPU 与内存抖动预算。
     *   （18:27 那次 THREAD_BLOCK_6S 正是撞在系统 MEMORY_LEVEL_LOW 期间，
     *     2D 层一次性扩容 219MB→294MB 被拖成 8 秒；波形本身只占 0.64MB，
     *     不是元凶，但后台每一拍都在抢主线程，属于该让路的一方。）
     *
     *   只停定时器，**不动 `pts`**：万一回前台时页面已销毁，这些字段随组件一起没了；
     *   页面还在的话，`resumeScope` 会用 ScopeRecorder 里守护持续喂的历史重铺，
     *   不依赖这份残留。
     */
    private pauseScope(): void {
        const wasLive: boolean = this.timer >= 0 || this.drawTimer >= 0;
        if (this.timer >= 0) {
            clearInterval(this.timer);
            this.timer = -1;
        }
        if (this.drawTimer >= 0) {
            clearInterval(this.drawTimer);
            this.drawTimer = -1;
        }
        // 打一行日志：以后排查「后台电耗/后台是否还在画」时不用再猜。
        // 只有本来在跑才打，避免连续两次 onBackground 刷重复行。
        if (wasLive) {
            this.scopePausedAt = Date.now();
            Logger.add('[波形] 退后台 → 停采样/重绘（后台不再 30fps 空转）');
        }
    }
    /**
     * ★ 2026-11-12：回前台重启波形。
     *
     *   直接复用 `startScope`：它自带「timer 已在跑就短路」的去重，
     *   并且会先 `restoreHistory()` 按 ScopeRecorder 的最新数据重铺 500ms 网格 ——
     *   后台这段时间守护一直在录点，重铺后时间轴是连续的，
     *   不会出现「曲线接着后台前那一点往前挤」的错位。
     *   页面已销毁时 `scopeAlive` 为假，不再重启（此时也不会收到通知，双保险）。
     */
    private resumeScope(): void {
        if (!this.scopeAlive) {
            return;
        }
        if (this.timer >= 0) {
            return; // 已经在跑（连续两次 onForeground），不重复起
        }
        const paused: string = this.scopePausedAt > 0
            ? '（后台 ' + Math.round((Date.now() - this.scopePausedAt) / 1000) + 's 未采样）'
            : '';
        Logger.add('[波形] 回前台 → 重启采样/重绘' + paused);
        this.scopePausedAt = 0;
        this.startScope();
    }
    private startScope(): void {
        if (this.timer >= 0) {
            return;
        }
        // 进页面先把守护已记录的 10 分钟历史整段读回，再走增量
        this.restoreHistory();
        this.timer = setInterval((): void => {
            // ★ 3.06.40：磁力格 / 判定格 / 200ms 跳变这三处**实时读数**已搬到 200ms 的
            //   `liveTimer`（对齐安卓 `startScopeLoop` 的 200ms `renderScope`）。
            //   这里只留文案、统计、扫描列表这类**不靠实时**的东西，避免两个定时器抢同一状态。
            const tTag: string = this.tempTagText();
            if (tTag !== this.tempTag) {
                this.tempTag = tTag;
            }
            // 互斥提示与诊断行读的是 Preferences（非响应式），必须落成状态才会跟着变
            const mHint: string = this.magExclHint();
            if (mHint !== this.magHintText) {
                this.magHintText = mHint;
            }
            const mDiag: string = '当前读取：解锁=' + this.yn(this.magU) + ' 上锁=' + this.yn(this.magL) +
                ' 信标=' + this.yn(Preferences.beaconOn());
            if (mDiag !== this.magDiagText) {
                this.magDiagText = mDiag;
            }
            // ★ 2026-11-17（用户：「启用信标判据，显示未扫到」）：`lastState` 只在开关变化时由
            //   `refreshScanNeed()` 重算，进页面后一直停在初值「未启用」—— 判据其实开着，状态行
            //   却写「未启用」，配上条目的「未扫到」就像判据坏了。这里跟主节拍一起重算。
            BeaconSense.refreshScanNeed();
            const bTxt: string = BeaconSense.statusText();
            if (bTxt !== this.beaconText) {
                this.beaconText = bTxt;
            }
            const bTag: string = this.bcnTagText();
            if (bTag !== this.bcnTag) {
                this.bcnTag = bTag;
            }
            // ★ 2026-11-17（用户：「点击开始扫描后显示 30s 扫描倒计时，时间到自动停」）：
            //   按钮文案改成**剩余秒数倒计时**（`testLeft()`），到 0 由守护节拍自动停。
            const sBtn: string = BeaconSense.testActive()
                ? ('停止扫描 · ' + BeaconSense.testLeft() + 's')
                : '开始扫描';
            if (sBtn !== this.bcnScanBtn) {
                this.bcnScanBtn = sBtn;
            }
            // 信标每台实时读数（安卓 `ipPaintBcnNow`）：靠版本号把条目行重建一遍
            this.bcnVer = this.bcnVer + 1;
            // ★ 2026-11-15（对齐安卓 `scopePullNative`）：不再从 store 自补点 ——
            //   唯一来源是 ScopeRecorder 的增量点（守护只在真帧时落点）。
            //   自补点会把「没采到」写成「读到同一个旧值」，曲线就是一条条假平线。
            this.pullNative();
            if (Date.now() - this.lastMediaUiAt >= 2000) {
                this.lastMediaUiAt = Date.now();
                const st: string = MediaBtProbe.linkText();
                if (st !== this.mediaStatus) {
                    this.mediaStatus = st;
                }
                // ★ 2026-11-13：车内判定读数也跟这一拍 —— 手机放上/拿开充电板、
                //   车机链路连上/断开都会让它变，不跟就一直停在进页面时的快照上。
                const wSt: string = WirelessCharge.statusText();
                if (wSt !== this.wirelessStatus) {
                    this.wirelessStatus = wSt;
                }
                // ★ 2026-11-15（合并）：主行读数「命中哪条证据」也在这一拍重算 ——
                //   媒体蓝牙连接态翻转（车机音响连上/断开）、WiFi 连上/断开只有这里能发现。
                const iSt: string = InCarSuppress.statusText();
                if (iSt !== this.inCarStatus) {
                    this.inCarStatus = iSt;
                }
                // ★ 2026-11-15：WiFi 开关下方那行注释也在这一拍跟（连上/断开 WiFi 只有这里能发现）。
                const wNote: string = this.wifiNoteText();
                if (wNote !== this.wifiNote) {
                    this.wifiNote = wNote;
                }
                // ★ 2026-11-15（用户：「拉门自动上电的注释与开门自动执行的开关不同步」）：
                //   这一行还写着「布防中（…）剩余 Ns」，不跟这一拍就永远停在进页面那一刻。
                const dSt: string = DoorStartWatcher.statusText();
                if (dSt !== this.doorStartStatus) {
                    this.doorStartStatus = dSt;
                }
                // ★ 2026-11-24（微动）：状态行同样跟这一拍 —— 通道剩余秒数、0x28 帧计数、
                //   自动降级（本车不支持 0x10）都是运行中变的，不跟就永远停在进页面那一刻。
                const mSt: string = MicroSwitch.statusText();
                if (mSt !== this.microStatusUi) {
                    this.microStatusUi = mSt;
                }
                const mNo: boolean = Preferences.microNo010();
                if (mNo !== this.microNo010Ui) {
                    this.microNo010Ui = mNo;
                    this.microSchemeUi = Preferences.microScheme();
                }
                // ★ 2026-11-25 刹车上电：已发次数 / 刹车位现状也跟这一拍
                const bSt: string = MicroSwitch.brakeStatusText();
                if (bSt !== this.brakeStatusUi) {
                    this.brakeStatusUi = bSt;
                }
                // ★ 2026-11-16（磁力/信标移植）：读数也跟这一拍 ——
                //   跳变值只在碰磁铁那一瞬间有意义，不跟拍的话界面永远停在进页面那一刻的 0。
                // ★ 2026-11-17（用户：「一并抹平」）：磁力/信标的读数已改成每 500ms 一拍
                //   （放进这个 500ms 主节拍的顶部，见 `startScope` 开头那段），这里不再重复。
                // ★ 2026-11-16（信标页对齐安卓 500ms 轮询 `ipPoll`）：扫描列表每 2s 重算一次即可。
                const bHint: string = this.bcnScanText();
                if (bHint !== this.bcnHint) {
                    this.bcnHint = bHint;
                }
                if (!this.foldBeacon) {
                    this.scanRowsUi = BeaconSense.scanRows();
                }
                if (!this.foldBeacon) {
                    this.scanRowsUi = BeaconSense.scanRows();
                }
                InCarSuppress.syncState();
            }
            // ★ 2026-11-10：这里**不再** paint —— 重绘独立成 33ms 的 drawTimer，
            //   曲线才有无停顿的连续滚动。
        }, SCOPE_TICK_MS);
        // 重绘节拍：只画不动数据。`viewEndAbs` 是回看锚点（fix82 起恒为 -1），
        // 回看时同样需要重画（阈值线/触发标注会随时间变化），所以不跳过。
        this.drawTimer = setInterval((): void => {
            // ★ 2026-11-10：没数据时没必要 30fps 空转 —— 那时画布上只有静态网格，
            //   降到 500ms 一拍（拖阈值/有曲线时保持全速）。
            const live: boolean = this.pts.length > 0 || this.dragLine !== 0;
            const now: number = Date.now();
            if (!live && now - this.lastPaintAt < SCOPE_TICK_MS) {
                return;
            }
            this.paint();
        }, SCOPE_DRAW_MS);
        // ★ 3.06.40（对齐安卓 `startScopeLoop` 的 200ms `renderScope`）：实时读数单独一拍。
        //   · 上游采样率两边一样（进蓝牙页都 50Hz：安卓 `reregisterMag` / 本端 `setScopeRate`），
        //     差别只在"多久取一次显示" —— 安卓 200ms 取一次（5Hz），本端原来 500ms（2Hz）；
        //   · 这里只读 MagSense 的现成数值，不做任何计算，成本可忽略；
        //     拉点仍是 500ms（`pullNative` 自带节流），波形数据密度不变。
        this.liveTimer = setInterval((): void => {
            // ★ 3.06.72（用户：「开启时后面的字体会冲出卡片」）：头部改读 briefText ——
            //   采样中只给「采样中 · 模长 N μT · 跳变 M μT」，不再把整段闸门原因塞进标题右侧。
            const mSt: string = MagSense.briefText();
            if (mSt !== this.magText) {
                this.magText = mSt;
            }
            // 采样在跑（闸门开）时数值一路跟着变；没在采时按安卓 `MAG_STOP_CN` 写原因
            // （车外 / 未开 / 休眠 / 无传感器），而不是冻住一个旧数。
            const mVal: number = MagSense.magNowUt();
            const mCol: string = mVal > 0 ? String(mVal) : MagSense.stopCodeCn();
            if (mCol !== this.magColText) {
                // 只在变化时留一行：日后排「磁力格是不是又冻住了」不用再猜（含采样态与闸门原因）。
                Logger.add('[波形] 磁力格 ' + this.magColText + ' → ' + mCol +
                    '（' + MagSense.statusText() + '）');
                this.magColText = mCol;
            }
            const mNum: boolean = mVal > 0;
            if (mNum !== this.magColIsNum) {
                this.magColIsNum = mNum;
            }
            const jCol: string = this.colJudgeText();
            if (jCol !== this.judgeColText) {
                this.judgeColText = jCol;
            }
            const jText: string = '当前 200ms 跳变：' +
                (mVal > 0 ? (MagSense.jumpNowUt() + ' μT') : '--') +
                '（碰一下磁铁看它冲到多少，门槛取它的一半左右）';
            if (jText !== this.jumpNowText) {
                this.jumpNowText = jText;
            }
        }, LIVE_MS);
    }
    /** ★ 2026-11-15（对齐安卓 `scopePullNative`）：把记录器里 `t > 游标` 的新点追加到本地。 */
    private pullNative(): void {
        const now: number = Date.now();
        if (now - this.lastPullAt < SCOPE_TICK_MS - 50) {
            return;
        }
        this.lastPullAt = now;
        const all: Array<ScopePoint> = ScopeRecorder.points;
        if (all.length === 0) {
            return;
        }
        let added: number = 0;
        for (let i = 0; i < all.length; i++) {
            const p: ScopePoint = all[i];
            if (p.t <= this.pullCursor) {
                continue;
            }
            const q = new ScopePoint();
            q.t = p.t;
            q.raw = p.raw;
            q.filt = p.filt;
            this.pts.push(q);
            this.pullCursor = p.t;
            added++;
        }
        if (added === 0) {
            return;
        }
        // 本地缓冲同样按 10 分钟窗裁（记录器那边也裁，双保险）
        const cutoff: number = now - ScopeRecorderImpl.WINDOW_MS;
        let drop: number = 0;
        while (drop < this.pts.length && this.pts[drop].t < cutoff) {
            drop++;
        }
        if (drop > 0) {
            this.pts.splice(0, drop);
        }
        while (this.pts.length > SCOPE_MAX_PTS) {
            this.pts.shift();
        }
    }
    /**
     * ★ 2026-11-15（对齐安卓 `scopePageEnter` 的 `scopeHistory` 全量读回）：
     *   直接整段读 `ScopeRecorder.points`（守护持续喂、已按 10 分钟窗裁），
     *   保留真实时间戳 —— 不再折算到 500ms 网格。游标对齐最后一个点，
     *   之后 `pullNative` 只拉增量，和安卓 `scopePullCursor` 同口径。
     */
    private restoreHistory(): void {
        const pts: Array<ScopePoint> = ScopeRecorder.points;
        const out: Array<ScopePoint> = [];
        for (let i = 0; i < pts.length; i++) {
            const p: ScopePoint = pts[i];
            const q = new ScopePoint();
            q.t = p.t;
            q.raw = p.raw;
            q.filt = p.filt;
            out.push(q);
        }
        this.pts = out;
        this.pullCursor = out.length > 0 ? out[out.length - 1].t : 0;
        this.lastPullAt = 0;
    }
    private stopScope(): void {
        if (this.timer >= 0) {
            clearInterval(this.timer);
            this.timer = -1;
        }
        // ★ 3.06.40：实时读数定时器一并停。
        if (this.liveTimer >= 0) {
            clearInterval(this.liveTimer);
            this.liveTimer = -1;
        }
        // ★ 2026-11-10：重绘定时器一并停 —— 否则离开页面后还在 30fps 空转。
        if (this.drawTimer >= 0) {
            clearInterval(this.drawTimer);
            this.drawTimer = -1;
        }
    }
    /** 秒数转人话：45秒 / 3分 / 2分30秒。 */
    private fmtSec(s: number): string {
        if (s < 60) {
            return s + '秒';
        }
        if (s % 60 === 0) {
            return (s / 60) + '分';
        }
        return Math.floor(s / 60) + '分' + (s % 60) + '秒';
    }
    /** ★ 2026-11-15（对齐安卓 `scopeFmtDur`）：m:ss。 */
    private fmtDur(ms: number): string {
        const s: number = Math.max(0, Math.round(ms / 1000));
        const m: number = Math.floor(s / 60);
        const ss: number = s - m * 60;
        return m + ':' + (ss < 10 ? '0' : '') + ss;
    }
    /** 双指缩放：起始窗口 / scale，就近吸附到 WIN_STEPS 档位后重画。 */
    private zoomTo(sec: number): void {
        let best: number = WIN_STEPS[0];
        let bd: number = Math.abs(sec - best);
        for (const s of WIN_STEPS) {
            const d: number = Math.abs(sec - s);
            if (d < bd) {
                bd = d;
                best = s;
            }
        }
        if (best === this.winSec) {
            return;
        }
        this.winSec = best;
        this.paint();
    }
    /** 长按落点选线：靠哪条线（±20vp 内）就抓哪条，都不靠近则不抓。 */
    private grabLine(e: GestureEvent): void {
        const y: number = e.fingerList.length > 0 ? e.fingerList[0].localY : -999;
        const dy: number = Math.abs(y - this.yOf(this.enterLive));
        const dx: number = Math.abs(y - this.yOf(this.exitLive));
        if (dy <= dx) {
            this.dragLine = dy <= 20 ? 1 : 0;
        }
        else {
            this.dragLine = dx <= 20 ? 2 : 0;
        }
        this.paint(); // 抓中线加粗反馈
    }
    /** 长按后上下拖：把落点 Y 换算回 dBm，进入/离开两线互不交叉。 */
    private dragThreshold(dy: number): void {
        if (this.dragLine === 0 || this.cvH <= 0) {
            return;
        }
        // 量程 -20 ~ -110（对齐安卓 SCOPE_TOP/BOT），每 px 折算 90/(plotH) dBm
        const db: number = Math.round(this.dragStartDb - (dy * (SCOPE_TOP - SCOPE_BOT)) / this.plotH());
        if (this.dragLine === 1) {
            this.enterLive = Math.min(-42, Math.max(this.exitLive + 2, db));
        }
        else {
            this.exitLive = Math.max(-98, Math.min(this.enterLive - 2, db));
        }
        this.paint();
    }
    /** 松手落盘：阈值写 Preferences（与设置页滑条同键，引擎下一轮生效）。 */
    private persistThresholds(): void {
        if (this.dragLine === 0) {
            return;
        }
        if (this.dragLine === 1) {
            Preferences.setEnterThreshold(this.enterLive).then((): void => {
            });
        }
        else {
            Preferences.setExitThreshold(this.exitLive).then((): void => {
            });
        }
        promptAction.showToast({
            message: '进入阈值 ' + this.enterLive + ' / 离开阈值 ' + this.exitLive + ' dBm（已生效）',
            duration: 1600
        });
        this.dragLine = 0;
        this.paint();
    }
    /** 双击还原：窗口回默认 2 分钟、回看锚点复位（对齐安卓 `resetView` + 提示）。 */
    private resetView(): void {
        this.winSec = SCOPE_DEFAULT_WIN_SEC;
        this.viewEndAbs = -1;
        this.dragLine = 0;
        this.paint();
        // ★ 2026-11-17（对齐安卓）：双击还原要给一句反馈，否则用户不知道"已经回来了"
        promptAction.showToast({ message: '波形视图已还原（2 分钟）', duration: 2000 });
    }
    /** 绘图区底沿：画布高 - 底部刻度带 16px（对齐安卓 `SCOPE_PAD_B`）。 */
    private plotH(): number {
        return this.cvH - SCOPE_PAD_B;
    }
    // ── ★ 2026-11-17（用户：「单指左右拖动看历史、双指缩放、双击还原与安卓对齐」）──
    //   安卓 `initScopeGesture` 用 `scopeViewEnd`（0 = 跟随现在，>0 = 回看的右端时刻）
    //   表达视图位置；本端同义的字段是 `viewEndAbs`（-1 = 跟随）。以下三支照源码搬。
    /** 当前视图右端时刻（ms）：回看态取锚点，跟随态取最后一个采样点（无点则现在）。 */
    private curEndMs(): number {
        if (this.viewEndAbs > 0) {
            return this.viewEndAbs;
        }
        const n: number = this.pts.length;
        return n > 0 ? this.pts[n - 1].t : Date.now();
    }
    /**
     * 把视图右端夹到「数据范围内」；拖到贴近最新 ⇒ 恢复跟随（安卓 `clampEnd`）。
     * 注意：判据用「最后一个采样点 - 500ms」，不是"现在" —— 停采时也能拖回跟随。
     */
    private clampEnd(t1: number): void {
        const n: number = this.pts.length;
        const lastT: number = n > 0 ? this.pts[n - 1].t : Date.now();
        const firstT: number = n > 0 ? this.pts[0].t : (lastT - this.winSec * 1000);
        if (t1 >= lastT - 500) {
            this.viewEndAbs = -1;
            return;
        }
        const span: number = Math.max(15000, Math.min(600000, this.winSec * 1000));
        const minEnd: number = Math.min(firstT + span, lastT);
        this.viewEndAbs = Math.max(minEnd, Math.min(lastT, t1));
    }
    /** 绘图区宽：画布宽 - 左侧刻度区 34px（对齐安卓 `SCOPE_PAD_L`）。 */
    private plotW(): number {
        return this.cvW - SCOPE_PAD_L;
    }
    /** dBm → 画布 y（-20 在上 / -110 在下），越界钳在绘图区内。 */
    private yOf(db: number): number {
        const ph: number = this.plotH();
        if (ph <= 0) {
            return 0;
        }
        const r: number = ph * (db - SCOPE_TOP) / (SCOPE_BOT - SCOPE_TOP);
        return r < 0 ? 0 : (r > ph ? ph : r);
    }
    /** HH:MM:SS（对齐安卓 X 轴真实时钟刻度）。 */
    private hhmmss(ms: number): string {
        const d: Date = new Date(ms);
        const p2 = (n: number): string => (n < 10 ? '0' + n : '' + n);
        return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
    }
    private paint(): void {
        const w: number = this.cvW;
        const h: number = this.cvH;
        if (w <= 0 || h <= 0) {
            return;
        }
        this.lastPaintAt = Date.now();
        const c: CanvasRenderingContext2D = this.cv;
        c.clearRect(0, 0, w, h);
        const plotH: number = this.plotH();
        c.font = '10vp sans-serif';
        c.lineWidth = 1;
        // ★ 2026-11-15（用户：「-100 的 - 号左端与下方图例胶囊左端对齐；上部数字按现在的
        //   右对齐策略与 -100 对齐；Y 轴跟着 -100 一起左移；X 轴拉伸与 Y 轴闭合」）：
        //   左轴位置不再写死 34px，而是按「-100」的真实字宽反推：
        //     左轴竖线 x = 字宽 + 5  ⇒  「-100」右端停在 x-5、左端正好落在画布 x=0
        //     （画布与下方图例胶囊同起点，所以就是与胶囊左端对齐）；
        //   其余刻度仍右对齐到同一条右边缘；绘图区/边框/横轴/曲线/阈值线全部以
        //   这条左轴为起点，X 轴因此与 Y 轴自然闭合。
        let labelW: number = 24;
        try {
            const m: TextMetrics = c.measureText('-100');
            if (m.width !== undefined && m.width > 0) {
                labelW = Math.ceil(m.width);
            }
        }
        catch (e) {
            labelW = 24;
        }
        const axisX: number = Math.max(18, labelW + 5);
        this.axisXC = axisX;
        const plotW: number = w - axisX;
        if (plotW <= 10 || plotH <= 10) {
            return;
        }
        const enter: number = this.enterLive;
        const exit: number = this.exitLive;
        // ── 绘图区边框（对齐安卓 strokeRect）：网格/波形/阈值线全部只在这个矩形内 ──
        c.strokeStyle = 'rgba(150,162,182,0.40)';
        c.lineWidth = 1;
        c.strokeRect(axisX + 0.5, 0.5, plotW - 1, plotH - 1);
        // ── Y 轴：档位 5/10/20dB 自适应（相邻数字间距 <12px 就放宽），数字右对齐 ──
        c.textBaseline = 'middle';
        let yStep: number = SCOPE_Y_STEPS[SCOPE_Y_STEPS.length - 1];
        for (let yi = 0; yi < SCOPE_Y_STEPS.length; yi++) {
            if (plotH * SCOPE_Y_STEPS[yi] / (SCOPE_TOP - SCOPE_BOT) >= 12) {
                yStep = SCOPE_Y_STEPS[yi];
                break;
            }
        }
        for (let g = SCOPE_TOP; g >= SCOPE_BOT; g -= yStep) {
            const gy: number = this.yOf(g);
            if (gy < 7 || gy > plotH - 7) {
                continue; // 贴边整档不标，防裁字/防压 X 轴
            }
            const gyy: number = Math.round(gy) + 0.5;
            c.strokeStyle = 'rgba(150,162,182,0.16)';
            c.beginPath();
            c.moveTo(axisX, gyy);
            c.lineTo(axisX + plotW, gyy);
            c.stroke();
            c.strokeStyle = 'rgba(150,162,182,0.55)';
            c.beginPath();
            c.moveTo(axisX, gyy);
            c.lineTo(axisX + 5, gyy);
            c.stroke();
            // ★ 2026-11-15：`textAlign='right'` 在本机 Canvas 上不生效（实测标签是左对齐的），
            //   改为**手算右对齐**：右边缘统一钉在 axisX-5（= 「-100」字宽），
            //   于是最宽的「-100」左端正好落在画布 x=0，与下方图例胶囊同一条左边缘；
            //   其余刻度按同一右边缘对齐，只是宽度少一位、左端自然缩进。
            const gLabel: string = g + '';
            let gw: number = 0;
            try {
                gw = Math.ceil(c.measureText(gLabel).width);
            }
            catch (e) {
                gw = 0;
            }
            c.textAlign = 'left';
            c.fillStyle = 'rgba(150,162,182,0.9)';
            c.fillText(gLabel, axisX - 5 - gw, gyy);
        }
        // ── X 轴：真实时钟 HH:MM:SS，右端恒跟「现在」；档位按窗口与标签宽度自适应 ──
        const nowMs: number = Date.now();
        const n: number = this.pts.length;
        const lastT: number = n > 0 ? this.pts[n - 1].t : nowMs;
        const firstT: number = n > 0 ? this.pts[0].t : nowMs - ScopeRecorderImpl.WINDOW_MS;
        const spanMs: number = Math.max(15000, Math.min(600000, this.winSec * 1000));
        // ★ 2026-11-17（对齐安卓 `scopeDraw` 的 t1 三重夹）：
        //   跟随态右端跟「现在」走（停采时时间刻度照样向左滚，一眼看出"时间在走、只是没采样"）；
        //   回看态（拖过/缩放过，viewEndAbs>0）右端钉在锚点。两者都不许画到未来，
        //   也不许早于「第一个点 + 一个窗口」。
        const rightEdge: number = Math.max(lastT, nowMs);
        let t1: number = this.viewEndAbs > 0 ? this.viewEndAbs : rightEdge;
        if (t1 > nowMs) {
            t1 = nowMs;
        }
        const minEnd: number = Math.min(firstT + spanMs, rightEdge);
        if (t1 < minEnd) {
            t1 = minEnd;
        }
        const t0: number = t1 - spanMs;
        let stepMs: number = SCOPE_X_STEPS[SCOPE_X_STEPS.length - 1] * 1000;
        for (let xi = 0; xi < SCOPE_X_STEPS.length; xi++) {
            const cnt: number = spanMs / 1000 / SCOPE_X_STEPS[xi];
            if (cnt <= 8 && plotW / Math.max(1, cnt) >= 54) {
                stepMs = SCOPE_X_STEPS[xi] * 1000;
                break;
            }
        }
        c.textAlign = 'center';
        c.textBaseline = 'top';
        for (let tick = Math.ceil(t0 / stepMs) * stepMs; tick <= t1; tick += stepMs) {
            const tx: number = Math.round(axisX + (tick - t0) / spanMs * plotW) + 0.5;
            const showLabel: boolean = (tx >= axisX + 28 && tx <= w - 30);
            c.strokeStyle = 'rgba(150,162,182,0.16)';
            c.beginPath();
            c.moveTo(tx, 0);
            c.lineTo(tx, plotH);
            c.stroke();
            c.strokeStyle = 'rgba(150,162,182,0.55)';
            c.beginPath();
            c.moveTo(tx, plotH - 5);
            c.lineTo(tx, plotH);
            c.stroke();
            if (!showLabel) {
                continue;
            }
            c.fillStyle = 'rgba(150,162,182,0.9)';
            c.fillText(this.hhmmss(tick), tx, plotH + 3);
        }
        // 左上角：视图跨度 / 已存数据跨度（对齐安卓「视图 m:ss · 数据 m:ss」）
        c.textAlign = 'left';
        c.textBaseline = 'top';
        c.fillStyle = 'rgba(150,162,182,0.72)';
        c.fillText('视图 ' + this.fmtDur(spanMs) + ' · 数据 ' + this.fmtDur(lastT - firstT), axisX + 3, 2);
        // ── 阈值线：进入 = 绿实线 / 离开 = 橙虚线（对齐安卓 thresh()） ──
        const drawTh = (v: number, color: string, dash: boolean, thick: boolean): void => {
            const yy: number = this.yOf(v);
            if (yy < 0 || yy > plotH) {
                return;
            }
            c.strokeStyle = color;
            c.lineWidth = thick ? 3 : 1.3;
            if (dash) {
                c.setLineDash([6, 4]);
            }
            else {
                c.setLineDash([]);
            }
            c.beginPath();
            c.moveTo(axisX, yy);
            c.lineTo(w, yy);
            c.stroke();
            c.setLineDash([]);
        };
        drawTh(enter, 'rgba(63,208,127,0.9)', false, this.dragLine === 1);
        drawTh(exit, 'rgba(255,180,84,0.9)', true, this.dragLine === 2);
        // 拖动中在右侧实时吐当前 dBm（对齐安卓 drag 预览）
        if (this.dragLine !== 0) {
            const dv: number = this.dragLine === 1 ? enter : exit;
            const dyy: number = this.yOf(dv);
            const tyy: number = (dyy < 14) ? (dyy + 24) : (dyy - 3);
            c.font = 'bold 10vp sans-serif';
            c.textAlign = 'right';
            c.textBaseline = 'bottom';
            c.fillStyle = this.dragLine === 1 ? 'rgba(63,208,127,0.95)' : 'rgba(255,180,84,0.95)';
            c.fillText(dv + ' dBm', w - 6, tyy);
        }
        // ── 曲线（对齐安卓）：① 原始采样淡线 + 逐点小圆点 ② 判定曲线亮蓝 2px ──
        //   横坐标按**真实时间戳**定位；相邻点间隔 > SCOPE_BREAK_MS（或该分量无值）
        //   一律断线，绝不跨断点连线 —— 等价安卓 `(0,0)` 断点哨兵。
        if (n >= 2) {
            const xOf = (t: number): number => axisX + (1 - (t1 - t) / spanMs) * plotW;
            c.save();
            c.beginPath();
            c.rect(axisX, 0, plotW, plotH);
            c.clip();
            // ① 判定曲线（2px 亮蓝，App 判定实际用的那个值）——**整张图唯一的连线**。
            //   ★ 2026-11-17（用户：「绘制的内容与安卓对齐」）：安卓 3.23.83 起原始采样
            //   **不再连线，只画点**；连起来的"两个采样时刻之间"是编出来的信号。
            //   断档判据也照安卓：相邻点间隔 > 5 秒（SCOPE_GAP_MS）就当断档重新 moveTo。
            c.strokeStyle = 'rgba(59,158,255,0.95)';
            c.lineWidth = 2;
            c.beginPath();
            let started: boolean = false;
            let prevT: number = 0;
            // ★ 3.06.40（对齐安卓 3.24.64 `loneFilt`）：孤立判定点必须补画。
            //   安卓现场：帧间隔一大（息屏冻结时 6~25s 才一帧），每个点都只 `moveTo`、
            //   后面没有任何 `lineTo` —— `stroke()` 对「只有 moveTo 的路径」什么都不画，
            //   屏幕上就只剩采样散点，判定值明明在却"看不见"。这里记下孤立点，stroke 后补小块。
            const loneX: Array<number> = [];
            const loneY: Array<number> = [];
            for (let j = 0; j < n; j++) {
                const q: ScopePoint = this.pts[j];
                if (q.filt <= -100 || q.filt > -1) {
                    started = false;
                    continue;
                }
                if (started && q.t - prevT > SCOPE_GAP_MS) {
                    started = false;
                }
                const fx: number = xOf(q.t);
                const fy: number = this.yOf(q.filt);
                if (!started) {
                    c.moveTo(fx, fy);
                    started = true;
                    loneX.push(fx);
                    loneY.push(fy);
                }
                else {
                    c.lineTo(fx, fy);
                    if (loneX.length > 0) { // 接上了上一段 ⇒ 它不再是孤立点
                        loneX.pop();
                        loneY.pop();
                    }
                }
                prevT = q.t;
            }
            c.stroke();
            if (loneX.length > 0) {
                c.fillStyle = 'rgba(59,158,255,0.95)';
                for (let li = 0; li < loneX.length; li++) {
                    c.fillRect(loneX[li] - 2, loneY[li] - 1, 4, 2);
                }
            }
            // ② 空窗标注（安卓 `markGaps`）：相邻判定点间隔 > 5 秒 ⇒ 在中点画一根灰竖虚线，
            //   明确标出「这段时间没有数据」，不靠"看起来像平线"去骗自己。
            c.save();
            c.strokeStyle = 'rgba(160,160,160,0.55)';
            c.lineWidth = 1;
            c.setLineDash([4, 4]);
            let gapPrevT: number = 0;
            for (let gi = 0; gi < n; gi++) {
                const gp: ScopePoint = this.pts[gi];
                if (gp.filt <= -100 || gp.filt > -1) {
                    gapPrevT = 0;
                    continue;
                }
                if (gapPrevT > 0 && gp.t - gapPrevT > SCOPE_GAP_MS) {
                    const gt: number = (gapPrevT + gp.t) / 2;
                    const gx: number = xOf(gt);
                    c.beginPath();
                    c.moveTo(gx, 0);
                    c.lineTo(gx, plotH);
                    c.stroke();
                }
                gapPrevT = gp.t;
            }
            c.setLineDash([]);
            c.restore();
            // ③ 采样点：**只画点、不连线**（安卓 3.23.83 定稿的形态）
            //   · 蓝灰点 = 融合后的采样值（r1.4）
            //   · 橙点   = 车外增强信标自己的读数（r1.8，只有配了增强且收到帧时才有）
            c.fillStyle = 'rgba(150,180,220,0.85)';
            for (let i = 0; i < n; i++) {
                const p: ScopePoint = this.pts[i];
                if (p.raw <= -100 || p.raw > -1) {
                    continue;
                }
                c.beginPath();
                c.arc(xOf(p.t), this.yOf(p.raw), 1.4, 0, 6.2832);
                c.fill();
            }
            c.fillStyle = 'rgba(255,159,64,0.95)';
            for (let i = 0; i < n; i++) {
                const p: ScopePoint = this.pts[i];
                if (!(p.boost <= -1 && p.boost >= -127)) {
                    continue;
                }
                const fx2: number = xOf(p.t);
                const fy2: number = this.yOf(p.boost);
                if (fy2 < 0 || fy2 > plotH) {
                    continue;
                }
                c.beginPath();
                c.arc(fx2, fy2, 1.8, 0, 6.2832);
                c.fill();
            }
            c.restore();
        }
        // ── 触发标注：判定达成时刻的竖虚线 + 顶部文字 ──
        //   ★ 3.06.40（对齐安卓 3.24.53 的三层防护）：
        //     ① 横向聚合：相邻触发点横距 < 30px 并成一个徽标（「解锁×7」）；
        //     ② 左右钳位：徽标中心夹进绘图区，绝不压 Y 轴刻度字；
        //     ③ 竖线逐条画（那是真实次数），窗口内超过 8 条整体降透明，免得糊成一堵墙；
        //        竖线起点下移到 14，不穿过左上「视图 · 数据」那行字。
        //   本端比安卓多两类（碰磁铁 mag / 吸附 mount），按类型分层写，互不压字。
        const trgMarks: Array<ScopeTrigger> = ScopeRecorder.marks;
        if (trgMarks.length > 0) {
            let tc: number = 0;
            for (let i = 0; i < trgMarks.length; i++) {
                const tt: number = trgMarks[i].t;
                if (tt >= t0 && tt <= t1) {
                    tc++;
                }
            }
            const manyTrig: boolean = tc > 8;
            // 分组用并行动态数组（比临时对象省心，ArkTS 也不会挑类型）
            const gKind: Array<string> = [];
            const gLabel: Array<string> = [];
            const gX: Array<number> = [];
            const gX0: Array<number> = [];
            const gLastX: Array<number> = [];
            const gN: Array<number> = [];
            const TRIG_GAP_PX: number = 30;
            c.setLineDash([3, 3]);
            c.lineWidth = 1.2;
            for (let i = 0; i < trgMarks.length; i++) {
                const tg: ScopeTrigger = trgMarks[i];
                if (tg.t < t0 || tg.t > t1) {
                    continue;
                }
                const txx: number = axisX + (1 - (t1 - tg.t) / spanMs) * plotW;
                let col: string = 'rgba(255,148,77,0.95)';
                let label: string = '锁车';
                if (tg.action === 'unlock') {
                    col = 'rgba(63,208,127,0.95)';
                    label = '解锁';
                }
                else if (tg.action === 'mag') {
                    col = 'rgba(120,190,255,0.95)';
                    label = '碰磁铁';
                }
                else if (tg.action === 'mount') {
                    col = 'rgba(190,190,200,0.9)';
                    label = '吸附';
                }
                c.strokeStyle = col;
                c.globalAlpha = manyTrig ? 0.45 : 0.9;
                c.beginPath();
                c.moveTo(txx, 14);
                c.lineTo(txx, plotH);
                c.stroke();
                const gl: number = gKind.length;
                if (gl > 0 && gKind[gl - 1] === tg.action && txx - gLastX[gl - 1] < TRIG_GAP_PX) {
                    const li: number = gl - 1;
                    gN[li] = gN[li] + 1;
                    gLastX[li] = txx;
                    gX[li] = (gX0[li] + txx) / 2;
                }
                else {
                    gKind.push(tg.action);
                    gLabel.push(label);
                    gX.push(txx);
                    gX0.push(txx);
                    gLastX.push(txx);
                    gN.push(1);
                }
            }
            c.globalAlpha = 1;
            c.setLineDash([]);
            c.font = '10vp sans-serif';
            c.textAlign = 'center';
            c.textBaseline = 'top';
            for (let gi = 0; gi < gKind.length; gi++) {
                const txt: string = gLabel[gi] + (gN[gi] > 1 ? '×' + gN[gi] : '');
                let halfW: number = 20;
                try {
                    halfW = Math.ceil(c.measureText(txt).width) / 2;
                }
                catch (e) {
                    halfW = 20;
                }
                const lx: number = Math.max(axisX + halfW + 2, Math.min(w - halfW - 2, gX[gi]));
                let ty: number = 18;
                let fcol: string = 'rgba(255,148,77,0.95)';
                if (gKind[gi] === 'unlock') {
                    fcol = 'rgba(63,208,127,0.95)';
                }
                else if (gKind[gi] === 'mag') {
                    fcol = 'rgba(120,190,255,0.95)';
                    ty = 30;
                }
                else if (gKind[gi] === 'mount') {
                    fcol = 'rgba(190,190,200,0.9)';
                    ty = 42;
                }
                c.fillStyle = fcol;
                c.fillText(txt, lx, ty);
            }
        }
        // ── 直连在线但没有新采样（对齐安卓 3.20.82）：空心圈 + 虚线保持段 + 图上说明 ──
        //   三个信息分开表达：空心 = 不是新读数；虚线 = 保持推定，不是采样出来的平线。
        const stopWhy: string = this.scopeStopWhy(nowMs);
        //   ★ 3.06.40（对齐安卓 3.24.04）：**停采时不画保持线** —— 安卓判据是
        //   `link==='live' && !pauseCn`；停采期间还挂着一条绿虚线，画面看着像仍在采。
        if (store.linkState === 2 && stopWhy.length === 0) {
            let holdT: number = 0;
            let holdV: number = 0;
            for (let i = 0; i < n; i++) {
                const p: ScopePoint = this.pts[i];
                if (p.t < t0 || p.t > t1) {
                    continue;
                }
                if (p.filt <= -100 || p.filt > -1) {
                    continue;
                }
                if (p.t >= holdT) {
                    holdT = p.t;
                    holdV = p.filt;
                }
            }
            const stale: boolean = holdT === 0 || (t1 - holdT >= 3000);
            if (stale) {
                const hasHold: boolean = holdT > 0;
                const hx: number = hasHold ? (axisX + (1 - (t1 - holdT) / spanMs) * plotW) : axisX;
                const hy: number = hasHold ? this.yOf(holdV) : Math.round(plotH * 0.18);
                c.save();
                c.beginPath();
                c.rect(axisX, 0, plotW, plotH);
                c.clip();
                c.strokeStyle = 'rgba(63,208,127,0.55)';
                c.lineWidth = 1.2;
                c.setLineDash([4, 4]);
                c.beginPath();
                c.moveTo(hx, hy);
                c.lineTo(axisX + plotW, hy);
                c.stroke();
                c.setLineDash([]);
                if (hasHold) {
                    c.beginPath();
                    c.arc(hx, hy, 3.2, 0, 6.2832);
                    // ★ 2026-11-17（对齐安卓 3.20.82）：先填深底再描边 —— 空心圈要"挖空"，
                    //   直接描边会跟后面那根虚线糊成一个实心点。
                    c.fillStyle = 'rgba(10,18,28,0.9)';
                    c.fill();
                    c.strokeStyle = 'rgba(63,208,127,0.95)';
                    c.lineWidth = 1.4;
                    c.stroke();
                }
                c.restore();
                c.font = '10vp sans-serif';
                c.textAlign = 'left';
                c.textBaseline = 'top';
                c.fillStyle = 'rgba(63,208,127,0.9)';
                c.fillText('直连在线 · RSSI 无回', axisX + 4, hasHold ? Math.max(2, hy - 14) : 14);
            }
        }
        // ── 3.06.14（对齐安卓 3.24.04）：停采时把原因直接写在图上 ──
        //   为什么必须写：图停住但页面一切正常时，用户只会以为"信号没了/车走远了"，
        //   实际可能只是守护没跑或采样被暂停。与上面「直连在线·RSSI 无回」互斥
        //   （那一条是"链路在、只是没回读数"，这一条是"根本没在采"）。
        if (stopWhy.length > 0) {
            // ★ 3.06.40：位置/字号/文案逐条抄安卓 —— 左上第二行、10px、橙、`采集已停 · <原因>`。
            c.font = '10vp sans-serif';
            c.textAlign = 'left';
            c.textBaseline = 'top';
            c.fillStyle = 'rgba(255,176,80,0.95)';
            c.fillText('采集已停 · ' + stopWhy, axisX + 4, 14);
        }
        // ★ 3.06.40（对齐安卓 3.24.40）：「空窗期得有一个肉眼可见在走的东西」。
        //   没信号时右上角写「无信号 m:ss」，每拍重画、秒数一直在变 —— 一眼分清
        //   "没采样"与"App 卡了"。停采时不画（那不是没信号，左上已写了原因）。
        //   注：本机 Canvas 的 textAlign='right' 不生效（见 Y 轴那段注释），这里手算右边缘。
        if (n > 0 && stopWhy.length === 0) {
            const gapMs: number = nowMs - lastT;
            if (gapMs >= 3000) {
                const gapTxt: string = '无信号 ' + this.fmtDur(gapMs);
                let tw: number = 0;
                try {
                    tw = Math.ceil(c.measureText(gapTxt).width);
                }
                catch (e) {
                    tw = 0;
                }
                c.font = '10vp sans-serif';
                c.textAlign = 'left';
                c.textBaseline = 'top';
                c.fillStyle = 'rgba(255,176,80,0.95)';
                c.fillText(gapTxt, axisX + plotW - 4 - tw, 2);
            }
        }
    }
    /**
     * 采样到底在不在跑？空串 = 正常在采。
     * ★ 3.06.14（对齐安卓 3.24.04）：只在"真没在采"时返回原因，正常时绝不添字。
     */
    private scopeStopWhy(now: number): string {
        if (!BleDaemon.isRunningNow()) {
            // ★ 3.06.40：文案改成短词 —— 安卓的停采原因也是「充电 / 定时 / 手动」这类短词，
            //   图上那一行只负责"一眼看懂为什么停"，细节留给日志。
            return '守护未运行';
        }
        const n: number = this.pts.length;
        if (n === 0) {
            return '还没有样本';
        }
        // 直连在线但没回读数的情况由上面「直连在线 · RSSI 无回」负责，不重复写
        if (store.linkState === 2) {
            return '';
        }
        const age: number = now - this.pts[n - 1].t;
        if (age >= SAMPLE_STALE_SEC * 1000) {
            return '无新样本 ' + Math.round(age / 1000) + 's';
        }
        return '';
    }
    rerender() {
        this.updateDirtyElements();
    }
}
/** 说明文案片段（b=加粗，对应 H5 <b>）。 */
interface HintPart {
    t: string;
    b: boolean;
}
