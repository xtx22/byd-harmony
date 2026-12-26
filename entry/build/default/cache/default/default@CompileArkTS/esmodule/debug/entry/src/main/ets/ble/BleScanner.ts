import ble from "@ohos:bluetooth.ble";
import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
import { AdvParser } from "@normalized:N&&&entry/src/main/ets/ble/AdvParser&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { FoundDevices } from "@normalized:N&&&entry/src/main/ets/ble/FoundDevices&";
import { BeaconSense } from "@normalized:N&&&entry/src/main/ets/service/BeaconSense&";
import { CarEmitter } from "@normalized:N&&&entry/src/main/ets/ble/CarEmitter&";
import { AdvIdentity } from "@normalized:N&&&entry/src/main/ets/ble/AdvIdentity&";
import { VehicleProfile } from "@normalized:N&&&entry/src/main/ets/ble/VehicleProfile&";
/**
 * BLE 扫描（发现 / 重连，忠实移植安卓 BleScanService 扫描部分）。
 *
 * - 已绑定 MAC → 连接建立就停扫（省电、不抢栈）；未连接时开「持续扫描」（LOW_LATENCY）。
 * - 命中判定：已认车只认本车 MAC；未认车时解析广播 AD 找 BYD 服务 UUID / 厂商 ID，
 *   或设备名含 BYD（鸿蒙 ScanResult 不给 serviceUuids，只能自己拆 data，见 AdvParser）。
 * - 自愈：记录「最后一次任意回调」，超时（熄屏实测约 50s 被掐）即重建。
 *
 * ⚠ API 26 要点（与旧文档不同，已按本机 SDK d.ts 核对）：
 *   startBLEScan(filters: Array<ScanFilter>, options?: ScanOptions) —— 回调不在参数里；
 *   扫描结果通过模块级事件 ble.on('BLEDeviceFind') 收；stopBLEScan() 无参；
 *   dutyMode 类型是 ble.ScanDuty（不是 ScanDutyMode）。
 */
const SCAN_STALL_MS = 50 * 1000;
/**
 * ★ 1.97 远场待机：人车远离时放宽判死阈值。
 *
 * 极弱信号（-100dBm 以下）下车机广播帧本来就稀疏（实测 30~60s 才一帧），
 * 拿 50s 去判「扫描器被系统停掉」会每 20~50s 重建一次扫描 —— 既白耗射频，
 * 又被系统记进耗电账本（power consume event / malicious continuous task check）。
 * 远场时放宽到 90s：真被掐掉也能在下一拍兜住，但不再形成重建风暴。
 */
const SCAN_STALL_FAR_MS = 90 * 1000;
const SCAN_REBUILD_MIN_GAP_MS = 20 * 1000;
/**
 * ★ 1.74：扫描启动配额 —— 30s 窗口内最多 4 次 startBLEScan。
 *
 * 为什么：鸿蒙对「扫描启动次数」有系统级限流（超了会被静默掐掉，表现为扫不到任何
 * 设备、且没有任何错误回调）。我们的启动源有三处会叠加：窗口扫节奏（每 8s 一次，
 * 30s 内 3.75 次）、看门狗重建、"附近设备"手动切换。三者同时发生就会穿过配额，
 * 而且**穿过后自己是不知道的**。这里做自限：宁可少扫一轮，也不让系统把我们掐掉。
 *
 * 沿用 qinl-car 的实测值（4 次/30s），留一次余量给系统的"重复启动"内部计数。
 */
const SCAN_QUOTA_WINDOW_MS = 30 * 1000;
const SCAN_QUOTA_MAX = 4;
/**
 * ★ 1.74：冷启动预热判据（对齐 qinl-car「预热 6s / 稳态 10s」两级看门狗）。
 *
 * 旧实现只有 50s 一级：扫描被系统在切前后台时掐掉后，要 50s 才发现，体感就是
 * 「走到车边没反应」。现在刚进前台/刚起服务时给 6s 预热窗 —— 6s 内一次回调都没有
 * 就立刻重建一次（只重建一次，之后回到 50s 稳态判据，避免车不在身边时反复启动）。
 */
const SCAN_WARMUP_MS = 6 * 1000;
/**
 * ★★★ 2026-11-22（11-21 14:00-18:00「连不上」实证）：**绑定态不再用硬件 UUID 过滤**。
 *
 * 真机日志（11-21）给出的决定性对照 —— 同一位置、同一台车、相隔两分钟：
 *   · `过滤=all`   18:47:48–18:56:10：命中本车 35 帧，-72 → **-30dBm**（手机几乎贴着车机）
 *   · `过滤=uuid3` 18:57:26 起：**0 帧**，随后一路「建链超过 5/9s 未成功」→ 8 次失败 → 远场 60s
 * 14:41 那次同样：`过滤=all` 扫到 -60dBm，绑定后切回 uuid3，十几分钟一帧都没有。
 *
 * 结论：这台车的广播**过不了那三条 BYD 服务 UUID 的硬过滤**（叠加 3.06.27 的
 * extended advertising —— 扩展广播帧在部分系统实现里不参与服务 UUID 匹配）。
 * 硬过滤挡帧的代价是灾难性的：0 帧 ⇒ 拿不到轮换后的新地址 ⇒ 只能拿绑定时的旧地址盲连
 * ⇒ state=1 卡到 5~9s 超时 ⇒ 退避 ⇒ 循环（11-21 全天 155 次 state=1 / 仅 14 次 state=2）。
 *
 * 故默认关闭硬过滤，退回「全量收包 + 回调里按真身/地址软件排他」（3.06.27 已实现该分支）。
 * 代价只是附近别的 BLE 设备帧多进几次回调（软件层直接 `continue`，不进判据表、不占内存），
 * 换来的是「永远扫得到本车」。设 true 可恢复旧行为（对照实验用）。
 */
const UUID_HARD_FILTER = false;
/**
 * ★★★ 2026-11-22（用户「1+2 一起改」第 2 条）：**按"本车帧"计时的命中自愈**。
 *
 * 旧的 `uuidFilterOff` 自愈判据是 `scanIdleMs() >= 90s`，也就是「**任何**回调都没有」——
 * 可 11-21 现场附近一直有别的 BYD 设备在喂帧（`9C:C0:4E -98`、`94:DD:1C -90`、`D0:FB:B6 -94`），
 * "零回调"永远不成立 ⇒ 自愈一次都没触发（全天 `退回全量` 日志 0 条），扫描彻底瞎掉。
 * 现在改成看**本车帧**：绑定态连续这么久没有一帧真身/地址命中，就判定"过滤在挡帧"
 * （或有别的异常），立刻退回全量并记日志。
 */
const CAR_HIT_SELFHEAL_MS = 60 * 1000;
/**
 * ★★★ 2026-11-22（用户「扫描漏斗对齐安卓」）：**扫描漏斗计数 + 每 60s 一行汇总**。
 *
 * 对齐安卓 `BleScanService` 3.20.76 的 `fnlTotal/fnlHit/fnlRejMac/fnlRejOther`
 * + `lastFunnelLogAt`（`BleScanService.kt:4641-4647 / 4786 / 4851 / 4877 / 4889-4901`）。
 * 安卓的原话：「79% 诊断采样『源=无』，需漏斗才能分辨是车真不在、还是扫描侧把帧吞了」。
 *
 * 为什么我们必须有：11-21 那段连不上，日志里只有「过滤=all/uuid3」和一行行建链超时，
 * **没有任何一处能回答「这 60 秒到底收到了几帧、其中几帧是本车、几帧被自己排他挡掉」**。
 * 于是只能事后拿 `过滤=all` 与 `uuid3` 两段做对照，才反推出「硬过滤在挡帧」。
 * 有漏斗的话，第一分钟就能看出来：帧=35 命中本车=35 拒别车=0（全量）
 * vs 帧=0 命中=0（uuid3）—— 车不在、还是帧被吞，一行区分。
 *
 * 口径与安卓逐项对齐：
 *   · `帧` = 本窗进回调的**所有**广播（含别的车、含手环）；这条只证明"扫描器在工作"；
 *   · `命中本车` = 真身或地址命中（含未绑定态"像 BYD"的候选，与安卓 noteCandidate 同口径）；
 *   · `拒别车` = 已绑定但认车不中（别的 BYD 车，安卓 `fnlRejMac`）；
 *   · `拒非BYD` = 已绑定但不带 BYD UUID/厂商 ID/名字（安卓 `fnlRejOther`）。
 *   · 汇总行只在 `帧 > 0` 时打（与安卓 `if (t > 0)` 一致），60s 一条，打完清零。
 *   · `帧 = 0` 的沉默不丢信息：3.06.30 已有的「绑定态 Ns 零本车命中」告警覆盖了那种情况。
 */
