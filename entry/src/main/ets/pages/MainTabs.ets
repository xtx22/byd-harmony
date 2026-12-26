import { curves } from '@kit.ArkUI';
import { theme } from '../app/DesignSystem/ThemeStore';
import { FS, MOTION } from '../app/DesignSystem/Tokens';
import { Logger } from '../common/Logger';
import { store } from '../core/store/AppStore';
import { HomeView } from '../feature/home/HomeView';
import { BleView } from '../feature/ble/BleView';
import { TripsView } from '../feature/trips/TripsView';
import { MineView } from '../feature/mine/MineView';
import { SELFHEAL_PROBE_ID } from '../app/SelfHeal';
// ★ 3.06.13（对齐安卓 3.24.16）：云端登录失效常驻提示条（9001/9002/9003）
import { CloudLoginLost } from '../common/CloudLoginLost';

/**
 * ★ 2026-11-11（用户：「减少第一帧的绘制量」）：Root → MainTabs 的非响应式控制通道。
 *
 * 为什么不用 @Param / @Event：
 *   那两者都必须出现在 Root 的 build() 表达式里，一旦出现就建立响应式依赖 ——
 *   `vBle` 这类标记一变，Root 整棵树（Navigation + Backdrop + PageBg + 悬浮
 *   TabBar + 闪屏）就要全部重新 diff，而这正是本次要消掉的那部分开销。
 *   这里用普通对象上的闭包做单向调用：MainTabs 挂载时把自己的方法登记进来，
 *   Root 在生命周期里直接调 —— 全程不经过任何 @Local，Root 不会被标脏。
 *
 * 生命周期：MainTabs 是 Root 唯一的内容子组件，全进程只有一个实例；
 *   aboutToDisappear 会把闭包复位成空实现，避免调到已销毁的组件。
 */
export class TabsCtl {
  /** 确保第 i 页内容已构建（懒构建标记置 true）。 */
  ensure: (i: number) => void = (): void => {};
  /** 进后台：丢掉**非当前页**的内容树。 */
  dropOthers: (cur: number) => void = (): void => {};
  /** 进后台：丢掉指定页的内容树（当前页延迟释放用）。 */
  dropOne: (i: number) => void = (): void => {};
  /** 当前 Tab 下标（Root 的定时器要用，不建立响应式依赖）。 */
  cur: () => number = (): number => 0;
  /**
   * ★ 2026-11-12（白屏自愈）：卸载全部内容树，下一拍只重建当前页。
   * Root 的 SelfHeal 判定「内容区空白」时调它 —— 等价旧线 WebView 的 refresh()。
   */
  rebuildAll: () => void = (): void => {};
  /**
   * ★ 2026-11-12（白屏自愈）：第 i 页的内容树当前是否在挂载状态。
   * 白屏探针要它兜底：Tabs 节点有尺寸不代表内容出来了 ——
   * 后台深释放后若 ensureTab 没跑，页面上只有骨架，DOM 式探测看不出异常。
   */
  built: (i: number) => boolean = (): boolean => false;
  /**
   * ★ 3.06.10：回前台后把非当前页**错开**预热（Root 在当前页重建完成后调用）。
   *   目的：切页时不再撞上未构建的占位骨架（用户看到的就是"闪黑块"）。
   */
  prewarm: (cur: number) => void = (): void => {};
  /**
   * ★ 2026-11-17（用户：「鸿蒙端可以左右滑动切换页面，为避免冲突，在波形图中前后滑动
   *   不触发滑动切换页面」）：波形画布被按住/拖动期间临时关掉 Tabs 横滑。
   *   false 只在画布手指按下的那一段启用，抬手/取消立刻恢复 —— 别的区域照常横滑切页。
   */
  swipe: (on: boolean) => void = (): void => {};
  /**
   * ★ 3.06.13：回前台重查「云端登录失效」（对齐安卓 visibilitychange 回前台重查）。
   *   30s 轮询在后台会被系统压住，回来那拍必须立刻查一次，否则提示条要到半分钟后才出现。
   */
  refreshCloud: () => void = (): void => {};
}

export const tabsCtl: TabsCtl = new TabsCtl();

/** 单个 Tab 的内容高度（19 图标 + 2 间距 + 文字 ≈ 42）——高亮层与内容层必须同高才对齐。 */
const TAB_H: number = 42;
/** 图标边长（vp）。光晕宽度按它换算，图标尺寸改了两处必须一起改（glassTab 里也读这个常量）。 */
const ICON_SIZE: number = 19;
/** 底栏左右内边距（与 glassTabBar 的 padding 保持一致，用于换算每个 tab 的格宽）。 */
const TAB_PAD: number = 6;
/**
 * 底栏总高度（vp）。**固定值，不加任何运行时安全区**。
 *
 * ★ 2026-11-13 四轮（用户：「将 tab 栏高度恢复至 v1 原来的高度（深浅色主题保持一致高度）」）。
 *
 * 这个 71 是**对着参考图 v1.jpeg 标定出来的实测值**（本机 vp2px(100) = 350，d = 3.5）：
 *   · 参考图 v1：栏顶亮线 y=2582 ⇒ 栏高 250px
 *   · 11-05 两次加高后（54 + px2vp(40) + 6）：y=2484 ⇒ 栏高 348px，下方空一大片
 *   · 71vp 首帧实测：y=2584 ⇒ 248px（与参考图差 2px，属亮线厚度）
 *   71 的构成：内容 42 + 顶部内边距 6 + 手势条呼吸区 23。
 *
 * ⚠ 曾经的写法 `.height(DOCK_H + SystemBars.bottomInset())` 是个**时序陷阱**，已删除：
 *   底栏本身就是贴到屏幕最下沿的（expandSafeArea 铺进手势条区），底部安全区已经算在
 *   71 的 23vp 里了，再加一次就等于把栏体向上顶 36vp。
 *   而且 bottomInset() 由窗口避让区异步量出来 —— 首帧读到 0（高度 248px，正确），
 *   主题切换 / 页面重建时读到 36vp（高度 374px，图标整体上移 126px）。
 *   这就是用户报的「深浅色主题高度不一致」：不是主题有差别，是**重建时机**有差别。
 *   改成常量后两个主题恒等，也不再受避让区测量的快慢影响。
 */
