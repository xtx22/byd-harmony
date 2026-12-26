if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
export class ToggleRow extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("label", (params && "label" in params) ? params.label : '');
        this.initParam("desc", (params && "desc" in params) ? params.desc : '');
        this.initParam("on", (params && "on" in params) ? params.on : false);
        this.onToggle = "onToggle" in params ? params.onToggle : (v: boolean): void => {
        };
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("label", (params && "label" in params) ? params.label : '');
        this.resetParam("desc", (params && "desc" in params) ? params.desc : '');
        this.resetParam("on", (params && "on" in params) ? params.on : false);
        this.onToggle = "onToggle" in params ? params.onToggle : (v: boolean): void => {
        };
    }
    @Param
    readonly label: string;
    @Param
    readonly desc: string;
    @Param
    readonly on: boolean;
    @Event
    onToggle: (v: boolean) => void;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.m });
            Row.width('100%');
            Row.padding({ top: SP.s, bottom: SP.s });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.alignItems(HorizontalAlign.Start);
            Column.layoutWeight(1);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.label);
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.text);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.desc.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.desc);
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
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Toggle.create({ type: ToggleType.Switch, isOn: this.on });
            Toggle.selectedColor(theme.p.accent);
            Toggle.onChange((v: boolean): void => {
                this.onToggle(v);
            });
        }, Toggle);
        Toggle.pop();
        Row.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("label" in params) {
            this.updateParam("label", params.label);
        }
        if ("desc" in params) {
            this.updateParam("desc", params.desc);
        }
        if ("on" in params) {
            this.updateParam("on", params.on);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
export class StepRow extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("label", (params && "label" in params) ? params.label : '');
        this.initParam("value", (params && "value" in params) ? params.value : 0);
        this.initParam("step", (params && "step" in params) ? params.step : 1);
        this.initParam("min", (params && "min" in params) ? params.min : 0);
        this.initParam("max", (params && "max" in params) ? params.max : 100);
        this.initParam("unit", (params && "unit" in params) ? params.unit : '');
        this.onSet = "onSet" in params ? params.onSet : (v: number): void => {
        };
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("label", (params && "label" in params) ? params.label : '');
        this.resetParam("value", (params && "value" in params) ? params.value : 0);
        this.resetParam("step", (params && "step" in params) ? params.step : 1);
        this.resetParam("min", (params && "min" in params) ? params.min : 0);
        this.resetParam("max", (params && "max" in params) ? params.max : 100);
        this.resetParam("unit", (params && "unit" in params) ? params.unit : '');
        this.onSet = "onSet" in params ? params.onSet : (v: number): void => {
        };
    }
    @Param
    readonly label: string;
    @Param
    readonly value: number;
    @Param
    readonly step: number;
    @Param
    readonly min: number;
    @Param
    readonly max: number;
    @Param
    readonly unit: string;
    @Event
    onSet: (v: number) => void;
    private bump(delta: number): void {
        let v: number = this.value + delta;
        if (v < this.min) {
            v = this.min;
        }
        if (v > this.max) {
            v = this.max;
        }
        this.onSet(v);
    }
    private text(): string {
        const n: number = Math.round(this.value * 100) / 100;
        return n.toString() + (this.unit.length > 0 ? ' ' + this.unit : '');
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
            Row.padding({ top: SP.xs, bottom: SP.xs });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.label);
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.text);
            Text.layoutWeight(1);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('−');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.textSub);
            Text.width(32);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.borderRadius(RAD.s);
            Text.backgroundColor(theme.p.bgElev);
            Text.border({ width: 1, color: theme.p.divider });
            Text.onClick((): void => {
                this.bump(-this.step);
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.text());
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.accent);
            Text.constraintSize({ minWidth: 62 });
            Text.textAlign(TextAlign.Center);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('+');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.textSub);
            Text.width(32);
            Text.height(32);
            Text.textAlign(TextAlign.Center);
            Text.borderRadius(RAD.s);
            Text.backgroundColor(theme.p.bgElev);
            Text.border({ width: 1, color: theme.p.divider });
            Text.onClick((): void => {
                this.bump(this.step);
            });
        }, Text);
        Text.pop();
        Row.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("label" in params) {
            this.updateParam("label", params.label);
        }
        if ("value" in params) {
            this.updateParam("value", params.value);
        }
        if ("step" in params) {
            this.updateParam("step", params.step);
        }
        if ("min" in params) {
            this.updateParam("min", params.min);
        }
        if ("max" in params) {
            this.updateParam("max", params.max);
        }
        if ("unit" in params) {
            this.updateParam("unit", params.unit);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
