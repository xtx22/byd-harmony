import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { ProximityConfig } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityConfig&";
/**
 * 「波形采样调整」卡片的参数真源（H5 scopeTuneBody）。
 *
 * ★ 2026-10-17（用户「波形采样调整数据一致显示读取中」）：
 *   旧实现 advParams() 只回 {ok,enter,exit,mid,debounce}，**没有 groups 数组**
 *   ⇒ H5 scopeRenderParams 第一行 `if (!r.groups) return` 直接退出 ⇒ 两张卡永远
 *   停在 HTML 里的「读取中…」；而且 advSet 是单参，H5 传的是 (key,value) 两参，
 *   JSON.parse("prox.emaAlpha") 必抛 ⇒ 改了也存不进去。
 *
 * ★ 2026-10-17 二次复核（用户：「为什么比安卓版少了信号有效时长、抗干扰强度、
 *   息屏保活、突变过滤、波形曲率平滑、走近平滑门限、走远平滑门限、两次动作间隔、
 *   两次锁车间隔 9 项」）：
 *   **根因不是界面**——H5 的 TUNE_ITEMS 里这 12 项名字/说明一个字都不少，
 *   是原生 snapshot() 只下发 3 个 key，H5 按「原生有才渲染」过滤 ⇒ 其余 9 项被藏掉。
 *   而原生当时只下发 3 项，是因为引擎里确实只实现了 3 个落点；其余 9 项下发出去
 *   就是假开关（调了不生效比看不到更糟）。
 *
 *   本次补齐**真实落点**（全部在 ProximityEngine / BleDaemon / ProximityConfig 生效）：
 *     scan.advFallbackMs       → ProximityConfig.ADV_FALLBACK_MS（广播帧新鲜期）
 *     prox.outlierDb           → ProximityConfig.OUTLIER_DB（脉冲干扰丢弃）
 *     keepalive.screenScan     → ProximityConfig.SCREEN_KEEPALIVE（退后台停不停守护）
 *     prox.stepJumpDb          → ProximityConfig.STEP_JUMP_DB（单步跳变夹住）
 *     prox.curvFilterDb        → ProximityConfig.CURV_FILTER_DB（二阶差分回拉）
 *     prox.curvNearMaxDb       → ProximityConfig.CURV_NEAR_MAX_DB（上穿闸门）
 *     prox.curvFarMaxDb        → ProximityConfig.CURV_FAR_MAX_DB（下穿闸门）
 */