const DOCK_H: number = 71;
/**
 * ★ 2026-11-13 五轮（用户：「要光晕，不要光晕胶囊，光晕为渐变虚化，跟视频一致」）：
 *
 *   胶囊方案作废，回到二轮定稿的**径向渐变圆形光晕**（渐变虚化，无 blur）：
 *   亮核从图标背后透出来，向外一路羽化到全透明 —— 这才是"光"，而不是一块板。
 *
 *   与二轮的差别只剩两点（本轮其余要求照旧）：
 *   · 纵向圆心 = TAB_H/2（图标+文字整块的中心），整团光都落在栏内；
 *   · 渐入渐出时长再减半：40 / 85ms（见下）。
 */
/**
 * 光晕圆心的纵向位置（内容区坐标）。
 *
 * ★ 2026-11-13 五轮：图标中心（14）→ 图标+文字整块的中心（21）。
 *   栏高回到 71 之后，圆心定在 14 会让上半圈越过栏顶（见 GLOW_D_FACTOR 注释）；
 *   改到 21 = TAB_H/2，上下各留 27vp，光晕才整团待在栏内。
 *   顺带也更像"整格 tab 被点亮"，而不是只给图标打光。
 */
const GLOW_CY: number = TAB_H * 0.5;
/**
 * 光晕直径 = 格宽 × 该系数。
 *
 * ★ 2026-11-13 五轮：0.95 → 0.72。栏高回到 v1 的 71vp 之后，0.95 格（86vp）的光晕
 *   会从栏顶溢出到页面上 —— 实测栏外 30px 处仍有可测的青色（栏顶 2584，光晕 2554 就开始亮）。
 *   0.72 格 ≈ 65vp：可见半径 0.85 × 32.5 ≈ 28vp，纵向正好落在栏体 −6~48 的范围里。
 */
const GLOW_D_FACTOR: number = 0.72;
/**
 * 高亮动画时长倍率。
 * ★ 正常 = 1。调成 5 是用来**逐帧看形变**的：hdc 没有 screenrecord，
 *   只能靠 snapshot_display 连拍，而 480ms 的动画在连拍间隔里根本抓不到中间态。
 *   改完必须改回 1（或用 grep 确认没有遗留）。
 */
const HL_ANIM_K: number = 1;
/**
 * 光晕亮起时长（0 → 不透明）。
 * ★ 2026-11-13 四轮（用户：「光晕渐入渐出的时间缩短一半」）：80 → 40。
 *   连同上轮 160→80，相对最初的 160 已经快 4 倍。
 *   ⚠ 40ms ≈ 2~3 帧，已是"按下去就亮"的极限，再短就没有渐入可言。
 */
const GLOW_IN_MS: number = 40;
/** 光晕横向追随时长（弹簧，末端轻微过冲）。 */
const GLOW_MOVE_MS: number = 420;
/** 位移落位后多久开始淡出 —— 切换动画走完才收，早了看起来像"闪一下"。 */
const GLOW_OUT_DELAY_MS: number = 420;
/** 淡出时长（同时向外扩一点再散掉，比直接调透明度更像"羽化消散"）。★ 170 → 85，同样减半。 */
const GLOW_OUT_MS: number = 85;
/**
 * ★ 3.06.10（用户：「后台切回来主界面，切换页面时闪黑块」）：
 *   占位骨架的色块改成**极淡**的半透明白。
 *
 * 原来直接沿用 theme.p.card（深色卡片底 + 描边），压在近黑的页背景上，
 * 视觉上就是三四块"黑块"闪一下 —— 用户看到的正是它。改成 6% 白之后，
 * 占位读起来是"页面正在出"的浅色骨架；节点数量、布局与绘制成本与原来完全相同
 * （仍是零文字、零图片、零 Path）。
 */
const SKEL_TONE: string = 'rgba(255,255,255,0.06)';

/**
 * 内容区：四页 Tab + 悬浮玻璃 TabBar。
 *
 * ★ 2026-11-11（用户：「减少第一帧的绘制量」）：为什么从 Root 里拆出来。
 *
 *   22:48 那次实测（双击唤醒 → 系统解锁动画期 vsync 缺失 3s）暴露了一件事：
 *   回前台那一拍，只要 Root 里**任何一个 @Local 被写**，Root 整棵树都要重新
 *   走一遍 build + diff —— 而 Root 底下挂着 Navigation、Backdrop（全屏渐变）、
 *   PageBg（全屏背景图）、悬浮 TabBar（实时 backdropBlur）与闪屏层。这些节点
 *   本身没变，却要在最贵的一帧里全部重新求值。
 *
 *   拆开之后：tabSel / vHome / vBle / vTrips / vMine 全部住在这里，
 *   状态一变只重建这一个组件（四段 TabContent + 底部胶囊），Root 的外壳
 *   （背景两层 + Navigation + 闪屏）一个节点都不动。
 *
 *   ⚠ 这不能改变"系统在解锁动画期不给 vsync"的事实，但能把应用自己在那一帧
 *     要做的事压到最小 —— 拿到 vsync 之后能立刻出帧，而不是再排一段长队。
 */
@ComponentV2
export struct MainTabs {
  /** 当前 Tab。⚠ 不能叫 tabIndex：与 CustomComponent 内置的 .tabIndex() 属性同名会类型冲突。 */
  @Local tabSel: number = 0;
  /** 自绘悬浮 Tab 需要控制器来切页。 */
  private tabsCtrl: TabsController = new TabsController();

