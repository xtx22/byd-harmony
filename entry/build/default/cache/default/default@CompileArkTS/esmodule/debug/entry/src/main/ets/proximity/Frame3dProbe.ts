import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { Forensics } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
import type { CarStatus } from '../model/CarStatus';
/**
 * ★ 2026-11-11（用户：「删除 0x3D 位活动诊断」）：**界面卡片已下线，本模块保留。**
 *
 *   删的是 `BleView` 里那张「0x3D 位活动诊断」卡（含 `Slot3dCell`、`refreshDiag3d`
 *   与 1s 定时器），不是这个解析器 —— 它还在给两个真实功能供数：
 *     · `DkCarController` 的锁/窗/尾箱校验（`freshLockFlag` / `windowFlag` / `trunkLidVal`）；
 *     · `DoorStartWatcher` 的拉门自动上电判据（读同一批槽位）。
 *
 *   下面这些 `xxxText()` 文本化方法原本只给面板用，现在没有调用方 —— 留着是因为
 *   它们是"帧内容 ↔ 人话"的唯一映射，排查时往日志里打一行比临时加代码快得多。
 *   `reset()` / `snapshot()` / `rows()` 同理。真嫌冗余可以整组删，不影响任何判定。
 *
 * ★ 2026-11-07（用户：「加一个『0x3D 位活动诊断』面板」）：
 *
 *   **把 0x3D 车况帧里那 16 个 2bit 槽的「活动画像」记下来，供面板实时显示。**
 *
 * ## 为什么需要它
 *   安卓从 0x3D 里读门位靠官方 `BtJniUtils.parseCarConditionStatus`（在 so 里，
 *   没有字段偏移文档）；鸿蒙没有这层 API，只能自己反推「哪 2bit 是哪扇门」。
 *
 *   真机实测（`dl.json`，90 帧 0x3D）已经把两件事坐实：
 *     · **帧结构可完整重建** —— `A5 5A | 3D | 00 | 03 | 页 | 8B 数据 | FF | 掩码 | 00 |
 *       CRC8 | F5 FA`，20 字节定长，**CRC8/0x07（初值 0，覆盖 b0..b16）90/90 帧全中**；
 *     · **b6..b9 是 16 个 2bit 状态槽** —— 83 个有效帧里这些槽只取 1 / 2
 *       （14 个槽从不取 0、从不取 3），且双向翻转后回到稳定基线，是典型的状态枚举打包。
 *   ⇒ 「帧里有门位」已经证实；映射则靠人做单变量实验坐实。
 *
 * ## 标定结果（2026-11-07，四门已全部完成）
 *   ① 主驾门开关 4 次 → **b6.0 翻 8 次**，同期其余 12 个槽全 0（b7.2/b7.3/b8.2 长期停在 2；
 *      11-08 才知道 b7.2/b7.3 是门锁、b8.2 是后备箱开闭，见下方「锁位全图」）。
 *   ② 右前 → 右后 → 左后 各开关 4 次 → **b6.0 翻 0，b6.1 / b6.2 / b6.3 各翻 8 次**。
 *   ⇒ **b6 的四个 2bit 组就是四扇门**：
 *        b6.0 = 左前（主驾）· b6.1 = 右前 · b6.2 = 左后 · b6.3 = 右后，1 = 关 / 2 = 开。
 *      ★ 2026-11-09 夜用户复核修正后门左右：b6.2 是**左后**、b6.3 是**右后**
 *        （11-08 记反了；当时 ② 那轮"右前→右后→左后"三扇齐翻、次数相等，
 *        只能定到"非主驾三门"，左右是靠单扇开合的画面认的，认反了）。
 *   `DoorStartWatcher` 的蓝牙判据已按此固定解析，不再自标定。
 *   本面板继续保留：① 复核判据在实车上是否真的按预期翻；② 复核**门锁位**。
 *
 * ## 门锁位（2026-11-07 夜 · 第三轮实车）
 *   第一轮只做「上锁/解锁各 2 次」，结果是 b7.0 与 b7.2/b7.3/b8.0/b8.1/b8.2 **各翻 4 次**。
 *   4 是偶数 ⇒ 每个槽都从原值回到原值，**光靠计数分不出谁是谁**，于是加了变化流水。
 *   流水一对时刻就定了（23:10:51 → 23:11:55）：
 *     · 23:10:51 刚建链、车未锁（云端 门锁=0）：**b7.0 = 2**，其余非门位全 1；
 *     · 23:11:51 远离触发自动上锁，23:11:55 那一帧：**b7.0 2→1**，
 *       同一帧 b7.2 / b7.3 / b8.0 / b8.1 一起 1→2；
 *     · 之后 7 分钟 b7.0 一直是 1，与云端「已锁」（23:12:52 门锁=1）一致。
 *   ⚠ 反例别误读：17:50:38 主驾门开（b6.0 = 2）时 b7.0 仍是 1 —— 那是**从车内开门**，
 *   锁止并没解除；车外解锁后开门（09:52:59）b7.0 才是 2。判锁只看 b7.0，别用"门开没开"推。
 *
 * ## 锁位全图（2026-11-08 第四轮实车 · 第五轮修正 13:12~13:32 复测）
 *   ⚠ **判整车锁请读 b7.2 / b7.3 / b8.0 / b8.1（四门锁），不要读 b7.0。**
 *
 *   11-07 那轮把 b7.0 定成「门锁」、把 b7.2/b7.3/b8.0/b8.1 猜成「锁车联动的后视镜/车窗」，
 *   锁车实测后前者对、后者错；到 11-08 13:12~13:32 这一轮（一小时内两次锁车 + 两次解锁 +
 *   四开门）才把两者彻底分开：
 *     · **b7.0 = 后备箱锁块（锁止状态）**：1 = 锁止 / 2 = 未锁止 ——
 *       全程 40 分钟**只随后备箱开合翻过**，锁车/解锁时纹丝不动（一直 1）。
 *       11-07 之所以看到它跟着锁车翻，是因为那次同时开了后备箱 —— 因果关系认反了。
 *       ⇒ 它**只能**当"后备箱锁块"读，**不能**当整车锁（否则整车解锁后仍报"已上锁"）。
 *     · **b7.1 = 引擎盖/前备箱**；
 *     · **b7.2 / b7.3 / b8.0 / b8.1 = 四门锁**：**2 = 已上锁 / 1 = 未上锁** ——
 *       13:13:18 四槽同帧 1→2（锁车）、13:20:04 同帧 2→1（解锁），
 *       与云端 `门锁` 1/0 逐条吻合；中间帧可见逐门翻（b7.2+b8.0 先、b7.3+b8.1 后），
 *       所以是四扇门各自一把锁，不是整车一个状态复制四份。
 *       **四门全 2 = 整车已锁；任一门 1 = 未锁**（这是 `lockFlag()` 的唯一口径）。
 *     · **b8.2 = 后备箱（开闭）**：**开 = 1 / 关 = 2**，与门方向相反 ——
 *       这解释了它为什么"长期停在 2"（关着是常态），11-07 误读成"常开项"。
 *   尚未标定：b9.3（疑为天窗位置，见下方 `WINDOW_SLOTS` 头注）。
 *
 * ## 电源位：**不在 15 个已标定槽里**，那是全部结论 —— 不是"0x3D 里没有"
 *   ★ 2026-11-09 晚（用户：「别把『15 槽无电源位』当成『0x3D 无电源位』」）：
 *   旧注释写"0x3D 里没有电源位"，这是**把已标定的 15 个槽当成了整帧**。
 *   8 个数据字节（b6..b13）确实被 16 槽 + 4 个百分比占满，但整帧还有 b5、b14、b15：
 *     · b3 / b4 / b16 实测恒为 `00 / 03 / 00`，b14 恒 `FF` ⇒ 不是数值；
 *     · **只剩 b5（页号）与 b15（掩码）两块没认领**，电源位（安卓 `readyLight`）
 *       若真在 0x3D 里，只可能藏在这两个字节里。
 *   11-09 晚用 12 份日志 / 10014 帧做过位级对齐（上电 3901 / 熄火 6113，±180s 配对）：
 *     b5.1 差 0.62、b15.4 差 0.59 —— **都是弱相关，没有任何一位能分离两组**。
 *     原因是页号/掩码描述的是"这一帧推的是什么"（快照类型），上电期间车机推的
 *     快照类型确实不同，但两组**互相有重叠**，拿它当电源判据必然误报。
 *   ⇒ 结论收紧为：**"已标定槽里没有电源位；b5 / b15 是待定位候选，尚未证实"**。
 *     真值仍走 `CarStateBle` 的回执 + 云端（见 `PowerProbe` 的自动排查）。
 *   ★ 2026-11-08（用户：「熄火车窗状态都改为蓝牙连接时优先蓝牙判断」）：
 *     **四窗先按候选槽接入** —— b8.3/b9.0/b9.1/b9.2（下标 11/12/13/14，1 关 / 2 开），
 *     当时 `WIN_CALIBRATED = false`：120 帧样本全是 0x15/1（四窗全关形态），
 *     没观测过开窗，属于推断而非标定 ⇒ 首页暂不采信，先在诊断面板里与云端对照。
 *   ★ 2026-11-08 14:24（用户实车确认，标定完成）：
 *     **b8.3 = 左前 · b9.0 = 左后 · b9.1 = 右前 · b9.2 = 右后**（1 = 关 / 2 = 开）。
 *     槽位与方向都对上了 ⇒ `WIN_CALIBRATED` 置 true，首页车窗从此**帧优先**
 *     （`CarStateBle.windowClosed()` 先读帧，20s 内新鲜就用，过期才交回回执/云端）。
 *
 * ## 为什么要有「变化流水」
 *   计数只能告诉你"翻了 N 次"。门锁这类"锁车时陪着一起动的槽"计数全是偶数，
 *   唯一能分开它们的是**方向**（谁 2→1）和**同帧关系**（谁陪着谁动）。
 *   ⇒ 除了累计计数，还记**最近若干次变化的流水**（时刻 + 槽 + 旧值→新值），两个方向都记。
 *
 * ## 帧间隔带来的精度上限
 *   帧由车机在车况变化时主动推（同秒可连推数帧），**同一帧内的多个变化无法再分先后**。
 *   流水能给的顺序精度 = 一个推送批次，够定门锁（单次上锁 → 只有一两个槽动），
 *   但不足以区分"同一帧内谁先"。
 *
 * ## 职责边界（很重要）
 *   本类**只观测**：不判断、不触发、不改任何控车行为。
 *   `DoorStartWatcher` 的门位判据要不要按这里的结论改，是另一件事 ——
 *   先把事实观测准，再谈判据，顺序不能反。
 *
 * ## 槽位布局（推导依据见上）
 *   b6..b9 共 4 字节 × 每组 2bit = 16 槽：
 *     bit[0:1] → b*.0　bit[2:3] → b*.1　bit[4:5] → b*.2　bit[6:7] → b*.3
 *   实测值语义：**1 = 关 / 正常，2 = 开 / 异常**。
 *   `0x55` = 01 01 01 01 = 四组全 1 = 四门全关（与安卓注释里的门编码一致）。
 *   `0x65` = b8 的组 2 常为 2 —— 这**不是**车门（车锁着不可能一直开着）；
 *   11-08 实测定案：b8.2 = 后备箱开闭（开 = 1 / 关 = 2，与门方向相反），关着是常态所以常停在 2。
 *
 * ## 一个已知的样本陷阱
 *   每次建链后的**首帧快照页**（页号 0x19 / 0x01）里 b10..b13 是 `FF FF FF FF`
 *   = 「未采集」占位，此时 b6..b9 也是半成品（`00 04 00 00` → `00 A4 0A 00` → `55 A5 6A 15`
 *   逐帧爬升）。这类帧计入「总帧数」，但**不计入位统计**，否则会把上电瞬态当成门在动。
 */
