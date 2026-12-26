import http from "@ohos:net.http";
import type { CarController, ControlResult } from './CarController';
import { findCommand, commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction, CommandSpec } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { CloudCmdQueue } from "@normalized:N&&&entry/src/main/ets/controller/CloudCmdQueue&";
import type { QueueResult } from "@normalized:N&&&entry/src/main/ets/controller/CloudCmdQueue&";
import { emptyStatus, UNKNOWN, YES, NO, SENTINEL_FILTER, dataTimeMs, isFuelFake } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { ProximityConfig } from "@normalized:N&&&entry/src/main/ets/proximity/ProximityConfig&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import { Preferences, KEYS } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { BydAccount, BydError } from "@normalized:N&&&entry/src/main/ets/common/BydAccount&";
import { WatchCloudHm } from "@normalized:N&&&entry/src/main/ets/common/WatchCloudHm&";
import type { WatchCtrlResult } from "@normalized:N&&&entry/src/main/ets/common/WatchCloudHm&";
import { Forensics, classifyCloudError } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
import { WatchSessLog } from "@normalized:N&&&entry/src/main/ets/common/WatchSessLog&";
import { CloudLoginLost } from "@normalized:N&&&entry/src/main/ets/common/CloudLoginLost&";
/**
 * 云端控车实现（路径 C，可立即落地）+ 车况查询。
 *
 * ── 关于"云端"到底是什么 ────────────────────────────────────────────────
 * 原 App 直连比亚迪官方云（BydCloud.kt），签名算法在 BydCrypto.kt，本版尚未移植（见方案 §5）。
 * 因此这里把"云端"抽象成一个**可配置的 HTTP 服务**：
 *   - 设置页填「云端服务基址」即可对接自建中转服务 / 官方云网关；
 *   - 接口契约固定为 POST {base}/car/control 与 GET {base}/car/status；
 *   - 请求体带 action / pin / ts / token，响应体按下方 CloudResp 解析。
 * 签名 TODO 落地后，只需替换 sign() 一处，其余代码不动。
 *
 * ── 通道定位 ────────────────────────────────────────────────────────────
 * 蓝牙直控（BydBleKey）不可用时的兜底；也是 MVP 阶段「走近解锁/离开锁车」的**动作执行者**。
 */
interface CtrlBody {
    action: string;
    pin: string;
    ts: number;
    token: string;
    vin: string;
}
/** 控车响应（字段全部可选：中转服务可能只回 code/message）。 */
interface CloudResp {
    code?: number;
    message?: string;
    data?: CloudRespData;
}
interface CloudRespData {
    accepted?: boolean;
    locked?: number;
    doorClosed?: number;
    windowClosed?: number;
    trunkClosed?: number;
    engineOn?: number;
    acOn?: number;
    battery?: number;
    rangeKm?: number;
    odometerKm?: number;
    /** 自建中转通道的充电态（官方实时通道另有 chargeState 四档口径）。 */
    charging?: number;
}
const DEFAULT_TIMEOUT = 8000;
/**
 * ★ 2026-11-03：落盘「上次好续航」的最大沿用时长。
 * 车机休眠/离线时云端会把 evEndurance 报 0，沿用最近一次真值是对的；
 * 但超过 3 天没再取到真值就说明车况已经不可信了，宁可显示 "--" 也不亮一个
 * 一周前的里程数骗人（车可能已经跑掉几十公里）。
 */
const RANGE_CARRY_MAX_MS: number = 3 * 24 * 3600 * 1000;
/** ★ v53 探测式退避参数（见 execute 头部说明）。 */
const PROBE_MAX: number = 3;
const PROBE_GAP_MS: number = 3000;
/** 车况摘要文案（登录成功后回显给 UI）。 */
function statusText(s: CarStatus): string {
    const bat: string = s.battery >= 0 ? s.battery + '%' : '--';
    const rng: string = s.rangeKm >= 0 ? s.rangeKm + 'km' : '--';
    const odo: string = s.odometerKm >= 0 ? Math.round(s.odometerKm) + 'km' : '--';
    return '电量 ' + bat + ' · 续航 ' + rng + ' · 里程 ' + odo;
}
/**
 * 解析官方 vehicleRealTime 响应 → CarStatus。
 *
 * ★★★ 字段口径：**全部是顶层平铺键**，不是嵌套对象。
 * 这是本轮修的最大一个坑。原来这里去找 `doors` / `windows` **子对象**——
 * 那是 Python 服务端 `brief()` 加工后的结构，**官方云根本不下发**，
 * 于是车门/车窗/空调永远解析不出来（界面上全是「—」）。
 * 权威来源：安卓 BydLocal.toAppBrief（照抄它的键名）。
 *
 *   battery    ← elecPercent
 *   rangeKm    ← evEndurance, enduranceMileage
 *   odometerKm ← totalMileage
 *   locked     ← left/rightFront/RearDoorLock **全部 == 2** 才算已锁
 *                （2=已锁 / 1=未锁 / 0 或缺失=未上报，三者不能混）
 *   windowClosed ← left/rightFront/RearWindow **全部 == 1** 才算关
 *                （⚠ 与门锁相反：1=已关、0=已开）
 *   doorClosed ← left/rightFront/RearDoor（0=关 / 1=开），这是「车门开合」
 *                与「门锁」是**两套独立键**，混用会导致「四门都锁着却显示 4 扇开启」
 *   trunkClosed← trunkLid（1=开 → 所以关=取反）
 *   engineOn   ← powerGear == 3
 *   acOn       ← 来自**另一个端点** getStatusNow 的 ac_switch（realtime 不推）
 */