  /**
   * ★ 2026-11-13（用户：「把 tab 切换参考视频中的动画效果及背景换为液态玻璃效果」）：
   *   选中态的状态量。为什么单拆一个 hlIdx 而不直接用 tabSel：
   *
   *   `tabSel` 只在 `Tabs.onChange` 时更新，而 onChange 要等翻页动画（MOTION.base=220ms）
   *   走完才回调 —— 拿它驱动高亮，会变成「页面滑完了、光晕才开始追」，视频里的效果是
   *   **手指一按光晕就走**。所以点击瞬间先改 hlIdx（图标/文字同步变色、光晕起滑），
   *   横滑翻页时由 onChange 补上；两边都判 `hlIdx !== index` 防重复触发。
   */
  @Local hlIdx: number = 0;
  /** 底栏内容区实测宽度（vp）。只靠百分比没法算「跨格位移」，必须量一次。 */
  @Local barW: number = 0;
  /** 光晕圆心 x（相对内容区左边缘）。用 animateTo 动它 = 光晕滑过去。 */
  @Local hlCx: number = 0;
  /**
   * ★ 2026-11-13 二轮（用户：「仅切换时显示，切换完成后隐藏，切换时有渐变效果」）：
   *   光晕不再常驻，改成"切换时亮一下、落位后散掉"。这三个量就是那一下：
   *
   *     glowA  整体不透明度 0 → 1 → 0（渐入渐出的主干）
   *     glowS  等比缩放（x = y，**始终是正圆**）：亮起时 0.84 → 1 往外"涨"，
   *            淡出时 1 → 1.14 继续外扩，配合透明度下降 = 羽化消散
   *
   *   ⚠ 缩放必须等比：11-13 一轮曾用 scale.y 把方块压扁成横向椭圆，
   *     那是为了在胶囊底下铺一条光带；现在没有胶囊了，椭圆会显得像"压扁的色块"。
   */
  @Local glowA: number = 0;
  @Local glowS: number = 1;
  /**
   * 淡出的"世代号"：连点时旧的那次淡出不能把新点的光晕关掉。
   * 定时器回调里比对世代，只有最新一次允许收光。
   */
  private glowGen: number = 0;
  private glowTimer: number = -1;

  /**
   * ★ 2026-11-03（appfreeze 复盘）：**Tab 懒构建开关**。
   *
   *   07:38 主线程卡死 6 秒被杀，栈顶在 skia/rosen_text 的文本对象析构 ——
   *   那一刻正在把 4 个 Tab 的内容树整体重建。进程已在后台保活 5 小时 26 分，
   *   机身热等级 3（降频）+ 系统存储服务拥塞，一帧塞 4 页的布局就顶穿了 6 秒红线。
   *
   *   所以每个 Tab 的内容只在"第一次访问"时才构建（默认只有车辆页）；
   *   进后台时再把**非当前 Tab** 的标记清掉，把回前台要重建的量压到 1 页。
   *   切走再切回来是重建（几十到百来个节点，交互上无感）。
   *
   *   ⚠ 用 4 个独立 boolean 而不是 boolean[]：V2 的 @Local 对数组元素的观察
   *     依赖代理，行为不如标量确定，这里要的是"改了就一定重建"。
   */
  @Local vHome: boolean = true;
  @Local vBle: boolean = false;
  @Local vTrips: boolean = false;
  @Local vMine: boolean = false;
  /**
   * ★ 2026-11-17（用户：「在波形图中前后滑动不触发滑动切换页面」）：
   *   Tabs 的横滑开关。波形画布按下时由 `tabsCtl.swipe(false)` 置假，抬手恢复。
   */
  @Local swipeOn: boolean = true;
  /**
   * ★ 3.06.13（对齐安卓 3.24.16）：云端登录失效常驻提示条。
   *   安卓是「顶栏下方一条」，本端挂在内容区最顶（四页共用），30s 轮询一次快照；
   *   点 × 只静音本次会话（状态在 CloudLoginLost，不落盘）。
   */
  @Local cloudLost: boolean = false;
  @Local cloudLostCode: string = '';
  @Local cloudLostText: string = '';
  private cloudLostTimer: number = -1;

  aboutToAppear(): void {
    // 把自身能力登记给 Root（见文件头 TabsCtl 的说明）
    tabsCtl.ensure = (i: number): void => {
      this.ensureTab(i);
    };
    tabsCtl.dropOthers = (cur: number): void => {
      this.dropOthers(cur);
    };
    tabsCtl.dropOne = (i: number): void => {
      this.dropOne(i);
    };
    tabsCtl.cur = (): number => this.tabSel;
    tabsCtl.rebuildAll = (): void => {
      this.rebuildAll();
    };
    tabsCtl.built = (i: number): boolean => this.builtAt(i);
    // ★ 3.06.10（用户：「后台切回来，切换页面时闪黑块」）：回前台预热其余三页
    tabsCtl.prewarm = (cur: number): void => {
      this.prewarmOthers(cur);
    };
    // ★ 2026-11-17（波形画布在拖的时候不许横滑切页）
    tabsCtl.swipe = (on: boolean): void => {
      if (this.swipeOn !== on) {
        this.swipeOn = on;
      }
    };
    // ★ 3.06.13：登录失效提示条 —— 挂载即查一次，之后每 30s 轮询
    this.refreshCloudLost();
    tabsCtl.refreshCloud = (): void => {
      this.refreshCloudLost();
    };
    this.cloudLostTimer = setInterval((): void => {
      this.refreshCloudLost();
    }, 30 * 1000);
    // ★ 3.06.17（用户：「冷启动后切换页面仍有，类似页面未加载的样子」）：
    //   冷启动只有车辆页会建（vHome=true，其余 false → 骨架）。原来只有"回前台"才预热，
    //   冷启动这一轮没预热，所以头几次切页必然撞上骨架 + 新页首帧布局，看着像"没加载"。
    //   启动后按 300/600/900ms 错开建另外三页：错峰和回前台同一套策略，不会四页挤一帧
    //   （11-03 的 appfreeze 就是那么来的）。
    this.prewarmOthers(this.tabSel, 300);
  }

  /** 30s 一次（+ 回前台由 Root 调一次）：把 CloudLoginLost 的快照刷到界面。 */
  private refreshCloudLost(): void {
    const i = CloudLoginLost.info();
    if (this.cloudLost !== i.lost) {
      this.cloudLost = i.lost;
    }
    if (this.cloudLostCode !== i.code) {
      this.cloudLostCode = i.code;
    }
    if (this.cloudLostText !== i.banner) {
      this.cloudLostText = i.banner;
    }
  }

