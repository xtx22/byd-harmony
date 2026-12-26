if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { RAD } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
export class TipLabel extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("label", (params && "label" in params) ? params.label : '');
        this.initParam("tip", (params && "tip" in params) ? params.tip : '');
        this.initParam("fontSize", (params && "fontSize" in params) ? params.fontSize : 15);
        this.initParam("fontColor", (params && "fontColor" in params) ? params.fontColor : '#FFFFFF');
        this.on = false;
        this.timer = -1;
        this.downX = 0;
        this.downY = 0;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("label", (params && "label" in params) ? params.label : '');
        this.resetParam("tip", (params && "tip" in params) ? params.tip : '');
        this.resetParam("fontSize", (params && "fontSize" in params) ? params.fontSize : 15);
        this.resetParam("fontColor", (params && "fontColor" in params) ? params.fontColor : '#FFFFFF');
        this.on = false;
    }
    @Param
    readonly label: string;
    @Param
    readonly tip: string;
    @Param
    readonly fontSize: number;
    @Param
    readonly fontColor: string;
    @Local
    on: boolean;
    private timer: number;
    private downX: number;
    private downY: number;
    aboutToDisappear(): void {
        this.disarm();
    }
    private disarm(): void {
        if (this.timer >= 0) {
            clearTimeout(this.timer);
            this.timer = -1;
        }
        if (this.on) {
            this.on = false;
        }
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.label);
            Text.fontSize(this.fontSize);
            Text.fontColor(this.fontColor);
            Text.onTouch((e: TouchEvent): void => {
                if (e.type === TouchType.Down) {
                    if (e.touches.length > 0) {
                        this.downX = e.touches[0].x;
                        this.downY = e.touches[0].y;
                    }
                    if (this.timer >= 0) {
                        clearTimeout(this.timer);
                    }
                    this.timer = setTimeout((): void => {
                        this.timer = -1;
                        this.on = true;
                    }, 400);
                }
                else if (e.type === TouchType.Move) {
                    if (e.touches.length === 0 || (this.timer < 0 && !this.on)) {
                        return;
                    }
                    const dx: number = e.touches[0].x - this.downX;
                    const dy: number = e.touches[0].y - this.downY;
                    if (dx * dx + dy * dy > 196) {
                        this.disarm();
                    }
                }
                else {
                    this.disarm();
                }
            });
            Text.bindPopup(this.on && this.tip.length > 0, {
                message: this.tip,
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN,
                popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        Text.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("label" in params) {
            this.updateParam("label", params.label);
        }
        if ("tip" in params) {
            this.updateParam("tip", params.tip);
        }
        if ("fontSize" in params) {
            this.updateParam("fontSize", params.fontSize);
        }
        if ("fontColor" in params) {
            this.updateParam("fontColor", params.fontColor);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
