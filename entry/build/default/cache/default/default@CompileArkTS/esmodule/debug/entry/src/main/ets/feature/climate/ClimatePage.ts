if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { StepRow } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Controls&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { CommandBus } from "@normalized:N&&&entry/src/main/ets/core/command/CommandBus&";
import { BydAccount } from "@normalized:N&&&entry/src/main/ets/common/BydAccount&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import type { ControlOutcome } from '../../service/BleDaemon';
import { commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { numOr, AC_WIND_CN, windText } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 3.06.94（对齐安卓 3.26.293）：风向乐观态（本地高亮 TTL，回读到了就交还回读）。
 *   Android acWindState：until=0 → 空调没开时"先选好待开启"的挂起选择；
 *   until>0 → 运行中改向的乐观高亮，TTL（30s）内覆盖旧回读，过期/失败回退。
 */
interface OptimisticPick {
    v: number; // 1~6 风向；座椅档位用 1=关 2=低 3=高（与指令同尺）；方向盘 1=开 3=关
    until: number; // 0 = 挂起待开启；>0 = 乐观 TTL 截止（epoch ms）
}
export class ClimatePage extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.temp = 21;
        this.minutes = 20;
        this.bookingMin = 15;
        this.busy = false;
        this.showWind = false;
        this.windPick = null;
        this.windBusy = false;
        this.seatHeatPick = null;
        this.seatVentPick = null;
        this.swHeatPick = null;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.temp = 21;
        this.minutes = 20;
        this.bookingMin = 15;
        this.busy = false;
        this.showWind = false;
        this.windPick = null;
        this.windBusy = false;
        this.seatHeatPick = null;
        this.seatVentPick = null;
        this.swHeatPick = null;
    }
    @Local
    temp: number;
    @Local
    minutes: number;
    @Local
    bookingMin: number;
    @Local
    busy: boolean;
    // ★ 3.06.94（对齐安卓 3.26.293）：风向弹层 + 乐观态；三项极小板钮各自乐观态。
    @Local
    showWind: boolean;
    @Local
    windPick: OptimisticPick | null;
    @Local
    windBusy: boolean;
    @Local
    seatHeatPick: OptimisticPick | null;
    @Local
    seatVentPick: OptimisticPick | null;
    @Local
    swHeatPick: OptimisticPick | null;
    private static readonly WIND_TTL: number = 30000;
    /** 当前风向显示值：挂起/乐观 TTL 内用本地选择，否则交还云端回读（可能 -1 未上报）。 */
    private windCurrent(): number {
        const p: OptimisticPick | null = this.windPick;
        if (p !== null) {
            if (p.until === 0 || Date.now() < p.until) {
                return p.v;
            }
            this.windPick = null;
        }
        return store.status.acWindMode;
    }
    /** 板钮显示档：TTL 内乐观覆盖回读；回读缺省显示「未上报」。 */
    private miniCurrent(pick: OptimisticPick | null, readback: number): number {
        if (pick !== null && Date.now() < pick.until) {
            return pick.v;
        }
        return readback;
    }
    aboutToAppear(): void {
        // 车况里有设定温度就沿用，避免每次进来都要重调
        // ★ 2026-11-10：车况没有回读（熄火态云端不带 main_setting_temp_new，acSetTemp=-1）时
        //   回落到面板上次选的温度，否则每次进来都是从 21 开始 → 和首页空调卡片对不上。
        const t: number = store.status.acSetTemp;
        if (t >= 16 && t <= 32) {
            this.temp = Math.round(t);
            return;
        }
        const saved: number = Preferences.acSetTemp();
        if (saved >= 16 && saved <= 32) {
            this.temp = saved;
        }
    }
    private done(a: CarAction, o: ControlOutcome): void {
        this.busy = false;
        const head: string = commandLabel(a) + '：';
        let msg: string = head;
        if (o.ok) {
            msg += (o.confirmed === false || o.uncertain === true) ? '已下发，未确认' : '车机已执行';
        }
        else {
            msg += o.detail.length > 0 ? o.detail : '失败';
        }
        promptAction.showToast({ message: msg, duration: 2800 });
    }
    /** 立即开空调：remoteMode=4。★ 3.06.94（对齐安卓 3.26.293）：风向并进同一个 OPENAIR 完整参数包（1~6 才带）。 */
    private acNow(): void {
        if (this.busy) {
            return;
        }
        const wv: number = this.windCurrent();
        const wind: number = (wv >= 1 && wv <= 6) ? wv : 0;
        BydAccount.setPendingControlParams(BydAccount.buildAcParamsJson(this.temp, this.minutes, 4, 2, 0, wind));
        // 挂起选择（until=0）随本次开机一起生效 → 转成 TTL 乐观态，等回读接管。
        if (this.windPick !== null && this.windPick.until === 0 && wind > 0) {
            this.windPick = { v: wind, until: Date.now() + ClimatePage.WIND_TTL };
        }
        this.busy = true;
        CommandBus.dispatch('acOn', (o: ControlOutcome): void => {
            this.done('acOn', o);
            if (!o.ok && this.windPick !== null) {
                this.windPick = null; // 失败回退乐观高亮（安卓 9475 同口径）
            }
        });
    }
    /**
     * ★ 3.06.94（对齐安卓 3.26.293）：点风向按钮。
     *   空调没跑 → 只记本地挂起选择（不单独发指令，开机时随整包下发）；
     *   空调在跑 → 走云端 OPENAIR 完整参数包（温度/时长/循环 + windMode）即改。
     */
    private pickWind(v: number): void {
        this.showWind = false;
        const cur: number = this.windCurrent();
        if (cur === v) {
            return;
        }
        if (store.acOnView !== 1) {
            this.windPick = { v: v, until: 0 };
            Logger.add('[空调] 先选风向 ' + AC_WIND_CN[v] + '（随立即开启整包下发）');
            promptAction.showToast({ message: '已选风向：' + AC_WIND_CN[v] + '，点「立即开空调」一起下发', duration: 2500 });
            return;
        }
        if (this.windBusy) {
            return;
        }
        const prev: OptimisticPick | null = this.windPick;
        const t: number = store.status.acSetTemp >= 16 ? Math.round(store.status.acSetTemp) : this.temp;
        BydAccount.setPendingControlParams(BydAccount.buildAcParamsJson(t, this.minutes, 4, 2, 0, v));
        this.windPick = { v: v, until: Date.now() + ClimatePage.WIND_TTL };
        this.windBusy = true;
        CommandBus.dispatch('acOn', (o: ControlOutcome): void => {
            this.windBusy = false;
            if (!o.ok) {
                this.windPick = prev; // 失败回退（安卓：回退乐观高亮，显示车况真实回读）
                promptAction.showToast({ message: '切换风向失败：' + (o.detail.length > 0 ? o.detail : '云无响应'), duration: 2500 });
            }
        });
    }
    /**
     * ★ 3.06.94（对齐安卓 3.26.293）：极小板钮下发 —— VENTILATIONHEATING 整包。
     *   kind：0=主驾加热 1=主驾通风 2=方向盘；档位用**指令尺**（1=高/开 2=低 3=关）。
     *   回读尺方向相反（1=关 2=低 3=高），换算在调用处完成。
     */
    private pickMini(kind: number, cmdLvl: number): void {
        let pick: OptimisticPick | null = kind === 0 ? this.seatHeatPick : (kind === 1 ? this.seatVentPick : this.swHeatPick);
        if (pick !== null && Date.now() < pick.until) {
            return; // pending 中不重复发（安卓 acMiniPending 同口径）
        }
        const prev: OptimisticPick | null = pick;
        const next: OptimisticPick = { v: cmdLvl, until: Date.now() + ClimatePage.WIND_TTL };
        if (kind === 0)
            this.seatHeatPick = next;
        else if (kind === 1)
            this.seatVentPick = next;
        else
            this.swHeatPick = next;
        const mainHeat: number = kind === 0 ? cmdLvl : 0;
        const mainVent: number = kind === 1 ? cmdLvl : 0;
        const sw: number = kind === 2 ? cmdLvl : 0;
        BydAccount.setPendingControlParams(BydAccount.buildSeatParamsJson(mainHeat, mainVent, '1', sw));
        const a: CarAction = 'seatClimate';
        CommandBus.dispatch(a, (o: ControlOutcome): void => {
            if (!o.ok) {
                if (kind === 0)
                    this.seatHeatPick = prev;
                else if (kind === 1)
                    this.seatVentPick = prev;
                else
                    this.swHeatPick = prev;
                promptAction.showToast({ message: '座椅/方向盘控制失败：' + (o.detail.length > 0 ? o.detail : '云无响应'), duration: 2500 });
            }
        });
    }
    /** 回读档（1关2低3高）→ 指令档（1高2低3关）；相同 2=低。 */
    private seatRbToCmd(rb: number): number {
        if (rb === 1)
            return 3;
        if (rb === 2)
            return 2;
        if (rb === 3)
            return 1;
        return 0;
    }
    /** 预约空调：remoteMode=1 + bookingTime（秒级时间戳）。 */
    private acBooking(): void {
        if (this.busy) {
            return;
        }
        const ts: number = Math.floor((Date.now() + this.bookingMin * 60000) / 1000);
        BydAccount.setPendingControlParams(BydAccount.buildAcParamsJson(this.temp, this.minutes, 1, 2, ts));
        this.busy = true;
        CommandBus.dispatch('bookingAir', (o: ControlOutcome): void => {
            this.done('bookingAir', o);
        });
    }
    private acOff(): void {
        if (this.busy) {
            return;
        }
        this.busy = true;
        CommandBus.dispatch('acOff', (o: ControlOutcome): void => {
            this.done('acOff', o);
        });
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.width('100%');
            Scroll.height('100%');
            Scroll.backgroundColor(Color.Transparent);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.l });
            Column.width('100%');
            Column.padding({ left: SP.page, right: SP.page, top: SP.m, bottom: SP.xxl });
            Column.bindSheet(this.showWind, { builder: () => {
                    this.windSheet.call(this);
                } }, {
                height: SheetSize.MEDIUM,
                showClose: true,
                onDisappear: (): void => {
                    this.showWind = false;
                }
            });
        }, Column);
        this.stateCard.bind(this)();
        this.miniCard.bind(this)();
        this.paramCard.bind(this)();
        this.actionCard.bind(this)();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('空调参数按键值字母序编码（bookingTime < copilotSettingTemp < cycleMode < mainSettingTemp < remoteMode < timeSpan < windMode），顺序错官方云会判报文非法。');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
        }, Text);
        Text.pop();
        Column.pop();
        Scroll.pop();
    }
    stateCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.m });
            Row.width('100%');
            Row.padding(SP.l);
            Row.backgroundColor(theme.p.cardGlass);
            Row.borderRadius(RAD.card);
            Row.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.alignItems(HorizontalAlign.Start);
            Column.layoutWeight(1);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('车内温度');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(numOr(store.status.inCarTemp, '') === '--' ? '--' : numOr(store.status.inCarTemp, '℃'));
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.text);
        }, Text);
        Text.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.alignItems(HorizontalAlign.Start);
            Column.layoutWeight(1);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('设定温度');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.status.acSetTemp >= 0 ? Math.round(store.status.acSetTemp) + '℃' : '--');
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.text);
        }, Text);
        Text.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.create(store.acOnView === 1 ? '空调开' : (store.acOnView === 0 ? '空调关' : '状态未知'));
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.fontSize(FS.cap);
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.fontColor(store.acOnView === 1 ? theme.p.accent : theme.p.textSub);
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.padding({ left: SP.s, right: SP.s, top: SP.xxs, bottom: SP.xxs });
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.borderRadius(RAD.pill);
            // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
            //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
            Text.border({ width: 1, color: store.acOnView === 1 ? theme.p.accent : theme.p.divider });
        }, Text);
        // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
        //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
        Text.pop();
        Row.pop();
    }
    /**
     * ★ 3.06.94（对齐安卓 3.26.293）：状态窗下方的「风向 + 极小板钮」卡。
     *   风向数值位可点（弹 6 档选择）；座椅加热/通风三档、方向盘开关二档，
     *   能力判定照安卓：seat_type>0 才有座椅功能 / =0 无此功能 / 缺失未上报；
     *   sw_heat 0=无此功能、1=关、-1/2=开、-2/3=未上报。
     *   注意 airDefrost 实测不是前除霜状态（windMode=3 时仍恒 1），故不做前除霜格。
     */
    miniCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('风向');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(windText(this.windCurrent()));
            Text.fontSize(FS.sub);
            Text.fontColor(this.windBusy ? theme.p.textDim : theme.p.accent);
            Text.onClick((): void => {
                if (!this.windBusy) {
                    this.showWind = true;
                }
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.windBusy) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('下发中…');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        this.miniRow.bind(this)('座椅加热', 0, store.status.seatType, store.status.seatHeat, this.seatHeatPick, ['关', '低', '高'], [3, 2, 1]);
        this.miniRow.bind(this)('座椅通风', 1, store.status.seatType, store.status.seatVent, this.seatVentPick, ['关', '低', '高'], [3, 2, 1]);
        this.miniRow.bind(this)('方向盘加热', 2, 1, store.status.swHeat, this.swHeatPick, ['开', '关'], [1, 3]);
        Column.pop();
    }
    /**
     * 一行极小板钮。rb = 回读尺原值（座椅 1关2低3高 / 方向盘 -2哨兵0无1关-1,2开3未报）；
     * cmdLvls 与 labels 对齐，按**指令尺**下发。seatType 传 0 表示无能力、1 表示看 rb。
     */
    miniRow(label: string, kind: number, seatType: number, rb: number, pick: OptimisticPick | null, labels: string[], cmdLvls: number[], parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
            Text.width(72);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (kind !== 2 && seatType === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('无此功能');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    Text.pop();
                });
            }
            else if (kind === 2 && rb === 0) {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('无此功能');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    Text.pop();
                });
            }
            else if (((rb < 0 && !(kind === 2 && rb === -1)) || (kind === 2 && rb === 3)) &&
                (pick === null || Date.now() >= pick.until)) {
                this.ifElseBranchUpdateFunction(2, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 未上报（座椅 rb=-1；方向盘哨兵 -2，但 -1 是真实"开"不算缺）
                        Text.create('未上报');
                        // 未上报（座椅 rb=-1；方向盘哨兵 -2，但 -1 是真实"开"不算缺）
                        Text.fontSize(FS.cap);
                        // 未上报（座椅 rb=-1；方向盘哨兵 -2，但 -1 是真实"开"不算缺）
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    // 未上报（座椅 rb=-1；方向盘哨兵 -2，但 -1 是真实"开"不算缺）
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(3, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        ForEach.create();
                        const forEachItemGenFunction = (_item, i: number) => {
                            const lb = _item;
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Text.create(lb);
                                Text.fontSize(FS.cap);
                                Text.fontColor(this.miniOn(kind, cmdLvls[i], pick, rb) ? theme.p.onAccent : theme.p.textSub);
                                Text.padding({ left: SP.m, right: SP.m, top: SP.xs, bottom: SP.xs });
                                Text.borderRadius(RAD.pill);
                                Text.backgroundColor(this.miniOn(kind, cmdLvls[i], pick, rb) ? theme.p.accent : Color.Transparent);
                                Text.border({ width: 1, color: this.miniOn(kind, cmdLvls[i], pick, rb) ? theme.p.accent : theme.p.divider });
                                Text.onClick((): void => {
                                    this.pickMini(kind, cmdLvls[i]);
                                });
                            }, Text);
                            Text.pop();
                        };
                        this.forEachUpdateFunction(elmtId, labels, forEachItemGenFunction, (lb: string): string => lb, true, false);
                    }, ForEach);
                    ForEach.pop();
                });
            }
        }, If);
        If.pop();
        Row.pop();
    }
    /** 高亮判定：TTL 内看乐观档；否则把回读换算到指令尺再比。 */
    private miniOn(kind: number, cmdLvl: number, pick: OptimisticPick | null, rb: number): boolean {
        let cur: number;
        if (pick !== null && Date.now() < pick.until) {
            cur = pick.v;
        }
        else if (kind === 2) {
            cur = (rb === 1) ? 3 : (rb === -1 || rb === 2) ? 1 : 0;
        }
        else {
            cur = this.seatRbToCmd(rb);
        }
        return cur === cmdLvl;
    }
    /** 风向选择底部面板：6 档按钮（安卓 AC_WIND_OPTS 原表，0 关闭不提供手选）。 */
    windSheet(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.padding(SP.l);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('出风方向');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
            Text.width('100%');
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.acOnView === 1
                ? '点一下立即切换出风方向（当前：' + windText(this.windCurrent()) + '）'
                : '先选好风向，点「立即开空调」时随空调一起下发（当前：' + windText(this.windCurrent()) + '）');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = _item => {
                const v = _item;
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Row.create();
                    Row.width('100%');
                    Row.padding({ top: SP.m, bottom: SP.m, left: SP.s, right: SP.s });
                    Row.borderRadius(RAD.m);
                    Row.backgroundColor(this.windCurrent() === v ? theme.p.bgElev : Color.Transparent);
                    Row.onClick((): void => {
                        this.pickWind(v);
                    });
                }, Row);
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Text.create(AC_WIND_CN[v]);
                    Text.fontSize(FS.body);
                    Text.fontColor(this.windCurrent() === v ? theme.p.accent : theme.p.text);
                    Text.fontWeight(this.windCurrent() === v ? FontWeight.Medium : FontWeight.Normal);
                }, Text);
                Text.pop();
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Blank.create();
                }, Blank);
                Blank.pop();
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    If.create();
                    if (this.windCurrent() === v) {
                        this.ifElseBranchUpdateFunction(0, () => {
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Text.create('●');
                                Text.fontSize(FS.cap);
                                Text.fontColor(theme.p.accent);
                            }, Text);
                            Text.pop();
                        });
                    }
                    else {
                        this.ifElseBranchUpdateFunction(1, () => {
                        });
                    }
                }, If);
                If.pop();
                Row.pop();
            };
            this.forEachUpdateFunction(elmtId, [1, 2, 3, 4, 5, 6], forEachItemGenFunction, (v: number): string => String(v), false, false);
        }, ForEach);
        ForEach.pop();
        Column.pop();
    }
    paramCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('参数');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
            Text.width('100%');
        }, Text);
        Text.pop();
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new StepRow(this, {
                        label: '目标温度', value: this.temp, step: 1, min: 16, max: 32, unit: '℃',
                        onSet: (v: number): void => {
                            this.temp = v;
                            // ★ 2026-11-10：与首页空调卡片共用同一个键，两处温度不再各说各话。
                            Preferences.setAcSetTemp(v);
                        },
                    }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/climate/ClimatePage.ets", line: 434, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            label: '目标温度',
                            value: this.temp,
                            step: 1,
                            min: 16,
                            max: 32,
                            unit: '℃',
                            onSet: (v: number): void => {
                                this.temp = v;
                                // ★ 2026-11-10：与首页空调卡片共用同一个键，两处温度不再各说各话。
                                Preferences.setAcSetTemp(v);
                            }
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        label: '目标温度', value: this.temp, step: 1, min: 16, max: 32, unit: '℃'
                    });
                }
            }, { name: "StepRow" });
        }
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new StepRow(this, {
                        label: '运行时长', value: this.minutes, step: 5, min: 5, max: 60, unit: '分钟',
                        onSet: (v: number): void => {
                            this.minutes = v;
                        },
                    }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/climate/ClimatePage.ets", line: 443, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            label: '运行时长',
                            value: this.minutes,
                            step: 5,
                            min: 5,
                            max: 60,
                            unit: '分钟',
                            onSet: (v: number): void => {
                                this.minutes = v;
                            }
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        label: '运行时长', value: this.minutes, step: 5, min: 5, max: 60, unit: '分钟'
                    });
                }
            }, { name: "StepRow" });
        }
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new StepRow(this, {
                        label: '预约开始', value: this.bookingMin, step: 5, min: 5, max: 120, unit: '分钟后',
                        onSet: (v: number): void => {
                            this.bookingMin = v;
                        },
                    }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/climate/ClimatePage.ets", line: 450, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            label: '预约开始',
                            value: this.bookingMin,
                            step: 5,
                            min: 5,
                            max: 120,
                            unit: '分钟后',
                            onSet: (v: number): void => {
                                this.bookingMin = v;
                            }
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        label: '预约开始', value: this.bookingMin, step: 5, min: 5, max: 120, unit: '分钟后'
                    });
                }
            }, { name: "StepRow" });
        }
        Column.pop();
    }
    actionCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.busy ? '下发中…' : '立即开空调 ' + Math.round(this.temp) + '℃ · ' + this.minutes + ' 分钟');
            Text.fontSize(FS.body);
            Text.fontColor(this.busy ? theme.p.textDim : theme.p.bg);
            Text.fontWeight(FontWeight.Medium);
            Text.width('100%');
            Text.textAlign(TextAlign.Center);
            Text.padding({ top: SP.m, bottom: SP.m });
            Text.borderRadius(RAD.m);
            Text.backgroundColor(this.busy ? theme.p.bgElev : theme.p.accent);
            Text.onClick((): void => {
                this.acNow();
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('预约 ' + this.bookingMin + ' 分钟后');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: theme.p.textSub });
            Text.onClick((): void => {
                this.acBooking();
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('关空调');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.danger);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: theme.p.danger });
            Text.onClick((): void => {
                this.acOff();
            });
        }, Text);
        Text.pop();
        Row.pop();
        Column.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