  aboutToDisappear(): void {
    // ★ 2026-11-13 二轮：光晕的淡出定时器必须在这里掐掉 —— 组件已销毁还回调 animateTo
    //   会对着失效的 UIContext 求值（实机上表现为一条无主报错日志）。
    if (this.glowTimer >= 0) {
      clearTimeout(this.glowTimer);
      this.glowTimer = -1;
    }
    // ★ 3.06.13：提示条轮询也要掐掉（组件销毁后回调写 @Local 会报无主错误）
    if (this.cloudLostTimer >= 0) {
      clearInterval(this.cloudLostTimer);
      this.cloudLostTimer = -1;
    }
    tabsCtl.ensure = (): void => {};
    tabsCtl.dropOthers = (): void => {};
    tabsCtl.dropOne = (): void => {};
    tabsCtl.cur = (): number => 0;
    tabsCtl.rebuildAll = (): void => {};
    tabsCtl.built = (): boolean => false;
    tabsCtl.swipe = (): void => {};
    tabsCtl.refreshCloud = (): void => {};
    // ★ 3.06.10：预热定时器一并掐掉
    for (let i = 0; i < this.prewarmTimers.length; i++) {
      if (this.prewarmTimers[i] >= 0) {
        clearTimeout(this.prewarmTimers[i]);
        this.prewarmTimers[i] = -1;
      }
    }
    tabsCtl.prewarm = (): void => {};
  }

  /**
   * ★ 3.06.10（用户：「后台切回来主界面，切换页面时闪黑块」）：
   *   **回前台后把其余三页依次预热**，切页时就不会撞上未构建的骨架（那正是"黑块"）。
   *
   * 为什么必须留时间差：回前台那一拍系统刚给回 vsync，同时重建 4 页会重演
   * 11-03 的 appfreeze（4 页布局挤一帧、文本析构顶穿 6 秒）。所以：
   *   · 当前页由 Root 的 120ms 定时器优先重建（用户此刻看的就是它）；
   *   · 其余页按 400/800/1200ms 错开，每拍只建一页，代价摊进空闲帧。
   * 页面本来就没被丢（built 已为 true）时直接跳过，不白建。
   */
  private prewarmTimers: number[] = [-1, -1, -1, -1];

  private prewarmOthers(cur: number, base: number = 400): void {
    const order: number[] = [];
    for (let i = 0; i < 4; i++) {
      if (i !== cur) {
        order.push(i);
      }
    }
    for (let k = 0; k < order.length; k++) {
      const idx: number = order[k];
      if (this.builtAt(idx)) {
        continue;
      }
      const slot: number = k;
      const delay: number = base + slot * base;
      if (this.prewarmTimers[idx] !== -1) {
        clearTimeout(this.prewarmTimers[idx]);
        this.prewarmTimers[idx] = -1;
      }
      this.prewarmTimers[idx] = setTimeout((): void => {
        this.prewarmTimers[idx] = -1;
        if (!this.builtAt(idx)) {
          this.ensureTab(idx);
          Logger.add('[UI] 预热 Tab ' + idx + '（错开 ' + delay + 'ms）');
        }
      }, delay);
    }
  }

  /** 确保第 i 个 Tab 的内容已构建（切换前调用，避免出现空白帧）。 */
  private ensureTab(i: number): void {
    if (i === 0 && !this.vHome) {
      this.vHome = true;
    } else if (i === 1 && !this.vBle) {
      this.vBle = true;
    } else if (i === 2 && !this.vTrips) {
      this.vTrips = true;
    } else if (i === 3 && !this.vMine) {
      this.vMine = true;
    }
  }

  /**
   * ★ 2026-11-03：进后台时丢弃**非当前 Tab** 的构建标记。
   *   只丢弃、不主动清数据 —— 各页的 aboutToAppear/aboutToDisappear 都是成对的
   *   （BleView startScope/stopScope、TripsView watch/unwatch），重建安全。
   */
  private dropOthers(cur: number): void {
    let dropped: number = 0;
    if (cur !== 0 && this.vHome) {
      this.vHome = false;
      dropped++;
    }
    if (cur !== 1 && this.vBle) {
      this.vBle = false;
      dropped++;
    }
    if (cur !== 2 && this.vTrips) {
      this.vTrips = false;
      dropped++;
    }
    if (cur !== 3 && this.vMine) {
      this.vMine = false;
      dropped++;
    }
    if (dropped > 0) {
      Logger.add('[UI] 进后台 → 释放 ' + dropped + ' 个非当前 Tab（回前台只需重建当前页）');
    }
  }

  /** 进后台 1.5s 后把当前 Tab 的内容树也丢掉（见 Root.scheduleBgCurrentTabDrop）。 */
  private dropOne(i: number): void {
    let dropped: boolean = false;
    if (i === 0 && this.vHome) {
      this.vHome = false;
      dropped = true;
    } else if (i === 1 && this.vBle) {
      this.vBle = false;
      dropped = true;
    } else if (i === 2 && this.vTrips) {
      this.vTrips = false;
      dropped = true;
    } else if (i === 3 && this.vMine) {
      this.vMine = false;
      dropped = true;
    }
    if (dropped) {
      Logger.add('[UI] 后台深度释放 → 当前 Tab 内容树已卸载（回前台重建当前页）');
    }
  }

  /**
   * ★ 2026-11-12（白屏自愈）：卸载全部 Tab 内容树，下一帧只重建当前页。
   *
   * 为什么这么"土"：ArkUI 没有「重新加载页面」的 API，能真正销毁重建子树的
   * 只有 if 分支翻转。这里复用已有的懒构建开关 —— vXxx true → false 会把
   * 内容组件整个卸掉（切到 fgSkeleton），false → true 再新建一份，效果等价
   * 旧线 WebView 的 controller.refresh()。
   *
   * ⚠ 必须在**下一帧**才置回 true：同一拍里 true → false → true 会被 ArkUI
   *   合并成"没有变化"，一个节点都不会重建（这是这套写法唯一容易踩的坑）。
   *   32ms ≈ 两帧，足够让卸载先落地。
   */
  private rebuildAll(): void {
    const cur: number = this.tabSel;
    this.vHome = false;
    this.vBle = false;
    this.vTrips = false;
    this.vMine = false;
    Logger.add('[白屏自愈] 重载 → 卸载四个 Tab 内容树，下一帧重建 Tab ' + cur);
    setTimeout((): void => {
      this.ensureTab(cur);
    }, 32);
  }

