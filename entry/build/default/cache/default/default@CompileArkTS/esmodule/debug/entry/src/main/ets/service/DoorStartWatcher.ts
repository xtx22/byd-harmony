import type { CarStatus } from '../model/CarStatus';
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { MediaBtProbe } from "@normalized:N&&&entry/src/main/ets/service/MediaBtProbe&";
import { WirelessCharge } from "@normalized:N&&&entry/src/main/ets/service/WirelessCharge&";
import { CarPower } from "@normalized:N&&&entry/src/main/ets/proximity/CarPower&";
/**
 * 拉门自动上电 / 开空调（对齐安卓 `DoorStartWatcher.kt` 3.20.29 + 3.20.26 + 3.20.35）。
 *
 * ## 它做什么（与安卓同一套语义）
 *   1. **解锁成功**（自动或手动）⇒ **布防 60 秒**（`WINDOW_MS`）；
 *   2. 布防窗内，按用户选的**判据来源**判断"人拉开了车门"；
 *   3. 命中就按用户选的**指令**发**一次**（上电 / 开空调），命中即撤防。
 *
 * ## 两个选项（都是用户明确要求的）
 *   · **判据来源**：`ble`（蓝牙车况）/ `cloud`（云端车况）；
 *   · **拉门后发送**：`power`（上电 0x02）/ `ac_on`（开空调 0x03）。
 *
 * ## ⚠ 与安卓的一处硬差异（已解决，留档）
 *   安卓从 **0x3D 车况帧**里读 `doorLeftFront`（官方 `BtJniUtils.parseCarConditionStatus`），
 *   那是**官方 so 的能力**，鸿蒙侧没有对应 API、也没有字段偏移文档。
 *
 *   ⇒ 鸿蒙侧改为**帧内固定位解析**，四门位映射已于 2026-11-07 全部实车标定：
 *     · 车况帧 b6–b9 是 16 个 2-bit 状态槽（每门 2 bit），值 **1 = 关 / 2 = 开**；
 *     · **b6 的四个 2-bit 组就是四扇门**，组号越小越靠前：
 *         b6.0 = 左前（主驾）· b6.1 = 右前 · b6.2 = 左后 · b6.3 = 右后
 *       （后门左右于 2026-11-09 夜按用户复核结果修正；11-08 记反了）
 *     · 四门全关时 b6 = `0x55`（01 01 01 01），单门开则对应组变 2
 *       （左前开 = `0x56`、右前开 = `0x59`、左后开 = `0x65`、右后开 = `0x95`）。
 *
 *   两轮标定实验（2026-11-07，均在诊断面板上读统计）：
 *     ① 主驾门开关 4 次 → **b6.0 翻 8 次**（4 开合 × 2），排第二的槽仅 2 次，
 *        其余 12 槽全 0；同期 b7.2/b7.3/b8.2 长期停在 2（11-08 才知道 b7.2/b7.3 是门锁、
 *        b8.2 是后备箱开闭，见 Frame3dProbe 头注「锁位全图」）。
 *     ② 右前 → 右后 → 左后 各开关 4 次 → **b6.0 翻 0，b6.1/b6.2/b6.3 各翻 8 次**。
 *        主驾位完全未动，另三位齐翻且次数完全相等 —— 既确认了 b6 是四门组、
 *        也独立复现了 ① 的结论（两次实验互为交叉验证）。
 *
 *   ⚠ 帧是车机**在车况变化时主动推送**（门一开就推，同秒可连推数帧），所以蓝牙判据的真实延迟 = 推送延迟（秒级）
 *     （最长约 7s），**不是"秒级"**。要更快只能靠云端/直连轮询，代价是耗电。
 *   ✓ 锁位**已定位**（11-07 流水 + 11-08 锁车实测）：b7.0 = 后备箱锁（随整车锁翻转，
 *     1 已锁 / 2 未锁）；b7.2/b7.3/b8.0/b8.1 = 四门锁（2 = 已锁）；b8.2 = 后备箱开闭
 *     （开 = 1 / 关 = 2）。全图见 `Frame3dProbe` 头注。

 *
 * ## 通道双向锁死（安卓 3.20.35 用户第三次强调）
 *   判据来源 = 发指令通道，**不许兜底**：
 *     · 云端车况 ⇒ `lock='cloud'`：只发云端，一个蓝牙帧都不试
 *       （老车型车机不认 0x02，试一次白等还会把 LIVE 链路掐断重连）；
 *     · 蓝牙车况 ⇒ `lock='ble'`：只发蓝牙，失败如实记失败，**绝不转云端**。
 *   ⚠ 首页按钮 / 锁屏卡 / 通知 不传 `lock` ⇒ 仍是"蓝牙优先、失败转云端"，本功能零影响。
 *
 * ## 安全闸（只做否决，不额外要求前置条件）
 *   · 车已上电/已启动（`engineOn == 1`）⇒ 不发。车都着着还去上电，既没意义也不安全；
 *   · 一次布防只发一次，命中即撤防 —— 否则上车后开个门、关个门就会反复点火。
 *   · ★ 2026-11-09 夜：**媒体蓝牙刚断开 10s 内既不布防、也不触发**。
 *     断开 = 人正在下车（车机下电 ⇒ A2DP/HFP 断）；而这正是假「走近」最容易冒出来的
 *     时刻，一旦布了防，推门下车就被读成上车，把已经熄火的车重新点着。
 *
 * ## ★ 2026-11-16 与安卓 3.23.69 逐条对齐（用户：「检查拉门自动上电是否与安卓对齐」）
 *   补上 arm / onFrame 两侧三处判据（原版只判"主驾门 == 2"，对不上安卓）：
 *     · **arm 即刻基线判**（安卓 `BASELINE_FRESH_MS=15000`）：布防那一刻若最后一份车况
 *       是新鲜的、左前门已开、且未上电、且门沿 ≤5s ⇒ **当场发**，不等下一帧/下一拍；
 *       门已开 >5s（`DOOR_EDGE_GRACE_MS=5000`）⇒ 判"本来就开着"不补发；
 *       已上电（`CarPower.readyLight()==1`，等同安卓 `isCarStalled()==false`）⇒ 不补发。
 *     · **「关→开」沿**（安卓 `prevLf==1 || -1`）：门一直开着不是"刚拉开"，不重复触发。
 *     · **蓝牙路径也判已上电**：原来只有云端轮询里判 `engineOn==1`，蓝牙帧路径会补发。
 *   ⇒ 效果：人在车里/门开着很久时解锁不会再被点着火；"先拉门后解锁"的 1~7s 延迟消失。
 */
