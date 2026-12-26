import sensor from "@ohos:sensor";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { SoundPlayer } from "@normalized:N&&&entry/src/main/ets/common/SoundPlayer&";
import { TempAway } from "@normalized:N&&&entry/src/main/ets/service/TempAway&";
import { ScopeRecorder } from "@normalized:N&&&entry/src/main/ets/proximity/ScopeRecorder&";
/**
 * ★ 2026-11-16（用户：「磁力跟信标从安卓源码中移植」）：
 *   磁力手势（碰磁铁 → 解锁/上锁）+ 碰磁铁 → 临时下车。
 *
 *   逐项对齐安卓 `com.qinl.car.pub.InCarProbe`（3.23.92 / 3.23.98 / 3.23.99 最终口径），
 *   每条常量的出处都写在下面，本端没有"自己发挥"的余地。
 *
 * ───────────────────────────── 判据（三条，缺一条就失效）─────────────────────────────
 *   ① 数据源 = `SensorId.MAGNETIC_FIELD_UNCALIBRATED` 的**原始三轴模长**（μT）。
 *      安卓注释（3.23.92）：「不减 bias，校准值只做显示」——
 *      手机硬铁偏移、车体干扰、地磁在这 200ms 窗口里都是常量，用**峰峰值**就全消掉了。
 *   ② **跳变通道**：最近 `JP_WIN_MS=200ms` 内读数的 max-min（环形缓冲 `JP_CAP=16`）。
 *      快碰磁铁实测 800~2000 μT；手持转动 <100；走路 <30。
 *   ③ **缓进通道**：`inst - magBaseSlow`。
 *      慢基线 `magBaseSlow`：**下降立即跟随**（取 min），**上升极慢**（每帧一个很小的系数）。
 *      为什么必须有这条：3.23.98 现场——用户把手机**缓缓挪到磁铁旁**，真实增量 199 μT，
 *      200ms 峰峰值只有 4 μT ⇒ 只有跳变通道时"缓缓靠近"永远不触发。
 *   判定 = `max(跳变, 缓进) ≥ 阈值`，阈值 = `Preferences.magJumpUt()`（默认 200，100~3000）。
 *
 * ───────────────────────────── 施密特与防抖 ─────────────────────────────
 *   · 重新武装：跳变 < 0.55×阈值 **且** 缓进 < 0.55×阈值（两条都回落），否则贴着磁铁会每帧重触发；
 *   · 手势冷却 `PULSE_COOL_MS=2500`（安卓 `magPulseLastAt` 内建）；
 *   · 临停计数最小间隔 `JUMP_GAP_MS=1500`；
 *   · 碰后静默 `MOUNT_MUTE_AFTER_HIT_MS=15000`（安卓：刚碰完的尖峰本身在门槛内侧，
 *     2 秒后会被自己判成"吸回支架"把刚开的临停撤掉）。
 *   · 动作冷却 `GESTURE_COOL_MS=15000`（安卓 `BleScanService.onMagGesture`：解/锁各自 15s）。
 *
 * ─────────────────────────── 碰一下，到底算手势还是临停 ───────────────────────────
 *   安卓 3.23.31 → 3.23.91 定案，**只看信标**：
 *     · 信标判"车内"（且车内外拦截开着）⇒ 手势让开，这一下按**临时下车**处理；
 *     · 信标判"车外" / 没配信标 / 拦截开关关掉 ⇒ **手势接管**（按车锁状态解或锁）；
 *     · 手势开关全关（`magJumpUt` 概念上为 0）且 `MAG_TEMP_ON` 才是纯临停用户。
 *   ⚠ 没配信标时「磁力手势」与「碰磁铁临停」互斥（安卓设置页写入时会互相关掉），
 *     本端在 UI 里也做成互斥（打开一个自动关掉另一个）。
 *
 * ────────────────────────────── 采样闸门（省电）──────────────────────────────
 *   安卓 3.23.59：「磁力只在蓝牙认证或者车内的时候获取，其他时间一律停止」。
 *   本端 `gate` 由 `BleDaemon` 注入（链路可用 / 信标判车内）；**未注入前默认不采**，
 *   免得一个没人用的功能在后台一直开着传感器。`refresh()` 在开关变化时重算。
 */
