import { promptAction } from '@kit.ArkUI';
import { theme } from '../../app/DesignSystem/ThemeStore';
import { RAD } from '../../app/DesignSystem/Tokens';
import { store } from '../../core/store/AppStore';
import { CommandBus } from '../../core/command/CommandBus';
import { BydAccount } from '../../common/BydAccount';
import { Preferences } from '../../common/Preferences';
import { Logger } from '../../common/Logger';
import { ControlOutcome } from '../../service/BleDaemon';
import { Router, Routes } from '../../app/Router';

/** 温度范围：与云端 mainSettingTemp 刻度一致（刻度 = 温度 − 16，故实际 17~32℃）。 */
const AC_MIN: number = 17;
const AC_MAX: number = 32;
const AC_DEFAULT: number = 22;
/** 面板只管开关与温度，时长按官方云默认 20 分钟。 */
const AC_MINUTES: number = 20;

/**
 * 首页「空调」控制面板（★ fix85 建立，★ fix91 精简为单行）。
 *
 * ── fix91 用户要求：「精简空调卡片，用最简洁的方式达到开关功能和温度设置，
 *    显示车内外温度」────────────────────────────────────────────────────────
 *   旧版 4 行（卡头 + 大字温度 + 目标温度标签 + 口径说明 + 主按钮 + 关按钮，
 *   约 230vp 高），砍成 **1 行约 56vp**：
 *     ❄ 空调›   车内 26℃ · 车外 31℃   ─ 22℃ +   [开启/关闭]
 *   · 开关：右侧单枚胶囊按钮（关闭态青实底「开启」/ 运行态红描边「关闭」），
 *     即空调开/关，不再有「主按钮 + 关空调」两枚；
 *   · 温度：− 数值 +（运行中改完松手 900ms 自动应用，无需「应用」按钮）；
 *   · 车内外温度：标题下小字一行并排；
 *   · 「更多」文字入口收敛为标题后的小 ›（仍进二级页调时长/预约）。
 *
 * ── 为什么温度要单独走云端 ──────────────────────────────────────────────────
 *   DK 蓝牙控车帧（0x03）只表达「开空调」这一个动作，**帧里没有温度位**；
 *   温度只能通过云端 OPENAIR 的 controlParamsMap（mainSettingTemp）下发。
 *   所以这里的分工是：
 *     · 温度与车机已知设定一致 → 清空参数，走快速通道（蓝牙，秒开）；
 *     · 温度有改动 → 带参数下发 → ControlChannel 因「带温度参数」强制走云端
 *       （见 ControlChannel.run 的 acOn 分支），保证设定真的生效。
 *   两种路径都不假装成功：结果为「车机已执行 / 已下发未确认 / 失败」如实回报。
 *
 * ── 为什么不在这里做业务判定 ────────────────────────────────────────────────
 *   行驶中拦截、防重、通道仲裁全在 BleDaemon / ControlChannel 里（与九宫格同一套），
 *   面板只收集参数 + 显示结果，绝不在 UI 层再拦一次。
 */
@ComponentV2
export struct AcPanel {
  /**
   * 用户设定的温度；0 = 未设过（跟随车机上报的设定温度）。
   *
   * ★ 2026-11-09 夜（用户：「空调卡片中的温度无法调节」）：**下发成功后不再重置为 0**。
   *   旧逻辑成功后 `this.temp = 0` 想让面板跟随车机上报，但实测（app_ac.log 23:46）：
   *   空调熄火态下云端 hvac 不带 main_setting_temp_new ⇒ acSetTemp 恒 -1，
   *   shownTemp() 回落到默认 22℃ —— 用户每按一次 +，数字 23→弹回 22，
   *   四次下发出 22/23/23/23，温度永远调不上去。现在保留用户最后设定值作为
   *   下一次加减的基准。
   * ★ 2026-11-10（用户：「温度设置退出 APP 后再打开又回到 22 度」）：**落盘**。
   *   上一条只解决了"同一次运行内不弹回"，但 @Local 是组件内存 —— 进程一退就没了，
   *   下次进来仍是 0 ⇒ 又回落到 22。现在 aboutToAppear 从 Preferences 取回，
   *   bump() 每次改都写入（见 Preferences.AC_SET_TEMP 注释）。
   */
  @Local temp: number = 0;
  /** 本面板是否有指令在途（与全局 busyAction 配合，双保险防连点）。 */
  @Local busy: boolean = false;
  /** ★ fix91：温度自动应用的防抖计时器（-1 = 无待发）。 */
  private applyTimer: number = -1;

