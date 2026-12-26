import preferences from "@ohos:data.preferences";
import type common from "@ohos:app.ability.common";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { WatchCipher } from "@normalized:N&&&entry/src/main/ets/common/WatchCipher&";
import { CmdLogStore } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
/**
 * 配置存储（对齐安卓 CredentialManager / SharedPreferences）。
 * 凭据加密存储本版先用明文占位，正式版迁移到 Asset Store Kit / huks。
 */
const TAG = 'Preferences';
const STORE = 'qinl_store';
/** ★ 2026-11-07：一次性迁移标记（解锁确认轮数 → 1）。不带进 KEYS，避免被当成业务配置。 */
const MIGRATE_DEBOUNCE_V2 = 'mig_debounce_v2';
/**
 * ★ 2026-11-15（用户：「将媒体蓝牙抑制、车内判断（充电）合并为车内抑制」）：
 *   合并迁移标记。合并后两个方向各一个开关（incar_suppress / incar_suppress_lock），
 *   旧的两套键（无线充电 wireless_in_car + 媒体蓝牙 media_bt_suppress / _lock_suppress）
 *   不再读，首次启动按旧值推出初始态，保证升级后行为不变。
 */
const MIGRATE_INCAR_V1 = 'mig_incar_v1';
/**
 * ★ 2026-11-15 第二版（用户：「1、充电抑制后加开关…2、媒体抑制后加开关…3、将家庭 WiFi 停扫
 *   移动至车内抑制列表内…开关打开时一键抑制自动解锁/上锁」）：
 *   开关模型从"按方向"改成"按证据"—— 充电抑制 / 媒体抑制 / WiFi 抑制，每个开关同时管
 *   解锁与上锁两个方向。迁移标记见 `mig_incar_v2`。
 */
const MIGRATE_INCAR_V2 = 'mig_incar_v2';
/** ★ 3.06.11：删除「洗车/小憩模式」的一次性复位标记（见 `migrateRemoveCarWash()`）。 */
const MIGRATE_CAR_WASH_V1 = 'mig_car_wash_removed_v1';
// ★ 2026-11-15（「删除趋势解锁、常连模式、后台停采」→「彻底拆掉停扫分支 / 常连趋势的键与读代码一并删」）：
//   早先这里有一次一次性迁移 `mig_strip_v3`，把 bg_pause_* / ble_near_trend / always_conn 写关。
//   现在这些键的**读方**已全部删除（`BgScanPause` 只剩 WiFi 连接态读取，`Preferences` 不再有
//   nearTrend* / alwaysConn* getter），迁移已无对象可写 ⇒ 整段移除，标记键也不再使用。
/**
 * ★ 2026-11-16（用户：「磁力跟信标从安卓源码中移植」）：
 *   一条信标配置，字段与安卓 `InCarProbe.Bcn` 逐字对齐 ——
 *     mac   = 信标设备地址（大写比对，大小写无关）
 *     name  = 广播名（只做显示）
 *     rssi  = RSSI 门槛（dBm）。boost 档不用这个值（对齐 3.23.81：增强信标不设门槛、不参判）
 *     role  = "in"（装车内）/ "out"（装车外）
 *     mode  = "sup"（判在车内 ⇒ 抑制自动解锁/锁车）/ "boost"（只把 RSSI 喂进采样，不参判）
 */
export interface BeaconItem {
    mac: string;
    name: string;
    rssi: number;
    role: string;
    mode: string;
    /**
     * ★★★ 2026-11-25（用户：「信标 Mac 地址不固定，怎么才能固定识别」）：
     *   **广播指纹** —— 由广播载荷（iBeacon 的 UUID/Major/Minor，或 AD 结构摘要）算出的稳定身份。
     *   有些信标（如 RDL2540 这类雷达模块）每次上电换 MAC，但载荷不变；
     *   绑定后只认 MAC 的话，第二次上车就"失联"，只能重绑。有指纹后 MAC 变了照样认出。
     *   空串 = 老配置（本版之前的绑定），首次再扫到同名/同帧时自动回填。
     */
    fp?: string;
}
/**
 * 钥匙协议族判定结果（★ 3.06.04 移植 3.03.57L）。
 *
 * family：'dk'（新钥匙，.so 密文）/ 'legacy'（老钥匙，纯软件 TEA）/ ''（未定）
 * source：结论来自哪一路（扫码 / 协议号 / 凭据 / 历史台账 / 无）
 * why   ：一句话依据，界面直接显示，别让用户猜
 */
