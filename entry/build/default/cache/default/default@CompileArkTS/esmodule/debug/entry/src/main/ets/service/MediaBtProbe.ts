import a2dp from "@ohos:bluetooth.a2dp";
import connection from "@ohos:bluetooth.connection";
import hfp from "@ohos:bluetooth.hfp";
import type { BusinessError } from "@ohos:base";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 车机**媒体蓝牙**抑制 —— 「媒体蓝牙还连着 ⇒ 不执行自动解锁」。
 * ═══════════════════════════════════════════════════════════════════════════
 * ★ 2026-11-07 晚恢复（用户：「恢复移植常连模式、媒体蓝牙抑制」）。
 *   本文件**忠实移植安卓 `MediaBtProbe.kt`**（3.16.12 定案 → 3.21.50 现状），
 *   判据仍是最初那句用户原话：
 *     「如果媒体蓝牙已连接，就不执行自动解锁，这样不就好了吗？」
 *
 * ───────────────────────── 判据（只有一个布尔量）─────────────────────────
 *   开关开  +  已绑定车机媒体蓝牙(经典 EDR 地址)  +  A2DP/HFP **正连着**
 *     ⇒ inCar() = true ⇒ 走近不解锁。
 *   **不看信号强度、不新增任何扫描**。安卓在 3.16.7~3.16.11 折腾过三轮 RSSI
 *   （经典 MAC 对不上 BLE 广播 → 主扫描兜底没门卫导致假值 → 经典 GATT 读 RSSI
 *   但 BYD DiLink 不提供 GATT over BR/EDR），最后结论就是「连接态这一个布尔量足够」。
 *   鸿蒙这边直接采用定案形态，不走那三段弯路。
 *
 * ★ 2026-11-12（用户：「媒体蓝牙抑制中加一条开关，连着车机媒体就不上锁，
 *   仅抑制自动上锁」）：**同一个判据，第二个方向**。
 *   `noAutoLock()` = 开关开(`media_bt_lock_suppress`) + 已绑定 + 正连着
 *     ⇒ 离开方向**跳过上锁这一步**（整条离开链里的熄火/关窗照常，手动上锁不受影响）。
 *   两条开关**互不依赖**：只开不解锁 / 只开不上锁 / 都开，都能单独成立。
 *
 * ───────────────────── 鸿蒙与安卓的三处差异（必须记住）─────────────────────
 *   ① **没有 profile 广播**：安卓注册 ACTION_CONNECTION_STATE_CHANGED 维护连接态缓存，
 *      鸿蒙三方可订阅 `connection.on('bluetoothDeviceFind')` 但拿不到 A2DP 连接事件
 *      （`baseProfile.on('connectionStateChange')` 需要设备维度订阅，且 API 26 起
 *      对端地址被虚拟化，订阅到的事件里给的是虚拟地址）。
 *      ⇒ 这里用 **TTL 缓存 + 需要时同步查**（LINK_TTL_MS=60s），不注册广播。
 *      代价：媒体蓝牙断开后最多 60s 才反映到判据里 —— 而抑制方向是「拦解锁」，
 *      多拦 60s 的后果 = 走到车边 60s 内可能不解锁（可再走近一次触发），
 *      比"漏拦"（不该解锁时解锁）安全，故接受。
 *   ② **对端地址虚拟化**（targetSdk 26 起）：`getConnectedDevices()` /
 *      `getPairedDevices()` 返回的地址，在应用**没有** `GET_BLUETOOTH_PEERS_MAC`
 *      权限时是**虚拟地址**（该权限是 system_basic / SYSTEM 级，三方应用拿不到）。
 *      ⇒ 绑定值必须与查询值来自**同一套地址空间**，所以绑定只能走
 *      `pairedDevices()`（把系统给的那个串原样存下来），不能要求用户手输真实 MAC。
 *      只要"存的"和"比的"都是系统给的串，虚拟化就不影响判据（同一设备稳定映射）。
 *   ③ **只看已配对的媒体设备**：安卓还能顺带判「临时下车时车机是否仍通电」，
 *      鸿蒙同样靠 `mediaLinked()` 提供（不看抑制开关），语义与安卓 3.21.16 一致。
 *
 * ───────────────────────── 安全方向（不许反向）─────────────────────────
 *   任何查询失败 / 权限缺失 / 蓝牙关闭 ⇒ 一律回落 false（**不抑制**）。
 *   因为抑制 = 阻止解锁；查不到就抑制，会让人站在车边解不开门（罚站）。
 *   宁可偶尔多解锁一次（可再锁），也不要该能解锁时解不开。
 *
 * ─────────────── ★ 2026-11-09 夜：断开边沿 = 「人正在下车」───────────────
 *   用户原话：「现在媒体蓝牙断开的一瞬间执行一次自动解锁，修改为媒体蓝牙一断开，
 *   说明人正在下车。现在断开后 10 秒内不再自动解锁、也不再布防『拉门上电』，
 *   避免下车拉车门被当成上车，把已经熄火的车又点着。」
 *
 *   现场机制（为什么断开瞬间反而会解锁）：
 *     ① 抑制看的是「现在还连着」——断开那一刻 `inCar()` 就翻成 false，抑制作用消失；
 *     ② 同一瞬间，车机下电还会让 BLE 链路掉一次，随后重连/信号回落被判成一次
 *        FAR→NEAR 的「走近」；
 *     ③ 于是「人下车」被读成「人来了」，发一帧解锁，解锁成功又**布防拉门上电**，
 *        人关门那一下就被当成上车，把已经熄火的车重新点着。
 *
 *   判据：媒体蓝牙 **由连着变成不连**（`refreshLink` 里记边沿）⇒ 视为「人正在下车」，
 *   之后 `UNLINK_GRACE_MS`(10s) 内：不自动解锁、不布防、不触发拉门上电。
 *   · 只认三态里的 `0`（确认没连），**不认 `-1`（查不到）** —— 见 `a2dpState()`；
 *   · 10s 是「下车动作」的尺度：熄火、推门、下车、关门都在这个量级；
 *     走远触发锁车要几十秒，不会撞上；
 *   · 边沿靠 `sampleLink()` 周期采样捕捉（主循环节流 5s 一次），
 *     最坏情况比真实断开晚 5s 发现 ⇒ 实际保护窗 10~15s（多护几秒，方向安全）。
 */
