import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { dataTimeMs } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import type { PageMask3d } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
/**
 * ★ 2026-11-09 晚（用户：「复现安卓的 3 分钟上电回执能力」）：
 * **电源位自动排查** —— 把"手工抓 20 帧 b15 对齐云端"这一步做成常驻探针。
 *
 * ## 要解决的问题
 *   安卓的 `BleDirectSession.maybeEnterRemoteChannel()` 用 `st.readyLight == 0`
 *   直接判"熄火"，也就是**任何时刻都能读到电源**。我们读不到：
 *   0x3D 的 8 个数据字节（b6..b13）已被 16 个槽 + 4 个窗百分比占满，
 *   b3/b4/b16 恒为 `00/03/00`、b14 恒 `FF`，**唯一没认领的只有 b5（页号）和 b15（掩码）**。
 *   ⇒ 电源位如果真在 0x3D 里，只能在这两个字节里；不在的话，就永远只能靠
 *     指令回执（`CarStateBle.START_HOLD_MS` 那 3 分钟）+ 云端。
 *
 * ## 为什么不直接下结论
 *   11-09 晚已经用 12 份日志 / 10014 帧做过一次离线对齐（上电 3901 / 熄火 6113，
 *   ±180s 配对）：b5.1 差 0.62、b15.4 差 0.59，**没有任何一位能分离两组**。
 *   但那次配对有两个硬伤，导致结论只能是"没有强证据"而不是"没有这一位"：
 *     ① 云端 `engineOn` 有 15~60s 的车端延迟，±180s 的宽松配对把噪声放到了最大；
 *     ② 样本里"上电"全是**远程上电**（车没进入 READY），而安卓的 `readyLight`
 *        是 READY 灯 —— 真正踩刹车启动时它才翻。远程上电样本再多也验不出来。
 *   所以不写死"没有"，改成**在线持续取证**：等用户某天上车真启动一次，
 *   探针自己会把那几帧和云端对上，够样本就给出结论。
 *
 * ## 采样规则（为什么这么严）
 *   ① **必须帧新鲜**：页号/掩码取自最近一帧，超过 30s 就不是"这一刻的车"；
 *   ② **帧与云端要同步**：云端 `dataTime`（车端采集时刻）与帧到达时刻相差
 *      超过 30s 就丢弃 —— 这是全流程唯一能压住"云端旧帧"噪声的手段，
 *      不这么做，采到的全是"上电的帧配着熄火的云端值"；
 *   ③ **槽位无效就不采**（11-09 夜补）：b9.3 无效 = 手上这帧的 b6~b9 是半成品
 *      （未采集快照页/CRC 错/上电瞬态），而 page/mask 是"每帧都记"的 —— 于是刚连上
 *      那几帧会产出「页 0x19 / 掩码 0x00」这种假熄火证据。整条丢，不留。
 *   ④ **同类重复不刷屏**：page / mask / 电源都没变就去重。**上电 15s、熄火 60s**
 *      （11-09 夜改：原来一刀切 60s，一次 READY 只能留 1~3 条，攒 20 条得踩 20 次刹车）；
 *   ⑤ 只认 `engineOn` 0 / 1，`-1`（云端不知道）一律不采 —— 拿未知当真值是自欺。
 *
 * ## 判据
 *   对每个候选算"分离度" = |P(候选成立 | 上电) − P(候选成立 | 熄火)|。
 *   候选三组：① 出现过的每个页号；② 出现过的每个掩码 + 掩码的 8 个位；
 *   ③ **b9.3 的每个取值 0~3** —— 它是 16 个槽里唯一没认领的那个，
 *      既可能是天窗位置，也可能是安卓的 `readyLight`，编码上分不开，只能一起验。
 *   要求两类各 ≥ `MIN_PER_CLASS`(20) 条，**且上电覆盖 ≥ `MIN_ON_SESSIONS`(6) 次独立上电**
 *   （放开上电去重后，一次 READY 就能产 10 条，条数会骗人），才给结论；
 *   分离度 ≥ 0.95 才敢说"疑似电源位"。
 *   就算真到了 0.95 也**不会自动接管**车况（见 `powerBitConfirmed()` 的注释）——
 *   电源判错比判慢伤人得多，必须人工复核后改代码。
 */
