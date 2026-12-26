import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { judgeUsable, statusFresh, YES, NO } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★★★ 2026-11-15（用户「C2/C3 的 2 分钟门/箱长记忆，给鸿蒙补上」）：
 *   **门 / 后备箱开合的独立长记忆**（对齐安卓 `CarStateGate.kt:79-122 / 322-359`）。
 *
 * ## 为什么需要它（安卓原注释逐字同义）
 *   要拦的正是「开门下车、人已走远」那一刻 —— 那时车况缓存**必然早已停刷**。
 *   若按 20s 新鲜窗判，门控几乎每次都判不出 ⇒ 「后备箱/车门开着照样锁车」，
 *   门控等于不存在。而门/箱开合变化很慢，用 2 分钟长记忆足够覆盖「放个包、取个件」。
 *
 * ## 与安卓一一对应
 *   · `TRUNK_MEMO_MS = carstate.trunkMemoMs`（默认 120000，安卓 3.21.82 已从 15min 迁到 2min）；
 *   · `FRESH_MS = carstate.freshMs`（20s）—— **新鲜优先**：记忆说开着，但 20s 内车况
 *     明确说已关 ⇒ 以新鲜为准放行（否则「关好门站在车边锁车」会被旧值拦到 2 分钟）；
 *   · 记忆值只在**车机真的报过**时更新（未上报不能当"关着"）。
 *
 * ## 数据源（两条，同一份记忆）
 *   ① BLE 0x3D 帧：四门 = b6 的四个 2-bit 组（1=关 / 2=开，已实车标定）；
 *      后备箱 = 槽 10（`Frame3dProbe.freshTrunkClosed`，1=关 / 0=开）。
 *   ② 云端车况：`doorClosed` / `trunkClosed`（1=关 / 0=开 / -1 未知）。
 *
 * ## 用法
 *   守护主循环每拍调 `sample()`（廉价纯读）；锁车闸 `carOpenLockGate()` 用
 *   `trunkOpen()` / `doorOpenN()` 取记忆结论（-1 = 判不出 / 已过期）。
 */
