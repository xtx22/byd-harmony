/**
 * 2×4 服务卡片 —— v64（2026-11-17 用「卡片版式预览.html」按 296×135vp 重新摆位后固化）。
 *
 * 画布基准就是真机实测尺寸 296 × 135 vp（1vp = 1vp，不再用 120 的近似基准），
 * 所以下面所有坐标与尺寸都与编辑器导出的 JSON 一一对应，改版时照抄即可。
 *
 * 版面：
 *   ┌────────────────────────────────────────────────────┐
 *   │ 512km⚡76% 💧30%              ●已解锁 ●未知 ●云端    │  16fp / 10fp
 *   │ 更新于11-17 20:38 ⭮                                 │  8fp + 刷新
 *   │    ┌── 横置车模（左旋 90°，170.5×79.1）──┐  ┌──┐┌──┐ │
 *   │ 262kPa                267kPa            │  │🔒││🔓│ │
 *   │ 270kPa                267kPa            │  └──┘└──┘ │
 *   │                                         │  ┌──┐┌──┐ │
 *   └────────────────────────────────────────────────────┘
 *
 * ⚠ 卡片约束（历次真机踩坑，勿改）：
 *   - Blank()/layoutWeight 撑开不可靠；Row.justifyContent 在卡片里不生效；
 *   - 卡片禁 onTouch/setTimeout（11706006），按压反馈只能用 stateStyles；
 *   - 控件点击用 postCardAction call → MainAbility.onCardCmd；
 *   - @Builder 不要按值传数据（数据变了不会重算），数值一律在 build 内直接读 this。
 */
let storage = new LocalStorage();

@Entry(storage)
@Component
struct WidgetCard {
  /** 画布基准（= 真机 2×4 卡片实际尺寸，编辑器同基准） */
  private readonly BASE_W: number = 296;
  private readonly BASE_H: number = 135;

  // ── 四轮胎压（kPa，-1 = 未取到），WidgetBridge.syncWidgets 写入 ──
  @LocalStorageProp('tireFL') tireFL: number = -1;
  @LocalStorageProp('tireFR') tireFR: number = -1;
  @LocalStorageProp('tireRL') tireRL: number = -1;
  @LocalStorageProp('tireRR') tireRR: number = -1;

  // ── 顶部状态条 / 状态点（全部来自 WidgetBridge 快照）──
  @LocalStorageProp('rangeNum') rangeNum: string = '--';
  @LocalStorageProp('batteryText') batteryText: string = '--';
  @LocalStorageProp('fuelText') fuelText: string = '--';
  @LocalStorageProp('lockOn') lockOn: number = 0;
  @LocalStorageProp('engineOn') engineOn: number = -1;
  @LocalStorageProp('bleOk') bleOk: number = 0;
  @LocalStorageProp('updateStamp') updateStamp: string = '--';

  // ── 调色板（浅色卡，全部硬编码：卡片进程拿不到 App 的 theme）──
  private readonly C_TEXT: string = '#15191F';
  private readonly C_HAIR: string = '#E6EDF7';
  private readonly C_CARD: string = '#FFFFFF';
  private readonly C_BAR: string = '#C2C9D4';
  private readonly C_DOT: string = '#A8AFBA';
  private readonly C_GREEN: string = '#2FBF71';
  private readonly C_GRAY: string = '#9AA3AF';

  /** 横向百分比（基准 296vp） */
  private px(v: number): string {
    return (v / this.BASE_W * 100).toFixed(2) + '%';
  }

  /** 纵向百分比（基准 135vp） */
  private py(v: number): string {
    return (v / this.BASE_H * 100).toFixed(2) + '%';
  }

  /** 控车指令：call 通道 → MainAbility.onCardCmd（见文件头约束）。 */
  private send(cmd: string): void {
    postCardAction(this, {
      'action': 'call',
      'abilityName': 'MainAbility',
      'params': { 'method': 'onCardCmd', 'message': cmd }
    });
  }

  /** 点非按钮区进 App。 */
  private openApp(): void {
    postCardAction(this, {
      'action': 'router',
      'abilityName': 'MainAbility',
      'params': {}
    });
  }

