import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
import { AdvParser } from "@normalized:N&&&entry/src/main/ets/ble/AdvParser&";
import { VehicleProfile } from "@normalized:N&&&entry/src/main/ets/ble/VehicleProfile&";
/**
 * ★★★ 3.06.27：BLE5 多发射器车型的「认车 / 选路」台账（对齐安卓 3.24.67 的
 *   `BleScanService$EmitterSample` / `emitterDigest()` / 「5 个发射器取最强」/「主路失活，改用 …」）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么必须换一套认车口径（安卓 3.15.67 / 3.24.67 实证）
 *
 *   · 车机广播地址是 **RPA**：10~20 秒换一次脸（实测 63 分钟换 164 次）。
 *   · 云端下发 / 授权回填的那个 MAC，其实是**「真身」**（广播厂商数据里的 6 字节身份），
 *     **不是**可连接地址 —— 拿它去 `createGattClientDevice` 永远连不上。
 *   · BLE5 车型一台车同时有**多路发射器**（安卓日志「5 个发射器取最强」）：
 *     每一路各有一个会轮换的地址，但**真身相同**。
 *
 *   ⇒ 正确模型（本模块实现的就是这套）：
 *     ① **绑定对象是真身**（`Preferences.bleTargetId()`）；
 *     ② 扫描时按真身认本车：真身相同 = 本车，**与地址无关**；
 *     ③ 同车多路发射器全部记账，连接时**取信号最强那一路**当「主路」；
 *     ④ 主路地址轮换 / 失活 → 自动改用另一路，**不重绑、不改真身**；
 *     ⑤ 链路 LIVE 时地址变了**只更新记录，不打断活链路**（安卓 3.21.20 定案）。
 *
 * ⚠ 兼容老车（BLE3）：没有真身时仍按地址认车（`bleTargetId` 为空 ⇒ 全走老逻辑），
 *   所以唐L 那台车的行为不会因为这次改动而改变。
 */
/** 一路发射器的采样记录。 */
interface EmitterRec {
    /** 扫描回调给的原始 deviceId（带冒号形式，可直接建连）。 */
    addr: string;
    /** 比对键（去分隔符大写）。 */
    addrKey: string;
    /** ★ 3.06.44：最近若干帧的**中位数**（旧口径是 EMA，一帧 −42 的野值就能把主路抢走）。
     *  单帧抖动 10dB 以上是常态，中位数对"偶发一帧特别强"免疫。 */
    rssi: number;
    lastAt: number;
    firstAt: number;
    /** 这一路是否可连接（false 的路只能拿来认车/测距，不能承载连接）。 */
    connectable: boolean;
    /** 累计见到的帧数（用 samples.length 会因为滑窗截断而回退，所以单独计数）。 */
    seen: number;
    /** ★ 3.06.44：最近 SAMPLE_KEEP 帧的原始 RSSI（滑窗，用于算中位数）。 */
    samples: number[];
    /** ★ 3.06.44：这一路的**平均帧间隔**（EMA，ms）——失活判据按它做倍数，不按死板的 12s。
     *  帧稀的路（比如只在换脸瞬间冒一帧）不该因为"12 秒没再见到"就被当失活，
     *  也不该因为"刚见到一帧"就被当强路。0 = 还没测出来。 */
    gapEma: number;
    /**
     * ★ 3.06.55（腾势 Z9 / RPA）：这一路所属的**信号源身份键**（真身/指纹，12 位 hex）。
     *   空 = 这帧没有稳定身份（老车/固件不带）。
     *
     *   为什么需要它：RPA 车型同一个物理发射器会不断换地址。若把每个地址都当"一路"，
     *   每路只能收到 1~2 帧 —— 中位数退化成单帧、8dB 滞回也失去意义，主路会跟着抖动。
     *   有了它就能把"同一源的多个别名"合并成一个逻辑源：样本合并、地址只取最新可连的那个。
     */
    idKey: string;
}
/** 一段发射器多久没再出现就从台账里删掉。RPA 20s 换脸，30s 足够覆盖。 */
const EMITTER_DEAD_MS = 30 * 1000;
/** 挑主路时只考虑这么久之内还在广播的路（超过就不算"当前可用"）。 */
const EMITTER_FRESH_MS = 10 * 1000;
/** 当前主路多久没再出现就认为它已经换脸/失活，可以换路。 */
const MAIN_STALE_MS = 12 * 1000;
/** ★ 3.06.44：主路失活的**倍数判据**上限 —— 帧特别稀的路（间隔 8s）也最多放到 45s。 */
const MAIN_STALE_MAX_MS = 45 * 1000;
/** ★ 3.06.44：中位数滑窗长度。取 8 帧：既不会被 1~2 帧野值带偏，又能跟上真实的移动。 */
const SAMPLE_KEEP = 8;
/** ★ 3.06.44：一路要当"主路候选"至少要有几帧 —— 一帧就抢主路是本次诊断包里 −42 那次的成因。 */
const MIN_SAMPLES = 3;
/** 换主路的信号优势门槛（dB）：新路必须比现主路强这么多才切，防 RSSI 抖动来回切。 */
const SWITCH_RSSI_MARGIN = 8;
/** 两次换路的最小间隔（防抖动风暴；建链/退避都在 1.5s 以上量级）。 */
const SWITCH_MIN_GAP_MS = 1500;
/** ★ 3.06.47：主路失活后跟「最新认脸」的容忍差（dB）。
 *  最新那一帧如果是明显的弱脸（比最强路差超过这个数），说明它只是远处的边角发射器，
 *  跟它反而会让断链后的重连白费一轮，此时退回最强路。 */
