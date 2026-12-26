import { promptAction } from '@kit.ArkUI';
import { theme } from '../../app/DesignSystem/ThemeStore';
import { FS, RAD, SP } from '../../app/DesignSystem/Tokens';
import { CmdLogEntry, CmdLogStat, CmdLogStore, daysAgoStart, fmtTime } from '../../common/CmdLogStore';
import { ModelTitle } from '../../app/widgets/ModelTitle';

/** 筛选项。 */
interface FilterDef {
  key: string;
  label: string;
}

/**
 * ★ 2026-11-05（用户：「今日动作统计等四个卡片的数据统计不全，实际有6次动作，但只显示一次」）：
 * 统计卡必须是独立子组件 + @Param。
 *
 * 为什么不能沿用 @Builder metric(k, v)：
 *   @Builder **按值传参**时，状态变化不会引起 builder 内 UI 刷新（ArkUI 状态管理
 *   V2 的既定行为）。旧写法 `this.metric('今日动作', this.stat.today.toString())`
 *   把数值在调用点求值后传死 —— builder 只在组件**首次渲染**执行一次，之后
 *   stat 每次整体替换（reload）都不会让这四张卡重算，数字永远停在首帧快照。
 *   实测复现：23:32 首次进台账（库里 1 条）→ 卡片钉死 1/1/0/0，之后 5 次动作
 *   列表实时更新、卡片不动；强杀重启（重新首帧渲染）才恢复正确。
 *
 *   换成子组件 + @Param：参数表达式在父组件渲染作用域内求值，stat 整体替换
 *   → 父组件重渲染 → @Param 更新 → 子组件刷新。这是 V2 下保证生效的通路。
 *
 * ★ 2026-11-08（用户：「将台账tab顶部的今日动作成功未确认失败合并成一个卡片，
 *   文案修改为成功*次、失败*次，累计*次，成功率*%（成功次数/累计次数）」）：
 *   原来的 4 张卡（今日动作 / 成功 / 未确认 / 失败）合成**一张**通栏卡，
 *   一行读完：成功 n 次、失败 n 次、累计 n 次、成功率 n%。
 *   数字按语义着色（成功=绿、失败=红、成功率=强调色），比四个孤立数字好扫。
 *   ⚠ 口径由用户点名：成功率 = 成功次数 ÷ **累计**次数（未确认/未执行也在累计里，
 *     所以 成功+失败 可能小于累计、成功率会偏保守 —— 这是用户要的口径，不要改）。
 *
 * ★ 2026-11-08 二次调整（用户：「成功率数值字号与前面的保持一致，数据仅统计当日，
 *   文案修改为今日成功*次、失败*次，累计*次、成功率*%」）：
 *   ① 成功率不再是更大的字号 —— 与其它数字同一档（FS.sub 继承），只保留强调色；
 *   ② 三个数全部换成**今日**口径（okToday / badToday / today），昨天的成绩不进今天的卡。
 *
 * ★ 2026-11-08 三次调整（用户：「顶部的统计卡片累计次数不统计未执行的次数」）：
 *   「未执行」是被门槛挡下的记录（开关关闭/车况门控/冷却），根本不是一次动作，
 *   所以累计 = today - skipToday，成功率的分母同步改成这个"有效累计"。
 */
@ComponentV2
struct LedgerStatCard {
  @Param ok: number = 0;
  @Param bad: number = 0;
  @Param total: number = 0;
  /** 成功率（整数百分比）。累计为 0 时传 -1 → 显示「—」，不假装 0%。 */
  @Param rate: number = -1;

