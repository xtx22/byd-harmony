import type common from "@ohos:app.ability.common";
/**
 * UIAbilityContext 持有者。
 *
 * 为什么不让页面各自 `getContext(this)`：
 *  ① 扫码授权 / 日志导出 / CSV 导出 / 图片选择都要 context，但调用点有的在
 *     页面里、有的在非 UI 模块（导出工具、密钥刷新）里；
 *  ② ArkUI V2 组件里 `getContext(this)` 的类型推断在某些位置会退化成 Object，
 *     每个页面各写一次 cast 容易漏判 null。
 * 这里由 AppEntry.onCreate 注入一次，全局只读。
 */
class AppContextImpl {
    private ctx: common.UIAbilityContext | null = null;
    /**
     * ★ 2026-11-03（删 H5 桥）：进程启动时刻（ms）。
     *
     * 原来这枚常量挂在 `native/CarNativeBridge.procStartMs` 上，而设置页「本进程已运行 N 分钟」
     * 要用它 —— 结果一个纯展示用的时间戳把 2000 行 H5 桥接层钉死在工程里。H5 整体移除后
     * 搬到 AppCtx：**模块求值即赋值**（ES 模块是单例，进程第一次 import 的瞬间等于进程启动），
     * 语义与原来完全一致。
     */
    readonly procStartMs: number = Date.now();
    set(ctx: common.UIAbilityContext): void {
        this.ctx = ctx;
    }
    /** 取上下文（未注入时 null，调用方必须判空）。 */
    get(): common.UIAbilityContext | null {
        return this.ctx;
    }
    /** 应用私有文件目录（空串 = 上下文还没就绪）。 */
    filesDir(): string {
        const c: common.UIAbilityContext | null = this.ctx;
        return c === null ? '' : c.filesDir;
    }
    /** 应用缓存目录。 */
    cacheDir(): string {
        const c: common.UIAbilityContext | null = this.ctx;
        return c === null ? '' : c.cacheDir;
    }
}
export const AppCtx: AppContextImpl = new AppContextImpl();
