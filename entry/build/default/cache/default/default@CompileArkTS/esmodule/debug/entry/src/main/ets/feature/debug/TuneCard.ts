if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { AdvParams } from "@normalized:N&&&entry/src/main/ets/proximity/AdvParams&";
/**
 * ★★ 2026-11-16（用户：「将波形采样调整移动至调试与日志页面」）：
 *
 * 这张卡原来挂在「蓝牙控车」页（`BleView.tuneCard()`），和波形、连接状态、控车设置挤在一页。
 * 采样 / 阈值 / 曲率这些旋钮是**排障用手感调节**，不是日常操作 —— 用户要求整体搬到
 * 「调试与日志」，那边本来就是动手调参数的地方。
 *
 * 代码是**整段搬移**（`tuneCard` / `tuneRow` / `loadTune` / `commitTune` / 长按气泡机制
 * 与文案一字未改），所以交互、默认值、落盘键（AdvParams → adv_*）全部沿用原行为：
 *   · 长按参数名 400ms 弹就地说明，松手收起；
 *   · 曲率判定关掉时三项曲率参数整行不渲染（两个曲率基准例外，趋势解锁要用）；
 *   · 车况现拉关掉时，「车况现拉间隔(ms)」整行不渲染。
 * 蓝牙页那边删掉这张卡与对应状态，本页只剩波形 + 控车设置两张。
 */
/** 「波形采样调整」单参数条目（key/name/tip 原样沿用 H5 TUNE_ITEMS）。 */
interface TuneItem {
    key: string;
    name: string;
    tip: string;
    val: string;
    sw?: boolean;
}
// ★★ 2026-11-14 晚（用户：「「锁后 3 分钟兜底熄火」改为可设置项，放在波形采样调整中」）：
//   原来这里是「开关 + 延迟分钟」两个控件，现在收成波形采样调整里的一行毫秒值
//   （`scan.postLockStallMs`，0 = 关闭）。这段文案给那一行的长按说明用。
const TIP_POSTLOCK: string = '【锁后兜底熄火】每次锁车成功（手动/自动都算）起计时，到点若' +
    '蓝牙已断且车仍在启动，自动云端补一发熄火并记入操作台账（自动·锁后兜底）。\n' +
    '填 0 = 关闭（默认）。人在车边（蓝牙连着）、期间又解锁过、车况取不到时都不动手；' +
    '离开自动锁车链里勾了「熄火」并且已经发成功，也不会重复补。\n' +
    '调大＝留给下车拿东西、关车门的时间更充裕，但车会多着几分钟；调小＝更快断油断电，' +
    '人还没走远就熄火会打断车里还在用的空调/大屏。';
// ★★★ 2026-11-14 深夜：`0xE7` 从"取证专用一次性探针"升级成**正式能力**后的说明。
const TIP_CCP_QUERY: string = '【车况现拉(0xE7)】打开后，锁车复核的每一档、以及「离开自动锁车」判「是不是本来就锁着」' +
    '之前，都会向车机发一条「车况查询请求」(0xE7)，当场把四门锁/门/窗位问一次。\n' +
    '为什么要它：推送的 0x3D 是**事件驱动**的（门一动才推），复核那 1.5/4/12/30s 四档里手上常常没有' +
    '"指令之后"的帧，只能回去打云端现拉 —— 实测云端那次给的是 **2 分半前**的旧值（cloudAgeS=152），' +
    '等于白等 8 秒还判不准。现拉是 **1 秒级**，且不走网络。\n' +
    '安全性（2026-11-14 02:55 实车）：查询帧用本会话密钥加密，车机 1.0 秒就回了一帧 0x3D，' +
    '没有回 0x2BD8、会话没被打断，之后上锁/解锁照常。它**只读**，不会让车做任何动作。\n' +
    '失败处理（2026-11-22 改）：只有车机**连续 3 次明确拒绝**（回 0x2BD8 / 阶段标志）才会自动关闭本开关，' +
    '并留下「程序关闭」标记，冷启可恢复；并发写冲突、`Remote device has an error` 这类瞬时失败只退避 15 秒，' +
    '**不再关开关**（11-16 就是把这类瞬时失败误判成「车机不接受」，一次就关死、11-15 曾成功 29 次的通道全废）。\n' +
    '熄火核实例外：熄火下发后 1.2s / 3.2s 各**强制现拉一帧**（无视本开关，失败也不改开关）——' +
    '熄火后车机随整车下电不再推 0x3D，这一帧是唯一能证明「真熄了」的证据。\n' +
    '关掉它 = 完全回到改前的云端现拉（8 秒、可能只有旧值），功能不减，只是慢一些。';
