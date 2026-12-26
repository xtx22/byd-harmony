import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { BgScanPause } from "@normalized:N&&&entry/src/main/ets/service/BgScanPause&";
import { MediaBtProbe } from "@normalized:N&&&entry/src/main/ets/service/MediaBtProbe&";
import { WirelessCharge } from "@normalized:N&&&entry/src/main/ets/service/WirelessCharge&";
/**
 * 车内抑制 —— 三条「人就在车边/车里」的证据，合成一个判断。
 *
 * ★ 2026-11-15（用户：「按照这样的排序方式：第一行：车内抑制（显示抑制状态）；
 *   1、充电抑制后加开关，开关下方小字注释充电状态；2、媒体抑制后加开关，下一行加选择
 *   媒体蓝牙名称；3、家庭 WiFi 停扫移动至车内抑制列表内，抑制作用同上面两个一致。
 *   开关打开时一键抑制自动解锁/上锁」）：
 *
 * 模型的两次变化：
 *   · 上一版是**按方向**开关（抑制解锁 / 抑制上锁）—— 一个开关管一个方向；
 *   · 这一版是**按证据**开关（充电抑制 / 媒体抑制 / WiFi 抑制）—— 一个开关管
 *     **两个方向**：命中时既不自动解锁、也不自动上锁（离开链整条不执行）。
 *
 * 为什么按证据分：用户是"哪种情况让我不想让它动"的思维（在车里充电 / 手机还挂着车机
 *  音响 / 人在家连着家庭 WiFi），而不是"哪个方向别动"。三条证据彼此独立，
 *   各自有自己的开关最直观；方向由代码统一处理，界面上不再出现"解锁/上锁"两个词。
 *
 * ⚠ 行为差异（已向用户说明）：媒体证据在旧版是「只跳过上锁，熄火/关窗照常」，
 *   本版按「一键抑制自动解锁/上锁」统一成**整条离开链都不执行**，
 *   代价是"手机落在车里、人已下车"那一刻不会自动熄火/关窗。
 */
