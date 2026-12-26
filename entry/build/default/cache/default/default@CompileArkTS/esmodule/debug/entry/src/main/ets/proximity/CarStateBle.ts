import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { dataTimeMs } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import { CarPower } from "@normalized:N&&&entry/src/main/ets/proximity/CarPower&";
import { CarOpenMemo } from "@normalized:N&&&entry/src/main/ets/proximity/CarOpenMemo&";
/**
 * ★ 2026-11-08（用户：「将熄火车窗状态都改为蓝牙连接时优先蓝牙判断」）：
 * **车窗 / 电源（熄火）/ 后备箱的唯一取数口 —— 蓝牙优先，云端兜底。**
 *
 * ★ 2026-11-08 晚（用户：「把车况卡片中的未充电胶囊换为尾箱开/关，
 *   状态颜色参考车窗状态，优先蓝牙判定状态」）：新增 `trunkClosed()`。
 *
 * ## 为什么门锁那套不能直接照搬
 *   `LockState` 之所以干净，是因为 0x3D 帧里**有四门锁位**（b7.2/7.3/8.0/8.1），
 *   帧一到就能读出"已锁/未锁"。这三项的家底各不相同：
 *     · **车窗**有 4 个专属槽（b8.3/b9.0/b9.1/b9.2 = 左前/左后/右前/右后，
 *       1 关 / 2 开），2026-11-08 用户开窗逐一实车确认 ⇒ **已标定**，可以放心帧优先；
 *     · **后备箱盖**有专属槽 b8.2（**开 = 1 / 关 = 2**，与门方向相反），
 *       2026-11-08 实测标定，同样可以帧优先；
 *     · **电源**在**已标定的 15 个槽里**没有对应位（b6~b9 已全部有主：
 *       四门、四门锁、后备箱锁块/盖、前舱盖、四窗、b9.3）。硬猜一个槽去当"熄火"，
 *       猜错就是主界面撒谎 —— 比慢一点糟得多，所以只走回执 + 云端。
 *       ⚠ 注意口径：这**不等于**"0x3D 里没有电源位"。整帧除 16 槽 + 4 个窗百分比
 *       （b6~b13）之外还有 b5（页号）与 b15（掩码）两块没认领，安卓的 `readyLight`
 *       若真在帧里只能藏在那儿 —— 见 `Frame3dProbe` 文件头与 `PowerProbe`。
 *
 * ## 所以这里有三条来源，优先级从高到低
 *   ① **0x3D 帧**：连接期间以本连接最后一帧为准（同 LockState）；
 *   ② **蓝牙指令回执**：`0x24E5` 回执 ok ⇒ 车确实执行了。熄火成功 = 已熄火，
 *      上电成功 = 已启动，关窗成功 = 四窗已关，开/关尾箱成功 = 尾箱开/关。
 *      这几个动作都是**粘性**的（不会自己反弹）；
 *   ③ **云端**：以上都给不出结论时用，与首页原来完全一致。
 *
 * ## ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么，
 *   可以做个缓存，即时的提示，不能就直接过滤掉」）：
 *   取消回执 5min/3min 与断链帧 20s 的**时效作废**，三层来源都汇入一份
 *   **粘滞缓存**（结论 + 结论时刻）：
 *     · 任何来源给出确定值 ⇒ 立即更新缓存并显示（即时的提示）；
 *     · 来源给不出值（-1 / 无回执）⇒ 直接过滤，返回缓存（绝不拿"未知"打回已有结论）；
 *     · 新旧仲裁只看**数据时刻**，不看墙钟时限 —— 帧 = 到达时刻，
 *       回执 = 回执时刻，云端 = 车端上报时刻（dataTime）；休眠重发的旧云端帧
 *       时刻早于缓存，覆盖不了。
 *   回执仍会被**两种数据性事件**退休（与时效无关）：云端/帧给出了**更晚**的
 *   车端状态，或我们发了相反方向的指令（上电/熄火互相作废，开窗同理）。
 *   ⚠ 代价（原 3 分钟上电兜底防的正是它）：上电后若云端一直没回写而车已被
 *   自动熄火，界面会一直挂"已启动"。用户知情并选择接受 —— 云端一旦回报
 *   更晚状态就会立刻纠正。
 *
 * ## 口径
 *   全部与 `CarStatus` 对齐：1 / 0 / -1（未知），调用点不必翻译。
 */