  /** 单轮数值文本（单位与数值同字号，用户口径） */
  private kpaText(which: string): string {
    const v: number = this.kpaOf(which);
    return v < 0 ? '---kPa' : Math.round(v).toString() + 'kPa';
  }

  private kpaOf(which: string): number {
    if (which === 'FL') {
      return this.tireFL;
    }
    if (which === 'FR') {
      return this.tireFR;
    }
    if (which === 'RL') {
      return this.tireRL;
    }
    return this.tireRR;
  }

  /** 顶部状态条：车速外的三值（拿不到就给 --，绝不编 0） */
  private topStrip(): string {
    const r: string = this.rangeNum === '--' ? '--km' : this.rangeNum + 'km';
    return r + '⚡' + this.batteryText + ' 💧' + this.fuelText;
  }

  /** 门锁文案（-1 未知按"已解锁"以外的情况显示"未知"） */
  private lockLabel(): string {
    if (this.lockOn === 1) {
      return '已上锁';
    }
    return this.lockOn === 0 ? '已解锁' : '未知';
  }

  /** 门锁点颜色：已上锁=绿，其余=灰 */
  private lockOnFlag(): boolean {
    return this.lockOn === 1;
  }

  /** 动力文案：1=运行 / 0=熄火 / -1=未上报 */
  private engineLabel(): string {
    if (this.engineOn === 0) {
      return '已熄火';
    }
    return this.engineOn === 1 ? '运行中' : '未知';
  }

  /** 动力点：熄火=绿（用户离车时想要的常态），运行中/未知=灰 */
  private engineOnFlag(): boolean {
    return this.engineOn === 0;
  }

  /** 链路点：蓝牙会话可用=绿，走云端=灰 */
  private linkLabel(): string {
    return this.bleOk === 1 ? '蓝牙' : '云端';
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // ══════ 顶部三值 512km⚡76% 💧30%（16fp，9,4 172×21）══════
      Text(this.topStrip())
        .fontSize(16)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .position({ x: this.px(9), y: this.py(4) })
        .width(this.px(172))
        .height(this.py(21))
        .onClick(() => {
          this.openApp();
        })

      // ══════ 更新于（8fp，9,30 110×11）══════
      Text('更新于' + this.updateStamp)
        .fontSize(8)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .position({ x: this.px(9), y: this.py(30) })
        .width(this.px(110))
        .height(this.py(11))

      // ══════ 刷新按钮（77,29 10×14.6 → call 'refresh' → BleDaemon.refreshStatus）══════
      Image($r('app.media.card_refresh'))
        .width(this.px(10))
        .height(this.py(14.6))
        .objectFit(ImageFit.Contain)
        .position({ x: this.px(77), y: this.py(29) })
        .onClick(() => {
          this.send('refresh');
        })

      // ══════ 状态点行：●点 6×6 + 文案 10fp（绿=达成 / 灰=未达成）══════
      //   ★ 排版口径（用户 2026-11-18 二定）：
      //     ·「点→文案」间距与「文案→下一组点」间距统一 **0.7vp**（与首组「已上锁」一致）；
      //     ·「云端」右端收在 288vp，与下方控车键右边缘（240+48=288）齐；
      //     · 实测 10fp 中文单字 ≈10.4vp ⇒ 三字字形 31.2vp、两字 20.8vp，
      //       文案框按字形宽 +0.7 留白（31.9 / 31.9 / 21.5），左对齐不使用弹性布局。
      Row()
        .width(this.px(6))
        .height(this.py(6))
        .borderRadius(3)
        .backgroundColor(this.lockOnFlag() ? this.C_GREEN : this.C_GRAY)
        .position({ x: this.px(183.3), y: this.py(10) })
      Text(this.lockLabel())
        .fontSize(10)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .position({ x: this.px(190), y: this.py(7) })
        .width(this.px(31.9))
        .height(this.py(11))

      Row()
        .width(this.px(6))
        .height(this.py(6))
        .borderRadius(3)
        .backgroundColor(this.engineOnFlag() ? this.C_GREEN : this.C_GRAY)
        .position({ x: this.px(221.9), y: this.py(10) })
      Text(this.engineLabel())
        .fontSize(10)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .position({ x: this.px(228.6), y: this.py(7) })
        .width(this.px(31.9))
        .height(this.py(11))

      Row()
        .width(this.px(6))
        .height(this.py(6))
        .borderRadius(3)
        .backgroundColor(this.bleOk === 1 ? this.C_GREEN : this.C_GRAY)
        .position({ x: this.px(260.5), y: this.py(10) })
      Text(this.linkLabel())
        .fontSize(10)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .position({ x: this.px(267.2), y: this.py(7) })
        .width(this.px(21))
        .height(this.py(11))

      // ══════ 车模：左旋 90° 横置（8,47 170.5×79.1）══════
      Image($r('app.media.card_car_side'))
        .width(this.px(170.5))
        .height(this.py(79.1))
        .objectFit(ImageFit.Contain)
        .position({ x: this.px(8), y: this.py(47) })
        .onClick(() => {
          this.openApp();
        })

      // ══════ 四轮胎压（7fp，压在四个轮毂上）══════
      // 上排：车右侧两轮（左旋后到上沿）—— 左 FR、右 RR
      Text(this.kpaText('FR'))
        .fontSize(7)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .position({ x: this.px(35), y: this.py(53) })
        .width(this.px(26))
        .height(this.py(10))
        .onClick(() => {
          this.openApp();
        })
      Text(this.kpaText('RR'))
        .fontSize(7)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .position({ x: this.px(135), y: this.py(55) })
        .width(this.px(26))
        .height(this.py(10))
        .onClick(() => {
          this.openApp();
        })

      // 下排：车左侧两轮 —— 左 FL、右 RL
      Text(this.kpaText('FL'))
        .fontSize(7)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .position({ x: this.px(35), y: this.py(109) })
        .width(this.px(26))
        .height(this.py(10))
        .onClick(() => {
          this.openApp();
        })
      Text(this.kpaText('RL'))
        .fontSize(7)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.C_TEXT)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .position({ x: this.px(135), y: this.py(108) })
        .width(this.px(26))
        .height(this.py(10))
        .onClick(() => {
          this.openApp();
        })

