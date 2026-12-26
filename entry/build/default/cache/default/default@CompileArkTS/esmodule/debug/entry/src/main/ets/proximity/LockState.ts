import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { dataTimeMs } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
/**
 * ★ 2026-11-07（用户：「一起改」）：**门锁状态的唯一取数口** —— 蓝牙帧优先，云端兜底。
 *
 * ## 为什么要有这一层
 *   锁位（0x3D 的 **b7.2 / b7.3 / b8.0 / b8.1 = 四门锁**：2 已锁 / 1 未锁，四门全 2 才算整车已锁）
 *   在实车定死之后，App 里同时存在两个可信来源：
 *     · **0x3D 车况帧**：车况一变（锁/门/窗/上电）车机就推，**没有云端排队/中转延迟**，
 *       锁车命令发出后 4 秒就能看到四门锁翻 2；缺点是只在蓝牙连着时才有。
 *     · **云端车况**：任何时候都有，但一次轮询 15s~900s（夜间省电），
 *       而且锁车后云端要等服务端回写才变（实测比帧晚 1 分钟左右）。
 *   以前各处直接写 `store.status.locked === 1`，等于只认云端 —— 蓝牙明明连着、
 *   帧明明已经说了"已锁"，界面还要再等一分钟。
 *
 *   ⚠ 2026-11-08 修正：这一层曾经读 b7.0（后备箱锁块）。实车 40 分钟数据证明
 *   b7.0 锁车/解锁时**纹丝不动**（恒为 1），结果车已解锁、界面还挂"已上锁"，
 *   用户看到的就是"开车门显示已上锁、关车门显示已解锁"的方向颠倒。
 *   现在改读四门锁，那条"后备箱盖开 ⇒ 存疑"的消歧也一并删掉了（不再需要）。
 *
 *   现在收口到这里：谁新鲜用谁，两个口径完全一致（1 已锁 / 0 未锁 / -1 未知），
 *   调用点不必知道数据从哪来。
 *
 * ## ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
 *   取消"断链 20s 帧作废 → 退回云端/未知"的时效判断，改为**最后结论粘滞**：
 *   任何来源给过确定值就记住（内存缓存 + 结论时刻），一直显示；
 *   只有**更新**的结论才覆盖 —— 新旧仲裁按"车端上报时刻"比：
 *     · 帧没有时间戳，用到达时刻（now − 帧龄）；
 *     · 云端用车端测量时刻（dataTime，缺了退 updateAt）。
 *   车机休眠时云端会把停车前的旧帧反复重发，那种旧值**不允许**把更新的
 *   缓存拉回去 —— 否则人锁完车走开，蓝牙断链 20s 后界面又跳回"未上锁"。
 *   两路都给不出值时直接返回缓存（即时的提示：新值来了即时更新；
 *   不能即时拿到就过滤掉"未知"，绝不拿 -1 把已有结论打回未知）。
 */
