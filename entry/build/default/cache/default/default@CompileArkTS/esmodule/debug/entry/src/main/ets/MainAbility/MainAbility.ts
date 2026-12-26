import type AbilityConstant from "@ohos:app.ability.AbilityConstant";
import UIAbility from "@ohos:app.ability.UIAbility";
import type Want from "@ohos:app.ability.Want";
import hilog from "@ohos:hilog";
import type window from "@ohos:window";
import type { BusinessError } from "@ohos:base";
import type rpc from "@ohos:rpc";
import notificationManager from "@ohos:notificationManager";
import ConfigurationConstant from "@ohos:app.ability.ConfigurationConstant";
import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import { fireNotifyPermRecheck } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { SoundPlayer } from "@normalized:N&&&entry/src/main/ets/common/SoundPlayer&";
import { ScreenWatch } from "@normalized:N&&&entry/src/main/ets/common/ScreenWatch&";
import { WbskSelfTest } from "@normalized:N&&&entry/src/main/ets/common/WbskSelfTest&";
import { WatchSelfTest } from "@normalized:N&&&entry/src/main/ets/common/WatchSelfTest&";
import { Theme } from "@normalized:N&&&entry/src/main/ets/common/Theme&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import type { CarAction } from '../controller/CarCommands';
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { UiLife } from "@normalized:N&&&entry/src/main/ets/app/UiLife&";
import { AdvParams } from "@normalized:N&&&entry/src/main/ets/proximity/AdvParams&";
import { ScopeRecorder } from "@normalized:N&&&entry/src/main/ets/proximity/ScopeRecorder&";
import { WatchSessLog } from "@normalized:N&&&entry/src/main/ets/common/WatchSessLog&";
/**
 * 主 Ability。
 * - 启动即拉起后台守护 BleDaemon（长时任务 + 持久通知，等效安卓前台服务）。
 * - 守护是否真正扫描，由 BleDaemon 内部按权限 / 钥匙就绪状态自行决定。
 */
