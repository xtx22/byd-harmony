import type ble from "@ohos:bluetooth.ble";
import { AdvParser } from "@normalized:N&&&entry/src/main/ets/ble/AdvParser&";
import { AdvIdentity } from "@normalized:N&&&entry/src/main/ets/ble/AdvIdentity&";
import { VehicleProfile } from "@normalized:N&&&entry/src/main/ets/ble/VehicleProfile&";
import { BydBleConstants } from "@normalized:N&&&entry/src/main/ets/ble/BydBleConstants&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * 附近设备发现 —— 让用户**自己挑**要连的车机，而不是干等系统决定。
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ★ 为什么要做这个（这是本模块存在的全部理由）
 *
 *   原来的链路是个死结：
 *     · `GattProbe.start()` 第一件事读 `Preferences.bleTargetMac()`，
 *       没绑定就直接 return —— 不建链、不重连、什么都不做；
 *     · 而MAC 只能在设置页手填，用户不知道车机地址，填不了；
 *     · 扫到设备时 `onScanHit` 会调 `ensureStarted()`，但 MAC 仍为空，
 *       于是原样 return —— **扫到也白扫**；
 *     · 结果就是点「立即连接」只能干等车机响应，而车机从不会主动"被选择"。
 *
 *   解法：把扫描看到的一切都摆出来，让人点一下就绑定 + 连接。
 *   顺带解决另一个真实场景：**换车、换车位、附近有多台比亚迪**时，
 *   绑死一个 MAC 就再也没法换。
 *
 * ═══════════════════════════════════════════════════════════════════════
 * 判定「这是不是车机」的口径（沿用 AdvParser，不引入新的猜测）
 *
 *   ① 广播带 BYD 服务 UUID 42594420-…（"BYD AUTO"）
 *   ② 广播厂商 ID == 0x3494
 *   ③ 广播设备名含 BYD
 *   三条都不满足 → 标为「未知设备」，**照样列出来**。
 *   ★ 不做「非 BYD 就丢弃」：现场若车机固件改了广播格式，
 *     我们会把它整个丢掉，用户就彻底没得选了。列出来 + 标注，
 *     让人自己判断，比替用户做决定可靠。
 */
