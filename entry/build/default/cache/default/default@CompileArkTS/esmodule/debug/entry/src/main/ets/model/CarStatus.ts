/**
 * 车况模型。
 *
 * ⚠ 字段口径严格照安卓 BydLocal.toAppBrief（权威来源），**都是顶层平铺键**：
 *   · 门锁 = leftFrontDoorLock… **全部==2** 才算已锁（2=已锁/1=未锁/0或缺失=未上报）
 *   · 车门 = leftFrontDoor…（0=关/1=开）—— **与门锁是两套独立键**，混用会导致
 *      「四个门都锁着却显示 4 扇开启」（安卓踩过这个坑）
 *   · 车窗 = leftFrontWindow… **1=已关 / 0=已开，与门锁相反**
 *   · 空调 realtime 不推，来自 /control/rc/getStatusNow 的 ac_switch
 *
 * 三态编码（boolean/null 在 ArkTS 不好用，统一用 number）：1=是 / 0=否 / -1=未知。
 * 数值型未知一律 -1，UI 显示"--"。
 */
export const UNKNOWN = -1;
export const YES = 1;
export const NO = 0;
/** 比亚迪云对"传感器没数据"会给魔法数字（温度 -129/-999），过滤掉。 */
export const SENTINEL_FILTER: number = -100;
export interface CarStatus {
    // —— 三态门类——
    locked: number; // 车门已上锁（门锁，非车门开合）
    doorClosed: number; // 四门关闭（开合，与门锁分开）
    /**
     * ★ 2026-11-07（拉门自动上电·云端判据）：**主驾驶门**单独一项。
     * 编码同 `leftFrontDoor` 官方口径：**1 = 开 / 0 = 关 / -1 = 未上报**。
     *
     * 为什么要有单独一扇门的字段：`doorClosed` 是四门聚合（任一门开就算开），
     * 拿它当「拉门」判据会把副驾/后排开门也算进来。安卓 `DoorStartWatcher` 用的是
     * `doorLeftFront`，本字段与它一一对应。
     */
    leftFrontOpen: number;
    windowClosed: number; // 车窗关闭
    /**
     * ★ 2026-10-24（用户「车况详情中的车窗状态读取云端车辆车窗状态」）：
     * 云端逐扇车窗的统计。编码照官方 BydLocal.kt 实测口径（pybyd WindowState）：
     * **1=已关 / 2=开启 / -1=未上报（按关）/ 0=未上报（不采信）**。
     * winKnownN = 逐扇明确上报（1/2）的窗数（-1 = 一扇都没明确上报）。
     */
    winKnownN: number;
    /** 明确开着的窗数（值=2；与门锁语义相反，勿按 0/1 口径解析）。 */
    winOpenN: number;
    trunkClosed: number; // 后备箱关闭
    engineOn: number; // 动力系统运行
    acOn: number; // 空调开启
    // —— 数值类（-1 = 未取到）——
    battery: number; // 电量 %
    rangeKm: number; // 纯电续航 km
    fuelPercent: number; // 油量 %
    fuelRangeKm: number; // 燃油续航 km
    odometerKm: number; // 总里程 km
    hevMileageKm: number; // HEV 里程 km
    /**
     * ★ 3.06.94（对齐安卓 3.26.260）：云端能源类型。
     *   '0' 纯电 ｜ '1' 燃油 ｜ '2' 混动 ｜ '' 未上报。
     *   安卓同名字段 `energyType`（isFuelCar/isPureEv 的第一判据），
     *   缺失时由 isPureEv 走字段兜底 —— 不许臆造默认值。
     */
    energyType: string;
    /**
     * ★ 3.06.94（对齐安卓 3.26.260）：本帧云端**是否上报过油量口径字段**
     *   （oilPercent / oilEndurance 任一在场即 1）。对应安卓 `oil_known`，
     *   仅在 energyType 缺失时作 isPureEv 的兜底判据。-1 = 未知。
     */
    oilKnown: number;
    speedKmh: number; // 车速 km/h
    /**
     * ★ 2026-10-20（用户：「车辆行驶状态刷新不及时，停车后因为车辆显示行驶状态，
     *   导致锁车指令不执行」）：**最后一次「亲眼看到车在动」的本地时刻**（epoch ms，0=从未）。
     *
     * 为什么不能只看 speedKmh：
     *   锁车判定旧代码是 `csFresh && cs.speedKmh > 3`，而 csFresh 用的是 **updateAt**
     *   （=我本地什么时候拉的接口），不是云端数据时刻。车停好熄火后车机休眠，
     *   云端接口**照样每次都成功返回**，只是把「停车前那一帧」原样再发一遍 ——
     *   于是 updateAt 永远是刚刚、speedKmh 永远是 20km/h、`>3` 恒成立 →
     *   人下车走远 10 米，自动锁车永远被「车辆行驶中」拦掉，锁车指令根本不发。
     *
     * 语义：只有**拿到一帧新鲜的、并且测到车速>3 的数据**时，才把此刻写进 movingAt。
     *   判定改成「Date.now() - movingAt < STOP_CONFIRM_MS」——即「最近 N 秒内确实看到车在动」，
     *   车真停了，movingAt 不再刷新，N 秒后自然放行锁车；陈旧帧 / 空壳帧不刷这个值。
     */
    movingAt: number;
    /** 平均能耗 —— **数值口径**（原始串里第一个数字，剥掉「/100km」「百公里」这类分母）。 */
    consume: number;
    /**
     * ★ 2026-11-07（用户：「将平均能耗数据显示与安卓版对齐」）：云端能耗**原始串**。
     *
     * 安卓 `BydLocal.toAppBrief` 把 `totalConsumption / consumption / totalConsumptionEn /
     * energyConsumption` 之一直接 `toString()` 塞进 `brief.consumption`，前端
     * `stConsume.textContent = b.consumption` **原样显示**，不做数值化、不补单位 ——
     * 唐 L DM-p 实测是 `17.9+0.0`（电耗+油耗拼串），纯电车型可能是
     * `6.7kW·h/100km`，DM-i 可能是 `(6.7度+2.6升)/百公里`。
     *
     * 鸿蒙旧实现只取 `energyConsumption` 里 `+` 前的数字并四舍五入，于是
     *   · 油耗那一段被整段丢掉（用户看到的 17.9 少了「+0.0」）
     *   · `totalConsumption` 这类别的键名一律取不到 → 显示 `--`
     * 这里保留原串，界面照安卓口径原样渲染；`consume` 仍保留给日志/其他判断用。
     * 空串 = 云端没给（界面显示 `--`，绝不编 0）。
     */
    consumeRaw: string;
    inCarTemp: number; // 座舱温度 ℃
    outCarTemp: number; // 车外温度 ℃
    acSetTemp: number; // 空调设定温度 ℃
    /**
     * ★ 3.06.94（对齐安卓 3.26.293）：官方风向档 windMode。
     *   0 关闭 / 1 吹脸 / 2 吹脸+吹脚 / 3 吹脚 / 4 吹脚+除霜 / 5 前除霜 / 6 三向全开。
     *   -1 = 未上报。安卓 brief 键 `ac_wind_mode`（getStatusNow 报文）。
     */
    acWindMode: number;
    /**
     * ★ 3.06.94（对齐安卓 3.26.293）：座椅/方向盘状态回读（与指令档位方向相反！）。
     *   seat_heat / seat_vent：1=关 2=低 3=高；sw_heat：0=无此功能 1=关 -1/2=开 3=未上报。
     *   seat_* 缺省 -1 = 未上报（真值没有负数，可安全当哨兵）；
     *   ⚠ sw_heat 真值可为 -1（开），哨兵改用 **-2 = 未上报**（swHeatText 已按此口径）。
     */
    seatHeat: number;
    seatVent: number;
    swHeat: number;
    /** ★ 3.06.94：能力位 —— 官方回读 seat_type>0 才有座椅空调功能（安卓极小板钮判据）。 */
    seatType: number;
    coolantTemp: number; // 冷却液温度 ℃
    // —— 胎压 kPa（4 轮，-1 = 未取到）——
    tireFL: number;
    tireFR: number;
    tireRL: number;
    tireRR: number;
    // —— 其他——
    /** 是否**真的在充电**。严格照安卓 toAppBrief：只有 chargeState==1 才是 true。
     *  ⚠ 旧实现写 `chargeState > 0`，于是 chargeState=15（插枪未充/充满待拔）也被算成
     *  「正在充电」——用户实测「充电状态反馈不对」的直接原因。 */
    charging: number;
    /** chargeState 原始值（0 未充 / 1 充电中 / 15 插枪…），诊断与 UI 分档用。 */
    chargeRaw: number;
    /** 充电枪是否插着（chargeGunConnectStatus==1）。 */
    chargeGun: number;
    /** 充电分档：charging / gun（插枪未充） / off / unknown —— 与安卓 charge_phase 一致。 */
    chargePhase: string;
    /** 充电功率（rate），仅 charging 时有意义。 */
    chargeRate: number;
    /** 云端充电提示（smallUiSmartChargeTips，如「正在充电中」）。 */
    chargeTip: string;
    chargeLeftMin: number; // 剩余充电分钟，-1 = 未取到
    /** powerGear 原始挡位（1=OFF / 3=READY，其余未定义）。 */
    powerGear: number;
    /** vehicleState 原始值（云端整车状态码）。 */
    vehState: number;
    online: number; // 车机在线（1 在线 / 0 离线）
    /** ★ 2026-10-17：本轮是空壳合并帧（数值沿用上一份好数据）⇒ 顶栏标「（缓存）」。 */
    staleFrame?: boolean;
    /**
     * ★★ 2026-11-15（用户「要补」·对齐安卓 `carstate.cloudStaleMs`）：
     * 本帧车端上报时刻（`dataTime`）比"这次刷新时刻"旧超过闸门值 ⇒ 判**缓存快照**，
     * **判定用途不采信**（启动态拦截 / 锁后兜底熄火都不认它），界面照常显示。
     * 与 `staleFrame` 的区别：`staleFrame` = 这一轮压根是空壳（没新数）；本字段 = 有数但是旧的。
     */
    judgeStale?: boolean;
    dataTime: number; // 云端数据时间戳（秒）
    updateAt: number; // 本地取到时间（epoch ms，0 = 从未取到）
    source: string; // 数据来源：比亚迪云 / ble / 未获取
}
export function emptyStatus(): CarStatus {
    return {
        locked: UNKNOWN,
        doorClosed: UNKNOWN,
        leftFrontOpen: UNKNOWN,
        windowClosed: UNKNOWN,
        winKnownN: -1,
        winOpenN: -1,
        trunkClosed: UNKNOWN,
        engineOn: UNKNOWN,
        acOn: UNKNOWN,
        battery: -1,
        rangeKm: -1,
        fuelPercent: -1,
        fuelRangeKm: -1,
        odometerKm: -1,
        hevMileageKm: -1,
        energyType: '',
        oilKnown: UNKNOWN,
        speedKmh: -1,
        movingAt: 0,
        consume: -1,
        consumeRaw: '',
        inCarTemp: -1,
        outCarTemp: -1,
        acSetTemp: -1,
        acWindMode: -1,
        seatHeat: -1,
        seatVent: -1,
        swHeat: -2,
        seatType: -1,
        coolantTemp: -1,
        tireFL: -1,
        tireFR: -1,
        tireRL: -1,
        tireRR: -1,
        charging: UNKNOWN,
        chargeRaw: -1,
        chargeGun: UNKNOWN,
        chargePhase: 'unknown',
        chargeRate: -1,
        chargeTip: '',
        chargeLeftMin: -1,
        powerGear: -1,
        vehState: -1,
        online: UNKNOWN,
        dataTime: 0,
        updateAt: 0,
        source: '未获取',
    };
}
/** 三态转显示文本。 */
export function triText(v: number, yesText: string, noText: string): string {
    if (v === YES)
        return yesText;
    if (v === NO)
        return noText;
    return '—';
}
/** 车况是否"有效"（至少取到过一次）。 */
export function statusValid(s: CarStatus): boolean {
    return s.updateAt > 0;
}
/**
 * ★ v53 新增：车况**新鲜度**判定。
 *
 * 为什么要单独一层：`statusValid` 只检查 updateAt>0，即"曾经取到过"，
 * 于是 **10 小时前的缓存也算有效**。v52 的 seedNearIfUnlocked 就栽在这：
 * 进程重启时读到 10 小时前的"未锁"缓存 → 立刻播种 NEAR → 随后可触发**误锁**。
 *
 * ⚠ 注意：这是本地"我什么时候取的"（updateAt），不是云端 dataTime。
 * 后者是车机上报时刻，可能因休眠而陈旧；用 updateAt 判断"我的缓存新不新"才对。
 *
 * @param maxAgeMs 最大可接受时长（ms），默认 5 分钟
 */
