import { theme } from '../DesignSystem/ThemeStore';
import { store } from '../../core/store/AppStore';

/**
 * 页面顶部车型标题行（fix120，用户：「将车辆tab中唐L DM-p 那一行在其余三个tab的
 * 同样位置显示」）。
 *
 * 与车辆页 HomeView.modelBadge 首行同款：模型大字（默认 store.title()，@Trace 响应式；
 * 也可由调用方用 `text` 传页面名）+ 右侧蓝牙状态圆钮，行高 28vp、字号 21 Bold，与车辆页逐像素对齐。
 * 提示音/临时停车两枚车控开关是车辆页专属（在台账/我的页上出现容易被误触），
 * 不进本组件；蓝牙圆钮是只读信息，随行展示保持视觉一致。
 *
 * ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
 *   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：三处标题行同步改型 ——
 *   去掉「云端/蓝牙」文字，只留 ic_tab_ble.svg；亮=linkState 2（GATT 已连），
 *   灰=0/1（未连 / 仅广播兜底）。
 */
@ComponentV2
export struct ModelTitle {
  /**
   * ★ 2026-11-12（用户：「蓝牙页面标题栏的车辆型号改为蓝牙控车，台账页面标题栏的车辆型号
   *   改为操作台账，我的页面标题栏的车辆型号改为账号及设置，不再跟随车辆页」）：
   * 标题文字改由调用方指定。
   *
   * 为什么做成参数而不是在组件内按页判断：这三页的标题是**页面名**，跟车是两回事 ——
   * 换车、改车型名都不该影响它们；而车辆页那行仍然是车型，必须继续跟着 store.title()。
   * 空串 = 退回车型名（保留旧语义，调用方漏传时不会变成空白标题）。
   */
  @Param text: string = '';

  private titleText(): string {
    const t: string = this.text;
    return t.length > 0 ? t : store.title();
  }

  build() {
    Row() {
      Text(this.titleText())
        .fontSize(21)
        .fontWeight(FontWeight.Bold)
        .fontColor(theme.p.text)
        .maxLines(1)
        .layoutWeight(1)
      Column() {
        Image($rawfile('icons/ic_tab_ble.svg'))
          .width(13)
          .height(13)
          .fillColor(store.linkState === 2 ? theme.p.accent : theme.p.textDim)
          .draggable(false)
      }
      .width(28)
      .height(28)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .borderRadius(14)
      .border({ width: 1, color: theme.p.cardGlassStroke })
    }
    .width('100%')
    .height(28)
  }
}