function parseRealtime(text: string, hvacText: string, prev: CarStatus | null): CarStatus | null {
    let obj: Object;
    try {
        obj = JSON.parse(text);
    }
    catch (e) {
        return null;
    }
    //逐层找 data 层（有时包一层，有时直接就是）
    let d: Object = obj;
    const m: Map<string, Object> | null = toMap(obj);
    if (m === null)
        return null;
    const dataObj: Object | null = toObj(m, 'data');
    if (dataObj !== null)
        d = dataObj;
    const dm: Map<string, Object> | null = toMap(d);
    if (dm === null || dm.size === 0)
        return null;
    const s: CarStatus = emptyStatus();
    s.updateAt = Date.now();
    s.source = '比亚迪云';
    // ★ 2026-10-17（用户「车辆页面的离线在线状态，与安卓版本保持一致」）：
    //   旧实现见到 onlineState==2 就整帧丢弃 ⇒ 车况永远停在上一帧、
    //   在线胶囊恒「--」、「刷新于」冻结 —— 而安卓 3.16.14 是把这一帧转成 brief
    //   推给界面：在线胶囊「云离线」、刷新时间走动、数值用云端缓存的最后一次上报。
    //   现在照安卓 BydLocal.toAppBrief 的口径解析（online 公式见下方"在线状态"段），
    //   空壳帧在解析完后再合并处理（见 parseRealtime 末尾）。
    s.battery = pickNum(dm, ['elecPercent', 'elec_percent', 'soc']);
    s.rangeKm = pickNum(dm, ['evEndurance', 'enduranceMileage', 'endurance_mileage']);
    s.odometerKm = pickNum(dm, ['totalMileage', 'total_mileage']);
    // ── 门锁：四个 *DoorLock 键**全部 == 2** 才算已锁 ──
    const LOCK_KEYS: string[] = ['leftFrontDoorLock', 'rightFrontDoorLock',
        'leftRearDoorLock', 'rightRearDoorLock'];
    const locks: number[] = LOCK_KEYS.map((k: string) => rawInt(dm, k));
    // 一个都没上报 → UNKNOWN（既不报已锁也不报未锁，绝不凭空造一个「没锁」的假状态）
    if (locks.some((v: number) => v >= 0)) {
        s.locked = locks.every((v: number) => v === 2) ? YES : NO;
    }
    // ── 车门开合（与门锁是两套键）：只认 0(关) / 1(开) ──
    const OPEN_KEYS: string[] = ['leftFrontDoor', 'rightFrontDoor', 'leftRearDoor', 'rightRearDoor'];
    const opens: number[] = OPEN_KEYS.map((k: string) => rawInt(dm, k));
    const openKnown: number = opens.filter((v: number) => v === 0 || v === 1).length;
    if (openKnown > 0) {
        s.doorClosed = opens.every((v: number) => v === 0) ? YES : NO;
    }
    // ★ 2026-11-07（拉门自动上电·云端判据）：主驾驶门单独留一份。
    //   聚合量 doorClosed 会把副驾/后排开门也算进来，而「拉门上车」只发生在主驾。
    //   编码照 leftFrontDoor 官方口径：1=开 / 0=关 / 其它=未上报。
    const lf: number = opens[0];
    s.leftFrontOpen = (lf === 0 || lf === 1) ? lf : UNKNOWN;
    // ── 车窗：★★★ 编码照官方 BydLocal.kt 3.15.59/3.15.60 实测口径（pybyd WindowState）：
    //   **1 = 已关 / 2 = 开启 / -1 = 未上报（按关处理）/ 0 = 未上报（疑噪声，不采信）**
    //   ⚠ 旧实现按「1=已关/0=已开」解析 —— 实车四窗全关时云端报 1/0/1/0（0=未上报），
    //   旧代码把两个 0 数成「2 扇开启」，正是用户报的「车窗显示 2 扇开启，实际全关」。──
    const WIN_KEYS: string[] = ['leftFrontWindow', 'rightFrontWindow',
        'leftRearWindow', 'rightRearWindow'];
    const wins: number[] = WIN_KEYS.map((k: string) => rawInt(dm, k));
    if (wins.some((v: number) => v === 2)) {
        s.windowClosed = NO; // 任一扇明确报 2 ⇒ 有窗开着
    }
    else if (wins.some((v: number) => v === 1 || v === -1)) {
        s.windowClosed = YES; // 已知各扇都没报开 ⇒ 已关（-1 缺报按关，官方 3.15.60）
    } // 全 0 / 全缺失 ⇒ 保持 UNKNOWN，不编造
    s.winKnownN = wins.filter((v: number) => v === 1 || v === 2).length; // 逐扇明确上报的窗数
    s.winOpenN = wins.filter((v: number) => v === 2).length; // 明确开着的窗数（只有 2 算开）
    // ── 后备箱：trunkLid == 1 是「开」，所以要取反 ──
    const trunk: number = rawInt(dm, 'trunkLid');
    if (trunk >= 0)
        s.trunkClosed = trunk === 1 ? NO : YES;
    // ── 启动/动力：powerGear 1=OFF、3=READY，其余值属于未定义区间 ──
    //   ⚠ 旧实现 `power === 3 ? YES : NO` 把"云端给 0/2/…"一律当"已熄火"，
    //   而安卓 toAppBrief 只在 1/3 时才给 engine_on，其余给 null（=未上报）。
    //   于是界面能显示"已熄火"其实云端根本没这么说 —— 用户实测「启动状态反馈不对」。
    const power: number = rawInt(dm, 'powerGear');
    s.powerGear = power;
    if (power === 3)
        s.engineOn = YES;
    else if (power === 1)
        s.engineOn = NO;
    s.vehState = rawInt(dm, 'vehicleState');
    // —— 数值类：油量 / 燃油续航 / HEV 里程 / 车速 / 能耗 ——
    s.fuelPercent = pickNum(dm, ['oilPercent', 'oil_percent', 'fuel_level']);
    s.fuelRangeKm = pickNum(dm, ['oilEndurance', 'oil_endurance', 'fuel_range']);
    // ★ 3.06.94（对齐安卓 3.26.260 ★★★）：0% 油量 + 正燃油续航 = 云端占位假值，
    //   不能当真值继续走缓存链（会把上次真油量削成 0 且再也回不去）—— 本帧直接归未知，
    //   由 AppStore 快照补齐沿用上次的真值；燃油续航仍按上报值保留。
    if (isFuelFake(s)) {
        s.fuelPercent = -1;
    }
    // ★ 3.06.94（对齐安卓 3.26.260）：能源类型 / 油量口径在场标记（isFuelCar/isPureEv 判据源）。
    //   oil_known 照安卓语义 = 本帧带过 oilPercent/oilEndurance 任一字段（哪怕值是 0）。
    const etRaw: Object | undefined = dm.get('energyType');
    let et: string = (etRaw === undefined || etRaw === null) ? '' : String(etRaw);
    if (et !== '0' && et !== '1' && et !== '2') {
        et = cachedEnergyType();
    }
    s.energyType = et;
    s.oilKnown = (dm.has('oilPercent') || dm.has('oil_percent') || dm.has('fuel_level') ||
        dm.has('oilEndurance') || dm.has('oil_endurance') || dm.has('fuel_range')) ? YES : UNKNOWN;
    s.hevMileageKm = pickNum(dm, ['hevMileage']);
    s.speedKmh = pickNum(dm, ['vehicleSpeed', 'speed', 'carSpeed']);
    // ★ 2026-11-07（用户：「将平均能耗数据显示与安卓版对齐」）：
    //   保留云端原始串（安卓 `brief.consumption` 同源），界面原样渲染；
    //   `consume` 只作数值口径留给日志/判断。
    s.consumeRaw = pickConsumeRaw(dm);
    s.consume = consumeNumOf(s.consumeRaw);
    // —— 胎压（比亚迪官方名是小写 p：leftFrontTirepressure）——
    s.tireFL = pickNum(dm, ['leftFrontTirepressure']);
    s.tireFR = pickNum(dm, ['rightFrontTirepressure']);
    s.tireRL = pickNum(dm, ['leftRearTirepressure']);
    s.tireRR = pickNum(dm, ['rightRearTirepressure']);
    // —— 充电：严格照安卓 toAppBrief 的四档口径 ——
    //   ① charging  = (chargeState == 1)          ← 只有 1 才是真在充
    //   ② gun       = (chargeState == 15 || chargeGunConnectStatus == 1)  插枪未充
    //   ③ off       = (chargeState == 0)
    //   ④ unknown   = 其他/未上报
    //   旧实现用 `chargeState > 0` ⇒ 15（插枪）也被显示成"正在充电"，这就是
    //   真机上「明明没在充电却显示正在充电」的根因。
    const chargeState: number = rawInt(dm, 'chargeState');
    const gunRaw: number = rawInt(dm, 'chargeGunConnectStatus');
    s.chargeRaw = chargeState;
    s.chargeGun = gunRaw === 1 ? YES : (gunRaw === 0 ? NO : UNKNOWN);
    const tipObj: Object | undefined = dm.get('smallUiSmartChargeTips');
    if (typeof tipObj === 'string')
        s.chargeTip = (tipObj as string).trim();
    // ★ 2026-10-17（用户：「充电状态与云端不一致」）：chargeState **缺失/未定义值**时
    //   不再一律判 unknown（界面显示「--」，和官方 App 的「正在充电」对不上）。
    //   官方自己的文案 smallUiSmartChargeTips 是最直接的旁证，照它兜底。
    const tipSaysCharging: boolean = s.chargeTip.indexOf('充电中') >= 0
        || s.chargeTip.indexOf('正在充电') >= 0;
    const tipSaysDone: boolean = s.chargeTip.indexOf('充满') >= 0
        || s.chargeTip.indexOf('充电完成') >= 0 || s.chargeTip.indexOf('已结束') >= 0;
    if (chargeState === 1) {
        s.charging = YES;
        s.chargePhase = 'charging';
    }
    else if (chargeState === 15 || gunRaw === 1) {
        // 插枪未充：若云端文案明确说在充（部分车型 chargeState 停在 15 直到充满），以文案为准
        if (tipSaysCharging && !tipSaysDone) {
            s.charging = YES;
            s.chargePhase = 'charging';
        }
        else {
            s.charging = NO;
            s.chargePhase = 'gun';
        }
    }
    else if (chargeState === 0) {
        s.charging = NO;
        s.chargePhase = 'off';
    }
    else if (tipSaysCharging && !tipSaysDone) {
        s.charging = YES;
        s.chargePhase = 'charging';
    }
    else {
        s.charging = UNKNOWN;
        s.chargePhase = 'unknown';
    }
    // 充电功率只在真充电时给（安卓 charge_rate 同口径）
    // ★ 2026-11-08（用户：「充电状态下在首页时间戳行显示充电功率及充电剩余时间」）：
    //   实车报文探针（106 键，00:29:36 充电中）给出的真相 —— 功率**不是** rate：
    //     chargingPower="6"    ← 真正要用的键（整数 kW）
    //     rate="-6"            ← 同一个量的旧口径，**充电时是负数**（放电为正/充电为负）
    //   旧实现 `rate >= 0` 于是一直取不到（充电中却显示不出功率的根因）。
    //   口径：优先 chargingPower；缺它时用 rate 的绝对值兜底（-1 是「缺键」哨兵，
    //   不能取绝对值，否则会凭空造出 1kW）。
    const pwrRaw: number = rawInt(dm, 'chargingPower');
    const rateRaw: number = rawInt(dm, 'rate');
    let pwr: number = -1;
    if (pwrRaw > 0) {
        pwr = pwrRaw;
    }
    else if (rateRaw < -1) {
        pwr = -rateRaw;
    }
    else if (rateRaw > 0) {
        pwr = rateRaw;
    }
    if (s.charging === YES && pwr >= 0)
        s.chargeRate = pwr;
    const ch: number = rawInt(dm, 'remainingHours');
    const cm: number = rawInt(dm, 'remainingMinutes');
    if (ch >= 0 && cm >= 0)
        s.chargeLeftMin = ch * 60 + cm;
    // —— 在线状态（★ 对齐安卓 BydLocal.toAppBrief，2026-10-17）——
    //   安卓口径：online  = (onlineStatus == 1) || (onlineState == 1)；
    //             known  = 任一键存在。
    //   键存在但都不是 1（含 2=离线、0、-1=空壳未知）⇒ 一律判**离线**，
    //   不是"未知"——旧实现只认 1/2，其余留 UNKNOWN ⇒ 车辆页胶囊恒「--」，
    //   而同一帧在安卓上显示「云离线」，这就是两边不一致的根因。
    //   ⚠ rawInt 缺键回 -1，与云端显式给 -1 无法区分 ⇒ 用 Map.has 判"键存在"。
    const hasOS: boolean = dm.has('onlineState');
    const hasST: boolean = dm.has('onlineStatus');
    const stOS: number = rawInt(dm, 'onlineState');
    const stST: number = rawInt(dm, 'onlineStatus');
    if (hasOS || hasST) {
        s.online = (stOS === 1 || stST === 1) ? YES : NO;
    }
    s.dataTime = pickNum(dm, ['time']);
    // ★★ 2026-11-15（用户「要补」·对齐安卓 `carstate.cloudStaleMs`）：
    //   车端上报时刻比"这次刷新时刻"旧超过闸门值 ⇒ 判**缓存快照**，打 `judgeStale`。
    //   判定用途（启动态拦截 / 锁后兜底熄火）读 `judgeUsable()` 就不认这份快照，
    //   界面仍照常显示（数值是真车端上报的，只是旧）。闸门 = 0 时关闭。
    const cStaleMs: number = ProximityConfig.CLOUD_STALE_MS;
    if (cStaleMs > 0 && s.dataTime > 0) {
        const dtMs: number = dataTimeMs(s);
        const dtAge: number = Date.now() - dtMs;
        if (dtAge > cStaleMs) {
            s.judgeStale = true;
            Logger.add('[云] 车端上报时刻已旧 ' + Math.floor(dtAge / 1000) + 's（闸门 ' +
                cStaleMs + 'ms，dataTime=' +
                new Date(dtMs).toLocaleTimeString('zh-CN', { hour12: false }) +
                '）→ 判缓存快照：界面照显、判定不采信');
        }
    }
    // —— 空调/座舱：全部来自另一个端点（realtime 不推）——
    //★ 云端 getStatusNow 的温度字段有两个坑（真机报文核对过，66 个键）：
    //   ①`tempInCarAccuracy` / `tempOutCarAccuracy` 是**精度标记**不是温度，
    //     正常恒为 -129；把它当温度会显示「车内 -129℃」。
    //   ② `tempInCar` 车机休眠/未上报时给 -999（哨兵），不是真实温度。
    //     车外温度 `tempOutCar` 是真值（青海 5 月约 0~15℃）。
    //   ③ 空调设定温度的真键是 `main_setting_temp_new`，报里没有该键时
    //     `mainSettingTemp` 恒为 0（未开机时的占位），不能当设定温度显示。
    if (hvacText.length > 0) {
        const hm: Map<string, Object> | null = flatMapOf(hvacText);
        if (hm !== null) {
            // ★ v48 诊断（临时，取证后删）：空调/座椅/通风/方向盘相关键的**原始值**——
            //   ① 定位「空调明明关着却显示开启」：是键名匹配错（airRunState 之类语义
            //      不是"开关"）还是值语义错（ac_switch 的 1 不代表开启）；
            //   ② Debug 页指令探测的状态回读依据（探测前后对比 seat/vent/steer 键值）。
            //   键值只有温度/档位/开关，无 VIN 等敏感信息。
            const diag: string[] = [];
            hm.forEach((v: Object, k: string) => {
                const lk: string = k.toLowerCase();
                const hit: boolean = lk.startsWith('ac') || lk.indexOf('air') >= 0
                    || lk.indexOf('heat') >= 0 || lk.indexOf('vent') >= 0
                    || lk.indexOf('steer') >= 0 || lk.indexOf('seat') >= 0
                    || lk.indexOf('cycle') >= 0 || lk.indexOf('fan') >= 0
                    || lk.indexOf('setting_temp') >= 0;
                if (hit) {
                    diag.push(k + '=' + JSON.stringify(v));
                }
            });
            if (diag.length > 0) {
                const joined: string = diag.join(' | ');
                Logger.add('[云][v48诊断] ' +
                    (joined.length > 900 ? joined.substring(0, 900) + '…共' + diag.length + '键' : joined));
            }
            // ★ 2026-10-17 真机修复（用户：「启动状态反馈不对」——实为空调误报）：
            //   安卓 toAppBrief（BydLocal.java:3109）的权威口径是 **acSwitch == 2 才是开**：
            //   `air_on = (hvacNum(ac_switch|acSwitch|airRunState) == 2)`。
            //   旧实现写 `ac === 1` ⇒ 真机报文 acSwitch=1（空调未开）被误判成「空调开」，
            //   于是已熄火的车在首页显示「运行中 · 空调开」，与「已熄火」胶囊自相矛盾。
            const ac: number = pickNum(hm, ['ac_switch', 'acSwitch', 'airRunState']);
            if (ac >= 0)
                s.acOn = ac === 2 ? YES : NO;
            // 设定温度只认 main_setting_temp_new（真键），拿不到就 -1，不拿 mainSettingTemp 顶
            s.acSetTemp = saneTemp(pickNum(hm, ['main_setting_temp_new', 'mainSettingTempNew', 'main_setting_temp']));
            // ★ 3.06.94（对齐安卓 3.26.293）：风向 + 座椅/方向盘回读（极小板钮的能力与状态源）。
            //   键名候选照安卓 BydLocal 的 snake/camel 双口径；本车是否真带这些键 **未实测**，
            //   拿不到一律 -1（界面「未上报」），不许拿 0 冒充「关」。
            s.acWindMode = pickNum(hm, ['ac_wind_mode', 'acWindMode', 'windMode', 'wind_mode']);
            s.seatHeat = pickNum(hm, ['seat_heat', 'seatHeat', 'mainSeatHeat']);
            s.seatVent = pickNum(hm, ['seat_vent', 'seatVent', 'mainSeatVentilation']);
            // ⚠ sw_heat 真值可为 -1（=开，安卓 SW_HEAT_CN），不能用只收非负数的 pickNum：
            //   这里用带符号读取，缺失记 -2（-1 已被真实档位占用）。
            s.swHeat = pickSigned(hm, ['sw_heat', 'swHeat', 'steeringWheelHeatState']);
            s.seatType = pickNum(hm, ['seat_type', 'seatType']);
            s.inCarTemp = saneTemp(pickNum(hm, ['tempInCar', 'temp_in_car']));
            s.outCarTemp = saneTemp(pickNum(hm, ['tempOutCar', 'temp_out_car']));
        }
    }
    s.coolantTemp = saneTemp(pickNum(dm, ['coolantTemperature', 'coolantTemp']));
    // —— ★ 2026-10-20：行驶中「最后一次亲眼看到」时间（见 CarStatus.movingAt 注释）——
    //   规则：**只有真正新鲜的帧**才允许刷新 movingAt（=把「车还在动」的判定续命）。
    //   「新鲜」的判据不能只看 updateAt（那是本地拉接口的时刻，云端会把停车前的
    //   旧帧一帧一帧重发，updateAt 永远刚刚）。这里改用**云端 dataTime 有没有前进**：
    //     · dataTime 拿不到（0）→ 无法证明新鲜 → 不续命（宁可早放行锁车）；
    //     · prev 有 dataTime 且本帧 dataTime 没前进 → 车机没上报新数据（休眠/重发）→ 不续命；
    //     · 本帧 dataTime 早于 90s 前 → 即使比上次前进也是慢数据 → 不续命。
    //   未续命时沿用 prev.movingAt（车真停之前攒下的那份时刻会自然过期）。
    s.movingAt = (prev !== null && prev.movingAt > 0) ? prev.movingAt : 0;
    {
        const nowMs: number = Date.now();
        const dtAgeSec: number = s.dataTime > 0 ? (nowMs / 1000 - s.dataTime) : -1;
        const dtAdvanced: boolean = s.dataTime > 0 &&
            (prev === null || prev.dataTime <= 0 || s.dataTime > prev.dataTime);
        const dtSane: boolean = dtAgeSec >= 0 && dtAgeSec < 90;
        if (s.speedKmh > 3 && dtAdvanced && dtSane) {
            s.movingAt = nowMs;
            Logger.add('[云] 车速 ' + Math.round(s.speedKmh) + 'km/h（dataTime 前进 ' +
                Math.round(dtAgeSec) + 's 前）→ 记行驶时刻，暂不自动锁车');
        }
    }
    // ★ 1.93（2026-10-30 用户「修复车机纯电续航为0」）：
    //   车机休眠后云端缓存帧里 evEndurance=0，但电量/里程等其余字段正常 ——
    //   不满足下方"空壳帧"判据（要求电量/里程也全 0），于是假 0 一路推上 UI
    //   （车况卡片/小组件显示「续航 0 km」，10-30 真机截图实锤）。
    //   口径：续航 <=0 一律视为「车机未上报」——上一帧有好值且电量没大变（≤5%）
    //   就沿用，否则置 -1（UI 显示 "--"），绝不显示假 0。
    //
    // ★ 2026-11-03（用户：「纯电续航里程不显示了」）——1.93 的方向没错，兜底不够：
    //   ① 只认**内存 prev**：App 进程一重启（本项目后台守护会反复重启）prev 归零，
    //      链路立刻断；
    //   ② 中间只要夹一帧全 0 空壳（电量 0%），下一帧真数据拿 prev 一比就是
    //      「电量差 85% > 5%」→ 判定旧值不可信 → 记 -1；此后 prev 恒 ≤0，
    //      真值明明来了也再无「上次好值」可沿用 → 续航钉死 "--"。
    //      11-03 全天日志就是这条链：20:26 还是 165km，20:27 起 85% 电量下恒 -1。
    //   现在改成三级兜底：**本帧真值 → 内存 prev → 落盘的 last-good**。
    //   last-good 带「取样时的电量 + 时刻」，重启、空壳帧都污染不了它；
    //   电量比较也改成「与取样那一刻的电量比」，而不是与（可能为空壳的）prev 比。
    if (s.rangeKm > 0) {
        Preferences.setRangeLast(s.rangeKm, s.battery);
    }
    else {
        let goodKm: number = -1;
        let goodBatt: number = -1;
        let goodAt: number = 0;
        let from: string = '';
        if (prev !== null && prev.rangeKm > 0) {
            goodKm = prev.rangeKm;
            goodBatt = prev.battery;
            from = '内存上一帧';
        }
        else {
            const last: number[] = Preferences.rangeLast();
            goodKm = last[0];
            goodBatt = last[1];
            goodAt = last[2];
            from = '落盘上次好值';
        }
        const ageMs: number = goodAt > 0 ? Date.now() - goodAt : 0;
        const battClose: boolean = s.battery < 0 || goodBatt < 0 ||
            Math.abs(goodBatt - s.battery) <= 5;
        if (goodKm > 0 && battClose && ageMs <= RANGE_CARRY_MAX_MS) {
            Logger.add('[云] 续航报 0（车机休眠缓存帧）→ 沿用' + from + ' ' +
                Math.round(goodKm) + 'km（电量差≤5%）');
            s.rangeKm = goodKm;
        }
        else {
            if (goodKm > 0 && !battClose) {
                Logger.add('[云] 续航报 0 且电量变化>5%（' + goodBatt + '%→' + s.battery +
                    '%）→ 旧值不可信，按未上报显示 --');
            }
            s.rangeKm = -1;
        }
    }
    // 一个有效字段都没取到 → 认为这次没数据
    if (s.battery < 0 && s.rangeKm < 0 && s.odometerKm < 0 && s.locked === UNKNOWN) {
        Logger.add('[云] 车况报文里没取到任何有效字段（键数=' + dm.size + '）');
        return null;
    }
    // 诊断：把关键字段原样打出来，下次不用再猜云端到底给了什么
    // ★ 2026-10-17：补上 chargeState / powerGear 的**原始值** —— 「启动/充电反馈不对」
    //   只能靠真报文定性（值域是 0/1/15 还是字符串），不能凭猜。
    Logger.add('[云] 车况解析：电量=' + s.battery + '% 续航=' + s.rangeKm + 'km 里程=' +
        s.odometerKm + ' HEV=' + s.hevMileageKm + ' 能耗=' + s.consume +
        '（原始串「' + s.consumeRaw + '」）' +
        ' 门锁=' + s.locked + ' 车门=' + s.doorClosed +
        ' 车窗=' + s.windowClosed + ' 空调=' + s.acOn +
        ' 胎压=' + s.tireFL + '/' + s.tireFR + '/' + s.tireRL + '/' + s.tireRR +
        ' | 充电[state=' + s.chargeRaw + ' gun=' + s.chargeGun + ' phase=' + s.chargePhase +
        ' rate=' + s.chargeRate + ' left=' + s.chargeLeftMin +
        '] 动力[powerGear=' + s.powerGear + ' engineOn=' + s.engineOn +
        ' vehState=' + s.vehState + ']' +
        ' | 车窗原始[' + WIN_KEYS[0] + '=' + wins[0] + ' ' + WIN_KEYS[1] + '=' + wins[1] +
        ' ' + WIN_KEYS[2] + '=' + wins[2] + ' ' + WIN_KEYS[3] + '=' + wins[3] + ']' +
        '（报文' + dm.size + '字段）');
    // ★ 2026-10-17（对齐安卓 H5 renderStatus 的 lastGoodBrief 合并口径）：
    //   真空壳（在线非 1 且电量/续航/里程/油量全为 0）不值得覆盖界面 ——
    //   安卓前端遇到 brief.empty 时也是**沿用上一份好数据**（online 也沿用）、
    //   只把刷新时刻往前走。这里在原生层做同样合并，H5 无需感知。
    const shellFrame: boolean = s.online !== YES && s.battery <= 0 && s.rangeKm <= 0
        && s.odometerKm <= 0 && s.fuelPercent <= 0;
    if (shellFrame) {
        if (prev !== null) {
            Logger.add('[云] 车况为空壳（onlineState=' + stOS + '/onlineStatus=' + stST +
                '）→ 沿用上次车况，仅前移刷新时刻');
            const merged: CarStatus = JSON.parse(JSON.stringify(prev)) as CarStatus;
            merged.updateAt = Date.now();
            merged.source = '比亚迪云';
            merged.staleFrame = true;
            // ★ 2026-10-20：空壳帧是「车机没上报」，绝不能当作「车还在动」的续命证据 ——
            //   合并沿用 prev 的 movingAt 原值（已在上面赋值，这里显式写一遍防 JSON 克隆丢字段）。
            merged.movingAt = prev.movingAt;
            return merged;
        }
        // ★ 2026-10-18（用户「行程及车辆tab数据有误」二次反馈）：App 冷启动后首帧就是
        //   空壳（车机休眠/离线，云端缓存全 0）时没有上次好数据可沿用 —— 旧实现把
        //   空壳的 0 直接推上 UI（电量 0%/续航 0km/未锁车），用户误以为数据错了。
        //   改为返回 null：UI 维持 "--" 占位，statusHint 走「车机未上报」口径。
        Logger.add('[云] 冷启动空壳帧（onlineState=' + stOS + '/onlineStatus=' + stST +
            '）→ 无上次好数据，按车机未上报处理（不推假 0）');
        return null;
    }
    return s;
}
/**
 * 温度哨兵值过滤（照安卓 saneTemp）。
 *
 * 比亚迪云对"这个传感器没数据"不给 null，而是给魔法数字：温度类 -129（tempInCarAccuracy）
 * 与 -999。不过滤就会显示「车内温度 -999℃」。
 * 判据保守：只看明显不可能的区间（≤ -100 或 ≥ 200），不碰合法值（-40~200 照常显示，-1℃ 合法）。
 */
function saneTemp(v: number): number {
    if (v <= SENTINEL_FILTER || v >= 200)
        return -1;
    return v;
}
/** 把一段 JSON 报文摊平成顶层 Map（hvac 响应可能包一层 data）。 */
function flatMapOf(text: string): Map<string, Object> | null {
    let obj: Object;
    try {
        obj = JSON.parse(text);
    }
    catch (e) {
        return null;
    }
    const top: Map<string, Object> | null = toMap(obj);
    if (top === null)
        return null;
    const inner: Object | null = toObj(top, 'data');
    return inner !== null ? toMap(inner) : top;
}
/**
 * ArkTS 严格模式：把 Object 安全转成 Map。
 * ⚠ 不能用 `Object.keys` + 动态索引（编译期报 10605034 类型不匹配），
 *   也不能用 Record。所以走「先 JSON.stringify → 再 JSON.parse 成 Map<string, JSON 类型>」
 *   这条 ArkTS 官方支持的路子（@ohos 的 util.JSON.parse 会返回可索引的 JSON 对象类型）。
 */
function toMap(o: Object | null): Map<string, Object> | null {
    if (o === null || o === undefined || typeof o !== 'object')
        return null;
    const out: Map<string, Object> = new Map<string, Object>();
    // JSON.parse 的返回值在 ArkTS 里是 JSON 类型，可安全用索引访问
    const j: JSON = JSON.parse(JSON.stringify(o)) as JSON;
    const arr: string[] = Object.keys(j);
    for (const k of arr) {
        out.set(k, j[k]);
    }
    return out;
}
function toObj(m: Map<string, Object>, key: string): Object | null {
    const v: Object | undefined = m.get(key);
    return (v !== null && v !== undefined && typeof v === 'object') ? v : null;
}
function toNum(v: Object | null): number {
    if (v === null || v === undefined)
        return -1;
    if (typeof v === 'number')
        return v as number;
    if (typeof v === 'string') {
        const s: string = (v as string).trim();
        const n: number = Number(s);
        return isNaN(n) ? -1 : n;
    }
    if (typeof v === 'boolean')
        return (v as boolean) ? 1 : 0;
    return -1;
}
/** JSON 深搜字符串值（扫码通道 vehicleInfo 原文用，含嵌套层级）。 */
function scanDeepStr(text: string, keys: string[]): string {
    if (text.length === 0)
        return '';
    let hit: string = '';
    try {
        JSON.parse(text, (k: string, v: Object) => {
            if (hit.length === 0 && keys.indexOf(k) >= 0 && v !== null) {
                const s: string = String(v);
                if (s.length > 0 && s !== 'null')
                    hit = s;
            }
            return v;
        });
    }
    catch (e) {
        return '';
    }
    return hit;
}
/**
 * ★ 3.06.94（对齐安卓 3.26.260）：车辆档案缓存里的能源类型（'0'纯电/'1'燃油/'2'混动，''=未知）。
 *
 * 安卓的 `brief.energyType` 来自**云端车辆列表**（BydLocal.kt:1645：车辆列表值，缺失再退
 * `CredentialManager.get("car_energy_type")`），vehicleRealTime 报文本身**不带**这个键；
 * 鸿蒙的对应来源是扫码授权时落盘的 `veh_basic`（键名 energy_type，写方见 BydKeyAuth.save /
 * WatchCloudHm.saveBasic，与安卓 WatchQrService.kt:742 `p("energy_type", …)` 同名同源）。
 * ⚠ 只认 '0'/'1'/'2' 三个合法值，其余一律当未知（宁缺毋滥，不臆造）。
 */
