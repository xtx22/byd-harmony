import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★★★ 3.06.62（用户提供安卓订阅测试 3.26.21 三张截图：R / P / D 档）：
 *   **0x28「辅助状态A」里解出档位。**
 *
 * ## 结论从哪来（三帧原文对照，安卓端 Bluetooth 实测）
 *
 *   同一段 `FF FF FF 1F XX FF FF FF 00` 之外逐字节完全一致，只有 `XX` 随档位变：
 *
 *     R 档  28 03 01 00 00 03 07 FF FF FF 1F **02** FF FF FF 00 FF
 *     P 档  28 03 01 00 00 03 07 FF FF FF 1F **01** FF FF FF 00 95
 *     D 档  28 03 01 00 00 03 07 FF FF FF 1F **04** FF FF FF 00 DB
 *
 *   安卓测试台自己的「变化」记录也独立印证了这条：
 *     R 图 `111 04→02`（D→R）· P 图 `111 02→01`（R→P）· D 图 `111 01→04`（P→D）
 *   ⇒ **01 = P · 02 = R · 04 = D**，按四档连续编号，**03 = N**（N 档暂无截图，
 *     属于强推断，第一次实测到 N 时应核对）。
 *
 * ## 为什么用「模式定位」而不是写死下标
 *   我们手上没有任何一条本机 0x28 原文（唐 L 历史日志里 0x28 = 0 帧），
 *   帧长与 A5 5A 头是否计入都不确定 ⇒ **不能写死 `d[13]`**。
 *   改为扫 `FF FF FF 1F` 这 4 字节模式，取紧跟其后的那个字节；模式没命中才退回
 *   「倒数第 6 字节」，并把 `pos` 标成 -2（推测位），报告里能一眼看出是哪种取法。
 *
 * ## 0x36「辅助状态B」为什么只做旁证
 *   它的 `36 08 XX …` 里 XX 也是 01/02/04（与 0x28 同值），但**同一档内还在 01↔02 抖**
 *   （R 档两帧分别是 02 和 01）⇒ 它更像「目标档 / 实际档」两个字段混在一起，
 *   单值不干净。所以这里只计数、留最近值，**不用它改主档位结论**。
 *
 * ## 本机 0 帧的真实原因（3.06.82 已修）
 *   不是车机不推，而是**我们从来没订阅过 0x28**：状态订阅清单里只有 0x23/0x32/0x36，
 *   0x28 只在「开微动 + 方案 1」时才追加；本机设的是方案 2 ⇒ 一次都没订过 ⇒ 恒 0 帧。
 *   3.06.82 起 0x28 恒定订阅（见 `MicroSwitch.subRound`），帧到即出档位。
 *
 * ⚠ 纯解析，只读不写，不触发任何控车动作。
 */