/** 一个 2bit 状态槽的实时画像（一次性快照，UI 直接拿去渲染）。 */
export interface Slot3d {
    /** 显示名：b6.0 ~ b9.3 */
    id: string;
    /** 所在原始字节下标（相对整帧，6..9） */
    byte: number;
    /** 该字节内的组号 0..3（组0=bit0-1 … 组3=bit6-7） */
    grp: number;
    /** 当前值：-1 = 还没收到有效帧；0 / 1 / 2 / 3 */
    val: number;
    /** 出现过「2」（开/异常）的帧数 —— 占 validFrames 的比例越大越不像车门 */
    openSeen: number;
    /** 出现过「0」（未定义）的帧数 —— 有值就说明这槽编码域不干净 */
    zeroSeen: number;
    /** 值翻转次数 —— 车门一次开关至少翻 2 次 */
    flips: number;
    /** 最近一次翻转时刻（0 = 从未） */
    lastAt: number;
    /**
     * 快照时刻是否「刚动过」（`HOT_MS` 内翻过）。
     * ★ 特意放进快照而不是让 UI 自己调 `Date.now()` 比：@Builder 里的静态调用不参与
     *   状态追踪，定时器一变就可能不重算。算在快照里 = 每次刷新一定带新值。
     */
    hot: boolean;
}
/**
 * 一帧 0x3D 的「页号 + 掩码」快照（`Frame3dProbe.pageMask()` 的返回）。
 *
 * 为什么把这两个字节单独做成类型：它们是**除 16 个槽与 4 个百分比之外，
 * 唯一还没被认领的两块数据**，也是"电源位到底在不在 0x3D 里"这个问题的
 * 全部剩余可能（b3/b4/b16 实测恒为 00/03/00，b14 恒 FF）。
 */
export interface PageMask3d {
    /** b5 页号（0x01 / 0x03 / 0x09 / 0x0B / 0x11 / 0x13 / 0x19 …），-1 = 没数据 */
    page: number;
    /** b15 掩码（0x00 / 0x10 / 0x12 / 0x16 / 0x20 / 0x22 / 0x26 …），-1 = 没数据 */
    mask: number;
    /** 这组读数距今多久（ms），-1 = 从来没收到过帧 */
    ageMs: number;
}
/**
 * 一次槽位变化（「变化流水」的一行）。
 *
 * ★ 为什么要它：定位门锁位时，计数只能告诉你"这槽翻了 4 次"，
 *   而 4 是偶数 —— 从原值出发回到原值，任何随锁车往返的槽都是这个数，
 *   根本分不出谁是谁。能分出来的是**方向**（1→2 还是 2→1）和**先后**。
 */
export interface Ev3d {
    /** 槽名，如 b6.0 */
    slot: string;
    /** 变化前的值 */
    from: number;
    /** 变化后的值 */
    to: number;
    /** 时刻 HH:MM:SS（帧到达时间） */
    clock: string;
    /** 距快照时刻多少秒（快照时算好，UI 不再取 Date.now —— 静态调用不参与状态追踪） */
    ageSec: number;
}
/** 内部流水条目：只存时刻戳，显示用的字符串在快照时现算。 */
interface Ev3dRaw {
    slot: string;
    from: number;
    to: number;
    at: number;
}
/**
 * 流水的一行（同一帧内的多个变化合并成一行）。
 *
 * 合并的理由：同一推送批次里的帧几乎同时到，**同一帧里的变化本来就不分先后**，拆成多行反而会
 * 让人误以为有顺序；合并后"这一帧同时动了这几个"才是一句真话。
 */
