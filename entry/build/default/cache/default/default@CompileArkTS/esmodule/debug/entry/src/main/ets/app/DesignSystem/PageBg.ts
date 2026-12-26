if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
export class PageBg extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
    }
    /** 罩层渐变色：深色压暗 / 浅色提亮（#AARRGGBB，alpha 前置）。 */
    private veil(): Array<[
        ResourceColor,
        number
    ]> {
        if (!theme.isDark) {
            return [
                ['#E0F0F7FA', 0.0],
                ['#EAF3F8FB', 0.30],
                ['#F0F7FBFD', 0.62],
                ['#F8FBFEFF', 1.0],
            ];
        }
        return [
            ['#40060C18', 0.0],
            ['#2E060C18', 0.30],
            ['#5C060C18', 0.62],
            ['#F205080F', 1.0],
        ];
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create();
            Stack.width('100%');
            Stack.height('100%');
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 全局渐变背景图（用户提供，2026-11-01）
            Image.create({ "id": 0, "type": 30000, params: ['bg_global.jpg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            // 全局渐变背景图（用户提供，2026-11-01）
            Image.width('100%');
            // 全局渐变背景图（用户提供，2026-11-01）
            Image.height('100%');
            // 全局渐变背景图（用户提供，2026-11-01）
            Image.objectFit(ImageFit.Cover);
            // 全局渐变背景图（用户提供，2026-11-01）
            Image.draggable(false);
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 主题罩层：深色=上下压暗（保顶部时间 / 底部悬浮 Tab 的文字对比度），
            // 浅色=米白提亮（深色文字才压得住）。
            // ★ 渐变图整体比旧车照明亮（尤其中部橙红区），灰字（textDim）直接压不住，
            //   深色罩层比旧版整体加深约一档，渐变色相不受影响。
            Column.create();
            // 主题罩层：深色=上下压暗（保顶部时间 / 底部悬浮 Tab 的文字对比度），
            // 浅色=米白提亮（深色文字才压得住）。
            // ★ 渐变图整体比旧车照明亮（尤其中部橙红区），灰字（textDim）直接压不住，
            //   深色罩层比旧版整体加深约一档，渐变色相不受影响。
            Column.width('100%');
            // 主题罩层：深色=上下压暗（保顶部时间 / 底部悬浮 Tab 的文字对比度），
            // 浅色=米白提亮（深色文字才压得住）。
            // ★ 渐变图整体比旧车照明亮（尤其中部橙红区），灰字（textDim）直接压不住，
            //   深色罩层比旧版整体加深约一档，渐变色相不受影响。
            Column.height('100%');
            // 主题罩层：深色=上下压暗（保顶部时间 / 底部悬浮 Tab 的文字对比度），
            // 浅色=米白提亮（深色文字才压得住）。
            // ★ 渐变图整体比旧车照明亮（尤其中部橙红区），灰字（textDim）直接压不住，
            //   深色罩层比旧版整体加深约一档，渐变色相不受影响。
            Column.linearGradient({
                angle: 180,
                colors: this.veil(),
            });
        }, Column);
        // 主题罩层：深色=上下压暗（保顶部时间 / 底部悬浮 Tab 的文字对比度），
        // 浅色=米白提亮（深色文字才压得住）。
        // ★ 渐变图整体比旧车照明亮（尤其中部橙红区），灰字（textDim）直接压不住，
        //   深色罩层比旧版整体加深约一档，渐变色相不受影响。
        Column.pop();
        Stack.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
