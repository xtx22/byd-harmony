import vibrator from "@ohos:vibrator";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，开关放在音量调节卡片中，
 *   音效开关不要影响振动开关」）：
 *
 *   **自动解锁 / 自动上锁的触觉回执**。蓝牙自动控车是「人没看手机」的场景 ——
 *   走近解锁时手机还在兜里/手里拎着东西，提示音（哪怕开着）也未必听得见；
 *   一声短振能让人**不用掏手机**就确认"车开了 / 车锁了"。
 *
 * ## 与提示音的关系（用户点名要求）
 *   完全独立：本模块只读 `Preferences.vibrateEnabled()`（键 `vibrate_on`），
 *   **不看也不改** `soundEnabled()`（键 `sound_on`）。
 *   ⇒ 关掉提示音，振动照旧；关掉振动，提示音照旧；两个都关才是全静默。
 *   代码上也不复用 SoundPlayer：两条通道各自独立失败，不会互相拖累
 *   （振动在某些机型/静音策略下会失败，那时提示音还得照常出声）。
 *
 * ## 只在「自动」方向振（用户口径）
 *   走近自动解锁 = 两短振（像敲门两下：「我到了」）
 *   离开自动上锁 = 一记稍长的振（「锁好了」）
 *   手动点按钮**不振** —— 手是按在屏幕上的，本来就有触觉反馈；
 *   微动补解锁 / 拉门自动上电 / 后台补核同样不振（不在用户点名的两条里）。
 *
 * ## 失败必须静默
 *   振子是"锦上添花"的反馈：没振子、权限被拒、系统省电关了马达，
 *   都只写一行日志，绝不抛到控车主链路上。
 */
/** 走近自动解锁：两短振（ms）。
 *  ★ 2026-11-08 复盘（用户：「自动解锁自动锁车振动未生效」）：
 *  原值 45ms 太短 —— 马达物理起振就要 20~30ms，45ms 一闪而过，兜里根本感知不到。
 *  放宽到 90ms（两短）/ 350ms（一长），短促可辨且不烦人。 */
const UNLOCK_PULSE_MS = 90;
const UNLOCK_GAP_MS = 160;
/** 离开自动上锁：一记长一点的振（ms）。 */
const LOCK_PULSE_MS = 350;
class HapticsImpl {
    /**
     * 发一次定时振动。
     * ★ 2026-11-08 复盘（真机 app.log + 华为官方文档实锤）——为什么从
     *   `physicalFeedback` 改成 `media`：
     *
     *   真机日志：6 次 `[振动] 自动解锁/自动上锁` 全部打出、**没有一条失败**，
     *   但用户完全没感到振 —— 说明 startVibration 被系统"受理"了却不出振。
     *   鸿蒙对 usage 有两套管控：
     *   · physicalFeedback / touch / unknown / simulateReality / media
     *     → 受「设置→声音与振动→**系统触感反馈**」开关管控（开关关了全部不振且不报错）；
     *   · 其中 **physicalFeedback / touch 还额外要求应用持有焦点窗口** ——
     *     自动控车发生在后台（手机在兜里、App 无焦点），即使触感开关开着也不振；
     *     而音量卡里的试振是前台调用，所以当时能振 —— 正是"试振有感、自动无感"的差异。
     *
     *   `media` 属于触感管控组（触感开关开着时，静音模式照样振，符合"回执"定位），
     *   但**没有焦点限制**，后台服务可振 —— 游戏后台振感就是同一条策略。
     *   若用户连系统触感反馈开关都关了，那 media 也不振（任何触感组 usage 都不振），
     *   那是用户主动关掉的，按预期静默。
     */
    private fire(ms: number): void {
        try {
            vibrator.startVibration({ type: 'time', duration: ms }, { id: 0, usage: 'media' }).catch((e: Error): void => {
                Logger.add('[振动] 失败（不影响控车）：' + e.message);
            });
        }
        catch (e) {
            Logger.add('[振动] 调用异常（不影响控车）：' + (e as Error).message);
        }
    }
    /**
     * 实际发振（**不看开关**）。开关判定只在 `autoAction` 里做 ——
     * 音量卡里"刚打开开关"时的那一次试振必须绕过开关：
     * `Preferences.put` 是异步落盘，紧跟着的 getBool 还可能读到旧值（false），
     * 于是"打开了却没振"，看起来像开关坏的。
     */
    private play(unlock: boolean): void {
        if (unlock) {
            this.fire(UNLOCK_PULSE_MS);
            setTimeout((): void => {
                this.fire(UNLOCK_PULSE_MS);
            }, UNLOCK_GAP_MS);
            Logger.add('[振动] 自动解锁 · 两短振');
            return;
        }
        this.fire(LOCK_PULSE_MS);
        Logger.add('[振动] 自动上锁 · 一长振');
    }
    /**
     * 自动解锁 / 自动上锁的振动回执。
     * @param unlock true = 自动解锁（两短），false = 自动上锁（一长）
     */
    autoAction(unlock: boolean): void {
        if (!Preferences.vibrateEnabled()) {
            return;
        }
        this.play(unlock);
    }
    /** 设置页/音量卡里打开开关时试一下（让用户当场确认马达有效、也知道"振感是什么样"）。 */
    preview(unlock: boolean): void {
        this.play(unlock);
    }
    /**
     * ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）：
     * **后台振动自检** —— 立即振一记（解锁两短），6 秒后再振一记（上锁那种一长）。
     *
     * 为什么要分两次而不是连着振：自动解锁/上锁的真实场景是「App 在后台、手机在兜里、
     *   应用没有焦点窗口」，而前台试振证明不了这件事 —— 恰恰是
     *   `physicalFeedback` 时代「试振有感、自动无感」的坑。
     *   第二次故意留 6 秒，就是让人**按完按钮立刻退到桌面**，用同一枚马达、
     *   同一条 usage 再确认一次：能感到第二记 ⇒ 后台也能振，自动动作的振动确实有效。
     *
     * 不看开关（与 `preview` 同）：这是"当场确认"的入口，开关刚打开时
     * `Preferences.put` 还没落盘，读开关会读到旧值。
     */
    selfTest(): void {
        this.play(true);
        setTimeout((): void => {
            this.play(false);
            Logger.add('[振动] 自检第二记（若 App 已退到桌面，这一记就是"后台无焦点可振"的实证）');
        }, 6000);
    }
}
export const Haptics = new HapticsImpl();