const K_EMA = 'adv_prox_ema_alpha';
const K_LOST = 'adv_conn_lost_lock_ms';
const K_FAR = 'adv_far_confirm_ms';
const K_ADV = 'adv_scan_adv_fallback_ms';
const K_OUTLIER = 'adv_prox_outlier_db';
const K_STEP = 'adv_prox_step_jump_db';
const K_CURVF = 'adv_prox_curv_filter_db';
const K_CURVN = 'adv_prox_curv_near_max_db';
const K_CURVX = 'adv_prox_curv_far_max_db';
const K_KEEPALIVE = 'adv_keepalive_screen_scan';
// ★ 2026-11-07（用户：「把信号采样间隔做成面板项」/ 对齐安卓 scan.rssiPollMs）
const K_RSSI_POLL = 'adv_scan_rssi_poll_ms';
// ★ 2026-11-07（用户：「曲率判定开关」/ 对齐安卓 prox.curvEnable）
const K_CURV_ENABLE = 'adv_prox_curv_enable';
// ★ 2026-10-26（A）随 carkey 移植：手动同指令防重间隔（0 = 不限制）
const K_DEDUP_MANUAL = 'adv_scan_manual_dedup_ms';
// ★★★ 2026-11-15（用户：「反向间隔（锁→解）、（解→锁）改为『一个字不加』，反向还清冷却，
//   同时删除相应设置项」）：整个「反向动作限制」特性已删除 —— 键常量、getter、set 分支、
//   面板行、快照项、以及「反向间隔到期补锁」定时器全部移除，判定处只剩「同方向重复」一道闸。
//   落盘的旧键（adv_scan_reverse_gap_* 共 6 个）不再读取，留在盘里只作历史痕迹。
// ★ 2026-11-14（对齐安卓 3.23.4 的新增/既有键）：连续野值上限、信号平均窗样本数
const K_MAXREJECT = 'adv_prox_max_reject';
const K_CONNW = 'adv_scan_conn_window';
// ★★ 2026-11-14 晚（用户：「「锁后 3 分钟兜底熄火」改为可设置项，放在波形采样调整中」）：
//   原来这一项是蓝牙页「锁后兜底熄火」开关 + 「锁车后延迟 N 分钟」两个控件（键
//   ble_post_lock_power / ble_post_lock_power_min）。现在收成**一个毫秒值**放到波形采样调整里：
//   0 = 关闭兜底；>0 = 锁车成功后等这么多毫秒再检查（蓝牙已断 + 车仍启动 → 云端补熄火）。
//   旧的两个键降级为**只读迁移来源**（老装机开着的按 分钟×60000 带过来，关着的带成 0），
//   面板上写一次新键之后旧键就彻底不再参与。
const K_POSTLOCK_STALL = 'adv_postlock_stall_ms';
// ★★★ 2026-11-14 晚（探针③）：`0xE7` 车况查询探针开关（默认关）。
//   0 = 不发（默认）；1 = 下一次蓝牙控车成功后自动发**一条**查询帧，只读、被拒即自动关。
//   ★ 同日深夜升级为常驻能力后，本键降级为**迁移来源**（旧装机开的带成新键 1，见下）。
const K_CCP_PROBE = 'adv_ccp_probe';
// ★★★ 2026-11-14 深夜（用户：「把 0xE7 从一次性探针升级成常驻『现拉车况』」）：
//   `0xE7` 现拉开关（**默认开**）。0 = 关闭（完全退回云端现拉）；1 = 锁车复核/离开判定前现拉一帧。
//   为什么默认开：2026-11-14 02:55 实测 1.0s 应答、会话未被打断，而云端现拉是 8s 量级
//   且常常只有 2 分半前的旧帧（cloudAgeS=152）。被车机拒绝时 CcpProbe 会自动把它写回 0。
const K_CCP_QUERY = 'adv_ccp_query';
// ★★★ 2026-11-22（用户「18:57 熄火未证实 → 按 1、2 条落一版」）：现拉开关**关掉的原因标记**。
//   历史教训（本机 11-16 实证）：旧版把「并发写冲突 / Remote device has an error」这类
//   瞬时传输失败也当成「车机不接受查询帧」，**一次就永久写 0** ⇒ 11-15 还能成功 29 次的
//   0xE7 通道被自己关死，此后每次停车的熄火核实都只能干等 0x3D，必然「未证实」。
//   现在分两种来源：
//     · 'user' = 用户在调试页手动关 —— 尊重，不自动恢复；
//     · 'auto' = 程序因明确拒绝自动关 —— 升级后允许一次性恢复（见 ccpQueryRecoverMisclosed）。
//   旧装机（<3.06.28）自动关闭时没有这个标记，恢复逻辑用旧探针键做判据。
const K_CCP_OFF_SRC = 'adv_ccp_query_off_src';
// 现拉最小间隔（ms）：一两秒一条既无收益又平白增加车机风控面；默认 5000 正好覆盖复核四档里的后三档。
const K_CCP_MIN_MS = 'adv_ccp_query_min_ms';
const DEF_CCP_MIN_MS = 5000;
const CCP_MIN_MS_MIN = 1000;
const CCP_MIN_MS_MAX = 60000;
// ★★ 2026-11-15（用户「要补」）：曲率基准两项 + 云端快照陈旧闸（都是安卓隐藏项，搬进来做正式旋钮）
//   曲率基准：安卓 `prox.curvBaseDb`(8) / `prox.curvBaseDbLock`(6) 是「一个旋钮推导全套曲率判据」，
//   本端把其中与本端判定链对得上的三条派生量接上（净提升门槛 / 走近弯折上限 / 净跌下限+走远弯折上限）。
//   云端陈旧闸：安卓 `carstate.cloudStaleMs`(5000)，车端上报时间比刷新时刻旧超过它 ⇒ 判定不用这份快照。
const K_CURV_BASE = 'adv_prox_curv_base_db';
const K_CURV_BASE_LOCK = 'adv_prox_curv_base_lock_db';
const K_CLOUD_STALE = 'adv_carstate_cloud_stale_ms';
// ★★ 2026-11-15（用户「1、移植 linkage.stepGapMs」「3、开放 prox.regWindow」）：
//   联动步骤间隔：安卓 `linkage.stepGapMs`(500) 管「锁车 → 熄火 → 关窗」每两步之间的等待，
//   本端原来这三步是**背靠背连发**（锁车成功立刻发熄火，中间 0 间隔）。
//   安卓源码注释实证：「刚锁完再发第二条常被回 0x41 车端操作失败，500ms 往往还不够，
//   实测 1000~2000 才稳」—— 所以本端默认取 1000，范围 0~3000（0 = 完全不等，等同旧行为）。
//   回归窗点数：安卓 `prox.regWindow`(12, 3~30)，本端原来写死在 `ProximityConfig.REG_WINDOW`。
const K_STEP_GAP = 'adv_linkage_step_gap_ms';
const K_REGW = 'adv_prox_reg_window';
// ── 默认值：凡安卓 3.23.4 有同名键的，一律取它的默认（下面每行都标了安卓值）──
/** prox.emaAlpha：安卓 3.23.4 = 0.2（原鸿蒙 0.5）。 */
const DEF_EMA = 0.2;
/** ★ 2026-11-09：30s → 60s（= 广播有效 45s + 15s 余量，见 connLostLockMs 注释）。安卓 60000，一致。 */
const DEF_LOST = 60 * 1000;
/** ★ 2026-11-09：失联锁车相对"广播有效时长"必须留出的余量 —— 不让人在场证据被提前判死。 */
const LOST_MARGIN_MS = 15000;
/** prox.farConfirmMs：安卓 3.23.4 = 5000ms（原鸿蒙 2250 = 3 轮）。 */
const DEF_FAR = 5000;
const DEF_ADV = 45 * 1000;
/** prox.outlierDb：安卓 8（原鸿蒙 12；口径不同，见 ProximityConfig 注释）。 */
const DEF_OUTLIER = 8;
/** prox.stepJumpDb：安卓 20（原鸿蒙 10）。 */
const DEF_STEP = 20;
/** prox.maxReject：安卓 3（原鸿蒙硬编码 2）。 */
const DEF_MAXREJECT = 3;
/** scan.connWindow：安卓 6（鸿蒙中值窗也是 6，开放后可调）。 */
const DEF_CONNW = 6;
/** 锁后兜底熄火：新装机默认 0（关闭，与旧「锁后兜底熄火」开关默认关一致）；上限 30 分钟。 */
const POSTLOCK_STALL_MS_MAX = 30 * 60 * 1000;
const DEF_POSTLOCK_STALL_MS = 0;
const DEF_CURVF = 6;
const DEF_CURVN = 8;
const DEF_CURVX = 14;
/** prox.curvBaseDb：安卓 8（解锁侧曲率基准，派生净提升门槛与走近弯折上限）。 */
const DEF_CURV_BASE = 8;
/** prox.curvBaseDbLock：安卓 6（锁车侧曲率基准，派生净跌下限与走远弯折上限）。 */
const DEF_CURV_BASE_LOCK = 6;
/** carstate.cloudStaleMs：安卓 5000（车端上报时间旧于刷新时刻超过此值 ⇒ 判定不采信这份快照）。 */
const DEF_CLOUD_STALE = 5000;
const CLOUD_STALE_MAX = 300000;
/** linkage.stepGapMs：安卓 500（0~3000）。安卓注释「500ms 往往不够，1000~2000 才稳」⇒ 本端默认 1000。 */
const DEF_STEP_GAP = 1000;
const STEP_GAP_MAX = 3000;
/** prox.regWindow：安卓 12（3~30），本端原先写死在 ProximityConfig.REG_WINDOW。 */
const DEF_REGW = 12;
// 手动防重默认 2s（自动路径仍固定 10s，见 BleDaemon.runAction）
const DEF_DEDUP_MANUAL = 2 * 1000;
/**
 * ★★★ 2026-11-22（用户「BLE5 车型信号差 → 采样从 1200 降到 500」）：
 *   **1200 → 500ms（回到采样上限的密集档）**。
 *   为什么改回来：11-21 的车内诊断包（`diag-20261121-140624`）实证——
 *     · GATT 读数 `-95/-96/-97dBm`（"极弱，不可通信"），广播帧 -89~-95；
 *     · `getRssiValue 异常 2900099` 一小时 18 次（读本来就丢）；
 *     · 145 次发起连接只连上 4 次。
 *   1200ms 的依据是"500ms 读到的是重复值"（安卓 3.22.12），但那是在**强信号**下；
 *   弱信号场景里 1200ms 一读 + 频繁读取失败 ⇒ 有效样本更稀，走近/判远的响应都被拖粗。
 *   折中：默认 500ms，但**认证独占期**（AuthQuiet）仍自动放宽到 1s，夜间仍 3s ——
 *   不跟认证抢射频，也不在夜里白耗。
 *   存量装机若从未手动改过（值仍是 1200）由 `rssiPollMigrate()` 一次性降到 500。
 */
