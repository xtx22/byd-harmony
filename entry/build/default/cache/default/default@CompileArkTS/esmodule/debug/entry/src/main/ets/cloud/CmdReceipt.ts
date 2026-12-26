import { YES, NO, UNKNOWN } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarAction } from '../controller/CarCommands';
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Forensics } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
/**
 * 控车回执 —— **以车身反馈为主**（v53 三态化）。
 *
 * ★ 为什么必须单独一层：云端 `remoteControl` 返回的只是**受理**。
 *   code=0 意思是"云端收下了"，不是"车机执行了"。
 *
 * ════════════════════════════════════════════════════════════════════
 * ★ v53 核心修复：**回执假阴性**（12:28 / 14:33 实测两次误报）
 * ════════════════════════════════════════════════════════════════════
 * 旧逻辑两处缺陷叠加，造成「云端已下发、车其实锁/开了，我们却报 rejected
 * 「门锁已开未达成」」：
 *
 *  ① **基线短路**（旧 line 168）：`v===want && baseAlreadyWant` 直接判
 *    confirmed 并写"无需执行"。而基线 `baseVal` 与三轮后的终态 **取自
 *    同一个 realtime 端点**（BleDaemon.grabBaseline → cloud.status）。
 *    TBox 上报有延迟时，基线滞后到和终态一致 → 明明是本次解锁生效，
 *    却报成"下发前已是该状态"。用户看到的是"我的操作没起作用"。
 *  ② **基线不可信也照样短路**：基线可能是 10 小时前的缓存、可能是
 *    224 限流下抓到的半成品，`statusValid` 只检查 updateAt>0。
 *
 * v53 三处修复：
 *  A. **基线可信度前置判定**：`baseTrusted` 为假（未知/陈旧/来源不可靠）
 *     → **禁止**走 baseAlreadyWant 短路，一律走 unconfirmed。
 *  B. **verdict 由二态扩为三态**：confirmed / rejected / **unconfirmed**。
 *     unconfirmed 的含义是"已下发，但本轮无法证明达成"（224/404/字段缺失），
 *     **绝不再冒充 rejected**——谎报失败比不报更糟。
 *  C. **轮次预算由固定 3 轮改为时间窗**（见下）。
 *
 * ## ★ 为什么轮次预算要改（v53 修复 P0-1）
 *   旧代码 `MAX_ROUNDS = POLL_SCHEDULE_MS.length` 写死 = 3。遇 224 时
 *   `roundIdx` 归零切到延长节奏 [3000,5000,8000]，但 for 循环上限仍是 3 →
 *   实际只跑到 3000/5000 两档，**8000ms 那一档永远执行不到**，
 *   注释宣称的"窗口拉长到约 16s"实际只有 8s。
 *   v53 改为**时间窗**驱动（RECEIPT_WINDOW_MS），限流时延长窗口而非重置下标。
 *
 * ## ★ 为什么不能靠"多等"解决（用户纠正）
 *   延长窗口只解决"云端当时取不到"，解决不了"取到的值本身就滞后"。
 *   所以基线可信度（B）与三态（B）才是根治，窗口延长只是配套。
 */
/**
 * 轮询节奏：**先快后慢**。
 *
 * ★ 阶梯而非固定间隔：车机收到指令后 1s 内上报的占绝大多数，
 *   固定等 2.5s 会让"其实已秒回"的指令白等一轮 —— 体感是"点了没反应"。
 */
const POLL_SCHEDULE_MS: number[] = [1200, 2400, 4000];
/**
 * ★ v53：取不到数据（云端限流）时的延长核对节奏。
 * 间隔刻意拉长（3s/5s/8s）：请求越密越难从限流里出来。
 */
const POLL_SCHEDULE_THROTTLED_MS: number[] = [3000, 5000, 8000];
/** ★ v53：核对总时间窗（ms）。正常 3 轮 7.6s；遇限流每见到一次 224 延长 5s。 */
const RECEIPT_WINDOW_MS = 20000;
const THROTTLE_EXTEND_MS = 5000;
/**
 * ★ v53.1：限流延长的**总量封顶**。旧版持续 224 时每轮都 windowEnd=now+5s，
 * 窗口可被无限续期，回执协程会无限打云端 realtime 端点（加剧限流）。
 * 封顶后最长 t0 + 20s + 120s = 140s，超时按 unconfirmed 收场，交给补查机制。
 */
