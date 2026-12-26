if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import type common from "@ohos:app.ability.common";
import window from "@ohos:window";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { titleGlass } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Material&";
import { Backdrop } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Backdrop&";
import { PageBg } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/PageBg&";
import { SystemBars } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/SystemBarsEx&";
import { AppCtx } from "@normalized:N&&&entry/src/main/ets/app/AppContext&";
import { UiLife } from "@normalized:N&&&entry/src/main/ets/app/UiLife&";
import { Theme } from "@normalized:N&&&entry/src/main/ets/common/Theme&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Router, Routes } from "@normalized:N&&&entry/src/main/ets/app/Router&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { AccountPage } from "@normalized:N&&&entry/src/main/ets/feature/account/AccountPage&";
import { SettingsPage, SettingsNav } from "@normalized:N&&&entry/src/main/ets/feature/settings/SettingsPage&";
import { SettingsSubPage } from "@normalized:N&&&entry/src/main/ets/feature/settings/SettingsPage&";
import { DebugPage } from "@normalized:N&&&entry/src/main/ets/feature/debug/DebugPage&";
import { ClimatePage } from "@normalized:N&&&entry/src/main/ets/feature/climate/ClimatePage&";
import { TripsView } from "@normalized:N&&&entry/src/main/ets/feature/trips/TripsView&";
import { MainTabs, tabsCtl } from "@normalized:N&&&entry/src/main/ets/pages/MainTabs&";
import { SelfHeal, SelfHealHost, SELFHEAL_PROBE_ID } from "@normalized:N&&&entry/src/main/ets/app/SelfHeal&";
/**
 * ★ fix113（用户：「要做」App 内闪屏）：进程级冷启动标记。
 *   Root 是唯一 @Entry，同进程内只会在冷启动时首次挂载 —— 首次挂载显示闪屏后
 *   置 true，此后（理论上不会发生的）Root 重建不再闪第二次。
 */
let bootSplashUsed: boolean = false;
/** 闪屏停留/淡出节奏：650ms 静止 + 350ms 淡出 ≈ 1 秒（与 startWindow 自然衔接）。 */
const SPLASH_HOLD_MS: number = 650;
const SPLASH_FADE_MS: number = 350;
/**
 * ★ 2026-11-11：回前台重建当前 Tab 的延迟。
 *
 * 120ms 的来历：桌面图标 → 应用窗口的转场动画约 300ms（hilog 里
 * `SCBSCS setTranslateX/Y ... reason: startCard` → `onTransitionInactive`）。
 * 取 120ms 是让它落在转场中段：恢复帧（空壳）已经画完，整页 build 不再与
 * 转场动画抢同一帧。再短（0~32ms）仍会撞在同一 vsync 上，等于没挪开。
 */
const FG_REBUILD_DELAY_MS: number = 120;
/**
 * ★ 2026-11-05：一级页标题栏不画系统返回键。
 *
 *   「设置」「账号与授权」「调试与日志」三者都从「我的」直接进入、彼此平级，
 *   标题行左侧不需要那个「‹」（用户前后两次点名要删）。扫码授权、空调、
 *   设置子页都是真正的下一级，必须留可见的返回入口，否则用户只能靠手势退出。
 */
