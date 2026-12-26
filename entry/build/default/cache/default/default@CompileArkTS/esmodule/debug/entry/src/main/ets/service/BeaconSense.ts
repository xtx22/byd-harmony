import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import type { BeaconItem } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import type { IBeaconAdv } from '../ble/AdvParser';
/** 一台已扫到的设备的最近一次读数（安卓 `InCarProbe.Dev` 的等价物）。 */
interface BeaconDev {
    rssi: number;
    at: number;
    name: string;
    /** 累计帧数（安卓扫描列表「N s 前 · N 次」的后半段）。 */
    hits?: number;
    /**
     * ★ 3.06.69：**连续窗口帧数** —— 相邻两帧间隔 ≤ `FRESH_MS` 就累加，断开则重置为 1。
     *   `HIT_MIN_FRAMES=2` 用它判"这条通路是真的在持续广播，不是一帧毛刺"。
     */
    winN?: number;
    /** 首次出现时刻（算「N s 前」用最近一次，这里只留档）。 */
    firstAt?: number;
    /** ★ 3.06.26（对齐安卓 3.24.62）：这台是标准 iBeacon 时，它的身份（UUID / Major / Minor / Tx）。 */
    ib?: IBeaconAdv;
    /** ★ 3.06.79：广播指纹（换 MAC 也不变的身份，见 `AdvParser.beaconFingerprint`）。空串 = 该帧无载荷。 */
    fp?: string;
}
/** 扫描列表一行（安卓 `ipPaintList` 的 `list[]`：mac / name / rssi / age / hits / sel）。 */
export interface ScanRow {
    mac: string;
    name: string;
    rssi: number;
    /** 距最近一帧多少秒。 */
    ageSec: number;
    /** 累计帧数。 */
    hits: number;
    /** 已在信标配置里（安卓写「· 已选」）。 */
    sel: boolean;
    /**
     * ★ 3.06.26（对齐安卓 3.24.62）：iBeacon 身份。
     *   空串 / 0 表示"不是标准 iBeacon"—— 此时界面退回名称或厂商 ID。
     */
    ibUuid: string;
    ibMajor: number;
    ibMinor: number;
    /** 标称 1m 处 RSSI（0 = 该帧没带）。 */
    ibTx: number;
    /**
     * ★ 3.06.79：广播指纹（iBeacon → `IB:uuid/major/minor`；普通 BLE → AD 结构摘要）。
     *   绑定信标时一并落盘，「换 MAC 也认得」靠的就是它。空串 = 该帧没载荷。
     */
    fp: string;
    /** 已配置但在指纹上被这台命中（MAC 已变、靠指纹认出）——界面提示"地址已跟随"。 */
    fpMatch: boolean;
}
/**
 * ★ 2026-11-16（用户：「磁力跟信标从安卓源码中移植」）：
 *   多信标车内外裁决。逐项对齐安卓 `InCarProbe`（3.23.77 / 3.23.81 / 3.23.82 最终口径）。
 *
 * ───────────────────────────── 判据（短、硬、只有三条）─────────────────────────────
 *   ① 一条信标 = `{mac, name, rssi, role, mode}`：
 *        role = "in"（装车内）/ "out"（装车外）；
 *        mode = "sup"（判在车内 ⇒ 抑制自动解锁/锁车）/ "boost"（**增强**：不设门槛、不参判）。
 *   ② **读数新鲜度 3s**（`BEACON_FRESH_MS`）：超过 3s 没刷新就当"这台此刻读不到"，
 *      绝不拿旧读数投票 —— 人走了 30 秒，旧 RSSI 还挂在那儿会一直判"在车内"。
 *   ③ **命中** = `本次读数 ≥ 该信标门槛`（`rssi` 是负数，-60 ≥ -75 成立 ⇒ 越近越容易命中）。
 *      命中表按 RSSI 从强到弱排（日志/界面都照这个顺序）。
 *
 * ───────────────────────────── 裁决（`verdict()`）─────────────────────────────
 *       · 任一 **车外** 信标命中  ⇒ "out"
 *       · 否则任一 **车内** 信标命中 ⇒ "in"
 *       · 都没命中 ⇒ ""（判不出）
 *   车外优先是有理由的：**能确认在车外时，别因为另一颗车内信标偶尔漏进来就误判成"在车里"**，
 *   反过来（人在车里、车外信标偶尔漏进来）代价小得多——最多是"这次不抑制"。
 *
 * ───────────────────────────── 增强（boost）档的边界 ─────────────────────────────
 *   安卓 3.23.81 用户原话：「信标增强不设置门槛，不做车内外判定，只用来添加采样数据做波形优化」。
 *   ⇒ boost 信标 **不进命中表、不投票**；它唯一的出口是 `outRssi()`（最新鲜且最强的一台读数，
 *     0 = 没有读数），被波形采样拿去画第二条曲线。
 *   ⇒ 3.23.82：`outRssi` **不受 `beaconOn` 管**（判据总开关关掉时，采样还得有数）；
 *      且取最大值不能用 `best = 0` 起手（RSSI 全是负数，`-60 > 0` 永不成立 ⇒ 恒返回 0，
 *      这是安卓上一版把整条通路堵死的真实 bug）。
 *
 * ───────────────────────────── 车内外拦截（`CABIN_GUARD`）─────────────────────────────
 *   安卓 `CabinPresence.isInterceptOn()`：判"在车内"才**抑制**自动解锁/锁车。
 *   本端直接复用现有的 `InCarSuppress` 判定链（见 `BleDaemon` 的两处 `InCarSuppress.active()`）：
 *   信标判"in" 且本开关打开 ⇒ 追加一条抑制证据（`cabinHit()`）。
 *
 * ───────────────────────────── 扫描怎么接（与安卓的差异，必须写明）─────────────────────────────
 *   安卓给信标配了**独立常驻后台扫描**（全量扫 + 软件过滤只喂配置 MAC），原因写在
 *   `InCarProbe` 3.23.28 的注释里：「常驻扫描认车之后走 uuidOnlyFilters，只收比亚迪服务 UUID
 *   的广播，普通信标根本进不了它的回调」。
 *   本端 `BleScanner` 同样是"绑定车机后按 deviceId 过滤"，所以这条限制**一字不差地存在**。
 *   本版的做法：**要求 `BleScanner` 用全量扫描 + 软件过滤**（信标需要时置 `unfiltered` 语义，
 *   在回调里把命中配置 MAC 的帧喂进本类），不另起第二路扫描 ——
 *   鸿蒙 `startBLEScan` 是全局单例扫描，两路同时开会互相覆盖（后一次 start 覆盖前一次），
 *   那是比"不收非本车广播"更糟的故障。
 *   ⚠ 代价：信标开着时，扫描退回全量 ⇒ 附近所有 BLE 广播都会进回调（软件过滤只挡"进判据表"，
 *     挡不住回调本身），功耗略高于"只收本车"。这与安卓 3.23.79 的取舍一致（它也取消了硬件过滤）。
 */
