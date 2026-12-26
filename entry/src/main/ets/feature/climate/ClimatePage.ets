import { promptAction } from '@kit.ArkUI';
import { theme } from '../../app/DesignSystem/ThemeStore';
import { FS, RAD, SP } from '../../app/DesignSystem/Tokens';
import { StepRow } from '../../app/DesignSystem/Controls';
import { store } from '../../core/store/AppStore';
import { CommandBus } from '../../core/command/CommandBus';
import { BydAccount } from '../../common/BydAccount';
import { Preferences } from '../../common/Preferences';
import { ControlOutcome } from '../../service/BleDaemon';
import { CarAction, commandLabel } from '../../controller/CarCommands';
import { numOr } from '../../model/CarStatus';

/**
 * 空调二级页（从首页「空调」按钮进）。
 *
 * 参数编码走 `BydAccount.buildAcParamsJson` —— 键必须**字母序**（官方云按顺序校验，
 * 顺序错直接判报文非法）。页面只负责收集温度/时长/预约时间，编码与下发都交给内核。
 *
 * 通道口径：空调指令 `bleCmd = 0`（未标定）⇒ ControlChannel 自动走云端；
 * 云端不通时会如实回失败原因，不会假装成功。
 */
@ComponentV2
export struct ClimatePage {
  @Local temp: number = 21;
  @Local minutes: number = 20;
  @Local bookingMin: number = 15;
  @Local busy: boolean = false;

  aboutToAppear(): void {
    // 车况里有设定温度就沿用，避免每次进来都要重调
    // ★ 2026-11-10：车况没有回读（熄火态云端不带 main_setting_temp_new，acSetTemp=-1）时
    //   回落到面板上次选的温度，否则每次进来都是从 21 开始 → 和首页空调卡片对不上。
    const t: number = store.status.acSetTemp;
    if (t >= 16 && t <= 32) {
      this.temp = Math.round(t);
      return;
    }
    const saved: number = Preferences.acSetTemp();
    if (saved >= 16 && saved <= 32) {
      this.temp = saved;
    }
  }

  private done(a: CarAction, o: ControlOutcome): void {
    this.busy = false;
    const head: string = commandLabel(a) + '：';
    let msg: string = head;
    if (o.ok) {
      msg += (o.confirmed === false || o.uncertain === true) ? '已下发，未确认' : '车机已执行';
    } else {
      msg += o.detail.length > 0 ? o.detail : '失败';
    }
    promptAction.showToast({ message: msg, duration: 2800 });
  }

  /** 立即开空调：remoteMode=4。 */
  private acNow(): void {
    if (this.busy) {
      return;
    }
    BydAccount.setPendingControlParams(
      BydAccount.buildAcParamsJson(this.temp, this.minutes, 4, 2, 0));
    this.busy = true;
    CommandBus.dispatch('acOn', (o: ControlOutcome): void => {
      this.done('acOn', o);
    });
  }

  /** 预约空调：remoteMode=1 + bookingTime（秒级时间戳）。 */
  private acBooking(): void {
    if (this.busy) {
      return;
    }
    const ts: number = Math.floor((Date.now() + this.bookingMin * 60000) / 1000);
    BydAccount.setPendingControlParams(
      BydAccount.buildAcParamsJson(this.temp, this.minutes, 1, 2, ts));
    this.busy = true;
    CommandBus.dispatch('bookingAir', (o: ControlOutcome): void => {
      this.done('bookingAir', o);
    });
  }

  private acOff(): void {
    if (this.busy) {
      return;
    }
    this.busy = true;
    CommandBus.dispatch('acOff', (o: ControlOutcome): void => {
      this.done('acOff', o);
    });
  }

