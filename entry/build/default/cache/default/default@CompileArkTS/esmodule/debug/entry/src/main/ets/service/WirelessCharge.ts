import batteryInfo from "@ohos:batteryInfo";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * 「人在车内」判定 —— **车内充电（无线 / USB 插线）+ 车机链路**。
 * ═══════════════════════════════════════════════════════════════════════════
 * ★ 2026-11-15（用户：「车内判断定除无线充电外 USB 充电也算在车内」）：
 *   USB 插线一并算「车内充电」。原因是车里最常见的其实是 **USB 口插线**（中控 USB /
 *   行车记录仪取电口），无线充电板只有高配才有；只认无线时，大量用户在车里插着线
 *   仍被判「不在车内」，那条抑制等于没开。
 *   ⚠ 判据②（GATT 链路已建立）**不动** —— 它才是把窗口从「任意充电」收窄到
 *   「紧贴车机 10 米内」的那道约束。AC 插线（墙充 / 12V 车充常报 AC）仍**不算**：
 *   家里、办公室插墙充太普遍，算进去就会天天误判（见下方残余风险）。
 * ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）。
 *
 * ───────────────────────── 要解决的问题 ─────────────────────────
 *   手机放在车上的无线充电板上 = 手机就在车内。此时任何"走近/走远"的自动动作都是误判：
 *     · 车机下电、车门开合、人体遮挡都会让 RSSI 跳 10~20dB，状态机在 FAR↔NEAR 之间
 *       抖出一个"走近" → 人在车里坐着，车反而被解锁；
 *     · 反过来，人躺车里休息、手机在充电板上，车身屏蔽让 RSSI 掉下去 → 判"走远" →
 *       上锁 + 熄火 + 关窗，人就给锁在车里了。
 *   这两件事都已经在真机上发生过（媒体抑制那条 2026-11-09 的现场还原就是同类机制），
 *   区别只是那一条靠"媒体蓝牙连接态"、这一条靠"无线充电"这个**物理位置**证据。
 *
 * ───────────────────────── 判据：两条同时成立 ─────────────────────────
 *   ① 系统电源报「无线充电」**或**「USB 插线」（`pluggedType === WIRELESS | USB`；
 *      AC 插线不算：墙充/12V 车充常报 AC，家里办公室太常见，拿它判车内会天天误判）；
 *   ② `AppState.linkState >= 2`（与车机的 GATT 链路已建立）。
 *      BLE 有效距离约 10 米，链路建着 = 手机就在车边；配合①就是"手机在车里充电"。
 *
 *   为什么必须要求②：无线充电板办公室里也有。只凭①，手机放办公桌无线充上、
 *   车停在楼下 10 米内，就会被判成"人在车内"—— 人走了车却不锁，这是安全隐患。
 *   要求链路建着，把窗口从"任意无线充电"收窄到"紧贴车机"。
 *   ⚠ 残余风险（已知、可接受）：家里/院子的无线充、办公桌上插着 USB 线，只要车停在
 *     10 米内且链路仍建着，仍可能误判成"在车内"（那时车不落锁）。这类用户可以在蓝牙页
 *     把本开关关掉 —— 所以它必须是可关的。
 *
 * ───────────────────────── 时效：进慢、出快 ─────────────────────────
 *   · **进入要稳 3 秒**（`ENTER_DEBOUNCE_MS`）：手机往充电板上一放、位置偏了又挪，
 *     系统会连报几次插拔；不稳住就会在几秒内反复横跳，日志和判定都跟着抖。
 *   · **退出立即生效**：充电板一断（人拿手机下车）马上恢复自动解锁/上锁。
 *     方向性选择：迟一步恢复 = 少锁一次车（漏锁是安全隐患），
 *     迟一步抑制 = 多一次误动作（顶多多锁一次）。所以出口不设去抖。
 *
 * ───────────────────────── 采样成本 ─────────────────────────
 *   `batteryInfo` 的字段是同步读（`BgScanPause` 已在用同一套接口，无需权限），
 *   但它是跨进程查询，**不能每 0.5s 主循环都读**。这里 1.5s 节流：
 *   最坏情况下"放上充电板"到"判定成立"约 4.5s，比 RSSI 抖动周期（10~30s）短得多，
 *   足够挡在任何一次误判动作之前（动作还要经过多轮确认与 8s 结算期）。
 *
 * ───────────────────────── 安全方向 ─────────────────────────
 *   任何读取异常 / 字段缺失 ⇒ 一律 false（**不抑制**）。
 *   抑制 = 阻止自动解锁与上锁；查不到就抑制会让车该锁时不锁。宁可多一次误动作，
 *   也不要凭空把自动锁车关掉。
 */
