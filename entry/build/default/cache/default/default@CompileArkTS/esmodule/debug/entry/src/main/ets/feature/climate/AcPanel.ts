if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { RAD } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { CommandBus } from "@normalized:N&&&entry/src/main/ets/core/command/CommandBus&";
import { BydAccount } from "@normalized:N&&&entry/src/main/ets/common/BydAccount&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import type { ControlOutcome } from '../../service/BleDaemon';
import { Router, Routes } from "@normalized:N&&&entry/src/main/ets/app/Router&";
/** 温度范围：与云端 mainSettingTemp 刻度一致（刻度 = 温度 − 16，故实际 17~32℃）。 */
const AC_MIN: number = 17;
const AC_MAX: number = 32;
const AC_DEFAULT: number = 22;
/** 面板只管开关与温度，时长按官方云默认 20 分钟。 */
const AC_MINUTES: number = 20;
export class AcPanel extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.temp = 0;
        this.busy = false;
        this.applyTimer = -1;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.temp = 0;
        this.busy = false;
    }
    /**
     * 用户设定的温度；0 = 未设过（跟随车机上报的设定温度）。
     *
     * ★ 2026-11-09 夜（用户：「空调卡片中的温度无法调节」）：**下发成功后不再重置为 0**。
     *   旧逻辑成功后 `this.temp = 0` 想让面板跟随车机上报，但实测（app_ac.log 23:46）：
     *   空调熄火态下云端 hvac 不带 main_setting_temp_new ⇒ acSetTemp 恒 -1，
     *   shownTemp() 回落到默认 22℃ —— 用户每按一次 +，数字 23→弹回 22，
     *   四次下发出 22/23/23/23，温度永远调不上去。现在保留用户最后设定值作为
     *   下一次加减的基准。
     * ★ 2026-11-10（用户：「温度设置退出 APP 后再打开又回到 22 度」）：**落盘**。
     *   上一条只解决了"同一次运行内不弹回"，但 @Local 是组件内存 —— 进程一退就没了，
     *   下次进来仍是 0 ⇒ 又回落到 22。现在 aboutToAppear 从 Preferences 取回，
     *   bump() 每次改都写入（见 Preferences.AC_SET_TEMP 注释）。
     */
    @Local
    temp: number;
    /** 本面板是否有指令在途（与全局 busyAction 配合，双保险防连点）。 */
    @Local
    busy: boolean;
    /** ★ fix91：温度自动应用的防抖计时器（-1 = 无待发）。 */
    private applyTimer: number;
    aboutToAppear(): void {
        // ★ 2026-11-10：挂载时恢复温度。优先级 = 车机真值 > 上次选择 > 默认 22。
        //   车机有回读（acSetTemp 合法）就认它，并顺手写回盘里 —— 这样车端变过
        //   （别人开过车、官方 App 调过）也同步过来；没有回读才用上次的用户选择。
        const carT: number = store.status.acSetTemp;
        if (carT >= AC_MIN && carT <= AC_MAX) {
            this.temp = Math.round(carT);
            Preferences.setAcSetTemp(this.temp);
            Logger.add('[空调] 面板温度 ' + this.temp + '℃（来源：车机回读 acSetTemp）');
            return;
        }
        const saved: number = Preferences.acSetTemp();
        if (saved >= AC_MIN && saved <= AC_MAX) {
            this.temp = saved;
            Logger.add('[空调] 面板温度 ' + this.temp + '℃（来源：上次选择；车机未回读设定温度）');
            return;
        }
        Logger.add('[空调] 面板温度 ' + AC_DEFAULT + '℃（来源：默认；车机未回读且从未设过）');
    }
    aboutToDisappear(): void {
        this.clearApply();
    }
    /** 实际生效的温度：改过用改的值，否则跟车机上报，取不到用 22℃。 */
    private shownTemp(): number {
        if (this.temp >= AC_MIN) {
            return this.temp;
        }
        const t: number = store.status.acSetTemp;
        if (t >= AC_MIN && t <= AC_MAX) {
            return Math.round(t);
        }
        return AC_DEFAULT;
    }
    /** 当前温度是否已经等于车机设定（是 → 开空调无需下温度，可走蓝牙快速通道）。 */
    private synced(): boolean {
        const t: number = store.status.acSetTemp;
        if (t < AC_MIN || t > AC_MAX) {
            return false;
        }
        return Math.round(t) === this.shownTemp();
    }
    /**
     * ★ 2026-11-15（用户：「车辆页空调状态也与蓝牙读取的状态对齐」）：
     * 以前这里读 `store.status.acOn`（纯云端 ac_switch），与车况胶囊那枚「空调开/关」读帧
     * 不是同一个源 —— 蓝牙连着时车机在推 0x3D（b15 bit4-5 = airConditionerStatus），
     * 云端那条却可能十几秒没刷新，于是同屏两块空调打脸。
     * 现在读 `store.acOnView`：它是 acOnState()（帧优先 → 云端 → 熄火兜底）的 @Trace 镜像，
     * 每轮 pushState 比一次，变了才广播 —— 既有帧优先的真值，又能让本组件重绘。
     */
    private acOnNow(): boolean {
        return store.acOnView === 1;
    }
    /** 车内温度（CarStatus 哨兵 -1 = 未上报，显示 --）。 */
    private inCarText(): string {
        const t: number = store.status.inCarTemp;
        if (!isFinite(t) || t < 0 || t > 80) {
            return '--';
        }
        return Math.round(t) + '℃';
    }
    /** 车外温度（同上口径，哨兵 -1）。 */
    private outCarText(): string {
        const t: number = store.status.outCarTemp;
        if (!isFinite(t) || t < 0 || t > 80) {
            return '--';
        }
        return Math.round(t) + '℃';
    }
    private clearApply(): void {
        if (this.applyTimer >= 0) {
            clearTimeout(this.applyTimer);
            this.applyTimer = -1;
        }
    }
    private bump(delta: number): void {
        if (this.busy) {
            return;
        }
        let v: number = this.shownTemp() + delta;
        if (v < AC_MIN) {
            v = AC_MIN;
        }
        if (v > AC_MAX) {
            v = AC_MAX;
        }
        this.temp = v;
        // ★ 2026-11-10：每次改都落盘（不等下发成功）—— 用户调完温度直接退 App
        //   是常见操作，若只在成功后写，关着空调调的温就丢了。
        Preferences.setAcSetTemp(v);
        // ★ fix91：运行中改温度 → 停手 900ms 自动下发（连点只发最后一次），
        //   省掉「应用 N℃」按钮；空调关闭时不自动开，等用户按「开启」随命令带上。
        this.clearApply();
        if (this.acOnNow() && !this.synced()) {
            this.applyTimer = setTimeout((): void => {
                this.applyTimer = -1;
                this.onPrimary(true);
            }, 900);
        }
    }
    private report(head: string, o: ControlOutcome): void {
        let msg: string = head + '：';
        if (o.ok) {
            msg += (o.confirmed === false || o.uncertain === true) ? '已下发，未确认' : '车机已执行';
        }
        else {
            msg += o.detail.length > 0 ? o.detail : '失败';
        }
        promptAction.showToast({ message: msg, duration: 2600 });
    }
    /**
     * 开空调 / 下发温度。
     * @param auto true = 温度自动应用（成功不弹 toast，避免每次调温都刷屏）
     */
    private onPrimary(auto: boolean = false): void {
        if (this.busy || store.busyAction.length > 0) {
            return;
        }
        const t: number = this.shownTemp();
        const withTemp: boolean = !this.synced();
        // 已开且温度已同步 → 没有可下发的动作（开关按钮此时显示「关闭」，不会走到这）
        if (!withTemp && this.acOnNow()) {
            return;
        }
        if (withTemp) {
            // 温度有改动 → 必须带参数。ControlChannel 见「带温度参数」会走云端
            // （蓝牙 0x03 帧没有温度位，走了也白走）。
            BydAccount.setPendingControlParams(BydAccount.buildAcParamsJson(t, AC_MINUTES, 4, 2, 0));
        }
        else {
            // 温度已同步 → 清空参数走快速通道（蓝牙 0x03 秒开，云端兜底）。
            // ⚠ 必须显式清空：上一轮空调参数若没被云端 sign() 消费，会残留污染这一条。
            BydAccount.setPendingControlParams('');
        }
        this.busy = true;
        CommandBus.dispatch('acOn', (o: ControlOutcome): void => {
            this.busy = false;
            // ★ 2026-11-09 夜：成功后**保留 this.temp**（原 `this.temp = 0` 会让面板
            //   弹回默认 22℃ 且下一次 + 还从 22 起算，见字段注释的日志实证）。
            // 自动应用只在失败时提示（成功静默，调温不该每格弹一次）
            if (!auto || !o.ok) {
                this.report(withTemp ? '开空调 ' + t + '℃' : '开空调', o);
            }
        });
    }
    /** 关空调（0x08 蓝牙优先，云端兜底）。 */
    private onOff(): void {
        if (this.busy || store.busyAction.length > 0) {
            return;
        }
        this.clearApply();
        this.busy = true;
        CommandBus.dispatch('acOff', (o: ControlOutcome): void => {
            this.busy = false;
            // ★ 2026-11-09 夜：关空调同样保留温度（原重置 0 会让下次开空调丢回 22℃ 默认）。
            this.report('关空调', o);
        });
    }
    /**
     * ★ fix91 单行卡片：❄ 空调 › ｜ 车内/车外温度 ｜ − 22℃ + ｜ [开启/关闭]
     * 卡片高度约 56vp（padding 12×2 + 控件 30），比旧版 4 行省约 170vp。
     */
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 8 });
            Row.width('100%');
            Row.padding({ left: 14, right: 12, top: 12, bottom: 12 });
            Row.backgroundColor(theme.p.cardGlassSoft);
            Row.borderRadius(RAD.m);
            Row.border({ width: 1, color: theme.p.cardGlassStroke });
            Row.shadow({ radius: 18, color: '#40000000', offsetY: 8 });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.create('❄️');
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.fontSize(20);
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.fontColor(this.acOnNow() ? theme.p.accent : '#42A5F5');
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.width(22);
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.height(22);
            // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
            //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
            //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
            //   两种字体行为下观感一致。
            // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
            //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
            //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
            //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
            Text.textAlign(TextAlign.Center);
        }, Text);
        // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
        //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
        //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
        //   两种字体行为下观感一致。
        // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
        //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
        //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
        //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 3 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 4 });
            Row.onClick((): void => {
                Router.push(Routes.CLIMATE);
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('空调');
            Text.fontSize(12.5);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix91：「更多」文字入口收敛成小 › —— 仍可进二级页（时长/预约）
            Text.create('›');
            // ★ fix91：「更多」文字入口收敛成小 › —— 仍可进二级页（时长/预约）
            Text.fontSize(12);
            // ★ fix91：「更多」文字入口收敛成小 › —— 仍可进二级页（时长/预约）
            Text.fontColor(theme.p.textDim);
        }, Text);
        // ★ fix91：「更多」文字入口收敛成小 › —— 仍可进二级页（时长/预约）
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('车内 ' + this.inCarText() + ' · 车外 ' + this.outCarText());
            Text.fontSize(9.5);
            Text.fontColor(theme.p.textDim);
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
        }, Text);
        Text.pop();
        Column.pop();
        this.stepBtn.bind(this)('−', -1);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 1 });
            Row.width(38);
            Row.justifyContent(FlexAlign.Center);
            Row.alignItems(VerticalAlign.Bottom);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(String(this.shownTemp()));
            Text.fontSize(18);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(this.acOnNow() ? theme.p.accent : theme.p.text);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('℃');
            Text.fontSize(9.5);
            Text.fontColor(theme.p.textDim);
            Text.margin({ bottom: 2 });
        }, Text);
        Text.pop();
        Row.pop();
        this.stepBtn.bind(this)('+', 1);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.create(this.acOnNow() ? '关闭' : '开启');
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.fontSize(12);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.fontWeight(FontWeight.Medium);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.fontColor(this.acOnNow() ? theme.p.danger : theme.p.onAccent);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.width(52);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.height(30);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.textAlign(TextAlign.Center);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.borderRadius(15);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.backgroundColor(this.acOnNow() ? Color.Transparent : theme.p.accent);
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.border({ width: 1, color: this.acOnNow() ? theme.p.danger : theme.p.accent });
            // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
            Text.onClick((): void => {
                if (this.acOnNow()) {
                    this.onOff();
                }
                else {
                    this.onPrimary();
                }
            });
        }, Text);
        // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
        Text.pop();
        Row.pop();
    }
    /** 温度加减按钮（28 圆形，玻璃描边）—— fix91 由 46 缩到 28 以压高度。
     *  ★ fix109（用户：「深色模式下空调温度调节的 +- 号底色为黑色，调整为与主题同色
     *   但不加毛玻璃效果」）：底色原为 theme.p.bgElev —— 深色下 #0A111C 近黑，压在
     *   半透明空调卡上就是两个黑洞。改用 controlFlat：同色系的深蓝灰**实底**
     *   （不透明、不调 backgroundBlurStyle，"平涂"而非"毛玻璃"），与卡片同族但亮一档，
     *   边界清楚又不刺眼。浅色下是白卡上的浅灰蓝，观感同样成立。 */
    stepBtn(sym: string, delta: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(sym);
            Text.fontSize(16);
            Text.fontWeight(FontWeight.Medium);
            Text.fontColor(this.busy ? theme.p.textDim : theme.p.text);
            Text.width(28);
            Text.height(28);
            Text.textAlign(TextAlign.Center);
            Text.borderRadius(RAD.pill);
            Text.backgroundColor(theme.p.controlFlat);
            Text.border({ width: 1, color: theme.p.cardGlassStroke });
            Text.onClick((): void => {
                this.bump(delta);
            });
        }, Text);
        Text.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