const TAG = 'MainAbility';
/** Callee 回调必须返回至少一个 Parcelable（否则执行失败），这是最小空实现。 */
class EmptyParcelable implements rpc.Parcelable {
    marshalling(): boolean { return true; }
    unmarshalling(): boolean { return true; }
}
export default class MainAbility extends UIAbility {
    onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
        hilog.info(0x0000, TAG, '%{public}s', 'MainAbility onCreate');
        Preferences.init(this.context);
        // ★ 移植 carkey UI：日志保留天数跟着偏好走（Logger 默认 3 天，用户设置覆盖）
        Logger.setKeepDays(Preferences.logKeepDays());
        // ★★ 2026-11-22（修 11-16 遗留）：现拉开关曾被「并发写冲突 / Remote device has an error」
        //   误判成「车机不接受 0xE7」而一次永久关死（11-15 该通道还成功过 29 次，11-21 18:57 的
        //   「熄火未证实」正是这条路被自己关掉造成的）。冷启时若开关是关的、且不是用户手动关的
        //   ⇒ 恢复一次；用户手动关（'user' 标记）永远尊重。
        try {
            const why: string = AdvParams.ccpQueryRecoverMisclosed();
            if (why.length > 0) {
                Logger.add('[车况现拉] 开关处于关闭且非用户手动关闭（' + why +
                    '）→ 判定历史误关，已恢复为开；如需关闭请在调试页再关一次');
            }
        }
        catch (eR) {
            Logger.add('[车况现拉] 开关恢复检查失败：' + (eR as Error).message);
        }
        // ★★ 2026-11-22（三件套第 2 条）：信号采样 1200ms → 500ms（存量装机一次性迁移）。
        //   只改"从没手动动过"的装机（值仍等于老默认 1200）；用户手动设过的记 'user' 不动。
        try {
            const mig: string = AdvParams.rssiPollMigrate();
            if (mig.length > 0) {
                Logger.add('[采样参数] 信号采样间隔迁移 ' + mig + 'ms（弱信号车型需要更密样本；'
                    + '如需省电请在调试页改回，之后不再被迁移）');
            }
        }
        catch (eP) {
            Logger.add('[采样参数] 采样间隔迁移失败：' + (eP as Error).message);
        }
        // ★ 2026-10-17：把「波形采样调整」落盘的参数应用到引擎常量（必须在守护起扫之前）
        try {
            AdvParams.apply();
        }
        catch (e0) {
            Logger.add('[采样参数] 应用失败：' + (e0 as Error).message);
        }
        // ★ 2026-10-17：示波器波形历史记录器（冷启恢复上次的波形，对齐安卓 scopeLoad）
        try {
            ScopeRecorder.init(this.context.filesDir);
        }
        catch (e1) {
            Logger.add('[波形] 初始化失败：' + (e1 as Error).message);
        }
        // ★ 2026-10-24：扫码会话生死事件落盘（掉线复盘用，见 WatchSessLog）
        WatchSessLog.init(this.context);
        // 告诉主题系统系统当前是深色还是浅色（供「跟随系统」用）。
        // ★ 原生 DesignSystem 侧由 Root 注册的 sysDarkHook 同步接收（见 common/Theme.ts）。
        this.syncSystemColorMode();
        WbskSelfTest.run();
        WatchSelfTest.run(this.context);
        BleDaemon.init(this.context);
        // ★ 2026-11-09（用户：「息屏分支」）：订阅屏幕点亮 —— 亮屏那一刻清空重连退避并催一次
        //   建链。放在 init 之后：回调里要判守护是否在跑（isRunning），未起时静默跳过。
        try {
            ScreenWatch.start((): void => {
                BleDaemon.onScreenOn();
            });
        }
        catch (e) {
            Logger.add('[亮屏] 启动监听失败：' + (e as Error).message);
        }
        // ★ 2026-10-25：App 启动即注册 WorkScheduler 自愈 work（不再依赖长时任务申请成功）。
        //   兜底与守护状态解耦——即使守护从未启动/首次申请失败，进程死后也有 20 分钟周期判活通道；
        //   守护未运行时扩展读心跳 running=0 秒退，不会误打扰。
        BleDaemon.registerSelfHealWork();
        // ★ v57l 通知授权：控车结果通知此前从未申请过授权，publish 异步被拒且静默
        //   （下拉通知栏一直没有记录的根因）。启动时申请一次；已授权/用户拒绝都静默。
        notificationManager.requestEnableNotification(this.context)
            .then(() => Logger.add('[通知] 授权就绪'))
            .catch((e: BusinessError) => {
            Logger.add('[通知] 授权未开（code=' + e.code + '）——结果通知将不入栏，可在系统设置里开启');
        });
        // ★ v54 卡片 router 降级：冷启动带 autoCmd（卡片按钮点击）时补执行
        this.handleCardCmd(want);
        // ★ v57 卡片 call 后台调用：不进 App 执行控车/刷新（WidgetCard.ets send()）
        this.registerCardCallee();
    }
    /**
     * ★ v57 卡片 call 通道注册。
     *   卡片 postCardAction({action:'call'}) → 后台拉起本 Ability（不弹界面）→
     *   params.method 命中此处 → params.message 为指令串（refresh/unlock/lock/trunk/acOn）。
     *   执行体复用 BleDaemon（蓝牙优先、云端兜底），结果走 notifyResult 通知 + 卡片 updateForm。
     *   权限：call 要求应用持有 ohos.permission.KEEP_BACKGROUND_RUNNING（已在 module.json5 声明）。
     */
    private registerCardCallee(): void {
        try {
            this.callee.on('onCardCmd', (data: rpc.MessageSequence): rpc.Parcelable => {
                let cmd = '';
                try {
                    // ★ 真机实测（v57）：readString 读到的是完整 JSON（{"method":..,"message":..}），需解析出 message
                    const raw = data.readString();
                    try {
                        const obj = JSON.parse(raw) as Record<string, string>;
                        cmd = (typeof obj.message === 'string') ? obj.message : raw;
                    }
                    catch (e) {
                        cmd = raw;
                    }
                }
                catch (e) {
                    Logger.add('[卡片] call 读参失败：' + (e as Error).message);
                }
                Logger.add('[卡片] call 后台指令 ' + cmd);
                this.execCardCmd(cmd);
                return new EmptyParcelable();
            });
            Logger.add('[卡片] call 通道已注册（onCardCmd）');
        }
        catch (e) {
            Logger.add('[卡片] call 通道注册失败：' + (e as Error).message);
        }
    }
    /** call 指令执行体（与 router 降级路径共用）。 */
    private execCardCmd(cmd: string): void {
        BleDaemon.ensureStarted();
        if (cmd === 'refresh') {
            BleDaemon.refreshStatus(true).catch((e: Error) => {
                Logger.add('[卡片] 刷新失败：' + e.message);
            });
        }
        else if (cmd === 'unlock' || cmd === 'lock' || cmd === 'trunk' || cmd === 'find' ||
            cmd === 'acOn' || cmd === 'acOff' || cmd === 'window' || cmd === 'stall') {
            // ★ v57i 卡片第 4 按钮 acOff→find（0x0c 实测无效弃用；寻车 0x0a 已标定）
            // ★ v60（原车风格卡片）：第 3 枚按钮是风扇（开空调）—— 补上 acOn 分支，
            //   否则点下去只会落一条「未知指令」，按钮等于装饰。
            // ★ v61（胎压卡片）：按钮改为 锁车/解锁/关车窗/熄火，补 window(0x09) 与 stall；
            //   两者本来就在 CarAction 里被 BLE 与云端双通道支持，这里只是放开卡片入口。
            BleDaemon.manualControl(cmd as CarAction);
        }
        else {
            Logger.add('[卡片] 未知指令：' + cmd);
        }
    }
    onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
        hilog.info(0x0000, TAG, '%{public}s', 'onNewWant');
        // ★ v54 卡片 router 降级：热启动带 autoCmd 时补执行
        this.handleCardCmd(want);
    }
    /**
     * 同步系统深浅色到主题系统。
     * ⚠ COLOR_MODE_NOT_SET(0) **不代表深色**，只有 COLOR_MODE_DARK 才是深色；
     *   判反了会在系统浅色下解析出一整套深色令牌。
     */
    private syncSystemColorMode(): void {
        try {
            const c = this.context.config.colorMode;
            // ⚠ 只有 COLOR_MODE_DARK 才算深色（NOT_SET ≠ 深色）；
            //   Theme.setSystemDark 内部会把值转发给原生 DesignSystem（Root 注册的钩子）。
            Theme.setSystemDark(c === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
        }
        catch (e) {
            Theme.setSystemDark(true); // 拿不到就按深色（与安卓默认一致）
        }
    }
    onWindowStageCreate(windowStage: window.WindowStage): void {
        this.syncSystemColorMode();
        // ★ 移植 carkey UI（2026-11-01）：主界面 = 原生 ArkTS Shell（pages/Root，
        //   carkey DesignSystem + feature 页），取代原 H5（pages/Index 仍保留可回切）。
        //   BleDaemon 已在 onCreate init（长时任务 + 持久通知 + 卡片 call 通道）。
        //   系统栏绑定（SystemBarsEx.attach，含全屏配色）在 Root.aboutToAppear 里做——
        //   .ts 无法 import .ets，且页面起来后绑定时机同样正确。
        windowStage.loadContent('pages/Root', (err) => {
            if (err.code) {
                hilog.error(0x0000, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
                return;
            }
        });
    }
    onForeground(): void {
        hilog.info(0x0000, TAG, '%{public}s', 'onForeground');
        // ★ 2026-11-03（appfreeze 复盘）：通知 UI 侧「回来了」——Root 会补建当前 Tab。
        //   必须放在最前面：它只做一次布尔标记，不碰数据；重活都在下面延迟执行。
        UiLife.fireFg();
        // ★ v53 夜间省电：记录前台态（GattProbe 夜间节流在前台时跳过）
        AppState.appForeground = true;
        // ★ 2026-11-11（22:09 THREAD_BLOCK_6S 复盘）：下面这两步都会**同步**碰 BLE 栈
        //   （autoStartIfEnabled → ensureStarted 申请权限/长时任务/挂钩子；
        //     onAppForeground → armWarmup + noteCarNearby 清退避、当场催建链）。
        //   它们原来紧跟在 fireFg 后面，等于压在桌面转场动画的恢复帧里 —— 22:09 那次
        //   主线程就是从这之后 1.4s 起被堵死的（36.444 打「恢复快节奏建链」，37.8 起
        //   再无一行日志，47.5 被系统 kill）。挪到 600ms 后：转场动画已结束、
        //   首帧与空壳已落地，BLE 侧只晚 0.6 秒，人走到车边完全无感。
        setTimeout((): void => {
            // 按设置决定是否自动起守护（设置页「进 App 自动启动守护」）
            BleDaemon.autoStartIfEnabled();
            // ★ 1.74：回前台重新武装扫描预热窗 + 清零建链退避（切前后台是系统掐扫描的高发点）
            BleDaemon.onAppForeground();
        }, 600);
        // ★ 1.86（被杀后台排查·方案A）：回前台复查通知授权 —— 用户可能去系统设置
        //   开了通知，回来即自动撤掉 H5 顶栏引导条（AppState 钩子中转，桥未就绪时静默）。
        fireNotifyPermRecheck();
        // ★ 2026-10-17（用户：「车辆卡片四个状态胶囊与云端同步慢」）：
        //   回前台把车况轮询加速到 15s（后台恢复用户设置/夜间窗）
        // ★ 2026-10-18：改为「延迟合并重建」——系统切前后台会连抛多次回调，
        //   立刻重建会让 15s/900s 反复交替、白丢一拍（真机日志 23:12 已复现）。
        // ★ 2026-11-12（用户：「一起挪到 3 秒」）：合并窗口跟下面这拍对齐到 3 秒
        //   （常量 POLL_RESTART_MERGE_MS）。定时器的 setInterval 不立即执行 ⇒
        //   首拍落在 3+10=13s，与 3s 那拍正好隔 10s，不多打一次。
        BleDaemon.scheduleStatusPollingRestart();
        // ★ 1.90 功能②：后台且蓝牙未连接时轮询已停，「打开 App 才刷新」的
        //   即时体感靠这一拍（快档定时器由上面 scheduleStatusPollingRestart 重建）
        // ★ fix100（用户：「18:16~18:17 打开软件切换 tab 时闪退」）：
        //   这一拍原来**同步**发起 —— 云端帧回来时正撞首帧 vsync（真机证据：
        //   主线程卡在同一个 vSyncTask 8 秒，THREAD_BLOCK_3S → 6S，进程被系统重启）。
        //   延后 800ms：首帧先落地，再取车况；体感上只是"数据晚半秒到"。
        // ★ 2026-11-11：800 → 1500ms。回前台的整页重建已被挪到 120ms 开工、通常占
        //   300~800ms，800ms 这一拍正好落在重建尾巴上（云帧回来又是一次整页刷新）。
        //   放到 1500ms：重建彻底结束再取车况，代价是车况晚 0.7 秒到。
        // ★ 2026-11-12（用户：「回前台云端刷新延后3秒，改为回前台3秒后刷新」）：
        //   1500 → 3000ms。回前台头 1 秒里叠着四件事：桌面转场动画、Root 首帧、
        //   Tab 内容树重建（120ms 开工）、自愈/巡检的定时器 ——1500ms 这一拍仍有
        //   概率压在尾巴上（22:09 THREAD_BLOCK_6S 的 MemAllocator 就在这个窗口翻倍）。
        //   改 3 秒后，界面已彻底静止（3s 卡顿探针也落地了）再取车况。
        //   代价：车况晚 1.5 秒到 —— 期间界面显示的是粘滞缓存（不再有"过期就作废"），
        //   所以不会闪空值，只是数字晚一点变成最新的。
        setTimeout((): void => {
            BleDaemon.refreshStatusOnForeground();
        }, 3000);
        this.probeMainThread();
    }
    /**
     * ★ fix100：回前台卡顿探针（回归指标，低成本）。
     *   主线程被堵多久，这个 500ms 定时器就迟到多久 —— 迟到量直接打进 App 日志，
     *   以后不用再翻 hilog 二进制归档就能判断有没有复发。
     *
     * ★ 2026-11-11：加一档 3s 复读。22:09 那次被堵 6 秒，500ms 探针的回调压根没跑到
     *   （进程先被 kill），日志里一条 [卡顿] 都没有 —— 只有一档探针时，"堵到死"和
     *   "没堵"在日志上长得一模一样。现在 3s 档一旦落地就说明"至少还没死"，
     *   配合 500ms 档能区分出阻塞量级。
     */
    private probeMainThread(): void {
        const t0: number = Date.now();
        setTimeout((): void => {
            const drift: number = Date.now() - t0 - 500;
            if (drift >= 100) {
                Logger.add('[卡顿] 回前台主线程阻塞约 ' + drift + 'ms（500ms 定时器迟到）');
            }
        }, 500);
        setTimeout((): void => {
            const drift: number = Date.now() - t0 - 3000;
            if (drift >= 300) {
                Logger.add('[卡顿] 回前台主线程阻塞约 ' + drift + 'ms（3s 档仍在堵，' +
                    '接近 THREAD_BLOCK_6S 被杀线）');
            }
        }, 3000);
    }
    /**
     * ★ v54 卡片降级路径：若 message 后台动作在真机上不生效，
     *   卡片按钮会走 router 进 App 并带 autoCmd 参数，这里补执行。
     *   正常路径（message → EntryFormAbility.onFormEvent）优先，两者互不冲突。
     */
    private handleCardCmd(want: Want): void {
        const cmd: string = ((want.parameters?.autoCmd ?? '') as string).trim();
        if (cmd.length === 0)
            return;
        Logger.add('[卡片] router 降级 autoCmd=' + cmd);
        this.execCardCmd(cmd);
    }
    onBackground(): void {
        hilog.info(0x0000, TAG, '%{public}s', 'onBackground');
        // ★ 2026-11-03（appfreeze 复盘）：进后台就把非当前 Tab 的 UI 树丢掉，
        //   回前台只重建当前页 —— 这条直接决定了 07:38 那种「4 页同时重布局」还会不会发生。
        UiLife.fireBg();
        // ★ v53 夜间省电：记录前台态
        AppState.appForeground = false;
        // ★ 2026-10-17：退后台把车况轮询放回用户设置/夜间窗间隔（前台才是 15s 快档）
        // ★ 2026-10-18：同样走延迟合并重建（见 onForeground 注释）
        // ★ 2026-11-12：窗口 3s ⇒ 退后台后最多 3 秒才降频，期间可能多打一拍快档（无害）。
        BleDaemon.scheduleStatusPollingRestart();
        // ★ 2026-10-17（H5 波形采样调整 keepalive.screenScan「息屏保活」）：
        //   开（默认）= 退后台/息屏后仍靠长时任务持续扫描与判定（走近解锁/离开锁车照常）；
        //   关 = 省电优先 —— 退后台即停守护（扫描/连接/判定全停），回前台由
        //        autoStartIfEnabled 自动拉起。关掉后**后台不会有任何自动控车**，
        //        对应安卓该项的语义「省电，但息屏一段时间后判定会失效」。
        if (!AdvParams.screenKeepAlive()) {
            Logger.add('[保活] 息屏保活已关闭 → 退后台停守护（省电，后台不再自动控车）');
            BleDaemon.stop();
            return;
        }
    }
    onDestroy(): void {
        hilog.info(0x0000, TAG, '%{public}s', 'onDestroy');
        BleDaemon.onAppDestroy();
        SoundPlayer.release();
    }
}
