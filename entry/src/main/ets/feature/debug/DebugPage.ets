import { promptAction } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { theme } from '../../app/DesignSystem/ThemeStore';
import { FS, RAD, SP } from '../../app/DesignSystem/Tokens';
import { AppCtx } from '../../app/AppContext';
import { Logger } from '../../common/Logger';
import { ExportResult } from '../../common/FileExport';
import { DiagPack } from '../../common/DiagPack';
import { Preferences } from '../../common/Preferences';
import { TuneCard } from './TuneCard';

/**
 * 「调试与日志」页。
 *
 * ★ 2026-11-05（用户：「删除调试与日志中的自检卡片」）：原三张卡里的
 *   **自检卡整张删除**（自检报告 / 守护·邻近·信号·握手四格 / 车端蓝牙 PHY 探针），
 *   现在只剩「日志」与「开关」两张。底层自检能力没有删：
 *   WbskSelfTest / WatchSelfTest / EngineSelfTest 等模块仍在，只是不再有手动入口。
 *
 * 剩下的两件事：
 *  ① 日志：最近若干行 + 一键导出（★ 2026-11-12 起弹系统选择器，目录由用户自己挑）；
 *  ② 台账 CSV：把控车记录导出来对账（同样由用户选目录，CSV 带 BOM 便于 Excel 直开）。
 *
 * RSSI 示波器（`ScopeRecorder` 波形 + 手势缩放 + 阈值线）留到 P6 与空间化 UI 一起做，
 * 这里先给出判定用的实时数值，避免半成品图表误导。
 */
@ComponentV2
export struct DebugPage {
  @Local logLines: string[] = [];
  /** ★ 2026-10-30：日志保留上限（天）。超过即删除归档，1~30 天可调。 */
  @Local keepDays: number = 3;
  /**
   * ★ 3.06.13（对齐安卓 3.24.15 / 3.24.43）：导出诊断包前必须填「问题标题 + 问题内容」。
   *   安卓那边是两张输入框 + 按钮 disabled，导出的包把这两行写进正文
   *   （封面标题括号 + 「问题描述」段）。少这两行，收到包的人只能靠猜现象。
   */
  @Local diagTitle: string = '';
  @Local diagDesc: string = '';
  /** 按钮下方的状态提示（最后一行：未填时点名缺哪一项）。 */
  @Local diagHint: string = '';

  aboutToAppear(): void {
    this.keepDays = Preferences.logKeepDays();
    Logger.setKeepDays(this.keepDays);
    this.refreshLog();
  }

  /** 改保留天数：偏好 + 运行时一起改（轮转时按新值清理归档）。 */
  private setKeepDays(v: number): void {
    const d: number = v < 1 ? 1 : (v > 30 ? 30 : v);
    this.keepDays = d;
    Preferences.setLogKeepDays(d);
    Logger.setKeepDays(d);
    Logger.add('[日志] 保留上限改为 ' + d + ' 天（超出即删除归档）');
  }