export interface EvRow3d {
    /** 时刻 HH:MM:SS */
    clock: string;
    /** 距今简短值：3s / 2min / 1h */
    age: string;
    /** `b6.1 1→2 · b6.2 1→2` */
    text: string;
    /** 这一行里有没有"变成 2"（有就高亮，方便扫出"开"的方向） */
    up: boolean;
}
/** 一帧的「页号 + 掩码」原文（`pmHist` 的元素，只留原始数，显示时现算）。 */
interface PmRaw {
    /** b5 页号 */
    page: number;
    /** b15 掩码 */
    mask: number;
    /** 该帧到达时刻 */
    at: number;
}
export class Frame3dProbe {
    /** 承载状态槽的 4 个字节（原始帧下标）。 */
    static readonly SLOT_BYTES: number[] = [6, 7, 8, 9];
    /** 槽总数 = 4 字节 × 4 组。 */
    static readonly SLOT_COUNT: number = 16;
    /** 一帧 0x3D 的定长。 */
    static readonly FRAME_LEN: number = 20;
    /** 判定「这槽刚动过」的窗口：面板据此高亮。 */
    static readonly HOT_MS: number = 5000;
    /** 变化流水保留条数（新→旧）。16 条够一次单门实验看全，也不至于把面板撑太长。 */
    static readonly EV_KEEP: number = 16;
    /**
     * 后备箱锁块槽在 `slots` 里的下标（= b7.0）：1 = 锁止 / 2 = 未锁止。
     *
     * ★ 2026-11-08 第五轮修正：它**只随后备箱开合翻**，锁车/解锁时不动
     *   （40 分钟实车数据全程 = 1，同期整车锁翻了 4 次）。所以：
     *   · 只给诊断面板显示用（"后备箱锁块当前锁止没有"）；
     *   · **绝不能**拿它判整车锁 —— 以前就是读它，导致车已解锁、界面还挂"已上锁"。
     *   槽序是 b6.0..b6.3 / b7.0..b7.3 / b8.0..b8.3 / b9.0..b9.3，所以 b7.0 = 第 5 个 = 下标 4。
     */
    static readonly LOCK_SLOT: number = 4;
    /**
     * **四门锁**槽在 `slots` 里的下标 —— 整车锁的唯一口径。
     *
     * b7.2 → 下标 6、b7.3 → 7、b8.0 → 8、b8.1 → 9（槽序见文件头）。
     * 13:13:18 同帧 1→2（锁车）、13:20:04 同帧 2→1（解锁），与云端 `门锁` 1/0 逐条吻合。
     */
    static readonly DOOR_LOCK_SLOTS: number[] = [6, 7, 8, 9];
    /** 门锁方向（与 b7.0 相反）：2 = 已上锁。 */
    static readonly DOOR_LOCKED: number = 2;
    /** 门锁方向：1 = 未上锁。 */
    static readonly DOOR_UNLOCKED: number = 1;
    /**
     * 后备箱盖开闭槽在 `slots` 里的下标（= b8.2，11-08 实测：开 = 1 / 关 = 2）。
     *
     * ★ 只给诊断面板显示用（"后备箱开着没有"）。
     *   以前还拿它给 b7.0 的"未锁"做消歧 —— 判据改读四门锁后**不再需要**：
     *   后备箱开合不影响四门锁的读数（13:12~13:32 实录：后备箱全程关，四门锁照常翻）。
     *   b7.0 = 4、b8.0 = 8 ⇒ b8.2 = 8 + 2 = 下标 10。
     */
    static readonly TRUNK_LID_SLOT: number = 10;
    /** b8.2 的两个方向值（与门相反）：开 = 1 / 关 = 2。 */
    static readonly LID_OPEN: number = 1;
    static readonly LID_CLOSED: number = 2;
    /**
     * **四窗的槽位（2026-11-08 实车标定完成）** —— b8.3 / b9.0 / b9.1 / b9.2（下标 11/12/13/14）。
     *
     * ## 槽位对照（用户开窗逐一实测确认）
     *     b8.3 = 左前 · b9.0 = 左后 · b9.1 = 右前 · b9.2 = 右后
     *   顺序与本数组严格一一对应，扇位中文名见 `WINDOW_NAMES`（同下标）。
     *   16 个槽至此定死 15 个，只剩 **b9.3** 没有归属（全关形态下恒 0）。
     *   ★ 2026-11-09 晚：b9.3 的最可能身份是 **天窗位置**（安卓 `sunroofLocation`，
     *     编码 0~3 四档、0 = 全关）—— 10526 帧恒 0 与"天窗从没开过"自洽，
     *     不是"没有这一位"。**没开过天窗之前不许当已标定用。**
     *
     * ## 编码（与四门同向）
     *   1 = 关 / 2 = 开。任何一槽取到 0 / 3（编码域外）⇒ 整条判据作废，退回云端，
     *   绝不拿一个可疑值去改主界面的结论。
     *
     * ## 怎么复核
     *   蓝牙页「0x3D 位活动诊断」→ 车窗对照行会逐扇列出 `左前=1 左后=1 右前=2 右后=1`，
     *   与实车开的那扇窗对得上即可。上电瞬态帧里 b8 会整字节变 0xAA（四组全 2），
     *   那种帧会被 `windowFlag()` 直接判废。
     */
    static readonly WINDOW_SLOTS: number[] = [11, 12, 13, 14];
    /** 与 `WINDOW_SLOTS` 同下标的扇位名（诊断面板 / 首页文案用）。 */
    static readonly WINDOW_NAMES: string[] = ['左前', '左后', '右前', '右后'];
    /** 车窗方向（与四门同向）：1 = 关。 */
    static readonly WIN_CLOSED: number = 1;
    /** 车窗方向：2 = 开。 */
    static readonly WIN_OPEN: number = 2;
    /**
     * 四窗判据是否已被实车标定 —— **true（2026-11-08 14:24 用户确认槽位后开启）**。
     *
     * 为 true 时 `freshWindowFlag()` 在帧新鲜期内直接给结论，`CarStateBle` 据此
     * 让首页「车窗」一段走帧优先；帧过期（>20s）才退回蓝牙关窗回执 / 云端。
     * 若哪天实车发现方向相反（全关却报"有窗开着"），把它改回 false 即可立刻
     * 退回云端，界面不会撒谎 —— 这是这条判据唯一的逃生阀。
     */
    static readonly WIN_CALIBRATED: boolean = true;
    /** **b7.0（后备箱锁块）**的语义：1 = 锁止。别与 `DOOR_LOCKED` 混用，方向相反。 */
    static readonly LOCK_LOCKED: number = 1;
    /** **b7.0** 的语义：2 = 未锁止。 */
    static readonly LOCK_UNLOCKED: number = 2;
    // ── 逐槽累计 ──────────────────────────────────────────────────────
    private static slots: Slot3d[] = [];
    // ── 整帧累计 ──────────────────────────────────────────────────────
    /** 收到的 0x3D 原始帧数（含未采集快照页）。 */
    private static raw: number = 0;
    /** 参与位统计的有效帧数。 */
    private static valid: number = 0;
    /** CRC 不符的帧数 —— 有值就说明分包/截断有问题，位统计不可信。 */
    private static bad: number = 0;
    /**
     * 上电瞬态帧数（b6..b9 全 0xAA）—— 建链/上电那几帧的半成品，整帧丢弃，
     * 只计数供面板解释"为什么少了一帧"。
     */
    private static transient: number = 0;
    /**
     * ★ 2026-11-14（探针③实车实测后新增）：**「未初始化快照」帧数（b15 掩码 = 0x00）**。
     *
     * 实测样本（01:37:59，熄火已锁）：
     *   `A5 5A 3D 00 03 01 11 24 42 15 00 00 FF FF FF 00 00 48 F5 FA`
     *   —— b6..b9 = `11 24 42 15`（半成品）、b10..b13 = `00 00 FF FF`、**b15 = 0x00**。
     * 这类帧是车机快照还没填完就推出来的，**不是有效车况**，整帧丢弃（见 `onFrame` 的闸门）。
     * 只计数 + 留一行原文，供排查时解释"为什么少了一帧"。
     */
    private static uninit: number = 0;
    /** 最近一次丢弃「未初始化快照」的时刻与原文（0 / 空 = 从没遇到）。 */
    private static lastUninitAt: number = 0;
    private static lastUninitHex: string = '';
    /** 最近一帧的 b6..b9 十六进制。 */
    private static lastSlotsHex: string = '';
    /**
     * ★ 2026-11-09（用户：「四窗百分比：b10~b13 已经在手上」）：
     * 最近一帧**有效**帧的四窗开度百分比（左前/左后/右前/右后，与 `WINDOW_NAMES` 同序）。
     *
     * 来源就是 b10..b13 —— 官方 SDK（`parseCarConditionStatus` 的
     * `doorWindowPercentLeftFront/LeftRear/RightFront/RightRear`）与安卓上游
     * `buildBrief()` 的 `windows[]` 用的都是这四个字节，单位直接是百分比（0~100）。
     * 我们用 5500+ 帧复核过：b10/b11/b12/b13 全部落在 0~100 或 0xFF（未采集），
     * 且与四窗槽位一一吻合（槽=1 关 ⇒ 98% 的帧百分比为 0；槽=2 开 ⇒ 绝大多数 >0）。
     *
     * 空心数组 = 这一帧没有百分比数据（b10..b13 有 0xFF，即"未采集快照页"），
     * 此时一切读数退回槽位/云端，绝不把 0xFF 当 255% 显示。
     */
    private static winPct: number[] = [];
    /** `winPct` 所属帧的到达时刻（0 = 当前没有百分比数据）。 */
    private static winPctAt: number = 0;
    /**
     * ★ 2026-11-09 晚（用户：「别把『15 槽无电源位』当成『0x3D 无电源位』」）：
     * **页号（b5）与掩码（b15）的结构化读数**，给 `PowerProbe` 做电源位排查用。
     *
     * 为什么单独留字段，而不是从 `lastMeta` 那串字里抠：
     * 面板用的 `lastMeta` 是给人看的拼接串（"页 0x0B · 掩码 0x12 · CRC ✓"），
     * 探针要的是**可比较的整数**；两者共用一份数据但用途不同，别互相将就。
     *
     * 记的是**每一帧**（含 pristine / CRC 错），因为它们才是"这一帧长什么样"的原文；
     * 探针自己会再判一次新鲜度与有效性（`validAgeMs()`）。
     */
    private static lastPage: number = -1;
    private static lastMask: number = -1;
    /** `lastPage` / `lastMask` 所属帧的到达时刻。 */
    private static lastPageMaskAt: number = 0;
    /**
     * ★ 2026-11-09 夜（用户：「面板中没有 b15」）：最近 `PM_KEEP` 帧的「页号 + 掩码」原文。
     *
     * 为什么单个值不够：b15 实测只在 0x00/0x10/0x12/0x16/0x20/0x22/0x26 之间取值，
     * 而且**同一状态下会来回切**（10014 帧里 18% 的上电帧仍是 0x20）。面板只显示
     * "此刻是多少"时，人看到 0x10→0x20 会以为是电源位在跳，其实多半是帧类型在换。
     * 把最近几条并排摆出来，"稳定值"和"来回切"一眼可分。
     */
    private static pmHist: PmRaw[] = [];
    /** `pmHist` 保留条数（够看清切换模式即可，面板一行放得下）。 */
    static readonly PM_KEEP: number = 8;
    /** 最近一帧的页号 / 掩码 / CRC 结论。 */
    private static lastMeta: string = '';
    /** 最近一帧（含 pristine / CRC 错）到达时刻。 */
    private static lastAt: number = 0;
    /**
     * ★ 2026-11-07：最近一帧**有效**帧的到达时刻（pristine / CRC 错不算）。
     *
     * 为什么要单独记：`slots[].val` 只在有效帧里更新，而 `lastAt` 连半成品帧也会刷新。
     * 门锁这种"要拿去当判据"的读数必须按**有效帧**算新鲜度，否则上电瞬间的半成品帧
     * 会让一帧陈旧的锁值看起来像刚读到的。
     */
    private static lastValidAt: number = 0;
    /**
     * ★ 2026-11-09 夜（用户：「锁位有效期改成连接期间一直有效，断开才清」）：
     *
     * 为什么不能只按"帧龄 12s"算：0x3D 是**事件驱动**的 —— 车况一变（开关门 / 上锁
     * 解锁 / 窗动 / 上电）车机就推，爆发时同一秒能连推 5~6 帧；但**静止时可能几十分钟
     * 一帧没有**（22:30 实测：连上后 38 秒零帧；0x40 之后 46 秒零帧）。按"12s 内必须
     * 有帧"判，锁位几乎永远"取不到"，自动进通道根本进不去。
     *
     * 正确口径：**同一条 GATT 连接内，最后一次有效帧的槽位一直有效** —— 状态真变了
     * 车机必推帧，没推就是没变；只有断开才作废（断开期间可能被钥匙改状态）。
     * 但**跨连接**绝不能沿用：上一条连接留下的槽位可能已经过期（11-09 22:04 事故：
     * 拿半小时前的"四门全锁"去进通道，车机只回空受理）。
     */
    private static linkUp: boolean = false;
    /** 本次连接建立的时刻（用它区分"本连接收到的帧"与上一条连接的残留）。 */
    private static linkUpAt: number = 0;
    /** 最近一次翻转的描述与时刻。 */
    private static changeDesc: string = '';
    private static changeAt: number = 0;
    /** 变化流水（新→旧，最多 `EV_KEEP` 条）。 */
    private static events: Ev3dRaw[] = [];
    // ══════════════ 采集 ══════════════
    /**
     * 每收到一帧 0x3D 车况推送就调一次（由 `BleDownlink` 的 CTRL2 分支转发）。
     * 不是 0x3D / 长度不足时**零开销**直接返回。
     */
    /** 页帧取证：上一条记录的电源字节 / 时刻 / 云端四字段签名（变化即记，同值 60s 兜底一条）。 */
    private static probeLastPage: number = -1;
    private static probeLastAt: number = 0;
    private static probeLastSig: string = '';
    /**
     * ★ 2026-11-13（用户：「非常规页整帧 + 当刻云端四字段，唤醒一次就自动出结论」）：
     * **页帧取证行** —— 每一条同时带「整帧 20B」与「当刻云端 4 字段」。
     *
     * 为什么必须两份在一起：这 4 项（readyLight / powerGear / 空调 / 整车状态）
     * 在常规页（0x01/0x03）里已被证明没有承载位（见 CarPower 文件头的逐字节对照），
     * 只能靠"同一时刻两边都有值"来做分离度判断。日志按时间戳人工对已经错过一次，
     * 所以这里直接把两边拼进一行。
     *
     * ★★ 3.06.60 修正（03:00 实测定案）：这里取的 `d[5]` **不是"页号"** ——
     *   它就是电源字节（b5 bit0-1=powerGear、bit3=READY）。00:55:29 的 0x0B 与
     *   00:59:36 的 0x09 曾被误判成"非常规页·候选"，其实分别是「启动（READY 亮）」与
     *   「已断电但 READY 未落」。所以：日志改叫 b5，并直接把 pg/READY 拆出来；
     *   分类改成「含 READY 置位 / 未启动 / 未知组合」，不再有"非常规页"这个说法。
     *
     * 触发条件（三选一，避免刷屏）：b5 变 / 云端四字段变了 / 同值满 60s。
     * 落两处：`forensics.csv`（`3D_PAGE` 行，可直接导表）+ `app.log`（好 grep）。
     * ⚠ 纯取证：不参与任何判定，不改 `CarPower` 的返回值。
     */
    private static probePageSample(d: Uint8Array): void {
        const s: CarStatus = AppState.carStatus;
        const ct: number = s.dataTime > 0 ? s.dataTime * 1000 : s.updateAt;
        const cloudAgeS: number = ct > 0 ? Math.floor((Date.now() - ct) / 1000) : -1;
        const b5: number = d[5];
        const pgBits: number = b5 & 0x03;
        const readyBit: number = (b5 & 0x08) !== 0 ? 1 : 0;
        const sig: string = 'pg=' + s.powerGear + '/eo=' + s.engineOn +
            '/ac=' + s.acOn + '/veh=' + s.vehState;
        const now: number = Date.now();
        const changed: boolean = sig !== Frame3dProbe.probeLastSig;
        if (b5 === Frame3dProbe.probeLastPage && !changed &&
            now - Frame3dProbe.probeLastAt < 60 * 1000) {
            return;
        }
        Frame3dProbe.probeLastPage = b5;
        Frame3dProbe.probeLastAt = now;
        Frame3dProbe.probeLastSig = sig;
        const hex: string = Frame3dProbe.hexAll(d);
        const kvs: string = 'b5=0x' + Frame3dProbe.hexByte(b5) +
            ';pgBits=' + pgBits + ';ready=' + readyBit +
            ';mask=0x' + Frame3dProbe.hexByte(d[15]) +
            ';b3=0x' + Frame3dProbe.hexByte(d[3]) +
            ';b4=0x' + Frame3dProbe.hexByte(d[4]) +
            ';hex=' + hex +
            ';pg=' + s.powerGear + ';engineOn=' + s.engineOn +
            ';ac=' + s.acOn + ';veh=' + s.vehState +
            ';cloudAgeS=' + cloudAgeS + ';cloudSrc=' + s.source;
        Forensics.ev('3D_PAGE', kvs);
        Logger.add('[0x3D取证] b5=0x' + Frame3dProbe.hexByte(b5) +
            '（电源 pg=' + pgBits + ' READY=' + readyBit + '）' +
            ' 掩码 0x' + Frame3dProbe.hexByte(d[15]) + ' 整帧 ' + hex +
            ' | 云 ' + sig + ' ' + (cloudAgeS >= 0 ? cloudAgeS + 's 前' : '无车况') +
            (readyBit === 1 ? '（READY 置位 = 已启动）'
                : (b5 === 0x01 || b5 === 0x03 ? '（未启动·常规）' : '（未知组合）')));
    }
    static onFrame(d: Uint8Array): void {
        if (d.length < Frame3dProbe.FRAME_LEN) {
            return;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A || d[2] !== 0x3D) {
            return;
        }
        Frame3dProbe.ensure();
        Frame3dProbe.raw++;
        Frame3dProbe.lastAt = Date.now();
        // CRC8/0x07，初值 0，覆盖 b0..b16，校验字节在 b17（实测 90/90 帧成立）
        const calc: number = Frame3dProbe.crc8(d, 17);
        const crcOk: boolean = calc === d[17];
        if (!crcOk) {
            Frame3dProbe.bad++;
        }
        // ★★★ 2026-11-14（用户：「把 b15==0x00 的"未初始化快照"帧在判据里排除」）：
        //   **掩码 b15 = 0x00 ⇒ 整帧不进任何判据，在这里就掉头。**
        //   实测样本（01:37:59）：A5 5A 3D 00 03 01 11 24 42 15 00 00 FF FF FF 00 00 48 F5 FA
        //   —— b6..b9 是半成品 `11 24 42 15`，b10..b13 = `00 00 FF FF`，掩码 0x00。
        //   为什么必须挡在**这里**（而不是像 pristine 那样放在后面）：
        //     ① 若放行，`lastValidAt` 会被刷新 ⇒ 复核补锁的"帧新鲜"判据（`validAgeMs`）
        //        会以为手上有一帧刚到的车况，可能据此判"已达/未达"；
        //     ② `lastPage/lastMask` 会被写成 `0x01 / 0x00` ⇒ `pageMask()` 给 `CarPower`
        //        一个不存在的掩码；
        //     ③ 槽位会被半成品覆盖 ⇒ 首页门锁/车窗凭空跳一句。
        //   ⇒ 只记计数与一行原文（排查时要能看见它来过），其余状态一律不动。
        if (d[15] === 0x00) {
            Frame3dProbe.uninit++;
            Frame3dProbe.lastUninitAt = Date.now();
            Frame3dProbe.lastUninitHex = Frame3dProbe.hexAll(d);
            Logger.add('[0x3D] 丢弃「未初始化快照」帧（b15=0x00，整车况未采集）：'
                + Frame3dProbe.lastUninitHex);
            return;
        }
        const slotsHex: string = Frame3dProbe.hexRange(d, 6, 10);
        Frame3dProbe.lastSlotsHex = slotsHex;
        // ★ 2026-11-09 晚：页号 / 掩码结构化保存（电源位排查的唯一两个候选字节）。
        //   放在 pristine 判断**之前** —— 未采集快照页恰恰是"上电刚醒"那几帧，
        //   正是探针最想要的样本，不能因为 b10~b13 全是 FF 就把页号也丢了。
        Frame3dProbe.lastPage = d[5];
        Frame3dProbe.lastMask = d[15];
        Frame3dProbe.lastPageMaskAt = Date.now();
        // ★ 2026-11-13（用户：「readyLight / powerGear / 空调 / 整车状态与安卓端对齐」）：
        //   常规页（0x01/0x03）的 b6..b13 已被门/锁/窗/百分比占满，这 4 项不可能在里面
        //   （见 CarPower 文件头的逐字节对照）。它们若真在 0x3D 里，只可能来自**别的快照页**。
        //   ⇒ 每帧都做一次「整帧 + 当刻云端四字段」的对照留档（换页/云端变化/同页 60s 才记一条）。
        Frame3dProbe.probePageSample(d);
        // 顺手进历史：面板要"最近几帧长什么样"，不是只有"此刻长什么样"。
        const pm: PmRaw = { page: d[5], mask: d[15], at: Frame3dProbe.lastPageMaskAt };
        Frame3dProbe.pmHist.push(pm);
        if (Frame3dProbe.pmHist.length > Frame3dProbe.PM_KEEP) {
            Frame3dProbe.pmHist.shift();
        }
        Frame3dProbe.lastMeta = '页 ' + Frame3dProbe.hexByte(d[5]) +
            ' · 掩码 ' + Frame3dProbe.hexByte(d[15]) +
            ' · CRC ' + (crcOk ? '✓' : '✗ ' + Frame3dProbe.hexByte(calc) + '≠' + Frame3dProbe.hexByte(d[17]));
        // 未采集快照页：b10..b13 全 FF。这类帧里 b6..b9 是半成品（见文件头注），
        // 计总数但**不**计入位统计，否则上电瞬态会被当成门在动。
        const pristine: boolean = d[10] === 0xFF && d[11] === 0xFF &&
            d[12] === 0xFF && d[13] === 0xFF;
        if (pristine) {
            return;
        }
        // CRC 都不对的帧，位值不可信 —— 同样不进统计（但上面已经记了 bad，面板会显示）
        if (!crcOk) {
            return;
        }
        // ★ 2026-11-08（四窗标定后新增）：**上电瞬态帧整帧丢弃** —— b6..b9 全 0xAA
        //   （16 个槽全部 = 2）是物理上凑不出来的组合：四门"开" + 四门锁"已锁" +
        //   后备箱盖"关" + 四窗"开"。真机 120 帧样本里抓到 4 例，全部伴随 b10 = 0x01、
        //   且只出现在建链/上电那几帧，属于快照页爬升中的半成品。
        //   以前只影响诊断面板好看不好看；现在首页车窗走帧优先，这类帧会让胶囊
        //   凭空跳一句「左前开」，所以必须在入口就挡掉（门锁同理会跳"已上锁"）。
        if (d[6] === 0xAA && d[7] === 0xAA && d[8] === 0xAA && d[9] === 0xAA) {
            Frame3dProbe.transient++;
            return;
        }
        // ★★★ 2026-11-24（用户实测：08:45:43 自动锁车被「后备箱仍开着」取消，而箱实际是关的）：
        //   **爬升中间态的第四种 —— b7 与 b8 同时停在 0x55。**
        //
        //   建链后的首帧快照是**逐帧爬升**的（`00 04 00 00` → `00 A4 0A 00` → `55 A5 6A`），
        //   终态 b7 = 0xA5、b8 = 0x6A。08:45:43 与 09:55:51 抓到的都是 `55 55 55 15`
        //   —— 爬到一半停住的那一拍，b6/b7/b8 三字节全 0x55。
        //
        //   为什么这一帧必须挡：这一拍里 b8.2 = 1 会被读成「后备箱开」，
        //   `CarOpenMemo` 立刻写 120s 长记忆，紧接着的自动锁车整条被拦掉
        //   （08:45:46 判远 → 08:46:00 验证窗走完取消；08:46:02 帧才回「关」，已晚 2 秒）。
        //
        //   判据为什么安全：b7 = 0x55 意味着「箱锁止（b7.0=1）」与「门未锁（b7.2/b7.3=1）」
        //   同时成立 —— 物理矛盾；b8 = 0x55 又是「门未锁 + 箱开 + 窗关」。
        //   真实态不长这样：解锁态 b7 ≈ 0x95，锁车态 b7 = 0xA5 / b8 = 0x6A。
        //   命中就整帧不采信；b6 的门槽也一并跳过这一拍，但它的 0x55 本来就读作
        //   「四门全关」，跳过一次不改变任何门开关结论（真有一扇开着时 b6 应为 2，
        //   这一拍读 0x55 反倒是错的 —— 挡掉它只会更安全）。
        if (d[7] === 0x55 && d[8] === 0x55) {
            Frame3dProbe.transient++;
            Logger.add('[0x3D] 丢弃「爬升中间态」帧（b7=b8=0x55，非真实车况）：'
                + Frame3dProbe.hexAll(d));
            return;
        }
        Frame3dProbe.valid++;
        const now: number = Date.now();
        Frame3dProbe.lastValidAt = now;
        // ★ 2026-11-09：四窗开度百分比（b10..b13）。四个字节全在 0..100 才采信；
        //   任一为 0xFF（未采集快照页）⇒ 清空，别拿 255 去算开度。
        const p0: number = d[10];
        const p1: number = d[11];
        const p2: number = d[12];
        const p3: number = d[13];
        if (p0 <= 100 && p1 <= 100 && p2 <= 100 && p3 <= 100) {
            Frame3dProbe.winPct = [p0, p1, p2, p3];
            Frame3dProbe.winPctAt = now;
        }
        else {
            Frame3dProbe.winPct = [];
            Frame3dProbe.winPctAt = 0;
        }
        // 一帧内的变化先收集，再**整批**插到流水最前 —— 同一帧的多个变化无法再分先后
        // （同一推送批次内几乎同时到达），批内按槽序排，读起来就是"这一帧同时动了这几个"。
        // 这个区分很关键：单次上锁后，若流水里只有 b7.0 一行 → 它就是锁位（后备箱锁）；
        // 若一行里挤了 b7.2/b7.3/b8.0/b8.1 四条 → 那是四门锁同帧翻转（11-08 实测）。
        const batch: Ev3dRaw[] = [];
        for (let i = 0; i < Frame3dProbe.SLOT_COUNT; i++) {
            const s: Slot3d = Frame3dProbe.slots[i];
            const v: number = (d[s.byte] >> (s.grp * 2)) & 0x03;
            if (v === 2) {
                s.openSeen++;
            }
            if (v === 0) {
                s.zeroSeen++;
            }
            if (s.val < 0) {
                // 首帧只立基线，不算翻转（否则每个槽都会凭空多一次）
                s.val = v;
                continue;
            }
            if (v !== s.val) {
                s.flips++;
                s.lastAt = now;
                Frame3dProbe.changeDesc = s.id + ' ' + s.val + ' → ' + v;
                Frame3dProbe.changeAt = now;
                const ev: Ev3dRaw = { slot: s.id, from: s.val, to: v, at: now };
                batch.push(ev);
                // ★ 两个方向都记：早先只记 1→2，结果一次上锁里"2→1"的那一半查不到，
                //   多这一行不心疼；整帧原文附在后面，事后可逐字节对账。
                Logger.add('[0x3D诊断] ' + s.id + ' ' + s.val + '→' + v +
                    (v === 2 ? '（报"开/未锁"）' : '（回"正常/已锁"）') + '｜整帧 ' +
                    Frame3dProbe.hexAll(d));
                s.val = v;
            }
        }
        if (batch.length > 0) {
            // 逆序 unshift，让批内第一条落在最前面（流水是"新→旧"）
            for (let k = batch.length - 1; k >= 0; k--) {
                Frame3dProbe.events.unshift(batch[k]);
            }
            while (Frame3dProbe.events.length > Frame3dProbe.EV_KEEP) {
                Frame3dProbe.events.pop();
            }
        }
    }
    // ══════════════ 读数（面板用）══════════════
    /** 16 个槽的快照（新对象，UI 持有没有副作用）。 */
    static snapshot(): Slot3d[] {
        Frame3dProbe.ensure();
        const now: number = Date.now();
        const out: Slot3d[] = [];
        for (let i = 0; i < Frame3dProbe.SLOT_COUNT; i++) {
            const s: Slot3d = Frame3dProbe.slots[i];
            const one: Slot3d = {
                id: s.id, byte: s.byte, grp: s.grp, val: s.val,
                openSeen: s.openSeen, zeroSeen: s.zeroSeen, flips: s.flips, lastAt: s.lastAt,
                hot: s.lastAt > 0 && now - s.lastAt <= Frame3dProbe.HOT_MS
            };
            out.push(one);
        }
        return out;
    }
    static hasData(): boolean {
        return Frame3dProbe.valid > 0;
    }
    static validFrames(): number {
        return Frame3dProbe.valid;
    }
    /** 「有效 83 / 共 90 帧 · CRC 错 0」 */
    static framesText(): string {
        if (Frame3dProbe.raw === 0) {
            return '还没收到 0x3D 车况帧';
        }
        let t: string = '有效 ' + Frame3dProbe.valid + ' / 共 ' + Frame3dProbe.raw + ' 帧';
        if (Frame3dProbe.bad > 0) {
            t += ' · CRC 错 ' + Frame3dProbe.bad;
        }
        if (Frame3dProbe.transient > 0) {
            t += ' · 上电瞬态 ' + Frame3dProbe.transient;
        }
        if (Frame3dProbe.uninit > 0) {
            t += ' · 未初始化快照 ' + Frame3dProbe.uninit + '（b15=0x00 已丢弃）';
        }
        return t;
    }
    /** 最近一帧的 b6..b9。 */
    static slotsHex(): string {
        return Frame3dProbe.lastSlotsHex;
    }
    /** 最近一帧的页号 / 掩码 / CRC 结论。 */
    static metaText(): string {
        return Frame3dProbe.lastMeta;
    }
    /**
     * ★ 2026-11-09 晚：页号（b5）与掩码（b15）的**结构化**读数，供 `PowerProbe` 用。
     *
     * `ageMs` 用来判这组读数还新不新鲜（-1 = 从来没收到过帧）。
     * 返回 `{page, mask, ageMs}` 而不是两个方法，是为了让调用方拿到的页号和掩码
     * **一定来自同一帧** —— 分成两次调用中间可能插进新帧，配出来的组合根本不存在。
     */
    static pageMask(): PageMask3d {
        const age: number = Frame3dProbe.lastPageMaskAt > 0
            ? Date.now() - Frame3dProbe.lastPageMaskAt : -1;
        const one: PageMask3d = {
            page: Frame3dProbe.lastPage, mask: Frame3dProbe.lastMask, ageMs: age
        };
        return one;
    }
    /** 页号 / 掩码的一行字（面板用）：`页 0x0B · 掩码 0x12`。 */
    static pageMaskText(): string {
        if (Frame3dProbe.lastPageMaskAt <= 0) {
            return '页 — · 掩码 —';
        }
        return '页 ' + Frame3dProbe.hexByte(Frame3dProbe.lastPage) +
            ' · 掩码 ' + Frame3dProbe.hexByte(Frame3dProbe.lastMask);
    }
    /**
     * ★ 2026-11-09 夜（用户：「面板中没有 b15」）：b5 / b15 的**面板实时读数**。
     *
     * 为什么不能只显示 `0x12`：`b15.4` 现在是"电源位"的头号嫌疑（分离度 0.72，
     * 容差收到 30s 时），人得能一眼看出**哪一位是 bit4**、这一帧它到底亮没亮。
     * 所以这里把十六进制 + 二进制 + 置位清单 + b9.3 一起摊开：
     * `页 0x0B · b15 0x12 0001 0010 · 置位 b15.1 b15.4 · b9.3 0 · 3s前`
     *
     * `b15.4` 在 0010 里是右数第 5 位（从 0 数）—— 面板摆二进制就是为此。
     */
    static pageMaskDetailText(): string {
        if (Frame3dProbe.lastPageMaskAt <= 0) {
            return 'b5/b15：还没收到 0x3D 帧';
        }
        const s93: number = Frame3dProbe.spareSlotVal();
        return '页 0x' + Frame3dProbe.hexByte(Frame3dProbe.lastPage) +
            ' · b15 0x' + Frame3dProbe.hexByte(Frame3dProbe.lastMask) +
            ' ' + Frame3dProbe.bits8(Frame3dProbe.lastMask) +
            ' · 置位 ' + Frame3dProbe.bitList(Frame3dProbe.lastMask) +
            ' · b9.3 ' + (s93 < 0 ? '—' : s93.toString()) +
            ' · ' + Frame3dProbe.ageShort(Date.now() - Frame3dProbe.lastPageMaskAt) + '前';
    }
    /**
     * 最近几帧的「页/掩码」序列（旧→新）：`近 8 帧 页/掩码：0B/12 0B/12 13/10 …`。
     *
     * 单个读数分不清"稳定"和"来回切"，这条就是给踩刹车 READY / 远程上电时看的：
     * 若掩码在同一状态下反复变，它就不可能是电源位（电源只会跟着上电/熄火走）。
     */
    static pageMaskHistText(): string {
        if (Frame3dProbe.pmHist.length === 0) {
            return '';
        }
        let t: string = '';
        for (let i = 0; i < Frame3dProbe.pmHist.length; i++) {
            const e: PmRaw = Frame3dProbe.pmHist[i];
            t += (i > 0 ? ' ' : '') + Frame3dProbe.hexByte(e.page) + '/' + Frame3dProbe.hexByte(e.mask);
        }
        return '近 ' + Frame3dProbe.pmHist.length + ' 帧 页/掩码：' + t;
    }
    /**
     * ★ 2026-11-09 晚：**唯一未认领的槽 b9.3** 的当前值（0~3，-1 = 没数据）。
     *
     * 为什么单独开一个口子：`PowerProbe` 要把它当成"电源位候选"和"天窗位置"一起验。
     * 两个身份在编码上无法区分（都是 0~3 的小整数，全关/熄火都是 0），
     * 只能靠"真 READY 时它翻不翻"来定 —— 那正是探针要采的样本。
     * 给 `slots` 开 getter 会把 16 个槽的内部状态暴露出去，没必要。
     */
    static spareSlotVal(): number {
        Frame3dProbe.ensure();
        const s: Slot3d = Frame3dProbe.slots[15];
        return s === undefined ? -1 : s.val;
    }
    /**
     * 后备箱锁块（b7.0）的当前值：1 = 锁止 / 2 = 未锁止 / -1 = 还没数据。
     *
     * ⚠ **不是整车锁**。2026-11-08 13:12~13:32 实车复测：整车锁翻了 4 次（两次锁车、
     *   两次解锁），b7.0 全程 = 1 纹丝不动；它只在后备箱开合时翻。
     *   要判整车锁请用 `doorLockVal()` / `lockFlag()`（四门锁位）。
     *   这里保留只为诊断面板显示"后备箱锁块"这一格。
     */
    static lockVal(): number {
        Frame3dProbe.ensure();
        const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.LOCK_SLOT];
        return s === undefined ? -1 : s.val;
    }
    /**
     * 四门锁（b7.2 / b7.3 / b8.0 / b8.1）的综合值 —— **整车锁的唯一口径**。
     *
     * 返回 2 = 已上锁（四门全锁）/ 1 = 未上锁（至少一扇门未锁）/ -1 = 读数不可用
     * （还没收到有效帧，或有槽取到 0 / 3 这种编码域外的值）。
     *
     * 为什么不"少数服从多数"：锁车是**全锁**语义 —— 只要有一扇门没锁上，
     * 整车就不算锁好（用户拉一下那扇门就能开）。所以「任一 1 ⇒ 未锁」。
     */
    static doorLockVal(): number {
        Frame3dProbe.ensure();
        for (let i = 0; i < Frame3dProbe.DOOR_LOCK_SLOTS.length; i++) {
            const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.DOOR_LOCK_SLOTS[i]];
            if (s === undefined || s.val < 0) {
                return -1;
            }
            if (s.val === Frame3dProbe.DOOR_UNLOCKED) {
                return Frame3dProbe.DOOR_UNLOCKED;
            }
            if (s.val !== Frame3dProbe.DOOR_LOCKED) {
                // 0 / 3：编码域外的值 —— 这帧不可信，宁可退回云端
                return -1;
            }
        }
        return Frame3dProbe.DOOR_LOCKED;
    }
    /** 后备箱盖开闭的当前值（b8.2）：1 = 开 / 2 = 关 / -1 = 还没数据。 */
    static trunkLidVal(): number {
        Frame3dProbe.ensure();
        const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.TRUNK_LID_SLOT];
        return s === undefined ? -1 : s.val;
    }
    /** 后备箱盖是否开着（b8.2 = 1）。没数据时返回 false。 */
    static trunkLidOpen(): boolean {
        return Frame3dProbe.trunkLidVal() === Frame3dProbe.LID_OPEN;
    }
    /**
     * ★ 2026-11-08（用户：「把车况卡片中的未充电胶囊换为尾箱开/关」）：
     * 后备箱盖的**布尔口径** —— 1 = 关 / 0 = 开 / -1 = 不可用。
     *
     * 特意与云端 `CarStatus.trunkClosed`（1 关 / 0 开 / -1 未知）对齐：
     * 两个来源口径一致，`CarStateBle` 才能"能用帧就用帧、取不到就退回云端"地
     * 直接互换。注意帧里的方向是**反的**（b8.2：开 = 1 / 关 = 2），这里翻译一次。
     *
     * 0 / 3 是编码域外的值（上电瞬态整字节变 2 的帧已在入口整帧丢弃），
     * 遇到就返回 -1 —— 宁可退回云端，也不拿可疑值去改主界面结论。
     */
    static trunkClosedFlag(): number {
        const v: number = Frame3dProbe.trunkLidVal();
        if (v === Frame3dProbe.LID_CLOSED) {
            return 1;
        }
        if (v === Frame3dProbe.LID_OPEN) {
            return 0;
        }
        return -1;
    }
    /**
     * ★★★ 2026-11-15（用户「C2/C3 的 2 分钟门/箱长记忆，给鸿蒙补上」）：
     *   **四门开着的扇数**的帧侧读数（-1 = 不可用 / 0..4 = 明确开着的门数）。
     *
     *   槽位：b6 的四个 2-bit 组就是四扇门（已实车标定，见 `DoorStartWatcher` 文件头）：
     *     值 **1 = 关 / 2 = 开**；组号 0..3 = 左前 / 右前 / 左后 / 右后。
     *   口径：四槽**全部**落在编码域内（1/2）才给结论 —— 任一槽是 0/3 或没数据 ⇒ -1
     *   （未上报不能当"关着"，否则门控会把"读不到"当成"已关好"放行）。
     *
     *   ⚠ 与四门**锁**位的 `doorLockVal()` 不是一回事：那个读 b6~b9 的锁槽（2=已锁），
     *     这个读 b6 的开合组（2=开着）。
     */
    static freshDoorOpenN(maxAgeMs: number): number {
        if (!Frame3dProbe.frameUsable(maxAgeMs)) {
            return -1;
        }
        const doorSlots: number[] = [0, 1, 2, 3];
        let known: number = 0;
        let opened: number = 0;
        for (let i = 0; i < doorSlots.length; i++) {
            const s: Slot3d = Frame3dProbe.slots[doorSlots[i]];
            if (!s) {
                return -1;
            }
            if (s.val !== 1 && s.val !== 2) {
                return -1;
            }
            known++;
            if (s.val === 2) {
                opened++;
            }
        }
        return known === 4 ? opened : -1;
    }
    /** 帧侧后备箱读数（可采信时给值，否则 -1；口径同 `freshLockFlag`）。 */
    static freshTrunkClosed(maxAgeMs: number): number {
        if (!Frame3dProbe.frameUsable(maxAgeMs)) {
            return -1;
        }
        return Frame3dProbe.trunkClosedFlag();
    }
    /**
     * ★ 2026-11-08：四窗的**帧侧读数** —— 1 = 四窗全关 / 0 = 至少一扇开 / -1 = 不可用。
     *
     * 口径与云端 `CarStatus.windowClosed`（1 关 / 0 开 / -1 未知）严格对齐，
     * 业务层才能"能用帧就用帧、取不到就退回云端"地直接互换。
     *
     * 四槽**全部**落在编码域内（1/2）才给结论，任一槽是 0/3 或没数据 ⇒ -1。
     * 早先的实现"遇到第一个 2 就返回 0"，会漏掉后面那些越界槽 —— 一个 0/3 的
     * 可疑槽不该被前面那扇开着的窗掩过去。
     * （上电瞬态帧 b6..b9 全 0xAA 已在入口整帧丢弃，不会进到这里。）
     */
    static windowFlag(): number {
        Frame3dProbe.ensure();
        let open: boolean = false;
        for (let i = 0; i < Frame3dProbe.WINDOW_SLOTS.length; i++) {
            const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.WINDOW_SLOTS[i]];
            if (s === undefined || s.val < 0) {
                return -1;
            }
            if (s.val === Frame3dProbe.WIN_CLOSED) {
                continue;
            }
            if (s.val === Frame3dProbe.WIN_OPEN) {
                open = true;
                continue;
            }
            return -1;
        }
        return open ? 0 : 1;
    }
    /** 帧侧四窗读数（可采信时给值，否则 -1；口径同 `freshLockFlag`）。 */
    static freshWindowFlag(maxAgeMs: number): number {
        if (!Frame3dProbe.WIN_CALIBRATED) {
            return -1;
        }
        if (!Frame3dProbe.frameUsable(maxAgeMs)) {
            return -1;
        }
        return Frame3dProbe.windowFlag();
    }
    /**
     * 帧侧「哪几扇窗开着」——扇位名数组（左前/左后/右前/右后）。
     *
     * 只在四槽**全部**落在编码域内时给答案；任何一槽是 0/3 或还没收到帧 ⇒ 空数组
     * （调用方按"不知道"处理，别拿半份数据去报"哪扇开着"）。
     */
    static openWindowNames(): string[] {
        Frame3dProbe.ensure();
        const out: string[] = [];
        for (let i = 0; i < Frame3dProbe.WINDOW_SLOTS.length; i++) {
            const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.WINDOW_SLOTS[i]];
            if (s === undefined || s.val < 0) {
                return [];
            }
            if (s.val === Frame3dProbe.WIN_OPEN) {
                out.push(Frame3dProbe.WINDOW_NAMES[i]);
                continue;
            }
            if (s.val !== Frame3dProbe.WIN_CLOSED) {
                return [];
            }
        }
        return out;
    }
    /** 恰好一扇窗开着时返回它的扇位名（"右后"），否则空串 —— 首页胶囊省字用。 */
    static singleOpenWindow(): string {
        const names: string[] = Frame3dProbe.openWindowNames();
        return names.length === 1 ? names[0] : '';
    }
    /**
     * ★ 2026-11-09：四窗开度百分比（左前/左后/右前/右后）。
     *
     * 返回空数组 = 最近一帧没有百分比数据（b10..b13 里有 0xFF）。调用方按"不知道"处理。
     * 新鲜度另判 —— 见 `freshWindowPercent()`。
     */
    static windowPercent(): number[] {
        Frame3dProbe.ensure();
        if (Frame3dProbe.winPct.length !== 4) {
            return [];
        }
        return [Frame3dProbe.winPct[0], Frame3dProbe.winPct[1],
            Frame3dProbe.winPct[2], Frame3dProbe.winPct[3]];
    }
    /** 帧侧百分比读数（可采信时给数组，否则空；口径同 `freshLockFlag`）。 */
    static freshWindowPercent(maxAgeMs: number): number[] {
        if (Frame3dProbe.winPctAt <= 0) {
            return [];
        }
        if (Frame3dProbe.linkUp) {
            if (Frame3dProbe.winPctAt < Frame3dProbe.linkUpAt) {
                return [];
            }
        }
        else if (Date.now() - Frame3dProbe.winPctAt > maxAgeMs) {
            return [];
        }
        return Frame3dProbe.windowPercent();
    }
    /**
     * 「左前 97% · 右前 53%」—— 只列 >0 的窗；全关给空串（调用方自己说"已关"）。
     *
     * 百分比与槽位不一致时（例如槽报"开"但百分比 = 0）**仍按百分比显示 0%**：
     * 槽是 2bit 的粗粒度开关量，百分比才是真开度；两者冲突时以细的为准，
     * 但前提是这帧的四个字节都合法（见 `windowPercent()`）。
     */
    static windowPercentText(): string {
        const pct: number[] = Frame3dProbe.windowPercent();
        if (pct.length !== 4) {
            return '';
        }
        const parts: string[] = [];
        for (let i = 0; i < 4; i++) {
            if (pct[i] > 0) {
                parts.push(Frame3dProbe.WINDOW_NAMES[i] + ' ' + pct[i] + '%');
            }
        }
        return parts.join(' · ');
    }
    /**
     * 首页胶囊用的**单一扇位标签**：`左前开` / 空串（不是恰好一扇开着时）。
     *
     * ★ 2026-11-09 夜（用户：「车况卡片中的车窗显示修改为，例如：左前开」）：
     *   原来带开度（`左前 97%`），胶囊窄、读数又要人再翻译一次；改成直接说哪扇开着。
     *   开度百分比仍在**诊断面板**（`windowPercentText()` / `windowText()`）里，没有丢。
     *
     * 只在"恰好一扇开着"时给标签 —— 多扇开时胶囊放不下，交回调用方的"车窗开"。
     */
    static singleOpenWindowLabel(): string {
        const names: string[] = Frame3dProbe.openWindowNames();
        if (names.length !== 1) {
            return '';
        }
        return names[0] + '开';
    }
    /** 「四窗 已关 / 左后开着 / —」+ 逐扇原始值，诊断面板与日志用。 */
    static windowText(): string {
        Frame3dProbe.ensure();
        const parts: string[] = [];
        for (let i = 0; i < Frame3dProbe.WINDOW_SLOTS.length; i++) {
            const s: Slot3d = Frame3dProbe.slots[Frame3dProbe.WINDOW_SLOTS[i]];
            parts.push(Frame3dProbe.WINDOW_NAMES[i] + '=' +
                (s === undefined || s.val < 0 ? '—' : '' + s.val));
        }
        const v: number = Frame3dProbe.windowFlag();
        let word: string = '四窗 —';
        if (v === 1) {
            word = '四窗已关';
        }
        else if (v === 0) {
            const openNames: string[] = Frame3dProbe.openWindowNames();
            word = openNames.length > 0 ? (openNames.join('·') + ' 开着') : '有窗开着';
        }
        // ★ 2026-11-09：把四窗开度百分比（b10..b13）一并摊出来 —— 诊断面板看"开多少"
        const pct: number[] = Frame3dProbe.windowPercent();
        let pctTxt: string = '｜开度 —';
        if (pct.length === 4) {
            pctTxt = '｜开度 ' + pct[0] + '/' + pct[1] + '/' + pct[2] + '/' + pct[3] + '%';
        }
        return word + '（' + parts.join(' ') + pctTxt + '）' +
            (Frame3dProbe.WIN_CALIBRATED ? '' : ' · 未标定');
    }
    /** 「四门锁 = 已上锁 / 未上锁」+ 后备箱锁块旁注；没数据时「四门锁 —」。 */
    static lockText(): string {
        const v: number = Frame3dProbe.doorLockVal();
        const trunk: number = Frame3dProbe.lockVal();
        const tail: string = trunk < 0 ? '' : ('；b7.0 后备箱锁块=' + trunk);
        if (v < 0) {
            return '四门锁 —' + tail;
        }
        const word: string = v === Frame3dProbe.DOOR_LOCKED
            ? '已上锁（四门全锁）'
            : '未上锁（有门未锁）';
        return '四门锁 ' + word + tail;
    }
    /**
     * ★ 2026-11-07（用户：「一起改」）：门锁的**布尔口径** —— 1 已上锁 / 0 未上锁 / -1 没数据。
     *
     * 特意与云端 `CarStatus.locked`（1/0/-1）对齐：两个来源口径一致，业务层才能
     * "能用帧就用帧、取不到就退回云端"地直接互换，不必在每处调用点再翻译一遍。
     *
     * ★ 2026-11-08（用户：「开车门显示已上锁、关车门显示已解锁，方向反了」）：
     *   口径源从 b7.0（后备箱锁块）换成四门锁 —— 前者整车解锁后仍报"已上锁"。
     */
    static lockFlag(): number {
        const v: number = Frame3dProbe.doorLockVal();
        if (v === Frame3dProbe.DOOR_LOCKED) {
            return 1;
        }
        if (v === Frame3dProbe.DOOR_UNLOCKED) {
            return 0;
        }
        return -1;
    }
    /** 最近一帧**有效**帧距今多少毫秒（-1 = 从未收到有效帧）。 */
    static validAgeMs(): number {
        return Frame3dProbe.lastValidAt <= 0 ? -1 : Date.now() - Frame3dProbe.lastValidAt;
    }
    /**
     * BLE 连上（由 `BleDaemon` 的 `onConnected` 钩子调用）。
     *
     * 只记时刻，**不清槽位**：面板还要能显示"上次读到什么"，采信与否由
     * `frameUsable()` 按 `lastValidAt >= linkUpAt` 判 —— 本连接还没收到有效帧时，
     * 上一条连接的残留值一律不算数（22:04 事故的根因）。
     */
    static noteLinkUp(): void {
        Frame3dProbe.linkUp = true;
        Frame3dProbe.linkUpAt = Date.now();
    }
    /** BLE 断开（由 `BleDaemon` 的 `onDisconnected` 钩子调用）：帧读数就此作废。 */
    static noteLinkDown(): void {
        Frame3dProbe.linkUp = false;
        Frame3dProbe.linkUpAt = 0;
    }
    /** 链路是否连着（面板/日志用）。 */
    static isLinkUp(): boolean {
        return Frame3dProbe.linkUp;
    }
    /** 本次连接内是否已收到过**有效**帧（决定帧读数能不能采信）。 */
    static hasFrameInLink(): boolean {
        return Frame3dProbe.linkUp && Frame3dProbe.lastValidAt >= Frame3dProbe.linkUpAt;
    }
    /**
     * 帧读数是否可采信（所有 `fresh*` 的统一入口）。
     *
     *   · **连接期间**：本连接内收到过有效帧就一直有效，不看帧龄（见 `linkUp` 注释）；
     *   · **未连接**：退回老口径「帧龄 ≤ maxAgeMs」—— 断链期间车况可能被钥匙改动，
     *     不能无限期沿用最后一眼；过期就交给云端。
     */
    private static frameUsable(maxAgeMs: number): boolean {
        if (Frame3dProbe.lastValidAt <= 0) {
            return false;
        }
        if (Frame3dProbe.linkUp) {
            return Frame3dProbe.lastValidAt >= Frame3dProbe.linkUpAt;
        }
        const age: number = Date.now() - Frame3dProbe.lastValidAt;
        return age >= 0 && age <= maxAgeMs;
    }
    /**
     * 帧侧门锁读数（可采信时给值，否则 -1）。
     *
     * ★ 2026-11-09 夜：新鲜度判据由"帧龄 ≤ 12s"改成 `frameUsable()` ——
     *   连接期间本连接收到的最后一帧一直有效（0x3D 事件驱动，静止时长时间无帧），
     *   断开后按调用方给的 `maxAgeMs` 自然过期、交回云端。详见 `linkUp` 注释。
     */
    static freshLockFlag(maxAgeMs: number): number {
        if (!Frame3dProbe.frameUsable(maxAgeMs)) {
            return -1;
        }
        return Frame3dProbe.lockFlag();
    }
    /**
     * 从**单帧原文**里直接取锁位（1 已锁 / 0 未锁 / -1 取不到），不依赖任何累计状态。
     *
     * 给「微动按压」用：它要的是"这两条成对帧各自的锁位"，必须逐帧取，
     * 而 `lockFlag()` 是"最近一帧"的累计值 —— 两条帧连到时永远只读到后一条。
     *
     * 与 `onFrame()` 同一套过滤：不是 0x3D / 长度不足 / pristine 快照页 / CRC 不符
     * 一律返回 -1（帧不可信时宁可退回云端，也不给一个错值）。
     */
    static lockFromFrame(d: Uint8Array): number {
        if (d.length < Frame3dProbe.FRAME_LEN) {
            return -1;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A || d[2] !== 0x3D) {
            return -1;
        }
        const pristine: boolean = d[10] === 0xFF && d[11] === 0xFF &&
            d[12] === 0xFF && d[13] === 0xFF;
        if (pristine) {
            return -1;
        }
        if (Frame3dProbe.crc8(d, 17) !== d[17]) {
            return -1;
        }
        // 四门锁：b7.2 / b7.3（整帧下标 7 的组 2、组 3）+ b8.0 / b8.1（下标 8 的组 0、组 1）
        // ★ 2026-11-08 修正：原来读 b7.0（后备箱锁块），那是"后备箱锁止"不是整车锁，
        //   整车解锁后仍恒为 1 ⇒ 微动的「串内锁位变化」闸也一并失效。
        const f: number[] = [
            (d[7] >> 4) & 0x03, (d[7] >> 6) & 0x03,
            d[8] & 0x03, (d[8] >> 2) & 0x03,
        ];
        for (let i = 0; i < f.length; i++) {
            if (f[i] === Frame3dProbe.DOOR_UNLOCKED) {
                return 0;
            }
            if (f[i] !== Frame3dProbe.DOOR_LOCKED) {
                return -1;
            }
        }
        return 1;
    }
    /**
     * 从**单帧原文**里直接取后备箱盖开闭（b8.2）：1 = 开 / 2 = 关 / -1 = 取不到。
     *
     * ★ 给「微动按压」消歧用：成对首帧若 b7.0 = 2 且盖开 ⇒ "未锁"不可信，
     *   调用方应把它当 -1 处理（退回云端）。过滤条件与 `lockFromFrame` 完全一致
     *   （帧头 / pristine / CRC），取不到盖状态时宁可放弃消歧也不给错值。
     */
    static trunkLidFromFrame(d: Uint8Array): number {
        if (d.length < Frame3dProbe.FRAME_LEN) {
            return -1;
        }
        if (d[0] !== 0xA5 || d[1] !== 0x5A || d[2] !== 0x3D) {
            return -1;
        }
        const pristine: boolean = d[10] === 0xFF && d[11] === 0xFF &&
            d[12] === 0xFF && d[13] === 0xFF;
        if (pristine) {
            return -1;
        }
        if (Frame3dProbe.crc8(d, 17) !== d[17]) {
            return -1;
        }
        // b8.2 = 整帧下标 8 的组 2（槽序 b8.0~b8.3 占下标 8 的高到低 2bit 组）
        const v: number = (d[8] >> 4) & 0x03;
        if (v === Frame3dProbe.LID_OPEN) {
            return 1;
        }
        if (v === Frame3dProbe.LID_CLOSED) {
            return 2;
        }
        return -1;
    }
    /** 最近一帧距今多久。 */
    static ageText(): string {
        if (Frame3dProbe.lastAt === 0) {
            return '—';
        }
        const sec: number = Math.round((Date.now() - Frame3dProbe.lastAt) / 1000);
        if (sec < 1) {
            return '刚刚';
        }
        if (sec < 60) {
            return sec + 's 前';
        }
        const min: number = Math.round(sec / 60);
        return min < 60 ? min + 'min 前' : Math.round(min / 60) + 'h 前';
    }
    /** 「b8.0 1 → 2（3s 前）」；没有变化时给引导文案。 */
    static changeText(): string {
        if (Frame3dProbe.changeAt === 0) {
            return Frame3dProbe.valid > 0 ? '这段时间没有任何槽变过' : '等车机推第一帧';
        }
        const sec: number = Math.round((Date.now() - Frame3dProbe.changeAt) / 1000);
        const when: string = sec < 1 ? '刚刚' : (sec < 60 ? sec + 's 前' : Math.round(sec / 60) + 'min 前');
        return Frame3dProbe.changeDesc + '（' + when + '）';
    }
    /** 这槽是不是刚动过（供 UI 高亮；快照里已经算好，这里只给旧调用点兜底）。 */
    static isHot(s: Slot3d): boolean {
        return s.hot;
    }
    /**
     * 变化流水的快照（新→旧，最多 `EV_KEEP` 条）。
     *
     * 面板靠它解决「计数看不出顺序」的死结：定位门锁位时，只上锁一次，
     * 看哪些槽在**同一批**里 1→2，谁只有一行、谁和一堆同帧位挤在一起。
     */
    static recent(): Ev3d[] {
        const now: number = Date.now();
        const out: Ev3d[] = [];
        for (let i = 0; i < Frame3dProbe.events.length; i++) {
            const e: Ev3dRaw = Frame3dProbe.events[i];
            const t: Date = new Date(e.at);
            const one: Ev3d = {
                slot: e.slot,
                from: e.from,
                to: e.to,
                clock: Frame3dProbe.pad2(t.getHours()) + ':' +
                    Frame3dProbe.pad2(t.getMinutes()) + ':' + Frame3dProbe.pad2(t.getSeconds()),
                ageSec: Math.round((now - e.at) / 1000)
            };
            out.push(one);
        }
        return out;
    }
    /**
     * 流水渲染行（新→旧，同帧合并，最多 `limit` 行）。
     *
     * 为什么合并放这里而不是 UI 里：@Builder 里做"和上一行比时刻"这类跨迭代逻辑，
     * 既难读、又每次刷新重算一遍；在快照时算成成品行，UI 只管画。
     */
    static rows(limit: number): EvRow3d[] {
        const now: number = Date.now();
        const out: EvRow3d[] = [];
        for (let i = 0; i < Frame3dProbe.events.length && out.length < limit; i++) {
            const e: Ev3dRaw = Frame3dProbe.events[i];
            const t: Date = new Date(e.at);
            const clock: string = Frame3dProbe.pad2(t.getHours()) + ':' +
                Frame3dProbe.pad2(t.getMinutes()) + ':' + Frame3dProbe.pad2(t.getSeconds());
            const frag: string = e.slot + ' ' + e.from + '→' + e.to;
            if (out.length > 0 && out[out.length - 1].clock === clock) {
                // 同帧：并进上一行
                const last: EvRow3d = out[out.length - 1];
                last.text = last.text + ' · ' + frag;
                if (e.to === 2 && e.from !== 2) {
                    last.up = true;
                }
            }
            else {
                const row: EvRow3d = {
                    clock: clock,
                    age: Frame3dProbe.ageShort(now - e.at),
                    text: frag,
                    up: e.to > e.from
                };
                out.push(row);
            }
        }
        return out;
    }
    /**
     * 一句人话结论（门位诊断口径）。
     *
     * ★ 2026-11-07（四门全部标定后改写）：不再猜"谁最像车门"，也不再只盯 b6.0。
     *   直接按标定表报本次每个门位翻了几次，把门位之外的动静单独计数 ——
     *   这样"开了哪扇门"和"顺带还动了什么"一眼分得开。
     */
    static verdictText(): string {
        // ★ 门锁读数与"样本够不够"无关：一帧就能报现在锁没锁，别把它藏在样本门槛后面
        //   （实测踩过：只有 1 帧时整行变成"样本太少"，最该看的那半句反而没了）。
        if (Frame3dProbe.valid < 3) {
            return Frame3dProbe.lockText() + '｜样本 ' + Frame3dProbe.valid +
                ' 帧，先开关一次门再看翻转';
        }
        // slots[0..3] 固定是 b6.0~b6.3 = 左前/右前/**左后/右后**（实车标定；
        // 后门左右于 2026-11-09 夜按用户复核结果修正，见文件头）
        const names: string[] = ['左前', '右前', '左后', '右后'];
        let doorTxt: string = '';
        for (let g = 0; g < 4; g++) {
            const s: Slot3d = Frame3dProbe.slots[g];
            doorTxt += (g > 0 ? ' ' : '') + names[g] + s.flips;
        }
        let otherCount: number = 0;
        for (let i = 4; i < Frame3dProbe.SLOT_COUNT; i++) {
            if (Frame3dProbe.slots[i].flips > 0) {
                otherCount++;
            }
        }
        // ★ 2026-11-07 夜：锁位已由流水定到 b7.0，结论行把它摆在最前面 ——
        //   "现在锁没锁"是这一屏最常被问的一句，翻车数排后面。
        let t: string = Frame3dProbe.lockText() + '｜门位本次翻转：' + doorTxt;
        t += otherCount > 0
            ? '｜其它位 ' + otherCount + ' 个也在动（门锁/盖/箱，见流水）'
            : '｜其它位全静';
        return t;
    }
    /** 清空全部累计（用户在面板点「清空统计」；车边实测前先点一下）。 */
    static reset(): void {
        Frame3dProbe.ensure();
        for (let i = 0; i < Frame3dProbe.SLOT_COUNT; i++) {
            const s: Slot3d = Frame3dProbe.slots[i];
            s.val = -1;
            s.openSeen = 0;
            s.zeroSeen = 0;
            s.flips = 0;
            s.lastAt = 0;
        }
        Frame3dProbe.raw = 0;
        Frame3dProbe.valid = 0;
        Frame3dProbe.bad = 0;
        Frame3dProbe.lastSlotsHex = '';
        Frame3dProbe.lastMeta = '';
        Frame3dProbe.lastAt = 0;
        // 页号 / 掩码同样是"上一次实验的读数" —— 清空统计时一并丢掉，
        // 否则车边点完「清空」还会看到旧帧的 b15，白混淆一次判断。
        Frame3dProbe.lastPage = -1;
        Frame3dProbe.lastMask = -1;
        Frame3dProbe.lastPageMaskAt = 0;
        Frame3dProbe.pmHist = [];
        Frame3dProbe.changeDesc = '';
        Frame3dProbe.changeAt = 0;
        Frame3dProbe.events = [];
    }
    // ══════════════ 内部 ══════════════
    /** 懒建 16 个槽（ArkTS 静态字段不便直接写 16 个对象字面量）。 */
    private static ensure(): void {
        if (Frame3dProbe.slots.length === Frame3dProbe.SLOT_COUNT) {
            return;
        }
        const out: Slot3d[] = [];
        for (let bi = 0; bi < Frame3dProbe.SLOT_BYTES.length; bi++) {
            const byte: number = Frame3dProbe.SLOT_BYTES[bi];
            for (let g = 0; g < 4; g++) {
                const one: Slot3d = {
                    id: 'b' + byte + '.' + g,
                    byte: byte,
                    grp: g,
                    val: -1,
                    openSeen: 0,
                    zeroSeen: 0,
                    flips: 0,
                    lastAt: 0,
                    hot: false
                };
                out.push(one);
            }
        }
        Frame3dProbe.slots = out;
    }
    /** CRC8，多项式 0x07，初值 0（实测口径：算 b0..b16，与 b17 比对）。 */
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
    private static hexRange(d: Uint8Array, from: number, to: number): string {
        let s: string = '';
        for (let i = from; i < to && i < d.length; i++) {
            s += Frame3dProbe.hexByte(d[i]) + (i + 1 < to ? ' ' : '');
        }
        return s;
    }
    private static hexAll(d: Uint8Array): string {
        return Frame3dProbe.hexRange(d, 0, d.length);
    }
    private static hexByte(v: number): string {
        const n: number = v < 0 ? v + 256 : v;
        return n < 16 ? '0' + n.toString(16).toUpperCase() : n.toString(16).toUpperCase();
    }
    /** 一个字节的二进制展开（高位在左，中间空一格便于数位）：`0001 0010`。 */
    private static bits8(v: number): string {
        let s: string = '';
        for (let k = 7; k >= 0; k--) {
            s += ((v >> k) & 1) === 1 ? '1' : '0';
            if (k === 4) {
                s += ' ';
            }
        }
        return s;
    }
    /** 置位清单，位号从 0 起：`b15.1 b15.4`；全 0 时返回 `全 0`。 */
    private static bitList(v: number): string {
        let s: string = '';
        for (let k = 0; k < 8; k++) {
            if ((v & (1 << k)) !== 0) {
                s += (s.length > 0 ? ' ' : '') + 'b15.' + k.toString();
            }
        }
        return s.length > 0 ? s : '全 0';
    }
    private static pad2(v: number): string {
        return v < 10 ? '0' + v : String(v);
    }
    /** 距现在多久的简短写法：3s / 2min / 1h。 */
    private static ageShort(ms: number): string {
        const s: number = Math.round(ms / 1000);
        if (s < 60) {
            return s + 's';
        }
        const m: number = Math.round(s / 60);
        return m < 60 ? m + 'min' : Math.round(m / 60) + 'h';
    }
}
