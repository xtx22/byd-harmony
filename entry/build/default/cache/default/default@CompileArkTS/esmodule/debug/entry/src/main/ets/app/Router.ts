/**
 * 路由表与导航门面。
 *
 * 设计：主界面是 4 个 Tab（车辆 / 蓝牙 / 台账 / 我的），二级页一律走
 * Navigation 的 NavPathStack（这样才有系统返回手势、共享元素转场，
 * 也才落进鸿蒙 7 沉浸光感允许的容器里）。
 *
 * 为什么要 Router 单例而不是层层传 NavPathStack：
 *  深度 3 层的页面（如 我的 → 设置 → 采样调整）如果每层都要接一个 stack 参数，
 *  每加一个页面就要改一串构造函数；这里由 Shell 在 aboutToAppear 时 bind 一次。
 */
/** 二级页路由名（与 Shell 里的 case 一一对应）。 */
export class Routes {
    static readonly ACCOUNT: string = 'account';
    static readonly SETTINGS: string = 'settings';
    /** ★ 2026-11-01：设置分类二级页（现仅「权限与保活」；原「数据与回执」2026-11-03 删除）。 */
    static readonly SETTINGS_SUB: string = 'settings_sub';
    static readonly DEBUG: string = 'debug';
    static readonly TRIPS: string = 'trips';
    static readonly CLIMATE: string = 'climate';
}
class RouterImpl {
    private stack: NavPathStack | null = null;
    /** Shell 启动时绑定（只绑一次）。 */
    bind(s: NavPathStack): void {
        this.stack = s;
    }
    /** 是否已有可用导航栈（供页面判断能不能 push，避免空栈崩溃）。 */
    ready(): boolean {
        return this.stack !== null;
    }
    /** 打开二级页。 */
    push(name: string, param: Object | null = null): void {
        const s: NavPathStack | null = this.stack;
        if (s === null) {
            return;
        }
        s.pushPathByName(name, param);
    }
    /** 返回上一页。 */
    back(): void {
        const s: NavPathStack | null = this.stack;
        if (s !== null && s.size() > 0) {
            s.pop();
        }
    }
    /** 清空到根（回到 Tab 主页）。 */
    home(): void {
        const s: NavPathStack | null = this.stack;
        if (s !== null) {
            s.clear();
        }
    }
}
export const Router: RouterImpl = new RouterImpl();
