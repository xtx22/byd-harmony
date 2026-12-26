import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { dataTimeMs, YES, NO, UNKNOWN } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
/**
 * ★★★ 2026-11-13（用户：「readyLight / powerGear / airConditionerStatus / carStatus
 *   与安卓端对齐」）：**电源与空调类车况的唯一取数口**。
 *
 * ## 为什么单开一层（而不是在调用点直接读 AppState.carStatus）
 *   安卓那 4 个字段来自 `com.byd.ble.channel.CarConditionStatus`——由官方 so
 *   `parseCarConditionStatus` 填。鸿蒙没有这层 API，之前各调用点各读各的：
 *   行驶硬闸读 `cs.speedKmh/powerGear`，熄火跳过读 `cs.engineOn`，复核读 `cs.engineOn`，
 *   口径散在四五处，还全是"云端一份、回执一份"。现在收口到这里，**谁新鲜用谁**。
 *
 * ## ★★★ 2026-11-15 定案：帧侧电源位已经标定出来了（不再返回 -1）
 *   方法：卓易通里跑安卓版「BYD 控车」3.23.69，与官方 so `parseCarConditionStatus`
 *   **同帧同解**——它每帧都打 `0x3D ·变化帧 [i]AA→BB` 与 `车况（蓝牙）：档位=… READY=…`，
 *   把「哪一字节变了」和「档位/READY 变了」配对，39 帧里 9 次电源翻转全部只动 `pl[3]`。
 *   安卓的 `pl[3]` = 我们的 **b5**（两版帧起点差 2 字节，`pl[0]` ↔ 我们 b2=`3D`）。
 *
 *   标定结果（用我们自己的帧下标）：
 *     · b5 bit0-1 = **powerGear**：`01` = OFF（已熄火）/ `11` = ON（已上电，值 3）
 *     · b5 bit3-4 = **readyLight**：0 = 未 READY；1/2/3 = READY（实测出现过 1 和 3）
 *     · b15 bit4-5 = **airConditionerStatus**：1 = 开(AC 档) / 2 = 关 / 0 = 未上报
 *     · b15 bit1   = **carStatus**：置位 = 2，否则 0（实测只有 0/2）
 *   验证：本机日志 74 条 20B 原始帧，b5 只取 0x01/0x03/0x09/0x0B/0x13/0x19 六种值，
 *   全部满足 `b5&3 ∈ {1,3}`、`(b5>>3)&3 ∈ {0..3}`，无一越界。
 *
 *   ⚠ 之前判 -1 的原因：b5/b15 被当成"快照元信息、同秒内来回跳"的噪声丢掉了。
 *     实际那跳的就是 OFF↔ON / AC 开/关；真正每帧都变的是 **b17（CRC8）**，b14/b16 才恒定。
 *     旧结论"b3/b4/b14/b16 不随电源翻转"本身没错，错在把 b5/b15 归类成了噪声。
 *
 *   ⚠ 帧里**没有车速**（安卓 `CarConditionStatus` 24 字段也没有），
 *     "运行中拒绝"仍只能吃云端 `speed`。
 *
 * ## 取数顺序
 *   帧（新鲜 ≤20s，`onFrame3d` 写入）→ 云端（车端测量时刻较新才覆盖）→ 粘滞缓存。
 *   回执**不参与**：`0x24E5 code=1` 只代表车机受理（安卓 3.20.39 测试车17 实证：
 *   回执成功十分钟后门还开着），拿它当电源/挡位会直接撒谎。
 *   （`CarStateBle.engineOn()` 的回执优先是"显示层乐观更新"的口径，两者刻意分开。）
 */