export function statusFresh(s: CarStatus, maxAgeMs: number = 5 * 60 * 1000): boolean {
    if (s.updateAt <= 0)
        return false;
    return (Date.now() - s.updateAt) <= maxAgeMs;
}
/**
 * ★★ 2026-11-15（用户「要补」）：这份车况**能不能用作判据**。
 *
 * 与 `statusFresh`（本地缓存有多新）不是一回事：云端会把车机停车前的旧帧一帧帧重发，
 * `updateAt` 永远是刚刚，`dataTime` 却停在 10 分钟前。安卓 `carstate.cloudStaleMs`
 * 就是拿 `dataTime` 卡这一层。这里把结论收成一个判据入口：
 *   ① 得取到过（statusValid）；
 *   ② 不是空壳合并帧（staleFrame 说明这轮压根没新数）；
 *   ③ 没过陈旧闸（judgeStale）。
 */
export function judgeUsable(s: CarStatus): boolean {
    if (!statusValid(s))
        return false;
    if (s.staleFrame === true)
        return false;
    if (s.judgeStale === true)
        return false;
    return true;
}
/** 车况年龄（秒）；从未取到返回 -1。 */
export function statusAgeSec(s: CarStatus): number {
    if (s.updateAt <= 0)
        return -1;
    return Math.floor((Date.now() - s.updateAt) / 1000);
}
/**
 * ★ fix95：车端**测量时刻**（ms），0 = 没拿到。
 *
 * 与 updateAt（我本地什么时候拉的这个接口）是两件事：车机休眠时云端会把停车前的
 * 旧帧一帧帧重发，updateAt 永远是「刚刚」，dataTime 却停在 10 分钟前。
 * 用户「胎压等数值跟官方 APP 不一致」多半就是这个：官方展示的是车端采集时刻的数据，
 * 而我们拿「拉到的时间」当车况时间，看着像实时值，其实是旧帧。
 */