export class MediaBtProbe {
    // ───────────────────────── 配置读写（薄封装，便于替换实现）─────────────────────────
    /** 绑定的车机媒体蓝牙地址（系统给的串，已规范化为大写带冒号）；空 = 未绑定。 */
    static carMac(): string { return Preferences.mediaBtMac(); }
    /** 绑定的车机媒体蓝牙名称（仅展示）。 */
    static boundName(): string { return Preferences.mediaBtName(); }
    /**
     * 抑制解锁的开关（★ 2026-11-15 起 = 合并后的「车内抑制 · 抑制解锁」）。
     *
     * 合并说明：媒体蓝牙连接态与「车内充电中」不再是两个独立设置项，而是同一个
     * 「车内抑制」下的两条证据。本类只负责**媒体蓝牙**这条证据，开关由
     * `Preferences.inCarSuppressMediaEnabled()` 统一提供（旧键 media_bt_suppress 已迁移）。
     */
    static enabled(): boolean { return Preferences.inCarSuppressMediaEnabled(); }
    /**
     * 抑制上锁的开关（★ 2026-11-15 起 = 合并后的「车内抑制 · 抑制上锁」）。
     *
     * 为什么不复用 `enabled()`：两个方向仍要能分开开 —— 有人只嫌"在车里坐着被解锁"，
     * 有人只嫌"走开一点就被上锁"，合成一个开关就没法只挑一半。
     * 两条都只看同一个连接态判据，不新增任何查询。
     */
    static lockSuppressEnabled(): boolean { return Preferences.inCarSuppressMediaEnabled(); }
    /** 是否具备生效条件：开关开 **且**已绑定（没绑就无从判断"连着的是不是这台车机"）。 */
    static shouldRun(): boolean { return MediaBtProbe.enabled() && MediaBtProbe.carMac().length > 0; }
    // ───────────────────────── profile 实例（缓存，出错即重建）─────────────────────────
    private static a2dpProfile: a2dp.A2dpSourceProfile | null = null;
    private static hfpProfile: hfp.HandsFreeAudioGatewayProfile | null = null;
    /** 建过实例了吗（区分"还没建"与"建了但失败"）。 */
    private static profilesReady: boolean = false;
    /**
     * 取（必要时创建）A2DP / HFP 两个 profile 代理。
     *
     * ⚠ 缓存的理由：`createA2dpSrcProfile()` 每次都会新建 binder 代理，而本类会被
     *   判定循环按秒级调用 —— 每拍新建代理是纯浪费（安卓那边同类问题用 profileProxy 解决）。
     * ⚠ 清缓存的理由：蓝牙关了再开、或 profile 服务重启后旧代理会一直抛 2900001，
     *   不清就永久失效。所以**任何异常都置 profilesReady=false**，下一拍自动重建。
     */
    private static ensureProfiles(): void {
        if (MediaBtProbe.profilesReady)
            return;
        MediaBtProbe.profilesReady = true;
        try {
            MediaBtProbe.a2dpProfile = a2dp.createA2dpSrcProfile();
        }
        catch (e) {
            MediaBtProbe.a2dpProfile = null;
            MediaBtProbe.logOnce('a2dp', 'A2DP profile 不可用：' + MediaBtProbe.errText(e));
        }
        try {
            MediaBtProbe.hfpProfile = hfp.createHfpAgProfile();
        }
        catch (e) {
            MediaBtProbe.hfpProfile = null;
            MediaBtProbe.logOnce('hfp', 'HFP profile 不可用：' + MediaBtProbe.errText(e));
        }
    }
    // ───────────────────────── 连接态查询 ─────────────────────────
    /**
     * 手机蓝牙当前是否连着**绑定的那台车机**的媒体（A2DP / HFP）。
     *
     * ★ 只认独立绑定的 media_bt_mac，**绝不回落到钥匙 MAC**：
     *   钥匙是 BLE 设备（GATT），不参与 A2DP/HFP；拿它去比永远 false，会让这个功能
     *   静默失效且不报错 —— 安卓 3.16.7 就栽在混用两套地址上。
     */
    static a2dpConnected(): boolean {
        return MediaBtProbe.a2dpState() === 1;
    }
    /**
     * 媒体连接态**三态**读数：`1` = 连着绑定的车机；`0` = **确认没连**；`-1` = 查不到。
     *
     * 为什么必须分三态：对外布尔口径是「查不到 ⇒ 不抑制」（文件头安全方向），但
     * **「断开边沿」不能把"查不到"当成"断开"** —— 蓝牙关掉、profile 服务重启、
     * 权限抖动都会让查询失败一次；若当成断开，就会凭空判定「人正在下车」，
     * 白白拦掉 10 秒的自动解锁与布防。所以边沿检测只认 `0`。
     */
    private static a2dpState(): number {
        const mac: string = MediaBtProbe.carMac();
        if (mac.length === 0)
            return -1;
        MediaBtProbe.ensureProfiles();
        const want: string = MediaBtProbe.norm(mac);
        let anyOk: boolean = false;
        let hit: boolean = false;
        // A2DP 与 HFP 分开 try：单个 profile 查询失败不影响另一个
        // （车机可能只连了 HFP 通话、没连 A2DP 媒体，反之亦然）。
        const p1: a2dp.A2dpSourceProfile | null = MediaBtProbe.a2dpProfile;
        if (p1 !== null) {
            try {
                const list: Array<string> = p1.getConnectedDevices();
                anyOk = true;
                for (let i = 0; i < list.length; i++) {
                    if (MediaBtProbe.norm(list[i]) === want) {
                        hit = true;
                        break;
                    }
                }
            }
            catch (e) {
                MediaBtProbe.a2dpProfile = null;
                MediaBtProbe.profilesReady = false;
                MediaBtProbe.logOnce('a2dpQ', '查 A2DP 连接设备失败：' + MediaBtProbe.errText(e));
            }
        }
        if (hit)
            return 1;
        const p2: hfp.HandsFreeAudioGatewayProfile | null = MediaBtProbe.hfpProfile;
        if (p2 !== null) {
            try {
                const list2: Array<string> = p2.getConnectedDevices();
                anyOk = true;
                for (let i = 0; i < list2.length; i++) {
                    if (MediaBtProbe.norm(list2[i]) === want) {
                        hit = true;
                        break;
                    }
                }
            }
            catch (e) {
                MediaBtProbe.hfpProfile = null;
                MediaBtProbe.profilesReady = false;
                MediaBtProbe.logOnce('hfpQ', '查 HFP 连接设备失败：' + MediaBtProbe.errText(e));
            }
        }
        if (hit)
            return 1;
        // 两个 profile 都查不动 ⇒ 不具备判定能力 ⇒ -1（既不抑制，也不算断开）
        return anyOk ? 0 : -1;
    }
    /**
     * 当前**已连着**的媒体设备地址清单（A2DP ∪ HFP），供界面读数与排查用。
     * 查不到时返回空数组（不抛）。
     */
    static connectedDevices(): Array<string> {
        MediaBtProbe.ensureProfiles();
        const out: Array<string> = [];
        const p1: a2dp.A2dpSourceProfile | null = MediaBtProbe.a2dpProfile;
        if (p1 !== null) {
            try {
                const l: Array<string> = p1.getConnectedDevices();
                for (let i = 0; i < l.length; i++) {
                    const s: string = MediaBtProbe.norm(l[i]);
                    if (out.indexOf(s) < 0)
                        out.push(s);
                }
            }
            catch (e) {
                MediaBtProbe.a2dpProfile = null;
                MediaBtProbe.profilesReady = false;
            }
        }
        const p2: hfp.HandsFreeAudioGatewayProfile | null = MediaBtProbe.hfpProfile;
        if (p2 !== null) {
            try {
                const l: Array<string> = p2.getConnectedDevices();
                for (let i = 0; i < l.length; i++) {
                    const s: string = MediaBtProbe.norm(l[i]);
                    if (out.indexOf(s) < 0)
                        out.push(s);
                }
            }
            catch (e) {
                MediaBtProbe.hfpProfile = null;
                MediaBtProbe.profilesReady = false;
            }
        }
        return out;
    }
    /**
     * 是否有**任意**媒体设备连着（不区分是不是车机）。
     * 只用于界面提示「当前有耳机/车机占用媒体通道」，**不参与抑制判定**。
     */
    static anyMediaConnected(): boolean {
        return MediaBtProbe.connectedDevices().length > 0;
    }
    // ───────────────────────── 连接态缓存（TTL）─────────────────────────
    private static linkCache: boolean = false;
    private static linkKnown: boolean = false;
    private static linkAt: number = 0;
    /**
     * 缓存最长存活时间。
     *
     * ⚠ 必须有这个 TTL：`getConnectedDevices()` 是跨进程同步 binder，判定循环按秒调用，
     *   拿它当每拍判据等于"判据自己先耗上电"（停采/省电的初衷反被吃掉）。
     *   60s 的取值权衡见文件头差异①：多拦 60s 可接受，锁死不可接受。
     */
    private static readonly LINK_TTL_MS = 60 * 1000;
    /**
     * 「媒体蓝牙刚断开」的保护窗 —— 这 10 秒里认定人正在下车。
     *
     * 取 10s：熄火 → 推门 → 下车 → 关门大约是 5~10 秒；走远触发自动锁车要几十秒，
     * 不会撞上。窗口过长会把「下车后又马上上车」也拦掉，所以要短。
     */
    static readonly UNLINK_GRACE_MS: number = 10 * 1000;
    /**
     * 边沿采样的最小间隔。
     *
     * 主循环 0.5s 一轮，但 `getConnectedDevices()` 是跨进程同步 binder，
     * 每轮都查等于拿判据自己耗电。5s 一次 ⇒ 最迟在断开后 5s 发现边沿，
     * 保护窗实际落在 10~15s 之间（只会多护，不会漏护）。
     */
    private static readonly SAMPLE_MS = 5 * 1000;
    /** 上一次边沿采样的时刻（节流用）。 */
    private static sampleAt: number = 0;
    /** 最近一次「由连着变为不连」的时刻；0 = 本次进程内还没观测到过。 */
    private static unlinkAt: number = 0;
    /** 带缓存的连接态 —— 不查 binder；缓存未初始化或过期时同步查一次。 */
    static mediaLinkedCached(): boolean {
        if (MediaBtProbe.carMac().length === 0)
            return false;
        const now: number = Date.now();
        if (!MediaBtProbe.linkKnown || now - MediaBtProbe.linkAt > MediaBtProbe.LINK_TTL_MS) {
            MediaBtProbe.refreshLink();
        }
        return MediaBtProbe.linkCache;
    }
    /**
     * 用一次同步查询刷新缓存（绑定变更 / 开关变更 / 判定前主动刷新 / 周期采样时调）。
     *
     * ★ 2026-11-09 夜：顺带记「连着 → 不连」的边沿（见文件头「断开边沿」段）。
     *   只认三态里的 `0`：`-1`（查不到）会让 `linkKnown` 退回 false，下一次成功读到
     *   `0` 也不会被当成断开 —— 蓝牙关掉、profile 重启不该伪造出「人正在下车」。
     */
    static refreshLink(): void {
        const st: number = MediaBtProbe.a2dpState();
        const prevKnown: boolean = MediaBtProbe.linkKnown;
        const prevLinked: boolean = MediaBtProbe.linkCache;
        const now: number = Date.now();
        MediaBtProbe.linkCache = st === 1;
        MediaBtProbe.linkKnown = st >= 0;
        MediaBtProbe.linkAt = now;
        if (st === 0 && prevKnown && prevLinked) {
            MediaBtProbe.unlinkAt = now;
            Logger.add('[媒体蓝牙] 连接已断开 → 视为「人正在下车」：' +
                (MediaBtProbe.UNLINK_GRACE_MS / 1000) + 's 内不自动解锁、不布防/不触发拉门上电' +
                '（避免下车拉门被当成上车）');
        }
    }
    /**
     * 周期采样一次连接态，专门用来捕捉「断开边沿」（由 `BleDaemon.loopOnce` 调）。
     *
     * 为什么必须有采样：`inCar()` 是事件驱动的（只在判定/解锁时查），两次触发之间
     * 可能隔很久；没有周期采样，等下次查询时早就断了，**断开时刻无从得知**，
     * 10 秒保护窗也就无从计时。
     */
    static sampleLink(): void {
        if (MediaBtProbe.carMac().length === 0)
            return;
        const now: number = Date.now();
        if (MediaBtProbe.sampleAt > 0 && now - MediaBtProbe.sampleAt < MediaBtProbe.SAMPLE_MS)
            return;
        MediaBtProbe.sampleAt = now;
        MediaBtProbe.refreshLink();
    }
    /** 距最近一次「媒体蓝牙由连着变为不连」多少毫秒（-1 = 没观测到过）。 */
    static unlinkAgoMs(): number {
        return MediaBtProbe.unlinkAt > 0 ? Date.now() - MediaBtProbe.unlinkAt : -1;
    }
    /**
     * 是否处在「媒体蓝牙刚断开」的下车过渡窗内（10s）。
     * 调用点：自动解锁前（`BleDaemon.autoAction`）、布防前与触发前（`DoorStartWatcher`）。
     */
    static justUnlinked(): boolean {
        const ago: number = MediaBtProbe.unlinkAgoMs();
        return ago >= 0 && ago <= MediaBtProbe.UNLINK_GRACE_MS;
    }
    /** 「刚断开」的一句话原因（不在窗内返回空串），直接进操作台账。 */
    static unlinkWhy(): string {
        const ago: number = MediaBtProbe.unlinkAgoMs();
        if (ago < 0 || ago > MediaBtProbe.UNLINK_GRACE_MS)
            return '';
        return '媒体蓝牙 ' + Math.max(1, Math.round(ago / 1000)) + 's 前刚断开（人正在下车）';
    }
    // ───────────────────────── 判定（业务调用点只看这两个）─────────────────────────
    /**
     * **抑制判定**：此刻是否抑制「自动解锁」。
     *   开关开 + 已绑车机媒体蓝牙 + A2DP/HFP 正连着 ⇒ true。
     *   未开开关 / 未绑定 ⇒ 恒 false ⇒ 对存量用户零影响。
     */
    static inCar(): boolean {
        if (!MediaBtProbe.shouldRun())
            return false;
        // 走缓存：autoAction 可能被同一秒内的多次判定触发，没必要每次都 binder
        return MediaBtProbe.mediaLinkedCached();
    }
    /** 抑制原因一句话（不抑制时返回空串），直接进操作台账。 */
    static inCarWhy(): string {
        if (!MediaBtProbe.enabled())
            return '';
        if (MediaBtProbe.carMac().length === 0)
            return '';
        if (!MediaBtProbe.mediaLinkedCached())
            return '';
        return '车内抑制：媒体蓝牙已连接（' + MediaBtProbe.mask(MediaBtProbe.carMac()) + '）';
    }
    /**
     * ★ 2026-11-12：**上锁方向**的抑制判定 —— 此刻是否不执行「离开自动上锁」。
     *   开关开（`media_bt_lock_suppress`）+ 已绑车机媒体蓝牙 + A2DP/HFP 正连着 ⇒ true。
     *
     * 只看这一个布尔量，与解锁方向共用同一份连接态缓存（`mediaLinkedCached`），
     * 所以两条开关无论开哪条，都不会多一次 binder 查询。
     */
    static noAutoLock(): boolean {
        if (!MediaBtProbe.lockSuppressEnabled())
            return false;
        if (MediaBtProbe.carMac().length === 0)
            return false;
        return MediaBtProbe.mediaLinkedCached();
    }
    /** 上锁抑制的原因一句话（不抑制时返回空串），直接进操作台账。 */
    static noAutoLockWhy(): string {
        if (!MediaBtProbe.lockSuppressEnabled())
            return '';
        if (MediaBtProbe.carMac().length === 0)
            return '';
        if (!MediaBtProbe.mediaLinkedCached())
            return '';
        return '车内抑制：媒体蓝牙已连接（' + MediaBtProbe.mask(MediaBtProbe.carMac()) + '）';
    }
    /**
     * 媒体蓝牙是否连着 —— **不看抑制开关**（对齐安卓 `mediaLinked()` 3.21.16）。
     *
     * 用途：判「车辆是否还通着电」的零网络证据（车机下电后 A2DP/HFP 必断）。
     * 硬条件仍是"绑定过媒体 MAC"：没绑就无从知道连着的是不是这台车，返回 false
     * 让调用方退回原来的车况判据。
     */
    static mediaLinked(): boolean {
        if (MediaBtProbe.carMac().length === 0)
            return false;
        return MediaBtProbe.a2dpConnected();
    }
    // ───────────────────────── 绑定 / 解绑 ─────────────────────────
    /** 已配对的经典蓝牙设备（供界面"从这里选车机"）。 */
    static pairedDevices(): Array<PairedBtDev> {
        const out: Array<PairedBtDev> = [];
        try {
            const list: Array<string> = connection.getPairedDevices();
            const bound: string = MediaBtProbe.carMac();
            const conn: Array<string> = MediaBtProbe.connectedDevices();
            for (let i = 0; i < list.length; i++) {
                const mac: string = MediaBtProbe.norm(list[i]);
                if (mac.length === 0)
                    continue;
                let nm: string = '';
                try {
                    nm = connection.getRemoteDeviceName(list[i], true);
                }
                catch (e) {
                    nm = '';
                }
                const d: PairedBtDev = new PairedBtDev();
                d.mac = mac;
                d.name = nm.length > 0 ? nm : '(未命名)';
                d.bound = mac === bound;
                d.connected = conn.indexOf(mac) >= 0;
                out.push(d);
            }
        }
        catch (e) {
            MediaBtProbe.logOnce('paired', '取已配对设备失败：' + MediaBtProbe.errText(e));
        }
        return out;
    }
    /** 绑定 / 解绑（mac 传空 = 解绑）；写完立刻刷新连接态缓存。 */
    static bind(mac: string, name: string): Promise<void> {
        const m: string = mac.trim().length === 0 ? '' : MediaBtProbe.norm(mac);
        return Preferences.setMediaBt(m, name).then((): void => {
            MediaBtProbe.linkKnown = false;
            // 换绑定 = 换了一台设备，上一台的「断开边沿」不再成立
            MediaBtProbe.unlinkAt = 0;
            MediaBtProbe.sampleAt = 0;
            MediaBtProbe.refreshLink();
            MediaBtProbe.syncState();
        });
    }
    // ───────────────────────── 日志 / 状态文案 ─────────────────────────
    private static lastSyncWhy: string = '';
    /**
     * 状态记账 + 去重日志（开关变化 / 绑定变化 / 启动时调一次，幂等）。
     * 对齐安卓 `syncState()`：生效打一条 ▶，未生效打一条 ⏸ 并写清原因。
     *
     * ★ 2026-11-12：两条开关分别记账 —— 只开"不上锁"时不能再报"开关未开"。
     */
    static syncState(): void {
        const unlockOn: boolean = MediaBtProbe.enabled();
        const lockOn: boolean = MediaBtProbe.lockSuppressEnabled();
        if (!unlockOn && !lockOn) {
            // ★ 2026-11-15：合并后媒体只有**一个**开关（`incar_suppress_media`），
            //   旧文案「抑制解锁 / 抑制上锁 都未开」会让日志像还留着两个键，改口径。
            MediaBtProbe.whyLog('off', '车内抑制 ⏸ 未生效：媒体抑制开关未开');
            return;
        }
        // ★ 2026-11-15：绑定缺失这一档恢复（媒体抑制按绑定车机判）。
        if (MediaBtProbe.carMac().length === 0) {
            MediaBtProbe.whyLog('nobind', '车内抑制 ⏸ 未命中：未绑定车机媒体蓝牙（经典地址），' +
                '媒体蓝牙这条证据不可用');
            return;
        }
        const linked: boolean = MediaBtProbe.mediaLinkedCached();
        MediaBtProbe.whyLog('on|' + unlockOn + '|' + lockOn + '|' + linked, '车内抑制 ' + (linked ? '▶ 生效中' : '⏸ 未命中') + '（媒体证据：' +
            (linked ? '已连接车机音响 → 不解锁、不上锁' : '车机音响未连，这条不成立') +
            '；判据 = 媒体蓝牙连接态，不看信号、不新增扫描）' +
            '｜绑定=' + MediaBtProbe.mask(MediaBtProbe.carMac()) +
            '｜当前=' + (linked ? '已连接' : '未连接'));
    }
    private static whyLog(key: string, msg: string): void {
        if (MediaBtProbe.lastSyncWhy === key)
            return;
        MediaBtProbe.lastSyncWhy = key;
        Logger.add(msg);
    }
    /**
     * ★ 2026-11-15：「已绑定：X」子行专用的**纯连接态**读数。
     *
     * 为什么不用 `statusText()`：那个函数一开头就是"开关没开 → 未启用"，
     * 贴在这条子行上会变成「06:2C:A5:…:F0 · 未启用」—— 用户看到的是"我记得绑了它，
     * 怎么显示未启用"。子行要回答的是"车机现在连没连"，与开关无关。
     */
    static linkText(): string {
        if (MediaBtProbe.carMac().length === 0)
            return '未绑定车机';
        if (MediaBtProbe.mediaLinkedCached())
            return '已连接';
        if (MediaBtProbe.justUnlinked()) {
            const ago: number = MediaBtProbe.unlinkAgoMs();
            return '刚断开 ' + Math.max(1, Math.round(ago / 1000)) + 's · 人正在下车';
        }
        if (MediaBtProbe.anyMediaConnected())
            return '车机未连（有其他媒体设备）';
        return '未连接';
    }
    /** 界面读数（一行，直接贴到设置项右侧）。 */
    static statusText(): string {
        const unlockOn: boolean = MediaBtProbe.enabled();
        const lockOn: boolean = MediaBtProbe.lockSuppressEnabled();
        if (!unlockOn && !lockOn)
            return '未启用';
        if (MediaBtProbe.carMac().length === 0)
            return '未绑定车机';
        // ★ 2026-11-09 夜：断开后的 10s 过渡窗先报，否则用户会以为"没连=什么都不做"
        //   ★ 2026-11-12：这个窗只和解锁/布防有关，只在解锁抑制开着时才报它。
        if (unlockOn && MediaBtProbe.justUnlinked()) {
            const ago: number = MediaBtProbe.unlinkAgoMs();
            return '刚断开 ' + Math.max(1, Math.round(ago / 1000)) + 's · 人正在下车（' +
                '10s 内不解锁/不布防）';
        }
        if (MediaBtProbe.mediaLinkedCached()) {
            const parts: string[] = [];
            if (unlockOn)
                parts.push('抑制解锁');
            if (lockOn)
                parts.push('抑制上锁');
            return '已连接 · ' + parts.join('·');
        }
        // 有媒体设备连着但不是车机（耳机等）—— 明确说清，否则用户会怀疑判据失灵
        if (MediaBtProbe.anyMediaConnected())
            return '车机未连（有其他媒体设备）';
        return '未连接';
    }
    /** 已绑定设备的展示名（没落名字时退化成掩码 MAC）。 */
    static boundLabel(): string {
        const n: string = MediaBtProbe.boundName();
        if (n.length > 0)
            return n;
        const m: string = MediaBtProbe.carMac();
        return m.length > 0 ? MediaBtProbe.mask(m) : '';
    }
    // ───────────────────────── 工具 ─────────────────────────
    /**
     * 地址规范化：统一大写、分隔符统一成冒号、12 位裸十六进制补冒号。
     *
     * 为什么要做：系统不同路径给的形态可能不一样（`AA:BB:..` / `aa-bb-..` / `AABB..`），
     * 直接字符串比会在这些差异上漏命中 —— 表现为「明明连着车机却一直判未连接」，
     * 而且不报错，极难查（BLE 绑定那边踩过同一个坑，见 BydBleConstants.normalizeDeviceId）。
     */
    private static norm(id: string): string {
        if (!id)
            return '';
        let s: string = id.trim().toUpperCase().replace(/-/g, ':');
        if (s.indexOf(':') < 0 && s.length === 12) {
            let o: string = '';
            for (let i = 0; i < 12; i += 2) {
                if (i > 0)
                    o += ':';
                o += s.substring(i, i + 2);
            }
            s = o;
        }
        return s;
    }
    /** MAC 掩码（日志/界面不写全量地址，与安卓 AppLog.maskId 同风格）。 */
    private static mask(mac: string): string {
        const s: string = MediaBtProbe.norm(mac);
        if (s.length <= 8)
            return s;
        return s.substring(0, 8) + ':···:' + s.substring(s.length - 2);
    }
    private static errText(e: ESObject): string {
        const be: BusinessError = e as BusinessError;
        if (be && be.code !== undefined)
            return 'code=' + be.code + ' ' + (be.message ?? '');
        return String(e);
    }
    /** 同一类错误只打一次，避免每拍刷屏（蓝牙关闭时会连续失败）。 */
    private static loggedKeys: Array<string> = [];
    private static logOnce(key: string, msg: string): void {
        if (MediaBtProbe.loggedKeys.indexOf(key) >= 0)
            return;
        MediaBtProbe.loggedKeys.push(key);
        Logger.add('[媒体蓝牙] ' + msg);
    }
    /** 重新允许打日志（开关/绑定变化时调，让同类错误在新状态下能再报一次）。 */
    static resetLogGate(): void {
        MediaBtProbe.loggedKeys = [];
        MediaBtProbe.lastSyncWhy = '';
    }
}
/** 已配对设备（界面列表用；ArkTS 不允许裸对象字面量做类型，故显式建类）。 */
export class PairedBtDev {
    name: string = '';
    mac: string = '';
    bound: boolean = false;
    connected: boolean = false;
}
