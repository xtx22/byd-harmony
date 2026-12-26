import wifiManager from "@ohos:wifiManager";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * WiFi 连接态读取（本文件现在**只做这一件事**）。
 *
 * ★ 2026-11-15（用户：「彻底拆掉 `BgScanPause` 的停扫分支」+「WiFi 抑制不要恢复
 *   『连 WiFi 就停扫』，仅保留车内抑制功能」）：
 *   原来的「后台停采 / 后台智能停扫」是三条证据（连指定 WiFi / 定时时段 / 充电中）
 *   任一命中就暂停扫描与判定 —— 整条已经在同一天随「删除趋势解锁、常连模式、后台停采」
 *   从界面下线，现在连服务层也一并拆掉：
 *     · 删掉 `enabled()` / `setEnabled()`（`bg_pause_enable` 不再有人读）
 *     · 删掉 `schedOn/schedFrom/schedTo/setSched/normHm/minutesOf/inSchedule()`（定时段）
 *     · 删掉 `chargeOn/setChargeOn/charging()`（充电停扫，`batteryInfo` 依赖也随之移除）
 *     · 删掉 `shouldPause()` / `statusText()` / `PROBE_MS` / `lastPaused|lastReason|lastProbeAt`
 *       —— 「停扫」这个概念在本工程里不再存在
 *     · 删掉 `onHomeWifi()`（含 -78dB 信号闸）与 `homeWifiHit()/wifiSuppressMissWhy()`
 *     · 删掉 SSID 名单那一套（`ssidList/setSsidList/toggleSsid/ssidArray/currentMatchesSaved/
 *       baseSsid/isSameHotspot`）—— 11-15 起 WiFi 判据只看"连没连"，名单、双频合并、勾选全无用
 *
 *   保留下来的是「车内抑制 · WiFi 证据」唯一依赖的那部分：读系统连接态 + 30s 缓存
 *   + 异步刷新 + 无线电总闸（关 WiFi 立刻清缓存）。上层调用点：
 *     · `InCarSuppress.wifiHit()` → `wifiConnected()`
 *     · `BleDaemon.loopOnce()` → `refreshLinked()`
 *     · `BleView` 的开关与注释 → `wifiOn()/setWifiOn()/currentSsid()/wifiConnected()`
 *
 * ⚠ 名字保留为 `BgScanPause` 只是为了不改十几个 import 点；语义已变成「WiFi 状态源」。
 *
 * ## 为什么还要 30s 缓存 + 异步刷新（历史坑，别删）
 *   真机实测 `getLinkedInfoSync()` 在**明明连着**的情况下也会间歇抛异常或返回空 SSID
 *   （约每几秒一次），而 WiFi 判据是 250ms 一拍 —— 一读空就翻成"未命中"，
 *   翻的那一拍会**放行**自动解锁/上锁。所以：
 *     · `getLinkedInfoSync()` 只做兜底，主路径靠异步 `getLinkedInfo()` 写缓存（3s 节流）；
 *     · 连续两次（≈6s）读空才认定"真的断开"，单次读空不动缓存；
 *     · 用户手动关掉 WLAN 时 `isWifiActive()` 立刻为 0 ⇒ 立即清缓存（不等 30s、
 *       也不等异步刷新），否则界面会出现"已关 WiFi 还显示已连接"的不同步。
 */