export function dataTimeMs(s: CarStatus): number {
    if (s.dataTime <= 0) {
        return 0;
    }
    // 云端给秒级；个别环境给毫秒，按量级自适应
    return s.dataTime > 100000000000 ? s.dataTime : s.dataTime * 1000;
}
/** 数值型取不到时统一显示 "--"。 */
export function numOr(v: number, suffix: string): string {
    if (v < 0)
        return '--';
    return suffix.length > 0 ? Math.round(v) + suffix : '' + Math.round(v);
}
/** 车况摘要（通知 / 日志 / toast 用一行话）。 */
export function statusBrief(s: CarStatus): string {
    if (!statusValid(s))
        return '车况未知';
    const parts: string[] = [];
    parts.push(triText(s.locked, '已锁', '未锁'));
    if (s.battery >= 0)
        parts.push('电量 ' + Math.round(s.battery) + '%');
    if (s.rangeKm >= 0)
        parts.push('续航 ' + Math.round(s.rangeKm) + 'km');
    return parts.join(' · ');
}
/** Hero 卡四个大指标（照安卓 .hero-metric 的四格）。 */
export interface Metric {
    val: string;
    key: string;
    /** 单位（% / km），紧跟数值显示；无单位为空串。 */
    unit: string;
}
export function heroMetrics(s: CarStatus): Metric[] {
    const all: Metric[] = [
        { val: numOr(s.battery, ''), key: '电量', unit: s.battery < 0 ? '' : '%' },
        { val: numOr(s.rangeKm, ''), key: '纯电续航', unit: s.rangeKm < 0 ? '' : 'km' },
        { val: numOr(s.fuelPercent, ''), key: '油量', unit: s.fuelPercent < 0 ? '' : '%' },
        { val: numOr(s.fuelRangeKm, ''), key: '燃油续航', unit: s.fuelRangeKm < 0 ? '' : 'km' },
    ];
    // ★ 3.06.94（对齐安卓 3.26.260）：燃油车 hero 隐藏电量/纯电续航两枚（安卓
    //   _hmBatteryItem/_hmEvRangeItem display:none）；纯电对称隐藏油量/燃油续航
    //   （energyType 确证 '0' 才对称处理，未知能源不动，保持原样显示）。
    const t: string = energyTypeOf(s);
    return all.filter((m: Metric): boolean => {
        if (t === '1') {
            return m.key !== '电量' && m.key !== '纯电续航';
        }
        if (t === '0') {
            return m.key !== '油量' && m.key !== '燃油续航';
        }
        return true;
    });
}
/**
 * ★ 3.06.94（对齐安卓 3.26.260）：能源类型统一出口。
 * 云端 energyType 有效值 '0'纯电/'1'燃油/'2'混动 直接用；缺失返回 ''，
 * 由 isPureEv 走字段兜底（同安卓 energyTypeOf）。
 */