export class MagSense {
    /** 跳变窗口长度（安卓 `JP_WIN_MS`）。 */
    private static readonly JP_WIN_MS: number = 200;
    /** 环形缓冲容量（安卓 `JP_CAP=16`）。 */
    private static readonly JP_CAP: number = 16;
    /** 显示用 EMA（安卓 `MAG_EMA=0.25`）。 */
    private static readonly MAG_EMA: number = 0.25;
    /**
     * 慢基线上升系数（安卓 `noteBaseSlow`：`b + 0.001f * (v - b)`，≈67s 时间常数）。
     * ★ 2026-11-22（用户：「慢基线与安卓对齐」）：3.06.x 一直写的是 0.0015（≈45s），
     *   比安卓快 1/3 —— 贴着磁铁时基线爬得更快，`rise` 更早归零，缓进通道会比安卓更容易"失灵"。
     */
    private static readonly BASE_RISE_K: number = 0.001;
    /** 施密特回落比例（安卓 `JUMP_REARM_RATIO=0.55`）。 */
    private static readonly JUMP_REARM_RATIO: number = 0.55;
    /** 临停计数最小间隔（安卓 `JUMP_GAP_MS=1500`）。 */
    private static readonly JUMP_GAP_MS: number = 1500;
    /** 碰后静默（安卓 `MOUNT_MUTE_AFTER_HIT_MS=15000`）。 */
    private static readonly MOUNT_MUTE_MS: number = 15000;
    /** 手势冷却（安卓 `magPulseLastAt` 2500ms）。 */
    private static readonly PULSE_COOL_MS: number = 2500;
    /** 动作冷却（安卓 `onMagGesture` 15s，**解/锁各一条**：`magTrigUnlockAt` / `magTrigLockAt`）。 */
    private static readonly GESTURE_COOL_MS: number = 15000;
    /** 临时下车默认需要碰的次数（3.22.25 起「碰一下就开」，安卓 `JUMPS_NEED_NOW=1`）。 */
    private static readonly JUMPS_NEED: number = 1;
    /**
     * ★ 2026-11-16：吸附判据门槛**不写死**，取 `Preferences.magDelta()`（默认 800、1~5000），
     * 与安卓 `InCarProbe.magDelta = p.getFloat(K_MAG_DELTA, 800f).coerceIn(1f, 5000f)` 同口径。
     * 3.23.95 起吸附**纯显示**、不产生任何动作（实车两方向都碰不到 800，判据留着只为 UI/日志）。
     */
    /** 连续超门槛多久算吸附（安卓 `MOUNT_HOLD_MS = 2000`）。 */
    private static readonly MOUNT_HOLD_MS: number = 2000;
    /**
     * 退出吸附的余量（安卓 `RELEASE_MARGIN_UT=5f` / `RELEASE_MARGIN_RATIO=0.05f`，取大）。
     * ★ 2026-11-22（用户：「吸附退出判据与安卓对齐」）：本端原来写死 `门槛 × 0.55`，
     *   对 'le' 方向会变成"要涨到 1.8 倍门槛才算出支架"，状态会卡死（安卓 3.22.22 的现场教训）。
     */
    private static readonly RELEASE_MARGIN_UT: number = 5;
    private static readonly RELEASE_MARGIN_RATIO: number = 0.05;
    /**
     * 采样间隔（纳秒）。
     * ★ 2026-11-22（用户：「采样率与安卓对齐」）：安卓常态 `SENSOR_DELAY_UI`（≈16 Hz），
     *   只有磁力示波器卡片可见时才切 `SENSOR_DELAY_GAME`（≈50 Hz），离开即回落。
     *   本端原来常驻 20ms（50Hz），功耗约为安卓 3 倍。
     */
    private static readonly SLOW_INTERVAL_NS: number = 60000000;
    private static readonly FAST_INTERVAL_NS: number = 20000000;
    // ── 采样状态 ──
    private static started: boolean = false;
    /** 示波器快档（安卓 `setScopeRate(true)` = 50Hz）；false = 常态 16Hz。 */
    private static scopeFast: boolean = false;
    private static probeText: string = '未开启';
    /** 省电闸门：由上层注入。false = 现在采了也没人用（不在车边 / 没链路）。 */
    static gate: () => boolean = (): boolean => false;
    /** 闸门人话（日志/UI 用）。 */
    static gateText: () => string = (): string => '链路未认证且信标未判车内';
    /**
     * ★ 2026-11-22（对齐安卓 3.24.72）：当前车机信号（dBm）。
     * 由 `BleDaemon` 注入（连接态 `getLastConnRssi`；无效时返回 0 = **没有样本**）。
     * 0 的语义与安卓一致：没数据不否决用户的手势（放行）。
     */
    static rssiNow: () => number = (): number => 0;
    // ── 窗口与判据 ──
    /** [时间ms, 模长μT] 环形缓冲。 */
    private static buf: number[][] = [];
    private static hasFirst: boolean = false;
    private static instSmooth: number = 0;
    private static baseSlow: number = 0;
    private static jumpUt: number = 0;
    private static pulseArmed: boolean = true;
    private static pulseLastAt: number = 0;
    private static jumpArmed: boolean = true;
    private static lastHitAt: number = 0;
    private static lastTriggerMag: number = 0;
    /**
     * ★ 2026-11-16 对齐安卓：动作冷却**按方向各一条**（`magTrigUnlockAt` / `magTrigLockAt`）。
     *   旧实现是一条统一 `gestureLastAt` —— 先碰一下解锁，15s 内再碰想上锁会被自己吞掉，
     *   安卓那边两个方向互不影响。
     */
    private static gestureUnlockAt: number = 0;
    private static gestureLockAt: number = 0;
    // ── 吸附状态（★ 3.23.95 起纯显示：只写日志 / 面板，不触发任何动作）──
    private static isMounted: boolean = false;
    private static mountSince: number = 0;
    private static mountMuteUntil: number = 0;
    // ── 休眠（安卓 `setMagSuspended`）：临时不采，**不改用户设置**，退出按闸门重算 ──
    private static suspended: boolean = false;
    private static jumps: number = 0;
    private static lastLogAt: number = 0;
    /**
     * 手势出口：参数 = 想要的动作（'unlock' / 'lock'）与跳变值。
     * 由 `BleDaemon` 绑定到"手动语义"的解锁/上锁（磁力是用户主动意图，不受车内抑制拦）。
     */
    static onGesture: (dir: string, hit: number) => void = (_d: string, _h: number): void => { };
    /** 实时读数（UI 大字）：跳变 μT。 */
    static jumpNow(): number {
        return Math.round(MagSense.jumpUt);
    }
    /**
     * ★ 2026-11-16：**手动测试采样**（忽略省电闸门，采固定时长后自动停）。
     *   为什么要有：闸门要求"车机信号新鲜或信标判车内"，而用户标定阈值、验证本机传感器
     *   能不能用，恰恰常在车外/没链路时做。没有这个入口，"开了没反应"永远分不清是
     *   "闸门关着"还是"传感器坏了"。
     *   日志会打一行结果（模长 / 200ms 跳变 / 慢基线），可直接拿去定阈值。
     */
    static forceStart(ms: number): void {
        MagSense.probeUntil = Date.now() + (ms > 0 ? ms : 3000);
        if (!MagSense.started) {
            MagSense.start();
        }
        Logger.add('磁力采样 ▶ 手动测试 ' + (ms > 0 ? ms : 3000) + 'ms（忽略省电闸门）');
    }
    private static probeUntil: number = 0;
    /** 实时读数（UI 小字）：当前模长 μT（EMA 平滑，只作参考）。 */
    static instNow(): number {
        return MagSense.hasFirst ? Math.round(MagSense.instSmooth) : 0;
    }
    /** 采样状态人话（UI 一行）。★ 2026-11-16 补上模长与吸附状态（对齐安卓面板那两个读数）。 */
    static statusText(): string {
        let s: string = MagSense.probeText;
        if (MagSense.started) {
            s = s + ' · 模长 ' + (MagSense.hasFirst ? MagSense.instNow() : 0) + ' μT · 跳变 ' +
                MagSense.jumpNow() + ' μT' + (MagSense.isMounted ? ' · 已吸附' : '');
        }
        return s;
    }
    /** 卡片头部用的短读数（标题右侧只容得下一行，完整原因放卡内小字）。 */
    static briefText(): string {
        if (!MagSense.started) {
            return MagSense.probeText.indexOf('休眠') >= 0 ? '休眠中' :
                (MagSense.probeText.indexOf('没有') >= 0 || MagSense.probeText.indexOf('失败') >= 0
                    ? MagSense.probeText : '未开启');
        }
        return '采样中 · 模长 ' + (MagSense.hasFirst ? MagSense.instNow() : 0) + ' μT · 跳变 ' +
            MagSense.jumpNow() + ' μT' + (MagSense.isMounted ? ' · 已吸附' : '');
    }
    /** 吸附状态人话（仅显示：安卓 3.23.95 起它不产生任何动作，面板/日志只报「吸附门槛 ≥N（仅显示）」）。 */
    static mountedText(): string {
        const md: number = Preferences.magDelta();
        return '吸附状态 ' + (MagSense.isMounted ? '已吸附' : '未吸附') +
            '（门槛 ≥' + md + ' μT，仅显示）';
    }
    static isMountedNow(): boolean {
        return MagSense.isMounted;
    }
    /**
     * ★ 2026-11-16 对齐安卓 `setMagSuspended(on)`：
     *   进休眠**立即停采**、退出后按闸门重算；不改任何用户设置（开关仍是用户看到的那个）。
     *   与"闸门"的区别：闸门是"现在采了有没有人用"，休眠是"系统让我别干活了"。
     *   ⚠ 差异已记录：本端**没有可观测的长时任务 suspend 事件**（`backgroundTaskManager`
     *   只在前台巡检里能读到 suspendState），所以本端目前没有自动调用点，
     *   省电主要靠闸门承担；本 API 留给"日后接入 suspend 回调"时直接挂上去。
     */
    static setSuspended(on: boolean): void {
        if (MagSense.suspended === on) {
            return;
        }
        MagSense.suspended = on;
        Logger.add('磁力采样 ▶ ' + (on ? '进休眠 → 立即停采' : '退出休眠 → 按闸门重算'));
        MagSense.refresh();
    }
    static isSuspended(): boolean {
        return MagSense.suspended;
    }
    /** 有任一磁力功能开着？（决定要不要显示读数） */
    static wantOn(): boolean {
        return Preferences.magTrigUnlock() || Preferences.magTrigLock() || Preferences.magTempOn();
    }
    /**
     * ★ 3.06.70（用户：「仅打开碰磁铁进入临时下车时，刚打开时碰磁铁没有反应，也不显示磁力值」）：
     *   **开关刚打开时的采样宽限**。闸门（`gate()`）要求「蓝牙已认证」或「信标判在车内」，
     *   而用户点开开关的那一刻往往还没连上/DK 还没就绪 —— 于是打开 = 没反应，连读数都没有。
     *   现场日志（21:19:42）：
     *     `磁力采样 ▶ 未开启：蓝牙未认证且信标未判车内 —— 只在「蓝牙已认证…」时采`
     *   宽限期内忽略闸门先采起来，用户点完就能碰磁铁；到点仍不满足闸门再回省电态。
     */
    private static readonly GRACE_MS: number = 30000;
    private static graceUntil: number = 0;
    /**
     * 打开任一磁力功能后调用：给自己一段"先采上"的宽限窗（默认 30s），期间不看省电闸门。
     * 关开关时不 arm（`wantOn()` 为假直接走常规 refresh）。
     */
    static armGrace(ms: number): void {
        if (!MagSense.wantOn()) {
            MagSense.refresh();
            return;
        }
        const n: number = ms > 0 ? ms : MagSense.GRACE_MS;
        const until: number = Date.now() + n;
        if (until > MagSense.graceUntil) {
            MagSense.graceUntil = until;
        }
        Logger.add('磁力采样 ▶ 功能已打开 → ' + (n / 1000) +
            's 内忽略省电闸门（可立刻碰磁铁，读数当场可见）');
        MagSense.refresh();
    }
    /** 现在是否在"刚打开"的宽限期内。 */
    static inGrace(): boolean {
        return MagSense.graceUntil > Date.now();
    }
    /**
     * 按当前开关重算「要不要采」。任何开关变化后调一次。
     * 安卓 `refreshPulseConfig()`：`want = magOn||u||l||magTempOn`，`need = want && magGateOpen()`。
     *
     * ★ 3.06.70：闸门输入（GATT 连上 / DK 就绪 / 信标裁决）是随时变的，而原来只有
     *   「开关变化」「进程初始化」两处调 refresh —— 打开开关那一刻闸门没开就**永远不采**了，
     *   之后连上也无人重算。现在由守护 1s 节拍重算（见 `BleDaemon` 主循环），本函数必须幂等。
     */
    static refresh(): void {
        const want: boolean = MagSense.wantOn();
        // ★ 2026-11-16：休眠优先于闸门 —— 安卓 setMagSuspended(true) 是"立即停采"，
        //   不等闸门结果；退出时再走一次闸门。
        const grace: boolean = MagSense.graceUntil > Date.now();
        const need: boolean = want && !MagSense.suspended && (grace || MagSense.gate());
        if (need === MagSense.started) {
            // ★ 2026-11-16：开关刚打开、闸门却关着时**必须留一行** ——
            //   否则用户拨了开关，界面上没有任何变化、日志也没有一行，
            //   "开了没反应"和"功能坏了"在现象上一模一样（安卓 3.23.80 就因为同样的问题返工过一次）。
            if (!need && want && (MagSense.probeText.indexOf('未开启（') < 0) &&
                (MagSense.suspended || MagSense.probeText.indexOf('休眠中') < 0)) {
                MagSense.probeText = MagSense.suspended ? '休眠中（暂停采样）' :
                    ('未开启（' + MagSense.gateText() + '）');
                if (!MagSense.suspended) {
                    Logger.add('磁力采样 ▶ 未开启：' + MagSense.gateText() +
                        ' —— 只在「蓝牙已认证（能直发控车帧）」或「信标判在车内」时采，其余时间省电' +
                        '（安卓 magGateOpen 同口径）');
                }
            }
            return;
        }
        if (need) {
            MagSense.start();
        }
        else {
            MagSense.stop(want ? (MagSense.suspended ? '休眠中（安卓 magSuspended）' :
                ('用不到磁力手势（' + MagSense.gateText() + '）')) : '所有磁力功能都没开');
        }
    }
    private static start(): void {
        if (MagSense.started) {
            return;
        }
        // ★ 先判"本机到底有没有这颗传感器"，再注册 —— 顺序不能反：
        //   `sensor.on` 对不存在的传感器只在部分机型抛错，有的直接静默不回调，
        //   那样界面会一直显示"采样中"却永远 0 μT，比明确报错更难查。
        let has: boolean = false;
        try {
            const list: sensor.Sensor[] = sensor.getSensorListSync();
            for (let i = 0; i < list.length; i++) {
                if (list[i].sensorId === sensor.SensorId.MAGNETIC_FIELD_UNCALIBRATED) {
                    has = true;
                }
            }
        }
        catch (e) {
            Logger.add('磁力采样 ⚠ 传感器枚举失败：' + (e as Error).message);
        }
        if (!has) {
            MagSense.started = false;
            MagSense.probeText = '本机没有未校准磁场传感器 → 磁力功能不可用';
            Logger.add('磁力采样 ⚠ ' + MagSense.probeText);
            return;
        }
        MagSense.started = true;
        MagSense.buf = [];
        MagSense.hasFirst = false;
        MagSense.pulseArmed = true;
        MagSense.jumpArmed = true;
        MagSense.jumps = 0;
        try {
            // ★ 2026-11-22（对齐安卓）：常态 16Hz（SENSOR_DELAY_UI），示波器可见才切 50Hz。
            MagSense.register(MagSense.scopeFast ? MagSense.FAST_INTERVAL_NS : MagSense.SLOW_INTERVAL_NS);
            // ★ 2026-11-16：手动测试是**忽略闸门**的，这里不能再把闸门原因写成"已开启（…断联…）"，
            //   否则日志读起来像自相矛盾（测试实测就被这条文案误导过一次）。
            // ★ 3.06.70：宽限期也要如实写出来，否则日志会读成"闸门开着"（其实只是刚打开）
            const why: string = MagSense.probeUntil > 0 ? '手动测试，忽略省电闸门'
                : (MagSense.graceUntil > Date.now() ? '功能刚打开，宽限内不看闸门' : MagSense.gateText());
            MagSense.probeText = '采样中（' + why + '）';
            Logger.add('磁力采样 ▶ 已开启（' + why + '）');
        }
        catch (e) {
            MagSense.started = false;
            MagSense.probeText = '传感器注册失败：' + (e as Error).message;
            Logger.add('磁力采样 ⚠ 注册失败：' + (e as Error).message);
        }
    }
    /** 注册监听（间隔单位纳秒）。只在 start / setScopeRate 里调。 */
    private static register(ns: number): void {
        sensor.on(sensor.SensorId.MAGNETIC_FIELD_UNCALIBRATED, (data: sensor.MagneticFieldUncalibratedResponse): void => {
            MagSense.onSample(data.x, data.y, data.z);
        }, { interval: ns });
    }
    /**
     * ★ 2026-11-22（对齐安卓 `setScopeRate`）：示波器可见 ⇒ 50Hz，离开 ⇒ 16Hz。
     *   **只重挂监听，不重置任何判据状态**（跳变窗口 / 慢基线 / EMA / 吸附态全部保留）——
     *   安卓 `reregisterMag` 的注释说得很清楚：切档不该把判据状态清掉，
     *   否则吸附态会瞬间掉成 false，波形开关变成一个能改判据的开关。
     */
    static setScopeRate(on: boolean): void {
        if (MagSense.scopeFast === on) {
            return;
        }
        MagSense.scopeFast = on;
        if (!MagSense.started) {
            return;
        }
        try {
            sensor.off(sensor.SensorId.MAGNETIC_FIELD_UNCALIBRATED);
        }
        catch (e) {
            Logger.add('磁力采样 ⚠ 切档注销失败：' + (e as Error).message);
        }
        try {
            MagSense.register(on ? MagSense.FAST_INTERVAL_NS : MagSense.SLOW_INTERVAL_NS);
            Logger.add('[磁力] 采样率 → ' + (on ? '50Hz（示波器可见）' : '16Hz（常态）') + '（判据状态未重置）');
        }
        catch (e) {
            Logger.add('磁力采样 ⚠ 切档注册失败：' + (e as Error).message);
        }
    }
    private static stop(why: string): void {
        if (!MagSense.started) {
            return;
        }
        MagSense.started = false;
        try {
            sensor.off(sensor.SensorId.MAGNETIC_FIELD_UNCALIBRATED);
        }
        catch (e) {
            Logger.add('磁力采样 ⚠ 注销失败：' + (e as Error).message);
        }
        MagSense.jumpUt = 0;
        MagSense.probeText = '已停止（' + why + '）—— 省电';
        Logger.add('磁力采样 ▶ 已停止（' + why + '）—— 省电');
    }
    /** 全停（关总开关/退出登录）。 */
    static stopAll(): void {
        MagSense.stop('手动停止');
    }
    /**
     * 一帧磁力数据。判据全部在这里算完（对齐安卓 `tickJump` + `noteMagPulse`）。
     * @param x/y/z 未校准磁场三轴（μT）
     */
    private static onSample(x: number, y: number, z: number): void {
        const now: number = Date.now();
        const v: number = Math.sqrt(x * x + y * y + z * z);
        if (!isFinite(v) || v <= 0) {
            return;
        }
        if (!MagSense.hasFirst) {
            MagSense.hasFirst = true;
            MagSense.instSmooth = v;
            MagSense.baseSlow = v;
        }
        // ① 跳变窗口：先喂这一帧，再算峰峰值（顺序不能反，否则用的是上一帧的峰峰值）
        MagSense.buf.push([now, v]);
        while (MagSense.buf.length > 0 && (now - MagSense.buf[0][0]) > MagSense.JP_WIN_MS) {
            MagSense.buf.shift();
        }
        while (MagSense.buf.length > MagSense.JP_CAP) {
            MagSense.buf.shift();
        }
        let mn: number = v;
        let mx: number = v;
        for (let i = 0; i < MagSense.buf.length; i++) {
            const s: number = MagSense.buf[i][1];
            if (s < mn) {
                mn = s;
            }
            if (s > mx) {
                mx = s;
            }
        }
        MagSense.jumpUt = mx - mn;
        // ② EMA 平滑（只喂显示与缓进）
        MagSense.instSmooth = MagSense.instSmooth + (v - MagSense.instSmooth) * MagSense.MAG_EMA;
        // ③ 慢基线：下降立即跟随、上升极慢
        if (v < MagSense.baseSlow || MagSense.baseSlow <= 0) {
            MagSense.baseSlow = v;
        }
        else {
            MagSense.baseSlow = MagSense.baseSlow + (v - MagSense.baseSlow) * MagSense.BASE_RISE_K;
        }
        const rise: number = MagSense.baseSlow > 0 ? (v - MagSense.baseSlow) : 0;
        const th: number = MagSense.thresholdUt();
        const hit: number = Math.max(MagSense.jumpUt, rise);
        const byJump: boolean = MagSense.jumpUt >= th;
        // ─────────────────────── 通道 A：磁力手势（解/锁）───────────────────────
        if ((Preferences.magTrigUnlock() || Preferences.magTrigLock()) && th > 0) {
            if (!MagSense.pulseArmed) {
                // 两条都要回落才算重新武装（否则贴着磁铁时缓进通道会每帧重触发）
                if (MagSense.jumpUt < th * MagSense.JUMP_REARM_RATIO && rise < th * MagSense.JUMP_REARM_RATIO) {
                    MagSense.pulseArmed = true;
                }
            }
            else if (hit >= th && (now - MagSense.pulseLastAt) >= MagSense.PULSE_COOL_MS) {
                MagSense.pulseArmed = false;
                MagSense.pulseLastAt = now;
                MagSense.fireGesture(hit, byJump);
            }
        }
        // ─────────────────── 通道 B：碰磁铁 → 临时下车（对齐 countChange）───────────────────
        // ★ 2026-11-16（用户：「与安卓完全对齐」）：安卓磁力页给临停配了**独立**的跳变门槛
        //   （`ipJumpPeakIn` → `magJump`），和手势的 `magTrigUt()` 是两颗键；原来这里共用一个 th，
        //   等于调手势灵敏度会顺手改掉临停的灵敏度。
        const tj: number = MagSense.tempThresholdUt();
        if (tj > 0) {
            if (MagSense.jumpUt < tj * MagSense.JUMP_REARM_RATIO ||
                (MagSense.lastTriggerMag > 0 && v <= MagSense.lastTriggerMag - tj * MagSense.JUMP_REARM_RATIO)) {
                MagSense.jumpArmed = true;
            }
            if (MagSense.jumpArmed && hit >= tj) {
                MagSense.jumpArmed = false;
                MagSense.lastTriggerMag = v;
                MagSense.countHit(hit, now, tj, byJump);
            }
        }
        // ④ 1 秒一行的快照日志（标定阈值时唯一的一手数据；安卓 `MAG_LOG_MS`）
        if (now - MagSense.lastLogAt >= 5000) {
            MagSense.lastLogAt = now;
            Logger.add('[磁力] 模长 ' + Math.round(MagSense.instSmooth) + ' μT · 200ms 跳变 ' +
                MagSense.jumpNow() + ' μT · 慢基线 ' + Math.round(MagSense.baseSlow) +
                ' μT · 缓进 ' + Math.round(rise) + ' μT · 门槛 ' + th + ' μT');
        }
        // ④b ★ 2026-11-16（M7）：吸附状态 —— **纯显示**（安卓 3.23.95 起它只写日志 / statusJson.mounted，
        //   不产生任何动作；实车两头都碰不到 800 μT，判据留着只为面板与日志）。
        //   判据与安卓逐条一致：门槛 `magDelta`（默认 800，可配 1~5000）、持续 MOUNT_HOLD_MS、
        //   碰磁铁后 MOUNT_MUTE_MS 内静默、离开支架要掉到门槛的 0.55 倍以下（安卓 `outOfCarSide` 同一比例）。
        const md: number = Preferences.magDelta();
        // ★ 2026-11-22（对齐安卓 `overTh` / `outOfCarSide`）：门槛支持 ≥/≤ 两个方向，
        //   退出余量取 `max(5 μT, 门槛 × 5%)`；原来写死 `× 0.55`，'le' 方向会卡死状态。
        const dirGe: boolean = Preferences.magDeltaDir() !== 'le';
        const margin: number = Math.max(MagSense.RELEASE_MARGIN_UT, md * MagSense.RELEASE_MARGIN_RATIO);
        const over: boolean = dirGe ? (v >= md) : (v <= md);
        const outSide: boolean = dirGe ? (v < md - margin) : (v > md + margin);
        if (now >= MagSense.mountMuteUntil) {
            if (MagSense.isMounted) {
                if (outSide) {
                    MagSense.isMounted = false;
                    MagSense.mountSince = 0;
                    Logger.add('磁力测试 ▶ 吸附状态翻转 → 已离开支架（' + Math.round(v) +
                        ' μT，门槛 ' + (dirGe ? '≥' : '≤') + md + '，余量 ' + Math.round(margin) + '，仅状态显示，不触发动作）');
                    ScopeRecorder.addTrigger(now, 'mount');
                }
            }
            else if (over) {
                if (MagSense.mountSince === 0) {
                    MagSense.mountSince = now;
                }
                else if (now - MagSense.mountSince >= MagSense.MOUNT_HOLD_MS) {
                    MagSense.isMounted = true;
                    MagSense.mountSince = 0;
                    Logger.add('磁力测试 ▶ 吸附状态翻转 → 已吸附（' + Math.round(v) +
                        ' μT ≥ 门槛 ' + md + ' 持续 ' + MagSense.MOUNT_HOLD_MS +
                        'ms，仅状态显示，不触发动作）');
                    ScopeRecorder.addTrigger(now, 'mount');
                }
            }
            else {
                MagSense.mountSince = 0;
            }
        }
        else if (MagSense.mountSince !== 0) {
            MagSense.mountSince = 0;
        }
        // ⑤ 手动测试采样到期 → 收工，并把结论落进日志（这是标阈值时唯一要看的一行）
        if (MagSense.probeUntil > 0 && now >= MagSense.probeUntil) {
            MagSense.probeUntil = 0;
            Logger.add('[磁力] 测试采样结束：模长 ' + Math.round(MagSense.instSmooth) +
                ' μT · 200ms 跳变 ' + MagSense.jumpNow() + ' μT · 慢基线 ' +
                Math.round(MagSense.baseSlow) + ' μT');
            MagSense.stop('测试采样结束，闸门若仍不满足则继续停');
        }
    }
    /** 手势命中 → 决定解还是锁（对齐安卓 `onMagGesture` 的 15s 冷却 + 锁态分流）。 */
    private static fireGesture(hit: number, byJump: boolean): void {
        const now: number = Date.now();
        /* ★ 2026-11-22（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`inMagTrigRssi`）：
           磁场跳变够了还得「手机确实在车边」——当前车机信号 ≥ 门槛（默认 -75 dBm）。
           **没有样本（0）时放行**：安卓原注释「磁力读数无样本时放行（没数据不否决用户的手势）」。
           每次执行都重新读盘（同安卓：落库即刻生效，不是只存不用的表样）。 */
        const rssiTh: number = Preferences.magTrigRssi();
        let rssi: number = 0;
        try {
            rssi = MagSense.rssiNow();
        }
        catch (e) {
            rssi = 0;
        }
        if (rssi !== 0 && rssi < rssiTh) {
            Logger.add('磁力手势 ⏸ 命中 ' + Math.round(hit) + ' μT，但当前车机信号 ' + rssi +
                ' dBm < 门槛 ' + rssiTh + ' dBm → 不执行（手机不在车边）');
            return;
        }
        // ★ 2026-11-16（M1）：先定方向、再判**该方向**的冷却 —— 安卓 `magTrigUnlockAt` /
        //   `magTrigLockAt` 是两条，旧实现一条统一会把「先解、再碰想锁」这件事自己吃掉。
        const dir: string = MagSense.resolveDir();
        if (dir.length === 0) {
            Logger.add('磁力手势 ⚠ 命中 ' + Math.round(hit) + ' μT，但锁态未知且两个方向都开着 → 不敢猜，跳过' +
                '（老钥匙车安卓只解锁：本端拿不到钥匙类型，只能退化成"锁态未知不发动作"）');
            return;
        }
        const lastAt: number = dir === 'unlock' ? MagSense.gestureUnlockAt : MagSense.gestureLockAt;
        if (now - lastAt < MagSense.GESTURE_COOL_MS) {
            Logger.add('磁力手势 ⏸ ' + (dir === 'unlock' ? '解锁' : '上锁') + ' 命中 ' +
                Math.round(hit) + ' μT，但同方向距上次不足 ' +
                (MagSense.GESTURE_COOL_MS / 1000) + 's → 忽略');
            return;
        }
        if (dir === 'unlock') {
            MagSense.gestureUnlockAt = now;
        }
        else {
            MagSense.gestureLockAt = now;
        }
        Logger.add('磁力手势 ▶ ' + (byJump ? '跳变' : '缓进') + ' ' + Math.round(hit) + ' μT ≥ 门槛 ' +
            MagSense.thresholdUt() + ' μT → ' + (dir === 'unlock' ? '解锁' : '上锁') +
            '（车锁状态 ' + MagSense.lockedText() + '）');
        MagSense.onGesture(dir, Math.round(hit));
    }
    /**
     * ★ 2026-11-16（M6）阈值兜底：对齐安卓 `thr = magTrigUt()>0 ? 它 : magJump`。
     *   本端只有一个键 `MAG_JUMP_UT`（安卓的双键在 3.23.98 才修好脱钩，本端没有这个历史包袱），
     *   但读出来 <=0 时仍按 200 兜底，避免"存了脏值就永远不触发"。
     */
    static thresholdUt(): number {
        const t: number = Preferences.magJumpUt();
        return t > 0 ? t : 200;
    }
    /** 临停（碰磁铁进入临时下车）的**独立**门槛（安卓 `magJump` / 磁力页「临时下车 → 触发跳变」）。 */
    static tempThresholdUt(): number {
        const t: number = Preferences.tempJumpUt();
        return t > 0 ? t : 200;
    }
    /** 当前 200ms 跳变量（μT）—— 磁力页「当前 200ms 跳变」那一行要的就是这个数。 */
    static jumpNowUt(): number {
        return Math.round(MagSense.jumpUt);
    }
    /**
     * ★ 2026-11-16（用户：「信号值分两行，上行蓝牙、下行磁力」）：
     *   当前磁力模长（μT，未校准 EMA 平滑值）。
     *   对齐安卓 `magNowUt()`：**没在采就返回 0** —— 否则传感器已经停了还拿停之前的旧值
     *   冒充"当前磁力"，界面会看成"磁力卡住不动"。0 由调用方显示成 `--`。
     */
    static magNowUt(): number {
        if (!MagSense.started) {
            return 0;
        }
        const v: number = MagSense.instSmooth;
        return v > 0 ? Math.round(v) : 0;
    }
    /**
     * ★ 2026-11-16（用户：「信号值显示与安卓对齐」）：停采原因短码 —— 对齐安卓 `magStopCode()`
     *   （3.23.76 现场「磁力为什么没有采样？」，界面上只写一个 `--` 分不清是坏了、没开、
     *   还是被判据省电停了）。
     *   本端与安卓的差异：安卓的 charge/wifi/sched/temp/media/manual 来自 AutoPause（**停整条采集栈**），
     *   本端抑制只拦自动动作、不停磁力采样，所以这里只可能出现 off / gate / sched / nosensor 四种。
     * @return 空 = 正在采；否则 off（三功能都没开）/ gate（闸门关着，即"车外"）/ sched（休眠）/ nosensor（无传感器）
     */
    static stopCode(): string {
        if (MagSense.started) {
            return '';
        }
        if (MagSense.probeText.indexOf('没有未校准磁场传感器') >= 0) {
            return 'nosensor';
        }
        if (MagSense.suspended) {
            return 'sched';
        }
        const want: boolean = Preferences.magTrigUnlock() || Preferences.magTrigLock() ||
            Preferences.magTempOn();
        if (!want) {
            return 'off';
        }
        return 'gate';
    }
    /** 停采原因人话（给示波器信号格第二行；对齐安卓 `MAG_STOP_CN` 的短标签写法）。 */
    static stopCodeCn(): string {
        const c: string = MagSense.stopCode();
        if (c === 'off') {
            return '未开';
        }
        if (c === 'gate') {
            return '车外';
        }
        if (c === 'sched') {
            return '休眠';
        }
        if (c === 'nosensor') {
            return '无传感器';
        }
        return '--';
    }
    /** 车锁状态人话（日志用）。 */
    static lockedText(): string {
        const v: number = MagSense.readLocked();
        return v === 1 ? '已锁' : (v === 0 ? '未锁' : '未知');
    }
    /**
     * 决定这一下是解锁还是上锁：
     *   · 只开一个 ⇒ 固定那一个（用户意图明确）；
     *   · 两个都开 ⇒ 按**最近一次落盘车况**的 `locked` 分流（1=已锁 ⇒ 解锁；0=未锁 ⇒ 上锁）；
     *     拿不到（-1/解析失败）就**不发动作**，只打日志 —— 猜错方向的代价是"车门被莫名打开"。
     */
    static resolveDir(): string {
        const u: boolean = Preferences.magTrigUnlock();
        const l: boolean = Preferences.magTrigLock();
        if (u && !l) {
            return 'unlock';
        }
        if (l && !u) {
            return 'lock';
        }
        if (!u && !l) {
            return '';
        }
        const locked: number = MagSense.readLocked();
        if (locked === 1) {
            return 'unlock';
        }
        if (locked === 0) {
            return 'lock';
        }
        return '';
    }
    /** 最近一次车况里的门锁态：1=已锁 / 0=未锁 / -1=未知（对齐 `CarStatus.locked` 编码）。 */
    private static readLocked(): number {
        try {
            const raw: string = Preferences.lastStatusRaw();
            if (!raw || raw.length < 2) {
                return -1;
            }
            const obj: Record<string, number> = JSON.parse(raw) as Record<string, number>;
            const v: number = obj['locked'];
            if (typeof v === 'number' && v === 1) {
                return 1;
            }
            if (typeof v === 'number' && v === 0) {
                return 0;
            }
            return -1;
        }
        catch (e) {
            return -1;
        }
    }
    /** 碰磁铁计数与分流（对齐安卓 `countChange`）。 */
    private static countHit(hit: number, now: number, th: number, byJump: boolean): void {
        if (MagSense.lastHitAt !== 0 && (now - MagSense.lastHitAt) < MagSense.JUMP_GAP_MS) {
            Logger.add('磁力测试 ▶ 碰磁铁（' + Math.round(hit) + ' μT）距上次不足 ' +
                MagSense.JUMP_GAP_MS + 'ms，不计入次数');
            return;
        }
        MagSense.lastHitAt = now;
        // ★ 2026-11-16（M7/M8）：对齐安卓 `countChange` 两行 ——
        //   ① 碰磁铁后 15s 内不动吸附判据（`MOUNT_MUTE_AFTER_HIT_MS`），否则一次碰磁铁会被判成"吸附住"；
        //   ② 在波形上打一条事件标注（安卓 `markScopeEvent(1)`），"碰磁铁"与"吸附"分开标。
        MagSense.mountMuteUntil = now + MagSense.MOUNT_MUTE_MS;
        ScopeRecorder.addTrigger(now, 'mag');
        const via: string = byJump ? '跳变' : '缓进';
        // 手势开着时：只有「信标判车内 + 车内外拦截开」才让位给临停，否则手势已接管
        // ★★ 3.06.14（对齐安卓 3.24.37「安全动作优先」）：
        //   配了信标但**判不出**（扫描没就绪 / 刚进页面还没收到信标帧）时，
        //   安卓不再让手势随便锁/解锁 —— 先看「碰磁铁临时下车」开没开：
        //     · 开着 ⇒ 这一下**交给临时下车**，本次不锁也不解锁（安全动作优先）；
        //     · 关着 ⇒ 本次直接不动作（判不出就不动车），日志留痕。
        //   只有「信标判在车外 / 没配信标」才是手势接管。
        if (Preferences.magTrigUnlock() || Preferences.magTrigLock()) {
            const hasBcn: boolean = Preferences.beacons().length > 0;
            const bcnVerdict: string = hasBcn ? MagSense.beaconVerdict() : '';
            const bcnIn: boolean = MagSense.beaconInCar();
            if (hasBcn && bcnVerdict.length === 0) {
                if (Preferences.magTempOn()) {
                    Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT）：信标暂无结论'
                        + '（扫描未就绪）+「碰磁铁临时下车」开着 → 交给临时下车（安全动作优先，3.24.37），本次不做锁/解锁');
                    // 落到下面的临停分支（jumps/阈值逻辑不变）
                }
                else {
                    Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT）：信标暂无结论且'
                        + '「碰磁铁临时下车」关闭 → 本次不动作（判不出就不动车，安全优先）');
                    return;
                }
            }
            else {
                if (!bcnIn) {
                    Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT ≥ 门槛 ' + th +
                        '）→ 由「磁力手势」接管（' + MagSense.beaconWhy() + '），不进入临时下车');
                    return;
                }
                Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT ≥ 门槛 ' + th +
                    '）→ 信标判在车内，手势让开 → 按「临时下车」处理');
            }
        }
        if (!Preferences.magTempOn()) {
            Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT ≥ 门槛 ' + th +
                '），但「碰磁铁开临时下车」已关闭 → 只记录，不进入临时下车');
            return;
        }
        MagSense.jumps += 1;
        Logger.add('磁力测试 ▶ 碰磁铁（' + via + ' ' + Math.round(hit) + ' μT ≥ 门槛 ' + th +
            '，累计 ' + MagSense.jumps + '/' + MagSense.JUMPS_NEED + '）');
        if (MagSense.jumps >= MagSense.JUMPS_NEED) {
            MagSense.jumps = 0;
            TempAway.enter(Preferences.tempAwayMin(), 'mag');
            // ★ 3.06.71（用户：「碰磁铁进入临时下车时加入这个音效，手动打开临时下车时不播放」）：
            //   磁力这一路进入成功后播官方「操作成功」音；界面「立即进入」按钮走 'manual'，不经过这里。
            //   一起受全局提示音开关控制（与解锁/锁车提示音同一口径）。
            if (Preferences.soundEnabled()) {
                Logger.add('临时下车 ▶ 碰磁铁进入 → 播「操作成功」音（snd_succeed.mp3）');
                SoundPlayer.tempEnter();
            }
            else {
                Logger.add('临时下车 ▶ 碰磁铁进入（提示音开关已关 → 不出声）');
            }
        }
    }
    /** 信标判车内（由 `BeaconSense` 提供；未接时恒 false）。 */
    static beaconInCar: () => boolean = (): boolean => false;
    /** ★ 3.06.14：信标综合裁决 'in' / 'out' / ''（判不出）—— 由 BleDaemon 注入。 */
    static beaconVerdict: () => string = (): string => '';
    /** 信标分流的"为什么"（日志用）。 */
    static beaconWhy: () => string = (): string => '没配信标';
}