/** 一条档位读数（历史/面板用）。 */
export interface GearSample {
    /** 到达时刻 */
    ts: number;
    /** 1=P / 2=R / 3=N / 4=D / -1=未知 */
    gear: number;
    /** 档位字节在整帧里的下标；-1 = 没取到，-2 = 模式未命中、按倒数第 6 字节推测 */
    pos: number;
    /** 整帧 hex（无分隔） */
    hex: string;
}
export class GearProbe {
    /** P 档编码。 */
    static readonly GEAR_PARK: number = 1;
    /** R 档编码。 */
    static readonly GEAR_REVERSE: number = 2;
    /** N 档编码（无截图，按 1/2/4 连续编号推断）。 */
    static readonly GEAR_NEUTRAL: number = 3;
    /** D 档编码。 */
    static readonly GEAR_DRIVE: number = 4;
    /** 主档位帧的命令码。 */
    static readonly CMD_A: number = 0x28;
    /** 旁证档位帧的命令码。 */
    static readonly CMD_B: number = 0x36;
    /** 模式定位的锚点：`FF FF FF 1F`。 */
    static readonly PAT_0: number = 0xFF;
    static readonly PAT_1: number = 0xFF;
    static readonly PAT_2: number = 0xFF;
    static readonly PAT_3: number = 0x1F;
    /** 变化流水保留条数。 */
    static readonly KEEP: number = 12;
    // ── 计数 ──
    private static aFrames: number = 0;
    private static bFrames: number = 0;
    private static bad: number = 0;
    // ── 主档位（只来自 0x28）──
    private static lastGear: number = -1;
    private static lastAt: number = 0;
    private static lastPos: number = -1;
    private static lastHex: string = '';
    /** 上一次已经写进日志的档位（同值不重复刷日志）。 */
    private static loggedGear: number = -1;
    // ── 0x36 旁证值 ──
    private static auxGear: number = -1;
    private static auxAt: number = 0;
    /** 档位变化流水（新→旧）。 */
    private static hist: GearSample[] = [];
    /** `1 → P` 之类的名字；未知给 `—`。 */
    static nameOf(g: number): string {
        if (g === GearProbe.GEAR_PARK) {
            return 'P';
        }
        if (g === GearProbe.GEAR_REVERSE) {
            return 'R';
        }
        if (g === GearProbe.GEAR_NEUTRAL) {
            return 'N';
        }
        if (g === GearProbe.GEAR_DRIVE) {
            return 'D';
        }
        return '—';
    }
    /**
     * 从**字节**里取档位，返回 `[gear, pos]`。
     *
     * 先扫 `FF FF FF 1F`，命中就取下一个字节（pos 为真实下标）；
     * 没命中则退回倒数第 6 字节（pos = -2，表示这是推测位置）。
     * 取到的值不在 1..4 时一律判 -1，绝不给一个能把界面弄错的数。
     */
    static parseBytes(d: Uint8Array): number[] {
        const out: number[] = [-1, -1];
        if (d.length < 10) {
            return out;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A || d[2] !== GearProbe.CMD_A) {
            return out;
        }
        for (let i = 3; i + 4 < d.length; i++) {
            if (d[i] === GearProbe.PAT_0 && d[i + 1] === GearProbe.PAT_1 &&
                d[i + 2] === GearProbe.PAT_2 && d[i + 3] === GearProbe.PAT_3) {
                const v: number = d[i + 4];
                if (v >= GearProbe.GEAR_PARK && v <= GearProbe.GEAR_DRIVE) {
                    out[0] = v;
                    out[1] = i + 4;
                    return out;
                }
            }
        }
        const p: number = d.length - 6;
        if (p >= 3) {
            const v2: number = d[p];
            if (v2 >= GearProbe.GEAR_PARK && v2 <= GearProbe.GEAR_DRIVE) {
                out[0] = v2;
                out[1] = -2;
            }
        }
        return out;
    }
    /** 从十六进制串（无分隔）里取档位，返回 `[gear, pos]`；格式不对给 `[-1,-1]`。 */
    static parseHex(rawHex: string): number[] {
        const bytes: Uint8Array = GearProbe.hexToBytes(rawHex);
        if (bytes.length < 10) {
            const out: number[] = [-1, -1];
            return out;
        }
        return GearProbe.parseBytes(bytes);
    }
    /**
     * 每收到一帧 0x28 / 0x36 就调一次（由 `BleDownlink` 的状态帧分支转发）。
     * 其它命令码零开销直接返回。
     */
    static onFrame(d: Uint8Array): void {
        if (d.length < 10) {
            return;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A) {
            return;
        }
        const cmd: number = d[2];
        if (cmd === GearProbe.CMD_A) {
            GearProbe.aFrames++;
            const r: number[] = GearProbe.parseBytes(d);
            const g: number = r[0];
            const pos: number = r[1];
            const now: number = Date.now();
            if (g < 0) {
                GearProbe.bad++;
                return;
            }
            const changed: boolean = g !== GearProbe.lastGear;
            GearProbe.lastGear = g;
            GearProbe.lastPos = pos;
            GearProbe.lastAt = now;
            GearProbe.lastHex = GearProbe.bytesToHex(d);
            if (changed) {
                const one: GearSample = {
                    ts: now, gear: g, pos: pos, hex: GearProbe.lastHex
                };
                GearProbe.hist.unshift(one);
                while (GearProbe.hist.length > GearProbe.KEEP) {
                    GearProbe.hist.pop();
                }
            }
            // 只在新档位 / 首次到位时写一行，2Hz 帧不刷屏
            if (changed || GearProbe.loggedGear !== g) {
                GearProbe.loggedGear = g;
                Logger.add('[档位] 0x28 → ' + GearProbe.nameOf(g) + '（0x' +
                    GearProbe.hexByte(g) + '）@b' + pos.toString() +
                    '｜整帧 ' + GearProbe.lastHex);
            }
            return;
        }
        if (cmd === GearProbe.CMD_B) {
            GearProbe.bFrames++;
            // 0x36：A5 5A 36 08 XX …，XX 与 0x28 同值，但同档内会 01↔02 抖 ⇒ 只做旁证
            const v: number = d[4];
            if (v >= GearProbe.GEAR_PARK && v <= GearProbe.GEAR_DRIVE) {
                GearProbe.auxGear = v;
                GearProbe.auxAt = Date.now();
            }
            return;
        }
    }
    /** 最近一次解出的档位（1/2/3/4，-1 = 还没有）。 */
    static lastGearVal(): number {
        return GearProbe.lastGear;
    }
    /** 档位是否可采信：解到过、且本帧龄 < maxAgeMs。 */
    static freshGear(maxAgeMs: number): number {
        if (GearProbe.lastGear < 0 || GearProbe.lastAt <= 0) {
            return -1;
        }
        if (maxAgeMs > 0 && Date.now() - GearProbe.lastAt > maxAgeMs) {
            return -1;
        }
        return GearProbe.lastGear;
    }
    /** `R（0x28 · 02）· 2s 前` / `—（还没收到 0x28 帧）`。 */
    static gearText(): string {
        if (GearProbe.lastGear < 0) {
            return '—（还没收到 0x28 帧）';
        }
        return GearProbe.nameOf(GearProbe.lastGear) + '（0x28 · 0x' +
            GearProbe.hexByte(GearProbe.lastGear) + '）· ' +
            GearProbe.ageShort(Date.now() - GearProbe.lastAt) + '前';
    }
    /** `0x28 12 帧 · 0x36 30 帧 · 取不到 2 帧｜旁证 0x36=02`。 */
    static countText(): string {
        let t: string = '0x28 ' + GearProbe.aFrames + ' 帧 · 0x36 ' +
            GearProbe.bFrames + ' 帧';
        if (GearProbe.bad > 0) {
            t += ' · 取不到 ' + GearProbe.bad + ' 帧';
        }
        if (GearProbe.auxGear >= 0) {
            t += '｜旁证 0x36=' + GearProbe.hexByte(GearProbe.auxGear);
        }
        return t;
    }
    /** 档位变化流水（新→旧，最多 `n` 行）：`23:06:06  R · @b13`。 */
    static recentText(n: number): string[] {
        const out: string[] = [];
        for (let i = 0; i < GearProbe.hist.length && i < n; i++) {
            const e: GearSample = GearProbe.hist[i];
            const dt: Date = new Date(e.ts);
            out.push(GearProbe.pad2(dt.getHours()) + ':' + GearProbe.pad2(dt.getMinutes()) +
                ':' + GearProbe.pad2(dt.getSeconds()) + '  ' + GearProbe.nameOf(e.gear) +
                ' · @b' + e.pos.toString());
        }
        return out;
    }
    static hasData(): boolean {
        return GearProbe.lastGear >= 0;
    }
    static reset(): void {
        GearProbe.aFrames = 0;
        GearProbe.bFrames = 0;
        GearProbe.bad = 0;
        GearProbe.lastGear = -1;
        GearProbe.lastAt = 0;
        GearProbe.lastPos = -1;
        GearProbe.lastHex = '';
        GearProbe.loggedGear = -1;
        GearProbe.auxGear = -1;
        GearProbe.auxAt = 0;
        GearProbe.hist = [];
    }
    // ══════════════ 内部 ══════════════
    private static hexToBytes(hex: string): Uint8Array {
        const cleaned: string = hex.replace(/ /g, '');
        const n: number = Math.floor(cleaned.length / 2);
        const out: Uint8Array = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            out[i] = parseInt(cleaned.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }
    private static bytesToHex(d: Uint8Array): string {
        let s: string = '';
        for (let i = 0; i < d.length; i++) {
            s += GearProbe.hexByte(d[i]);
        }
        return s;
    }
    private static hexByte(v: number): string {
        const n: number = v < 0 ? v + 256 : v;
        return n < 16 ? '0' + n.toString(16).toUpperCase() : n.toString(16).toUpperCase();
    }
    private static pad2(v: number): string {
        return v < 10 ? '0' + v : String(v);
    }
    private static ageShort(ms: number): string {
        const s: number = Math.round(ms / 1000);
        if (s < 60) {
            return s + 's';
        }
        const m: number = Math.round(s / 60);
        return m < 60 ? m + 'min' : Math.round(m / 60) + 'h';
    }
}