// ★★ 2026-11-15（用户「要补」）：安卓隐藏项 `carstate.cloudStaleMs` 搬成正式旋钮后的说明。
const TIP_CLOUD_STALE: string = '【云端快照陈旧闸】判定用途（「车辆启动中」拦截自动解锁、锁后兜底熄火）' +
    '读云端车况前，先看车端上报时刻：比这次刷新时刻旧超过本值 ⇒ 判「缓存快照」，这份数据**不作为判据**' +
    '（界面照常显示，数值是真车端上报的，只是旧）。\n' +
    '为什么要它：车机休眠时云端会把停车前的旧帧一帧帧重发，「拉取时刻」永远是刚刚，车端时刻却停在' +
    '10 分钟前 —— 拿这种帧判「车启动着」会误拦解锁，判「已熄火」会白跳过补熄火。\n' +
    '安卓同键默认 5000（5 秒）。调大＝更能容忍车云同步延迟（车机时钟偏差大的车型才需要）；' +
    '调小＝更严（旧帧一律不采信，代价是蓝牙帧/现拉 0xE7 成为唯一依据）。填 0 = 关闭闸门（回到旧行为）。\n' +
    '⚠ 车机时钟与手机不同步超过本值的，会一直判陈旧 —— 那种情况把这个值调大或填 0。';