export class CarPower {
    /** 云端车端帧的有效期：与 CarStateBle 同口径（20s）。 */
    static readonly FRESH_MS: number = 20000;
    private static lastPg: number = -1;
    private static lastPgAt: number = 0;
    private static lastReady: number = -1;
    private static lastReadyAt: number = 0;
    private static lastAc: number = -1;
    private static lastAcAt: number = 0;
    private static lastVeh: number = -1;
    private static lastVehAt: number = 0;
    private static lastSrc: string = '';
    // ── 帧侧电源位（2026-11-15 标定，见文件头）──────────────────────────
    /** b5 解出的 powerGear（1 = OFF / 3 = ON；-1 = 没有可用帧）。 */
    private static frmPg: number = -1;
    /** b5 解出的 readyLight（0..3；-1 = 没有可用帧）。 */
    private static frmReady: number = -1;
    /** 上面两个值所属帧的到达时刻（0 = 从没收到过合法帧）。 */
    private static frmAt: number = 0;
    /** b15 解出的 airConditionerStatus（1 = 开 / 2 = 关 / 0 = 未上报 / -1 = 无帧）。 */
    private static frmAc: number = -1;
    /** b15 解出的 carStatus（0 / 2 / -1）。 */
    private static frmVeh: number = -1;
    /** 帧侧解码的累计统计（面板/日志自证用）。 */
    private static frmOk: number = 0;
    private static frmBad: number = 0;
    private static cloudStampMs(s: CarStatus): number {
        const dt: number = dataTimeMs(s);
        return dt > 0 ? dt : s.updateAt;
    }
    /**
     * ★★★ 2026-11-15：**喂帧** —— 每一条 0x3D 帧都进这里，解出电源/READY/空调/整车。
     *
     * 只在 CRC 通过时由 `BleDownlink` 调用（调用点就在 `Frame3dProbe.onFrame()` 旁边，
     * 刻意不走 Frame3dProbe 内部，避免 CarPower ↔ Frame3dProbe 循环依赖）。
     *
     * 采信规则（对齐安卓 so 的"三态不猜"）：
     *   · `b5&3` 只接受 1（OFF）/ 3（ON）；0、2 及其它值 = 空壳/未上报 → **不采信、不覆盖**
     *   · `b15` 的空调只接受 1/2；0 = 未上报
     */
    static onFrame3d(d: Uint8Array): void {
        if (d.length < 20) {
            return;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A || d[2] !== 0x3D) {
            return;
        }
        // CRC8/0x07 初值 0，覆盖 b0..b16，校验值在 b17（本机日志 74/74 帧成立）。
        // 不过 CRC 的半成品帧（尤其 b15=0 的"未初始化快照"）电源位同样不可信，直接丢。
        if (CarPower.crc8(d, 17) !== d[17]) {
            CarPower.frmBad++;
            return;
        }
        const g: number = d[5] & 0x03;
        if (g !== 1 && g !== 3) {
            CarPower.frmBad++;
            return;
        }
        const now: number = Date.now();
        CarPower.frmPg = g;
        CarPower.frmReady = (d[5] >> 3) & 0x03;
        CarPower.frmAt = now;
        CarPower.frmOk++;
        const acRaw: number = (d[15] >> 4) & 0x03;
        CarPower.frmAc = (acRaw === 1 || acRaw === 2) ? acRaw : -1;
        CarPower.frmVeh = (d[15] & 0x02) !== 0 ? 2 : 0;
        // 帧是最实时的证据 → 同步刷新粘滞缓存（云端旧帧之后打不回来）
        CarPower.lastPg = g;
        CarPower.lastPgAt = now;
        // ★ 电源结论只看 **powerGear**（b5 bit0-1）：3 = ON / 1 = OFF。
        //   `readyLight`（bit3-4）**不是**"是否启动"，它是车机的 READY 灯码 0..3：
        //   诊断包 39 帧实证——车**停着且已熄火**时同样出现 `b5=0x19`（pg=1、READY=3），
        //   所以 READY≠0 绝不能当"还在启动"。它只做面板显示/远程通道闸门用。
        CarPower.lastReady = (g === 3) ? 1 : 0;
        CarPower.lastReadyAt = now;
        if (CarPower.frmAc === 1) {
            CarPower.lastAc = 1;
            CarPower.lastAcAt = now;
        }
        else if (CarPower.frmAc === 2) {
            CarPower.lastAc = 0;
            CarPower.lastAcAt = now;
        }
        CarPower.lastVeh = CarPower.frmVeh;
        CarPower.lastVehAt = now;
        CarPower.lastSrc = '帧(b5=0x' + CarPower.hex2(d[5]) + ')';
    }
    /** 帧侧 powerGear（1/3），帧超过 FRESH_MS 就作废（-1）。 */
    static frameValue(): number {
        if (CarPower.frmAt <= 0) {
            return -1;
        }
        if (Date.now() - CarPower.frmAt > CarPower.FRESH_MS) {
            return -1;
        }
        return CarPower.frmPg;
    }
    /** 帧侧 readyLight 原值（0..3；-1 = 判不出/帧过期）。 */
    static frameReady(): number {
        if (CarPower.frmAt <= 0 || Date.now() - CarPower.frmAt > CarPower.FRESH_MS) {
            return -1;
        }
        return CarPower.frmReady;
    }
    /** 最近一条合法帧距现在多久（ms；-1 = 从没收到）。 */
    static frameAgeMs(): number {
        if (CarPower.frmAt <= 0) {
            return -1;
        }
        return Date.now() - CarPower.frmAt;
    }
    /** 最近一条合法帧的**到达时刻**（0 = 从没收到）。显示层拿它跟回执时刻比"谁更新"。 */
    static frameAtMs(): number {
        return CarPower.frmAt;
    }
    /**
     * ★★★ 2026-11-15（熄火核实「帧到即判」）：**只看「since 之后到达的帧」**给出电源结论。
     *
     * @param sinceMs 判定门槛（熄火下发时刻）。比它早到的帧一概不算。
     * @returns
     *   · `'off'`  —— powerGear=1（电源 OFF 档 ⇒ 已熄火）
     *   · `'on'`   —— powerGear=3（ON 档 ⇒ 车还上着电/READY）
     *   · `'none'` —— since 之后没有收到任何合法帧（链路没帧 / 车机已下电）
     *
     * ⚠ `readyLight` **不参与**这里的判定。诊断包 39 帧实证：车停着、已熄火时也会出现
     *   `b5=0x19`（pg=1 且 READY=3），当"READY≠0 = 还在启动"用会天天误判读秒。
     *   安卓 `BydLocal.kt:1170-1176` 判熄火同样只认 `powerGear` 三态。
     */
    static frameEvidence(sinceMs: number): string {
        if (CarPower.frmAt <= 0 || CarPower.frmAt < sinceMs) {
            return 'none';
        }
        if (CarPower.frmPg === 1) {
            return 'off';
        }
        if (CarPower.frmPg === 3) {
            return 'on';
        }
        return 'none';
    }
    /** 帧侧一句话（日志用）：`帧侧 b5=0x0B pg=3 READY=1 · 3s 前`。 */
    static frameText(): string {
        const age: number = CarPower.frameAgeMs();
        if (age < 0) {
            return '帧侧 无帧（累计 ok=' + CarPower.frmOk + ' bad=' + CarPower.frmBad + '）';
        }
        return '帧侧 b5 pg=' + CarPower.frmPg + ' READY=' + CarPower.frmReady +
            ' · ' + Math.floor(age / 1000) + 's 前（累计 ok=' + CarPower.frmOk + ' bad=' + CarPower.frmBad + '）';
    }
    private static hex2(v: number): string {
        const s: string = (v & 0xFF).toString(16).toUpperCase();
        return s.length < 2 ? '0' + s : s;
    }
    private static crc8(d: Uint8Array, len: number): number {
        let c: number = 0;
        for (let i = 0; i < len; i++) {
            c = (c ^ d[i]) & 0xFF;
            for (let k = 0; k < 8; k++) {
                c = (c & 0x80) !== 0 ? (((c << 1) ^ 0x07) & 0xFF) : ((c << 1) & 0xFF);
            }
        }
        return c;
    }
    /**
     * ★★★ 2026-11-14 晚（用户：「执行完自动锁车后状态调整为已熄火」）：
     *   **本地乐观落账** —— 自动锁车链里熄火下发成功后调一次。
     *
     * 只动这里的粘滞缓存（面板/判据读的就是它），不去伪造 `CarStatus.dataTime`：
     *   · `lastReadyAt / lastPgAt / lastAcAt` 置为当前时刻 ⇒ 之后到达的云端旧帧
     *     （`dataTime` 早于此刻）不会把它打回「已启动」；
     *   · 真值帧（`dataTime` 晚于此刻）照常覆盖，不需要额外解冻逻辑；
     *   · `lastSrc` 写明来源，`sourceText()` 一眼能看出这是本地推断而非云端实测。
     */
    static noteEngineOffLocal(): void {
        const now: number = Date.now();
        CarPower.lastReady = 0;
        CarPower.lastReadyAt = now;
        CarPower.lastPg = 1;
        CarPower.lastPgAt = now;
        CarPower.lastAc = 0;
        CarPower.lastAcAt = now;
        CarPower.lastSrc = '本地(锁车链已发熄火)';
    }
    /**
     * `readyLight` 语义（与安卓同）：1 = 已启动/READY，0 = 已熄火，-1 = 判不出。
     *
     * ★ 2026-11-15：**帧优先** —— 有 20s 内的 0x3D 帧就直接按 `powerGear` 下结论
     *   （3 = 已启动 / 1 = 已熄火）；没有帧才退回云端 `engineOn` / `powerGear`。
     *   这才是"跟车辆实时状态走"：车况一变车机就推帧，不用等云端轮询。
     */
    static readyLight(): number {
        if (CarPower.frmFresh()) {
            return CarPower.frmPg === 3 ? 1 : (CarPower.frmPg === 1 ? 0 : -1);
        }
        const s: CarStatus = AppState.carStatus;
        const ct: number = CarPower.cloudStampMs(s);
        let v: number = -1;
        if (s.engineOn === YES || s.powerGear === 3) {
            v = 1;
        }
        else if (s.engineOn === NO || s.powerGear === 1) {
            v = 0;
        }
        if (v >= 0 && (CarPower.lastReady < 0 || ct > CarPower.lastReadyAt)) {
            CarPower.lastReady = v;
            CarPower.lastReadyAt = ct;
            CarPower.lastSrc = '云端';
        }
        return CarPower.lastReady;
    }
    /** 帧是否还新鲜（≤ FRESH_MS）。 */
    private static frmFresh(): boolean {
        return CarPower.frmAt > 0 && Date.now() - CarPower.frmAt <= CarPower.FRESH_MS;
    }
    /** 挡位原值（1 = OFF / 3 = READY，其余原样给；-1 = 判不出）。 */
    static powerGear(): number {
        if (CarPower.frmFresh() && CarPower.frmPg >= 0) {
            return CarPower.frmPg;
        }
        const s: CarStatus = AppState.carStatus;
        const ct: number = CarPower.cloudStampMs(s);
        const g: number = s.powerGear;
        if (g >= 0 && (CarPower.lastPg < 0 || ct > CarPower.lastPgAt)) {
            CarPower.lastPg = g;
            CarPower.lastPgAt = ct;
        }
        return CarPower.lastPg;
    }
    /** 空调（`airConditionerStatus` 语义对齐：1 = 开 / 0 = 关 / -1 = 判不出）。 */
    static acOn(): number {
        if (CarPower.frmFresh() && CarPower.frmAc >= 0) {
            return CarPower.frmAc === 1 ? 1 : 0;
        }
        const s: CarStatus = AppState.carStatus;
        const ct: number = CarPower.cloudStampMs(s);
        const v: number = s.acOn;
        if ((v === 0 || v === 1) && (CarPower.lastAc < 0 || ct > CarPower.lastAcAt)) {
            CarPower.lastAc = v;
            CarPower.lastAcAt = ct;
        }
        return CarPower.lastAc;
    }
    /** 整车状态（安卓 `carStatus` 对齐；云端 `vehState` 原值）。 */
    static vehState(): number {
        if (CarPower.frmFresh() && CarPower.frmVeh >= 0) {
            return CarPower.frmVeh;
        }
        const s: CarStatus = AppState.carStatus;
        const ct: number = CarPower.cloudStampMs(s);
        const v: number = s.vehState;
        if (v >= 0 && (CarPower.lastVeh < 0 || ct > CarPower.lastVehAt)) {
            CarPower.lastVeh = v;
            CarPower.lastVehAt = ct;
        }
        return CarPower.lastVeh;
    }
    /** 数据来源一行字（日志/自证用）：`帧 3s 前 (b5=0x19)` / `云端 12s 前` / `缓存` / `无数据`。 */
    static sourceText(): string {
        if (CarPower.frmFresh()) {
            const sec: number = Math.floor((Date.now() - CarPower.frmAt) / 1000);
            return '帧 ' + (sec < 0 ? 0 : sec) + 's 前 (b5=0x' + CarPower.hex2(CarPower.frmPg === 3 ? 0x03 : 0x01) +
                ' 电源 pg=' + CarPower.frmPg + ' READY=' + CarPower.frmReady +
                ' / b15 空调=' + CarPower.frmAc + ' 整车=' + CarPower.frmVeh + ')';
        }
        const s: CarStatus = AppState.carStatus;
        const ct: number = CarPower.cloudStampMs(s);
        if (ct > 0) {
            const sec: number = Math.floor((Date.now() - ct) / 1000);
            const page: number = Frame3dProbe.pageMask().page;
            return '云端 ' + (sec < 0 ? 0 : sec) + 's 前 (pg=' + s.powerGear +
                ' engineOn=' + s.engineOn + ' ac=' + s.acOn + ' veh=' + s.vehState +
                ' / 帧b5=' + (page >= 0 ? '0x' + page.toString(16).toUpperCase() : '—') + ')';
        }
        return CarPower.lastSrc.length > 0 ? '缓存(' + CarPower.lastSrc + ')' : '无数据';
    }
    /** `已启动(pg=3) · 云端 4s 前` —— 台账/日志用。 */
    static text(): string {
        const r: number = CarPower.readyLight();
        const w: string = r === 1 ? '已启动' : (r === 0 ? '已熄火' : '未知');
        return w + '（pg=' + CarPower.powerGear() + '）· ' + CarPower.sourceText();
    }
    /** 复位粘滞缓存（切换车辆/账号时用，与 LockState 同理由调用方决定）。 */
    static reset(): void {
        CarPower.lastPg = -1;
        CarPower.lastReady = -1;
        CarPower.lastAc = -1;
        CarPower.lastVeh = -1;
        CarPower.lastSrc = '';
        CarPower.frmPg = -1;
        CarPower.frmReady = -1;
        CarPower.frmAt = 0;
        CarPower.frmAc = -1;
        CarPower.frmVeh = -1;
    }
    /** 判不出时给调用方的统一值（与 `UNKNOWN` 对齐，避免各处写 -1 与常量混用）。 */
    static unknown(): number {
        return UNKNOWN;
    }
}
