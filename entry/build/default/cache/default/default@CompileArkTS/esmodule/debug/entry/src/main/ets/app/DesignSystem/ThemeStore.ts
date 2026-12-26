import { DARK, LIGHT } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import type { Palette } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/** 主题模式：深色 / 浅色 / 跟随系统。 */
export type ThemeMode = 'dark' | 'light' | 'system';
/** 主题变更订阅（系统栏等 ArkUI 之外的对象用它刷新）。 */
export type ThemeListener = (p: Palette) => void;
/**
 * 全局主题内核（ArkUI V2 状态）。
 *
 * 为什么用 @ObservedV2 单例而不是层层 @Provide：
 *  车控主题要在页面、弹层、卡片、系统栏四类消费者里同时生效，
 *  V1 的 @Provide/@Consume 需要一条不断层的组件链，弹层一旦挂到 Overlay
 *  就断了；@ObservedV2 全局单例没有这个问题。
 *
 * ⚠ 已知坑（沿用旧版结论）：ConfigurationConstant.ColorMode 的
 *   COLOR_MODE_NOT_SET(0) **不代表深色**，只有 COLOR_MODE_DARK 是深色；
 *   判反了会在系统浅色下解析出一整套深色令牌。
 */
@ObservedV2
export class ThemeStore {
    /** 用户选择：默认跟随系统（设置页可改成固定深/浅）。 */
    @Trace
    mode: ThemeMode = 'system';
    /** 系统当前是否深色（Ability 的 onConfigurationUpdate 里同步）。 */
    @Trace
    systemDark: boolean = true;
    private listeners: ThemeListener[] = [];
    /** 上一次通知出去的模式，避免无变化时刷系统栏。 */
    private lastNotified: string = '';
    /** 当前是否深色（解析后的最终结果）。 */
    get isDark(): boolean {
        if (this.mode === 'dark') {
            return true;
        }
        if (this.mode === 'light') {
            return false;
        }
        return this.systemDark;
    }
    /** 当前配色。页面里 `theme.p.accent` 这样取。 */
    get p(): Palette {
        return this.isDark ? DARK : LIGHT;
    }
    /** 从偏好恢复用户选择（必须在 Preferences.init 之后调用）。 */
    init(): void {
        const saved: string = Preferences.themeMode();
        if (saved === 'dark' || saved === 'light' || saved === 'system') {
            this.mode = saved as ThemeMode;
        }
        Logger.add('[主题] 模式=' + this.mode + '（系统' + (this.systemDark ? '深色' : '浅色') + '）');
    }
    /** 设置页切换主题。 */
    setMode(m: ThemeMode): void {
        if (this.mode === m) {
            return;
        }
        this.mode = m;
        Preferences.setThemeMode(m);
        this.notify();
    }
    /** 系统深浅色变化。 */
    setSystemDark(dark: boolean): void {
        if (this.systemDark === dark) {
            return;
        }
        this.systemDark = dark;
        this.notify();
    }
    /** 订阅主题变化（返回取消订阅函数）。 */
    subscribe(l: ThemeListener): () => void {
        this.listeners.push(l);
        l(this.p);
        return (): void => {
            this.listeners = this.listeners.filter((x: ThemeListener): boolean => x !== l);
        };
    }
    /** 主动广播一次（系统栏初始化后兜底调用）。 */
    refresh(): void {
        this.notify(true);
    }
    private notify(force: boolean = false): void {
        const key: string = (this.isDark ? 'D' : 'L') + this.mode;
        if (!force && key === this.lastNotified) {
            return;
        }
        this.lastNotified = key;
        const p: Palette = this.p;
        for (const l of this.listeners) {
            try {
                l(p);
            }
            catch (e) {
                Logger.add('[主题] 订阅回调异常：' + (e as Error).message);
            }
        }
    }
}
/** 全局唯一主题实例。 */
export const theme: ThemeStore = new ThemeStore();