export class TuneCard extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.foldTune = true;
        this.diagKeep = false;
        this.curvOn = true;
        this.sigItems = [];
        this.sensItems = [];
        this.tipKey = '';
        this.tipTimer = -1;
        this.tipDownX = 0;
        this.tipDownY = 0;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.foldTune = true;
        this.diagKeep = false;
        this.curvOn = true;
        this.sigItems = [];
        this.sensItems = [];
        this.tipKey = '';
    }
    @Local
    foldTune: boolean;
    @Local
    diagKeep: boolean;
    @Local
    curvOn: boolean;
    @Local
    sigItems: TuneItem[];
    @Local
    sensItems: TuneItem[];
    @Local
    tipKey: string;
    /** 长按判定：按下 400ms 才算（短按/滚动都不该弹）。 */
    private tipTimer: number;
    private tipDownX: number;
    private tipDownY: number;
    aboutToAppear(): void {
        this.diagKeep = Preferences.diagMode();
        this.curvOn = AdvParams.curvEnable();
        this.loadTune();
    }
    aboutToDisappear(): void {
        this.disarmTip();
    }
    private armTip(key: string, ev?: TouchEvent): void {
        if (ev !== undefined && ev.touches.length > 0) {
            this.tipDownX = ev.touches[0].x;
            this.tipDownY = ev.touches[0].y;
        }
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
        }
        this.tipTimer = setTimeout((): void => {
            this.tipTimer = -1;
            this.tipKey = key;
        }, 400);
    }
    /**
     * 控车设置版「按下」：与 `armTip` 同一套计时，只是把 key 集中起来便于复用。
     *
     * ★ 为什么不把气泡文案也塞进一个 @Local 再统一读（曾经这么写过）：
     *   popup 的 `message` 是**渲染那一刻**取值的，一旦文案存在共享状态里，
     *   某个 popup 收尾/重建时就会读到「别人」的文案 —— 真机出现过
     *   「松手瞬间闪出相邻那一项的说明」。现在每个 Text 的 bindPopup 直接绑自己
     *   builder 的 `msg` 参数（静态常量），锚点与文案永远同源。
     */
    private tipDown(key: string, ev?: TouchEvent): void {
        this.armTip(key, ev);
    }
    /** 按下后手指移动超过 14vp（≈196 平方）→ 不是长按，取消（已弹出的也一起收）。 */
    private tipMove(ev: TouchEvent): void {
        if (ev.touches.length === 0) {
            return;
        }
        if (this.tipTimer < 0 && this.tipKey.length === 0) {
            return;
        }
        const dx: number = ev.touches[0].x - this.tipDownX;
        const dy: number = ev.touches[0].y - this.tipDownY;
        if (dx * dx + dy * dy > 196) {
            this.disarmTip();
        }
    }
    /** 抬手/取消：计时器与气泡一起收掉（用户要求「松手即隐藏」）。 */
    private disarmTip(): void {
        if (this.tipTimer >= 0) {
            clearTimeout(this.tipTimer);
            this.tipTimer = -1;
        }
        if (this.tipKey.length > 0) {
            this.tipKey = '';
        }
    }
    /** 「波形采样调整」参数真源：AdvParams 全量读取（与 H5 advParams 下发同源）。 */
    private loadTune(): void {
        const keepStr: string = AdvParams.screenKeepAlive() ? '开' : '关';
        this.sigItems = [
            // ★ 2026-11-07（用户：「把信号采样间隔做成面板项」）：判定链真正的数据源节拍。
            //   引擎 tick 只是"算"的频率，采样间隔才是"拿到新值"的频率 —— 想更快动这一项。
            { key: 'scan.rssiPollMs', name: '信号采样间隔(ms)', tip: '多久读一次车机信号。安卓 3.23.4 已把这一项**固定 500ms 并撤掉界面入口**（键还在，值写死）；鸿蒙保留可调，因为判定数据源是 GATT 读而不是广播回调。调小＝判定更跟手但更耗电；调大＝省电、判定变粗。夜间固定 3000ms，本项在夜间不生效。', val: String(AdvParams.rssiPollMs()) },
            { key: 'scan.advFallbackMs', name: '广播样本新鲜期(ms)', tip: '最近一次本车广播的 RSSI 在这么多毫秒内都算有效判定样本（安卓键 scan.advFallbackMs，默认 45000，范围 0~300000）。调大＝车机广播稀疏也不断流，但人真走远后判锁变慢；调小＝更灵敏，但广播一稀就断流。', val: String(AdvParams.advFallbackMs()) },
            { key: 'prox.emaAlpha', name: 'EMA 平滑系数', tip: '判定信号的指数平滑系数（安卓 prox.emaAlpha，默认 0.2）。调小＝更平滑更稳但更滞后；调大＝更跟手但更抖。', val: String(AdvParams.emaAlpha()) },
            { key: 'scan.connWindow', name: '信号平均窗样本数', tip: '取中位数用的样本数（安卓 scan.connWindow，默认 6，范围 1~20）。⚠ 安卓那边这一项**不参与判定**，只给信号动画/诊断用；鸿蒙这边它就是净化中值窗长度，**会**影响判定——调大＝更抗单点抖动但收敛更慢，调小＝更跟手但更容易被野值带偏。', val: String(AdvParams.connWindow()) },
            { key: 'prox.outlierDb', name: '野值剔除门限', tip: '偏离基准超过这么多 dB 就判野值，先挂起、下一帧定夺（安卓 prox.outlierDb，默认 8，范围 2~30）。⚠ 口径不同：安卓比的是「实测 vs 线性回归预测」，鸿蒙比的是「实测 vs 中值窗中位数」，所以同样 8dB 在鸿蒙侧略宽。调小＝更抗干扰但快速走近可能被压住；调大＝更灵敏。', val: String(AdvParams.outlierDb()) },
            { key: 'prox.maxReject', name: '连续野值上限', tip: '连续这么多次被判野值后强制接受、清空基准（安卓 prox.maxReject，默认 3，范围 1~20）。防真实突变被一直当噪声压住。调大＝更坚持判野值（更稳但可能迟迟不接受真变化）；调小＝更快放行。', val: String(AdvParams.maxReject()) },
            // ★★ 2026-11-15（用户「3、开放 prox.regWindow」）：原写死在 ProximityConfig.REG_WINDOW=12，现开放
            { key: 'prox.regWindow', name: '回归窗点数(点)', tip: '野值判据拿最近这么多**原始样本**做最小二乘、外推到"当前时刻"，再比「实测 vs 预测」（安卓 prox.regWindow，默认 12，范围 3~30）。调大＝更抗单点抖动、更滞后（快速走近的陡坡会被摊平在窗里，判得慢）；调小＝更跟手、更容易被毛刺带偏。⚠ 这一项决定 `prox.outlierDb` 到底"宽不宽"：窗越长，预测越稳，同样 8dB 就越难越限。', val: String(AdvParams.regWindow()) },
            { key: 'keepalive.screenScan', name: '息屏保活', tip: '锁屏/息屏时是否继续守护（扫描＋判定＋自动控车）。⚠ 与安卓语义不同：安卓 3.23.4 的对应键是 keepalive.lowScan「低频扫描保活」（默认关，只多挂一路 BALANCED 扫描喂活进程，判定仍走直连）；鸿蒙这一项是总闸——关掉后**退后台直接停守护**，后台不再有任何自动控车。', val: keepStr },
            // ★★ 2026-11-15（用户「要补」）：安卓隐藏项 carstate.cloudStaleMs 搬成正式旋钮
            { key: 'carstate.cloudStaleMs', name: '云端快照陈旧闸(ms)', tip: TIP_CLOUD_STALE, val: String(AdvParams.cloudStaleMs()) },
        ];
        this.sensItems = [
            { key: 'prox.stepJumpDb', name: '单步跳变门限', tip: '相邻两个净化样本之差超过本值就按 ±本值夹住（安卓 prox.stepJumpDb，默认 20，范围 2~60）。安卓把它与「曲率区间（单步 / 坡度 / 弯折）」叠加使用；鸿蒙这里只有单步这一道。调大＝更宽松、更灵敏；调小＝更严，可能连真·快速走近也拦下。', val: String(AdvParams.stepJumpDb()) },
            { key: 'prox.curvFilterDb', name: '波形曲率平滑', tip: '【鸿蒙专有】安卓 3.23.4 没有这一项（它把防误触发交给「回归外推＋野值剔除」）。这里：新样本与前两点弯折过大就向上一帧回拉。调大＝抑制更少；调小＝更狠（可能把真·快走压平）。样本不足 3 帧不生效。', val: String(AdvParams.curvFilterDb()) },
            { key: 'prox.curvBaseDb', name: '解锁曲率基准', tip: '【对齐安卓 prox.curvBaseDb·解锁方向】一个旋钮决定解锁侧的全部曲率判据（安卓默认 8，范围 3~30）：\n· 净提升门槛 = 基准×0.6（默认 8 → 4.8dB）：窗内涨不够这么多就不算「在走近」，站着漂移、2dB 抖动全部不判；\n· 走近弯折上限 = max(基准×2, 14)：刚跨过进入阈值那一步弯折过大＝毛刺穿越，本轮不计靠近。\n调大＝解锁更严（要走得更明确，代价是慢走近可能不开）；调小＝更松。\n⚠ 「趋势解锁」设置已于 2026-11-15 下线，这个基准现在只作用于曲率判据本身。', val: String(AdvParams.curvBaseDb()) },
            { key: 'prox.curvBaseDbLock', name: '锁车曲率基准', tip: '【对齐安卓 prox.curvBaseDbLock·锁车方向】走近与走远的信号形状本来不对称（走远＝衰减＋遮挡＋多径），所以两个方向各一个基准（安卓默认 6，范围 3~30）：\n· 净跌下限 = 基准×0.6（默认 3.6dB）：没跌够＝没在走；\n· 走远弯折上限 = 基准×2（默认 12）：下穿离开阈值那一步弯折过大就不记判远。\n调大＝要走得更干脆才锁（慢走散可能锁不上）；调小＝更松（站着漂移也可能被当成走远）。', val: String(AdvParams.curvBaseDbLock()) },
            { key: 'scan.connLostLockMs', name: '广播失联判锁宽限(ms)', tip: '扫到过本车、但广播失联超过这么多毫秒 → 判「人走远」并锁车（安卓 scan.connLostLockMs，默认 60000，范围 3000~600000）。实际宽限＝本值与「广播新鲜期 + 半个广播周期（≈15000ms）」取大。真走远由阈值路径负责，不受本项变慢影响。', val: String(AdvParams.connLostLockMs()) },
            { key: 'prox.farConfirmMs', name: '锁车持续确认(ms)', tip: '信号要持续低于离开阈值这么多毫秒才真锁车（安卓 prox.farConfirmMs，默认 5000，范围 0~120000）。⚠ 这一项就是「锁车确认」的唯一入口（设置页原来那行「锁车确认轮数」2026-11-14 已删除），真源键 adv_far_confirm_ms；鸿蒙按 250ms/轮换算，所以这里填 5000 = 20 轮。只作用于锁车。', val: String(AdvParams.farConfirmMs()) },
            // ★★ 2026-11-15（用户「1、移植 linkage.stepGapMs」）：
            //   本端原来「锁车→熄火」是 0 间隔连发；安卓实证会被回 0x41，改成可调间隔。
            { key: 'linkage.stepGapMs', name: '联动步骤间隔(ms)', tip: '锁车三件套每两步之间等多久（安卓 linkage.stepGapMs，默认 500，范围 0~3000；本端默认 1000）。\n· 调大：车机有足够时间处理完上一条再收下一条，**最稳**；太大则整链拖长（走远后车还没熄火关窗）。\n· 调小：整链更快结束，但刚锁完立刻发熄火容易被回 0x41「车端操作失败」——安卓注释原话就是这么写的，实测 1000~2000 才稳。\n· 填 0：完全不等（等同 333 版的背靠背连发，只在排查时用）。\n只作用于自动锁车链（手动单条指令不受影响）；「熄火→关窗」另外固定多等 4s 让车进熄火态。', val: String(AdvParams.stepGapMs()) },
            // ★★ 2026-11-14 晚（用户：「「锁后 3 分钟兜底熄火」改为可设置项，放在波形采样调整中」）：
            //   原来蓝牙页那张卡里的「锁后兜底熄火」开关 + 「锁车后延迟 N 分钟」收成这一行毫秒值。
            { key: 'scan.postLockStallMs', name: '锁后兜底熄火(ms)', tip: TIP_POSTLOCK, val: String(AdvParams.postLockStallMs()) },
            // ★★★ 2026-11-14 深夜（用户：「把 0xE7 从一次性探针升级成常驻『现拉车况』」）：
            //   从"取证专用·一次性"升级为**正式能力**，并配一行可调间隔。
            { key: 'scan.ccpQuery', name: '车况现拉(0xE7)', tip: TIP_CCP_QUERY, val: AdvParams.ccpQueryEnabled() ? '开' : '关', sw: true },
            { key: 'scan.ccpQueryMinMs', name: '车况现拉间隔(ms)', tip: '两次「车况现拉」之间的最小间隔（1000~60000，默认 5000）。\n调小：复核四档（1.5/4/12/30s）几乎每档都能拿到当场车端帧，最准；代价是发帧更密（车机要逐条应答、counter 必须递增，过密平白增加风控面）。\n调大：更安静，但某些档会落到"距上次不足间隔"而跳过、退回云端现拉（8s、且常常是 2 分半前的旧值）。\n只在该开关打开时生效；关掉开关时本行不显示。', val: String(AdvParams.ccpQueryMinMs()) },
        ];
        // ★ 2026-11-07（用户：「曲率判定开关」/ 对齐安卓 3.20.71）：曲率关闭时
        //   「波形曲率平滑 / 走近平滑门限 / 走远平滑门限」三项**整行不渲染**
        //   —— 调了不生效的输入框比看不到更糟。
        // ★★ 2026-11-15（用户「要补」）：两个**曲率基准**例外 —— 它们不只给曲率用，
        //   `prox.curvBaseDb` 还派生「趋势解锁」的净提升门槛（与曲率开关无关），
        //   所以曲率关着也保留这两行（与安卓把它们放在走近/离开卡里常显同一口径）。
        if (!this.curvOn) {
            this.sensItems = this.sensItems.filter((it: TuneItem): boolean => it.key.indexOf('prox.curv') !== 0
                || it.key === 'prox.curvBaseDb' || it.key === 'prox.curvBaseDbLock');
        }
        // ★ 2026-11-14 深夜：车况现拉关掉时，「车况现拉间隔(ms)」整行不渲染（同上原则）。
        if (!AdvParams.ccpQueryEnabled()) {
            this.sensItems = this.sensItems.filter((it: TuneItem): boolean => it.key !== 'scan.ccpQueryMinMs');
        }
    }
    /** 参数提交（对齐 H5 advSet）：AdvParams.set 白名单校验+落盘+立即 apply。 */
    private commitTune(key: string, raw: string): void {
        const out: string = AdvParams.set(key, raw);
        if (out.indexOf('"ok":true') >= 0) {
            this.loadTune();
            promptAction.showToast({ message: '参数已生效', duration: 1400 });
        }
        else {
            promptAction.showToast({ message: '参数无效（' + out.slice(out.indexOf('error') + 9, out.length - 2) + '）', duration: 1800 });
        }
    }
    initialRender() {
        this.tuneCard.bind(this)();
    }
    tuneCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width('100%');
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 折叠把手（H5 .fold-head：标题 + ▾，折叠时旋转 -90°）
            Row.create();
            // 折叠把手（H5 .fold-head：标题 + ▾，折叠时旋转 -90°）
            Row.width('100%');
            // 折叠把手（H5 .fold-head：标题 + ▾，折叠时旋转 -90°）
            Row.padding(SP.l);
            // 折叠把手（H5 .fold-head：标题 + ▾，折叠时旋转 -90°）
            Row.onClick((): void => {
                this.foldTune = !this.foldTune;
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('波形采样调整');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('▾');
            Text.fontSize(14);
            Text.fontColor(theme.p.textDim);
            Text.opacity(0.55);
            Text.rotate({ angle: this.foldTune ? -90 : 0 });
        }, Text);
        Text.pop();
        // 折叠把手（H5 .fold-head：标题 + ▾，折叠时旋转 -90°）
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!this.foldTune) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.s });
                        Column.width('100%');
                        Column.padding({ left: SP.l, right: SP.l, bottom: SP.l });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 息屏取样本（H5 swDiagKeep → DIAG_MODE）
                        // ★ 2026-11-08：说明改为长按标题弹出（与参数行同一套手势）。
                        Row.create();
                        // 息屏取样本（H5 swDiagKeep → DIAG_MODE）
                        // ★ 2026-11-08：说明改为长按标题弹出（与参数行同一套手势）。
                        Row.width('100%');
                        // 息屏取样本（H5 swDiagKeep → DIAG_MODE）
                        // ★ 2026-11-08：说明改为长按标题弹出（与参数行同一套手势）。
                        Row.height(46);
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('息屏取样本');
                        Text.fontSize(14);
                        Text.fontColor(theme.p.text);
                        Text.onTouch((e?: TouchEvent): void => {
                            if (e === undefined) {
                                return;
                            }
                            if (e.type === TouchType.Down) {
                                this.armTip('diagKeep', e);
                            }
                            else if (e.type === TouchType.Move) {
                                this.tipMove(e);
                            }
                            else {
                                this.disarmTip();
                            }
                        });
                        Text.bindPopup(this.tipKey === 'diagKeep', {
                            message: '开＝息屏/锁屏后仍按前台节奏持续采样（波形不断线，耗电略增）；' +
                                '关＝息屏后按后台节奏稀释采样（省电，波形变稀，判定照常）。',
                            placement: Placement.Bottom,
                            enableArrow: true,
                            autoCancel: false,
                            radius: RAD.card,
                            backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                            shadow: ShadowStyle.OUTER_DEFAULT_MD,
                            messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
                        });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Toggle.create({ type: ToggleType.Switch, isOn: this.diagKeep });
                        Toggle.selectedColor(theme.p.accent);
                        Toggle.onChange((v: boolean): void => {
                            this.diagKeep = v;
                            Preferences.setDiagMode(v);
                            BleDaemon.setDiagMode(v);
                        });
                    }, Toggle);
                    Toggle.pop();
                    // 息屏取样本（H5 swDiagKeep → DIAG_MODE）
                    // ★ 2026-11-08：说明改为长按标题弹出（与参数行同一套手势）。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ── 信号（4 项）──
                        Text.create('信号');
                        // ── 信号（4 项）──
                        Text.fontSize(FS.body);
                        // ── 信号（4 项）──
                        Text.fontWeight(FontWeight.Bold);
                        // ── 信号（4 项）──
                        Text.fontColor(theme.p.accent);
                        // ── 信号（4 项）──
                        Text.width('100%');
                        // ── 信号（4 项）──
                        Text.margin({ top: 4 });
                    }, Text);
                    // ── 信号（4 项）──
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        ForEach.create();
                        const forEachItemGenFunction = _item => {
                            const it = _item;
                            this.tuneRow.bind(this)(it);
                        };
                        this.forEachUpdateFunction(elmtId, this.sigItems, forEachItemGenFunction, (it: TuneItem) => it.key + '|' + it.val, false, false);
                    }, ForEach);
                    ForEach.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.create('自动灵敏度');
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.fontSize(FS.body);
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.fontWeight(FontWeight.Bold);
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.fontColor(theme.p.accent);
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.width('100%');
                        // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                        Text.margin({ top: 8 });
                    }, Text);
                    // ── 自动灵敏度（8 项，曲率关时少 3 项）──
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-07（用户：「曲率判定开关」）：与安卓同位置 —— 分节标题下、参数之上。
                        // ★ 2026-11-08：说明同样收进「长按标题」气泡（与下面 12 个参数行一致）。
                        Row.create();
                        // ★ 2026-11-07（用户：「曲率判定开关」）：与安卓同位置 —— 分节标题下、参数之上。
                        // ★ 2026-11-08：说明同样收进「长按标题」气泡（与下面 12 个参数行一致）。
                        Row.width('100%');
                        // ★ 2026-11-07（用户：「曲率判定开关」）：与安卓同位置 —— 分节标题下、参数之上。
                        // ★ 2026-11-08：说明同样收进「长按标题」气泡（与下面 12 个参数行一致）。
                        Row.height(46);
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('曲率判定');
                        Text.fontSize(14);
                        Text.fontColor(theme.p.text);
                        Text.onTouch((e?: TouchEvent): void => {
                            if (e === undefined) {
                                return;
                            }
                            if (e.type === TouchType.Down) {
                                this.armTip('curv', e);
                            }
                            else if (e.type === TouchType.Move) {
                                this.tipMove(e);
                            }
                            else {
                                this.disarmTip();
                            }
                        });
                        Text.bindPopup(this.tipKey === 'curv', {
                            message: '开＝上穿/下穿阈值时再加一道弯折方向校验（走近不能是下弯、走远不能是上弯），' +
                                '拦住反射与旁车造成的假台阶；关＝只看信号有没有上穿/下穿阈值，不判弯折，' +
                                '曲线干净时更跟手。【鸿蒙专有】安卓 3.23.4 已没有这个开关和三项曲率参数（改用回归外推＋野值剔除）。',
                            placement: Placement.Bottom,
                            enableArrow: true,
                            autoCancel: false,
                            radius: RAD.card,
                            backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                            shadow: ShadowStyle.OUTER_DEFAULT_MD,
                            messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
                        });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Blank.create();
                    }, Blank);
                    Blank.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Toggle.create({ type: ToggleType.Switch, isOn: this.curvOn });
                        Toggle.selectedColor(theme.p.accent);
                        Toggle.onChange((v: boolean): void => {
                            this.curvOn = v;
                            AdvParams.set('prox.curvEnable', v ? '1' : '0');
                            // 开关一变，参数行要跟着显隐（关的时候三项曲率整行不渲染）
                            this.loadTune();
                        });
                    }, Toggle);
                    Toggle.pop();
                    // ★ 2026-11-07（用户：「曲率判定开关」）：与安卓同位置 —— 分节标题下、参数之上。
                    // ★ 2026-11-08：说明同样收进「长按标题」气泡（与下面 12 个参数行一致）。
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 2026-11-08：参数说明不再常驻，改成「长按名称就地弹出」——这里必须说清手势，
                        //   否则用户会以为说明被删了（卡片里已经没有一行灰字了）。
                        Text.create('进入 / 离开阈值：在上方波形上长按对应虚线上下拖动设定。长按任一参数名可就地查看该项说明，松手收起。');
                        // ★ 2026-11-08：参数说明不再常驻，改成「长按名称就地弹出」——这里必须说清手势，
                        //   否则用户会以为说明被删了（卡片里已经没有一行灰字了）。
                        Text.fontSize(10);
                        // ★ 2026-11-08：参数说明不再常驻，改成「长按名称就地弹出」——这里必须说清手势，
                        //   否则用户会以为说明被删了（卡片里已经没有一行灰字了）。
                        Text.fontColor(theme.p.textDim);
                        // ★ 2026-11-08：参数说明不再常驻，改成「长按名称就地弹出」——这里必须说清手势，
                        //   否则用户会以为说明被删了（卡片里已经没有一行灰字了）。
                        Text.width('100%');
                    }, Text);
                    // ★ 2026-11-08：参数说明不再常驻，改成「长按名称就地弹出」——这里必须说清手势，
                    //   否则用户会以为说明被删了（卡片里已经没有一行灰字了）。
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        ForEach.create();
                        const forEachItemGenFunction = _item => {
                            const it = _item;
                            this.tuneRow.bind(this)(it);
                        };
                        this.forEachUpdateFunction(elmtId, this.sensItems, forEachItemGenFunction, (it: TuneItem) => it.key + '|' + it.val, false, false);
                    }, ForEach);
                    ForEach.pop();
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Column.pop();
    }
    /**
     * 参数行：名称 + 右对齐输入框。
     *
     * ★ 2026-11-08（用户：「将波形采样调整中所有选项的注释调整为长按选项标题文字时在目前位置
     *   显示，松手即隐藏」）：原来名称下面常驻一行 10fp 说明，12 行把卡片撑得很长、
     *   真正要改的输入框反而被挤散。现在说明收进**长按名称弹出的气泡**里：
     *   · 按下 400ms 才弹（`armTip`），抬手/滑开立刻收（`disarmTip`）；
     *   · 气泡锚在名称文字上，系统自动选上下方位、不占布局 —— 松手后下面各行不跳；
     *   · 弹层内容就是原来那句 tip，一个字没改。
     */
    tuneRow(it: TuneItem, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 4 });
            Column.width('100%');
            Column.padding({ top: 8, bottom: 8 });
            Column.borderWidth({ bottom: 1 });
            Column.borderColor(theme.p.hairline);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(it.name);
            Text.fontSize(13);
            Text.fontColor(theme.p.text);
            Text.onTouch((e?: TouchEvent): void => {
                if (e === undefined) {
                    return;
                }
                if (e.type === TouchType.Down) {
                    this.armTip(it.key, e);
                }
                else if (e.type === TouchType.Move) {
                    this.tipMove(e);
                }
                else {
                    this.disarmTip(); // Up / Cancel
                }
            });
            Text.bindPopup(this.tipKey === it.key, {
                message: it.tip,
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN, popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-14：布尔项（反向动作限制）走开关，其余走数值输入框。
            if (it.sw === true) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Toggle.create({ type: ToggleType.Switch, isOn: it.val === '开' });
                        Toggle.selectedColor(theme.p.accent);
                        Toggle.onChange((v: boolean): void => {
                            // 开关一变先落盘，再重载参数表（关掉时「反向动作间隔(s)」整行隐藏）
                            this.commitTune(it.key, v ? '1' : '0');
                            this.loadTune();
                        });
                    }, Toggle);
                    Toggle.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        TextInput.create({ text: it.val });
                        TextInput.width(120);
                        TextInput.height(34);
                        TextInput.fontSize(13);
                        TextInput.textAlign(TextAlign.End);
                        TextInput.fontColor(theme.p.text);
                        TextInput.backgroundColor(theme.p.well);
                        TextInput.borderRadius(8);
                        TextInput.border({ width: 1, color: theme.p.hairlineStrong });
                        TextInput.onTouch((e?: TouchEvent): void => {
                            // 全量拦截（down/move/up），点输入框的整段触摸不冒泡到根 clearFocus
                            e?.stopPropagation();
                        });
                        TextInput.onSubmit((): void => {
                            this.commitTune(it.key, it.val);
                        });
                        TextInput.onBlur((): void => {
                            this.commitTune(it.key, it.val);
                        });
                        TextInput.onChange((v: string): void => {
                            it.val = v;
                        });
                    }, TextInput);
                });
            }
        }, If);
        If.pop();
        Row.pop();
        Column.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
