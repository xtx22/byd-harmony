if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
interface WidgetCard_Params {
    BASE_W?: number;
    BASE_H?: number;
    tireFL?: number;
    tireFR?: number;
    tireRL?: number;
    tireRR?: number;
    rangeNum?: string;
    batteryText?: string;
    fuelText?: string;
    lockOn?: number;
    engineOn?: number;
    bleOk?: number;
    updateStamp?: string;
    C_TEXT?: string;
    C_HAIR?: string;
    C_CARD?: string;
    C_BAR?: string;
    C_DOT?: string;
    C_GREEN?: string;
    C_GRAY?: string;
}
/**
 * 2×4 服务卡片 —— v64（2026-11-17 用「卡片版式预览.html」按 296×135vp 重新摆位后固化）。
 *
 * 画布基准就是真机实测尺寸 296 × 135 vp（1vp = 1vp，不再用 120 的近似基准），
 * 所以下面所有坐标与尺寸都与编辑器导出的 JSON 一一对应，改版时照抄即可。
 *
 * 版面：
 *   ┌────────────────────────────────────────────────────┐
 *   │ 512km⚡76% 💧30%              ●已解锁 ●未知 ●云端    │  16fp / 10fp
 *   │ 更新于11-17 20:38 ⭮                                 │  8fp + 刷新
 *   │    ┌── 横置车模（左旋 90°，170.5×79.1）──┐  ┌──┐┌──┐ │
 *   │ 262kPa                267kPa            │  │🔒││🔓│ │
 *   │ 270kPa                267kPa            │  └──┘└──┘ │
 *   │                                         │  ┌──┐┌──┐ │
 *   └────────────────────────────────────────────────────┘
 *
 * ⚠ 卡片约束（历次真机踩坑，勿改）：
 *   - Blank()/layoutWeight 撑开不可靠；Row.justifyContent 在卡片里不生效；
 *   - 卡片禁 onTouch/setTimeout（11706006），按压反馈只能用 stateStyles；
 *   - 控件点击用 postCardAction call → MainAbility.onCardCmd；
 *   - @Builder 不要按值传数据（数据变了不会重算），数值一律在 build 内直接读 this。
 */