export class BgScanPause {
    /** 最近一次**成功读到**的 SSID / RSSI（30s 内有效）。 */
    private static ssidCache: string = '';
    private static rssiCache: number = 0;
    private static ssidCacheAt: number = 0;
    /** 异步接口连续读空的次数（=2 认定真的断开）。 */
    private static ssidEmptyRun: number = 0;
    /** 「沿用缓存」这条日志只打一次，避免每拍刷屏。 */
    private static ssidFallbackLogged: boolean = false;
    /** 上次异步刷新时刻（节流用）。 */
    private static refreshAt: number = 0;
    private static readonly WIFI_CACHE_MS: number = 30000;
    private static readonly REFRESH_MS: number = 3000;
    /** WiFi 抑制开关（偏 `incar_suppress_wifi`；旧键 `bg_pause_wifi_on` 只留在迁移里）。 */
    static wifiOn(): boolean {
        return Preferences.inCarSuppressWifiEnabled();
    }
    static setWifiOn(on: boolean): Promise<void> {
        return Preferences.setInCarSuppressWifi(on);
    }
    /**
     * WiFi 证据：手机此刻有没有连着 WiFi（不看是哪一张网、不看信号强度）。
     *
     * 代价（已向用户说明）：连着公司 / 商场 / 手机热点也算命中，那段时间同样
     * 不自动解锁、不自动上锁。
     */
    static wifiConnected(): boolean {
        return BgScanPause.currentSsid().length > 0;
    }
    /**
     * ★ 3.06.11（用户：「wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）：
     * WiFi 抑制的**命中**判据 —— 连着网 且（名单为空 或 当前 SSID 就在名单里）。
     *
     * 名单为空 = 未绑定 ⇒ 落到旧口径「任一张网都抑制」（升级后行为不变，也不至于因为
     * 没选就整条失效）；名单非空 ⇒ 只有绑定的那几张网命中，连公司/商场/热点都不再抑制。
     */
    static wifiHit(): boolean {
        const ssid: string = BgScanPause.currentSsid();
        if (ssid.length === 0) {
            return false;
        }
        const bound: string[] = Preferences.inCarWifiSsids();
        if (bound.length === 0) {
            return true;
        }
        return bound.indexOf(ssid) >= 0;
    }
    /** 当前已连接 WiFi 的信号强度（dBm；读不到 → 沿用 30s 内缓存；再没有 = 0 表示未知）。 */
    static currentRssi(): number {
        if (BgScanPause.dropCacheIfRadioOff()) {
            return 0;
        }
        const age: number = BgScanPause.ssidCacheAt > 0 ? (Date.now() - BgScanPause.ssidCacheAt) : -1;
        if (age >= 0 && age <= BgScanPause.WIFI_CACHE_MS) {
            return BgScanPause.rssiCache;
        }
        try {
            const info: wifiManager.WifiLinkedInfo = wifiManager.getLinkedInfoSync();
            if (BgScanPause.cleanSsid(info.ssid).length > 0) {
                return info.rssi;
            }
        }
        catch (e) {
            // 读失败 → 走缓存（下面没有再可用的值，返回 0 = 未知）
        }
        return 0;
    }
    /** 去掉系统给 SSID 加的双引号与首尾空白。 */
    static cleanSsid(v: string): string {
        const s: string = (v || '').trim();
        if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
            return s.substring(1, s.length - 1).trim();
        }
        return s;
    }
    /**
     * 无线电总闸：`isWifiActive()` 是同步的开关态，不受链路抖动影响。
     * @returns 1 = 开 / 0 = 关 / -1 = 读不到（读不到**不动判据**，避免接口异常被当成断开、
     *          反过来放行自动解锁/上锁）
     */
    private static wifiRadio(): number {
        try {
            return wifiManager.isWifiActive() ? 1 : 0;
        }
        catch (e) {
            return -1;
        }
    }
    /** 无线电已关 ⇒ 清缓存并返回 true（「未连接」应当立刻生效）。 */
    private static dropCacheIfRadioOff(): boolean {
        if (BgScanPause.wifiRadio() !== 0) {
            return false;
        }
        if (BgScanPause.ssidCache.length > 0 || BgScanPause.ssidCacheAt > 0) {
            Logger.add('[WiFi] 检测到 WiFi 开关已关闭 → 立即清空链接缓存（不再显示「已连接」）');
        }
        BgScanPause.ssidCache = '';
        BgScanPause.rssiCache = 0;
        BgScanPause.ssidCacheAt = 0;
        BgScanPause.ssidEmptyRun = 0;
        BgScanPause.ssidFallbackLogged = false;
        return true;
    }
    /**
     * 用**异步**接口刷新缓存（3s 节流），由守护主循环（`BleDaemon.loopOnce()`）调。
     * 异步接口比同步那条稳定得多，而且本来就返回 Promise，正好放进不阻塞的主循环。
     */
    static refreshLinked(): void {
        const now: number = Date.now();
        if (BgScanPause.dropCacheIfRadioOff()) {
            BgScanPause.refreshAt = now;
            return;
        }
        if (now - BgScanPause.refreshAt < BgScanPause.REFRESH_MS) {
            return;
        }
        BgScanPause.refreshAt = now;
        try {
            wifiManager.getLinkedInfo().then((info: wifiManager.WifiLinkedInfo): void => {
                const s: string = BgScanPause.cleanSsid(info.ssid);
                if (s.length > 0) {
                    BgScanPause.ssidEmptyRun = 0;
                    BgScanPause.ssidCache = s;
                    BgScanPause.rssiCache = info.rssi;
                    BgScanPause.ssidCacheAt = Date.now();
                    BgScanPause.ssidFallbackLogged = false;
                }
                else {
                    // 一次读空可能又是抖动：连续两次（≈6s）读空才认定"真的断开"。
                    BgScanPause.ssidEmptyRun++;
                    if (BgScanPause.ssidEmptyRun === 2) {
                        Logger.add('[WiFi] 异步接口连续读空 SSID（认定真的断开；ip 层是否连着自行核对）');
                    }
                    if (BgScanPause.ssidEmptyRun >= 2) {
                        BgScanPause.ssidCache = '';
                        BgScanPause.rssiCache = 0;
                        BgScanPause.ssidCacheAt = 0;
                    }
                }
            }).catch((err: Object): void => {
                // 读失败：不动缓存（下次刷新再试）。
                Logger.add('[WiFi] getLinkedInfo 失败：' + JSON.stringify(err));
            });
        }
        catch (e) {
            // 无权限等 → 不动缓存
            Logger.add('[WiFi] getLinkedInfo 调用异常：' + JSON.stringify(e));
        }
    }
    /** 当前已连接 WiFi 的 SSID（'' = 真没连 / 缓存也过期了）。 */
    static currentSsid(): string {
        if (BgScanPause.dropCacheIfRadioOff()) {
            return '';
        }
        const age: number = BgScanPause.ssidCacheAt > 0 ? (Date.now() - BgScanPause.ssidCacheAt) : -1;
        if (BgScanPause.ssidCache.length > 0 && age >= 0 && age <= BgScanPause.WIFI_CACHE_MS) {
            return BgScanPause.ssidCache;
        }
        try {
            const info: wifiManager.WifiLinkedInfo = wifiManager.getLinkedInfoSync();
            const s: string = BgScanPause.cleanSsid(info.ssid);
            if (s.length > 0) {
                BgScanPause.ssidCache = s;
                BgScanPause.rssiCache = info.rssi;
                BgScanPause.ssidCacheAt = Date.now();
                BgScanPause.ssidFallbackLogged = false;
                return s;
            }
        }
        catch (e) {
            // 读失败 → 走缓存
        }
        if (BgScanPause.ssidCache.length > 0 && age > 0 && age <= BgScanPause.WIFI_CACHE_MS) {
            if (!BgScanPause.ssidFallbackLogged) {
                BgScanPause.ssidFallbackLogged = true;
                Logger.add('[WiFi] 读当前 SSID 失败，沿用 ' + Math.round(age / 1000) + 's 前缓存的 ' +
                    BgScanPause.ssidCache + '（' + BgScanPause.WIFI_CACHE_MS / 1000 + 's 内有效，避免判据抖动放行）');
            }
            return BgScanPause.ssidCache;
        }
        return '';
    }
}