  build() {
    // 一行文字 + Span 分段着色：数字用语义色，连接词用 textSub。
    // 全部 Span 统一字号（不单独放大成功率）——同一行里字号跳档会显得高低不齐。
    Text() {
      Span('今日成功 ')
        .fontColor(theme.p.textSub)
      Span(this.ok.toString())
        .fontColor(theme.p.ok)
        .fontWeight(FontWeight.Medium)
      Span(' 次、失败 ')
        .fontColor(theme.p.textSub)
      Span(this.bad.toString())
        .fontColor(theme.p.danger)
        .fontWeight(FontWeight.Medium)
      Span(' 次，累计 ')
        .fontColor(theme.p.textSub)
      Span(this.total.toString())
        .fontColor(theme.p.text)
        .fontWeight(FontWeight.Medium)
      Span(' 次，成功率 ')
        .fontColor(theme.p.textSub)
      Span(this.rate < 0 ? '—' : (this.rate.toString() + '%'))
        .fontColor(theme.p.accent)
        .fontWeight(FontWeight.Medium)
    }
    .fontSize(FS.sub)
    .maxLines(2)
    .textOverflow({ overflow: TextOverflow.Ellipsis })
    .width('100%')
    .padding(SP.m)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.m)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }
}

/**
 * ★ 2026-11-03（appfreeze 复盘）：台账列表的懒加载数据源。
 *
 *   原来是 `List + ForEach` —— List 的懒加载只对 LazyForEach 生效，ForEach 是
 *   **一次性把全部 200 行都构建出来**。07:38 主线程卡死时栈顶正好在
 *   skia/rosen_text 的文本对象析构上，200 行 × 4~5 个 Text 一次性建/毁，
 *   在热等级 3 降频下就是压垮那一帧的最后一块石头。
 *
 *   换成 LazyForEach 后，屏幕上见几行建几行（视口 + 预取），滚动时增量补齐。
 */
class CmdLogSource implements IDataSource {
  private data: CmdLogEntry[] = [];
  private listeners: DataChangeListener[] = [];

  totalCount(): number {
    return this.data.length;
  }

  getData(index: number): CmdLogEntry {
    return this.data[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) {
      this.listeners.push(listener);
    }
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const i: number = this.listeners.indexOf(listener);
    if (i >= 0) {
      this.listeners.splice(i, 1);
    }
  }

  /** 整体替换（筛选项变化 / 台账新增 / 回填后都走这里）。 */
  setAll(items: CmdLogEntry[]): void {
    this.data = items;
    for (const l of this.listeners) {
      l.onDataReloaded();
    }
  }
}

/**
 * 「台账」页：真实数据来自 CmdLogStore（落盘每次动作一条，只保留最近三天）。
 *
 * 旧版这一页最大的问题是"看不出一件事到底成没成"：成功/未确认/未执行/失败
 * 四种状态被压成两色。新版按四态显式着色（列表行的状态胶囊），
 * 顶部统计按用户 2026-11-08 的口径收成一张卡：今日成功/失败/累计/成功率。
 * 扫码通道回执本来就是 unconfirmed 居多 —— 列表里仍是独立的黄色「未确认」胶囊，
 * 只是不再单独占一张统计卡（未确认/未执行仍计入"累计"，所以成功率偏保守）。
 *
 * 2026-11-08 两项调整（用户）：
 *   ① 统计卡只统计当日、成功率字号与其它数字同档；
 *   ② 列表默认只显示最近 10 条 + 下方「展开全部」，数据只保留最近三天。
 */
@ComponentV2
export struct TripsView {
  @Local filter: string = 'all';
  @Local items: CmdLogEntry[] = [];
  /** ★ 2026-11-03：List 的懒加载数据源（见 CmdLogSource 注释）。 */
  private src: CmdLogSource = new CmdLogSource();
  // ★ 2026-11-01（用户：「台账tab删除第一个近7天的统计卡片」）：
  //   原 weekCard（近 7 天聚合 + 解冻/最长静默/任务重申请健康行）整卡删除，
  //   相关状态/聚合 calcWeek/周卡与 rateCell/healthCell 子构造器一并移除。

  @Local stat: CmdLogStat = {
    total: 0, ok: 0, unc: 0, skip: 0, bad: 0, today: 0, okToday: 0, badToday: 0, skipToday: 0, lastTs: 0,
  };