export class DoorStartWatcher {
    /** 布防窗：解锁后这么久内有效（与安卓 `DOOR_START_WINDOW_MS` 同值）。 */
    static readonly WINDOW_MS: number = 60 * 1000;
    /** 云端判据的查询间隔。
     *  安卓 3.23.69 是 1000ms 一拍、最多 60 拍（靠"每次换新串号"绕缓存，真采样约 2s 一次）。
     *  鸿蒙云端有 8s 状态节流 + 224 限流风险，靠 `bypassThrottle` 绕过 8s 闸 —— 但**没有**
     *  "换新串号"那套，1s×60 会把请求量抬到 60 次/分钟，风控代价不对称。
     *  ★ 2026-11-16 取折中 1.5s（60s 窗 40 拍）：命中延迟从最坏 3s 收到最坏 1.5s，
     *    请求量 20→40 次/分钟，约为安卓的 2/3。
     *
     *  ★★★ 2026-11-21（用户实测：选「云端判据 + 开空调」，拉门后 60s 无反应）：
     *    真机日志打脸了上面那句「1.5s 一拍」——**40 拍里 38 拍读的是本地缓存**。
     *    元凶是云端「扫码会话」自己那条 120s/300s 的取数闸（见 `CloudController`
     *    的 `gapMs = watchLastOk ? 120s : 300s`）：`bypassThrottle` 只掀掉了 8s 状态闸，
     *    根本没走到这一段。60s 窗内实际只真取了 2 次（23:55:54 / 23:57:55，间隔 121s），
     *    而「关→开→关」的边沿整个落在两次取样之间的空隙里 ⇒ 判据必然读不到。
     *    现在：① 取数带 `bypass=true` 直达云端（见 BleDaemon 注入）；
     *          ② 拍子放到 2s、上限 30 拍（真取数 30 次/分钟，仍低于安卓 60 次）；
     *          ③ 日志分开记「真取数 / 缓存」，不再让"40 次"骗自己。 */
    static readonly CLOUD_POLL_MS: number = 2000;
    /** 云端判据最多查几次（60s / 2s = 30）。 */
    static readonly CLOUD_MAX_POLLS: number = 30;
    /**
     * 车端数据（`CarStatus.dataTime`）连续这么久没有往前推进 ⇒ 判「云端判据不可用」
     * （车机休眠，云端在重发同一帧）。★ 2026-11-21：旧实现只会闷头空转满 60s 再报
     * 「40 次都没读到门开」，把"取样没打到真实数据"和"确认没开门"混成一句话。
     */
    static readonly CLOUD_STUCK_MS: number = 8000;
    /** 四门全关时门位字节 b6 的实测值（01 01 01 01）。仅用于日志与诊断。 */
    static readonly DOOR_ALL_CLOSED: number = 0x55;
    /**
     * 门位字节在 payload 内的偏移。
     *
     * 帧：`A5 5A | 3D | 00 | 03 01 | b6 b7 b8 b9 | ...`，而 `extractPayload()`
     * 从 d[4] 开始剥，所以 b6 → payload[2]。偏移搞错 1 字节就会读成页号/窗位，
     * 这是本文件最容易出事的一个数字，改动务必对着诊断面板的 `b6–b9` 行核。
     */
    static readonly DOOR_SLOT: number = 2;
    /** 四个门位所在的 2-bit 组号，**下标即组号**（实车标定，见文件头）。 */
    static readonly DOOR_GROUP_NAMES: string[] = ['左前', '右前', '左后', '右后'];
    /** GET_DOOR_GROUP 取值语义（实测）：1 = 关 / 2 = 开。 */
    static readonly DOOR_CLOSED: number = 1;
    static readonly DOOR_OPEN: number = 2;
    /** 建链首帧的「未采集」页特征：b10..b13 全 FF（payload[6..9]），此帧门位不可信。 */
    static readonly PRISTINE_PAGE: number = 0xFF;
    /**
     * 布防瞬间判「门已开」时，允许车况帧有多旧（安卓 `BASELINE_FRESH_MS = 15000`）。
     * 比这更旧的帧不能代表"此刻门开着"，只能退回等推送。
     */
    static readonly BASELINE_FRESH_MS: number = 15000;
    /**
     * 「关→开」沿的宽限（安卓 `DOOR_EDGE_GRACE_MS = 5000`）。
     * 布防时门已经开着、且距上一次门值变化超过这么久 ⇒ 判为「本来就开着」，
     * 不是刚拉开，不补发（否则人坐在车里解锁一次就点一次火）。
     */
    static readonly DOOR_EDGE_GRACE_MS: number = 5000;
    // ── 布防状态 ──────────────────────────────────────────────────────
    private static armedAt: number = 0;
    private static deadline: number = 0;
    private static why: string = '';
    private static fired: boolean = false;
    private static cloudMode: boolean = false;
    // ── 蓝牙判据 ──────────────────────────────────────────────────────
    private static frames: number = 0;
    /** 最近一次收到的 0x3D payload（诊断用）。 */
    private static lastPayload: number[] = [];
    private static lastFrameAt: number = 0;
    /**
     * 左前门（主驾）最近一次可信门值：1 关 / 2 开 / -1 未知（还没读到可信帧）。
     * ★ 2026-11-16：只为「关→开」沿判定而记（对齐安卓 `lastLf`）。
     */
    private static lastDoorLeft: number = -1;
    /** 左前门值**上一次变化**的时刻；0 = 无历史（安卓 `lastDoorAt`）。 */
    private static lastDoorAt: number = 0;
    // ── 云端判据 ──────────────────────────────────────────────────────
    private static pollTimer: number = -1;
    private static polls: number = 0;
    private static pollBusy: boolean = false;
    /** 连续取不到车况的次数：连续 3 次就放弃，别拿 60 秒去硬撞风控。 */
    private static nullStreak: number = 0;
    /**
     * ★ 2026-11-21：分开记「真取数」与「缓存命中」。
     *   `CarStatus.staleFrame === true` 就是 `CloudController.cachedAsStale()` 的产物，
     *   即这一拍根本没打云端。旧实现把两者都算进 `polls`，最后那句"40 次都没读到"
     *   读起来像"查了 40 次真数据"，实际只有 2 次 —— 排障方向直接被带偏。
     */
    private static realPolls: number = 0;
    private static cachedPolls: number = 0;
    /** 上一份**真取数**的车端时刻（秒）；0 = 还没有。 */
    private static lastDataTime: number = 0;
    /** 车端时刻开始"原地不动"的时刻（ms）；0 = 正常推进中。 */
    private static stuckSince: number = 0;
    /** 判据来源没设置时只提示一次，避免 `src()` 被 build() 高频调用刷屏。 */
    private static srcMissingLogged: boolean = false;
    /** 由 BleDaemon 注入：强制拉一次云端车况（`bypass=true` 直达云端，不读缓存）。 */
    static onCloudPoll: (() => Promise<CarStatus | null>) | null = null;
    /** 由 BleDaemon 注入：执行指令。lock='ble' 只走蓝牙 / 'cloud' 只走云端。 */
    static onFire: ((cmd: string, lock: string) => void) | null = null;
    /**
     * 由 BleDaemon 注入：判据不可用时**主动告知用户**（通知 + 台账）。
     * ★ 2026-11-21：旧实现放弃时只写一行日志，用户侧完全静默 —— 叠加
     *   `code=1600004 Notification disabled`（通知权限被禁），体感就是"拉了门毫无反应"。
     */
    static onAbort: ((text: string) => void) | null = null;
    // ══════════════ 配置读写 ══════════════
    static enabled(): boolean {
        return Preferences.get('door_start_enable', '0') === '1';
    }
    /** 'power' = 上电（CarAction start）/ 'ac_on' = 开空调（CarAction acOn）。 */
    static cmd(): string {
        const v: string = Preferences.get('door_start_cmd', 'power');
        return v === 'ac_on' ? 'ac_on' : 'power';
    }
    /**
     * 判据来源。**★ 3.06.94（对齐安卓 3.26.262）：二选一已取消** —— 拉门车况判据
     * 固定吃蓝牙订阅帧（0x23/0x28 哪路有车门位用哪路，0x3D 兜底），云端只做兜底，
     * 不再有「云端车况」用户选项；旧盘值只记一次迁移日志后忽略。
     */
    static src(): string {
        const legacy: string = Preferences.get('door_start_src', '');
        if (legacy === 'cloud' && !DoorStartWatcher.srcMissingLogged) {
            DoorStartWatcher.srcMissingLogged = true;
            Logger.add('[拉门上电] 判据来源设置已随安卓 3.26.262 取消（固定蓝牙订阅车况），旧值 cloud 忽略');
            Preferences.putSync('door_start_src', 'ble');
        }
        return 'ble';
    }
    static setEnabled(on: boolean): Promise<void> {
        // ★ 3.06.94（对齐安卓 3.24.13）：解锁上电与拉门上电**互斥**，原生层保证。
        if (on && Preferences.get('unlock_start_enable', '0') === '1') {
            Preferences.putSync('unlock_start_enable', '0');
            Logger.add('[解锁上电] 与拉门上电互斥 → 已自动关闭解锁上电');
        }
        return Preferences.put('door_start_enable', on ? '1' : '0');
    }
    /** ★ 3.06.94（对齐安卓 3.24.13 / 3.26.262）：解锁上电开关（解锁成功直接发上电方式）。 */
    static enabledUnlock(): boolean {
        return Preferences.get('unlock_start_enable', '0') === '1';
    }
    static setUnlockEnabled(on: boolean): Promise<void> {
        if (on && DoorStartWatcher.enabled()) {
            Preferences.putSync('door_start_enable', '0');
            Logger.add('[拉门上电] 与解锁上电互斥 → 已自动关闭拉门上电');
            DoorStartWatcher.disarm('切换为解锁上电');
        }
        Preferences.putSync('unlock_start_enable', on ? '1' : '0');
        Logger.add('[解锁上电] ' + (on ? '开启：解锁即' + DoorStartWatcher.cmdCn() : '关闭'));
        return Promise.resolve();
    }
    static setCmd(v: string): Promise<void> {
        return Preferences.put('door_start_cmd', v === 'ac_on' ? 'ac_on' : 'power');
    }
    /**
     * ★ 3.06.23：改成**同步落盘**。用户点一下「云端车况」，紧接着 App 被系统回收
     * （本次日志 23:58:27 收尾 / 23:58:44 重启，只隔 17 秒），异步 put 的 flush
     * 未必赶上 —— 重启后就读回默认 ble，用户的选择凭空消失。
     */
    static setSrc(v: string): Promise<void> {
        const val: string = v === 'ble' ? 'ble' : 'cloud';
        Preferences.putSync('door_start_src', val);
        Logger.add('[拉门上电] 判据来源 → ' + (val === 'ble' ? '蓝牙车况' : '云端车况') + '（已同步落盘）');
        return Promise.resolve();
    }
    static cmdCn(cmd?: string): string {
        const c: string = cmd != null ? cmd : DoorStartWatcher.cmd();
        return c === 'ac_on' ? '开空调' : '上电';
    }
    static srcCn(): string {
        return DoorStartWatcher.src() === 'ble' ? '蓝牙车况' : '云端车况';
    }
    // ══════════════ 布防 / 撤防 ══════════════
    /**
     * 解锁成功后调用（自动 / 手动都调）。可重复调用 —— 每次都重新计时，
     * 走近解锁本来就可能连着判几次。
     * @param why 触发来源，只用于日志（「自动解锁」/「手动解锁」）
     */
    static arm(why: string): void {
        // ★ 3.06.94（对齐安卓 3.26.262）：解锁上电开着 → 解锁成功**直接**按上电方式发一次
        //   （不等拉门）；上电=只走云端启动、开空调=只走蓝牙 0x03 —— 与安卓口径一致。
        if (DoorStartWatcher.enabledUnlock()) {
            const cmdU: string = DoorStartWatcher.cmd();
            const fnU: ((cmd: string, lock: string) => void) | null = DoorStartWatcher.onFire;
            if (fnU !== null) {
                fnU(cmdU, cmdU === 'power' ? 'cloud' : 'ble');
                Logger.add('[解锁上电] ' + why + ' → 发' + DoorStartWatcher.cmdCn(cmdU) +
                    '（' + (cmdU === 'power' ? '只走云端' : '只走蓝牙 0x03') + '）');
            }
            return;
        }
        if (!DoorStartWatcher.enabled())
            return;
        // ★★★ 2026-11-09 夜（用户：「媒体蓝牙一断开，说明人正在下车。现在断开后 10 秒内
        //   不再自动解锁、也不再布防『拉门上电』，避免下车拉车门被当成上车，
        //   把已经熄火的车又点着」）：
        //   布防是"解锁成功"的副产物，而下车那一刻恰恰最容易冒出一帧假解锁
        //   （抑制随媒体断开而消失 + 车机下电让 BLE 掉一次再回来 ⇒ FAR→NEAR）。
        //   一旦布了防，人推门下车就被读成"上车"，直接给熄火的车发上电/开空调。
        //   这里用「媒体蓝牙刚断开」这个独立物理事实整段挡住，不依赖解锁那条链是否拦到。
        if (MediaBtProbe.justUnlinked()) {
            Logger.add('[拉门上电] 不布防（' + why + '）：' + MediaBtProbe.unlinkWhy() +
                ' → 这是下车不是上车，布防会把「下车拉门」当成「上车」把熄火的车点着');
            return;
        }
        // ★ 2026-11-13（用户：「只在解锁方向把'无线充电刚断开'当下车过渡期处理…加退出宽限
        //   10s」）：与上一条同构的第二条物理证据 —— 拿起手机（无线充电断开）也是下车动作。
        //   解锁被 `WirelessCharge.justPickedUp()` 拦掉时，布防是另一条链（拉门上电），
        //   不在这里再判一次就会漏：解锁拦住了、布防却布上了，人推门照样被点着。
        if (WirelessCharge.justPickedUp()) {
            Logger.add('[拉门上电] 不布防（' + why + '）：' + WirelessCharge.pickedUpWhy() +
                ' → 这是下车不是上车，布防会把「下车拉门」当成「上车」把熄火的车点着');
            return;
        }
        const now: number = Date.now();
        DoorStartWatcher.stopCloudPoll();
        DoorStartWatcher.armedAt = now;
        DoorStartWatcher.deadline = now + DoorStartWatcher.WINDOW_MS;
        DoorStartWatcher.why = why;
        DoorStartWatcher.fired = false;
        DoorStartWatcher.frames = 0;
        DoorStartWatcher.polls = 0;
        DoorStartWatcher.pollBusy = false;
        DoorStartWatcher.cloudMode = DoorStartWatcher.src() === 'cloud';
        // ★ 3.06.23：真取数 / 缓存命中 / 车端时刻 三本账每窗清零
        DoorStartWatcher.nullStreak = 0;
        DoorStartWatcher.realPolls = 0;
        DoorStartWatcher.cachedPolls = 0;
        DoorStartWatcher.lastDataTime = 0;
        DoorStartWatcher.stuckSince = 0;
        // ★ 2026-11-16（用户：「检查拉门自动上电是否与安卓对齐」→ 补齐 arm 的三条护栏）：
        //   安卓 `DoorStartWatcher.arm()` 在布防的**同一刻**先看最后一份车况，用它判
        //   "门是不是刚被拉开"：门已开 + 未上电 + 门沿 ≤5s ⇒ **当场发**，不等下一帧；
        //   门已开但 >5s / 已上电 ⇒ 明确不补发。鸿蒙原来只布防干等，会漏掉
        //   「先拉门、后解锁」这半秒到几秒的差，也缺了那两条防误触发的闸。
        const fresh: boolean = DoorStartWatcher.lastPayload.length > 0 &&
            DoorStartWatcher.lastFrameAt > 0 &&
            now - DoorStartWatcher.lastFrameAt <= DoorStartWatcher.BASELINE_FRESH_MS;
        const baseDoors: number[] = fresh ?
            DoorStartWatcher.doorStates(DoorStartWatcher.lastPayload) : [];
        const baseLf: number = baseDoors.length > 0 ? baseDoors[0] : -1;
        // 安卓用 `isCarStalled(cond)==false`（未熄火 = 已上电）；本端 `readyLight()===1` 同义
        // （帧优先：20s 内的 0x3D 直接按 powerGear 判，没有帧才退回云端）。
        const baseReady: number = fresh ? CarPower.readyLight() : -1;
        const baseAge: number = DoorStartWatcher.lastDoorAt > 0 ? now - DoorStartWatcher.lastDoorAt : -1;
        Logger.add('[拉门上电] 布防（' + why + '）｜窗 ' + (DoorStartWatcher.WINDOW_MS / 1000) +
            's｜判据=' + DoorStartWatcher.srcCn() + '｜指令=' + DoorStartWatcher.cmdCn() +
            '｜通道=' + (DoorStartWatcher.cloudMode ? '只走云端' : '只走蓝牙') +
            (DoorStartWatcher.cloudMode
                ? '｜解锁后立即开始查，每 ' + (DoorStartWatcher.CLOUD_POLL_MS / 1000) + 's 一次'
                : '｜基线 LF=' + DoorStartWatcher.lfText(baseLf) +
                    '｜门沿=' + (baseAge < 0 ? '无历史' : (baseAge / 1000).toFixed(1) + 's 前变过') +
                    '｜电源=' + DoorStartWatcher.rlText(baseReady)) +
            (fresh ? '' : '（无新鲜车况帧，等推送）'));
        if (DoorStartWatcher.cloudMode) {
            // ★ 3.06.23：布防那一刻就要求**一次真取数**（`bypass=true` 直达云端，不吃缓存），
            //   拿"布防瞬间门是不是已经开着"的基线 —— 旧实现在这里空转了 42 秒才拿到第一份真数据。
            Logger.add('[拉门上电] 云端判据：布防即刻真取数一次（不吃缓存），随后每 ' +
                (DoorStartWatcher.CLOUD_POLL_MS / 1000) + 's 一拍、最多 ' +
                DoorStartWatcher.CLOUD_MAX_POLLS + ' 拍');
            DoorStartWatcher.startCloudPoll();
            return;
        }
        // 以下只走蓝牙判据（与安卓 `cloudMode` 早退同构）
        if (!fresh || baseLf !== DoorStartWatcher.DOOR_OPEN)
            return; // 门没开 → 等推送
        if (baseReady === 1) {
            Logger.add('[拉门上电] 布防时门已开，但车况显示已上电（READY）→ 不补发');
            return;
        }
        if (baseAge > DoorStartWatcher.DOOR_EDGE_GRACE_MS) {
            Logger.add('[拉门上电] 布防时门已开 ' + (baseAge / 1000).toFixed(1) +
                's（>5s，判为「本来就开着」不是刚拉的）→ 不补发，等下一次「关→开」沿');
            return;
        }
        Logger.add('[拉门上电] 布防时门刚开（' +
            (baseAge < 0 ? '无历史·按基线判' : (baseAge / 1000).toFixed(1) + 's') +
            '）且未上电 → 按「' + DoorStartWatcher.cmdCn() + '」命中');
        DoorStartWatcher.fire('布防瞬间门已开（基线判）');
    }
    /**
     * ★ 3.06.23：布防作废收口 —— 一条路走完只有两种结局：命中（`fire`）或作废（本方法）。
     *   作废必须**让用户看见**：旧实现只写日志，叠加通知权限被禁（`code=1600004`）
     *   就是"拉了门、一点反应都没有"。这里统一走 `onAbort` 注入的通知 + 台账。
     */
    private static abort(text: string): void {
        DoorStartWatcher.stopCloudPoll();
        DoorStartWatcher.armedAt = 0;
        DoorStartWatcher.deadline = 0;
        DoorStartWatcher.pollBusy = false;
        Logger.add('[拉门上电] 本次布防作废：' + text);
        const fn: ((t: string) => void) | null = DoorStartWatcher.onAbort;
        if (fn !== null) {
            try {
                fn(text);
            }
            catch (e) {
                Logger.add('[拉门上电] 作废提示发布失败：' + (e as Error).message);
            }
        }
    }
    /** 撤防（锁车、用户关开关、命中之后）。 */
    static disarm(reason: string): void {
        if (DoorStartWatcher.armedAt === 0)
            return;
        DoorStartWatcher.stopCloudPoll();
        Logger.add('[拉门上电] 撤防（' + reason + '）');
        DoorStartWatcher.armedAt = 0;
        DoorStartWatcher.deadline = 0;
        DoorStartWatcher.fired = false;
    }
    /** 断开绑定 / 停守护时清记忆，避免下次启动拿陈旧基线判一次。 */
    static reset(): void {
        DoorStartWatcher.stopCloudPoll();
        DoorStartWatcher.armedAt = 0;
        DoorStartWatcher.deadline = 0;
        DoorStartWatcher.fired = false;
        DoorStartWatcher.lastPayload = [];
        DoorStartWatcher.lastFrameAt = 0;
        DoorStartWatcher.lastDoorLeft = -1;
        DoorStartWatcher.lastDoorAt = 0;
        DoorStartWatcher.frames = 0;
        DoorStartWatcher.polls = 0;
    }
    static isArmed(): boolean {
        return DoorStartWatcher.armedAt > 0 && !DoorStartWatcher.fired &&
            Date.now() < DoorStartWatcher.deadline;
    }
    // ══════════════ 判据①：蓝牙车况（0x3D 帧内 b6 = 四门）══════════════
    /**
     * 每收到一帧 0x3D 车况推送就调一次（由 `BleDownlink` 的 CTRL2 分支转发）。
     * 未布防 / 云端判据时**零开销**直接返回。
     */
    static onFrame(data: Uint8Array): void {
        if (!DoorStartWatcher.enabled())
            return;
        const payload: number[] = DoorStartWatcher.extractPayload(data);
        if (payload.length === 0)
            return;
        DoorStartWatcher.lastPayload = payload;
        DoorStartWatcher.lastFrameAt = Date.now();
        // ★ 2026-11-16（对齐安卓 `onCondition` 最开头那段基线维护）：**无论是否布防**都先记
        //   「左前门值 + 上一次变化的时刻」—— 布防那一刻 `arm()` 要靠它判"门是不是刚拉的"。
        //   `prevLf` 是更新前的旧值，留给下面做「关→开」沿判定。
        const doors: number[] = DoorStartWatcher.doorStates(payload);
        const prevLf: number = DoorStartWatcher.lastDoorLeft;
        if (doors.length > 0) {
            const lf: number = doors[0];
            if (lf === DoorStartWatcher.DOOR_CLOSED || lf === DoorStartWatcher.DOOR_OPEN) {
                if (lf !== DoorStartWatcher.lastDoorLeft) {
                    DoorStartWatcher.lastDoorLeft = lf;
                    DoorStartWatcher.lastDoorAt = Date.now();
                }
            }
        }
        if (DoorStartWatcher.armedAt === 0 || DoorStartWatcher.fired)
            return;
        if (DoorStartWatcher.cloudMode)
            return; // 云端判据：0x3D 一律不参与
        const now: number = Date.now();
        if (now > DoorStartWatcher.deadline) {
            DoorStartWatcher.disarm('布防窗到期（期间收到 ' + DoorStartWatcher.frames + ' 帧）');
            return;
        }
        DoorStartWatcher.frames++;
        if (doors.length === 0) {
            // 这一帧门位不可信（首帧未采集页 / 长度不够）。不判、不计数，等下一帧。
            return;
        }
        // ★ 只认左前（主驾）门 —— 与安卓 `doorLeftFront` 同语义。
        //   四门位都已标定，但乘客开门不该给车发上电：人还没上车就先通电，既无意义
        //   也不安全，而且人从后座放个包就会误触发。真要改成"任一门开都发"，
        //   把下面这一行换成 `doors.indexOf(DOOR_OPEN) >= 0` 即可。
        if (doors[0] !== DoorStartWatcher.DOOR_OPEN)
            return;
        // ★ 2026-11-16（对齐安卓 `prevLf == 1 || prevLf == -1`）：只认「关→开」沿。
        //   门本来开着（上一帧也是开）不算"刚拉开" —— 否则人在车里开一次门就补发一次上电。
        if (prevLf !== DoorStartWatcher.DOOR_CLOSED && prevLf !== -1) {
            Logger.add('[拉门上电] 左前门本来就开着（上一帧也是开）→ 不是刚拉开，不触发｜四门=' +
                DoorStartWatcher.doorText(doors) + '｜第 ' + DoorStartWatcher.frames + ' 帧');
            return;
        }
        // ★ 2026-11-16（对齐安卓 `isCarStalled(st)==false`）：车已上电就不补发。
        //   云端判据里原本只有 `engineOn==1` 一处，蓝牙路径缺这条。
        if (CarPower.readyLight() === 1) {
            Logger.add('[拉门上电] 检测到拉门（左前 关→开），但车已上电（READY）→ 不发');
            return;
        }
        Logger.add('[拉门上电] 蓝牙判据命中：左前门 关→开｜四门=' +
            DoorStartWatcher.doorText(doors) +
            '（b6=0x' + DoorStartWatcher.hexByte(payload[DoorStartWatcher.DOOR_SLOT]) +
            '｜第 ' + DoorStartWatcher.frames + ' 帧）｜payload=' + DoorStartWatcher.hex(payload));
        DoorStartWatcher.fire('检测到拉门（蓝牙车况·左前 关→开）');
    }
    /**
     * 读四门状态：返回 `[左前, 右前, 右后, 左后]`，每项 `1` = 关 / `2` = 开。
     * 返回**空数组**表示这一帧不可信。
     *
     * 不可信有两种，都必须挡掉，否则会在建链瞬间误触发：
     *   · 帧太短，够不到 b6；
     *   · **建链首帧的未采集页**（b10–b13 全 `FF`）——此时 b6–b9 是半成品，
     *     实测会从 `00` 爬到 `55`，中间态没有任何门位语义。
     *     （值 0 本身不会等于 2，但半成品字节里出现 2 的可能性不能靠运气。）
     */
    static doorStates(payload: number[]): number[] {
        const out: number[] = [];
        if (payload.length <= DoorStartWatcher.DOOR_SLOT)
            return out;
        // payload[6..9] 对应帧内 b10..b13
        if (payload.length > 9 &&
            payload[6] === DoorStartWatcher.PRISTINE_PAGE &&
            payload[7] === DoorStartWatcher.PRISTINE_PAGE &&
            payload[8] === DoorStartWatcher.PRISTINE_PAGE &&
            payload[9] === DoorStartWatcher.PRISTINE_PAGE) {
            return out;
        }
        const b: number = payload[DoorStartWatcher.DOOR_SLOT];
        for (let g = 0; g < 4; g++) {
            out.push((b >> (g * 2)) & 0x03);
        }
        return out;
    }
    /** 四门状态的人话（日志/诊断用）：`左前开·其余关`。 */
    static doorText(doors: number[]): string {
        if (doors.length === 0)
            return '不可信';
        const open: string[] = [];
        let closed: number = 0;
        for (let g = 0; g < doors.length; g++) {
            if (doors[g] === DoorStartWatcher.DOOR_OPEN) {
                open.push(DoorStartWatcher.DOOR_GROUP_NAMES[g]);
            }
            else if (doors[g] === DoorStartWatcher.DOOR_CLOSED) {
                closed++;
            }
        }
        if (open.length === 0)
            return '四门全关';
        if (closed === 0)
            return open.join('、') + '全开';
        return open.join('、') + '开·其余关';
    }
    /** 左前门值的人话（布防基线日志用）：`开(2)` / `关(1)` / `未知`。 */
    private static lfText(lf: number): string {
        if (lf === DoorStartWatcher.DOOR_OPEN)
            return '开(2)';
        if (lf === DoorStartWatcher.DOOR_CLOSED)
            return '关(1)';
        return '未知';
    }
    /** 电源态的人话（布防基线日志用）：已上电 / 已熄火 / 判不出。 */
    private static rlText(rl: number): string {
        if (rl === 1)
            return '已上电';
        if (rl === 0)
            return '已熄火';
        return '判不出';
    }
    /**
     * 从 0x3D 帧里剥出业务 payload：去掉 `A5 5A <cmd> 00` 头与 `chk F5 FA` 尾。
     * 实测帧：`A5 5A 3D 00 | 03 01 55 55 65 15 00 00 00 00 FF 20 00 | F3 F5 FA`
     */
    private static extractPayload(d: Uint8Array): number[] {
        const out: number[] = [];
        if (d.length < 9)
            return out;
        if (d[0] !== 0xA5 || d[1] !== 0x5A)
            return out;
        const hasTail: boolean = d[d.length - 2] === 0xF5 && d[d.length - 1] === 0xFA;
        // 尾部还有 1 字节校验和（在 F5 FA 之前），一并去掉
        const end: number = hasTail ? d.length - 3 : d.length;
        for (let i = 4; i < end; i++)
            out.push(d[i]);
        return out;
    }
    // ══════════════ 判据②：云端车况（leftFrontDoor）══════════════
    private static startCloudPoll(): void {
        DoorStartWatcher.stopCloudPoll();
        DoorStartWatcher.polls = 0;
        DoorStartWatcher.nullStreak = 0;
        DoorStartWatcher.pollTick();
    }
    private static stopCloudPoll(): void {
        if (DoorStartWatcher.pollTimer >= 0) {
            clearTimeout(DoorStartWatcher.pollTimer);
            DoorStartWatcher.pollTimer = -1;
        }
        DoorStartWatcher.pollBusy = false;
    }
    private static pollTick(): void {
        DoorStartWatcher.pollTimer = -1;
        if (DoorStartWatcher.armedAt === 0 || DoorStartWatcher.fired)
            return;
        if (Date.now() > DoorStartWatcher.deadline ||
            DoorStartWatcher.polls >= DoorStartWatcher.CLOUD_MAX_POLLS) {
            Logger.add('[拉门上电] 云端窗 ' + (DoorStartWatcher.WINDOW_MS / 1000) + 's 内 ' +
                DoorStartWatcher.polls + ' 拍（真取数 ' + DoorStartWatcher.realPolls +
                ' / 缓存 ' + DoorStartWatcher.cachedPolls + '）都没读到主驾驶门开 → 放弃' +
                '（可能是没拉门 / 云端未刷新 / 字段未上报，**不是**「确认没开门」）');
            DoorStartWatcher.abort('布防窗走完，真取数 ' + DoorStartWatcher.realPolls +
                ' 次仍没读到主驾门开');
            return;
        }
        const fn: (() => Promise<CarStatus | null>) | null = DoorStartWatcher.onCloudPoll;
        if (fn === null) {
            // 取数回调还没注入 = 守护没起（BleDaemon.ensureStarted 里才注入）。
            // 这种情况下轮询只会空转 60 秒然后报"没读到门开"，属于误导，直接撤防说清楚。
            DoorStartWatcher.abort('云端判据不可用：守护未启动（取数回调未注入）');
            return;
        }
        if (DoorStartWatcher.pollBusy) {
            DoorStartWatcher.armNextPoll();
            return;
        }
        DoorStartWatcher.polls++;
        DoorStartWatcher.pollBusy = true;
        const at: number = DoorStartWatcher.armedAt;
        fn().then((s: CarStatus | null): void => {
            DoorStartWatcher.pollBusy = false;
            // 查询期间被重新布防 / 撤防 / 已触发 ⇒ 这一轮作废
            if (at !== DoorStartWatcher.armedAt || DoorStartWatcher.fired)
                return;
            // ★ 3.06.23：先分清这一拍到底打了云端没有 —— `staleFrame` 是
            //   `CloudController.cachedAsStale()` 的标记，看到它就说明这拍**没发请求**。
            if (s !== null && s.staleFrame === true) {
                DoorStartWatcher.cachedPolls++;
            }
            else if (s !== null) {
                DoorStartWatcher.realPolls++;
            }
            if (s !== null && s.leftFrontOpen === 1) {
                if (s.engineOn === 1) {
                    Logger.add('[拉门上电] 云端第 ' + DoorStartWatcher.polls +
                        ' 拍读到主驾驶门开，但同一份车况显示已上电 → 不补发');
                }
                else {
                    DoorStartWatcher.fire('云端第 ' + DoorStartWatcher.polls + ' 拍读到主驾驶门开（真取数 ' +
                        DoorStartWatcher.realPolls + ' / 缓存 ' + DoorStartWatcher.cachedPolls + '）');
                    return;
                }
            }
            // ★ 3.06.23：**新鲜度闸** —— 车端时刻不再往前推进，说明车机休眠、云端在重发旧帧。
            //   这种窗再撑满 30 拍也只是重复读同一份数据，既判不出门开、又白烧唤醒配额。
            //   直接收手并明确告知（旧实现只会闷头空转到 60s 再报"40 次都没读到"）。
            if (s !== null && s.staleFrame !== true && s.dataTime > 0) {
                if (DoorStartWatcher.lastDataTime > 0 && s.dataTime === DoorStartWatcher.lastDataTime) {
                    if (DoorStartWatcher.stuckSince <= 0)
                        DoorStartWatcher.stuckSince = Date.now();
                }
                else {
                    DoorStartWatcher.lastDataTime = s.dataTime;
                    DoorStartWatcher.stuckSince = 0;
                }
                if (DoorStartWatcher.stuckSince > 0 &&
                    Date.now() - DoorStartWatcher.stuckSince >= DoorStartWatcher.CLOUD_STUCK_MS) {
                    DoorStartWatcher.abort('云端判据不可用：车端数据 ' +
                        ((Date.now() - DoorStartWatcher.stuckSince) / 1000).toFixed(1) +
                        's 没有更新（车机休眠 / 云端在重发旧帧），已真取数 ' +
                        DoorStartWatcher.realPolls + ' 次');
                    return;
                }
            }
            // ★ 连续取不到车况（扫码授权失效 / 224 限流 / 车机没上报）⇒ 提前收手。
            //   硬撑满 20 次只会把限流窗口越推越长，而这一窗本来也不可能命中。
            if (s === null) {
                DoorStartWatcher.nullStreak++;
                if (DoorStartWatcher.nullStreak >= 3) {
                    DoorStartWatcher.abort('云端连续 ' + DoorStartWatcher.nullStreak +
                        ' 次取不到车况（授权失效 / 限流 / 车机未上报）');
                    return;
                }
            }
            else {
                DoorStartWatcher.nullStreak = 0;
            }
            DoorStartWatcher.armNextPoll();
        }).catch((e: Error): void => {
            DoorStartWatcher.pollBusy = false;
            Logger.add('[拉门上电] 云端判据取不到车况 → ' + e.message);
            DoorStartWatcher.armNextPoll();
        });
    }
    private static armNextPoll(): void {
        if (DoorStartWatcher.armedAt === 0 || DoorStartWatcher.fired)
            return;
        DoorStartWatcher.pollTimer = setTimeout((): void => {
            DoorStartWatcher.pollTick();
        }, DoorStartWatcher.CLOUD_POLL_MS) as unknown as number;
    }
    // ══════════════ 触发 ══════════════
    private static fire(how: string): void {
        if (DoorStartWatcher.fired)
            return;
        // ★ 2026-11-09 夜：双保险 —— 即使布防发生在媒体断开**之前**（1 秒级的边界），
        //   触发这一刻仍要再判一次：下车过渡期内绝不给车发上电/开空调。
        if (MediaBtProbe.justUnlinked()) {
            Logger.add('[拉门上电] 拦下触发（' + how + '）：' + MediaBtProbe.unlinkWhy() +
                ' → 这是下车不是上车，不发上电/开空调');
            DoorStartWatcher.disarm('媒体蓝牙刚断开（人正在下车），触发作废');
            return;
        }
        // ★ 2026-11-13：同上，无线充电刚断开的下车过渡期同样不给车发上电/开空调
        //   （双保险：布防发生在断开之前 1 秒级的边界也能拦住）。
        if (WirelessCharge.justPickedUp()) {
            Logger.add('[拉门上电] 拦下触发（' + how + '）：' + WirelessCharge.pickedUpWhy() +
                ' → 这是下车不是上车，不发上电/开空调');
            DoorStartWatcher.disarm('无线充电刚断开（人正在下车），触发作废');
            return;
        }
        DoorStartWatcher.fired = true;
        DoorStartWatcher.stopCloudPoll();
        const cmd: string = DoorStartWatcher.cmd();
        const lock: string = DoorStartWatcher.cloudMode ? 'cloud' : 'ble';
        Logger.add('[拉门上电] ' + how + '，布防来源=' + DoorStartWatcher.why + ' → 发' +
            DoorStartWatcher.cmdCn(cmd) + '（' +
            (lock === 'cloud' ? '云端上电/开空调：只走云端，不试蓝牙' : '只走蓝牙：失败如实记，不转云端') + '）');
        DoorStartWatcher.armedAt = 0;
        DoorStartWatcher.deadline = 0;
        const fn: ((cmd: string, lock: string) => void) | null = DoorStartWatcher.onFire;
        if (fn !== null)
            fn(cmd, lock);
    }
    // ══════════════ 诊断 ══════════════
    static statusText(): string {
        if (!DoorStartWatcher.enabled()) {
            return '未开启';
        }
        if (DoorStartWatcher.isArmed()) {
            const left: number = Math.max(0, Math.round((DoorStartWatcher.deadline - Date.now()) / 1000));
            return '布防中（' + DoorStartWatcher.srcCn() + '）剩余 ' + left + 's';
        }
        const why: string = DoorStartWatcher.why;
        return '已开启 · 等待解锁布防' + (why.length > 0 ? '（上次：' + why + '）' : '');
    }
    /** payload 的十六进制（诊断用）。 */
    private static hex(p: number[]): string {
        let s: string = '';
        for (let i = 0; i < p.length; i++) {
            s += DoorStartWatcher.hexByte(p[i]) + (i + 1 < p.length ? ' ' : '');
        }
        return s;
    }
    private static hexByte(v: number): string {
        const n: number = v < 0 ? v + 256 : v;
        return n < 16 ? '0' + n.toString(16).toUpperCase() : n.toString(16).toUpperCase();
    }
}
