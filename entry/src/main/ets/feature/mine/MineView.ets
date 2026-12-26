import { theme } from '../../app/DesignSystem/ThemeStore';
import { FS, RAD, SP } from '../../app/DesignSystem/Tokens';
import { Router, Routes } from '../../app/Router';
import { ModelTitle } from '../../app/widgets/ModelTitle';

/** 「我的」入口项。 */
interface MineEntry {
  title: string;
  desc: string;
  route: string;
}

/**
 * 「我的」页：把旧版散在「账号 / 设置 / 调试 / 台账」多页的入口
 * 收成一组列表，减少底部 Tab 数量（旧版 5 页塞 4 个 Tab，设置入口藏在顶栏小齿轮里，
 * 每次找都要想一下）。
 *
 * ★ 2026-11-17（用户：「把我的 tab 中所有的设置项的注释显示保持与波形采样调整设置中一致
 *   （长按显示）」）：三个入口原来每行都挂一行常驻灰字注释，现在全部撤掉 ——
 *   **长按入口名 400ms 就地弹出说明，松手收起**，与「波形采样调整」/「权限与保活」
 *   完全同一套手势（同一组 400ms / 14vp 判据）。
 *   注意本页与那两个卡片有一处不同：这里**轻点要跳页**，所以长按弹出说明后必须
 *   吃掉紧随其后的 onClick，否则用户刚看完说明就被带去另一个页面（`navBlock`）。
 */
@ComponentV2
export struct MineView {
  // ★ 2026-11-05（用户：「删除我的界面中下方的版本信息」）：
  //   页底「BYD 控车 · 原生鸿蒙版 + 版本号」整块删除，软件性质/作者/联系方式/版本号
  //   统一收到「设置 → 关于」卡（SettingsPage.aboutCard），这里不再重复展示。

  // ★ 2026-11-04：原顶部「已授权 · 本机钥匙」卡片已删（用户要求），授权状态与
  //   「扫码授权 / 重新扫码」统一收到「账号与授权」页，本页只留入口列表。
  /** 正在显示说明的那一项（空 = 没有气泡）。 */
  @Local tipRoute: string = '';
  /** 长按判定计时器（400ms）。 */
  private tipTimer: number = -1;
  /** 长按已弹出说明 → 紧随其后的 onClick 必须吞掉，不跳页。 */
  private navBlock: boolean = false;
  private navBlockTimer: number = -1;
  private downX: number = 0;
  private downY: number = 0;

  aboutToDisappear(): void {
    this.disarmTip();
    if (this.navBlockTimer >= 0) {
      clearTimeout(this.navBlockTimer);
      this.navBlockTimer = -1;
    }
  }

  private entries(): MineEntry[] {
    return [
      { title: '账号与授权', desc: '扫码授权（钥匙+云端一体）/ 会话状态', route: Routes.ACCOUNT },
      // ★ 2026-11-01（fix74）：原副标题写「采样调参」，该项已在设置精简时删除，改为当前真实分类。
      { title: '设置', desc: '权限与保活 / 外观主题', route: Routes.SETTINGS },
      // ★ 2026-11-05（用户：「删除调试与日志中的自检卡片」）：自检卡已整张移除，
      //   副标题同步去掉「自检」二字，免得点进去找不到。
      // ★ 2026-11-15：「导出日志 / 导出台账 CSV」已合并为「导出诊断包」，页面内也没有「取证开关」
      //   （取证记录随微动补解锁一起下线），副标题改为当前真实的三个入口，免得点进去找不到。
      { title: '调试与日志', desc: '日志查看 / 导出诊断包 / 波形采样', route: Routes.DEBUG },
    ];
  }