  /**
   * ★ 2026-11-08（用户：「控车台账列表仅显示最近10条，下方增加展开按钮，
   *   点击展开可以查看全部」）：列表默认只摊开最近 10 条，其余折叠。
   */
  @Local expanded: boolean = false;
  /** 折叠时最多显示几条（2026-11-08 由 5 改成 10）。 */
  private COLLAPSED: number = 10;
  /**
   * ★ 2026-11-08：展开/收起的滚动锚定。
   *   条数从 5 变 111（或反过来）时，List 会保留旧滚动偏移，视觉上"跳"到列表中间
   *   （真机复现：展开后顶部第一行从 10:20 变成 02:27）。切换后显式回到顶部。
   */
  private scroller: ListScroller = new ListScroller();

  aboutToAppear(): void {
    this.reload();
    // ★ 2026-10-30（用户：「自动锁车在最近动作里有，台账里没有」）：
    //   台账页挂在 TabContent 里，切 Tab 不会重建 → 只在 aboutToAppear 读一次会漏掉之后的记录。
    //   订阅 CmdLogStore 的写入口，有新增/回填就自动刷新。
    CmdLogStore.watch(this.onLedgerChanged);
  }

  aboutToDisappear(): void {
    CmdLogStore.unwatch(this.onLedgerChanged);
  }

  /** 台账有新写入/回填时刷新列表（箭头函数保住 this）。 */
  private onLedgerChanged = (): void => {
    this.reload();
  };

  private reload(): void {
    this.stat = CmdLogStore.statObj();
    const all: CmdLogEntry[] = CmdLogStore.recent(200);
    // ★ 2026-11-08（用户：「台账列表仅显示及保留最近三天」）：
    //   存储层 add/load 已裁掉三天前的记录，这里再按天界兜一道 ——
    //   防止进程长时间不重启时，队列里的旧记录（读盘那一刻还没过期）漏到界面上。
    const cut: number = daysAgoStart(3);
    const out: CmdLogEntry[] = [];
    for (const e of all) {
      if (e.ts >= cut && this.match(e)) {
        out.push(e);
      }
    }
    // ⚠ CmdLogStore.recent() 已经是「新在前」，这里再 reverse 会把最老的一条顶到最上面
    //   （P2 真机截图复现过：11 条今日记录，列表头却是 10-25 的那条）。
    // ★ 2026-11-08：LazyForEach 换数据源时会沿用旧滚动偏移 —— 切筛选/新增记录后
    //   列表会停在中间（真机：切到「全部」后顶部变成 11-07 10:48）。首条换了就回顶。
    const prevTop: number = this.items.length > 0 ? this.items[0].ts : -1;
    this.items = out;
    this.syncSource();
    const newTop: number = out.length > 0 ? out[0].ts : -1;
    if (newTop !== prevTop && out.length > 0) {
      setTimeout((): void => {
        this.scroller.scrollToIndex(0);
      }, 0);
    }
  }

  /** 把「当前该显示的条数」喂给懒加载数据源：折叠 = 最近 10 条，展开 = 全部。 */
  private syncSource(): void {
    // ★ 2026-11-03：喂给懒加载数据源（ForEach 已换成 LazyForEach）
    this.src.setAll(this.expanded ? this.items : this.items.slice(0, this.COLLAPSED));
  }

  private match(e: CmdLogEntry): boolean {
    if (this.filter === 'all') {
      return true;
    }
    if (this.filter === 'ble') {
      return e.channel.indexOf('蓝牙') >= 0;
    }
    if (this.filter === 'cloud') {
      return e.channel.indexOf('云') >= 0;
    }
    if (this.filter === 'fail') {
      return !e.ok && e.skipped !== true;
    }
    // ★ 2026-11-08（用户：「台账中的全部、蓝牙、云端、失败行增加跳过（未执行），
    //   将跳过胶囊放在失败前面」）：被门槛挡下的单独一档，不再混进「失败」。
    if (this.filter === 'skip') {
      return e.skipped === true;
    }
    return true;
  }