let storage = new LocalStorage();
class WidgetCard extends ViewPU {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda = undefined, extraInfo) {
        super(parent, __localStorage, elmtId, extraInfo);
        if (typeof paramsLambda === "function") {
            this.paramsGenerator_ = paramsLambda;
        }
        this.BASE_W = 296;
        this.BASE_H = 135;
        this.C_TEXT = '#15191F';
        this.C_HAIR = '#E6EDF7';
        this.C_CARD = '#FFFFFF';
        this.C_BAR = '#C2C9D4';
        this.C_DOT = '#A8AFBA';
        this.C_GREEN = '#2FBF71';
        this.C_GRAY = '#9AA3AF';
        this.setInitiallyProvidedValue(params);
        this.finalizeConstruction();
    }
    setInitiallyProvidedValue(params: WidgetCard_Params) {
        if (params.BASE_W !== undefined) {
            this.BASE_W = params.BASE_W;
        }
        if (params.BASE_H !== undefined) {
            this.BASE_H = params.BASE_H;
        }
        if (params.C_TEXT !== undefined) {
            this.C_TEXT = params.C_TEXT;
        }
        if (params.C_HAIR !== undefined) {
            this.C_HAIR = params.C_HAIR;
        }
        if (params.C_CARD !== undefined) {
            this.C_CARD = params.C_CARD;
        }
        if (params.C_BAR !== undefined) {
            this.C_BAR = params.C_BAR;
        }
        if (params.C_DOT !== undefined) {
            this.C_DOT = params.C_DOT;
        }
        if (params.C_GREEN !== undefined) {
            this.C_GREEN = params.C_GREEN;
        }
        if (params.C_GRAY !== undefined) {
            this.C_GRAY = params.C_GRAY;
        }
    }
    updateStateVars(params: WidgetCard_Params) {
    }
    purgeVariableDependenciesOnElmtId(rmElmtId) {
        this.__tireFL.purgeDependencyOnElmtId(rmElmtId);
        this.__tireFR.purgeDependencyOnElmtId(rmElmtId);
        this.__tireRL.purgeDependencyOnElmtId(rmElmtId);
        this.__tireRR.purgeDependencyOnElmtId(rmElmtId);
        this.__rangeNum.purgeDependencyOnElmtId(rmElmtId);
        this.__batteryText.purgeDependencyOnElmtId(rmElmtId);
        this.__fuelText.purgeDependencyOnElmtId(rmElmtId);
        this.__lockOn.purgeDependencyOnElmtId(rmElmtId);
        this.__engineOn.purgeDependencyOnElmtId(rmElmtId);
        this.__bleOk.purgeDependencyOnElmtId(rmElmtId);
        this.__updateStamp.purgeDependencyOnElmtId(rmElmtId);
    }
    aboutToBeDeleted() {
        this.__tireFL.aboutToBeDeleted();
        this.__tireFR.aboutToBeDeleted();
        this.__tireRL.aboutToBeDeleted();
        this.__tireRR.aboutToBeDeleted();
        this.__rangeNum.aboutToBeDeleted();
        this.__batteryText.aboutToBeDeleted();
        this.__fuelText.aboutToBeDeleted();
        this.__lockOn.aboutToBeDeleted();
        this.__engineOn.aboutToBeDeleted();
        this.__bleOk.aboutToBeDeleted();
        this.__updateStamp.aboutToBeDeleted();
        SubscriberManager.Get().delete(this.id__());
        this.aboutToBeDeletedInternal();
    }
    /** 画布基准（= 真机 2×4 卡片实际尺寸，编辑器同基准） */
    private readonly BASE_W: number;
    private readonly BASE_H: number;
    // ── 四轮胎压（kPa，-1 = 未取到），WidgetBridge.syncWidgets 写入 ──
    private __tireFL: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('tireFL', -1, "tireFL");
    get tireFL() {
        return this.__tireFL.get();
    }
    set tireFL(newValue: number) {
        this.__tireFL.set(newValue);
    }
    private __tireFR: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('tireFR', -1, "tireFR");
    get tireFR() {
        return this.__tireFR.get();
    }
    set tireFR(newValue: number) {
        this.__tireFR.set(newValue);
    }
    private __tireRL: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('tireRL', -1, "tireRL");
    get tireRL() {
        return this.__tireRL.get();
    }
    set tireRL(newValue: number) {
        this.__tireRL.set(newValue);
    }
    private __tireRR: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('tireRR', -1, "tireRR");
    get tireRR() {
        return this.__tireRR.get();
    }
    set tireRR(newValue: number) {
        this.__tireRR.set(newValue);
    }
    // ── 顶部状态条 / 状态点（全部来自 WidgetBridge 快照）──
    private __rangeNum: ObservedPropertyAbstractPU<string> = this.createLocalStorageProp<string>('rangeNum', '--', "rangeNum");
    get rangeNum() {
        return this.__rangeNum.get();
    }
    set rangeNum(newValue: string) {
        this.__rangeNum.set(newValue);
    }
    private __batteryText: ObservedPropertyAbstractPU<string> = this.createLocalStorageProp<string>('batteryText', '--', "batteryText");
    get batteryText() {
        return this.__batteryText.get();
    }
    set batteryText(newValue: string) {
        this.__batteryText.set(newValue);
    }
    private __fuelText: ObservedPropertyAbstractPU<string> = this.createLocalStorageProp<string>('fuelText', '--', "fuelText");
    get fuelText() {
        return this.__fuelText.get();
    }
    set fuelText(newValue: string) {
        this.__fuelText.set(newValue);
    }
    private __lockOn: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('lockOn', 0, "lockOn");
    get lockOn() {
        return this.__lockOn.get();
    }
    set lockOn(newValue: number) {
        this.__lockOn.set(newValue);
    }
    private __engineOn: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('engineOn', -1, "engineOn");
    get engineOn() {
        return this.__engineOn.get();
    }
    set engineOn(newValue: number) {
        this.__engineOn.set(newValue);
    }
    private __bleOk: ObservedPropertyAbstractPU<number> = this.createLocalStorageProp<number>('bleOk', 0, "bleOk");
    get bleOk() {
        return this.__bleOk.get();
    }
    set bleOk(newValue: number) {
        this.__bleOk.set(newValue);
    }
    private __updateStamp: ObservedPropertyAbstractPU<string> = this.createLocalStorageProp<string>('updateStamp', '--', "updateStamp");
    get updateStamp() {
        return this.__updateStamp.get();
    }
    set updateStamp(newValue: string) {
        this.__updateStamp.set(newValue);
    }
    // ── 调色板（浅色卡，全部硬编码：卡片进程拿不到 App 的 theme）──
    private readonly C_TEXT: string;
    private readonly C_HAIR: string;
    private readonly C_CARD: string;
    private readonly C_BAR: string;
    private readonly C_DOT: string;
    private readonly C_GREEN: string;
    private readonly C_GRAY: string;
    /** 横向百分比（基准 296vp） */
    private px(v: number): string {
        return (v / this.BASE_W * 100).toFixed(2) + '%';
    }
    /** 纵向百分比（基准 135vp） */
    private py(v: number): string {
        return (v / this.BASE_H * 100).toFixed(2) + '%';
    }
    /** 控车指令：call 通道 → MainAbility.onCardCmd（见文件头约束）。 */
    private send(cmd: string): void {
        postCardAction(this, {
            'action': 'call',
            'abilityName': 'MainAbility',
            'params': { 'method': 'onCardCmd', 'message': cmd }
        });
    }
    /** 点非按钮区进 App。 */
    private openApp(): void {
        postCardAction(this, {
            'action': 'router',
            'abilityName': 'MainAbility',
            'params': {}
        });
    }
    /** 单轮数值文本（单位与数值同字号，用户口径） */
    private kpaText(which: string): string {
        const v: number = this.kpaOf(which);
        return v < 0 ? '---kPa' : Math.round(v).toString() + 'kPa';
    }
    private kpaOf(which: string): number {
        if (which === 'FL') {
            return this.tireFL;
        }
        if (which === 'FR') {
            return this.tireFR;
        }
        if (which === 'RL') {
            return this.tireRL;
        }
        return this.tireRR;
    }
    /** 顶部状态条：车速外的三值（拿不到就给 --，绝不编 0） */
    private topStrip(): string {
        const r: string = this.rangeNum === '--' ? '--km' : this.rangeNum + 'km';
        return r + '⚡' + this.batteryText + ' 💧' + this.fuelText;
    }
    /** 门锁文案（-1 未知按"已解锁"以外的情况显示"未知"） */
    private lockLabel(): string {
        if (this.lockOn === 1) {
            return '已上锁';
        }
        return this.lockOn === 0 ? '已解锁' : '未知';
    }
    /** 门锁点颜色：已上锁=绿，其余=灰 */
    private lockOnFlag(): boolean {
        return this.lockOn === 1;
    }
    /** 动力文案：1=运行 / 0=熄火 / -1=未上报 */
    private engineLabel(): string {
        if (this.engineOn === 0) {
            return '已熄火';
        }
        return this.engineOn === 1 ? '运行中' : '未知';
    }
    /** 动力点：熄火=绿（用户离车时想要的常态），运行中/未知=灰 */
    private engineOnFlag(): boolean {
        return this.engineOn === 0;
    }
    /** 链路点：蓝牙会话可用=绿，走云端=灰 */
    private linkLabel(): string {
        return this.bleOk === 1 ? '蓝牙' : '云端';
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create({ alignContent: Alignment.TopStart });
            Stack.width('100%');
            Stack.height('100%');
            Stack.backgroundColor('#F7FAFF');
            Stack.linearGradient({
                angle: 165,
                colors: [['#FFFFFF', 0.0], ['#EDF4FE', 0.62], ['#E3EEFC', 1.0]]
            });
            Stack.borderRadius(8);
            Stack.clip(true);
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.create(this.topStrip());
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.fontSize(16);
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.fontColor(this.C_TEXT);
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.maxLines(1);
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.position({ x: this.px(9), y: this.py(4) });
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.width(this.px(172));
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.height(this.py(21));
            // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
            Text.onClick(() => {
                this.openApp();
            });
        }, Text);
        // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.create('更新于' + this.updateStamp);
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.fontSize(8);
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.fontColor(this.C_TEXT);
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.maxLines(1);
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.position({ x: this.px(9), y: this.py(30) });
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.width(this.px(110));
            // ══════ 更新于（8fp，9,30 110×11）══════
            Text.height(this.py(11));
        }, Text);
        // ══════ 更新于（8fp，9,30 110×11）══════
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.create({ "id": 16777259, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.width(this.px(10));
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.height(this.py(14.6));
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.objectFit(ImageFit.Contain);
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.position({ x: this.px(77), y: this.py(29) });
            // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
            Image.onClick(() => {
                this.send('refresh');
            });
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.create();
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.width(this.px(6));
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.height(this.py(6));
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.borderRadius(3);
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.backgroundColor(this.lockOnFlag() ? this.C_GREEN : this.C_GRAY);
            // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
            //   ★ 排版口径（用户 2026-11-18 二定）：
            //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
            //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
            //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
            //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
            Row.position({ x: this.px(183.3), y: this.py(10) });
        }, Row);
        // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
        //   ★ 排版口径（用户 2026-11-18 二定）：
        //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
        //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
        //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
        //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.lockLabel());
            Text.fontSize(10);
            Text.fontColor(this.C_TEXT);
            Text.maxLines(1);
            Text.position({ x: this.px(190), y: this.py(7) });
            Text.width(this.px(31.9));
            Text.height(this.py(11));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width(this.px(6));
            Row.height(this.py(6));
            Row.borderRadius(3);
            Row.backgroundColor(this.engineOnFlag() ? this.C_GREEN : this.C_GRAY);
            Row.position({ x: this.px(221.9), y: this.py(10) });
        }, Row);
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.engineLabel());
            Text.fontSize(10);
            Text.fontColor(this.C_TEXT);
            Text.maxLines(1);
            Text.position({ x: this.px(228.6), y: this.py(7) });
            Text.width(this.px(31.9));
            Text.height(this.py(11));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width(this.px(6));
            Row.height(this.py(6));
            Row.borderRadius(3);
            Row.backgroundColor(this.bleOk === 1 ? this.C_GREEN : this.C_GRAY);
            Row.position({ x: this.px(260.5), y: this.py(10) });
        }, Row);
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.linkLabel());
            Text.fontSize(10);
            Text.fontColor(this.C_TEXT);
            Text.maxLines(1);
            Text.position({ x: this.px(267.2), y: this.py(7) });
            Text.width(this.px(21));
            Text.height(this.py(11));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.create({ "id": 16777252, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.width(this.px(170.5));
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.height(this.py(79.1));
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.objectFit(ImageFit.Contain);
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.position({ x: this.px(8), y: this.py(47) });
            // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
            Image.onClick(() => {
                this.openApp();
            });
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.create(this.kpaText('FR'));
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.fontSize(7);
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.fontWeight(FontWeight.Medium);
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.fontColor(this.C_TEXT);
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.maxLines(1);
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.textAlign(TextAlign.Center);
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.position({ x: this.px(35), y: this.py(53) });
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.width(this.px(26));
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.height(this.py(10));
            // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
            // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
            Text.onClick(() => {
                this.openApp();
            });
        }, Text);
        // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
        // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.kpaText('RR'));
            Text.fontSize(7);
            Text.fontWeight(FontWeight.Medium);
            Text.fontColor(this.C_TEXT);
            Text.maxLines(1);
            Text.textAlign(TextAlign.Center);
            Text.position({ x: this.px(135), y: this.py(55) });
            Text.width(this.px(26));
            Text.height(this.py(10));
            Text.onClick(() => {
                this.openApp();
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.create(this.kpaText('FL'));
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.fontSize(7);
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.fontWeight(FontWeight.Medium);
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.fontColor(this.C_TEXT);
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.maxLines(1);
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.textAlign(TextAlign.Center);
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.position({ x: this.px(35), y: this.py(109) });
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.width(this.px(26));
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.height(this.py(10));
            // 下排：车左侧两轮 —— 左 FL、右 RL
            Text.onClick(() => {
                this.openApp();
            });
        }, Text);
        // 下排：车左侧两轮 —— 左 FL、右 RL
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.kpaText('RL'));
            Text.fontSize(7);
            Text.fontWeight(FontWeight.Medium);
            Text.fontColor(this.C_TEXT);
            Text.maxLines(1);
            Text.textAlign(TextAlign.Center);
            Text.position({ x: this.px(135), y: this.py(108) });
            Text.width(this.px(26));
            Text.height(this.py(10));
            Text.onClick(() => {
                this.openApp();
            });
        }, Text);
        Text.pop();
        // ══════ 四枚控车键：48×48 / 圆角 16 / 图标 26×27.2（贴右下）══════
        this.cmdKey.bind(this)('lock', { "id": 16777246, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, 186, 22.5, 196, 32, 26, 27.2);
        this.cmdKey.bind(this)('unlock', { "id": 16777248, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, 240, 22.5, 251, 31, 26, 27.2);
        this.cmdKey.bind(this)('window', { "id": 16777249, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, 186, 78.9, 196, 88, 26, 27.2);
        this.cmdKey.bind(this)('stall', { "id": 16777247, "type": 20000, params: [], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, 240, 78.9, 251, 88, 26, 27.2);
        Stack.pop();
    }
    /**
     * 一枚控车键 = 白色正方形底块（48×48，aspectRatio 保证真方）+ 图标，
     * 两者都是独立绝对定位层，图标缩放/位置可单独调。
     */
    cmdKey(cmd: string, icon: Resource, bx: number, by: number, ix: number, iy: number, iw: number, ih: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width(this.px(48));
            Row.aspectRatio(1);
            Row.borderRadius(16);
            Row.backgroundColor(this.C_CARD);
            Row.border({ width: 1, color: this.C_HAIR });
            Row.position({ x: this.px(bx), y: this.py(by) });
            ViewStackProcessor.visualState("pressed");
            Row.backgroundColor('#E9F1FC');
            ViewStackProcessor.visualState("normal");
            Row.backgroundColor(this.C_CARD);
            ViewStackProcessor.visualState();
            Row.onClick(() => {
                this.send(cmd);
            });
        }, Row);
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create(icon);
            Image.width(this.px(iw));
            Image.height(this.py(ih));
            Image.objectFit(ImageFit.Contain);
            Image.position({ x: this.px(ix), y: this.py(iy) });
            Image.onClick(() => {
                this.send(cmd);
            });
        }, Image);
    }
    rerender() {
        this.updateDirtyElements();
    }
    public __resetStateVarsOnReuse__Internal(params: Object): void {
        this.__tireFL.resetSource();
        this.__tireFR.resetSource();
        this.__tireRL.resetSource();
        this.__tireRR.resetSource();
        this.__rangeNum.resetSource();
        this.__batteryText.resetSource();
        this.__fuelText.resetSource();
        this.__lockOn.resetSource();
        this.__engineOn.resetSource();
        this.__bleOk.resetSource();
        this.__updateStamp.resetSource();
    }
    static getEntryName(): string {
        return "WidgetCard";
    }
}
ViewStackProcessor.StartGetAccessRecordingFor(ViewStackProcessor.AllocateNewElmetIdForNextComponent());
loadEtsCard(new WidgetCard(undefined, {}, storage), "com.tangl.car.hmos/entry/ets/widget/pages/WidgetCard");
ViewStackProcessor.StopGetAccessRecording();
