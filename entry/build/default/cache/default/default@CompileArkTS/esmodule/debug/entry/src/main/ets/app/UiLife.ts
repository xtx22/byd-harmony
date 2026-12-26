/**
 * 前后台生命周期钩子（纯 .ts，MainAbility.ts 侧发事件，.ets 侧注册）。
 *
 * ★ 为什么需要这一层：MainAbility 是 .ts，按 ArkTS 规则**不能 import .ets**
 *   （编译错 10605999），反过来 .ets 可以 import .ts。所以把"发事件"放在 .ts，
 *   Root 注册回调即可拿到前后台时机。
 *
 * ★ 为什么 Root 需要知道"刚进后台"（2026-11-03 appfreeze 复盘）：
 *   07:38 那次 THREAD_BLOCK_6S，主线程卡死在 libskia_canvaskit(SkString::~SkString)
 *   → librosen_text(skia::textlayout::TextStyle::~TextStyle)，即**大量文本对象
 *   在同一帧销毁/重建**。进程已连续后台保活 5 小时 26 分，回前台时 4 个 Tab
 *   的内容树全部要重新布局（约 135 个 Text + 台账最多 200 行），叠加机身
 *   热等级 3 降频与系统存储服务拥塞，布局被放大到 6 秒以上 → 系统判卡死强杀。
 *
 *   对策：进后台时把**非当前 Tab** 的构建标记清掉（只留当前页在树上），
 *   回前台只需重建成 1 个 Tab 的内容，把那一帧的工作量压到原来的 1/4。
 *   用户切到别的 Tab 时再按需重建（一次性，几十个节点，正常交互可接受）。
 *
 * ★ 2026-11-12（用户：「后台停波形重绘」——第一条修复）：
 *   **从单钩子改成多播**。原来只有 `setHooks` 一对钩子且 Root 独占；
 *   现在 BleView 也要知道前后台（退到后台必须停掉 30fps 的波形重绘，
 *   见 `BleView.pauseScope` 的说明），再调一次 setHooks 会把 Root 顶掉。
 *   所以保留 setHooks（Root 独占主钩子，语义不变），另加 addWatcher /
 *   removeWatcher 给普通组件追加订阅。两路互不影响：主钩子抛错不影响订阅者，
 *   某个订阅者抛错也不牵连其他人。
 */
export interface UiLifeWatcher {
    /** 进后台（Ability 已不可见，页面不会被销毁）。 */
    onAppBg: () => void;
    /** 回前台（窗口即将重建首帧）。 */
    onAppFg: () => void;
}
export class UiLife {
    private static bgHook: (() => void) | null = null;
    private static fgHook: (() => void) | null = null;
    /** 追加订阅者（顺序无关；重复 add 由 addWatcher 内部去重）。 */
    private static watchers: UiLifeWatcher[] = [];
    /** Root 首屏注册（onBg = 进后台，onFg = 回前台）。 */
    static setHooks(onBg: () => void, onFg: () => void): void {
        UiLife.bgHook = onBg;
        UiLife.fgHook = onFg;
    }
    /** 组件级订阅（BleView 的波形重绘用它停/启）。 */
    static addWatcher(w: UiLifeWatcher): void {
        if (UiLife.watchers.indexOf(w) < 0) {
            UiLife.watchers.push(w);
        }
    }
    /** 组件销毁时必须摘掉，否则回调会打进已销毁的组件。 */
    static removeWatcher(w: UiLifeWatcher): void {
        const i: number = UiLife.watchers.indexOf(w);
        if (i >= 0) {
            UiLife.watchers.splice(i, 1);
        }
    }
    /** MainAbility.onBackground 调用。回调异常绝不能影响 Ability 生命周期。 */
    static fireBg(): void {
        const h: (() => void) | null = UiLife.bgHook;
        if (h !== null) {
            try {
                h();
            }
            catch (e) {
                // 静默：UI 侧清理失败不影响退后台本身
            }
        }
        // 多播：逐个 try —— 一个订阅者抛错不能牵连后面的（尤其不能牵连 Root）
        for (let i = 0; i < UiLife.watchers.length; i++) {
            try {
                UiLife.watchers[i].onAppBg();
            }
            catch (e) {
                // 静默
            }
        }
    }
    /** MainAbility.onForeground 调用。 */
    static fireFg(): void {
        const h: (() => void) | null = UiLife.fgHook;
        if (h !== null) {
            try {
                h();
            }
            catch (e) {
                // 静默
            }
        }
        for (let i = 0; i < UiLife.watchers.length; i++) {
            try {
                UiLife.watchers[i].onAppFg();
            }
            catch (e) {
                // 静默
            }
        }
    }
}
