import { ProximityConfig } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityConfig&";
import { PocketSense } from "@normalized:N&&&entry/src/main/ets/proximity/PocketSense&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Forensics } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
/**
 * ★ 重点：RSSI 邻近判定引擎（v53 重写信号处理层，状态机骨架沿用 v51）。
 *
 * ── v53 改了什么（每条都有依据，见《方案 v53》§1.2）──────────────────────
 *  ① 补 **EMA**（α=0.4）：此前只有中值窗口，缺最后一级平滑。
 *     Springer 10.1007/s44430-026-00041-5（13 组真机）证明
 *     「中值 → EMA」能把反射尖峰压掉，同时 α=0.4 不牺牲响应速度。
 *  ② near/far/weak **统一用 EMA 判据**（此前 near 用 rawConn、far 用 med，
 *     同一判定两套口径，阈值附近自相矛盾）。
 *  ③ **自适应有效下界**：floor = median(90s 可读样本) - 12dB，夹在 [-100,-80]。
 *     地下车库比露天低 15-25dB，固定 -95 在车库等于「永远无效」。
 *  ④ **消除 [-94,-81] 判定死区**：旧代码 `med===MIN_SAFE_INTEGER → return`
 *     会让这个区间既不解锁也不锁车。v53 改为「用最后可信值 + 超时收敛」。
 *  ⑤ **锁车改概率窗口**：12 轮窗口内 ≥10 轮判远才锁（抗反射尖峰）。
 *  ⑥ **BOOTSTRAP 态**：解决"云端车况拉不到 → UNKNOWN 永久吸收 → 永不锁也不解"。
 *     从未见过 NEAR 时进 BOOTSTRAP，允许在**三条件同时成立**下判远锁车。
 *  ⑦ **actionBusy 改为"仅冻结 FAR 推进"**：控车占用期 RSSI 不可信，
 *     但占用期读到的样本仍进中值/EMA（否则窗口被清空，结束后要重新攒）。
 *
 * ── v53.1 冒烟审查修复 ──────────────────────────────────────────────────
 *  A（P0）**陈旧信号不得产生判定**：断连后 EMA 冻结在断连前的值，旧版会拿
 *     这个冻结值继续喂 nearStreak，把 FAR 拉回 NEAR 误解锁，并与 §① 失联
 *     判远形成解锁/锁车乒乓。现在判定输入必须来自本轮新鲜证据（usable/readable），
 *     无新鲜证据的轮不产生任何 streak，锁车只能靠 §① 失联超时（真实连接证据）。
 *  B（P1）**busy 期窗口双计修复**：旧版 §② 在 busy 期间照常推窗，结束后又把
 *     busyFarHits 追加进 farWindowHits —— 双计会让动作刚结束就满足窗口提前锁车。
 *     busyFarHits 机制整体删除（窗口从未被清空，无需补偿）。
 *
 * 数据源 = GATT 连接态 RSSI（GattProbe 提供），不再读广播。
 */