  /** 第 i 页的内容树当前是否挂载（供 SelfHeal 的白屏探针判断）。 */
  private builtAt(i: number): boolean {
    if (i === 0) {
      return this.vHome;
    }
    if (i === 1) {
      return this.vBle;
    }
    if (i === 2) {
      return this.vTrips;
    }
    if (i === 3) {
      return this.vMine;
    }
    return false;
  }

  // ───────────────── 液态玻璃高亮（★ 2026-11-13）─────────────────

  /** 每个 tab 的格宽（四个等分）。未量到宽度前返回 0，调用方据此跳过绘制。 */
  private cellW(): number {
    return this.barW > 0 ? this.barW / 4 : 0;
  }

  /** 第 i 格的中心 x。 */
  private cellCenter(i: number): number {
    return this.cellW() * (i + 0.5);
  }

  /**
   * 光晕直径（vp）= 格宽 × GLOW_D_FACTOR。
   * 渐变的可见范围只到半径的 ~85%（更外面是全透明），所以「直径 0.72 格」
   * 实际看起来是一团 ≈0.6 格宽的青雾裹在图标周围。
   */
  private glowSize(): number {
    return this.cellW() * GLOW_D_FACTOR;
  }

  /**
   * 底栏内容区尺寸变化（首帧 / 旋转 / 分屏）。只量一次宽度，换算格宽。
   *
   * ⚠ 这里**不做动画**：宽度变化时格宽跟着变，光晕必须立刻落到新位置，
   *   否则会看到它从旧位置"游"过去。首帧同理（barW 从 0 变成实数的那一刻）。
   */
  private onBarResize(w: number): void {
    if (isNaN(w) || w <= 0) {
      return;
    }
    if (Math.abs(w - this.barW) < 0.5) {
      return;
    }
    this.barW = w;
    this.hlCx = this.cellCenter(this.hlIdx);
  }

  /**
   * 切到第 i 格：光晕追过去，亮起 → 落位 → 散掉。
   *
   * ★ 2026-11-13 二轮（用户：「光晕…仅切换时显示，切换完成后隐藏，切换时有渐变效果」）：
   *   三条动画分相位，而不是一条"移动 + 变形"：
   *
   *     ① `glowA` 40ms 渐入（EaseOut）    —— 手指一按就亮，不能等页面翻完；
   *     ② `hlCx`  420ms 弹簧            —— 光晕从旧格追到新格（springMotion 0.58/0.86，
   *                                        末端轻微过冲，是视频里那股"被拽过去"的手感）；
   *     ③ `glowA` 再等 420ms、85ms 渐出  —— 位移落位之后才收光，收的时候
   *                                        `glowS` 同时外扩到 1.12 = 光在散，不是被关掉。
   *
   * ★ 2026-11-13 四轮（用户：「光晕渐入渐出的时间缩短一半」）：①③ 再由 80/170 减半到 40/85，
   *   位移那段（420ms）没动 —— 它管的是"追到目标"，不是渐变。
   *   ⚠ 40ms 已经接近"按下去就亮"的极限（2~3 帧），再短就没有渐入可言了。
   *
   * 为什么淡出用定时器而不是 chain 动画：ArkUI 的 animateTo 没有"动画结束再开下一段"
   *   的原生串联（除非用 keyframeAnimateTo，但那条路没法读回目标值），定时器 + 世代号
   *   是这里最不容易出错的做法 —— 连点时靠 glowGen 保证只有最后一次能收光。
   */
  private slideHighlight(i: number): void {
    this.hlIdx = i;
    const w: number = this.cellW();
    if (w <= 0) {
      return;
    }
    const gen: number = ++this.glowGen;
    const target: number = this.cellCenter(i);
    const ui: UIContext = this.getUIContext();

    // 上一轮已经完全熄灭 → 让它从"更小"重新生出来（α≈0 时跳缩放值看不出来）
    if (this.glowA <= 0.02) {
      this.glowS = 0.84;
    }
    ui.animateTo({ duration: GLOW_IN_MS * HL_ANIM_K, curve: Curve.EaseOut }, (): void => {
      this.glowA = 1;
      this.glowS = 1;
    });

    if (Math.abs(target - this.hlCx) < 0.5) {
      this.hlCx = target;
    } else {
      ui.animateTo({ duration: GLOW_MOVE_MS * HL_ANIM_K, curve: curves.springMotion(0.58, 0.86) }, (): void => {
        this.hlCx = target;
      });
    }

    if (this.glowTimer >= 0) {
      clearTimeout(this.glowTimer);
    }
    this.glowTimer = setTimeout((): void => {
      this.glowTimer = -1;
      // 期间又切了页 → 这次淡出作废（新的一次会自己安排收光）
      if (this.glowGen !== gen) {
        return;
      }
      ui.animateTo({ duration: GLOW_OUT_MS * HL_ANIM_K, curve: Curve.EaseIn }, (): void => {
        this.glowA = 0;
        this.glowS = 1.12;
      });
    }, GLOW_OUT_DELAY_MS * HL_ANIM_K);
  }

