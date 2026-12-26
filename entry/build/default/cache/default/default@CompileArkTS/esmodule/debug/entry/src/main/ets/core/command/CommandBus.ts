import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import type { ControlOutcome } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import { commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 控车命令总线。
 *
 * 旧版这条路径是 `H5 → CarNativeBridge.cmd(action) → BleDaemon.manualControl`
 * 再经 `pushCmdResult` 把结果拼成字符串回推 H5；中间任何一层丢字段，
 * 界面就"点了没反应"。现在收口成一个函数，结果直接回调给页面。
 *
 * 职责边界（刻意保持很窄）：
 *   · 只做：防重入 → 置 busy → 调守护 → 清 busy → 记结果；
 *   · 不做：业务判定（行驶中拦截、10s/2s 防重、通道选择）—— 那些都在 BleDaemon 里，
 *     属实测调好的内核逻辑，UI 层不许再拦一次（旧版就出现过 UI 与守护双重拦截，提示互相打脸）。
 */
class CommandBusImpl {
    /**
     * 下发一条控车指令。
     *
     * @param action 指令
     * @param done   结果回调（页面用它弹提示；store 已同步记好状态）
     */
    dispatch(action: CarAction, done?: (o: ControlOutcome) => void): void {
        if (store.busyAction.length > 0) {
            // 上一条还没回来：不排队、不叠加，直接如实告知（重复点按在车控里是有害的）
            const o: ControlOutcome = { ok: false, via: '', detail: '上一条指令还在执行，请稍候' };
            finish(done, o);
            return;
        }
        store.setBusy(action);
        Logger.add('[控车] 下发 ' + commandLabel(action));
        BleDaemon.ensureStarted();
        try {
            BleDaemon.manualControl(action, (o: ControlOutcome): void => {
                store.clearBusy();
                store.recordOutcome(o);
                Logger.add('[控车] ' + commandLabel(action) + ' → ' + (o.ok ? 'ok' : 'fail') +
                    (o.via.length > 0 ? ' · ' + o.via : '') + ' · ' + o.detail);
                if (done) {
                    done(o);
                }
            });
        }
        catch (e) {
            store.clearBusy();
            const o: ControlOutcome = { ok: false, via: '', detail: '执行异常：' + (e as Error).message };
            Logger.add('[控车] ' + commandLabel(action) + ' 抛异常：' + (e as Error).message);
            finish(done, o);
        }
    }
    /** 主动刷新车况（走云端，`true` = 用户手动触发）。 */
    refresh(onDone?: (ok: boolean, msg: string) => void): void {
        BleDaemon.ensureStarted();
        BleDaemon.refreshStatus(true)
            .then((msg: string): void => {
            if (onDone) {
                // ★ 2026-11-12（用户：「下拉刷新时不提示未取到车况，直接显示最后一次数据」）：
                //   没有新数据时把文案压成空串，页面见空串就不弹提示（首页继续显示最后一份
                //   车况 —— AppStore 的快照/粘滞值本来就没被清过）。
                onDone(true, CommandBusImpl.silenceIfNoNewData(msg));
            }
        })
            .catch((e: Error): void => {
            Logger.add('[车况] 刷新失败：' + e.message);
            if (onDone) {
                onDone(false, '刷新失败：' + e.message);
            }
        });
    }
    /**
     * 把"没有新数据"的刷新结果压成空串（★ 2026-11-12）。
     *
     * 三种情况，判据与 `BleDaemon.refreshStatus` 的返回口径一一对应：
     *   · `未取到车况：…`      —— 云端回空壳/离线，一个字段都没取到；
     *   · `显示缓存车况 · …`   —— 取到了，但车端数据是旧的（车机休眠、云端重发旧帧）；
     *   · 空串                —— 本来就没什么可说的。
     * 这三种都不该弹 toast：用户下拉只是想知道"有没有新东西"，答案"没有"由
     * 界面维持原值来表达就够了，弹一句反而像出了故障。
     *
     * ⚠ 只过滤**用户可见的提示**，不影响诊断：上述原因 refreshStatus 内部已逐条落盘，
     *   桌面卡片等其它调用点拿到的仍是原始串。
     */
    private static silenceIfNoNewData(msg: string): string {
        if (msg.length === 0) {
            return '';
        }
        if (msg.indexOf('未取到车况') === 0) {
            return '';
        }
        if (msg.indexOf('显示缓存车况') === 0) {
            return '';
        }
        return msg;
    }
    /** 守护开关（蓝牙页 / 设置页用）。 */
    startDaemon(): void {
        BleDaemon.ensureStarted();
    }
    /** 停止守护（会一并停扫描 / 断链 / 取消长时任务）。 */
    stopDaemon(): void {
        BleDaemon.stop();
    }
}
function finish(done: ((o: ControlOutcome) => void) | undefined, o: ControlOutcome): void {
    store.recordOutcome(o);
    if (done) {
        done(o);
    }
}
export const CommandBus: CommandBusImpl = new CommandBusImpl();
