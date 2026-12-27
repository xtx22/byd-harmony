import { promptAction } from '@kit.ArkUI';
import { bundleManager, common } from '@kit.AbilityKit';
import { theme } from '../../app/DesignSystem/ThemeStore';
import { FS, RAD, SP } from '../../app/DesignSystem/Tokens';
import { Router, Routes } from '../../app/Router';
import { Preferences } from '../../common/Preferences';
import { AdvParams } from '../../proximity/AdvParams';
import { Logger } from '../../common/Logger';
import { AppCtx } from '../../app/AppContext';
import { SysPerm } from '../../core/system/SysPerm';
// ★ 2026-11-17（用户：「把我的 tab 中所有的设置项的注释显示保持与波形采样调整设置中一致（长按显示）」）：
//   常驻灰字说明改成「长按标题就地弹说明」，与波形采样调整同一套手势 → 复用同一个 TipLabel。
import { TipLabel } from '../../app/widgets/TipLabel';
// ★ 3.06.94（对齐安卓 3.26.231）：控车确认三档设置的写入口。
import { cfmModeSet, CfmMode } from '../../common/ConfirmGate';
// ★ 2026-11-01（用户：「将设备后台运行时长更改为后台运行，显示已连续运行*分」）：
//   读数取本次进程启动时刻，进程被杀重启后从零累计。
// ★ 2026-11-03：该时刻从 CarNativeBridge 搬到 AppCtx（H5 桥整层已删除，
//   不能为了一个时间戳把 2000 行桥接代码留在工程里）。
// ★ 2026-11-03（用户：「删除设置中的数据与回执」）：「停止告警」按钮随该分类删除，
//   BleDaemon.stopAlarmByUser 不再有 UI 入口，故这里不再 import BleDaemon。

/**
 * 设置二级页的当前分类。
 *
 * NavDestination 的 pageMap 只拿得到路由名，分类参数走这个模块级变量
 * （push 是 UI 线程顺序执行，写入后立刻 push，子页 aboutToAppear 读取即可）。
 */
export class SettingsNav {
  static key: string = 'perm';

  static title(): string {
    // ★ ArkTS 规则 arkts-no-standalone-this：静态方法内不能用 this，直写类名。
    // ★ 2026-11-01（用户：「临近判断移动至权限与保活设置中」）：邻近判定不再是独立分类。
    // ★ 2026-11-03（用户：「删除设置中的数据与回执」）：data 分类整类删除，只剩 perm。
    if (SettingsNav.key === 'perm') {
      return '权限与保活';
    }
    return '设置';
  }
}

/** 设置一级页的分类菜单行。 */
interface MenuEntry {
  key: string;
  label: string;
  desc: string;
}

/** 开关行（自绘，避免用系统 List 样式把品牌色调冲掉）。 */
@ComponentV2
struct ToggleRow {
  @Param label: string = '';
  @Param desc: string = '';
  @Param on: boolean = false;
  @Event onToggle: (v: boolean) => void = (v: boolean): void => {
  };

