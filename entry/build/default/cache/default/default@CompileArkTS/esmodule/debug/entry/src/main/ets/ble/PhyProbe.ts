import ble from "@ohos:bluetooth.ble";
import notificationManager from "@ohos:notificationManager";
import notification from "@ohos:notification";
import wantAgent from "@ohos:app.ability.wantAgent";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * 车端 BLE 版本探针（一次性，离线自包含）。
 *
 * 为什么不靠"现场看日志"：车不在身边，必须能拔了设备去车库跑一趟，
 * 这一趟结束就要拿到结论 —— 所以结果同时走三条路：
 *   1) Preferences 落盘（跨重启可读，界面上随时能查）
 *   2) app.log（可导出，回家慢慢分析）
 *   3) 系统通知（现场抬头就能看到，不用电脑）
 *
 * 判据（只认 5.0 独有的能力，4.2 的 DLE/MTU 不能用来判 5）：
 *   · LE 2M PHY        —— Bluetooth 5.0 引入
 *   · LE Coded PHY     —— Bluetooth 5.0 引入（S=2 / S=8 两种编码）
 * 步骤：读基线 → setPhy(2M) → readPhy → setPhy(CODED/S8) → readPhy → **恢复 1M**。
 *
 * ⚠ 三个必须守住的点：
 *   1. `setPhy` 返回成功 ≠ 生效（SDK 原文：是否切换取决于芯片策略），
 *      所以判定一律以紧随其后的 `readPhy()` 回读为准；
 *   2. 必须恢复 1M。2M 覆盖距离更短、Coded 速率骤降，都会改变 RSSI 曲线，
 *      而本工程的走近解锁/离开锁车全靠 -82/-85/-90/-95 这套阈值标定；
 *   3. 全程 try/catch + 与主流程解耦：探针失败绝不影响建链、认证、控车。
 *
 * 只跑一次：跑完把 done 置 true，之后每次连接直接跳过（reset() 可复位重测）。
 */
