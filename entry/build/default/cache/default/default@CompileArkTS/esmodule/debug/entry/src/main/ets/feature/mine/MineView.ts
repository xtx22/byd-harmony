if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { Router, Routes } from "@normalized:N&&&entry/src/main/ets/app/Router&";
import { ModelTitle } from "@normalized:N&&&entry/src/main/ets/app/widgets/ModelTitle&";
/** 「我的」入口项。 */
interface MineEntry {
    title: string;
    desc: string;
    route: string;
}
export class MineView extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.tipRoute = '';
        this.tipTimer = -1;
        this.navBlock = false;
        this.navBlockTimer = -1;
        this.downX = 0;
        this.downY = 0;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.tipRoute = '';
    }
    // ★ 2026-11-05（用户：「删除我的界面中下方的版本信息」）：
    //   页底「BYD 控车 · 原生鸿蒙版 + 版本号」整块删除，软件性质/作者/联系方式/版本号
    //   统一收到「设置 → 关于」卡（SettingsPage.aboutCard），这里不再重复展示。
    // ★ 2026-11-04：原顶部「已授权 · 本机钥匙」卡片已删（用户要求），授权状态与
    //   「扫码授权 / 重新扫码」统一收到「账号与授权」页，本页只留入口列表。
    /** 正在显示说明的那一项（空 = 没有气泡）。 */
    @Local
    tipRoute: string;
    /** 长按判定计时器（400ms）。 */
    private tipTimer: number;
    /** 长按已弹出说明 → 紧随其后的 onClick 必须吞掉，不跳页。 */
    private navBlock: boolean;
    private navBlockTimer: number;
    private downX: number;
    private downY: number;
    aboutToDisappear(): void {
        this.disarmTip();
        if (this.navBlockTimer >= 0) {
            clearTimeout(this.navBlockTimer);
            this.navBlockTimer = -1;
        }
    }
    private entries(): MineEntry[] {
        return [
            { title: '账号与授权', desc: '扫码授权（钥匙+云端一体）/ 会话状态', route: Routes.ACCOUNT },
            // ★ 2026-11-01（fix74）：原副标题写「采样调参」，该项已在设置精简时删除，改为当前真实分类。
            { title: '设置', desc: '权限与保活 / 外观主题', route: Routes.SETTINGS },
            // ★ 2026-11-05（用户：「删除调试与日志中的自检卡片」）：自检卡已整张移除，
            //   副标题同步去掉「自检」二字，免得点进去找不到。
            // ★ 2026-11-15：「导出日志 / 导出台账 CSV」已合并为「导出诊断包」，页面内也没有「取证开关」
            //   （取证记录随微动补解锁一起下线），副标题改为当前真实的三个入口，免得点进去找不到。
            { title: '调试与日志', desc: '日志查看 / 导出诊断包 / 波形采样', route: Routes.DEBUG },
        ];
    }
    /** 按下计时；抬手/取消/超阈值一并收起。 */
    private armTip(route: string, ev: TouchEvent): void {
        if (ev.touches.length > 0) {
            this.downX = ev.touches[0].x;
            this.downY = ev.touches[0].y;
        }
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
        }
        this.tipTimer = setTimeout((): void => {
            this.tipTimer = -1;
            this.tipRoute = route;
            this.navBlock = true;
            // 兜底：用户长按后手指滑出控件、既没抬手也没点击 —— 1.5s 后解除拦截，
            // 否则这一项从此点不动（比偶尔多跳一页更糟）。
            if (this.navBlockTimer >= 0) {
                clearTimeout(this.navBlockTimer);
            }
            this.navBlockTimer = setTimeout((): void => {
                this.navBlockTimer = -1;
                this.navBlock = false;
            }, 1500);
        }, 400);
    }
    private tipMove(ev: TouchEvent): void {
        if (ev.touches.length === 0 || (this.tipTimer < 0 && this.tipRoute.length === 0)) {
            return;
        }
        const dx: number = ev.touches[0].x - this.downX;
        const dy: number = ev.touches[0].y - this.downY;
        if (dx * dx + dy * dy > 196) {
            this.disarmTip();
        }
    }
    private disarmTip(): void {
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
            this.tipTimer = -1;
        }
        if (this.tipRoute.length > 0) {
            this.tipRoute = '';
        }
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.create({ space: SP.l });
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.width('100%');
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.height('100%');
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.padding({ left: SP.page, right: SP.page, top: 0, bottom: 104 });
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.justifyContent(FlexAlign.Start);
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.alignItems(HorizontalAlign.Start);
            // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
            // 这是四页顶部不一致的根因），内容超出时由外层裁切。
            Column.backgroundColor(Color.Transparent);
        }, Column);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ fix120：车型标题行与车辆页同位（y=140 起），四页统一。
                    // ★ 2026-11-17（用户：「把我的界面中上方的账号及设置标题改为账号和设置」）。
                    ModelTitle(this, { text: '账号和设置' }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/mine/MineView.ets", line: 116, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            text: '账号和设置'
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        text: '账号和设置'
                    });
                }
            }, { name: "ModelTitle" });
        }
        this.list.bind(this)();
        // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
        // 这是四页顶部不一致的根因），内容超出时由外层裁切。
        Column.pop();
    }
    list(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width('100%');
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = (_item, idx: number) => {
                const e = _item;
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Row.create({ space: SP.m });
                    Row.width('100%');
                    Row.padding(SP.l);
                    Row.onClick((): void => {
                        // 长按看过说明的那一下抬手：只收气泡，不跳页。
                        if (this.navBlock) {
                            this.navBlock = false;
                            if (this.navBlockTimer >= 0) {
                                clearTimeout(this.navBlockTimer);
                                this.navBlockTimer = -1;
                            }
                            return;
                        }
                        Router.push(e.route);
                    });
                }, Row);
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Text.create(e.title);
                    Text.fontSize(FS.body);
                    Text.fontColor(theme.p.text);
                    Text.layoutWeight(1);
                    Text.onTouch((ev: TouchEvent): void => {
                        if (ev.type === TouchType.Down) {
                            this.armTip(e.route, ev);
                        }
                        else if (ev.type === TouchType.Move) {
                            this.tipMove(ev);
                        }
                        else {
                            this.disarmTip();
                        }
                    });
                    Text.bindPopup(this.tipRoute === e.route, {
                        message: e.desc,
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
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Text.create('›');
                    Text.fontSize(FS.h2);
                    Text.fontColor(theme.p.textDim);
                }, Text);
                Text.pop();
                Row.pop();
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    If.create();
                    if (idx < this.entries().length - 1) {
                        this.ifElseBranchUpdateFunction(0, () => {
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Divider.create();
                                Divider.color(theme.p.divider);
                                Divider.margin({ left: SP.l });
                            }, Divider);
                        });
                    }
                    else {
                        this.ifElseBranchUpdateFunction(1, () => {
                        });
                    }
                }, If);
                If.pop();
            };
            this.forEachUpdateFunction(elmtId, this.entries(), forEachItemGenFunction, (e: MineEntry) => e.route, true, false);
        }, ForEach);
        ForEach.pop();
        Column.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