function noBackHeader(name: string): boolean {
    return name === Routes.SETTINGS || name === Routes.ACCOUNT || name === Routes.DEBUG;
}
class Root extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.curTab = 0;
        this.enterA = 1;
        this.enterY = 0;
        this.stack = new NavPathStack();
        this.bootAt = Date.now();
        this.selfHealHost = new SelfHealHost();
        this.splashOn = !bootSplashUsed;
        this.splashA = 1;
        this.bgDropTimer = -1;
        this.fgRebuildTimer = -1;
        this.instantTransition = (from: NavContentInfo, to: NavContentInfo, operation: NavigationOperation): NavigationAnimatedTransition => {
            const anim: NavigationAnimatedTransition = {
                timeout: 600,
                transition: (proxy: NavigationTransitionProxy): void => {
                    proxy.finishTransition();
                },
            };
            return anim;
        };
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.enterA = 1;
        this.enterY = 0;
        this.splashOn = !bootSplashUsed;
        this.splashA = 1;
    }
    /**
     * ★ 2026-11-11（用户：「减少第一帧的绘制量」）：当前 Tab 下标。
     *
     * ⚠ 刻意**不是** @Local —— Root 的 build 里不读它，只在这里的生命周期方法里读。
     *   一旦它变成响应式状态并出现在 build 里，切页 / 回前台重建就会把 Root 全树
     *   （Navigation + Backdrop + PageBg + 悬浮 TabBar + 闪屏）一起标脏。
     *   真值住在 MainTabs 里，通过 tabsCtl.cur() 取。
     */
    private curTab: number;
    /** ★ 2026-10-30：二级页轻微带入动画（淡入 + 上移 14vp，200ms）。 */
    @Local
    enterA: number;
    @Local
    enterY: number;
    /** 二级页栈。 */
    private stack: NavPathStack;
    /** ★ fix100：首屏构建起点（测「进页面 → 首屏可用」耗时，作为卡顿回归指标）。 */
    private bootAt: number;
    /**
     * ★ 2026-11-12（白屏自愈）：注入给 SelfHeal 的两个能力载体。
     * 刻意是普通字段（非 @Local）：它一变就会让 Root 全树重建，
     * 而它整个生命周期只被赋值一次（在 aboutToAppear 里）。
     */
    private selfHealHost: SelfHealHost;
    /**
     * ★ 2026-11-03（appfreeze 复盘）：Tab 懒构建标记 —— **已迁到 MainTabs.ets**。
     *
     *   07:38 主线程卡死 6 秒被杀，栈顶在 skia/rosen_text 的文本对象析构 ——
     *   那一刻正在把 4 个 Tab 的内容树整体重建。进程已在后台保活 5 小时 26 分，
     *   机身热等级 3（降频）+ 系统存储服务拥塞，一帧塞 4 页的布局就顶穿了 6 秒红线。
     *   所以每个 Tab 的内容只在"第一次访问"时才构建，进后台时再把非当前 Tab 的标记清掉。
     *
     * ★ 2026-11-11（用户：「减少第一帧的绘制量」）：这些标记与 tabSel 一起搬进了
     *   MainTabs。它们住在 Root 时的代价很具体：回前台 `ensureTab` 一写 vBle，
     *   Root 整棵树重新 build + diff，而 Root 底下是全屏渐变 / 全屏背景图 /
     *   实时 backdropBlur 的悬浮 TabBar —— 全都在最贵的那一帧里白跑一遍。
     *   现在 Root 只通过 tabsCtl（普通对象上的闭包，非响应式）喊一声，脏标记只落在内容区。
     */
    // ── ★ fix113：App 内首帧闪屏（完整还原启动图：渐变底 + BYD + HarmonyOS 字样）──
    //   系统 startWindow 只支持纯色+图标，图底部的蓝色渐变和「HarmonyOS」字样呈现
    //   不了，这里在首帧上面盖一层全屏图，停 ~0.65s 后淡出交出主页。
    /** 闪屏层是否还挂载（淡出动画结束后卸载，节点销毁动画随之终结）。 */
    @Local
    splashOn: boolean;
    /** 闪屏层透明度（1 → 0 淡出）。 */
    @Local
    splashA: number;
    // ★ 22:52 撤销 `@Local fgBare`：骨架不需要独立状态。
    //   回前台时当前 Tab 的 vXxx 早已被 scheduleBgCurrentTabDrop 置 false，
    //   `if (vXxx) 内容 else 骨架` 本身就覆盖了裸帧期。多一个 @Local 反而让
    //   **onForeground 那拍多触发一次 Root 全树 rebuild**（Navigation + Tabs +
    //   Backdrop + PageBg + glassTabBar 全部重新 diff），而 22:48 实测证明
    //   这一拍正是系统解锁动画期 vsync 缺失的窗口，任何多余的重绘都要付 4 秒的账。
    //   现在回前台首帧零状态写入，只有 120ms 后 ensureTab 那一次 rebuild。
    aboutToAppear(): void {
        this.bootAt = Date.now();
        Router.bind(this.stack);
        // 状态中心订阅内核（幂等）：标题栏车名与各页数据都靠它
        store.init();
        // ★ fix113：排闪屏退场。只在冷启动首次挂载时排；后台被节流时由回前台钩子兜底。
        if (this.splashOn) {
            bootSplashUsed = true;
            setTimeout((): void => {
                this.getUIContext().animateTo({ duration: SPLASH_FADE_MS, curve: Curve.EaseOut }, (): void => {
                    this.splashA = 0;
                });
                setTimeout((): void => {
                    this.splashOn = false;
                }, SPLASH_FADE_MS + 20);
            }, SPLASH_HOLD_MS);
        }
        // ★ 2026-11-01（移植接线）：以下原本在 MainAbility.ts 里做，但 .ts 文件禁止
        //   import .ets（编译错 10605999），全部移到这个首屏 aboutToAppear——
        //   时机仍然正确：页面构建前、loadContent 之后。
        // 全局上下文（扫码授权 / 日志导出 / CSV 导出 / 图片选择等非 UI 模块要用）
        AppCtx.set(getContext(this) as common.UIAbilityContext);
        // 从偏好恢复用户主题选择（必须先于任何 UI 构建，否则首帧是白的）
        theme.init();
        // 跟随系统深浅色：MainAbility.syncSystemColorMode → Theme.setSystemDark →
        // 这个钩子转喂原生 DesignSystem 主题仓（注册即回放当前值）
        Theme.setSysDarkHook((dark: boolean): void => {
            theme.setSystemDark(dark);
        });
        // 系统栏绑定（配色 + 避让区测量；内部不再做全屏布局，见 SystemBarsEx 注释）
        window.getLastWindow(getContext(this)).then((w: window.Window): void => {
            SystemBars.attach(w);
        }).catch((e: Error): void => {
            Logger.add('[系统栏] 主窗口绑定失败：' + e.message);
        });
        // ★ 2026-11-03（appfreeze）：前后台钩子。进后台时丢掉非当前 Tab 的 UI 树，
        //   回前台只重建当前这一页（详见字段 vHome/vBle/vTrips/vMine 的注释）。
        // ★ 2026-11-08（用户：「APP 在后台早上切回首页时被卡掉，点 TAB 栏卡主」）：
        //   光放掉非当前 Tab 不够 —— **当前 Tab**（首页）在后台挂 5~6 小时，守护每轮
        //   pushState 都把它的组件持续标脏，回前台那一帧要「surface 重建 + 整夜积压
        //   脏组件全量重布局」一次算清，实测顶穿 6s 被系统 AppFreeze 杀进程
        //   （11-07 08:06 卡 5366ms；11-08 09:00 直接卡死 → 被杀 → 冷重启）。
        //   对策两条：① 后台连当前 Tab 也释放（延迟 1.5s，给任务切换器快照留时间，
        //   提前回前台则取消）；② 状态闸门后台关闭（@Trace 零写入，见 AppStore.closeGate）。
        UiLife.setHooks((): void => {
            this.dropInactiveTabs();
            store.closeGate();
            this.scheduleBgCurrentTabDrop();
            // ★ 2026-11-11：回前台那次还没开工的重建，一进后台就撤掉（后台不该建页）
            this.cancelFgRebuild();
            // ★ 2026-11-12：自愈守卫歇工 —— 后台定时器被节流，此时的拍间隔毫无意义
            SelfHeal.onAppBg();
        }, (): void => {
            // 先取消「释放当前 Tab」的定时器（早回来，页面还挂着，不能拆）
            this.cancelBgCurrentTabDrop();
            // ★ fix113：闪屏兜底 —— 若进程在后台被拉起（定时器被节流，闪屏定格在满透明度），
            //   回前台的瞬间直接撤掉，绝不让闪屏把主页挡住。
            if (this.splashOn) {
                this.splashOn = false;
            }
            // ★ 2026-11-11（22:09 THREAD_BLOCK_6S → 被杀重启，用户：「卡在tab，闪退」）：
            //   **重建当前 Tab 从 onForeground 的同步链里挪走**，延后两帧再做。
            //   现场证据（hilog 22:09:36~47）：
            //     · 22:09:36.407 桌面点图标 → 36.442 onForeground（启动动画开始）；
            //     · 主线程 ~37.8 起被堵 6s+，其间渲染层连续申请
            //       229MB → 308MB → 458MB → 593MB 的窗口缓冲（尺寸比例恒等于屏幕）；
            //     · 22:09:41 判 THREAD_BLOCK_3S、44.8 判 6S、47.5 系统 kill。
            //   旧写法在 onForeground 里立刻 ensureTab → 整页（BleView 2500 行 + Canvas +
            //   一堆 Slider/Toggle/Text）在**恢复帧**里一次性 build + 布局，正好压在
            //   桌面图标转场动画上：文字/绘制对象同一帧全量重建（与 11-03 07:38 那次
            //   SkString/TextStyle 析构卡死同源）。
            //   现在改成：先让空壳恢复帧落地，120ms 后再建内容（用户看到的是
            //   「骨架占位」而不是闪退）；建完再 openGate 放车况，避免建页途中又插一帧刷新。
            // ★ 22:24 更正：原注释写的「机身低电（17%）放大了这次卡顿」是错的 ——
            //   用户指出电量全程 >50%，复核 hilog 确为 `22:08:45 level:51`、
            //   `22:09:26 stateCharge:CHARGING, capacity:51`（崩溃前 10 秒刚插上充电线），
            //   且 `PsiHandlerInner level:0` 说明内存不紧张、LowMemoryKill 从未杀过本进程。
            //   所以这次纯属「转场动画期做重活」本身够重，与电量/内存无关。
            this.scheduleFgRebuild();
            // ★ 3.06.13（对齐安卓 visibilitychange）：回前台立刻重查一次「云端登录失效」，
            //   不等 30s 那一拍（后台定时器会被系统压住，不然提示条要慢半分钟才出）。
            tabsCtl.refreshCloud();
            // ★ 2026-11-12：回前台重置自愈心跳（否则第一拍会把后台节流的几分钟误判成冻醒），
            //   并给 3 秒宽限 —— 上面这次重建要 120ms 才开工，别一回来就判内容区空白。
            SelfHeal.onAppFg();
        });
        // ★ 2026-11-12（用户：「把白屏自愈（≤3 次重载）移植过来」）：
        //   起看门狗。2 秒一拍：首帧 8 秒红线 / 相邻拍 > 60 秒判冻醒 /
        //   每 10 秒探一次内容区是否真的画出来了。详见 SelfHeal.ts 文件头。
        //   ⚠ 必须在 onAppear 之前 start：冷启动首帧的红线从这一刻开始计。
        this.selfHealHost.probe = (): boolean => this.probeUiAlive();
        this.selfHealHost.reload = (reason: string, last: boolean): void => {
            this.reloadUi(reason, last);
        };
        SelfHeal.start(this.selfHealHost);
    }
    /**
     * ★ 2026-11-12（白屏自愈）：内容区活性探测 —— 旧线「DOM 探测」的 ArkTS 等价物。
     *
     * 两道判据，缺一不可：
     *   ① 探针节点的尺寸：`getRectangleById` 查 MainTabs 根 Stack。查不到（节点没挂上）
     *      会抛异常 → 按空白处理；宽或高为 0 也算空白（有节点但没排版，比如外层尺寸塌了）。
     *   ② 当前 Tab 的内容树是否真的构建了：后台深释放后 vXxx 是 false，页面上只剩
     *      fgSkeleton 骨架 —— 这种情况下 ① 是正常的（骨架有尺寸有底色），
     *      但用户看到的仍然是"空页面"，所以必须叠这条状态判据。
     */
    private probeUiAlive(): boolean {
        try {
            const info = this.getUIContext().getComponentUtils().getRectangleById(SELFHEAL_PROBE_ID);
            if (info.size.width <= 0 || info.size.height <= 0) {
                Logger.add('[白屏自愈] 探针尺寸异常：' + info.size.width + '×' + info.size.height);
                return false;
            }
        }
        catch (e) {
            // 节点不存在 / 未挂载 / 查询被拒 —— 与旧线 runJavaScript 抛错同样处理
            return false;
        }
        if (!tabsCtl.built(tabsCtl.cur())) {
            return false;
        }
        return true;
    }
    /**
     * ★ 2026-11-12（白屏自愈）：重载动作 —— 旧线 `controller.refresh()` 的等价物。
     *
     * 分两级（旧线只有一级 refresh，这里因为 ArkTS 没有页面级 reload 才拆开）：
     *   · 第 1、2 次：清二级页栈（白屏时很可能卡在一个渲染失败的二级页）+
     *     卸载/重建当前 Tab 的内容树。轻、只动内容区，外壳（背景/导航/悬浮 Tab）不重建。
     *   · 第 3 次（last）：前两次都没救回来，说明问题在更上层 —— 整页 replaceUrl。
     *     等价旧线"重新加载整个 WebView"。闪屏不会重放：bootSplashUsed 已是 true。
     */
    private reloadUi(reason: string, last: boolean): void {
        if (last) {
            this.reloadWholePage(reason);
            return;
        }
        Router.home();
        tabsCtl.rebuildAll();
    }
    /** 整页重载（末次手段）。失败就退回轻量重建，绝不让页面停在"什么都没发生"。 */
    private reloadWholePage(reason: string): void {
        Logger.add('[白屏自愈] 整页重载：' + reason);
        try {
            this.getUIContext().getRouter().replaceUrl({ url: 'pages/Root' }).catch((e: Error): void => {
                Logger.add('[白屏自愈] 整页重载失败：' + e.message + ' → 退回重建内容区');
                Router.home();
                tabsCtl.rebuildAll();
            });
        }
        catch (e) {
            Logger.add('[白屏自愈] 整页重载抛错：' + (e as Error).message + ' → 退回重建内容区');
            Router.home();
            tabsCtl.rebuildAll();
        }
    }
    /**
     * ★ 2026-11-12（白屏自愈）：撤守卫。
     *
     * 传给 SelfHeal.stop 的是**本实例**的 host —— 整页 replaceUrl 时新旧实例的
     * 生命周期先后不可控，旧实例的清理不能把新实例刚起的定时器杀掉（见 SelfHeal.stop）。
     */
    aboutToDisappear(): void {
        SelfHeal.stop(this.selfHealHost);
    }
    // ── ★ 2026-11-08：后台释放当前 Tab（防回前台恢复帧过重被 AppFreeze 杀）──
    /** 延迟释放当前 Tab 的定时器（-1 = 未排）。 */
    private bgDropTimer: number;
    /** ★ 2026-11-11：回前台重建当前 Tab 的延迟定时器（-1 = 未排）。 */
    private fgRebuildTimer: number;
    /**
     * ★ 2026-11-11：回前台重建当前 Tab（延后 120ms，避开桌面转场的恢复帧）。
     *
     * 为什么是 120ms 而不是 0：0ms 的定时器仍在同一个 vsync 里跑，等于没挪开；
     * 120ms ≈ 桌面图标转场动画（约 300ms）进行到中段，此时恢复帧（空壳 + 背景 +
     * TabBar）已经画完，重活落在一个普通帧上，不再和转场叠加。
     * 代价是回前台的头 120ms 内容区是空的（背景与悬浮 Tab 都在，视觉上是"还没刷出来"）。
     */
    private scheduleFgRebuild(): void {
        this.cancelFgRebuild();
        // ⚠ 这里刻意**不写任何状态**：回前台首帧只该做最便宜的事。
        //   22:48 实测（双击唤醒 → 解锁动画期 vsync 缺失 3s）表明，onForeground 那拍
        //   多写一个 @Local 就等于多一次 Root 全树 rebuild，代价被放大到秒级。
        const t0: number = Date.now();
        this.fgRebuildTimer = setTimeout((): void => {
            this.fgRebuildTimer = -1;
            const idx: number = tabsCtl.cur();
            this.ensureTab(idx);
            // ★ 3.06.10（用户：「后台切回来主界面，切换页面时闪黑块」）：
            //   当前页已重建完，趁空闲把其余三页错开预热（400/800/1200ms）。
            //   不做这一步的话，回后台时被丢掉的页在切过去那一瞬间只有暗色骨架
            //   —— 用户看到的就是"闪一下黑块"。
            tabsCtl.prewarm(idx);
            // 页面重建完再放行攒下的最新车况快照（openGate 内部已推到下一拍）
            store.openGate();
            // 再量一次「重建到底占了主线程多久」——下次复发能直接看这条。
            // ⚠ 不能在本拍直接 `Date.now()-t1`：ArkUI 的 build/布局在下一个 vsync 里做，
            //   本拍测出来永远是 0~1ms（第一批实测就踩了）。改成挂一个 150ms 的定时器，
            //   量它**迟到多少** —— 主线程被布局占着时它就推后，迟到量≈重建占用。
            const t1: number = Date.now();
            setTimeout((): void => {
                const late: number = Date.now() - t1 - 150;
                Logger.add('[UI] 回前台重建 Tab ' + idx + '：延后 ' + (t1 - t0) + 'ms 开工，' +
                    '重建期间主线程迟到 ' + (late < 0 ? 0 : late) + 'ms');
                if (late >= 500) {
                    Logger.add('[卡顿] 回前台重建 Tab ' + idx + ' 占用主线程约 ' + late +
                        'ms（≥500ms 记为异常，见 11-11 22:09 闪退复盘）');
                }
            }, 150);
        }, FG_REBUILD_DELAY_MS);
    }
    /** 回前台时若又切了 Tab / 又进后台，撤掉还没执行的重建（用最新的 tabSel 重建）。 */
    private cancelFgRebuild(): void {
        if (this.fgRebuildTimer >= 0) {
            clearTimeout(this.fgRebuildTimer);
            this.fgRebuildTimer = -1;
        }
    }
    /** 进后台 1.5s 后把当前 Tab 的内容树也丢掉；期间回前台会取消（快照已拍完）。 */
    private scheduleBgCurrentTabDrop(): void {
        this.cancelBgCurrentTabDrop();
        this.bgDropTimer = setTimeout((): void => {
            this.bgDropTimer = -1;
            // ★ 2026-11-11：具体拆哪一页交给内容区自己判断（日志也在 MainTabs 里打）
            tabsCtl.dropOne(tabsCtl.cur());
        }, 1500);
    }
    /** 回前台时取消尚未执行的「释放当前 Tab」（页面还活着，不能拆）。 */
    private cancelBgCurrentTabDrop(): void {
        if (this.bgDropTimer !== -1) {
            clearTimeout(this.bgDropTimer);
            this.bgDropTimer = -1;
        }
    }
    /**
     * ★ 2026-11-03：进后台时丢弃**非当前 Tab** 的构建标记。
     *   只丢弃、不主动清数据 —— 各页的 aboutToAppear/aboutToDisappear 都是成对的
     *   （BleView startScope/stopScope、TripsView watch/unwatch），重建安全。
     */
    private dropInactiveTabs(): void {
        tabsCtl.dropOthers(tabsCtl.cur());
    }
    /**
     * 确保第 i 个 Tab 的内容已构建（切换前调用，避免出现空白帧）。
     *
     * ★ 2026-11-11：真正的标记住在 MainTabs 里，这里只是转发 ——
     *   写在 Root 的话，一次 ensureTab 就把整个外壳（两层全屏背景 + Navigation +
     *   实时模糊的悬浮 TabBar）拖进同一帧的 build + diff。
     */
    private ensureTab(i: number): void {
        tabsCtl.ensure(i);
    }
    // ★ 2026-11-11：回前台骨架（fgSkeleton）与底部 Tab 胶囊（glassTabBar / glassTab）
    //   已随内容区一起迁到 `MainTabs.ets` —— 它们只被 TabContent 与内容区自身使用，
    //   留在 Root 只会让这些节点跟着 Root 的每一次 build 重新求值。
    //   顺带删掉早已无人引用的 tabItem（glassTab 才是实际在用的那套）。
    /** 二级页工厂。 */
    pageMap(name: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            NavDestination.create(() => {
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                    //   转场本身是瞬切的，靠这一下把生硬感化掉。
                    //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                    Column.create();
                    // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                    //   转场本身是瞬切的，靠这一下把生硬感化掉。
                    //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                    Column.width('100%');
                    // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                    //   转场本身是瞬切的，靠这一下把生硬感化掉。
                    //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                    Column.height('100%');
                    // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                    //   转场本身是瞬切的，靠这一下把生硬感化掉。
                    //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                    Column.opacity(this.enterA);
                    // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                    //   转场本身是瞬切的，靠这一下把生硬感化掉。
                    //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                    Column.translate({ y: this.enterY });
                }, Column);
                this.observeComponentCreation2((elmtId, isInitialRender) => {
                    If.create();
                    if (name === Routes.ACCOUNT) {
                        this.ifElseBranchUpdateFunction(0, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new AccountPage(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 410, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "AccountPage" });
                            }
                        });
                    }
                    else if (name === Routes.SETTINGS) {
                        this.ifElseBranchUpdateFunction(1, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new SettingsPage(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 412, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "SettingsPage" });
                            }
                        });
                    }
                    else if (name === Routes.SETTINGS_SUB) {
                        this.ifElseBranchUpdateFunction(2, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new SettingsSubPage(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 414, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "SettingsSubPage" });
                            }
                        });
                    }
                    else if (name === Routes.DEBUG) {
                        this.ifElseBranchUpdateFunction(3, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new DebugPage(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 416, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "DebugPage" });
                            }
                        });
                    }
                    else if (name === Routes.CLIMATE) {
                        this.ifElseBranchUpdateFunction(4, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new ClimatePage(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 418, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "ClimatePage" });
                            }
                        });
                    }
                    else if (name === Routes.TRIPS) {
                        this.ifElseBranchUpdateFunction(5, () => {
                            {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    if (isInitialRender) {
                                        let componentCall = new TripsView(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 420, col: 11 });
                                        ViewV2.create(componentCall);
                                        let paramsLambda = () => {
                                            return {};
                                        };
                                        componentCall.paramsGenerator_ = paramsLambda;
                                    }
                                    else {
                                        this.updateStateVarsOfChildByElmtId(elmtId, {});
                                    }
                                }, { name: "TripsView" });
                            }
                        });
                    }
                    else {
                        this.ifElseBranchUpdateFunction(6, () => {
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Column.create({ space: SP.xs });
                                Column.width('100%');
                                Column.height('100%');
                                Column.justifyContent(FlexAlign.Center);
                                Column.backgroundColor(Color.Transparent);
                            }, Column);
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Text.create('页面不存在');
                                Text.fontSize(FS.body);
                                Text.fontColor(theme.p.textDim);
                            }, Text);
                            Text.pop();
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Text.create(name);
                                Text.fontSize(FS.cap);
                                Text.fontColor(theme.p.textDim);
                            }, Text);
                            Text.pop();
                            Column.pop();
                        });
                    }
                }, If);
                If.pop();
                // ★ 2026-10-30：二级页「轻微带入」——出现时淡入 + 上移 14vp（200ms），
                //   转场本身是瞬切的，靠这一下把生硬感化掉。
                //   ⚠ 这里只能放页面内容：背景层已提到根 Stack，放进这个 Column 会把内容挤出屏幕。
                Column.pop();
            }, { moduleName: "entry", pagePath: "entry/src/main/ets/pages/Root" });
            NavDestination.onWillAppear((): void => {
                this.enterA = 0;
                this.enterY = 14;
            });
            NavDestination.onAppear((): void => {
                this.getUIContext().animateTo({ duration: 200, curve: Curve.FastOutSlowIn }, (): void => {
                    this.enterA = 1;
                    this.enterY = 0;
                });
            });
            NavDestination.title({ builder: () => {
                    this.navTitle.call(this, name);
                } });
            NavDestination.hideBackButton(noBackHeader(name));
            NavDestination.hideTitleBar(name === Routes.SETTINGS_SUB);
            NavDestination.backgroundColor(Color.Transparent);
            NavDestination.systemMaterial(titleGlass(theme.p.glow));
        }, NavDestination);
        NavDestination.pop();
    }
    /**
     * 二级页标题。
     * ⚠ 同标题栏：不能用 `.title('文本')`，系统默认黑字在深色材质上几乎不可见。
     */
    navTitle(name: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.height(44);
            Row.alignItems(VerticalAlign.Center);
            Row.padding({ left: noBackHeader(name) ? SP.page : 0 });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.titleOf(name));
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        Row.pop();
    }
    private titleOf(name: string): string {
        if (name === 'account') {
            return '账号与授权';
        }
        if (name === 'settings') {
            return '设置';
        }
        if (name === 'settings_sub') {
            // ★ 2026-11-01：设置分类二级页标题随当前分类走
            return SettingsNav.title();
        }
        if (name === 'debug') {
            return '调试与日志';
        }
        if (name === 'trips') {
            return '控车台账';
        }
        if (name === 'climate') {
            return '空调';
        }
        return name;
    }
    /**
     * 自定义标题栏。
     * ⚠ 不能用 `.title('文本')`：标题文字会走系统默认色（黑），
     *   在深色材质上几乎看不见（P1 真机截图已复现）。这里显式给主题色。
     */
    titleBar(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(44);
            Row.padding({ left: SP.xs });
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.title());
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /** 二级页转场：不做系统滑入动画，直接切（用户要求「点了立马出来」）。 */
    private instantTransition;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.create({ alignContent: Alignment.Bottom });
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.width('100%');
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.height('100%');
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.backgroundColor(theme.p.bg);
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.onAppear((): void => {
                Logger.add('[首帧] 首屏挂载完成 ' + (Date.now() - this.bootAt) + 'ms');
                // ★ 2026-11-12：告诉自愈守卫「首帧已落地」—— 8 秒红线从此不再检查。
                //   放在这里而不是 build 里：onAppear 才是"节点真的挂到树上"的时刻。
                SelfHeal.markLoaded();
                setTimeout((): void => {
                    store.openGate();
                }, 0);
            });
            // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
            // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
            // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
            Stack.expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
        }, Stack);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new Backdrop(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 556, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {};
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {});
                }
            }, { name: "Backdrop" });
        }
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ 2026-10-30：背景层铺在**根 Stack**里（Navigation 之外），
                    //   这样状态栏那条也能盖到（全屏布局后状态栏区域也需要背景）；
                    //   二级页是透明的，自然也共用这一层，不必再在 pageMap 里复制。
                    PageBg(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 560, col: 7 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {};
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {});
                }
            }, { name: "PageBg" });
        }
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Navigation.create(this.stack, { moduleName: "entry", pagePath: "entry/src/main/ets/pages/Root", isUserCreateStack: true });
            Navigation.hideTitleBar(true);
            Navigation.titleMode(NavigationTitleMode.Mini);
            Navigation.hideBackButton(true);
            Navigation.mode(NavigationMode.Stack);
            Navigation.navDestination({ builder: this.pageMap.bind(this) });
            Navigation.customNavContentTransition(this.instantTransition);
            Navigation.backgroundColor(Color.Transparent);
            Navigation.systemMaterial(titleGlass(theme.p.glow));
            Navigation.padding({ top: Math.max(SystemBars.topInset(), px2vp(140)) });
        }, Navigation);
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ 悬浮 Tab 必须放在 Navigation **内层**：
                    //   放外层时它会把二级页（设置/调试/台账详情）也盖住，
                    //   而 NavDestination 是在 Navigation 内压栈的，放里面就天然被二级页盖掉。
                    //   （这个「内层 Stack + Tabs + glassTabBar」的结构现在整段住在 MainTabs 里，
                    //    层级关系一分没变，只是换成独立子组件。）
                    //
                    // ★ 2026-11-11（用户：「减少第一帧的绘制量」）：内容区拆成独立组件。
                    //   为什么必须拆：tabSel 与 4 个 vXxx 标记原来都是 Root 的 @Local，
                    //   回前台 ensureTab 写一个 vBle，Root 的 build 就要整体重跑 —— 连带
                    //   Backdrop（全屏渐变）/ PageBg（全屏背景图）/ 悬浮 TabBar（实时
                    //   backdropBlur）全部重新求值，而这三样在最贵的那一帧里其实一点没变。
                    //   拆开后脏标记只落在内容区，外壳一个节点都不动。
                    MainTabs(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/pages/Root.ets", line: 574, col: 9 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {};
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {});
                }
            }, { name: "MainTabs" });
        }
        Navigation.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ fix113：闪屏层压在根 Stack 最顶上（最后一个孩子天然盖住 Navigation，
            //   二级页也盖住 —— 冷启动那一秒内点不到任何东西，符合启动屏语义）。
            if (this.splashOn) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.bootSplash.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // 背景环境层在最底下：沉浸材质要有"身后的内容"才看得出效果，
        // 铺一块纯黑底时 NavBar/TabBar 设了 systemMaterial 也是白设。
        // ★ 2026-10-30：底部改成自绘「悬浮玻璃胶囊」，系统 TabBar 整个隐藏（barHeight 0）。
        Stack.pop();
    }
    /**
     * ★ fix113：App 内首帧闪屏 —— 全屏显示 splash_boot.png（与本机分辨率 1:1 的
     *   1316×2832 原图，含渐变底/BYD logo/HarmonyOS 字样），停留后整体淡出。
     *   · Cover 铺满：其他比例机型只会裁边，构图不变形；
     *   · expandSafeArea 盖进状态栏/手势条区域（图顶/图底都是深色，无违和）；
     *   · hitTestBehavior=Block：闪屏在场时挡掉下层一切点击；
     *   · 一次性动画（1→0 后整个节点卸载），不存在 fix106 担心的常驻重绘负担。
     */
    bootSplash(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width('100%');
            Column.height('100%');
            Column.opacity(this.splashA);
            Column.hitTestBehavior(HitTestMode.Block);
            Column.expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['splash_boot.png'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width('100%');
            Image.height('100%');
            Image.objectFit(ImageFit.Cover);
            Image.draggable(false);
        }, Image);
        Column.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
    static getEntryName(): string {
        return "Root";
    }
}
registerNamedRoute(() => new Root(undefined, {}), "", { bundleName: "com.tangl.car.hmos", moduleName: "entry", pagePath: "pages/Root", pageFullPath: "entry/src/main/ets/pages/Root", integratedHsp: "false", moduleType: "followWithHap" });
