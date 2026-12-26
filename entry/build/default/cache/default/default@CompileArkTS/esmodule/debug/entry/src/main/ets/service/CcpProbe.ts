import type ble from "@ohos:bluetooth.ble";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { AdvParams } from "@normalized:N&&&entry/src/main/ets/proximity/AdvParams&";
import { DkAuth } from "@normalized:N&&&entry/src/main/ets/ble/DkAuth&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
/**
 * ★★★ 2026-11-14 晚（用户：「把 0xE7 从一次性探针升级成常驻『现拉车况』」）
 * **蓝牙车况现拉（0xE7 车况查询）—— 常驻能力，替云端现拉做锁车复核 / 离开判定。**
 *
 * ════════════════════════════════════════════════════════════════════════
 * 为什么值得做成常驻（实车证据，2026-11-14 02:55 那次）
 *
 *   02:55:28 发 `0xE7`（counter=2），**1.0 秒**后收到 0x3D 应答 `A55A3D…F3F5FA`，
 *   车机没有回 `0x2BD8 60`、没有重发 AppRnd 挑战，之后的 0x3D 推送与 02:56:24 的
 *   上锁照常执行 ⇒ **会话没被打断**。同一时刻云端那次现拉是 `cloudAgeS=152`
 *   （2 分半前的旧帧）、单次 8s 量级。
 *
 *   应答载荷与推送帧同构（同样是 20B、b6..b9 门锁/门、b10..b13 四窗%、b15 掩码），
 *   所以它**不给新字段**，只做一件事：**把车端的锁位/门位/窗位"当场问一次"**。
 *   这正是锁车复核（判"上锁达没达成"）与离开判定（判"是不是本来就锁着"）真正缺的东西。
 *
 * ════════════════════════════════════════════════════════════════════════
 * 三道闸（缺一不可，全部有代价依据）
 *
 *   ① **开关**：`adv_ccp_query`（默认开）。关掉 = 完全退回云端现拉。
 *   ② **最小间隔**：`adv_ccp_query_min_ms`（默认 5000，范围 1000–60000）。
 *      为什么限流：车机每收一帧要回一帧、且 counter 必须递增；复核四档
 *      (1.5/4/12/30s) 若每档都发会变成 2 秒一条，既无收益（帧本来就是事件驱动）
 *      又平白增加风控面。5s 一档正好覆盖四档里的后三档。
 *   ③ **被拒才关闸，且不再"一次死"**（★ 2026-11-22 重写，原口径见下）：
 *      旧口径「见到被拒或写入失败 ⇒ 立刻把开关写 0」在真机上出过事 —— 11-16 那天三次
 *      自动关闭的触发原因分别是
 *        `Operation failed. Please call the interface only after the previous callback
 *         has been completed.`（锁车复核第 1 档和「上锁成功后」并发写，撞回调）
 *        和 `Remote device has an error`（瞬时传输错误），
 *      全都是**并发/传输层失败，不是车机说"不"**。一次就永久关、且不自恢复，
 *      于是 11-15 还能成功 29 次的 0xE7 通道被自己关死，之后每次停车的熄火核实
 *      都只能干等 0x3D（而停车时车机根本不推 0x3D）⇒「未证实」变成常态。
 *      现在：
 *        · 只有 `被拒` / `阶段标志` / `0x2BD8` 才算明确拒绝，**连续 3 次**才关开关，
 *          并写 `auto` 标记（冷启可恢复）；
 *        · `写入失败`（含并发回调、Remote device has an error）算**瞬时失败**，
 *          只做 15s 退避，不动开关；
 *        · `emergency` 通道（熄火核实专用）无视开关照发一帧，**失败绝不关开关** ——
 *          熄火后车机下电不再推 0x3D，这一帧是唯一的取证机会。
 *
 * ════════════════════════════════════════════════════════════════════════
 * 调用方（谁在用它）
 *
 *   · `BleDaemon.verifyLockAfterChain()` —— 每档复核前先现拉一帧，拿得到就
 *     **跳过 8s 的云端现拉**（`refreshStatus`），直接按新鲜帧判门锁/车窗；
 *   · `BleDaemon.autoAction()`（离开方向）—— 判「已锁跳过」之前先现拉一帧，
 *     "本来就锁着"这个结论从"云端 2 分半前的旧值"变成"1 秒前的车端真值"；
 *   · `BleDaemon.primeStallFrame()`（★ 2026-11-22 新增）—— 熄火核实 1.2s / 3.2s
 *     各强制现拉一帧，作为「熄火后唯一能拿到电源位」的通道；
 *   · `DkCarController` 动作成功后的顺手一次（保留，属"会话活着"的顺带取证）。
 */