const DONE_KEY: string = 'phy_probe_done';
const RESULT_KEY: string = 'phy_probe_result';
const NOTIFY_ID: number = 7301;
/** PHY 切换后给芯片留的生效时间（含 LL_PHY_REQ/RSP 往返）。 */
const SETTLE_MS: number = 1200;
/** 恢复 1M 后的确认等待。 */
const RESTORE_MS: number = 800;
/** 单步采样结果。 */
interface PhyStep {
    name: string;
    ok: boolean;
    tx: number;
    rx: number;
    err: string;
}
export class PhyProbe {
    private static running: boolean = false;
    static isDone(): boolean {
        return Preferences.getBool(DONE_KEY, false);
    }
    /** 上次结论（未跑过返回空串），供界面直接显示。 */
    static lastResult(): string {
        return Preferences.get(RESULT_KEY, '');
    }
    /** 复位：下次连接重新采样（换车/怀疑结论过期时用）。 */
    static async reset(): Promise<void> {
        await Preferences.put(DONE_KEY, false);
        await Preferences.put(RESULT_KEY, '');
        Logger.add('[PHY探针] 已复位，下次建链重新采样');
    }
    /**
     * 一次性采样。调用方不需要 await —— 内部自吞所有异常。
     * @param dev 已建立连接的 GattClientDevice
     * @param deviceId 仅用于日志
     */
    static async runOnce(dev: ble.GattClientDevice, deviceId: string): Promise<void> {
        if (PhyProbe.running)
            return;
        if (PhyProbe.isDone())
            return;
        PhyProbe.running = true;
        const startedAt: number = Date.now();
        const steps: PhyStep[] = [];
        try {
            Logger.add('[PHY探针] 开始采样车端 PHY（' + deviceId + '）');
            // 1) 基线：不动任何设置，看系统默认协商结果
            steps.push(await PhyProbe.step(dev, '基线', null));
            // 2) 2M PHY（BLE 5.0）
            steps.push(await PhyProbe.step(dev, '2M', {
                txPhy: ble.BlePhy.BLE_PHY_2M,
                rxPhy: ble.BlePhy.BLE_PHY_2M
            } as ble.PhyValue));
            // 3) Coded PHY S=8（BLE 5.0，远距编码）
            steps.push(await PhyProbe.step(dev, 'CODED-S8', {
                txPhy: ble.BlePhy.BLE_PHY_CODED,
                rxPhy: ble.BlePhy.BLE_PHY_CODED,
                phyMode: ble.CodedPhyMode.BLE_PHY_CODED_S8
            } as ble.PhyValue));
        }
        catch (e) {
            Logger.add('[PHY探针] 采样中断：' + (e as Error).message);
        }
        finally {
            // ★ 无论成败都要回到 1M —— 否则后续 RSSI 阈值全部失准
            let restored: string = '未确认';
            try {
                await dev.setPhy({
                    txPhy: ble.BlePhy.BLE_PHY_1M,
                    rxPhy: ble.BlePhy.BLE_PHY_1M
                } as ble.PhyValue);
                await PhyProbe.sleep(RESTORE_MS);
                const back: ble.PhyValue = await dev.readPhy();
                restored = PhyProbe.phyName(back.txPhy);
                Logger.add('[PHY探针] 已恢复 1M PHY（回读 tx=' + PhyProbe.phyName(back.txPhy)
                    + ' rx=' + PhyProbe.phyName(back.rxPhy) + '）');
            }
            catch (e) {
                // 链路已断时 setPhy 会抛 2901003 —— 重连后系统自然用默认 PHY，不必补救
                restored = '异常(' + (e as Error).message + ')';
                Logger.add('[PHY探针] 恢复 1M 失败：' + (e as Error).message);
            }
            await PhyProbe.finish(steps, restored, Date.now() - startedAt);
            PhyProbe.running = false;
        }
    }
    /** 单步：可选先 setPhy，再 readPhy 回读。异常收敛成 ok=false，不中断后续步骤。 */
    private static async step(dev: ble.GattClientDevice, name: string, target: ble.PhyValue | null): Promise<PhyStep> {
        try {
            if (target !== null) {
                await dev.setPhy(target);
                await PhyProbe.sleep(SETTLE_MS);
            }
            const got: ble.PhyValue = await dev.readPhy();
            Logger.add('[PHY探针] ' + name + ' → tx=' + PhyProbe.phyName(got.txPhy)
                + ' rx=' + PhyProbe.phyName(got.rxPhy));
            return { name: name, ok: true, tx: got.txPhy, rx: got.rxPhy, err: '' };
        }
        catch (e) {
            const err: string = (e as Error).message;
            Logger.add('[PHY探针] ' + name + ' 失败：' + err);
            return { name: name, ok: false, tx: -1, rx: -1, err: err };
        }
    }
    /** 汇总、落盘、通知。 */
    private static async finish(steps: PhyStep[], restored: string, costMs: number): Promise<void> {
        let twoM: PhyStep | null = null;
        let coded: PhyStep | null = null;
        for (const s of steps) {
            if (s.name === '2M')
                twoM = s;
            if (s.name === 'CODED-S8')
                coded = s;
        }
        const twoMOk: boolean = twoM !== null && twoM.ok && twoM.tx === ble.BlePhy.BLE_PHY_2M;
        const codedOk: boolean = coded !== null && coded.ok && coded.tx === ble.BlePhy.BLE_PHY_CODED;
        // 只有"请求成功但回读仍是 1M"才算有力的否定证据；请求本身报错时口径放宽
        const twoMRejected: boolean = twoM !== null && twoM.ok && !twoMOk;
        // ★ 2026-11-05（fix135）：verdict 按实际结果生成，不再写死"2M/Coded 均生效"——
        //   首测实证：2M 生效但 Coded 被拒，旧文案"（2M/Coded PHY 生效）"有误导。
        let verdict: string;
        if (twoMOk && codedOk) {
            verdict = '车端支持 BLE 5.0（2M 与 Coded PHY 均生效）';
        }
        else if (twoMOk) {
            verdict = '车端支持 BLE 5.0（2M PHY 生效；Coded 未协商成功）';
        }
        else if (codedOk) {
            verdict = '车端支持 BLE 5.0（Coded PHY 生效；2M 未协商成功）';
        }
        else if (twoMRejected) {
            verdict = '车端为 BLE 4.2 或更低（5.0 特性均未生效）';
        }
        else {
            verdict = '无法判定（PHY 接口不可用或请求失败）';
        }
        let line: string = '';
        for (const s of steps) {
            line += (line.length > 0 ? ' | ' : '') + s.name + '='
                + (s.ok ? PhyProbe.phyName(s.tx) : 'ERR');
        }
        // ★ fix135：描述切换结果时如实写"回读仍是 <当时的PHY>"，不再写死"仍1M"
        const rejectText = (s: PhyStep | null): string => {
            if (s === null || !s.ok)
                return '未验证';
            return '被拒（回读仍是 ' + PhyProbe.phyName(s.tx) + '）';
        };
        const summary: string = '2M=' + (twoMOk ? '生效' : rejectText(twoM))
            + '，CODED=' + (codedOk ? '生效' : rejectText(coded))
            + '；恢复=' + restored;
        const record: string = '车端BLE能力｜' + verdict + '｜' + line
            + '｜' + summary + '｜耗时' + costMs + 'ms';
        await Preferences.put(RESULT_KEY, record);
        await Preferences.put(DONE_KEY, true);
        Logger.add('[PHY探针] ★ 结论：' + verdict);
        Logger.add('[PHY探针] 采样明细：' + line + '｜' + summary);
        await PhyProbe.notify(verdict, summary);
    }
    private static async notify(verdict: string, summary: string): Promise<void> {
        try {
            const info: wantAgent.WantAgentInfo = {
                wants: [{ bundleName: 'com.tangl.car.hmos', abilityName: 'MainAbility' }],
                actionType: wantAgent.OperationType.START_ABILITY,
                requestCode: 7301,
                wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
            };
            const agent = await wantAgent.getWantAgent(info);
            const req: notificationManager.NotificationRequest = {
                id: NOTIFY_ID,
                content: {
                    contentType: notification.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
                    normal: {
                        title: '车端蓝牙采样完成',
                        text: verdict + ' · ' + summary
                    }
                },
                wantAgent: agent
            };
            await notificationManager.publish(req);
        }
        catch (e) {
            // 通知失败无所谓：结果已在 Preferences 与 app.log 里
            Logger.add('[PHY探针] 通知发布失败：' + (e as Error).message);
        }
    }
    private static phyName(v: number): string {
        if (v === ble.BlePhy.BLE_PHY_1M)
            return '1M';
        if (v === ble.BlePhy.BLE_PHY_2M)
            return '2M';
        if (v === ble.BlePhy.BLE_PHY_CODED)
            return 'CODED';
        return '?' + v;
    }
    private static sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve: () => void) => {
            setTimeout(() => { resolve(); }, ms);
        });
    }
}
