import { theme } from '../DesignSystem/ThemeStore';
import { RAD } from '../DesignSystem/Tokens';

/**
 * ★ 2026-11-17（用户：「把我的 tab 中所有的设置项的注释显示保持与波形采样调整设置中一致（长按显示）」）：
 *
 * 设置页原来每项标题下面都挂一行常驻灰字说明，一屏只能塞下两三条，真正的开关/读数被挤到
 * 屏外。这里把「波形采样调整」那套手势搬过来：**标题长按 400ms 就地弹出说明，松手收起**，
 * 常驻灰字全部撤掉。
 *
 * 与 `TuneCard` 同一套判定：
 *   · 按下 400ms 才算长按（短按/滚动/点开关都不该弹）；
 *   · 按下后手指移动超过 14vp（≈196 平方）就取消（正在滚动列表）；
 *   · 抬手 / 取消一律收起（用户原话「松手收起」）。
 *
 * 为什么不做成"读一个共享 @Local 文案"：popup 的 message 是渲染那一刻取值的，
 * 共享状态会让某个 popup 收尾时读到别人那一项的说明（TuneCard 里踩过，见其注释）。
 * 这里每个实例自己绑自己的 `tip`，锚点与文案永远同源。
 */
@ComponentV2
export struct TipLabel {
  @Param label: string = '';
  @Param tip: string = '';
  @Param fontSize: number = 15;
  @Param fontColor: string = '#FFFFFF';
  @Local on: boolean = false;
  private timer: number = -1;
  private downX: number = 0;
  private downY: number = 0;

  aboutToDisappear(): void {
    this.disarm();
  }

  private disarm(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    if (this.on) {
      this.on = false;
    }
  }

  build() {
    Text(this.label)
      .fontSize(this.fontSize)
      .fontColor(this.fontColor)
      .onTouch((e: TouchEvent): void => {
        if (e.type === TouchType.Down) {
          if (e.touches.length > 0) {
            this.downX = e.touches[0].x;
            this.downY = e.touches[0].y;
          }
          if (this.timer >= 0) {
            clearTimeout(this.timer);
          }
          this.timer = setTimeout((): void => {
            this.timer = -1;
            this.on = true;
          }, 400);
        } else if (e.type === TouchType.Move) {
          if (e.touches.length === 0 || (this.timer < 0 && !this.on)) {
            return;
          }
          const dx: number = e.touches[0].x - this.downX;
          const dy: number = e.touches[0].y - this.downY;
          if (dx * dx + dy * dy > 196) {
            this.disarm();
          }
        } else {
          this.disarm();
        }
      })
      .bindPopup(this.on && this.tip.length > 0, {
        message: this.tip,
        placement: Placement.Bottom,
        enableArrow: true,
        autoCancel: false,
        radius: RAD.card,
        backgroundBlurStyle: BlurStyle.BACKGROUND_THIN,
        popupColor: theme.p.cardFloat,
        shadow: ShadowStyle.OUTER_DEFAULT_MD,
        messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } },
      })
  }
}