  /** 按下计时；抬手/取消/超阈值一并收起。 */
  private armTip(route: string, ev: TouchEvent): void {
    if (ev.touches.length > 0) {
      this.downX = ev.touches[0].x;
      this.downY = ev.touches[0].y;
    }
    if (this.tipTimer >= 0) {
      clearTimeout(this.tipTimer);
    }
    this.tipTimer = setTimeout((): void => {
      this.tipTimer = -1;
      this.tipRoute = route;
      this.navBlock = true;
      // 兜底：用户长按后手指滑出控件、既没抬手也没点击 —— 1.5s 后解除拦截，
      // 否则这一项从此点不动（比偶尔多跳一页更糟）。
      if (this.navBlockTimer >= 0) {
        clearTimeout(this.navBlockTimer);
      }
      this.navBlockTimer = setTimeout((): void => {
        this.navBlockTimer = -1;
        this.navBlock = false;
      }, 1500);
    }, 400);
  }

  private tipMove(ev: TouchEvent): void {
    if (ev.touches.length === 0 || (this.tipTimer < 0 && this.tipRoute.length === 0)) {
      return;
    }
    const dx: number = ev.touches[0].x - this.downX;
    const dy: number = ev.touches[0].y - this.downY;
    if (dx * dx + dy * dy > 196) {
      this.disarmTip();
    }
  }

  private disarmTip(): void {
    if (this.tipTimer >= 0) {
      clearTimeout(this.tipTimer);
      this.tipTimer = -1;
    }
    if (this.tipRoute.length > 0) {
      this.tipRoute = '';
    }
  }

  build() {
    // 与台账页同构：直接用 Column 顶对齐（Scroll 在内容较短时会产生纵向居中，
    // 这是四页顶部不一致的根因），内容超出时由外层裁切。
    Column({ space: SP.l }) {
      // ★ fix120：车型标题行与车辆页同位（y=140 起），四页统一。
      // ★ 2026-11-17（用户：「把我的界面中上方的账号及设置标题改为账号和设置」）。
      ModelTitle({ text: '账号和设置' })
      this.list()
    }
    .width('100%')
    .height('100%')
    // ★ 2026-11-01（用户：「所有的页面第一行内容从 y=140px 开始」）：top 10 → 0，
    //   顶部起点统一由 Root 壳层钉在 140px。
    .padding({ left: SP.page, right: SP.page, top: 0, bottom: 104 })
    .justifyContent(FlexAlign.Start)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(Color.Transparent)
  }

  @Builder
  list() {
    Column() {
      ForEach(this.entries(), (e: MineEntry, idx: number) => {
        Row({ space: SP.m }) {
          Text(e.title)
            .fontSize(FS.body)
            .fontColor(theme.p.text)
            .layoutWeight(1)
            .onTouch((ev: TouchEvent): void => {
              if (ev.type === TouchType.Down) {
                this.armTip(e.route, ev);
              } else if (ev.type === TouchType.Move) {
                this.tipMove(ev);
              } else {
                this.disarmTip();
              }
            })
            .bindPopup(this.tipRoute === e.route, {
              message: e.desc,
              placement: Placement.Bottom,
              enableArrow: true,
              autoCancel: false,
              radius: RAD.card,
              backgroundBlurStyle: BlurStyle.BACKGROUND_THIN,
              popupColor: theme.p.cardFloat,
              shadow: ShadowStyle.OUTER_DEFAULT_MD,
              messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } },
            })

          Text('›')
            .fontSize(FS.h2)
            .fontColor(theme.p.textDim)
        }
        .width('100%')
        .padding(SP.l)
        .onClick((): void => {
          // 长按看过说明的那一下抬手：只收气泡，不跳页。
          if (this.navBlock) {
            this.navBlock = false;
            if (this.navBlockTimer >= 0) {
              clearTimeout(this.navBlockTimer);
              this.navBlockTimer = -1;
            }
            return;
          }
          Router.push(e.route);
        })

        if (idx < this.entries().length - 1) {
          Divider().color(theme.p.divider).margin({ left: SP.l })
        }
      }, (e: MineEntry) => e.route)
    }
    .width('100%')
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }
}