  private refreshLog(): void {
    // ★ 2026-11-04：落盘行首列已带日期（[YYYY-MM-DD HH:MM:SS]），
    //   屏幕上 40 行 10px 小字放不下 11 个额外字符 → 显示时只留时间，落盘仍是完整日期。
    this.logLines = Logger.snapshot(40).map((l: string): string =>
      l.replace(/^\[\d{4}-\d{2}-\d{2}\s/, '['));
  }

  /**
   * ★★ 2026-11-15（用户：「将调试与日志中的导出日志和导出台账CSV合并为导出诊断包，
   *   导出数据的原则对齐安卓端，文件保存的位置默认在我的手机/Download」）：
   *
   * 原来的「导出日志」「导出台账 CSV」两枚按钮合并为「导出诊断包」—— 一次点击、一个 zip，
   * 内容与落点都由 `DiagPack` 统一处理：
   *   · 包内：diag-<stamp>.txt（环境/车况/车控码/设置/日志）+ cmd_log-<stamp>.csv + README.txt
   *   · 落点：**直接写 我的手机/Download**（`environment.getUserDownloadDir()`，已预授权）；
   *     该接口不可用才回退系统「另存为」对话框（选择器默认也停在 Download）。
   */
  /** 两项都 trim 非空才算可导出（对齐安卓 diagIssueOk）。 */
  private diagIssueOk(): boolean {
    return this.diagTitle.trim().length > 0 && this.diagDesc.trim().length > 0;
  }

  private exportDiag(): void {
    const ctx: common.UIAbilityContext | null = AppCtx.get();
    if (ctx === null) {
      promptAction.showToast({ message: '上下文未就绪', duration: 2000 });
      return;
    }
    // ★ 3.06.13：导出前再校验一次（按钮已置灰，这里是防"先点了没松手又改空"）
    if (!this.diagIssueOk()) {
      this.diagHint = '先填「问题标题」和「问题内容」，再导出。';
      promptAction.showToast({ message: '请先填写「问题标题」和「问题内容」再导出', duration: 2600 });
      return;
    }
    const ti: string = this.diagTitle.trim();
    const de: string = this.diagDesc.trim();
    this.diagHint = '正在打包：' + ti;
    promptAction.showToast({ message: '正在打包…', duration: 1500 });
    DiagPack.export(ctx, ti, de).then((r: ExportResult): void => {
      this.afterExport(r, '诊断包');
    });
  }

  /** 导出的收尾提示（成功 / 取消 / 退回沙箱 / 失败）。 */
  private afterExport(r: ExportResult, what: string): void {
    if (r.ok) {
      // ★ 3.06.13：包已出了 → 收起提示与标黄（输入内容保留，方便连着导第二次）
      this.diagHint = '';
      if (r.reason === 'download') {
        // ★ 默认落点：我的手机/Download（文案给全路径，用户去文件管理一眼能找到）
        promptAction.showToast({ message: what + '已存到 我的手机/Download：' + r.uri, duration: 4000 });
      } else if (r.reason === 'sandbox') {
        promptAction.showToast({ message: '系统选择器不可用，' + what + '已存入应用目录：' + r.uri, duration: 4000 });
      } else {
        promptAction.showToast({ message: what + '已保存：' + r.uri, duration: 3600 });
      }
      Logger.add('[调试] 导出' + what + ' → ' + r.uri);
      return;
    }
    if (r.reason === 'cancel') {
      promptAction.showToast({ message: '已取消导出', duration: 1800 });
      return;
    }
    promptAction.showToast({ message: '导出失败：' + r.reason, duration: 2600 });
  }

  build() {
    Scroll() {
      Column({ space: SP.l }) {
        // ★ 2026-11-05（用户：「删除调试与日志中的自检卡片」）：selfTestCard() 整张移除。
        this.logCard()
        // ★★ 2026-11-16（用户：「将波形采样调整移动至调试与日志页面」）：
        //   原挂在蓝牙控车页的整张参数卡搬到这里，交互/文案/落盘键原样不变。
        // ★★ 2026-11-16（用户：「删除调试与日志中的取证记录静默日志选项」）：
        //   switchCard()（取证记录 / 静默日志两枚开关）整张删除 —— 两个偏好项本身保留在
        //   Preferences 里（历史值继续生效），只是不再给手动入口。
        TuneCard()
        // ★★★ 2026-11-24（用户：「删除腾势 Z9 识别卡片」）：Z9ProbeCard() 整张移除，
        //   页面底部不再有「腾势 Z9 识别（RPA）」那张（切档 / 全量扫 30s / 一键设为目标）。
        //   底层能力保留：VehicleProfile 的 `adv_profile` 档位偏好照旧生效（本机现值 = tangl），
        //   CarEmitter / BleScanner / FoundDevices / GattProbe 的 Z9 放行分支一个没动。
      }
      .width('100%')
      // ★ 2026-11-05（用户：「将日志卡片上移至调试与日志下面」）：
      //   top SP.m → 0，与设置页同规则——顶部起点由 Root 壳层钉在 140px。
      .padding({ left: SP.page, right: SP.page, top: 0, bottom: SP.xxl })
    }
    .width('100%')
    .height('100%')
    // ★ 2026-11-05：Scroll 内容默认垂直居中，卡片比视口矮时会被整体往下推
    //   （真机表现为标题与首卡之间空出一大块）。显式钉在顶部。
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(Color.Transparent)
  }

  @Builder
  logCard() {
    Column({ space: SP.m }) {
      Row() {
        Text('日志')
          .fontSize(FS.h3)
          .fontColor(theme.p.text)
          .fontWeight(FontWeight.Medium)
        Blank()
        Text('刷新')
          .fontSize(FS.cap)
          .fontColor(theme.p.accent)
          .onClick((): void => {
            this.refreshLog();
          })
      }
      .width('100%')

      // ⚠ 必须给固定高度 + Scroll：只写 constraintSize(maxHeight) 时子内容会继续撑开、
      //   溢出卡片并压住下面的按钮行（P3 真机截图复现过）。
      Scroll() {
        Column({ space: 2 }) {
          ForEach(this.logLines, (l: string) => {
            Text(l)
              .fontSize(10)
              .fontColor(theme.p.textSub)
              .width('100%')
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }, (l: string, idx: number) => idx.toString() + l.substring(0, 12))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .height(230)
      .scrollBar(BarState.Auto)
      .padding(SP.s)
      .backgroundColor('#26000000')
      .borderRadius(RAD.s)

      // ★ 2026-10-30：日志保留上限（按天归档，超出即删除）
      Row({ space: SP.s }) {
        Column({ space: 2 }) {
          Text('保留上限')
            .fontSize(FS.sub)
            .fontColor(theme.p.text)
          Text('超过即删除按天归档的旧日志（1~30 天）')
            .fontSize(FS.cap)
            .fontColor(theme.p.textDim)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)

        Text('−')
          .fontSize(FS.h2)
          .fontColor(theme.p.accent)
          .width(36)
          .height(36)
          .textAlign(TextAlign.Center)
          .backgroundColor('#26000000')
          .borderRadius(RAD.s)
          .onClick((): void => {
            this.setKeepDays(this.keepDays - 1);
          })

        Text(this.keepDays + ' 天')
          .fontSize(FS.sub)
          .fontColor(theme.p.text)
          .width(58)
          .textAlign(TextAlign.Center)

        Text('+')
          .fontSize(FS.h2)
          .fontColor(theme.p.accent)
          .width(36)
          .height(36)
          .textAlign(TextAlign.Center)
          .backgroundColor('#26000000')
          .borderRadius(RAD.s)
          .onClick((): void => {
            this.setKeepDays(this.keepDays + 1);
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      // ── 问题标题 / 问题内容（★ 3.06.13 对齐安卓 3.24.15：必填才放开导出）────
      Column({ space: SP.xs }) {
        Text('问题标题（必填）')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
          .width('100%')
        TextInput({ text: this.diagTitle, placeholder: '例：靠近第一时间没有信号' })
          .height(36)
          .fontSize(FS.sub)
          .fontColor(theme.p.text)
          .placeholderColor(theme.p.textDim)
          .backgroundColor('#26000000')
          .borderRadius(RAD.m)
          .border({
            width: (this.diagHint.length > 0 && this.diagTitle.trim().length === 0) ? 1 : 0,
            color: theme.p.warn,
          })
          .onChange((vv: string): void => {
            this.diagTitle = vv;
          })

        Text('问题内容（必填）')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
          .width('100%')
          .margin({ top: SP.xs })
        TextArea({ text: this.diagDesc, placeholder: '什么时候、看到什么、期望什么（越具体越好）' })
          .height(92)
          .fontSize(FS.sub)
          .fontColor(theme.p.text)
          .placeholderColor(theme.p.textDim)
          .backgroundColor('#26000000')
          .borderRadius(RAD.m)
          .border({
            width: (this.diagHint.length > 0 && this.diagDesc.trim().length === 0) ? 1 : 0,
            color: theme.p.warn,
          })
          .onChange((vv: string): void => {
            this.diagDesc = vv;
          })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      Row({ space: SP.s }) {
        Text('导出诊断包')
          .fontSize(FS.sub)
          .fontColor(this.diagIssueOk() ? theme.p.accent : theme.p.textDim)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .padding(SP.s)
          .borderRadius(RAD.m)
          .border({ width: 1, color: this.diagIssueOk() ? theme.p.accent : theme.p.textDim })
          .enabled(this.diagIssueOk())
          .opacity(this.diagIssueOk() ? 1 : 0.55)
          .onClick((): void => {
            this.exportDiag();
          })
      }
      .width('100%')

      // ★ 3.06.13：未填时点名缺哪一项（安卓同款灰字提示 + toast）
      if (this.diagHint.length > 0) {
        Text(this.diagHint)
          .fontSize(FS.cap)
          .fontColor(theme.p.warn)
          .width('100%')
      }

      // ★ 2026-11-15（用户：「导出日志和导出台账CSV合并为导出诊断包，落点默认我的手机/Download」）：
      //   一行灰字说清这个包是什么、落哪儿 —— 否则用户点完不知道去哪找。
      Text('一个 zip：问题描述 + 诊断正文（环境/车况/设置/运行日志）+ 台账 CSV + README；默认存到 我的手机/Download')
        .fontSize(FS.cap)
        .fontColor(theme.p.textDim)
        .width('100%')
    }
    .width('100%')
    .padding(SP.l)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  @Builder
  action(label: string, color: string, act: () => void) {
    Text(label)
      .fontSize(FS.sub)
      .fontColor(color)
      .layoutWeight(1)
      .textAlign(TextAlign.Center)
      .padding(SP.s)
      .borderRadius(RAD.m)
      .border({ width: 1, color: color })
      .onClick((): void => {
        act();
      })
  }
}
