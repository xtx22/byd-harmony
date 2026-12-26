# 更新日志 · 3.06.94（对齐安卓 3.26.296 第一档）

基线 3.06.93 / 453 → 本版本 454。注释标记统一 `★★★ 3.06.94（对齐安卓 3.26.xxx）`。

## B1 车况语义（本批完成）

- **燃油车语义（对齐安卓 3.26.260）**
  - `model/CarStatus.ts`：新增 `energyType`（'0'纯电/'1'燃油/'2'混动/''未上报）与 `oilKnown`（对应安卓 oil_known）字段；新增 `energyTypeOf/isFuelCar/isPureEv/isFuelFake` 判定函数（兜底逻辑逐条照抄安卓 app.js）。
  - `controller/CloudController.ts`：云端帧解析补 energyType/oilKnown。
  - `core/store/AppStore.ets`：copyFields 补 energyType（字符串区）与 oilKnown（三态区）合并——慢变属性，单帧不带时沿用上帧，防首页分流闪烁。
  - `feature/home/HomeView.ets`：车模卡底部数据条燃油车隐藏「电量/纯电续航」；里程卡燃油车只留「总里程」（不做 总−HEV 假差值），纯电车隐藏 HEV 里程；「能耗与今日/平均能耗」标题燃油车改「油耗与今日/平均油耗」。
  - `model/CarStatus.ts` heroMetrics：燃油车隐藏电量/纯电续航，纯电对称隐藏油量/燃油续航，未知能源不动。
- **0% 油量假值守卫（对齐安卓 3.26.260 ★★★）**：CloudController 解析处 `isFuelFake`（油量恰 0 + 正燃油续航）→ 本帧油量归未知，由 AppStore 快照补齐沿用上帧真值；续航字段保留。安卓在缓存写入处防，本端等效放在解析入口（本端快照链只有这一条写路径）。
- **插枪状态显示（对齐安卓 3.26.228）**：`AppStore.chargeText()` 非充电态不再对 gun 沉默，出「已插枪（未充电）」纯文字（不带功率，维持"没在充不报功率"既有口径）；`HomeView` 时间戳行该态用 warn 色与充电绿区分。
- **充电功率显示（对齐安卓 3.26.222）**：既有实现已达标（chargeRate>0 才拼、拿不到维持原文案、首页时间戳行展示）——核对无改动。
- **充电卡片百分比（3.26.247）**：安卓为 WebView `.chg-fill` 专属结构，鸿蒙首页无对应独立充电卡片，不适用；已记录。

自检：全部改动文件括号/花括号配对与基线同构；新导出符号均有定义、引用处均已导入；无 ble/proximity/cpp 目录改动（本批约束）。行为未经真机验证，标注**未实测**。

## B2 空调窗（本批完成）

- **风向显示/选择（对齐安卓 3.26.293）**：CarStatus 新增 `acWindMode/seatHeat/seatVent/swHeat/seatType` 回读字段 + `AC_WIND_CN/windText/seatLevelText/swHeatText` 表；CloudController 解析 getStatusNow 报文（键名 snake/camel 双候选，**未实测**本车是否带键，拿不到一律「未上报」，sw_heat 真值可为 -1=开，哨兵改用 -2，新增带符号 pickSigned）；AppStore.copyFields 并入快照回填。
- **OPENAIR 完整参数包**：`BydAccount.buildAcParamsJson` 新增 windMode 可选位（仅 1~6 带、字符串值、字母序在 timeSpan 之后，与安卓同口径）。ClimatePage：风向数值位可点 → bindSheet 六档选择（0 关闭不提供手选）；空调未跑时只做本地挂起选择（「随立即开启一起下发」），运行中改向整包 OPENAIR 下发；乐观高亮 TTL 30s、失败回退（安卓 9475 行口径）。
- **极小板钮（对齐安卓 3.26.293 AC_MINI）**：状态窗下方新增三行——座椅加热/通风（关·低·高）、方向盘加热（开·关）；能力判定照安卓（seat_type=0 无此功能 / 缺失未上报；sw_heat 0=无此功能、3=未上报；airDefrost 实测非前除霜状态，**不做前除霜格**）；下发走新增指令 `seatClimate`→VENTILATIONHEATING（CarCommands 加行，cloudCmd 逐字照抄安卓 CMDS），参数 `buildSeatParamsJson` 整包、默认值逐字照抄 Kotlin seatParams 3.22.04/3.26.145 定案（加热缺省 3=关、通风/其余缺省 0=不参与、三排四路补 0、chairType 主驾 '1'）；pending 中不可重复点、失败回退。
- **预约备车只留定时（293）**：鸿蒙工程无「立即备车」页签（grep 无备车 UI），本项**不适用**，无需删改。

自检：改动文件括号差与基线一致；CarAction 联合类型已扩展，CommandSpec 表、commandLabel 自动生效；controlParamsMap 携带通道为通用逻辑（非空调专用），seatClimate 无需额外接线。蓝牙/云端行为**未实测**。

## B3 设置与联动（进行中）

- **控车确认重构（对齐安卓 3.26.231 ★★★ 审核）**：新增 `common/ConfirmGate.ts`（cfmAsk 三档模式：sensitive 默认只拦 解锁/后备箱开·关/启动/熄火/升窗/透气；all 全部确认；off 全部直发并如实警告——安卓 1739 行同口径）。文案表 CFM_ACTS 照安卓原表逐条移植（每句说清"按下去会发生什么"，危险动作确认按钮 danger 色）。HomeView.confirmFire 从"只有启动/尾箱硬编码弹窗"改为统一走 cfmAsk；设置页「权限与保活」卡尾新增三档选择行（新键 cfm_mode，同步落盘）。桌面卡片/通知按钮不走确认（与安卓一致：卡片即点即发）。

- **上电方式统一（对齐安卓 3.26.262）**：`DoorStartWatcher.src()` 固定返回 ble —— 判据来源二选一取消（旧盘值只记一次迁移日志后忽略）；新增「解锁上电」（键 unlock_start_enable，对齐安卓 3.24.13）：解锁成功即按共用「上电方式」直接发一次，与拉门上电在原生层互斥（set 任一另一个自动关）；上电方式二选一沿用 door_start_cmd 键并升级为三条自动上电（拉门/解锁/刹车）共用：上电=只走云端启动、开空调=只走蓝牙 0x03。刹车上电（MicroSwitch）按共用方式分流：ac_on 档经新注入钩子 onAcAlternative 改发蓝牙 acOn；power 档**保留本工程用户点名的 0xFA**（2026-11-25 口径未破坏，偏离安卓"power=云端启动"一点已在注释注明，待真机复标定）。蓝牙页新增「解锁上电」开关行与「上电方式」二选一胶囊行（三开关任一开着才显示，安卓 anyOn 同口径）。

## 待办

- B4 云端行程与能耗页
- B5 高德 key + 逆地理、诊断包上传钩子