  build() {
    // 悬浮 Tab 必须放在 Navigation **内层**（由 Root 保证）：
    //   放外层时它会把二级页（设置/调试/台账详情）也盖住，
    //   而 NavDestination 是在 Navigation 内压栈的，放里面就天然被二级页盖掉。
    Stack({ alignContent: Alignment.Bottom }) {
      // ★ 3.06.13（对齐安卓 3.24.16）：登录失效提示条占一行，把内容整体下推；
      //   正常情况下这个 if 不成立，Column 里只剩 Tabs，布局与旧版逐像素一致。
      Column() {
        if (this.cloudLost) {
          this.cloudLostBar()
        }
        Tabs({ barPosition: BarPosition.End, index: this.tabSel, controller: this.tabsCtrl }) {
        // ★ 2026-11-03：内容按访问懒构建（见 vHome/vBle/vTrips/vMine 注释）。
        //   TabContent 本身必须留着，否则 tab 数量/顺序会变。
        // ★ 2026-11-11：vXxx=false 时画骨架而不是留白 —— 回前台那一拍当前 Tab
        //   恰好是 false（后台已被深度释放），所以骨架天然就是"裸帧占位"，
        //   不需要再额外引入一个 fgBare 之类的状态。
        TabContent() {
          if (this.vHome) {
            HomeView()
          } else {
            this.fgSkeleton()
          }
        }

        TabContent() {
          if (this.vBle) {
            BleView()
          } else {
            this.fgSkeleton()
          }
        }

        TabContent() {
          if (this.vTrips) {
            TripsView()
          } else {
            this.fgSkeleton()
          }
        }

        TabContent() {
          if (this.vMine) {
            MineView()
          } else {
            this.fgSkeleton()
          }
        }
      }
      // ★ 系统 TabBar 已隐藏：它自带浅色基底，深色主题下会被洗成灰白条
      //   （三次实测记录见 docs/界面改版-音乐App风格.md），改用下面的 glassTabBar。
      .barHeight(0)
      // ★ 2026-11-01（用户：「使页面tab左右滑动可以切换页面」）：
      //   打开 Tabs 自带的内容区横滑切页（原 scrollable(false) 关闭）。
      // ★ fix82（用户：「蓝牙信号波形图删除单指左右拖动看历史功能…
      //   将 tab 页面滑动切换功能加回来」）：蓝牙页曾因示波器横拖回看与
      //   切页手势打架而整页禁滑，现在回看已删，四页统一恢复横滑切页；
      //   原先「画布触摸时 REJECT 切页」的手势判定一并去掉（不再需要）。
      .scrollable(this.swipeOn)
      // ★ 3.06.16（用户：「分析切换页面闪屏的原因…怎么取消这个闪屏」）：
      //   原来这里是 `MOTION.base`（220ms）—— 系统 Tabs 的翻页动画是把**两个页面同时**
      //   横向平移：过渡的 220ms 里屏幕上左半是旧页、右半是新页，中间一道缝，
      //   两页内容（车辆 hero 卡 / 蓝牙波形 / 台账卡片）互相顶着走；再叠上底部栏
      //   高亮还在 220ms 里渐变，就出现"旧页高亮 + 新页内容"同框 —— 观感就是闪一下。
      //   设为 0 = 瞬时切页：点击/横滑抬手后直接换页，一分过渡帧都不渲染。
      .animationDuration(0)
      .onChange((index: number): void => {
        this.tabSel = index;
        // ★ 2026-11-13：横滑翻页只会走这里（点击在 onClick 已经滑过了）——
        //   判 hlIdx 不等才补一次，避免点击路径双重触发、光晕亮两遍。
        if (this.hlIdx !== index) {
          this.slideHighlight(index);
        }
        // ★ 2026-11-03：先确保该页已构建，再谈刷新（懒构建后这是必经一步）
        this.ensureTab(index);
        // ★ fix77：切到「我的」时重读授权态（扫码授权回来后卡片要立刻翻绿）
        if (index === 3) {
          store.refreshKeyOn();
        }
      })
      .layoutWeight(1)
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Start)

      this.glassTabBar()
    }
    .width('100%')
    .height('100%')
    // ★ 2026-11-12（白屏自愈）：内容区探针。Root 的 SelfHeal 每 10 秒用
    //   getRectangleById 查这个 id 的尺寸 —— 查不到（节点没挂上）或宽高为 0，
    //   就判定白屏并触发重载。id 只在挂载期间存在，所以这也隐含"MainTabs 活着"。
    .id(SELFHEAL_PROBE_ID)
  }

  /**
   * ★ 2026-11-11（用户：「要」）：回前台裸帧期的占位骨架。
   *
   * 刻意做到这么"素"：转场会把整屏图层按 6.31 倍缩放渲染（22:09 证据：
   * MemAllocator::Resize 229→308→458→593MB，尺寸比例恒等于屏幕 1316:2832），
   * 这一帧里节点越多越贵。这里只有几块空的圆角色板 —— 没有文字对象、
   * 没有 Image、没有 Path，布局与绘制成本几乎为零，却能让人看出"页面在出"，
   * 而不是"点回来一片空像是卡死"。
   */
  /**
   * ★ 3.06.13（对齐安卓 3.24.16「扫码线登录失效」常驻提示条）。
   *   一条贴在内容区最顶（四页共用），点 × 只静音本次会话。
   *   文案里必须带 code 与后果 —— 安卓源码写得很清楚：用户只会觉得"蓝牙不好使"，
   *   不知道是云端登录掉了，而老钥匙车的锁车复核/自动解锁兜底全指着这条云。
   */
  @Builder
  cloudLostBar() {
    Row({ space: 8 }) {
      Column({ space: 2 }) {
        Text('云端登录已失效（' + this.cloudLostCode + '）')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(theme.p.warn)
          .width('100%')
        Text('蓝牙失败时无法用云端兜底，锁车复核也不可用。请到「账号与授权」重新扫码登录。')
          .fontSize(11)
          .fontColor(theme.p.textSub)
          .width('100%')
          .maxLines(3)
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Text('×')
        .fontSize(18)
        .fontColor(theme.p.textSub)
        .width(32)
        .height(32)
        .textAlign(TextAlign.Center)
        .onClick((): void => {
          CloudLoginLost.mute();
          this.cloudLost = false;
        })
    }
    .width('100%')
    .padding({ left: 14, right: 8, top: 8, bottom: 8 })
    .backgroundColor('#33FF9F0A')
    .border({ width: { bottom: 1 }, color: theme.p.warn })
  }

  @Builder
  fgSkeleton() {
    Column({ space: 14 }) {
      // 标题条 + 右侧圆形按钮位
      Row() {
        Column().width(132).height(20).borderRadius(10).backgroundColor(SKEL_TONE)
        Blank()
        Column().width(30).height(30).borderRadius(15).backgroundColor(SKEL_TONE)
      }
      .width('100%')

      // 主卡片
      Column()
        .width('100%')
        .height(172)
        .borderRadius(22)
        .backgroundColor(SKEL_TONE)

      // 两列小卡
      Row({ space: 14 }) {
        Column().width('47%').height(96).borderRadius(18).backgroundColor(SKEL_TONE)
        Column().width('47%').height(96).borderRadius(18).backgroundColor(SKEL_TONE)
      }
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 8 })
    // 骨架不吃触摸：回前台这 120ms 里用户已经在滑动/点按，事件要照常落到
    // Tabs 与页面上，不能被占位层吞掉。
    .hitTestBehavior(HitTestMode.None)
  }

