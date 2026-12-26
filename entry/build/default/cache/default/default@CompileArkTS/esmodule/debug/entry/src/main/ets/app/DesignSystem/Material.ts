import uiMaterial from "@ohos:arkui.uiMaterial";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 鸿蒙 7「沉浸光感」材质封装。
 *
 * ★ 官方约束（已在本机 SDK 的 @ohos.arkui.uiMaterial.d.ts 与组件声明里核对）：
 *   1. 只有 targetSdkVersion ≥ 26.0.0 才会启用这套材质 → 本工程 target 26.0.0 ✓；
 *   2. **有生效范围**：弹窗类组件 / 弹窗类接口 / 按钮选择类（Slider/Toggle/Select）
 *      在页面任意位置生效；其它组件只有在 Navigation / NavDestination 的**标题栏**、
 *      或 Tabs 且 barPosition=End 的**底部 TabBar** 内才生效；
 *      放在页面正文里会**静默失效**（不报错、只是没效果）。
 *      → 所以全站只有三处用系统材质：NavBar、底部 TabBar、弹层；正文一律自绘。
 *   3. 低算力设备上材质会退化为"背景色 + 描边 + 阴影"，因此**必须**同时给这些属性兜底，
 *      否则在小折叠屏/老机型上会看起来"没做样式"。
 */
/** 当前设备是否支持沉浸材质（不支持就别设，省一次无用的渲染开销）。 */
export const IMMERSIVE_SUPPORTED: boolean = ((): boolean => {
    try {
        return uiMaterial.isImmersiveMaterialSupported();
    }
    catch (e) {
        Logger.add('[材质] 能力探测失败：' + (e as Error).message);
        return false;
    }
})();
/** 设备算力档位：EXQUISITE / GENTLE / SMOOTH。低档要少用厚材质。 */
export const MATERIAL_LEVEL: number = ((): number => {
    try {
        return uiMaterial.getGlobalMaterialLevel();
    }
    catch (e) {
        return 2; // 取不到按最低档处理，宁少勿多
    }
})();
/** 是否属于低算力设备（材质要轻、动效要减）。 */
export const LOW_POWER_DEVICE: boolean = MATERIAL_LEVEL >= 2;
/**
 * 构造一块玻璃材质。
 *
 * @param style 厚度：底栏 THIN / 弹层 REGULAR / 顶部标题栏 THIN
 * @param tint  染色（必须带透明度，全不透明会把滤镜彻底挡住）
 * @param glow  光感反馈色（点按时从指尖晕开的颜色）
 */
export function glass(style: uiMaterial.ImmersiveStyle, tint: string, glow: string): uiMaterial.Material {
    if (!IMMERSIVE_SUPPORTED) {
        return uiMaterial.Material.empty;
    }
    try {
        return new uiMaterial.ImmersiveMaterial({
            style: style,
            materialColor: tint,
            // 深色底上自动把子级文字/图标反成可读色（只对 THIN/ULTRA_THIN 生效）
            colorInvert: true,
            applyShadow: true,
            // 按压形变：低算力设备关掉，避免掉帧
            interactive: !LOW_POWER_DEVICE,
            lightEffect: { color: glow },
        });
    }
    catch (e) {
        Logger.add('[材质] 构造失败：' + (e as Error).message);
        return uiMaterial.Material.empty;
    }
}
/** 底部 TabBar 用（薄）。 */
export function navBarGlass(glow: string): uiMaterial.Material {
    return glass(uiMaterial.ImmersiveStyle.THIN, '#0B1524CC', glow);
}
/** 顶部标题栏用（薄）。 */
export function titleGlass(glow: string): uiMaterial.Material {
    return glass(uiMaterial.ImmersiveStyle.THIN, '#05080FCC', glow);
}
/** 弹层 / 半模态用（常规厚度，遮罩下更"实"）。 */
export function sheetGlass(glow: string): uiMaterial.Material {
    return glass(uiMaterial.ImmersiveStyle.REGULAR, '#0E1826E6', glow);
}