/** 连续明确拒绝几次才关开关（原先是 1 次，误伤太重）。 */
const CCP_HARD_LIMIT = 3;
/** 瞬时失败（并发写/远端错误）后的退避时长：避开"上一条回调还没结束"的窗口。 */
const CCP_SOFT_COOLDOWN_MS = 15 * 1000;
/** 连续瞬时失败几次进入退避。 */
const CCP_SOFT_LIMIT = 2;
class CcpProbeImpl {
    /** 上次发送时刻（跨调用共享；限流基准）。 */
    private lastSentAt: number = 0;
    /** 累计发送 / 累计被明确拒绝（日志与排查用）。 */
    private sentCount: number = 0;
    private rejectCount: number = 0;
    /** ★ 2026-11-22：连续明确拒绝 / 连续瞬时失败 / 瞬时失败退避截止。 */
    private hardRejects: number = 0;
    private softFails: number = 0;
    private softBlockUntil: number = 0;
    /** 最近一次结果（一行字）。 */
    private lastText: string = '';
    /**
     * ★ 2026-11-22：**发送在途**标记。熄火核实会在 1.2s / 3.2s 各强制发一帧（force 绕过限流），
     * 若上一帧的写回调还没回来就再写，就会重现 11-16 那个
     * `Please call the interface only after the previous callback has been completed`
     * —— 正是这条错误当年把开关关死的。所以在途期间一律不再发。
     */
    private sending: boolean = false;
    /** 开关（`adv_ccp_query`，默认开；旧键 `adv_ccp_probe` 仍作迁移来源）。 */
    isEnabled(): boolean {
        return AdvParams.ccpQueryEnabled();
    }
    /** 最小间隔（ms）。 */
    minIntervalMs(): number {
        return AdvParams.ccpQueryMinMs();
    }
    lastResult(): string {
        return this.lastText;
    }
    /** 当前是否"可发"（只看本地闸，不发帧）。 */
    canSend(): boolean {
        if (!this.isEnabled()) {
            return false;
        }
        if (!DkAuth.hasSession()) {
            return false;
        }
        if (!GattProbe.isConnected()) {
            return false;
        }
        if (GattProbe.getDevice() === null || GattProbe.getSendChar() === null) {
            return false;
        }
        const gap: number = this.minIntervalMs();
        if (this.lastSentAt > 0 && Date.now() - this.lastSentAt < gap) {
            return false;
        }
        return true;
    }
    /**
     * **现拉一次车况**（fire-and-forget 安全版）：自己取 GATT 句柄、自己限流、
     * 任何失败都不抛给调用方。
     *
     * @param force true = 无视 `scan.ccpQueryMinMs` 限流，本拍必发（锁车复核第 1 档用）：
     *   第 1 档只有 1.5s，若刚好撞上「距上次现拉不足 5s」，拿到的就是链开始前那帧，
     *   而那帧可能正是"未锁"的中间态 —— 实测 17:26:01 就因此多补了一次上锁。
     * @param emergency ★ 2026-11-22（熄火核实专用）true = **无视开关照发一帧**：
     *   熄火后车机下电、不再推 0x3D，这一帧是唯一取证机会；失败**绝不关开关**。
     * @returns true = 真的收到了新的 0x3D（此时 `Frame3dProbe` 已更新）
     */
    async queryNow(why: string, force: boolean = false, emergency: boolean = false): Promise<boolean> {
        const enabled: boolean = this.isEnabled();
        if (!enabled && !emergency) {
            Logger.add('[车况现拉] 「车况现拉(0xE7)」已关闭 → 跳过（' + why + '）');
            return false;
        }
        if (!enabled) {
            Logger.add('[车况现拉] 开关处于关闭，但本次是熄火核实强制取证 → 照发一帧（' + why + '）');
        }
        // ★ 2026-11-22：瞬时失败退避窗口内不发（避开"上一条回调还没完成"的并发窗口）；
        //   熄火核实不受退避限制 —— 这一刻车机随时可能下电，等不起。
        if (!emergency && Date.now() < this.softBlockUntil) {
            const left: number = this.softBlockUntil - Date.now();
            Logger.add('[车况现拉] 瞬时失败退避中（还剩 ' + left + 'ms）→ 跳过（' + why + '）');
            return false;
        }
        const dev: ble.GattClientDevice | null = GattProbe.getDevice();
        const send: ble.BLECharacteristic | null = GattProbe.getSendChar();
        if (dev === null || send === null) {
            Logger.add('[车况现拉] 没有 GATT 句柄（未连接/未发现特征）→ 跳过（' + why + '）');
            return false;
        }
        if (!DkAuth.hasSession()) {
            Logger.add('[车况现拉] 没有 DK 会话（未认证）→ 跳过（' + why + '）');
            return false;
        }
        if (this.sending) {
            Logger.add('[车况现拉] 上一帧的写回调还没回来 → 本次不发（' + why + '）');
            return false;
        }
        const gap: number = this.minIntervalMs();
        if (!force && this.lastSentAt > 0 && Date.now() - this.lastSentAt < gap) {
            const left: number = gap - (Date.now() - this.lastSentAt);
            Logger.add('[车况现拉] 距上次现拉不足 ' + gap + 'ms（还剩 ' + left + 'ms）→ 跳过（' +
                why + '）');
            return false;
        }
        // 预占时间戳：即使下面 await 期间来了第二次调用，也不会重复发。
        this.lastSentAt = Date.now();
        this.sending = true;
        this.sentCount++;
        const op: number = 0x01; // 安卓 `getOperationTypeCarConditionInquiry()` 实测值
        let r: string = '';
        try {
            r = await DkAuth.sendQueryProbe(dev, send, op);
        }
        finally {
            this.sending = false;
        }
        this.lastText = r;
        const hit: boolean = r.indexOf('收到 0x3D') >= 0;
        Logger.add('[车况现拉] #' + this.sentCount + '（' + why + '）→ ' + r);
        if (hit) {
            this.hardRejects = 0;
            this.softFails = 0;
            if (emergency && !enabled) {
                Logger.add('[车况现拉] 强制现拉成功（开关仍按设置保持关闭，不改用户的选择）');
            }
            return true;
        }
        // ★★★ 2026-11-22：只有「明确拒绝」才算车机不接受；并发写冲突/远端错误属瞬时失败。
        const hard: boolean = r.indexOf('被拒') >= 0 || r.indexOf('阶段标志') >= 0 ||
            r.indexOf('0x2BD8') >= 0;
        if (hard) {
            this.hardRejects++;
            this.softFails = 0;
            this.rejectCount++;
            if (emergency) {
                Logger.add('[车况现拉] 强制一次被明确拒绝（连续 ' + this.hardRejects +
                    ' 次）→ 不改开关（熄火取证失败如实留痕）');
            }
            else if (this.hardRejects >= CCP_HARD_LIMIT) {
                AdvParams.ccpQueryAutoOff('车机连续 ' + this.hardRejects + ' 次明确拒绝 0xE7');
            }
            else {
                Logger.add('[车况现拉] 车机明确拒绝（连续 ' + this.hardRejects + '/' + CCP_HARD_LIMIT +
                    ' 次）→ 暂不关开关');
            }
            return false;
        }
        if (r.indexOf('写入失败') >= 0 || r.indexOf('Operation failed') >= 0) {
            this.softFails++;
            this.hardRejects = 0;
            if (this.softFails >= CCP_SOFT_LIMIT) {
                this.softBlockUntil = Date.now() + CCP_SOFT_COOLDOWN_MS;
            }
            Logger.add('[车况现拉] 瞬时写入失败（并发/远端错误，连续 ' + this.softFails +
                ' 次）→ 退避 ' + Math.floor(CCP_SOFT_COOLDOWN_MS / 1000) + 's，**不关开关**');
            return false;
        }
        this.hardRejects = 0;
        Logger.add('[车况现拉] 无应答/空回 → 不关开关（等下一次）');
        return false;
    }
    /** 动作成功后的顺手一次（`DkCarController` 用；等价 `queryNow`，保留旧名免改两处）。 */
    maybeRunAsync(why: string): void {
        this.queryNow(why).catch((e: Error): void => {
            Logger.add('[车况现拉] 异常（忽略，不影响本次动作结论）：' + e.message);
        });
    }
    /** 面板/日志用：`#3 已发 / 被拒 0 / 间隔 5000ms`。 */
    statsText(): string {
        return '#' + this.sentCount + ' 已发 · 被拒 ' + this.rejectCount +
            ' · 间隔 ' + this.minIntervalMs() + 'ms' + (this.lastText.length > 0 ? ' · ' + this.lastText : '');
    }
}
export const CcpProbe = new CcpProbeImpl();