  build() {
    Row({ space: SP.m }) {
      // ★ 2026-11-17：说明不再常驻（长按标题弹出，与「波形采样调整」同一套手势）。
      Row() {
        TipLabel({ label: this.label, tip: this.desc, fontSize: FS.body, fontColor: theme.p.text })
      }
      .layoutWeight(1)
      .justifyContent(FlexAlign.Start)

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

/** 数值步进行（不弹键盘：车控参数多是微调，键盘反而碍事）。 */
@ComponentV2
struct StepRow {
  @Param label: string = '';
  @Param value: number = 0;
  @Param step: number = 1;
  @Param min: number = 0;
  @Param max: number = 100;
  @Param unit: string = '';
  /** ★ 2026-11-01：值为 0 时改显这个文案（如「不限」），空串则照常显示数字。 */
  @Param zeroText: string = '';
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
        .backgroundColor('#26000000')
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
        .backgroundColor('#26000000')
        .border({ width: 1, color: theme.p.divider })
        .onClick((): void => {
          this.bump(this.step);
        })
    }
    .width('100%')
    .padding({ top: SP.xs, bottom: SP.xs })
  }

  private text(): string {
    if (this.value <= 0 && this.zeroText.length > 0) {
      return this.zeroText;
    }
    const n: number = Math.round(this.value * 100) / 100;
    return n.toString() + (this.unit.length > 0 ? ' ' + this.unit : '');
  }
}

/**
 * 「设置」一级页 —— ★ 2026-11-01（用户：「将原有的设置内容全部放到设置的二级菜单，
 * 分类分版块」）：本页只剩**分类菜单**，具体设置项全部下沉到 SettingsSubPage。
 *
 * 菜单只剩一类：权限与保活（守护+权限+保活+邻近判定单卡混排）。
 * ★ 2026-11-03（用户：「删除设置中的数据与回执」）：原第二类「数据与回执」整类删除，
 *   一级页因此只剩「权限与保活」一张菜单卡（外观三态卡照旧常驻）。
 * ★ 2026-11-01（用户：「临近判断移动至权限与保活设置中」）：原独立「邻近判定」分类取消，
 *   解锁/锁车确认轮数与锁车概率窗口并入「权限与保活」；「进入/退出阈值」两行已按要求删除。
 * （★ 2026-11-01：原「锁车联动」并入「自动化」组尾部小节；
 *   同日（用户：「蓝牙界面已有相关设置」）走近解锁/离开上锁/临时用车/常连/趋势/
 *   兜底熄火/锁车联动(关车窗·熄火) 已从设置移除，蓝牙页「控车设置」卡为唯一入口。
 *   同日（用户：「删除账号与云控/采样调参/提示与外观设置」「自动化合并至权限与保活」）：
 *   账号与云控、采样调参、提示与外观三分类整组删除；「自动化」组整卡并入「权限与保活」子页。）
 * （原「车况刷新」组与「自动化」里的轮询间隔重复，已并入自动化。）
 * （2026-11-22（用户：「删除权限与保活中的车辆轮询间隔设置」）：该行已整行删除。）
 */
@ComponentV2
export struct SettingsPage {
  /**
   * ★ 2026-11-01（fix74）：外观/主题入口回归。
   *   移植原生 UI 时把 H5 顶栏的 🌙（跟随系统→深色→浅色 三态循环）丢了，
   *   ThemeStore 本身支持三态、偏好也照存，但界面上再也改不回来 ——
   *   老用户若之前存过固定深/浅，等于被锁死。这里补一个三选一 chip 常驻一级页。
   */
  @Local modeSel: string = 'system';

  /**
   * ★ 2026-11-05（用户：「在设置中加关于卡片显示…版本号：跟随软件版本更新」）：
   *   版本号**运行时**读 bundleInfo（AppScope/app.json5 的 versionName），升包即变，不写死。
   * ★ 2026-11-05（用户：「版本号不再显示括号及括号内的内容，格式调整为 BYD控车-HMOS-2.04」）：
   *   只取 versionName，去掉「(versionCode)」后缀，前缀固定品牌串 —— 对外的版本标识统一成
   *   `BYD控车-HMOS-<versionName>`，仍随安装包变化。
   * ★ 2026-11-11（用户：「版本号修改为V3.01」）：展示时给版本号加 `V` 前缀。
   * ★ 2026-11-11（用户：「删版本号中的BYD控车-HMOS-，仅保留v3.01」）：
   *   品牌前缀整段删除，关于卡里只剩 `V3.01` —— 卡片标题已经是「关于」，值再带一遍产品名属重复。
   *   **只动展示层**：app.json5 的 versionName 仍保持 `3.01`（包管理规范是数字点分，
   *   写 `V3.01` 容易在校验/比大小时出岔子）。幂等：versionName 已以 V/v 开头就不再叠加。
   */
  @Local ver: string = '';

  aboutToAppear(): void {
    this.modeSel = theme.mode;
    this.ver = SettingsPage.readVersion();
  }

  /** 拼对外版本标识：`V<versionName>`（如 V3.01）；读不到就返回空串，不摆假数据。 */
  private static readVersion(): string {
    try {
      const info: bundleManager.BundleInfo =
        bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      const name: string = info.versionName;
      if (name.length === 0) {
        return '';
      }
      // ★ 2026-11-11：已带 V/v 就不再叠加（避免哪天 versionName 真被写成 V3.01 时变成 VV3.01）
      return (name.startsWith('V') || name.startsWith('v')) ? name : 'v' + name;
    } catch (e) {
      return '';
    }
  }