const DEF_RSSI_POLL = 500;
/** ★ 2026-11-22：采样间隔的"用户显式改过"标记（迁移只覆盖没动过的装机）。 */
const K_RSSI_POLL_SRC = 'adv_scan_rssi_poll_src';
/**
 * ★★★ 2026-11-15（用户「按 1→3 落地」）：曲率平滑**默认关**。
 *   安卓 `prox.curvEnable` 自 3.20.71 起由用户定案关闭（`ProximityRssiFilter.kt:130`
 *   注释写明"关掉曲率必须整条链都不起作用"）；真开时回拉比例也只有 `CURV_PULL=0.35`。
 *   我们此前默认开、且硬编码回拉 50% —— 真斜坡会被压平再抬，肉眼就是折线拐点。
 *   与安卓保持一致就默认关；要开仍可在设置里打开（回拉比例现已对齐 35%）。
 */
const DEF_CURV_ENABLE = false;
// ★★★ 2026-11-15：反向动作间隔整组撤销（默认值/上限常量随特性一起删除，见 K_DEDUP_MANUAL 上方注释）。
function clamp(v: number, lo: number, hi: number): number {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}
function readNum(key: string, def: number, lo: number, hi: number): number {
    // ★ 2026-11-15 修：先用 String() 归一化 —— 历史上有代码把布尔/数字直接 put 进去，
    //   取回来不是字符串时 `raw.length` 恒为 undefined、`Number(false)` 会变 0，
    //   越界值再被 clamp 成下限，参数会"无声地变成 0.02"。归一化后布尔变成 NaN → 走默认值。
    const raw: string = String(Preferences.get(key, '') ?? '');
    if (raw.length === 0) {
        return def;
    }
    const v: number = Number(raw);
    if (isNaN(v)) {
        return def;
    }
    return clamp(v, lo, hi);
}
/** 布尔型参数（息屏保活）。兼容 1/0、on/off、开/关。 */
function readBool(key: string, def: boolean): boolean {
    // ★ 2026-11-15 修：Preferences 会把 put 进来的**非字符串值**原样取回
    //   （曾因迁移里写成布尔 false，`raw.trim()` 抛 TypeError，
    //   框架把 JS 错误判为致命 → 点蓝牙页直接杀进程 jscrash）。
    //   String() 归一化后：布尔 true/false → "true"/"false" 仍能正确解析，数字/undefined 也不会炸。
    const raw: string = String(Preferences.get(key, '') ?? '');
    if (raw.length === 0) {
        return def;
    }
    const s: string = raw.trim().toLowerCase();
    if (s === '1' || s === 'on' || s === 'true' || s === '开') {
        return true;
    }
    if (s === '0' || s === 'off' || s === 'false' || s === '关') {
        return false;
    }
    return def;
}
function toBool(raw: string): boolean {
    const s: string = (raw || '').trim().toLowerCase();
    return s === '1' || s === 'on' || s === 'true' || s === '开';
}
/** 参数项（H5 只读 key/label/value，tip 由 H5 自己维护）。 */
interface AdvItem {
    key: string;
    label: string;
    value: string;
}
export class AdvParams {
    /**
     * ★★★ 2026-11-15（用户：「把它也一次性迁到 0.2」）：EMA α 一次性迁移到安卓默认。
     *
     * 现场实测（日志 `[采样参数] 已应用`）装机值是 **0.8** —— α=0.8 的时间常数只有 0.31s，
     * 几乎等于把原始读数直接画出来；再叠上"同一样本被 250ms 主循环喂两遍"就是等效 0.96，
     * 这是波形抖的第一大来源（安卓默认 `prox.emaAlpha = 0.2`，τ≈2.24s）。
     *
     * 只迁一次：标记 `adv_mig_ema_02_332` 落盘后就不再覆盖，用户仍可在面板里改回去。
     * ⚠ 写盘必须是**字符串**（见 readBool/readNum 的类型注释，布尔值曾导致 jscrash）。
     */
    static emaAlpha(): number {
        const migKey: string = 'adv_mig_ema_02_332';
        if (!readBool(migKey, false)) {
            Preferences.put(K_EMA, '0.2');
            Preferences.put(migKey, '1');
            Logger.add('[采样参数] EMA 一次性迁移 → 0.2（v3.03.29 对齐安卓 prox.emaAlpha=0.2）');
            // ★ put 是异步落盘，本次会话的读缓存还没更新（实测下一次 apply 才变 0.2）
            //   ⇒ 迁移这一拍直接返回 0.2，升级后第一次启动就生效，不必等重启。
            return DEF_EMA;
        }
        return readNum(K_EMA, DEF_EMA, 0.02, 1);
    }
    /**
     * 「没信号多久锁车」（scan.connLostLockMs）。
     *
     * ★ 2026-11-09（用户：「失联锁车 30s 而广播新鲜期 45s，修复这个不自洽」）：
     *   返回值不再只是落盘值，而是 **max(落盘值, 广播有效时长 + 15s)**。
     *
     * 为什么要这道下限而不是只改默认值：这两项都能在面板上单独改。用户把"信号有效时长"
     * 调到 90s、锁车仍留 30s 时，不自洽会立刻复发（判定链还认为广播新鲜，锁车线已经过了）。
     * 放在这里而不是 apply() 里：snapshot()/日志/引擎三处读的都是同一个口径，
     * 界面上显示的数字就是引擎真正用的数字，不会出现"面板写 30s、实际锁 60s"。
     */
    static connLostLockMs(): number {
        const v: number = readNum(K_LOST, DEF_LOST, 3000, 600000);
        const floor: number = AdvParams.advFallbackMs() + LOST_MARGIN_MS;
        return v < floor ? floor : v;
    }
    /**
     * prox.farConfirmMs：锁车持续确认（安卓 5000）。
     *
     * ★★ 2026-11-15（用户「2、prox.farConfirmMs 要让鸿蒙跟随安卓」）：
     *   默认早就写的是 5000，但**存量装机里存的是 500**（2 轮，0.5s 确认窗）——
     *   `readNum` 读到落盘值就优先，改默认不可能纠正它。0.5s 挡不住"信号降一下又回来"
     *   的抖动，这是「刚自动解锁完又被复核补锁」的直接成因之一（11-14 台账两条）。
     *   所以带一次性迁移：标记 `adv_mig_far_5000_333` 缺失时，把 <3000 的旧值抬到 5000 并落标记；
     *   之后用户仍可在面板里改回任意值（不再二次覆盖）。
     */
    static farConfirmMs(): number {
        const migKey: string = 'adv_mig_far_5000_333';
        if (!readBool(migKey, false)) {
            const raw: string = String(Preferences.get(K_FAR, '') ?? '');
            const old: number = raw.length === 0 ? DEF_FAR : Number(raw);
            if (!isNaN(old) && old < 3000) {
                // ⚠ 必须写**字符串**（之前布尔字面量导致 readBool .trim() 抛 TypeError → jscrash，别改回去）
                Preferences.put(K_FAR, String(DEF_FAR));
                Preferences.put(migKey, '1');
                Logger.add('[采样参数] 锁车确认一次性迁移 ' + old + 'ms → ' + DEF_FAR +
                    'ms（跟随安卓 prox.farConfirmMs=5000，旧 0.5s 窗挡不住信号抖动）');
                return DEF_FAR;
            }
            Preferences.put(migKey, '1');
        }
        return readNum(K_FAR, DEF_FAR, 0, 120000);
    }
    /**
     * ★★ 2026-11-15（用户「1、移植 linkage.stepGapMs」）：联动步骤间隔（ms）。
     *
     * 管「锁车 → 熄火 → 关窗」每两步之间等多久。安卓同名键默认 500、范围 0~3000；
     * 本端默认 1000，因为安卓自己在注释里写明 500ms 常被车机回 `0x41 车端操作失败`。
     * 填 0 = 完全不等（等同本端 333 版的背靠背连发，只在排查时用）。
     */
    static stepGapMs(): number {
        return readNum(K_STEP_GAP, DEF_STEP_GAP, 0, STEP_GAP_MAX);
    }
    /**
     * ★★ 2026-11-15（用户「3、开放 prox.regWindow」）：回归窗口点数（3~30，默认 12）。
     *
     * 野值判据拿最近 N 个**原始样本**做最小二乘外推到当前时刻，比的是「实测 vs 预测」。
     * 调大＝更抗单点抖动、更滞后（快速走近可能被压在窗里）；调小＝更跟手、更容易被毛刺带偏。
     * 改动即时生效：`apply()` 直接写 `ProximityConfig.REG_WINDOW`，下一拍 `feedJudged()` 就按新窗长裁剪。
     */
    static regWindow(): number {
        return Math.round(readNum(K_REGW, DEF_REGW, 3, 30));
    }
    /**
     * ★ 2026-10-26：锁车确认轮数（设置页「邻近判定（高级）」卡按**轮**展示）。
     *
     * 为什么不再单独存一个偏好键：锁车确认轮数的真源就是这里的 `adv_far_confirm_ms`
     * （蓝牙页「波形采样调整」卡的 scan.farConfirmMs 也在写它）。两个界面各存一份
     * 必然打架 —— 谁后写谁生效，另一个界面就成了「存得进去、不生效」的假开关。
     * 所以这里只做**口径换算**：毫秒 → 轮（SCAN_ROUND_MS=750ms 为一轮）。
     *
     * 取值上限按 7 轮钳住（与设置页输入框 min/max 一致）：再大就要 5 秒以上才落锁，
     * 用户走远了车还没锁，属于危险区间；要更长的「防遮挡」请用概率窗口那一项。
     */
    static lockConfirmRounds(): number {
        const rounds: number = Math.round(AdvParams.farConfirmMs() / ProximityConfig.SCAN_ROUND_MS);
        return Math.min(7, Math.max(1, rounds));
    }
    /** 按轮写回（内部换算成毫秒存 adv_far_confirm_ms，并立即 apply 到引擎常量）。返回生效轮数。 */
    static setLockConfirmRounds(v: number): number {
        const n: number = Math.min(7, Math.max(1, Math.round(v)));
        AdvParams.set('prox.farConfirmMs', String(n * ProximityConfig.SCAN_ROUND_MS));
        return n;
    }
    static advFallbackMs(): number {
        return readNum(K_ADV, DEF_ADV, 5000, 180000);
    }
    static outlierDb(): number {
        return readNum(K_OUTLIER, DEF_OUTLIER, 2, 40);
    }
    /** ★ 2026-11-14（对齐安卓 `prox.maxReject`「连续野值上限」，默认 3，范围 1~20）。 */
    static maxReject(): number {
        return readNum(K_MAXREJECT, DEF_MAXREJECT, 1, 20);
    }
    /** ★ 2026-11-14（对齐安卓 `scan.connWindow`「信号平均窗样本数」，默认 6，范围 1~20）。 */
    static connWindow(): number {
        return readNum(K_CONNW, DEF_CONNW, 1, 20);
    }
    static stepJumpDb(): number {
        return readNum(K_STEP, DEF_STEP, 2, 40);
    }
    static curvFilterDb(): number {
        return readNum(K_CURVF, DEF_CURVF, 0, 40);
    }
    static curvNearMaxDb(): number {
        return readNum(K_CURVN, DEF_CURVN, 0, 40);
    }
    static curvFarMaxDb(): number {
        return readNum(K_CURVX, DEF_CURVX, 0, 60);
    }
    /**
     * ★★ 2026-11-15（用户「要补」）：`prox.curvBaseDb` —— 解锁侧曲率基准（安卓默认 8，范围 3~30）。
     *
     * 它不直接参与判定，而是**派生**三条（安卓同口径，见 ProximityConfig.applyCurvDerived）：
     *   · 趋势解锁「净提升」门槛 = base×0.6（默认 8 → 4.8dB，安卓「太缓的不算」）
     *   · 首次上穿阈值时的走近弯折上限 = max(base×2, 14)
     * 调大＝解锁更严（要更明确的加强过程才算走近）；调小＝更松。
     * ⚠ 只在「曲率判定」开时显示（与另两项曲率参数同一处理），但派生出的净提升门槛
     *   同时作用于「趋势解锁」开关，两者互不替代。
     */
    static curvBaseDb(): number {
        return readNum(K_CURV_BASE, DEF_CURV_BASE, 3, 30);
    }
    /** ★★ 2026-11-15：`prox.curvBaseDbLock` —— 锁车侧曲率基准（安卓默认 6，范围 3~30）。
     *  派生：净跌下限 = baseLock×0.6（默认 3.6dB）、首次下穿时的走远弯折上限 = baseLock×2。 */
    static curvBaseDbLock(): number {
        return readNum(K_CURV_BASE_LOCK, DEF_CURV_BASE_LOCK, 3, 30);
    }
    /** ★★ 2026-11-15：`carstate.cloudStaleMs` —— 云端快照陈旧闸（ms，默认 5000，0 = 关闭）。
     *  判定用途（启动态拦截 / 锁后兜底熄火）不采信 dataTime 比刷新时刻旧超过本值的快照；
     *  界面仍照常显示（数值真实，只是旧）。 */
    static cloudStaleMs(): number {
        return Math.floor(readNum(K_CLOUD_STALE, DEF_CLOUD_STALE, 0, CLOUD_STALE_MAX));
    }
    /**
     * scan.manualDedupMs：**手动**同指令防重间隔（0 = 不限制）。
     *
     * ★ 2026-10-26（用户：「连续点 APP 的按钮，会告诉我不允许连续操作，这个在哪放？」）：
     *   旧实现是 BleDaemon.runAction 里写死的 10000ms，手动点击和自动动作共用同一道闸
     *   ⇒ 点一下解锁、10 秒内再点毫无反应（前端还只显示"已下发"）。
     *   现在手动路径放开到可配（默认 2s），**自动动作仍固定 10s**（信号抖动防连发）。
     */
    static manualDedupMs(): number {
        return readNum(K_DEDUP_MANUAL, DEF_DEDUP_MANUAL, 0, 10000);
    }
    /**
     * ★★ 2026-11-14 晚（用户：「「锁后 3 分钟兜底熄火」改为可设置项，放在波形采样调整中」）：
     *   **锁后兜底熄火延迟（毫秒；0 = 关闭兜底）**。
     *
     * 语义：每次锁车成功 → 排一个延迟检查。到点时若「蓝牙已断 + 期间没解锁过 + 车况仍显示
     * 启动中」→ 云端补发一次熄火（那三种豁免在执行时还会再判一遍，见
     * `BleDaemon.runPostLockPowerCheck`）。
     *
     * 为什么把旧的「开关 + 分钟」收成一个毫秒值：两个控件表达的是同一件事（开且 N 分钟），
     * 拆成开关+数字后，面板上必须同时读懂"关着的时候数字是多少"这种废话；一个 0 就够。
     *
     * 迁移：新键缺失时读旧的两个键 —— 开关开着 → 分钟×60000；关着 → 0。
     * 所以已经开着 3 分钟的装机升级后行为不变，关着的也不会突然开始熄火。
     */
    static postLockStallMs(): number {
        const legacyMs: number = Preferences.postLockPowerEnabled()
            ? Preferences.postLockPowerMin() * 60 * 1000 : 0;
        return readNum(K_POSTLOCK_STALL, legacyMs > 0 ? legacyMs : DEF_POSTLOCK_STALL_MS, 0, POSTLOCK_STALL_MS_MAX);
    }
    static screenKeepAlive(): boolean {
        return readBool(K_KEEPALIVE, true);
    }
    /** ★ 2026-11-14 晚（探针③）：`0xE7` 车况查询探针开关（默认关，见 CcpProbe 注释）。 */
    static ccpProbeEnabled(): boolean {
        return readBool(K_CCP_PROBE, false);
    }
    /**
     * ★ 2026-11-14 深夜：**车况现拉（0xE7）开关，默认开**。
     *
     * 默认口径变了：旧键 `adv_ccp_probe`（一次性探针，默认关）降级为迁移来源 ——
     * 这条通道已经实车验证过（1.0s 应答、会话未断、被拒会自动关），所以升成正式能力、
     * 默认打开；用户关掉它就退回云端现拉。
     */
    static ccpQueryEnabled(): boolean {
        const raw: string = Preferences.get(K_CCP_QUERY, '');
        if (raw.length > 0) {
            return readBool(K_CCP_QUERY, true);
        }
        // 新键没写过：沿用旧探针键的**显式**取值（写过 1 就带 1），否则按新默认 1。
        const legacy: string = Preferences.get(K_CCP_PROBE, '');
        if (legacy.length > 0) {
            return readBool(K_CCP_PROBE, true);
        }
        return true;
    }
    /** 开关关闭的来源：'user' = 用户手动关 / 'auto' = 程序自动关 / '' = 开着或未记录。 */
    static ccpQueryOffSrc(): string {
        return Preferences.get(K_CCP_OFF_SRC, '');
    }
    /**
     * ★★★ 2026-11-22：**程序侧**关闭现拉开关 —— 只允许「车机明确拒绝」调用。
     * 写 `auto` 标记，升级/冷启时由 `ccpQueryRecoverMisclosed()` 决定能否恢复。
     */
    static ccpQueryAutoOff(reason: string): void {
        Preferences.putSync(K_CCP_QUERY, '0');
        Preferences.putSync(K_CCP_OFF_SRC, 'auto');
        Logger.add('[车况现拉] 程序自动关闭开关（' + reason + '）→ 已标记 auto，下次冷启可恢复');
    }
    /**
     * ★★★ 2026-11-22（修 11-16 的误判遗留）：冷启时检查「开关是关的、但不是用户关的」→ 恢复一次。
     *
     * 判据（任一命中即恢复，只恢复一次，之后用户再关就记 'user'、永久尊重）：
     *   ① `auto` 标记 —— 新版程序自动关闭（明确拒绝 3 次才会走到这里）；
     *   ② 无标记 + 旧探针键 `adv_ccp_probe` 显式为 1 —— 旧版（<3.06.28）把并发写冲突
     *      误判成「车机不接受」后没打标记，本机 11-16 就是这样被关死的（11-15 曾成功 29 次）。
     *
     * @returns 恢复原因（'' = 不动）
     */
    static ccpQueryRecoverMisclosed(): string {
        if (Preferences.get(K_CCP_QUERY, '') !== '0') {
            return '';
        }
        const src: string = Preferences.get(K_CCP_OFF_SRC, '');
        if (src === 'user') {
            return '';
        }
        let why: string = '';
        if (src === 'auto') {
            why = 'auto';
        }
        else {
            const legacy: string = Preferences.get(K_CCP_PROBE, '');
            if (legacy === '1') {
                why = 'legacy';
            }
        }
        if (why.length === 0) {
            return '';
        }
        Preferences.putSync(K_CCP_QUERY, '1');
        Preferences.putSync(K_CCP_OFF_SRC, '');
        return why;
    }
    /** 现拉最小间隔（ms），默认 5000，夹在 1000–60000。 */
    static ccpQueryMinMs(): number {
        return Math.floor(readNum(K_CCP_MIN_MS, DEF_CCP_MIN_MS, CCP_MIN_MS_MIN, CCP_MIN_MS_MAX));
    }
    /**
     * ★ 2026-11-07：GATT 连接态 RSSI **实际采样间隔**（ms，200~3000，默认 500）。
     *
     * 这是判定链真正的数据源节拍 —— 引擎 tick（SCAN_ROUND_MS=250ms）只是"算"的频率，
     * 拿不到新 RSSI 时再快也没用。要让走近/锁车更跟手，动这里才有效。
     * 夜间仍走 GattProbe.RSSI_POLL_NIGHT_MS(3000) 省电，不受本项影响。
     */
    static rssiPollMs(): number {
        return readNum(K_RSSI_POLL, DEF_RSSI_POLL, 500, 3000);
    }
    /**
     * ★ 2026-11-22：存量装机的一次性迁移 —— 采样间隔仍是老默认 1200 的降到 500。
     *
     * 只覆盖「没手动改过」的装机（标记 `adv_scan_rssi_poll_src` 缺失 + 值正好 1200）；
     * 用户手动改过的（标记 'user'）一律不动。返回迁移说明（'' = 不动）。
     */
    static rssiPollMigrate(): string {
        if (Preferences.get(K_RSSI_POLL_SRC, '') === 'user') {
            return '';
        }
        const raw: string = Preferences.get(K_RSSI_POLL, '');
        if (raw.length === 0) {
            return '';
        }
        if (Number(raw) !== 1200) {
            return '';
        }
        Preferences.putSync(K_RSSI_POLL, String(DEF_RSSI_POLL));
        return raw + '→' + DEF_RSSI_POLL;
    }
    /**
     * ★ 2026-11-15：曲率方向校验 / 波形曲率平滑总开关（**默认关**，对齐安卓 `prox.curvEnable`）。
     *
     * ⚠ 只改默认值对存量装机无效 —— 老版本早就把这个键写成 `true` 存在本地。
     *   所以这里带一次性迁移：标记 `adv_mig_curv_off_332` 缺失时强制写 `false` 并落标记，
     *   之后用户仍可在设置里手动打开（回拉比例已是安卓的 35%）。
     */
    static curvEnable(): boolean {
        const migKey: string = 'adv_mig_curv_off_332';
        if (!readBool(migKey, false)) {
            // ⚠ 必须写**字符串**：Preferences 会把非字符串值原样取回，readBool 收到布尔再 .trim()
            //   就抛 TypeError（2026-11-15 已因此 jscrash 一次，别改回 false/true 字面量）。
            Preferences.put(K_CURV_ENABLE, '0');
            Preferences.put(migKey, '1');
            Logger.add('[采样参数] 曲率平滑一次性迁移 → 关（v3.03.29 对齐安卓 prox.curvEnable=false）');
            // 同上：put 异步，本会话读缓存仍是旧值 ⇒ 迁移这一拍直接返回关。
            return false;
        }
        return readBool(K_CURV_ENABLE, DEF_CURV_ENABLE);
    }
    /** 把落盘值应用到引擎常量（App 启动、每次修改后各调一次）。 */
    static apply(): void {
        ProximityConfig.EMA_ALPHA = AdvParams.emaAlpha();
        ProximityConfig.CONN_LOST_LOCK_MS = AdvParams.connLostLockMs();
        const rounds: number = Math.round(AdvParams.farConfirmMs() / ProximityConfig.SCAN_ROUND_MS);
        ProximityConfig.CONN_FAR_CONFIRM = rounds <= 0 ? 1 : rounds;
        ProximityConfig.ADV_FALLBACK_MS = AdvParams.advFallbackMs();
        ProximityConfig.OUTLIER_DB = AdvParams.outlierDb();
        ProximityConfig.OUTLIER_ESCAPE_ROUNDS = AdvParams.maxReject();
        // ★★ 2026-11-15（用户「3、开放 prox.regWindow」）：回归窗点数改由面板驱动（原写死 12）。
        ProximityConfig.REG_WINDOW = AdvParams.regWindow();
        ProximityConfig.CONN_WINDOW = AdvParams.connWindow();
        ProximityConfig.STEP_JUMP_DB = AdvParams.stepJumpDb();
        ProximityConfig.CURV_FILTER_DB = AdvParams.curvFilterDb();
        // ★★ 2026-11-15（用户「要补」）：曲率基准改为「派生」——
        //   旧的两项手调弯折门限（curvNear/curvFarMaxDb）不再直接写常量，改由基准算出来，
        //   与安卓「一个旋钮推导全套曲率判据」同口径。旧键保留可读，只作迁移来源。
        ProximityConfig.CURV_BASE_DB = AdvParams.curvBaseDb();
        ProximityConfig.CURV_BASE_DB_LOCK = AdvParams.curvBaseDbLock();
        ProximityConfig.applyCurvDerived();
        // ★★ 2026-11-15：云端快照陈旧闸
        ProximityConfig.CLOUD_STALE_MS = AdvParams.cloudStaleMs();
        ProximityConfig.SCREEN_KEEPALIVE = AdvParams.screenKeepAlive();
        ProximityConfig.RSSI_POLL_MS = AdvParams.rssiPollMs();
        ProximityConfig.CURV_ENABLE = AdvParams.curvEnable();
        Logger.add('[采样参数] 已应用 ema=' + ProximityConfig.EMA_ALPHA +
            ' 失联锁车=' + ProximityConfig.CONN_LOST_LOCK_MS + 'ms' +
            ' 锁车确认=' + rounds + '轮' +
            ' 广播有效=' + ProximityConfig.ADV_FALLBACK_MS + 'ms' +
            ' 抗干扰=' + ProximityConfig.OUTLIER_DB + 'dB' +
            ' 连续野值=' + ProximityConfig.OUTLIER_ESCAPE_ROUNDS + '次' +
            ' 回归窗=' + ProximityConfig.REG_WINDOW + '点' +
            ' 步骤间隔=' + AdvParams.stepGapMs() + 'ms' +
            ' 平均窗=' + ProximityConfig.CONN_WINDOW + '个' +
            ' 突变=' + ProximityConfig.STEP_JUMP_DB + 'dB' +
            ' 曲率=' + ProximityConfig.CURV_FILTER_DB + 'dB' +
            ' 近弯=' + ProximityConfig.CURV_NEAR_MAX_DB +
            ' 远弯=' + ProximityConfig.CURV_FAR_MAX_DB +
            ' 基准=' + ProximityConfig.CURV_BASE_DB + '/' + ProximityConfig.CURV_BASE_DB_LOCK +
            ' 净跌=' + ProximityConfig.LOCK_NET_DROP_DB.toFixed(1) +
            ' 云陈旧闸=' + ProximityConfig.CLOUD_STALE_MS + 'ms' +
            ' 息屏保活=' + (ProximityConfig.SCREEN_KEEPALIVE ? '开' : '关') +
            ' 采样=' + ProximityConfig.RSSI_POLL_MS + 'ms' +
            ' 曲率=' + (ProximityConfig.CURV_ENABLE ? '开' : '关'));
    }
    /** 写入单个参数：只接受下面白名单的 key。返回 H5 可直接用的 JSON。 */
    static set(key: string, raw: string): string {
        const text: string = (raw || '').trim();
        if (key === 'keepalive.screenScan') {
            const on: boolean = toBool(text);
            Preferences.put(K_KEEPALIVE, on ? '1' : '0');
            AdvParams.apply();
            return '{"ok":true,"key":"keepalive.screenScan","value":"' + (on ? '1' : '0') + '"}';
        }
        // ★ 2026-11-07：曲率判定开关（布尔，与 keepalive.screenScan 同一套解析）。
        if (key === 'prox.curvEnable') {
            const onCurv: boolean = toBool(text);
            Preferences.put(K_CURV_ENABLE, onCurv ? '1' : '0');
            AdvParams.apply();
            return '{"ok":true,"key":"prox.curvEnable","value":"' + (onCurv ? '1' : '0') + '"}';
        }
        // ★ 2026-11-14：反向动作限制开关（布尔，同上解析）
        if (key === 'scan.ccpProbe') {
            const onCcp: boolean = toBool(text);
            Preferences.put(K_CCP_PROBE, onCcp ? '1' : '0');
            AdvParams.apply();
            return '{"ok":true,"key":"scan.ccpProbe","value":"' + (onCcp ? '1' : '0') + '"}';
        }
        // ★ 2026-11-14 深夜：车况现拉（0xE7）开关 —— 旧键 scan.ccpProbe 仍受理（兼容），写新键
        if (key === 'scan.ccpQuery') {
            const onQ: boolean = toBool(text);
            Preferences.putSync(K_CCP_QUERY, onQ ? '1' : '0');
            // ★ 2026-11-22：手动关 = 'user'（永不自动恢复）；手动开 = 清标记。
            Preferences.putSync(K_CCP_OFF_SRC, onQ ? '' : 'user');
            AdvParams.apply();
            return '{"ok":true,"key":"scan.ccpQuery","value":"' + (onQ ? '1' : '0') + '"}';
        }
        const v: number = Number(text);
        if (isNaN(v)) {
            return '{"ok":false,"error":"不是数字"}';
        }
        let saved: number = v;
        if (key === 'prox.emaAlpha') {
            saved = clamp(v, 0.02, 1);
            Preferences.put(K_EMA, String(saved));
        }
        else if (key === 'scan.connLostLockMs') {
            saved = clamp(v, 3000, 600000);
            // ★ 2026-11-09：低于"广播有效时长 + 15s"就抬到下限并留痕 ——
            //   否则面板会显示一个引擎根本不会用的数字（引擎读的是 connLostLockMs() 的口径）。
            const lostFloor: number = AdvParams.advFallbackMs() + LOST_MARGIN_MS;
            if (saved < lostFloor) {
                Logger.add('[采样参数] 「没信号多久锁车」' + saved + 'ms 低于自洽下限 ' + lostFloor
                    + 'ms（信号有效 ' + AdvParams.advFallbackMs() + 'ms + 15s）→ 已抬到下限');
                saved = lostFloor;
            }
            Preferences.put(K_LOST, String(saved));
        }
        else if (key === 'prox.farConfirmMs') {
            saved = clamp(v, 0, 120000);
            Preferences.put(K_FAR, String(saved));
        }
        else if (key === 'scan.advFallbackMs') {
            saved = clamp(v, 5000, 180000);
            Preferences.put(K_ADV, String(saved));
        }
        else if (key === 'prox.outlierDb') {
            saved = clamp(v, 2, 40);
            Preferences.put(K_OUTLIER, String(saved));
        }
        else if (key === 'prox.stepJumpDb') {
            saved = clamp(v, 2, 40);
            Preferences.put(K_STEP, String(saved));
        }
        else if (key === 'prox.maxReject') {
            // 安卓范围 1~20，默认 3
            saved = clamp(v, 1, 20);
            Preferences.put(K_MAXREJECT, String(saved));
        }
        else if (key === 'prox.regWindow') {
            // ★ 2026-11-15：回归窗点数（安卓 3~30，默认 12）
            saved = Math.round(clamp(v, 3, 30));
            Preferences.put(K_REGW, String(saved));
        }
        else if (key === 'linkage.stepGapMs') {
            // ★ 2026-11-15：「锁车→熄火→关窗」每两步之间的间隔（安卓 0~3000，默认 500；本端默认 1000）
            saved = clamp(v, 0, STEP_GAP_MAX);
            Preferences.put(K_STEP_GAP, String(saved));
        }
        else if (key === 'scan.connWindow') {
            // 安卓范围 1~20，默认 6（鸿蒙这里同时是净化中值窗长度，改它会影响净化平滑度）
            saved = clamp(v, 1, 20);
            Preferences.put(K_CONNW, String(saved));
        }
        else if (key === 'prox.curvFilterDb') {
            saved = clamp(v, 0, 40);
            Preferences.put(K_CURVF, String(saved));
        }
        else if (key === 'prox.curvNearMaxDb') {
            saved = clamp(v, 0, 40);
            Preferences.put(K_CURVN, String(saved));
        }
        else if (key === 'prox.curvFarMaxDb') {
            saved = clamp(v, 0, 60);
            Preferences.put(K_CURVX, String(saved));
        }
        else if (key === 'prox.curvBaseDb') {
            // 安卓范围 3~30，默认 8；改完立刻重算派生量
            saved = clamp(v, 3, 30);
            Preferences.put(K_CURV_BASE, String(saved));
        }
        else if (key === 'prox.curvBaseDbLock') {
            saved = clamp(v, 3, 30);
            Preferences.put(K_CURV_BASE_LOCK, String(saved));
        }
        else if (key === 'carstate.cloudStaleMs') {
            saved = clamp(v, 0, CLOUD_STALE_MAX);
            Preferences.put(K_CLOUD_STALE, String(saved));
        }
        else if (key === 'scan.manualDedupMs') {
            saved = clamp(v, 0, 10000);
            Preferences.put(K_DEDUP_MANUAL, String(saved));
        }
        else if (key === 'scan.postLockStallMs') {
            // ★ 2026-11-14 晚：锁后兜底熄火（0 = 关闭；上限 30 分钟）
            saved = clamp(v, 0, POSTLOCK_STALL_MS_MAX);
            Preferences.put(K_POSTLOCK_STALL, String(saved));
        }
        else if (key === 'scan.ccpQueryMinMs') {
            // ★ 2026-11-14 深夜：现拉最小间隔（1000–60000ms）
            saved = clamp(v, CCP_MIN_MS_MIN, CCP_MIN_MS_MAX);
            Preferences.put(K_CCP_MIN_MS, String(Math.floor(saved)));
        }
        else if (key === 'scan.rssiPollMs') {
            // ★ 2026-11-07：GATT 采样间隔（判定链真正的数据源节拍）
            // ★ 2026-11-22：下限对齐 getter 的 500（原来这里允许 200、getter 又夹到 500，面板写进去读不出来）
            saved = clamp(v, 500, 3000);
            Preferences.putSync(K_RSSI_POLL, String(saved));
            Preferences.putSync(K_RSSI_POLL_SRC, 'user');
        }
        else {
            return '{"ok":false,"error":"未知参数"}';
        }
        AdvParams.apply();
        return '{"ok":true,"key":' + JSON.stringify(key) + ',"value":' + JSON.stringify(String(saved)) + '}';
    }
    /** 全量快照（H5 onAdvParams / advParams 返回值，结构对齐安卓 AdvancedConfig:groups）。 */
    static snapshot(): string {
        // 顺序与 H5 TUNE_ITEMS 一致（H5 按 key 取，不依赖顺序；这里保持可读）。
        const sig: Array<AdvItem> = [
            { key: 'scan.rssiPollMs', label: '信号采样间隔', value: String(AdvParams.rssiPollMs()) },
            { key: 'scan.advFallbackMs', label: '信号有效时长', value: String(AdvParams.advFallbackMs()) },
            { key: 'prox.emaAlpha', label: '信号平滑度', value: String(AdvParams.emaAlpha()) },
            { key: 'scan.connWindow', label: '信号平均窗样本数', value: String(AdvParams.connWindow()) },
            { key: 'prox.outlierDb', label: '野值剔除门限', value: String(AdvParams.outlierDb()) },
            { key: 'prox.maxReject', label: '连续野值上限', value: String(AdvParams.maxReject()) },
            // ★★ 2026-11-15：回归窗点数从写死改为面板项（安卓隐藏键 prox.regWindow）
            { key: 'prox.regWindow', label: '回归窗点数', value: String(AdvParams.regWindow()) },
            { key: 'keepalive.screenScan', label: '息屏保活', value: AdvParams.screenKeepAlive() ? '1' : '0' },
            // ★ 2026-11-14 深夜：0xE7 现拉从"一次性探针"升级为常驻能力（默认开）
            { key: 'scan.ccpQuery', label: '车况现拉(0xE7)', value: AdvParams.ccpQueryEnabled() ? '1' : '0' },
            { key: 'scan.ccpQueryMinMs', label: '车况现拉间隔(ms)', value: String(AdvParams.ccpQueryMinMs()) },
            // ★★ 2026-11-15（用户「要补」）：云端快照陈旧闸（安卓隐藏项 carstate.cloudStaleMs）
            { key: 'carstate.cloudStaleMs', label: '云端快照陈旧闸(ms)', value: String(AdvParams.cloudStaleMs()) }
        ];
        const sens: Array<AdvItem> = [
            { key: 'prox.curvEnable', label: '曲率判定', value: AdvParams.curvEnable() ? '1' : '0' },
            { key: 'prox.stepJumpDb', label: '单步跳变门限', value: String(AdvParams.stepJumpDb()) },
            { key: 'prox.curvFilterDb', label: '波形曲率平滑', value: String(AdvParams.curvFilterDb()) },
            // ★★ 2026-11-15：曲率基准两项取代原「走近平滑门限 / 走远平滑门限」两项（后者改为派生）
            { key: 'prox.curvBaseDb', label: '解锁曲率基准', value: String(AdvParams.curvBaseDb()) },
            { key: 'prox.curvBaseDbLock', label: '锁车曲率基准', value: String(AdvParams.curvBaseDbLock()) },
            { key: 'scan.connLostLockMs', label: '广播失联判锁宽限', value: String(AdvParams.connLostLockMs()) },
            { key: 'scan.manualDedupMs', label: '手动防重间隔', value: String(AdvParams.manualDedupMs()) },
            { key: 'prox.farConfirmMs', label: '锁车确认时长', value: String(AdvParams.farConfirmMs()) },
            // ★★ 2026-11-15：联动步骤间隔（安卓 linkage.stepGapMs）
            { key: 'linkage.stepGapMs', label: '联动步骤间隔(ms)', value: String(AdvParams.stepGapMs()) },
            { key: 'scan.postLockStallMs', label: '锁后兜底熄火(ms)', value: String(AdvParams.postLockStallMs()) }
        ];
        return '{"ok":true,"groups":[' +
            '{"key":"trend","items":' + AdvParams.itemsJson(sig) + '},' +
            '{"key":"scan","items":' + AdvParams.itemsJson(sens) + '}' +
            ']}';
    }
    /**
     * ★ 2026-11-15（诊断包：「你改过的设置（只列非默认值）」）：
     * 某个键的**出厂默认值**（字符串，口径与 `snapshot()` 的 value 一致；未知键返回空串）。
     *
     * 为什么要有它：诊断包要像安卓那样把"用户改过的项"单列一节 —— 排查时先看这几行，
     * 否则 20 多项全量参数淹掉重点。默认值一律取本文件里的 `DEF_*` 常量，
     * 不再另抄一份（抄一份就一定会跟真默认跑偏）。
     */
    static defaultOf(key: string): string {
        switch (key) {
            case 'scan.rssiPollMs': return String(DEF_RSSI_POLL);
            case 'scan.advFallbackMs': return String(DEF_ADV);
            case 'prox.emaAlpha': return String(DEF_EMA);
            case 'scan.connWindow': return String(DEF_CONNW);
            case 'prox.outlierDb': return String(DEF_OUTLIER);
            case 'prox.maxReject': return String(DEF_MAXREJECT);
            case 'prox.regWindow': return String(DEF_REGW);
            case 'keepalive.screenScan': return '1';
            case 'scan.ccpQuery': return '1';
            case 'scan.ccpQueryMinMs': return String(DEF_CCP_MIN_MS);
            case 'carstate.cloudStaleMs': return String(DEF_CLOUD_STALE);
            case 'prox.curvEnable': return DEF_CURV_ENABLE ? '1' : '0';
            case 'prox.stepJumpDb': return String(DEF_STEP);
            case 'prox.curvFilterDb': return String(DEF_CURVF);
            case 'prox.curvBaseDb': return String(DEF_CURV_BASE);
            case 'prox.curvBaseDbLock': return String(DEF_CURV_BASE_LOCK);
            case 'scan.connLostLockMs': return String(DEF_LOST);
            case 'scan.manualDedupMs': return String(DEF_DEDUP_MANUAL);
            case 'prox.farConfirmMs': return String(DEF_FAR);
            case 'linkage.stepGapMs': return String(DEF_STEP_GAP);
            case 'scan.postLockStallMs': return String(DEF_POSTLOCK_STALL_MS);
            default: return '';
        }
    }
    private static itemsJson(list: Array<AdvItem>): string {
        const parts: Array<string> = [];
        for (const it of list) {
            parts.push('{"key":' + JSON.stringify(it.key) +
                ',"label":' + JSON.stringify(it.label) +
                ',"value":' + JSON.stringify(it.value) + '}');
        }
        return '[' + parts.join(',') + ']';
    }
}
