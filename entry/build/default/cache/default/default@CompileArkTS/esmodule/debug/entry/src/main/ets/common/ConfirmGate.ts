import { commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
/**
 * ★ 3.06.94（对齐安卓 3.26.231 ★★★）：控车确认弹窗统一闸口。
 *
 * 安卓 3.26.231（审核）把默认值从「全关」改成「只拦危险动作」：
 *   三档模式 cfm_mode：
 *     'sensitive'（默认）= 解锁 / 后备箱开·关 / 启动 / 熄火 / 升窗 / 透气 需确认；
 *     'all'   = 所有控车按钮先弹确认；
 *     'off'   = 全部直接执行（连危险动作也不确认 —— 文案必须如实警告）。
 * 每个动作一句话说清"按下去会发生什么"（CFM_ACTS 照安卓原表改写为本工程 action 名），
 * 危险动作（d=true）确认按钮用 danger 色。
 */
export type CfmMode = 'sensitive' | 'all' | 'off';
interface CfmEntry {
    t: string; // 标题
    s: string; // 一句话说明
    d: boolean; // 危险（红色确认）
}
/** 需要"敏感档默认拦截"的动作集合（安卓 CFM_SENSITIVE 原表，action 名换成本工程口径）。 */
const SENSITIVE: string[] = ['unlock', 'trunk', 'trunkClose', 'start', 'stall', 'window', 'airVent'];
const CFM_ACTS: Map<string, CfmEntry> = new Map<string, CfmEntry>([
    ['unlock', { t: '解锁四个车门', s: '车门将解锁，任何人拉门都能打开。', d: false } as CfmEntry],
    ['lock', { t: '锁车', s: '将锁闭四个车门。', d: false } as CfmEntry],
    ['trunk', { t: '开启后备箱', s: '后备箱会弹开，请确认后方无人、无障碍物。', d: true } as CfmEntry],
    ['trunkClose', { t: '关闭后备箱', s: '后备箱将自动关闭，请勿把手留在箱盖附近。', d: true } as CfmEntry],
    ['window', { t: '升起所有车窗', s: '车窗会全部关闭，注意车内人员与宠物。', d: true } as CfmEntry],
    ['start', { t: '启动发动机', s: '车辆将启动。请确认挡位在 P 挡、车内无人。', d: true } as CfmEntry],
    ['stall', { t: '熄火', s: '整车下电，空调与影音会一起停止。', d: true } as CfmEntry],
    ['find', { t: '闪灯鸣笛', s: '车辆会闪灯并鸣笛，在地库找车用。', d: false } as CfmEntry],
    ['flash', { t: '闪灯', s: '车辆大灯会闪烁数次。', d: false } as CfmEntry],
    ['acOn', { t: '开启空调', s: '空调按当前设定运行，会消耗电量。', d: false } as CfmEntry],
    ['acOff', { t: '关闭空调', s: '空调将停止运行。', d: false } as CfmEntry],
    ['airVent', { t: '车窗透气', s: '车窗会降下一小段缝隙通风。', d: false } as CfmEntry],
]);
function cfmMode(): CfmMode {
    const v: string = Preferences.get('cfm_mode', 'sensitive');
    return (v === 'all' || v === 'off') ? v : 'sensitive';
}
export function cfmModeSet(mode: CfmMode): void {
    Preferences.putSync('cfm_mode', mode);
    Logger.add('[确认] 控车确认模式 → ' +
        (mode === 'sensitive' ? '只拦危险动作' : mode === 'all' ? '全部确认' : '全部关闭'));
}
function needConfirm(a: CarAction): boolean {
    const m: CfmMode = cfmMode();
    if (m === 'all') {
        return true;
    }
    if (m === 'off') {
        return false;
    }
    return SENSITIVE.indexOf(a) >= 0;
}
/**
 * 要执行 action 前调用：该拦就弹确认（确认后走 onOk），不该拦直接 onOk。
 * 桌面卡片/通知栏按钮不走这里（与安卓一致：卡片即点即发）。
 */
export function cfmAsk(a: CarAction, onOk: () => void): void {
    if (!needConfirm(a)) {
        onOk();
        return;
    }
    const entry: CfmEntry | undefined = CFM_ACTS.get(a);
    const label: string = commandLabel(a);
    const title: string = entry !== undefined ? entry.t : '执行：' + label;
    const sub: string = entry !== undefined ? entry.s : '确认要执行这个操作吗？';
    const danger: boolean = entry !== undefined && entry.d;
    AlertDialog.show({
        title: title,
        message: sub,
        primaryButton: {
            value: '取消',
            action: (): void => {
            },
        },
        secondaryButton: {
            value: danger ? '确认执行' : '确认',
            fontColor: danger ? theme.p.danger : theme.p.accent,
            action: (): void => {
                onOk();
            },
        },
    });
}