  /** 切主题（显式分支，避免字符串→ThemeMode 的断言，ArkTS 严格模式不接受）。 */
  private applyMode(key: string): void {
    if (key === 'dark') {
      theme.setMode('dark');
    } else if (key === 'light') {
      theme.setMode('light');
    } else {
      theme.setMode('system');
    }
    this.modeSel = theme.mode;
    Logger.add('[设置] 外观主题 → ' + this.modeSel);
  }

  /** 分类菜单（顺序即展示顺序）。 */
  private menus(): MenuEntry[] {
    return [
      // ★ 2026-11-01（用户：「临近判断移动至权限与保活设置中」）：独立「邻近判定」分类已拆掉，
      //   信号阈值/确认轮数并入「权限与保活」卡。
      // ★ 2026-11-03（用户：「删除设置中的数据与回执」）：原第二项 data 分类已整类删除
      //   （执行回执开关 / 控车记录 / 判定调试 / 停止告警）。控车记录看「台账」Tab，
      //   判定调试在「我的 → 调试与日志」，执行回执走偏好默认值（默认开启）。
      { key: 'perm', label: '权限与保活', desc: '守护自启 / 后台运行 / 夜间省电 / 蓝牙保活 · 蓝牙定位授权 · 通知栏管理 · 邻近判定' },
    ];
  }