  private filters(): FilterDef[] {
    return [
      { key: 'all', label: '全部' },
      { key: 'ble', label: '蓝牙' },
      { key: 'cloud', label: '云端' },
      // 顺序按用户点名：跳过在「失败」前面（2026-11-08 二次收口：「跳过（未执行）」→「跳过」）
      { key: 'skip', label: '跳过' },
      { key: 'fail', label: '失败' },
    ];
  }

  /**
   * 五态文案（顺序不能颠倒：skipped > uncertain > partial > ok > 失败）。
   * ★ 2026-11-05（用户：「合并条 partial 部分完成渲染丢失，补上」）：
   *   合并条（自动锁车三件套）在 BleDaemon 侧 partial=true（锁车 ✓、附加步骤 ✗），
   *   这里漏了分支 ⇒ 落进默认 e.ok → 绿「成功」，用户误以为关窗也成功了。
   *   对齐 H5 旧版 3.16.14：partial → 橙（warn 色）「部分完成」。
   *   uncertain 仍排在 partial 前 —— 主步骤回执都没确认时，"未确认"比"部分完成"更要紧。
   */
  private badge(e: CmdLogEntry): string {
    if (e.skipped === true) {
      return '未执行';
    }
    if (e.ok && e.uncertain === true) {
      return '未确认';
    }
    if (e.ok && e.partial === true) {
      return '部分完成';
    }
    return e.ok ? '成功' : '失败';
  }

  private badgeColor(e: CmdLogEntry): string {
    if (e.skipped === true) {
      return theme.p.textDim;
    }
    if (e.ok && e.uncertain === true) {
      return theme.p.warn;
    }
    // ★ 2026-11-05：部分完成 = 橙（warn），与 H5 旧版 .cmdlog-row.part .cl-res{color:var(--warn)} 同源
    if (e.ok && e.partial === true) {
      return theme.p.warn;
    }
    return e.ok ? theme.p.ok : theme.p.danger;
  }

  /** 频道胶囊只认真正的通道名（蓝牙/云端），其余（「无通道」/旧版长文案）不显示。 */
  private isChannelTag(ch: string): boolean {
    return ch === '蓝牙' || ch === '云端';
  }

  private clearAll(): void {
    AlertDialog.show({
      title: '清空台账？',
      message: '只清本地记录，不影响车况与钥匙授权。',
      primaryButton: {
        value: '取消',
        action: (): void => {
        },
      },
      secondaryButton: {
        value: '清空',
        fontColor: theme.p.danger,
        action: (): void => {
          CmdLogStore.clear();
          this.reload();
          promptAction.showToast({ message: '台账已清空', duration: 1600 });
        },
      },
    });
  }