/** 一条附近设备记录。 */
export interface FoundDevice {
    mac: string;
    name: string;
    rssi: number;
    isByd: boolean;
    /** 判定依据（说出来，让用户知道为什么被标成车机）。 */
    reason: string;
    firstAt: number;
    lastAt: number;
    /** 广播里是否见到控车服务 UUID 特征（比 isByd 更强的证据）。 */
    hasControlService: boolean;
    /**
     * ★ 3.06.27：车机「真身」（广播厂商数据 6 字节身份，带冒号大写，例 `02:00:00:00:00:01`）。
     *   空 = 这帧没带真身（老车/固件不带）—— 此时只能按地址认车。
     */
    idText: string;
    /** 真身里 companyId 之后的 4 字节身份（小写 hex），与官方 L3「车Id」口径一致。 */
    idPayload: string;
    /**
     * ★ 3.06.54（腾势 Z9 / RPA 识别）：最近一帧广播的完整 AD hex。
     *   探测卡靠它把"到现场到底收到什么"原样摊开，而不只是一句"未识别"。
     */
    raw?: string;
    /** 地址类型（公共固定 / RPA / 静态随机 / 不可解析随机）—— 判断它会不会轮换。 */
    addrType?: string;
    /** 通用身份指纹（12 位 hex；空 = 这一帧取不到，见 AdvIdentity）。 */
    fingerprint?: string;
}
/** 同 MAC 的广播间隔多久算"又扫到"（ms）——用于累计出现次数而不刷屏。 */
const RESURGE_WINDOW_MS = 2500;
/** 设备多久没再出现就从列表移除（ms）——用户会走开，留着过期条目是误导。 */
const STALE_MS = 15000;
/** 列表上限，防止周围一堆无关设备把内存/UI 撑爆。 */
const MAX_DEVICES = 40;
class FoundDevicesImpl {
    private devices: Map<string, FoundDevice> = new Map();
    /** 累计扫到的包数（诊断用：区分"没扫到"和"扫到但被过滤"）。 */
    private totalPackets = 0;
    private listeners: Array<() => void> = [];
    /** 本轮扫描共收到多少包。 */
    packetCount(): number { return this.totalPackets; }
    onChange(cb: () => void): void {
        this.listeners.push(cb);
    }
    private notify(): void {
        for (const cb of this.listeners) {
            try {
                cb();
            }
            catch (e) {
                /* 监听器异常不能影响扫描主流程 */
            }
        }
    }
    clear(): void {
        this.devices.clear();
        this.totalPackets = 0;
        Logger.add('[发现] 设备列表已清空');
        this.notify();
    }
    /** 收一条扫描结果。
     *
     * @param r 鸿蒙 ScanResult（只有 deviceId/rssi/data，没有名字字段）
     */
    private hexOf(data: ArrayBuffer): string {
        if (!data || data.byteLength === 0) {
            return '';
        }
        const b = new Uint8Array(data);
        let s: string = '';
        for (let i = 0; i < b.length; i++) {
            const h: string = b[i].toString(16).toUpperCase();
            s += (h.length === 1 ? '0' + h : h);
        }
        return s;
    }
    ingest(r: ble.ScanResult): void {
        if (!r)
            return;
        // ★ key 用规范化值：同一台车若在不同广播里以不同形态出现
        //   （如 `A1:B2:..` 与 `A1B2..`），不去重就会在列表里重复出现两条，
        //   用户会以为是两台车。
        const mac: string = BydBleConstants.normalizeDeviceId(r.deviceId);
        if (!mac || mac.length === 0)
            return;
        this.totalPackets++;
        // 解析广播（ScanResult 不给结构化字段，只能自己拆）
        const uuids: string[] = AdvParser.parseServiceUuids(r.data);
        const mfrs: number[] = AdvParser.parseManufacturerIds(r.data);
        const advName: string = AdvParser.parseLocalName(r.data);
        // ★ 3.06.27：这一帧的「真身」（BLE5 车机多发射器共用同一真身，地址各自轮换）
        const ident = AdvParser.parseMfrIdentity(r.data);
        const idText: string = ident !== null ? ident.idText : '';
        const idPayload: string = ident !== null ? ident.payload : '';
        const isByd: boolean = BydBleConstants.isBydCar(uuids, mfrs) || advName.toUpperCase().includes('BYD');
        const hasCtrl: boolean = uuids.some((u: string) => u.toUpperCase() === BydBleConstants.BYD_CAR_SERVICE_UUID.toUpperCase());
        // 判定依据写清楚，让用户知道为什么被标成车机
        let reason: string = '';
        if (mfrs.includes(BydBleConstants.BYD_MANUFACTURER_ID)) {
            reason = '厂商ID 0x3494';
        }
        else if (hasCtrl) {
            reason = 'BYD 服务UUID';
        }
        else if (advName.toUpperCase().includes('BYD')) {
            reason = '设备名含 BYD';
        }
        else if (isByd) {
            reason = '广播特征匹配';
        }
        else {
            reason = '未识别';
        }
        const now: number = Date.now();
        const key: string = mac.toUpperCase();
        const old = this.devices.get(key);
        const rssi: number = (typeof r.rssi === 'number' && r.rssi > -127 && r.rssi < 0) ? r.rssi : (old ? old.rssi : -100);
        // ★ 3.06.54：给探测卡留三样东西 —— 原始 hex、地址类型、通用指纹
        const rawHex: string = this.hexOf(r.data);
        const addrType: string = AdvIdentity.addrType(mac);
        const anyId = AdvIdentity.parse(r.data, advName);
        const fp: string = anyId !== null ? anyId.idHex : '';
        if (old) {
            // ★ RSSI 用**指数平滑**而不是直接覆盖：BLE 单次读数抖动能到 10dB 以上，
            //   直接取最后一次会让列表排序乱跳，用户点错设备。α=0.4 兼顾跟随与稳定。
            old.rssi = Math.round(old.rssi * 0.6 + rssi * 0.4);
            old.lastAt = now;
            if (advName.length > 0 && old.name.length === 0) {
                old.name = advName;
            }
            if (isByd && !old.isByd) {
                old.isByd = true;
                old.reason = reason;
            }
            if (hasCtrl) {
                old.hasControlService = true;
            }
            if (idText.length > 0 && old.idText.length === 0) {
                old.idText = idText;
                old.idPayload = idPayload;
            }
            // 原始帧 / 地址类型每帧都刷新（地址轮换后类型也可能变）；指纹只在取到时更新
            old.raw = rawHex;
            old.addrType = addrType;
            if (fp.length > 0) {
                old.fingerprint = fp;
            }
        }
        else {
            if (this.devices.size >= MAX_DEVICES) {
                // 满了就淘汰最久没出现的，而不是拒绝新设备 —— 否则新走近的车永远进不来
                this.evictStale();
                if (this.devices.size >= MAX_DEVICES) {
                    let oldestKey: string = '';
                    let oldestAt: number = Number.MAX_SAFE_INTEGER;
                    for (const k of this.devices.keys()) {
                        const d = this.devices.get(k);
                        if (d && d.lastAt < oldestAt) {
                            oldestAt = d.lastAt;
                            oldestKey = k;
                        }
                    }
                    if (oldestKey.length > 0) {
                        this.devices.delete(oldestKey);
                    }
                }
            }
            this.devices.set(key, {
                mac: mac,
                name: (advName.length > 0 ? advName : ''),
                rssi: rssi,
                isByd: isByd,
                reason: reason,
                firstAt: now,
                lastAt: now,
                hasControlService: hasCtrl,
                idText: idText,
                idPayload: idPayload,
                raw: rawHex,
                addrType: addrType,
                fingerprint: fp,
            });
            if (isByd) {
                Logger.add('[发现] ★ 扫到 BYD 设备 ' + mac + '（' + reason + '）' + rssi + 'dBm'
                    + (advName.length > 0 ? ' 名称=' + advName : ''));
            }
        }
        // ★ 2026-11-03（用户：「已绑定蓝牙列表中显示蓝牙名称，不要写 C6:7C:D2…」）：
        //   已绑定车机只要被扫到一次，就把广播名回填落盘 ——
        //   老版本只存了 MAC，名称是空的，界面只能显示地址；这里做一次自愈，
        //   用户不用解绑重连也能看到车机名。
        this.backfillBoundName(mac, advName);
        this.notify();
    }
    /**
     * 本车（已绑定 MAC）名称自愈：广播名有效且与已存不同才写，避免频繁落盘。
     * 为什么放在扫描收包路径：车机名只有广播里才有，等 UI 打开弹层时
     * 连接态通常已停扫，列表早被 15s 过期清空了。
     */
    private backfillBoundName(mac: string, advName: string): void {
        if (advName.length === 0) {
            return;
        }
        const bound: string = Preferences.bleTargetMac().trim().toUpperCase().replace(/:/g, '');
        if (bound.length === 0) {
            return;
        }
        if (mac.trim().toUpperCase().replace(/:/g, '') !== bound) {
            return;
        }
        const cur: string = Preferences.bleTargetName();
        if (cur === advName) {
            return;
        }
        Preferences.setBleTargetName(advName);
        Logger.add('[发现] 已绑定车机名称自愈：' + (cur.length > 0 ? cur : '(空)') + ' → ' + advName);
    }
    /** 清理过期设备。 */
    private evictStale(): void {
        const now: number = Date.now();
        const dead: string[] = [];
        for (const [k, d] of this.devices.entries()) {
            if (now - d.lastAt > STALE_MS) {
                dead.push(k);
            }
        }
        for (const k of dead) {
            this.devices.delete(k);
        }
    }
    /**
     * 当前列表（BYD 优先，其次按 RSSI 强到弱）。
     *
     * 先清过期再排 —— 否则用户会对着一个 30 秒前扫到的设备点连接，
     * 那台车可能早已开走。
     */
    list(): FoundDevice[] {
        this.evictStale();
        const out: FoundDevice[] = [];
        for (const d of this.devices.values()) {
            out.push(d);
        }
        // BYD 设备排前面；同组内 RSSI 大者在前
        out.sort((a: FoundDevice, b: FoundDevice) => {
            if (a.isByd !== b.isByd) {
                return a.isByd ? -1 : 1;
            }
            return b.rssi - a.rssi;
        });
        return out;
    }
    /** 只看 BYD 设备（用于"一键连接本车"这类定向操作）。 */
    bydList(): FoundDevice[] {
        return this.list().filter((d: FoundDevice) => d.isByd);
    }
    /** 某个 MAC 是否在列表里。 */
    has(mac: string): boolean {
        return this.devices.has(mac.toUpperCase());
    }
    /**
     * ★ 3.06.27：取某个 MAC 这帧记录到的「真身」（绑定那一刻要用它落盘）。
     * 返回 '' = 这帧没带真身（老车/固件不带）→ 绑定退回按地址认。
     *
     * ★ 3.06.54（腾势 Z9）：真身缺席时，若当前是 Z9 档，退回**通用指纹**
     *   （12 位 hex，与真身同宽）。地址是 RPA、每十几秒一换，没有这条绑定就认不住车；
     *   唐L 档不进这个分支，行为不变。
     */
    identityTextOf(mac: string): string {
        const d: FoundDevice | undefined = this.devices.get(mac.toUpperCase());
        if (d === undefined) {
            return '';
        }
        if (d.idText.length > 0) {
            return d.idText;
        }
        if (VehicleProfile.isDenza() && d.fingerprint !== undefined && d.fingerprint.length > 0) {
            return AdvParser.macText(d.fingerprint);
        }
        return '';
    }
    count(): number {
        return this.list().length;
    }
    bydCount(): number {
        return this.bydList().length;
    }
    /** 摘要（UI 状态行用）。 */
    summary(): string {
        const n: number = this.count();
        const b: number = this.bydCount();
        if (n === 0) {
            return this.totalPackets > 0 ? '已扫 ' + this.totalPackets + ' 个广播包，暂无设备' : '尚未开始扫描';
        }
        return '附近 ' + n + ' 个设备（BYD ' + b + ' 个）｜已扫 ' + this.totalPackets + ' 包';
    }
}
export const FoundDevices = new FoundDevicesImpl();
