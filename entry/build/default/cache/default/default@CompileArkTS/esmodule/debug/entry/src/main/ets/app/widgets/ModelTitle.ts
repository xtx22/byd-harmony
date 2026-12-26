if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
export class ModelTitle extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("text", (params && "text" in params) ? params.text : '');
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("text", (params && "text" in params) ? params.text : '');
    }
    /**
     * ★ 2026-11-12（用户：「蓝牙页面标题栏的车辆型号改为蓝牙控车，台账页面标题栏的车辆型号
     *   改为操作台账，我的页面标题栏的车辆型号改为账号及设置，不再跟随车辆页」）：
     * 标题文字改由调用方指定。
     *
     * 为什么做成参数而不是在组件内按页判断：这三页的标题是**页面名**，跟车是两回事 ——
     * 换车、改车型名都不该影响它们；而车辆页那行仍然是车型，必须继续跟着 store.title()。
     * 空串 = 退回车型名（保留旧语义，调用方漏传时不会变成空白标题）。
     */
    @Param
    readonly text: string;
    private titleText(): string {
        const t: string = this.text;
        return t.length > 0 ? t : store.title();
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(28);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.titleText());
            Text.fontSize(21);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(theme.p.text);
            Text.maxLines(1);
            Text.layoutWeight(1);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width(28);
            Column.height(28);
            Column.justifyContent(FlexAlign.Center);
            Column.alignItems(HorizontalAlign.Center);
            Column.borderRadius(14);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/ic_tab_ble.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(13);
            Image.height(13);
            Image.fillColor(store.linkState === 2 ? theme.p.accent : theme.p.textDim);
            Image.draggable(false);
        }, Image);
        Column.pop();
        Row.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("text" in params) {
            this.updateParam("text", params.text);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