  build() {
    Column({ space: SP.m }) {
      // ★ fix120：车型标题行与车辆页同位；本页根列无横向内边距（子项各自带），
      //   标题这里单独补 SP.page。
      // ★ 2026-11-12：标题文字改成本页名（用户要求，不再跟随车型名）。
      Row() {
        ModelTitle({ text: '操作台账' })
      }
      .padding({ left: SP.page, right: SP.page })

      this.summary()

      // ★ 2026-11-08：多了一颗「跳过（未执行）」后，五颗胶囊在窄屏上会挤到出界，
      //   改成可横向滑动的行（清空固定在右侧，不跟着滑走）。
      Row() {
        Scroll() {
          Row({ space: SP.s }) {
            ForEach(this.filters(), (f: FilterDef) => {
              this.filterChip(f)
            }, (f: FilterDef) => f.key)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Fade)
        .layoutWeight(1)
        .align(Alignment.Start)

        Text('清空')
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
          .padding({ left: SP.s })
          .onClick((): void => {
            this.clearAll();
          })
      }
      .width('100%')
      .padding({ left: SP.page, right: SP.page })

      if (this.items.length === 0) {
        this.empty()
      } else {
        List({ space: SP.s, scroller: this.scroller }) {
          // ★ 2026-11-03：ForEach → LazyForEach（只构建视口内的行）
          LazyForEach(this.src, (e: CmdLogEntry) => {
            ListItem() {
              this.row(e)
            }
          }, (e: CmdLogEntry) => e.ts.toString() + e.action
            // ★ 3.06.84（用户：「上锁都成功，台账只显示一条成功」）：
            //   回填是**原地改**最后一条（ts/action 不变），key 不变 ⇒ LazyForEach 复用旧节点，
            //   胶囊停在"未确认/失败"。把状态也编进 key，回填后强制重建这一行。
            + (e.ok ? '1' : '0') + (e.uncertain === true ? '1' : '0'))

          // ★ 2026-11-08 二次调整（用户：「展开按钮放在操作日志列表的最下方，不要固定在页面」）：
          //   从页面底部（List 的兄弟节点）挪进 List，作为最后一个 ListItem ——
          //   它会跟着列表滚，滚到最后一条才出现，不再常驻占住一屏的高度。
          if (this.items.length > this.COLLAPSED) {
            ListItem() {
              this.expandBar()
            }
          }

          // ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
          //   底部让位不能再给 List 的 padding —— List 的 padding 会把**滚动内容裁在 padding 上沿**，
          //   真机对比：台账列表在 Tab 栏上方就被硬切断（最后一条卡只剩半行字），栏与内容之间
          //   还晾着一条空带；而车辆/蓝牙页是 Scroll + 同值 padding，内容一直接到栏底下、
          //   透过玻璃被模糊。改成「末尾一条空白 ListItem」：内容同样能滚到栏底下（视觉一致），
          //   滚到底时这条空白托住最后一条卡片，让它完整露在栏上方（内容不被遮挡）。
          ListItem() {
            this.listFooter()
          }
        }
        .width('100%')
        .layoutWeight(1)
        .padding({ left: SP.page, right: SP.page })
        .scrollBar(BarState.Off)
        .align(Alignment.Top)
      }
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Start)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(Color.Transparent)
    // ★ 2026-11-01（用户：「所有的页面第一行内容从 y=140px 开始」）：top 10 → 0，
    //   顶部起点统一由 Root 壳层钉在 140px。
    .padding({ top: 0, bottom: SP.m })
  }

  @Builder
  summary() {
    // ★ 2026-11-08（用户：「数据仅统计当日」「累计次数不统计未执行的次数」）：
    //   成功 = okToday，失败 = badToday（不含未确认/未执行），
    //   累计 = today - skipToday（被门槛挡下的「未执行」根本不是一次动作，不该进分母），
    //   成功率 = okToday ÷ 累计。
    //   累计为 0 时 rate 传 -1 → 卡片显示「—」，避免"成功率 0%"的误导。
    LedgerStatCard({
      ok: this.stat.okToday,
      bad: this.stat.badToday,
      total: this.todayEffective(),
      rate: this.todayEffective() > 0
        ? Math.round(this.stat.okToday * 100 / this.todayEffective()) : -1,
    })
      .width('100%')
      .padding({ left: SP.page, right: SP.page })
  }

  /** 今日有效累计：今天的条数扣掉「未执行」（skipToday 只统计今天的未执行）。 */
  private todayEffective(): number {
    const n: number = this.stat.today - this.stat.skipToday;
    return n > 0 ? n : 0;
  }

  @Builder
  filterChip(f: FilterDef) {
    Text(f.label)
      .fontSize(FS.sub)
      .fontColor(this.filter === f.key ? theme.p.bg : theme.p.textSub)
      // ★ 2026-11-08：横向内边距 m → s。多出「跳过（未执行）」这颗长胶囊后，
      //   原来 12vp 的左右内边距会把「失败」挤到屏幕外（真机截图可见半截「失」）。
      .padding({ left: SP.s, right: SP.s, top: SP.xs, bottom: SP.xs })
      .borderRadius(RAD.pill)
      .backgroundColor(this.filter === f.key ? theme.p.accent : theme.p.bgElev)
      .border({ width: 1, color: this.filter === f.key ? theme.p.accent : theme.p.divider })
      .onClick((): void => {
        this.filter = f.key;
        this.reload();
      })
  }

  /**
   * ★ 2026-11-08（用户：「下方增加展开按钮，点击展开可以查看全部」
   *   + 「展开按钮的卡片颜色与操作日志卡片颜色与样式保持统一」）：
   *   折叠态只列最近 10 条，这里给出「展开全部（共 N 条）」/「收起」。
   *   外观与列表行完全同源：cardGlass 底 + RAD.m 圆角 + 1px cardGlassStroke 描边，
   *   不再用 bgElev 的小胶囊 —— 让它是"列表的最后一行"，而不是浮在列表外的控件。
   *   2026-11-08 二次调整：真的做成了 List 的最后一个 ListItem（跟着列表滚，
   *   滚到最后一条才出现），不再是页面上固定的一条。
   */
  @Builder
  expandBar() {
    Row() {
      Text(this.expanded
        ? ('收起（只看最近 ' + this.COLLAPSED + ' 条）')
        : ('展开全部（共 ' + this.items.length + ' 条）'))
        .fontSize(FS.cap)
        .fontColor(theme.p.textSub)
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: SP.m, bottom: SP.m })
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.m)
    .border({ width: 1, color: theme.p.cardGlassStroke })
    .onClick((): void => {
      this.expanded = !this.expanded;
      // ★ 2026-11-08：按钮在列表末尾时**不要**回顶 —— 新行是追加/移除在按钮之前的，
      //   保持当前偏移才是"原地展开、继续往下看"；强行 scrollToIndex(0) 会把用户
      //   直接拽回最新一条，而"收起"按钮还在百来行之外。收起时偏移越界，
      //   List 自己会夹到底部，按钮就在眼前。
      this.syncSource();
    })
  }

  /**
   * 列表末尾的「让位空白」。
   *
   * ★ 2026-11-08（用户：「台账的 tab 栏显示效果与车辆及蓝牙页保持一致，不要遮挡页面内容」）：
   *   悬浮 Tab 栏高约 54 + px2vp(40) + 底部手势条避让 + 6（见 Root.glassTabBar），
   *   取 104 留足余量。放在列表**内部**（末尾一条空 ListItem）而不是 List 的 padding：
   *     · 列表内容因此能一直滚到玻璃栏底下（与车辆/蓝牙页的 Scroll 观感一致，
   *       栏上沿不再是硬切线 + 一条空带）；
   *     · 滚到底时这条空白托住最后一条记录，内容不会被栏压住。
   */
  private TAB_CLEAR: number = 104;

  @Builder
  listFooter() {
    Row()
      .width('100%')
      .height(this.TAB_CLEAR)
  }

  @Builder
  row(e: CmdLogEntry) {
    Column({ space: SP.xs }) {
      Row({ space: SP.s }) {
        Text(e.label)
          .fontSize(FS.body)
          .fontColor(theme.p.text)
          .fontWeight(FontWeight.Medium)
        Text(this.badge(e))
          .fontSize(9)
          .fontColor(this.badgeColor(e))
          .padding({ left: SP.xs, right: SP.xs })
          .borderRadius(RAD.s)
          .border({ width: 1, color: this.badgeColor(e) })
        // ★ 2026-11-03（用户：「云端/蓝牙移动至动作后面的成功或失败胶囊后面」）：
        //   频道从第二行「手动 · 云端」里拆出来，紧跟状态胶囊，做成同尺寸的中性胶囊，
        //   一眼就能看出「这条是走蓝牙还是走云端」。
        //   只认真正的通道名：skipped 旧数据曾把「未执行（原因）」整串塞进 channel，
        //   白名单兜底防止胶囊被撑爆（新数据源头已改为「无通道」）。
        // ★ 2026-11-03（用户：「蓝牙/云端胶囊与成功/失败状态胶囊颜色保持一致」）：
        //   颜色与状态胶囊同源（badgeColor），成功=绿、失败=红、未确认=黄、未执行=灰，
        //   一眼就能看出「这条走的哪条通道、成没成」是同一组的。
        if (this.isChannelTag(e.channel)) {
          Text(e.channel)
            .fontSize(9)
            .fontColor(this.badgeColor(e))
            .padding({ left: SP.xs, right: SP.xs })
            .borderRadius(RAD.s)
            .border({ width: 1, color: this.badgeColor(e) })
        }
        Blank()
        Text(fmtTime(e.ts))
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
      }
      .width('100%')

      // ★ 2026-11-05（用户：「连接符号的前后去掉空格」）：Row 去掉统一 space，
      //   连接符「·」「:」直接拼进后续文本节点首字符 —— 节点间零间距、符号紧贴两侧文字。
      Row() {
        // ★ 3.06.88（用户给出微动台账格式）：微动条目第二行合成一句话
        //   「微动·解锁·已下发」/「微动·上锁·已下发(重发：撞收链)」/「微动·上锁·失败(车控帧写入失败)」，
        //   不再单独渲染触发方式 + 第三行长详情。
        if (e.trigger === '微动') {
          Text('微动·' + e.label + '·' + (e.note === undefined ? '已下发' : e.note))
            .fontSize(FS.cap)
            .fontColor(theme.p.textSub)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        } else {
          Text(e.trigger)
            .fontSize(FS.cap)
            .fontColor(theme.p.textSub)
        }
        // ★ 2026-11-05（用户：「阈值行在触发方式后，用·与触发方式连接，字体颜色与触发方式一致」）：
        //   阈值串颜色 textDim → textSub，与触发方式同色。
        if (e.thr !== undefined && e.thr.length > 0) {
          Text('·' + e.thr)
            .fontSize(FS.cap)
            .fontColor(theme.p.textSub)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        // ★ 2026-11-05（用户：「触发方式为手动时，详情移动至触发方式后用:连接，颜色一致」）：
        //   手动条目详情短（「车机执行成功」/拦截原因），上移到第2行不挤；
        //   自动条目详情是合并串/长文本，仍单独一行。
        if (e.trigger === '手动' && e.detail.length > 0) {
          Text(':' + e.detail)
            .fontSize(FS.cap)
            .fontColor(theme.p.textSub)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        Blank()
        if (e.costMs > 0) {
          // ★ 2026-11-03（用户：「台账运行日志里执行时间单位由 ms 改为 s」）：
          //   控车耗时都是秒级（1.5s / 12.3s），毫秒数读起来费劲。
          //   保留一位小数，小于 100ms 的也显示 0.1s，不出现 0.0s。
          Text((Math.max(e.costMs, 100) / 1000).toFixed(1) + 's')
            .fontSize(FS.cap)
            .fontColor(theme.p.textDim)
        }
      }
      .width('100%')

      // ★ 2026-11-05：手动条目详情已上移第2行，这里不再重复渲染；自动条目照旧单独一行。
      // ★ 3.06.88：微动的状态已经在第二行合成一句话，不再额外渲染详情行（避免重复）。
      if (e.detail.length > 0 && e.trigger !== '手动' && e.trigger !== '微动') {
        Text(e.detail)
          .fontSize(FS.cap)
          .fontColor(theme.p.textDim)
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
    .width('100%')
    .padding(SP.m)
    .backgroundColor(theme.p.cardGlass)
    .borderRadius(RAD.m)
    .border({ width: 1, color: theme.p.cardGlassStroke })
  }

  @Builder
  empty() {
    Column({ space: SP.s }) {
      Image($rawfile('icons/ic_tab_trips.svg'))
        .width(44)
        .height(44)
        .fillColor(theme.p.textDim)
        .draggable(false)
      Text('还没有控车记录')
        .fontSize(FS.body)
        .fontColor(theme.p.textSub)
      Text('每次解锁 / 上锁 / 启动都会在这里留痕，可导出 CSV。')
        .fontSize(FS.cap)
        .fontColor(theme.p.textDim)
        .textAlign(TextAlign.Center)
        .padding({ left: SP.xxl, right: SP.xxl })
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
  }
}