export class BeaconSense {
    /** 读数新鲜度（安卓 `BEACON_FRESH_MS=3000`）。 */
    private static readonly FRESH_MS: number = 3000;
    /**
     * ★ 3.06.69（用户：「已绑定信标，但连接状态下会闪判不出 · 命中 0/1」）：
     *   **命中迟滞**。进入命中仍用配置门槛（`BeaconItem.rssi`），退出放宽 `HYST_DB` 分贝。
     *
     *   现场日志：门槛 -60，同一位置连续读数是 `-52 / -59 / -52 / -52 / -64 / -64 / -60`，
     *   正好跨在门槛线上 —— `hits()` 原来是硬比较 `r >= b.rssi`，读数抖 5dB 就 1↔0 翻转，
     *   界面于是「命中 1/1 · 判在车内」和「命中 0/1 · 判不出」来回闪。
     *   迟滞把"进"和"出"拆成两个门线（-60 进、-68 出），抖动只在带内，不再翻转。
     */
    private static readonly HYST_DB: number = 8;
    /**
     * ★ 3.06.69：已命中后的**保持期**。命中过一台，之后再 6s 内没有新帧也仍按命中算 ——
     *   连接态射频时隙被 GATT 占用、人体遮挡，丢三四帧很常见；原来 3s 新鲜期一到就归零，
     *   等于让单帧丢失直接打断裁决。超过 6s 仍未回帧才真的退出。
     */
    private static readonly HOLD_MS: number = 6000;
    /**
     * ★ 3.06.69：**进入命中**至少要 3s 窗口内 2 帧（`winN`，见 `ingest`）。
     *   只收到一帧就判"在车内"太容易被毛刺骗到（单帧 RSSI 偶发偏强），两帧才算站得住。
     */
    private static readonly HIT_MIN_FRAMES: number = 2;
    /** 车钥匙信号宽限期（安卓 `CAR_SIGNAL_KEEP_MS=60000`）。 */
    private static readonly CAR_KEEP_MS: number = 60000;
    /** 判据表容量上限（安卓 `MAX_LIST=40`）。 */
    private static readonly MAX_LIST: number = 40;
    private static devs: Record<string, BeaconDev> = {};
    /**
     * ★ 3.06.69：每台信标"最近一次算作命中"的时刻（`hits()` 内部维护，不与 `devs` 混）。
     *   有没有这个时间戳，决定这台走"进入线"（门槛）还是"退出线"（门槛 - `HYST_DB`），
     *   也决定它能不能用 `HOLD_MS` 的保持期扛过短暂无帧。
     */
    private static lastHitAt: Record<string, number> = {};
    /** 最近一次收到"车机侧"帧的时刻（车钥匙信号是否新鲜的唯一依据）。 */
    private static carAliveAt: number = 0;
    private static lastState: string = '未启用';
    // ── ★ 2026-11-16（B1/B2）帧计数与看门狗 ──
    /** 扫描看门狗：90s 零回调就重建一路扫描；连续 >3 次停扫等车钥匙刷新（安卓 L688-704）。 */
    private static readonly WD_ZERO_MS: number = 90000;
    private static readonly WD_MAX: number = 3;
    /** 心跳周期（安卓 60s）。 */
    private static readonly HB_MS: number = 60000;
    /** 手动测试读数窗（安卓 `MANUAL_DEAD_MS=30000`：这么久一帧都没有 ⇒ 判定手动扫描已失效）。 */
    private static readonly MANUAL_DEAD_MS: number = 30000;
    /**
     * ★ 2026-11-17（用户：「点击开始扫描后显示 30s 扫描倒计时，时间到自动停」）：
     *   手动扫描的**固定窗口**。UI 显示的是剩余秒数（`testLeft()`），到 0 自动停并交回常驻扫描。
     */
    private static readonly TEST_WIN_MS: number = 30000;
    /**
     * 每台实时读数的"新鲜"口径。
     * ★ 2026-11-17（用户：「信标设置与安卓对齐」）：6000 → **3000**。
     *   安卓 `beaconsJson(withLive)` 里的 `nowRssi` 走的就是 `rssiOf()`，
     *   而 `rssiOf()` 用的是判据同一个新鲜期 `BEACON_FRESH_MS = 3000`（`InCarProbe.kt:1005-1008`）。
     *   之前按注释里写的"6 秒"取值，等于界面比判据晚 3 秒才承认信号已经没了 ——
     *   人走开时界面还在显示"贴着信标"的旧读数，正是安卓 3.23.78 用户报的那个病。
     */
    private static readonly LIVE_MS: number = 3000;
    /**
     * ★ 2026-11-17（对齐安卓 `LIST_TTL_MS=60000`）：扫描列表里"多久没更新就消失"。
     *   之前用 `LIVE_MS * 2 = 6s`，结果手动扫描列表在稀疏广播下一闪就没（车钥匙那种 30s 一帧的设备
     *   根本留不住），用户点不到。安卓这边是 60s：只在"确实很久没见"时才摘掉。
     */
    private static readonly LIST_TTL_MS: number = 60000;
    /** 任意回调帧（不论是否配置 MAC）。 */
    private static anyFrames: number = 0;
    /** ★ 3.06.38（对齐安卓 `scanFrames`）：本次手动扫描以来的累计帧数（不被心跳清零）。 */
    private static framesSinceStart: number = 0;
    /** 命中配置 MAC 的帧数。 */
    private static bcnFrames: number = 0;
    private static lastAnyAt: number = 0;
    /** 看门狗重建次数 / 最近一次重建时刻 / 是否已停扫等车钥匙刷新。 */
    private static wdRebuilds: number = 0;
    private static wdLastAt: number = 0;
    private static wdStopped: boolean = false;
    /** 心跳节流。 */
    private static hbAt: number = 0;
    /** 手动扫描是否在跑（安卓 `scanning`）+ 起始时刻（算「已扫 N 秒」）。 */
    private static testOn: boolean = false;
    private static testAt: number = 0;
    private static testLogAt: number = 0;
    /** 手动扫描专用的 1s 节拍（守护的 30s 节拍打不出"每 3s 一行"，也做不出 30s 零帧接管）。 */
    private static tickTimer: number = 0;
    /**
     * 重建扫描的出口：由 `BleDaemon` 注入（实际调 `BleScanner` 的重启）。
     * 返回 true = 已发起重建；未注入时看门狗只计数不重建（日志仍会说明）。
     */
    static rebuildScan: () => boolean = (): boolean => false;
    /** 归一：去掉冒号/短横、转大写（`A1:B2` 与 `a1b2` 必须当成同一台）。 */
    static norm(mac: string): string {
        return mac.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    }
    /** 车机侧有帧（`BleScanner.onHit` 每次命中调一次）——信标扫描的"人在车边"依据。 */
    static carAlive(): void {
        BeaconSense.carAliveAt = Date.now();
        // ★ 2026-11-16（B1）：看门狗停扫后「等车钥匙刷新」——车机帧重新出现就是刷新，
        //   清零重建计数、恢复扫描（安卓 L688-704 同一语义）。
        if (BeaconSense.wdStopped) {
            BeaconSense.wdStopped = false;
            BeaconSense.wdRebuilds = 0;
            Logger.add('[信标] 车钥匙信号已刷新 → 看门狗计数清零，恢复扫描');
        }
        BeaconSense.refreshScanNeed();
    }
    /**
     * ★ 2026-11-17（用户：「BLE 蓝牙连接、扫描形式与安卓源码对齐」）：
     *   **连接本身也是"车就在附近"的证据**，与安卓 `BleDirectSession.lastAliveAt` 完全同义。
     *
     *   安卓那边的新鲜度来源是 `readRemoteRssi` 的**成功回调**（走 HCI，不需要认证、也不占扫描配额），
     *   所以「车连着」的时候它一直是新鲜的。本端原来只有"扫到车机帧"这一条来源 ——
     *   而车机被连着时广播根本进不了扫描回调（01:12:41 连上后 26 秒零命中，见核查文档），
     *   于是连接态反而断供：60s 后 `needScan()` 变假 → 停止扫描 → 永久自锁。
     *   这里补上"连接/帧交互"这条来源，由 `BleDaemon` 注入（见 `linkFresh`）。
     */
    static carAliveByLink(): void {
        const wasStale: boolean = !BeaconSense.carSignalFresh();
        BeaconSense.carAliveAt = Date.now();
        if (BeaconSense.wdStopped) {
            BeaconSense.wdStopped = false;
            BeaconSense.wdRebuilds = 0;
            Logger.add('[信标] 蓝牙已连接 → 视为车在附近，看门狗计数清零，恢复扫描');
        }
        else if (wasStale) {
            Logger.add('[信标] 蓝牙已连接 → 视为车在附近（此前车机帧已过期）');
        }
        BeaconSense.refreshScanNeed();
    }
    /**
     * 链路是否活着（由 `BleDaemon` 注入 `() => gatt.isConnected()`）。
     * 用注入而不是 import `GattProbe`，避免 `GattProbe → BeaconSense` 的循环依赖。
     */
    static linkFresh: () => boolean = (): boolean => false;
    /** 车机帧新鲜（60s 内扫到车机帧）——安卓 `carSignalFresh` 的"广播"一半。 */
    static frameFresh(): boolean {
        return BeaconSense.carAliveAt > 0
            && (Date.now() - BeaconSense.carAliveAt) < BeaconSense.CAR_KEEP_MS;
    }
    /** 车钥匙信号新鲜？（对齐安卓：广播帧 **或** 连接态 RSSI 任一新鲜即可） */
    static carSignalFresh(): boolean {
        if (BeaconSense.frameFresh()) {
            return true;
        }
        try {
            return BeaconSense.linkFresh();
        }
        catch (e) {
            return false;
        }
    }
    /**
     * 这一帧要不要喂进判据表（`BleScanner` 的回调用它做软件过滤）。
     * ★ 3.06.79：除 MAC 外也认**广播指纹** —— 信标换 MAC 后仍算"已配置"。
     */
    static isConfigured(mac: string, fp?: string): boolean {
        const key: string = BeaconSense.norm(mac);
        if (key.length === 0) {
            return false;
        }
        const f: string = (fp && fp.length > 0) ? fp : '';
        const list: BeaconItem[] = Preferences.beacons();
        for (let i = 0; i < list.length; i++) {
            if (BeaconSense.norm(list[i].mac) === key) {
                return true;
            }
            const itemFp: string = (list[i].fp && list[i].fp!.length > 0) ? list[i].fp! : '';
            if (f.length > 0 && itemFp.length > 0 && itemFp === f) {
                return true;
            }
        }
        return false;
    }
    /**
     * ★★★ 3.06.79（用户：「信标 Mac 地址不固定，怎么才能固定识别这个信标…唯有重新绑定」）：
     *   **靠指纹认人 + 地址自动跟随**。每次回调先过这里，三种情况：
     *     ① MAC 命中配置 → 老配置没指纹的，顺手把指纹补上（下次换 MAC 就能认）。
     *     ② 指纹命中、但 MAC 变了 → 把配置里的 mac 改成当前地址（落盘，同步写），日志留痕。
     *     ③ 老配置（本版之前绑定，没有指纹）+ 名称唯一相同 → 视为同一颗，补指纹并跟随地址。
     *        名称相同但配了多台同名的，不猜（避免把 A 的地址写到 B 上）。
     *
     * @returns true = 这一帧属于已配置的信标（不论 MAC 是否变化）
     */
    private static adopt(mac: string, name: string, fp: string): boolean {
        const key: string = BeaconSense.norm(mac);
        const list: BeaconItem[] = Preferences.beacons();
        if (list.length === 0) {
            return false;
        }
        // 同名台数（只有唯一才允许按名称认）
        let sameName: number = 0;
        for (let i = 0; i < list.length; i++) {
            if (name.length > 0 && list[i].name === name) {
                sameName += 1;
            }
        }
        let changed: boolean = false;
        let hit: boolean = false;
        for (let i = 0; i < list.length; i++) {
            const b: BeaconItem = list[i];
            const bKey: string = BeaconSense.norm(b.mac);
            const bFp: string = (b.fp && b.fp.length > 0) ? b.fp : '';
            if (bKey === key) {
                hit = true;
                if (bFp.length === 0 && fp.length > 0) {
                    b.fp = fp;
                    changed = true;
                    Logger.add('[信标] ' + (b.name.length > 0 ? b.name : b.mac) +
                        ' 补记广播指纹 ' + fp + '（此后换 MAC 也能认）');
                }
                continue;
            }
            if (fp.length > 0 && bFp.length > 0 && bFp === fp) {
                // 同一颗信标，地址变了
                Logger.add('[信标] ' + (b.name.length > 0 ? b.name : b.mac) +
                    ' 地址变化 ' + b.mac + ' → ' + key + '（按指纹 ' + fp + ' 认出，已自动跟随，无需重绑）');
                b.mac = key;
                hit = true;
                changed = true;
                continue;
            }
            if (fp.length > 0 && bFp.length === 0 && sameName === 1 && name.length > 0 && b.name === name) {
                // 老配置（无指纹）按唯一名称认一次，之后就走指纹
                Logger.add('[信标] ' + name + ' 老配置无指纹，按名称认到当前地址 ' + key +
                    '，已补指纹 ' + fp + '（仅此一次，之后只认指纹）');
                b.mac = key;
                b.fp = fp;
                hit = true;
                changed = true;
            }
        }
        if (changed) {
            Preferences.setBeacons(list);
        }
        return hit;
    }
    /**
     * ★ 3.06.79：这一帧的指纹是不是"已配置的某一台"认出来的身份——
     *   只用于界面标「指纹认出」（说明它不靠 MAC 也能被认回），不参与判据。
     *   （地址跟随在 `adopt()` 里已经做完，这里不看 MAC 是否相同，否则标不出来。）
     */
    static sameFpConfigured(mac: string, fp?: string): boolean {
        const f: string = (fp && fp.length > 0) ? fp : '';
        if (f.length === 0) {
            return false;
        }
        const list: BeaconItem[] = Preferences.beacons();
        for (let i = 0; i < list.length; i++) {
            const bFp: string = (list[i].fp && list[i].fp!.length > 0) ? list[i].fp! : '';
            if (bFp === f) {
                return true;
            }
        }
        return false;
    }
    /** 喂一帧（对齐安卓 `ingest`）：只更新最近读数，不产生任何动作。 */
    static ingest(mac: string, rssi: number, name: string, ib?: IBeaconAdv | null, fp?: string): void {
        const key: string = BeaconSense.norm(mac);
        if (key.length === 0) {
            return;
        }
        const now: number = Date.now();
        const prev: BeaconDev | undefined = BeaconSense.devs[key];
        // ★ 3.06.26（对齐安卓 3.24.62）：iBeacon 身份只在帧里带出来时更新；
        //   标准 iBeacon 帧每次都会带全 UUID/Major/Minor，缺失帧（厂商数据被截断）保留上一份。
        const ibNow: IBeaconAdv | null | undefined = (ib !== undefined && ib !== null)
            ? ib : (prev ? prev.ib : undefined);
        // ★ 3.06.69：窗口帧数 —— 与上一帧间隔在新鲜期内才算"连续"，断档就重新从 1 计
        const winGap: boolean = prev !== undefined && (now - prev.at) <= BeaconSense.FRESH_MS;
        BeaconSense.devs[key] = {
            rssi: Math.round(rssi),
            at: now,
            name: (name && name.length > 0) ? name : (prev ? prev.name : ''),
            // ★ 2026-11-16（信标页对齐安卓扫描列表「N s 前 · N 次」）：累计帧数与首帧时刻
            hits: (prev && prev.hits ? prev.hits : 0) + 1,
            winN: winGap ? ((prev && prev.winN ? prev.winN : 0) + 1) : 1,
            firstAt: (prev && prev.firstAt ? prev.firstAt : now),
            ib: ibNow === undefined ? undefined : ibNow,
            // ★ 3.06.79：指纹随帧更新（载荷被拆包时也不会把已有指纹冲掉）
            fp: (fp && fp.length > 0) ? fp : (prev && prev.fp ? prev.fp : ''),
        };
        // 表太大就清过期项，避免长期开着无限增长（安卓 `devs.size > 200` 时按 `LIST_TTL_MS * 3` 清）
        const keys: string[] = Object.keys(BeaconSense.devs);
        if (keys.length > 200) {
            for (let i = 0; i < keys.length; i++) {
                const row: BeaconDev = BeaconSense.devs[keys[i]];
                if (now - row.at > BeaconSense.LIST_TTL_MS * 3) {
                    delete BeaconSense.devs[keys[i]];
                }
            }
        }
    }
    private static rssiOf(mac: string): number {
        const row: BeaconDev | undefined = BeaconSense.devs[BeaconSense.norm(mac)];
        if (!row) {
            return 0;
        }
        if (Date.now() - row.at > BeaconSense.FRESH_MS) {
            return 0;
        }
        return row.rssi;
    }
    /**
     * 命中表（跳过 boost；按 RSSI 从强到弱）。
     *
     * ★ 3.06.69：判定从"一条硬门线"改成"进入线 + 退出线 + 保持期"三段：
     *   · 没命中过的台 —— 进入：`r >= 门槛` **且** 3s 内至少 2 帧（`HIT_MIN_FRAMES`）；
     *   · 命中过的台 —— 保持：`r >= 门槛 - HYST_DB` 且最近一次命中在 `HOLD_MS` 内（无帧也能扛 6s）；
     *   · 两条都不满足 —— 退出，清掉命中时间戳，下次回来要重新过"进入线 + 两帧"。
     *   这样门槛设到 -60（实际读数 -52~-64 抖动）也不会 1↔0 闪。
     */
    static hits(): BeaconItem[] {
        if (!Preferences.beaconOn()) {
            return [];
        }
        const now: number = Date.now();
        const list: BeaconItem[] = Preferences.beacons();
        const out: BeaconItem[] = [];
        for (let i = 0; i < list.length; i++) {
            const b: BeaconItem = list[i];
            if (b.mode === 'boost') {
                continue;
            }
            const key: string = BeaconSense.norm(b.mac);
            const row: BeaconDev | undefined = BeaconSense.devs[key];
            if (row === undefined) {
                continue;
            }
            const lastAt: number | undefined = BeaconSense.lastHitAt[key];
            const who: string = b.name.length > 0 ? b.name : b.mac;
            // 上一拍算过命中、且还在保持期内 → 这台走"退出线"
            const held: boolean = lastAt !== undefined && (now - lastAt) <= BeaconSense.HOLD_MS;
            const freshMs: number = held ? BeaconSense.HOLD_MS : BeaconSense.FRESH_MS;
            if ((now - row.at) > freshMs) {
                if (lastAt !== undefined) {
                    Logger.add('[信标] 命中 ◀ ' + who + '：' + Math.round((now - row.at) / 1000) +
                        's 无帧，超保持 ' + (freshMs / 1000) + 's → 退出命中');
                }
                delete BeaconSense.lastHitAt[key];
                continue;
            }
            const line: number = held ? (b.rssi - BeaconSense.HYST_DB) : b.rssi;
            if (row.rssi < line) {
                if (lastAt !== undefined) {
                    Logger.add('[信标] 命中 ◀ ' + who + '：' + row.rssi + ' < 退出线 ' + line +
                        (held ? '（门槛 ' + b.rssi + ' − ' + BeaconSense.HYST_DB + '）' : '（未达门槛）') + ' → 退出命中');
                }
                delete BeaconSense.lastHitAt[key];
                continue;
            }
            // 首次进入要求两帧（单帧毛刺不算）；已命中过的台只按迟滞门线续
            if (!held && (row.winN ? row.winN : 0) < BeaconSense.HIT_MIN_FRAMES) {
                continue;
            }
            // ★ 3.06.69：只在"刚进入"那一拍留痕，命中保持期间每帧都打会把日志刷爆
            if (!held) {
                Logger.add('[信标] 命中 ▶ ' + who + '：' + row.rssi + ' ≥ ' + b.rssi +
                    '（3s 内 ' + (row.winN ? row.winN : 0) + ' 帧）');
            }
            BeaconSense.lastHitAt[key] = now;
            out.push(b);
        }
        // 按读数强弱排序（读数是负的，越大越强）
        out.sort((a: BeaconItem, c: BeaconItem): number => {
            return BeaconSense.hitRssi(c.mac) - BeaconSense.hitRssi(a.mac);
        });
        return out;
    }
    /** 该台最后一次真实读数（0 = 从未收到过）。命中保持期内也返回这个值，界面不会突然变成 0。 */
    static hitRssi(mac: string): number {
        const row: BeaconDev | undefined = BeaconSense.devs[BeaconSense.norm(mac)];
        return row === undefined ? 0 : row.rssi;
    }
    /** 这台是否处在"命中保持期"（最近一帧已超 3s，但仍按命中算）。 */
    static holdNow(mac: string): boolean {
        const row: BeaconDev | undefined = BeaconSense.devs[BeaconSense.norm(mac)];
        if (row === undefined) {
            return false;
        }
        return (Date.now() - row.at) > BeaconSense.FRESH_MS;
    }
    /** 综合裁决："in" / "out" / ""（判不出）。 */
    static verdict(): string {
        const hs: BeaconItem[] = BeaconSense.hits();
        if (hs.length === 0) {
            return '';
        }
        for (let i = 0; i < hs.length; i++) {
            if (hs[i].role === 'out') {
                return 'out';
            }
        }
        for (let i = 0; i < hs.length; i++) {
            if (hs[i].role === 'in') {
                return 'in';
            }
        }
        return '';
    }
    /** 信标判在车内？（拦截开关打开时才算数，对齐 `CabinPresence.isInterceptOn()` 组合） */
    static inCar(): boolean {
        return Preferences.cabinGuard() && BeaconSense.verdict() === 'in';
    }
    /** 分流的"为什么"（磁力碰磁铁时写日志用，对齐安卓 `countChange` 的 why 串）。 */
    static guardWhy(): string {
        if (!Preferences.cabinGuard()) {
            return '车内外拦截已关';
        }
        if (Preferences.beacons().length === 0) {
            return '没配信标';
        }
        const v: string = BeaconSense.verdict();
        if (v === 'out') {
            return '信标判在车外';
        }
        if (v === '') {
            return '信标无结论';
        }
        return '信标判在车内';
    }
    /** 增强信标的实时读数（最强且最新鲜的一台；0 = 没有读数）。 */
    static outRssi(): number {
        const list: BeaconItem[] = Preferences.beacons();
        let best: number | null = null;
        for (let i = 0; i < list.length; i++) {
            if (list[i].mode !== 'boost') {
                continue;
            }
            const r: number = BeaconSense.rssiOf(list[i].mac);
            if (r === 0) {
                continue;
            }
            if (best === null || r > best) {
                best = r;
            }
        }
        return best === null ? 0 : best;
    }
    /** 增强信标台数（界面说明用）。 */
    static boostCount(): number {
        const list: BeaconItem[] = Preferences.beacons();
        let n: number = 0;
        for (let i = 0; i < list.length; i++) {
            if (list[i].mode === 'boost') {
                n += 1;
            }
        }
        return n;
    }
    /**
     * 现在需不需要「全量扫描 + 软件过滤」。
     * 对齐安卓 `syncBeaconScan` 的 need：`(beaconOn || 有 boost) && 配了信标 && 车钥匙信号新鲜`。
     * ⚠ 车钥匙信号这一点用 `BleScanner.onHit` 刷新的 `carAliveAt` 近似（安卓用
     *   `BleDirectSession.lastAliveAt`，是 readRemoteRssi 的成功回调）—— 本端没有常连，
     *   用"扫到车机帧"已经足够表达"车就在附近"。
     */
    static needScan(): boolean {
        // ★ 2026-11-16（B3）：手动测试窗**最优先** —— 没配信标、判据关着也照样退全量扫，
        //   否则"测试读数"在空表时只能读到 0 条，测不出"扫描被压制"这件事（安卓手动扫描同一口径）。
        if (BeaconSense.testOn) {
            return true;
        }
        const list: BeaconItem[] = Preferences.beacons();
        if (list.length === 0) {
            return false;
        }
        const sampling: boolean = Preferences.beaconOn() || BeaconSense.boostCount() > 0;
        if (!sampling) {
            return false;
        }
        // ★（B1）：看门狗判死（连续重建 >3 次）就停扫，等车钥匙刷新再恢复
        // ★ 2026-11-17：**链路活着时不接受判死** —— 连接态下（车机不广播）本来就一帧都扫不到，
        //   看门狗会把这当成"扫描死了"，于是停扫自锁。安卓靠 readRemoteRssi 刷新新鲜度，没有这个坑。
        if (BeaconSense.wdStopped && !BeaconSense.carSignalFresh()) {
            return false;
        }
        return BeaconSense.carSignalFresh();
    }
    /**
     * ★ 2026-11-17（用户：「启用信标判据，显示未扫到」）：
     *   `needScan()` 只是一句 yes/no，UI 拿不到"到底卡在哪一条"，旧文案只能把
     *   「蓝牙未开 / 未绑定车机 / 无扫描权限」三种原因糊成一句 —— 而真机最常见的
     *   其实是**第四种：车机帧 60s 内没出现，按安卓 `syncBeaconScan` 的 need 就不扫**。
     *   这里把判定顺序摊开，返回 'test' | 'nobeacon' | 'off' | 'wd' | 'waitcar' | 'on'。
     */
    /**
     * 扫描器"真的注册着"吗（安卓 `bcnScanOn = bgScanning`）：由 `BleDaemon` 注入 `scanner.isRegistered()`。
     * 未注入时按 true 处理（不做误报）。
     */
    static scanAlive: () => boolean = (): boolean => true;
    static scanAliveNow(): boolean {
        try {
            return BeaconSense.scanAlive();
        }
        catch (e) {
            return true;
        }
    }
    static needScanReason(): string {
        if (BeaconSense.testOn) {
            return 'test';
        }
        if (Preferences.beacons().length === 0) {
            return 'nobeacon';
        }
        if (!(Preferences.beaconOn() || BeaconSense.boostCount() > 0)) {
            return 'off';
        }
        if (BeaconSense.wdStopped && !BeaconSense.carSignalFresh()) {
            return 'wd';
        }
        if (!BeaconSense.carSignalFresh()) {
            return 'waitcar';
        }
        return 'on';
    }
    /**
     * 供 UI 显示（开关变化后调一次即可，实际扫描条件由 `BleScanner` 每轮读取）。
     *
     * ★ 2026-11-17（用户：「信标设置、信标保存与安卓对齐」）：
     *   **需要与否发生翻转时，必须立刻把这路扫描重建一次** —— 这一步是安卓
     *   `saveBcns()/setBeaconOn()` 里那句 `syncBeaconScan()` 的全部作用。
     *
     *   为什么非重建不可：鸿蒙 `startBLEScan` 是"起一次就定死"的，过滤器（绑定态 MAC 精确过滤
     *   ↔ 信标需要的全量扫）只在 start 那一刻生效。之前只改了 `lastState` 文案、没碰扫描，
     *   于是「刚配好第一台信标」之后，那一路扫描还挂在 MAC 精确过滤上 ——
     *   信标的广播根本进不来，界面上永远「未扫到」，要等 90s 看门狗盲重建一次才偶然生效。
     *
     *   只在**翻转**时动作：门槛输入框每敲一键都会写盘 + 调本函数，如果无条件重建，
     *   打字期间扫描会被反复 stop/start（安卓那边 `syncBeaconScan` 同样只在启停时动手）。
     */
    static refreshScanNeed(): void {
        const need: boolean = BeaconSense.needScan();
        const prev: boolean = BeaconSense.scanNeedPrev;
        BeaconSense.scanNeedPrev = need;
        BeaconSense.lastState = need
            ? ('扫描中（' + Preferences.beacons().length + ' 台配置）')
            : (Preferences.beacons().length === 0
                ? '未配置信标'
                : (Preferences.beaconOn() || BeaconSense.boostCount() > 0
                    ? '等车机信号（断联满 ' + (BeaconSense.CAR_KEEP_MS / 1000) + 's 即停扫）'
                    : '判据与增强都关着'));
        // ⚠ `wdStopped` 时不重建：那种"需要→不需要"是看门狗的**主动停扫**，
        //   这里再去重建等于把它刚停掉的扫描又拉起来（会把"连续零回调就停"这套彻底废掉）。
        if (need !== prev && !BeaconSense.wdStopped) {
            // 与安卓同款的一行日志：启动/停止都要留痕，否则"扫描到底跑没跑"只能靠猜。
            if (need) {
                Logger.add('[信标] 判据扫描 ▶ 需要收数（' + BeaconSense.needScanReason() + '）· 全量扫 + 软件过滤 ' +
                    Preferences.beacons().length + ' 台 → 重建扫描');
            }
            else {
                Logger.add('[信标] 判据扫描 ▶ 不需要收数（' + BeaconSense.needScanReason() + '）→ 重建扫描（回绑定过滤）');
            }
            // ⚠ 必须**出栈再建**：本函数是 `BleScanner` 的 `BLEDeviceFind` 回调链里被调到的
            //   （`carAlive()` 每帧一次），而重建扫描第一步就是 `stopBLEScan` + `ble.off(...)` ——
            //   在回调里当场注销自己的回调属于重入操作，实测会丢回调或抛异常。
            // 再排一次就够了：同一拍里 need 抖动（false→true→false）不该排队两次重建。
            if (!BeaconSense.rebuildPending) {
                BeaconSense.rebuildPending = true;
                setTimeout((): void => {
                    BeaconSense.rebuildPending = false;
                    try {
                        BeaconSense.rebuildScan();
                    }
                    catch (e) {
                        Logger.add('[信标] 重建扫描失败：' + (e as Error).message);
                    }
                }, 0);
            }
        }
    }
    /** 上一次"是否需要那一路全量扫描"的判定（只在翻转时重建，见 `refreshScanNeed`）。 */
    private static scanNeedPrev: boolean = false;
    /** 已排队一次重建（同一拍内 need 抖动时不重复排队）。 */
    private static rebuildPending: boolean = false;
    /** UI 一行：扫描状态 + 裁决 + 增强读数。 */
    static statusText(): string {
        const n: number = Preferences.beacons().length;
        if (n === 0) {
            return '未配置信标';
        }
        const v: string = BeaconSense.verdict();
        const verdict: string = v === 'in' ? '判在车内' : (v === 'out' ? '判在车外' : '判不出');
        const out: number = BeaconSense.outRssi();
        return BeaconSense.lastState + ' · ' + verdict +
            ' · 命中 ' + BeaconSense.hits().length + '/' + n +
            (out === 0 ? '' : (' · 增强 ' + out + ' dBm（' + BeaconSense.outCount() + ' 台）'));
    }
    /** 命中详情（UI 列表第二行用）。★ B4：**每台**都带 6s 实时读数，未命中的显示 `--`。 */
    static hitDetail(): string {
        const hs: BeaconItem[] = BeaconSense.hits();
        const all: BeaconItem[] = Preferences.beacons();
        let s: string = '';
        for (let i = 0; i < hs.length; i++) {
            const r: number = BeaconSense.hitRssi(hs[i].mac);
            const tag: string = hs[i].role === 'out' ? '车外' : '车内';
            // ★ 3.06.69：读数已超 3s 但仍在 6s 保持期内，界面标一下，免得看数字以为它还在广播
            const hold: string = BeaconSense.holdNow(hs[i].mac) ? '·保持' : '';
            s += (s.length === 0 ? '' : ' · ') + (hs[i].name.length > 0 ? hs[i].name : hs[i].mac) +
                '（' + tag + ' ' + r + hold + '≥' + hs[i].rssi + '）';
        }
        // 未命中的台：只报"6s 内无帧"，方便分清"太远/没扫到"与"没配"
        for (let i = 0; i < all.length; i++) {
            const mb: BeaconItem = all[i];
            if (mb.mode === 'boost') {
                continue;
            }
            let hitRow: boolean = false;
            for (let k = 0; k < hs.length; k++) {
                if (BeaconSense.norm(hs[k].mac) === BeaconSense.norm(mb.mac)) {
                    hitRow = true;
                }
            }
            if (!hitRow) {
                const live: number = BeaconSense.liveOf(mb.mac);
                s += (s.length === 0 ? '' : ' · ') +
                    (mb.name.length > 0 ? mb.name : mb.mac) +
                    (live === 0 ? ' --（3s 无帧）' : (' ' + live + '（未达门槛 ' + mb.rssi + '）'));
            }
        }
        return s;
    }
    /** 每台实时读数（★ 3s 新鲜，0 = 最近 3s 没扫到；对齐安卓 `beaconsJson(withLive)` 的 `nowRssi` = `rssiOf`）。 */
    static liveOf(mac: string): number {
        const row: BeaconDev | undefined = BeaconSense.devs[BeaconSense.norm(mac)];
        if (!row) {
            return 0;
        }
        if (Date.now() - row.at > BeaconSense.LIVE_MS) {
            return 0;
        }
        return row.rssi;
    }
    /** 增强读数台数（★ B7：安卓 `bcnOutCount()`）。 */
    static outCount(): number {
        const list: BeaconItem[] = Preferences.beacons();
        let n: number = 0;
        for (let i = 0; i < list.length; i++) {
            if (list[i].mode === 'boost' && BeaconSense.liveOf(list[i].mac) !== 0) {
                n += 1;
            }
        }
        return n;
    }
    /**
     * ★ 2026-11-16（B1/B2）扫描帧计数入口：**每一条**回调帧都过这里（不论是否配置 MAC）。
     *   没有它，"扫描没跑"和"跑了但没设备"在日志里长得一模一样
     *   —— 安卓就因为这件事返工过（`InCarProbe` L670-704 的心跳 + 看门狗）。
     */
    static noteFrame(configured: boolean): void {
        BeaconSense.anyFrames += 1;
        BeaconSense.framesSinceStart += 1;
        if (configured) {
            BeaconSense.bcnFrames += 1;
        }
        BeaconSense.lastAnyAt = Date.now();
    }
    /** 一帧进表 + 计数（`BleScanner` 回调只用这一行）。 */
    static frame(mac: string, rssi: number, name: string, ib?: IBeaconAdv | null, fp?: string): boolean {
        // ★ 3.06.79：先按指纹认人（命中就顺带把配置里的 MAC 跟随到当前地址），
        //   再用更新后的配置判"是不是已配置信标"。顺序不能倒 —— 否则换 MAC 的那一帧
        //   会先被判成"陌生设备"丢在门外，永远等不到补记。
        const fpText: string = (fp && fp.length > 0) ? fp : '';
        const adopted: boolean = BeaconSense.adopt(mac, name, fpText);
        const hit: boolean = adopted || BeaconSense.isConfigured(mac, fpText);
        BeaconSense.noteFrame(hit);
        // ★★★ 2026-11-17（用户：「信标界面还是会出现已绑定的蓝牙」）：
        //   安卓的**判据扫描**（`bgScanCb`）只把「已配置的信标」写进 `devs`，别的设备
        //   （耳机、手环、**本车自己**）在回调第一行就 return（`InCarProbe.kt:628-634`）。
        //   只有**手动「开始扫描」**（`scanCb`，L528-530）才全量入表，供"点一台加入"挑选。
        //   本端原来不分通道，认车那条常驻扫描收到的每一帧（含本车 C6:7C:…）都被 ingest，
        //   于是信标页列表里会出现已绑定的车机 —— 正是用户这次指出的现象。
        if (BeaconSense.testOn || hit) {
            BeaconSense.ingest(mac, rssi, name, ib, fpText);
        }
        return hit;
    }
    /** ★（B1）90s 零回调看门狗：重建扫描，连续 >3 次就停扫等车钥匙刷新（安卓 L688-704）。 */
    private static watchdog(now: number): void {
        const ref: number = BeaconSense.lastAnyAt > 0 ? BeaconSense.lastAnyAt : BeaconSense.carAliveAt;
        if (ref === 0 || (now - ref) < BeaconSense.WD_ZERO_MS) {
            return;
        }
        // 记一次"已处理"，避免后面每秒重复触发
        BeaconSense.lastAnyAt = now;
        BeaconSense.wdRebuilds += 1;
        if (BeaconSense.wdRebuilds > BeaconSense.WD_MAX) {
            BeaconSense.wdStopped = true;
            Logger.add('[信标] 看门狗：连续重建 ' + BeaconSense.WD_MAX +
                ' 次仍零回调 → 停扫，等车钥匙刷新后再恢复（安卓同一策略）');
            BeaconSense.refreshScanNeed();
            return;
        }
        const ok: boolean = BeaconSense.rebuildScan();
        BeaconSense.wdLastAt = now;
        Logger.add('[信标] 看门狗：' + (BeaconSense.WD_ZERO_MS / 1000) + 's 零回调 → 第 ' +
            BeaconSense.wdRebuilds + ' 次重建扫描' + (ok ? '（已发起）' : '（重建出口未接，仅计数）'));
    }
    /**
     * 由守护 1s 节拍调用：看门狗 + 60s 心跳 + 手动测试读数窗。
     * 三条都只写日志 / 计数，不产生任何控制动作。
     */
    static tick(): void {
        const now: number = Date.now();
        // ① 手动扫描（安卓 `scanning` + `MANUAL_DEAD_MS`）：
        //   ★★★ 2026-11-17（用户：「信标界面点击开始扫描后显示30s扫描倒计时，时间到自动停」）：
        //     扫**固定 30 秒**，到点自动停（UI 上是倒计时：`testLeft()`）。
        //     原来这里是不限时（对齐安卓 3.24.00 的正计时 + 用户点停），现在按用户口径改回窗口式：
        //     30s 足够把这一带的广播扫全，也不会让"手动测试"变成忘记关就一直跑的常驻全量扫。
        //     下面那条 30s 零帧接管保留：系统把扫描掐掉时靠它交回常驻扫描。
        if (BeaconSense.testOn) {
            if (now - BeaconSense.testAt >= BeaconSense.TEST_WIN_MS) {
                Logger.add('[信标] 手动扫描 ' + (BeaconSense.TEST_WIN_MS / 1000) +
                    's 到点 → 自动停止，交回常驻扫描（任意帧 ' + BeaconSense.anyFrames +
                    ' 条 / 命中 ' + BeaconSense.bcnFrames + ' 条 / 列表 ' + BeaconSense.scanRows().length + ' 台）');
                BeaconSense.stopTest();
                return;
            }
            const last: number = BeaconSense.lastAnyAt > BeaconSense.testAt
                ? BeaconSense.lastAnyAt : BeaconSense.testAt;
            if (now - last >= BeaconSense.MANUAL_DEAD_MS) {
                Logger.add('[信标] 手动扫描 ' + (BeaconSense.MANUAL_DEAD_MS / 1000) +
                    's 零帧，判定已失效 → 交回常驻扫描（安卓 `MANUAL_DEAD_MS` 同一口径）');
                BeaconSense.stopTest();
                return;
            }
            if (now - BeaconSense.testLogAt >= 3000) {
                BeaconSense.testLogAt = now;
                Logger.add('[信标] 测试读数 · 已扫 ' + BeaconSense.testSec() + 's · 任意帧 ' +
                    BeaconSense.anyFrames + ' 条 / 命中 ' + BeaconSense.bcnFrames +
                    ' 条 / 列表 ' + BeaconSense.scanRows().length + ' 台' + BeaconSense.devLine());
            }
        }
        if (!BeaconSense.needScan()) {
            return;
        }
        // ② 60s 心跳（B2）
        if (BeaconSense.hbAt === 0 || (now - BeaconSense.hbAt) >= BeaconSense.HB_MS) {
            const anyN: number = BeaconSense.anyFrames;
            BeaconSense.hbAt = now;
            Logger.add('[信标] 心跳：任意帧 ' + anyN + ' 条 / 命中 ' + BeaconSense.bcnFrames +
                ' 条 / 增强读数 ' + (BeaconSense.outRssi() === 0 ? '--' : (BeaconSense.outRssi() + ' dBm')) +
                (anyN === 0
                    ? ' —— ⚠ 一条广播都没收到：扫描被系统压制 / 没有「附近设备」权限 / 蓝牙已关'
                    : ''));
            BeaconSense.anyFrames = 0;
            BeaconSense.bcnFrames = 0;
        }
        // ③ 看门狗（B1）
        BeaconSense.watchdog(now);
    }
    /**
     * 手动扫描（安卓 `startScan()`，3.23.80 口径）：
     *   · **不限时**：一直扫到用户点「停止扫描」，或 30s 零帧被接管（见 `tick`）；
     *   · LOW_LATENCY + 全量（只扫不连，不占 GATT 槽）；
     *   · 与常驻那一路互斥：鸿蒙单通道下"开始手动"就是把这路扫描换成全量（等价安卓 `stopBgScan("手动扫描让位")`）。
     */
    static forceTest(): void {
        BeaconSense.testOn = true;
        BeaconSense.testAt = Date.now();
        BeaconSense.testLogAt = 0;
        BeaconSense.anyFrames = 0;
        BeaconSense.bcnFrames = 0;
        // ★ 3.06.38（对齐安卓 3.24.62 `scanFrames`）：界面要显示"这次扫了多久收了多少帧"，
        //   所以手动扫描开始时把累计计数清零（心跳那 60s 清零只清日志用的窗口数）。
        BeaconSense.framesSinceStart = 0;
        BeaconSense.lastAnyAt = Date.now();
        Logger.add('[信标] 测试读数 ▶ 开始扫描（只扫不连，不占 GATT 槽；全量收，30s 零帧自动交回）');
        if (BeaconSense.tickTimer === 0) {
            BeaconSense.tickTimer = setInterval((): void => {
                BeaconSense.tick();
            }, 1000) as unknown as number;
        }
        BeaconSense.refreshScanNeed();
        // 已在跑的那一路不会因为 needScan 变了就换过滤器 —— 必须重建一次
        // （安卓手动扫描也是 stop + start 重挂）。有没有配信标都重建：就是"看看这一带有什么在广播"。
        BeaconSense.rebuildScan();
    }
    static testActive(): boolean {
        return BeaconSense.testOn;
    }
    /** 手动扫描已持续多少秒（安卓 `scanSec`：正计时；日志与诊断仍用这个）。 */
    static testSec(): number {
        if (!BeaconSense.testOn || BeaconSense.testAt <= 0) {
            return 0;
        }
        return Math.floor((Date.now() - BeaconSense.testAt) / 1000);
    }
    /**
     * ★ 2026-11-17（用户：「显示 30s 扫描倒计时」）：界面用的**剩余秒数**。
     *   30s 窗口的倒计时，0 = 已到点（下一拍 `tick()` 就会自动停）。
     */
    static testLeft(): number {
        const left: number = BeaconSense.TEST_WIN_MS / 1000 - BeaconSense.testSec();
        return left > 0 ? left : 0;
    }
    /** 每台读数的日志串（不含前缀，B2/B3 用）。 */
    private static devLine(): string {
        const list: BeaconItem[] = Preferences.beacons();
        let s: string = '';
        for (let i = 0; i < list.length; i++) {
            const b: BeaconItem = list[i];
            const r: number = BeaconSense.liveOf(b.mac);
            s += ' · ' + (b.name.length > 0 ? b.name : b.mac) +
                (r === 0 ? ' --（3s 无帧）' : (' ' + r + ' dBm'));
        }
        return s;
    }
    /** 清空判据表（界面「清空全部」）。 */
    static clearDevs(): void {
        BeaconSense.devs = {};
        // ★ 3.06.69：命中时间戳一起清，否则清表后还会凭旧时间戳维持 6s「命中」
        BeaconSense.lastHitAt = {};
        Logger.add('[信标] 已清空实时读数表');
    }
    /**
     * ★ 2026-11-17（对齐安卓 `ipPaintList` 的数据源）：扫描列表。
     *   安卓口径：`devs` 里 **60s 内**出现过、按 RSSI 从强到弱、最多 **40** 行
     *   （`LIST_TTL_MS / MAX_LIST`，`InCarProbe.kt:2081-2085`），行内带
     *   `name / rssi / age(秒) / hits / sel`。
     */
    static scanRows(): ScanRow[] {
        const now: number = Date.now();
        const keys: string[] = Object.keys(BeaconSense.devs);
        const rows: ScanRow[] = [];
        for (let i = 0; i < keys.length; i++) {
            const d: BeaconDev = BeaconSense.devs[keys[i]];
            const age: number = now - d.at;
            if (age > BeaconSense.LIST_TTL_MS) {
                continue;
            }
            const ib: IBeaconAdv | undefined = d.ib;
            rows.push({
                mac: keys[i],
                name: d.name,
                rssi: d.rssi,
                ageSec: Math.round(age / 1000),
                hits: d.hits ? d.hits : 0,
                sel: BeaconSense.isConfigured(keys[i], d.fp),
                ibUuid: ib ? ib.uuid : '',
                ibMajor: ib ? ib.major : 0,
                ibMinor: ib ? ib.minor : 0,
                ibTx: ib ? ib.tx : 0,
                fp: d.fp ? d.fp : '',
                fpMatch: BeaconSense.sameFpConfigured(keys[i], d.fp),
            });
        }
        rows.sort((a: ScanRow, b: ScanRow): number => b.rssi - a.rssi);
        return rows.length > BeaconSense.MAX_LIST ? rows.slice(0, BeaconSense.MAX_LIST) : rows;
    }
    /**
     * ★ 3.06.26（对齐安卓 3.24.62 扫描统计里那条「其中 N 台 iBeacon」）：
     *   当前扫描列表里有多少台是标准 iBeacon（无名称也能靠 UUID/Major/Minor 认出来）。
     */
    static ibCount(): number {
        const rows: ScanRow[] = BeaconSense.scanRows();
        let n: number = 0;
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].ibUuid.length > 0) {
                n += 1;
            }
        }
        return n;
    }
    /**
     * ★ 3.06.38（对齐安卓 3.24.62 `ipScanHint`）：扫描统计行 ——
     *   「已收 N 帧 · 见到 M 台设备 · 其中 K 台 iBeacon」，没帧时返回空串（界面留白）。
     *   安卓把原生三个计数摆出来的理由：旧版「扫描没跑起来」和「跑起来了但设备没在发」
     *   在界面上一模一样，用户只能干瞪眼（用户 2026-11-20「这种信标为什么识别不到」）。
     */
    static scanHintText(): string {
        const fr: number = BeaconSense.framesSinceStart;
        const dn: number = BeaconSense.scanRows().length;
        const ib: number = BeaconSense.ibCount();
        if (fr <= 0) {
            return '';
        }
        return '已收 ' + fr + ' 帧 · 见到 ' + dn + ' 台设备' + (ib > 0 ? ' · 其中 ' + ib + ' 台 iBeacon' : '');
    }
    /** 本次手动扫描累计帧数（诊断/日志用）。 */
    static framesTotal(): number {
        return BeaconSense.framesSinceStart;
    }
    /** 结束手动扫描（安卓 `stopScan()`：停掉手动那份，立刻把常驻那一路接回来，判据不留空窗）。 */
    static stopTest(): void {
        if (!BeaconSense.testOn) {
            return;
        }
        // ⚠ 先算秒数再清 testAt —— 顺序反了会打出「已扫 0s」（09:02:11 真机日志踩过）。
        const sec: number = BeaconSense.testSec();
        const rows: number = BeaconSense.scanRows().length;
        BeaconSense.testOn = false;
        BeaconSense.testAt = 0;
        if (BeaconSense.tickTimer !== 0) {
            clearInterval(BeaconSense.tickTimer);
            BeaconSense.tickTimer = 0;
        }
        Logger.add('[信标] 测试读数 ■ 结束：已扫 ' + sec + 's · 列表 ' + rows + ' 台' + BeaconSense.devLine());
        // 恢复"按 needScan 决定"的过滤器（有信标 → 全量；无信标 → 回绑定过滤）。
        // ⚠ 只调 refreshScanNeed：它发现 need 翻转时会自己排一队重建；
        //   这里再调一次 rebuildScan 会重建两遍（09:02:11 真机日志里两条「稀疏采样档扫描」就是它）。
        BeaconSense.refreshScanNeed();
    }
}