const LATEST_MAX_GAP_DB = 12;
/** 连续建链失败多少次后判「主路失活」并强制换路（安卓同款语义）。 */
const MAIN_FAIL_LIMIT = 3;
// ═══════════════════════════════════════════════════════════════════════
// ★ 3.06.56（腾势 Z9 实车日志 20261123-131705 定案）
//
//   78 秒实测：4 路同时在广播（9647 / CBC0 / ADBB / 3B1A，每一路都 @0s），
//   地址在册期间**没有变过**；变的只有 02:00:00:00:00:02 那一路（RPA）。
//   而 9647 这一路自己的 RSSI 在 78 秒里从 −61 跳到 −88（27dB），跨路常态差 8~15dB。
//
//   ⇒ 结论：
//     ① 4 路是 4 个真实发射器，不是同一路的别名 —— 必须各自成源，保住分集；
//     ② 8dB 门槛在这台车上恒被越过（单路抖动就 27dB），Z9 档只能按"失活"换路；
//     ③ 只有寿命短的新脸才是"别名"，它不该新建路、不该抢主路，只做失活后的接管。
// ═══════════════════════════════════════════════════════════════════════
/** 一路要算「持续路」至少见到的帧数。 */
const Z9_STABLE_MIN_SEEN = 8;
/** 一路要算「持续路」至少存活的时间（ms）。 */
const Z9_STABLE_MIN_MS = 20 * 1000;
/** 见到这么多帧就直接算持续路（帧密的车上车 16s 即可用，不必等满 20s）。 */
const Z9_STABLE_FULL_SEEN = 16;
/** ★ 3.06.56：Z9 档中位滑窗 16 帧 —— 8 帧压不住 27dB 的单路抖动。 */
const Z9_SAMPLE_KEEP = 16;
/** ★ 3.06.56：Z9 档主路失活上限 12s（4 路都在 @0s，12s 没帧就是真没了）。 */
const Z9_STALE_MAX_MS = 12 * 1000;
/** ★ 3.06.56：Z9 档失活下限 3s（防止帧间隔极小/未测出时立刻判失活）。 */
const Z9_STALE_MIN_MS = 3 * 1000;
// ═══════════════════════════════════════════════════════════════════════
// ★ 3.06.59（第二份 Z9 日志 20261124-003852 定案）：Z9 有两种完全不同的广播形态，
//   3.06.56 只按"常驻 4 路"写，遇到"快轮换"会退化。必须按形态自适应。
//
//   形态 A（13:17 白天，车活动）：4 路常驻地址 78 秒不变，各路 @0s —— 分集成立。
//   形态 B（00:31 深夜，车休眠/远场）：7 分钟 13 个地址、19 次新路，约 30 秒换一张脸，
//     每路只 1~2 帧、-90~-100dBm；每次"连上→订阅→DK 握手"后地址就消失。
//
//   ⇒ 判据：
//     · 有 ≥2 条持续路 → 按路分集（形态 A）；
//     · 没有 → 按真身合并样本挑地址（形态 B），否则每路都够不上 3 帧，永远选不出人。
//     · **失活按「源」算**：同真身任一别名有帧就算这个源还活着 —— 地址换了不算失活，
//       只把连接地址换成同源最新那个；源真静默了才换源。
// ═══════════════════════════════════════════════════════════════════════
/** 一个信号源多久没有任何别名有帧 → 判这个源失活。 */
const Z9_SOURCE_STALE_MS = 12 * 1000;
/** 当前主路地址多久没帧 → 视为"这片脸已经过期"，去同源里找最新的别名。 */
const Z9_ALIAS_STALE_MS = 6 * 1000;
class CarEmitterImpl {
    private emitters: Map<string, EmitterRec> = new Map();
    /** 链路是否 LIVE（由 GattProbe 注入；LIVE 时换路只记账不动真链路）。 */
    private liveCheck: () => boolean = (): boolean => false;
    /** 每一路的连续建链失败计数。 */
    private fails: Map<string, number> = new Map();
    private lastSwitchAt: number = 0;
    /** 上一次"只记录不切换"日志的时刻（LIVE 下每帧都刷会淹日志）。 */
    private lastLiveNoteAt: number = 0;
    setLiveCheck(fn: () => boolean): void {
        this.liveCheck = fn;
    }
    /** 是否已绑定（真身或地址任一存在即算）。 */
    hasBinding(): boolean {
        return Preferences.bleTargetMac().length > 0 || Preferences.bleTargetId().length > 0;
    }
    /** 真身展示串（空 = 老车按地址认）。 */
    identityText(): string {
        const id: string = Preferences.bleTargetId();
        if (id.length === 0) {
            return '';
        }
        return AdvParser.macText(id);
    }
    /**
     * 认车比对键：优先真身；没有真身时用已绑定地址（老车兼容）。
     * ★ 云端下发的 `bluetoothMacAddress` 本身就是真身（12 位 hex），
     *   所以"只写了 MAC 没写真身"的历史数据也能被真身匹配命中。
     */
    boundIdKey(): string {
        const id: string = Preferences.bleTargetId();
        if (id.length > 0) {
            return BydBleConstants.normalizeDeviceId(id);
        }
        return BydBleConstants.normalizeDeviceId(Preferences.bleTargetMac());
    }
    /**
     * 已绑定的 MAC 是否是「只有真身、还没有可连地址」的状态。
     * GattProbe 据此**不盲连**（拿真身去 createGattClientDevice 必然 401/找不到设备）。
     */
    isIdentityOnly(): boolean {
        const mac: string = Preferences.bleTargetMac();
        const id: string = Preferences.bleTargetId();
        if (id.length === 0) {
            return false;
        }
        if (mac.length === 0) {
            return true;
        }
        return BydBleConstants.normalizeDeviceId(mac) === BydBleConstants.normalizeDeviceId(id);
    }
    /** 当前主路地址（空 = 还不知道连哪一路）。 */
    mainAddr(): string {
        return Preferences.bleTargetMac();
    }
    /** 台账里当前有几路在广播（不含已过期条目）。 */
    count(): number {
        this.evictDead();
        return this.emitters.size;
    }
    /** 诊断摘要：`真身 02:00:00:00:00:01 · 3 路发射器 · 主路 -62dBm`。 */
    summary(): string {
        this.evictDead();
        if (!this.hasBinding()) {
            return '未绑定';
        }
        const idTxt: string = this.identityText();
        const head: string = idTxt.length > 0 ? ('真身 ' + idTxt) : '按地址认车（无真身）';
        const n: number = this.emitters.size;
        if (n === 0) {
            return head + ' · 尚未见到本车广播';
        }
        const main: EmitterRec | null = this.recOf(Preferences.bleTargetMac());
        const tail: string = main !== null
            ? ('主路 ' + main.rssi + 'dBm')
            : '主路待认（共 ' + n + ' 路）';
        return head + ' · ' + n + ' 路发射器 · ' + tail;
    }
    /**
     * ★ 3.06.48：多路台账诊断行 —— 逐字对齐安卓 3.24.67 的
     *   `路=4/最强-66dBm｜各路=F9D9:-64@0s,E795:-68@0s★,86CB:-74@0s,A34F:-81@0s`
     *   （缩写取地址末两字节，`@Ns` = 该路最后一帧的秒龄，最强路打★）。
     *
     *   差异说明：安卓每路的 RSSI 是**连接态主动读**（所以能到 @0s）；
     *   鸿蒙未连接设备读不到 RSSI，这里的值全部来自广播回调，帧稀的车会看到 @5s 这种年龄。
     */
    digest(): string {
        this.evictDead();
        const n: number = this.emitters.size;
        if (n === 0) {
            return '路=0/最强(无)｜各路=(无)';
        }
        const now: number = Date.now();
        const best: EmitterRec | null = this.bestCandidate();
        const parts: string[] = [];
        for (const e of this.emitters.values()) {
            const short: string = e.addrKey.length >= 4
                ? e.addrKey.substring(e.addrKey.length - 4) : e.addrKey;
            const age: number = Math.round((now - e.lastAt) / 1000);
            const star: string = (best !== null && best.addrKey === e.addrKey) ? '★' : '';
            // ★ 3.06.56：`~` = 还够不上持续路的短命新脸（RPA 换出来的别名，不参与"最强"排名）
            const alias: string = (VehicleProfile.isDenza() && !CarEmitterImpl.isStable(e)) ? '~' : '';
            parts.push(short + ':' + e.rssi + '@' + age + 's' + star + alias);
        }
        return '路=' + n + '/最强' + (best !== null ? best.rssi + 'dBm' : '(无)')
            + '｜各路=' + parts.join(',');
    }
    /** 清空台账（解绑/换绑时调用，避免上一台车的发射器还挂在表里）。 */
    reset(): void {
        this.emitters.clear();
        this.fails.clear();
        this.lastSwitchAt = 0;
    }
    /**
     * 收一帧广播（**只做认车与选路，不做连接**）。
     *
     * @param deviceId 扫描回调给的 deviceId（带冒号）
     * @param rssi 本帧 RSSI
     * @param identity 本帧解析出的真身 idHex（'' = 这帧没有真身）
     * @param connectable 本帧是否可连
     * @returns 是否是本车（true 时调用方才算命中、才喂 onHit）
     */
    observe(deviceId: string, rssi: number, identity: string, connectable: boolean): boolean {
        const addrKey: string = BydBleConstants.normalizeDeviceId(deviceId);
        if (addrKey.length === 0) {
            return false;
        }
        const bound: string = this.boundIdKey();
        if (bound.length === 0) {
            return false;
        }
        const idKey: string = identity.trim().toUpperCase();
        // ★★★ 3.06.90（用户：「扫描身份对齐」／08:34 建链超时复盘）：
        //   除了已绑真身，**当前要连的那个地址（ble_target_mac）也算本车**。
        //   08:34 那次的形状：目标 id = 02:00:00:00:00:03，但实际可连地址是
        //   02:00:00:00:00:04（RPA 换脸后的当前脸），扫描只认真身 ⇒ 40 分钟
        //   「本车命中 0%」，重连没有广播依据，只能对着固定 MAC 空等 state=1 超时。
        //   把当前地址加入命中集合后，这张脸一广播就会被记成命中（advAge 刷新、
        //   退避清零、扫描漏斗不再 0%），建链窗口也才有东西可等。
        const curMacKey: string = BydBleConstants.normalizeDeviceId(Preferences.bleTargetMac());
        const byId: boolean = idKey.length > 0 &&
            (idKey === bound || (curMacKey.length > 0 && idKey === curMacKey));
        const byAddr: boolean = addrKey === bound || (curMacKey.length > 0 && addrKey === curMacKey);
        const mine: boolean = byId || byAddr;
        if (!mine) {
            return false;
        }
        const now: number = Date.now();
        const old: EmitterRec | undefined = this.emitters.get(addrKey);
        const validRssi: number = (rssi > -127 && rssi < 0) ? rssi : (old !== undefined ? old.rssi : -100);
        if (old !== undefined) {
            // ★ 3.06.44：帧间隔先量再改 lastAt（失活判据要用它）
            const gap: number = now - old.lastAt;
            if (gap > 0 && gap <= EMITTER_DEAD_MS) {
                old.gapEma = old.gapEma === 0 ? gap : Math.round(old.gapEma * 0.7 + gap * 0.3);
            }
            // ★ 3.06.44：EMA → 滑窗中位数。只有真帧才入窗（无效哨兵沿用旧值，不污染样本）。
            // ★ 3.06.56：Z9 档窗口放到 16 帧（实测单路 27dB 抖动，8 帧压不住）。
            if (rssi > -127 && rssi < 0) {
                const keep: number = CarEmitterImpl.keepFor();
                old.samples.push(rssi);
                if (old.samples.length > keep) {
                    old.samples.splice(0, old.samples.length - keep);
                }
            }
            old.rssi = CarEmitterImpl.medianOf(old.samples, old.rssi);
            old.lastAt = now;
            old.connectable = old.connectable || connectable;
            old.seen = old.seen + 1;
            // ★ 3.06.55：指纹可能比首帧晚到（扩展广播拆包），到位就补记，之后按源合并
            if (idKey.length > 0 && old.idKey.length === 0) {
                old.idKey = idKey;
            }
        }
        else {
            this.emitters.set(addrKey, {
                addr: deviceId,
                addrKey: addrKey,
                rssi: validRssi,
                lastAt: now,
                firstAt: now,
                connectable: connectable,
                seen: 1,
                samples: (rssi > -127 && rssi < 0) ? [rssi] : [],
                gapEma: 0,
                idKey: idKey,
            });
            Logger.add('[发射器] +1 路（' + deviceId + ' ' + validRssi + 'dBm'
                + (connectable ? '' : ' 不可连') + '）→ 共 ' + this.emitters.size + ' 路'
                + (idKey.length > 0 ? '｜真身 ' + AdvParser.macText(idKey) : ''));
        }
        // ★ 历史数据自愈：云端/授权只回了真身、没写真身键时，这里补上（之后地址轮换也能跟上）
        if (idKey.length > 0 && Preferences.bleTargetId().length === 0
            && BydBleConstants.normalizeDeviceId(Preferences.bleTargetMac()) === idKey) {
            Preferences.setBleTargetIdSync(AdvParser.macText(idKey));
            Logger.add('[发射器] 已补记真身（之后地址轮换也能跟上）：' + AdvParser.macText(idKey));
        }
        this.follow(addrKey, idKey, mine);
        this.evictDead();
        return true;
    }
    /**
     * 选主路 + 轮换跟随。
     *
     * 规则（对齐安卓「5 个发射器取最强」「地址轮换自动跟随」「LIVE → 只更新地址，不打断活链路」）：
     *   1. 只有**按真身命中**（idKey === bound）时才做跟随 —— 老车按地址认的没有可换的路；
     *   2. 候选 = 10s 内出现过、且可连的那几路里 RSSI 最强的；
     *   3. 现主路还在广播且信号不比新路差 8dB 以上 → 不动（滞回，防抖）；
     *   4. 现主路 12s 没再出现（换脸了 / 那一路关掉了）→ 立刻换到最强路；
     *   5. 链路 LIVE 时**不切**（切了就是自己打断认证会话），只更新台账。
     */
    private follow(addrKey: string, idKey: string, mineById: boolean): void {
        const bound: string = this.boundIdKey();
        if (idKey.length === 0 || idKey !== bound) {
            return; // 老车：地址即身份，没有"另一路"可换
        }
        const now: number = Date.now();
        const cur: EmitterRec | null = this.recOf(Preferences.bleTargetMac());
        const curFresh: boolean = cur !== null && now - cur.lastAt <= CarEmitterImpl.staleFor(cur);
        const curIsLive: boolean = this.liveCheck();
        // ── ①★ Z9 档：先判「源」是否还活着，再决定动不动地址（3.06.59）
        //   形态 B 里地址 30 秒一换、每路 1~2 帧：若按单地址判失活，会每 12s 换一次目标，
        //   连接永远建不起来。改判"同真身任一别名有帧"—— 源活着就只换地址，不换路。
        if (VehicleProfile.isDenza()) {
            const srcId: string = (cur !== null && cur.idKey.length > 0) ? cur.idKey : bound;
            const srcLast: number = this.lastAtOfSource(srcId);
            const srcFresh: boolean = srcLast > 0 && (now - srcLast) <= Z9_SOURCE_STALE_MS;
            const curAddrAge: number = cur !== null ? (now - cur.lastAt) : -1;
            if (srcFresh && cur !== null && curAddrAge <= Z9_ALIAS_STALE_MS) {
                return; // 源活、这片地址也还在广播 → 一律不动
            }
            if (srcFresh) {
                // 源还活着，只是这片脸过期了（RPA 换脸 / 旧地址已从台账清掉）→ 只换别名
                const alias: EmitterRec | null = this.latestAlias(srcId, cur !== null ? cur.addrKey : '');
                if (alias !== null) {
                    Preferences.setBleTargetMacSync(alias.addr);
                    this.fails.delete(alias.addrKey);
                    Logger.add('[发射器] 源内换别名（源 ' + AdvParser.macText(srcId) + '，共 '
                        + this.countOfSource(srcId) + ' 个别名）：'
                        + (cur !== null ? cur.addr : '(旧地址已过期)') + ' → ' + alias.addr
                        + '（' + alias.rssi + 'dBm' + (curIsLive ? '，LIVE 只更新目标、不断链路' : '') + '）');
                    return;
                }
            }
            // 源也静默了 → 落到下面选「新源」
        }
        // ── ① 主路还新鲜
        //   ★ 3.06.56（Z9 实测）：只要主路还在广播就**一律不动**。
        //     9647 这一路 78 秒里从 −61 跳到 −88（27dB），跨路常态差 8~15dB ——
        //     任何 Δ 门槛每帧都会越界，结果就是"每帧都在换主路"。Z9 档只见"失活"，不见"更强"。
        if (cur !== null && curFresh && VehicleProfile.isDenza()) {
            return;
        }
        //   LIVE 一律不动活链路；非 LIVE 只有「明显更强」才换
        if (cur !== null && curFresh) {
            const bestFresh: EmitterRec | null = this.bestCandidate();
            const bestStronger: boolean = bestFresh !== null && bestFresh.addrKey !== cur.addrKey
                && bestFresh.rssi - cur.rssi >= SWITCH_RSSI_MARGIN;
            if (curIsLive) {
                if (bestStronger && bestFresh !== null) {
                    // ★ 3.06.56：不再写「更强 -80dBm」（那是绝对值，比主路 -65 还弱，日志自相矛盾）。
                    this.noteLiveOnly('换主路（当前 LIVE → 只更新记录、不打断活链路）', cur.addr + '（' + cur.rssi + 'dBm）', bestFresh.addr + '（' + bestFresh.rssi + 'dBm，胜 '
                        + (bestFresh.rssi - cur.rssi) + 'dB）');
                }
                return;
            }
            if (bestFresh === null || !bestStronger) {
                return;
            }
            if (now - this.lastSwitchAt < SWITCH_MIN_GAP_MS) {
                return;
            }
            this.lastSwitchAt = now;
            Preferences.setBleTargetMacSync(bestFresh.addr);
            this.fails.delete(bestFresh.addrKey);
            Logger.add('[发射器] BLE5 多发射器 → 换主路 ' + cur.addr + ' → ' + bestFresh.addr
                + '（' + bestFresh.rssi + 'dBm，共 ' + this.emitters.size + ' 路，新路更强）');
            return;
        }
        // ── ② 没有主路，或主路已失活（车机换脸了 / 那一路关掉了）
        //   ★ 3.06.47-B：优先跟「刚刚这一帧认出的脸」—— 对齐安卓 3.24.67 的
        //     「认出本车 → 广播地址跟随更新」（谁现在在广播就跟谁，不等攒够 3 帧）。
        //     只有这一帧明显是弱脸（比最强路差 > LATEST_MAX_GAP_DB）时才退回最强路。
        const seenRec: EmitterRec | null = this.recOf(addrKey);
        const bestRec: EmitterRec | null = this.bestCandidate();
        let target: EmitterRec | null = null;
        let byLatest: boolean = false;
        // ★ 3.06.56：这一帧是「短命新脸」（还够不上持续路）却被选中 → 算别名接管，
        //   它的作用是接替已失活的那条路，不是新开一路，也不参与"最强"排名。
        let aliasTakeover: boolean = false;
        if (seenRec !== null && seenRec.connectable
            && (bestRec === null || bestRec.rssi - seenRec.rssi <= LATEST_MAX_GAP_DB)) {
            target = seenRec;
            byLatest = true;
            aliasTakeover = VehicleProfile.isDenza() && !CarEmitterImpl.isStable(seenRec);
        }
        else if (bestRec !== null) {
            target = bestRec;
        }
        else {
            target = seenRec;
        }
        if (target === null) {
            return;
        }
        if (cur !== null && target.addrKey === cur.addrKey) {
            return;
        }
        const fromAddr: string = cur !== null ? cur.addr : '(真身/无地址)';
        const fromRssi: string = cur !== null ? '（' + cur.rssi + 'dBm）' : '';
        if (curIsLive) {
            Preferences.setBleTargetMacSync(target.addr);
            this.fails.delete(target.addrKey);
            this.noteLiveOnly((cur === null ? '认脸（当前 LIVE → 只更新目标地址、不断链路）'
                : (aliasTakeover ? '新脸接管（当前 LIVE → 只更新目标地址、不断链路）'
                    : '主路失活（当前 LIVE → 只更新目标地址、不断链路）')), fromAddr, target.addr + '（' + target.rssi + 'dBm）');
            return;
        }
        if (now - this.lastSwitchAt < SWITCH_MIN_GAP_MS) {
            return;
        }
        this.lastSwitchAt = now;
        Preferences.setBleTargetMacSync(target.addr);
        this.fails.delete(target.addrKey);
        // ★ 3.06.56/3.06.59：日志分四种 —— 认脸 / 新脸接管 / 换主路 / 换源（Z9 形态 B）。
        const title: string = cur === null ? '认脸'
            : (VehicleProfile.isDenza() ? '换源'
                : (aliasTakeover ? '新脸接管' : '换主路'));
        Logger.add('[发射器] ' + title + '（' + this.emitters.size + ' 路'
            + (VehicleProfile.isDenza() ? '，持续 ' + this.stableCount() : '') + '）'
            + fromAddr + fromRssi + ' → ' + target.addr + '（' + target.rssi + 'dBm'
            + (byLatest ? '，跟最新认脸' : '，取最强路') + '）');
    }
    /** ★ 3.06.47：LIVE 下「只改地址 / 只记账」的日志，20s 一条防淹。 */
    private noteLiveOnly(title: string, from: string, to: string): void {
        const now: number = Date.now();
        if (now - this.lastLiveNoteAt <= 20000) {
            return;
        }
        this.lastLiveNoteAt = now;
        Logger.add('[发射器] ' + title + '：' + from + ' → ' + to);
    }
    /**
     * 最强候选：还在有效期内、可连、**至少有 3 帧**、中位数 RSSI 最大的一路。
     *
     * ★ 3.06.56（Z9 实测修正）：Z9 档优先从**持续路**里挑；还没有持续路（刚上车、刚开 App）
     *   时退回"至少 3 帧"的普通候选，保证 20 秒内也能连上，不至于为了等稳定性而连不了车。
     *   ⚠ 3.06.55 那套"同指纹把地址合并成一个源"已撤掉：实车 4 路是 4 个真实发射器，
     *   合并等于把分集增益丢掉，选出来的强度谁都不代表。
     */
    private bestCandidate(): EmitterRec | null {
        if (VehicleProfile.isDenza()) {
            // ★ 3.06.59：形态自适应 —— 有 ≥2 条持续路就按路分集（形态 A），
            //   否则按真身合并别名挑地址（形态 B：每路只 1~2 帧，按地址永远选不出人）。
            if (this.stableCount() >= 2) {
                const stable: EmitterRec | null = this.bestStableCandidate();
                if (stable !== null) {
                    return stable;
                }
            }
            const grouped: EmitterRec | null = this.groupCandidate();
            if (grouped !== null) {
                return grouped;
            }
        }
        return this.bestAdhocCandidate();
    }
    /** 普通候选（至少 3 帧、新鲜、可连、中位最强）。 */
    private bestAdhocCandidate(): EmitterRec | null {
        const now: number = Date.now();
        let best: EmitterRec | null = null;
        for (const e of this.emitters.values()) {
            if (!e.connectable) {
                continue;
            }
            // ★ 3.06.44：只来 1~2 帧的路不当候选 —— 诊断包里 BA:D4 靠一帧 −42 就把「最强路」刷成了它
            if (e.seen < MIN_SAMPLES) {
                continue;
            }
            if (now - e.lastAt > CarEmitterImpl.freshFor(e)) {
                continue;
            }
            if (best === null || e.rssi > best.rssi) {
                best = e;
            }
        }
        return best;
    }
    /**
     * ★ 3.06.56（Z9）：只从**持续路**里挑最强。
     *
     * 一条地址要算"持续路"：见到 ≥ 8 帧，且存活 ≥ 20 秒（或直接见到 ≥ 16 帧）。
     * 这样 4 条常驻地址各自成源（保住"4 路取最强"的分集），
     * 而 RPA 换脸出来的短短几帧新地址只是别名，进不了这张排名表，
     * 也就抢不走主路 —— 它只在主路失活后做"接管"（见 follow ②）。
     */
    private bestStableCandidate(): EmitterRec | null {
        const now: number = Date.now();
        let best: EmitterRec | null = null;
        for (const e of this.emitters.values()) {
            if (!e.connectable) {
                continue;
            }
            if (!CarEmitterImpl.isStable(e)) {
                continue;
            }
            if (now - e.lastAt > CarEmitterImpl.freshFor(e)) {
                continue;
            }
            if (best === null || e.rssi > best.rssi) {
                best = e;
            }
        }
        return best;
    }
    /** ★ 3.06.56：这一路是否已算"持续路"（不是 RPA 换脸冒出来的短短几帧新脸）。 */
    private static isStable(e: EmitterRec): boolean {
        if (e.seen < Z9_STABLE_MIN_SEEN) {
            return false;
        }
        if (e.seen >= Z9_STABLE_FULL_SEEN) {
            return true;
        }
        return Date.now() - e.firstAt >= Z9_STABLE_MIN_MS;
    }
    /** ★ 3.06.56：中位滑窗长度（Z9 档 16 帧，其余 8 帧）。 */
    private static keepFor(): number {
        return VehicleProfile.isDenza() ? Z9_SAMPLE_KEEP : SAMPLE_KEEP;
    }
    /** ★ 3.06.59：同真身所有别名的最近帧时刻（0 = 台账里没有它的别名）。 */
    private lastAtOfSource(idKey: string): number {
        if (idKey.length === 0) {
            return 0;
        }
        let last: number = 0;
        this.emitters.forEach((e: EmitterRec) => {
            if (e.idKey === idKey && e.lastAt > last) {
                last = e.lastAt;
            }
        });
        return last;
    }
    /** 同真身当前有几个别名在台账里。 */
    private countOfSource(idKey: string): number {
        if (idKey.length === 0) {
            return 0;
        }
        let n: number = 0;
        this.emitters.forEach((e: EmitterRec) => {
            if (e.idKey === idKey) {
                n++;
            }
        });
        return n;
    }
    /** ★ 3.06.59：同源里「最新且可连」的别名（可排除当前那片地址）。 */
    private latestAlias(idKey: string, exceptAddrKey: string): EmitterRec | null {
        if (idKey.length === 0) {
            return null;
        }
        const now: number = Date.now();
        let best: EmitterRec | null = null;
        this.emitters.forEach((e: EmitterRec) => {
            if (e.idKey !== idKey || !e.connectable || e.addrKey === exceptAddrKey) {
                return;
            }
            if (now - e.lastAt > CarEmitterImpl.freshFor(e)) {
                return;
            }
            if (best === null || e.lastAt > best.lastAt) {
                best = e;
            }
        });
        return best;
    }
    /** ★ 3.06.59：有几条「持续路」（形态 A 的分集判据）。 */
    private stableCount(): number {
        const now: number = Date.now();
        let n: number = 0;
        this.emitters.forEach((e: EmitterRec) => {
            if (e.connectable && CarEmitterImpl.isStable(e)
                && now - e.lastAt <= CarEmitterImpl.freshFor(e)) {
                n++;
            }
        });
        return n;
    }
    /**
     * ★ 3.06.59（形态 B / 快轮换）：按真身把别名合并成一个源再挑最强。
     *
     *   与 3.06.55 的差别：这里**不再作为唯一路径** —— 只有"持续路不足 2 条"时才用。
     *   有分集（形态 A）时仍走 bestStableCandidate，避免把 4 条真实发射器合并掉。
     *   合并的意义只在薄帧场景：每路 1~2 帧时把同源样本凑厚，中位数才有意义。
     */
    private groupCandidate(): EmitterRec | null {
        const now: number = Date.now();
        const groups: Map<string, EmitterRec[]> = new Map<string, EmitterRec[]>();
        this.emitters.forEach((e: EmitterRec) => {
            const k: string = e.idKey.length > 0 ? ('ID:' + e.idKey) : ('ADDR:' + e.addrKey);
            const arr: EmitterRec[] | undefined = groups.get(k);
            if (arr === undefined) {
                groups.set(k, [e]);
            }
            else {
                arr.push(e);
            }
        });
        let best: EmitterRec | null = null;
        let bestRssi: number = -200;
        groups.forEach((arr: EmitterRec[]) => {
            let seenTotal: number = 0;
            let lastAt: number = 0;
            const pool: number[] = [];
            let pick: EmitterRec | null = null;
            for (let i = 0; i < arr.length; i++) {
                const e: EmitterRec = arr[i];
                seenTotal += e.seen;
                if (e.lastAt > lastAt) {
                    lastAt = e.lastAt;
                }
                for (let j = 0; j < e.samples.length; j++) {
                    pool.push(e.samples[j]);
                }
                if (e.connectable && now - e.lastAt <= CarEmitterImpl.freshFor(e)
                    && (pick === null || e.lastAt > pick.lastAt)) {
                    pick = e;
                }
            }
            if (pick === null || seenTotal < MIN_SAMPLES) {
                return;
            }
            const keep: number = Z9_SAMPLE_KEEP * 2;
            if (pool.length > keep) {
                pool.splice(0, pool.length - keep);
            }
            pool.sort((a: number, b: number) => a - b);
            const gr: number = pool.length > 0 ? pool[Math.floor(pool.length / 2)] : pick.rssi;
            if (gr > bestRssi) {
                bestRssi = gr;
                const copy: EmitterRec = {
                    addr: pick.addr,
                    addrKey: pick.addrKey,
                    rssi: gr,
                    lastAt: lastAt,
                    firstAt: pick.firstAt,
                    connectable: true,
                    seen: seenTotal,
                    samples: [],
                    gapEma: pick.gapEma,
                    idKey: pick.idKey,
                };
                best = copy;
            }
        });
        return best;
    }
    /**
     * 建链失败（由 GattProbe 的「从未连上」回调喂进来）。
     * 连续 3 次同一路失败 ⇒ 判主路失活，立刻改用台账里最强的那一路。
     */
    noteLinkFail(addr: string): void {
        const key: string = BydBleConstants.normalizeDeviceId(addr);
        if (key.length === 0) {
            return;
        }
        const n: number = (this.fails.get(key) ?? 0) + 1;
        this.fails.set(key, n);
        if (n < MAIN_FAIL_LIMIT) {
            return;
        }
        this.fails.delete(key);
        // 主路失活：把这一路从台账里降级（30s 内不再当候选），再挑别的路
        const dead: EmitterRec | undefined = this.emitters.get(key);
        if (dead !== undefined) {
            dead.connectable = false;
        }
        const best: EmitterRec | null = this.bestCandidate();
        if (best === null || best.addrKey === key || this.liveCheck()) {
            return;
        }
        Preferences.setBleTargetMacSync(best.addr);
        Logger.add('[发射器] BLE5 多发射器 → 主路失活，改用 ' + best.addr
            + '（' + best.rssi + 'dBm，共 ' + this.emitters.size + ' 路）');
    }
    /** 建链成功：清失败计数，并让这一路重新可用。 */
    noteLinkOk(addr: string): void {
        const key: string = BydBleConstants.normalizeDeviceId(addr);
        this.fails.delete(key);
        const rec: EmitterRec | undefined = this.emitters.get(key);
        if (rec !== undefined) {
            rec.connectable = true;
            rec.lastAt = Date.now();
        }
    }
    /**
     * ★ 3.06.44：滑窗中位数。单帧 −42dBm 这种"偶发一帧特别强"打不进主路判据。
     * @param s 原始样本（已按时间排序、长度 ≤ SAMPLE_KEEP）
     * @param fallback 样本为空时沿用的旧值
     */
    private static medianOf(s: number[], fallback: number): number {
        if (s.length === 0) {
            return fallback;
        }
        const a: number[] = s.slice();
        a.sort((x: number, y: number): number => x - y);
        const mid: number = a.length >> 1;
        return a.length % 2 === 1 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
    }
    /**
     * ★ 3.06.44：「这一路现在还算在广播吗」的有效期 —— 按它自己的帧间隔放大。
     *   帧稀的路（间隔 8s）用死板的 10s 窗会刚好卡在两次广播之间，被当成不存在；
     *   帧密的路（间隔 0.1s）则不该有 10s 这么长的记忆。
     */
    private static freshFor(e: EmitterRec): number {
        // ★ 3.06.56（Z9）：有效期跟失活判据一致（3~12s），别让"20 秒没帧的路还在候选里"。
        if (VehicleProfile.isDenza()) {
            if (e.gapEma <= 0) {
                return Z9_STALE_MAX_MS;
            }
            return Math.min(Z9_STALE_MAX_MS, Math.max(Z9_STALE_MIN_MS, Math.round(e.gapEma * 2.5)));
        }
        if (e.gapEma <= 0) {
            return EMITTER_FRESH_MS;
        }
        const scaled: number = Math.round(e.gapEma * 2.5);
        return Math.min(MAIN_STALE_MAX_MS, Math.max(EMITTER_FRESH_MS, scaled));
    }
    /**
     * ★ 3.06.44：「主路多久没出现算失活」—— 同样是 gapEma 的倍数，上限 45s。
     *   诊断包里 1C:3A 那路 12s 只来 11 帧，按 12s 硬阈值它随时都会被判"已失活"。
     */
    private static staleFor(e: EmitterRec): number {
        // ★ 3.06.56（Z9）：失活 = 帧间隔 3 倍，**上限 12s**（不是 45s）。
        //   实测 4 路都 @0s 常年有帧，12s 没再见到就是那一路真没了（换脸或熄灯），
        //   这时候再等 45s 只会让"主路一直指向一个不存在的地址"，重连白等。
        if (VehicleProfile.isDenza()) {
            if (e.gapEma <= 0) {
                return Z9_STALE_MAX_MS;
            }
            const z9Scaled: number = Math.round(e.gapEma * 3);
            return Math.min(Z9_STALE_MAX_MS, Math.max(Z9_STALE_MIN_MS, z9Scaled));
        }
        if (e.gapEma <= 0) {
            return MAIN_STALE_MS;
        }
        const scaled: number = Math.round(e.gapEma * 3);
        return Math.min(MAIN_STALE_MAX_MS, Math.max(MAIN_STALE_MS, scaled));
    }
    /** ★ 3.06.44：从台账里删除的有效期（比失活再宽一点，避免刚判失活就被删、无法复盘）。 */
    private static deadFor(e: EmitterRec): number {
        if (e.gapEma <= 0) {
            return EMITTER_DEAD_MS;
        }
        return Math.min(60 * 1000, Math.max(EMITTER_DEAD_MS, Math.round(e.gapEma * 4)));
    }
    private recOf(addr: string): EmitterRec | null {
        const key: string = BydBleConstants.normalizeDeviceId(addr);
        if (key.length === 0) {
            return null;
        }
        const rec: EmitterRec | undefined = this.emitters.get(key);
        return rec !== undefined ? rec : null;
    }
    private evictDead(): void {
        const now: number = Date.now();
        const dead: string[] = [];
        for (const e of this.emitters.values()) {
            if (now - e.lastAt > CarEmitterImpl.deadFor(e)) {
                dead.push(e.addrKey);
            }
        }
        for (const k of dead) {
            this.emitters.delete(k);
            this.fails.delete(k);
        }
    }
}
export const CarEmitter = new CarEmitterImpl();