export enum ProxState {
    NEAR = "near",
    FAR = "far",
    UNKNOWN = "unknown",
    /** ★ v53 新增：冷启动、没有任何历史依据时的降级态。
     *  可判 FAR（需三条件），可判 NEAR（同样三条件），但不参与"曾经靠近过"的假设。 */
    BOOTSTRAP = "bootstrap"
}
/** ★ v54：趋势窗采样点（EMA 轨迹，用于斜率判定）。 */
interface TrendPt {
    t: number;
    v: number;
}
/** 每轮喂给引擎的输入。 */
export interface ProximityInput {
    connected: boolean; // GattProbe 是否连上
    connRssi: number; // 连接态 RSSI（无效时 = ProximityConfig.RSSI_INVALID）
    /**
     * ★★★ 2026-11-15：这一条 `connRssi` 对应的**采样时刻**（GattProbe 每 RSSI_POLL_MS 读一次）。
     *   主循环 250ms 一拍、采样 500ms 一次 ⇒ 没有它就等于**同一个样本被喂两遍**，
     *   等效 α 从 0.2 变成 0.36、波形步长翻倍（见 2026-11-15 顺滑度分析）。0/缺省 = 不判重。
     */
    connSampleAt?: number;
    lastAliveAt: number; // GattProbe 最近一次读回**可用** RSSI 的时刻（0 = 从未）
    actionBusy: boolean; // 控车执行中 → 冻结 FAR 推进
    enterThreshold: number; // 进入(解锁)阈值
    exitThreshold: number; // 离开(锁车)阈值
    roundGapMs: number; // 本轮距上一轮的时间（冻结检测用）
    /**
     * ★ v53：Preferences.debounceN() —— 此前是死配置（UI 能调、引擎不读）。
     * 可选是为了不破坏既有调用点（RssiRecorder 回放等），缺省时引擎用Config 默认值。
     */
    nearConfirm?: number;
    farConfirm?: number;
    /**
     * ★ 2026-10-26：锁车概率窗口命中数（最近 24 轮内命中几次即判远离，默认 15）。
     * 与「连续 farConfirm 轮」是 OR 关系：两者先到先算。不传则行为与原常量完全一致。
     */
    farWindowHits?: number;
    /** ★ v53：最近一次收到车机下行帧的时刻（0 = 从未）。BOOTSTRAP 判远的三条件之一。 */
    lastFrameAt?: number;
    /** ★ v53：是否有控车正在执行（BOOTSTRAP 判远的三条件之一）。 */
    pendingAction?: boolean;
    /**
     * ★ 3.06.26（对齐安卓 3.24.39「恢复直通」的护栏）：此刻**是否有证据表明人在车内**。
     *
     * 安卓原文：「… → 不启用恢复直通：人在车里信号恒在解锁线上方，直通会误解锁并布防拉门」。
     * 本端由 `BleDaemon` 把「车内抑制（充电 / 媒体 / WiFi 证据）」与「信标判在车内」合成一条
     * 传进来（与自动动作那两道 gate 同一口径）。缺省 false = 没有证据，按安卓默认启用直通。
     */
    inCar?: boolean;
}
export class ProximityEngine {
    currentState: ProxState = ProxState.UNKNOWN;
    lastRssi: number = -100;
    lastRssiAvg: number = Number.NaN;
    /** ★ v53：EMA 平滑值（真正用于判定的主值）。 */
    lastSmooth: number = Number.NaN;
    /** ★ v53：当前自适应有效下界（供 UI 与取证看）。 */
    lastFloor: number = ProximityConfig.RSSI_VALID_MIN;
    proximity: string = '安全区域';
    nearStreak: number = 0;
    farStreak: number = 0;
    handshakeVerified: boolean = false;
    /** ★ v53：概率窗口内的"判远"命中数。 */
    farWindowHits: number = 0;
    /** ★ v53 修正：真正的滑动窗口（12 位，1=判远 0=其他）。v53 初版只累加不清窗，
     *  等于退化成「累计 10 次判远就锁」，20 轮远离必然打满 12，尖峰完全没被抑制。 */
    private farWindow: boolean[] = [];
    /** ★ v53：BOOTSTRAP 判远连续计数。 */
    bootstrapFarStreak: number = 0;
    /** 靠近 → 解锁；远离 → 锁车。由守护注入实际动作（蓝牙直控优先 → 云端兜底）。 */
    onNear?: () => void;
    onFar?: () => void;
    /**
     * ★ 2026-10-31（用户：「操作日志中每次因为蓝牙信号触发执行的阈值显示在最后」）：
     * 最近一次**判定达成**时刻的触发信号值（EMA 取整，0 = 无有效值）。
     * 在 >>> 靠近 / >>> 远离 落笔的同一瞬间写入 —— autoAction 紧随其后读它，
     * 把这个值写进控车台账（CmdLogEntry.rssi），操作日志详情尾部就能显示
     * 「… · 4.6s · 信号-83dBm」，事后复盘一眼看出这次动作是被哪个信号值触发的。
     * 注意：只在 onNear/onFar 触发前更新；BOOTSTRAP→NEAR 等不触发动作的迁移不动它。
     */
    lastTriggerEma: number = 0;
    /**
     * ★ 2026-11-04（用户：「工作日志中的自动·走近/自动·离开行的末尾加入执行动作时的阈值」）：
     * 与 lastTriggerEma 同一瞬间落笔的**当次判定所用阈值**（用户可在设置里改邻近判定，
     * 阈值会随配置变化，事后复盘必须知道当时用的是哪一档，不能用当前值代替）。
     * 0 = 尚未触发过。
     */
    lastTriggerEnter: number = 0;
    lastTriggerExit: number = 0;
    /** 本轮 tick 实际生效的阈值（transitFar 内取用，避免把局部变量一路透传）。 */
    private curEnterThr: number = 0;
    private curExitThr: number = 0;
    /** ★ 3.06.26（恢复直通，对齐安卓 3.24.39）：采样"真停"后重新开始收数的时刻（0 = 无窗口）。 */
    private restoreAt: number = 0;
    private connWindow: number[] = [];
    /** ★ 2026-11-15：最近一次喂进滤器的**物理样本时刻**（去重：同一样本只喂一次）。 */
    private lastFedSampleAt: number = 0;
    /** ★ 2026-11-15：上一轮的中位数（无新样本时复用，供显示/口袋学习，不参与判定）。 */
    private lastMed: number = Number.NaN;
    /** ★ 2026-11-15：回归窗（安卓 `prox.regWindow`，默认 12 点原始样本，供野值判据）。 */
    private regWin: Array<TrendPt> = [];
    /** ★ 2026-11-15：连续野值计数（安卓 `prox.maxReject`，达上限强制接受并清窗）。 */
    private rejCount: number = 0;
    /** ★ 2026-11-15：上一次喂滤器的时刻（断流超 FEED_STALE_MS 整条链作废）。 */
    private lastFeedAt: number = 0;
    /** ★ 2026-11-15：判定值历史（最近 3 个 EMA，供曲率 d2 与单步跳变）。 */
    private emaHist: number[] = [];
    private floorWindow: number[] = [];
    private ema: number = Number.NaN;
    /** ★ 2026-10-17：波形净化链的状态（抗干扰 → 突变过滤 → 曲率平滑）。 */
    private stepPrev: number = Number.NaN;
    private curvPrev: number = Number.NaN;
    private curvPrev2: number = Number.NaN;
    /** 本轮弯折（dB，二阶差分绝对值）；无样本时 NaN。 */
    private curvNow: number = Number.NaN;
    /** 抗干扰连续越限计数：两帧对不上且持续越限 → 达 ESCAPE_ROUNDS 后强制放行。 */
    private outlierStreak: number = 0;
    /**
     * ★ fix116「先疑后验」挂起槽：首个越限样本**先不判死**，记下来等下一帧定夺。
     *   下一帧停在同一电平 ⇒ 真台阶（人真的走近/走远，重播种放行）；
     *   下一帧回到中值附近 ⇒ 一次性脉冲（两帧一起丢）。
     *   旧实现是"越限即丢 + 连续 4 轮才放行"，而中值窗只装已放行的样本 ⇒ 基准永不更新，
     *   真实走动（每米 10~15dB）必然被压 1.3~1.5s，正是 11:35 那次误判的直接推手。
     */
    private pendingOutlier: number = Number.NaN;
    /** 挂起样本相对当时中值的偏差（带符号，用于判断方向是否反转）。 */
    private pendingOutlierDev: number = 0;
    private pendingOutlierAt: number = 0;
    private lastSeenAt: number = 0;
    /** ★ v53：最后一个可用样本（-99..-1），用于死区兜底判定。 */
    private lastUsableRssi: number = Number.NaN;
    private lastUsableAt: number = 0;
    private inHysteresis: boolean = false;
    /** ★ v54：EMA 轨迹窗（TREND_WINDOW_MS），斜率判定数据源。 */
    private trendWin: TrendPt[] = [];
    /**
     * ★ v54 → ★ 2026-11-10 改口径：**本轮判近时的 EMA**（plunge 守卫的基准）。
     *
     *   旧实现只在 EMA ≥ STRONG_NEAR_RSSI（-65）时才记基准，于是「在 -69~-77 成立
     *   的解附近」这类最常见场景**压根没装守卫** —— 今日 app.log 里 08:28:50 那次
     *   骤降守卫（-61→-87）是唯一一次真正装上的，其余 10 次车内误锁全都没有基准。
     *   现在改为：**每次判近（UNKNOWN/BOOTSTRAP/FAR → NEAR）成功的那一刻**，把当轮
     *   EMA 记成基准；离开 NEAR（transitFar）即作废。这样无论解锁是用 -60 还是 -77
     *   成立的，都能对着"人贴在车边时的真实电平"去量骤降。
     */
    private nearAnchorVal: number = Number.NaN;
    private nearAnchorAt: number = 0;
    /** ★ v54：车内骤降守卫挂起截止时刻（0 = 未挂起）。挂起期内**任何**判远都不兑现。 */
    private plungeHoldUntil: number = 0;
    /**
     * ★★★ 2026-11-24（用户：「只做 1」/ 08:02 误触发复盘）：
     *   **挂起期内的最低点**（NaN = 本次挂起还没采样）。
     *   挂起不再是"压 10 秒然后无条件放行"，而是拿它当分辨基准：
     *     · 回升 ≥ PLUNGE_RISE_DB 且越过车内电平线 ⇒ 判入车（本次不锁）
     *     · 继续跌 ≥ PLUNGE_CONTINUE_DB ⇒ 判真走远（立即放行）
     */
    private plungeLow: number = Number.NaN;
    /**
     * ★★★ 2026-11-24：**判入车静默截止时刻**（0 = 不在静默）。
     *
     *   08:02 那次的关键不只是锚点过期 —— 就算把锚点救回来、挂起满 10s 无条件放行，
     *   08:02:17 信号已经回到 -70，08:02:19 照样会锁出去。所以"入车"必须有一个
     *   持续到信号回到近场（或确实继续下跌）为止的静默期，不能只压 10 秒。
     */
    private carSeatUntil: number = 0;
    /** 判入车静默期内的最低点（解除判据"继续跌"用）。 */
    private carSeatLow: number = Number.NaN;
    /**
     * ★ 2026-11-10（用户：「动作结束结算期 8s」）：结算期截止时刻（0 = 不在结算期）。
     *   动作（解锁/锁车）结束那一刻由守护调用 settleAfterAction() 写入。
     *   结算期内的处理：farStreak / 概率窗口 / BOOTSTRAP 判远计数一律清零，
     *   失联超时、窗口命中、快速兜底**都不产生判远迁移**（样本与 EMA 照常推进）。
     *   由来见 BleDaemon.endAction 的注释（11:07:56 解锁 → 11:07:58 上锁，只隔 2 秒）。
     */
    private settleUntil: number = 0;
    /**
     * ★ 2026-11-13（P0-1「解冻快启动」）：解冻放宽窗口的截止时刻（0 = 不在窗口内）。
     *   见 ProximityConfig.THAW_RELAX_DB 注释 —— 窗口内进入阈值统一放宽，
     *   离开阈值**不动**。
     */
    private thawRelaxUntil: number = 0;
    /**
     * ★ 2026-11-13（① 归位直通，对齐安卓 3.20.39）：最近一次「FAR 态下净化值
     *   重新回到进入阈值」的时刻（0 = 没有有效归位）。窗口见
     *   ProximityConfig.RELOCATE_WINDOW_MS。transitFar 时保留（归位窗口跨状态存活），
     *   只有 reset 与真正兑现解锁后才清。
     */
    private relocatedAt: number = 0;
    /** ★ 2026-11-13（③）：净跌不足的日志限流（每 10s 一条，防每轮刷屏）。 */
    private dropGateLogAt: number = 0;
    /**
     * ★ 2026-11-15（用户「F2 与安卓对齐」）：**上一次判定值**（进门前的 EMA）。
     *   安卓的解锁是「平滑上穿事件」（v1 < 阈值 且 现值 ≥ 阈值），不是"到了就开"。
     *   本端记下上一拍，用于跨线事件判定（见 §⑤）。
     */
    private emaPrev: number = Number.NaN;
    /**
     * ★ 2026-11-15（用户「G5 与安卓对齐」）：**建锁车确认窗那一刻**的净化值。
     *   回升作废判据的基准（安卓 `farBaseJudged`），窗清空 / 状态迁移即作废。
     */
    private farBaseJudged: number = Number.NaN;
    /** ★ 2026-11-15（用户「G6 与安卓对齐」）：断联静默起点（0 = 当前不静默）。 */
    private silentSinceAt: number = 0;
    /** ★ 2026-11-15：上次断联判锁时刻（30s 节流，对齐安卓 `silentLockAt`）。 */
    private lastSilentLockAt: number = 0;
    /**
     * ★ 3.06.90：净化值「连续趴在离开阈值下方」的起点（趁链路还在的提前锁车用）。
     * 只要有一拍回到阈值上方、或读数不可用、或不在 NEAR，就清零。
     */
    private earlyFarSinceAt: number = 0;
    private lastEarlyLockAt: number = 0;
    /** ★ 2026-11-15：**最后一帧的读数**（不论强弱）与其到达时刻 —— 断联线判据用。 */
    private lastFrameDb: number = Number.NaN;
    private lastFrameDbAt: number = 0;
    // ★★★ 2026-11-15（用户「F5 与安卓对齐」）：**空窗保护**（安卓 `frameAfterGap` /
    //   `inGapRecovery`，GAP_RECOVER_MS=3000）。
    //   安卓实证（测试车16 13:02:58~13:03:04 零帧 7s → 首帧 -57（相对断前 -85 跳 28dB）
    //   → 第二帧 -72，跨步只 4dB ⇒「平滑上穿 -73」成立 → 误开门）：
    //     · 空窗后的**第一帧**不参与上穿判定；
    //     · 而且只拦首帧不够 —— 恢复后 3s 整段不判解锁，等信号自己站稳。
    //   本端旧版是反着的（解冻后进入阈值**放宽** 3dB/2s），等于帮误判开门，本次整段替换。
    /** 上一「新样本」帧的时刻（0 = 还没收到过）。 */
    private lastNewFrameAt: number = 0;
    /** 新帧平均间隔（ms，只在正常帧上更新；空窗帧会把均值带偏，反而放过下一次空窗）。 */
    private avgFrameGapMs: number = 0;
    /** 空窗恢复观察期的起点（0 = 不在观察期）。 */
    private gapRecoverAt: number = 0;
    /**
     * ★ 3.06.14（对齐安卓 3.24.41）：本次链路「刚连上」的时刻。
     *   连上后 4s 内的读数还没沉淀，**不许用来建远离确认窗**（防「刚连上就锁车」）。
     */
    private linkUpAt: number = 0;
    /** 上一拍 connected（用来识别 false→true 的连上沿）。 */
    private lastConnected: boolean = false;
    get lastSeenAtValue(): number { return this.lastSeenAt; }
    get hysteresis(): boolean { return this.inHysteresis; }
    /** ★ v54：当前趋势斜率（dB/s，正=信号增强）。样本不足返回 NaN。 */
    get currentSlope(): number { return this.slope(); }
    /**
     * ★ 2026-11-10（用户：「保留立即熄火，②收紧成 READY 且 BLE 连着且最近可用 RSSI
     *   不弱于离开阈值」）：熄火硬闸②的取数口 —— 「最近一次可用读数」。
     *
     *   返回**平滑值 EMA**（与锁车判定同源，`exitThreshold` 也是拿它比的），
     *   只有在 EMA 尚未建立（刚连上第一帧之前）时才回落到最近一次可用原始读数。
     *   -100 = 从未取到过可用样本。
     *
     *   ⚠ 为什么不直接用原始 `lastUsableRssi`：单帧毛刺（-70 的尖峰）会让硬闸②
     *     误判「人还在车里」而跳过熄火，把一辆真该熄火的车留着 —— 宁可多熄一次。
     *   ⚠ 新鲜度不在这里判：配 `sampleAgeSec()` 一起用（调用方要求 ≤60s），
     *     否则断开后残留的旧 EMA 会被当成实时读数。
     */
    recentRssi(): number {
        if (isFinite(this.lastSmooth)) {
            return this.lastSmooth;
        }
        return isFinite(this.lastUsableRssi) ? this.lastUsableRssi : -100;
    }
    /**
     * ★ 2026-11-10：当前生效的离开阈值（已经过自适应下界与口袋补偿修正，0 = 本轮还没算）。
     * 熄火硬闸②拿它当「近区」的分界线 —— 信号仍在它之上说明人没走远。
     */
    exitThresholdValue(): number {
        return this.curExitThr;
    }
    /**
     * ★ fix94：距最近一次「可用样本」多少秒（-1 = 从未取到）。
     * 蓝牙页信号格据此判断 rssiFilt 是新鲜读数还是上一轮残留 ——
     * 旧版不分青红皂白都显示，车机断流后仍挂着一个化石值，看着像实时。
     */
    sampleAgeSec(): number {
        if (this.lastUsableAt <= 0) {
            return -1;
        }
        return Math.floor((Date.now() - this.lastUsableAt) / 1000);
    }
    reset(): void {
        this.currentState = ProxState.UNKNOWN;
        this.lastRssi = -100;
        this.lastRssiAvg = Number.NaN;
        this.lastSmooth = Number.NaN;
        this.lastFloor = ProximityConfig.RSSI_VALID_MIN;
        this.proximity = '安全区域';
        this.nearStreak = 0;
        this.farStreak = 0;
        this.farWindowHits = 0;
        this.farWindow = [];
        this.bootstrapFarStreak = 0;
        this.handshakeVerified = false;
        this.connWindow = [];
        this.floorWindow = [];
        this.ema = Number.NaN;
        this.stepPrev = Number.NaN;
        this.curvPrev = Number.NaN;
        this.curvPrev2 = Number.NaN;
        this.curvNow = Number.NaN;
        this.outlierStreak = 0;
        this.pendingOutlier = Number.NaN;
        this.pendingOutlierDev = 0;
        this.pendingOutlierAt = 0;
        // ★ 2026-11-15：回归窗/去重/判定值历史一并清空（否则重连后第一帧会被旧窗外推成野值）
        this.regWin = [];
        this.rejCount = 0;
        this.emaHist = [];
        this.lastFeedAt = 0;
        this.lastFedSampleAt = 0;
        this.lastMed = Number.NaN;
        this.lastSeenAt = 0;
        this.lastUsableRssi = Number.NaN;
        this.lastUsableAt = 0;
        this.inHysteresis = false;
        this.trendWin = [];
        this.nearAnchorVal = Number.NaN;
        this.nearAnchorAt = 0;
        this.plungeHoldUntil = 0;
        this.plungeLow = Number.NaN;
        this.carSeatUntil = 0;
        this.carSeatLow = Number.NaN;
        this.settleUntil = 0;
        this.thawRelaxUntil = 0;
        this.relocatedAt = 0;
    }
    /**
     * ★ 2026-11-10（用户：「动作结束『结算期』8s：清空 farStreak/窗口，期间不产生 far 迁移」）。
     *
     * 由守护在每次自动动作**结束**时调用（BleDaemon.endAction）。
     *
     * 为什么需要：控车占用期（v53）只冻结"动作推进"，样本与概率窗口照常累积 ——
     * 解锁下发那 5~6 秒里，人还站在车边、信号却因为身体遮挡/口袋补偿回落，
     * far 证据已经攒满；占用一释放就立刻兑现成上锁。今日 11:07:56 解锁 → 11:07:58 上锁
     * （2 秒）、09:22:30 → 09:22:35（5 秒）、13:29:34 → 13:29:43（9 秒）全是这条路径。
     *
     * 现在：动作一结束就把判远证据清空，并进入 ms 长（默认 8s）的结算期 ——
     * 期间样本/EMA 继续推进，但**不产生任何判远迁移**（含失联超时路径）。
     * 真实走远只是晚 8s 锁车；期间判远证据会继续累积，结算结束即刻补锁。
     *
     * @param ms 结算期长度（毫秒）；<=0 表示只清证据、不设窗口
     */
    settleAfterAction(ms: number): void {
        const now = Date.now();
        const hadStreak: number = this.farStreak;
        const hadHits: number = this.farWindowHits;
        this.farStreak = 0;
        this.nearStreak = 0;
        this.farWindowHits = 0;
        this.farWindow = [];
        this.bootstrapFarStreak = 0;
        if (ms > 0) {
            this.settleUntil = now + ms;
        }
        if (hadStreak + hadHits > 0) {
            Logger.add('[邻近] 动作结束 → 清空判远证据（farStreak=' + hadStreak + '、窗口 ' +
                hadHits + '），结算期 ' + Math.round(ms / 1000) + 's 内不判远');
        }
    }
    /** 是否处于动作结束后的结算期。 */
    private settling(now: number): boolean {
        return this.settleUntil > 0 && now < this.settleUntil;
    }
    /** 记下「本轮判近」的 EMA 作为骤降基准（见 nearAnchorVal 注释）。 */
    private noteNearAnchor(now: number): void {
        if (isNaN(this.ema) || !isFinite(this.ema)) {
            return;
        }
        this.nearAnchorVal = this.ema;
        this.nearAnchorAt = now;
    }
    /**
     * ⚠ **仅供自检 / 回放**：把所有"按现实时间到期"的窗口整体前移 ms 毫秒。
     *
     * 引擎里三个时间窗（结算期 settleUntil、骤降挂起 plungeHoldUntil、判近基准
     * nearAnchorAt）都基于 Date.now()，自检用例在几毫秒内跑完几十轮，无法等真实
     * 时间流逝 —— 需要"挂起到期后能否补锁"这类断言时用本方法模拟时间过去。
     * 生产代码（BleDaemon）**不得**调用。
     */
    shiftClockForTest(ms: number): void {
        if (this.settleUntil > 0) {
            this.settleUntil -= ms;
        }
        if (this.plungeHoldUntil > 0) {
            this.plungeHoldUntil -= ms;
        }
        if (this.nearAnchorAt > 0) {
            this.nearAnchorAt -= ms;
        }
    }
    /**
     * ★ v53：由守护显式播种初始状态（自愈链用，替代"只能等云端"）。
     * @param state 目标状态
     * @param src来源标记（仅日志/取证）
     */
    seed(state: ProxState, src: string): void {
        if (this.currentState !== ProxState.UNKNOWN &&
            this.currentState !== ProxState.BOOTSTRAP) {
            return;
        }
        this.currentState = state;
        this.proximity = state === ProxState.NEAR ? '靠近'
            : (state === ProxState.FAR ? '远离' : '未知');
        Forensics.seed(src, state === ProxState.NEAR ? 'near'
            : (state === ProxState.FAR ? 'far' : 'bootstrap'));
        Logger.add('[邻近] 播种 ' + state + '（来源 ' + src + '，不触发任何动作）');
    }
    /** ★ v53：进入 BOOTSTRAP 降级态（车况与历史都不可用时的纯 BLE 方案）。 */
    toBootstrap(reason: string): void {
        if (this.currentState !== ProxState.UNKNOWN)
            return;
        this.currentState = ProxState.BOOTSTRAP;
        // ★ 2026-11-16（用户：「三格显示与安卓对齐」）：安卓 `proximityState` 的词表是
        //   「安全区域 / 靠近 / 远离 / 未知」，没有「待定」这个词 —— 判不出就写「未知」。
        this.proximity = '未知';
        Forensics.seed(reason, 'bootstrap');
        Logger.add('[邻近] 进入 BOOTSTRAP 降级态（' + reason +
            '）：改用纯 BLE 判定，锁车需满足连续远+车机帧+无控车三条件');
    }
    /** 每轮（约 0.5s）调用一次，推进判定。 */
    tick(input: ProximityInput): void {
        const now = Date.now();
        // ★★ 2026-11-13（P0-1「解冻快启动」，见 ProximityConfig.THAW_RELAX_DB）：
        //   系统把进程冻结十几秒再放开时（后台息屏最常见），滤波器里装的全是**冻结前**
        //   的电平 —— 中值窗 12 帧、EMA 停在半分钟前、趋势窗 8s。人已经走到车门边，
        //   判近却要先把旧电平"洗掉"才爬得上来（3~4 拍 ≈ 1.5~2s）。
        //   解冻这一拍直接清掉全部历史：旧样本对"现在人离车多远"没有任何信息量，
        //   留着只会拖慢收敛；且下列清理只动了滤波器，不动状态机与 streak。
        const thawed: boolean = input.roundGapMs > ProximityConfig.CONN_FREEZE_GAP_MS;
        if (thawed) {
            this.connWindow = [];
            this.clearPending();
            this.outlierStreak = 0;
            this.stepPrev = Number.NaN;
            this.curvPrev = Number.NaN;
            this.curvPrev2 = Number.NaN;
            this.trendWin = [];
            // ★ 2026-11-15：回归窗与去重游标也要清 —— 冻结前的样本对"现在人在哪"没有信息量，
            //   留着会让解冻后的第一帧被判成"野值"（外推基于旧电平）。
            this.regWin = [];
            this.rejCount = 0;
            this.emaHist = [];
            this.lastFedSampleAt = 0;
            // 先给一个 8s 的"等第一帧"宽限：解冻那一刻可能还没有新样本（夜间 3s 采一次），
            // 真正的 2s 放宽窗口在**收到第一帧可用样本**时才开始算（见下面的滤波段）。
            // 若 8s 都没有可用样本，放宽自动过期 —— 绝不能变成"永久放宽 3dB"。
            this.thawRelaxUntil = 0;
            Logger.add('[邻近] 解冻：清中值窗/趋势窗/曲率历史（冻结 ' +
                Math.round(input.roundGapMs / 1000) + 's），用当前帧重新播种 EMA；' +
                '按安卓 F5 口径，空窗后首帧与恢复 3s 内**不判上穿**（不再放宽阈值）');
        }
        // ★ 3.06.26（恢复直通，对齐安卓 3.24.39 / 3.24.41）：
        //   主循环停摆 ≥ RESTORE_GAP_MS ⇒ 这一次是"采样真停之后重新开始"（息屏暂停 / 进程冻结 /
        //   系统限流），不是普通空窗。安卓在这一刻启用「恢复直通」：恢复后的首点若已在解锁线
        //   上方就直接解锁，不再罚站等观察期与确认轮数。
        //   与 thawed 分开判：thawed 的阈值只有 5s（清滤波器用），直通必须更长（真停）。
        if (input.roundGapMs >= ProximityConfig.RESTORE_GAP_MS) {
            this.restoreAt = now;
            Logger.add('[邻近] 采样恢复：停摆 ' + Math.round(input.roundGapMs / 1000) + 's ≥ '
                + (ProximityConfig.RESTORE_GAP_MS / 1000) + 's → 开启恢复直通窗口 '
                + (ProximityConfig.RESTORE_WINDOW_MS / 1000) + 's（首点已在解锁线上方即直接解锁，安卓 3.24.39）');
        }
        // ★ 2026-11-07（用户：「移植口袋遮挡补偿」）：
        //   揣兜/放包里时整体弱 10~15dB ⇒ 进/离阈值**同时下移**同样量（迟滞带宽度不变）。
        //   `pocket.unlockOnly` 打开时只下移进入阈值 —— 揣兜锁车再放宽离开阈值会漏锁。
        const pocketUnlockShift: number = PocketSense.offsetForUnlock();
        const pocketLockShift: number = PocketSense.offsetForLock();
        // ★ 2026-11-15（F5）：解冻放宽已删除 —— 进入阈值不再因解冻而下移（见上方解冻段注释）。
        const enterThreshold = input.enterThreshold - pocketUnlockShift;
        const exitThreshold = input.exitThreshold - pocketLockShift;
        // ★ 2026-11-04：记下本轮生效阈值，供 transitFar（锁车迁移）落笔时写进台账。
        this.curEnterThr = enterThreshold;
        this.curExitThr = exitThreshold;
        const nearConfirm = Math.max(1, input.nearConfirm !== undefined
            ? input.nearConfirm : ProximityConfig.CONN_NEAR_CONFIRM);
        const farConfirm = Math.max(1, input.farConfirm !== undefined
            ? input.farConfirm : ProximityConfig.CONN_FAR_CONFIRM);
        /** ★ 2026-10-26：概率窗口命中数可调（默认仍 15/24，不传则行为完全不变）。 */
        const farWindowNeed = Math.max(1, input.farWindowHits !== undefined
            ? input.farWindowHits : ProximityConfig.FAR_WINDOW_HITS);
        const lastFrameAt = input.lastFrameAt !== undefined ? input.lastFrameAt : 0;
        const pendingAction = input.pendingAction !== undefined ? input.pendingAction : false;
        /** ★ 3.06.26（恢复直通护栏）：人在车内的证据（车内抑制 / 信标判车内，由 BleDaemon 合成）。 */
        const inCarNow: boolean = input.inCar === true;
        // ★ 2026-11-15（F2 / G6）：口袋翻转静默期在 §①、§⑤ 都要用（跨线/断联判锁一律不成立），
        //   提到判定链最前面算一次。
        const pocketFlipNow: boolean = PocketSense.inFlipGuard();
        const connOk = input.connected;
        const rawConn = input.connRssi;
        // ── 自适应有效下界（先算，本轮所有判据都用它）─────────────────────
        // 依据：地下车库整体比露天低 15-25dB；PLOS 实测滤波后 σ≈1.6-1.9dB。
        // 样本不足时用固定兜底值，够用后再自适应。
        const floor: number = this.resolveFloor();
        this.lastFloor = floor;
        // 可读：协议层面读到了（-127..-1）；可用：够强能通信（≥ floor）
        const readable: boolean = connOk && rawConn >= -127 && rawConn <= -1;
        const usable: boolean = readable && rawConn >= floor;
        // ★ 2026-11-15（G6）：记下**最后一帧**的读数与时刻（断联判锁的输入）。
        if (readable) {
            this.lastFrameDb = rawConn;
            this.lastFrameDbAt = now;
        }
        if (usable) {
            this.lastSeenAt = now;
            this.lastUsableRssi = rawConn;
            this.lastUsableAt = now;
            this.pushFloorSample(rawConn);
        }
        // ★ v53 关键修正：**不再提前 return**。
        //   旧代码在 med 无效时直接 return，导致 RSSI 落在 [-94,-81]（比离开阈值弱、
        //   比有效下界强）时既不解锁也不锁车，状态永久冻结。
        //   现在改为：用最后可信值参与判定 + 靠 CONN_LOST_LOCK_MS 兜底收敛。
        // ★ 2026-10-17：波形净化链（安卓 AdvancedConfig 的 4 个滤波参数在鸿蒙端的落点）。
        //   **2026-11-15 起链路已换**：rawConn → ① 同一样本只喂一次（新样本门槛）
        //   → ② `feedJudged()`（12 点回归野值判据 + 阻尼 EMA，对齐安卓 feed()）
        //   → ③ 可选曲率回拉（默认关）。旧链"挂起丢弃 + 中值窗"已退役（见下方注释）。
        let med: number = Number.NaN;
        this.curvNow = Number.NaN;
        // ★★★ 2026-11-15（用户「按 1→3 落地」）—— 与安卓 `BleScanService.kt:4798-4806`
        //   + `ProximityRssiFilter.feed()` 同口径：
        //   ① **同一样本只喂一次**：主循环 250ms、采样 500ms，没有这道闸等于每个读数喂两遍，
        //      等效 α=0.36（实测步长中位 0.55dB vs 安卓 0.25dB，见分析）。
        //      ⇒ 只有 `connSampleAt` 变了才推进滤器，其余拍只复用上一轮的判定值。
        //   ② 判定值 = **原始读数过"回归野值判据 + 阻尼 EMA"**，不再经过中值窗
        //      （安卓 3.15.103 起中值明确只做界面/诊断，不参与判定；中位数是非线性的，
        //      会在 -66/-70 之间整格跳，正是"平台+台阶"的来源）。
        //      中值窗仍保留，只喂 `lastRssiAvg`（信号格/口袋学习）。
        const sampleAt: number = input.connSampleAt !== undefined ? input.connSampleAt : 0;
        const isNewSample: boolean = sampleAt <= 0 || sampleAt !== this.lastFedSampleAt;
        if (usable) {
            if (isNewSample) {
                this.lastMed = this.pushConnSample(rawConn);
                med = this.lastMed;
            }
            else {
                med = this.lastMed;
            }
            if (isNewSample || thawed) {
                this.lastFedSampleAt = sampleAt;
                // ★ 2026-11-15（F2 对齐安卓「平滑上穿」）：先存上一拍，再覆盖。
                this.emaPrev = this.ema;
                this.ema = this.feedJudged(rawConn, now, thawed);
            }
        }
        // ★★★ 2026-11-15（用户「F5 与安卓对齐」）：**空窗检测 + 恢复观察期**。
        //   与安卓 `BleScanService.kt:4773-4797` 同源：
        //     · frameGapMs 只在**真来了新帧**时才有意义（同一帧在新鲜期内复用不算）；
        //     · 门限 `max(3s, 平均帧间隔×3)` —— 写死 3s 会把低频广播车机判成"永远空窗"，
        //       解锁彻底失效；
        //     · 空窗后首帧 ⇒ 开一个 3s 观察期，这 3s 内与首帧本身都不判上穿。
        const frameGapMs: number = (isNewSample && this.lastNewFrameAt > 0)
            ? now - this.lastNewFrameAt : 0;
        const gapLimitNow: number = Math.max(ProximityConfig.FRAME_GAP_MAX_MS, this.avgFrameGapMs * 3);
        const frameAfterGap: boolean = isNewSample && this.lastNewFrameAt > 0 &&
            frameGapMs > gapLimitNow;
        if (isNewSample) {
            this.lastNewFrameAt = now;
        }
        if (frameAfterGap) {
            this.gapRecoverAt = now;
            Logger.add('[邻近] 空窗恢复：距上帧 ' + Math.round(frameGapMs / 1000) +
                's（门限 ' + Math.round(gapLimitNow / 1000) + 's）→ 首帧不判上穿，' +
                (ProximityConfig.GAP_RECOVER_MS / 1000) + 's 内整段不判解锁（对齐安卓 F5）');
        }
        const gapRecovering: boolean = this.gapRecoverAt > 0 &&
            (now - this.gapRecoverAt) < ProximityConfig.GAP_RECOVER_MS;
        // ★ 3.06.14（对齐安卓 3.24.41）：连上沿 → 4s 内读数没沉淀，判远证据一律不收。
        if (input.connected && !this.lastConnected) {
            this.linkUpAt = now;
        }
        this.lastConnected = input.connected;
        const linkSettling: boolean = input.connected && this.linkUpAt > 0 &&
            (now - this.linkUpAt) < ProximityConfig.LINK_SETTLE_MS;
        /** 判远证据被冻结（刚连上 / 空窗刚恢复）—— 只影响 far 累计，不影响 near 与 EMA。 */
        const farBlocked: boolean = linkSettling || gapRecovering;
        // 平均间隔只在正常帧上更新（空窗帧会把平均值带偏，反而放过下一次空窗）
        if (isNewSample && frameGapMs > 0 && !frameAfterGap) {
            this.avgFrameGapMs = this.avgFrameGapMs <= 0 ? frameGapMs
                : (this.avgFrameGapMs * 7 + frameGapMs) / 8;
        }
        const bend: number = isNaN(this.curvNow) ? 0 : this.curvNow;
        // ★ 2026-11-07（口袋补偿）：把净化值喂给 PocketSense 学"遮挡衰减"。
        //   只喂净化后的 med（不是 raw）—— 学习要的是稳定值，不是毛刺。
        if (!isNaN(med)) {
            PocketSense.feedClean(med);
        }
        // ★ v54：EMA 轨迹进趋势窗（判定斜率 / 锁车净跌用）。
        // ★ 2026-11-15（用户：「常连 / 趋势的键与读代码一并删」）：「趋势解锁」下线，
        //   趋势窗长固定为 `TREND_WINDOW_MS`（8s），与"关闭趋势解锁"时的行为完全一致。
        if (!isNaN(this.ema)) {
            this.trendWin.push({ t: now, v: this.ema });
            const winMs: number = ProximityConfig.TREND_WINDOW_MS;
            while (this.trendWin.length > 1 && now - this.trendWin[0].t > winMs) {
                this.trendWin.shift();
            }
        }
        // ★ v53 修正 + v53.1 细化：无效读数归位 -100；weakEdge（探针口径可通信、
        //   仅被自适应 floor 压住）保留真实读数 —— 它是有效判远证据，取证要能看到。
        const weakEdge: boolean = readable && !usable &&
            rawConn >= ProximityConfig.RSSI_VALID_MIN;
        this.lastRssi = (usable || weakEdge) ? rawConn : -100;
        this.lastRssiAvg = med;
        this.lastSmooth = this.ema;
        this.handshakeVerified = usable;
        // thawed 已在 tick 开头算好（解冻要做的事全在滤波之前完成）。
        // ── ① 失联超时 → 判走远 ─────────────────────────────────────────
        // 路径 A：曾经 NEAR（沿用 v12 护栏）
        // 路径 B：BOOTSTRAP 三条件（v53 新增，解决"从没判过就永远不锁"）
        // ★ 2026-11-10：结算期内不走这条（动作刚结束的瞬断/重连不能被当"走远"）。
        const settleNow: boolean = this.settling(now);
        // ★★★ 2026-11-15（用户「G6 与安卓对齐」）：**断联判锁**（安卓 3.16.x / 3.21.60）。
        //   安卓有两条并存：① 净化 ≤ -95（或彻底无帧）持续 1s → 立即判锁；② 60s 兜底。
        //   本端旧版只有 ②，于是"走出车库门信号直接断在 -96"要白等 60s 才锁。
        //   护栏（缺一条都会误锁）：
        //     · deepSilent 只认**新鲜**读数（3s 内），旧残留不算；
        //     · 必须**曾经有过**新鲜样本（服务刚起时的"没样本"不是"刚失联"）；
        //     · 断联状态要持续 ≥1s，且 30s 节流（同一段失联不重复锁）；
        //     · 状态已在 FAR ⇒ 本次离开已动作过，不再补刀；
        //     · 结算期 / 口袋翻转静默期不判。
        const judgedFresh: boolean = this.lastFrameDbAt > 0 &&
            (now - this.lastFrameDbAt) <= ProximityConfig.LOCK_INTERRUPT_FRESH_MS;
        // ★ 断联线只认**最后一帧的读数**（同安卓 `lastSeenDb`）：断开那一刻如果是 -60，
        //   那是"人就在旁边、链路意外掉了"，不是"走远"，绝不能用 -127 冒充。
        const deepSilent: boolean = judgedFresh && !isNaN(this.lastFrameDb) &&
            this.lastFrameDb <= ProximityConfig.LOCK_INTERRUPT_RSSI;
        const hadFreshEver: boolean = this.lastFrameDbAt > 0;
        if (!thawed && (deepSilent || (!usable && hadFreshEver))) {
            if (this.silentSinceAt <= 0)
                this.silentSinceAt = now;
        }
        else {
            this.silentSinceAt = 0;
        }
        const silentHeldMs: number = this.silentSinceAt > 0 ? now - this.silentSinceAt : 0;
        const farSinceExists: boolean = this.farWindowHits > 0 || this.farStreak > 0;
        if (!thawed && !pocketFlipNow && !settleNow &&
            this.currentState !== ProxState.FAR && this.silentSinceAt > 0 &&
            silentHeldMs >= ProximityConfig.LOCK_INTERRUPT_HOLD_MS &&
            (farSinceExists || deepSilent) &&
            (now - this.lastSilentLockAt) >= ProximityConfig.LOCK_INTERRUPT_THROTTLE_MS) {
            this.lastSilentLockAt = now;
            const wasState: string = this.stateName();
            this.silentSinceAt = 0;
            this.transitFar('lost', '断联判锁：' + (deepSilent
                ? '读数 ' + rawConn + 'dBm ≤ 断联线 ' + ProximityConfig.LOCK_INTERRUPT_RSSI
                : '无帧') + '，已持续 ' + (silentHeldMs / 1000).toFixed(1) + 's（原状态=' + wasState + '）');
            return;
        }
        if (!usable && !thawed && !settleNow && input.lastAliveAt > 0) {
            const aliveMs = now - input.lastAliveAt;
            if (aliveMs >= ProximityConfig.CONN_LOST_LOCK_MS) {
                // ★ 2026-11-15（G6 对齐安卓 3.20.1）：60s 兜底要求**末净化值已越过离开阈值**。
                //   旧实现"断帧满 60s 无条件判走远"→ 人贴在车边（-55dBm）被车身/地库一挡，
                //   60s 后车自己锁了（纯误锁）。现在末值还在阈值以上 ⇒ 不锁，等信号回来。
                const crossedFarLine: boolean = !isNaN(this.ema) && this.ema <= exitThreshold;
                if (this.currentState === ProxState.NEAR) {
                    if (!crossedFarLine) {
                        if (now - this.dropGateLogAt >= 10000) {
                            this.dropGateLogAt = now;
                            Logger.add('[邻近] 失联 ' + Math.floor(aliveMs / 1000) + 's，但末净化 ' +
                                num0(this.ema) + ' 仍强于离开阈值 ' + exitThreshold +
                                '（人可能就在车边，信号被遮挡）→ 不判走远');
                        }
                    }
                    else {
                        this.transitFar('lost', '连接已失联 ' +
                            Math.floor(aliveMs / 1000) + 's ≥ ' +
                            (ProximityConfig.CONN_LOST_LOCK_MS / 1000) + 's，末净化 ' +
                            num0(this.ema) + ' ≤ 离开阈值 ' + exitThreshold);
                        return;
                    }
                }
                if (this.currentState === ProxState.BOOTSTRAP) {
                    const hasFrame = lastFrameAt > 0 &&
                        (now - lastFrameAt) <= ProximityConfig.BOOTSTRAP_FRAME_WINDOW_MS;
                    if (hasFrame && !pendingAction) {
                        this.transitFar('lost', 'BOOTSTRAP 失联 ' +
                            Math.floor(aliveMs / 1000) + 's + 车机帧新鲜 + 无控车');
                        return;
                    }
                }
            }
        }
        // ── ② 三段迟滞 + 统一判据（★ v53.1：只信本轮新鲜证据）────────────
        //   usable   → EMA 是本轮刚更新的，用它判 near/far/mid；
        //   weakEdge → 探针口径"可通信"（≥ RSSI_VALID_MIN）但低于自适应 floor：
        //              这是 v53 weakHit 要救的真死区（真远但被 floor 压住），同权 far；
        //   其余     → 含 rawConn < RSSI_VALID_MIN（探针都判"不可通信"，如 -99）：
        //              不产生任何 streak（⑩ 护栏：极弱读数≠走远证据，防人体遮挡误锁），
        //              锁车交给 §① 失联超时（此档 lastAliveAt 不被刷新，30s 照样锁）。
        let flag = 'none';
        if (usable && !isNaN(med)) {
            // ★ 2026-11-10：骤降基准的**向上刷新** —— 这里原有的「EMA ≥ -65 才更新」门限
            //   已删除（那正是"在 -69~-77 成立的解锁没装守卫"的根因）。现在只要**已处于
            //   NEAR**、且当前 EMA 比基准更强，就把基准抬到当前值（人贴得更近 = 新的参照点）。
            //   首次进入 NEAR 的基准由 noteNearAnchor 在判近那一刻写入。
            if (this.currentState === ProxState.NEAR && !isNaN(this.ema)
                && (isNaN(this.nearAnchorVal) || this.ema > this.nearAnchorVal)) {
                this.nearAnchorVal = this.ema;
                this.nearAnchorAt = now;
            }
            // ★ 3.16.22「趋势解锁」旁路 + ★ 2026-11-13「位置容差」放行：
            //   ★ 2026-11-15 随「趋势解锁」设置一起删除（用户：「常连 / 趋势的键与读代码一并删」）。
            //   判定回到单一来源：EMA 上穿 `enterThreshold` 才累计 `nearStreak`
            //   （口袋遮挡靠独立的「口袋遮挡补偿」学习偏移，不靠这条旁路）。
            // ★ 2026-11-07（口袋补偿）：翻转静默期 —— 塞兜/掏出那一两秒信号会台阶式跳 10~15dB，
            //   两个方向都**不判**，并清空中值窗（台阶不能进窗口，否则还要再爬 1.5 秒）。
            //   不判 = flag 保持 mid（迟滞带），既不累计 nearStreak 也不累计 farStreak。
            const pocketFlip: boolean = pocketFlipNow;
            const nv: number = this.ema;
            // ★ 2026-11-13（① 归位直通，对齐安卓 3.20.39）：FAR 态下净化值重新回到进入阈值
            //   的那一刻记「归位」，之后 RELOCATE_WINDOW_MS 内位置达标即可跳过确认轮数。
            if (!pocketFlip && nv >= enterThreshold && this.currentState === ProxState.FAR) {
                if (this.relocatedAt <= 0) {
                    Logger.add('[邻近] 归位：FAR 态下净化值回到进入阈值 ' + enterThreshold +
                        '（EMA=' + num0(nv) + '）→ ' +
                        (ProximityConfig.RELOCATE_WINDOW_MS / 1000) + 's 内位置达标即放行（不看确认轮数）');
                    Forensics.state('far', 'far', 'relocate', 0);
                }
                this.relocatedAt = now;
            }
            if (pocketFlip) {
                this.nearStreak = 0;
                this.farStreak = 0;
                flag = 'mid';
                this.resetCleanWindow();
            }
            else if (nv >= enterThreshold) {
                // ★ 2026-10-17（prox.curvNearMaxDb「走近平滑门限」）：**首次**上穿进入阈值
                //   那一步，若弯折超过门限 ⇒ 判为毛刺穿越，本轮不计靠近（保持 mid 迟滞），
                //   等下一轮形状平顺了再确认。已处于 nearStreak 中的轮次不受影响 ——
                //   门限只拦"跨越那一步"，不拦持续靠近。
                //   ★ 2026-11-07（用户：「曲率判定开关」）：CURV_ENABLE=关 ⇒ 只看上穿阈值，
                //     不再判弯折方向（门限整条旁路）。默认开，行为与改动前一致。
                if (ProximityConfig.CURV_ENABLE && this.nearStreak === 0 &&
                    bend > ProximityConfig.CURV_NEAR_MAX_DB) {
                    this.nearStreak = 0;
                    this.farStreak = 0;
                    flag = 'mid';
                }
                else {
                    this.nearStreak++;
                    this.farStreak = 0;
                    flag = 'near';
                    // ★ v54：信号已回到 NEAR 区 → 车内骤降守卫解除（人又贴近了）。
                    this.plungeHoldUntil = 0;
                }
            }
            else if (this.ema <= exitThreshold) {
                // ★ 3.06.14（对齐安卓 3.24.41）：刚连上 <4s / 空窗刚恢复 3s 内，
                //   **不建远离确认窗** —— 这两段的读数还没沉淀（刚连上常报极低值、
                //   刚恢复那几帧也可能只是一次遮挡），拿它累计等于「车还在身边就锁车」。
                if (farBlocked) {
                    this.nearStreak = 0;
                    this.farStreak = 0;
                    flag = 'mid';
                    this.pushWindow(false);
                    if (now - this.dropGateLogAt >= 10000) {
                        this.dropGateLogAt = now;
                        Logger.add('[邻近] 判远证据暂不收（' + (linkSettling
                            ? '刚连上 ' + Math.round((now - this.linkUpAt) / 1000) + 's < 4s，读数未沉淀'
                            : '空窗刚恢复') + '）→ 本次不建远离确认窗（3.24.41）');
                    }
                }
                else if (ProximityConfig.CURV_ENABLE && this.farStreak === 0 &&
                    bend > ProximityConfig.CURV_FAR_MAX_DB) {
                    this.nearStreak = 0;
                    this.farStreak = 0;
                    flag = 'mid';
                }
                else {
                    this.farStreak++;
                    this.nearStreak = 0;
                    flag = 'far';
                    // ★ v54：骤降检测——判近后短窗内大幅下跌 = 疑似"人坐进车内"
                    //   （19:06 实录：-58→-83 十几秒、走远是 1-3 分钟缓降，形态可分）。
                    // ★ 2026-11-10：基准由「强靠近 EMA（≥-65）」改为「本轮判近时的 EMA」——
                    //   在 -69~-77 成立的解锁此前根本没装守卫（见 nearAnchorVal 注释）。
                    // ★★★ 2026-11-24（08:02 复盘）：**去掉「锚点 60s 时效」这个条件。**
                    //   08:00:56 判近写入锚点 -70，08:02:09 判远时已过 73 秒 > 60 秒 ⇒ 锚点作废、
                    //   骤降守卫整条没参与，path-2 快速兜底 2 秒兑现就锁了。
                    //   现在锚点「判近后一直有效，直到下次判近刷新」；命中后进 10s 分辨期，
                    //   由 §⑥ 前那段分辨逻辑决定是"入车不锁"还是"真走远立即放行"。
                    if (this.nearAnchorAt > 0 && !isNaN(this.nearAnchorVal)
                        && (this.nearAnchorVal - this.ema) >= ProximityConfig.PLUNGE_DROP_DB) {
                        if (now >= this.plungeHoldUntil) {
                            this.plungeHoldUntil = now + ProximityConfig.PLUNGE_HOLD_MS;
                            this.plungeLow = this.ema;
                            this.carSeatUntil = 0;
                            this.carSeatLow = Number.NaN;
                            Logger.add('[邻近] ⚠ 检测到骤降（判近基准 ' + num0(this.nearAnchorVal)
                                + ' → ' + num0(this.ema) + '，判近后 ' + Math.round(now - this.nearAnchorAt) / 1000
                                + 's；锚点已不再按 60s 过期）→ 进入 ' + (ProximityConfig.PLUNGE_HOLD_MS / 1000)
                                + 's 分辨期（回升=入车不锁 / 继续跌=真走远）');
                            Forensics.state(this.stateName(), this.stateName(), 'plunge', 0);
                        }
                        this.nearAnchorAt = 0; // 一次性触发，防每轮重置挂起期
                    }
                }
            }
            else {
                this.nearStreak = 0;
                this.farStreak = 0;
                flag = 'mid';
            }
            this.pushWindow(flag === 'far');
        }
        else if (weakEdge) {
            // ★ 3.06.14：弱证据同样受「刚连上 / 空窗恢复」冻结（3.24.41）
            if (farBlocked) {
                this.farStreak = 0;
                this.nearStreak = 0;
                flag = 'mid';
                this.pushWindow(false);
            }
            else {
                this.farStreak++;
                this.nearStreak = 0;
                flag = 'weak';
                this.pushWindow(true);
            }
        }
        else {
            this.nearStreak = 0;
            this.farStreak = 0;
            flag = 'none';
            // 无效轮同样推窗（推 0），否则窗口会被"冻结"在旧的判远计数上
            this.pushWindow(false);
        }
        this.inHysteresis = flag === 'mid';
        // ★ 2026-11-10（用户：「动作结束结算期 8s：清空 farStreak/窗口」）：
        //   结算期内**不产生任何判远证据** —— 每轮把 streak / 窗口清零（窗口被本条清掉后，
        //   §⑥ 的 winHit 与 quickHit 都不可能成立）。EMA / 中值照常推进，保证结算一结束
        //   就能用最新波形判定，不用重新爬 1.5 秒。
        if (settleNow) {
            if (this.farStreak > 0 || this.farWindowHits > 0 || this.bootstrapFarStreak > 0) {
                this.farStreak = 0;
                this.farWindowHits = 0;
                this.farWindow = [];
                this.bootstrapFarStreak = 0;
                this.farBaseJudged = Number.NaN;
            }
        }
        // ★ v53：控车占用期冻结动作推进（§④⑤⑥ 在 busy return 之后，天然不可达）。
        //   样本与窗口照常推进（§② 先于本检查执行）—— v53.1 修复：删除 busyFarHits
        //   补偿机制，旧版窗口已推过一遍、结束后又追加一遍，双计会提前满足窗口。
        if (input.actionBusy) {
            Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'busy');
            return;
        }
        // ── ③ UNKNOWN 静默感知（v51 修复：UNKNOWN 是吸收态）──────────────
        if (this.currentState === ProxState.UNKNOWN && this.nearStreak >= nearConfirm) {
            this.currentState = ProxState.NEAR;
            this.proximity = '靠近';
            this.noteNearAnchor(now);
            Logger.add('[邻近] 初次感知信号良好（EMA=' + this.ema + '，连续 ' +
                this.nearStreak + ' 轮）→ NEAR（静默感知，不触发解锁）');
            Forensics.state('unknown', 'near', 'seed', 0);
        }
        // ── ④ BOOTSTRAP 判远（三条件）────────────────────────────────────
        if (this.currentState === ProxState.BOOTSTRAP && this.nearStreak >= nearConfirm) {
            // BOOTSTRAP 下"靠近"是可信的（人在车边，信号强），但**不触发解锁**——
            //   解锁必须"曾经远离"，否则 App 一打开人就在车边会误解锁（v12 教训）。
            this.currentState = ProxState.NEAR;
            this.proximity = '靠近';
            this.noteNearAnchor(now);
            Forensics.state('bootstrap', 'near', 'seed', 0);
            Logger.add('[邻近] BOOTSTRAP → NEAR（信号持续良好，判定可恢复；不触发解锁）');
        }
        // ★ v53.1：flag 现在只由本轮新鲜证据产生（far=EMA 新鲜判远 / weak=可读极弱），
        //   无需再查 judgeValid —— 无证据轮 flag='none'，天然不累计。
        if (this.currentState === ProxState.BOOTSTRAP &&
            (flag === 'far' || flag === 'weak')) {
            this.bootstrapFarStreak++;
        }
        else if (this.currentState === ProxState.BOOTSTRAP) {
            this.bootstrapFarStreak = 0;
        }
        if (this.currentState === ProxState.BOOTSTRAP &&
            this.bootstrapFarStreak >= ProximityConfig.BOOTSTRAP_FAR_CONFIRM) {
            const hasFrame = lastFrameAt > 0 &&
                (now - lastFrameAt) <= ProximityConfig.BOOTSTRAP_FRAME_WINDOW_MS;
            // ★ 2026-11-10：结算期内不兑现（同 §⑥）。
            if (hasFrame && !pendingAction && !settleNow) {
                this.bootstrapFarStreak = 0;
                this.transitFar('far', 'BOOTSTRAP 连续 ' +
                    ProximityConfig.BOOTSTRAP_FAR_CONFIRM + ' 轮远 + 车机帧新鲜 + 无控车');
                return;
            }
        }
        // ── ⑤ FAR → NEAR 才解锁（v12 护栏，绝不放宽）────────────────────
        // ★★★ 2026-11-15（用户「F2 与安卓对齐」）：解锁判据从「到达即开」改成
        //   **平滑上穿事件**（安卓 `crossedNear`）：
        //     ① 本拍是**新样本**（同一读数复用不算，否则一帧能"穿"多次）；
        //     ② `上一拍 < 进入阈值` 且 `本拍 ≥ 进入阈值` —— 真的从下往上跨过那条线；
        //     ③ 单步 |Δ| ≤ STEP_JUMP_DB（20dB）—— 一帧暴跳不算平滑；
        //     ④ 口袋翻转静默期内不成立（塞兜/掏出那 10~15dB 台阶两个方向都不判）。
        //   为什么改：旧判据只要"连续 N 轮 ≥ 阈值"，人在车边**站定**、或 App 一开就
        //   本就在阈值上方，都会直接开锁 —— 那不是"走近"，是"恰好够强"。
        //   归位直通则保留（它自带"FAR 态下回到阈值"这一刻的证据链，见 ③ 注释）。
        if (this.currentState === ProxState.FAR) {
            const slopeNow: number = this.slope();
            const stepOk: boolean = isNaN(this.ema) || isNaN(this.emaPrev) ||
                Math.abs(this.ema - this.emaPrev) <= ProximityConfig.STEP_JUMP_DB;
            // F5：空窗后首帧 + 恢复 3s 内一律不判上穿（安卓 `!frameAfterGap && !inGapRecovery`）。
            const crossedNear: boolean = isNewSample && !pocketFlipNow && stepOk &&
                !frameAfterGap && !gapRecovering &&
                !isNaN(this.ema) && !isNaN(this.emaPrev) &&
                this.emaPrev < enterThreshold && this.ema >= enterThreshold;
            // ★ 2026-11-13（① 归位直通，对齐安卓 3.20.39「归位后 2 分钟内位置达标即开」）：
            //   归位（FAR 态下回到进入阈值）本身已证明"人从远侧走到了近侧"，
            //   窗口内只要本轮位置达标（≥ 进入阈值）就不再被确认轮数拖住。
            //   ⚠ 位置门不放松（同安卓：归位那一刻本来就已 ≥ 阈值）。
            const byRelocate: boolean = this.relocatedAt > 0 &&
                (now - this.relocatedAt) <= ProximityConfig.RELOCATE_WINDOW_MS &&
                this.nearStreak >= 1 && !isNaN(this.ema) && this.ema >= enterThreshold;
            // ★ 3.06.26（恢复直通，对齐安卓 3.24.39）：
            //   采样**真停 ≥ 30s** 之后恢复，首点就已经在解锁线上方 ⇒ 直接解锁。
            //   位置门一点不放松（仍要求 ≥ 进入阈值）；只跳过"空窗观察 3s + 确认轮数"，
            //   因为这两条本来是为"读数还没沉淀"设计的，而恢复后这一帧已经是新链路的实测值。
            //   护栏（缺一条都可能误解锁）：
            //     · 必须是**新样本**（同一读数复用不算，否则一帧能直通多次）；
            //     · 只在窗口内（15s），过期即失效；
            //     · 只从 FAR 起跳 —— 已 NEAR 不存在"再解一次"；UNKNOWN/BOOTSTRAP 不是"走近"证据链；
            //     · 口袋翻转静默期不成立；
            //     · 单步跳变不超 STEP_JUMP_DB（一帧暴跳不是走近）；
            //     · **人在车内 → 整条禁用**（安卓 3.24.39 原文：人在车里信号恒在解锁线上方，直通会误解锁）；
            //     · 结算期 / 控车执行中不成立（后者已在 §② 之后 return）。
            const byRestore: boolean = this.restoreAt > 0 &&
                (now - this.restoreAt) <= ProximityConfig.RESTORE_WINDOW_MS &&
                this.currentState === ProxState.FAR && isNewSample && !pocketFlipNow &&
                stepOk && !inCarNow && !settleNow && !isNaN(this.ema) &&
                this.ema >= enterThreshold;
            if (this.restoreAt > 0 && inCarNow &&
                (now - this.restoreAt) <= ProximityConfig.RESTORE_WINDOW_MS) {
                this.restoreAt = 0;
                Logger.add('[邻近] 不启用恢复直通：人在车内（车内抑制 / 信标判在车内）'
                    + ' —— 信号恒在解锁线上方，直通会误解锁并布防拉门（安卓 3.24.39）');
            }
            const srcRestore: string = '恢复直通（停摆后首点 ' + num0(this.ema) + ' ≥ 门槛 '
                + enterThreshold + '，毫秒级直开）';
            if (crossedNear || byRelocate || byRestore) {
                this.currentState = ProxState.NEAR;
                this.proximity = '靠近';
                this.plungeHoldUntil = 0;
                this.noteNearAnchor(now);
                Forensics.state('far', 'near', 'near', 0);
                // ★ 2026-11-07：这里在 near 分支之外，nv 不可见 —— 重新取一次（纯读，无副作用）。
                const nvNow: number = this.ema;
                const srcTxt: string = byRestore ? srcRestore : (crossedNear
                    ? ('平滑上穿 ' + enterThreshold + '（' + num0(this.emaPrev) + ' → ' + num0(nvNow) + '）')
                    : '归位直通（归位 ' + Math.floor((now - this.relocatedAt) / 1000) + 's 前已到近侧）');
                Logger.add('>>> 靠近（' + srcTxt + '，EMA=' + num0(nvNow) +
                    '，连续 ' + this.nearStreak + ' 轮），斜率=' +
                    (isNaN(slopeNow) ? 'nan' : slopeNow.toFixed(1)) + 'dB/s）→ 解锁 <<<');
                const trigV: number = this.ema;
                this.lastTriggerEma = isFinite(trigV) ? Math.round(trigV) : 0;
                this.lastTriggerEnter = enterThreshold;
                this.lastTriggerExit = exitThreshold;
                this.relocatedAt = 0;
                this.restoreAt = 0;
                // ★ 2026-11-15（G5）：回到 NEAR ⇒ 上一次的建窗基准作废。
                this.farBaseJudged = Number.NaN;
                this.onNear?.();
                return;
            }
        }
        // ══════════ ★★★ 3.06.90（用户：「趁链路还在就锁」）：提前锁车 ══════════
        //   触发口径：仍在 NEAR、链路**可用**（说明手里有活链路）、净化值连续
        //   ≥10s 趴在离开阈值下方、窗口里过半轮判远、且最近净跌够深。
        //
        //   与下面「骤降分辨/判入车静默」的关系：那条是为「走近后信号骤降但其实是坐进车里、
        //   随后回升到车内电平」设计的；08:32 那次 -83→-80 的 3.9dB 抖动被它判成「入车」，
        //   静默 120s，结果链路在静默期里断了，只能等 60s 兜底走云端。
        //   真正坐进车里，信号会在几秒内回到进入阈值以上；连续 10s 一直趴在离开阈值下方，
        //   就不是「进车回升」形态 —— 所以这里允许越过入车静默，但仍要求净跌证据。
        if (this.currentState === ProxState.NEAR && usable && !thawed && !settleNow &&
            !inCarNow && !pocketFlipNow && this.plungeHoldUntil <= 0 &&
            !isNaN(this.ema) && this.ema <= exitThreshold) {
            if (this.earlyFarSinceAt <= 0) {
                this.earlyFarSinceAt = now;
            }
        }
        else {
            this.earlyFarSinceAt = 0;
        }
        if (this.earlyFarSinceAt > 0 &&
            (now - this.earlyFarSinceAt) >= ProximityConfig.EARLY_LOCK_HOLD_MS &&
            this.farWindowHits >= ProximityConfig.EARLY_LOCK_MIN_HITS &&
            (now - this.lastEarlyLockAt) >= ProximityConfig.EARLY_LOCK_THROTTLE_MS) {
            const dropNow: number = this.netDrop();
            const deepEnough: boolean = this.ema <=
                (exitThreshold - ProximityConfig.LOCK_NET_DROP_DB - 4);
            if (deepEnough || (!isNaN(dropNow) && dropNow >= ProximityConfig.LOCK_NET_DROP_DB)) {
                const heldMs: number = now - this.earlyFarSinceAt;
                this.earlyFarSinceAt = 0;
                this.lastEarlyLockAt = now;
                this.transitFar('early', '提前锁车（趁链路还在）：净化 ' + num0(this.ema) +
                    ' 连续 ' + Math.round(heldMs / 1000) + 's ≤ 阈值 ' + exitThreshold + '，EMA 净跌 ' +
                    (isNaN(dropNow) ? 'nan' : dropNow.toFixed(1)) + 'dB，窗口 ' +
                    this.farWindowHits + '/' + ProximityConfig.FAR_WINDOW_ROUNDS + ' 轮判远');
                return;
            }
        }
        //   放在 §⑥ 之前、每拍都跑 —— 因为 path-2 快速兜底 3 轮（0.75s）就能攒满，
        //   如果只在「已经攒满证据」那一刻拦，2 秒内就锁出去了，根本来不及分辨。
        //
        //   旧实现的两个缺陷（08:02 那次全部踩中）：
        //     ① 锚点 60s 时效 ⇒ 08:00:56 判近、08:02:09 判远（73s），守卫整条没参与；
        //     ② 就算参与了，挂起 10s 到期就**无条件放行** —— 08:02:17 信号已回到 -70，
        //        08:02:19 照样会锁出去。
        //   现在：锚点不过期 + 用波形分辨 + 入车后有"到信号回近场为止"的静默。
        if (this.plungeHoldUntil > 0) {
            const emaNow: number = this.ema;
            const expired: boolean = now >= this.plungeHoldUntil;
            const carLine: number = exitThreshold - ProximityConfig.PLUNGE_INCAR_LINE_DB;
            let verdict: string = '';
            if (!isNaN(emaNow)) {
                if (isNaN(this.plungeLow)) {
                    this.plungeLow = emaNow;
                }
                const rise: number = emaNow - this.plungeLow;
                if (!expired) {
                    // 分辨期内：谁先给出结论谁说话
                    if (emaNow <= this.plungeLow - ProximityConfig.PLUNGE_CONTINUE_DB) {
                        verdict = 'far';
                    }
                    else if (rise >= ProximityConfig.PLUNGE_RISE_DB && emaNow >= carLine) {
                        verdict = 'incar';
                    }
                }
                else {
                    // 10s 到期：停在车内电平（浅、且不深过 carLine）⇒ 入车；否则按走远放行
                    if (rise >= ProximityConfig.PLUNGE_RISE_DB && emaNow >= carLine) {
                        verdict = 'incar';
                    }
                    else if (Math.abs(rise) < ProximityConfig.PLUNGE_STOP_DB && emaNow >= carLine) {
                        verdict = 'incar';
                    }
                    else {
                        verdict = 'far';
                    }
                }
                if (verdict.length === 0 && emaNow < this.plungeLow) {
                    this.plungeLow = emaNow;
                }
            }
            else if (expired) {
                verdict = 'far';
            }
            if (verdict === 'incar') {
                this.plungeHoldUntil = 0;
                this.carSeatUntil = now + ProximityConfig.PLUNGE_INCAR_QUIET_MS;
                this.carSeatLow = isNaN(this.plungeLow) ? emaNow : this.plungeLow;
                this.farStreak = 0;
                this.farWindowHits = 0;
                this.farWindow = [];
                this.bootstrapFarStreak = 0;
                this.farBaseJudged = Number.NaN;
                Logger.add('[邻近] 骤降分辨：最低 ' + num0(this.plungeLow) + ' → ' + num0(emaNow) +
                    '（回升 ' + (emaNow - this.plungeLow).toFixed(1) + 'dB，车内电平线 ' + carLine +
                    '）⇒ 判**入车**，本次不锁车；静默至信号回到 ' + enterThreshold +
                    ' 以上或相对 ' + num0(this.carSeatLow) + ' 继续跌 ' +
                    ProximityConfig.PLUNGE_CONTINUE_DB + 'dB（上限 ' +
                    (ProximityConfig.PLUNGE_INCAR_QUIET_MS / 1000) + 's）');
                Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'incar');
                return;
            }
            if (verdict === 'far') {
                Logger.add('[邻近] 骤降分辨：最低 ' + num0(this.plungeLow) + ' → ' + num0(emaNow) +
                    '（' + (expired ? '10s 分辨期满且仍深处' : '继续跌 ≥' +
                    ProximityConfig.PLUNGE_CONTINUE_DB + 'dB') + '）⇒ 判真走远，放行锁车');
                this.plungeHoldUntil = 0;
                this.plungeLow = Number.NaN;
            }
            if (now < this.plungeHoldUntil) {
                Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'plunge');
                return;
            }
        }
        // 判入车静默期：期内**不兑现任何判远**（窗口/快速兜底都压住，证据每拍清零）。
        // 解除只有两条：信号回到进入阈值以上，或相对静默期最低点继续跌够深（真走了）。
        if (this.carSeatUntil > 0) {
            const emaSeat: number = this.ema;
            let release: string = '';
            if (!isNaN(emaSeat)) {
                if (emaSeat >= enterThreshold) {
                    release = '信号回到进入阈值 ' + enterThreshold + ' 以上（' + num0(emaSeat) + '）→ 人还在车附近或已下车';
                }
                else if (!isNaN(this.carSeatLow) &&
                    emaSeat <= this.carSeatLow - ProximityConfig.PLUNGE_CONTINUE_DB) {
                    release = '相对 ' + num0(this.carSeatLow) + ' 继续跌至 ' + num0(emaSeat) +
                        '（≥' + ProximityConfig.PLUNGE_CONTINUE_DB + 'dB）→ 判真走远';
                }
                else if (isNaN(this.carSeatLow) || emaSeat < this.carSeatLow) {
                    this.carSeatLow = emaSeat;
                }
            }
            if (release.length === 0 && now < this.carSeatUntil) {
                this.farStreak = 0;
                this.farWindowHits = 0;
                this.farWindow = [];
                this.farBaseJudged = Number.NaN;
                Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'incar');
                return;
            }
            if (release.length > 0) {
                Logger.add('[邻近] 判入车静默解除：' + release + '，恢复正常判定');
                Forensics.state(this.stateName(), this.stateName(), 'incar-release', 0);
            }
            this.carSeatUntil = 0;
            this.carSeatLow = Number.NaN;
        }
        // ── ⑥ NEAR → FAR 锁车：概率窗口 OR 快速兜底 ──────────────────────
        if (this.currentState === ProxState.NEAR) {
            const winHit = this.farWindowHits >= farWindowNeed;
            // ★ v54：快速兜底加趋势门控——斜率 ≥ TREND_RECOVER_MIN（信号明显回升，
            //   遮挡恢复/人折返）→ 停用 quickHit，只留概率窗口（窗口对回升轮会推 0，
            //   自然拦住）；真走远时斜率深负，quickHit 照常。
            const slopeNow: number = this.slope();
            const recovering: boolean = !isNaN(slopeNow) && slopeNow >= ProximityConfig.TREND_RECOVER_MIN;
            const quickHit = !recovering &&
                this.farStreak >= Math.max(farConfirm, ProximityConfig.CONN_FAR_CONFIRM);
            if (winHit || quickHit) {
                // ★★★ 2026-11-15（用户「G5 与安卓对齐」）：确认期内「人掉头往回走」→ 作废重攒。
                //   安卓 3.18.1 的两条（`lockSlopeLo` 窗斜率 + `LOCK_ABORT_RISE_DB` 相对建窗回升）
                //   实测正是「走近却先锁车」的直接成因：确认期一秒不停地累计到 5s，一路锁过去。
                //   只作废已建好的证据（不参与准入），所以不会把真走远卡死。
                const lockSlopeLo: number = ProximityConfig.LOCK_NET_DROP_DB / (ProximityConfig.TREND_WINDOW_MS / 1000);
                const farNetRise: number = (!isNaN(this.farBaseJudged) && !isNaN(this.ema))
                    ? this.ema - this.farBaseJudged : 0;
                const farRising: boolean = (!isNaN(slopeNow) && slopeNow >= lockSlopeLo) ||
                    farNetRise >= ProximityConfig.LOCK_ABORT_RISE_DB;
                if (farRising) {
                    Logger.add('[邻近] 判远作废（信号回升）：斜率=' +
                        (isNaN(slopeNow) ? 'nan' : slopeNow.toFixed(2)) + 'dB/s ≥ ' +
                        lockSlopeLo.toFixed(2) + '，相对建窗净涨 ' + farNetRise.toFixed(1) +
                        'dB ≥ ' + ProximityConfig.LOCK_ABORT_RISE_DB +
                        'dB（' + (winHit ? '窗口 ' + this.farWindowHits + '/' + farWindowNeed : '连续 ' +
                        this.farStreak + ' 轮') + '）→ 清窗重攒（人可能在往回走）');
                    this.farStreak = 0;
                    this.farWindowHits = 0;
                    this.farWindow = [];
                    this.farBaseJudged = Number.NaN;
                    Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'abortrise');
                    return;
                }
                // ★★★ 2026-11-24：骤降挂起已**前移**到 §⑥ 之外、每拍都跑（见上面「骤降分辨 + 判入车静默」）。
                //   原因：path-2 快速兜底 3 轮（0.75s）就攒满证据，若只在"已攒满"这一刻拦，
                //   2 秒内就锁出去了；08:02 那次就是这么锁的。
                //   旧版这里只做"挂起期内压住兑现"，且到期无条件放行 —— 08:02:17 回到 -70，
                //   08:02:19 仍会锁，两个缺陷叠加，所以才改成本拍就能分辨的状态机。
                // ★ 2026-11-13（③ 锁车净跌下限，对齐安卓 3.18.1 锁车曲率基准）：
                //   站在车旁漂移 2~3dB 就能跌破离开阈值 ⇒ 必须先证明"真的在走远"：
                //   最近 LOCK_NET_WINDOW_MS 内净跌 ≥ LOCK_NET_DROP_DB（默认 3.6dB）。
                //   ⚠ 深跌免检：已弱于「离开阈值 − 3.6 − 4」，说明人确实走远了，
                //     不再卡净跌（否则慢走 1~3 分钟散掉时会重现 v52「永远不锁车」）。
                //   ⚠ 证据不清空（窗口/streak 继续累积），净跌一达成立刻补锁，真走远只晚几秒。
                const dropNow: number = this.netDrop();
                const deepEnough: boolean = this.ema <=
                    (exitThreshold - ProximityConfig.LOCK_NET_DROP_DB - 4);
                if (!deepEnough && !isNaN(dropNow) && dropNow < ProximityConfig.LOCK_NET_DROP_DB) {
                    if (now - this.dropGateLogAt >= 10000) {
                        this.dropGateLogAt = now;
                        Logger.add('[邻近] 判远暂缓（净跌不足）：EMA=' + num0(this.ema) +
                            ' 阈值=' + exitThreshold + '，最近 ' +
                            (ProximityConfig.LOCK_NET_WINDOW_MS / 1000) + 's 净跌 ' +
                            dropNow.toFixed(1) + 'dB < ' + ProximityConfig.LOCK_NET_DROP_DB +
                            'dB（' + (winHit ? '窗口 ' + this.farWindowHits + '/' + farWindowNeed : '连续 ' +
                            this.farStreak + ' 轮') + ' 已满足，等真走远）');
                    }
                    Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, 'dropgate');
                    return;
                }
                // ★ 2026-10-26：窗口阈值可调后日志带上当前门槛，排障时不用再猜是哪套参数。
                const why: string = winHit ? '概率窗口命中 ' + this.farWindowHits + '/' + farWindowNeed
                    : '连续 ' + this.farStreak + ' 轮';
                this.transitFar(flag === 'weak' ? 'weak' : 'far', why + '：EMA=' + num0(this.ema) + ' 阈值=' + exitThreshold +
                    ' farStreak=' + this.farStreak + ' winHits=' + this.farWindowHits);
                return;
            }
        }
        Forensics.tick(this.stateName(), rawConn, med, this.ema, this.nearStreak, this.farStreak, floor, flag);
    }
    /** NEAR/BOOTSTRAP/UNKNOWN → FAR 的唯一迁移出口（含日志与取证）。 */
    private transitFar(flag: string, reason: string): void {
        const from: string = this.stateName();
        this.currentState = ProxState.FAR;
        this.proximity = '远离';
        this.nearStreak = 0;
        this.farStreak = 0;
        this.farWindowHits = 0;
        this.farWindow = [];
        this.bootstrapFarStreak = 0;
        // ★ 2026-11-15（G5）：本次远离已兑现，回升基准作废（下次离开重新取）。
        this.farBaseJudged = Number.NaN;
        // ★ 2026-11-10：本轮「判近」结束 —— 骤降基准作废，下一轮判近时重新记。
        this.nearAnchorVal = Number.NaN;
        this.nearAnchorAt = 0;
        this.earlyFarSinceAt = 0;
        Forensics.state(from, 'far', flag, 0);
        Logger.add('>>> 远离（' + reason + '）→ 锁车 <<<');
        this.lastTriggerEma = isFinite(this.ema) ? Math.round(this.ema) : 0;
        // ★ 2026-11-04：锁车方向同样记录当次阈值（供台账「自动·离开」行尾部显示）。
        this.lastTriggerEnter = this.curEnterThr;
        this.lastTriggerExit = this.curExitThr;
        this.onFar?.();
    }
    private stateName(): string {
        const n = this.currentState;
        const s = n === ProxState.NEAR ? 'near'
            : n === ProxState.FAR ? 'far'
                : n === ProxState.BOOTSTRAP ? 'bootstrap' : 'unknown';
        return s;
    }
    /**
     * ★ v53 修正：推进判远滑动窗口并重算命中数。
     *
     * v53 初版的 bug：只在"判远轮" `farWindowHits++`，从不因 near/mid 轮回退，
     * 于是语义退化成「累计 10 次判远就锁」—— 只要持续远离，尖峰根本拦不住。
     * 现在改为**每轮必推**（far/weak 推 1，其余推 0），满 12 从头部滑出，
     * 命中数每次重算，"12 轮内 ≥10 轮判远"才是真的窗口语义。
     */
    private pushWindow(isFar: boolean): void {
        // ★ 2026-11-15（G5）：**建窗那一刻**的净化值 = 回升作废的基准（安卓 `farBaseJudged`）。
        if (isFar && isNaN(this.farBaseJudged) && !isNaN(this.ema)) {
            this.farBaseJudged = this.ema;
        }
        this.farWindow.push(isFar);
        while (this.farWindow.length > ProximityConfig.FAR_WINDOW_ROUNDS) {
            this.farWindow.shift();
        }
        let hits = 0;
        for (const h of this.farWindow) {
            if (h)
                hits++;
        }
        this.farWindowHits = hits;
        // ★ 2026-11-15（G5）：窗口里一条判远证据都不剩 ⇒ 基准作废，下一个窗重新取。
        if (hits === 0) {
            this.farBaseJudged = Number.NaN;
        }
    }
    /**
     * ★ 2026-10-17（prox.outlierDb「抗干扰强度」）：脉冲干扰闸门。
     * ★★ fix116 重写为「先疑后验」—— 旧版"越限即丢"存在自锁死循环：
     *
     *   中值窗只装**已放行**的样本，被丢的样本不进窗 ⇒ 基准永远停在旧电平；
     *   而人走近 1 米就有 10~15dB 台阶，必然先被 10dB 门限判成毛刺 ⇒ 越丢基准越旧、
     *   越旧越丢。旧版的唯一出口是"连续 4 轮"（≈1.3~1.5s），期间 med=NaN、EMA 冻结，
     *   判定完全停摆 —— 11:35 那两次误动作就卡在这个窗口里。
     *
     * 新判据（两帧定夺，0.5s 出结果，脉冲照样拦）：
     *   ① 越限第 1 帧：**挂起**（不丢弃、不进窗，等下一帧）；
     *   ② 下一帧停在挂起值 ±OUTLIER_CONFIRM_TOL_DB ⇒ **真台阶**：重播种中值窗，立即放行；
     *   ③ 下一帧回到中值附近 ⇒ **一次性脉冲**：两帧一起丢（等价旧版效果，但只需 1 帧代价）；
     *   ④ 下一帧又越限但与挂起值对不上（漂移/方向反转）⇒ 计入 streak，达 ESCAPE_ROUNDS 强制放行；
     *   ⑤ 挂起超时 OUTLIER_HOLD_MS 无后续样本 ⇒ 当脉冲作废（防停帧后拿旧值误判）。
     */
    private outlierGate(v: number): number {
        const now: number = Date.now();
        const lim: number = ProximityConfig.OUTLIER_DB;
        // ⑤ 挂起超时作废：隔了十几秒才来的样本，跟旧挂起值比"是否同一电平"没有意义
        if (!isNaN(this.pendingOutlier) &&
            now - this.pendingOutlierAt > ProximityConfig.OUTLIER_HOLD_MS) {
            Logger.add('[滤波] 挂起超时 ' + Math.round(this.pendingOutlier) + 'dBm（' +
                ((now - this.pendingOutlierAt) / 1000).toFixed(1) + 's 无后续样本）→ 判为脉冲作废');
            this.clearPending();
        }
        if (this.connWindow.length < ProximityConfig.CONN_WINDOW) {
            this.clearPending();
            return v; // 窗还没满，没有可信基准，不拦
        }
        const sorted = [...this.connWindow].sort((a, b) => a - b);
        const cur = sorted[Math.floor(sorted.length / 2)];
        const dev: number = v - cur;
        // ③ 正常样本：若上一帧还挂着，说明那一帧是一次性脉冲，回收掉
        if (Math.abs(dev) <= lim) {
            if (!isNaN(this.pendingOutlier)) {
                Logger.add('[滤波] 判为脉冲 ' + Math.round(this.pendingOutlier) + 'dBm（越限 ' +
                    Math.round(this.pendingOutlierDev) + 'dB，下一帧已回到中值 ' + cur + '）→ 两帧一起丢');
                this.clearPending();
            }
            return v;
        }
        // ② 两帧停在同一侧、同一电平 ⇒ 真台阶：重播种中值窗，立即放行
        if (!isNaN(this.pendingOutlier) && this.pendingOutlierDev * dev > 0 &&
            Math.abs(v - this.pendingOutlier) <= ProximityConfig.OUTLIER_CONFIRM_TOL_DB) {
            Logger.add('[滤波] ✓ 确认真台阶 ' + v + 'dBm（挂起 ' + Math.round(this.pendingOutlier) +
                '，两帧差 ' + Math.abs(v - this.pendingOutlier) + 'dB ≤ ' +
                ProximityConfig.OUTLIER_CONFIRM_TOL_DB + '）→ 重播种中值窗，立即放行');
            // 窗从新电平重建（本帧随后由 tick 推进去），不让旧电平继续当中值基准
            this.connWindow = [this.pendingOutlier];
            // 下游「突变过滤/曲率」也认这个新电平为新常态，否则这一级真台阶会被再夹一次 10dB
            this.stepPrev = v;
            this.curvPrev = Number.NaN;
            this.curvPrev2 = Number.NaN;
            this.clearPending();
            return v;
        }
        // ④ 越限但两帧对不上：方向反转算重新起疑，同向漂移则累计，达阈值强制放行
        const reversed: boolean = !isNaN(this.pendingOutlier) && this.pendingOutlierDev * dev <= 0;
        this.outlierStreak = reversed ? 1 : this.outlierStreak + 1;
        if (this.outlierStreak >= ProximityConfig.OUTLIER_ESCAPE_ROUNDS) {
            Logger.add('[滤波] 连续 ' + this.outlierStreak + ' 轮越限且两帧对不上（' +
                (isNaN(this.pendingOutlier) ? '—' : Math.round(this.pendingOutlier)) + ' → ' + v +
                '）→ 判真实变化，清窗重建');
            this.connWindow = [];
            this.stepPrev = v;
            this.curvPrev = Number.NaN;
            this.curvPrev2 = Number.NaN;
            this.clearPending();
            return v;
        }
        this.pendingOutlier = v;
        this.pendingOutlierDev = dev;
        this.pendingOutlierAt = now;
        Logger.add('[滤波] 挂起待确认 ' + v + 'dBm（偏离中值 ' + Math.round(dev) + 'dB > ' + lim +
            '）→ 下一帧定夺真台阶/脉冲');
        return Number.NaN;
    }
    /** 清空挂起槽与越限计数（确认/作废/正常回归三处共用）。 */
    private clearPending(): void {
        this.pendingOutlier = Number.NaN;
        this.pendingOutlierDev = 0;
        this.pendingOutlierAt = 0;
        this.outlierStreak = 0;
    }
    /**
     * ★ 2026-10-17：波形整形（prox.stepJumpDb 突变过滤 + prox.curvFilterDb 曲率平滑）。
     *
     * ① 突变过滤：相邻两个净化样本单步差超过 STEP_JUMP_DB ⇒ 按 ±该值夹住。
     *    拦的是"一步跳 20dB"的形态（翻面/反射/换手），但又**不丢弃** ——
     *    真·快步走近时连续几轮各走 10dB，仍能在几百毫秒内跟上，不会误伤。
     * ② 曲率平滑：二阶差分（弯折）超过 CURV_FILTER_DB ⇒ 向上一帧回拉一半。
     *    这是改**波形本身**（画出来不再有尖峰），不是判定时事后拦。
     *    样本不足 3 帧不生效；门限 ≤ 0 视为关闭。
     *
     * 同时把本轮弯折写进 this.curvNow，供「走近/走远平滑门限」在**穿越阈值那一步**使用。
     */
    private shapeSample(v: number): number {
        let out: number = v;
        // ① 突变过滤
        if (!isNaN(this.stepPrev)) {
            const d: number = out - this.stepPrev;
            const lim: number = ProximityConfig.STEP_JUMP_DB;
            if (Math.abs(d) > lim) {
                out = this.stepPrev + (d > 0 ? lim : -lim);
            }
        }
        // ② 曲率平滑（三帧二阶差分）
        //   ★ 2026-11-07（用户：「曲率判定开关」）：开关关闭时不回拉波形 —— 与"完全不处理曲率"
        //     的语义一致（UI 同步隐藏「波形曲率平滑 / 走近平滑门限 / 走远平滑门限」三项）。
        //     curvNow 仍照常算出来：一是波形调试要看，二是重新打开开关时立即有值可用。
        this.curvNow = Number.NaN;
        if (!isNaN(this.curvPrev) && !isNaN(this.curvPrev2)) {
            const curv: number = Math.abs(out - 2 * this.curvPrev + this.curvPrev2);
            this.curvNow = curv;
            const lim2: number = ProximityConfig.CURV_FILTER_DB;
            if (ProximityConfig.CURV_ENABLE && lim2 > 0 && curv > lim2) {
                out = (out + this.curvPrev) / 2;
            }
        }
        this.curvPrev2 = this.curvPrev;
        this.curvPrev = out;
        this.stepPrev = out;
        return out;
    }
    /**
     * ★★★ 2026-11-15（用户：「按 1→3 落地」）：安卓 `ProximityRssiFilter.feed()` 的等价实现。
     *
     * 逐条对齐 `ProximityRssiFilter.kt:87-143`：
     *   ① 回归窗（最近 `REG_WINDOW=12` 个**原始样本**）→ 最小二乘外推到 now，得 pred；
     *   ② `|raw - pred| > OUTLIER_DB` 判野值 —— 不是"挂起丢弃"，而是**降 α 阻尼**
     *      （第 n 次 α = n×0.024，下限 0.02）；连续 `OUTLIER_ESCAPE_ROUNDS` 次后
     *      **强制接受 + 清回归窗**（即安卓 `prox.maxReject=3` 语义）；
     *   ③ EMA 吃 raw（**不是中位数**），正常 α = `EMA_ALPHA`；
     *   ④ 曲率回拉：d2 超 `CURV_FILTER_DB` 且开关开着时，只保留 `CURV_PULL`(35%) 步长。
     *
     * 与旧链的两点根本差别：
     *   · 野值不再把这一拍"冻住"（旧 `outlierGate` 返回 NaN ⇒ 曲线 1.5s 平台 + 一个阶跃）；
     *   · 判定值不再经过中值窗 ⇒ 不会在 -66/-70 之间整格跳。
     */
    private feedJudged(raw: number, now: number, reseed: boolean): number {
        // 断流超 STALE ⇒ 整条链作废，不拿几十秒前的旧窗外推
        if (this.lastFeedAt > 0 && now - this.lastFeedAt > ProximityConfig.FEED_STALE_MS) {
            this.regWin = [];
            this.rejCount = 0;
            this.emaHist = [];
            this.ema = Number.NaN;
        }
        this.lastFeedAt = now;
        this.regWin.push({ t: now, v: raw });
        while (this.regWin.length > ProximityConfig.REG_WINDOW) {
            this.regWin.shift();
        }
        const pred: number = this.regPrediction(now);
        let alpha: number = ProximityConfig.EMA_ALPHA;
        if (!isNaN(pred) && Math.abs(raw - pred) > ProximityConfig.OUTLIER_DB) {
            this.rejCount = this.rejCount + 1;
            if (this.rejCount >= ProximityConfig.OUTLIER_ESCAPE_ROUNDS) {
                Logger.add('[滤波] 连续 ' + this.rejCount + ' 次残差越限（' + raw + ' vs 预测 ' +
                    Math.round(pred) + '，门限 ' + ProximityConfig.OUTLIER_DB +
                    'dB）→ 判真实变化，接受并清回归窗');
                this.regWin = [];
                this.rejCount = 0;
            }
            else {
                alpha = Math.max(0.02, Math.min(ProximityConfig.EMA_ALPHA, this.rejCount * 0.024));
                Logger.add('[滤波] 野值阻尼 第 ' + this.rejCount + ' 次：α ' +
                    ProximityConfig.EMA_ALPHA + ' → ' + alpha.toFixed(3) + '（' + raw +
                    'dBm，回归预测 ' + Math.round(pred) + '）');
            }
        }
        else {
            this.rejCount = 0;
        }
        const cur: number = this.ema;
        let out: number = (isNaN(cur) || reseed) ? raw : cur + alpha * (raw - cur);
        // 曲率回拉（默认关；开时只保留 CURV_PULL 步长，安卓同口径）
        this.curvNow = Number.NaN;
        if (this.emaHist.length >= 2) {
            const v1: number = this.emaHist[this.emaHist.length - 1];
            const v0: number = this.emaHist[this.emaHist.length - 2];
            const curv: number = Math.abs(out - 2 * v1 + v0);
            this.curvNow = curv;
            if (ProximityConfig.CURV_ENABLE && ProximityConfig.CURV_FILTER_DB > 0 &&
                curv > ProximityConfig.CURV_FILTER_DB) {
                out = v1 + (out - v1) * ProximityConfig.CURV_PULL;
            }
        }
        // ★★ 2026-11-15（用户「要补」的连带修正）：把 `prox.stepJumpDb` 的语义补回值链 ——
        //   2026-11-15 的滤波链重构把这道门留在了已退役的 `shapeSample()` 里，面板能调却完全不生效。
        //   这里按安卓口径补在**判定值**上：相邻两个判定值单步超过门限 ⇒ 夹到 ±门限（防翻手机/
        //   旁车造成的瞬跳直接改变判定），不拒判、不改 α，只是不让一步跨度失控。
        //   ⚠ 默认 20dB 而 α=0.2 时单步最多只走 0.2×动态范围，正常走路基本不会触发 —— 只在
        //     真正的大台阶（如掏出手机 -90→-55）生效，属于安全兜底，不是灵敏度旋钮。
        const stepLim: number = ProximityConfig.STEP_JUMP_DB;
        if (stepLim > 0 && !isNaN(this.stepPrev) && Math.abs(out - this.stepPrev) > stepLim) {
            const stepped: number = out - this.stepPrev;
            out = this.stepPrev + (stepped > 0 ? stepLim : -stepLim);
            Logger.add('[滤波] 判定值单步 ' + stepped.toFixed(1) + 'dB 超门限 ' + stepLim +
                'dB → 夹到 ' + Math.round(out) + 'dBm');
        }
        this.emaHist.push(out);
        while (this.emaHist.length > 2) {
            this.emaHist.shift();
        }
        // 兼容旧字段（波形调试/取证会读）
        this.stepPrev = out;
        this.curvPrev = out;
        this.curvPrev2 = this.emaHist.length >= 2 ? this.emaHist[0] : Number.NaN;
        return out;
    }
    /**
     * 最小二乘外推（安卓 `regressionPrediction()`：≥3 点才做，按时间轴拟合后外推到 at）。
     * 点数不足或时间戳全同 ⇒ 返回 NaN（本帧不判野值，直接接受）。
     */
    private regPrediction(at: number): number {
        const n: number = this.regWin.length;
        if (n < 3) {
            return Number.NaN;
        }
        const t0: number = this.regWin[0].t;
        let sx: number = 0;
        let sy: number = 0;
        let sxy: number = 0;
        let sxx: number = 0;
        for (let i = 0; i < n; i++) {
            const x: number = (this.regWin[i].t - t0) / 1000;
            const y: number = this.regWin[i].v;
            sx += x;
            sy += y;
            sxy += x * y;
            sxx += x * x;
        }
        const den: number = n * sxx - sx * sx;
        if (Math.abs(den) < 1e-9) {
            return this.regWin[n - 1].v;
        }
        const slope: number = (n * sxy - sx * sy) / den;
        const itc: number = (sy - slope * sx) / n;
        return slope * ((at - t0) / 1000) + itc;
    }
    /** 把连接态样本喂进中位数窗口，返回当前中位数。 */
    /**
     * ★ 2026-11-07（口袋补偿）：重建净化链。
     *
     * 塞兜/掏出瞬间 RSSI 台阶 10~15dB，若还留在中值窗里，要再爬 1.5 秒才能反映新环境；
     * 曲率/单步的前值也会把台阶误判成"突变"。清空后第一帧重新起窗 ——
     * 与安卓 `resumeAfterPocketFlip()` 同口径。
     */
    private resetCleanWindow(): void {
        this.connWindow = [];
        this.ema = Number.NaN;
        this.curvPrev = Number.NaN;
        this.curvPrev2 = Number.NaN;
        this.stepPrev = Number.NaN;
        this.curvNow = Number.NaN;
        // ★ 2026-11-15：回归窗同样要从新电平重建，否则掏出手机后第一帧被判野值、被阻尼拖慢
        this.regWin = [];
        this.rejCount = 0;
        this.emaHist = [];
    }
    private pushConnSample(v: number): number {
        this.connWindow.push(v);
        while (this.connWindow.length > ProximityConfig.CONN_WINDOW) {
            this.connWindow.shift();
        }
        const sorted = [...this.connWindow].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)];
    }
    /** 自适应下界窗口（90 秒可读样本）。 */
    private pushFloorSample(v: number): void {
        this.floorWindow.push(v);
        while (this.floorWindow.length > ProximityConfig.FLOOR_WINDOW) {
            this.floorWindow.shift();
        }
    }
    /**
     * ★ 2026-11-13（③ 锁车净跌下限）：最近 LOCK_NET_WINDOW_MS 内的净跌（dB，正数=掉了）。
     *   参照点是窗内**最早**的 EMA；样本不足返回 NaN（调用方按"不拦"处理）。
     */
    private netDrop(): number {
        if (this.trendWin.length < 2 || isNaN(this.ema)) {
            return Number.NaN;
        }
        const now: number = Date.now();
        let baseV: number = this.trendWin[0].v;
        for (let i = 0; i < this.trendWin.length; i++) {
            const p: TrendPt = this.trendWin[i];
            if (now - p.t <= ProximityConfig.LOCK_NET_WINDOW_MS) {
                baseV = p.v;
                break;
            }
        }
        return baseV - this.ema;
    }
    /**
     * 取趋势窗首尾两点做一次差分（窗已限 8s，噪声贡献 < 0.7dB/s）。
     * 样本 < 2 或时间跨度异常时返回 NaN（调用方须判 isNaN 后走保守路径）。
     */
    private slope(): number {
        if (this.trendWin.length < 2 || isNaN(this.ema)) {
            return Number.NaN;
        }
        const first: TrendPt = this.trendWin[0];
        const dtMs: number = Date.now() - first.t;
        if (dtMs < 500) {
            return Number.NaN; // 跨度太短，差分噪声过大
        }
        return (this.ema - first.v) * 1000 / dtMs;
    }
    /**
     * ★ v53 自适应有效下界。
     *
     * 样本 < 20 个时用固定兜底（刚启动还不敢自适应）；
     * 否则 floor = median - 12dB，再夹在 [FLOOR_MIN, FLOOR_MAX]。
     *
     * ★ v53 修正（实测发现的严重缺陷）：**加一道硬约束**——
     *   floor 永远不得高于「判远阈值 - FLOOR_EXIT_GAP」。
     *   起因：强信号（-60）会把 floor 窗口灌满，算出 median-12 = -72，
     *   就算clamp 到 FLOOR_MAX，clamp 值若高于判远阈值就会出现
     *   「越靠近过车，之后走远反而读不到信号」的自锁死循环。
     *   这条约束从结构上排除了「判远路径不可达」的可能。
     */
    private resolveFloor(): number {
        if (this.floorWindow.length < 20) {
            return ProximityConfig.RSSI_VALID_MIN;
        }
        const sorted = [...this.floorWindow].sort((a, b) => a - b);
        const med: number = sorted[Math.floor(sorted.length / 2)];
        let f: number = med - ProximityConfig.FLOOR_OFFSET;
        if (f < ProximityConfig.FLOOR_MIN)
            f = ProximityConfig.FLOOR_MIN;
        if (f > ProximityConfig.FLOOR_MAX)
            f = ProximityConfig.FLOOR_MAX;
        // 硬约束：判远阈值下沿再留 8dB 余量，保证「读得到→ 能判远」永远成立
        const hardCap: number = ProximityConfig.DEFAULT_EXIT - ProximityConfig.FLOOR_EXIT_GAP;
        if (f > hardCap)
            f = hardCap;
        return f;
    }
}
function num0(v: number): string {
    if (typeof v !== 'number' || isNaN(v))
        return 'nan';
    return String(Math.round(v));
}