export class PowerProbe {
    /** 帧龄上限：超过它就认为页号/掩码不是"这一刻"的。 */
    static readonly FRAME_MAX_AGE_MS: number = 30 * 1000;
    /** 帧到达时刻与云端 dataTime 的最大偏差（超过就丢弃这条样本）。 */
    static readonly SYNC_MS: number = 30 * 1000;
    /** 同类样本的最小间隔（熄火样本很密，去重防灌满）。 */
    static readonly DEDUP_MS: number = 60 * 1000;
    /**
     * ★ 2026-11-09 夜：**上电样本**的去重窗口，比熄火的小到 1/4。
     *
     * 为什么上电要单独给一个：一次 READY 也就 3 分钟，而车况一变才有帧。原来 60s 一刀切
     * 意味着「一次上电最多留 1~3 条」，攒 20 条得踩 20 次刹车 —— 22:12 那批样本
     * 正是卡在这儿（上电 6 条、且页型一变才多记一条）。放到 15s 后，一次 READY
     * 能留 6~10 条，既压得住抖动，又不会把同一物理事件记成几十条。
     * 代价是「条数够了但全来自同一次上电」，所以另加 `MIN_ON_SESSIONS` 兜底。
     */
    static readonly DEDUP_ON_MS: number = 15 * 1000;
    /** 每类最少样本数，不足不给结论。 */
    static readonly MIN_PER_CLASS: number = 20;
    /**
     * ★ 2026-11-09 夜：**上电会话数**门槛。
     *
     * 放开上电去重后有新陷阱：一次 READY 能产出 10 条样本，看着"够 20 条了"，
     * 其实全来自同一个物理事件 —— 20 条高度相关的样本，统计效力远不如 20 次独立上电。
     * 所以条数之外还要求至少 6 个不同会话（熄火→上电算一次）。
     */
    static readonly MIN_ON_SESSIONS: number = 6;
    /** 视为"疑似电源位"的分离度门槛。 */
    static readonly CONFIDENT: number = 0.95;
    /** 环形容量（约 40 字节/条 ⇒ 上限约 12KB，落盘无压力）。 */
    static readonly KEEP: number = 300;
    private static samples: PwrSample[] = [];
    private static loaded: boolean = false;
    /** 上次真正入样的时刻（去重用）。 */
    private static lastAddAt: number = 0;
    private static lastKey: string = '';
    /** ★ 2026-11-09 夜：上电会话编号（熄火→上电 +1），用来识别"多条样本来自同一次上电"。 */
    private static sessId: number = 0;
    /** 上一拍的电源结论（-1 未知 / 0 / 1），用于检测"进入上电"这个边沿。 */
    private static lastOn: number = -1;
    /**
     * 云端车况落地时调一次（`AppStore.applyStatus` 里）。
     *
     * 放在这里而不是 `CloudController`：只有落地的那份才是"最终展示给用户的真值"，
     * 也才和帧侧读数处在同一条时间线上。
     *
     * @param s 刚落地的那份云端车况（只用来取 `dataTime` 做帧↔云同步校验）
     * @param engineOn **当前最可信的电源结论**（0 / 1 / -1），由调用方传
     *                 `CarStateBle.engineOn()` —— 它已经综合了蓝牙回执与云端：
     *                 回执有效期内给的是回执（指令执行的硬事件，无延迟），
     *                 过期或没有回执才退到云端（有 15~60s 车端延迟）。
     *
     *   为什么不直接读 `s.engineOn`：那是云端原始值，上电后头一分钟它还是"熄火"
     *   （车机没上报），拿它当标签会把"上电的帧"全标成熄火 —— 这批样本正好
     *   是最关键的上电样本，标错一次胜过一次采样。
     */
    static note(s: CarStatus, engineOn: number): void {
        const eo: number = engineOn;
        if (eo !== 0 && eo !== 1) {
            return;
        }
        const pm: PageMask3d = Frame3dProbe.pageMask();
        if (pm.ageMs < 0 || pm.page < 0) {
            return;
        }
        if (pm.ageMs > PowerProbe.FRAME_MAX_AGE_MS) {
            return;
        }
        // ★ 2026-11-09 夜（锁位/槽位口径改成"连接期间一直有效"后的配套保险）：
        //   上一条连接留下的帧在 `noteLinkUp()` 之后**不算数** —— 否则刚回连的几秒里
        //   会把半小时前的槽位配着刚拉到的云端车况，喂进去一条假配对样本。
        if (!Frame3dProbe.hasFrameInLink()) {
            return;
        }
        // ② 帧 ↔ 云端同步校验。dataTime 缺失时不做这层（宁可少一层噪声过滤，
        //   也别把整条链路堵死 —— 有些固件就是不给 dataTime）。
        const carAt: number = dataTimeMs(s);
        if (carAt > 0) {
            const frameAt: number = Date.now() - pm.ageMs;
            if (Math.abs(frameAt - carAt) > PowerProbe.SYNC_MS) {
                return;
            }
        }
        PowerProbe.ensure();
        // ③ 槽位可信性（见下：b9.3 无效 ⇒ 整条丢）
        // b9.3 走**有效帧**的时钟（`validAgeMs`），不是页号那套"每帧都记"的时钟：
        // 未采集快照页 / CRC 错 / 上电瞬态帧都不会更新槽位，直接读 `slots[15]` 会拿到
        // 上一帧的旧值。过期就记 -1。
        const vAge: number = Frame3dProbe.validAgeMs();
        const s93: number = (vAge >= 0 && vAge <= PowerProbe.FRAME_MAX_AGE_MS)
            ? Frame3dProbe.spareSlotVal() : -1;
        // ★ 2026-11-09 夜：**没有可信槽位就整条丢**（原来只把它记成 -1 继续入样）。
        //   page/mask 是"每帧都记"的，而 b6~b9 只在有效帧里更新 —— 于是刚连上那几帧
        //   会产出「页 0x19 / 掩码 0x00 / b9.3 无效」这种记录（22:04 实测两条）。
        //   它不是"车熄火时的帧长相"，只是链路刚建好、快照还没采回来；留着只会给
        //   「掩码 0x00 ⇒ 熄火」喂假相关，宁可不要。
        if (s93 < 0) {
            return;
        }
        const now: number = Date.now();
        // ④ 上电会话：熄火→上电的边沿开一个新会话（同一次上电内的多条样本共用一个号）
        if (eo === 1 && PowerProbe.lastOn !== 1) {
            PowerProbe.sessId++;
            Logger.add('[电源位] 第 ' + PowerProbe.sessId + ' 次上电会话开始采样（上电去重窗口 '
                + Math.round(PowerProbe.DEDUP_ON_MS / 1000) + 's）');
        }
        PowerProbe.lastOn = eo;
        const sess: number = eo === 1 ? PowerProbe.sessId : -1;
        // ⑤ 同类去重：上电 15s / 熄火 60s（理由见 DEDUP_ON_MS）
        // 去重键带上会话号：跨会话的同款帧必须各记一条，否则第二次上电会被第一次压掉。
        const key: string = pm.page + ':' + pm.mask + ':' + eo + ':' + sess;
        const dedup: number = eo === 1 ? PowerProbe.DEDUP_ON_MS : PowerProbe.DEDUP_MS;
        if (key === PowerProbe.lastKey && now - PowerProbe.lastAddAt < dedup) {
            return;
        }
        PowerProbe.lastKey = key;
        PowerProbe.lastAddAt = now;
        const one: PwrSample = { t: now, page: pm.page, mask: pm.mask, s93: s93, on: eo, sess: sess };
        PowerProbe.samples.push(one);
        while (PowerProbe.samples.length > PowerProbe.KEEP) {
            PowerProbe.samples.shift();
        }
        // 上电样本很稀缺（一晚上可能就一两次），必须立刻落盘；
        // 熄火样本满地都是，攒着写即可（每 10 条）。
        if (eo === 1 || PowerProbe.samples.length % 10 === 0) {
            PowerProbe.save();
        }
    }
    /** 面板一行字：样本量 + 当前最佳候选。没有帧时给"等帧"。 */
    static verdictText(): string {
        PowerProbe.ensure();
        const nOn: number = PowerProbe.count(1);
        const nOff: number = PowerProbe.count(0);
        if (nOn + nOff === 0) {
            return '电源位探测：还没有配对样本（需蓝牙帧 + 同刻云端车况）';
        }
        const sess: number = PowerProbe.onSessions();
        // ★ 2026-11-09 夜：把"条数 / 独立上电次数"一起摆出来 —— 一次 READY 现在能
        //   产出好几条，只看条数会高估证据强度。
        const head: string = '电源位探测：上电 ' + nOn + ' 条/' + sess + ' 次 · 熄火 ' + nOff;
        const best: CandScore | null = PowerProbe.best();
        if (best === null) {
            return head + ' · 候选不足';
        }
        let t: string = head + ' · 最佳 ' + best.name + ' 分离度 ' + PowerProbe.pct(best.score) +
            '（上电 ' + PowerProbe.pct(best.pOn) + ' / 熄火 ' + PowerProbe.pct(best.pOff) + '）';
        if (nOn < PowerProbe.MIN_PER_CLASS || nOff < PowerProbe.MIN_PER_CLASS) {
            t += ' · 样本不足（需各 ' + PowerProbe.MIN_PER_CLASS + ' 条）';
        }
        else if (sess < PowerProbe.MIN_ON_SESSIONS) {
            t += ' · 上电会话不足（' + sess + '/' + PowerProbe.MIN_ON_SESSIONS +
                ' 次，条数够但来自同几次上电）';
        }
        else if (best.score >= PowerProbe.CONFIDENT) {
            t += ' · ★ 疑似电源位，需人工复核';
        }
        else {
            t += ' · 尚不可分';
        }
        return t;
    }
    /**
     * 是否已有一个"分离度足够"的候选。
     *
     * ⚠ **故意不接进 `CarStateBle`**：这个返回值只用于面板提示与日志。
     *   电源读错会直接让首页撒谎（"已启动"实际熄着火），责任太大，
     *   必须是"人看了样本、确认物理含义"之后改代码，不能靠一个相关系数自动接管。
     */
    static powerBitConfirmed(): boolean {
        PowerProbe.ensure();
        if (PowerProbe.count(1) < PowerProbe.MIN_PER_CLASS ||
            PowerProbe.count(0) < PowerProbe.MIN_PER_CLASS) {
            return false;
        }
        // 条数够了还不够：必须覆盖足够多次独立上电，否则全是同一次 READY 的重复采样
        if (PowerProbe.onSessions() < PowerProbe.MIN_ON_SESSIONS) {
            return false;
        }
        const best: CandScore | null = PowerProbe.best();
        return best !== null && best.score >= PowerProbe.CONFIDENT;
    }
    /** 样本总条数（面板/日志用）。 */
    static sampleCount(): number {
        PowerProbe.ensure();
        return PowerProbe.samples.length;
    }
    /**
     * ★ 2026-11-09 夜：上电样本覆盖了几次**独立上电**（同一会话内多点采样只算一次）。
     *
     * 老样本没有 `sess` 键 ⇒ 全部按 -1 处理、不计入会话数 —— 这是故意的：
     * 那批样本本来就无法证明"来自几次上电"，宁可少算也不虚报。
     */
    static onSessions(): number {
        PowerProbe.ensure();
        const ids: number[] = [];
        for (let i = 0; i < PowerProbe.samples.length; i++) {
            const s: PwrSample = PowerProbe.samples[i];
            if (s.on !== 1) {
                continue;
            }
            const id: number = s.sess === undefined ? -1 : s.sess;
            if (id < 0) {
                continue;
            }
            if (ids.indexOf(id) < 0) {
                ids.push(id);
            }
        }
        return ids.length;
    }
    // ══════════════ 内部 ══════════════
    private static count(on: number): number {
        let n: number = 0;
        for (let i = 0; i < PowerProbe.samples.length; i++) {
            if (PowerProbe.samples[i].on === on) {
                n++;
            }
        }
        return n;
    }
    /**
     * 最佳候选 = 分离度最高的那个（页号 / 掩码 / 掩码的某一位）。
     *
     * 为什么把"掩码的位"单独拆出来：b15 实测只有 0x00/0x10/0x12/0x16/0x20/0x22/0x26
     * 七种取值，按整字节比会把"0x12 和 0x16 共享的 bit4"这种共性拆散 ——
     * 真正可能是电源标志的往往就是其中一位。
     */
    private static best(): CandScore | null {
        const nOn: number = PowerProbe.count(1);
        const nOff: number = PowerProbe.count(0);
        if (nOn === 0 || nOff === 0) {
            return null;
        }
        const cands: CandScore[] = [];
        // 页号候选
        const pages: number[] = PowerProbe.distinct((s: PwrSample): number => s.page);
        for (let i = 0; i < pages.length; i++) {
            cands.push(PowerProbe.score('页 0x' + PowerProbe.hex(pages[i]), (s: PwrSample): boolean => s.page === pages[i], nOn, nOff));
        }
        // 掩码整字节候选
        const masks: number[] = PowerProbe.distinct((s: PwrSample): number => s.mask);
        for (let i = 0; i < masks.length; i++) {
            cands.push(PowerProbe.score('掩码 0x' + PowerProbe.hex(masks[i]), (s: PwrSample): boolean => s.mask === masks[i], nOn, nOff));
        }
        // 掩码的每一位候选
        for (let k = 0; k < 8; k++) {
            const bit: number = 1 << k;
            cands.push(PowerProbe.score('b15.' + k, (s: PwrSample): boolean => (s.mask & bit) !== 0, nOn, nOff));
        }
        // b9.3 的每个取值候选（0~3）。它是"唯一未认领的槽"，两种身份都说得通：
        // 天窗位置（0 = 全关，1~3 = 各档）或 readyLight（0 = 灭 / 1 = 亮）。
        // 只有真 READY 一次才能分开 —— 所以必须当候选一起验，不能凭恒 0 就否掉。
        for (let v = 0; v <= 3; v++) {
            cands.push(PowerProbe.score('b9.3=' + v, (s: PwrSample): boolean => s.s93 === v, nOn, nOff));
        }
        let best: CandScore | null = null;
        for (let i = 0; i < cands.length; i++) {
            if (best === null || cands[i].score > best.score) {
                best = cands[i];
            }
        }
        return best;
    }
    private static score(name: string, hit: (s: PwrSample) => boolean, nOn: number, nOff: number): CandScore {
        let a: number = 0;
        let b: number = 0;
        for (let i = 0; i < PowerProbe.samples.length; i++) {
            const s: PwrSample = PowerProbe.samples[i];
            if (!hit(s)) {
                continue;
            }
            if (s.on === 1) {
                a++;
            }
            else {
                b++;
            }
        }
        const pOn: number = a / nOn;
        const pOff: number = b / nOff;
        const rec: CandScore = {
            name: name, score: Math.abs(pOn - pOff), pOn: pOn, pOff: pOff
        };
        return rec;
    }
    private static distinct(pick: (s: PwrSample) => number): number[] {
        const out: number[] = [];
        for (let i = 0; i < PowerProbe.samples.length; i++) {
            const v: number = pick(PowerProbe.samples[i]);
            if (out.indexOf(v) < 0) {
                out.push(v);
            }
        }
        return out;
    }
    private static pct(v: number): string {
        return Math.round(v * 100) + '%';
    }
    private static hex(v: number): string {
        const h: string = v.toString(16).toUpperCase();
        return h.length < 2 ? '0' + h : h;
    }
    private static ensure(): void {
        if (PowerProbe.loaded) {
            return;
        }
        PowerProbe.loaded = true;
        const raw: string = Preferences.powerProbeRaw();
        if (raw.length === 0) {
            return;
        }
        try {
            const arr: PwrSample[] = JSON.parse(raw) as PwrSample[];
            if (arr !== null && arr !== undefined) {
                // ★ 2026-11-09 夜：**旧格式样本整体作废**。
                //   两个理由：① 那批样本里混着"未采集快照页"（页 0x19/掩码 0x00、b9.3 无效），
                //   正是新规则要丢的垃圾；② 它们没有会话号，无法证明来自几次独立上电 ——
                //   留着会让「上电会话数」永远差一截，把结论永久卡在"会话不足"。
                //   与其带着脏数据算分离度，不如清空重采（22:12 已用那批算出"无候选够格"，
                //   结论已归档，数据本身没有保留价值）。
                let legacy: boolean = false;
                for (let i = 0; i < arr.length; i++) {
                    if (arr[i].sess === undefined) {
                        legacy = true;
                        break;
                    }
                }
                if (legacy) {
                    PowerProbe.samples = [];
                    PowerProbe.save();
                    Logger.add('[电源位] 旧格式样本 ' + arr.length + ' 条已作废（无会话号且含瞬态帧），'
                        + '按新规则重新采样');
                    return;
                }
                PowerProbe.samples = arr;
                // 会话号接着上次的往后排：进程重启后 `sessId` 从 0 重来，会把新一轮
                // 上电样本并进旧会话里，导致"独立上电次数"永远偏小。
                let maxSess: number = 0;
                for (let i = 0; i < arr.length; i++) {
                    const v: number = arr[i].sess === undefined ? -1 : arr[i].sess;
                    if (v > maxSess) {
                        maxSess = v;
                    }
                }
                PowerProbe.sessId = maxSess;
                Logger.add('[电源位] 恢复 ' + arr.length + ' 条配对样本（上电会话 '
                    + PowerProbe.onSessions() + ' 次，会话号续至 ' + maxSess + '）');
            }
        }
        catch (e) {
            Logger.add('[电源位] 样本解析失败，重新攒：' + (e as Error).message);
            PowerProbe.samples = [];
        }
    }
    private static save(): void {
        try {
            Preferences.setPowerProbeRaw(JSON.stringify(PowerProbe.samples));
        }
        catch (e) {
            Logger.add('[电源位] 样本落盘失败：' + (e as Error).message);
        }
    }
}
/** 一条配对样本：这一帧长什么样 + 同时刻车载电源是什么。 */
export interface PwrSample {
    /** 采样时刻（本地 ms） */
    t: number;
    /** b5 页号 */
    page: number;
    /** b15 掩码 */
    mask: number;
    /**
     * b9.3（唯一未认领的槽）的值 0~3。
     *
     * 11-09 夜之后**不会再是 -1** —— 槽位无效的样本现在整条丢弃（见 `note()` ③）。
     * 老样本里仍可能有 -1（字段是 11-09 晚补的，读回来可能是 undefined），
     * 比较恒为 false，只会让"b9.3=N"这几个候选偏保守，不影响其它候选。
     */
    s93: number;
    /** 1 = 当前判定上电 / 0 = 熄火 */
    on: number;
    /**
     * ★ 2026-11-09 夜：**上电会话号**（熄火→上电的边沿 +1）；熄火样本为 -1。
     *
     * 放开上电去重后，一次 READY 能产出 6~10 条样本 —— 条数看着够了，其实全来自
     * 同一个物理事件。会话号让"样本条数"和"独立上电次数"分开统计，避免被自己骗。
     * 老样本没有这个键（字段是本夜补的），读回来是 undefined，一律按 -1 处理。
     */
    sess?: number;
}
/** 一个候选的分离度评分。 */
interface CandScore {
    /** 候选名（`页 0x0B` / `掩码 0x12` / `b15.4`） */
    name: string;
    /** 分离度 = |P(成立|上电) − P(成立|熄火)|，1 = 完美分离 */
    score: number;
    /** 上电组命中率 */
    pOn: number;
    /** 熄火组命中率 */
    pOff: number;
}
