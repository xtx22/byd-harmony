if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import type common from "@ohos:app.ability.common";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { AppCtx } from "@normalized:N&&&entry/src/main/ets/app/AppContext&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import type { ExportResult } from '../../common/FileExport';
import { DiagPack } from "@normalized:N&&&entry/src/main/ets/common/DiagPack&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { TuneCard } from "@normalized:N&&&entry/src/main/ets/feature/debug/TuneCard&";
export class DebugPage extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.logLines = [];
        this.keepDays = 3;
        this.diagTitle = '';
        this.diagDesc = '';
        this.diagHint = '';
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.logLines = [];
        this.keepDays = 3;
        this.diagTitle = '';
        this.diagDesc = '';
        this.diagHint = '';
    }
    @Local
    logLines: string[];
    /** ★ 2026-10-30：日志保留上限（天）。超过即删除归档，1~30 天可调。 */
    @Local
    keepDays: number;
    /**
     * ★ 3.06.13（对齐安卓 3.24.15 / 3.24.43）：导出诊断包前必须填「问题标题 + 问题内容」。
     *   安卓那边是两张输入框 + 按钮 disabled，导出的包把这两行写进正文
     *   （封面标题括号 + 「问题描述」段）。少这两行，收到包的人只能靠猜现象。
     */
    @Local
    diagTitle: string;
    @Local
    diagDesc: string;
    /** 按钮下方的状态提示（最后一行：未填时点名缺哪一项）。 */
    @Local
    diagHint: string;
    aboutToAppear(): void {
        this.keepDays = Preferences.logKeepDays();
        Logger.setKeepDays(this.keepDays);
        this.refreshLog();
    }
    /** 改保留天数：偏好 + 运行时一起改（轮转时按新值清理归档）。 */
    private setKeepDays(v: number): void {
        const d: number = v < 1 ? 1 : (v > 30 ? 30 : v);
        this.keepDays = d;
        Preferences.setLogKeepDays(d);
        Logger.setKeepDays(d);
        Logger.add('[日志] 保留上限改为 ' + d + ' 天（超出即删除归档）');
    }
    private refreshLog(): void {
        // ★ 2026-11-04：落盘行首列已带日期（[YYYY-MM-DD HH:MM:SS]），
        //   屏幕上 40 行 10px 小字放不下 11 个额外字符 → 显示时只留时间，落盘仍是完整日期。
        this.logLines = Logger.snapshot(40).map((l: string): string => l.replace(/^\[\d{4}-\d{2}-\d{2}\s/, '['));
    }
    /**
     * ★★ 2026-11-15（用户：「将调试与日志中的导出日志和导出台账CSV合并为导出诊断包，
     *   导出数据的原则对齐安卓端，文件保存的位置默认在我的手机/Download」）：
     *
     * 原来的「导出日志」「导出台账 CSV」两枚按钮合并为「导出诊断包」—— 一次点击、一个 zip，
     * 内容与落点都由 `DiagPack` 统一处理：
     *   · 包内：diag-<stamp>.txt（环境/车况/车控码/设置/日志）+ cmd_log-<stamp>.csv + README.txt
     *   · 落点：**直接写 我的手机/Download**（`environment.getUserDownloadDir()`，已预授权）；
     *     该接口不可用才回退系统「另存为」对话框（选择器默认也停在 Download）。
     */
    /** 两项都 trim 非空才算可导出（对齐安卓 diagIssueOk）。 */
    private diagIssueOk(): boolean {
        return this.diagTitle.trim().length > 0 && this.diagDesc.trim().length > 0;
    }
    private exportDiag(): void {
        const ctx: common.UIAbilityContext | null = AppCtx.get();
        if (ctx === null) {
            promptAction.showToast({ message: '上下文未就绪', duration: 2000 });
            return;
        }
        // ★ 3.06.13：导出前再校验一次（按钮已置灰，这里是防"先点了没松手又改空"）
        if (!this.diagIssueOk()) {
            this.diagHint = '先填「问题标题」和「问题内容」，再导出。';
            promptAction.showToast({ message: '请先填写「问题标题」和「问题内容」再导出', duration: 2600 });
            return;
        }
        const ti: string = this.diagTitle.trim();
        const de: string = this.diagDesc.trim();
        this.diagHint = '正在打包：' + ti;
        promptAction.showToast({ message: '正在打包…', duration: 1500 });
        DiagPack.export(ctx, ti, de).then((r: ExportResult): void => {
            this.afterExport(r, '诊断包');
        });
    }
    /** 导出的收尾提示（成功 / 取消 / 退回沙箱 / 失败）。 */
    private afterExport(r: ExportResult, what: string): void {
        if (r.ok) {
            // ★ 3.06.13：包已出了 → 收起提示与标黄（输入内容保留，方便连着导第二次）
            this.diagHint = '';
            if (r.reason === 'download') {
                // ★ 默认落点：我的手机/Download（文案给全路径，用户去文件管理一眼能找到）
                promptAction.showToast({ message: what + '已存到 我的手机/Download：' + r.uri, duration: 4000 });
            }
            else if (r.reason === 'sandbox') {
                promptAction.showToast({ message: '系统选择器不可用，' + what + '已存入应用目录：' + r.uri, duration: 4000 });
            }
            else {
                promptAction.showToast({ message: what + '已保存：' + r.uri, duration: 3600 });
            }
            Logger.add('[调试] 导出' + what + ' → ' + r.uri);
            return;
        }
        if (r.reason === 'cancel') {
            promptAction.showToast({ message: '已取消导出', duration: 1800 });
            return;
        }
        promptAction.showToast({ message: '导出失败：' + r.reason, duration: 2600 });
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.width('100%');
            Scroll.height('100%');
            Scroll.align(Alignment.Top);
            Scroll.scrollBar(BarState.Off);
            Scroll.backgroundColor(Color.Transparent);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.l });
            Column.width('100%');
            Column.padding({ left: SP.page, right: SP.page, top: 0, bottom: SP.xxl });
        }, Column);
        // ★ 2026-11-05（用户：「删除调试与日志中的自检卡片」）：selfTestCard() 整张移除。
        this.logCard.bind(this)();
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★★ 2026-11-16（用户：「将波形采样调整移动至调试与日志页面」）：
                    //   原挂在蓝牙控车页的整张参数卡搬到这里，交互/文案/落盘键原样不变。
                    // ★★ 2026-11-16（用户：「删除调试与日志中的取证记录静默日志选项」）：
                    //   switchCard()（取证记录 / 静默日志两枚开关）整张删除 —— 两个偏好项本身保留在
                    //   Preferences 里（历史值继续生效），只是不再给手动入口。
                    TuneCard(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/debug/DebugPage.ets", line: 133, col: 9 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {};
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {});
                }
            }, { name: "TuneCard" });
        }
        Column.pop();
        Scroll.pop();
    }
    logCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('日志');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('刷新');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.accent);
            Text.onClick((): void => {
                this.refreshLog();
            });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.create();
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.width('100%');
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.height(230);
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.scrollBar(BarState.Auto);
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.padding(SP.s);
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.backgroundColor('#26000000');
            // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
            //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
            Scroll.borderRadius(RAD.s);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.width('100%');
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = _item => {
                const l = _item;
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    Text.create(l);
                    Text.fontSize(10);
                    Text.fontColor(theme.p.textSub);
                    Text.width('100%');
                    Text.maxLines(2);
                    Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                }, Text);
                Text.pop();
            };
            this.forEachUpdateFunction(elmtId, this.logLines, forEachItemGenFunction, (l: string, idx: number) => idx.toString() + l.substring(0, 12), false, true);
        }, ForEach);
        ForEach.pop();
        Column.pop();
        // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
        //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
        Scroll.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-10-30：日志保留上限（按天归档，超出即删除）
            Row.create({ space: SP.s });
            // ★ 2026-10-30：日志保留上限（按天归档，超出即删除）
            Row.width('100%');
            // ★ 2026-10-30：日志保留上限（按天归档，超出即删除）
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.alignItems(HorizontalAlign.Start);
            Column.layoutWeight(1);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('保留上限');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.text);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('超过即删除按天归档的旧日志（1~30 天）');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('−');
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.accent);
            Text.width(36);
            Text.height(36);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor('#26000000');
            Text.borderRadius(RAD.s);
            Text.onClick((): void => {
                this.setKeepDays(this.keepDays - 1);
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.keepDays + ' 天');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.text);
            Text.width(58);
            Text.textAlign(TextAlign.Center);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('+');
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.accent);
            Text.width(36);
            Text.height(36);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor('#26000000');
            Text.borderRadius(RAD.s);
            Text.onClick((): void => {
                this.setKeepDays(this.keepDays + 1);
            });
        }, Text);
        Text.pop();
        // ★ 2026-10-30：日志保留上限（按天归档，超出即删除）
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ── 问题标题 / 问题内容（★ 3.06.13 对齐安卓 3.24.15：必填才放开导出）────
            Column.create({ space: SP.xs });
            // ── 问题标题 / 问题内容（★ 3.06.13 对齐安卓 3.24.15：必填才放开导出）────
            Column.width('100%');
            // ── 问题标题 / 问题内容（★ 3.06.13 对齐安卓 3.24.15：必填才放开导出）────
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('问题标题（必填）');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            TextInput.create({ text: this.diagTitle, placeholder: '例：靠近第一时间没有信号' });
            TextInput.height(36);
            TextInput.fontSize(FS.sub);
            TextInput.fontColor(theme.p.text);
            TextInput.placeholderColor(theme.p.textDim);
            TextInput.backgroundColor('#26000000');
            TextInput.borderRadius(RAD.m);
            TextInput.border({
                width: (this.diagHint.length > 0 && this.diagTitle.trim().length === 0) ? 1 : 0,
                color: theme.p.warn,
            });
            TextInput.onChange((vv: string): void => {
                this.diagTitle = vv;
            });
        }, TextInput);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('问题内容（必填）');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
            Text.margin({ top: SP.xs });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            TextArea.create({ text: this.diagDesc, placeholder: '什么时候、看到什么、期望什么（越具体越好）' });
            TextArea.height(92);
            TextArea.fontSize(FS.sub);
            TextArea.fontColor(theme.p.text);
            TextArea.placeholderColor(theme.p.textDim);
            TextArea.backgroundColor('#26000000');
            TextArea.borderRadius(RAD.m);
            TextArea.border({
                width: (this.diagHint.length > 0 && this.diagDesc.trim().length === 0) ? 1 : 0,
                color: theme.p.warn,
            });
            TextArea.onChange((vv: string): void => {
                this.diagDesc = vv;
            });
        }, TextArea);
        // ── 问题标题 / 问题内容（★ 3.06.13 对齐安卓 3.24.15：必填才放开导出）────
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('导出诊断包');
            Text.fontSize(FS.sub);
            Text.fontColor(this.diagIssueOk() ? theme.p.accent : theme.p.textDim);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: this.diagIssueOk() ? theme.p.accent : theme.p.textDim });
            Text.enabled(this.diagIssueOk());
            Text.opacity(this.diagIssueOk() ? 1 : 0.55);
            Text.onClick((): void => {
                this.exportDiag();
            });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 3.06.13：未填时点名缺哪一项（安卓同款灰字提示 + toast）
            if (this.diagHint.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.diagHint);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.warn);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
            // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
            //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
            //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
            Text.create('一个 zip：问题描述 + 诊断正文（环境/车况/设置/运行日志）+ 台账 CSV + README；默认存到 我的手机/Download');
            // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
            //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
            Text.fontSize(FS.cap);
            // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
            //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
            Text.fontColor(theme.p.textDim);
            // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
            //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
            Text.width('100%');
        }, Text);
        // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
        //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
        Text.pop();
        Column.pop();
    }
    action(label: string, color: string, act: () => void, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(FS.sub);
            Text.fontColor(color);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: color });
            Text.onClick((): void => {
                act();
            });
        }, Text);
        Text.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