export class CarStateBle {
    /**
     * 帧可用性口径（与 LockState 同源：连接期间以本连接内最后一帧为准，
     * 断链后 30s 内还认帧）。★ 2026-11-12：断链过期后不再退"云端/未知"，
     * 而是落到粘滞缓存 —— 这个常量只剩"帧还能不能直接用"一个用途。
     *
     * ★★ 3.06.36（用户「与蓝牙帧的关系对齐安卓」）：20s → **30s**。
     *   安卓 `BleBriefSink.BLE_OVERLAY_MS = 30s`：0x3D 帧解析出的车况在 30 秒内
     *   覆盖云端回包（否则刚锁好的车门会在云端回包那一刻跳回"未锁"）。
     *   我们同样是"帧优先、云端补缺"，只是窗口只有 20s ⇒ 蓝牙静默 20~30s 时
     *   会出现一小段"被云端旧包打回"的窗口。对齐到 30s 后两边一致。
     */
    static readonly FRESH_MS: number = 30000;
    /** 最近一次「蓝牙熄火回执 ok」的时刻（0 = 无）。 */
    private static stallAckAt: number = 0;
    /** 最近一次「蓝牙上电/启动回执 ok」的时刻（0 = 无）。 */
    private static startAckAt: number = 0;
    /** 最近一次「蓝牙关窗回执 ok」的时刻（0 = 无）。 */
    private static winAckAt: number = 0;
    /**
     * ★★★ 3.06.35（用户 2026-11-22「按方案 B 改」）：
     *   最近一次「开/关尾箱指令**被车机受理**」的时刻（0 = 无）。
     *
     * 与旧 `trunkAckAt` 的本质区别：旧版把它当"车况"，回执一到就把 `lastTrunk` 写成
     * 目标值 ⇒ 界面在箱盖还没落下时就报"尾箱关"（安卓版要等真关好才翻，两边体感差 3~5 秒）。
     * 现在它**只表示"指令在途"**：UI 据此显示「关闭中… / 开启中…」，
     * 车况结论仍只由 0x3D 帧 / 云端真值给出。
     */
    private static trunkCmdAt: number = 0;
    /** 那次在途指令的**目标**：1 = 正在关 / 0 = 正在开。 */
    private static trunkCmdTarget: number = -1;
    /** 「…中」最长等待：到点放弃，回落到指令前那份结论（不能一直挂着）。 */
    private static readonly TRUNK_PENDING_MS: number = 8000;
    // —— 粘滞缓存（★ 2026-11-12）：每个字段一份「最后结论 + 结论时刻」——
    private static lastEngine: number = -1;
    private static lastEngineAt: number = 0;
    private static lastWin: number = -1;
    private static lastWinAt: number = 0;
    private static lastTrunk: number = -1;
    private static lastTrunkAt: number = 0;
    /**
     * 蓝牙侧一条指令**确认成功**（0x24E5 回执 ok，且走的是蓝牙通道）时调用。
     *
     * 只认 'stall'（熄火）/ 'start'（上电）/ 'window'（关窗）—— 它们的结果对界面是
     * **粘性**的，回执可以当"短时真相"；
     * ⚠ ★ 3.06.35：尾箱**不在此列**。开/关尾箱是**机械动作**，0x24E5 只表示"车机受理了"，
     *   箱盖要 4~6 秒才走到位；用它直接改车况就是"提前报已关"。现在只记一条
     *   「指令在途」（`trunkCmdAt/Target`），由 UI 显示「关闭中…」，真值仍等帧/云端。
     * 其余动作（闪灯/寻车/空调）没有对应的车况字段。
     * 熄火与上电**互相作废**（车不可能同时是两种状态）。
     * ★ 2026-11-12：回执不再有时限，退休只由数据性事件触发（云端/帧给出
     * 更晚的车端状态，或相反方向的指令 —— 见 `noteAck` 内的互斥清理）。
     */
    static noteAck(action: string): void {
        const now: number = Date.now();
        if (action === 'stall') {
            CarStateBle.stallAckAt = now;
            // ★ 对称作废：车已经熄火了，之前那条"已上电"就不成立了（否则两条回执互顶，
            //   `engineOn()` 会按先判熄火给出正确结论，但 `powerSource()` 会显示错的来源）。
            if (CarStateBle.startAckAt > 0) {
                CarStateBle.startAckAt = 0;
            }
            CarStateBle.lastEngine = 0;
            CarStateBle.lastEngineAt = now;
            Logger.add('[车况源] 蓝牙熄火回执 ✓ → 判「已熄火」（直到云端/新帧给出更晚结论）');
            return;
        }
        if (action === 'window') {
            CarStateBle.winAckAt = now;
            CarStateBle.lastWin = 1;
            CarStateBle.lastWinAt = now;
            Logger.add('[车况源] 蓝牙关窗回执 ✓ → 判「四窗已关」（直到云端/新帧给出更晚结论）');
            return;
        }
        if (action === 'trunk' || action === 'trunkClose') {
            // ★ 3.06.35（方案 B）：只挂「在途」，不写车况。目标值供 UI 选「关闭中… / 开启中…」。
            //   相反方向的指令互相覆盖：连点两下，以最后一发为准。
            CarStateBle.trunkCmdAt = now;
            CarStateBle.trunkCmdTarget = action === 'trunk' ? 0 : 1;
            Logger.add('[车况源] 蓝牙' + (action === 'trunk' ? '开尾箱' : '关尾箱') +
                '回执 ✓ → 仅标记「指令在途」，车况仍等帧/云端真值（' +
                (CarStateBle.TRUNK_PENDING_MS / 1000) + 's 未确认则回落）');
            return;
        }
        if (action === 'start') {
            // ★ 2026-11-08（用户：「把『上电回执』补齐（3 分钟有效期）」）：
            //   以前这里只清熄火回执、把结论交回云端 —— 于是上电后的 15s~1min 里，
            //   云端还是"熄火"那份旧帧，首页反而写「已熄火」。现在自己也立一条结论。
            //   ★ 2026-11-12：3 分钟时限随"取消有效期判断"一并取消。
            CarStateBle.startAckAt = now;
            if (CarStateBle.stallAckAt > 0) {
                CarStateBle.stallAckAt = 0;
                Logger.add('[车况源] 蓝牙上电回执 ✓ → 作废熄火回执');
            }
            CarStateBle.lastEngine = 1;
            CarStateBle.lastEngineAt = now;
            Logger.add('[车况源] 蓝牙上电回执 ✓ → 判「已启动」（直到云端/新帧给出更晚结论）');
        }
    }
    /**
     * 云端这份车况的**车端测量时刻**（epoch ms，0 = 不知道）。
     *
     * 判"云端到底更新了没有"只能看这个，不能看"本地什么时候拉的"：
     * 车机休眠时云端会把停车前的旧帧反复重发，拉取时刻永远是"刚刚"。
     * dataTime 缺失时退回 updateAt（拉取时刻），再没有就是 0（不可比）。
     */
    private static cloudStampMs(s: CarStatus): number {
        const dt: number = dataTimeMs(s);
        return dt > 0 ? dt : s.updateAt;
    }
    /**
     * 云端这份车况是否**晚于**某次蓝牙回执 —— 晚 = 这是"指令之后的车端状态"，
     * 比回执可信；不晚 = 还是指令前那份旧帧，回执更准。
     *
     * 允许 2 秒时钟偏差（车端时刻是整秒，回执是本地毫秒）。
     */
    private static cloudNewerThan(s: CarStatus, ackAt: number): boolean {
        const ct: number = CarStateBle.cloudStampMs(s);
        return ct > 0 && ct >= ackAt - 2000;
    }
    /**
     * 车窗：1 = 全关 / 0 = 有开 / -1 = 从未有过任何结论。
     *
     * 顺序：0x3D 帧（已标定）→ 蓝牙关窗回执 → 云端 → 粘滞缓存。
     *
     * ⚠ 帧要**晚于关窗回执**才算数。刚用蓝牙关完窗，手里最后一帧还是"窗开着"的旧帧
     *   （0x3D 事件驱动，连接期间一直有效），照信它就等于让界面在关窗后继续报"开着"。
     *   帧没带时间戳，只能用它**到达时刻**比：早于回执的帧视为"指令前那份"，跳过。
     *   下一帧一到（关窗本身就会触发推送，秒级）就自动交回帧判 —— 那才是真正的"命令之后"。
     *
     * ⚠ 回执期间也**不能一看到云端就信**：云端那份同样可能是指令前的旧帧，
     *   只有**云端帧晚于回执**才交回云端，否则按回执判"已关"。
     *
     * ★ 2026-11-12：三路都给不出值时落到粘滞缓存（不再返回 -1 打回未知）。
     */
    static windowClosed(): number {
        // 帧到达时刻 = 现在 - 帧龄（没有有效帧时帧龄为 -1）
        const age: number = Frame3dProbe.validAgeMs();
        const frameAt: number = age >= 0 ? Date.now() - age : 0;
        // 允许 0.5s 抖动：回执与帧在同一轮循环里落地时别互相打架
        const frameAfterAck: boolean = frameAt > 0 &&
            (CarStateBle.winAckAt <= 0 || frameAt >= CarStateBle.winAckAt - 500);
        const byFrame: number = frameAfterAck
            ? Frame3dProbe.freshWindowFlag(CarStateBle.FRESH_MS)
            : -1;
        if (byFrame >= 0) {
            CarStateBle.lastWin = byFrame;
            CarStateBle.lastWinAt = frameAt;
            return byFrame;
        }
        const s: CarStatus = AppState.carStatus;
        const cloud: number = s.windowClosed;
        if (CarStateBle.winAckAt > 0) {
            if (cloud === 0 || cloud === 1) {
                if (CarStateBle.cloudNewerThan(s, CarStateBle.winAckAt)) {
                    // 云端确实在关窗之后报过一次 ⇒ 真值到手，回执退休
                    CarStateBle.winAckAt = 0;
                    CarStateBle.lastWin = cloud;
                    CarStateBle.lastWinAt = CarStateBle.cloudStampMs(s);
                    return cloud;
                }
                return 1; // 云端还是关窗前的旧帧 ⇒ 按"已关"显示
            }
            return 1;
        }
        if (cloud === 0 || cloud === 1) {
            const ct: number = CarStateBle.cloudStampMs(s);
            // 云端上报时刻晚于缓存才覆盖（休眠重发的旧帧不动缓存）
            if (CarStateBle.lastWin < 0 || ct > CarStateBle.lastWinAt) {
                CarStateBle.lastWin = cloud;
                CarStateBle.lastWinAt = ct;
            }
            return CarStateBle.lastWin;
        }
        return CarStateBle.lastWin;
    }
    /**
     * 电源：1 = 已启动（上电）/ 0 = 已熄火 / -1 = 从未有过任何结论。
     *
     * 顺序：蓝牙熄火回执 → 蓝牙上电回执 → 云端 → 粘滞缓存。
     *
     * ⚠ 帧里**已标定的 15 个槽**没有电源位。但这个结论只覆盖 b6~b9 的 16 槽
     *   （15 个有主、剩 b9.3 疑为天窗位置），**不等于整帧没有电源位**：
     *   b5（页号）/ b15（掩码）是仅存的两个未认领字节，11-09 晚 10014 帧对齐只看到
     *   弱相关（b5.1 差 0.62 / b15.4 差 0.59），没有分离位，所以现在还不能用。
     *   要判"到底有没有"，靠 `PowerProbe` 在线攒样本（真上车 READY 一次才有定论）。
     *
     * 两条回执同一条时间判据：**云端帧晚于回执**才交回云端，否则按回执判。
     * 两条互斥（`noteAck` 里互相作废），所以不会互相打架。
     *
     * ★ 2026-11-12：取消熄火 5min / 上电 3min 时限（原"到期交回云端"的日志一并删），
     *   回执只在云端给出更晚车端帧或相反指令时退休；三路都给不出值时落粘滞缓存。
     */
    static engineOn(): number {
        const s: CarStatus = AppState.carStatus;
        const cloud: number = s.engineOn;
        // ★★★ 2026-11-15（连车实测：「熄火和启动不能根据车辆实时状态改变」）：
        //   **0x3D 帧优先**。电源位已标定（b5 bit0-1：1=OFF / 3=ON，见 CarPower 文件头），
        //   车况一变车机就推帧 —— 比"回执(乐观) + 云端(轮询)"都实时。
        //   条件：帧不超过 FRESH_MS，且**帧到达时刻晚于任何回执**（否则回执才是更新的结论）。
        //   用上帧时把两条回执一并退休：帧是实测，回执只是受理推断。
        const fAt: number = CarPower.frameAtMs();
        if (fAt > 0 && Date.now() - fAt <= CarStateBle.FRESH_MS) {
            const ackAt: number = Math.max(CarStateBle.stallAckAt, CarStateBle.startAckAt);
            if (fAt >= ackAt) {
                const pg: number = CarPower.frameValue();
                if (pg === 3 || pg === 1) {
                    if (ackAt > 0) {
                        Logger.add('[车况源] 电源回执退休：0x3D 帧已带回实测电源态（' +
                            CarStateBle.engineWord(pg === 3 ? 1 : 0) + '）');
                        CarStateBle.stallAckAt = 0;
                        CarStateBle.startAckAt = 0;
                    }
                    const v: number = pg === 3 ? 1 : 0;
                    // 用帧到达时刻做时间戳：之后到达的云端旧帧（dataTime 更早）打不回来
                    CarStateBle.lastEngine = v;
                    CarStateBle.lastEngineAt = fAt;
                    return v;
                }
            }
        }
        if (CarStateBle.stallAckAt > 0) {
            if (cloud === 0 || cloud === 1) {
                if (CarStateBle.cloudNewerThan(s, CarStateBle.stallAckAt)) {
                    CarStateBle.stallAckAt = 0;
                    CarStateBle.lastEngine = cloud;
                    CarStateBle.lastEngineAt = CarStateBle.cloudStampMs(s);
                    return cloud;
                }
                return 0; // 云端还是熄火前的旧帧 ⇒ 按"已熄火"显示
            }
            return 0;
        }
        if (CarStateBle.startAckAt > 0) {
            if (cloud === 0 || cloud === 1) {
                if (CarStateBle.cloudNewerThan(s, CarStateBle.startAckAt)) {
                    // 云端在上电之后报过一次 ⇒ 真值到手，回执退休
                    Logger.add('[车况源] 上电回执退休：云端已带回上电后的车端帧（' +
                        CarStateBle.engineWord(cloud) + '）');
                    CarStateBle.startAckAt = 0;
                    CarStateBle.lastEngine = cloud;
                    CarStateBle.lastEngineAt = CarStateBle.cloudStampMs(s);
                    return cloud;
                }
                return 1; // 云端还是上电前的旧帧 ⇒ 按"已启动"显示
            }
            return 1;
        }
        if (cloud === 0 || cloud === 1) {
            const ct: number = CarStateBle.cloudStampMs(s);
            if (CarStateBle.lastEngine < 0 || ct > CarStateBle.lastEngineAt) {
                CarStateBle.lastEngine = cloud;
                CarStateBle.lastEngineAt = ct;
            }
            return CarStateBle.lastEngine;
        }
        return CarStateBle.lastEngine;
    }
    /**
     * 车窗**开着的扇位标签**（`左前 97%` / `左前`）——首页胶囊用。
     *
     * 只在这两个条件都满足时给标签：① 结论来自**新鲜帧**且是"有窗开着"；
     * ② 恰好一扇开着。多扇开 / 结论来自回执或云端 ⇒ 空串，让调用方退回"车窗开"。
     * （回执与云端都只报"全关/有开"这种笼统值，说不出是哪扇、更说不出开度 —— 别编。）
     *
     * ★ 2026-11-09：帧里有 b10..b13 的百分比时，标签带上开度（"左前 97%"）；
     *   那一帧没有百分比数据（0xFF）就退化成扇位名（"左前"）。
     */
    static windowOpenLabel(): string {
        if (Frame3dProbe.freshWindowFlag(CarStateBle.FRESH_MS) !== 0) {
            return '';
        }
        return Frame3dProbe.singleOpenWindowLabel();
    }
    /** 车窗来源一行字（诊断/日志）：`帧` / `回执` / `云端` / `缓存` / `无数据`。 */
    static windowSource(): string {
        if (Frame3dProbe.freshWindowFlag(CarStateBle.FRESH_MS) >= 0) {
            return '帧';
        }
        if (CarStateBle.winAckAt > 0) {
            return '回执';
        }
        if (CarStateBle.lastWin >= 0) {
            return '缓存';
        }
        const c: number = AppState.carStatus.windowClosed;
        return (c === 0 || c === 1) ? '云端' : '无数据';
    }
    /** 电源来源一行字：`帧` / `回执(熄火)` / `回执(上电)` / `云端` / `缓存` / `无数据`。 */
    static powerSource(): string {
        const fAt: number = CarPower.frameAtMs();
        if (fAt > 0 && Date.now() - fAt <= CarStateBle.FRESH_MS &&
            fAt >= Math.max(CarStateBle.stallAckAt, CarStateBle.startAckAt)) {
            return '帧';
        }
        if (CarStateBle.stallAckAt > 0) {
            return '回执(熄火)';
        }
        if (CarStateBle.startAckAt > 0) {
            return '回执(上电)';
        }
        if (CarStateBle.lastEngine >= 0) {
            return '缓存';
        }
        const c: number = AppState.carStatus.engineOn;
        return (c === 0 || c === 1) ? '云端' : '无数据';
    }
    /** 0 / 1 / -1 → 中文（日志与诊断文案用）。 */
    private static engineWord(v: number): string {
        if (v === 1) {
            return '已启动';
        }
        if (v === 0) {
            return '已熄火';
        }
        return '未知';
    }
    /**
     * ★ 2026-11-08（用户：「把车况卡片中的未充电胶囊换为尾箱开/关，状态颜色参考车窗状态，
     * 优先蓝牙判定状态」）：后备箱：1 = 已关 / 0 = 开着 / -1 = 从未有过任何结论。
     *
     * ★★ 3.06.35（方案 B，用户 2026-11-22「按方案 B 改」）：
     *   顺序改为 **0x3D 帧 → 云端 → 粘滞缓存**，**回执彻底退出车况判定**。
     *
     *   为什么改：安卓版（卓易通装的 3.24.x）只认车端 `trunkLid` / `doorRearDoor`，
     *   点"关尾箱"后箱盖真的落下才翻成"已关闭"；鸿蒙旧版在 0x24E5 回执 ok 那一下
     *   就把 `lastTrunk` 写成目标值 ⇒ 界面比物理动作早 3~5 秒报"尾箱关"。
     *   而且那条结论**没有时限**，只能等到"更晚的帧/云端"才退休 —— 一旦箱盖被挡、
     *   中途反弹，界面会长时间错报。
     *
     *   现在：`trunkCmdAt` 只表示"指令在途"，UI 显示「关闭中… / 开启中…」（见 `trunkPending()`），
     *   车况仍只由**指令之后**的帧 / 云端真值给出；8 秒拿不到真值就回落指令前结论。
     *
     * ⚠ 两个坑（对帧、云端各一条，和车窗同一套思路）：
     *   ① 帧要**晚于指令**才算数 —— 关箱前手里最后一帧还是"开着"的旧帧；
     *   ② 云端那份也可能是指令前的旧帧 —— 只有车端上报时刻**晚于指令**才采纳。
     *   ③ ★ Z9 车型差异：该车 `b8.2` 恒为 1（按唐 L 标定=开），从未见过 2=关 ⇒
     *      帧给出的"开"不采信（`CarOpenMemo.frameTrustworthy()`），退回云端。
     */
    static trunkClosed(): number {
        // 帧到达时刻 = 现在 - 帧龄（没有有效帧时帧龄为 -1）
        const age: number = Frame3dProbe.validAgeMs();
        const frameAt: number = age >= 0 ? Date.now() - age : 0;
        // 允许 0.5s 抖动：指令与帧在同一轮循环里落地时别互相打架
        const frameAfterCmd: boolean = frameAt > 0 &&
            (CarStateBle.trunkCmdAt <= 0 || frameAt >= CarStateBle.trunkCmdAt - 500);
        let byFrame: number = frameAfterCmd
            ? Frame3dProbe.freshTrunkClosed(CarStateBle.FRESH_MS)
            : -1;
        // ★ 3.06.35：帧说"开"但本车该位从未读到过 2=关 ⇒ 这车的 b8.2 不是尾箱（腾势 Z9），不采信
        if (byFrame === 0 && !CarOpenMemo.frameTrustworthy()) {
            byFrame = -1;
        }
        if (byFrame >= 0) {
            // 指令之后的帧 = 真值到手 ⇒ 在途状态结束
            CarStateBle.trunkCmdAt = 0;
            CarStateBle.lastTrunk = byFrame;
            CarStateBle.lastTrunkAt = frameAt;
            return byFrame;
        }
        const s: CarStatus = AppState.carStatus;
        const cloud: number = s.trunkClosed;
        if (cloud === 0 || cloud === 1) {
            // 在途期间只认"晚于指令"的云端报文；指令前的旧帧不采信（交给缓存/pending）
            const inFlight: boolean = CarStateBle.trunkCmdAt > 0;
            const cloudAfterCmd: boolean = CarStateBle.cloudNewerThan(s, CarStateBle.trunkCmdAt);
            if (!inFlight || cloudAfterCmd) {
                CarStateBle.trunkCmdAt = 0;
                CarStateBle.lastTrunk = cloud;
                CarStateBle.lastTrunkAt = CarStateBle.cloudStampMs(s);
                return cloud;
            }
            return CarStateBle.lastTrunk >= 0 ? CarStateBle.lastTrunk : cloud;
        }
        return CarStateBle.lastTrunk;
    }
    /**
     * ★ 3.06.35（方案 B）：尾箱「指令在途」态。
     *
     *   1 = 正在关（显示「关闭中…」）/ 0 = 正在开（显示「开启中…」）/ -1 = 不在途。
     *
     * 只由蓝牙开/关尾箱**回执 ok** 置位，由"真值到达"或 8 秒超时清零。
     * ⚠ 它**不是车况**，调用方不要拿它去判"关好了没有"。
     */
    static trunkPending(): number {
        if (CarStateBle.trunkCmdAt <= 0) {
            return -1;
        }
        if (Date.now() - CarStateBle.trunkCmdAt > CarStateBle.TRUNK_PENDING_MS) {
            CarStateBle.trunkCmdAt = 0;
            Logger.add('[车况源] 尾箱指令 ' + (CarStateBle.TRUNK_PENDING_MS / 1000) +
                's 内没拿到车端真值 → 放弃「' +
                (CarStateBle.trunkCmdTarget === 1 ? '关闭中' : '开启中') + '」，回落指令前状态');
            return -1;
        }
        return CarStateBle.trunkCmdTarget;
    }
    /** 后备箱来源一行字（诊断/日志）：`帧` / `指令中` / `云端` / `缓存` / `无数据`。 */
    static trunkSource(): string {
        const byFrame: number = Frame3dProbe.freshTrunkClosed(CarStateBle.FRESH_MS);
        if (byFrame >= 0 && !(byFrame === 0 && !CarOpenMemo.frameTrustworthy())) {
            return '帧';
        }
        if (CarStateBle.trunkPending() >= 0) {
            return '指令中';
        }
        if (CarStateBle.lastTrunk >= 0) {
            return '缓存';
        }
        const c: number = AppState.carStatus.trunkClosed;
        return (c === 0 || c === 1) ? '云端' : '无数据';
    }
}