const THROTTLE_TOTAL_CAP_MS = 120 * 1000;
/**
 * ★ 3.06.52：**冻结早退**。
 *   20s 窗口的语义是"等车况刷新到目标态"，但如果车况连续 N 拍一字未动，
 *   说明 TBox 根本没刷新（上报滞后 / 车机还在唤醒），再拍到 20s 也不会变。
 *   实测（20261122-160259 15:53:07 启动）：6 拍 21s，每拍 `门锁=0 车门=0 车窗=1
 *   空调=0 电量=97%` 完全相同，最后照样判 unconfirmed —— 这 12s 是纯浪费。
 *   3 拍（约 8s）恒等即提前收场，结果与烧满窗口一致，交由后台补核。
 */
const FREEZE_EARLY_ROUNDS = 3;
/** ★ v53：基线新鲜度门槛。超过这个时长的基线一律视为不可信（不再短路）。 */
const BASELINE_FRESH_MS = 5 * 60 * 1000;
/**
 * ★ v53：三态回执结论。
 *  · confirmed   目标状态达成，且基线可信或本轮明确观察到变化
 *  · rejected    车身状态**明确与预期相反**，且基线可信（排除"本来就是这个状态"）
 *  · unconfirmed 已下发，但无法证明达成（限流/404/字段缺失/基线不可信）
 *     —— 新增态，专治"假阴性"。此前这类情况被谎报成 rejected。
 */