  build() {
    Scroll() {
      Column({ space: SP.l }) {
        this.stateCard()
        this.paramCard()
        this.actionCard()
        Text('空调参数按键值字母序编码（bookingTime < copilotSettingTemp < cycleMode < mainSettingTemp < remoteMode < timeSpan），顺序错官方云会判报文非法。')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
          .width('100%')
      }
      .width('100%')
      .padding({ left: SP.page, right: SP.page, top: SP.m, bottom: SP.xxl })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }

  @Builder
  stateCard() {
    Row({ space: SP.m }) {
      Column({ space: 2 }) {
        Text('车内温度')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
        Text(numOr(store.status.inCarTemp, '') === '--' ? '--' : numOr(store.status.inCarTemp, '℃'))
          .fontSize(FS.h2)
          .fontColor(theme.p.text)
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Column({ space: 2 }) {
        Text('设定温度')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
        Text(store.status.acSetTemp >= 0 ? Math.round(store.status.acSetTemp) + '℃' : '--')
          .fontSize(FS.h2)
          .fontColor(theme.p.text)
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      // ★ 2026-11-15：与首页车况胶囊、首页空调卡同一个出口（帧优先 → 云端 → 熄火兜底），
      //   读 @Trace 镜像 acOnView 才能随帧变化重绘（现调 acOnState() 是静态读，不会触发）。
      Text(store.acOnView === 1 ? '空调开' : (store.acOnView === 0 ? '空调关' : '状态未知'))
        .fontSize(FS.cap)
        .fontColor(store.acOnView === 1 ? theme.p.accent : theme.p.textSub)
        .padding({ left: SP.s, right: SP.s, top: SP.xxs, bottom: SP.xxs })
        .borderRadius(RAD.pill)
        .border({ width: 1, color: store.acOnView === 1 ? theme.p.accent : theme.p.divider })
    }
    .width('100%')
    .padding(SP.l)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  @Builder
  paramCard() {
    Column({ space: SP.m }) {
      Text('参数')
        .fontSize(FS.h3)
        .fontColor(theme.p.text)
        .fontWeight(FontWeight.Medium)
        .width('100%')

      StepRow({
        label: '目标温度', value: this.temp, step: 1, min: 16, max: 32, unit: '℃',
        onSet: (v: number): void => {
          this.temp = v;
          // ★ 2026-11-10：与首页空调卡片共用同一个键，两处温度不再各说各话。
          Preferences.setAcSetTemp(v);
        },
      })
      Divider().color(theme.p.divider)
      StepRow({
        label: '运行时长', value: this.minutes, step: 5, min: 5, max: 60, unit: '分钟',
        onSet: (v: number): void => {
          this.minutes = v;
        },
      })
      Divider().color(theme.p.divider)
      StepRow({
        label: '预约开始', value: this.bookingMin, step: 5, min: 5, max: 120, unit: '分钟后',
        onSet: (v: number): void => {
          this.bookingMin = v;
        },
      })
    }
    .width('100%')
    .padding(SP.l)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  @Builder
  actionCard() {
    Column({ space: SP.s }) {
      Text(this.busy ? '下发中…' : '立即开空调 ' + Math.round(this.temp) + '℃ · ' + this.minutes + ' 分钟')
        .fontSize(FS.body)
        .fontColor(this.busy ? theme.p.textDim : theme.p.bg)
        .fontWeight(FontWeight.Medium)
        .width('100%')
        .textAlign(TextAlign.Center)
        .padding({ top: SP.m, bottom: SP.m })
        .borderRadius(RAD.m)
        .backgroundColor(this.busy ? theme.p.bgElev : theme.p.accent)
        .onClick((): void => {
          this.acNow();
        })

      Row({ space: SP.s }) {
        Text('预约 ' + this.bookingMin + ' 分钟后')
          .fontSize(FS.sub)
          .fontColor(theme.p.textSub)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .padding(SP.s)
          .borderRadius(RAD.m)
          .border({ width: 1, color: theme.p.textSub })
          .onClick((): void => {
            this.acBooking();
          })
        Text('关空调')
          .fontSize(FS.sub)
          .fontColor(theme.p.danger)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)
          .padding(SP.s)
          .borderRadius(RAD.m)
          .border({ width: 1, color: theme.p.danger })
          .onClick((): void => {
            this.acOff();
          })
      }
      .width('100%')
    }
    .width('100%')
    .padding(SP.l)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }
}