  aboutToAppear(): void {
    // ★ 2026-11-10：挂载时恢复温度。优先级 = 车机真值 > 上次选择 > 默认 22。
    //   车机有回读（acSetTemp 合法）就认它，并顺手写回盘里 —— 这样车端变过
    //   （别人开过车、官方 App 调过）也同步过来；没有回读才用上次的用户选择。
    const carT: number = store.status.acSetTemp;
    if (carT >= AC_MIN && carT <= AC_MAX) {
      this.temp = Math.round(carT);
      Preferences.setAcSetTemp(this.temp);
      Logger.add('[空调] 面板温度 ' + this.temp + '℃（来源：车机回读 acSetTemp）');
      return;
    }
    const saved: number = Preferences.acSetTemp();
    if (saved >= AC_MIN && saved <= AC_MAX) {
      this.temp = saved;
      Logger.add('[空调] 面板温度 ' + this.temp + '℃（来源：上次选择；车机未回读设定温度）');
      return;
    }
    Logger.add('[空调] 面板温度 ' + AC_DEFAULT + '℃（来源：默认；车机未回读且从未设过）');
  }

  aboutToDisappear(): void {
    this.clearApply();
  }

  /** 实际生效的温度：改过用改的值，否则跟车机上报，取不到用 22℃。 */
  private shownTemp(): number {
    if (this.temp >= AC_MIN) {
      return this.temp;
    }
    const t: number = store.status.acSetTemp;
    if (t >= AC_MIN && t <= AC_MAX) {
      return Math.round(t);
    }
    return AC_DEFAULT;
  }

  /** 当前温度是否已经等于车机设定（是 → 开空调无需下温度，可走蓝牙快速通道）。 */
  private synced(): boolean {
    const t: number = store.status.acSetTemp;
    if (t < AC_MIN || t > AC_MAX) {
      return false;
    }
    return Math.round(t) === this.shownTemp();
  }

  /**
   * ★ 2026-11-15（用户：「车辆页空调状态也与蓝牙读取的状态对齐」）：
   * 以前这里读 `store.status.acOn`（纯云端 ac_switch），与车况胶囊那枚「空调开/关」读帧
   * 不是同一个源 —— 蓝牙连着时车机在推 0x3D（b15 bit4-5 = airConditionerStatus），
   * 云端那条却可能十几秒没刷新，于是同屏两块空调打脸。
   * 现在读 `store.acOnView`：它是 acOnState()（帧优先 → 云端 → 熄火兜底）的 @Trace 镜像，
   * 每轮 pushState 比一次，变了才广播 —— 既有帧优先的真值，又能让本组件重绘。
   */
  private acOnNow(): boolean {
    return store.acOnView === 1;
  }

  /** 车内温度（CarStatus 哨兵 -1 = 未上报，显示 --）。 */
  private inCarText(): string {
    const t: number = store.status.inCarTemp;
    if (!isFinite(t) || t < 0 || t > 80) {
      return '--';
    }
    return Math.round(t) + '℃';
  }

  /** 车外温度（同上口径，哨兵 -1）。 */
  private outCarText(): string {
    const t: number = store.status.outCarTemp;
    if (!isFinite(t) || t < 0 || t > 80) {
      return '--';
    }
    return Math.round(t) + '℃';
  }

  private clearApply(): void {
    if (this.applyTimer >= 0) {
      clearTimeout(this.applyTimer);
      this.applyTimer = -1;
    }
  }