  /**
   * ★ 2026-11-13（用户：「把 tab 切换参考视频中的动画效果及背景换为液态玻璃效果」）：
   *   **底栏 = 液态玻璃**，由四层叠出来（②③④ 全是 hitTest None 的装饰层）：
   *
   *     ① 基色 + backdropBlur  —— 透过它能看到从下面滚过的内容（fix81/fix100 定稿保留）
   *     ② 上沿高光渐变          —— 玻璃的"厚度"：越往上越亮，向下渐隐到全透明
   *     ③ 上沿 1vp 折射线       —— 液态玻璃的硬边。只描**顶边**一道：满铺贴边时若四面描边，
   *                                左右两道会变成屏幕边上的竖线（11-05 已踩过）
   *     ④ 切换光晕（仅切换时出现）—— 径向渐变圆形光晕，见 hlGlow
   *
   * 形态**没有改**：仍是「与屏幕同宽、无圆角、无边框」的满铺 dock（11-05 用户定稿）。
   * 换材质靠 ②③④ 三层质感，而不是把栏体改成浮起来的胶囊。
   *
   * ★ 2026-11-13 二轮（用户：「删除高亮胶囊…仅切换时显示，切换完成后隐藏」）：
   *   原先 ④ 是「光斑 + 玻璃透镜胶囊」两层常驻，选中项底下永远压着一枚白胶囊。
   *   现在两样都没了 —— 静止时栏体是干净的玻璃，只有图标在变色；
   *   一切换，一团青雾在图标位置上亮起、追过去、散掉。
   */
  @Builder
  glassTabBar() {
    Stack({ alignContent: Alignment.TopStart }) {
      // ② 上沿高光：整栏宽，0 → 42% 高度内从亮到全透明
      Column()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 180,
          colors: [[theme.p.dockSheen, 0], [Color.Transparent, 0.42]],
        })
        .hitTestBehavior(HitTestMode.None)

      // ③ 上沿折射线
      Column()
        .width('100%')
        .height(1)
        .backgroundColor(theme.p.dockEdge)
        .hitTestBehavior(HitTestMode.None)