export function energyTypeOf(s: CarStatus): string {
    const t: string = s.energyType;
    return (t === '0' || t === '1' || t === '2') ? t : '';
}
/** 燃油车（★ 3.06.94 对齐安卓 3.26.260）：首页隐藏电量/纯电续航/纯电/HEV 里程，「能耗」改称「油耗」。 */
export function isFuelCar(s: CarStatus): boolean {
    return energyTypeOf(s) === '1';
}
/** 纯电（★ 3.06.94 对齐安卓 3.26.260）：energyType 缺失时按「无油数据且无 HEV 里程」兜底。 */
export function isPureEv(s: CarStatus): boolean {
    const t: string = energyTypeOf(s);
    if (t === '0') {
        return true;
    }
    if (t === '1' || t === '2') {
        return false;
    }
    if (s.oilKnown === YES) {
        return false;
    }
    const hasFuel: boolean = s.fuelPercent > 0 || s.fuelRangeKm > 0;
    return !hasFuel && !(s.hevMileageKm > 0);
}
/**
 * ★ 3.06.94（对齐安卓 3.26.260 ★★★）：0% 油量 + 正燃油续航 不可能是真值
 * （云端未上报油量的占位帧），不得写进缓存覆盖上次真值 —— 解析层直接归未知。
 */