const FUNNEL_LOG_MS = 60 * 1000;
/** 本车广播原始采样限频（对齐安卓 `ADV_DUMP_MS` 30s）。 */
const ADV_DUMP_MS = 30 * 1000;
/** 未识别设备采样：全局限频（对齐安卓 60s）。 */
const UNKNOWN_DUMP_MS = 60 * 1000;
/** 未识别设备采样：按 MAC 去重（对齐安卓 10 分钟）。 */
const UNKNOWN_DEDUP_MS = 10 * 60 * 1000;
export type ScanHitCallback = (deviceId: string, rssi: number) => void;
/**
 * 扫描模式（供 UI 如实显示扫描健康度，勿再一律报"正在重建"）。
 * - `idle`：没在扫
 * - `window`：**低功耗窗口扫**（未认车时的正常形态）——扫 2s 歇 6s，
 *   每轮结束都会 teardown，所以「注册未生效」是**间歇期的正常状态**，不是故障。
 * - `continuous`：持续扫描（已认车、未连接）
 */
export type ScanMode = 'idle' | 'window' | 'continuous';
export class BleScanner {
    private continuous = false;
    private windowBusy = false;
    private scanCallback: ((data: Array<ble.ScanResult>) => void) | null = null;
    private mode: ScanMode = 'idle';
    /** 最近一次**真正扫到东西**的时刻（0 = 从未扫到）。 */
    private lastAnyCbAt = 0;
    private lastScanStartAt = 0;
    /** ★ 1.97：当前「扫描卡住」阈值（默认 50s，远场待机 90s，见 setFarMode）。 */
    private stallMs: number = SCAN_STALL_MS;
    private lastScanRebuildAt = 0;
    private lastWindowScanEndAt = 0;
    private scanRegistered = false;
    /** ★ 1.74：最近 30s 内的扫描启动时刻（配额判定用）。 */
    private startStamps: number[] = [];
    /** 配额用尽的日志去重（否则主循环每 250ms 报一次）。 */
    private quotaDeniedLogAt = 0;
    /** ★ 1.74：预热窗口起点（0 = 不在预热期）。 */
    private warmupAt = 0;
    /** ★ v35：失败日志去重时间戳——蓝牙关闭时 ensureContinuous 每 0.5s 失败一次，
     *  "Bluetooth disabled" 刷屏淹没整个日志（20:33 实测）。10s 内不重复报。 */
    private lastFailLogAt = 0;
    private onHit: ScanHitCallback | null = null;
    /**
     * ★ 2026-10-21：挑设备模式（换绑/附近设备列表）= **全量扫** 的开关。
     * true 时 buildFilters 不按绑定 MAC 过滤；closePicker/endDiscoveryScan 关闭。
     */
    private unfiltered = false;
    /**
     * ★ 2026-11-17（对齐安卓 `BleScanService.inAppFilters()`）：
     *   已认车后用**三条比亚迪服务 UUID**过滤，而不是 deviceId 精确过滤。
     *
     *   安卓的实证理由（`BleScanService.kt:3962-3975`）：带设备地址的 filter **无法 offload 到蓝牙芯片**，
     *   熄屏后系统把扫描下放到芯片，过滤条件执行不了 ⇒ 一条都投递不到（实测挂 MAC filter 熄屏 40s 后帧率塌到 0）。
     *   换成可 offload 的服务 UUID 后，熄屏连续 2 分钟仍有 RSSI 回调。代价是"附近别的比亚迪车"也会进来，
     *   由回调里的 MAC 排他挡住（`buildCallback` 只认 `bleTargetMac`）。
     *
     *   ⚠ 本函数只在**未连接**时有用（连上后主循环会停扫），所以这里加一层自愈：
     *   若 UUID 过滤下连续 90s 一帧都没有（`isStalled`），说明这台车机的广播不带这三条 UUID，
     *   自动退回 deviceId 精确过滤（本进程内生效，重启复位），绝不让人"永远扫不到车"。
     */
    private uuidFilterOff = false;
    /** UUID 过滤下"零回调重建"的连续次数（见 restart）。 */
    private uuidZeroRebuilds = 0;
    /** ★ 2026-11-22：最近一次**本车帧命中**（真身或地址）的时刻，0 = 本次绑定后从未命中。 */
    private lastCarHitAt = 0;
    /** ★ 2026-11-22：零本车命中自愈的日志去重（避免主循环每轮刷屏）。 */
    private carHitSelfHealLogAt = 0;
    /** ★ 2026-11-22：零本车命中时钟起点（首个扫描注册时记一次，命中即由 lastCarHitAt 接管）。 */
    private carHitClockAt = 0;
    /**
     * ★ 2026-11-22（对齐安卓 3.20.76）：扫描漏斗计数。
     * 全部为"本窗累计"，`funnelTick()` 汇总后清零；不参与任何判定，纯可观测性。
     */
    private fnlTotal = 0;
    private fnlHit = 0;
    private fnlRejMac = 0;
    private fnlRejOther = 0;
    private lastFunnelLogAt = 0;
    /** 本车广播原始采样的上次时刻（30s 限频）。 */
    private lastAdvDumpAt = 0;
    /** 未识别设备采样的上次全局时刻（60s 限频）与按 MAC 去重表。 */
    private lastUnknownDumpAt = 0;
    private seenUnknownAt: Map<string, number> = new Map<string, number>();
    /** 「已忽略别的 BYD 车」日志限频（对齐安卓 `lastMacMismatchLogAt` 60s）。 */
    private lastOtherCarLogAt = 0;
    /** ★ 2026-11-17：当前扫描档位（'continuous' LOW_LATENCY / 'idle' BALANCED / 'sparse' LOW_POWER）。 */
    private tier: string = '';
    /** ★ 2026-11-17：建链退场窗口的截止时刻（>now 期间主循环不许起扫，见 `suspendForConnect`）。 */
    private connHoldUntil: number = 0;
    /** ★ 2026-11-17：本车帧的 `connectable` 上一次取值（只在翻转时打日志）。 */
    private lastCarConnectable: boolean = true;
    /** 本次运行是否已因零回调退回过 MAC 过滤（日志/诊断用）。 */
    uuidFilterFallback(): boolean { return this.uuidFilterOff; }
    /** ★ 2026-11-17：本次扫描用的过滤方式（'uuid3' / 'all'），日志与诊断用。 */
    private filterKind: string = '';
    /**
     * ★ 3.06.27（对齐安卓 3.24.67「BLE5 扩展广播」默认开启）：
     *   BLE5 车机走 **extended advertising**（扩展广播）。只收传统广播（legacy）时，
     *   扩展广播帧根本不投递 ⇒ 扫不到车、更谈不上认真身。
     *   这里在 ScanOptions 里带 `isExtended: true`；若本机/本版本不支持该字段，
     *   自动退回传统广播并只记一次日志（绝不因此扫不到任何东西）。
     */
    private extOk: boolean = false;
    private extFallback: boolean = false;
    /** 当前过滤方式（外部可读，用于状态展示/诊断）。 */
    filterKindNow(): string { return this.filterKind; }
    mode_(): ScanMode { return this.mode; }
    /** 距上次窗口扫结束多久（ms）；从未扫过 = 很大。 */
    windowIdleMs(): number {
        if (this.lastWindowScanEndAt === 0)
            return Number.MAX_SAFE_INTEGER;
        return Date.now() - this.lastWindowScanEndAt;
    }
    /** 是否卡住（被系统停掉）。
     *
     * ★ 1.74：两级判据 —— 预热期（刚进前台/刚起守护）6s 无回调即判卡住；
     * 稳态仍用 50s（车不在身边时本来就长时间无回调，用短阈值会把扫描反复重启，
     * 既费电又抢栈）。
     */
    isStalled(): boolean {
        // ★ 2026-11-17：预热窗（6s 无回调即判死）只对**快档**有意义 —— 它服务的是
        //   "回到 App 走到车边没反应"的体感。稀疏档/省电档本来就 4.5s 才一个窗口、
        //   车不在时更是长时间零回调，拿 6s 判死会形成"亮屏 → 6s 后重建"的死循环
        //   （09:04:48 真机日志：09:04:47 刚重挂，09:04:48 又判停掉）。
        const fastTier: boolean = this.tier === '' || this.tier === 'continuous';
        if (fastTier && this.warmupAt > 0 && Date.now() - this.warmupAt >= SCAN_WARMUP_MS
            && this.lastAnyCbAt < this.warmupAt) {
            return true;
        }
        // ★ 2026-11-17（对齐安卓三档）：稀疏档/省电档本来就"半天一帧"，
        //   拿 50s 判死会每 30~50s 重建一次 —— 真机日志已实证：配额被打满后
        //   `30s 内已启动 4 次 → 本轮跳过`，重建反而变成空窗。所以按档位放宽。
        let limit: number = this.stallMs;
        if (this.tier === 'sparse' && limit < 150000) {
            limit = 150000;
        }
        else if (this.tier === 'idle' && limit < 90000) {
            limit = 90000;
        }
        const idle: number = this.scanIdleMs();
        if (idle >= limit) {
            // 诊断用（很短一行，只在判死那一拍打）：把 idle/档位/阈值一起留下，
            // 否则"为什么又重建了"只能靠猜（09:06 那一轮连发就是这么查出来的）。
            if (Date.now() - this.lastStallLogAt > 5000) {
                this.lastStallLogAt = Date.now();
                Logger.add('[扫描] 判定卡住：idle=' + Math.round(idle / 1000) + 's · 档位=' +
                    (this.tier.length > 0 ? this.tier : '(空)') + ' · 阈值=' + Math.round(limit / 1000) + 's');
            }
            return true;
        }
        return false;
    }
    /** 「判定卡住」诊断日志限频。 */
    private lastStallLogAt: number = 0;
    /**
     * ★ 1.97：远场待机时放宽「扫描卡住」判据（默认 50s，远场 90s）。
     * 预热窗判据不受影响 —— 那是「刚回前台/刚起守护」的快速兜底。
     */
    setFarMode(on: boolean): void {
        const want: number = on ? SCAN_STALL_FAR_MS : SCAN_STALL_MS;
        if (want !== this.stallMs) {
            this.stallMs = want;
        }
    }
    /** ★ 1.74：起一次预热窗（进前台 / 守护启动时调用）。 */
    armWarmup(): void {
        this.warmupAt = Date.now();
    }
    scanIdleMs(): number {
        // ★ 2026-11-17：从「上一次回调」和「本档注册时刻」里取**较晚**的那个算起。
        //   原来只取 lastAnyCbAt —— 重建后不归零，于是"车一直没广播"时 idle 恒大于阈值，
        //   看门狗每 30s 判一次死、每 30s 重建一次（真机日志 09:04:02 / 09:04:26 / 09:04:48 连发）。
        //   语义上要的是"这一档挂上之后一直没数据"，不是"距离历史上最后一帧多久"。
        const base: number = Math.max(this.lastAnyCbAt, this.lastScanStartAt);
        return Date.now() - (base > 0 ? base : Date.now());
    }
    /**
     * ★★★ 2026-11-22（第 2 条改动）：**按本车帧计时的命中自愈**，由主循环每轮调用（幂等）。
     *
     * 旧判据 `scanIdleMs() >= 90s`（任何回调都没有）在本车现场永远不成立 ——
     * 附近一直有别的 BYD 设备喂帧（11-21 现场 9C:C0:4E -98、94:DD:1C -90、D0:FB:B6 -94），
     * 于是"零回调"从不发生，自愈一次没触发过（当天 `退回全量` 日志 0 条），
     * 扫描彻底瞎掉 ⇒ 只能拿绑定时的旧地址盲连 ⇒ state=1 卡到 5~9s 超时。
     *
     * 现在只看**本车帧**：绑定态连续 CAR_HIT_SELFHEAL_MS 没有一帧真身/地址命中，
     * 就先退回全量（硬过滤还开着时这是救命动作），并记一条可诊断的日志。
     * ⚠ 放在主循环里评估，而不是只在 `restart()` 里 —— 因为扫描"看起来在跑、
     *   附近也一直有帧"时 `restart()` 根本不会被调用，那段判据就形同虚设。
     */
    checkCarHitSelfHeal(): void {
        // ★ 2026-11-22（扫描漏斗）：主循环每轮顺手评估一次汇总窗口 ——
        //   只有"有帧"时才会在回调里推进，但"一帧都没有"的那些窗口同样需要一个到点机会，
        //   否则 `lastFunnelLogAt` 会停在上一次有帧的时刻，之后第一帧就立刻误打一条 60s 汇总。
        this.funnelTick();
        if (!CarEmitter.hasBinding() || this.unfiltered || BeaconSense.needScan())
            return;
        const carIdle: number = this.scanCarIdleMs();
        if (carIdle < CAR_HIT_SELFHEAL_MS)
            return;
        const now: number = Date.now();
        if (UUID_HARD_FILTER && !this.uuidFilterOff) {
            this.uuidZeroRebuilds += 1;
            this.uuidFilterOff = true;
            this.carHitSelfHealLogAt = now;
            Logger.add('[扫描] 绑定态 ' + Math.round(carIdle / 1000) + 's 零本车命中'
                + '（期间收到别的设备帧）→ 退回全量扫描（车机广播过不了服务 UUID 硬过滤）');
            return;
        }
        if (now - this.carHitSelfHealLogAt > 60000) {
            this.carHitSelfHealLogAt = now;
            const anyCb: string = this.scanIdleMs() < 5000 ? '有' : '无';
            Logger.add('[扫描] 绑定态 ' + Math.round(carIdle / 1000) + 's 零本车命中'
                + '（全量收包，同期其它设备回调=' + anyCb + '）→ 车机广播不在范围，或真身没对上');
        }
    }
    isRegistered(): boolean { return this.scanRegistered; }
    /**
     * ★ 2026-11-22：距上次**本车帧命中**多久（ms）。
     *
     * 与 `scanIdleMs()` 的区别是关键：那个看"有没有任何回调"，这个只看"本车有没有帧"。
     * 11-21 的现场就是——别的 BYD 设备一直在喂帧，`scanIdleMs` 永远是 0，
     * 而本车帧 0 条、建链 171 次全失败。自愈必须按这个口径判，否则永远不触发。
     *
     * 基准取「本车帧时刻」与「本档注册时刻」里较晚的那个：重建后重新计时，
     * 否则一次历史命中会让 idle 恒小，等于没判。
     */
    scanCarIdleMs(): number {
        const base: number = this.lastCarHitAt > 0 ? this.lastCarHitAt : this.carHitClockAt;
        return Date.now() - (base > 0 ? base : Date.now());
    }
    private buildCallback(): (data: Array<ble.ScanResult>) => void {
        return (data: Array<ble.ScanResult>) => {
            this.lastAnyCbAt = Date.now();
            this.scanRegistered = true;
            if (!data)
                return;
            const bindExist: boolean = CarEmitter.hasBinding();
            for (const r of data) {
                const deviceId = r.deviceId;
                const rssi = r.rssi;
                if (!deviceId || deviceId.length === 0)
                    continue;
                // ★ 2026-11-22（对齐安卓 fnlTotal）：**每一条广播都记一笔**——
                //   哪怕不是本车、哪怕是手环，它都证明"扫描器此刻在工作"（安卓原话）。
                this.fnlTotal++;
                this.funnelTick();
                // ★ 2026-11-16（用户：「信标从安卓源码中移植」）：
                //   信标帧在这里**先喂一把**，与"是不是本车"无关 —— 信标是独立设备（iBeacon/自定义广播），
                //   它永远进不了 `deviceId === 本车` 那条分支。软件过滤（只认配置过的 MAC）在
                //   `isConfigured()` 里做，和安卓 3.23.79 `bgScanCb` 的做法一致：
                //   别的耳机/手环/别人的车到这里就被挡掉，既不进判据表、也不占内存。
                //   ⚠ 这一步只在"信标需要扫"时才有意义 —— 而那时 `buildFilters()` 已经退回全量，
                //     所以非本车帧能到这儿；绑定态精确过滤时这里恒不成立（也不会误判）。
                //   ★ 2026-11-16（B1/B2）：改成走 `BeaconSense.frame()` —— 它内部先判配置、
                //     再**无条件**给"任意帧计数器"加一（不论是不是信标）。看门狗与 60s 心跳
                //     要靠这个计数器才分得清"扫描没跑"和"跑了但没设备"。
                //   ★ 3.06.26（对齐安卓 3.24.62）：标准 iBeacon 没有 deviceName，身份在厂商数据里 ——
                //     UUID/Major/Minor 一并喂进去，扫描列表才能一眼认出是哪一台。
                //   ★ 3.06.79（用户：「信标 Mac 地址不固定」）：再把**广播指纹**喂进去 ——
                //     信标换 MAC 但载荷不变时，`BeaconSense` 靠指纹认出同一颗并自动跟随地址。
                const bcnName: string = AdvParser.parseLocalName(r.data);
                BeaconSense.frame(deviceId, rssi, bcnName, AdvParser.parseIBeacon(r.data), AdvParser.beaconFingerprint(r.data, bcnName));
                // ★★★ 3.06.27（BLE5 多发射器）：认车改成**真身优先**，不再按 deviceId 精确比对。
                //   安卓 3.24.67 的模型就在这里落地：真身相同即本车（地址 10~20s 轮换也不影响）；
                //   同车多路发射器由 CarEmitter 记账，取最强那一路当主路，并把"这一次连哪一路"
                //   写回 bleTargetMac（链路 LIVE 时不写，避免自己打断认证会话）。
                //   老车（无真身）仍在 CarEmitter 里按地址命中，行为不变。
                const id = AdvParser.parseMfrIdentity(r.data);
                // ★ 3.06.54（腾势 Z9 / RPA）：这一帧没有 6 字节 BYD 真身、且当前是 Z9 档时，
                //   改用通用身份（厂商数据 / 服务数据 / 品牌名）当比对键 ——
                //   RPA 地址每十几秒一换，但这条指纹不变，认车/选路照旧能跟上。
                //   ⚠ 唐L 档（默认）完全不进这个分支，行为一个字节都不变。
                let idKey: string = id !== null ? id.idHex : '';
                if (idKey.length === 0 && VehicleProfile.isDenza()) {
                    const anyId = AdvIdentity.parse(r.data, AdvParser.parseLocalName(r.data));
                    if (anyId !== null) {
                        idKey = anyId.idHex;
                    }
                }
                if (bindExist) {
                    const mine: boolean = CarEmitter.observe(deviceId, rssi, idKey, r.connectable !== false);
                    if (mine) {
                        // ★ 2026-11-22：本车帧到了 ⇒ 记时刻、清零命中自愈计数（第 2 条改动的锚点）。
                        this.lastCarHitAt = Date.now();
                        this.uuidZeroRebuilds = 0;
                        // ★ 2026-11-22（对齐安卓 fnlHit）：漏斗「命中本车」计数。
                        this.fnlHit++;
                        // ★★★ 2026-11-17（建链诊断）：把 `connectable` 打出来。
                        //   这是「车机只发不可连广播」的唯一直接证据 —— 若本车帧一直是
                        //   connectable=false，则 connect() 必然永远停在 state=1（诊断包 21 代全如此）。
                        //   只在取值翻转时打，避免每帧刷屏（帧率 500ms 一次）。
                        const cn: boolean = r.connectable !== false;
                        if (cn !== this.lastCarConnectable) {
                            this.lastCarConnectable = cn;
                            Logger.add('[扫描] 本车广播 connectable=' + (cn ? 'true' : 'false')
                                + '（false = 车机只发不可连广播，connect 永远等不到 state=2）'
                                + ' · rssi=' + rssi);
                        }
                        // ★ 不论是否命中，都交给发现层 ——
                        //   「附近设备」列表要靠它才能让用户自己挑车机，
                        //   原来的"只喂命中项"会把候选全丢掉。
                        FoundDevices.ingest(r);
                        // ★ 2026-11-16：扫到车机帧 = 车就在附近 ⇒ 刷新信标扫描依据（安卓 3.23.77
                        //   「只要扫到车钥匙信号就启动扫描 + mac 过滤，断联 1 分钟停」）。
                        BeaconSense.carAlive();
                        // ★ 2026-11-22（对齐安卓 `dumpAdvertisement`）：本车广播原始留证，30s 一条。
                        //   它回答的是「这台车的帧到底带不带那三条 UUID、厂商数据长什么样」——
                        //   3.06.30 关掉硬过滤的判断依据就缺这一条（当时只能从 hilog 肉眼对比）。
                        this.dumpAdvSample(deviceId, rssi, r, id !== null ? id.idHex : '');
                        this.onHit?.(deviceId, rssi);
                        continue;
                    }
                    // ── 非本车帧 ────────────────────────────────────────────────
                    // 只有「挑设备」模式会走到这里（换绑/设备列表）。
                    //
                    // ★ 2026-11-11（用户：「在不影响其它功能的前提下删除这个功能」）：
                    //   这里原来是多发射器融合的采集入口（把附近 BYD 广播喂进环境源表，
                    //   再靠信号相关性认出"同车的第二个发射器"）。实测该判据要 8 组配对、
                    //   5s 配对窗，而车机约 30s 才广播一帧 —— 132 次摘要里只有 1 次真正认出，
                    //   收益接近 0，代价却是**扫描必须退回全量**。整条链路已删除。
                    //   ★ 3.06.27：融合已换成"真身 + 多路取最强"（CarEmitter），本分支仍只负责列表。
                    if (this.unfiltered) {
                        FoundDevices.ingest(r);
                    }
                    // ★ 2026-11-22（对齐安卓 fnlRejMac / fnlRejOther）：绑定态下没认中的帧，
                    //   必须区分「是别的比亚迪车」还是「压根不像 BYD」——这两种的诊断含义完全不同：
                    //   前者说明「车在，只是不是这台」（换绑/多车场景），后者说明「附近根本没有 BYD」
                    //   （车不在身边，或车机的广播特征变了）。
                    {
                        const nuuids: string[] = AdvParser.parseServiceUuids(r.data);
                        const nmfrs: number[] = AdvParser.parseManufacturerIds(r.data);
                        const nname: string = AdvParser.parseLocalName(r.data);
                        const bydLike: boolean = BydBleConstants.isBydCar(nuuids, nmfrs)
                            || nname.toUpperCase().includes('BYD') || id !== null;
                        if (bydLike) {
                            this.fnlRejMac++;
                            const nowO: number = Date.now();
                            if (nowO - this.lastOtherCarLogAt >= 60 * 1000) {
                                this.lastOtherCarLogAt = nowO;
                                Logger.add('[扫描] · 已忽略别的比亚迪车广播：' + deviceId + ' rssi=' + rssi
                                    + (id !== null ? ' · 其真身=' + id.idHex : ' · 不带真身'));
                            }
                        }
                        else {
                            this.fnlRejOther++;
                            // ★ 2026-11-22（对齐安卓 `dumpUnknownDevice`）：不像 BYD 但信号够强的设备也要留证。
                            //   安卓的原话是仰望 U8 那种「第二套服务 UUID / 新厂商 ID / 新名字」的车机，
                            //   不采样就永远抓不到证据、下一版也就没法精准认它。
                            this.dumpUnknown(deviceId, rssi, r);
                        }
                    }
                    continue;
                }
                // 未认车：解析广播自行识别
                FoundDevices.ingest(r);
                const uuids = AdvParser.parseServiceUuids(r.data);
                const mfrs = AdvParser.parseManufacturerIds(r.data);
                // ScanResult 没有 deviceName 字段（只有 deviceId/address/rssi/data），名字要从广播里拆
                const name = AdvParser.parseLocalName(r.data);
                if (BydBleConstants.isBydCar(uuids, mfrs) || name.toUpperCase().includes('BYD')
                    || id !== null) {
                    // ★ 2026-11-16：未绑定/未认车时也认"车在附近"—— 磁力采样闸门与信标扫描都要这条依据
                    BeaconSense.carAlive();
                    // ★ 2026-11-22（对齐安卓）：未绑定态的 BYD 候选也算「命中本车」
                    //   （安卓那边 `fnlHit++` 在 if/else 之后统一执行，noteCandidate 之后同样计数）。
                    this.fnlHit++;
                    this.onHit?.(deviceId, rssi);
                }
                else {
                    // 不像 BYD ⇒ 计入「拒非BYD」并留证（对齐安卓 `fnlRejOther++` + `dumpUnknownDevice`）。
                    this.fnlRejOther++;
                    this.dumpUnknown(deviceId, rssi, r);
                }
            }
        };
    }
    /** ArrayBuffer → 大写 hex（无分隔），广播留证用。 */
    private advHex(data: ArrayBuffer): string {
        const b: Uint8Array = new Uint8Array(data);
        let s: string = '';
        for (let i: number = 0; i < b.length; i++) {
            const v: number = b[i] as number;
            s += (v < 16 ? '0' : '') + v.toString(16).toUpperCase();
        }
        return s;
    }
    /**
     * ★ 2026-11-22（对齐安卓 `dumpAdvertisement`）：**本车广播原始采样**，30s 一条。
     *
     * 打全「uuids / 厂商 ID / 真身 / raw hex / 预演两种过滤命不命中」，一条日志就能定位：
     *   · 这台车到底带不带那三条 BYD 服务 UUID（3.06.30 关硬过滤的最初依据就是缺这条）；
     *   · 厂商数据里真身是不是 `0x3494:…`、和我们绑的 `ble_target_id` 对不对得上；
     *   · 换回硬过滤（`UUID_HARD_FILTER=true`）会不会立刻 0 帧。
     */
    private dumpAdvSample(deviceId: string, rssi: number, r: ble.ScanResult, idHex: string): void {
        const now: number = Date.now();
        if (now - this.lastAdvDumpAt < ADV_DUMP_MS) {
            return;
        }
        this.lastAdvDumpAt = now;
        try {
            const uuids: string[] = AdvParser.parseServiceUuids(r.data);
            const mfrs: number[] = AdvParser.parseManufacturerIds(r.data);
            const name: string = AdvParser.parseLocalName(r.data);
            let uuidHit: boolean = false;
            for (const u of uuids) {
                if (BydBleConstants.BYD_SCAN_UUIDS.indexOf(u.toUpperCase()) >= 0) {
                    uuidHit = true;
                }
            }
            const mfrHit: boolean = mfrs.indexOf(BydBleConstants.BYD_MANUFACTURER_ID) >= 0;
            Logger.add('[扫描] 本车广播采样 mac=' + deviceId + ' rssi=' + rssi
                + ' name=' + (name.length > 0 ? name : '(无)')
                + ' 真身=' + (idHex.length > 0 ? idHex : '(无)')
                + ' uuids=[' + uuids.join(',') + '] mfr=[' + mfrs.join(',') + ']'
                + ' 预演:UUID过滤=' + (uuidHit ? '命中✓' : '未命中✗')
                + ' 厂商ID过滤=' + (mfrHit ? '命中✓' : '未命中✗')
                + ' 当前过滤=' + this.filterKind
                + ' raw=' + this.advHex(r.data));
        }
        catch (e) {
            Logger.add('[扫描] 广播采样异常（忽略，不影响判定）：' + String(e));
        }
    }
    /**
     * ★ 2026-11-22（对齐安卓 `dumpUnknownDevice`）：**未识别设备广播采样**。
     *
     * 安卓的原话：「U8 若用新广播特征（第二套服务 UUID / 新厂商 ID / 新名字），
     * 就永远抓不到证据」。限频口径完全照抄：信号 -85~-1 才采、全局 60s 一条、按 MAC 10 分钟去重。
     */
    private dumpUnknown(deviceId: string, rssi: number, r: ble.ScanResult): void {
        if (rssi < -85 || rssi > -1) {
            return;
        }
        const now: number = Date.now();
        if (now - this.lastUnknownDumpAt < UNKNOWN_DUMP_MS) {
            return;
        }
        const seen: number | undefined = this.seenUnknownAt.get(deviceId);
        if (seen !== undefined && now - seen < UNKNOWN_DEDUP_MS) {
            return;
        }
        this.lastUnknownDumpAt = now;
        this.seenUnknownAt.set(deviceId, now);
        if (this.seenUnknownAt.size > 300) {
            this.seenUnknownAt.clear();
        }
        try {
            const uuids: string[] = AdvParser.parseServiceUuids(r.data);
            const mfrs: number[] = AdvParser.parseManufacturerIds(r.data);
            const name: string = AdvParser.parseLocalName(r.data);
            Logger.add('[扫描] 未识别设备广播 mac=' + deviceId + ' rssi=' + rssi
                + ' name=' + (name.length > 0 ? name : '(无)')
                + ' uuids=[' + uuids.join(',') + '] mfr=[' + mfrs.join(',') + ']'
                + ' raw=' + this.advHex(r.data));
        }
        catch (e) {
            Logger.add('[扫描] 未识别采样异常（忽略）：' + String(e));
        }
    }
    /**
     * ★ 2026-11-22（对齐安卓 3.20.76）：漏斗到点汇总。幂等，**任何一帧或主循环每轮**都可调。
     *
     * 只在 `帧 > 0` 时打日志（与安卓 `if (t > 0)` 一致）；`帧 = 0` 的沉默由
     * 3.06.30 的「绑定态 Ns 零本车命中」告警覆盖，两者互补、不重复刷屏。
     */
    private funnelTick(): void {
        const now: number = Date.now();
        if (this.lastFunnelLogAt === 0) {
            this.lastFunnelLogAt = now;
            return;
        }
        if (now - this.lastFunnelLogAt < FUNNEL_LOG_MS) {
            return;
        }
        this.lastFunnelLogAt = now;
        const t: number = this.fnlTotal;
        const h: number = this.fnlHit;
        const rm: number = this.fnlRejMac;
        const ro: number = this.fnlRejOther;
        this.fnlTotal = 0;
        this.fnlHit = 0;
        this.fnlRejMac = 0;
        this.fnlRejOther = 0;
        if (t <= 0) {
            return;
        }
        const pct: number = Math.floor(h * 100 / t);
        Logger.add('[扫描] 漏斗(60s)：帧=' + t + ' 命中本车=' + h + '(' + pct + '%)'
            + ' 拒别车=' + rm + ' 拒非BYD=' + ro
            + ' · 过滤=' + this.filterKind + ' · 档位=' + this.tier
            + (this.continuous ? ' 持续' : ' 窗口'));
    }
    /**
     * 构造扫描过滤器。
     *
     * ⚠ 实测坑：startBLEScan 的 filters **不能传空数组**，否则 native 直接报
     *   `ParseScanFilterParameters: Requires array length > 0` → BusinessError 401。
     *   不做条件过滤时要传「一个空 filter 对象」`[{}]`，而不是 `[]`。
     *
     * ★★★ 2026-10-21（用户：「蓝牙连接策略和官方app对齐……绑定了广播，就只有一个，
     *      不再扫描其他的」）：**已绑定车机 MAC 时按 deviceId 过滤，只收本车广播**。
     *   - 旧实现恒 `[{}]` 全量扫（注释里写的理由是"换车要能扫到别的车"）——
     *     换车场景现在由**挑设备模式**（unfiltered=true，见 forceDiscoveryScan）承接：
     *     只有解绑/换绑、打开附近设备列表时才全量扫。
     *   - 绑定后全量扫的代价不只是功耗：附近每台比亚迪、每只手环都会进回调，
     *     与官方 App「绑定即锁定目标」的行为不一致。
     *   - ⚠ deviceId 必须是 **带冒号** 形式（toConnectId），裸 MAC 会 401 Invalid parameter
     *     —— 与 createGattClientDevice 同一个坑。
     *   - 过滤后车不在旁边时会长时间无回调 → isStalled 每 50s 重建一次扫描，
     *     这是预期行为（重建很轻），不要当成故障。
     */
    private buildFilters(): Array<ble.ScanFilter> {
        // ★ 2026-11-16（用户：「信标从安卓源码中移植」）：
        //   信标需要扫描时**必须退回全量**（`[{}]`）—— 安卓 3.23.28 的原话是
        //   「常驻扫描认车之后走 uuidOnlyFilters，只收比亚迪服务 UUID 的广播，
        //     普通信标根本进不了它的回调」，本端 `deviceId` 精确过滤是同一个病：
        //   信标的 MAC 永远不等于车机 MAC，绑定态下它的帧连回调都进不来。
        //   代价（已与安卓 3.23.79 同款）：附近所有 BLE 广播都会进回调，软件过滤只挡"进判据表"。
        //   只在「信标判据/增强开着 + 配了信标 + 车机信号新鲜」时退回全量，其余时间保持精确过滤。
        if (BeaconSense.needScan()) {
            this.filterKind = 'all';
            return [{}];
        }
        // 挑设备模式（换绑/设备列表）：全量扫，让用户能"自己挑"
        if (!this.unfiltered) {
            const bound: boolean = CarEmitter.hasBinding();
            // ★★★ 2026-11-17（用户：「BLE 蓝牙连接、扫描形式与安卓源码对齐」）：
            //   已认车后的过滤方式改成**三条比亚迪服务 UUID**（安卓 `uuidOnlyFilters()` 同款），
            //   理由见字段 `uuidFilterOff` 上方注释：带 deviceId 的 filter 不能 offload，
            //   熄屏后系统把扫描下放芯片 ⇒ 一帧都收不到。
            //   `uuidFilterOff` 是自愈出口：本车帧 60s 不到会自动退回下面的全量扫描。
            // ⚠ 2026-11-22：这条已被 `UUID_HARD_FILTER=false` 关掉 —— 11-21 实证硬过滤把
            //   本车广播整段挡掉（all 35 帧 / uuid3 0 帧，同一位置）。留在代码里只作对照实验。
            if (UUID_HARD_FILTER && bound && !this.uuidFilterOff) {
                const uuids: Array<ble.ScanFilter> = [];
                for (const u of BydBleConstants.BYD_SCAN_UUIDS) {
                    uuids.push({ serviceUuid: u });
                }
                this.filterKind = 'uuid3';
                return uuids;
            }
            // ★★★ 3.06.27（BLE5 轮换车）：绑定态**不再按 deviceId 精确过滤** ——
            //   车机地址是 RPA，10~20s 换一次脸，按固定地址过滤就是"永远扫不到"。
            //   老车地址虽固定，但全量扫 + 软件按真身/地址命中同样是正确结果，
            //   只是一帧多一点回调（安卓 3.24.67 绑定后也是靠服务 UUID + 软件排他）。
            // ★★★ 2026-11-22：这里现在是绑定态的**唯一路径**（硬过滤已关）——
            //   实测代价可控：非本车帧在 buildCallback 里直接 continue，不进判据表、不占内存。
            if (bound) {
                this.filterKind = 'all';
                return [{}];
            }
        }
        // 不做 UUID 过滤：车机广播未必带完整 128 位服务 UUID，过滤过严会"永远扫不到"；
        // 未绑定时全量扫，命中判定放到回调里做（见 buildCallback）。
        this.filterKind = 'all';
        return [{}];
    }
    /**
     * ★ 1.74：申请一次扫描启动配额（30s / 4 次）。
     * @param force true = 用户明确要求（挑设备、看门狗重建），超配额也照发
     *              —— 但照样计入配额，让后续的窗口扫自动让路。
     */
    private reserveStart(force: boolean): boolean {
        const now = Date.now();
        const keep: number[] = [];
        for (const t of this.startStamps) {
            if (now - t < SCAN_QUOTA_WINDOW_MS)
                keep.push(t);
        }
        this.startStamps = keep;
        if (keep.length >= SCAN_QUOTA_MAX && !force) {
            if (now - this.quotaDeniedLogAt > 30000) {
                this.quotaDeniedLogAt = now;
                Logger.add('[扫描] 30s 内已启动 ' + keep.length + ' 次 → 本轮跳过（自限配额，防被系统掐扫描）');
            }
            return false;
        }
        this.startStamps.push(now);
        return true;
    }
    /**
     * 持续扫描（快档）。已在跑就什么都不做。
     * ★ 2026-11-17：档位化 —— 与安卓 3.23.98 的三档同构（见 `ensureIdle` / `ensureSparse`）：
     *   · `ensureContinuous` = LOW_LATENCY（人车已认、正在判接近）
     *   · `ensureIdle`       = BALANCED（未认车，常驻不停）
     *   · `ensureSparse`     = LOW_POWER（已绑定但直连不 LIVE 且 15s 无本车帧 → 芯片级稀疏档）
     */
    ensureContinuous(onHit: ScanHitCallback): void {
        this.ensureTier(onHit, ble.ScanDuty.SCAN_MODE_LOW_LATENCY, 'continuous');
    }
    /** 未认车常驻省电档（安卓 `scanSettingsIdle`：BALANCED，一直扫不停，不再用 2s 窗口扫）。 */
    ensureIdle(onHit: ScanHitCallback): void {
        this.ensureTier(onHit, ble.ScanDuty.SCAN_MODE_BALANCED, 'idle');
    }
    /**
     * 已绑定 + 直连挂不上 + 15s 无本车帧 → 稀疏采样档（安卓 `scanSettingsOffload`：LOW_POWER）。
     *   安卓的依据：BALANCED 在 MIUI/HyperOS、EMUI 息屏后普遍被降到零；LOW_POWER 是"交给芯片扫"
     *   的档位（≈500ms 窗口 / 4.5s 间隔，命中才唤醒 AP），是"手机在兜里、屏幕黑着、人已到车边"
     *   唯一还能拿到帧的通道（27 个诊断包：息屏 5 分钟以上 connectGatt 成功率 0/67）。
     */
    ensureSparse(onHit: ScanHitCallback): void {
        this.ensureTier(onHit, ble.ScanDuty.SCAN_MODE_LOW_POWER, 'sparse');
    }
    /** 当前档位（日志/诊断用）。 */
    tierNow(): string { return this.tier; }
    /**
     * ★★★ 2026-11-17（建链优先）：**建链期间让扫描退场**。
     *
     * 现场证据（诊断包 diag-20261117-095109，车就在旁边 -60/-61/-65 dBm）：
     *   21 代 gen 全部只收到 `state=1(connecting)`，hilog 里 `GATTC State Change`
     *   从 `W4_CONN_ST` 直接跳到 `CANCEL_OPEN`，**`GATTC_CONN_ST` 出现 0 次** ——
     *   即连接请求发出去、ACL 从来没建成。
     * 与"11-16 那版能连上（`baseline-v30357`）"的**唯一结构性差异**：
     *   基线只在 LOW_LATENCY 快档 / 2s 窗口扫之间切换，而本轮对齐安卓 3.23.98 后，
     *   "已认车 + 直连不 LIVE + 15s 无本车帧"会切到 **LOW_POWER 稀疏档常驻**。
     *   LOW_POWER 是芯片侧低占空比（约 500ms 窗 / 4.5s 间隔），射频绝大部分时间在关，
     *   `connect()` 的交握窗口被扫描窗口挤掉，车机收不到/回不上 CONNECT_IND。
     *   安卓没有这个问题，因为它的 connectGatt 与扫描都交给同一个蓝牙栈排队；
     *   鸿蒙 `startBLEScan` 是进程级单例，两者抢的是同一段射频。
     *
     * 对策（也是安卓 3.16.64 的定案「按探针能不能连上决定扫不扫」）：
     *   发起建链前把扫描停掉，连上/放弃后再恢复。
     *
     * ★★★ 2026-11-22 已停用：本方法当前**没有调用方**。11-17 之后稀疏档已按 1116 口径撤回
     *   （未连时一律 LOW_LATENCY 常驻），连接交握不会再被低占空比窗口挤掉；安卓那边
     *   `connectGatt` 与扫描本来就是并行（9 分钟往返 4~16ms、扫描 3.6Hz 同时跑），
     *   所以「扫描与建链互斥」按对齐口径关掉。不要再接回调用点。
     */
    suspendForConnect(ms: number): void {
        this.connHoldUntil = Date.now() + ms;
        if (this.continuous) {
            this.continuous = false;
            this.teardownScan();
            Logger.add('⏸ 发起建链 → 扫描退场（' + Math.round(ms / 1000)
                + 's 内不扫，避免 LOW_POWER 稀疏档挤掉连接交握）');
        }
    }
    /** 建链结束（连上或放弃）→ 解除退场，主循环下一拍会把扫描起回来。 */
    resumeAfterConnect(why: string): void {
        if (this.connHoldUntil === 0)
            return;
        this.connHoldUntil = 0;
        Logger.add('▶ 建链结束（' + why + '）→ 恢复扫描');
    }
    private inConnHold(): boolean {
        return this.connHoldUntil > 0 && Date.now() < this.connHoldUntil;
    }
    /**
     * 档位切换：同档什么都不做；异档才重挂一次。
     * ⚠ 重挂要付一次扫描配额 —— 所以只在"档位真的变了"那一刻发生，不做每轮轮询式重挂。
     * ⚠ 2026-11-17：**额度不够时不停旧档**（安卓 `ensureContinuousScan` 同一口径：
     *   "停了却起不来等于空窗，宁可这轮还是旧档位"）。09:02:26 真机日志就是先拆后起、
     *   配额被拒，白白留了一段没有扫描的空窗。
     */
    private ensureTier(onHit: ScanHitCallback, duty: ble.ScanDuty, tier: string): void {
        // ★ 2026-11-17：建链退场期间不起扫（否则刚停就又被主循环拉起来，等于没停）
        if (this.inConnHold()) {
            return;
        }
        if (this.continuous && this.tier === tier) {
            return;
        }
        if (this.continuous) {
            if (!this.reserveStart(false)) {
                return;
            }
            this.teardownScan();
            this.startScan(onHit, false, duty, tier, true);
            return;
        }
        this.startScan(onHit, false, duty, tier);
    }
    /**
     * ★ 3.06.27：起扫描的统一出口 —— 先带 BLE5 扩展广播，失败退回传统广播。
     *
     * 为什么值得试：BLE5 车机（新车型）只发扩展广播；只开传统扫描会"一帧都收不到"，
     * 现象与"车机没广播"完全一样，最难查。安卓 3.24.67 已把扩展广播默认开启。
     */
    private startBleScan(filters: Array<ble.ScanFilter>, duty: ble.ScanDuty): void {
        if (!this.extFallback) {
            const ext: ble.ScanOptions = { dutyMode: duty, isExtended: true };
            try {
                ble.startBLEScan(filters, ext);
                if (!this.extOk) {
                    this.extOk = true;
                    Logger.add('[扫描] 已开启 BLE5 扩展广播（isExtended，传统广播照样上报）');
                }
                return;
            }
            catch (e) {
                this.extFallback = true;
                Logger.add('[扫描] 本机不支持扩展广播扫描 → 退回传统广播：' + (e as Error).message);
            }
        }
        const plain: ble.ScanOptions = { dutyMode: duty };
        ble.startBLEScan(filters, plain);
    }
    private startScan(onHit: ScanHitCallback, force: boolean, duty: ble.ScanDuty = ble.ScanDuty.SCAN_MODE_LOW_LATENCY, tier: string = 'continuous', quotaAlreadyReserved: boolean = false): void {
        if (this.continuous)
            return;
        this.onHit = onHit;
        if (!quotaAlreadyReserved && !this.reserveStart(force))
            return;
        try {
            this.scanCallback = this.buildCallback();
            ble.on('BLEDeviceFind', this.scanCallback);
            this.startBleScan(this.buildFilters(), duty);
            this.continuous = true;
            this.scanRegistered = true;
            this.mode = 'continuous';
            this.tier = tier;
            this.lastScanStartAt = Date.now();
            // ★ 2026-11-22：零本车命中的时钟**只在这里起一次**，不随看门狗重建归零 ——
            //   否则扫描被反复重建时 carIdle 永远攒不到 60s，自愈等于没有。
            if (this.carHitClockAt === 0)
                this.carHitClockAt = Date.now();
            this.lastFailLogAt = 0;
            // 三种档位的日志各自成句，与安卓 `ensureContinuousScan` 的三行起法一一对应。
            const tierTxt: string = tier === 'idle'
                ? '⚡ 未认车 → 常驻省电档扫描（BALANCED，一直扫不停）'
                : (tier === 'sparse'
                    ? '🫧 稀疏采样档扫描（LOW_POWER，芯片 offload 可执行 —— 息屏仍投递）'
                    : '⚡ 检测到信号 → 切持续扫描（LOW_LATENCY）');
            Logger.add(tierTxt + '·过滤=' + this.filterKind);
        }
        catch (e) {
            // ★ 2026-10-19（对齐上游 v60.2）：on 注册成功但 startBLEScan 失败 → 必须摘掉刚挂上的回调。
            //   否则主循环每 0.5s 重试一次就多挂一个 BLEDeviceFind 回调，泄漏只增不减
            //   —— 蓝牙被关掉时最典型：回调栈越堆越多，开回蓝牙后同一帧会被处理 N 次。
            if (this.scanCallback !== null) {
                try {
                    ble.off('BLEDeviceFind', this.scanCallback);
                }
                catch (e2) {
                    /* ble.on 本身失败时回调没挂上，off 抛错忽略 */
                }
                this.scanCallback = null;
                this.scanRegistered = false;
            }
            // ★ v35：失败日志 10s 去重——蓝牙关闭时主循环每 0.5s 重试一次，
            //   20:33 实测每 250ms 刷一条"Bluetooth disabled"淹没整个日志。
            const msg: string = (e as Error).message;
            if (Date.now() - this.lastFailLogAt > 10000) {
                this.lastFailLogAt = Date.now();
                Logger.add('持续扫描启动失败（10s 内不重复报）：' + msg);
            }
        }
    }
    /** 退出持续扫描（连接建立后调用）。 */
    stopContinuous(): void {
        if (!this.continuous)
            return;
        // ★ 2026-11-16（信标移植）：信标判据要靠这条扫描收数 —— 安卓为此专门挂了"常驻后台扫描"，
        //   鸿蒙 `startBLEScan` 是全局单例（两路同时开会后一次覆盖前一次），所以这里**不另起一路**，
        //   而是让同一条扫描在「信标需要」时继续跑（全量 + 软件过滤，见 buildFilters/buildCallback）。
        //   代价：信标开着时，连接建立后扫描也不再停 ⇒ 功耗高于原策略；关掉信标判据即恢复原行为。
        if (BeaconSense.needScan()) {
            Logger.add('⏸ 已连接，但「信标」需要继续收数 → 保持扫描（全量 + 软件过滤）');
            return;
        }
        this.continuous = false;
        this.teardownScan();
        Logger.add('⏸ 信号已丢失 → 退出持续扫描');
    }
    /**
     * ★ 用户正在挑设备时的强制持续扫。
     *
     * 为什么要单独一个方法：未绑定车机时主循环只跑**低功耗窗口扫**
     * （扫 2s 歇 6s），用户点开「附近设备」很可能正好落在间歇期 ——
     * 列表空着，看起来像"扫不到设备"，实际是**根本没在扫**。
     * 这里强制切LOW_LATENCY 持续扫，让设备源源不断进来。
     *
     * 退出挑设备时用 stopContinuous()；若随后又有连接建立，
     * 主循环的 `gatt.isConnected()` 分支会自然接管，无需额外恢复。
     */
    forceDiscoveryScan(onHit: ScanHitCallback): void {
        if (this.windowBusy) {
            // 窗口扫正在进行，等它自然收尾（它结束时会 teardown）
            Logger.add('[扫描] 窗口扫进行中 → 等它结束再切持续扫');
            const t = setTimeout(() => {
                this.forceDiscoveryScan(onHit);
            }, 2200);
            return;
        }
        if (this.continuous) {
            // ★ 2026-10-21：即使已在持续扫，挑设备模式也要解除 MAC 过滤，
            //   否则绑定状态下打开设备列表永远只有本车一台。
            this.unfiltered = true;
            this.rebuildWithCurrentFilter(onHit);
            return;
        }
        Logger.add('[扫描] ▶ 用户挑设备 → 强制持续扫（全量，不按绑定 MAC 过滤）');
        this.unfiltered = true;
        this.startScan(onHit, true);
        // 持续扫日志文案区分开，免得把"用户主动挑设备"误读成"检测到信号"
        this.mode = 'continuous';
    }
    /**
     * ★ 2026-11-16（B1）信标看门狗用：**强制重建这一路扫描**（绕开 30s 启动配额）。
     *   安卓 `InCarProbe` L688-704 的做法是「90s 零回调就重建一路后台扫描」，
     *   本端只有一路扫描，所以重建就是 stop + start 一次。
     *   返回 true = 重建后确实又跑起来了（看门狗据此累计"连续重建次数"）。
     */
    restartForBeacon(): boolean {
        // ★ 2026-11-17：重建要**保持原档位**——看门狗在稀疏档/未认车档重建时若跌回 LOW_LATENCY，
        //   主循环下一轮又会判定档位不符再拆一次，白白多付一次 30s 启动配额。
        const keepTier: string = this.tier.length > 0 ? this.tier : 'continuous';
        this.continuous = false;
        this.teardownScan();
        const cb: ScanHitCallback = this.onHit !== null ? this.onHit :
            (_d: string, _r: number): void => { };
        this.startScan(cb, true, this.dutyOfTier(keepTier), keepTier);
        this.mode = 'continuous';
        return this.continuous;
    }
    private dutyOfTier(tier: string): ble.ScanDuty {
        if (tier === 'idle')
            return ble.ScanDuty.SCAN_MODE_BALANCED;
        if (tier === 'sparse')
            return ble.ScanDuty.SCAN_MODE_LOW_POWER;
        return ble.ScanDuty.SCAN_MODE_LOW_LATENCY;
    }
    /** ★ 2026-10-21：换过滤器后需要 stop+start 才生效 —— 原地重建一次扫描注册。 */
    private rebuildWithCurrentFilter(onHit: ScanHitCallback): void {
        const keepTier: string = this.tier.length > 0 ? this.tier : 'continuous';
        this.teardownScan();
        this.startScan(onHit, true, this.dutyOfTier(keepTier), keepTier);
        this.mode = 'continuous';
        Logger.add('[扫描] 已解除 MAC 过滤 → 重建扫描（全量收包）');
    }
    /** 挑设备结束：回到省电模式（交回主循环调度）。 */
    endDiscoveryScan(): void {
        if (!this.continuous) {
            this.unfiltered = false;
            return;
        }
        this.unfiltered = false;
        this.teardownScan();
        Logger.add('[扫描]■ 挑设备结束 → 交回主循环（恢复按绑定 MAC 过滤）');
    }
    private teardownScan(): void {
        try {
            ble.stopBLEScan();
        }
        catch (e) {
            /* ignore */
        }
        if (this.scanCallback) {
            try {
                ble.off('BLEDeviceFind', this.scanCallback);
            }
            catch (e) {
                /* ignore */
            }
            this.scanCallback = null;
        }
        this.scanRegistered = false;
        this.tier = '';
        if (this.continuous)
            this.continuous = false;
        if (!this.windowBusy)
            this.mode = 'idle';
    }
    /**
     * 低功耗窗口扫（人车分离时用）。
     *
     * ⚠ 重入保护：主循环是 0.5s 一轮，而窗口扫本身要跑 durationMs(默认 2s)。
     *   没有这把锁的话会并发起 4 个窗口扫，彼此 teardown 时覆盖掉 this.scanCallback，
     *   导致 ble.off 注销的是别人的回调 → BLEDeviceFind 回调泄漏（日志里 "N callback left" 只增不减），
     *   并且扫描被反复 StartScan/StopScan，功耗反而最高。
     */
    async lowPowerWindowScan(onHit: ScanHitCallback, durationMs: number = 2000): Promise<void> {
        if (this.windowBusy)
            return;
        // ★ 1.74：窗口扫也走配额。被拒时**不挂回调、不动 windowBusy**，
        //   只把节奏点往前推（调用方按 lastWindowScanEndAt 排下一轮），下一轮自然重试。
        if (!this.reserveStart(false)) {
            this.lastWindowScanEndAt = Date.now();
            return;
        }
        this.windowBusy = true;
        try {
            this.stopContinuous();
            this.onHit = onHit;
            this.scanCallback = this.buildCallback();
            ble.on('BLEDeviceFind', this.scanCallback);
            this.startBleScan(this.buildFilters(), ble.ScanDuty.SCAN_MODE_LOW_POWER);
            this.lastScanStartAt = Date.now();
            this.mode = 'window';
            await new Promise<void>((resolve: () => void) => {
                setTimeout(() => {
                    resolve();
                }, durationMs);
            });
        }
        catch (e) {
            Logger.add('低功耗窗口扫异常：' + (e as Error).message);
        }
        this.teardownScan();
        this.lastWindowScanEndAt = Date.now();
        this.windowBusy = false;
    }
    /** 强制重建扫描注册（系统掐断后调用）。 */
    restart(onHit: ScanHitCallback): void {
        const now = Date.now();
        if (now - this.lastScanRebuildAt < SCAN_REBUILD_MIN_GAP_MS)
            return;
        // ★★★ 2026-11-22（第 2 条改动）：命中自愈按**本车帧**计时，逻辑见 `checkCarHitSelfHeal`。
        //   这里保留一次调用（重建前后各评估一次，幂等），主循环每 0.5s 也会调一次。
        this.checkCarHitSelfHeal();
        // ★ 1.74：先申请配额再拆 —— 拆了又起不来会白丢一段时间扫描。
        //   预热判据用完即清，避免车不在身边时每轮看门狗都判"卡住"。
        if (!this.reserveStart(true))
            return;
        this.lastScanRebuildAt = now;
        this.warmupAt = 0;
        // ★ 2026-11-17：重建保持原档位。看门狗在稀疏档重建时若跌回 LOW_LATENCY，
        //   主循环下一轮就判"档位不符"再拆一次 —— 一次自愈要付两次 30s 配额。
        const keepTier: string = this.tier.length > 0 ? this.tier : 'continuous';
        this.teardownScan();
        Logger.add('扫描器疑似被系统停掉 → 强制重建扫描');
        // quotaAlreadyReserved=true：上面刚 reserveStart 过，这里不能再记一笔
        // （否则一次自愈吃两格 30s 配额，真机日志里已经撞到「30s 内已启动 4 次」）。
        this.startScan(onHit, true, this.dutyOfTier(keepTier), keepTier, true);
    }
}