      // ④ 内容区：光晕层在下、四个 tab 在上（没有常驻胶囊，见 glassTabBar 注释）
      Column() {
        Stack({ alignContent: Alignment.TopStart }) {
          this.hlGlow()
          Row() {
            this.glassTab(0, '车辆', $rawfile('icons/ic_tab_vehicle.svg'), true)
            // ★ 2026-11-05（fix128b，用户：「白色部分镂空，参考车辆TAB栏图标样式，颜色也统一」）：
            //   蓝牙 tab 改回单色 SVG（蓝牙符文实心、三角内部镂空），与其他三个 tab 一样
            //   靠 fillColor 统一变色：选中主题色 / 未选中 textDim。
            this.glassTab(1, '蓝牙', $rawfile('icons/ic_tab_ble.svg'), true)
            this.glassTab(2, '台账', $rawfile('icons/ic_tab_trips.svg'), true)
            this.glassTab(3, '我的', $rawfile('icons/ic_tab_settings.svg'), true)
          }
          .width('100%')
          .height(TAB_H)
        }
        .width('100%')
        .height(TAB_H)
        // 量这一次宽度只为换算格宽（跨格位移没法用百分比写），onAreaChange 只在
        // 首帧 / 旋转 / 分屏时触发，不是每帧回调。
        .onAreaChange((_o: Area, n: Area): void => {
          this.onBarResize(this.lenToVp(n.width));
        })
      }
      .width('100%')
      .padding({ left: TAB_PAD, right: TAB_PAD, top: 6 })
    }
    // ★ 2026-11-05（用户：「tab栏…与屏幕同宽，不留圆角及边框，满铺」）：
    //   宽度 100%、圆角 0、不描整圈边 —— 栏体与屏幕左右边缘齐平，是贴底的 dock。
    .width('100%')
    // ★ 2026-11-13 四轮（用户：「将 tab 栏高度恢复至 v1 原来的高度（深浅色主题保持一致高度）」）：
    //   高度 = 固定常量，**不再加 SystemBars.bottomInset()**（原因见 DOCK_H 注释：
    //   底部安全区已含在 71 的 23vp 里，再加一次会让栏体在"重建后"突然长高 36vp）。
    .height(DOCK_H)
    .margin({ bottom: 0 })
    .borderRadius(0)
    // ★ 2026-11-05（用户：「满铺」）：外层 Stack 只铺到安全区，底部手势条那条不属于它 ——
    //   必须把栏体自己扩进底部安全区，玻璃底/模糊才能真正贴到屏幕最下沿（真机截图确认过
    //   不加的话栏底下方会留一条背景色空隙）。内容是顶对齐锚定栏顶的，扩展只往下长。
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
    // ★ fix81：25% 透明 + 背后实时模糊，两者必须成对（只降透明度没有模糊，
    //   内容从下面滚过会糊成脏色；只模糊不给底色，深色页面上又看不出玻璃质感）。
    // ★ fix100：模糊半径 22 → 14/10，底色 0x40 → 0x59（约 35%）——22px 的大半径
    //   backdrop 每帧都要重新采样身后内容，是常驻开销；降一档 + 底色调实一点，观感差别很小。
    // ★ 2026-11-13：色值搬进令牌（dockGlass），模糊半径沿用 fix100 —— 液态玻璃的
    //   "通透感"改由 ② 高光 + ③ 折射线提供，不再靠继续提高模糊半径（那是纯性能开销）。
    .backgroundColor(theme.p.dockGlass)
    .backdropBlur(theme.isDark ? 14 : 10)
    // ★ 阴影方向：栏体已贴到屏幕最下沿，offsetY 朝下的阴影全在屏幕外看不见，
    //   改成轻微朝上（offsetY −3）当「上沿浮起」的柔和过渡，代替整圈描边。
    .shadow({ radius: 18, color: '#66000000', offsetY: -3 })
  }

  /**
   * 选中项的**圆形光晕**：圆心在图标中心，仅切换时亮起、落位后散掉。
   *
   * ★ 2026-11-13 五轮（用户：「要光晕，不要光晕胶囊，光晕为渐变虚化，跟视频一致」）：
   *   胶囊方案（borderRadius + blur）作废。三轮/四轮两版胶囊的问题一致 ——
   *   胶囊是"有形状的东西"：实心区太小就看不见、实心区一大就成了"底板/色块"，
   *   怎么调都在这两个失败态之间摆。径向渐变没有这个问题：
   *   中心最亮 → 向外单调羽化到全透明，任何一档亮度下读起来都是"光"。
   *
   * 实现要点（二轮定稿，实测有效）：
   *   · 画**正方形**再等比 scale：径向渐变的外圈是圆的，方框四条边必须都落在
   *     渐变最外圈（全透明）处，否则边上会出现硬切口；
   *   · 渐变四段停位：亮核 0~20%、过渡到外圈色 40%、**85% 就收透** ——
   *     最后 15% 是"平的 0"，否则最外圈剩一丝 alpha，浅色主题下能看出圆的轮廓；
   *   · 圆心 = TAB_H/2：图标+文字整块的中心，上下各留 27vp，光晕不会溢出栏顶；
   *   · scale 绕自身中心缩放，offset 按**未缩放**的方框算。
   */
  @Builder
  hlGlow() {
    if (this.barW > 0) {
      Row()
        .width(this.glowSize())
        .height(this.glowSize())
        .radialGradient({
          center: ['50%', '50%'],
          radius: this.glowSize() * 0.5,
          colors: [
            [theme.p.dockGlowCore, 0],
            [theme.p.dockGlowCore, 0.20],
            [theme.p.dockGlow, 0.40],
            [Color.Transparent, 0.85],
          ],
        })
        // 等比缩放保证圆始终是圆：亮起时 0.84→1（光往外涨），淡出时 1→1.12（散开）
        .scale({ x: this.glowS, y: this.glowS })
        .opacity(this.glowA)
        .offset({
          x: this.hlCx - this.glowSize() * 0.5,
          y: GLOW_CY - this.glowSize() * 0.5,
        })
        .hitTestBehavior(HitTestMode.None)
    }
  }

  /** 面积回调给的是 Length（可能是 '360vp' 这种字符串），统一换成 vp 数值。 */
  private lenToVp(v: Length): number {
    if (typeof v === 'number') {
      return v;
    }
    if (typeof v === 'string') {
      const f: number = parseFloat(v);
      return isNaN(f) ? 0 : f;
    }
    return 0;
  }

  @Builder
  glassTab(i: number, label: string, icon: Resource, tintable: boolean) {
    Column({ space: 2 }) {
      if (tintable) {
        Image(icon)
          .width(ICON_SIZE)
          .height(ICON_SIZE)
          .fillColor(this.hlIdx === i ? theme.p.accent : theme.p.textDim)
          // ★ 2026-11-13：选中图标微放大 —— 视频里选中项不只是变色，块面也"顶起来"一点。
          .scale({ x: this.hlIdx === i ? 1.08 : 1, y: this.hlIdx === i ? 1.08 : 1 })
          .draggable(false)
          .animation({ duration: MOTION.base, curve: Curve.FastOutSlowIn })
      } else {
        // 彩色 PNG（fix128 蓝牙椭圆图）：fillColor 对位图不生效也不需要，保持原色
        Image(icon)
          .width(ICON_SIZE)
          .height(ICON_SIZE)
          .draggable(false)
      }
      Text(label)
        .fontSize(9)
        .fontColor(this.hlIdx === i ? theme.p.accent : theme.p.textDim)
        .fontWeight(this.hlIdx === i ? FontWeight.Medium : FontWeight.Normal)
        .animation({ duration: MOTION.base, curve: Curve.FastOutSlowIn })
    }
    .layoutWeight(1)
    .height(TAB_H)
    .justifyContent(FlexAlign.Center)
    // ★ 2026-11-13 二轮（用户：「删除高亮胶囊…仅切换时显示，切换完成后隐藏」）：
    //   选中态的常驻表达只剩**图标/文字变色 + 图标微放大**（11-05 的定稿其实就是这样），
    //   光晕不再是"选中底板"，只在切换的一瞬间亮起又散掉。
    //   点击即滑：不等 onChange（它要等 220ms 翻页动画结束），否则手一按没反应、很迟钝。
    .onClick((): void => {
      // ★ 2026-11-03：点击即建（不等 onChange），避免切过去先闪一帧空白
      const wasBuilt: boolean = this.builtAt(i);
      this.ensureTab(i);
      if (this.hlIdx !== i) {
        this.slideHighlight(i);
      }
      if (wasBuilt) {
        this.tabsCtrl.changeIndex(i);
        return;
      }
      // ★ 3.06.17（冷启动切页仍像"页面未加载"）：这一页本来没建过 —— 同一拍里
      //   `vBle=true` 只是置了标记，真正挂内容树要等这一帧的构建；如果立刻 changeIndex，
      //   系统会先把**骨架**画出来再换成内容，观感就是"页面没加载"。
      //   所以先让新内容树在这帧落地（页面此刻还在旧页，看不见），两帧后再切。
      //   ⚠ 64ms ≈ 两帧：一帧挂树、一帧布局；比这更短会切回骨架。
      setTimeout((): void => {
        this.tabsCtrl.changeIndex(i);
      }, 64);
    })
  }
}
