import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
/**
 * 通用广播身份（「指纹」）—— 为「广播不带 6 字节 BYD 真身」的车型准备的识别键。
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 *   腾势 Z9 这类新车用 **RPA（可解析私有地址）** 广播：地址每 10~20 分钟（有的 10~20 秒）
 *   就换一个，靠地址认车一定认不住。现有框架的解法是「绑真身、不绑地址」，但真身解析
 *   （`AdvParser.parseMfrIdentity`）有硬条件：厂商数据必须**恰好 6 字节**、且带 BYD 服务
 *   UUID 或已知厂商 ID。新车固件一旦换了厂商数据长度/格式，那条路就失效。
 *
 *   本文件给一个**不挑格式**的兜底：从广播里取一段稳定身份，压成 12 位 hex
 *   （与现有「真身」同宽，下游台账/绑定/展示全不用改）：
 *
 *     ① 厂商数据（AD 0xFF）：companyId(2B) + 稳定段 4B        → `3494` + `8 hex`
 *     ② 服务数据（AD 0x16）：uuid16 + 稳定段 4B               → `xxxx` + `8 hex`
 *     ③ 设备名     ：名字哈希（只在名字像本品牌时使用）        → `7A9E` + `8 hex`
 *
 * ⚠ 指纹只用于**比对**（认车/绑车/台账），绝不能拿去建连 —— 和真身同一条铁律。
 * ⚠ 指纹的稳定性取决于固件：若厂商数据里混了 counter/时隙，指纹会跟着变。
 *   所以探测卡会把「指纹」与「真身」并列显示，让人一眼能看出这台车到底稳不稳。
 */
/** 一条广播的通用身份。 */
export class AnyIdentity {
    /** 12 位大写 hex（可直接写进 ble_target_id 当比对键）。 */
    idHex: string = '';
    /** 来源：mfr（厂商数据）/ svc（服务数据）/ name（设备名）。 */
    kind: string = '';
    /** 人类可读说明（探测卡显示用）。 */
    detail: string = '';
    constructor(idHex: string, kind: string, detail: string) {
        this.idHex = idHex;
        this.kind = kind;
        this.detail = detail;
    }
}
class AdvIdentityImpl {
    private hex2(v: number): string {
        const h: string = (v & 0xff).toString(16).toUpperCase();
        return h.length === 1 ? '0' + h : h;
    }
    /** 32 位 FNV-1a → 8 位 hex（名字/短数据兜底用）。 */
    private hash8(s: string): string {
        let h: number = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) {
            h = (h ^ (s.charCodeAt(i) & 0xff)) >>> 0;
            h = (h * 0x01000193) >>> 0;
        }
        let out: string = h.toString(16).toUpperCase();
        while (out.length < 8) {
            out = '0' + out;
        }
        return out.substring(out.length - 8);
    }
    /** 取 4 字节稳定段：不足 4 字节时用已有字节 + 哈希补齐（保证恒 8 hex）。 */
    private stable8(b: Uint8Array, start: number, avail: number, seed: string): string {
        if (avail >= 4) {
            return this.hex2(b[start]) + this.hex2(b[start + 1]) + this.hex2(b[start + 2]) + this.hex2(b[start + 3]);
        }
        let s: string = '';
        for (let i = 0; i < avail; i++) {
            s += this.hex2(b[start + i]);
        }
        const h: string = this.hash8(seed + s);
        s += h;
        return s.substring(s.length - 8);
    }
    /**
     * 从一帧广播里取通用身份。
     * @param data 广播原始 AD 数据
     * @param name 已解析出的设备名（可空）
     * @returns null = 这一帧既没厂商数据、也没服务数据、名字也不像本品牌
     */
    parse(data: ArrayBuffer, name: string): AnyIdentity | null {
        if (data && data.byteLength > 0) {
            const b = new Uint8Array(data);
            let i: number = 0;
            let mfr: AnyIdentity | null = null;
            let svc: AnyIdentity | null = null;
            while (i + 1 < b.length) {
                const len: number = b[i];
                if (len === 0) {
                    break;
                }
                const type: number = b[i + 1];
                const start: number = i + 2;
                const avail: number = len - 1;
                if (start + avail > b.length) {
                    break;
                }
                // ── 厂商数据 0xFF：companyId(2) + 后面所有字节 ──
                if (type === 0xff && avail >= 3 && mfr === null) {
                    const cid: number = b[start] | (b[start + 1] << 8);
                    const cidHex: string = this.hex2(b[start]) + this.hex2(b[start + 1]);
                    const content8: string = this.stable8(b, start + 2, avail - 2, 'mfr' + cid.toString(16));
                    mfr = new AnyIdentity(cidHex + content8, 'mfr', '厂商数据 0x' + cid.toString(16).toUpperCase() + ' / ' + avail + 'B');
                }
                // ── 服务数据 0x16：uuid16 + 数据 ──
                if (type === 0x16 && avail >= 3 && svc === null) {
                    const uid: number = b[start] | (b[start + 1] << 8);
                    const uidHex: string = this.hex2(b[start]) + this.hex2(b[start + 1]);
                    const content8: string = this.stable8(b, start + 2, avail - 2, 'svc' + uid.toString(16));
                    svc = new AnyIdentity(uidHex + content8, 'svc', '服务数据 0x' + uid.toString(16).toUpperCase() + ' / ' + avail + 'B');
                }
                i += len + 1;
            }
            // 厂商数据优先（多数数字钥匙把车身份放这里；服务数据其次）
            if (mfr !== null) {
                return mfr;
            }
            if (svc !== null) {
                return svc;
            }
        }
        // ── 名字兜底：只对本品牌名字生效，避免把周围耳机也当成车 ──
        const up: string = (name || '').toUpperCase();
        if (up.length > 0 && (up.indexOf('DENZA') >= 0 || up.indexOf('腾势') >= 0
            || up.indexOf('Z9') >= 0 || up.indexOf('BYD') >= 0)) {
            return new AnyIdentity('7A9E' + this.hash8(up), 'name', '设备名「' + name + '」');
        }
        return null;
    }
    /**
     * 地址类型（从地址首字节的顶两位推断，BLE 规范）：
     *   `00` = 公共地址（固定，唐L 这种老式广播就是）
     *   `01` = RPA 可解析私有地址（**会轮换**）
     *   `11` = 静态随机地址（一般不轮换）
     *   `10` = 不可解析随机地址（会轮换）
     */
    addrType(addr: string): string {
        const hex: string = BydBleConstants.normalizeDeviceId(addr);
        if (hex.length < 2) {
            return '未知';
        }
        const first: number = parseInt(hex.substring(0, 2), 16);
        if (isNaN(first)) {
            return '未知';
        }
        const top: number = first & 0xc0;
        if (top === 0x00) {
            return '公共固定';
        }
        if (top === 0x40) {
            return 'RPA';
        }
        if (top === 0x80) {
            return '不可解析随机';
        }
        return '静态随机';
    }
    /** 地址是否会轮换（RPA / 不可解析随机 = 会）。 */
    isRotating(addr: string): boolean {
        const t: string = this.addrType(addr);
        return t === 'RPA' || t === '不可解析随机';
    }
}
export const AdvIdentity = new AdvIdentityImpl();
