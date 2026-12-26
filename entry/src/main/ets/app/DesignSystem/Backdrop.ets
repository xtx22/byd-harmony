import { theme } from './ThemeStore';
import { store } from '../../core/store/AppStore';

/**
 * 背景环境层（鸿蒙 7「空间美学」的底座）。
 *
 * 为什么需要它：沉浸光感（`systemMaterial`）本质是**对身后内容做材质模糊**。
 * 如果页面底色是一块纯黑，NavBar / 底部 TabBar 上设了材质也**看不出任何效果**
 * （P3 阶段就是这样：接口全部接上了，但视觉上"没做"）。
 * 所以先铺一层极淡的状态色环境光，材质才有东西可模糊、层级才立得起来。
 *
 * 环境光随车辆状态变（不是装饰）：
 *   充电中 → 青绿脉动；在线 → 品牌青；已锁车待机 → 冷蓝；离线/异常 → 保持中性不抢注意力。
 */
@ComponentV2
export struct Backdrop {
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

  build() {
    Stack() {
      // 底色：自上而下的极轻渐变（纯平黑在大屏上会显得"死"）
      Column()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 175,
          colors: [[theme.p.bg, 0.0], [theme.p.bgElev, 1.0]],
        })

      // ★ 2026-10-30：车照虚化层已抽到 `PageBg`（每页各叠一层，和车辆页完全同构）。
      //   这里只保留底色 + 底部反光。
      //
      // ⚠ 已删掉原来的「顶部状态光晕」大圆：它半径 260、向上平移 400，
      //   在页面上缘露出一道明显的**半圆轮廓**（用户反馈「上方有个半圆形」）。
      //   状态光现在由 PageBg 的青色 radialGradient 承担。

      // 底部反光：让底部 TabBar 的材质有内容可模糊（否则底栏是一块死板）
      Circle()
        .width(560)
        .height(380)
        .radialGradient({
          center: [280, 190],
          radius: 280,
          colors: [[theme.p.accent, 0.0], ['#00000000', 1.0]],
        })
        .opacity(theme.isDark ? 0.12 : 0.08)
        .translate({ x: 100, y: 860 })
    }
    .width('100%')
    .height('100%')
    .clip(true)
    // ★ fix100：去掉 `renderGroup(true)`（原注释写的是"避免每帧重跑 blur(62)"，
    //   但那个大半径 blur 早在 2026-10-30 就抽走了，现在这一层只剩
    //   「一层线性渐变 + 一个 radialGradient 圆」）。
    //   留着它的代价却很实在：整屏离屏光栅缓存在后台久留后被系统回收，
    //   回前台首帧必须重新光栅化整个屏幕 —— 真机 18:16 那次 appfreeze（主线程
    //   卡在同一帧 8 秒）就有它的一份。静态渐变每帧直接画，成本远低于重建整屏缓存。
    // 铺到状态栏 / 小白条下面，否则顶部会露出系统窗口的浅色底（P6 真机踩过）
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