export class CarOpenMemo {
    /** 记忆窗（安卓 `carstate.trunkMemoMs` 默认值）。 */
    static readonly MEMO_MS: number = 120 * 1000;
    /**
     * 新鲜窗（安卓 `carstate.freshMs` 默认 20s；★ 3.06.36 用户要求「与蓝牙帧的关系对齐安卓」
     * → 取安卓 `BleBriefSink.BLE_OVERLAY_MS = 30s` 的覆盖窗口）。
     *   记忆与新鲜冲突时以新鲜为准。
     */
    static readonly FRESH_MS: number = 30 * 1000;
    /** 四门开着的扇数（-1 = 从未上报 / 记忆过期）。 */
    private static doorOpenN: number = -1;
    private static doorAt: number = 0;
    /** 后备箱：1 = 开 / 0 = 关 / -1 = 从未上报 / 记忆过期。 */
    private static trunkOpen: number = -1;
    private static trunkAt: number = 0;
    /**
     * ★★★ 3.06.34（腾势 Z9 实证，用户 2026-11-22 反馈）：
     *   **本车的 `b8.2`（槽 10）曾经读到过"关"(2) 吗？**
     *
     * 为什么需要这个"曾读到过关"的门槛 —— 腾势 Z9 诊断包（diag-20261121-140624，
     * PLATE_1004 / 车机 C0:5E:3A:3C:2B:F1 / App 3.06.27）给的是反证：
     *   · 该车 0x3D 帧的四门字节 b6/b7/b8 长期是 `0x55`（四个 2-bit 组**全为 1**）；
     *   · 我们按唐 L 标定把 b8.2 当"尾箱开合"读，于是**恒判"开"**（1 = 开 / 2 = 关）；
     *   · 结果 14:02:48、14:06:00 两次把长记忆刷成"后备箱 开"，自动锁车每条都被
     *     「后备箱仍开着」拦下，10s 验证窗又只认云端 ⇒ 5 次都拉不到"关" ⇒ 本次不锁车。
     *   · 同一时刻车辆页显示"关"（帧不可用时回退云端），两边口径相反。
     *
     * 判据：一个位只有在**见过它翻成 2（关）**之后，才有资格用它的 1 来判"开"。
     *   恒 1 的位（该车型上压根不是尾箱）永远不会被采信 —— 这样唐 L 的行为一点不变
     *   （它每次开箱都是 2→1 的翻转，必然先见过关），而腾势 Z9 不再误拦。
     */
    private static frameTrunkEverClosed: boolean = false;
    /** 每拍采样（BLE 帧优先，其次云端；两者都只认新鲜读数）。 */
    static sample(): void {
        const now: number = Date.now();
        const prevTrunk: number = CarOpenMemo.trunkOpen;
        const prevDoors: number = CarOpenMemo.doorOpenN;
        let trunkSrc: string = '';
        // ① BLE 帧（帧龄 ≤ FRESH_MS 才算新读数）
        //   ★ 3.06.34：**帧可用时云端不许覆盖**（旧实现云端在后面无条件写，注释写"帧优先"、
        //   代码是"云端优先"，这正是 Z9 上"页面关、门控开"来回跳的直接原因）。
        const fTrunk: number = Frame3dProbe.freshTrunkClosed(CarOpenMemo.FRESH_MS);
        const frameUsable: boolean = (fTrunk === 0 || fTrunk === 1);
        if (frameUsable) {
            if (fTrunk === 1) {
                CarOpenMemo.frameTrunkEverClosed = true;
            }
            // 帧口径与云端相反：1 = 关 / 0 = 开 ⇒ 这里统一成「1 = 开」
            const frameOpen: number = fTrunk === 0 ? 1 : 0;
            if (frameOpen === 0 || CarOpenMemo.frameTrunkEverClosed) {
                CarOpenMemo.trunkOpen = frameOpen;
                CarOpenMemo.trunkAt = now;
                trunkSrc = '帧';
            }
        }
        const fDoors: number = Frame3dProbe.freshDoorOpenN(CarOpenMemo.FRESH_MS);
        if (fDoors >= 0) {
            CarOpenMemo.doorOpenN = fDoors;
            CarOpenMemo.doorAt = now;
        }
        // ② 云端（必须"能用作判据"且本地缓存新鲜）——**只在帧不可用时才写**
        const s: CarStatus = AppState.carStatus;
        if (judgeUsable(s) && statusFresh(s, CarOpenMemo.FRESH_MS)) {
            if (!frameUsable && (s.trunkClosed === YES || s.trunkClosed === NO)) {
                CarOpenMemo.trunkOpen = s.trunkClosed === NO ? 1 : 0;
                CarOpenMemo.trunkAt = now;
                trunkSrc = '云端';
            }
            if (s.doorClosed === YES || s.doorClosed === NO) {
                CarOpenMemo.doorOpenN = s.doorClosed === NO ? 1 : 0;
                CarOpenMemo.doorAt = now;
            }
        }
        // 只在**状态真的变了**时留一行（便于现场复盘"门控凭什么拦/放行"，不刷屏）
        if (CarOpenMemo.trunkOpen !== prevTrunk) {
            Logger.add('[车况门控] 记忆：后备箱 ' +
                (CarOpenMemo.trunkOpen === 1 ? '开' : (CarOpenMemo.trunkOpen === 0 ? '关' : '未知')) +
                '（来源=' + (trunkSrc.length > 0 ? trunkSrc : '无') +
                '，窗 ' + (CarOpenMemo.MEMO_MS / 1000) + 's）');
        }
        if (CarOpenMemo.doorOpenN !== prevDoors) {
            Logger.add('[车况门控] 记忆：四门 ' +
                (CarOpenMemo.doorOpenN > 0 ? '开 ' + CarOpenMemo.doorOpenN + ' 扇' : '全关') +
                (CarOpenMemo.doorOpenN < 0 ? '（未知）' : '') + '（窗 ' +
                (CarOpenMemo.MEMO_MS / 1000) + 's）');
        }
    }
    /**
     * ★ 3.06.35（方案 B 带出）：帧里的 `b8.2` 这一位**能不能拿来判尾箱**。
     *
     *   条件 = 本车曾经读到过 2（关）。恒 1 的位（腾势 Z9 实测）不是尾箱，不能采信，
     *   否则界面会一直报"尾箱开"（3.06.34 之前就是拿它当帧真值）。
     *   ⚠ 只读状态，不触发采样；采样仍由守护主循环的 `sample()` 负责。
     */
    static frameTrustworthy(): boolean {
        return CarOpenMemo.frameTrunkEverClosed;
    }
    /** 后备箱记忆：1 = 开 / 0 = 关 / -1 = 判不出（从未上报或 2 分钟已过）。 */
    static trunkOpenKnown(): number {
        if (CarOpenMemo.trunkAt <= 0)
            return -1;
        if (Date.now() - CarOpenMemo.trunkAt > CarOpenMemo.MEMO_MS)
            return -1;
        return CarOpenMemo.trunkOpen;
    }
    /** 四门记忆：>0 = 开着的扇数（云端只能给 1，表示"至少一扇"）/ -1 = 判不出。 */
    static doorOpenKnownN(): number {
        if (CarOpenMemo.doorAt <= 0)
            return -1;
        if (Date.now() - CarOpenMemo.doorAt > CarOpenMemo.MEMO_MS)
            return -1;
        return CarOpenMemo.doorOpenN;
    }
    /** 清空（换账号 / 换车 / 解绑）。 */
    static reset(): void {
        CarOpenMemo.doorOpenN = -1;
        CarOpenMemo.doorAt = 0;
        CarOpenMemo.trunkOpen = -1;
        CarOpenMemo.trunkAt = 0;
        CarOpenMemo.frameTrunkEverClosed = false;
        Logger.add('[车况门控] 门/箱长记忆已清空');
    }
}
