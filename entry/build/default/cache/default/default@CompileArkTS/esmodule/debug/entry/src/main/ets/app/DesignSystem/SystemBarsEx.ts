import window from "@ohos:window";
import type { Palette } from './Tokens';
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 系统栏（状态栏 / 导航栏）适配。
 *
 * 重写自旧的 common/SystemBars.ts，行为等价、接口更窄：只做三件事
 *  1. 把窗口内容铺满整屏（避免深色页面底部露出一条白带）；
 *  2. 按主题给状态栏 / 导航栏下发配色（深底亮图标、浅底暗图标）；
 *  3. 量出状态栏 / 小白条的真实高度交给页面补内边距（全屏模式下系统不再自动避让）。
 *
 * ⚠ 换算坑：getWindowAvoidArea 给的是 **px**，布局用 **vp**，必须 px2vp()；
 *   px2vp 是 ArkUI 全局函数，不在 @kit.ArkUI 的导出里。
 * ⚠ 避让区取法：手势导航机型上 TYPE_SYSTEM 的 bottomRect 恒为 0，
 *   必须再取 TYPE_NAVIGATION_INDICATOR，否则 Tab 栏会贴住小白条。
 */
class SystemBarsImpl {
    private win: window.Window | null = null;
    private unsub: (() => void) | null = null;
    private lastApplied: string = '';
    private topPx: number = 0;
    private bottomPx: number = 0;
    /** 状态栏高度（vp）。 */
    topInset(): number {
        return px2vp(this.topPx);
    }
    /** 底部小白条高度（vp）。 */
    bottomInset(): number {
        return px2vp(this.bottomPx);
    }
    /** 绑定主窗口并开始跟随主题。 */
    attach(w: window.Window): void {
        this.win = w;
        if (this.unsub === null) {
            this.unsub = theme.subscribe((p: Palette): void => {
                this.apply(p);
            });
        }
        this.apply(theme.p);
        this.measure();
        try {
            w.on('avoidAreaChange', (): void => {
                this.measure();
            });
        }
        catch (e) {
            Logger.add('[系统栏] 避让区监听失败：' + (e as Error).message);
        }
        // ⚠ 不用 setWindowLayoutFullScreen(true)：旧版为了消掉底部白带开了全屏，
        //   代价是页面要自己补状态栏内边距、刘海机型容易重叠。新版直接把
        //   navigationBarColor 刷成页面底色 + 系统默认避让，视觉一致且没有布局风险；
        //   真需要贴边（P6 光感沉浸）时再改成全屏 + 页面补 inset（接口已留在下面）。
    }
    /** 页面根容器 onAreaChange 时也可手动刷新一次。 */
    refresh(): void {
        this.apply(theme.p);
        this.measure();
    }
    private measure(): void {
        const w = this.win;
        if (w === null) {
            return;
        }
        try {
            const area = w.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
            let bottom: number = area.bottomRect.height;
            if (bottom <= 0) {
                try {
                    bottom = w.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR).bottomRect.height;
                }
                catch (e2) {
                    Logger.add('[系统栏] 取导航指示条失败：' + (e2 as Error).message);
                }
            }
            this.topPx = area.topRect.height;
            this.bottomPx = bottom;
        }
        catch (e) {
            Logger.add('[系统栏] 取避让区失败：' + (e as Error).message);
        }
    }
    private apply(p: Palette): void {
        const w = this.win;
        if (w === null) {
            return;
        }
        const key: string = p.bg + '|' + p.text;
        if (key === this.lastApplied) {
            return;
        }
        this.lastApplied = key;
        try {
            const props: window.SystemBarProperties = {
                // 状态栏保持透明：与页面融合，且已由页面补内边距，不重叠
                statusBarColor: '#00000000',
                // ★ 2026-10-30：导航条也透明 —— 原来刷成 p.bg（不透明深色），
                //   小白条那条会形成一道**死黑的横带**，接不上背景虚化层。
                //   透明后由页面背景直接铺过去（Root 已 expandSafeArea 到屏幕最下沿）。
                navigationBarColor: '#00000000',
                statusBarContentColor: p.text,
                navigationBarContentColor: p.text,
            };
            w.setWindowSystemBarProperties(props);
            // ★ 2026-10-30（用户：「最下面还有一条黑边」）：
            //   只把 navigationBarColor 刷透明没用——那条会露出**窗口底色**（纯色），
            //   接不上页面的虚化背景。这里直接把导航栏隐藏，让内容/背景铺到屏幕最下沿
            //   （底部手势上滑仍然可用），状态栏保留。
            // ★ 2026-10-30：全屏布局 —— 让页面内容（含背景）真正铺到屏幕最下沿。
            //   不加它时底部那一条永远是「窗口底色」纯色，和背景的虚化层接不上（用户说的黑边）。
            //   页面侧由 Root 用 topInset/bottomInset 补内边距，避免内容和状态栏/小白条重叠。
            try {
                w.setWindowLayoutFullScreen(true);
            }
            catch (e4) {
                Logger.add('[系统栏] 全屏布局失败：' + (e4 as Error).message);
            }
            try {
                w.setWindowSystemBarEnable(['status']);
            }
            catch (e3) {
                Logger.add('[系统栏] 隐藏导航栏失败：' + (e3 as Error).message);
            }
            // 窗口底色：状态栏设成透明后，露出的是**窗口**底色而不是页面底色；
            // 页面铺不到状态栏的区域（安全区外）就会露出系统默认浅色 → 顶上一道白边。
            w.setWindowBackgroundColor(p.bg);
        }
        catch (e) {
            Logger.add('[系统栏] 下发配色失败：' + (e as Error).message);
        }
    }
}
export const SystemBars: SystemBarsImpl = new SystemBarsImpl();
