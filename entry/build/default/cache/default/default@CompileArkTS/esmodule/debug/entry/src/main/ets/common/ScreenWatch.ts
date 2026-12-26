import display from "@ohos:display";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 屏幕点亮监听（★ 2026-11-09，用户：「息屏分支：亮屏瞬间清退避、立刻催一次连接」）。
 *
 * 为什么需要它：安卓 3.21.x 有一条 `onScreenState` —— 亮屏那一刻立刻「清空重连阶梯 +
 * 催一枪连接」。鸿蒙侧一直只有「进程解冻」这一条（GattProbe.noteAppResume，2 分钟节流），
 * 而解冻只在系统给执行机会时才发生，用户从口袋里掏出手机、点亮屏幕这个**最该建链的瞬间**
 * 常常什么都没发生 —— 于是站在车边要等上一个退避周期（最长 120s）。
 *
 * 实现要点：
 *   · 主通道是 `display.on('change')`：显示状态变化（含亮/灭屏）会回调，回调里再读一次
 *     `getDefaultDisplaySync().state` 确认真是「灭了→亮了」，避免把旋转/分辨率变化当成亮屏。
 *   · 兜底是 20s 轮询：个别机型/系统版本上 'change' 只报旋转不报状态，轮询保证最迟
 *     20s 内也能发现（应用本来就有 250ms 主循环，这点开销可以忽略）。
 *   · 只在 **OFF/未知 → ON** 的跳变上触发，重复的 ON 回调不会重复催连。
 *   · 全部 try/catch：拿不到显示服务只是少一条优化路径，绝不能影响启动。
 */
export type ScreenOnCallback = () => void;
export class ScreenWatch {
    private static started: boolean = false;
    private static cb: ScreenOnCallback | null = null;
    /** 上一次读到的 DisplayState（-1 = 还没读到过）。 */
    private static lastState: number = -1;
    private static pollTimer: number | null = null;
    private static readonly POLL_MS: number = 20000;
    /**
     * ★ 2026-11-09 真机实测：亮屏那一瞬 `display.change` 会**连发十几次**
     *   （21:11:25~28 十六秒内 11 次，系统在恢复亮度/刷新率/旋转等属性）。
     *   每次回调都去清退避 + 催建链显然不行 —— 合并成一次，20s 内只放行第一条。
     *   20s 的选择：比"两次真实亮屏之间"的最短间隔长，又不会让正常的一次亮屏被拖后
     *   （上一次点亮通常在几分钟前，节流窗口早就过了）。
     */
    private static readonly FIRE_MIN_MS: number = 20000;
    private static lastFireAt: number = 0;
    /** 触发次数（诊断用，日志里能看到有没有真的工作）。 */
    private static fires: number = 0;
    static start(callback: ScreenOnCallback): void {
        ScreenWatch.cb = callback;
        if (ScreenWatch.started)
            return;
        ScreenWatch.started = true;
        ScreenWatch.lastState = ScreenWatch.readState();
        try {
            display.on('change', (id: number): void => {
                ScreenWatch.check('display.change#' + id);
            });
            Logger.add('[亮屏] 已订阅显示状态变化（当前 state=' + ScreenWatch.lastState + '）');
        }
        catch (e) {
            Logger.add('[亮屏] 订阅显示状态失败：' + (e as Error).message
                + '（改走 ' + (ScreenWatch.POLL_MS / 1000) + 's 轮询兜底）');
        }
        ScreenWatch.pollTimer = setInterval((): void => {
            ScreenWatch.check('poll');
        }, ScreenWatch.POLL_MS) as unknown as number;
    }
    static stop(): void {
        if (ScreenWatch.pollTimer !== null) {
            clearInterval(ScreenWatch.pollTimer);
            ScreenWatch.pollTimer = null;
        }
        try {
            display.off('change');
        }
        catch (e) {
            /* 忽略：进程退出时解绑失败无影响 */
        }
        ScreenWatch.started = false;
        ScreenWatch.cb = null;
    }
    private static readState(): number {
        try {
            const d: display.Display = display.getDefaultDisplaySync();
            return d === null || d === undefined ? -1 : d.state as number;
        }
        catch (e) {
            return -1;
        }
    }
    private static check(src: string): void {
        const s: number = ScreenWatch.readState();
        const prev: number = ScreenWatch.lastState;
        ScreenWatch.lastState = s;
        if (s !== display.DisplayState.STATE_ON)
            return;
        // ★ 2026-11-09 真机修正（21:09 实测）：`display.change` **不能**用"必须是灭→亮跳变"来判。
        //   灭屏时进程会被系统冻住，那条 OFF 通知可能直接丢；醒来后 lastState 还停在"亮"，
        //   于是真正要用的这一次亮屏被当成"没变化"跳过 —— 第一次亮屏有日志、第二次没有，
        //   复现的正是这个形态。所以：
        //     · display.change（真事件）→ 只要读到亮屏就触发，重复由 GattProbe 的 5s 节流吸收；
        //     · poll（20s 兜底）→ 仍要求"首次见到亮"或"从灭过来"，否则会每 20s 把重连阶梯清一次。
        if (src.startsWith('poll') && prev === display.DisplayState.STATE_ON)
            return;
        const now: number = Date.now();
        if (ScreenWatch.lastFireAt > 0 && now - ScreenWatch.lastFireAt < ScreenWatch.FIRE_MIN_MS) {
            // 亮屏连拍：合并进上一次那一枪，不重复清退避
            return;
        }
        ScreenWatch.lastFireAt = now;
        ScreenWatch.fires++;
        Logger.add('[亮屏] 屏幕点亮（' + src + '，第 ' + ScreenWatch.fires + ' 次）→ 通知守护催一次连接');
        try {
            if (ScreenWatch.cb !== null)
                ScreenWatch.cb();
        }
        catch (e) {
            Logger.add('[亮屏] 回调异常：' + (e as Error).message);
        }
    }
}
