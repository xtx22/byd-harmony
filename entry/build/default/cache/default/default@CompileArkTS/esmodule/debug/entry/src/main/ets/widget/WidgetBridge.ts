import type common from "@ohos:app.ability.common";
import fs from "@ohos:file.fs";
import util from "@ohos:util";
import formProvider from "@ohos:app.form.formProvider";
import formBindingData from "@ohos:app.form.formBindingData";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { YES, NO } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { CarStateBle } from "@normalized:N&&&entry/src/main/ets/proximity/CarStateBle&";
import { LockState } from "@normalized:N&&&entry/src/main/ets/proximity/LockState&";
const STATUS_FILE = 'widget_status.json';
const FORMS_FILE = 'widget_forms.json';
/** 单例 context（App 侧由 BleDaemon.init 注入；卡片侧用自己的 context 直接调底层函数）。 */
let appCtx: common.Context | null = null;
export function initWidgetBridge(ctx: common.Context): void {
    appCtx = ctx;
}
// ── 文件 IO（同步 API，文件极小，开销可忽略）────────────────────────────
function readText(ctx: common.Context, name: string): string {
    const path: string = ctx.filesDir + '/' + name;
    try {
        fs.accessSync(path);
        const f = fs.openSync(path, fs.OpenMode.READ_ONLY);
        const size = fs.statSync(path).size;
        const buf = new ArrayBuffer(size);
        fs.readSync(f.fd, buf);
        fs.closeSync(f);
        const dec = new util.TextDecoder('utf-8');
        return dec.decodeToString(new Uint8Array(buf));
    }
    catch (e) {
        return '';
    }
}
function writeText(ctx: common.Context, name: string, text: string): void {
    const path: string = ctx.filesDir + '/' + name;
    try {
        const f = fs.openSync(path, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
        fs.writeSync(f.fd, text);
        fs.closeSync(f);
    }
    catch (e) {
        // 静默：写失败只影响卡片新鲜度，不影响主流程
    }
}
// ── formId 列表（卡片进程写 / App 进程读）───────────────────────────────
export function addFormId(ctx: common.Context, formId: string): void {
    const ids = listFormIds(ctx);
    if (ids.indexOf(formId) < 0) {
        ids.push(formId);
        writeText(ctx, FORMS_FILE, JSON.stringify(ids));
        Logger.add('[卡片] 卡片已添加 formId=' + formId.substring(0, 8) + '…（共' + ids.length + '张）');
    }
}
export function removeFormId(ctx: common.Context, formId: string): void {
    const ids = listFormIds(ctx);
    const next: string[] = ids.filter((v: string) => v !== formId);
    writeText(ctx, FORMS_FILE, JSON.stringify(next));
    Logger.add('[卡片] 卡片已移除，剩余 ' + next.length + ' 张');
}
export function listFormIds(ctx: common.Context): string[] {
    const text = readText(ctx, FORMS_FILE);
    if (text.length === 0) {
        return [];
    }
    try {
        const arr: Array<string> = JSON.parse(text) as Array<string>;
        return arr;
    }
    catch (e) {
        return [];
    }
}
// ── 车况快照（App 进程写 / 卡片进程读）──────────────────────────────────
/** 三态 → 人话（App 侧算好，卡片 UI 零逻辑）。 */
function triText(v: number, yes: string, no: string): string {
    if (v === YES)
        return yes;
    if (v === NO)
        return no;
    return '未知';
}
/** ★ v60：综合续航（km）—— 纯电 + 燃油，任一未知则退化为已知的那一边，都未知给 '--'。 */
function totalRange(s: CarStatus): string {
    const ev: number = s.rangeKm;
    const fuel: number = s.fuelRangeKm;
    let v: number = -1;
    if (ev >= 0 && fuel >= 0) {
        v = ev + fuel;
    }
    else if (ev >= 0) {
        v = ev;
    }
    else if (fuel >= 0) {
        v = fuel;
    }
    return v >= 0 ? Math.round(v).toString() : '--';
}
/** ★ v60：卡片「更新于：MM-DD HH:mm」（原车卡片口径，秒对卡片没有意义）。 */
function stamp(ms: number): string {
    const d: Date = new Date(ms);
    const p = (n: number): string => (n < 10 ? '0' + n : n.toString());
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
/**
 * App 刷新车况后调用：写缓存 + 推送所有已添加的卡片。
 * 在 AppState.updateCarStatus 内触发（三处赋值的统一收敛点）。
 * @param model 车型名（AppState.vehModel —— CarStatus 上没有这个字段，调用方传）。
 */
export function syncWidgets(s: CarStatus, model: string, bleOk: boolean = false): void {
    const ctx = appCtx;
    if (ctx === null) {
        return; // 未 init（单测/异常时序），静默跳过
    }
    try {
        // ★ 2026-11-17（用户：「卡片里的已熄火显示为未知，同步 APP 内部的数据」）：
        //   卡片原先直传云端快照 `s.locked / s.engineOn`，而 App 内车辆状态胶囊读的是
        //   **综合结论** —— 门锁 `LockState.flag()`（0x3D 帧优先 → 蓝牙回执 → 云端），
        //   动力 `CarStateBle.engineOn()`（同上）。云端帧缺失/延迟时快照是 -1（未知），
        //   于是同一时刻 App 显示「已熄火」、卡片却显示「未知」。
        //   这里改成与 App 完全同源，卡片与 App 从此不会再各说各话。
        const lockFlag: number = LockState.flag();
        const engineFlag: number = CarStateBle.engineOn();
        const snap: Record<string, Object> = {
            'modelText': model.length > 0 ? model : '我的车辆',
            'batteryText': s.battery >= 0 ? Math.round(s.battery) + '%' : '--',
            'batteryLevel': s.battery >= 0 ? Math.round(s.battery) : -1,
            'rangeText': s.rangeKm >= 0 ? Math.round(s.rangeKm) + ' km' : '-- km',
            // ★ v60：续航拆出纯数字（卡片里 "477" 大字 + "km" 小字），rangeText 保留兼容旧快照。
            //   口径 = **综合续航**（纯电 + 燃油），与原车卡片一致：本车 110 + 367 = 477，
            //   与官方卡片逐位对得上；只有一边有值时就用那一边。
            'rangeNum': totalRange(s),
            'odoText': s.odometerKm >= 0 ? Math.round(s.odometerKm) + ' km' : '-- km',
            'fuelText': s.fuelPercent >= 0 ? Math.round(s.fuelPercent) + '%' : '--',
            // ★ v60：油量进度条要百分比数值（与 batteryLevel 同口径）
            'fuelLevel': s.fuelPercent >= 0 ? Math.round(s.fuelPercent) : -1,
            'lockText': triText(lockFlag, '已上锁', '已解锁'),
            // 三态直传：1=已上锁 / 0=已解锁 / -1=未知（卡片按 -1 显示「未知」+灰点）
            'lockOn': (lockFlag === YES) ? 1 : (lockFlag === NO ? 0 : -1),
            // ★ v62 卡片状态点行需要"已熄火"：与 App 车辆状态胶囊同源（帧 → 回执 → 云端）
            'engineOn': engineFlag,
            'winText': triText(s.windowClosed, '已关', '未关'),
            'acText': triText(s.acOn, '开启', '关闭'),
            'updateText': s.updateAt > 0
                ? new Date(s.updateAt).toLocaleTimeString('zh-CN', { hour12: false }) : '--',
            // ★ v60：原车卡片写「更新于：11-05 23:03」——月-日 + 时分（秒对卡片无意义）
            'updateStamp': s.updateAt > 0 ? stamp(s.updateAt) : '--',
            // ★ v60：四轮胎压（-1 = 未取到，卡片显示 --）
            'tireFL': s.tireFL,
            'tireFR': s.tireFR,
            'tireRL': s.tireRL,
            'tireRR': s.tireRR,
            // ★ v57e 蓝牙角标：DK 握手成功=蓝牙会话可用（1=蓝牙优先可用，0=将走云端）
            'bleOk': bleOk ? 1 : 0,
        };
        writeText(ctx, STATUS_FILE, JSON.stringify(snap));
        pushAllForms(ctx, snap);
    }
    catch (e) {
        Logger.add('[卡片] 同步失败（不影响主流程）：' + (e as Error).message);
    }
}
/** 诊断用：推送结果的日志只打前 3 轮，避免每 15 秒刷屏。 */
let pushLogBudget: number = 3;
/** 推送所有已添加的卡片（App 进程调用；卡片进程定时刷新走 onUpdateForm 不经过这里）。 */
function pushAllForms(ctx: common.Context, snap: Record<string, Object>): void {
    const ids = listFormIds(ctx);
    if (ids.length === 0) {
        if (pushLogBudget > 0) {
            pushLogBudget--;
            Logger.add('[卡片] 无已登记卡片（widget_forms.json 为空）→ 跳过推送');
        }
        return;
    }
    const binding = formBindingData.createFormBindingData(snap);
    for (const id of ids) {
        formProvider.updateForm(id, binding).then(() => {
            if (pushLogBudget > 0) {
                Logger.add('[卡片] 推送成功 formId=' + id.substring(0, 8) + '… 共' + ids.length + '张');
            }
        }).catch((e: Error) => {
            // 401/16501 等 = 卡片已被用户移除但 onRemoveForm 没来得及跑 —— 下次添加会自愈
            Logger.add('[卡片] 推送失败 formId=' + id.substring(0, 8) + '…：' + e.message);
        });
    }
    if (pushLogBudget > 0) {
        pushLogBudget--;
    }
}
/** 兜底推送（App 启动时调一次：系统定时刷新只能保证 30 分钟档，启动先推一轮最新缓存）。 */
export function pushWidgetsOnLaunch(ctx: common.Context): void {
    try {
        const text = readText(ctx, STATUS_FILE);
        if (text.length === 0) {
            return;
        }
        const snap: Record<string, Object> = JSON.parse(text) as Record<string, Object>;
        pushAllForms(ctx, snap);
    }
    catch (e) {
        // 静默
    }
}
/**
 * 卡片进程读取缓存（EntryFormAbility.onAddForm / onUpdateForm 用）。
 * 返回值直接喂 createFormBindingData。
 */
export function loadSnapshotForForm(ctx: common.Context): Record<string, Object> {
    try {
        const text = readText(ctx, STATUS_FILE);
        if (text.length > 0) {
            return JSON.parse(text) as Record<string, Object>;
        }
    }
    catch (e) {
        // 落到默认值
    }
    const def: Record<string, Object> = {
        'modelText': '我的车辆',
        'batteryText': '--',
        'batteryLevel': -1,
        'rangeText': '-- km',
        'rangeNum': '--',
        'odoText': '-- km',
        'fuelText': '--',
        'fuelLevel': -1,
        'lockText': '未知',
        'lockOn': 0,
        'engineOn': -1,
        'winText': '未知',
        'acText': '未知',
        'updateText': '--',
        'updateStamp': '--',
        'tireFL': -1,
        'tireFR': -1,
        'tireRL': -1,
        'tireRR': -1,
        'bleOk': 0,
    };
    return def;
}
