if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
export class Backdrop extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
    }
    /** 状态光颜色（浅色主题必须换一整套：深色那套蓝在浅底上会变成一块脏灰）。 */
    private glow(): ResourceColor {
        if (!theme.isDark) {
            if (store.status.charging === 1) {
                return '#57C9B4';
            }
            return store.status.online === 1 ? '#7FD3E6' : '#C3DCEA';
        }
        if (store.status.charging === 1) {
            return '#1F7F6A';
        }
        if (store.status.online === 1) {
            return '#1B5E74';
        }
        return '#16304A';
    }
    /** 光晕透明度：充电时更亮（想让人一眼看到在充电）。 */
    private glowAlpha(): number {
        if (store.status.charging === 1) {
            return theme.isDark ? 0.55 : 0.42;
        }
        if (store.status.online === 1) {
            return theme.isDark ? 0.38 : 0.30;
        }
        return theme.isDark ? 0.26 : 0.22;
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create();
            Stack.width('100%');
            Stack.height('100%');
            Stack.clip(true);
            Stack.expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
            Column.create();
            // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
            Column.width('100%');
            // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
            Column.height('100%');
            // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
            Column.linearGradient({
                angle: 175,
                colors: [[theme.p.bg, 0.0], [theme.p.bgElev, 1.0]],
            });
        }, Column);
        // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.create();
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.width(560);
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.height(380);
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.radialGradient({
                center: [280, 190],
                radius: 280,
                colors: [[theme.p.accent, 0.0], ['#00000000', 1.0]],
            });
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.opacity(theme.isDark ? 0.12 : 0.08);
            // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
            //   这里只保留底色 + 底部反光。
            //
            // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
            //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
            //   状态光现在由 PageBg 的青色 radialGradient 承担。
            // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
            Circle.translate({ x: 100, y: 860 });
        }, Circle);
        Stack.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
