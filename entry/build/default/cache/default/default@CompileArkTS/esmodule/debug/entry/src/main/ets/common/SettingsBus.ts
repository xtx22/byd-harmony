import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 开关变更广播（内核 → UI 的单向通知）。
 *
 * ★ 为什么需要它（2026-11-03）：
 *   「临时下车」改成了**一次性模式** —— 走近解锁成功后由守护进程自动关闭。
 *   关闭发生在服务层（BleDaemon），而开关控件在页面里是 @Local 缓存，
 *   不会自己回读真源 ⇒ 用户会看到开关还勾着、行为却已经恢复成"熄火+关窗"。
 *   这里提供唯一的写入口：落盘 + 同步广播，任何一层写开关，全端一起翻。
 *
 * ★ 2026-11-08（洗车/小憩模式）：同一套机制扩成**两组**监听 —— 两个模式各自独立，
 *   一边翻不能把另一边也刷成同一个值（合成一个 boolean 回调是最容易犯的错）。
 *
 * ★ 为什么不直接在 BleDaemon 里 import store：
 *   AppStore 已经 import 了 BleDaemon（ControlOutcome 类型），反向 import 会成环。
 *   这个小模块只依赖 Preferences，两条链路都能安全引用。
 */
export type TempParkListener = (on: boolean) => void;
export type CarWashListener = (on: boolean) => void;
export class SettingsBus {
    private static tempParkListeners: TempParkListener[] = [];
    private static carWashListeners: CarWashListener[] = [];
    /** 订阅临时下车开关变化（幂等：同一个回调重复注册只保留一份）。 */
    static watchTempPark(fn: TempParkListener): void {
        if (SettingsBus.tempParkListeners.indexOf(fn) < 0) {
            SettingsBus.tempParkListeners.push(fn);
        }
    }
    /** 取消订阅（页面销毁时必须摘，懒构建反复销毁重建会越积越多）。 */
    static unwatchTempPark(fn: TempParkListener): void {
        const i: number = SettingsBus.tempParkListeners.indexOf(fn);
        if (i >= 0) {
            SettingsBus.tempParkListeners.splice(i, 1);
        }
    }
    /**
     * 临时下车开关的唯一写入口：先落盘，再广播。
     * 调用方：首页图标、蓝牙页开关、守护进程（解锁成功后自动关闭）。
     */
    static setTempPark(on: boolean): void {
        try {
            Preferences.setTempPark(on);
        }
        catch (e) {
            // 落盘失败不能让 UI 状态卡死：广播照发，下次读真源会纠正
        }
        for (const fn of SettingsBus.tempParkListeners) {
            try {
                fn(on);
            }
            catch (e) {
                // 单个监听者异常不影响其他页面刷新
            }
        }
    }
    /** 订阅洗车/小憩模式开关变化（幂等）。 */
    static watchCarWash(fn: CarWashListener): void {
        if (SettingsBus.carWashListeners.indexOf(fn) < 0) {
            SettingsBus.carWashListeners.push(fn);
        }
    }
    static unwatchCarWash(fn: CarWashListener): void {
        const i: number = SettingsBus.carWashListeners.indexOf(fn);
        if (i >= 0) {
            SettingsBus.carWashListeners.splice(i, 1);
        }
    }
    /**
     * 洗车/小憩模式的唯一写入口：先落盘，再广播。
     * 调用方：首页图标、蓝牙页开关；以及服务层的两个自愈（行驶中 / 断链 10s，
     * 见 BleDaemon.watchCarWashDriving 与 watchCarWashLinkLost）。除此之外模式必须手动结束。
     */
    static setCarWash(on: boolean): void {
        try {
            Preferences.setCarWash(on);
        }
        catch (e) {
            // 同上：广播照发，下次读真源会纠正
        }
        // ★ 必须留痕：本模式平时**不会自动关闭**（行驶 / 断链 10s 两个自愈除外），
        //   事后复盘"那天为什么一直不自动落锁"时，日志里要能直接看到它是什么时候被谁打开的。
        Logger.add('[洗车/小憩] ' + (on
            ? '已开启 → 所有自动指令一律不下发（走近不解锁/离开不锁车·不熄火·不关窗/拉门不上电/微动不补解锁/锁后不兜底熄火）；手动按钮不受影响'
            : '已关闭 → 自动解锁/上锁/熄火/关窗恢复，下一次判定即生效'));
        for (const fn of SettingsBus.carWashListeners) {
            try {
                fn(on);
            }
            catch (e) {
                // 单个监听者异常不影响其他页面刷新
            }
        }
    }
}