export function isFuelFake(s: CarStatus): boolean {
    return s.fuelPercent === 0 && s.fuelRangeKm > 0;
}
/**
 * ★ 3.06.94（对齐安卓 3.26.293）：风向显示/选择共用同一张表。
 * 官方 windMode 0~5，6=实车「三向全开」（安卓 AC_WIND_CN 原表）。
 */
export const AC_WIND_CN: string[] = ['关闭', '吹脸', '吹脸+吹脚', '吹脚', '吹脚+除霜', '前除霜', '三向全开'];
/** 风向文案；-1/越界 = 未上报 '--'。 */
export function windText(v: number): string {
    return (v >= 0 && v < AC_WIND_CN.length) ? AC_WIND_CN[v] : '--';
}
/** 座椅加热/通风回读文案（1=关 2=低 3=高，其余未上报）。★ 3.06.94 对齐安卓 3.26.293。 */
export function seatLevelText(v: number): string {
    if (v === 1)
        return '关';
    if (v === 2)
        return '低';
    if (v === 3)
        return '高';
    return '未上报';
}
/** 方向盘加热回读文案（0=无此功能 / 1=关 / -1、2=开 / 3 或缺失=未上报）。★ 3.06.94 对齐安卓 SW_HEAT_CN。 */
export function swHeatText(v: number): string {
    if (v === 0)
        return '无此功能';
    if (v === 1)
        return '关';
    if (v === -1 || v === 2)
        return '开';
    return '未上报';
}
