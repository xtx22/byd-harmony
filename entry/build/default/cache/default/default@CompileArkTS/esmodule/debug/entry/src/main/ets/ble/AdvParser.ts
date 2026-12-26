import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
/**
 * ★ 3.06.27（对齐安卓 `BydBleSignClient.mfrIdentityMac` / `mfrPayloadHex`）：
 *   车机「真身」——广播厂商数据里那一段恒定身份，**不是**蓝牙地址。
 *
 * 为什么必须区分（安卓 3.15.67 注释原文口径）：
 *   车机广播地址是 RPA（可解析私有地址），**10~20 秒换一次**（实测 63 分钟换 164 次）；
 *   云端下发的 `bluetoothMacAddress` 其实是这个「真身」，**不是连接地址**。
 *   以前把真身当地址去连 ⇒ 永远找不到车（用户原话「压根就不存在」）。
 *
 * 字节布局（安卓源码逐字节写死的实测 raw）：
 *   `07 FF D3 54 DA 57 FA AD`
 *    ├ 07      AD 长度
 *    ├ FF      Manufacturer Specific Data
 *    ├ D3 54   companyId（小端 ⇒ 0x54D3）
 *    └ DA 57 FA AD   4 字节车辆身份（官方 L3「车Id/VIN 维度」比对的就是这段）
 *   真身 = companyId(2) + 身份(4) = 6 字节 ⇒ 恰好一个 MAC 的写法（如 02:00:00:00:00:01）。
 */
export interface CarIdentity {
    /** 6 字节真身（带冒号大写，例 `02:00:00:00:00:01`）——**只能用于比对，绝不能拿去建连**。 */
    idText: string;
    /** 6 字节真身（无分隔大写，例 `D354DA57FAAD`）——比对键。 */
    idHex: string;
    /** companyId 之后的 4 字节身份（小写 hex，例 `da57faad`）——与官方 L3「车Id」口径一致。 */
    payload: string;
    /** 厂商 ID（小端解出，例 0x54D3）。 */
    companyId: number;
}
/**
 * 标准 iBeacon 广播里拆出来的身份（对齐安卓 3.24.62）。
 *
 * 为什么单独拎出来：标准 iBeacon（Apple 0x004C / type 0x02 / len 0x15）**没有 deviceName**，
 * 扫描列表里全是「（无名称）」，一批信标谁是谁根本分不清。UUID / Major / Minor 才是
 * iBeacon 的身份证 —— 用户照规格书或配置 App 一眼就能对上。
 */
