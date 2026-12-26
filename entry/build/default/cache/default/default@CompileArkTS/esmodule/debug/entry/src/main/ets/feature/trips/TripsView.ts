if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { CmdLogStore, daysAgoStart, fmtTime } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import type { CmdLogEntry, CmdLogStat } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import { ModelTitle } from "@normalized:N&&&entry/src/main/ets/app/widgets/ModelTitle&";
/** 筛选项。 */
interface FilterDef {
    key: string;
    label: string;
}
class LedgerStatCard extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("ok", (params && "ok" in params) ? params.ok : 0);
        this.initParam("bad", (params && "bad" in params) ? params.bad : 0);
        this.initParam("total", (params && "total" in params) ? params.total : 0);
        this.initParam("rate", (params && "rate" in params) ? params.rate : -1);
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("ok", (params && "ok" in params) ? params.ok : 0);
        this.resetParam("bad", (params && "bad" in params) ? params.bad : 0);
        this.resetParam("total", (params && "total" in params) ? params.total : 0);
        this.resetParam("rate", (params && "rate" in params) ? params.rate : -1);
    }
    @Param
    readonly ok: number;
    @Param
    readonly bad: number;
    @Param
    readonly total: number;
    /** 成功率（整数百分比）。累计为 0 时传 -1 → 显示「—」，不假装 0%。 */
    @Param
    readonly rate: number;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.create();
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.fontSize(FS.sub);
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.maxLines(2);
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.width('100%');
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.padding(SP.m);
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.backgroundColor(theme.p.cardGlass);
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.borderRadius(RAD.m);
            // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
            // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
            Text.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Text);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create('今日成功 ');
            Span.fontColor(theme.p.textSub);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(this.ok.toString());
            Span.fontColor(theme.p.ok);
            Span.fontWeight(FontWeight.Medium);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(' 次、失败 ');
            Span.fontColor(theme.p.textSub);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(this.bad.toString());
            Span.fontColor(theme.p.danger);
            Span.fontWeight(FontWeight.Medium);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(' 次，累计 ');
            Span.fontColor(theme.p.textSub);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(this.total.toString());
            Span.fontColor(theme.p.text);
            Span.fontWeight(FontWeight.Medium);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(' 次，成功率 ');
            Span.fontColor(theme.p.textSub);
        }, Span);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Span.create(this.rate < 0 ? '—' : (this.rate.toString() + '%'));
            Span.fontColor(theme.p.accent);
            Span.fontWeight(FontWeight.Medium);
        }, Span);
        // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
        // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
        Text.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("ok" in params) {
            this.updateParam("ok", params.ok);
        }
        if ("bad" in params) {
            this.updateParam("bad", params.bad);
        }
        if ("total" in params) {
            this.updateParam("total", params.total);
        }
        if ("rate" in params) {
            this.updateParam("rate", params.rate);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
/**
 * ★ 2026-11-03（appfreeze 复盘）：台账列表的懒加载数据源。
 *
 *   原来是 `List + ForEach` —— List 的懒加载只对 LazyForEach 生效，ForEach 是
 *   **一次性把全部 200 行都构建出来**。07:38 主线程卡死时栈顶正好在
 *   skia/rosen_text 的文本对象析构上，200 行 × 4~5 个 Text 一次性建/毁，
 *   在热等级 3 降频下就是压垮那一帧的最后一块石头。
 *
 *   换成 LazyForEach 后，屏幕上见几行建几行（视口 + 预取），滚动时增量补齐。
 */
class CmdLogSource implements IDataSource {
    private data: CmdLogEntry[] = [];
    private listeners: DataChangeListener[] = [];
    totalCount(): number {
        return this.data.length;
    }
    getData(index: number): CmdLogEntry {
        return this.data[index];
    }
    registerDataChangeListener(listener: DataChangeListener): void {
        if (this.listeners.indexOf(listener) < 0) {
            this.listeners.push(listener);
        }
    }
    unregisterDataChangeListener(listener: DataChangeListener): void {
        const i: number = this.listeners.indexOf(listener);
        if (i >= 0) {
            this.listeners.splice(i, 1);
        }
    }
    /** 整体替换（筛选项变化 / 台账新增 / 回填后都走这里）。 */
    setAll(items: CmdLogEntry[]): void {
        this.data = items;
        for (const l of this.listeners) {
            l.onDataReloaded();
        }
    }
}
export class TripsView extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.filter = 'all';
        this.items = [];
        this.src = new CmdLogSource();
        this.stat = {
            total: 0, ok: 0, unc: 0, skip: 0, bad: 0, today: 0, okToday: 0, badToday: 0, skipToday: 0, lastTs: 0,
        };
        this.expanded = false;
        this.COLLAPSED = 10;
        this.scroller = new ListScroller();
        this.onLedgerChanged = (): void => {
            this.reload();
        };
        this.TAB_CLEAR = 104;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.filter = 'all';
        this.items = [];
        this.stat = {
            total: 0, ok: 0, unc: 0, skip: 0, bad: 0, today: 0, okToday: 0, badToday: 0, skipToday: 0, lastTs: 0,
        };
        this.expanded = false;
    }
    @Local
    filter: string;
    @Local
    items: CmdLogEntry[];
    /** ★ 2026-11-03：List 的懒加载数据源（见 CmdLogSource 注释）。 */
    private src: CmdLogSource;
    // ★ 2026-11-01（用户：「台账tab删除第一个近7天的统计卡片」）：
    //   原 weekCard（近 7 天聚合 + 解冻/最长静默/任务重申请健康行）整卡删除，
    //   相关状态/聚合 calcWeek/周卡与 rateCell/healthCell 子构造器一并移除。
    @Local
    stat: CmdLogStat;
    /**
     * ★ 2026-11-08（用户：「控车台账列表仅显示最近10条，下方增加展开按钮，
     *   点击展开可以查看全部」）：列表默认只摊开最近 10 条，其余折叠。
     */
    @Local
    expanded: boolean;
    /** 折叠时最多显示几条（2026-11-08 由 5 改成 10）。 */
    private COLLAPSED: number;
    /**
     * ★ 2026-11-08：展开/收起的滚动锚定。
     *   条数从 5 变 111（或反过来）时，List 会保留旧滚动偏移，视觉上"跳"到列表中间
     *   （真机复现：展开后顶部第一行从 10:20 变成 02:27）。切换后显式回到顶部。
     */
    private scroller: ListScroller;
    aboutToAppear(): void {
        this.reload();
        // ★ 2026-10-30（用户：「自动锁车在最近动作里有，台账里没有」）：
        //   台账页挂在 TabContent 里，切 Tab 不会重建 → 只在 aboutToAppear 读一次会漏掉之后的记录。
        //   订阅 CmdLogStore 的写入口，有新增/回填就自动刷新。
        CmdLogStore.watch(this.onLedgerChanged);
    }
    aboutToDisappear(): void {
        CmdLogStore.unwatch(this.onLedgerChanged);
    }
    /** 台账有新写入/回填时刷新列表（箭头函数保住 this）。 */
    private onLedgerChanged;
    private reload(): void {
        this.stat = CmdLogStore.statObj();
        const all: CmdLogEntry[] = CmdLogStore.recent(200);
        // ★ 2026-11-08（用户：「台账列表仅显示及保留最近三天」）：
        //   存储层 add/load 已裁掉三天前的记录，这里再按天界兜一道 ——
        //   防止进程长时间不重启时，队列里的旧记录（读盘那一刻还没过期）漏到界面上。
        const cut: number = daysAgoStart(3);
        const out: CmdLogEntry[] = [];
        for (const e of all) {
            if (e.ts >= cut && this.match(e)) {
                out.push(e);
            }
        }
        // ⚠ CmdLogStore.recent() 已经是「新在前」，这里再 reverse 会把最老的一条顶到最上面
        //   （P2 真机截图复现过：11 条今日记录，列表头却是 10-25 的那条）。
        // ★ 2026-11-08：LazyForEach 换数据源时会沿用旧滚动偏移 —— 切筛选/新增记录后
        //   列表会停在中间（真机：切到「全部」后顶部变成 11-07 10:48）。首条换了就回顶。
        const prevTop: number = this.items.length > 0 ? this.items[0].ts : -1;
        this.items = out;
        this.syncSource();
        const newTop: number = out.length > 0 ? out[0].ts : -1;
        if (newTop !== prevTop && out.length > 0) {
            setTimeout((): void => {
                this.scroller.scrollToIndex(0);
            }, 0);
        }
    }
    /** 把「当前该显示的条数」喂给懒加载数据源：折叠 = 最近 10 条，展开 = 全部。 */
    private syncSource(): void {
        // ★ 2026-11-03：喂给懒加载数据源（ForEach 已换成 LazyForEach）
        this.src.setAll(this.expanded ? this.items : this.items.slice(0, this.COLLAPSED));
    }
    private match(e: CmdLogEntry): boolean {
        if (this.filter === 'all') {
            return true;
        }
        if (this.filter === 'ble') {
            return e.channel.indexOf('蓝牙') >= 0;
        }
        if (this.filter === 'cloud') {
            return e.channel.indexOf('云') >= 0;
        }
        if (this.filter === 'fail') {
            return !e.ok && e.skipped !== true;
        }
        // ★ 2026-11-08（用户：「台账中的全部、蓝牙、云端、失败行增加跳过（未执行），
        //   将跳过胶囊放在失败前面」）：被门槛挡下的单独一档，不再混进「失败」。
        if (this.filter === 'skip') {
            return e.skipped === true;
        }
        return true;
    }
    private filters(): FilterDef[] {
        return [
            { key: 'all', label: '全部' },
            { key: 'ble', label: '蓝牙' },
            { key: 'cloud', label: '云端' },
            // 顺序按用户点名：跳过在「失败」前面（2026-11-08 二次收口：「跳过（未执行）」→「跳过」）
            { key: 'skip', label: '跳过' },
            { key: 'fail', label: '失败' },
        ];
    }
    /**
     * 五态文案（顺序不能颠倒：skipped > uncertain > partial > ok > 失败）。
     * ★ 2026-11-05（用户：「合并条 partial 部分完成渲染丢失，补上」）：
     *   合并条（自动锁车三件套）在 BleDaemon 侧 partial=true（锁车 ✓、附加步骤 ✗），
     *   这里漏了分支 ⇒ 落进默认 e.ok → 绿「成功」，用户误以为关窗也成功了。
     *   对齐 H5 旧版 3.16.14：partial → 橙（warn 色）「部分完成」。
     *   uncertain 仍排在 partial 前 —— 主步骤回执都没确认时，"未确认"比"部分完成"更要紧。
     */
    private badge(e: CmdLogEntry): string {
        if (e.skipped === true) {
            return '未执行';
        }
        if (e.ok && e.uncertain === true) {
            return '未确认';
        }
        if (e.ok && e.partial === true) {
            return '部分完成';
        }
        return e.ok ? '成功' : '失败';
    }
    private badgeColor(e: CmdLogEntry): string {
        if (e.skipped === true) {
            return theme.p.textDim;
        }
        if (e.ok && e.uncertain === true) {
            return theme.p.warn;
        }
        // ★ 2026-11-05：部分完成 = 橙（warn），与 H5 旧版 .cmdlog-row.part .cl-res{color:var(--warn)} 同源
        if (e.ok && e.partial === true) {
            return theme.p.warn;
        }
        return e.ok ? theme.p.ok : theme.p.danger;
    }
    /** 频道胶囊只认真正的通道名（蓝牙/云端），其余（「无通道」/旧版长文案）不显示。 */
    private isChannelTag(ch: string): boolean {
        return ch === '蓝牙' || ch === '云端';
    }
    private clearAll(): void {
        AlertDialog.show({
            title: '清空台账？',
            message: '只清本地记录，不影响车况与钥匙授权。',
            primaryButton: {
                value: '取消',
                action: (): void => {
                },
            },
            secondaryButton: {
                value: '清空',
                fontColor: theme.p.danger,
                action: (): void => {
                    CmdLogStore.clear();
                    this.reload();
                    promptAction.showToast({ message: '台账已清空', duration: 1600 });
                },
            },
        });
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.height('100%');
            Column.justifyContent(FlexAlign.Start);
            Column.alignItems(HorizontalAlign.Start);
            Column.backgroundColor(Color.Transparent);
            Column.padding({ top: 0, bottom: SP.m });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix120：车型标题行与车辆页同位；本页根列无横向内边距（子项各自带），
            //   标题这里单独补 SP.page。
            // ★ 2026-11-12：标题文字改成本页名（用户要求，不再跟随车型名）。
            Row.create();
            // ★ fix120：车型标题行与车辆页同位；本页根列无横向内边距（子项各自带），
            //   标题这里单独补 SP.page。
            // ★ 2026-11-12：标题文字改成本页名（用户要求，不再跟随车型名）。
            Row.padding({ left: SP.page, right: SP.page });
        }, Row);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new ModelTitle(this, { text: '操作台账' }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/trips/TripsView.ets", line: 324, col: 9 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            text: '操作台账'
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        text: '操作台账'
                    });
                }
            }, { name: "ModelTitle" });
        }
        // ★ fix120：车型标题行与车辆页同位；本页根列无横向内边距（子项各自带），
        //   标题这里单独补 SP.page。
        // ★ 2026-11-12：标题文字改成本页名（用户要求，不再跟随车型名）。
        Row.pop();
        this.summary.bind(this)();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-08：多了一颗「跳过（未执行）」后，五颗胶囊在窄屏上会挤到出界，
            //   改成可横向滑动的行（清空固定在右侧，不跟着滑走）。
            Row.create();
            // ★ 2026-11-08：多了一颗「跳过（未执行）」后，五颗胶囊在窄屏上会挤到出界，
            //   改成可横向滑动的行（清空固定在右侧，不跟着滑走）。
            Row.width('100%');
            // ★ 2026-11-08：多了一颗「跳过（未执行）」后，五颗胶囊在窄屏上会挤到出界，
            //   改成可横向滑动的行（清空固定在右侧，不跟着滑走）。
            Row.padding({ left: SP.page, right: SP.page });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.scrollable(ScrollDirection.Horizontal);
            Scroll.scrollBar(BarState.Off);
            Scroll.edgeEffect(EdgeEffect.Fade);
            Scroll.layoutWeight(1);
            Scroll.align(Alignment.Start);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = _item => {
                const f = _item;
                this.filterChip.bind(this)(f);
            };
            this.forEachUpdateFunction(elmtId, this.filters(), forEachItemGenFunction, (f: FilterDef) => f.key, false, false);
        }, ForEach);
        ForEach.pop();
        Row.pop();
        Scroll.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('清空');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.padding({ left: SP.s });
            Text.onClick((): void => {
                this.clearAll();
            });
        }, Text);
        Text.pop();
        // ★ 2026-11-08：多了一颗「跳过（未执行）」后，五颗胶囊在窄屏上会挤到出界，
        //   改成可横向滑动的行（清空固定在右侧，不跟着滑走）。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.items.length === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.empty.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        List.create({ space: SP.s, scroller: this.scroller });
                        List.width('100%');
                        List.layoutWeight(1);
                        List.padding({ left: SP.page, right: SP.page });
                        List.scrollBar(BarState.Off);
                        List.align(Alignment.Top);
                    }, List);
                    {
                        const __lazyForEachItemGenFunction = _item => {
                            const e = _item;
                            {
                                const itemCreation2 = (elmtId, isInitialRender) => {
                                    ListItem.create(() => { }, false);
                                };
                                const observedDeepRender = () => {
                                    this.observeComponentCreation2(itemCreation2, ListItem);
                                    this.row.bind(this)(e);
                                    ListItem.pop();
                                };
                                observedDeepRender();
                            }
                        };
                        const __lazyForEachItemIdFunc = (e: CmdLogEntry) => e.ts.toString() + e.action
                            // ★ 3.06.84（用户：「上锁都成功，台账只显示一条成功」）：
                            //   回填是**原地改**最后一条（ts/action 不变），key 不变 ⇒ LazyForEach 复用旧节点，
                            //   胶囊停在"未确认/失败"。把状态也编进 key，回填后强制重建这一行。
                            + (e.ok ? '1' : '0') + (e.uncertain === true ? '1' : '0');
                        LazyForEach.create("1", this, this.src, __lazyForEachItemGenFunction, __lazyForEachItemIdFunc);
                        // ★ 2026-11-03：ForEach → LazyForEach（只构建视口内的行）
                        LazyForEach.pop();
                    }
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        // ★ 2026-11-08 二次调整（用户：「展开按钮放在操作日志列表的最下方，不要固定在页面」）：
                        //   从页面底部（List 的兄弟节点）挪进 List，作为最后一个 ListItem ——
                        //   它会跟着列表滚，滚到最后一条才出现，不再常驻占住一屏的高度。
                        if (this.items.length > this.COLLAPSED) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                {
                                    const itemCreation = (elmtId, isInitialRender) => {
                                        ViewStackProcessor.StartGetAccessRecordingFor(elmtId);
                                        ListItem.create(deepRenderFunction, true);
                                        if (!isInitialRender) {
                                            ListItem.pop();
                                        }
                                        ViewStackProcessor.StopGetAccessRecording();
                                    };
                                    const itemCreation2 = (elmtId, isInitialRender) => {
                                        ListItem.create(deepRenderFunction, true);
                                    };
                                    const deepRenderFunction = (elmtId, isInitialRender) => {
                                        itemCreation(elmtId, isInitialRender);
                                        this.expandBar.bind(this)();
                                        ListItem.pop();
                                    };
                                    this.observeComponentCreation2(itemCreation2, ListItem);
                                    ListItem.pop();
                                }
                            });
                        }
                        // ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
                        //   底部让位不能再给 List 的 padding —— List 的 padding 会把**滚动内容裁在 padding 上沿**，
                        //   真机对比：台账列表在 Tab 栏上方就被硬切断（最后一条卡只剩半行字），栏与内容之间
                        //   还晾着一条空带；而车辆/蓝牙页是 Scroll + 同值 padding，内容一直接到栏底下、
                        //   透过玻璃被模糊。改成「末尾一条空白 ListItem」：内容同样能滚到栏底下（视觉一致），
                        //   滚到底时这条空白托住最后一条卡片，让它完整露在栏上方（内容不被遮挡）。
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                    {
                        const itemCreation = (elmtId, isInitialRender) => {
                            ViewStackProcessor.StartGetAccessRecordingFor(elmtId);
                            ListItem.create(deepRenderFunction, true);
                            if (!isInitialRender) {
                                // ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
                                //   底部让位不能再给 List 的 padding —— List 的 padding 会把**滚动内容裁在 padding 上沿**，
                                //   真机对比：台账列表在 Tab 栏上方就被硬切断（最后一条卡只剩半行字），栏与内容之间
                                //   还晾着一条空带；而车辆/蓝牙页是 Scroll + 同值 padding，内容一直接到栏底下、
                                //   透过玻璃被模糊。改成「末尾一条空白 ListItem」：内容同样能滚到栏底下（视觉一致），
                                //   滚到底时这条空白托住最后一条卡片，让它完整露在栏上方（内容不被遮挡）。
                                ListItem.pop();
                            }
                            ViewStackProcessor.StopGetAccessRecording();
                        };
                        const itemCreation2 = (elmtId, isInitialRender) => {
                            ListItem.create(deepRenderFunction, true);
                        };
                        const deepRenderFunction = (elmtId, isInitialRender) => {
                            itemCreation(elmtId, isInitialRender);
                            this.listFooter.bind(this)();
                            // ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
                            //   底部让位不能再给 List 的 padding —— List 的 padding 会把**滚动内容裁在 padding 上沿**，
                            //   真机对比：台账列表在 Tab 栏上方就被硬切断（最后一条卡只剩半行字），栏与内容之间
                            //   还晾着一条空带；而车辆/蓝牙页是 Scroll + 同值 padding，内容一直接到栏底下、
                            //   透过玻璃被模糊。改成「末尾一条空白 ListItem」：内容同样能滚到栏底下（视觉一致），
                            //   滚到底时这条空白托住最后一条卡片，让它完整露在栏上方（内容不被遮挡）。
                            ListItem.pop();
                        };
                        this.observeComponentCreation2(itemCreation2, ListItem);
                        // ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
                        //   底部让位不能再给 List 的 padding —— List 的 padding 会把**滚动内容裁在 padding 上沿**，
                        //   真机对比：台账列表在 Tab 栏上方就被硬切断（最后一条卡只剩半行字），栏与内容之间
                        //   还晾着一条空带；而车辆/蓝牙页是 Scroll + 同值 padding，内容一直接到栏底下、
                        //   透过玻璃被模糊。改成「末尾一条空白 ListItem」：内容同样能滚到栏底下（视觉一致），
                        //   滚到底时这条空白托住最后一条卡片，让它完整露在栏上方（内容不被遮挡）。
                        ListItem.pop();
                    }
                    List.pop();
                });
            }
        }, If);
        If.pop();
        Column.pop();
    }
    summary(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            __Common__.create();
            __Common__.width('100%');
            __Common__.padding({ left: SP.page, right: SP.page });
        }, __Common__);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ 2026-11-08（用户：「数据仅统计当日」「累计次数不统计未执行的次数」）：
                    //   成功 = okToday，失败 = badToday（不含未确认/未执行），
                    //   累计 = today - skipToday（被门槛挡下的「未执行」根本不是一次动作，不该进分母），
                    //   成功率 = okToday ÷ 累计。
                    //   累计为 0 时 rate 传 -1 → 卡片显示「—」，避免"成功率 0%"的误导。
                    LedgerStatCard(this, {
                        ok: this.stat.okToday,
                        bad: this.stat.badToday,
                        total: this.todayEffective(),
                        rate: this.todayEffective() > 0
                            ? Math.round(this.stat.okToday * 100 / this.todayEffective()) : -1,
                    }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/trips/TripsView.ets", line: 415, col: 5 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {
                            ok: this.stat.okToday,
                            bad: this.stat.badToday,
                            total: this.todayEffective(),
                            rate: this.todayEffective() > 0
                                ? Math.round(this.stat.okToday * 100 / this.todayEffective()) : -1
                        };
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {
                        ok: this.stat.okToday,
                        bad: this.stat.badToday,
                        total: this.todayEffective(),
                        rate: this.todayEffective() > 0
                            ? Math.round(this.stat.okToday * 100 / this.todayEffective()) : -1
                    });
                }
            }, { name: "LedgerStatCard" });
        }
        __Common__.pop();
    }
    /** 今日有效累计：今天的条数扣掉「未执行」（skipToday 只统计今天的未执行）。 */
    private todayEffective(): number {
        const n: number = this.stat.today - this.stat.skipToday;
        return n > 0 ? n : 0;
    }
    filterChip(f: FilterDef, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(f.label);
            Text.fontSize(FS.sub);
            Text.fontColor(this.filter === f.key ? theme.p.bg : theme.p.textSub);
            Text.padding({ left: SP.s, right: SP.s, top: SP.xs, bottom: SP.xs });
            Text.borderRadius(RAD.pill);
            Text.backgroundColor(this.filter === f.key ? theme.p.accent : theme.p.bgElev);
            Text.border({ width: 1, color: this.filter === f.key ? theme.p.accent : theme.p.divider });
            Text.onClick((): void => {
                this.filter = f.key;
                this.reload();
            });
        }, Text);
        Text.pop();
    }
    /**
     * ★ 2026-11-08（用户：「下方增加展开按钮，点击展开可以查看全部」
     *   + 「展开按钮的卡片颜色与操作日志卡片颜色与样式保持统一」）：
     *   折叠态只列最近 10 条，这里给出「展开全部（共 N 条）」/「收起」。
     *   外观与列表行完全同源：cardGlass 底 + RAD.m 圆角 + 1px cardGlassStroke 描边，
     *   不再用 bgElev 的小胶囊 —— 让它是"列表的最后一行"，而不是浮在列表外的控件。
     *   2026-11-08 二次调整：真的做成了 List 的最后一个 ListItem（跟着列表滚，
     *   滚到最后一条才出现），不再是页面上固定的一条。
     */
    expandBar(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.justifyContent(FlexAlign.Center);
            Row.padding({ top: SP.m, bottom: SP.m });
            Row.backgroundColor(theme.p.cardGlass);
            Row.borderRadius(RAD.m);
            Row.border({ width: 1, color: theme.p.cardGlassStroke });
            Row.onClick((): void => {
                this.expanded = !this.expanded;
                // ★ 2026-11-08：按钮在列表末尾时**不要**回顶 —— 新行是追加/移除在按钮之前的，
                //   保持当前偏移才是"原地展开、继续往下看"；强行 scrollToIndex(0) 会把用户
                //   直接拽回最新一条，而"收起"按钮还在百来行之外。收起时偏移越界，
                //   List 自己会夹到底部，按钮就在眼前。
                this.syncSource();
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.expanded
                ? ('收起（只看最近 ' + this.COLLAPSED + ' 条）')
                : ('展开全部（共 ' + this.items.length + ' 条）'));
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /**
     * 列表末尾的「让位空白」。
     *
     * ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
     *   悬浮 Tab 栏高约 54 + px2vp(40) + 底部手势条避让 + 6（见 Root.glassTabBar），
     *   取 104 留足余量。放在列表**内部**（末尾一条空 ListItem）而不是 List 的 padding：
     *     · 列表内容因此能一直滚到玻璃栏底下（与车辆/蓝牙页的 Scroll 观感一致，
     *       栏上沿不再是硬切线 + 一条空带）；
     *     · 滚到底时这条空白托住最后一条记录，内容不会被栏压住。
     */
    private TAB_CLEAR: number;
    listFooter(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(this.TAB_CLEAR);
        }, Row);
        Row.pop();
    }
    row(e: CmdLogEntry, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.xs });
            Column.width('100%');
            Column.padding(SP.m);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.m);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(e.label);
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.badge(e));
            Text.fontSize(9);
            Text.fontColor(this.badgeColor(e));
            Text.padding({ left: SP.xs, right: SP.xs });
            Text.borderRadius(RAD.s);
            Text.border({ width: 1, color: this.badgeColor(e) });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-03（用户：「云端/蓝牙移动至动作后面的成功或失败胶囊后面」）：
            //   频道从第二行「手动 · 云端」里拆出来，紧跟状态胶囊，做成同尺寸的中性胶囊，
            //   一眼就能看出「这条是走蓝牙还是走云端」。
            //   只认真正的通道名：skipped 旧数据曾把「未执行（原因）」整串塞进 channel，
            //   白名单兜底防止胶囊被撑爆（新数据源头已改为「无通道」）。
            // ★ 2026-11-03（用户：「蓝牙/云端胶囊与成功/失败状态胶囊颜色保持一致」）：
            //   颜色与状态胶囊同源（badgeColor），成功=绿、失败=红、未确认=黄、未执行=灰，
            //   一眼就能看出「这条走的哪条通道、成没成」是同一组的。
            if (this.isChannelTag(e.channel)) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(e.channel);
                        Text.fontSize(9);
                        Text.fontColor(this.badgeColor(e));
                        Text.padding({ left: SP.xs, right: SP.xs });
                        Text.borderRadius(RAD.s);
                        Text.border({ width: 1, color: this.badgeColor(e) });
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
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(fmtTime(e.ts));
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-05（用户：「连接符号的前后去掉空格」）：Row 去掉统一 space，
            //   连接符「·」「:」直接拼进后续文本节点首字符 —— 节点间零间距、符号紧贴两侧文字。
            Row.create();
            // ★ 2026-11-05（用户：「连接符号的前后去掉空格」）：Row 去掉统一 space，
            //   连接符「·」「:」直接拼进后续文本节点首字符 —— 节点间零间距、符号紧贴两侧文字。
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 3.06.88（用户给出微动台账格式）：微动条目第二行合成一句话
            //   「微动·解锁·已下发」/「微动·上锁·已下发(重发：撞收链)」/「微动·上锁·失败(车控帧写入失败)」，
            //   不再单独渲染触发方式 + 第三行长详情。
            if (e.trigger === '微动') {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('微动·' + e.label + '·' + (e.note === undefined ? '已下发' : e.note));
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                        Text.layoutWeight(1);
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(e.trigger);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-05（用户：「阈值行在触发方式后，用·与触发方式连接，字体颜色与触发方式一致」）：
            //   阈值串颜色 textDim → textSub，与触发方式同色。
            if (e.thr !== undefined && e.thr.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('·' + e.thr);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                        Text.layoutWeight(1);
                    }, Text);
                    Text.pop();
                });
            }
            // ★ 2026-11-05（用户：「触发方式为手动时，详情移动至触发方式后用:连接，颜色一致」）：
            //   手动条目详情短（「车机执行成功」/拦截原因），上移到第2行不挤；
            //   自动条目详情是合并串/长文本，仍单独一行。
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-05（用户：「触发方式为手动时，详情移动至触发方式后用:连接，颜色一致」）：
            //   手动条目详情短（「车机执行成功」/拦截原因），上移到第2行不挤；
            //   自动条目详情是合并串/长文本，仍单独一行。
            if (e.trigger === '手动' && e.detail.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(':' + e.detail);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.maxLines(2);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                        Text.layoutWeight(1);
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
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (e.costMs > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-03（用户：「台账运行日志里执行时间单位由 ms 改为 s」）：
                        //   控车耗时都是秒级（1.5s / 12.3s），毫秒数读起来费劲。
                        //   保留一位小数，小于 100ms 的也显示 0.1s，不出现 0.0s。
                        Text.create((Math.max(e.costMs, 100) / 1000).toFixed(1) + 's');
                        // ★ 2026-11-03（用户：「台账运行日志里执行时间单位由 ms 改为 s」）：
                        //   控车耗时都是秒级（1.5s / 12.3s），毫秒数读起来费劲。
                        //   保留一位小数，小于 100ms 的也显示 0.1s，不出现 0.0s。
                        Text.fontSize(FS.cap);
                        // ★ 2026-11-03（用户：「台账运行日志里执行时间单位由 ms 改为 s」）：
                        //   控车耗时都是秒级（1.5s / 12.3s），毫秒数读起来费劲。
                        //   保留一位小数，小于 100ms 的也显示 0.1s，不出现 0.0s。
                        Text.fontColor(theme.p.textDim);
                    }, Text);
                    // ★ 2026-11-03（用户：「台账运行日志里执行时间单位由 ms 改为 s」）：
                    //   控车耗时都是秒级（1.5s / 12.3s），毫秒数读起来费劲。
                    //   保留一位小数，小于 100ms 的也显示 0.1s，不出现 0.0s。
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-11-05（用户：「连接符号的前后去掉空格」）：Row 去掉统一 space，
        //   连接符「·」「:」直接拼进后续文本节点首字符 —— 节点间零间距、符号紧贴两侧文字。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-05：手动条目详情已上移第2行，这里不再重复渲染；自动条目照旧单独一行。
            // ★ 3.06.88：微动的状态已经在第二行合成一句话，不再额外渲染详情行（避免重复）。
            if (e.detail.length > 0 && e.trigger !== '手动' && e.trigger !== '微动') {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(e.detail);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                        Text.width('100%');
                        Text.maxLines(2);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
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
    }
    empty(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.layoutWeight(1);
            Column.justifyContent(FlexAlign.Center);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/ic_tab_trips.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(44);
            Image.height(44);
            Image.fillColor(theme.p.textDim);
            Image.draggable(false);
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('还没有控车记录');
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('每次解锁 / 上锁 / 启动都会在这里留痕，可导出 CSV。');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.textAlign(TextAlign.Center);
            Text.padding({ left: SP.xxl, right: SP.xxl });
        }, Text);
        Text.pop();
        Column.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