  build() {
    Scroll() {
      Column({ space: SP.s }) {
        ForEach(this.menus(), (m: MenuEntry) => {
          Row({ space: SP.m }) {
            Column({ space: 3 }) {
              Text(m.label)
                .fontSize(FS.body)
                .fontColor(theme.p.text)
                .fontWeight(FontWeight.Medium)
              Text(m.desc)
                .fontSize(FS.cap)
                .fontColor(theme.p.textDim)
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)

            Text('›')
              .fontSize(FS.h3)
              .fontColor(theme.p.textDim)
          }
          .width('100%')
          .padding(SP.l)
          .backgroundColor(theme.p.cardGlass)
          .borderRadius(RAD.card)
          .border({ width: 1, color: theme.p.cardGlassStroke })
          .onClick((): void => {
            SettingsNav.key = m.key;
            Router.push(Routes.SETTINGS_SUB);
          })
        }, (m: MenuEntry) => m.key)

        // ★ fix74：外观（主题三态）常驻一级页，不用再进二级页找。
        this.appearanceCard()

        // ★ 2026-11-05（用户：「在设置中加关于卡片…」）：原为软件性质/作者/联系方式/版本号。
        // ★ 2026-11-11（用户：「关于页仅显示版本号」）：卡片只保留版本号一行。
        this.aboutCard()
      }
      .width('100%')
      // ★ 2026-11-01（用户：「所有的页面第一行内容从 y=140px 开始」）：top SP.m → 0，
      //   顶部起点统一由 Root 壳层钉在 140px（一级菜单与分类子页同规则）。
      .padding({ left: SP.page, right: SP.page, top: 0, bottom: SP.xxl })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(Color.Transparent)
  }

  /** 外观卡：主题三态（跟随系统 / 深色 / 浅色）。 */
  @Builder
  appearanceCard() {
    Column({ space: SP.m }) {
      Column({ space: 3 }) {
        Text('外观')
          .fontSize(FS.body)
          .fontColor(theme.p.text)
          .fontWeight(FontWeight.Medium)
        Text('跟随系统时随手机深浅色自动切换；固定深/浅只影响本应用')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')

      Row({ space: SP.s }) {
        this.modeChip('system', '跟随系统')
        this.modeChip('dark', '深色')
        this.modeChip('light', '浅色')
      }
      .width('100%')
    }
    .width('100%')
    .padding(SP.l)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  @Builder
  modeChip(key: string, label: string) {
    Text(label)
      .fontSize(FS.sub)
      .fontColor(this.modeSel === key ? theme.p.bg : theme.p.textSub)
      .fontWeight(this.modeSel === key ? FontWeight.Medium : FontWeight.Normal)
      .textAlign(TextAlign.Center)
      .layoutWeight(1)
      .height(36)
      .borderRadius(RAD.pill)
      .backgroundColor(this.modeSel === key ? theme.p.accent : '#26000000')
      .border({ width: 1, color: this.modeSel === key ? theme.p.accent : theme.p.divider })
      .onClick((): void => {
        this.applyMode(key);
      })
  }

  /**
   * 关于卡 —— ★ 2026-11-05（用户：「在设置中加关于卡片显示：软件性质/作者/联系方式/版本号」）。
   *   版本号取 @Local ver（aboutToAppear 里实时读 bundleInfo），随安装包版本自动更新。
   * ★ 2026-11-05（用户：「删除关于下方的注释」）：标题下的说明行
   *   「个人测试版，非官方发布；版本号跟随安装包自动更新」已删，卡内只留标题 + 信息行。
   * ★ 2026-11-09（用户：「设置中关于卡片最后一行加特别鸣谢：@乐乐」）：
   *   版本号之后新增「特别鸣谢 · @乐乐」，与联系方式同一套主色高亮。
   * ★ 2026-11-11（用户：「关于页仅显示版本号」）：软件性质/作者/联系方式/特别鸣谢
   *   四行连同分隔线一并删除，卡内只剩标题 + 版本号一行 —— 其余信息不再对外展示，
   *   也不必再维护一份会过期的文案。`readVersion()` 与 @Local ver 保留（版本号仍要显示）。
   * ★ 3.06.74（用户：「关于中加入作者：在远方à，开发者：乐乐，邮箱 your@email.com」）：
   *   版本号上方补三行署名 —— 作者 / 开发者 / 邮箱，顺序固定，版本号仍留在最后一行。
   */
  @Builder
  aboutCard() {
    Column({ space: SP.m }) {
      Text('关于')
        .fontSize(FS.body)
        .fontColor(theme.p.text)
        .fontWeight(FontWeight.Medium)
        .width('100%')

      // ★ 海豹分支：去掉作者行，署名为本车（开发者：唐志华 / 邮箱）
      this.aboutRow('开发者', '唐志华')
      this.aboutRow('邮箱', '940423845@qq.com')
      this.aboutRow('版本号', this.ver.length > 0 ? this.ver : '—')
    }
    .width('100%')
    .padding(SP.l)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.card)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  /**
   * 关于卡的一行：左标签、右值。
   * ★ 2026-11-11：`accent` 参数随「联系方式 / 特别鸣谢」两行一起删除 —— 现在只剩版本号，
   *   不再需要主色高亮分支（少一个永远传 false 的入参）。
   */
  @Builder
  aboutRow(label: string, value: string) {
    Row({ space: SP.m }) {
      Text(label)
        .fontSize(FS.sub)
        .fontColor(theme.p.textDim)
        .layoutWeight(1)
      Text(value)
        .fontSize(FS.sub)
        .fontColor(theme.p.text)
        .textAlign(TextAlign.End)
    }
    .width('100%')
    .padding({ top: SP.s, bottom: SP.s })
  }
}

/**
 * 「设置」二级页 —— 按分类渲染版块。
 *
 * 原则不变：**每一行都必须有真实落点**。旧版踩过的坑是"设置了但不生效"（假开关）——
 * 比如「两次锁车间隔」对应的守卫被删掉后设置项还在，用户调半天没有任何作用。
 * 所以这里只暴露：
 *   · Preferences 里真正被守护读取的开关/阈值；
 *   · AdvParams 白名单里的采样参数（每个都在 ProximityEngine / BleDaemon 生效）。
 */
@ComponentV2
export struct SettingsSubPage {
  @Local autoStart: boolean = true;
  // ★ 2026-11-01（用户：「将临近判断设置中的进入阈值及退出阈值删除」）：
  //   enterTh/exitTh 两个 @Local 随该两行一并移除（阈值不再手调，走标定层/默认值）。
  // ★ 2026-11-07：初值 5 → 1（与 ProximityDefaults.DEBOUNCE 同步；实际值由 aboutToAppear 读盘覆盖）。
  @Local debounceN: number = 1;
  @Local lockConfirm: number = 3;
  @Local windowHits: number = 15;
  @Local nightMode: boolean = true;
  // ★ 2026-11-09（用户：「喂狗模式改为蓝牙保活模式，喂狗间隔改为保活节拍」）：
  //   界面叫「蓝牙保活模式」，真源仍是 Preferences.dogModeEnabled/setDogMode。
  //   消费方 GattProbe（后台+未连接+不在车边时按节拍发起连接，维持系统蓝牙检测通过）。
  // ★ 2026-11-17（用户：「保活节拍固化为 30S，不再可以设置」）：节拍已写死 30s，
  //   dogSec 这个 UI 状态随「保活节拍」行一并删除。
  @Local dogOn: boolean = true;
  // ★ 3.06.94（对齐安卓 3.26.231）：控车确认模式（sensitive=只拦危险动作[默认] / all / off）。
  @Local cfmMode: string = 'sensitive';
  // ★ 2026-11-01（用户：「将设备后台运行时长更改为后台运行，显示已连续运行*分」）：
  //   该行由「可调时长」改为「只读读数」——展示本次进程连续运行时长（进程被杀重启后从零累计）。
  @Local runText: string = '已连续运行 0 分';
  /** 读数刷新定时器（页面在场时每 20 秒对一次表，离场即清）。 */
  private runTimer: number = -1;
  // ★ 2026-11-01（用户：「蓝牙界面已有相关设置」）：
  //   原下沉的 常连模式/趋势解锁+跨度/锁后兜底熄火+延迟/走近解锁/离开上锁/临时用车/
  //   锁车联动(关车窗·熄火) 全部移除，蓝牙页「控车设置」卡是唯一设置入口。
  // ★ 2026-11-01（用户：「删除账号与云控/采样调参/提示与外观设置」）：
  //   account/adv/look 三组及其状态（screenScan/sndVol/soundOn/alarmOn/themeMode/
  //   advItems/账号密码PIN/通道偏好/登录态）全部移除。
  /** 蓝牙/定位权限是否齐全（未授权时守护扫不到车机，必须给入口）。 */
  @Local bleOk: boolean = false;
  // ★ 2026-11-01（用户：「后台保活/电池优化更改为通知栏管理」）：
  //   该行改为「通知栏管理」，展示应用通知开关状态，点击拉授权弹窗或跳通知管理。
  @Local notifyOn: boolean = false;
  // ★ 2026-11-01（用户：「将原有设置的设置项全部移到设置中」）：夜间省电时段保留。
  // ★ 2026-11-03（用户：「删除设置中的数据与回执」）：receiptOn 状态随该分类一并删除
  //   （执行回执真源 Preferences.receiptEnabled 默认 true，BleDaemon 照常按默认值执行）。
  @Local nightStart: string = '23:00';
  @Local nightEnd: string = '06:30';

  aboutToAppear(): void {
    // ★ 3.06.94：读控车确认模式（默认只拦危险动作）。
    this.cfmMode = Preferences.get('cfm_mode', 'sensitive');
    this.reload();
    this.tickUptime();
    if (this.runTimer < 0) {
      this.runTimer = setInterval((): void => {
        this.tickUptime();
      }, 20000);
    }
  }

  aboutToDisappear(): void {
    if (this.runTimer >= 0) {
      clearInterval(this.runTimer);
      this.runTimer = -1;
    }
  }

  /** 刷新「后台运行」读数：不足 1 小时只显分钟，超过则显「N 小时 M 分」。 */
  private tickUptime(): void {
    const min: number = Math.max(0, Math.floor((Date.now() - AppCtx.procStartMs) / 60000));
    if (min < 60) {
      this.runText = '已连续运行 ' + min + ' 分';
      return;
    }
    const h: number = Math.floor(min / 60);
    const m: number = min % 60;
    this.runText = m > 0 ? '已连续运行 ' + h + ' 小时 ' + m + ' 分' : '已连续运行 ' + h + ' 小时';
  }

  private reload(): void {
    this.autoStart = Preferences.autoStartEnabled();
    // ★ 媒体蓝牙抑制的设置项在蓝牙页（2026-11-07 恢复），本页不重复放；
    //   这里也没有它自己的运行参数可回显（判据只有连接态一个布尔量）。
    // ★ 2026-11-01：进入/退出阈值回显随该两行一起删除（阈值走标定层/默认值）。
    this.debounceN = Preferences.debounceN();
    // 「锁车确认轮数」真源在 AdvParams（prox.farConfirmMs 换算），避免双真源打架。
    this.lockConfirm = AdvParams.lockConfirmRounds();
    this.windowHits = Preferences.lockWindowHits();
    this.nightMode = Preferences.nightModeEnabled();
    // ★ 2026-11-22（用户：「删除权限与保活中的车辆轮询间隔设置」）：
    //   轮询节拍已由 BleDaemon.desiredPollSec() 全权决定（前台 5s / 后台 60s / 夜间 900s），
    //   不再有用户可调项，这里也就不再回显 status_poll。
    this.dogOn = Preferences.dogModeEnabled();
    // ★ 2026-11-17：保活节拍已固定 30s，不再回显盘里的旧值。
    // ★ 2026-11-01（用户：「删除账号与云控设置」）：账号/密码/PIN/通道偏好回显已移除。
    this.nightStart = Preferences.nightStart();
    this.nightEnd = Preferences.nightEnd();
    const ctx: common.UIAbilityContext | null = AppCtx.get();
    this.bleOk = ctx === null ? false : SysPerm.bleAllGranted(ctx);
    SysPerm.notifyEnabled().then((on: boolean): void => {
      this.notifyOn = on;
    });
  }

  /** 通知栏管理：未开启拉授权弹窗、已开启跳应用详情，回来后刷新状态。 */
  private manageNotify(): void {
    const ctx: common.UIAbilityContext | null = AppCtx.get();
    if (ctx === null) {
      return;
    }
    SysPerm.manageNotify(ctx).then((): void => {
      setTimeout((): void => {
        SysPerm.notifyEnabled().then((on: boolean): void => {
          this.notifyOn = on;
        });
      }, 1500);
    });
  }

  build() {
    Scroll() {
      Column({ space: SP.l }) {
        // ★ 2026-11-01（用户：「将权限与保活的所有设置都放在一起，不用分类」）：
        //    原「自动化」「权限与保活」两组合一卡，不再分子版块。
        if (SettingsNav.key === 'perm') {
          this.groupPerm()
        }
      }
      .width('100%')
      // ★ 2026-11-01（用户：「所有的页面第一行内容从 y=140px 开始」）：top SP.m → 0，
      //   顶部起点统一由 Root 壳层钉在 140px（一级菜单与分类子页同规则）。
      .padding({ left: SP.page, right: SP.page, top: 0, bottom: SP.xxl })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(Color.Transparent)
  }

  /**
   * ★★★ 2026-11-14（用户：「把现在页面的『权限与保活』几个字作为标题栏，删除后面的注释文字」）：
   *   NavDestination 的系统标题栏已由 Root 关掉（hideTitleBar），这里自己画这一条标题栏——
   *   只留「权限与保活」，原来跟在后面的「守护与系统限制都在这里」按用户要求删除。
   *   排版照搬 Root.navTitle（FS.h3 / Medium / 44vp 高），左内边距 0：页面容器本身已带
   *   SP.page 内边距，所以标题与下面卡片的左边缘严格对齐（真机 text bounds 不再偏 4vp）。
   */
  @Builder
  pageTitleBar(t: string) {
    Row() {
      Text(t)
        .fontSize(FS.h3)
        .fontColor(theme.p.text)
        .fontWeight(FontWeight.Medium)
    }
    .width('100%')
    .height(44)
    .alignItems(VerticalAlign.Center)
  }


  @Builder
  groupPerm() {
    Column() {
      this.pageTitleBar('权限与保活')
      Column({ space: SP.s }) {
        // ── ★ 2026-11-01（用户：「将权限与保活的所有设置都放在一起，不用分类」）：
        //    原「自动化」组的守护项并入本卡顶部，与权限/保活项同卡混排。 ──
        // ★ 2026-11-22（用户：「删除权限与保活中的车辆轮询间隔设置」）：
        //   「车况轮询间隔」StepperRow 整行删除 —— 节拍固定为 前台 5s / 后台 60s / 夜间 900s。
        ToggleRow({
          label: '进 App 自动启动守护',
          desc: '打开 App 就拉起蓝牙守护，无需手动到蓝牙页开',
          on: this.autoStart,
          onToggle: (v: boolean): void => {
            this.autoStart = v;
            Preferences.setAutoStart(v);
          },
        })
        Divider().color(theme.p.divider)
        ToggleRow({
          label: '夜间省电',
          desc: '时段内自动降频：断连重试 8→60秒、轮询≥15分钟、采样 0.5→3秒；走近照常即时解锁',
          on: this.nightMode,
          onToggle: (v: boolean): void => {
            this.nightMode = v;
            Preferences.setNightMode(v);
            Logger.add('[设置] 夜间省电：' + (v ? '开' : '关'));
          },
        })
        if (this.nightMode) {
          Row({ space: SP.s }) {
            TextInput({ text: this.nightStart, placeholder: '开始 HH:mm' })
              .fontSize(FS.sub)
              .fontColor(theme.p.text)
              .placeholderColor(theme.p.textDim)
              .placeholderFont({ size: FS.cap })
              .height(38)
              .layoutWeight(1)
              .backgroundColor('#26000000')
              .borderRadius(RAD.s)
              .border({ width: 1, color: theme.p.divider })
              .onChange((v: string): void => {
                this.nightStart = v;
                Preferences.setNightWindow(this.nightStart, this.nightEnd);
              })
            TextInput({ text: this.nightEnd, placeholder: '结束 HH:mm' })
              .fontSize(FS.sub)
              .fontColor(theme.p.text)
              .placeholderColor(theme.p.textDim)
              .placeholderFont({ size: FS.cap })
              .height(38)
              .layoutWeight(1)
              .backgroundColor('#26000000')
              .borderRadius(RAD.s)
              .border({ width: 1, color: theme.p.divider })
              .onChange((v: string): void => {
                this.nightEnd = v;
                Preferences.setNightWindow(this.nightStart, this.nightEnd);
              })
          }
          .width('100%')
          .margin({ top: SP.xs })
        }
        Divider().color(theme.p.divider)
        Row({ space: SP.m }) {
          Row() {
            TipLabel({
              label: '蓝牙与定位权限',
              tip: '未授权时守护扫不到车机，自动解锁/上锁都不会生效。授权后本行右侧显示「已授权」。',
              fontSize: FS.body,
              fontColor: theme.p.text,
            })
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.Start)

          if (this.bleOk) {
            Text('已授权')
              .fontSize(FS.cap)
              .fontColor(theme.p.ok)
              .padding({ left: SP.s, right: SP.s, top: SP.xxs, bottom: SP.xxs })
              .borderRadius(RAD.pill)
              .border({ width: 1, color: theme.p.ok })
          } else {
            Text('去授权')
              .fontSize(FS.cap)
              .fontColor(theme.p.bg)
              .padding({ left: SP.m, right: SP.m, top: SP.xs, bottom: SP.xs })
              .borderRadius(RAD.pill)
              .backgroundColor(theme.p.accent)
              .onClick((): void => {
                const ctx: common.UIAbilityContext | null = AppCtx.get();
                if (ctx === null) {
                  return;
                }
                SysPerm.requestBle(ctx).then((ok: boolean): void => {
                  this.bleOk = ok;
                  promptAction.showToast({
                    message: ok ? '权限已授予' : '仍有权限被拒，可到应用详情里手动开启',
                    duration: 2600,
                  });
                });
              })
          }
        }
        .width('100%')

        // ── ★ 2026-11-01（用户：「后台保活/电池优化更改为通知栏管理」）──
        Divider().color(theme.p.divider)
        Row({ space: SP.m }) {
          Row() {
            TipLabel({
              label: '通知栏管理',
              tip: '开启后长时任务状态显示在通知栏；在这里开启应用通知或跳转通知管理。' +
                '注意：系统按 CAR_KEY 子模式生成的卡片文案（「关闭卡片后无感车钥匙将失效」）由系统决定，App 改不了。',
              fontSize: FS.body,
              fontColor: theme.p.text,
            })
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.Start)

          if (this.notifyOn) {
            Text('已开启')
              .fontSize(FS.cap)
              .fontColor(theme.p.ok)
              .padding({ left: SP.s, right: SP.s, top: SP.xxs, bottom: SP.xxs })
              .borderRadius(RAD.pill)
              .border({ width: 1, color: theme.p.ok })
          } else {
            Text('去开启')
              .fontSize(FS.cap)
              .fontColor(theme.p.bg)
              .padding({ left: SP.m, right: SP.m, top: SP.xs, bottom: SP.xs })
              .borderRadius(RAD.pill)
              .backgroundColor(theme.p.accent)
              .onClick((): void => {
                this.manageNotify();
              })
          }
        }
        .width('100%')

        // ── ★ 2026-11-06（用户：「删除主动省电停守护」）──
        //   「设备后台运行时长」整条链路（Preferences.bgRunMin → BleDaemon.armBgLimit
        //   → pauseByBgLimit 到点停守护）已删除：退后台只要息屏保活着，守护永远常驻。
        //   本行保留为只读读数：展示本次进程连续运行时长（与 H5 保活卡「后台运行」同源）。
        Divider().color(theme.p.divider)
        Row({ space: SP.m }) {
          Row() {
            TipLabel({
              label: '后台运行',
              tip: '应用进程连续运行时长；被系统回收后会从零重新累计。',
              fontSize: FS.body,
              fontColor: theme.p.text,
            })
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.Start)

          Text(this.runText)
            .fontSize(FS.body)
            .fontColor(theme.p.accent)
        }
        .width('100%')
        .padding({ top: SP.s, bottom: SP.s })

        // ★★★ 2026-11-17（用户：「保活节拍固化为 30S，不再可以设置，保留蓝牙保活模式开关即可」）：
        //   原来这里跟着开关出现的「保活节拍 15~120s」步进行整行删除 —— 节拍写死 30s
        //   （GattProbe.dogFeedMs() 直接返回常量），盘里的旧值不再参与计算。
        Divider().color(theme.p.divider)
        ToggleRow({
          label: '蓝牙保活模式',
          desc: '后台未连接且不在车边时，按 30 秒一拍发起一次蓝牙连接，让系统持续认定「正在使用蓝牙」，避免长时任务被清理（节拍已固化，不可调）',
          on: this.dogOn,
          onToggle: (v: boolean): void => {
            this.dogOn = v;
            Preferences.setDogMode(v);
            Logger.add('[设置] 蓝牙保活模式：' + (v ? '开' : '关'));
          },
        })

        // ★★★ 2026-11-14（用户：「删除解锁确认轮数、锁车确认轮数、锁车概率窗口」）：
        //   这三行整组删除（连同上面那条 Divider）。
        //   轮数/窗口不再由用户手调，改由代码侧默认值决定 —— 语义没有消失，只是不再暴露：
        //     · 解锁确认轮数 → Preferences.clampDebounceN / 默认 1 轮；
        //     · 锁车确认轮数 → AdvParams 的 prox.farConfirmMs（5000ms ≈ 20 轮）；
        //     · 锁车概率窗口 → FAR_WINDOW_ROUNDS/HITS（18 轮 15 命中）。
        //   ⚠ 盘里的旧键仍在（qinl_store 里的 historically 值不删），只是 UI 不再给入口。

        Divider().color(theme.p.divider)
        // ★★★ 3.06.94（对齐安卓 3.26.231 审核）：控车确认三档。
        //   默认「只拦危险动作」——解锁/后备箱开·关/启动/熄火/升窗/透气先弹确认；
        //   「全部确认」所有控车按钮都弹；「不确认」全部直接执行（连危险动作也不弹，
        //   文案如实警告，安卓 1739 行同口径）。
        Row({ space: SP.s }) {
          Text('控车确认')
            .fontSize(FS.body)
            .fontColor(theme.p.text)
            .layoutWeight(1)
          ForEach([['sensitive', '只拦危险'], ['all', '全部确认'], ['off', '不确认']],
            (o: string[]) => {
              Text(o[1])
                .fontSize(FS.cap)
                .fontColor(this.cfmMode === o[0] ? theme.p.onAccent : theme.p.textSub)
                .padding({ left: SP.s, right: SP.s, top: 6, bottom: 6 })
                .borderRadius(RAD.pill)
                .backgroundColor(this.cfmMode === o[0] ? theme.p.accent : Color.Transparent)
                .border({ width: 1, color: this.cfmMode === o[0] ? theme.p.accent : theme.p.divider })
                .onClick((): void => {
                  this.cfmMode = o[0];
                  cfmModeSet(o[0] as CfmMode);
                })
            }, (o: string[]): string => o[0])
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .padding(SP.l)
      .backgroundColor(theme.p.cardGlass)
      .borderRadius(RAD.card)
      .border({ width: 1, color: theme.p.cardGlassStroke })
      .margin({ top: SP.s })
    }
    .width('100%')
  }
}