function cachedEnergyType(): string {
    const js: string = Preferences.scanGet('veh_basic');
    if (js.length === 0)
        return '';
    let hit: string = '';
    try {
        JSON.parse(js, (k: string, v: Object) => {
            if (hit.length === 0 && (k === 'energy_type' || k === 'energyType') && v !== null) {
                const s: string = String(v);
                if (s === '0' || s === '1' || s === '2')
                    hit = s;
            }
            return v;
        });
    }
    catch (e) {
        return '';
    }
    return hit;
}
/**
 * ★ 3.06.94（对齐安卓 3.26.293）：带符号版 pickNum —— sw_heat 真值可以是 -1（开），
 * pickNum 只收非负数会把它吞成"未上报"。取第一个**在场且可解析**的数字（含负），
 * 全部缺失才返回 -2（-1 已被真实档位占用，见 CarStatus.swHeat 注释）。
 */
function pickSigned(m: Map<string, Object>, keys: string[]): number {
    for (const k of keys) {
        const v: Object | undefined = m.get(k);
        if (v === undefined || v === null)
            continue;
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
            const n: number = Number(v);
            if (isFinite(n))
                return Math.trunc(n);
        }
    }
    return -2;
}
/** 按候选键顺序取第一个能解析成数字的值（照安卓 brief() 的 g(vararg ks)）。 */
function pickNum(m: Map<string, Object>, keys: string[]): number {
    for (const k of keys) {
        const v: Object | undefined = m.get(k);
        if (v === undefined || v === null)
            continue;
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
            const n: number = toNum(v);
            if (n >= 0)
                return n;
        }
    }
    return -1;
}
/**
 * 能耗原始串取值 —— **严格照安卓 `BydLocal.toAppBrief` 的键优先级**：
 *   `totalConsumption → total_consumption → consumption → totalConsumptionEn → energyConsumption`
 * 末尾两个是本工程旧版用过的键（`consume` / `averageConsumption`），放在安卓口径之后兜底，
 * 不改变安卓的优先顺序。
 *
 * ★ 2026-11-07（用户：「将平均能耗数据显示与安卓版对齐」）：
 *   鸿蒙旧实现只认 `energyConsumption`，且只取 `+` 前的数字四舍五入 —— 两个后果：
 *     ① 唐 L DM-p 的 `17.9+0.0`（电耗+油耗拼串）被截成 `17.9`，油耗那一段整段丢失；
 *     ② 云端换用 `totalConsumption` 等键时就取不到 → 界面 `--`。
 *   安卓前端是 `stConsume.textContent = b.consumption` **原样渲染**，所以这里也保留原串。
 */
const CONSUME_KEYS: string[] = [
    'totalConsumption', 'total_consumption', 'consumption',
    'totalConsumptionEn', 'energyConsumption', 'consume', 'averageConsumption'
];
function pickConsumeRaw(m: Map<string, Object>): string {
    for (const k of CONSUME_KEYS) {
        const v: Object | undefined = m.get(k);
        if (v === undefined || v === null)
            continue;
        if (typeof v === 'string') {
            const s: string = (v as string).trim();
            if (s.length > 0 && s !== 'null') {
                logConsumeKeysOnce(m, k);
                return s;
            }
            continue;
        }
        if (typeof v === 'number') {
            const n: number = v as number;
            if (isFinite(n)) {
                logConsumeKeysOnce(m, k);
                return String(n);
            }
        }
    }
    return '';
}
/**
 * 一次性把**所有**能耗候选键的原值打进日志（只打第一次取到的那帧）。
 *
 * 为什么值得永久留着：能耗字段名换过一次（`energyConsumption` ↔ `totalConsumption`），
 * 真出现「界面显示的不是我想要的数」时，没有这张键清单就只能靠猜。
 * 只打一次，不刷屏、不占日志环形缓冲。
 */
let consumeKeysLogged: boolean = false;
function logConsumeKeysOnce(m: Map<string, Object>, hit: string): void {
    if (consumeKeysLogged)
        return;
    consumeKeysLogged = true;
    let line: string = '';
    for (const k of CONSUME_KEYS) {
        const v: Object | undefined = m.get(k);
        if (v === undefined || v === null)
            continue;
        line += (line.length > 0 ? ' · ' : '') + k + '=' + JSON.stringify(v);
    }
    Logger.add('[云] 能耗候选键（采用 ' + hit + '）：' + line);
}
/**
 * 从能耗原始串里取第一个数字（数值口径，给日志/其他逻辑用）。
 *
 * 与安卓桌面卡片 `fmtConsumption` 同一条规则：**先剥掉「/100km」「100公里」「百公里」这类
 * 含数字的分母**，再去抓数字。否则 `6.7kW·h/100km` 会被抓成 `6.7` 和 `100` 两段，
 * 而 `(6.7度+2.6升)/百公里` 只抓第一段才是电耗。
 * 取不到返回 -1（界面显示 `--`，不编 0）。
 */
function consumeNumOf(raw: string): number {
    if (raw.length === 0)
        return -1;
    const body: string = raw
        .replace(/\/?\s*100\s*(km|公里|千米)/gi, ' ')
        .replace(/百公里|每百公里/g, ' ');
    const m: RegExpMatchArray | null = body.match(/\d+(\.\d+)?/);
    if (m === null)
        return -1;
    const n: number = Number(m[0]);
    return isFinite(n) && n >= 0 ? n : -1;
}
/**
 * 取单个键的整数值，缺失/非数返回 -1（照安卓 rawInt）。
 * ★ 必须与 -1（未上报）严格区分：门锁的 0 是「没上报」而不是「未锁」，
 *   车窗的 0 是「已开」，两边语义相反，绝不能用一个默认值糊过去。
 */