export type ReceiptVerdict = 'confirmed' | 'rejected' | 'unconfirmed';
/** 兼容旧调用方：三态里的 unconfirmed 对外就等于 unknown。 */
function legacy(verdict: ReceiptVerdict): 'confirmed' | 'rejected' | 'unknown' {
    if (verdict === 'unconfirmed')
        return 'unknown';
    return verdict;
}
/** 某条指令该看车身的哪个字段、期望什么值。 */
export interface Expect {
    /** CarStatus 里的字段名（用 switch 取，避免 ArkTS 动态索引）。 */
    field: string;
    /** 期望的终态。 */
    want: number;
    /** 人话描述，用于回执文案。 */
    desc: string;
    /**
     * ★ 2026-11-10（用户：「只换说法：云端已受理·空调已开·温度25℃」）：
     *   为真时文案**不拼「车身反馈：」前缀** —— 空调开/关一句话讲完车身结果，
     *   与「云端已受理」、温度段并列成三段（见 merge）。
     *   其它动作仍保留前缀（那是"云端受理 ≠ 车身已动"的关键区分）。
     */
    bare?: boolean;
    /**
     * ★ 3.06.42（对齐安卓 3.24.89 `CloudAckConfirm.reached()`）：判据不是"等于某值"，
     *   而是"至少 N" —— 车窗透气只要**有一扇明确开着**就算达成（openN>0），
     *   不要求恰好 1 扇（四扇全开也是达成了透气的意图）。
     */
    atLeast?: boolean;
    /**
     * ★ 3.06.42（对齐安卓 `windows_known` 前置）：判据字段之外还要先确认
     *   "车机真上报过窗位"。这个字段 `<= 0` ⇒ 本轮**没有判据**（continue 换下一轮），
     *   绝不能把"还没上报"读成"没开" —— 安卓 `if (known <= 0) return null` 就是这条。
     */
    knownField?: string;
}
/** ★ v46 导出（后台补核用）：查某指令的期望字段/值/描述；瞬时动作返回 null。 */
export function expectedFieldOf(a: CarAction): Expect | null {
    return expectOf(a);
}
function expectOf(a: CarAction): Expect | null {
    switch (a) {
        case 'unlock': return { field: 'locked', want: NO, desc: '门锁已开' };
        case 'lock': return { field: 'locked', want: YES, desc: '四门已锁' };
        case 'window': return { field: 'windowClosed', want: YES, desc: '四窗已关' };
        case 'trunk': return { field: 'trunkClosed', want: NO, desc: '后备箱已开' };
        // ★ 2026-10-17：trunkClose 是新增指令（此前 trunk_close 被错映射成开尾箱），
        //   漏了这条会落到 default ⇒ "瞬时动作，车身不留痕"，关尾箱永远拿不到回执。
        case 'trunkClose': return { field: 'trunkClosed', want: YES, desc: '后备箱已关' };
        // ★ 2026-11-10：空调开/关走「裸描述」（不带「车身反馈：」前缀）
        case 'acOn': return { field: 'acOn', want: YES, desc: '空调已开', bare: true };
        case 'acOff': return { field: 'acOn', want: NO, desc: '空调已关', bare: true };
        // ★ 3.06.42（对齐安卓 3.24.89）：**车窗透气原本没有判据** —— 落到 default 成了
        //   「已下发 · 瞬时动作不留痕」，可它明明是能核对的车身状态（窗真的会降一道缝）。
        //   安卓 `CloudAckConfirm.reached()` 的口径：`windows_known` 有值（至少一扇明确上报）
        //   才作数，且 `windows_open_n > 0` 即达成，文案「车窗已开」。
        case 'airVent':
            return {
                field: 'winOpenN', want: YES, atLeast: true, knownField: 'winKnownN',
                desc: '车窗已开', bare: true
            };
        case 'start': return { field: 'engineOn', want: YES, desc: '已上电' };
        case 'stall': return { field: 'engineOn', want: NO, desc: '已熄火' };
        // 闪灯/寻车：瞬时动作，车身不留状态，没有可核对字段
        default: return null;
    }
}
/** 取该指令对应字段的当前值（UNKNOWN = 车机没上报）。 */
function fieldOf(s: CarStatus, field: string): number {
    switch (field) {
        case 'locked': return s.locked;
        case 'windowClosed': return s.windowClosed;
        case 'trunkClosed': return s.trunkClosed;
        case 'acOn': return s.acOn;
        case 'engineOn': return s.engineOn;
        // ★ 3.06.42：车窗透气用安卓同款两个计数（-1 = 一扇都没明确上报）
        case 'winOpenN': return s.winOpenN;
        case 'winKnownN': return s.winKnownN;
        default: return UNKNOWN;
    }
}
export interface Receipt {
    verdict: ReceiptVerdict;
    /** 一句话回执，直接进台账与首页提示。 */
    text: string;
    /** 耗时 ms。 */
    costMs: number;
    /** ★ v53：是否构成"可对外报失败"（只有真 rejected 才是）。 */
    isFailure: boolean;
    /** ★ v53：基线是否可信（供上层记账与离线分析）。 */
    baseTrusted: boolean;
}
class CmdReceiptImpl {
    /**
     * 确认一条指令的执行结果。
     *
     * @param action     刚下发的指令
     * @param baseline   下发**之前**的车况（可空）
     * @param fetch      拉一次最新车况（由 BleDaemon 注入）
     */
    async confirm(action: CarAction, baseline: CarStatus | null, fetch: () => Promise<CarStatus | null>): Promise<Receipt> {
        const t0: number = Date.now();
        const exp: Expect | null = expectOf(action);
        if (exp === null) {
            return {
                verdict: 'unconfirmed',
                // ★ 1.96（2026-10-30 用户：闪灯台账「…✓已下发（未确认）· 瞬时动作，车身不留痕，以云端受理为准（0ms）」
                //   →「已下发 · 瞬时动作不留痕」）：文案由 merge 统一拼接「 · 」，这里只说事实。
                text: '已下发 · 瞬时动作不留痕',
                costMs: Date.now() - t0,
                isFailure: false,
                baseTrusted: false,
            };
        }
        const want: number = exp.want;
        // ★ 3.06.42：判据支持「至少 N」（车窗透气 openN>=1）。其余动作仍是等值判定。
        const atLeast: boolean = exp.atLeast === true;
        const hit = (v: number): boolean => {
            return atLeast ? v >= want : v === want;
        };
        const baseVal: number = baseline === null ? UNKNOWN : fieldOf(baseline, exp.field);
        // ★ v53 修复 A：**基线可信度前置判定**。
        //   不可信的三种情形：① 根本没抓到；② 抓到但该字段是 UNKNOWN；
        //   ③ 抓到但太旧（>5 分钟，那证明不了"下发前"是什么状态）。
        //   可信时 baseAlreadyWant 短路才允许生效。
        const baseTrusted: boolean = baseline !== null
            && baseVal !== UNKNOWN
            && (Date.now() - baseline.updateAt) <= BASELINE_FRESH_MS;
        const baseAlreadyWant: boolean = baseTrusted && hit(baseVal);
        if (baseline !== null && !baseTrusted) {
            Logger.add('[回执] 基线不可信（值=' + baseVal + '，' +
                (baseline.updateAt > 0 ? Math.floor((Date.now() - baseline.updateAt) / 1000) + 's 前更新'
                    : '从未更新') + '）→ 禁止"无需执行"短路，本轮只按终态判定');
        }
        /**
         * ★ 3.06.41（用户 2026-11-22 02:27:11「开空调提示基线不可信」）：
         *   `baseline === null`（车机休眠/TBox 空壳帧，压根没抓到下发前车况）是最常见的一档 ——
         *   02:27:11 就是这种：云端返回空壳帧（onlineState=-1）⇒ baseline 为 null ⇒ baseTrusted=false，
         *   于是明明是**成功**的一条，回执却挂着「（基线不可信，按终态确认）」这种实现口径的话，
         *   用户只会以为出了错。核对本身是走通的（5 轮、14.4s、终态 acOn=1 → confirmed）。
         *   ⇒ 把"为什么只能靠终态"分三档说人话，并且**成功时不再提"基线不可信"**：
         *     · 压根没抓到   → 成功时一字不提（进日志与 F53 的 bTrust 就够）；
         *     · 字段没上报   → 「下发前该状态未上报」；
         *     · 基线下发前太旧 → 「下发前车况已 Ns 未更新」。
         *   只有真无法断定（unconfirmed）才把原因摊开写，那才是需要解释的场合。
         */
        let baseWhy: string = '';
        if (baseline === null) {
            baseWhy = '未取到下发前车况';
        }
        else if (baseVal === UNKNOWN) {
            baseWhy = '下发前该状态未上报';
        }
        else {
            baseWhy = '下发前车况已 ' + Math.floor((Date.now() - baseline.updateAt) / 1000) + 's 未更新';
        }
        let lastKnown: number = baseVal;
        let sawThrottled: boolean = false; // 见过 224 限流
        let sawFetchError: boolean = false; // 见过其他异常
        let gotRounds: number = 0; // 真正取到数据的轮次数
        /**
         * ★ v53.3（P1 修复）：核对期间数据是否"动过"。
         * 19:06 实录：车已被 BLE 解锁，TBox 车况滞后恒报"已锁"，三轮取到的值
         * 与基线一字不差 → 旧逻辑判 rejected「门锁已开未达成」——假阴性。
         * 只要某轮取到的值与基线不同（数据在动），才说明车况是活的、判 rejected 有底；
         * 全程纹丝不动 → 大概率上报滞后，必须降级 unconfirmed。
         */
        let sawChange: boolean = false;
        let schedule: number[] = POLL_SCHEDULE_MS;
        let roundIdx: number = 0;
        // ★ v53 修复 C：**时间窗驱动**，不再是固定 3 轮。
        //   遇 224 → 窗口延长 THROTTLE_EXTEND_MS + 切到拉稀节奏（**不重置 roundIdx**，
        //   否则会把已消耗的下标丢掉，正是旧代码"注释 16s 实际 8s"的成因）。
        let windowEnd: number = t0 + RECEIPT_WINDOW_MS;
        let round: number = 0;
        for (;;) {
            const now: number = Date.now();
            if (now >= windowEnd)
                break;
            const wait: number = Math.min(schedule[roundIdx % schedule.length], windowEnd - now);
            await sleep(Math.max(200, wait));
            roundIdx++;
            round++;
            let s: CarStatus | null = null;
            try {
                s = await fetch();
            }
            catch (e) {
                const msg: string = (e as Error).message;
                // ★ 2026-10-17：只认真 224。`code=2 网络繁忙` 是通用拒受理（缺 PIN 会话态 /
                //   报文非法 / 车机休眠），被当限流会让回执核对白等到 3s/5s/8s 慢节奏。
                if (msg.indexOf('code=224') >= 0) {
                    if (!sawThrottled) {
                        sawThrottled = true;
                        schedule = POLL_SCHEDULE_THROTTLED_MS;
                        Logger.add('[回执] 云端限流（224）→ 后续核对改用拉稀节奏（3s/5s/8s），' +
                            '窗口延长（累计上限 ' + (THROTTLE_TOTAL_CAP_MS / 1000) + 's）');
                    }
                    // ★ v53.1 修复：旧版 windowEnd = now + 5s 会把剩余窗口**截短**
                    //   （第 2s 撞限流反而把 18s 剩余缩成 5s，与"延长"语义相反），
                    //   且持续 224 时可被无限续期。改为只延不缩 + 总量封顶。
                    windowEnd = Math.min(Math.max(windowEnd, now + THROTTLE_EXTEND_MS), t0 + RECEIPT_WINDOW_MS + THROTTLE_TOTAL_CAP_MS);
                }
                else {
                    sawFetchError = true;
                    Forensics.cloud('receipt', false, Date.now() - now, classify(msg));
                }
                Logger.add('[回执] 第 ' + round + ' 次取车况异常：' + msg);
                Forensics.cloud('fetch', false, 0, classify(msg));
            }
            if (s === null)
                continue;
            // ★ 3.06.42（对齐安卓 `windows_known <= 0 → null`）：判据字段之外先过"车机真上报过窗位"，
            //   否则「还没上报」会被读成「没开」——车窗透气最容易踩这个。
            if (exp.knownField !== undefined) {
                const kn: number = fieldOf(s, exp.knownField);
                if (kn <= 0) {
                    continue; // 本轮没有判据，换下一轮（不算失败）
                }
            }
            const v: number = fieldOf(s, exp.field);
            if (v === UNKNOWN)
                continue; // 车机没上报这个字段，不作数
            gotRounds++;
            if (baseVal !== UNKNOWN && v !== baseVal) {
                sawChange = true; // 数据动过 → 车况是活的
            }
            lastKnown = v;
            // ★ 3.06.52：冻结早退 —— 车况连续 N 拍与基线一字不差，窗口再长也不会变。
            if (gotRounds >= FREEZE_EARLY_ROUNDS && !sawChange && v === baseVal) {
                Logger.add('[回执] 已连续 ' + gotRounds + ' 拍与基线恒等（车况未刷新）→ 提前收场，不等满 '
                    + (RECEIPT_WINDOW_MS / 1000) + 's 窗口');
                break;
            }
            if (hit(v)) {
                // ★ 2026-11-10 夜（用户：「删除C段」）：不再拼「（下发前已是该状态，无需执行）」。
                //   为什么删：这话本身不准。22:56:40 / 22:56:51 两次调温，温度（24℃ / 23℃）
                //   是**真的随报文下发到车端**的（remoteControl 均 200），可回执只核对 acOn
                //   一个字段 —— 空调本来就开着 → 判成"无需执行"，用户看到的是"我按了没反应"。
                //   现在 confirmed 一律只说结果（`云端已受理·空调已开·温度23℃`），
                //   "这次到底执行没执行"由运行日志与 Forensics 承担，不进台账。
                //   baseAlreadyWant 仍保留：line 307 的"数据没动过"判定还要用它。
                const pre: string = exp.bare === true ? '' : '车身反馈：';
                // ★ 3.06.41：成功时只在"有基线但不可信"时才补一句人话原因；
                //   baseline 为 null（压根没抓到下发前车况，最常见）时一字不提。
                const text: string = pre + exp.desc
                    + (baseTrusted || baseline === null ? '' : '（' + baseWhy + '，按终态确认）');
                Forensics.receipt('confirmed', exp.field, baseVal, baseTrusted, gotRounds, Date.now() - t0, sawThrottled, Date.now() - t0);
                return {
                    verdict: 'confirmed', text: text, costMs: Date.now() - t0,
                    isFailure: false, baseTrusted: baseTrusted,
                };
            }
        }
        const costMs: number = Date.now() - t0;
        // ★ v53 修复 B：一轮数据都没取到 → **unconfirmed**，不再谎报失败。
        if (gotRounds === 0) {
            let why: string;
            if (sawThrottled) {
                why = '已下发 · 云端限流（code=224）暂无法核对，约 2 分钟后自动补核';
            }
            else if (sawFetchError) {
                why = '已下发 · 云端查询失败暂无法核对，约 2 分钟后自动补核';
            }
            else {
                why = '已下发 · 车机未上报该状态（可能休眠/离线），无法确认';
            }
            Forensics.receipt('unconfirmed', exp.field, baseVal, baseTrusted, 0, costMs, sawThrottled, costMs);
            return {
                verdict: 'unconfirmed', text: why, costMs: costMs,
                isFailure: false, baseTrusted: baseTrusted,
            };
        }
        // ★ v53：取到数据但始终不符 —— **基线不可信时也不能判 rejected**
        //   （那正是 12:28/14:33 的假阴性形态：基线滞后，与终态一致但车其实刚被操作过）。
        if (!baseTrusted) {
            Forensics.receipt('unconfirmed', exp.field, baseVal, baseTrusted, gotRounds, costMs, sawThrottled, costMs);
            return {
                verdict: 'unconfirmed',
                text: '已下发 · 车身暂未反馈「' + exp.desc + '」（' + gotRounds + ' 次核对，' +
                    baseWhy + '，无法断定是否生效，请以实际车身为准）',
                costMs: costMs, isFailure: false, baseTrusted: false,
            };
        }
        // ★ v53.3（P1 修复）：**冻结检测**。全程取到的值与基线一字不差（从未变化），
        //   说明车况很可能根本没刷新（TBox 上报滞后）——此时判 rejected 与 12:28/14:33
        //   及 19:06 的假阴性同源。降级 unconfirmed，交给 2/5 分钟补核；判失败必须
        //   以"观察到数据变化且终态不符"为前提（数据在动 = 车况是活的）。
        if (!sawChange && !baseAlreadyWant) {
            Forensics.receipt('unconfirmed', exp.field, baseVal, baseTrusted, gotRounds, costMs, sawThrottled, costMs);
            Logger.add('[回执] ' + gotRounds + ' 次核对值与基线恒等（数据疑似未刷新）→ 降级 unconfirmed');
            return {
                verdict: 'unconfirmed',
                text: '已下发 · 车身状态未见变化（可能上报滞后，' + gotRounds + ' 次核对），请以实际车身为准',
                costMs: costMs, isFailure: false, baseTrusted: baseTrusted,
            };
        }
        Forensics.receipt('rejected', exp.field, baseVal, baseTrusted, gotRounds, costMs, sawThrottled, costMs);
        return {
            verdict: 'rejected',
            text: (exp.bare === true ? '' : '车身反馈：') + exp.desc +
                '未达成（' + gotRounds + ' 次核对均不符）',
            costMs: costMs, isFailure: true, baseTrusted: true,
        };
    }
    /**
     * 把回执并进详情文案（台账/通知都用它）。
     * ★ v53：unconfirmed 绝不出现"失败"字样，与 confirmed 明确区分。
     * ★ 1.96（2026-10-30 用户简化台账）：两条分支都不再拼耗时，「未确认」标签也不再
     *   重复堆前缀（回执文本自己以「已下发 · …」开头）。
     * ★ 2026-11-10（用户：「只换说法：云端已受理·空调已开·温度25℃」）：
     *   ① 段间分隔符 ` · ` → `·`（不再带空格）；
     *   ② 开空调的温度作为**最后一段**单独拼（`温度25℃`），不再写「（含温度设定）」。
     *   目标形态：
     *     confirmed   → 云端已受理·四门已锁 ／ 云端已受理·空调已开·温度25℃
     *     unconfirmed → 云端已受理·已下发·瞬时动作不留痕
     *
     * @param tempC 本次开空调下发的温度（℃），-1 = 未带温度（不拼该段）。
     */
    merge(detail: string, r: Receipt, tempC: number = -1): string {
        const parts: string[] = [];
        if (detail.length > 0)
            parts.push(detail);
        if (r.verdict === 'rejected') {
            parts.push('✗' + r.text);
        }
        else {
            parts.push(r.text);
        }
        if (tempC >= 0)
            parts.push('温度' + Math.round(tempC) + '℃');
        return parts.join('·');
    }
    /** ★ v53：给通知用的一行短结论（统一口径，全 App 只有这一处生成）。 */
    notifyText(label: string, r: Receipt): {
        title: string;
        ok: boolean;
    } {
        if (r.verdict === 'confirmed')
            return { title: label + ' ✓ 成功', ok: true };
        if (r.verdict === 'rejected')
            return { title: label + ' ✗ 失败', ok: false };
        return { title: label + ' ✓已下发（未确认）', ok: true };
    }
    /** ★ v53：旧口径桥接（给还没升级的调用方）。 */
    legacyVerdict(v: ReceiptVerdict): 'confirmed' | 'rejected' | 'unknown' {
        return legacy(v);
    }
}
function classify(msg: string): string {
    if (msg.indexOf('224') >= 0 || msg.indexOf('繁忙') >= 0)
        return 'throttle224';
    if (msg.indexOf('404') >= 0)
        return 'http404';
    if (msg.indexOf('超时') >= 0 || msg.indexOf('timeout') >= 0)
        return 'netTimeout';
    if (msg.indexOf('解析') >= 0)
        return 'parseErr';
    return 'other';
}
function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
        setTimeout(() => resolve(), ms);
    });
}
export const CmdReceipt = new CmdReceiptImpl();