      // ══════ 四枚控车键：48×48 / 圆角 16 / 图标 26×27.2（贴右下）══════
      this.cmdKey('lock', $r('app.media.card2_lock'), 186, 22.5, 196, 32, 26, 27.2)
      this.cmdKey('unlock', $r('app.media.card2_unlock'), 240, 22.5, 251, 31, 26, 27.2)
      this.cmdKey('window', $r('app.media.card2_window'), 186, 78.9, 196, 88, 26, 27.2)
      this.cmdKey('stall', $r('app.media.card2_stall'), 240, 78.9, 251, 88, 26, 27.2)
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#F7FAFF')
    .linearGradient({
      angle: 165,
      colors: [['#FFFFFF', 0.0], ['#EDF4FE', 0.62], ['#E3EEFC', 1.0]]
    })
    .borderRadius(8)
    .clip(true)
  }

  /**
   * 一枚控车键 = 白色正方形底块（48×48，aspectRatio 保证真方）+ 图标，
   * 两者都是独立绝对定位层，图标缩放/位置可单独调。
   */
  @Builder
  cmdKey(cmd: string, icon: Resource,
         bx: number, by: number, ix: number, iy: number, iw: number, ih: number) {
    Row()
      .width(this.px(48))
      .aspectRatio(1)
      .borderRadius(16)
      .backgroundColor(this.C_CARD)
      .border({ width: 1, color: this.C_HAIR })
      .position({ x: this.px(bx), y: this.py(by) })
      .stateStyles({
        pressed: {
          .backgroundColor('#E9F1FC')
        },
        normal: {
          .backgroundColor(this.C_CARD)
        }
      })
      .onClick(() => {
        this.send(cmd);
      })

    Image(icon)
      .width(this.px(iw))
      .height(this.py(ih))
      .objectFit(ImageFit.Contain)
      .position({ x: this.px(ix), y: this.py(iy) })
      .onClick(() => {
        this.send(cmd);
      })
  }
}