function rawInt(m: Map<string, Object>, key: string): number {
    const v: Object | undefined = m.get(key);
    if (v === undefined || v === null)
        return -1;
    if (typeof v === 'number')
        return Math.trunc(v as number);
    if (typeof v === 'string') {
        const n: number = Number((v as string).trim());
        return isNaN(n) ? -1 : Math.trunc(n);
    }
    return -1;
}
export class CloudController implements CarController {
    // ★ 2026-10-17（用户：「点锁车也会熄火，但胶囊仍显示已启动」）——**单例化**。
    //   旧代码 BleDaemon / ControlChannel / Debug 页各自 `new CloudController()`，
    //   三份实例各持一份 lastStatus 缓存：锁车链把"已熄火"写进 A 实例，
    //   15 秒前台轮询却走 B 实例，B 的缓存还是"已启动" ⇒ 界面被旧缓存打回。
    //   这也是"只有点熄火按钮才同步"的原因 —— 手动按钮恰好与轮询同一个实例。
    private static inst: CloudController | null = null;
    /** 全局唯一实例：车况缓存/限流冷却/本地先行更新全 App 共享一份。 */
    static shared(): CloudController {
        if (CloudController.inst === null) {
            CloudController.inst = new CloudController();
        }
        return CloudController.inst;
    }
    /**
     * 后台车况轮询节流窗口（ms）。
     *
     * ★ 2026-10-17（二修，用户：「车辆卡片中的云在线/已锁车/已启动/空调开与云端同步慢」）：
     *   5 分钟 → 2 分钟 → **15 秒**。
     *
     *   真机复盘：H5 首页每 5 秒调一次 `status` 桥，但那个桥**只读 AppState 缓存**，
     *   真正去云端取数的只有守护的定时器（默认 120s）+ 这里的 120s 节流 ——
     *   两道 120s 叠起来 ⇒ 卡片上那四个胶囊（云在线/已锁车/已启动/空调开）
     *   最长 2 分钟才跟上车端，用户体感就是"不同步"。
     *
     *   15s 与官方 App 自身的前台刷新密度同量级（一次刷新 = realtime + getStatusNow
     *   两个请求）。撞到 224 时有 noteRateLimit 指数退避兜底（30s→300s 冷却，
     *   冷却期内一个请求都不发），不会像旧实现那样把风控窗口越撞越长。
     *
     * ★★ 3.06.36（用户 2026-11-22「与安卓对齐」）：12s → 10s → 8s → **5s**。
     *   对齐安卓 `WebBridge.STATUS_CACHE_MS = 5s`（静默读缓存的"新鲜窗"）：
     *   窗口内一次云都不打，直接回 lastStatus；出窗才现抓。
     *   配套 `BleDaemon.FG_POLL_SEC` 同步降到 5s，否则轮询每拍都被这道闸挡下、
     *   只回缓存，等于白调（旧关系：轮询 10s vs 闸 8s 只剩 2s 余量）。
     *   手动方向另有 `MANUAL_MIN_GAP_MS=8s`（安卓同值），两者解耦。
     */
    static readonly STATUS_THROTTLE_MS = 5 * 1000;
    /**
     * ★ 2026-11-07（用户：「改第 3 条」手动刷新单独地板）：手动刷新最小间隔（ms）。
     *
     * 对齐安卓 3.21.47 `WebBridge.MIN_REFRESH_MS = 8s`。
     *
     * 改前的事实：`statusOnce(isManual=true)` 直接跳过整块节流 —— 手动路径**完全没有**
     * 地板。看上去"更宽松"，实际后果是：连续下拉/连点卡片刷新按钮会连发 realtime，
     * 一次刷新就是 realtime + getStatusNow 两个请求，几次就连撞 224，进入 30s→300s
     * 冷却；冷却期内所有车况都只能读旧帧，用户看到的是"越刷越不動"。
     *
     * 现在给手动方向一条独立地板（与后台闸解耦，将来调任一不影响另一条）：
     * 地板内再来一次 → 直接返回 lastStatus（秒回、不空转、不撞风控）。
     */
    static readonly MANUAL_MIN_GAP_MS = 8 * 1000;
    /**
     * ★★ 3.06.36（用户「与安卓对齐」）：**扫码会话"实时端点"内部取数闸**。
     *
     *   旧值 `watchLastOk ? 120s : 300s` 是鸿蒙独有的一道闸，安卓没有 ——
     *   安卓每次 `BydLocal.brief` 直接打 vehicleRealTime，只靠 `STATUS_CACHE_MS(5s)`、
     *   `MIN_REFRESH_MS(8s)` 与单飞去控量。
     *
     *   这道闸的代价已经在两处现场暴露：
     *     ① 前台 10s 轮询里绝大多数拍读的是"120 秒前的帧"，数字不动但日志显示在轮询；
     *     ② 拉门布防 40 拍里只有 2 次真取数（间隔 121s），"关→开→关"边沿落进空隙。
     *
     *   3.06.36 起归零（= 不设内部闸），新鲜度交给外层 5s/8s 闸与 224 冷却。
     *   ⚠ 代价是真打云次数上升；若现场 224 变密，把它调成 30s 即可当缓冲。
     */
    static readonly WATCH_MIN_GAP_MS: number = 0;
    /**
     * ★ 2026-11-09（用户：「补空壳退避 60s —— 最划算，直接减少车机休眠期的无效请求」）：
     * **空壳退避窗口**（ms）—— 云端"接口成功但没数据"时，60 秒内不再自动请求。
     *
     * 对齐安卓 3.21.82 `EMPTY_BACKOFF_STEP_MS = 60_000L`（`WebBridge.emptyBackoffUntil`）。
     *
     * ## 为什么这道闸比 224 冷却更值钱
     *   224 是"我们打太快了"，空壳是"车机睡着了"——两件事的解法相同（先别打），
     *   但发生频率差一个数量级：车一停、TBox 休眠，**每一拍都是空壳**。
     *   现在的行为是：前台 10s 一拍、每拍都真打 realtime + getStatusNow 两个请求，
     *   车机不回数据我们照样打 —— 打的是比亚迪云的唤醒/风控配额，白烧。
     *   加这道闸后：拿到空壳 → 60s 内只回缓存，车机醒了下一拍自然恢复。
     *
     * ## ★★ 3.06.36（用户「与安卓对齐」）：从"固定 60s"改成**安卓的指数梯**
     *   安卓 `WebBridge` 3.24.x 的真实实现是 `EMPTY_BACKOFF_STEP_MS = 60s`，
     *   每次空壳 `emptyBackoffMs = 翻倍`，封顶 `BACKOFF_MAX_MS = 300s`。
     *   我们此前只做了 60s 固定档（注释里还写着"安卓是固定 60s"，与安卓源码不符）。
     *   现在照实对齐：60s → 120s → 240s → 300s（封顶）。
     */
    static readonly EMPTY_BACKOFF_MS: number = 60 * 1000;
    /** 空壳退避的封顶（对齐安卓 `BACKOFF_MAX_MS = 300s`）。 */
    static readonly EMPTY_BACKOFF_MAX_MS: number = 300 * 1000;
    /**
     * ★ 3.06.23：**布防探针的空壳粒度**。拉门布防窗只有 60s，60s 的空壳退避会把整窗废掉；
     *   完全放开又会在车机真休眠时 30 拍全打空。折中到 4s：既能抓住"门把手唤醒车机"
     *   的那几秒，又不至于 2s 一拍地硬撞。
     */
    static readonly ARM_EMPTY_GAP_MS: number = 4 * 1000;
    /**
     * ★ 2026-11-15 P1（对齐安卓 `BACKOFF_STEP_MS=30s` / `BACKOFF_MAX_MS=30min`）：
     * **车况连续失败退避梯**。旧实现只有 224 冷却（30s→300s 封顶 5 分钟）与空壳 60s，
     * 没有任何"失败越多次、退得越远"的机制 —— 车机长期离线（TBox 断了、地库没信号）
     * 时会一直按 8s 级节奏打云，整夜白烧唤醒配额。
     *
     * 档位：30s → 60s → 120s → 240s → 300s（封顶 5 分钟，★ 3.06.36 对齐安卓
     *   `BACKOFF_MAX_MS = 300s`；此前我们封到 30 分钟，比上游长 6 倍，
     *   地库/离线场景虽然更省电，但恢复速度明显慢于安卓）。
     * 拿到真数据 / 用户手动刷新（force）都会把梯子归零。
     */
    static readonly FAIL_BACKOFF_STEP_MS: number = 30 * 1000;
    static readonly FAIL_BACKOFF_MAX_MS: number = 5 * 60 * 1000;
    /**
     * ★ 2026-10-17：控车后的「热窗」—— 这段时间内把节流降到 3 秒。
     *
     * 用户点完锁车/开空调，车端执行完到云端 TBox 上报完成通常 5~20 秒，
     * 冷窗口下卡片要等到下一轮 15s 才动。热窗让刚操作完的这段时间用 3 秒粒度追，
     * 配合本地乐观更新（applyLocalAction）做到"点完即变、随后被真值校正"。
     *
     * ★★ 3.06.36（用户「与安卓对齐」）：90s / 3s → **30s / 5s**。
     *   安卓侧没有"3 秒加密追"，它靠的是「蓝牙动作态覆盖云端 30s」
     *   （`BleBriefSink.BLE_OVERLAY_MS = 30s`）+ 控车后刷一发。
     *   我们保留"热窗"这个机制（本地乐观更新之后仍需要云端真值校正），
     *   但把窗口长度与节流粒度调到与安卓同一量级：30s 内按 5s 追，之后回 5s 常态。
     *   效果：不再出现"控车后 90 秒内每 3 秒打一次云"的尖峰。
     */
    static readonly HOT_THROTTLE_MS = 5 * 1000;
    static readonly HOT_WINDOW_MS = 30 * 1000;
    /**
     * ★ v53：限流探针旁路开关（一次性）。
     *   探针必须绕过节流，否则刚失败过时探针永远返回缓存/null → 误判限流放弃。
     *   statusInternal 消费后立即复位。
     */
    static bypassThrottle: boolean = false;
    private lastStatusAt: number = 0;
    private lastStatus: CarStatus | null = null;
    /** 控车后的热窗截止时刻（ms）：窗口内节流降到 HOT_THROTTLE_MS。 */
    private hotUntil: number = 0;
    /**
     * ★ 2026-10-17 限流治理（用户报「远程空调失败 / 充电状态与云端不一致」）。
     *
     * 真机日志实证：14:57~15:01 云端所有端点（vehicleRealTime / getStatusNow /
     * remoteAwakeRequest）**连续回 code=224「网络繁忙」**，而且日志里同一秒总有
     * **成对重复请求**（14:58:02 两次、14:58:23 两次…）。
     *
     * 三个放大器叠加，把几秒级的瞬时脉冲拖成十几分钟的风控窗口：
     *   ① 首页静默轮询 + 蓝牙守护 + 控车前探针 三处并发调 statusInternal，
     *      没有单飞合并 ⇒ 同一时刻发两份相同请求；
     *   ② 每份请求里 realtime 与 getStatusNow **并行** ⇒ 一次刷新 4 个请求；
     *   ③ 失败后立刻再探（探针 3 次 × 3s）⇒ 持续撞在风控上，窗口越撞越长。
     *
     * 结果就是用户看到的三件事：控车（含远程空调）被 224 拒绝、车况取不到、
     * 界面只能沿用旧缓存 ⇒ 充电状态与官方 App 对不上。
     *
     * 下面三个字段负责把这层关掉：单飞 + 224 冷却 + 冷却期内不发请求。
     */
    private inflight: Promise<CarStatus | null> | null = null;
    /** 224 冷却截止时刻（ms）。冷却期内所有云端请求直接走缓存/直接拒绝。 */
    private limitedUntil: number = 0;
    /**
     * ★ 2026-11-09：**空壳退避截止时刻**（ms）。云端接口成功但没拿到载荷时置位。
     *
     * 与 `limitedUntil` 分两个字段（不是一个取 max）：两者的**归因**完全不同 ——
     * 一个是我们打太快、一个是车机睡着了，日志/提示要说清是哪一种，
     * 否则排障时又会把"车机休眠"误判成"被风控"，进而去调轮询间隔（调错地方）。
     */
    private emptyUntil: number = 0;
    /** ★ 3.06.36：空壳退避阶梯的当前档位（ms），60s→120s→240s→300s 封顶。 */
    private emptyBackoffMs: number = 0;
    /**
     * ★ 2026-11-15 P1：**连续失败退避截止时刻**（ms）与连续次数。
     * 与 emptyUntil / limitedUntil 三个字段各管一件事，日志里必须分得清：
     *   224 = 我们打太快；空壳 = 车机睡着了；失败 = 请求本身没打通（网络/端点/账号）。
     */
    private failUntil: number = 0;
    private failStreak: number = 0;
    /** 连续命中 224 的次数 → 指数退避（30s / 60s / 120s / 封顶 300s）。 */
    private limitHits: number = 0;
    /** ★ 冷却期内「只读车况」上一次放行的时刻（见 statusInternal 的窄缝逻辑）。 */
    private coolPeekAt: number = 0;
    /**
     * ★ 2026-10-24（用户「钥匙授权莫名掉线」修复 ①）：watch 会话保活心跳。
     *
     * 背景：watch token 靠**持续请求滑动续命**（正常车况轮询 15s~15min 一拍都覆盖得住），
     * 但两种空窗会让它静默过期（9002）→ 界面报「授权已失效，请重新扫码」：
     *   ① 用户把「车况轮询」关了（间隔 0）→ 进程活着却永远不发 watch 请求；
     *   ② 夜间窗 / 熄屏时段轮询放宽到 15min，叠加计时器被系统冻结的抖动，一拍落空就跨过时效。
     * 心跳：每 10min 检查一次，距上次 watch 成功 ≥10min 且会话仍在（未死）就补一拍 brief。
     * 正常轮询运行时 gap 永远 <10min ⇒ 心跳是空转零开销；只在空窗期补 1 请求/10min，
     * 远低于风控敏感区（15~30s 级轮询才会撞）。9001 被顶防不了（云端单设备互斥），
     * 但发生时会落盘留证（WatchSessLog）。
     */
    private static readonly KEEPALIVE_CHECK_MS: number = 10 * 60 * 1000;
    private lastWatchOkAt: number = 0;
    private keepaliveBusy: boolean = false;
    private keepaliveTimer: number = -1;
    /** 启动保活定时器（shared() 首次创建单例时调用一次；重复调用无害）。 */
    private ensureKeepalive(): void {
        if (this.keepaliveTimer >= 0) {
            return;
        }
        this.keepaliveTimer = setInterval((): void => {
            this.watchKeepAlive().catch((e: Error): void => {
                Logger.add('[保活] 异常：' + e.message);
            });
        }, CloudController.KEEPALIVE_CHECK_MS) as unknown as number;
        Logger.add('[保活] watch 会话保活心跳已启动（每 ' +
            (CloudController.KEEPALIVE_CHECK_MS / 60000) + 'min 检查一次空窗）');
    }
    private async watchKeepAlive(): Promise<void> {
        if (this.keepaliveBusy || this.watchDead || !this.wcloud.hasSession()) {
            return;
        }
        const gap: number = this.lastWatchOkAt > 0 ? Date.now() - this.lastWatchOkAt : -1;
        if (gap >= 0 && gap < CloudController.KEEPALIVE_CHECK_MS) {
            return; // 正常轮询在续命，心跳空转
        }
        this.keepaliveBusy = true;
        try {
            Logger.add('[保活] 距上次 watch 成功 ' + (gap < 0 ? '从未' : Math.round(gap / 60000) + 'min') +
                ' → 补一拍保活请求');
            await this.wcloud.brief();
            this.lastWatchOkAt = Date.now();
            this.watchLastOk = true;
            // ★ 3.06.13：保活成功即证明会话活着 → 清掉常驻提示条
            CloudLoginLost.clear('保活');
            Logger.add('[保活] ✓ 会话仍有效（滑动续命成功）');
        }
        catch (e) {
            const msg: string = (e as Error).message;
            const dead: boolean = msg.indexOf('9001') >= 0 || msg.indexOf('9002') >= 0;
            if (dead) {
                this.watchDead = true;
                // ★ 3.06.13（对齐安卓 3.24.16）：登记登录失效 → 顶栏常驻提示条
                CloudLoginLost.mark(msg);
                WatchSessLog.add('死亡(' + (msg.indexOf('9001') >= 0 ? '9001 被顶' : '9002 过期') +
                    ') 保活心跳发现：' + msg.substring(0, 120));
                // ★ 2026-11-16（对齐安卓 clearSession）：会话确证死亡就把落盘会话清掉，
                //   否则重启/回前台又会拿这条死会话打一次云（鸿蒙「授权反复掉」的根因）。
                try {
                    await this.wcloud.clearDeadSession(msg.indexOf('9001') >= 0 ? '9001 被顶' : '9002 过期');
                }
                catch (ee) {
                    Logger.add('[会话档] 清死会话失败：' + (ee as Error).message);
                }
                Logger.add('[保活] ✗ 会话已死 → 标记 watchDead + 清落盘会话（等重新扫码）');
            }
            else {
                Logger.add('[保活] 补拍失败（非会话死亡，不处理）：' + msg.substring(0, 100));
            }
        }
        finally {
            this.keepaliveBusy = false;
        }
    }
    /** ★ 本地动作保护：最近一次按指令语义先行更新的车况副本与时刻（防旧帧回弹）。 */
    private hold: CarStatus | null = null;
    private holdAt: number = 0;
    /* ===== ★★ 2026-11-19（P0-1）：本地权威粘滞 =====
     *
     * 事故（11-19 22:58）：自动锁车 22:58:17 成功（蓝牙不通 → 云端回执 code=1），
     *   22:58:24 云端又推来一帧「未锁」，界面被打回「未锁」，直到 23:00:12 才恢复
     *   —— **1 分 48 秒的假状态**。旧的 `hold`/`stabilize()` 拦不住：它只拦
     *   `dataTime 早于动作时刻` 的帧，而云端那条帧的 dataTime 是新的（车端时钟/采样
     *   时刻已过动作点），内容是旧的（TBox 还没把执行结果写回去）⇒ 闸门形同虚设、
     *   hold 被提前解除。
     *
     * 现在加一层**按时间**（不看 dataTime）的本地权威窗口：动作被回执/受理确认后，
     *   门锁 / 熄火 / 车窗在 120s 内以本地结论为准，云端旧帧不得改写。
     *   解除条件三条：① 窗口到期；② 动作后 ≥8s 收到**新鲜 0x3D 帧**明确给出相反锁位
     *   （帧是最权威、无中转延迟的，实车锁完 4s 就翻 2）；③ 显式 clear（熄火核实失败等）。
     */
    static readonly LOCAL_AUTH_MS: number = 120000;
    /** 帧反证的门槛：动作后至少这么久的新鲜帧才算「车端说了算」，避开上报滞后 3~8s。 */
    static readonly LOCAL_AUTH_FRAME_GRACE_MS: number = 8000;
    /** 本地权威的锁位（YES / NO；UNKNOWN = 没在生效）。 */
    private authLockVal: number = UNKNOWN;
    private authLockAt: number = 0;
    private authEngineOffAt: number = 0;
    private authWindowCloseAt: number = 0;
    private authWhy: string = '';
    /** 粘滞改写日志的节流时刻（热窗 3s 一拍，不节流会把 app.log 刷满）。 */
    private authLogAt: number = 0;
    // 自建中转服务的路径（兜底通道，见文件头说明）。
    private static readonly CTRL_PATH = '/car/control';
    private static readonly STATUS_PATH = '/car/status';
    /** 官方 Dilink 主域账号通道。 */
    private acct = new BydAccount();
    /** ★ 扫码会话 watch 通道（2026-10-17「扫码一次全打通」）：优先级高于账号密码。 */
    private wcloud = WatchCloudHm.shared();
    /** watch 通道车况节流（防 15s 轮询撞风控 code=2）。 */
    private watchTryAt: number = 0;
    private watchLastOk: boolean = false;
    private watchSessKey: string = '';
    /**
     * ★ 2026-10-19（用户「钥匙授权常掉线」+「再做一层优化」）：会话已死标记。
     *
     * 云端回 9001（已在其他手表设备登录）或 9002（登录失效）时，**这个会话已经不可恢复**
     * —— 继续每 15s/120s 拿它去打云端，只会有两个结果：① 白耗电、② 日志里每几分钟
     * 刷一轮 9001，用户看到车况卡片反复"失效"。
     * 置位后：watch 通道停止轮询（直接返回上次车况 + 一句明确提示），直到
     * ① 用户重新扫码成功（sessionKey 变化）② 用户手动刷新车况（isManual 放行一次，
     * 万一其实恢复了就自愈）。
     */
    private watchDead: boolean = false;
    /** 扫码通道车型档案节流（成功 1h / 失败 5min，与账号通道 TTL 口径一致）。 */
    private vehWatchAt: number = 0;
    private vehWatchOk: boolean = false;
    /** 上次车况取不到的具体原因（给 UI 如实回显，见 lastStatusHint）。 */
    private statusHint: string = '';
    constructor() {
        // ★★ 3.06.36（用户「跨重启一致性」对齐安卓）：冷启动用共享快照回填车况缓存。
        //   安卓把整份 `lastBriefJson` 落盘并在 `loadBrief()` 回填 —— 首轮云端是空壳时，
        //   界面至少能显示"上一次真实车况 + 刷新时间"，而不是一屏 `--`。
        //   我们此前只有 AppStore 层面回填（界面字段），CloudController 自己的
        //   `lastStatus` 是空的 ⇒ 首轮制流判定、`cachedAsStale()` 兜底全落空。
        //   ⚠ 回填的 `lastStatusAt` 用快照里的 `updateAt`（旧时刻）：
        //     下一步 statusInternal 会认为缓存已过期 → 照常现抓，不会"假装新鲜"。
        try {
            const rawSnap: string = Preferences.lastStatusRaw();
            if (rawSnap.length > 2) {
                const snap: CarStatus = JSON.parse(rawSnap) as CarStatus;
                this.lastStatus = snap;
                this.lastStatusAt = snap.updateAt > 0 ? snap.updateAt : 0;
                Logger.add('[云] 冷启动回填车况缓存（快照时刻 ' +
                    (this.lastStatusAt > 0 ? Math.round((Date.now() - this.lastStatusAt) / 60000) + 'min 前' : '未知') +
                    '；下次请求照常现抓）');
            }
        }
        catch (e) {
            Logger.add('[云] 冷启动回填失败（忽略）：' + (e as Error).message);
        }
        // ★ 会话被云端作废（code=20/1002/1005/1010）时自动重登一次再重发。
        //   云端会话寿命（约 40 分钟）远短于本地 TTL，不自愈就只能让用户反复手点登录。
        this.acct.setReloginFn(async () => {
            const a: string = Preferences.get(KEYS.BYD_ACCOUNT, '');
            const p: string = Preferences.get(KEYS.BYD_PASSWORD, '');
            if (a.length === 0 || p.length === 0) {
                throw new Error('设置页没有账号密码，无法自动重登');
            }
            Logger.add('[云] 会话失效，用设置页账号自动重登…');
            const s2 = await this.acct.login(a, p);
            Logger.add('[云] 自动重登成功 superId=' + s2.superId.substring(0, 6) +
                '… userId=' + s2.userId.substring(0, 6) + '…');
        });
        // ★ 2026-10-24：watch 会话保活心跳（防 9002 静默过期，见字段区说明）
        this.ensureKeepalive();
    }
    private base(): string {
        const b = Preferences.cloudBase();
        if (b.length === 0)
            return '';
        // 去掉结尾斜杠，避免拼出 //car/control
        return b.endsWith('/') ? b.substring(0, b.length - 1) : b;
    }
    /**
     * 通道就绪判定：**已登录官方云** 或 **账号密码齐备（可自动登录）**。
     *
     * ★ 关键修正（真机截图发现）：原判断要求 `base().length > 0`（必须填自建
     *   服务基址），但控车/车况请求早已改成"基址为空就自动路由官方云"，
     *   于是实际能用的通道在 UI 上却显示「未配置」——用户看到的和真实能力不符。
     *   现在只要账号密码在册就算就绪；控车密码缺失不影响车况查询，
     *   仅在真正需要 PIN 的指令上单独提示。
     */
    isReady(): boolean {
        if (this.acct.isLoggedIn())
            return true;
        // ★ 扫码会话就绪即可用（云端车况 + 控车，免账号密码）
        if (this.wcloud.hasSession())
            return true;
        const acc = Preferences.get(KEYS.BYD_ACCOUNT, '');
        const pwd = Preferences.get(KEYS.BYD_PASSWORD, '');
        return acc.length > 0 && pwd.length > 0;
    }
    /** 通道可用性提示（UI 用）。 */
    readyHint(): string {
        if (this.acct.isLoggedIn())
            return '比亚迪云已登录';
        if (this.wcloud.hasSession()) {
            return this.wcloud.hasPassword()
                ? '已扫码授权（云端车况/控车可用）'
                : '已扫码授权（车况可用；控车需重新扫码补云控口令）';
        }
        if (Preferences.get(KEYS.BYD_ACCOUNT, '').length === 0)
            return '未授权：请扫码授权（或填账号密码）';
        if (Preferences.get(KEYS.BYD_PASSWORD, '').length === 0)
            return '未登录：缺密码';
        if (Preferences.get(KEYS.BYD_CTRL_PIN, '').length === 0) {
            return '云端已配置（缺控车密码，仅车况可用）';
        }
        return '云端已配置';
    }
    /** ★ 待移植：从 BydCrypto.kt 移植请求签名 / 会话令牌生成。 */
    private sign(action: string, pin: string): string {
        const body: CtrlBody = {
            action: action,
            pin: pin,
            ts: Date.now(),
            token: Preferences.keyToken(),
            vin: Preferences.keyVin(),
        };
        return JSON.stringify(body);
    }
    // HttpRequestOptions.header 的声明类型是 Object，不能用 Record（ArkTS 严格模式不认）。
    // 直接给对象字面量，有令牌才带 Authorization。
    private headers(): Object {
        const token = Preferences.keyToken();
        return {
            'Content-Type': 'application/json',
            'Authorization': token.length > 0 ? 'Bearer ' + token : '',
        };
    }
    /**
     * 通用指令执行（UI / 守护都走这里）。
     *
     * ════════════════════════════════════════════════════════════════════
     * ★ v53 改为**探测式退避**，取代旧版的"先下发、失败再退避重发一次"
     * ════════════════════════════════════════════════════════════════════
     *
     * ## 旧实现的两处硬伤
     *  ① **可能重复下发指令**：`remoteControl` 是有副作用的动作指令。旧逻辑在
     *     整体上重试 executeOnce —— 若首次请求**云端已受理**但响应丢失（恰逢 224），
     *     重试会**真发第二次指令**。BydAccount 内部明文写着「绝不能对 remoteControl
     *     本身重试」，而 execute 这一层却在外围又重试了一次（自相矛盾）。
     *  ② **不问就试**：直接打一发控车请求，常常正好撞在风控脉冲上 → 被拒 →
     *     退 4s 再打 → 可能又撞上（脉冲是秒级但账号级，连打会延长它）。
     *
     * ## v53 的做法（v40 实测结论支撑：224 是**几秒级瞬时脉冲**，非持续封禁）
     *   下发**之前**先打一个**只读廉价探针**（statusNow，与 realtime 不同端点）：
     *     · 探针通过 → 脉冲不在，立刻下发（不再有固定静默，感知延迟 ≈ 200ms）
     *     · 探针 224  → 只等 3s 再探，最多 PROBE_MAX 次（脉冲是秒级，等一下就好）
     *     · 探针次数用尽 → 明确告知"云端限流，本次云端放弃"，让通道回落/结束
     *
     * ★ 这把"睡 8-10 秒避开脉冲"变成了"问一句脉不脉冲，1~3s 内决定"，
     *   体验从"站着干等"变成"几乎无感"。
     *
     * ════════════════════════════════════════════════════════════════════
     * ★★★ 2026-10-26（移植 1.62 / handmi v111）：**所有云端下发走串行队列**
     * ════════════════════════════════════════════════════════════════════
     *   并发两条 remoteControl 会撞比亚迪云风控（code=2 网络繁忙 / code=224），
     *   串行是唯一解 —— 而不是加大重试。单条再加 30 秒总时限，避免界面无限转圈。
     *
     *   探针（probeThrottle）**保留**：它是只读请求，不产生副作用；1.62 之所以删掉
     *   是那边实测 20 次探针全走缓存、0 次拦下。本机 224 命中率高，先留着观察；
     *   要关只需把下面 `gate` 那三行去掉，队列行为不受影响。
     *
     * @param manual true = 用户手动触发（不受同动作 3s 守卫限制）；
     *               false = 自动路径（走近/离开/联动/兜底，受守卫与冷却约束）。
     *               由 ControlChannel.run 透传，外部不要直接传错。
     */
    async execute(action: CarAction, budgetMs?: number, manual: boolean = true): Promise<ControlResult> {
        // ★ 2026-10-17：限流冷却期内**不打控车请求**。
        //   224 状态下 remoteControl 一律被拒，硬撞只会延长风控窗口、
        //   还会让用户看到"指令本身失败"（其实是被限流），语义也错。
        const now: number = Date.now();
        if (now < this.limitedUntil) {
            const left: number = Math.ceil((this.limitedUntil - now) / 1000);
            Logger.add('[云] ' + commandLabel(action) + ' 未下发：云端限流冷却中（还剩 ' +
                left + 's）');
            return {
                ok: false,
                detail: '云端限流中（code=224），约 ' + left + ' 秒后可再试；' +
                    '车旁可用蓝牙通道直接控车',
            };
        }
        const qr: QueueResult = await CloudCmdQueue.submit(action, manual, async (): Promise<QueueResult> => {
            const gate: ControlResult | null = await this.probeThrottle(action);
            if (gate !== null) {
                return { ok: false, detail: gate.detail, costMs: 0 };
            }
            const r: ControlResult = await this.executeOnce(action);
            if (!r.ok) {
                Forensics.cloud('ctrl', false, 0, classifyCloudError(r.detail));
            }
            else {
                // ★ 2026-10-17：控车成功 → 开热窗（90s 内 3 秒粒度追车况）
                this.markHot();
            }
            return { ok: r.ok, detail: r.detail, costMs: 0 };
        });
        return { ok: qr.ok, detail: qr.detail };
    }
    /**
     * 下发前的限流探测（只读、不下发动作）。
     * @return null = 可以下发；否则是一个"本次云端放弃"的失败结果
     */
    private async probeThrottle(action: CarAction): Promise<ControlResult | null> {
        for (let i: number = 0; i < PROBE_MAX; i++) {
            const t0: number = Date.now();
            let ok: boolean = false;
            try {
                // 只读探针：拉一次车况。它走 realtime/空调端点，与控车下发不同通道，
                // 且拿不到数据只会返回 null —— 绝不会产生副作用。
                // ★ 探针必须绕过后台节流（否则永远命中缓存，探测失效）
                CloudController.bypassThrottle = true;
                const s: CarStatus | null = await this.statusInternal(false);
                ok = s !== null;
            }
            catch (e) {
                ok = false;
                Logger.add('[云] 限流探针异常：' + (e as Error).message);
            }
            const cost: number = Date.now() - t0;
            if (ok) {
                Logger.add('[云] 限流探针第 ' + (i + 1) + ' 次通过（' + cost + 'ms）→ 立即下发 ' +
                    commandLabel(action));
                Forensics.cloud('probe', true, cost, 'none');
                return null;
            }
            const hint: string = this.lastStatusHint();
            // ★ 2026-10-17（用户：「四胶囊与云端同步慢」）：只认**真 224**。
            //   `code=2 网络繁忙` 是通用拒受理（缺 PIN 会话态 / 车机休眠 / 报文非法），
            //   被当成限流会让一次普通失败冻结 30s 车况刷新 —— 卡片胶囊跟着停住。
            const throttled: boolean = hint.indexOf('code=224') >= 0
                || BydAccount.sinceRateLimitedMs() < 5000;
            Forensics.cloud('probe', false, cost, throttled ? 'throttle224' : classifyCloudError(hint));
            if (!throttled) {
                // 不是限流（休眠/未登录/网络问题）→ 无需再探，直接让 executeOnce 去失败
                return null;
            }
            // ★ 2026-10-17：命中 224 **立即放弃**，不再 3s×3 硬撞。
            //   真机实测：每轮探测本身也是 cloud 请求，撞得越多风控窗口越长
            //   （14:57 起连续 4 分钟都是 224，和这里的持续探测正相关）。
            //   冷却已由 statusOnce 尾部统一记账，这里不重复记（避免退避翻倍过快）。
            Logger.add('[云] 探针命中限流 → 立即放弃本次云端下发（不硬撞，避免延长风控窗口）');
            Forensics.cloud('probeGiveUp', false, 0, 'throttle224');
            return {
                ok: false,
                detail: '云端限流（code=224 网络繁忙），本次未下发 —— 车旁请用蓝牙通道；' +
                    '远程请稍后再试（App 会自动退避重试）',
            };
        }
        Logger.add('[云] 探针 ' + PROBE_MAX + ' 次仍限流 → 本次云端放弃' +
            '（不硬撞，避免延长风控窗口）');
        Forensics.cloud('probeGiveUp', false, 0, 'throttle224');
        return {
            ok: false,
            detail: '云端持续限流（code=224），本次未下发 —— 稍后自动补核车身状态',
        };
    }
    private async executeOnce(action: CarAction): Promise<ControlResult> {
        const spec: CommandSpec = findCommand(action);
        if (!this.isReady()) {
            return { ok: false, detail: this.readyHint() };
        }
        // ★ v47：所有指令统一取 PIN —— commandPwd 是远控协议**必填项**（安卓 CMDS
        //   全表都带），此前 needPin=false 的指令（开/关空调/闪灯/寻车/关窗/预约）
        //   pin 恒为空 → controlViaCloud 的 no_pin 护栏把它们全部本地拒绝。
        //   PIN 校验调用（verifyControlPin）只在 controlViaCloud 里对安全类做。
        // ★ 2026-10-17：OPENAIR 缺 controlParamsMap 会被官方云判报文非法（code=2/224）。
        //   H5 按钮路径已由 CarNativeBridge.cmd 注入温区/时长；守护、联动、调试等
        //   其它入口发 acOn 时在这里补默认值（21℃ / 20 分钟），保证报文始终合法。
        if (action === 'acOn' && BydAccount.pendingControlLen() === 0) {
            BydAccount.setPendingControlParams(BydAccount.buildAcParamsJson(21, 20, 4, 2, 0));
            Logger.add('[云] 开空调未带自定义参数 → 用默认 21℃ / 20 分钟');
        }
        const pin = Preferences.get(KEYS.BYD_CTRL_PIN, '');
        const t0 = Date.now();
        // ★ 通道路由：**没填自建基址时必须走官方云**。
        //   旧逻辑直接 this.base() + CTRL_PATH，基址为空就拼出裸路径 `/car/control`，
        //   http 请求抛 `Invalid URL format or missing URL` —— 表现为
        //   「车况查询正常（走官方云）但点任何控车按钮都失败、台账里全是网络异常」。
        const base: string = this.base();
        if (base.length === 0) {
            return this.executeViaOfficial(spec, pin, t0);
        }
        // 自建后端同样尊重指令自带的端点（熄火走 remotePowerOff）
        const ctrlPath: string = (spec.ctrlPath !== undefined && spec.ctrlPath.length > 0)
            ? spec.ctrlPath : CloudController.CTRL_PATH;
        const url = base + ctrlPath;
        const body = this.sign(spec.cloudCmd, pin);
        try {
            const httpReq = http.createHttp();
            const resp = await httpReq.request(url, {
                method: http.RequestMethod.POST,
                header: this.headers(),
                extraData: body,
                connectTimeout: DEFAULT_TIMEOUT,
                readTimeout: DEFAULT_TIMEOUT,
            });
            httpReq.destroy();
            const code = resp.responseCode;
            const data = typeof resp.result === 'string' ? resp.result : '';
            if (code !== 200) {
                return { ok: false, detail: 'HTTP ' + code + '：' + data };
            }
            const parsed = this.parseResp(data);
            const ok = parsed.code === undefined ? true : parsed.code === 0 || parsed.code === 200;
            const detail = parsed.message && parsed.message.length > 0
                ? parsed.message
                : (spec.label + '已下发（' + (Date.now() - t0) + 'ms）');
            Logger.add('云端 ' + spec.label + ' → ' + (ok ? '成功' : '失败') + '：' + detail);
            return { ok: ok, detail: detail };
        }
        catch (e) {
            return { ok: false, detail: '网络异常：' + (e as Error).message };
        }
    }
    /**
     * ★ 扫码会话 watch 通道控车（对齐安卓 WatchCloud.command）。
     * 指令名直接用 spec.cloudCmd（与安卓 CMD_TYPE 同一套：LOCKDOOR/OPENDOOR/…）。
     *
     * ★★★ 2026-10-20（用户：「熄火功能关联为官方APP中的一键熄火功能」）：
     *   旧实现在这里把熄火**改写成 CLOSEAIR（关空调）** —— 那是安卓 watch 通道的
     *   权宜映射，结果就是「点了熄火其实只关了空调，车还上着电」，与官方 App 的
     *   「一键熄火」根本不是一回事。
     *   现在：只要**账号已登录**，熄火一律改走官方云的独立端点
     *   `/control/vehicleCommon/remotePowerOff`（commandType=REMOTEPOWER）——
     *   这就是官方 App 的一键熄火，与车辆控制页「熄火」按钮同一条链路。
     *   只有在「没有账号、仅扫码会话」时才退回 CLOSEAIR 兜底，并在回执里
     *   如实写明"仅关空调"，不假装熄火成功。
     */
    private async executeViaWatch(spec: CommandSpec, t0: number): Promise<ControlResult> {
        let cmd: string = spec.cloudCmd;
        let params: string;
        if (spec.action === 'stall') {
            if (this.acct.isLoggedIn()) {
                Logger.add('[熄火] 账号已登录 → 走官方一键熄火（remotePowerOff），不用 watch 的 CLOSEAIR');
                return this.executeViaOfficial(spec, Preferences.get(KEYS.BYD_CTRL_PIN, ''), t0);
            }
            cmd = 'CLOSEAIR';
            Logger.add('[扫码云] 无账号登录，熄火只能走 watch 通道 CLOSEAIR（关空调，非真熄火）');
        }
        if (cmd === 'OPENAIR') {
            // 开空调：watch 通道用自己的空调参数。pending 参数里的 mainSettingTemp
            // 是「温度-16」刻度（buildAcParamsJson 口径），还原成摄氏度后再编码。
            let temp: number = 21;
            const pend: string = BydAccount.pendingControlLen() > 0
                ? BydAccount.pendingControlParamsJson() : '';
            if (pend.length > 0) {
                try {
                    const po: Object = JSON.parse(pend);
                    const m: Map<string, Object> | null = po === null ? null : this.toMapSafe(po);
                    if (m !== null) {
                        const scale: number = this.numOf(m, ['mainSettingTemp']);
                        const real: number = scale + 16;
                        if (real >= 17 && real <= 33)
                            temp = real;
                    }
                }
                catch (e) { /* 用默认 21℃ */ }
            }
            // ★ 2026-11-09 夜：airType 用车辆真实值（安卓传 vb.airType，
            //   官方 resolveOpenAirRemoteMode：3→4 / 4→5 / 其他→0）——
            //   原来硬编码 '' ⇒ remoteMode 恒 0，与参考实现不一致。
            const airType: string = this.wcloud.cachedAirType();
            params = this.wcloud.airParams(temp, airType);
            Logger.add('[扫码云] 开空调参数 ' + temp + '℃（watch 报文 · airType="' +
                airType + '"）');
        }
        else {
            params = this.wcloud.zeroParams();
        }
        const r: WatchCtrlResult = await this.wcloud.control(cmd, params, spec.label);
        const ok: boolean = r.ok();
        // ★ 1.96（2026-10-30 用户简化台账文案）：
        //   成功一律「云端已受理」（不再拼「（响应无流水号）（199ms）」与一长串括号说明）；
        //   熄火额外标注「（一键熄火）」；失败保留原始详情 + 耗时，排障要看。
        let detail: string;
        if (ok) {
            detail = (spec.action === 'stall') ? '云端已受理（一键熄火）' : '云端已受理';
        }
        else {
            detail = r.detail + '（' + (Date.now() - t0) + 'ms）';
        }
        // watch 通道的熄火在无账号时实际是 CLOSEAIR —— 只在运行日志留痕，不再塞进台账文案
        if (ok && spec.action === 'stall' && cmd === 'CLOSEAIR') {
            Logger.add('[扫码云] 熄火走 CLOSEAIR 兜底（无账号登录，实际只关空调）—— 台账统一标注为一键熄火');
        }
        Logger.add('[扫码云] ' + spec.label + ' → ' + (ok ? '成功' : '失败') + '：' + r.detail);
        if (ok) {
            this.markHot();
            // ★ 3.06.13（对齐安卓）：任何成功响应自动清掉「登录失效」
            CloudLoginLost.clear('watch 控车');
            const opt: CarStatus | null = this.applyLocalAction(spec.action);
            if (opt !== null) {
                AppState.updateCarStatus(opt);
                Logger.add('[控车] 卡片先行更新（扫码云·' + spec.label + '）');
            }
        }
        else {
            Forensics.cloud('ctrl', false, 0, classifyCloudError(r.detail));
            // ★ 3.06.13（对齐安卓 3.24.16）：会话失效（9001 被顶 / 9002 过期 / 9003 登录失效）
            //   登记到全局提示条 —— 老钥匙车锁车复核与自动解锁兜底都靠云端，掉了必须让用户看见。
            const lostCode: string = CloudLoginLost.codeOf(r.detail);
            if (lostCode.length > 0) {
                CloudLoginLost.mark(r.detail);
                return { ok: false, detail: '扫码会话已过期（' + lostCode + '），请重新扫码授权' };
            }
        }
        return { ok: ok, detail: detail };
    }
    /** ArkTS 安全把 Object 转 Map（复用文件内 toMap 的语义，避免静态调用私有函数）。 */
    private toMapSafe(o: Object): Map<string, Object> | null {
        if (typeof o !== 'object' || o === null)
            return null;
        const out: Map<string, Object> = new Map<string, Object>();
        const j: JSON = JSON.parse(JSON.stringify(o)) as JSON;
        const arr: string[] = Object.keys(j);
        for (const k of arr) {
            out.set(k, j[k]);
        }
        return out;
    }
    private numOf(m: Map<string, Object>, keys: string[]): number {
        for (const k of keys) {
            const v: Object | undefined = m.get(k);
            if (v === undefined || v === null)
                continue;
            if (typeof v === 'number')
                return v as number;
            if (typeof v === 'string') {
                const n: number = Number((v as string).trim());
                if (!isNaN(n))
                    return n;
            }
        }
        return -1;
    }
    /** 走官方 Dilink 云的控车路径（无自建基址时的默认通道）。 */
    private async executeViaOfficial(spec: CommandSpec, pin: string, t0: number): Promise<ControlResult> {
        const vin: string = Preferences.keyVin();
        // ★ 2026-10-17「扫码一次全打通」：未登录账号但扫码会话在册 → watch 通道直控，
        //   commandPwd 用扫码时云端下发的 passWord，不需要用户 PIN。
        if (!this.acct.isLoggedIn() && this.wcloud.hasSession()) {
            return this.executeViaWatch(spec, t0);
        }
        try {
            // needPin 的指令（解锁/上锁/启动/熄火/开尾箱）涉及车辆安全，要确认终态；
            // 闪灯/寻车/关车窗这类「受理即生效」的等9 秒轮询没有意义。
            const msg: string = await this.acct.controlViaCloud(vin, spec.cloudCmd, pin, spec.functionNo, spec.needPin, spec.ctrlPath === undefined ? '' : spec.ctrlPath);
            const parsed = this.parseResp(msg);
            const ok = parsed.code === undefined ? true : parsed.code === 0 || parsed.code === 200;
            // ★ 1.96：成功统一「云端已受理」（熄火标注「（一键熄火）」），与 watch 通道同口径；
            //   失败仍用云端原文，别把排障信息吞掉。
            const detail = ok
                ? ((spec.action === 'stall') ? '云端已受理（一键熄火）' : '云端已受理')
                : ((parsed.message && parsed.message.length > 0)
                    ? parsed.message
                    : (spec.label + '未受理（' + (Date.now() - t0) + 'ms）'));
            Logger.add('[云] ' + spec.label + '（官方通道）→ ' + (ok ? '成功' : '失败') + '：' + detail
                + (parsed.message && parsed.message.length > 0 ? '（云端原文：' + parsed.message + '）' : ''));
            if (ok) {
                CloudLoginLost.clear('官方控车'); // ★ 3.06.13：成功即清「登录失效」
            }
            else if (CloudLoginLost.codeOf(detail).length > 0) {
                CloudLoginLost.mark(detail); // ★ 3.06.13：受理被会话失效挡下也要上提示条
            }
            return { ok: ok, detail: detail };
        }
        catch (e) {
            const msg: string = (e as Error).message;
            const errCode: string = (e as BydError).code === undefined ? '' : (e as BydError).code;
            Logger.add('[云] ' + spec.label + '（官方通道）失败：code=' + errCode + ' ' + msg);
            // ★ 3.06.13（对齐安卓 3.24.16）：9001 被顶 / 9002 过期 / 9003 登录失效 → 登记常驻提示
            const lostRaw: string = 'code=' + errCode + ' ' + msg;
            if (CloudLoginLost.codeOf(lostRaw).length > 0) {
                CloudLoginLost.mark(lostRaw);
            }
            // ★ 2026-10-17（用户：「四胶囊与云端同步慢」）：只有**真 224**才进冷却。
            //   官方云的 `code=2 网络繁忙` 是**通用拒受理**（缺 PIN 会话态 / 报文非法 /
            //   车机休眠），与 224 完全不是一回事。误判的代价很重：一条闪灯/启动失败
            //   就进 30s 冷却，连车况刷新一起掐断 ⇒ 卡片四胶囊停住不动，用户看到的就是
            //   「同步慢」。真机日志 17:17:15 正是这个链条（闪灯 code=2 → 冷却 30s →
            //   车况"沿用上次结果"）。
            const is224: boolean = errCode === '224' || msg.indexOf('code=224') >= 0
                || BydAccount.sinceRateLimitedMs() < 3000;
            if (is224) {
                this.noteRateLimit(spec.label);
                return {
                    ok: false,
                    detail: '云端限流（code=224）：本次未下发，约 30 秒后自动恢复；车旁可用蓝牙通道',
                };
            }
            if (errCode === '2') {
                // 通用繁忙：不冷却、不封车况刷新，只如实说"这次没被受理"。
                return {
                    ok: false,
                    detail: '云端暂未受理（code=2 网络繁忙）：请 1~2 秒后重试；车旁可直接用蓝牙通道控车',
                };
            }
            // ★ 1.77（移植 qinl-car 2.4 错误码翻译表，补齐缺口）：
            if (errCode === '3008') {
                return {
                    ok: false,
                    detail: '账号或密码不对：请到「设置 → 账号」核对后重新登录（code=3008）',
                };
            }
            if (errCode === '226') {
                return {
                    ok: false,
                    detail: '车端拒绝执行（云端透传：' + msg + '）',
                };
            }
            if (errCode === '283') {
                return {
                    ok: false,
                    // ★ 3.06.42（对齐安卓 `BydCar.kt` / `WatchCloud.kt` 注释里的云端口径）：
                    //   DOWNWINDOW / CLOSEWINDOW 只在**熄火态**放行，上电时固定回 283。
                    //   文案直接带上云端原话，用户一看就知道是"车还在上电"而不是指令写错了。
                    detail: '车窗指令要在车辆熄火状态下才能远程执行（code=283 · 云端原话：' +
                        '请在车辆熄火状态下使用远程开启功能）',
                };
            }
            return { ok: false, detail: '云端失败：' + msg };
        }
    }
    async unlock(): Promise<ControlResult> {
        return this.execute('unlock');
    }
    async lock(): Promise<ControlResult> {
        return this.execute('lock');
    }
    /**
     * ★ v48 云端指令探测（Debug 页取证专用）：下发任意 commandType 并回读受理结果。
     *
     * 用途：座椅加热/通风/方向盘加热的**真实指令码未证实**（APK 加固，静态取证只有
     * 候选串），在此逐个下发候选码，30 秒后自动回读车况（v48 诊断日志打座椅/通风
     * 键值）—— 状态变了 = 码对且语义确认；没变 = 码无效或车型不支持。
     *
     * 候选码均为座椅/通风/空调类**低危指令**（不碰门锁/引擎），最坏后果是座椅热一下。
     */
    async probeCommand(cloudCmd: string): Promise<ControlResult> {
        if (!this.isReady()) {
            return { ok: false, detail: this.readyHint() };
        }
        const pin: string = Preferences.get(KEYS.BYD_CTRL_PIN, '');
        const spec: CommandSpec = {
            action: 'flash',
            label: '探测[' + cloudCmd + ']',
            cloudCmd: cloudCmd,
            functionNo: '',
            bleCmd: 0, needPin: false, risky: false,
        };
        return this.executeViaOfficial(spec, pin, Date.now());
    }
    // ── 账号登录（官方 Dilink 主域）──────────────────────────────────────
    /** 已登录且会话未过期？ */
    accountReady(): boolean {
        return this.acct.isLoggedIn();
    }
    /**
     * 上次车况取不到的具体原因（一句话），供 UI 如实回显。
     * ★ 不能再让"取不到"是个黑盒：用户点刷新只看得到「未取到」三个字，
     *   无从判断是没登录 / 没 VIN / 车机离线 / 云端报错。
     */
    lastStatusHint(): string {
        return this.statusHint.length > 0 ? this.statusHint : '未知原因（见下方日志）';
    }
    /**
     * ★ 2026-11-15 P0：账号是否处于校验熔断期。
     * 给「复核/兜底」这类会传 `force=true` 的路径做护栏 —— force 会强破熔断一次，
     * 复核有 4 档，若每档都强破，会把账号锁定档位 5→15→30 越抬越高。
     */
    inLoginBlock(): boolean {
        return this.acct.inLoginBlock();
    }
    /**
     * 确保有可用会话：内存/落盘都没有，或本地已过期时，用设置页账号密码**自动重登一次**。
     *
     * ★ 为什么必须有这一步：云端会话实测只有 ~40 分钟寿命，比本地 60 分钟 TTL 还短。
     *   用户点「刷新车况」时若会话刚过期，这里自动续上，用户完全无感；
     *   否则每一次车况刷新都可能要手动重登（安卓的老毛病）。
     *
     * @return true = 有可用会话
     */
    private async ensureSession(): Promise<boolean> {
        if (this.acct.isLoggedIn())
            return true;
        const acc: string = Preferences.get(KEYS.BYD_ACCOUNT, '');
        const pwd: string = Preferences.get(KEYS.BYD_PASSWORD, '');
        if (acc.length === 0 || pwd.length === 0)
            return false;
        Logger.add('[云] 无有效会话，用设置页账号自动重登…');
        const s = await this.acct.login(acc, pwd);
        Logger.add('[云] 自动重登成功 userId=' + s.userId.substring(0, 6) + '…');
        return true;
    }
    /** 退出登录（清会话）。 */
    logoutAccount(): void {
        this.acct.logout();
        Logger.add('[云] 已退出登录');
    }
    /**
     * 刷新车型名/车牌并推给 UI（Hero 卡用）。
     * 内部已有 1 小时缓存，重复调用不会重复打云端。
     */
    async refreshVehProfile(): Promise<string> {
        // ★ 2026-10-18（用户：「车辆 tab 车型/车牌缺失」）：扫码用户没有账号会话，
        //   refreshVehicleInfo 走不通 —— 补一条 watch 通道 vehicleInfo 分支，
        //   深搜 autoType/autoPlate（真机已实锤 vehicleInfo 顶层就有这两个字段）。
        if (!this.acct.isLoggedIn() && this.wcloud.hasSession()) {
            const now: number = Date.now();
            const ttl: number = this.vehWatchOk ? 60 * 60 * 1000 : 5 * 60 * 1000;
            if (now - this.vehWatchAt < ttl)
                return 'ttl';
            this.vehWatchAt = now;
            try {
                const text: string = await this.wcloud.vehInfoText();
                const model: string = scanDeepStr(text, ['autoType', 'auto_type', 'modelName',
                    'displayModelName', 'vehicleName', 'model_name', 'carModel']);
                const plate: string = scanDeepStr(text, ['autoPlate', 'auto_plate', 'plateNo',
                    'plateNumber', 'plate', 'licensePlate']);
                if (model.length > 0 || plate.length > 0) {
                    await Preferences.setVehProfile(model, plate);
                    AppState.syncVehProfile();
                    this.vehWatchOk = true;
                    Logger.add('[扫码云] 车型档案 OK model=' + model + ' plate=' + plate);
                    return 'ok';
                }
                Logger.add('[扫码云] vehicleInfo 里没挖到车型/车牌');
            }
            catch (e) {
                Logger.add('[扫码云] 车型档案（watch 通道）失败：' + (e as Error).message);
            }
            return 'fail';
        }
        const vin: string = Preferences.keyVin();
        if (vin.length === 0) {
            Logger.add('[云] 暂无 VIN，跳过车型档案');
            return 'no-vin';
        }
        try {
            return await this.acct.refreshVehicleInfo(vin);
        }
        catch (e) {
            Logger.add('[云] 车型档案刷新失败：' + (e as Error).message);
            return 'fail';
        }
    }
    /** 拉一次车况并推给 UI（供 UI 手动触发）。 */
    async refreshCarStatus(): Promise<CarStatus | null> {
        const s: CarStatus | null = await this.status();
        return s;
    }
    /**
     * 用设置页填的账号密码登录比亚迪云，成功后拉一次车况。
     * 返回给 UI 的提示文本（成功/失败原因），不抛异常。
     */
    async loginAndRefresh(): Promise<string> {
        const acc: string = Preferences.get(KEYS.BYD_ACCOUNT, '');
        const pwd: string = Preferences.get(KEYS.BYD_PASSWORD, '');
        if (acc.length === 0 || pwd.length === 0) {
            return '请先填写比亚迪账号与密码';
        }
        try {
            Logger.add('[云] 登录中：' + acc.substring(0, 3) + '****');
            // ★ 诊断埋点：登录**前**就打身份与报文指纹。code=2 是云端笼统码，
            //   日志必须能区分「身份没对齐」「报文构造错」「HTTP 层被拦」三种情况。
            //   身份按账号现算（登录时才会覆盖到 config，这里先确认算法本身没问题）。
            Logger.add('[云] 身份 imeiMd5=' + this.acct.imeiMd5Of(acc) + '（=md5Hex(账号)前6位）');
            Logger.add('[云] 白盒指纹=' + this.acct.wbskFingerprint() + '（Node 权威基准一致才为 ✓）');
            const s = await this.acct.login(acc, pwd);
            // ★ 两个 id 都要打：外层identifier 用的是 superId（见 BydSession.effectiveApiIdentifier），
            //   出现 code=20 时靠这两行判断是不是拿错了身份。
            Logger.add('[云] 登录成功 superId=' + s.superId.substring(0, 6) + '…' +
                ' userId=' + s.userId.substring(0, 6) + '… idt2=' + this.acct.hasPreferIdt2());
            const st: CarStatus | null = await this.statusInternal(true);
            // ★ 车型名/车牌要在**登录成功后立刻取一次**，不能只等车况路径带出来：
            //   Hero 卡顶部要显示「汉EV 2024款」+ 车牌，而车况可能因为车机休眠拿不到，
            //   那时车况是空的，但车型名其实早就能取到。
            await this.refreshVehProfile();
            AppState.vehModel = Preferences.vehModel();
            AppState.vehPlate = Preferences.vehPlate();
            AppState.push();
            if (st === null) {
                // 登录成功但拿不到车况：常见于车机休眠或未识别 VIN，如实说明（带具体原因）
                return '登录成功 · ' + (AppState.vehModel.length > 0 ? AppState.vehModel : '已登录') +
                    '（' + (AppState.vehPlate.length > 0 ? AppState.vehPlate : '未取到车牌') + '），' +
                    '但车况拉取失败：' + this.lastStatusHint();
            }
            // 推给首页车况面板（v50：经 updateCarStatus 统一入口，顺带同步服务卡片）
            AppState.updateCarStatus(st);
            return '登录成功 · ' + statusText(st);
        }
        catch (e) {
            const msg: string = (e as BydError).message || (e as Error).message;
            Logger.add('[云] 登录失败：' + msg);
            // 失败时的最后一道诊断：把已生效的身份打出来。
            // 若身份是 000xxx → 覆盖逻辑没走到；若是 md5Hex(账号) 前 6 位 → 身份已对齐，
            // 问题在报文构造或HTTP 层。
            Logger.add('[云] 失败时身份 imeiMd5=' + this.acct.imeiMd5Of(acc) +
                ' 账号前3=' + acc.substring(0, 3));
            return '登录失败：' + msg;
        }
    }
    /**
     * 车况查询（首页车况面板 + 锁后复核 + 「刷新车况」按钮都用它）。
     * ★ 优先走官方 Dilink 主域；未登录或失败时才回退到自建基址。
     * 返回 null = 取不到，调用方要区分"未锁"和"不知道"。
     *
     * ⚠⚠ 每一处提前返回都必须留日志。原来这里是**全程静默 return null**，
     *   导致首页点「刷新车况」什么也没发生、也没任何提示，根本无从判断卡在哪一步。
     */
    async status(): Promise<CarStatus | null> {
        return this.statusInternal(false);
    }
    /**
     * ★ 2026-11-09（用户：「给回前台加 force 穿透（对齐 statusResume）」）：
     * **强制取一次真车况** —— 跳过 8s 节流、跳过 224 冷却、跳过空壳退避。
     *
     * 对齐安卓 `WebBridge.statusResume()` → `doStatus(fresh = true, force = true)`：
     * 那边的注释写得很直白 ——「熔断的初衷是拦住自动重试的自嗨，不是拦住用户本人要数据」。
     *
     * ## 为什么只给「回前台」用，不给手动刷新用
     *   安卓同样只让 `statusResume` 带 force；手动下拉走 `statusFresh()`，
     *   仍然守 `MIN_REFRESH_MS` 与熔断（否则连点下拉就成了免死金牌）。
     *   回前台是**低频且语义明确**的"我人回来了、要用车"，强刷一次风险极低。
     *
     * ## 为什么不清单飞
     *   手上已经有一个请求在飞时再发一次，只会让同一个 224 撞两遍；
     *   直接复用在途结果（`statusInternal` 里的 inflight 分支）即可。
     */
    async statusForce(): Promise<CarStatus | null> {
        return this.statusInternal(true, true);
    }
    /**
     * ★★ 2026-11-19（P0-1）：**判定用**的现拉 —— 与 `statusForce()` 同样跳过三道闸，
     * 但**不做本地权威粘滞、也不写 lastStatus/AppState**。
     *
     * 为什么必须另开一条：熄火核实（`verifyStall`）与「锁后兜底熄火」要看的是车端
     * 真实电源态。若它们读被粘滞的那份，就会把「车还 READY」读成「已熄火」，
     * 于是核实永远通过、兜底永远豁免 —— 那正是 11-14 20:14 事故的形态。
     * 粘滞只负责界面显示，判定一律读原始帧。
     */
    async statusRawForJudge(): Promise<CarStatus | null> {
        return this.statusInternal(true, true, true);
    }
    /**
     * @param isManual true = 用户主动点刷新（允许唤醒车机，节流窗口更短）；
     *                false = 后台静默轮询/守护/探针（合并并发、严守节流）
     * @param force    ★ 2026-11-09：true = 跳过**时间闸 / 224 冷却 / 空壳退避**（只给回前台用，
     *                 见 `statusForce`）。单飞仍然生效。
     * @param raw      ★ 2026-11-19（P0-1）：true = 判定通道 —— 不做 stabilize/本地权威粘滞，
     *                 且不覆盖 lastStatus（界面继续用带粘滞的版本）。见 `statusRawForJudge`。
     */
    async statusInternal(isManual: boolean, force: boolean = false, raw: boolean = false, bypass: boolean = false): Promise<CarStatus | null> {
        const now: number = Date.now();
        // ★★★ 3.06.23（用户实测：拉门云端判据 60s 窗内 40 拍只有 2 次真取数）：
        //   旧的 `bypassThrottle` 是一面**全局一次性**旗子，只在 statusOnce 里被消费一次，
        //   而且只掀掉「8s 状态闸」——**没有**碰云端扫码会话自己那条
        //   `gapMs = watchLastOk ? 120s : 300s` 的取数闸。于是"每 1.5s 查一次"实际是
        //   "每 120s 才打一次云端，其余 38 拍全读缓存"，判据等于瞎了。
        //   现在改成**显式入参** `bypass`（布防探针专用）：一次调用带上它，整条链都认。
        //   ⚠ 只绕"我们自己的节流"，**绝不绕云端 224 冷却**（那是服务端风控，越绕越糟）。
        const byp: boolean = bypass || CloudController.bypassThrottle;
        CloudController.bypassThrottle = false;
        if (byp) {
            Logger.add('[云] 布防探针取数（bypass=true，直达云端，不读缓存）');
        }
        // ── ⓪ force：先把三道闸全部作废 ──
        //   安卓 3.14.71 的做法（statusResume）：`statusBackoffUntil = 0; statusBackoffMs = 0;
        //   emptyBackoffUntil = 0` —— 连退避梯子一起归零，失败也从 30s 重新起算，
        //   不会因为"昨晚限流过"就让今早刚打开 App 的人继续等 5 分钟。
        //   日志必须留：否则事后看日志会奇怪"明明还在冷却期，怎么打了一次云"。
        if (force) {
            const wasLimited: boolean = now < this.limitedUntil;
            const wasEmpty: boolean = now < this.emptyUntil;
            const wasFail: boolean = now < this.failUntil;
            if (wasLimited || wasEmpty || wasFail) {
                Logger.add('[云] 回前台强制刷新 → 忽略' +
                    (wasLimited ? ' 224 冷却（本还剩 ' + Math.ceil((this.limitedUntil - now) / 1000) + 's）' : '') +
                    (wasEmpty ? ' 空壳退避（本还剩 ' + Math.ceil((this.emptyUntil - now) / 1000) + 's）' : '') +
                    (wasFail ? ' 失败退避（本还剩 ' + Math.ceil((this.failUntil - now) / 1000) + 's）' : '') +
                    '，强制打一次云');
            }
            this.limitedUntil = 0;
            this.limitHits = 0;
            this.coolPeekAt = 0;
            this.emptyUntil = 0;
            this.emptyBackoffMs = 0;
            this.failUntil = 0;
            this.failStreak = 0;
            // ★ 2026-11-15 P0：账号熔断也允许**强破一次**（照安卓：手动刷新/回前台可强行一试）。
            this.acct.breakLockForOneShot();
        }
        // ── ① 空壳退避（★ 2026-11-09）：车机睡着时别追着打 ──
        //   放在 224 冷却之前判：空壳是更高频、更"无害但无用"的那种失败，
        //   先拦掉它，日志里就不会出现一串"限流冷却"的误导性文案。
        //   ⚠ `byp`（拉门自动上电的布防探针）要放行，但只放行到 4 秒粒度：
        //     布防窗只有 60s、车机刚被门把手唤醒的那几秒恰恰是要抓的窗口，
        //     60s 空壳退避会把整个窗废掉；也不能完全放开（车机真睡着时 30 拍全打空）。
        if (now < this.emptyUntil) {
            if (!byp) {
                const left: number = Math.ceil((this.emptyUntil - now) / 1000);
                this.statusHint = '车机未上报数据（可能休眠），' + left + ' 秒后自动重试';
                Logger.add('[云] 空壳退避中（还剩 ' + left + 's）→ 不发请求，沿用上次车况');
                return this.cachedAsStale();
            }
            const armLeft: number = this.emptyUntil - now;
            if (armLeft > CloudController.ARM_EMPTY_GAP_MS) {
                this.emptyUntil = now + CloudController.ARM_EMPTY_GAP_MS;
                Logger.add('[云] 布防探针：空壳退避压缩到 ' +
                    (CloudController.ARM_EMPTY_GAP_MS / 1000) + 's 粒度后放行（原剩 ' +
                    Math.ceil(armLeft / 1000) + 's）');
            }
        }
        // ── ② 224 冷却期：**一个请求都不发**（★ 3.06.36 对齐安卓）──
        //   旧实现留了一条"只读车况窄缝"（peekGap 20s→120s），理由是四胶囊跟得上；
        //   但安卓 3.24.x 的 `statusBackoffUntil` 是硬熔断：窗口内除 force 外一律不发。
        //   窄缝的代价是"越撞越久"——每一条穿透都可能在续命风控窗口，
        //   而它带来的新鲜度提升，在 5s/8s 的常态闸下本来就不明显。
        if (now < this.limitedUntil) {
            const left: number = Math.ceil((this.limitedUntil - now) / 1000);
            this.statusHint = '云端限流冷却中（code=224），' + left + ' 秒后自动重试';
            Logger.add('[云] 限流冷却中（还剩 ' + left + 's）→ 不发请求，沿用上次车况' +
                (byp ? '（布防探针也不放行：真 224 是服务端风控）' : ''));
            return this.cachedAsStale();
        }
        // ── ②′ 失败退避（★ 2026-11-15 P1）：请求本身没打通（网络断/端点异常/账号被锁）──
        //   与 224 / 空壳都不同：那两种是"云端有回应但不对劲"，这里是"根本没通"。
        //   连续失败按 30s→30min 指数退，避免地库/离线时整夜 8s 一拍地白打。
        //   手动刷新与 force 一律放行（人回来了就要立刻看到真数据或真错误）。
        if (now < this.failUntil && !isManual && !force && !byp) {
            const left: number = Math.ceil((this.failUntil - now) / 1000);
            this.statusHint = '云端连续失败 ' + this.failStreak + ' 次，已退避 ' + left + ' 秒后重试';
            Logger.add('[云] 失败退避中（连续 ' + this.failStreak + ' 次，还剩 ' + left +
                's）→ 不发请求，沿用上次车况');
            return this.cachedAsStale();
        }
        // ── ③ 单飞：后台并发调用共享同一次请求 ──
        //   真机日志里同一秒成对出现的请求就死在缺这一步上。
        //   ★ 2026-11-09：force 也要复用在途请求 —— 回前台那一刻若正好有一发在飞，
        //   再发一次只会让同一个 224 撞两遍（安卓 `statusRunning` 同理，force 也不绕过）。
        if (this.inflight !== null && (!isManual || force)) {
            Logger.add('[云] 已有车况请求在途 → 复用结果，不重复打云端');
            return this.inflight;
        }
        const job: Promise<CarStatus | null> = this.statusOnce(isManual, force, raw, byp);
        if (!isManual) {
            this.inflight = job;
            try {
                return await job;
            }
            finally {
                this.inflight = null;
            }
        }
        return job;
    }
    /**
     * 控车成功 → 开一个热窗（90s）：这段时间内车况刷新粒度降到 3 秒，
     * 让卡片胶囊（已锁车/已启动/空调开）尽快与车端对齐。
     */
    markHot(): void {
        this.hotUntil = Date.now() + CloudController.HOT_WINDOW_MS;
    }
    /**
     * 上次**成功取到车况**距今多久（ms）；从未成功 = -1。
     * 给桥层判断"H5 每次轮询要不要顺带踢一次真取数"，避免 UI 白转。
     */
    fetchAgeMs(): number {
        return this.lastStatusAt > 0 ? Date.now() - this.lastStatusAt : -1;
    }
    /**
     * 最近一次**真实取到**云端车况的时刻（ms；从未取到 = 0）。
     * ★ 2026-10-24（用户「云数据在每次手动下拉界面时同步刷新」）：
     *   桥层 pushStatusToWeb 用它当 brief.fetch_ts —— 顶栏「刷新于」恢复 3.14.23
     *   设计语义（= 本次取数完成时刻）：每次真取数都会变，即使数据内容没变也能让
     *   用户看出确实刷过；静默轮询回推同一份缓存时它不变 ⇒ H5 指纹去重照常工作，
     *   不会回到"页面每秒重绘"的老问题。
     */
    lastOkAt(): number {
        return this.lastStatusAt;
    }
    /**
     * 本地乐观更新（控车成功即调）。
     *
     * ★ 2026-10-17（用户：「车辆卡片中的云在线/已锁车/已启动/空调开与云端同步慢」）：
     *   车端执行完 → TBox 上报 → 云端车况刷新，这条链本身就有 5~20 秒延迟。
     *   哪怕把请求频率提到 3 秒，点完锁车后卡片也可能十几秒还是"未锁车"。
     *   官方 App 的做法是**先按指令语义把界面切过去**，等真值回来再校正。
     *   这里同样：改 lastStatus 的对应字段（同时改缓存，避免节流窗口内旧缓存回弹），
     *   由调用方推 UI；后续 statusOnce 拿到真数据会整体覆盖，不会长期失真。
     *
     * @return 改好的副本；无缓存/该指令不影响这四个胶囊时返回 null。
     */
    applyLocalAction(action: CarAction): CarStatus | null {
        if (this.lastStatus === null)
            return null;
        const c: CarStatus = JSON.parse(JSON.stringify(this.lastStatus)) as CarStatus;
        switch (action) {
            case 'lock':
                c.locked = YES;
                break;
            case 'unlock':
                c.locked = NO;
                break;
            case 'start':
                c.engineOn = YES;
                break;
            // ★ 2026-10-20（与 H5 胶囊的熄火联动同源）：熄火 = 整车下电，空调必然关。
            //   本地先行更新顺手把 acOn 一起置 NO，点完熄火卡片当秒显示「已熄火 + 空调关」，
            //   不用等车机上报（那要 5~30 秒，期间两个胶囊会自相矛盾）。
            case 'stall':
                c.engineOn = NO;
                c.acOn = NO;
                break;
            case 'acOn':
            case 'bookingAir':
                c.acOn = YES;
                break;
            case 'acOff':
                c.acOn = NO;
                break;
            case 'window':
                c.windowClosed = YES;
                break;
            // ★ 3.06.42（对齐安卓 `CloudAckConfirm` 的窗口口径）：本地乐观更新不只翻
            //   `windowClosed`，还要把"明确开着的窗数"抬到至少 1 —— 否则卡片/胶囊按
            //   `winOpenN` 判"有没有窗开着"的地方会跟 `windowClosed` 自相矛盾。
            //   ⚠ 只有车机此前明确上报过窗位（winKnownN>0）时才动，绝不把"没上报"编成"已开"。
            case 'airVent':
                c.windowClosed = NO;
                if (c.winKnownN > 0) {
                    c.winOpenN = Math.max(c.winOpenN, 1);
                }
                break;
            case 'trunk':
                c.trunkClosed = NO;
                break;
            case 'trunkClose':
                c.trunkClosed = YES;
                break;
            default: return null; // flash / find 不改变车况字段
        }
        this.lastStatus = c;
        // ★ 记下"本地刚按指令切过"的这份状态与时刻，供 stabilize() 挡旧帧回弹
        this.hold = c;
        this.holdAt = Date.now();
        return c;
    }
    /**
     * ★★ 2026-11-19（P0-1）：锁车/解锁被确认后，把锁位钉成「本地权威」120s。
     *
     * 与 `applyLocalAction('lock')` 的区别：那条只是乐观更新 + 按 dataTime 的 hold
     * （旧帧才能拦）；本方法**不看 dataTime**，纯按时间钉住，专治「新时刻的旧内容」。
     */
    markLocalLock(locked: boolean, why: string): void {
        this.authLockVal = locked ? YES : NO;
        this.authLockAt = Date.now();
        this.authWhy = why;
        this.authLogAt = 0;
        Logger.add('[云] 本地权威粘滞：门锁=' + (locked ? '已锁' : '未锁') + '，' +
            (CloudController.LOCAL_AUTH_MS / 1000) + 's 内云端旧帧不改写（' + why + '）');
    }
    /** ★★ 2026-11-19（P0-1）：熄火被确认后，120s 内本地按「已熄火（空调关）」显示。 */
    markLocalEngineOff(why: string): void {
        this.authEngineOffAt = Date.now();
        this.authWhy = why;
        this.authLogAt = 0;
        Logger.add('[云] 本地权威粘滞：熄火=已熄火，' + (CloudController.LOCAL_AUTH_MS / 1000) +
            's 内云端旧帧不改写（' + why + '）');
    }
    /** ★★ 2026-11-19（P0-1）：关窗被确认后，120s 内本地按「车窗已关」显示。 */
    markLocalWindowClosed(why: string): void {
        this.authWindowCloseAt = Date.now();
        this.authWhy = why;
        this.authLogAt = 0;
        Logger.add('[云] 本地权威粘滞：车窗=已关，' + (CloudController.LOCAL_AUTH_MS / 1000) +
            's 内云端旧帧不改写（' + why + '）');
    }
    /** 熄火核实判定「车仍 READY」时解除熄火粘滞 —— 界面必须如实显示「启动中」。 */
    clearLocalEngineOff(why: string): void {
        if (this.authEngineOffAt === 0) {
            return;
        }
        this.authEngineOffAt = 0;
        Logger.add('[云] 本地权威粘滞解除：熄火（' + why + '）');
    }
    /** 显式解除全部本地权威（解锁、复核失败、用户手动刷新等场景）。 */
    clearLocalAuthority(why: string): void {
        if (this.authLockAt === 0 && this.authEngineOffAt === 0 && this.authWindowCloseAt === 0) {
            return;
        }
        this.authLockAt = 0;
        this.authLockVal = UNKNOWN;
        this.authEngineOffAt = 0;
        this.authWindowCloseAt = 0;
        Logger.add('[云] 本地权威粘滞已解除（' + why + '）');
    }
    /** 诊断用一行字（设置页/日志）。 */
    localAuthorityText(): string {
        const now: number = Date.now();
        const seg: string[] = [];
        if (this.authLockAt > 0 && now - this.authLockAt <= CloudController.LOCAL_AUTH_MS) {
            seg.push('门锁=' + (this.authLockVal === YES ? '已锁' : '未锁') +
                '（剩 ' + Math.round((CloudController.LOCAL_AUTH_MS - (now - this.authLockAt)) / 1000) + 's）');
        }
        if (this.authEngineOffAt > 0 && now - this.authEngineOffAt <= CloudController.LOCAL_AUTH_MS) {
            seg.push('熄火=已熄火（剩 ' +
                Math.round((CloudController.LOCAL_AUTH_MS - (now - this.authEngineOffAt)) / 1000) + 's）');
        }
        if (this.authWindowCloseAt > 0 && now - this.authWindowCloseAt <= CloudController.LOCAL_AUTH_MS) {
            seg.push('车窗=已关（剩 ' +
                Math.round((CloudController.LOCAL_AUTH_MS - (now - this.authWindowCloseAt)) / 1000) + 's）');
        }
        return seg.length > 0 ? seg.join(' / ') : '未生效';
    }
    /**
     * 把本地权威钉到这份车况上（在 `stabilize()` 末尾调用）。
     *
     * 三条解除规则见字段注释；锁位额外给蓝牙帧反证权 —— 车机 0x3D 说「未锁」
     * 且这条帧是动作 8s 之后到的，就说明真没锁上（车机答了没做），必须让帧说了算，
     * 否则会盖住「答了没锁」这种最危险的失败。
     */
    private applyLocalAuthority(s: CarStatus): CarStatus {
        const now: number = Date.now();
        let changed: string[] = [];
        if (this.authLockAt > 0) {
            const age: number = now - this.authLockAt;
            if (age > CloudController.LOCAL_AUTH_MS) {
                Logger.add('[云] 本地权威粘滞到期（门锁，' + Math.round(age / 1000) + 's）→ 恢复云端锁态');
                this.authLockAt = 0;
                this.authLockVal = UNKNOWN;
            }
            else {
                // 帧反证（最权威）：动作 8s 之后到达的新鲜帧给出相反结论 ⇒ 帧优先，撤粘滞。
                const fv: number = Frame3dProbe.freshLockFlag(20000);
                const fAge: number = Frame3dProbe.validAgeMs();
                const fAt: number = fAge >= 0 ? now - fAge : 0;
                if (fv >= 0 && fv !== this.authLockVal
                    && fAt >= this.authLockAt + CloudController.LOCAL_AUTH_FRAME_GRACE_MS) {
                    Logger.add('[云] 本地权威解除（门锁）：动作后 ' +
                        Math.round((fAt - this.authLockAt) / 1000) + 's 的蓝牙帧明确报「' +
                        (fv === YES ? '已锁' : '未锁') + '」→ 帧说了算');
                    this.authLockAt = 0;
                    this.authLockVal = UNKNOWN;
                }
                else if (s.locked !== this.authLockVal) {
                    changed.push('门锁 ' + (s.locked === YES ? '已锁' : (s.locked === NO ? '未锁' : '未知')) +
                        '→ ' + (this.authLockVal === YES ? '已锁' : '未锁'));
                    s.locked = this.authLockVal;
                }
            }
        }
        if (this.authEngineOffAt > 0) {
            const age: number = now - this.authEngineOffAt;
            if (age > CloudController.LOCAL_AUTH_MS) {
                this.authEngineOffAt = 0;
            }
            else if (s.engineOn !== NO || s.acOn !== NO) {
                changed.push('熄火/空调 → 已熄火·空调关');
                s.engineOn = NO;
                s.acOn = NO;
            }
        }
        if (this.authWindowCloseAt > 0) {
            const age: number = now - this.authWindowCloseAt;
            if (age > CloudController.LOCAL_AUTH_MS) {
                this.authWindowCloseAt = 0;
            }
            else if (s.windowClosed !== YES) {
                changed.push('车窗 → 已关');
                s.windowClosed = YES;
            }
        }
        if (changed.length > 0 && (now - this.authLogAt) >= 30000) {
            this.authLogAt = now;
            Logger.add('[云] 本地权威粘滞生效：' + changed.join('、') +
                '（' + this.localAuthorityText() + '；' + this.authWhy + '）');
        }
        return s;
    }
    /**
  
     * 防回弹。车端执行 → TBox 上报 → 云端 realtime 刷新有 5~30 秒延迟，
     * 这期间拉到的帧往往还是**本次动作之前**的状态。若不拦，刚切好的
     * 「已熄火 / 已锁车」会被旧帧打回，用户看到的就是"熄火了但界面还是已启动"。
     *
     * 判据用 dataTime（车端上报时刻，秒级）：早于本次动作时刻的帧必然不含
     * 本次动作结果 → 沿用本地已切好的字段。保护期 2 分钟；一旦收到
     * 数据时间不早于动作的帧，即视为真值，正常覆盖并解除保护。
     */
    private stabilize(s: CarStatus): CarStatus {
        // ★★ 2026-11-19（P0-1）：hold 只按 dataTime 拦旧帧（会被"新时刻的旧内容"绕过）；
        //   本地权威粘滞按**时间**兜底，两条串联，任何一条命中都不会被打回。
        return this.applyLocalAuthority(this.stabilizeHold(s));
    }
    /** 旧实现：按 dataTime 的防回弹（保留原语义，供 stabilize 串联调用）。 */
    private stabilizeHold(s: CarStatus): CarStatus {
        if (this.hold === null) {
            return s;
        }
        const age: number = Date.now() - this.holdAt;
        if (age > 120000) {
            this.hold = null;
            return s;
        }
        const dataTs: number = s.dataTime > 0 ? s.dataTime * 1000 : 0;
        if (dataTs >= this.holdAt && dataTs > 0) {
            this.hold = null; // 真值已追上动作 → 解除保护
            return s;
        }
        // dataTime 缺失（云端没给 time）时无法判断，前 45 秒按"旧帧"处理，
        // 之后认账 —— 既不长期掩盖真相，也不会刚熄火就被旧帧打回"已启动"。
        if (dataTs === 0 && age > 45000) {
            this.hold = null;
            return s;
        }
        s.engineOn = this.hold.engineOn;
        s.locked = this.hold.locked;
        s.acOn = this.hold.acOn;
        s.windowClosed = this.hold.windowClosed;
        Logger.add('[云] 车端帧早于本地动作（' +
            (dataTs > 0 ? Math.round((this.holdAt - dataTs) / 1000) + 's' : '无数据时间') +
            '）→ 暂保留本地动作状态，等下一帧校正');
        return s;
    }
    /** 上次车况的 stale 副本（冷却期/取不到时的兜底，不伪造新数据）。 */
    private cachedAsStale(): CarStatus | null {
        if (this.lastStatus === null)
            return null;
        const c: CarStatus = JSON.parse(JSON.stringify(this.lastStatus)) as CarStatus;
        c.staleFrame = true;
        return c;
    }
    /** 记一次 224：进入指数退避冷却。 */
    private noteRateLimit(why: string): void {
        this.limitHits = Math.min(this.limitHits + 1, 5);
        // 30s → 60s → 120s → 240s → 300s（封顶 5 分钟，与官方 App 的恢复节奏同量级）
        const wait: number = Math.min(30000 * Math.pow(2, this.limitHits - 1), 300000);
        this.limitedUntil = Date.now() + wait;
        Logger.add('[云] 命中限流（' + why + '，连续第 ' + this.limitHits +
            ' 次）→ 冷却 ' + Math.round(wait / 1000) + 's，期间不再请求云端');
    }
    /** 云端恢复（拿到真数据）→ 清空限流计数。 */
    private noteOk(): void {
        if (this.limitHits > 0) {
            Logger.add('[云] 云端已恢复（连续限流 ' + this.limitHits + ' 次后首次成功）');
        }
        if (this.failStreak > 0) {
            Logger.add('[云] 云端已恢复（连续失败 ' + this.failStreak + ' 次后首次成功）');
        }
        this.limitHits = 0;
        this.limitedUntil = 0;
        // ★ 2026-11-09：真数据到手 ⇒ 空壳退避也可以退休了（车机已经醒了）。
        //   不清的话，紧接着的下一次进入还会被自己 60 秒的窗口挡住，白等一拍。
        this.emptyUntil = 0;
        // ★ 3.06.36：阶梯也归零（下次空壳重新从 60s 起算）
        this.emptyBackoffMs = 0;
        // ★ 2026-11-15 P1：失败梯一并归零（下次失败从 30s 重新起算）。
        this.failStreak = 0;
        this.failUntil = 0;
    }
    /**
     * ★ 2026-11-15 P1：记一次**车况失败**（非 224、非空壳）—— 按 30s→30min 指数退避。
     *
     * ⚠ 窗口内不重设截止时刻（与 `noteEmpty` 同一条纪律）：否则每次失败都 `now + wait`，
     *   车机一恢复也拉不到 —— 会变成"永久停工"。这里只让**梯子变长**，不让窗口无限延长。
     *
     * @param why 归因（写进日志）
     */
    private noteStatusFail(why: string): void {
        const now: number = Date.now();
        this.failStreak = Math.min(this.failStreak + 1, 10);
        const wait: number = Math.min(CloudController.FAIL_BACKOFF_STEP_MS * Math.pow(2, this.failStreak - 1), CloudController.FAIL_BACKOFF_MAX_MS);
        if (now < this.failUntil) {
            return;
        }
        this.failUntil = now + wait;
        Logger.add('[云] 车况连续失败 ' + this.failStreak + ' 次（' + why + '）→ 退避 ' +
            Math.round(wait / 1000) + 's（封顶 ' +
            (CloudController.FAIL_BACKOFF_MAX_MS / 60000) + ' 分钟）');
    }
    /**
     * ★ 2026-11-09（用户：「补空壳退避 60s」）：
     * 记一次**空壳 / 无载荷** —— 60 秒内不再自动请求（对齐安卓 `emptyBackoffUntil`）。
     *
     * ⚠ 窗口**内不重设截止时刻**：车机休眠时每一拍都是空壳，
     *   若每拍都 `now + 60s`，退避会无限延长，车机中途醒了也拉不到 —— 变成"永久停工"。
     *   这里只在窗口过期后的第一次空壳才置位 ⇒ 效果精确等于「60 秒最多打一次云」。
     *
     * @param why 归因（写进日志，排障时区分"账号线空壳"和"扫码线空壳"）
     */
    private noteEmpty(why: string): void {
        const now: number = Date.now();
        if (now < this.emptyUntil) {
            return;
        }
        // ★★ 3.06.36（对齐安卓 `emptyBackoffMs = 翻倍 / 封顶 300s`）：
        //   60s → 120s → 240s → 300s，真正"越睡越久越少打"。
        this.emptyBackoffMs = this.emptyBackoffMs <= 0
            ? CloudController.EMPTY_BACKOFF_MS
            : Math.min(this.emptyBackoffMs * 2, CloudController.EMPTY_BACKOFF_MAX_MS);
        this.emptyUntil = now + this.emptyBackoffMs;
        Logger.add('[云] 车况空壳（' + why + '）→ ' + (this.emptyBackoffMs / 1000) +
            's 内不再自动请求（车机多半在休眠，追着打只会白烧唤醒配额；拿到真数据即归零）');
    }
    /**
     * 单次取车况（statusInternal 的实际执行体）。
     *
     * @param raw ★ 2026-11-19（P0-1）：判定通道 —— 跳过 stabilize/本地权威粘滞，
     *            且不覆盖 `lastStatus`（界面仍用带粘滞的版本）。见 `statusRawForJudge`。
     */
    private async statusOnce(isManual: boolean, force: boolean = false, raw: boolean = false, byp: boolean = false): Promise<CarStatus | null> {
        this.statusHint = '';
        // ★ v53：后台轮询真正加 5 分钟节流（旧代码注释声称有节流但**实现里根本没有**，
        //   结果后台定时器 + 回执 + 补核三层都在无节制打 realtime → 224 的放大器）。
        //   手动刷新(isManual=true)与**探测探针**（isManual=false 但由 execute 调，
        //   此刻刚失败过所以 lastStatusAt 是旧的）不受影响。
        //   ⚠ 探针路径不能被节流挡住，否则探测永远返回 null → 永远"限流放弃"。
        //   这里用 forceBypass 参数表达，探测路径传 true。
        //   ★ 2026-11-09：force（回前台）**不再**整块跳过时间闸（3.06.36 对齐安卓
        //   `statusResume()`：它也只清熔断/退避，仍守 MIN_REFRESH_MS 那 8 秒地板）。
        //   换句话说：force 的作用 = "把冷却窗口作废"，不是"把节流作废"。
        if (!isManual && !byp && this.lastStatusAt > 0) {
            // ★ 3.06.36：热窗 30s 内也只用 5s 粒度（与 STATUS_THROTTLE_MS 同值，见常量注释）
            const win: number = Date.now() < this.hotUntil
                ? CloudController.HOT_THROTTLE_MS : CloudController.STATUS_THROTTLE_MS;
            const gap: number = Date.now() - this.lastStatusAt;
            if (gap < win) {
                Logger.add('[云] 后台车况轮询被节流（' + Math.floor(gap / 1000) + 's < ' +
                    (win / 1000) + 's）→ 直接返回上次结果');
                return this.lastStatus;
            }
        }
        // ★ 2026-11-07（用户：「改第 3 条」）：手动刷新独立地板（安卓 MIN_REFRESH_MS 同口径）。
        //   改前手动方向整块跳过节流 = 无地板，连点几下就连撞 224 冷却，越刷越不动。
        //   地板命中 → 直接回上次结果（不空转、不撞风控），日志留痕便于排障。
        //   注意：热窗不适用于这里 —— 手动方向的地板与控车热窗解耦，避免"刚锁完车"
        //   变成连续下拉的免死金牌。
        //   ★ 3.06.36：**force 也守这道地板**（对齐安卓 statusResume 仍守 8s）。
        if (isManual && !byp &&
            this.lastStatusAt > 0 && this.lastStatus !== null) {
            const gapM: number = Date.now() - this.lastStatusAt;
            if (gapM < CloudController.MANUAL_MIN_GAP_MS) {
                Logger.add('[云] 手动刷新被最小间隔挡住（' + Math.floor(gapM / 1000) + 's < ' +
                    (CloudController.MANUAL_MIN_GAP_MS / 1000) + 's）→ 直接返回上次结果');
                return this.lastStatus;
            }
        }
        // ★ 不再先问 isLoggedIn —— 会话可能已落盘（App 重启后）或刚过期，
        //   交给 ensureSession 统一处理（含自动重登）。
        //   2026-10-17：重登失败不再抛出挡路 —— 账号通道挂了还有扫码会话兜底。
        let hasSession: boolean = false;
        try {
            hasSession = await this.ensureSession();
        }
        catch (e) {
            Logger.add('[云] 账号自动重登失败（转扫码会话通道尝试）：' + (e as Error).message);
        }
        if (hasSession) {
            // ★ v41 探针（一次性）：验证国内版 MQTT broker 下发接口是否存在
            //   （照 pyBYD 海外版 /app/emqAuth/getEmqBrokerIp）。只读、无副作用。
            this.acct.probeEmqBrokerOnce();
            try {
                let vin: string = Preferences.keyVin();
                if (vin.length === 0) {
                    // 登录后从云端车辆列表自动取回 VIN（安卓同款，见 BydLocal.resolveVinFromCloud）
                    Logger.add('[云] 本地无 VIN，从云端车辆列表取回…');
                    vin = await this.acct.resolveVin();
                    if (vin.length > 0) {
                        await Preferences.setKeyVin(vin);
                        Logger.add('[云] ✓ 已取回 VIN=' + vin.substring(0, 6) + '…(' + vin.length + '字符)');
                    }
                    else {
                        Logger.add('[云] 账号名下未取到车辆（VIN 仍为空）');
                    }
                }
                if (vin.length === 0) {
                    this.statusHint = '账号名下没有车辆，请在比亚迪App 里确认车辆已绑定并激活车联网';
                    Logger.add('[云] 车况跳过：未识别 VIN');
                }
                else {
                    // ★ 2026-11-15 P0：账号处于校验熔断期 → **一次请求都不打**（连登录也不打）。
                    //   安卓同款处置：期内只读缓存 + 提示去官方 App「忘记密码」，手动刷新才强破一次。
                    if (this.acct.inLoginBlock()) {
                        throw new BydError('login_blocked', 'status', this.acct.loginBlockText());
                    }
                    // ★ 一次性编排：realtime + 空调 + 必要时唤醒车机（见 BydAccount.fetchStatus）
                    const pack = await this.acct.fetchStatus(vin, isManual);
                    const text: string = pack.realtime;
                    if (text.length > 0) {
                        const parsed: CarStatus | null = parseRealtime(text, pack.hvac, this.lastStatus);
                        if (parsed !== null) {
                            // ★ 2026-10-17：本地刚下发的动作结果不被"动作之前的车端旧帧"打回
                            // ★★ 2026-11-19（P0-1）：raw（判定通道）跳粘滞、且不覆盖界面用的 lastStatus
                            const s: CarStatus = raw ? parsed : this.stabilize(parsed);
                            s.source = '比亚迪云';
                            // ★★ 3.06.36（用户「与安卓对齐」）：raw（判定通道）也写 lastStatus。
                            //   安卓 `CloudAckConfirm` 拿到确认用车况后是**直接推给界面**的
                            //   （「既然为了确认已经拉了一次车况，就不能只拿它做判定、把界面晾着」）。
                            //   我们此前为了避免"判定数据绕过粘滞污染界面"而把它隔离，
                            //   代价是同一份数据白拉一次、界面继续等下一拍。
                            //   现在：raw 仍然不跑 stabilize（粘滞逻辑不动），但结果进入界面缓存；
                            //   若担心旧帧回弹，下一次 statusOnce 的 stabilize 会照旧校正。
                            this.lastStatusAt = Date.now();
                            this.lastStatus = s;
                            // ★ 落盘交给 `AppStore.saveSnapshot`（它有合并式写、不会拿残缺帧削快照），
                            //   这里只负责内存缓存，避免两份写互相覆盖。
                            // 真数据到手 = 云端没在限流；空壳合并帧不算恢复。
                            if (s.staleFrame !== true) {
                                this.noteOk();
                            }
                            else {
                                // ★ 2026-11-09：合并空壳帧（车机没上报、数值沿用上一份）也进退避 ——
                                //   它看着"有数"，但那些数是旧的，继续每 8~10s 打一次毫无意义。
                                this.noteEmpty('账号线沿用旧快照');
                            }
                            return s;
                        }
                        this.statusHint = pack.woke.length > 0
                            ? '已发唤醒指令，但车机还没上报数据（车可能锁车/设防或车联网休眠），稍后再试'
                            : '云端只回了空壳数据（车机未上报）；可点「刷新车况」手动唤醒一次';
                        Logger.add('[云] 车况响应无法解析：' + text.substring(0, 160));
                        this.noteEmpty('账号线响应无载荷');
                    }
                    else {
                        this.statusHint = '云端未返回车况数据；点「刷新车况」可手动唤醒车机';
                        Logger.add('[云] 车况未取到数据（车机可能休眠/离线）');
                        this.noteEmpty('账号线未返回车况');
                    }
                }
            }
            catch (e) {
                this.statusHint = (e as Error).message;
                Logger.add('[云] 官方车况查询失败：' + (e as Error).message);
            }
        }
        else if (this.wcloud.hasSession()) {
            // ★ 2026-10-17「扫码一次全打通」：没有账号会话但有扫码会话 → watch 通道取车况。
            //   对齐安卓 WatchCloud.brief：vehicleRealTimeRequest → 轮询 vehicleRealTimeResult
            //   等车端上报（"time" 字段），statusNow 只作空调快照补充（单独调会 code=230）。
            try {
                // ★ 重新扫码成功（会话指纹变化）→ 节流立即清零，否则旧会话的失败
                //   会把新会话的首次车况请求也拦到 300s 之后（真机实锤）。
                const sk: string = this.wcloud.sessionKey();
                if (sk !== this.watchSessKey) {
                    this.watchSessKey = sk;
                    this.watchTryAt = 0;
                    this.watchLastOk = false;
                    if (this.watchDead) {
                        Logger.add('[扫码云] 检测到新扫码会话 → 解除「会话已死」停轮询');
                        WatchSessLog.add('恢复 用户重新扫码（新会话）→ 解除「会话已死」'); // ★ 2026-10-24 修复 ②
                    }
                    this.watchDead = false;
                    Logger.add('[扫码云] 检测到新扫码会话，节流已重置');
                }
                // ★ 2026-10-19：会话已死（9001/9002）→ **停止轮询**，只回上次车况 + 一句明确提示。
                //   手动刷新放行一次做自愈试探（万一其实恢复了，成功即自动解除标记）。
                if (this.watchDead) {
                    if (!isManual) {
                        this.statusHint = '扫码授权已失效，请到「账户 → 钥匙授权」重新扫码（蓝牙解锁不受影响）';
                        return this.lastStatus;
                    }
                    Logger.add('[扫码云] 手动刷新 → 试探一次已标记失效的会话');
                }
                // ★ 2026-10-24（修复 ①）：记录 watch 成功时刻，供保活心跳判断空窗。
                //   放在节流判定之后、请求之前会导致「轮询一直命中节流时 lastWatchOkAt 永不更新」，
                //   所以在**真正发起请求前**不记，成功路径统一记（见下方 wst 成功分支）。
                // ★ 2026-10-24（修复 ②）：节流命中说明上一拍刚成功过（正常续命），不重复落盘。
                // ★★★ 3.06.23（用户实测：60s 布防窗 40 拍只有 2 次真取数，间隔 121s）：
                //   就是这道闸。`bypass` 为真（布防探针）必须放行 —— 否则"每 2s 一拍"只是
                //   每 2s 读一次同一份缓存，判据永远等不到"门开"这个边沿。
                // ★★★ 3.06.36（用户「与安卓对齐」）：这道 `gapMs = 120s/300s` 的内部取数闸
                //   归零 —— 安卓没有它，只靠外层 5s/8s。`byp` 分支保留（空转无害），
                //   万一现场 224 变密，把 `WATCH_MIN_GAP_MS` 调回 30s 就恢复缓冲能力。
                const gapMs: number = CloudController.WATCH_MIN_GAP_MS;
                if (!byp && Date.now() - this.watchTryAt < gapMs) {
                    return this.lastStatus;
                }
                if (byp && Date.now() - this.watchTryAt < gapMs) {
                    Logger.add('[扫码云] 布防探针放行：绕过 ' + (gapMs / 1000) +
                        's 取数闸（距上次 ' + Math.round((Date.now() - this.watchTryAt) / 1000) + 's）');
                }
                this.watchTryAt = Date.now();
                Logger.add('[扫码云] 用扫码会话取车况（免账号密码）…');
                // ★ fix101：把「是否手动」透传下去 —— 手动刷新允许强制唤醒休眠车机，
                //   自动轮询仍受 5 分钟唤醒节流（否则车永远睡不下去）。
                const wst = await this.wcloud.brief(isManual);
                this.watchLastOk = true;
                this.lastWatchOkAt = Date.now(); // ★ 2026-10-24 修复 ①：保活心跳基准
                // ★ 3.06.13（对齐安卓）：车况取到即说明登录有效 → 清掉常驻提示条
                CloudLoginLost.clear('车况轮询');
                if (this.watchDead) {
                    this.watchDead = false;
                    WatchSessLog.add('恢复 手动试探成功，解除「会话已死」'); // ★ 2026-10-24 修复 ②
                    Logger.add('[扫码云] ✓ 试探成功 → 解除「会话已死」，恢复轮询');
                }
                // ★ 2026-10-18（「车辆 tab 车型/车牌缺失」）：车型档案跟着扫码车况路径走，
                //   不依赖 VehiclePage.aboutToAppear（真机实测该入口没跑到 watch 分支）。
                //   refreshVehProfile 自带 1h/5min TTL，重复调用不会重复打 vehicleInfo。
                this.refreshVehProfile().catch((e: Error): void => {
                    Logger.add('[扫码云] 车型档案随行刷新失败：' + e.message);
                });
                const parsed: CarStatus | null = parseRealtime(wst.realtime, wst.hvac, this.lastStatus);
                if (parsed !== null) {
                    // ★★ 2026-11-19（P0-1）：raw（判定通道）跳粘滞、且不覆盖界面用的 lastStatus
                    const s: CarStatus = raw ? parsed : this.stabilize(parsed);
                    s.source = '比亚迪云(扫码)';
                    // ★ 3.06.36：同账号线 —— 判定数据也进界面缓存（对齐安卓 CloudAckConfirm）
                    this.lastStatusAt = Date.now();
                    this.lastStatus = s;
                    // ★ 同上：落盘由 AppStore 负责
                    if (s.staleFrame !== true) {
                        this.noteOk();
                    }
                    else {
                        this.noteEmpty('扫码线沿用旧快照');
                    }
                    return s;
                }
                this.statusHint = '云端只回了空壳数据（车机未上报）；可点「刷新车况」手动唤醒一次';
                this.noteEmpty('扫码线响应无载荷');
            }
            catch (e) {
                this.watchLastOk = false;
                const msg: string = (e as Error).message;
                const dead: boolean = msg.indexOf('9001') >= 0 || msg.indexOf('9002') >= 0;
                this.statusHint = dead
                    ? '扫码授权已失效，请到「账户 → 钥匙授权」重新扫码（蓝牙解锁不受影响）'
                    : msg;
                if (dead && !this.watchDead) {
                    this.watchDead = true;
                    // ★ 3.06.13（对齐安卓 3.24.16）：登记登录失效 → 顶栏常驻提示条
                    CloudLoginLost.mark(msg);
                    // ★ 2026-10-24（修复 ②）：掉线原因落盘——hilog 环几分钟就被冲掉，
                    //   复盘「什么时候掉的、9001 还是 9002」只能靠这份文件。
                    WatchSessLog.add('死亡(' + (msg.indexOf('9001') >= 0 ? '9001 被顶' : '9002 过期') +
                        ') 车况轮询发现：' + msg.substring(0, 120));
                    // ★ 2026-11-16（对齐安卓 clearSession）：清掉落盘会话（口令保留），
                    //   之后 hasSession()=false ⇒ 重启/回前台不会再撞 9001。
                    try {
                        await this.wcloud.clearDeadSession(msg.indexOf('9001') >= 0 ? '9001 被顶' : '9002 过期');
                    }
                    catch (ee) {
                        Logger.add('[会话档] 清死会话失败：' + (ee as Error).message);
                    }
                    Logger.add('[扫码云] ✗ 会话已死（' + (msg.indexOf('9001') >= 0 ? '9001 被顶' : '9002 过期') +
                        '）→ 已清落盘会话、停止 watch 轮询，等重新扫码');
                }
                Logger.add('[扫码云] 车况查询失败：' + msg);
            }
        }
        else {
            this.statusHint = '未登录比亚迪云，请到设置页扫码授权（或填账号密码登录）';
            Logger.add('[云] 车况跳过：未登录官方云且无可用账号');
        }
        // 兜底：自建中转服务
        const relay: CarStatus | null = await this.statusViaRelay();
        if (relay === null) {
            Logger.add('[云] 车况最终为空：官方云与自建通道都没取到数据');
        }
        // ★ 2026-10-17：本次没取到真数据时，判一下是不是 224 —— 是就进冷却，
        //   否则上层（首页轮询/守护/探针）会立刻再来一轮，把风控窗口越撞越长。
        //   只认**真 224**：statusHint 带 code=224，或 15s 内任意端点确实打过 224 点
        //   （BydAccount.postTokenJson 只在 code==='224' 时打点）。
        //   ⚠ 不能把「网络繁忙」文本当判据：code=2 也带这四个字，会把普通拒受理
        //     升级成 30s 全局冷却，车况与四胶囊一起停摆。
        const hint: string = this.statusHint;
        if (hint.indexOf('code=224') >= 0 || BydAccount.sinceRateLimitedMs() < 15000) {
            this.noteRateLimit('车况查询');
        }
        else if (relay === null && this.acct.isLoggedIn() && !isManual) {
            // ★ 2026-11-15 P1：真·失败（既不是 224、也不是空壳）→ 按 30s→30min 梯退。
            //   排除三类"配置/状态类"提示：它们不是网络问题，退避救不了，只会让 UI 更晚说清原因。
            const cfg: boolean = hint.indexOf('没有车辆') >= 0
                || hint.indexOf('未登录') >= 0
                || hint.indexOf('熔断') >= 0
                || hint.indexOf('解除') >= 0;
            if (!cfg) {
                this.noteStatusFail('账号线');
            }
        }
        return relay;
    }
    /** 自建中转服务通道（仅当用户填了基址时可用）。 */
    private async statusViaRelay(): Promise<CarStatus | null> {
        if (this.base().length === 0) {
            return null;
        }
        const url = this.base() + CloudController.STATUS_PATH +
            '?vin=' + encodeURIComponent(Preferences.keyVin()) + '&ts=' + Date.now();
        try {
            const httpReq = http.createHttp();
            const resp = await httpReq.request(url, {
                method: http.RequestMethod.GET,
                header: this.headers(),
                connectTimeout: DEFAULT_TIMEOUT,
                readTimeout: DEFAULT_TIMEOUT,
            });
            httpReq.destroy();
            if (resp.responseCode !== 200) {
                Logger.add('车况查询失败：HTTP ' + resp.responseCode);
                return null;
            }
            const data = typeof resp.result === 'string' ? resp.result : '';
            const parsed = this.parseResp(data);
            return this.toStatus(parsed);
        }
        catch (e) {
            Logger.add('车况查询异常：' + (e as Error).message);
            return null;
        }
    }
    private parseResp(text: string): CloudResp {
        if (text.length === 0)
            return {};
        try {
            return JSON.parse(text) as CloudResp;
        }
        catch (e) {
            Logger.add('云端响应非 JSON：' + text.substring(0, 120));
            return {};
        }
    }
    private toStatus(r: CloudResp): CarStatus {
        const s: CarStatus = emptyStatus();
        s.updateAt = Date.now();
        s.source = '自建中转';
        const d = r.data;
        if (!d)
            return s;
        s.locked = this.tri(d.locked);
        s.doorClosed = this.tri(d.doorClosed);
        s.windowClosed = this.tri(d.windowClosed);
        s.trunkClosed = this.tri(d.trunkClosed);
        s.engineOn = this.tri(d.engineOn);
        s.acOn = this.tri(d.acOn);
        s.charging = this.tri(d.charging);
        s.chargePhase = s.charging === YES ? 'charging' : (s.charging === NO ? 'off' : 'unknown');
        s.battery = d.battery === undefined ? -1 : d.battery;
        s.rangeKm = d.rangeKm === undefined ? -1 : d.rangeKm;
        s.odometerKm = d.odometerKm === undefined ? -1 : d.odometerKm;
        return s;
    }
    /** 云端字段可能是 number / boolean / string，统一收敛成三态。 */
    private tri(v: number | boolean | string | undefined): number {
        if (v === undefined)
            return UNKNOWN;
        if (typeof v === 'boolean')
            return v ? YES : NO;
        if (typeof v === 'number')
            return v === 1 ? YES : (v === 0 ? NO : UNKNOWN);
        if (v === '1' || v === 'true')
            return YES;
        if (v === '0' || v === 'false')
            return NO;
        return UNKNOWN;
    }
}