export interface KeyFamilyInfo {
    family: string;
    source: string;
    why: string;
}
// 配置键（与原 App CredentialManager 对齐）
export const KEYS = { RSSI_ENTER: 'rssi_enter',
    RSSI_EXIT: 'rssi_exit',
    RSSI_MID: 'rssi_mid',
    DEBOUNCE: 'rssi_debounce',
    // ★ 2026-10-26（对齐 1.62：「把这几个对应的设置界面做出来，有时候还需要调整」）：
    //   锁车概率窗口此前写死在 ProximityConfig.FAR_WINDOW_HITS（15/24 轮），界面无从调整。
    //   ⚠ 锁车**确认轮数**不在这里再落一个键 —— 它已有真源 adv_far_confirm_ms
    //   （蓝牙页「波形采样调整」卡的 scan.farConfirmMs），见 AdvParams.lockConfirmRounds()。
    //   两边各存一份必然打架：谁后写谁生效，另一个界面变成假开关。
    LOCK_WINDOW_HITS: 'lock_window_hits',
    CAL_ANCHOR: 'cal_anchor_rssi',
    THRESH_MANUAL_FIRST: 'thresh_manual_first',
    AUTO_NEAR: 'auto_near',
    AUTO_FAR: 'auto_far',
    LOCK_ALARM_SOUND: 'lock_alarm_sound',
    BLE_TARGET_MAC: 'ble_target_mac',
    /**
    * ★ 3.06.27：已绑定车机「真身」（广播厂商数据里的 6 字节身份，例 02:00:00:00:00:01）。
    *   车机广播地址 10~20s 换一次（RPA），真身恒定 —— 认车/换绑必须靠它，
    *   地址只当"这一次连哪一路"用。空 = 老车按地址认。
    */
    BLE_TARGET_ID: 'ble_target_id',
    BLE_TARGET_NAME: 'ble_target_name',
    /**
     * ★ 3.06.54：车型识别档位 —— `tangl`（默认，按 6 字节真身/固定地址认车）
     *   或 `denza_z9`（腾势 Z9：RPA 轮换地址，认车放宽到"任意厂商数据/服务数据指纹"）。
     *   改档不改任何既有行为，只在"这一帧没有 BYD 真身"时决定要不要启用通用指纹。
     */
    ADV_PROFILE: 'adv_profile',
    BYD_ACCOUNT: 'byd_account',
    BYD_PASSWORD: 'byd_password',
    BYD_CTRL_PIN: 'byd_ctrl_pin',
    // —— 本轮新增 ——
    CLOUD_BASE: 'cloud_base',
    KEY_TOKEN: 'key_token',
    KEY_VIN: 'key_vin',
    KEY_AUTH_AT: 'key_auth_at',
    AUTO_START: 'auto_start',
    SOUND_ON: 'sound_on',
    // ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒……音效开关不要影响振动开关」）：
    //   **故意另立一个键**，不与 sound_on 合并、也不复用它的读写。
    //   合并过一次的代价是不可逆的：用户关掉提示音（开会/哄娃）时，振动会跟着一起没，
    //   而"关声音但留振动"正是自动控车最实用的组合。见 common/Haptics.ts。
    VIBRATE_ON: 'vibrate_on',
    STATUS_POLL_SEC: 'status_poll',
    // —— 比亚迪云会话令牌（对齐安卓 BydSessionStore）——
    // ⚠ 存的是令牌不是密码：App 重启后不用重新登录，也能直接拉车况。
    //   少了这组键，用户每次重启 App 都要重新输密码点登录（实测「刷新车况」点了没反应）。
    SESSION_USER_ID: 'byd_session_user_id',
    SESSION_SIGN_TOKEN: 'byd_session_sign_token',
    SESSION_ENCRY_TOKEN: 'byd_session_encry_token',
    SESSION_SUPER_ID: 'byd_session_super_id',
    SESSION_CREATED_AT: 'byd_session_created_at',
    SESSION_IDT2: 'byd_session_idt2',
    // —— 车辆档案（照安卓 BydLocal.refreshVehicleInfo）——
    // 从 getAllListByUserId 车辆列表深搜出来的车型名/车牌，首页 Hero 卡显示。
    VEH_MODEL: 'veh_model',
    VEH_PLATE: 'veh_plate',
    VEH_INFO_AT: 'veh_info_at',
    VEH_INFO_OK: 'veh_info_ok',
    VEH_CUSTOM_IMG: 'veh_custom_img',
    // —— 外观 ——
    THEME_MODE: 'theme_mode',
    START_TAB: 'start_tab',
    // ★ 以车身反馈为准的回执（见 cloud/CmdReceipt）：
    //   开启后，受理成功的控车指令会再拉车况核对车身状态，
    //   台账里会多一段「车身反馈：…」；关闭则只记云端受理。
    RECEIPT_ON: 'receipt_on',
    /** ★ v53：结构化诊断日志开关（落 files/forensics.csv）。 */
    FORENSICS_ON: 'forensics_on',
    // —— 自定义车名（顶栏/首页 hero 卡，用户长按车名修改；空=不自定义，用云端车型名）——
    CAR_NAME: 'car_name',
    // —— 三档阈值标定（见 proximity/RssiRecorder）——
    //   实录样本按标签压缩成 "标签:值,值,值|标签:值,值" 存一条，
    //   不用JSON —— ArkTS 的 preferences 存长字符串虽可行，但自己压缩更省空间、
    //   也避免解析异常把整个标定历史丢掉。
    RSSI_CALIB: 'rssi_calib',
    // —— 控车通道偏好（见 controller/ControlChannel）——
    //   auto  = 蓝牙优先，不可用/失败自动落云端
    //   ble   = 强制蓝牙（不回落，用于验证蓝牙链路本身）
    //   cloud = 强制云端（省电/避开车机休眠，用于对照）
    // 存的是"偏好"，不是"实际用的通道" —— 实际通道由当次仲裁结果决定，
    // 台账里会写明「为什么走了这条路」，避免"我明明选了蓝牙怎么走的是云端"这种说不清的情况。
    CHANNEL_PREF: 'channel_pref',
    // —— 夜间省电（v53，2026-10-10 整晚耗电取证后新增）——
    //   夜间窗内：BLE 断连重试 8s→60s、车况轮询≥15min、连接态 RSSI 500ms→3s。
    //   白天行为零变化；时段可自选，支持跨零点（如 23:00 → 06:30）。
    NIGHT_ON: 'night_on',
    NIGHT_START: 'night_start',
    NIGHT_END: 'night_end',
    // —— 蓝牙保活节拍（2.02，长时任务 TASK_DETECTION 抽查兜底）——
    //   后台 + 未连接 + 不在车边时，每 N 秒发起一次轻量建链，保证系统每 60s
    //   的「你真在用蓝牙吗」抽查窗口里始终有本应用的 BLE 事件。
    //   关掉 = 回到纯退避（省射频，但系统抽查落空时通知卡片会被摘）。
    DOG_ON: 'dog_on',
    DOG_FEED_SEC: 'dog_feed_sec',
    // ★ v42 设备指纹（登录响应 token.imeiMd5，MQTT clientId 原料）——
    //   ASCII 副本曾单独加过，中文源漏了导致两树分叉；v53 补齐对齐。
    IMEI_MD5: 'byd_imei_md5',
    // —— 控车设置（H5 蓝牙页「控车设置」卡，2026-10-17 真机对齐安卓 WebBridge）——
    TEMP_PARK: 'temp_park',
    /* ★ 2026-11-08（用户：「增加洗车/小憩模式，打开之后所有自动指令均不下发，手动关闭后恢复」）：
       洗车/小憩模式 = **自动链全静音**。判据统一在 BleDaemon：trigger 以「自动」开头的一律不下发。
       与临时下车（TEMP_PARK）是两件事，别混：
         · 方向：临时下车只静音「离开」；洗车/小憩模式**两个方向都静音**——洗车时人绕着车走、
           水枪冲门把手、抹布蹭到把手，都会造出假的「走近/远离」，解锁和落锁都是噪声；
         · 结束：临时下车解锁成功即自动关闭；洗车/小憩模式平时**不自动关闭**（否则洗到一半
           一次"解锁成功"就把剩下的流程全放回自动下发），只有行驶 / 断链 10s 两个自愈例外。
         · 手动按钮两边都不受限（明确意图不该被模式拦）。 */
    CAR_WASH: 'car_wash',
    // ★ 2026-10-27（用户：「离开自动锁车，锁车、熄火、关窗不再受车辆行驶状态限制，直接执行」）：
    //   离开自动锁车的附加步骤（锁车恒选，不写进值里）：'off'=熄火 / 'windows'=关车窗。
    //   '' = 只锁车；缺省 'windows,off' = 三件套全做。
    LOCK_STEPS: 'lock_steps',
    LOCK_STEPS_SEEDED: 'lock_steps_seeded',
    /* ★★★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
       锁车链执行顺序，与安卓 CredentialManager.LOCK_ORDER 同名同值。
       · 'lock'（默认）= 锁车 → 熄火 → 关车窗（本版 3.16.87 起的老行为）
       · 'off'         = 熄火 → 锁车 → 关车窗
       ⚠ 关车窗永远最后一步 —— 云端关窗的前置校验要求整车已熄火，排在熄火前固定回 code=283；
         而且关窗是收尾动作，夹在中间等于把刚睡下的车又叫醒一次（安卓注释同口径）。
       脏值 / 空值一律回落 'lock'，老用户升级后不看这个设置体感不变。 */
    LOCK_ORDER: 'lock_order',
    /* ★ 2026-11-10（用户：「空调卡片中的温度设置退出后 APP 后再打开又回到 22 度」）：
       空调面板的**目标温度**（17~32，0 = 未设过）。
       为什么必须落盘：云端在熄火态下 hvac 快照不带 main_setting_temp_new ⇒
         store.status.acSetTemp 恒 -1，面板只能回落到默认 22℃。这个"用户上次选的温度"
         只存在于 @Local 里，进程一退就没了，于是每次重开都像被重置。
       ⚠ 只存面板的**用户选择**，不存车机回读值 —— 车机回读由 status.acSetTemp 走，
         两边职责不能混（混了就变成"面板覆盖真值"）。 */
    AC_SET_TEMP: 'ac_set_temp',
    //   原因：临时停车不熄火/开着空调离开是最常见的场景，硬拦等于自动锁车永远不会执行；
    //   空调开着本身也不能证明人在车内（远程空调开着、下车取快递都常见）。
    //   需要「车内有人时别锁」的用户，勾上本开关，或用更精确的「临时下车」。
    // ★ 3.16.22 趋势解锁 / 趋势跨度：★ 2026-11-15 删除（用户：「常连 / 趋势的键与读代码一并删」）。
    //   原键 `ble_near_trend` / `ble_near_trend_win` 的 getter/setter 与全部判定分支都已移除；
    //   盘里残留值不再被读，也不再写（沿用键名的历史包袱到此为止）。
    /* ★ 1.89（移植群友稳定版「锁后 3 分钟兜底熄火」+ 用户要求做成可开关/可调）：
       锁车成功 N 分钟后检查：蓝牙已断 + 车辆仍在启动 → 云端自动补一发熄火。 */
    POST_LOCK_POWER: 'ble_post_lock_power',
    POST_LOCK_POWER_MIN: 'ble_post_lock_power_min',
    /* ★ 3.16.28 常连模式 → ★ 2026-11-15 删除（用户：「常连 / 趋势的键与读代码一并删」）。
       原键 `always_conn` 的 getter/setter、扫描常驻判定、RSSI 1.5s 放宽档、断链快恢复全部移除；
       连接着但读数健康 ⇒ 一律停扫省电（与安卓默认态一致）。盘里残留值不再被读。 */
    // —— 蓝牙页「波形采样调整」卡 ——
    DIAG_MODE: 'diag_mode',
    // ★ 2026-10-27（用户：「熄火和关窗不能蓝牙直发，增加蓝牙直发」）：
    //   DK 真机标定补充表（JSON：action → {cmd,ts,note}）。蓝牙页隐藏卡「DK 码标定试验」
    //   里试验通过的码经 dkCalCommit 写进来，DkCarController.supports()/effectiveCmd()
    //   读取后放行蓝牙直发 —— 内置白名单（0x05/07/18/1a/0a）之外的唯一合法扩容口，
    //   码值必须真机验证过，**禁止手工猜测写入**（0x1a 实为开尾箱的前车之鉴）。
    DK_CAL_EXTRA: 'dk_cal_extra',
    /* ★ 媒体蓝牙抑制（安卓 3.16.12 定案；2026-10-27 曾删除，2026-11-07 晚按要求恢复）：
       判据 = **只有连接态一个布尔量**，不看信号强度、不新增任何扫描。
         开 + 已绑车机媒体蓝牙(经典 MAC) + A2DP/HFP 正连着 ⇒ 不执行自动解锁。
       ★ 键名与安卓 CredentialManager.CAR_BT_* 同口径，便于两边日志/排查互相对照。
       ⚠ 与 ble_target_mac 是**两套地址**：这里是车机经典(EDR) BD_ADDR，
         BLE 那套是车机 GATT 设备地址（dual-mode 车机两套地址不一致，绝不能混用）。 */
    MEDIA_BT_MAC: 'media_bt_mac',
    MEDIA_BT_NAME: 'media_bt_name',
    MEDIA_BT_SUPPRESS: 'media_bt_suppress',
    // ★ 2026-11-12（用户：「媒体蓝牙抑制中加一条开关，连着车机媒体就不上锁，仅抑制自动上锁」）：
    //   第二条独立开关 —— 媒体蓝牙连着时不自动**上锁**（离开方向）。
    //   与 MEDIA_BT_SUPPRESS（不解锁）**互不依赖**：只开一条就只管一个方向。
    MEDIA_BT_LOCK_SUPPRESS: 'media_bt_lock_suppress',
    /* ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
       **无线充电 = 人在车内**。判据两条同时成立才认（见 service/WirelessCharge.ts）：
         ① 系统电源报「无线充电」（`batteryInfo.pluggedType === WIRELESS`，插线不算）；
         ② 与车机的 GATT 链路已建立（手机就在车边）。
       命中 ⇒ 自动解锁、自动上锁两个方向都静默；手动按钮完全不受影响。
       一个开关管两个方向（用户原话就是"不执行自动解锁锁车"，没有分向要求）。 */
    WIRELESS_IN_CAR: 'wireless_in_car',
    /* ★ 2026-11-15（用户：「将媒体蓝牙抑制、车内判断（充电）合并为车内抑制」→ 随后
       「1、充电抑制…2、媒体抑制…3、家庭 WiFi 停扫移动至车内抑制列表…开关打开时
        一键抑制自动解锁/上锁」）：
       最终形态 = 一个功能块、三个**按证据**分的开关（充电 / 媒体 / WiFi），
       每个开关同时抑制「自动解锁」与「自动上锁」（离开链整条不执行）。
       旧键（WIRELESS_IN_CAR / MEDIA_BT_SUPPRESS / MEDIA_BT_LOCK_SUPPRESS /
       bg_pause_wifi_on，以及上一版的 incar_suppress / incar_suppress_lock）
       保留只为迁移，迁移后不再读（见 Prefs.migrateInCarSuppress）。 */
    /** 车内抑制 · 充电证据开关（无线 / USB 充电 + 车机链路 ⇒ 不自动解锁、不自动上锁）。 */
    IN_CAR_SUPPRESS_CHARGE: 'incar_suppress_charge',
    /** 车内抑制 · 媒体证据开关（还连着车机媒体蓝牙 ⇒ 不自动解锁、不自动上锁）。 */
    IN_CAR_SUPPRESS_MEDIA: 'incar_suppress_media',
    /**
     * 车内抑制 · WiFi 证据开关（手机此刻连着 WiFi ⇒ 不自动解锁、不自动上锁）。
     * ★ 2026-11-15（用户：「删除趋势解锁、常连模式、后台停采」+「彻底拆掉 `BgScanPause` 的停扫
     *   分支」）：这个开关**只**代表「车内抑制 · WiFi 证据」—— 不看名单、不看信号强度，
     *   只问"手机此刻有没有连着 WiFi"。停扫分支已从服务层整体拆除，本键与停扫再无关系。
     */
    IN_CAR_SUPPRESS_WIFI: 'incar_suppress_wifi',
    /**
     * ★ 3.06.11（用户：「wifi 抑制参考媒体抑制列表选择绑定已连接 WiFi 名称，且可以选择多个」）：
     * 绑定的 WiFi 名称名单（逗号分隔，区分大小写；空 = 未绑定 → 任一张网都抑制）。
     */
    IN_CAR_WIFI_SSIDS: 'incar_wifi_ssids',
    // —— WorkScheduler 周期自检（2026-10-25）：守护被杀后系统拉起扩展判活 → 发一键恢复通知
    SELF_HEAL_ON: 'self_heal_on',
    // —— 移植 carkey UI 所需（车况快照回填 / 胎压回填 / 日志设置）——
    TIRE_LAST: 'tire_last',
    LAST_STATUS: 'last_status',
    // ★ 2026-11-09 晚：电源位排查的配对样本（`PowerProbe`）。
    //   存的是"这一帧的页号+掩码"与"同刻云端电源"的配对，用来在线判断
    //   0x3D 的 b5 / b15 里到底有没有电源位。容量上限 300 条（约 12KB）。
    PWR_PROBE: 'pwr_probe',
    // ★ 2026-11-03：上一次**真实取到**的纯电续航（"km,电量,时刻ms"）。
    //   云端缓存帧常把 evEndurance 报成 0，云控里的「沿用上一次好值」只用内存 prev，
    //   进程一重启（或中间夹一帧全 0 空壳）就链断，续航从此恒为 "--"。
    RANGE_LAST: 'range_last',
    LOG_QUIET: 'log_quiet',
    LOG_KEEP_DAYS: 'log_keep_days',
    // ★ 2026-11-15（D2/D5 完全移植安卓）：三项跨重启状态（都在安卓 `statePrefs` 里）
    AUTO_LOCK_OK_AT: 'auto_lock_ok_at',
    LAST_CLOUD_ACTION_AT: 'last_cloud_action_at',
    LAST_REPORTED_STATE: 'last_reported_state',
    // ═══════════════ ★ 2026-11-16 控车设置四板块（参考安卓 3.24.00 源码）═══════════════
    /* 磁力（安卓 `MediaBtProbe` 的 CAR_BT_MAG_TRIG_* + `InCarProbe` 3.23.92 跳变判据）：
       判据源 = `TYPE_MAGNETIC_FIELD_UNCALIBRATED` 的原始三轴模长（**含磁铁/支架贡献**，
       不减系统 bias —— 校准值会因为系统校准"回落"，当不了判据，只做显示）。
       判据 = 最近 200ms 内读数的**峰峰值**（max-min）：硬铁偏移、车体干扰、地磁在窗口里
       都是常量，一减就没了，剩下的只有"这 200ms 里磁场变了多少"，跨手机/跨车型同一个物理含义。
       · 快碰磁铁实测跳变 800~2000 μT；手持自然转动 <100；走路 <30 ⇒ 默认 200 两侧都有 4 倍余量。 */
    MAG_TRIG_UNLOCK: 'mag_trig_unlock',
    MAG_TRIG_LOCK: 'mag_trig_lock',
    MAG_JUMP_UT: 'mag_jump_ut',
    /**
     * ★ 2026-11-22（对齐安卓 3.24.72「磁力手势的蓝牙信号门槛」`inMagTrigRssi`）：
     *   磁力手势（磁力解锁 / 磁力上锁）命中后，**还要求当前车机信号 ≥ 这个值**才执行。
     *   默认 -75、范围 -100~-40；**没样本（车机一串广播都没收到）时放行** ——
     *   没数据不否决用户的手势（安卓原注释：`磁力读数无样本时放行`）。
     *   用途：手机在家里桌上碰一下磁铁、车在楼下时，别白跑一趟控车链路。
     */
    MAG_TRIG_RSSI: 'mag_trig_rssi',
    /**
     * 吸附门槛方向（'ge' = ≥ 门槛算吸附 / 'le' = ≤ 门槛算吸附）。安卓 `K_MAG_DIR`
     * （`magDir`，默认 'ge'）。3.23.55 起 UI 已删，只保留落盘值供算法读取。
     */
    MAG_DELTA_DIR: 'mag_delta_dir',
    TEMP_JUMP_UT: 'temp_jump_ut',
    MAG_DELTA: 'mag_delta',
    MAG_TEMP_ON: 'mag_temp_on',
    TEMP_AWAY_MIN: 'temp_away_min',
    /**
     * ★ 3.06.11（用户：「临时下车执行动作参照控车设置中的离开自动锁车动作加入动作选项，
     *   这里锁车也更改为可选」）：临停离开方向的动作勾选，CSV（'lock' / 'off' / 'windows'）。
     * 默认 'lock'（= 旧口径"只上锁"）。
     */
    TEMP_PARK_ACT: 'temp_park_act',
    /* 洗车 / 小憩模式**早就有**（键 `CAR_WASH`，见文件上方 TEMP_PARK / CAR_WASH 两段注释）：
       安卓源码里没有这两项，本端自定语义 = 两个方向所有自动指令静音，行驶/断链自愈关闭。
       ★ 2026-11-16 四板块重构只是把它挪进「抑制」板块 UI，**实现一行没动**。 */
    /* 信标（安卓 `InCarProbe` 多信标判据）：
       · 车外信标优先于车内信标（能确认在车外时，别因为另一颗车内信标偶尔漏进来就误判）；
       · 增强（boost）档 3.23.81 起**不设门槛、不参判**，只把 RSSI 喂进采样曲线。 */
    BEACON_ON: 'beacon_on',
    BEACONS: 'beacons',
    CABIN_GUARD: 'cabin_guard',
    /* ═══ 微动解锁（★ 2026-11-24 从安卓 3.26.45 移植回鸿蒙）═══
       安卓口径（原设置页文案，逐条对齐）：
         · 微动方案 1 = `0x28 被动`：不发 0x10，等 0x28 帧从「未就绪」跳到真实值（门把手被碰）
           再按锁位发相反指令；
         · 微动方案 2 = `0x10 主动`：连接稳定、熄火、信号达门槛 ⇒ 发一条 0x10 点亮遥控通道
           （保持 2 分钟，到时发 0x43 退出）；按压车门把手时车机报 0x23 微动位=1 ⇒ 发相反指令；
         · 每 15s 最多动作一次；点亮后 45s 内被车机主动掐链，累计 2 次 ⇒ 判「本车不支持 0x10」
           并自动落回方案 1；
         · 微动锁车后自动关车窗（门把手按压时若判为未锁 ⇒ 锁车 + 1.5s 后 0x0C 关窗）。
       ⚠ 全部默认关：这是会**真的开门/关门**的功能，必须用户自己打开。 */
    MICRO_ON: 'micro_on',
    MICRO_SCHEME: 'micro_scheme',
    MICRO_AUTO_WIN: 'micro_auto_win',
    MICRO_RSSI_GATE: 'micro_rssi_gate',
    MICRO_NO_010: 'micro_no_010',
    /** ★ 3.06.84：一次性迁移标记 —— 旧判据（45s 窗、"没发过指令"）误置位过 micro_no_010，
     *  升级后第一次启动清掉一次，让方案 2 重新跑一遍真车验证（之后若真不支持会再次自动置位）。 */
    MICRO_010_RESET: 'micro_010_reset_v84',
    STATE_SUB_ON: 'state_sub_on',
    /* ═══ 刹车上电（★ 2026-11-25 用户：「加入刹车上电选项，指令发送 0xfa」）═══
       判据 = 0x23 主状态 i6（不允许原因）**bit3 = 0 且 i6 非 0** ⇒ 刹车踩下（安卓同解码：
       「刹车 = i6 bit3 = 0」，见 3.26.46 dex 字符串）；只认「松开→踩下」的沿，踩住不放不连发。
       指令 = **0xFA**（不是拉门上电的 0x02）—— 用户点名的码，本端不替换、不兜底。 */
    BRAKE_POWER: 'brake_power', // 刹车上电总开关，默认关（会真给车上电）
};
/** 控车通道偏好取值。 */
export const ChannelPref = {
    AUTO: 'auto',
    BLE: 'ble',
    CLOUD: 'cloud',
} as const;
class Prefs {
    private static pm: preferences.Preferences | null = null;
    private static ctx: common.Context | null = null;
    // ★ 2026-10-25：签名放宽为 common.Context —— WorkScheduler 扩展进程也要 init
    //   （createModuleContext('entry') 返回的是 Context，不是 UIAbilityContext），
    //   目的是对齐主进程的 preferences 存储目录读取 ble_target_mac 等配置。
    static init(ctx: common.Context): void {
        Prefs.ctx = ctx;
        try {
            Prefs.pm = preferences.getPreferencesSync(ctx, { name: STORE });
            //★ 清掉已下线的巴法云 MQTT 遗留键（曾用于小爱语音通道，本项目面向鸿蒙，
            //   该通道已整体移除）。留着只是死数据，但删掉能避免日后误判"配置还在"。
            Prefs.pm?.delete('bemfa_uid');
            Prefs.pm?.delete('mqtt_on');
            // ★ 2026-11-07：一次性迁移（解锁确认轮数默认值 5 → 1），必须在读完配置前跑。
            Prefs.migrateDebounceDefault();
            // ★ 2026-11-15：一次性迁移（媒体蓝牙抑制 + 车内判定（充电）→ 车内抑制）
            Prefs.migrateInCarSuppress();
            // ★ 3.06.11：洗车/小憩模式整块下线 → 存量 car_wash=true 必须强制复位，
            //   否则自动链会被一条界面上已无开关可关的偏好永久静音。
            Prefs.migrateRemoveCarWash();
            // ★ 2026-11-15：原 `migrateStripV3()`（趋势解锁 / 常连模式 / 后台停采 写关）已移除 ——
            //   那三个功能的读方全部删除后，迁移没有任何对象可写。
        }
        catch (e) {
            Logger.add(`Preferences init failed: ${(e as Error).message}`);
        }
    }
    /**
     * ★ 2026-11-07 一次性迁移：解锁确认轮数 → 1（走近提速，对齐安卓 3.15.103）。
     *
     * 为什么必须做：`getInt(KEYS.DEBOUNCE, 新默认)` 只对**盘里没有这个键**的设备生效。
     * 存量设备只要历史上任何一次走过 `setDebounceN`（含旧版设置页），盘里就躺着旧值，
     * 改默认值对它完全无效 —— 会出现"代码改了、行为没变"的假象（已实测踩到）。
     *
     * 两类旧值要纠正：
     *   · **5** = 历史默认（从未调过）；
     *   · **3** = 旧 `clampDebounceN` 的地板。真机实测：用户在设置页调到 2，
     *     界面显示 2，盘里被抬成 3 —— 凡是落在这个值上的，意图都是"往低了调"，
     *     正是本次要提速的人，所以一并纠正。
     * 其余值（2/4/6/7）不动：那是用户明确选定的，尊重。
     */
    private static migrateDebounceDefault(): void {
        if (!Prefs.pm)
            return;
        try {
            const done: boolean = Prefs.pm.getSync(MIGRATE_DEBOUNCE_V2, false) as boolean;
            if (done)
                return;
            const cur: number = Prefs.pm.getSync(KEYS.DEBOUNCE, ProximityDefaults.DEBOUNCE) as number;
            if (cur === 5 || cur === 3) {
                Prefs.putSync(KEYS.DEBOUNCE, ProximityDefaults.DEBOUNCE);
                Logger.add('[判定] 迁移：解锁确认轮数 ' + cur + ' → ' + ProximityDefaults.DEBOUNCE +
                    '（原值是历史默认/旧 clamp 地板，意图均为"更快"）');
            }
            else {
                Logger.add('[判定] 解锁确认轮数保持 ' + cur + '（用户显式设定，不迁移）');
            }
            Prefs.putSync(MIGRATE_DEBOUNCE_V2, true);
        }
        catch (e) {
            Logger.add('[判定] 解锁确认轮数迁移失败：' + (e as Error).message);
        }
    }
    /**
     * ★ 2026-11-15 一次性迁移：「媒体蓝牙抑制」+「车内判定（无线/USB 充电）」→「车内抑制」。
     *
     * 合并后只有两个开关：抑制解锁（`incar_suppress`）/ 抑制上锁（`incar_suppress_lock`）。
     * 旧值处理：
     *   · 抑制解锁 = 旧「车内判定」开关 **或** 旧「媒体蓝牙抑制」开关（任一开过就算开）；
     *   · 抑制上锁 = 旧「车内判定」开关 **或** 旧「媒体蓝牙不上锁」开关。
     * 为什么这样取：旧「车内判定」一个开关管两个方向（默认开），合并后必须把它拆成两向，
     * 否则升级瞬间用户的"已开"会变成"上锁方向关"，自动锁车突然恢复 —— 那不是用户的意思。
     * 迁移只跑一次（标记 `mig_incar_v1`）；之后用户调开关与旧键无关。
     */
    private static migrateInCarSuppress(): void {
        if (!Prefs.pm)
            return;
        try {
            // —— 第二版（按证据分三个开关，`mig_incar_v2`）——
            //   取值原则 = **忠于合并前的实际状态**，让升级那一刻行为不变：
            //     充电抑制 ← 旧「车内判定（充电）」开关（默认开）；
            //     媒体抑制 ← 旧「媒体蓝牙抑制」/「媒体蓝牙不上锁」两个开关（默认关）；
            //     WiFi 抑制 ← 旧「连家庭 WiFi 停扫」开关（默认关）。
            const done2: boolean = Prefs.pm.getSync(MIGRATE_INCAR_V2, false) as boolean;
            if (!done2) {
                const charge: boolean = Prefs.pm.getSync(KEYS.WIRELESS_IN_CAR, true) as boolean;
                const mediaU: boolean = Prefs.pm.getSync(KEYS.MEDIA_BT_SUPPRESS, false) as boolean;
                const mediaL: boolean = Prefs.pm.getSync(KEYS.MEDIA_BT_LOCK_SUPPRESS, false) as boolean;
                const wifi: boolean = Prefs.pm.getSync('bg_pause_wifi_on', false) as boolean;
                Prefs.putSync(KEYS.IN_CAR_SUPPRESS_CHARGE, charge);
                Prefs.putSync(KEYS.IN_CAR_SUPPRESS_MEDIA, mediaU || mediaL);
                Prefs.putSync(KEYS.IN_CAR_SUPPRESS_WIFI, wifi);
                Prefs.putSync(MIGRATE_INCAR_V2, true);
                Logger.add('[车内抑制] 迁移 v2：充电抑制=' + charge + ' 媒体抑制=' + (mediaU || mediaL) +
                    ' WiFi抑制=' + wifi + '（按证据分开关，两方向共用）');
            }
            // —— 第一版（按方向两个开关，`mig_incar_v1`）：只为兼容曾跑过 20:0x 那版 HAP 的设备，
            //    新装设备不会有这两个键，这里的写入随后被 v2 覆盖，无副作用。
            const done: boolean = Prefs.pm.getSync(MIGRATE_INCAR_V1, false) as boolean;
            if (!done) {
                Prefs.putSync(MIGRATE_INCAR_V1, true);
            }
        }
        catch (e) {
            Logger.add('[车内抑制] 迁移失败：' + (e as Error).message);
        }
    }
    /**
     * ★ 3.06.11 一次性迁移：删除「洗车/小憩模式」后，把存量 `car_wash` 强制写回 false。
     * 为什么必须写：开启状态下 `BleDaemon` 会把所有「自动·」指令静音，而界面上再没有开关
     * 能把它关掉 —— 升级后的用户会表现为"自动锁车/解锁全失效"，且毫无线索。
     */
    private static migrateRemoveCarWash(): void {
        if (!Prefs.pm)
            return;
        try {
            const done: boolean = Prefs.pm.getSync(MIGRATE_CAR_WASH_V1, false) as boolean;
            if (done) {
                return;
            }
            const was: boolean = Prefs.pm.getSync(KEYS.CAR_WASH, false) as boolean;
            Prefs.putSync(KEYS.CAR_WASH, false);
            Prefs.putSync(MIGRATE_CAR_WASH_V1, true);
            if (was) {
                Logger.add('[洗车/小憩] 功能已下线：存量 car_wash=true 已强制复位为 false（自动链恢复）');
            }
        }
        catch (e) {
            Logger.add('[洗车/小憩] 迁移失败：' + (e as Error).message);
        }
    }
    // getSync 声明为可能抛异常，ArkTS 要求显式处理（否则编译告警）。
    static get(key: string, def: string): string {
        if (!Prefs.pm)
            return def;
        try {
            return Prefs.pm.getSync(key, def) as string;
        }
        catch (e) {
            Logger.add(`Preferences get(${key}) failed: ${(e as Error).message}`);
            return def;
        }
    }
    static getInt(key: string, def: number): number {
        if (!Prefs.pm)
            return def;
        try {
            return Prefs.pm.getSync(key, def) as number;
        }
        catch (e) {
            Logger.add(`Preferences getInt(${key}) failed: ${(e as Error).message}`);
            return def;
        }
    }
    static getBool(key: string, def: boolean): boolean {
        if (!Prefs.pm)
            return def;
        try {
            return Prefs.pm.getSync(key, def) as boolean;
        }
        catch (e) {
            Logger.add(`Preferences getBool(${key}) failed: ${(e as Error).message}`);
            return def;
        }
    }
    static async put(key: string, val: string | number | boolean): Promise<void> {
        if (!Prefs.pm)
            return;
        try {
            await Prefs.pm.put(key, val);
            await Prefs.pm.flush();
        }
        catch (e) {
            Logger.add(`Preferences put failed: ${(e as Error).message}`);
        }
    }
    /** ★ 移植 carkey：同步写（App 被杀时异步 put 常来不及落盘，车况快照等缓存必须同步）。 */
    static putSync(key: string, val: string | number | boolean): void {
        if (!Prefs.pm)
            return;
        try {
            Prefs.pm.putSync(key, val);
            Prefs.pm.flush();
        }
        catch (e) {
            Logger.add(`Preferences putSync failed: ${(e as Error).message}`);
        }
    }
}
export class Preferences {
    static init = Prefs.init;
    static get(key: string, def: string): string { return Prefs.get(key, def); }
    static getInt(key: string, def: number): number { return Prefs.getInt(key, def); }
    static getBool(key: string, def: boolean): boolean { return Prefs.getBool(key, def); }
    static put(key: string, val: string | number | boolean): Promise<void> { return Prefs.put(key, val); }
    /** ★ 3.06.23：同步落盘（用户改设置后 App 被立刻回收时，异步 put 的 flush 未必赶到）。 */
    static putSync(key: string, val: string | number | boolean): void { Prefs.putSync(key, val); }
    // —— 便捷封装 ——
    static bleTargetMac(): string { return Prefs.get(KEYS.BLE_TARGET_MAC, '').trim(); }
    static setBleTargetMac(mac: string): Promise<void> { return Prefs.put(KEYS.BLE_TARGET_MAC, mac); }
    /** ★ 3.06.27：同步写（扫描回调里当场改"这一次连哪一路"，必须立刻可见，异步写会慢一帧）。 */
    static setBleTargetMacSync(mac: string): void { Prefs.putSync(KEYS.BLE_TARGET_MAC, mac); }
    /** 已绑定车机真身（厂商数据 6 字节身份；空 = 老车按地址认）。 */
    static bleTargetId(): string { return Prefs.get(KEYS.BLE_TARGET_ID, '').trim(); }
    static setBleTargetId(id: string): Promise<void> { return Prefs.put(KEYS.BLE_TARGET_ID, id); }
    static setBleTargetIdSync(id: string): void { Prefs.putSync(KEYS.BLE_TARGET_ID, id); }
    static bleTargetName(): string { return Prefs.get(KEYS.BLE_TARGET_NAME, '').trim(); }
    static setBleTargetName(name: string): Promise<void> { return Prefs.put(KEYS.BLE_TARGET_NAME, name); }
    /** ★ 3.06.54：车型识别档（`tangl` 默认 / `denza_z9`）。 */
    static advProfile(): string {
        const v: string = Prefs.get(KEYS.ADV_PROFILE, '').trim();
        return v.length > 0 ? v : 'tangl';
    }
    static setAdvProfile(v: string): void { Prefs.putSync(KEYS.ADV_PROFILE, v); }
    static enterThreshold(): number { return Prefs.getInt(KEYS.RSSI_ENTER, ProximityDefaults.ENTER); }
    static exitThreshold(): number { return Prefs.getInt(KEYS.RSSI_EXIT, ProximityDefaults.EXIT); }
    /**
     * ★ 2026-10-17：示波器上长按拖阈值线（H5 `setRssiEnter` / `setRssiExit`）。
     * 与设置页滑条共用同一对存储键，写完全局立即生效（引擎每轮从 resolveThresholds 读）。
     * 取值范围按安卓习惯钳在 -100 ~ -30，并保证 enter > exit（否则迟滞环反向，判定会来回抖）。
     */
    static setEnterThreshold(v: number): Promise<void> {
        const n: number = Math.round(Math.min(-30, Math.max(-100, v)));
        return Prefs.put(KEYS.RSSI_ENTER, n);
    }
    static setExitThreshold(v: number): Promise<void> {
        const n: number = Math.round(Math.min(-30, Math.max(-100, v)));
        return Prefs.put(KEYS.RSSI_EXIT, n);
    }
    /** 息屏取样本（对齐安卓 DIAG_MODE_KEY）：开 = 息屏/后台也持续高频采样。 */
    static diagMode(): boolean { return Prefs.getBool(KEYS.DIAG_MODE, false); }
    static setDiagMode(on: boolean): Promise<void> { return Prefs.put(KEYS.DIAG_MODE, on); }
    /** 中间档参考线：只用于距离尺显示"中"的位置与标定建议，不参与解锁/锁车判定。 */
    static midThreshold(): number { return Prefs.getInt(KEYS.RSSI_MID, ProximityDefaults.MID); }
    static debounceN(): number { return Math.max(1, Prefs.getInt(KEYS.DEBOUNCE, ProximityDefaults.DEBOUNCE)); }
    /**
     * ★ 2026-10-26：单独保存解锁确认轮数（3~7），不再连带改阈值。
     * 旧入口只有 setThresholds / setThresholdsAll（三档一起写），调轮数会顺带把
     * enter/exit 覆盖成调用方传的值 —— 设置页只想改轮数时没法安全落盘。
     */
    /**
     * ★ 2026-11-07：下限 3 → **1**。
     *   旧实现 `max(3, ...)` 与设置页滑杆的 `min:1` 打架 —— UI 显示 2、盘里存的却是 3，
     *   用户把「解锁确认轮数」调到 2 永远不生效（且界面回显与实际不符）。
     *   v54 语义：1 轮 = 本帧 EMA 达标即判近，等价安卓的「单帧命中」。
     */
    static clampDebounceN(v: number): number {
        return Math.min(7, Math.max(1, Math.round(v)));
    }
    static setDebounceN(v: number): Promise<void> {
        return Prefs.put(KEYS.DEBOUNCE, Preferences.clampDebounceN(v));
    }
    /**
     * ★ 2026-10-26：锁车概率窗口（10~20，默认 15）。
     * 24 轮窗口内命中这么多轮即判「远离」（与「连续 3 轮快速兜底」是 OR 关系）。
     * 调小更灵敏、调大更稳；引擎每轮读一次，改完立即生效。
     */
    static lockWindowHits(): number {
        const v: number = Prefs.getInt(KEYS.LOCK_WINDOW_HITS, 15);
        return Preferences.clampLockWindowHits(v);
    }
    static clampLockWindowHits(v: number): number {
        return Math.min(20, Math.max(10, Math.round(v)));
    }
    static setLockWindowHits(v: number): Promise<void> {
        return Prefs.put(KEYS.LOCK_WINDOW_HITS, Preferences.clampLockWindowHits(v));
    }
    // —— 三档标定样本（落盘，重启不丢）——
    static calibRaw(): string { return Prefs.get(KEYS.RSSI_CALIB, ''); }
    static setCalibRaw(v: string): Promise<void> { return Prefs.put(KEYS.RSSI_CALIB, v); }
    static autoNearEnabled(): boolean { return Prefs.getBool(KEYS.AUTO_NEAR, true); }
    static autoFarEnabled(): boolean { return Prefs.getBool(KEYS.AUTO_FAR, true); }
    /**
     * ★ 2026-10-27（用户：「删除断连 30s 自动锁车设置项」）：开关与背后的断连锁车触发
     * 已整体删除。离开自动锁车只剩「RSSI 判远」一条触发路径
     * （概率窗口 + 连续 N 轮，见 ProximityEngine），断连本身不再排锁车。
     * 历史键 disc_lock_30s 不再读取，旧值残留无副作用。
     */
    static lockAlarmSoundEnabled(): boolean { return Prefs.getBool(KEYS.LOCK_ALARM_SOUND, true); }
    static setAutoNear(on: boolean): Promise<void> { return Prefs.put(KEYS.AUTO_NEAR, on); }
    static setAutoFar(on: boolean): Promise<void> { return Prefs.put(KEYS.AUTO_FAR, on); }
    static setLockAlarmSound(on: boolean): Promise<void> { return Prefs.put(KEYS.LOCK_ALARM_SOUND, on); }
    // —— 离开自动锁车三件套（锁车必选 + 熄火 + 关车窗）——
    /** 三件套默认值：锁车 + 熄火 + 关车窗（用户 2026-10-27 定稿）。 */
    static readonly DEFAULT_LOCK_STEPS: string = 'windows,off';
    /**
     * 离开自动锁车的附加步骤（逗号分隔，不含恒选的 lock）：'off'=熄火 / 'windows'=关车窗。
     * '' = 只锁车（两个复选框都取消）。
     * 历史脏值（'ac_off' / 重复项 / 未知项）一律丢弃 —— 旧版曾有「发关空调来断电」的
     * 熄火候选，用户已明确不要那条路，读到也不许再执行。
     */
    static lockStepsSel(): string {
        return Preferences.normalizeLockSteps(Prefs.get(KEYS.LOCK_STEPS, Preferences.DEFAULT_LOCK_STEPS));
    }
    static setLockStepsSel(v: string): Promise<void> {
        return Prefs.put(KEYS.LOCK_STEPS, Preferences.normalizeLockSteps(v));
    }
    /** 是否勾了任何附加步骤（false = 只锁车）。 */
    static lockChainActive(): boolean { return Preferences.lockStepsSel().length > 0; }
    /**
     * ★ 2026-11-16（用户：「参考安卓在锁车动作中加一个执行顺序」）：
     * 锁车链的执行顺序，取值只能是 'lock'（默认，先锁车）/ 'off'（先熄火）。
     * 读点：BleDaemon.runLeaveLockChain 开头；写点：BleView「锁车动作」卡的顺序胶囊。
     */
    static lockOrder(): string {
        const v: string = Prefs.get(KEYS.LOCK_ORDER, 'lock').trim().toLowerCase();
        return v === 'off' ? 'off' : 'lock';
    }
    static setLockOrder(v: string): Promise<void> {
        return Prefs.put(KEYS.LOCK_ORDER, v.trim().toLowerCase() === 'off' ? 'off' : 'lock');
    }
    /** 空调面板的刻度范围（与云端 mainSettingTemp 一致：刻度 = 温度 − 16）。 */
    static readonly AC_TEMP_MIN: number = 17;
    static readonly AC_TEMP_MAX: number = 32;
    /**
     * ★ 2026-11-10：上次在空调面板选的温度（0 = 从未设过，调用方自行回落默认值）。
     *
     * 只服务「用户上一次的选择」，与车机回读的 `CarStatus.acSetTemp` 是两回事：
     * 后者熄火态恒为 -1（云端 hvac 不带 main_setting_temp_new），拿它当唯一来源
     * 就会每次重开 App 都显示 22℃。越界/脏值一律当未设过。
     */
    static acSetTemp(): number {
        // ⚠ 用字符串存取 + parseInt，不用 getInt：盘里数值键的序列化类型不统一
        //   （实测有用 <string> 的、也有 <double> 的），getInt 遇到类型不符会**静默**
        //   返回默认值 —— 那就又回到"每次重开都是 22℃"，而且没有任何报错可查。
        const raw: string = Prefs.get(KEYS.AC_SET_TEMP, '');
        if (raw.length === 0) {
            return 0;
        }
        const v: number = parseInt(raw, 10);
        if (!isFinite(v) || v < Preferences.AC_TEMP_MIN || v > Preferences.AC_TEMP_MAX) {
            return 0;
        }
        return v;
    }
    /** 记住面板温度（只写合法值；越界直接忽略，不污染盘）。 */
    static setAcSetTemp(v: number): Promise<void> {
        if (!isFinite(v) || v < Preferences.AC_TEMP_MIN || v > Preferences.AC_TEMP_MAX) {
            return Promise.resolve();
        }
        return Prefs.put(KEYS.AC_SET_TEMP, String(Math.round(v)));
    }
    private static normalizeLockSteps(v: string): string {
        const parts: string[] = (v || '').split(',').map((s: string): string => s.trim());
        const keep: string[] = [];
        for (const p of parts) {
            if ((p === 'off' || p === 'windows') && keep.indexOf(p) < 0) {
                keep.push(p);
            }
        }
        return keep.join(',');
    }
    /**
     * ★ 2026-10-27：三件套默认值的**一次性播种**。
     *
     * 为什么需要：1.62 曾按用户要求把「锁车动作」整块删掉，设备上 `lock_steps`
     * 可能残留空串（= 只锁车）。升级到本版本后若不处理，用户会看到"功能回来了
     * 但熄火/关窗不执行"。这里只在**从未播种过**时把默认值补上，之后用户的
     * 勾选永远优先（取消勾选后不会再被覆盖回来）。
     */
    static async seedLockStepsOnce(): Promise<void> {
        if (Prefs.getBool(KEYS.LOCK_STEPS_SEEDED, false)) {
            return;
        }
        const cur: string = Prefs.get(KEYS.LOCK_STEPS, '');
        if (cur.length === 0) {
            await Prefs.put(KEYS.LOCK_STEPS, Preferences.DEFAULT_LOCK_STEPS);
            Logger.add('[设置] 锁车动作一次性播种为「熄火 + 关车窗」（此前为空/缺失 = 只锁车）');
        }
        await Prefs.put(KEYS.LOCK_STEPS_SEEDED, true);
    }
    // —— 控车设置：临时下车——
    /**
     * 临时下车开关（默认关）—— **一次性·离开只上锁** 模式（2026-11-14 定稿）。
     *
     *   开 = 人离开时**只执行上锁**，跳过熄火 / 关车窗（「锁车动作」勾选里有的也跳过，
     *        台账会把被跳过的步骤记成「熄火√临时下车…只锁车跳过」，不会写成没勾选）；
     *        走近照常自动解锁（完全不受影响），**解锁成功后开关自动关闭**，回到普通模式；
     *        关闭后 90s 内若再判离开，仍按"只上锁"处理（防刚回来就被熄火/关窗）。
     *   演进：3.16.29「未熄火则整条不执行」→ 2026-11-03「只上锁、跳过熄火/关窗」
     *        → 2026-11-07「整条不执行（连上锁也不要）」→ 2026-11-14（本次）回到
     *          「只上锁」：车至少落锁（不裸放），但不熄火、不关窗（车内有人/还要取物）。
     *   写入请走 SettingsBus.setTempPark（需要广播给 UI）。
     */
    static tempParkEnabled(): boolean { return Prefs.getBool(KEYS.TEMP_PARK, false); }
    static setTempPark(on: boolean): Promise<void> { return Prefs.put(KEYS.TEMP_PARK, on); }
    // —— 微动解锁（★ 2026-11-24 移植安卓 3.26.45）——
    static microOn(): boolean { return Prefs.getBool(KEYS.MICRO_ON, false); }
    static setMicroOn(on: boolean): Promise<void> { return Prefs.put(KEYS.MICRO_ON, on); }
    /** 方案：1 = 0x28 被动 / 2 = 0x10 主动。脏值一律按 1（被动最保守）。 */
    static microScheme(): number {
        const v: number = Prefs.getInt(KEYS.MICRO_SCHEME, 1);
        return (v === 2 && !Preferences.microNo010()) ? 2 : 1;
    }
    static setMicroScheme(v: number): Promise<void> { return Prefs.put(KEYS.MICRO_SCHEME, v === 2 ? 2 : 1); }
    static microAutoWin(): boolean { return Prefs.getBool(KEYS.MICRO_AUTO_WIN, true); }
    static setMicroAutoWin(on: boolean): Promise<void> { return Prefs.put(KEYS.MICRO_AUTO_WIN, on); }
    /** 遥控通道点亮门槛（dBm）。越界值夹到 -90~-40，避免手输 0 变成"永远点亮"。 */
    static microRssiGate(): number {
        const v: number = Prefs.getInt(KEYS.MICRO_RSSI_GATE, -55);
        if (v > -40) {
            return -40;
        }
        if (v < -90) {
            return -90;
        }
        return v;
    }
    static setMicroRssiGate(v: number): Promise<void> { return Prefs.put(KEYS.MICRO_RSSI_GATE, Preferences.microRssiGateOf(v)); }
    private static microRssiGateOf(v: number): number {
        const n: number = Math.round(v);
        if (n > -40) {
            return -40;
        }
        if (n < -90) {
            return -90;
        }
        return n;
    }
    /** 0x10 未获受理（自动置位后方案 2 不可选）。★ 3.06.84 起判据改为「有受理凭据就不算」，文案同步。 */
    static microNo010(): boolean { return Prefs.getBool(KEYS.MICRO_NO_010, false); }
    static setMicroNo010(on: boolean): Promise<void> { return Prefs.put(KEYS.MICRO_NO_010, on); }
    /** ★ 3.06.84 一次性迁移：是否已经清过一次旧判据误置位。 */
    static micro010ResetDone(): boolean { return Prefs.getBool(KEYS.MICRO_010_RESET, false); }
    static setMicro010ResetDone(on: boolean): Promise<void> { return Prefs.put(KEYS.MICRO_010_RESET, on); }
    /** 车况状态帧订阅（0x23/0x32/0x36/0x28，0x28 自 3.06.82 起恒定订阅=档位主源）。默认开，对齐安卓。 */
    static stateSubOn(): boolean { return Prefs.getBool(KEYS.STATE_SUB_ON, true); }
    static setStateSubOn(on: boolean): Promise<void> { return Prefs.put(KEYS.STATE_SUB_ON, on); }
    // —— 刹车上电（0xFA，2026-11-25）——
    static brakePowerOn(): boolean { return Prefs.getBool(KEYS.BRAKE_POWER, false); }
    static setBrakePowerOn(on: boolean): Promise<void> { return Prefs.put(KEYS.BRAKE_POWER, on); }
    // —— 控车设置：洗车/小憩模式（2026-11-08 新增）——
    /**
     * ★ 2026-11-13（用户：「加无线充电判断人在车内车外功能，人在车内时不执行自动解锁锁车」）：
     * 「人在车内」判定开关（无线充电 + 车机链路）。**默认开** —— 这是用户明确要的行为，
     * 而且判据是两条物理事实的合取（不是单看充电），误判代价见 WirelessCharge 文件头。
     */
    static wirelessInCarEnabled(): boolean { return Prefs.getBool(KEYS.WIRELESS_IN_CAR, true); }
    static setWirelessInCar(on: boolean): Promise<void> { return Prefs.put(KEYS.WIRELESS_IN_CAR, on); }
    // —— 洗车 / 小憩模式（一次性·手动开关，写入走 SettingsBus.setCarWash 以便广播 UI）——
    /**
     * 洗车 / 小憩模式（默认关）：开 = 所有**自动**指令静音（不解锁、不上锁、不熄火、不关窗、
     * 不布防拉门上电），手动控车不受影响。两个自愈（行驶证据 / 断链 10s）会自动把它关掉。
     */
    static carWashEnabled(): boolean { return Prefs.getBool(KEYS.CAR_WASH, false); }
    static setCarWash(on: boolean): Promise<void> { return Prefs.put(KEYS.CAR_WASH, on); }
    // —— 锁后兜底熄火（移植群友稳定版 + 用户「设置里加开关、N 分钟可调」）——
    /** 锁后兜底熄火开关（默认关）：锁车成功 N 分钟后蓝牙已断且车仍启动 → 云端补熄火。 */
    static postLockPowerEnabled(): boolean { return Prefs.getBool(KEYS.POST_LOCK_POWER, false); }
    static setPostLockPower(on: boolean): Promise<void> { return Prefs.put(KEYS.POST_LOCK_POWER, on); }
    /** 兜底检查延迟（分钟）；默认 3，夹在 1~30。 */
    static postLockPowerMin(): number {
        const n: number = Prefs.getInt(KEYS.POST_LOCK_POWER_MIN, 3);
        return n < 1 ? 1 : (n > 30 ? 30 : n);
    }
    static setPostLockPowerMin(min: number): Promise<void> {
        const n: number = min < 1 ? 1 : (min > 30 ? 30 : min);
        return Prefs.put(KEYS.POST_LOCK_POWER_MIN, n);
    }
    // —— 媒体（经典）蓝牙绑定信息（供「车内抑制 · 媒体证据」显示与判据用）——
    /** 已绑定的车机**媒体（经典）蓝牙** MAC，统一大写、空 = 未绑定。 */
    static mediaBtMac(): string { return Prefs.get(KEYS.MEDIA_BT_MAC, '').trim().toUpperCase(); }
    /** 已绑定车机媒体蓝牙的显示名（仅展示用，可空）。 */
    static mediaBtName(): string { return Prefs.get(KEYS.MEDIA_BT_NAME, '').trim(); }
    /**
     * 旧「媒体蓝牙抑制」两个开关（`media_bt_suppress` / `media_bt_lock_suppress`）：
     * ★ 2026-11-15 起判据统一走 `incar_suppress_media`（车内抑制 · 媒体证据），
     *   这两个键只剩 `migrateInCarSuppress()` 读取，这里不再提供 getter/setter。
     */
    // ★ 2026-11-15（用户：「将媒体蓝牙抑制、车内判断（充电）合并为车内抑制」）：
    //   两个方向各一个开关，判据由 MediaBtProbe（媒体蓝牙连接态）与 WirelessCharge
    //   （车内充电 + 链路）各自提供，调用点按方向取用。
    //   ⚠ 这两个键由 `migrateInCarSuppress()` 在 init 里首次写入；getBool 的默认值只
    //     在"迁移失败/迁移前被读到"时兜底，取与旧行为一致的开。
    /** 车内抑制 · 充电证据开关（默认开：合并前「车内判定（充电）」就是开的）。 */
    static inCarSuppressChargeEnabled(): boolean {
        return Prefs.getBool(KEYS.IN_CAR_SUPPRESS_CHARGE, true);
    }
    static setInCarSuppressCharge(on: boolean): Promise<void> {
        return Prefs.put(KEYS.IN_CAR_SUPPRESS_CHARGE, on);
    }
    /** 车内抑制 · 媒体证据开关（默认关：合并前「媒体蓝牙抑制」是关的）。 */
    static inCarSuppressMediaEnabled(): boolean {
        return Prefs.getBool(KEYS.IN_CAR_SUPPRESS_MEDIA, false);
    }
    static setInCarSuppressMedia(on: boolean): Promise<void> {
        return Prefs.put(KEYS.IN_CAR_SUPPRESS_MEDIA, on);
    }
    /** 车内抑制 · WiFi 证据开关（只看手机有没有连着 WiFi；与「停扫」早已无关）。 */
    static inCarSuppressWifiEnabled(): boolean {
        // ⚠ 这个键历史上被两种写法写过：`Preferences.put(bool)` 落成 <bool>，
        //   而 BgScanPause 旧口径写成字符串 '1'/'0'（真机盘上实测两种都出现过）。
        //   `getBool` 把 '0' 也当"非空"返回 true —— 所以先按字符串判一次，再退回 getBool。
        const s: string = Prefs.get(KEYS.IN_CAR_SUPPRESS_WIFI, '');
        if (s === '1' || s === 'true') {
            return true;
        }
        if (s === '0' || s === 'false') {
            return false;
        }
        return Prefs.getBool(KEYS.IN_CAR_SUPPRESS_WIFI, false);
    }
    static setInCarSuppressWifi(on: boolean): Promise<void> {
        return Prefs.put(KEYS.IN_CAR_SUPPRESS_WIFI, on);
    }
    /**
     * ★ 3.06.11：WiFi 抑制的绑定名单（SSID 列表；空数组 = 未绑定 = 任一张网都抑制）。
     * 取值一律 trim + 去重，脏值（空串）直接丢弃；不 trim 会让「家里WiFi 」这种带空格的项永不命中。
     */
    static inCarWifiSsids(): string[] {
        const raw: string = Prefs.get(KEYS.IN_CAR_WIFI_SSIDS, '');
        if (raw.length === 0) {
            return [];
        }
        const out: string[] = [];
        for (const part of raw.split(',')) {
            const s: string = part.trim();
            if (s.length > 0 && out.indexOf(s) < 0) {
                out.push(s);
            }
        }
        return out;
    }
    static setInCarWifiSsids(list: string[]): Promise<void> {
        const clean: string[] = [];
        for (const it of list) {
            const s: string = (it || '').trim();
            if (s.length > 0 && clean.indexOf(s) < 0) {
                clean.push(s);
            }
        }
        return Prefs.put(KEYS.IN_CAR_WIFI_SSIDS, clean.join(','));
    }
    /** 加入 / 移除一个 SSID（已存在 ⇒ 移除），返回操作后的名单。 */
    static toggleInCarWifiSsid(ssid: string): Promise<string[]> {
        const s: string = (ssid || '').trim();
        const cur: string[] = Preferences.inCarWifiSsids();
        if (s.length === 0) {
            return Promise.resolve(cur);
        }
        const idx: number = cur.indexOf(s);
        if (idx >= 0) {
            cur.splice(idx, 1);
        }
        else {
            cur.push(s);
        }
        return Preferences.setInCarWifiSsids(cur).then((): string[] => cur);
    }
    // —— 临时下车：离开方向的动作勾选 ——
    /**
     * 首次使用（从未写过这个键）的默认值 = 只上锁（与 3.06.11 之前的行为完全一致）。
     * ⚠ 与"用户手动全不勾"是两件事：后者会显式落盘成空串，含义是**离开方向什么都不执行**。
     */
    static readonly DEFAULT_TEMP_PARK_ACT: string = 'lock';
    /**
     * 临停动作的合法集合（顺序固定，写进 CSV 的顺序也按这个来）。
     * ★ 3.06.12（用户：「临时下车执行动作按照勾选动作执行，不勾选则什么都不执行」）：
     *   全不勾 ⇒ 返回空串（不再回落 'lock'）—— 空串是合法取值，代表"一次都不发"。
     */
    static normalizeTempParkAct(v: string): string {
        const parts: string[] = (v || '').split(',');
        const out: string[] = [];
        for (const k of ['lock', 'off', 'windows']) {
            for (const p of parts) {
                if (p.trim() === k && out.indexOf(k) < 0) {
                    out.push(k);
                }
            }
        }
        return out.join(',');
    }
    /** 临停动作（'lock' 可勾可去；'off'=熄火 / 'windows'=关车窗）；空数组 = 什么都不执行。 */
    static tempParkActions(): string[] {
        const v: string = Preferences.normalizeTempParkAct(Prefs.get(KEYS.TEMP_PARK_ACT, Preferences.DEFAULT_TEMP_PARK_ACT));
        const out: string[] = [];
        for (const p of v.split(',')) {
            if (p.length > 0) {
                out.push(p);
            }
        }
        return out;
    }
    /** 临停动作的 CSV 形式（'' = 未勾任何动作 ⇒ 离开方向什么都不做）。 */
    static tempParkActionsSel(): string {
        return Preferences.normalizeTempParkAct(Prefs.get(KEYS.TEMP_PARK_ACT, Preferences.DEFAULT_TEMP_PARK_ACT));
    }
    static setTempParkActionsSel(v: string): Promise<void> {
        return Prefs.put(KEYS.TEMP_PARK_ACT, Preferences.normalizeTempParkAct(v));
    }
    /** 绑定 / 解绑车机媒体蓝牙（mac 传空 = 解绑；名字随 MAC 一起清）。 */
    static setMediaBt(mac: string, name: string): Promise<void> {
        const m: string = mac.trim().toUpperCase();
        // 两个键一起写：只清 MAC 会留下一个孤儿名字，界面显示「已绑定 (未命名)」很迷惑
        const p1: Promise<void> = Prefs.put(KEYS.MEDIA_BT_MAC, m);
        if (m.length === 0) {
            return p1.then((): Promise<void> => Prefs.put(KEYS.MEDIA_BT_NAME, ''));
        }
        return p1.then((): Promise<void> => Prefs.put(KEYS.MEDIA_BT_NAME, name.trim()));
    }
    // —— DK 真机标定补充表（隐藏卡「DK 码标定试验」写入，DkCarController 消费）——
    static dkCalExtra(): string { return Prefs.get(KEYS.DK_CAL_EXTRA, ''); }
    static setDkCalExtra(json: string): Promise<void> { return Prefs.put(KEYS.DK_CAL_EXTRA, json); }
    // —— WorkScheduler 周期自检开关（默认开）——
    static guardSelfHealEnabled(): boolean { return Prefs.getBool(KEYS.SELF_HEAL_ON, true); }
    static setGuardSelfHeal(on: boolean): Promise<void> { return Prefs.put(KEYS.SELF_HEAL_ON, on); }
    // —— 云端服务 ——
    static cloudBase(): string { return Prefs.get(KEYS.CLOUD_BASE, '').trim(); }
    static setCloudBase(v: string): Promise<void> { return Prefs.put(KEYS.CLOUD_BASE, v.trim()); }
    // —— 钥匙授权 ——
    static keyToken(): string { return Prefs.get(KEYS.KEY_TOKEN, ''); }
    static keyVin(): string { return Prefs.get(KEYS.KEY_VIN, ''); }
    /** 只写 VIN（来源：账号登录后从云端车辆列表取回）。 */
    static setKeyVin(vin: string): Promise<void> { return Prefs.put(KEYS.KEY_VIN, vin); }
    static keyAuthAt(): number { return Prefs.getInt(KEYS.KEY_AUTH_AT, 0); }
    static keyAuthorized(): boolean { return Prefs.get(KEYS.KEY_TOKEN, '').length > 0; }
    static setKeyAuth(token: string, vin: string): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.KEY_TOKEN, token),
            Prefs.put(KEYS.KEY_VIN, vin),
            Prefs.put(KEYS.KEY_AUTH_AT, Date.now()),
        ]).then(() => { });
    }
    static clearKeyAuth(): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.KEY_TOKEN, ''),
            Prefs.put(KEYS.KEY_VIN, ''),
            Prefs.put(KEYS.KEY_AUTH_AT, 0),
        ]).then(() => { });
    }
    // —— 车辆档案（照安卓 BydLocal.refreshVehicleInfo）——
    static vehModel(): string { return Prefs.get(KEYS.VEH_MODEL, ''); }
    static vehPlate(): string { return Prefs.get(KEYS.VEH_PLATE, ''); }
    static vehInfoOk(): boolean { return Prefs.getBool(KEYS.VEH_INFO_OK, false); }
    /** 落盘车型档案 + 缓存时间戳（1 小时 TTL 见 BydAccount.refreshVehicleInfo）。 */
    static setVehProfile(model: string, plate: string): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.VEH_MODEL, model),
            Prefs.put(KEYS.VEH_PLATE, plate),
            Prefs.put(KEYS.VEH_INFO_AT, Date.now()),
            Prefs.put(KEYS.VEH_INFO_OK, model.length > 0 || plate.length > 0),
        ]).then(() => { });
    }
    // —— 自定义车名（Web 顶栏/首页 hero 卡；空=不自定义，用云端车型名）——
    static carName(): string { return Prefs.get(KEYS.CAR_NAME, ''); }
    static setCarName(v: string): Promise<void> { return Prefs.put(KEYS.CAR_NAME, v); }
    // —— 外观主题 ——
    /** 'system' | 'dark' | 'light' */
    static themeMode(): string { return Prefs.get(KEYS.THEME_MODE, 'dark'); }
    static setThemeMode(m: string): Promise<void> { return Prefs.put(KEYS.THEME_MODE, m); }
    // ———————— 移植 carkey UI 所需（DebugPage / SettingsPage / AppStore）———————
    static logQuiet(): boolean { return Prefs.getBool(KEYS.LOG_QUIET, false); }
    static setLogQuiet(on: boolean): void { Prefs.putSync(KEYS.LOG_QUIET, on); }
    /** 日志保留天数（归档超过即删除），默认 3 天。 */
    static logKeepDays(): number {
        const v: number = Prefs.getInt(KEYS.LOG_KEEP_DAYS, 3);
        return v >= 1 && v <= 30 ? v : 3;
    }
    static setLogKeepDays(days: number): void {
        const v: number = days >= 1 && days <= 30 ? days : 3;
        Prefs.putSync(KEYS.LOG_KEEP_DAYS, v);
    }
    static tireLast(): number[] {
        const raw: string = Prefs.get(KEYS.TIRE_LAST, '');
        if (raw.length === 0) {
            return [-1, -1, -1, -1];
        }
        const parts: string[] = raw.split(',');
        const out: number[] = [];
        for (const p of parts) {
            const n: number = Number(p);
            out.push(Number.isFinite(n) ? n : -1);
        }
        while (out.length < 4) {
            out.push(-1);
        }
        return out;
    }
    static setTireLast(fl: number, fr: number, rl: number, rr: number): Promise<void> {
        return Prefs.put(KEYS.TIRE_LAST, [fl, fr, rl, rr].join(','));
    }
    /**
     * 上一次**完整**车况快照（JSON）。冷启动时云端常只回空壳（车机未上报），
     * 有上次完整快照时先用它把首页展示字段填上（顶栏标「可能已过期」）。
     */
    static lastStatusRaw(): string { return Prefs.get(KEYS.LAST_STATUS, ''); }
    /** 同步写：App 被杀时异步 put 常来不及落盘，这份缓存必须同步。 */
    static setLastStatusRaw(v: string): void { Prefs.putSync(KEYS.LAST_STATUS, v); }
    /**
     * ★ 2026-11-09 晚：电源位排查的配对样本（JSON 数组，见 `PowerProbe`）。
     * 空串 = 还没采过。同步写，理由同上：样本是长期累积的，
     * 丢一次就等于把"等用户真上车启动一次"这个稀缺机会白等。
     */
    static powerProbeRaw(): string { return Prefs.get(KEYS.PWR_PROBE, ''); }
    static setPowerProbeRaw(v: string): void { Prefs.putSync(KEYS.PWR_PROBE, v); }
    /**
     * ★ 2026-11-03：上一次真实取到的纯电续航 → [km, 当时电量%, 时刻ms]。
     * 都取不到给 [-1, -1, 0]。云端把 evEndurance 报 0 时用它兜底（见 CloudController
     * parseRealtime 续航段）——比内存 prev 可靠：进程重启、中间夹空壳帧都不会断链。
     */
    static rangeLast(): number[] {
        const raw: string = Prefs.get(KEYS.RANGE_LAST, '');
        if (raw.length === 0) {
            return [-1, -1, 0];
        }
        const parts: string[] = raw.split(',');
        if (parts.length < 3) {
            return [-1, -1, 0];
        }
        const km: number = Number(parts[0]);
        const batt: number = Number(parts[1]);
        const at: number = Number(parts[2]);
        if (!Number.isFinite(km) || km <= 0) {
            return [-1, -1, 0];
        }
        return [km, Number.isFinite(batt) ? batt : -1, Number.isFinite(at) ? at : 0];
    }
    /** 同步写（同 LAST_STATUS：随时可能被杀，异步 put 来不及）。 */
    static setRangeLast(km: number, batt: number): void {
        if (!Number.isFinite(km) || km <= 0) {
            return;
        }
        Prefs.putSync(KEYS.RANGE_LAST, km + ',' + (Number.isFinite(batt) ? batt : -1) + ',' + Date.now());
    }
    /** 上次停留的 Tab（0 车辆 / 1 蓝牙 / 2 行程 / 3 设置）—— 冷启动直接回到原处。 */
    static startTab(): number { return Prefs.getInt(KEYS.START_TAB, 0); }
    static setStartTab(t: number): Promise<void> { return Prefs.put(KEYS.START_TAB, t); }
    // ══════════════════════════════════════════════════════════════════
    //  ★★★ 2026-11-15（用户「D2 / D5 完全移植安卓」）
    //  安卓这三项都落在 `statePrefs`（跨进程重启有效），本端原来全放内存 ⇒ 重启即清零。
    //  ① `auto_lock_ok_at`：上次**成功**自动锁车时刻（60s 锁车间隔，`scan.lockCooldownMs`）
    //  ② `last_cloud_action_at`：上次**云端**控车时刻（15s 云端动作冷却，`AUTO_ACTION_COOLDOWN_MS`）
    //  ③ `last_reported_state`：上次已上报的状态（near/far），云端兜底用它挡重复控车
    //     （安卓 3.14.126/3.15.108：动作链转向时清①+③，解锁上报 near 时清①）
    // ══════════════════════════════════════════════════════════════════
    static autoLockOkAt(): number {
        const v: number = Prefs.getInt(KEYS.AUTO_LOCK_OK_AT, 0);
        return v > 0 && Number.isFinite(v) ? v : 0;
    }
    static setAutoLockOkAt(ms: number): void { Prefs.putSync(KEYS.AUTO_LOCK_OK_AT, ms); }
    static clearAutoLockOkAt(): void { Prefs.putSync(KEYS.AUTO_LOCK_OK_AT, 0); }
    static lastCloudActionAt(): number {
        const v: number = Prefs.getInt(KEYS.LAST_CLOUD_ACTION_AT, 0);
        return v > 0 && Number.isFinite(v) ? v : 0;
    }
    static setLastCloudActionAt(ms: number): void { Prefs.putSync(KEYS.LAST_CLOUD_ACTION_AT, ms); }
    static lastReportedState(): string {
        const v: string = Prefs.get(KEYS.LAST_REPORTED_STATE, '').trim();
        return (v === 'near' || v === 'far') ? v : '';
    }
    /** 写「已上报状态」。安卓 3.16.54：任何路径上报 near ⇒ 上一次锁车冷却作废。 */
    static setLastReportedState(v: string): void {
        Prefs.putSync(KEYS.LAST_REPORTED_STATE, v);
        if (v === 'near') {
            Preferences.clearAutoLockOkAt();
        }
    }
    /**
     * ★ 动作链**转向**（人真的换了方向）时清「已上报状态 + 锁车冷却」——
     *   「人走远→锁→人走近→解→人又走远」是完整的新意向，旧冷却不该挡住新的锁车。
     *   ⚠ 云端动作冷却另由调用方清内存态（见 BleDaemon 方向切换块）。
     */
    static clearReportedStateAndLockCooldown(): void {
        Prefs.putSync(KEYS.LAST_REPORTED_STATE, '');
        Prefs.putSync(KEYS.AUTO_LOCK_OK_AT, 0);
    }
    /** 受理成功后是否以车身反馈复核（见 cloud/CmdReceipt）。 */
    static receiptEnabled(): boolean { return Prefs.getBool(KEYS.RECEIPT_ON, true); } /** ★ v53：诊断日志开关（默认关 —— 测试时开，用完关）。 */
    static forensicsOn(): boolean { return Prefs.getBool(KEYS.FORENSICS_ON, false); }
    static setForensicsOn(on: boolean): Promise<void> { return Prefs.put(KEYS.FORENSICS_ON, on); }
    static setReceiptEnabled(on: boolean): Promise<void> { return Prefs.put(KEYS.RECEIPT_ON, on); }
    // —— 控车通道偏好 ——
    /** 读通道偏好；非合法值一律按 auto（容错，避免脏数据把控车堵死）。 */
    static channelPref(): string {
        const v = Prefs.get(KEYS.CHANNEL_PREF, ChannelPref.AUTO).trim();
        if (v === ChannelPref.BLE || v === ChannelPref.CLOUD || v === ChannelPref.AUTO)
            return v;
        return ChannelPref.AUTO;
    }
    static setChannelPref(v: string): Promise<void> { return Prefs.put(KEYS.CHANNEL_PREF, v); }
    // —— 扫码授权（比亚迪官方云端钥匙材料 / 会话托管）——
    // ══════════════════════════════════════════════════════════════════════
    // ★ 3.06.04（移植 3.03.57L）：老钥匙（Legacy）协议族判定 + 设置项
    //   为什么必须有：DK 通道 isReady() 硬性要求 scan_dk，老钥匙车
    //   （authBluetoothProtocol=0）云端只下发 shared_bt_password、不下发 dk
    //   ⇒ 没有族判定就永远是「连得上但解不开锁」。
    // ══════════════════════════════════════════════════════════════════════
    /**
     * 族判定口径（顺序即优先级，前者命中即返回）：
     *   ① 扫码结论 scan_family → ② 协议号 scan_proto（1=DK / 0=老钥匙）
     *   ③ 凭据形态（有 dk=DK；无 dk 有 pwd=老钥匙；只有手机号=老钥匙）
     *   ④ 历史台账反推（升级用户没落 scan_family 时的旁证）
     *
     * ★ 为什么不是"有 dk 就是 DK 车"：老钥匙车上若云端顺手下发过 dk 字段，
     *   就会被判成 DK 车、认证永远不过 —— 现象同样是「连上了但解不开锁」。
     */
    static resolveKeyFamily(): KeyFamilyInfo {
        const fam: string = Prefs.get('scan_family', '').trim().toLowerCase();
        if (fam === 'dk') {
            return { family: 'dk', source: '扫码', why: '扫码授权时云端判定为 DK 新钥匙' };
        }
        if (fam === 'legacy') {
            return { family: 'legacy', source: '扫码', why: '扫码授权时云端判定为老钥匙（legacy）' };
        }
        const proto: string = Prefs.get('scan_proto', '').trim();
        if (proto === '1') {
            return { family: 'dk', source: '协议号', why: 'authBluetoothProtocol=1（DK 密文认证）' };
        }
        if (proto === '0') {
            return { family: 'legacy', source: '协议号', why: 'authBluetoothProtocol=0（老钥匙 CRC 明文）' };
        }
        const dk: string = Prefs.get('scan_dk', '').trim();
        const pwd: string = Prefs.get('scan_pwd', '').trim();
        const phone: string = Prefs.get('scan_phone', '').trim();
        if (dk.length > 0) {
            return { family: 'dk', source: '凭据', why: '本机持有 dk（手表钥匙密文）' };
        }
        if (pwd.length > 0) {
            return { family: 'legacy', source: '凭据', why: '无 dk、有蓝牙密码 → 老钥匙车（云端不下发 dk 属正常）' };
        }
        if (phone.length > 0) {
            return { family: 'legacy', source: '凭据', why: '无 dk、只填了老钥匙 uid11 手机号' };
        }
        const hist: KeyFamilyInfo | null = Preferences.familyFromHistory();
        if (hist !== null) {
            return hist;
        }
        return { family: '', source: '无', why: '本机还没有钥匙材料，也没有可参考的控车记录' };
    }
    static keyFamily(): string {
        return Preferences.resolveKeyFamily().family;
    }
    /** 从控车台账反推协议族（升级用户没落 scan_family 时的旁证）。 */
    private static familyFromHistory(): KeyFamilyInfo | null {
        try {
            const list = CmdLogStore.recent(40);
            let dkHit: number = 0;
            let legacyHit: number = 0;
            for (let i = 0; i < list.length; i++) {
                const blob: string = list[i].channel + ' ' + list[i].detail;
                // ⚠ 「0x24E5」不能当 DK 判据 —— 老钥匙执行成功同样回 0x24E5 code=1。
                if (blob.indexOf('老钥匙') >= 0 || blob.indexOf('Legacy') >= 0 || blob.indexOf('legacy') >= 0) {
                    legacyHit++;
                }
                else if (blob.indexOf('DK') >= 0 || blob.indexOf('手表钥匙') >= 0) {
                    dkHit++;
                }
            }
            if (legacyHit > 0 && legacyHit >= dkHit) {
                return {
                    family: 'legacy', source: '历史台账',
                    why: '历史控车记录里老钥匙 ' + legacyHit + ' 条 / DK ' + dkHit + ' 条',
                };
            }
            if (dkHit > 0) {
                return {
                    family: 'dk', source: '历史台账',
                    why: '历史控车记录里 DK ' + dkHit + ' 条 / 老钥匙 ' + legacyHit + ' 条',
                };
            }
        }
        catch (e) {
            Logger.add('[通道] 历史台账判族失败（忽略）：' + (e as Error).message);
        }
        return null;
    }
    /** 老钥匙授权手机号（uid11）—— 手填优先，其次扫码下发值。 */
    static legacyPhone(): string {
        return Prefs.get('scan_phone', '').trim();
    }
    static setLegacyPhone(phone: string): Promise<void> {
        return Prefs.put('scan_phone', phone);
    }
    // ══════════════════════════════════════════════════════════════════════
    // ★ 3.06.06（对齐安卓 3.24.00 的「零扫码」老钥匙路）
    //   安卓老钥匙的钥匙材料可以完全不靠扫码：
    //     uid11  = 登录账号手机号
    //     pwd14  = md5(登录密码)[0:14]（官方 accountPwdMd5 口径）
    //   ⇒ 只要本机登录过（账号 + 密码在册），老钥匙控车就能直接用。
    //   这两个键本来就在 KEYS 里（云端自动重登也读它们），只是此前没有任何写入点。
    // ══════════════════════════════════════════════════════════════════════
    /** 登录账号（比亚迪账号，通常是手机号）。 */
    static bydAccount(): string { return Prefs.get(KEYS.BYD_ACCOUNT, '').trim(); }
    /** 登录密码（明文，沙箱内；老钥匙 md5 派生与云端自动重登共用）。 */
    static bydPassword(): string { return Prefs.get(KEYS.BYD_PASSWORD, '').trim(); }
    /** 落盘登录凭据（对齐安卓 BYD_USERNAME / BYD_PASSWORD 两个 SP 键）。 */
    static setBydCredential(acc: string, pwd: string): Promise<void> {
        const jobs: Promise<void>[] = [Prefs.put(KEYS.BYD_ACCOUNT, acc), Prefs.put(KEYS.BYD_PASSWORD, pwd)];
        return Promise.all(jobs).then(() => { });
    }
    /** 清登录凭据（清除授权时一并清，避免"账号还在、钥匙却该没了"）。 */
    static clearBydCredential(): Promise<void> {
        const jobs: Promise<void>[] = [Prefs.put(KEYS.BYD_ACCOUNT, ''), Prefs.put(KEYS.BYD_PASSWORD, '')];
        return Promise.all(jobs).then(() => { });
    }
    /** 老钥匙扩展控车码开关（默认关）。
     *
     * 老钥匙通道默认只放行「解锁 / 上锁」—— 这两个码在安卓侧有明确出处、且失败有云端兜底。
     * 尾箱/寻车/闪灯/熄火/车窗/空调的码值只在本工程的 **DK 通道** 标定过，
     * 老钥匙协议是否同码未经真机验证；发错码最坏会触发相反动作（把车解锁），
     * 所以做成显式开关，只有用户自己愿意试的时候才放行。
     */
    static legacyExtCodes(): boolean { return Prefs.getBool('legacy_ext_codes', false); }
    static setLegacyExtCodes(on: boolean): Promise<void> { return Prefs.put('legacy_ext_codes', on); }
    /** 读扫码授权的任意字段。 */
    static scanGet(key: string): string { return Prefs.get('scan_' + key, ''); }
    /** 写扫码授权的任意字段。 */
    static scanPut(key: string, val: string): Promise<void> { return Prefs.put('scan_' + key, val); }
    /**
     * ★ 3.06.04（移植 3.03.57L）：同步写扫码授权字段。
     *
     * 老钥匙的授权手机号是**认证前必须立刻可见**的凭据：自动抓号抓到之后，同一拍
     * 就要被 `resolveUid11Cands()` 读出来（异步 put 可能还没落到内存缓存，
     * 晚一拍就会白跑一整轮认证）。仅用于这类"写完马上要用"的小字段。
     */
    static scanPutSync(key: string, val: string): void { Prefs.putSync('scan_' + key, val); }
    /**
     * ★ 3.06.07（对齐安卓 BLE_UID_GOOD_IDX）：老钥匙「上一次认证真正通过的那一档 uid11」。
     *
     * 安卓 3.21.48 的教训：认证用候选 1 通过、控车却拿候选 0 造帧 ⇒ 车机报
     * `isUserInfoAuthPass=40`（不认），"自学习"等于白记。所以成功档位必须落盘，
     * 并在下次解析候选时提到首位 —— 认证与控车用的永远是同一个号。
     */
    static legacyUidGood(): string { return Prefs.get('scan_uid_good', '').trim(); }
    static setLegacyUidGood(uid: string): void { Prefs.putSync('scan_uid_good', uid); }
    /**
     * ★ 3.06.43（对齐安卓 3.24.22 / 3.24.75 的 `setLegacyPhone`）：**车主本人手机号**。
     *
     * 为什么必须能手填：老钥匙车机认的 uid11 是**车级车主号**，而扫码/登录拿到的是
     * 授权账号自己的手机号 —— 11 位、形态完全合法，车机就是不认，回 `code=40`
     * （安卓 3.24.75 实测：授权账号扫码时 ①「phone 为空」永远不成立，只有②「车机
     * code=40 拒号」才弹得出来）。此时唯一的出路就是让用户把车主号填一次。
     *
     * 落盘键 `scan_owner_phone`（跟扫码授权那批字段同前缀，一处 clear 就能一起清）。
     */
    static legacyOwnerPhone(): string { return Prefs.get('scan_owner_phone', '').trim(); }
    /**
     * 写车主手机号：只收规范 11 位（其余一律当没填），写完清掉 pending 标记。
     * 返回实际落盘的值，供调用方回显与提示。
     */
    static setLegacyOwnerPhone(v: string): string {
        let d: string = v.replace(/[^0-9]/g, '');
        if (d.length > 11) {
            d = d.substring(0, 11);
        }
        if (d.length > 0 && d.charAt(0) !== '1') {
            d = '';
        } // 只认 1 开头（安卓同口径）
        Prefs.putSync('scan_owner_phone', d);
        if (d.length === 11) {
            Prefs.putSync('scan_owner_phone_pending', '0');
        }
        return d;
    }
    /** 车机拒号（code=40）后置 1：蓝牙页据此弹「补填车主手机号」提示。 */
    static legacyPhonePending(): boolean {
        return Prefs.get('scan_owner_phone_pending', '0') === '1';
    }
    static setLegacyPhonePending(on: boolean): void {
        Prefs.putSync('scan_owner_phone_pending', on ? '1' : '0');
    }
    /** 批量写扫码授权字段。 */
    static scanPutAll(pairs: Array<[
        string,
        string
    ]>): Promise<void> {
        let jobs: Promise<void>[] = [];
        for (let i = 0; i < pairs.length; i++) {
            jobs.push(Prefs.put('scan_' + pairs[i][0], pairs[i][1]));
        }
        return Promise.all(jobs).then(() => { });
    }
    // —— 行为开关 ——
    static autoStartEnabled(): boolean { return Prefs.getBool(KEYS.AUTO_START, true); }
    static setAutoStart(on: boolean): Promise<void> { return Prefs.put(KEYS.AUTO_START, on); }
    static soundEnabled(): boolean { return Prefs.getBool(KEYS.SOUND_ON, true); }
    /** ★ 1.78：🔊 开关持久化（1.75 起桥层漏写，重启即回默认开 —— 本次修复）。 */
    static setSoundEnabled(on: boolean): Promise<void> { return Prefs.put(KEYS.SOUND_ON, on); }
    /**
     * ★ 2026-11-08：自动解锁/上锁的振动提醒（默认开）。
     *   与 `soundEnabled()` **完全独立**：两把开关各管一条通道，互不连带。
     */
    static vibrateEnabled(): boolean { return Prefs.getBool(KEYS.VIBRATE_ON, true); }
    static setVibrateEnabled(on: boolean): Promise<void> { return Prefs.put(KEYS.VIBRATE_ON, on); }
    /**
     * 车况轮询间隔（秒）。
     * ★ 2026-10-17：默认 300 → **120**（用户：「云端数据查询慢」）。
     *   300 秒意味着刚锁车/插枪后首页最长 5 分钟才变；比亚迪官方 App 是几十秒级。
     *   120 秒与云端节流窗口（CloudController.STATUS_THROTTLE_MS）对齐，
     *   用户在设置页仍可 0~900 秒自行调整（0=不轮询）。
     */
    static statusPollSec(): number { return Prefs.getInt(KEYS.STATUS_POLL_SEC, 120); }
    static setStatusPollSec(v: number): Promise<void> { return Prefs.put(KEYS.STATUS_POLL_SEC, v); }
    // —— 夜间省电（v53）——
    static nightModeEnabled(): boolean { return Prefs.getBool(KEYS.NIGHT_ON, true); }
    static setNightMode(on: boolean): Promise<void> { return Prefs.put(KEYS.NIGHT_ON, on); }
    static nightStart(): string { return Prefs.get(KEYS.NIGHT_START, '23:00'); }
    static nightEnd(): string { return Prefs.get(KEYS.NIGHT_END, '06:30'); }
    static setNightWindow(start: string, end: string): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.NIGHT_START, start.trim()),
            Prefs.put(KEYS.NIGHT_END, end.trim()),
        ]).then(() => { });
    }
    // —— 蓝牙保活（原「喂狗节拍」2.02）——
    // ★ 2026-11-09（用户：「喂狗模式改为蓝牙保活模式，喂狗间隔改为保活节拍」）：
    //   对外一律叫「蓝牙保活模式 / 保活节拍」。**存储键与函数名仍保留 dog_* / dogFeedSec**
    //   —— 改键会让已装机的用户配置直接丢失（开关被重置成默认、节拍回到 30s），
    //   而这次只是产品命名调整、行为不变，所以只改文案与注释，不动持久化标识。
    /** 蓝牙保活模式开关（默认开）。关掉后回到 1.100 的纯退避行为。 */
    static dogModeEnabled(): boolean { return Prefs.getBool(KEYS.DOG_ON, true); }
    static setDogMode(on: boolean): Promise<void> { return Prefs.put(KEYS.DOG_ON, on); }
    /**
     * 保活节拍间隔（秒），默认 30。
     * 下限 15s：再密就接近 1.60 的硬重试，射频收益归零；
     * 上限 120s：再稀就跨过系统 60s 的抽查窗，等于关掉保活（长时任务卡片会被摘）。
     * 脏数据一律回落到默认值，绝不让错误配置把后台节拍搞乱。
     */
    static dogFeedSec(): number {
        const v: number = Prefs.getInt(KEYS.DOG_FEED_SEC, 30);
        if (!(v >= 15 && v <= 120))
            return 30;
        return v;
    }
    static setDogFeedSec(v: number): Promise<void> {
        let n: number = Math.round(v);
        if (isNaN(n) || n < 15)
            n = 15;
        if (n > 120)
            n = 120;
        return Prefs.put(KEYS.DOG_FEED_SEC, n);
    }
    /**
     * 当前是否处于夜间窗。每次调用实时读配置（读 preferences 内存缓存，开销可忽略），
     * 这样设置页改完时段立刻生效，不需要重启守护。
     * 解析失败（脏数据/没填）一律按"不在夜间"处理，绝不因为设置错误影响白天功能。
     */
    static isNightNow(): boolean {
        if (!Prefs.getBool(KEYS.NIGHT_ON, true))
            return false;
        const toMin = (t: string): number => {
            const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
            if (!m)
                return -1;
            const hh = parseInt(m[1], 10);
            const mm = parseInt(m[2], 10);
            if (isNaN(hh) || isNaN(mm) || hh > 23 || mm > 59)
                return -1;
            return hh * 60 + mm;
        };
        const sm = toMin(Prefs.get(KEYS.NIGHT_START, '23:00'));
        const em = toMin(Prefs.get(KEYS.NIGHT_END, '06:30'));
        if (sm < 0 || em < 0 || sm === em)
            return false;
        const d = new Date();
        const cur = d.getHours() * 60 + d.getMinutes();
        // 跨零点（如 23:00→06:30）：cur>=start 或 cur<end
        return sm < em ? (cur >= sm && cur < em) : (cur >= sm || cur < em);
    }
    static setThresholds(enter: number, exit: number, debounce: number): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.RSSI_ENTER, enter),
            Prefs.put(KEYS.RSSI_EXIT, exit),
            Prefs.put(KEYS.DEBOUNCE, debounce),
        ]).then(() => { });
    }
    /** 连同中间档一起保存（设置页 / 标定建议写回都走这个，保证三档自洽）。 */
    static setThresholdsAll(enter: number, mid: number, exit: number, debounce: number): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.RSSI_ENTER, enter),
            Prefs.put(KEYS.RSSI_MID, mid),
            Prefs.put(KEYS.RSSI_EXIT, exit),
            Prefs.put(KEYS.DEBOUNCE, debounce),
        ]).then(() => { });
    }
    // ── ★ v55 位置标定（锚点相对阈值）────────────────────────────────
    // 19:06 误锁实证：主驾倒车镜是信号最强锚点（EMA≈-58），固定阈值 enter -70
    // 在"贴锚点"与"坐进车内"之间无分辨空间。标定后 enter = 锚点 - 12dB、
    // exit = enter - 8dB（相对化），未标定（anchor=0）完全回退手调阈值。
    /** 标定锚点 EMA 值。0 = 未标定。 */
    static calAnchor(): number { return Prefs.getInt(KEYS.CAL_ANCHOR, 0); }
    static setCalAnchor(v: number): Promise<void> {
        return Prefs.put(KEYS.CAL_ANCHOR, Math.round(v));
    }
    /**
     * 解析当前生效阈值（每轮 tick 调用，无 IO）。
     * ★ v57k 用户裁决：手调优先开关（默认开）——手调值是最高优先级，标定降级为参考；
     *   开关关闭时才走 v55 标定相对阈值。未标定一律手调值。
     */
    static manualThresholdFirst(): boolean { return Prefs.getBool(KEYS.THRESH_MANUAL_FIRST, true); }
    static setManualThresholdFirst(on: boolean): Promise<void> { return Prefs.put(KEYS.THRESH_MANUAL_FIRST, on); }
    /**
     * 解析当前生效阈值（每轮 tick 调用，无 IO）。
     * 标定生效 → 锚点相对阈值（带安全夹取：enter ∈ [-85,-55]）；
     * 未标定 → 用户手调值原样返回。
     */
    static resolveThresholds(): ThresholdPair {
        const userEnter: number = Preferences.enterThreshold();
        const userExit: number = Preferences.exitThreshold();
        const anchor: number = Preferences.calAnchor();
        // ★ v57k：手调优先开关（默认开）——用户手调值最高优先级
        if (Preferences.manualThresholdFirst() || anchor === 0) {
            return { enter: userEnter, exit: userExit, calibrated: false, anchor: anchor };
        }
        let enter: number = anchor - 12;
        if (enter > -55) {
            enter = -55;
        }
        if (enter < -85) {
            enter = -85;
        }
        return { enter: enter, exit: enter - 8, calibrated: true, anchor: anchor };
    }
    // —— 比亚迪云会话令牌（对齐安卓 BydSessionStore）——
    // ⚠ 只存令牌，**不存密码的副本**；密码仍在 BYD_PASSWORD（沙箱内明文，
    //   正式版迁 HUKS，见 BydSessionStore 的同款说明）。
    static sessionUserId(): string { return Prefs.get(KEYS.SESSION_USER_ID, '').trim(); }
    static sessionSignToken(): string { return Prefs.get(KEYS.SESSION_SIGN_TOKEN, '').trim(); }
    static sessionEncryToken(): string { return Prefs.get(KEYS.SESSION_ENCRY_TOKEN, '').trim(); }
    static sessionSuperId(): string { return Prefs.get(KEYS.SESSION_SUPER_ID, '').trim(); }
    static sessionCreatedAt(): number { return Prefs.getInt(KEYS.SESSION_CREATED_AT, 0); }
    static sessionIdt2(): boolean { return Prefs.getBool(KEYS.SESSION_IDT2, false); }
    /** ★ v42 MQTT：contentKey = md5(encryToken)（与 BydSession.contentKey 同口径，缓存直取）。 */
    static sessionContentKey(): string {
        const et: string = this.sessionEncryToken();
        return et.length > 0 ? WatchCipher.md5Hex(et) : '';
    }
    /** ★ v42 MQTT：clientId 持久化（首次生成后固定，保证 EMQX 会话稳定）。 */
    static mqttClientId(): string { return Prefs.get('byd_mqtt_client_id', '').trim(); }
    static setMqttClientId(id: string): Promise<void> { return Prefs.put('byd_mqtt_client_id', id); }
    /** ★ v42 设备指纹 MD5（登录响应下发，存着备 MQTT/指纹场景用；v53 从 ASCII 副本补齐）。 */
    static imeiMd5(): string { return Prefs.get(KEYS.IMEI_MD5, '').trim(); }
    static setImeiMd5(v: string): Promise<void> { return Prefs.put(KEYS.IMEI_MD5, v.trim()); }
    /** 落盘会话。四个字段缺一即为无效 → 由调用方判null。 */
    static saveSession(userId: string, signToken: string, encryToken: string, superId: string, createdAtMs: number): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.SESSION_USER_ID, userId),
            Prefs.put(KEYS.SESSION_SIGN_TOKEN, signToken),
            Prefs.put(KEYS.SESSION_ENCRY_TOKEN, encryToken),
            Prefs.put(KEYS.SESSION_SUPER_ID, superId),
            Prefs.put(KEYS.SESSION_CREATED_AT, createdAtMs),
        ]).then(() => { });
    }
    static saveSessionIdt2(v: boolean): Promise<void> { return Prefs.put(KEYS.SESSION_IDT2, v); }
    /** 清会话（退出登录）。 */
    static clearSession(): Promise<void> {
        return Promise.all([
            Prefs.put(KEYS.SESSION_USER_ID, ''),
            Prefs.put(KEYS.SESSION_SIGN_TOKEN, ''),
            Prefs.put(KEYS.SESSION_ENCRY_TOKEN, ''),
            Prefs.put(KEYS.SESSION_SUPER_ID, ''),
            Prefs.put(KEYS.SESSION_CREATED_AT, 0),
            Prefs.put(KEYS.SESSION_IDT2, false),
        ]).then(() => { });
    }
    // ═══════════════ 磁力 / 临时下车 / 洗车·小憩 / 信标（2026-11-16 四板块）═══════════════
    //   全部对齐安卓 `MediaBtProbe.magTrig*()` 与 `InCarProbe` 的取值口径（含 coerce 范围）。
    static magTrigUnlock(): boolean { return Prefs.getBool(KEYS.MAG_TRIG_UNLOCK, false); }
    static setMagTrigUnlock(on: boolean): Promise<void> { return Prefs.put(KEYS.MAG_TRIG_UNLOCK, on); }
    static magTrigLock(): boolean { return Prefs.getBool(KEYS.MAG_TRIG_LOCK, false); }
    static setMagTrigLock(on: boolean): Promise<void> { return Prefs.put(KEYS.MAG_TRIG_LOCK, on); }
    /** 触发跳变（μT / 200ms）。安卓 `magTrigUt()`：默认 200，`coerceIn(100, 3000)`。 */
    static magJumpUt(): number {
        const v: number = Prefs.getInt(KEYS.MAG_JUMP_UT, 200);
        return v < 100 ? 100 : (v > 3000 ? 3000 : v);
    }
    static setMagJumpUt(v: number): void {
        const n: number = v < 100 ? 100 : (v > 3000 ? 3000 : v);
        Prefs.putSync(KEYS.MAG_JUMP_UT, n);
    }
    /**
     * ★ 2026-11-16（用户：「磁力页设置项与安卓完全对齐」）：临停自己的触发跳变。
     *   安卓磁力页有两颗独立的跳变键：手势用 `inMagTrigUt`（`magTrigUt()`），
     *   临停用 `ipJumpPeakIn`（`magJump`）；本端原来共用一个 `magJumpUt`，等于把两件事绑死。
     *   范围同安卓 `min=100 max=3000 step=10 value=200`。
     */
    static tempJumpUt(): number {
        const v: number = Prefs.getInt(KEYS.TEMP_JUMP_UT, 200);
        return v < 100 ? 100 : (v > 3000 ? 3000 : v);
    }
    static setTempJumpUt(v: number): void {
        const n: number = v < 100 ? 100 : (v > 3000 ? 3000 : v);
        Prefs.putSync(KEYS.TEMP_JUMP_UT, n);
    }
    /**
     * 吸附门槛（μT，**仅状态显示**不产生动作）。安卓 `InCarProbe.magDelta`：
     * 默认 800、`coerceIn(1, 5000)`、落盘键 `K_MAG_DELTA`。
     */
    static magDelta(): number {
        const v: number = Prefs.getInt(KEYS.MAG_DELTA, 800);
        return v < 1 ? 1 : (v > 5000 ? 5000 : v);
    }
    static setMagDelta(v: number): Promise<void> {
        const n: number = v < 1 ? 1 : (v > 5000 ? 5000 : v);
        return Prefs.put(KEYS.MAG_DELTA, n);
    }
    /** 吸附门槛方向：'ge'（≥ 门槛算吸附，默认）/ 'le'（≤ 门槛算吸附）。安卓 `magDir`。 */
    static magDeltaDir(): string {
        const v: string = Prefs.get(KEYS.MAG_DELTA_DIR, 'ge');
        return v === 'le' ? 'le' : 'ge';
    }
    /**
     * ★ 2026-11-22（对齐安卓 3.24.72）：磁力手势的车机信号门槛（dBm）。
     *   默认 -75，范围 -100~-40；`setCarBtMagTrigRssi` 落库即生效（判定每次读盘）。
     */
    static magTrigRssi(): number {
        const v: number = Prefs.getInt(KEYS.MAG_TRIG_RSSI, -75);
        return v < -100 ? -100 : (v > -40 ? -40 : v);
    }
    static setMagTrigRssi(v: number): number {
        const n: number = v < -100 ? -100 : (v > -40 ? -40 : v);
        Prefs.putSync(KEYS.MAG_TRIG_RSSI, n);
        return n;
    }
    /** 碰磁铁 → 临时下车。安卓 3.23.31 起与「磁力手势」互斥（手势优先）。 */
    static magTempOn(): boolean { return Prefs.getBool(KEYS.MAG_TEMP_ON, false); }
    static setMagTempOn(on: boolean): Promise<void> { return Prefs.put(KEYS.MAG_TEMP_ON, on); }
    /** 临时下车时长（分钟）。安卓 `coerceIn(1,60)`，另有 60 分钟硬上限 `TEMP_AWAY_MAX_MS`。 */
    static tempAwayMin(): number {
        const v: number = Prefs.getInt(KEYS.TEMP_AWAY_MIN, 10);
        return v < 1 ? 1 : (v > 60 ? 60 : v);
    }
    static setTempAwayMin(v: number): void {
        const n: number = v < 1 ? 1 : (v > 60 ? 60 : v);
        Prefs.putSync(KEYS.TEMP_AWAY_MIN, n);
    }
    /**
     * ★ 2026-11-17（用户：「信标设置、信标保存与安卓对齐」）：
     *   默认值 false → **true**，对齐安卓 `InCarProbe.init`（`p.getBoolean(K_BEACON_ON, true)`，
     *   字段初值也是 true）。安卓的口径是"判据默认就开，只是没配信标时判不出（verdict 空）"。
     *   ⚠ 只影响"盘里没有这个键"的新装用户：已有落盘值的机器一律按落盘走。
     */
    static beaconOn(): boolean { return Prefs.getBool(KEYS.BEACON_ON, true); }
    static setBeaconOn(on: boolean): Promise<void> { return Prefs.put(KEYS.BEACON_ON, on); }
    static cabinGuard(): boolean { return Prefs.getBool(KEYS.CABIN_GUARD, false); }
    static setCabinGuard(on: boolean): Promise<void> { return Prefs.put(KEYS.CABIN_GUARD, on); }
    /**
     * 信标配置表。解析容错：任何一条缺字段/类型不对就整条丢弃（不让脏数据把判据搞乱），
     * mac 统一转大写（安卓 `isConfiguredBcn` 用 equals(ignoreCase)，这里提前归一）。
     */
    static beacons(): BeaconItem[] {
        const raw: string = Prefs.get(KEYS.BEACONS, '').trim();
        if (raw.length === 0) {
            return [];
        }
        const out: BeaconItem[] = [];
        try {
            const arr: BeaconItem[] = JSON.parse(raw) as BeaconItem[];
            if (!arr || typeof arr.length !== 'number') {
                return [];
            }
            for (let i = 0; i < arr.length; i++) {
                const b: BeaconItem = arr[i];
                if (!b || typeof b.mac !== 'string' || b.mac.trim().length === 0) {
                    continue;
                }
                const role: string = (b.role === 'out') ? 'out' : 'in';
                const mode: string = (b.mode === 'boost') ? 'boost' : 'sup';
                // ★ 2026-11-17（对齐安卓 `parseBcns`）：门槛落盘值一律 **clamp 到 -110~-20**。
                //   安卓 `o.optInt("rssi", -70).coerceIn(-110, -20)` —— 脏数据/手改 XML 写进 -200 或 -30
                //   会让这台信标"永远命中"或"永远不命中"，而界面上那个框还显示着非法值。
                const raw: number = typeof b.rssi === 'number' ? b.rssi : -70;
                const rssi: number = Math.round(raw < -110 ? -110 : (raw > -20 ? -20 : raw));
                out.push({
                    mac: b.mac.trim().toUpperCase(),
                    name: typeof b.name === 'string' ? b.name : '',
                    rssi: rssi,
                    role: role,
                    mode: mode,
                    fp: typeof b.fp === 'string' ? b.fp : '',
                });
            }
        }
        catch (e) {
            Logger.add('[信标] 配置解析失败：' + (e as Error).message);
            return [];
        }
        return out;
    }
    /**
     * ★ 2026-11-16（实机验证发现）：信标列表必须**同步**落盘。
     *   原来是 `Prefs.put()`（异步 + flush），UI 立即更新、内存里也能 `getSync` 读回，
     *   但装机/强杀进程时会丢 —— 实测「加入一台信标 → hdc install -r 重启后信标列表归零」。
     *   信标是判据的核心配置，丢一次等于车内外判定整段失效。
     */
    static setBeacons(list: BeaconItem[]): void {
        Prefs.putSync(KEYS.BEACONS, JSON.stringify(list));
    }
    /** 有落盘会话？（不判过期，过期由业务侧处理） */
    static hasSession(): boolean {
        return Prefs.get(KEYS.SESSION_USER_ID, '').trim().length > 0 &&
            Prefs.get(KEYS.SESSION_SIGN_TOKEN, '').trim().length > 0 &&
            Prefs.get(KEYS.SESSION_ENCRY_TOKEN, '').trim().length > 0;
    }
}
// 阈值默认值直接从原 App 搬运
/** ★ v55：解析后的生效阈值对（标定或手调）。 */
export interface ThresholdPair {
    enter: number;
    exit: number;
    /** true = 标定生效；false = 用户手调阈值。 */
    calibrated: boolean;
    /** 生效锚点值（未标定 0）。 */
    anchor: number;
}
export const ProximityDefaults = {
    ENTER: -70,
    MID: -75,
    EXIT: -80,
    /**
     * 解锁确认轮数。★ 2026-11-07：5 → **1**（对标安卓 3.15.103「去掉解锁和锁车防抖和轮数」）。
     *   5 轮 @250ms = 1.25 秒纯等待，是走近延迟的第二大头。
     *   防误触发由 ProximityEngine 的「野值挂起确认 + 曲率门 + 单步跳变」三闸承担，
     *   不再靠多轮计数垫时间。
     */
    DEBOUNCE: 1,
};