export class LockState {
    /**
     * 帧的新鲜期：20 秒（**只在断链后生效**，且只影响"是否还认帧"）。
     *
     * 连接期间不看帧龄（见文件头）：静止十分钟没有帧，锁位也不会因此失效。
     * ★ 2026-11-12：断链过期后**不再**退回"云端或未知"，而是退到粘滞缓存
     * （见文件头）—— 这个常量只剩"帧还能不能直接用"一个用途。
     */
    static readonly FRESH_MS: number = 20000;
    // ── ★ 3.06.89：方向判定专用时效（不影响首页显示）──────────────────────
    /**
     * 「这一步该解锁还是该上锁」允许用多旧的帧。
     *
     * 旧版方向判定走 `flag()`，而 `flag()` 在连接期间**完全不看帧龄**（那是首页显示的要求：
     * 静止十分钟没帧也不能把已有结论打回未知）。结果 2026-11-25 本机 21:50 那次微动，
     * 用的是 **1833 秒前**的一条 0x3D 判方向；5 号车上则出现车已解锁却发 0x05 的反向动作。
     * 方向判错 = 把车主锁在车外，所以这里单独给一个**严口径**：只信 60s 内的帧。
     */
    static readonly DIR_MAX_AGE_MS: number = 60000;
    /** 我方刚发出的锁/解锁指令，10 分钟内可作为方向依据（帧没那么快回来）。 */
    static readonly DIR_MAX_CMD_MS: number = 600000;
    /** 最近一次**我方成功下发**的锁位（1 锁 / 0 解锁 / -1 没有）与时刻。 */
    private static cmdFlag: number = -1;
    private static cmdAt: number = 0;
    /** 粘滞缓存：最后一次确定结论（1 / 0 / -1 = 从未有过结论）。 */
    private static lastFlag: number = -1;
    /** 那次结论的时刻（帧 = 到达时刻；云端 = 车端上报时刻），供新旧仲裁。 */
    private static lastAt: number = 0;
    /** 那次结论的来源：`帧` / `云端`（来源行显示用）。 */
    private static lastSrc: string = '';
    /** 记住一条确定结论。 */
    private static remember(v: number, at: number, src: string): void {
        LockState.lastFlag = v;
        LockState.lastAt = at;
        LockState.lastSrc = src;
    }
    /** 云端这份车况的车端测量时刻（epoch ms，0 = 不知道）。与 CarStateBle 同口径。 */
    private static cloudStampMs(s: CarStatus): number {
        const dt: number = dataTimeMs(s);
        return dt > 0 ? dt : s.updateAt;
    }
    /**
     * 当前锁位：1 = 已上锁 / 0 = 未上锁 / -1 = 从未有过任何结论。
     *
     * 顺序：蓝牙帧（新鲜）→ 云端（晚于缓存才覆盖）→ 粘滞缓存。
     */
    static flag(): number {
        const byFrame: number = Frame3dProbe.freshLockFlag(LockState.FRESH_MS);
        if (byFrame >= 0) {
            const age: number = Frame3dProbe.validAgeMs();
            LockState.remember(byFrame, age >= 0 ? Date.now() - age : Date.now(), '帧');
            return byFrame;
        }
        const cloud: number = AppState.carStatus.locked;
        if (cloud === 0 || cloud === 1) {
            const ct: number = LockState.cloudStampMs(AppState.carStatus);
            // 云端上报时刻晚于已缓存结论才覆盖（休眠重发的旧帧不动缓存）
            if (LockState.lastFlag < 0 || ct > LockState.lastAt) {
                LockState.remember(cloud, ct > 0 ? ct : Date.now(), '云端');
            }
            return LockState.lastFlag;
        }
        return LockState.lastFlag;
    }
    /**
     * ★ 3.06.89：记住「我方刚刚下发的锁位」。
     *
     * 只要本端确认发出（并写进 GATT）过 0x05 / 0x07，就说明车**即将**变成这个状态。
     * 车机回帧常有几秒到几十秒延迟，这段时间里方向判定用它，比用一条半小时前的旧帧可靠。
     * 只做方向参考，不动首页的粘滞结论。
     */
    static noteSent(flag: number, at?: number): void {
        if (flag !== 0 && flag !== 1) {
            return;
        }
        LockState.cmdFlag = flag;
        LockState.cmdAt = at !== undefined && at > 0 ? at : Date.now();
    }
    /**
     * ★ 3.06.89：**方向判定专用锁位**（微动「该解锁还是该上锁」只准用这个）。
     *
     * 三源按新鲜度取，任一不满足时效就往下走，全过期返回 -1（调用方据此**不动作**）：
     *   ① 蓝牙帧，**帧龄 ≤ 60s**（连接期间也看帧龄，这是与 `flag()` 的唯一区别）；
     *   ② 我方最后一条锁/解锁指令，≤ 10 分钟；
     *   ③ 云端车况，车端测量时刻 ≤ 10 分钟。
     *
     * 为什么不再回落到粘滞缓存：缓存可能来自半小时前的帧或一夜前的云端，
     * 拿它判方向就是 11-25 那次「1833s 前」和 5 号车「已解锁又发解锁」的根因。
     */
    static flagForDirection(): number {
        const now: number = Date.now();
        const byFrame: number = Frame3dProbe.freshLockFlag(LockState.DIR_MAX_AGE_MS);
        const age: number = Frame3dProbe.validAgeMs();
        if (byFrame >= 0 && age >= 0 && age <= LockState.DIR_MAX_AGE_MS) {
            return byFrame;
        }
        if (LockState.cmdFlag >= 0 && now - LockState.cmdAt <= LockState.DIR_MAX_CMD_MS) {
            return LockState.cmdFlag;
        }
        const cloud: number = AppState.carStatus.locked;
        if (cloud === 0 || cloud === 1) {
            const ct: number = LockState.cloudStampMs(AppState.carStatus);
            if (ct > 0 && now - ct <= LockState.DIR_MAX_CMD_MS) {
                return cloud;
            }
        }
        return -1;
    }
    /** 方向锁位的来源一行字（日志/诊断包用）：`帧 12s 前` / `我方指令 40s 前` / `云端 2min 前` / `无新鲜锁位`。 */
    static dirSourceText(): string {
        const now: number = Date.now();
        const byFrame: number = Frame3dProbe.freshLockFlag(LockState.DIR_MAX_AGE_MS);
        const age: number = Frame3dProbe.validAgeMs();
        if (byFrame >= 0 && age >= 0 && age <= LockState.DIR_MAX_AGE_MS) {
            return '帧 ' + Math.round(age / 1000) + 's 前';
        }
        if (LockState.cmdFlag >= 0 && now - LockState.cmdAt <= LockState.DIR_MAX_CMD_MS) {
            return '我方指令 ' + Math.round((now - LockState.cmdAt) / 1000) + 's 前';
        }
        const cloud: number = AppState.carStatus.locked;
        if (cloud === 0 || cloud === 1) {
            const ct: number = LockState.cloudStampMs(AppState.carStatus);
            if (ct > 0 && now - ct <= LockState.DIR_MAX_CMD_MS) {
                return '云端 ' + Math.round((now - ct) / 1000) + 's 前';
            }
        }
        const fAge: number = Frame3dProbe.validAgeMs();
        return '无新鲜锁位（帧龄 ' + (fAge >= 0 ? Math.round(fAge / 1000) + 's' : '无帧')
            + ' / 无新云端）';
    }
    /** 当前值是不是来自蓝牙帧（UI 想标"实时"时用）。 */ static fromFrame(): boolean {
        return Frame3dProbe.freshLockFlag(LockState.FRESH_MS) >= 0;
    }
    /** 数据来源一行字：`帧 3s 前` / `云端` / `缓存` / `无数据`。 */
    static sourceText(): string {
        if (LockState.fromFrame()) {
            const age: number = Frame3dProbe.validAgeMs();
            const sec: number = Math.round(age / 1000);
            return '帧 ' + (age < 0 || sec < 1 ? '刚刚' : sec + 's 前');
        }
        if (LockState.lastFlag >= 0) {
            return LockState.lastSrc === '帧' ? '缓存(帧)' : '云端';
        }
        const cloud: number = AppState.carStatus.locked;
        return (cloud === 0 || cloud === 1) ? '云端' : '无数据';
    }
    /**
     * 来源**种类**：`帧` / `云端` / `缓存` / `无数据`。
     *
     * 和 `sourceText()` 的区别：那个带"3s 前"这种每秒都变的尾巴，适合日志与诊断面板；
     * UI 的轮询刷新只该在**换源**时重绘一次，所以单独给一个稳定值。
     *
     * ★ 2026-11-12：帧断链过期后值走粘滞缓存，来源标 `缓存`（缓存的若本就来自
     * 云端，仍标 `云端`，免得多一个没意义的状态）。
     */
    static sourceKind(): string {
        if (LockState.fromFrame()) {
            return '帧';
        }
        if (LockState.lastFlag >= 0) {
            return LockState.lastSrc === '云端' ? '云端' : '缓存';
        }
        const cloud: number = AppState.carStatus.locked;
        return (cloud === 0 || cloud === 1) ? '云端' : '无数据';
    }
    /** `已上锁 · 帧 3s 前` —— 日志/自证用，别拿去当按钮文案。 */
    static text(): string {
        const f: number = LockState.flag();
        const word: string = f === 1 ? '已上锁' : (f === 0 ? '未上锁' : '未知');
        return word + ' · ' + LockState.sourceText();
    }
}