export class WirelessCharge {
    /** 采样节流：`batteryInfo` 是跨进程同步读，不能每拍查（见文件头「采样成本」）。 */
    private static readonly SAMPLE_MS: number = 1500;
    /**
     * 进入去抖：无线充电态需连续保持这么久才认"在车内"。
     *
     * 3s 是"把手机放上去"这个动作的尺度；再长会让"刚放上去就被误解锁"的窗口变大，
     * 再短则挡不住系统连报的几次插拔抖动。
     */
    static readonly ENTER_DEBOUNCE_MS: number = 3000;
    /**
     * ★ 2026-11-13（用户：「只在解锁方向把'无线充电刚断开'当下车过渡期处理，参考媒体蓝牙
     *   抑制的策略加退出宽限 10s，锁车方向保持立即恢复」）：
     *
     * 「刚拿起手机（充电断开）」的**下车过渡窗** —— 10s 内不自动解锁、不布防拉门上电。
     *
     * 为什么需要这条：车内充电期间车身屏蔽常把 RSSI 压下去，引擎可能已迁到 FAR；
     * 拿起手机的一瞬间屏蔽消失、RSSI 回升，引擎走完确认窗（1.5~2s）判 NEAR 发解锁 ——
     * 而此刻 `inCar()` 已随充电断开立即翻 false（退出无去抖），这道闸拦不住。
     * 与媒体蓝牙 `justUnlinked` 同一机制：用「刚断开」这个独立物理事实把过渡期整段挡住。
     *
     * 取 10s：拿起手机 → 开门 → 下车 → 关门是 5~10 秒的尺度；走远触发锁车要几十秒，
     * 不会撞上。只作用于**解锁方向**：锁车方向保持"退出立即生效"（迟恢复=漏锁隐患，
     * 人真下车走远要马上能锁）。
     */
    static readonly PICKUP_GRACE_MS: number = 10 * 1000;
    /** 最近一次采样到的"车内充电中"（未去抖；无线或 USB）。 */
    private static rawCharging: boolean = false;
    /** 上一次采样时的 `inCar()` 结论 —— 用于捕捉「人在车内 → 充电断开」这条边沿。 */
    private static inCarSnapshot: boolean = false;
    /** 最近一次「车内判定成立 → 充电断开」的时刻；0 = 本次进程内没观测到过。 */
    private static droppedAt: number = 0;
    /** `rawCharging` 变成 true 的时刻（去抖起点；0 = 当前没在车内充电）。 */
    private static rawAt: number = 0;
    /** 上次采样时刻（节流用）。 */
    private static lastSampleAt: number = 0;
    /** 上次看到的电源类型原始值（只在变化时打日志，避免刷屏）。 */
    private static lastPlugged: number = -1;
    /** 上次输出的状态键（幂等日志用）。 */
    private static lastStateKey: string = '';
    /**
     * 当前电源类型的原始值（`batteryInfo.BatteryPluggedType`：0 无 / 1 AC / 2 USB / 3 无线）。
     *
     * 为什么要单独暴露：真机上"无线充到底报哪个值"只能实测。界面读数里带上它，
     * 用户把手机放上充电板时看一眼就知道判据读到了什么 —— 不用等日志。
     */
    static pluggedType(): number {
        try {
            return batteryInfo.pluggedType;
        }
        catch (e) {
            return -1;
        }
    }
    /** 此刻是否插着**车内**充电口（无线 / USB 插线；未去抖，不含链路判断）。 */
    static carChargeNow(): boolean {
        const p: number = WirelessCharge.pluggedType();
        return p === batteryInfo.BatteryPluggedType.WIRELESS
            || p === batteryInfo.BatteryPluggedType.USB;
    }
    /**
     * 周期采样一次（由 `BleDaemon.loopOnce` 调，内部节流）。
     *
     * 为什么必须周期采样而不是判定时现读：进入去抖需要"状态是从什么时候开始的"，
     * 只在动作触发那一刻读，永远拿不到起点，3s 去抖就没法实现。
     */
    static sample(): void {
        const now: number = Date.now();
        if (WirelessCharge.lastSampleAt > 0 && now - WirelessCharge.lastSampleAt < WirelessCharge.SAMPLE_MS) {
            return;
        }
        WirelessCharge.lastSampleAt = now;
        const p: number = WirelessCharge.pluggedType();
        // ★ 2026-11-15：无线 **或** USB 插线都算「车内充电」（AC 仍不算，见文件头）。
        const w: boolean = WirelessCharge.carChargeNow();
        if (w && !WirelessCharge.rawCharging) {
            // 车内充电的"起点"：从这一刻起算 3s 去抖
            WirelessCharge.rawAt = now;
        }
        if (!w) {
            WirelessCharge.rawAt = 0;
        }
        if (p !== WirelessCharge.lastPlugged) {
            Logger.add('[车内判定] 电源类型 → ' + WirelessCharge.pluggedLabel(p));
            WirelessCharge.lastPlugged = p;
        }
        WirelessCharge.rawCharging = w;
        // ★ 2026-11-13：捕捉「人在车内 → 充电断开」边沿（对齐 MediaBtProbe.refreshLink 的做法）。
        //   为什么必须有这一步：`inCar()` 是判定时现读的，充电一断它立刻翻 false ——
        //   没有"断开前那一刻人在车内"的记录，10s 过渡窗就无从计时。
        //   快照只在采样里更新（1.5s 一拍）：断开最迟 1.5s 后被发现，
        //   保护窗实际落在 10~11.5s（只会多护，不会漏护）。
        if (!w && WirelessCharge.inCarSnapshot) {
            WirelessCharge.droppedAt = now;
            Logger.add('[车内判定] 车内充电断开（断开前判定人在车内）→ 视为「人正在下车」：' +
                (WirelessCharge.PICKUP_GRACE_MS / 1000) + 's 内不自动解锁、不布防拉门上电' +
                '（锁车方向不受影响，保持立即恢复）');
        }
        WirelessCharge.inCarSnapshot = WirelessCharge.inCar();
        WirelessCharge.syncState();
    }
    /**
     * **判据本体**：此刻是否判定"人在车内"（⇒ 不自动解锁、不自动上锁）。
     *
     * 三个条件全部成立才 true：
     *   ① 开关开（默认开，可在蓝牙页关掉）；
     *   ② **车内充电**（无线 或 USB 插线）已稳定 ≥3s；
     *   ③ 与车机的 GATT 链路已建立（`AppState.linkState === 2`）。
     *
     * ⚠ 只读内存（上一次采样的结果 + 当前时间），**不查系统** —— 它会被
     *   `autoAction` 的每个方向各调一次，且可能在同一次判定里被调多次。
     */
    /**
     * **证据本体**：此刻是否符合"手机在车内充电"（不看方向开关）。
     *
     * 三个条件：
     *   ① 车内充电（无线 或 USB 插线）已稳定 ≥3s；
     *   ② 与车机的 GATT 链路已建立（`AppState.linkState >= 2`）；
     *   ③ —— 方向开关由调用方（`inCar()` / `inCarLock()`）叠加。
     *
     * ⚠ 只读内存（上一次采样的结果 + 当前时间），**不查系统**。
     */
    static evidence(): boolean {
        if (!WirelessCharge.rawCharging || WirelessCharge.rawAt === 0) {
            return false;
        }
        if (Date.now() - WirelessCharge.rawAt < WirelessCharge.ENTER_DEBOUNCE_MS) {
            return false;
        }
        // ★ 只认 GATT 链路（=2）。只收到广播（=1）说明车在附近但没建链，
        //   手机未必在车里；宁可漏抑制，也不要凭一次广播就把自动动作关掉。
        return AppState.linkState >= 2;
    }
    /**
     * 解锁方向：是否"人在车内 ⇒ 不自动解锁"。
     * ★ 2026-11-15 起开关统一为「车内抑制 · 充电抑制」（`incar_suppress_charge`）。
     */
    static inCar(): boolean {
        return Preferences.inCarSuppressChargeEnabled() && WirelessCharge.evidence();
    }
    /**
     * 上锁（离开）方向：是否"人在车内 ⇒ 本次离开不执行任何自动动作"。
     * ★ 2026-11-15 起与解锁方向共用同一个开关（按证据分，不再按方向分）。
     */
    static inCarLock(): boolean {
        return Preferences.inCarSuppressChargeEnabled() && WirelessCharge.evidence();
    }
    /** 判定成立时的一句话原因（证据不成立返回空串），直接进操作台账。 */
    static inCarWhy(): string {
        if (!WirelessCharge.evidence()) {
            return '';
        }
        return '车内抑制：' + WirelessCharge.pluggedLabel(WirelessCharge.pluggedType()) +
            '充电中且车机链路已建立（判定人在车内）';
    }
    /** 距最近一次「车内判定成立 → 充电断开」多少毫秒（-1 = 没观测到过）。 */
    static pickupAgoMs(): number {
        return WirelessCharge.droppedAt > 0 ? Date.now() - WirelessCharge.droppedAt : -1;
    }
    /**
     * 是否处在「刚拿起手机」的下车过渡窗内（10s，只用于**解锁方向**）。
     * 调用点：自动解锁前（`BleDaemon.autoAction`）、布防前与触发前（`DoorStartWatcher`）。
     * 锁车方向**不调这个** —— 那边保持退出立即生效。
     */
    static justPickedUp(): boolean {
        const ago: number = WirelessCharge.pickupAgoMs();
        return ago >= 0 && ago <= WirelessCharge.PICKUP_GRACE_MS;
    }
    /** 「刚拿起手机」的一句话原因（不在窗内返回空串），直接进操作台账。 */
    static pickedUpWhy(): string {
        const ago: number = WirelessCharge.pickupAgoMs();
        if (ago < 0 || ago > WirelessCharge.PICKUP_GRACE_MS) {
            return '';
        }
        return '车内充电 ' + Math.max(1, Math.round(ago / 1000)) + 's 前刚断开（人正在下车）';
    }
    /** 判定不成立但**接近**成立时的一句话（用于日志排查，不进台账）。 */
    static blockedWhy(): string {
        if (!Preferences.inCarSuppressChargeEnabled()) {
            return '充电抑制开关未开';
        }
        if (!WirelessCharge.rawCharging) {
            return '未在车内充电（' + WirelessCharge.pluggedLabel(WirelessCharge.lastPlugged) + '）';
        }
        const held: number = Date.now() - WirelessCharge.rawAt;
        if (held < WirelessCharge.ENTER_DEBOUNCE_MS) {
            return '车内充电刚 ' + Math.max(1, Math.round(held / 1000)) + 's，未过 ' +
                (WirelessCharge.ENTER_DEBOUNCE_MS / 1000) + 's 去抖';
        }
        return '车内充电中，但车机链路未建立（linkState=' + AppState.linkState + '）';
    }
    /**
     * 界面读数（一行，贴在「车内抑制」块的子行）。
     *
     * 电源类型只在"未在车内充电"时显示 —— 那时用户最需要知道系统到底报了什么
     * （插线 = AC/USB，还是压根没充），这是排查"为什么没生效"的第一手信息。
     */
    static statusText(): string {
        if (!Preferences.inCarSuppressChargeEnabled()) {
            return '充电抑制未开';
        }
        if (!WirelessCharge.rawCharging) {
            return '未在车内充电（插头=' + WirelessCharge.pluggedLabel(WirelessCharge.pluggedType()) + '）';
        }
        const lb: string = WirelessCharge.pluggedLabel(WirelessCharge.pluggedType());
        if (Date.now() - WirelessCharge.rawAt < WirelessCharge.ENTER_DEBOUNCE_MS) {
            return lb + '充电中 · 稳定中…';
        }
        if (AppState.linkState >= 2) {
            return lb + '充电中 · 判定在车内';
        }
        return lb + '充电中 · 车机未连（不判定）';
    }
    /**
     * 状态记账 + 去重日志（开关变化 / 电源变化 / 采样时调，幂等）。
     *
     * 只在"结论"变化时打一条 —— 采样是 1.5s 一次，每次都打会把日志刷满。
     * 结论键含开关态：用户关掉开关时能立刻看到一条 ⏸，而不是静默失效。
     */
    static syncState(): void {
        const on: boolean = Preferences.inCarSuppressChargeEnabled();
        const inCar: boolean = WirelessCharge.evidence();
        let key: string = '';
        let msg: string = '';
        if (!on) {
            key = 'off';
            msg = '充电抑制 ⏸ 未生效：开关未开';
        }
        else if (inCar) {
            key = 'on';
            msg = '充电抑制 ▶ 生效中：' + WirelessCharge.inCarWhy() +
                ' → 不自动解锁、不自动上锁（手动不受影响）';
        }
        else if (WirelessCharge.rawCharging) {
            // 车内充电中却判不成立 —— 这是最需要解释的一档，把卡在哪一步写清楚
            key = 'hold|' + WirelessCharge.rawAt + '|' + AppState.linkState;
            msg = '充电抑制 ⏸ 证据未成立：' + WirelessCharge.blockedWhy();
        }
        else {
            key = 'idle';
            msg = '充电抑制 ⏸ 证据未成立：' + WirelessCharge.blockedWhy();
        }
        if (key === WirelessCharge.lastStateKey) {
            return;
        }
        WirelessCharge.lastStateKey = key;
        Logger.add(msg);
    }
    /** 开关变化时调：清掉去重闸，让新状态立刻能报一次。 */
    static resetLogGate(): void {
        WirelessCharge.lastStateKey = '';
    }
    /** 电源类型的可读名字（日志/界面用）。 */
    private static pluggedLabel(p: number): string {
        if (p === batteryInfo.BatteryPluggedType.WIRELESS) {
            return '无线';
        }
        if (p === batteryInfo.BatteryPluggedType.AC) {
            return 'AC 插线';
        }
        if (p === batteryInfo.BatteryPluggedType.USB) {
            return 'USB 插线';
        }
        if (p === batteryInfo.BatteryPluggedType.NONE) {
            return '未充电';
        }
        return '未知(' + p + ')';
    }
}