export class InCarSuppress {
    // ── 三个开关（读偏好，不做缓存：主循环 250ms 一拍，改完下一拍生效）──
    static chargeOn(): boolean { return Preferences.inCarSuppressChargeEnabled(); }
    static mediaOn(): boolean { return Preferences.inCarSuppressMediaEnabled(); }
    static wifiOn(): boolean { return Preferences.inCarSuppressWifiEnabled(); }
    // ── 三条证据（各自只看物理事实，开关在调用处叠加）──
    /** ① 车内充电（无线 / USB）稳定 ≥3s 且车机 GATT 链路已建立。 */
    static chargeHit(): boolean { return WirelessCharge.evidence(); }
    /** ② 媒体蓝牙（A2DP/HFP）还连着已绑定的车机。 */
    static mediaHit(): boolean {
        return MediaBtProbe.carMac().length > 0 && MediaBtProbe.mediaLinkedCached();
    }
    /** ③ 手机连着的 WiFi 在绑定名单里（★ 3.06.11：名单空 = 任一张网；见 `BgScanPause.wifiHit()`）。 */
    static wifiHit(): boolean { return BgScanPause.wifiHit(); }
    /** 此刻是否"抑制中"（任一开关开着且那条证据成立）。 */
    static active(): boolean {
        if (InCarSuppress.chargeOn() && InCarSuppress.chargeHit()) {
            return true;
        }
        if (InCarSuppress.mediaOn() && InCarSuppress.mediaHit()) {
            return true;
        }
        if (InCarSuppress.wifiOn() && InCarSuppress.wifiHit()) {
            return true;
        }
        return false;
    }
    /** 命中的证据名（用于日志/台账的短标签）。 */
    static hitLabels(): string[] {
        const out: string[] = [];
        if (InCarSuppress.chargeOn() && InCarSuppress.chargeHit()) {
            out.push('充电');
        }
        if (InCarSuppress.mediaOn() && InCarSuppress.mediaHit()) {
            out.push('媒体');
        }
        if (InCarSuppress.wifiOn() && InCarSuppress.wifiHit()) {
            out.push('WiFi');
        }
        return out;
    }
    /** 一句话原因（进操作台账 / 日志）。 */
    static why(): string {
        const parts: string[] = [];
        if (InCarSuppress.chargeOn() && InCarSuppress.chargeHit()) {
            parts.push('充电证据（' + WirelessCharge.inCarWhy() + '）');
        }
        if (InCarSuppress.mediaOn() && InCarSuppress.mediaHit()) {
            // 用 boundLabel() 而不是 mask()：mask() 是 MediaBtProbe 私有的脱敏函数
            parts.push('媒体证据（媒体蓝牙已连接 ' + MediaBtProbe.boundLabel() + '）');
        }
        if (InCarSuppress.wifiOn() && InCarSuppress.wifiHit()) {
            const ssid: string = BgScanPause.currentSsid();
            parts.push('WiFi 证据（已连 ' + (ssid.length > 0 ? ssid : '家庭 WiFi') + '）');
        }
        return '车内抑制：' + parts.join(' + ');
    }
    /**
     * 主行读数（贴在「车内抑制」标题右侧）。
     *
     * ★ 2026-11-15（用户：「将车内抑制三个选项打开哪几项显示哪几项的成功即可，
     *   例如只打开 WiFi 抑制，当手机连接 WiFi 时显示车内WiFi抑制，当打开媒体抑制且与
     *   WiFi 抑制同时生效，就显示媒体抑制·WiFi抑制」）：
     *   · 只报**开着的开关里命中了的**那几条 —— 开关没开的、没成立的不出现在这一行；
     *   · 单条 ⇒ 前缀「车内」：`车内WiFi抑制` / `车内媒体抑制` / `车内充电抑制`；
     *   · 多条 ⇒ 无前缀、`·` 连接：`媒体抑制·WiFi抑制` / `充电抑制·媒体抑制·WiFi抑制`；
     *   · 开着但一条都没成立 ⇒ `未命中（…）`；三个开关都关 ⇒ `未启用`。
     */
    static statusText(): string {
        const on: string[] = [];
        if (InCarSuppress.chargeOn()) {
            on.push('充电');
        }
        if (InCarSuppress.mediaOn()) {
            on.push('媒体');
        }
        if (InCarSuppress.wifiOn()) {
            on.push('WiFi');
        }
        if (on.length === 0) {
            return '未启用';
        }
        const hit: string[] = InCarSuppress.hitLabels();
        if (hit.length === 0) {
            return '未命中（' + InCarSuppress.missWhy(on) + '）';
        }
        const labels: string[] = [];
        for (let i = 0; i < hit.length; i++) {
            // 'WiFi' 不能写成 'WiFi' + '抑制' 之外的形式（大小写要与界面一致）
            labels.push(hit[i] + '抑制');
        }
        if (labels.length === 1) {
            return '车内' + labels[0];
        }
        return labels.join('·');
    }
    /**
     * 未命中时"差哪一步"。
     *
     * ★ 2026-11-15（用户：「开着但一条都没成立时开哪条显示哪条，比如开着充电抑制和媒体抑制，
     *   但未命中时显示：未充电·媒体未连」）：
     *   只列**开着的**那几条，开关没开的不出现 —— 与命中态「只报开着的、命中的」同一套口径。
     *   例：充电+媒体开着但都不成立 ⇒ `未命中（未充电·媒体未连）`；
     *   只开 WiFi ⇒ `未命中（WiFi未连）`；三条全开 ⇒ 三段全列。
     *   因为是在"一条都没命中"的前提下调用，列出来的必然都是没成立的那几条，所以不再打 ✓。
     */
    private static missWhy(on: string[]): string {
        const miss: string[] = [];
        for (let i = 0; i < on.length; i++) {
            if (on[i] === '充电') {
                miss.push('未充电');
            }
            else if (on[i] === '媒体') {
                miss.push(MediaBtProbe.carMac().length === 0 ? '媒体未绑定' : '媒体未连');
            }
            else {
                // ★ 3.06.11：判据 = 连着的 SSID 在绑定名单里（名单空 = 任一张网）。所以两种未命中：
                //   没连网 / 连着网但不在名单（后者必须说清，否则用户会以为"我明明连着 WiFi 却不抑制"）。
                if (!BgScanPause.wifiConnected()) {
                    miss.push('WiFi未连');
                }
                else {
                    miss.push('WiFi不在绑定名单');
                }
            }
        }
        return miss.join('·');
    }
    /**
     * 状态变化时打一条日志（只在翻转时打，避免 250ms 一拍刷屏）。
     * 与 `WirelessCharge.syncState()` 分开：那条只管充电证据自己的采样日志。
     */
    private static lastKey: string = '';
    static syncState(): void {
        const key: string = (InCarSuppress.chargeOn() ? 'c' : '') +
            (InCarSuppress.mediaOn() ? 'm' : '') + (InCarSuppress.wifiOn() ? 'w' : '') + '|' +
            (InCarSuppress.chargeHit() ? 'C' : '') + (InCarSuppress.mediaHit() ? 'M' : '') +
            (InCarSuppress.wifiHit() ? 'W' : '');
        if (key === InCarSuppress.lastKey) {
            return;
        }
        InCarSuppress.lastKey = key;
        if (InCarSuppress.active()) {
            Logger.add('车内抑制 ▶ 生效中：' + InCarSuppress.why() +
                ' → 不自动解锁、离开也不执行自动动作（手动指令不受影响）');
        }
        else {
            // ★ 2026-11-15：跟一行 WiFi 明细（只在翻转时打一条，不刷屏）。
            //   WiFi 判据已简化为「连没连」，这里只报连接态与信号，不再有名单。
            Logger.add('车内抑制 ⏸ 未生效：' + InCarSuppress.statusText() +
                '｜WiFi on=' + (InCarSuppress.wifiOn() ? 1 : 0) +
                ' cur=[' + BgScanPause.currentSsid() + '] rssi=' + BgScanPause.currentRssi() +
                ' 已连接=' + (InCarSuppress.wifiHit() ? 1 : 0));
        }
    }
}