  private bump(delta: number): void {
    if (this.busy) {
      return;
    }
    let v: number = this.shownTemp() + delta;
    if (v < AC_MIN) {
      v = AC_MIN;
    }
    if (v > AC_MAX) {
      v = AC_MAX;
    }
    this.temp = v;
    // ★ 2026-11-10：每次改都落盘（不等下发成功）—— 用户调完温度直接退 App
    //   是常见操作，若只在成功后写，关着空调调的温就丢了。
    Preferences.setAcSetTemp(v);
    // ★ fix91：运行中改温度 → 停手 900ms 自动下发（连点只发最后一次），
    //   省掉「应用 N℃」按钮；空调关闭时不自动开，等用户按「开启」随命令带上。
    this.clearApply();
    if (this.acOnNow() && !this.synced()) {
      this.applyTimer = setTimeout((): void => {
        this.applyTimer = -1;
        this.onPrimary(true);
      }, 900);
    }
  }

  private report(head: string, o: ControlOutcome): void {
    let msg: string = head + '：';
    if (o.ok) {
      msg += (o.confirmed === false || o.uncertain === true) ? '已下发，未确认' : '车机已执行';
    } else {
      msg += o.detail.length > 0 ? o.detail : '失败';
    }
    promptAction.showToast({ message: msg, duration: 2600 });
  }

  /**
   * 开空调 / 下发温度。
   * @param auto true = 温度自动应用（成功不弹 toast，避免每次调温都刷屏）
   */
  private onPrimary(auto: boolean = false): void {
    if (this.busy || store.busyAction.length > 0) {
      return;
    }
    const t: number = this.shownTemp();
    const withTemp: boolean = !this.synced();
    // 已开且温度已同步 → 没有可下发的动作（开关按钮此时显示「关闭」，不会走到这）
    if (!withTemp && this.acOnNow()) {
      return;
    }
    if (withTemp) {
      // 温度有改动 → 必须带参数。ControlChannel 见「带温度参数」会走云端
      // （蓝牙 0x03 帧没有温度位，走了也白走）。
      BydAccount.setPendingControlParams(
        BydAccount.buildAcParamsJson(t, AC_MINUTES, 4, 2, 0));
    } else {
      // 温度已同步 → 清空参数走快速通道（蓝牙 0x03 秒开，云端兜底）。
      // ⚠ 必须显式清空：上一轮空调参数若没被云端 sign() 消费，会残留污染这一条。
      BydAccount.setPendingControlParams('');
    }
    this.busy = true;
    CommandBus.dispatch('acOn', (o: ControlOutcome): void => {
      this.busy = false;
      // ★ 2026-11-09 夜：成功后**保留 this.temp**（原 `this.temp = 0` 会让面板
      //   弹回默认 22℃ 且下一次 + 还从 22 起算，见字段注释的日志实证）。
      // 自动应用只在失败时提示（成功静默，调温不该每格弹一次）
      if (!auto || !o.ok) {
        this.report(withTemp ? '开空调 ' + t + '℃' : '开空调', o);
      }
    });
  }

  /** 关空调（0x08 蓝牙优先，云端兜底）。 */
  private onOff(): void {
    if (this.busy || store.busyAction.length > 0) {
      return;
    }
    this.clearApply();
    this.busy = true;
    CommandBus.dispatch('acOff', (o: ControlOutcome): void => {
      this.busy = false;
      // ★ 2026-11-09 夜：关空调同样保留温度（原重置 0 会让下次开空调丢回 22℃ 默认）。
      this.report('关空调', o);
    });
  }

