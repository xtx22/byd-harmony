import { theme } from './ThemeStore';
import { FS, RAD, SP } from './Tokens';

/**
 * 通用表单控件（设置页 / 空调页共用）。
 *
 * 为什么自绘而不用系统 List/ListItem + 原生控件：
 *  ① 系统 Toggle 的默认轨道色会把品牌青冲掉；
 *  ② 数值项用「−／+」步进代替键盘输入 —— 车控参数多为微调（温度、轮数、毫秒），
 *     弹键盘既慢又容易把 250 输成 2500。Stepper 天然带 min/max，越界自动夹住。
 */

/** 开关行。 */
@ComponentV2
export struct ToggleRow {
  @Param label: string = '';
  @Param desc: string = '';
  @Param on: boolean = false;
  @Event onToggle: (v: boolean) => void = (v: boolean): void => {
  };

  build() {
    Row({ space: SP.m }) {
      Column({ space: 2 }) {
        Text(this.label)
          .fontSize(FS.body)
          .fontColor(theme.p.text)
        if (this.desc.length > 0) {
          Text(this.desc)
            .fontSize(FS.cap)
            .fontColor(theme.p.textDim)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Toggle({ type: ToggleType.Switch, isOn: this.on })
        .selectedColor(theme.p.accent)
        .onChange((v: boolean): void => {
          this.onToggle(v);
        })
    }
    .width('100%')
    .padding({ top: SP.s, bottom: SP.s })
  }
}

/** 数值步进行。 */
@ComponentV2
export struct StepRow {
  @Param label: string = '';
  @Param value: number = 0;
  @Param step: number = 1;
  @Param min: number = 0;
  @Param max: number = 100;
  @Param unit: string = '';
  @Event onSet: (v: number) => void = (v: number): void => {
  };

  private bump(delta: number): void {
    let v: number = this.value + delta;
    if (v < this.min) {
      v = this.min;
    }
    if (v > this.max) {
      v = this.max;
    }
    this.onSet(v);
  }

  private text(): string {
    const n: number = Math.round(this.value * 100) / 100;
    return n.toString() + (this.unit.length > 0 ? ' ' + this.unit : '');
  }

  build() {
    Row({ space: SP.s }) {
      Text(this.label)
        .fontSize(FS.body)
        .fontColor(theme.p.text)
        .layoutWeight(1)

      Text('−')
        .fontSize(FS.h3)
        .fontColor(theme.p.textSub)
        .width(32)
        .height(32)
        .textAlign(TextAlign.Center)
        .borderRadius(RAD.s)
        .backgroundColor(theme.p.bgElev)
        .border({ width: 1, color: theme.p.divider })
        .onClick((): void => {
          this.bump(-this.step);
        })

      Text(this.text())
        .fontSize(FS.body)
        .fontColor(theme.p.accent)
        .constraintSize({ minWidth: 62 })
        .textAlign(TextAlign.Center)

      Text('+')
        .fontSize(FS.h3)
        .fontColor(theme.p.textSub)
        .width(32)
        .height(32)
        .textAlign(TextAlign.Center)
        .borderRadius(RAD.s)
        .backgroundColor(theme.p.bgElev)
        .border({ width: 1, color: theme.p.divider })
        .onClick((): void => {
          this.bump(this.step);
        })
    }
    .width('100%')
    .padding({ top: SP.xs, bottom: SP.xs })
  }
}