export interface IBeaconAdv {
    /** 16 字节 proximity UUID（大写、带连字符，与 iBeacon 配置 App 显示一致）。 */
    uuid: string;
    major: number;
    minor: number;
    /** 标称 1m 处 RSSI（有符号字节；0 = 该帧没带）。 */
    tx: number;
}
export class AdvParser {
    static parseServiceUuids(data: ArrayBuffer): string[] {
        const out: string[] = [];
        if (!data || data.byteLength === 0) {
            return out;
        }
        const b = new Uint8Array(data);
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0) {
                break;
            }
            const type = b[i + 1];
            const start = i + 2;
            let end = start + len - 1;
            if (end > b.length) {
                end = b.length;
            }
            if (type === 0x02 || type === 0x03) {
                for (let p = start; p + 1 < end; p += 2) {
                    out.push(AdvParser.uuid16(b[p] | (b[p + 1] << 8)));
                }
            }
            else if (type === 0x04 || type === 0x05) {
                for (let p = start; p + 3 < end; p += 4) {
                    const v = (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
                    out.push(AdvParser.uuid32(v));
                }
            }
            else if (type === 0x06 || type === 0x07) {
                for (let p = start; p + 15 < end; p += 16) {
                    out.push(AdvParser.uuid128(b.subarray(p, p + 16)));
                }
            }
            i += len + 1;
        }
        return out;
    }
    static parseManufacturerIds(data: ArrayBuffer): number[] {
        const out: number[] = [];
        if (!data || data.byteLength === 0) {
            return out;
        }
        const b = new Uint8Array(data);
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0) {
                break;
            }
            const type = b[i + 1];
            const start = i + 2;
            if (type === 0xff && start + 1 < b.length) {
                out.push(b[start] | (b[start + 1] << 8));
            }
            i += len + 1;
        }
        return out;
    }
    /**
     * 取广播里的设备名（AD type 0x08 短名 / 0x09 完整名）。
     * 鸿蒙 ScanResult 没有 deviceName 字段，只能从这里取。
     */
    static parseLocalName(data: ArrayBuffer): string {
        if (!data || data.byteLength === 0) {
            return '';
        }
        const b = new Uint8Array(data);
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0) {
                break;
            }
            const type = b[i + 1];
            const start = i + 2;
            let end = start + len - 1;
            if (end > b.length) {
                end = b.length;
            }
            if (type === 0x08 || type === 0x09) {
                let s = '';
                for (let p = start; p < end; p++) {
                    s += String.fromCharCode(b[p]);
                }
                return s;
            }
            i += len + 1;
        }
        return '';
    }
    /**
     * ★ 3.06.26（对齐安卓 3.24.62）：拆标准 iBeacon 广播。
     *
     * 结构（AD type 0xFF，厂商 ID 0x004C 小端 = 字节 `4C 00`）：
     *   `4C 00 | 02 15 | UUID(16, 大端) | Major(2, 大端) | Minor(2, 大端) | TxPower(1, 有符号)`
     * 长度字节应为 0x1A（1 type + 25 payload）。
     *
     * 注意两处易错：
     *   ① **UUID 是大端**（与 0x06/0x07 那条 128-bit Service UUID 的小端相反，不能复用 uuid128）；
     *   ② Major/Minor 也是大端（与周边其它厂商数据的小端习惯相反）。
     *
     * @returns 命中返回身份，非 iBeacon 返回 null（调用方据此退回名称/厂商 ID 显示）。
     */
    static parseIBeacon(data: ArrayBuffer): IBeaconAdv | null {
        if (!data || data.byteLength === 0) {
            return null;
        }
        const b = new Uint8Array(data);
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0) {
                break;
            }
            const type = b[i + 1];
            const start = i + 2;
            let end = start + len - 1;
            if (end > b.length) {
                end = b.length;
            }
            if (type === 0xff && start + 24 < end) {
                const company: number = b[start] | (b[start + 1] << 8);
                if (company === 0x004c && b[start + 2] === 0x02 && b[start + 3] === 0x15) {
                    const u: Uint8Array = b.subarray(start + 4, start + 20);
                    const hex: string = AdvParser.hexBytes(u).toUpperCase();
                    const uuid: string = hex.substring(0, 8) + '-' + hex.substring(8, 12) + '-' +
                        hex.substring(12, 16) + '-' + hex.substring(16, 20) + '-' + hex.substring(20, 32);
                    const major: number = (b[start + 20] << 8) | b[start + 21];
                    const minor: number = (b[start + 22] << 8) | b[start + 23];
                    const rawTx: number = b[start + 24];
                    return {
                        uuid: uuid,
                        major: major,
                        minor: minor,
                        tx: rawTx > 127 ? rawTx - 256 : rawTx,
                    };
                }
            }
            i += len + 1;
        }
        return null;
    }
    /**
     * ★ 3.06.27（对齐安卓 `mfrIdentityMac`）：从广播里取车机「真身」。
     *
     * 判定（与安卓同口径，缺一不可）：
     *   ① 同一帧里带 BYD 广播服务 UUID `42594420-…`（防止误读别家厂商数据）；
     *      若本机把扩展广播拆成了多个 PDU、这一帧没带服务 UUID，则退一步：
     *      只认**已知 BYD 厂商 ID**（0x3494 / 0x54D3 —— 安卓源码注释里两代抓样都出现过）。
     *   ② 厂商数据 AD 记录总长恰为 6 字节 = companyId(2) + 身份(4)；多一字节少一字节都不认
     *      （带版本/counter/时隙的旋转字段会改变长度，正好被这一条挡掉）。
     *
     * @returns 命中返回真身；不满足条件返回 null（调用方退回按地址认车）。
     */
    static parseMfrIdentity(data: ArrayBuffer): CarIdentity | null {
        if (!data || data.byteLength === 0) {
            return null;
        }
        const uuids: string[] = AdvParser.parseServiceUuids(data);
        const hasBydSvc: boolean = uuids.some((u: string) => u.toUpperCase() === BydBleConstants.BYD_CAR_SERVICE_UUID.toUpperCase());
        const b = new Uint8Array(data);
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0) {
                break;
            }
            const type = b[i + 1];
            const start = i + 2;
            // 厂商数据：len 含 type 字节 ⇒ payload 长度 = len-1；要求 payload = 2+4 = 6
            if (type === 0xff && len - 1 === 6 && start + 5 < b.length) {
                const companyId: number = b[start] | (b[start + 1] << 8);
                const knownVendor: boolean = companyId === BydBleConstants.BYD_MANUFACTURER_ID
                    || companyId === 0x54d3;
                if (hasBydSvc || knownVendor) {
                    const p0: number = b[start + 2];
                    const p1: number = b[start + 3];
                    const p2: number = b[start + 4];
                    const p3: number = b[start + 5];
                    if (p0 !== 0 || p1 !== 0 || p2 !== 0 || p3 !== 0) {
                        const idHex: string = AdvParser.byteHex(b[start]) + AdvParser.byteHex(b[start + 1])
                            + AdvParser.byteHex(p0) + AdvParser.byteHex(p1)
                            + AdvParser.byteHex(p2) + AdvParser.byteHex(p3);
                        return {
                            idText: AdvParser.macText(idHex),
                            idHex: idHex.toUpperCase(),
                            payload: AdvParser.byteHex(p0) + AdvParser.byteHex(p1)
                                + AdvParser.byteHex(p2) + AdvParser.byteHex(p3),
                            companyId: companyId,
                        };
                    }
                }
            }
            i += len + 1;
        }
        return null;
    }
    /** 单个字节 → 两位小写 hex。 */
    private static byteHex(v: number): string {
        const h: string = (v & 0xff).toString(16);
        return h.length === 1 ? '0' + h : h;
    }
    /**
     * ★★★ 2026-11-25（用户：「信标 Mac 地址不固定，怎么才能固定识别这个信标」）：
     *   算**广播指纹** —— 一台信标换 MAC 也不变的身份。
     *
     *   口径（从强到弱）：
     *     ① 标准 iBeacon 有载荷 → `IB:uuid/major/minor`。这是厂商写死的，换 MAC 完全不影响，
     *        且天然能区分同名多台（Major/Minor 不同）。
     *     ② 普通 BLE（如截图里的 RDL2540，只有名字没有 iBeacon 载荷）→ 把整帧 AD 结构摘要成
     *        `AD:…`：逐条 AD 记录取「类型 + 载荷」拼串（名称统一用解析结果，避免大小写/编码抖动）。
     *        同一颗信标每次上电广播的结构一模一样（名字、服务 UUID、厂商数据、Tx Power 都固定），
     *        所以指纹稳定；而扫描到的 MAC 是协议层地址，本来就不在载荷里。
     *     ③ 空帧 → 返回空串（调用方退回按 MAC 匹配，行为不变）。
     *
     *   ⚠ 刻意**不含 MAC**、也不含 RSSI（这两个本来就会变）。
     */
    static beaconFingerprint(data: ArrayBuffer, name: string): string {
        if (!data || data.byteLength === 0) {
            return '';
        }
        const ib: IBeaconAdv | null = AdvParser.parseIBeacon(data);
        if (ib !== null) {
            return 'IB:' + ib.uuid.toUpperCase() + '/' + ib.major + '/' + ib.minor;
        }
        const b = new Uint8Array(data);
        let out = '';
        let i = 0;
        while (i + 1 < b.length) {
            const len = b[i];
            if (len === 0 || len + i > b.length) {
                break;
            }
            const type = b[i + 1];
            if (type === 0x08 || type === 0x09) {
                // 短名/全名：用解析结果，避免同一台因截断长度不同而算出两个指纹
                out += 'N' + (name.length > 0 ? name.toUpperCase() : '') + '|';
            }
            else {
                out += AdvParser.hex(type, 2) + ':';
                for (let k = i + 2; k <= i + len; k++) {
                    out += AdvParser.hex(b[k], 2);
                }
                out += '|';
            }
            i += len + 1;
        }
        return out.length === 0 ? '' : 'AD:' + out;
    }
    /** 12 位 hex → 带冒号大写 MAC 形态（例 `D354DA57FAAD` → `02:00:00:00:00:01`）。 */
    static macText(hex12: string): string {
        const s: string = hex12.trim().toUpperCase();
        if (s.length !== 12) {
            return s;
        }
        return s.substring(0, 2) + ':' + s.substring(2, 4) + ':' + s.substring(4, 6) + ':'
            + s.substring(6, 8) + ':' + s.substring(8, 10) + ':' + s.substring(10, 12);
    }
    /** 16-bit UUID → 蓝牙基础 UUID 展开。 */
    private static uuid16(v: number): string {
        return '0000' + AdvParser.hex(v, 4) + '-0000-1000-8000-00805f9b34fb';
    }
    /** 32-bit UUID → 蓝牙基础 UUID 展开。 */
    private static uuid32(v: number): string {
        return AdvParser.hex(v, 8) + '-0000-1000-8000-00805f9b34fb';
    }
    /** 128-bit：广播里是小端，需反序后再按 8-4-4-4-12 分组。 */
    private static uuid128(raw: Uint8Array): string {
        const r = new Uint8Array(16);
        for (let k = 0; k < 16; k++) {
            r[k] = raw[15 - k];
        }
        const s = AdvParser.hexBytes(r);
        return s.substring(0, 8) + '-' + s.substring(8, 12) + '-' + s.substring(12, 16) + '-' +
            s.substring(16, 20) + '-' + s.substring(20, 32);
    }
    private static hexBytes(b: Uint8Array): string {
        let s = '';
        for (let k = 0; k < b.length; k++) {
            const h = b[k].toString(16);
            s += (h.length === 1 ? '0' + h : h);
        }
        return s.toLowerCase();
    }
    private static hex(v: number, width: number): string {
        let s = (v >>> 0).toString(16);
        while (s.length < width) {
            s = '0' + s;
        }
        return s.toLowerCase();
    }
}