  /**
   * ★ fix91 单行卡片：❄ 空调 › ｜ 车内/车外温度 ｜ − 22℃ + ｜ [开启/关闭]
   * 卡片高度约 56vp（padding 12×2 + 控件 30），比旧版 4 行省约 170vp。
   */
  build() {
    Row({ space: 8 }) {
      // ★ fix92（用户：「空调前面的雪花图标改为❄️的样子」）：矢量图标换成
      //   emoji 雪花（U+2744 + U+FE0F）。真机 emoji 字体按单色字形渲染，
      //   故显式给颜色；fontColor 只在单色渲染时生效，彩色渲染则被忽略，
      //   两种字体行为下观感一致。
      // ★ fix93（用户：「运行中变另一种颜色，图标调大 25%」）：
      //   字号 16 → 20、占位 18 → 22（= +25%，占位同步放大防裁切）；
      //   关闭态 emoji 雪花蓝 #42A5F5，运行态切主题青 accent（#2AD4EE 深色 /
      //   #0E9CB4 浅色），一眼可分辨「空调是否在开」。
      Text('❄️')
        .fontSize(20)
        .fontColor(this.acOnNow() ? theme.p.accent : '#42A5F5')
        .width(22)
        .height(22)
        .textAlign(TextAlign.Center)

      Column({ space: 3 }) {
        Row({ space: 4 }) {
          Text('空调')
            .fontSize(12.5)
            .fontColor(theme.p.textSub)
          // ★ fix91：「更多」文字入口收敛成小 › —— 仍可进二级页（时长/预约）
          Text('›')
            .fontSize(12)
            .fontColor(theme.p.textDim)
        }
        .onClick((): void => {
          Router.push(Routes.CLIMATE);
        })
        Text('车内 ' + this.inCarText() + ' · 车外 ' + this.outCarText())
          .fontSize(9.5)
          .fontColor(theme.p.textDim)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      this.stepBtn('−', -1)
      Row({ space: 1 }) {
        Text(String(this.shownTemp()))
          .fontSize(18)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.acOnNow() ? theme.p.accent : theme.p.text)
        Text('℃')
          .fontSize(9.5)
          .fontColor(theme.p.textDim)
          .margin({ bottom: 2 })
      }
      .width(38)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Bottom)
      this.stepBtn('+', 1)

      // 开关：关闭态青实底「开启」/ 运行态红描边「关闭」
      Text(this.acOnNow() ? '关闭' : '开启')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.acOnNow() ? theme.p.danger : theme.p.onAccent)
        .width(52)
        .height(30)
        .textAlign(TextAlign.Center)
        .borderRadius(15)
        .backgroundColor(this.acOnNow() ? Color.Transparent : theme.p.accent)
        .border({ width: 1, color: this.acOnNow() ? theme.p.danger : theme.p.accent })
        .onClick((): void => {
          if (this.acOnNow()) {
            this.onOff();
          } else {
            this.onPrimary();
          }
        })
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 12, bottom: 12 })
    .backgroundColor(theme.p.cardGlassSoft)
    .borderRadius(RAD.m) // ★fix133 卡片圆角统一
    .border({ width: 1, color: theme.p.cardGlassStroke })
    .shadow({ radius: 18, color: '#40000000', offsetY: 8 })
  }

  /** 温度加减按钮（28 圆形，玻璃描边）—— fix91 由 46 缩到 28 以压高度。
   *  ★ fix109（用户：「深色模式下空调温度调节的 +- 号底色为黑色，调整为与主题同色
   *   但不加毛玻璃效果」）：底色原为 theme.p.bgElev —— 深色下 #0A111C 近黑，压在
   *   半透明空调卡上就是两个黑洞。改用 controlFlat：同色系的深蓝灰**实底**
   *   （不透明、不调 backgroundBlurStyle，"平涂"而非"毛玻璃"），与卡片同族但亮一档，
   *   边界清楚又不刺眼。浅色下是白卡上的浅灰蓝，观感同样成立。 */
  @Builder
  stepBtn(sym: string, delta: number) {
    Text(sym)
      .fontSize(16)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.busy ? theme.p.textDim : theme.p.text)
      .width(28)
      .height(28)
      .textAlign(TextAlign.Center)
      .borderRadius(RAD.pill)
      .backgroundColor(theme.p.controlFlat)
      .border({ width: 1, color: theme.p.cardGlassStroke })
      .onClick((): void => {
        this.bump(delta);
      })
  }
}
