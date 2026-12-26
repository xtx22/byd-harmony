if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, ON_DARK, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { CommandBus } from "@normalized:N&&&entry/src/main/ets/core/command/CommandBus&";
import { commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { ControlOutcome } from '../../service/BleDaemon';
import { YES, isFuelCar, isPureEv } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { Metric } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import { cfmAsk } from "@normalized:N&&&entry/src/main/ets/common/ConfirmGate&";
import { Router, Routes } from "@normalized:N&&&entry/src/main/ets/app/Router&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { SoundPlayer } from "@normalized:N&&&entry/src/main/ets/common/SoundPlayer&";
import { Haptics } from "@normalized:N&&&entry/src/main/ets/common/Haptics&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { LockState } from "@normalized:N&&&entry/src/main/ets/proximity/LockState&";
import { CarStateBle } from "@normalized:N&&&entry/src/main/ets/proximity/CarStateBle&";
import { AcPanel } from "@normalized:N&&&entry/src/main/ets/feature/climate/AcPanel&";
/** 九宫格按钮定义。 */
interface GridBtn {
    action: CarAction;
    label: string;
    icon: Resource;
    /** ★ 2026-11-01（用户：「解锁上锁熄火三个开关中的图标分别放大20%」）：图标边长，默认 24。 */
    iconSize?: number;
}
/**
 * 平均能耗串的渲染片段。
 *
 * ★ 2026-11-07（用户：「将 KW·h、L、km 作为单位，与今日累计后面的 km 保持显示一致」）：
 *   云端能耗是**一整串带单位的文本**（`(11.5kW·h+2.9L)/100km`），而「今日累计」是
 *   「数值 20pt + 单位 9pt 灰」两段。之前把整串当一个 Text，单位跟着数字一起 20pt，
 *   同一张卡里两种单位观感完全不同。现在把串按单位词切开，单位走小字，数值留大字。
 */
interface ConsumeSeg {
    t: string;
    /** true = 单位（9pt 灰、贴基线），false = 数值（h2 白）。 */
    unit: boolean;
}
/**
 * 能耗串里的单位词表（**顺序敏感**，长词必须在前）。
 *
 * 之所以要 `/100km` 排在 `100km` 前、`km` 前必有 `L/100km`：前缀匹配是「先命中先用」，
 * 若先命中 `100km`，`/` 会留在数值段里变成大字，看起来像除号跑到数字后面。
 * 中文单位也留在这里 —— `consumeUnit()` 已把常见中文替换掉，但万一云端出现
 * `升/百公里` 这种没覆盖到的写法，这里仍能识别成单位而不是大字。
 */
const CONSUME_UNITS: string[] = [
    '/100km', '/百公里', 'kW·h', 'kWh', 'kW⋅h', 'kWh/100km',
    'L/100km', 'l/100km', 'km/L', '100km', '百公里', '公里', '千米', 'km', 'L', 'l', '升', '度', '千瓦时'
];
export class HomeView extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.soundOn = true;
        this.volSheet = false;
        this.volPct = 50;
        this.vibrateOn = true;
        this.sndTaps = 0;
        this.sndTapAt = 0;
        this.refreshing = false;
        this.refreshBusy = false;
        this.refreshGuard = -1;
        this.lockFlag = -1;
        this.lockSrc = '无数据';
        this.engineFlag = -1;
        this.winFlag = -1;
        this.trunkFlag = -1;
        this.trunkPending = -1;
        this.winLabel = '';
        this.lockTimer = -1;
        this.resyncToggles = (): void => {
            this.soundOn = Preferences.soundEnabled();
            this.vibrateOn = Preferences.vibrateEnabled();
            // 临时下车已收进 store，这里顺带回读真源（服务层可能刚自动关掉它）
            store.init();
        };
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.soundOn = true;
        this.volSheet = false;
        this.volPct = 50;
        this.vibrateOn = true;
        this.refreshing = false;
        this.lockFlag = -1;
        this.lockSrc = '无数据';
        this.engineFlag = -1;
        this.winFlag = -1;
        this.trunkFlag = -1;
        this.trunkPending = -1;
        this.winLabel = '';
    }
    /** ★ 2026-11-01（用户：「标题行加提示音开关…临时用车开关」）：标题行两枚状态开关。 */
    @Local
    soundOn: boolean;
    /**
     * ★ 2026-11-03：临时下车改为一次性模式后，开关状态收进 store（服务层会在
     *   走近解锁成功时自动关闭，页面必须跟着翻）—— 本页不再自己缓存一份。
     */
    /** 提示音音量弹层（提示音开关 2 秒内连点 5 次呼出）。 */
    @Local
    volSheet: boolean;
    @Local
    volPct: number;
    /**
     * ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，开关放在音量调节卡片中，
     *   音效开关不要影响振动开关」）：振动开关放在音量弹层里（同一个"提示反馈"入口），
     *   但状态真源是**独立的** `vibrate_on` 键，与本页 soundOn 毫无耦合 ——
     *   关掉提示音不会顺手把振动也关掉。
     */
    @Local
    vibrateOn: boolean;
    private sndTaps: number;
    private sndTapAt: number;
    /** ★ fix87（用户：「下拉顶部中间加一个刷新圆圈转圈圈代表下拉刷新指令正在执行」）：
     *  下拉刷新进行中（Refresh 双向绑定，也驱动顶部头部转圈的显隐）。 */
    @Local
    refreshing: boolean;
    /** 刷新是否已有在途请求（防连拉多次重入）。 */
    private refreshBusy: boolean;
    /** 刷新兜底计时器（云端无响应也必须收圈，不能一直转）。 */
    private refreshGuard: number;
    /**
     * ★ 2026-11-07（用户：「一起改」）：门锁指示灯的数据源。
     *
     * 1 = 已上锁 / 0 = 未上锁 / -1 = 无数据。取自 `LockState`：**蓝牙连着就用 0x3D 帧**
     * （四门锁 b7.2/7.3/8.0/8.1：四门全 2 = 已锁、任一门 1 = 未锁；实测锁车后 4 秒即翻，
     * 而云端回写要晚约 1 分钟），帧过期/没有帧才退回云端。
     *
     * 为什么要在页面里存一份 + 自己起定时器：0x3D 帧走的是守护的 Notify 回调，
     * 不进 AppState 快照，所以 store 那一套订阅收不到它 —— 不轮询的话，帧里已经
     * 写着"已锁"、界面还挂着"已解锁"，直到下一次云端轮询（最长 15 分钟）才纠。
     * 2 秒一次只读两个静态字段、值不变不赋值，代价可忽略。
     */
    @Local
    lockFlag: number;
    /** 锁状态来源种类（`帧` / `云端` / `无数据`），只在换源时变，供自证与排障。 */
    @Local
    lockSrc: string;
    /**
     * ★ 2026-11-08（用户：「将熄火车窗状态都改为蓝牙连接时优先蓝牙判断」）：
     * 电源（1 已启动 / 0 已熄火 / -1 未知）与车窗（1 全关 / 0 有开 / -1 未知）。
     *
     * 与 `lockFlag` 同一套机制：0x3D 帧 / 蓝牙回执都不进 AppState 快照，
     * store 订阅收不到，所以页面自己 2 秒拉一次 `CarStateBle`（值不变不赋值）。
     * 取数优先级、回执有效期全部收口在 `CarStateBle`，本页不做任何判定。
     */
    @Local
    engineFlag: number;
    @Local
    winFlag: number;
    /**
     * ★ 2026-11-08 晚（用户：「把车况卡片中的未充电胶囊换为尾箱开/关，
     *   状态颜色参考车窗状态，优先蓝牙判定状态」）：
     * 后备箱 1 = 已关 / 0 = 开着 / -1 = 未知（帧 b8.2 → 蓝牙回执 → 云端，见 `CarStateBle.trunkClosed`）。
     * 与 winFlag 同一次 2s 节拍同步，值不变不赋值。
     */
    @Local
    trunkFlag: number;
    /**
     * ★ 3.06.35（方案 B，用户 2026-11-22）：尾箱**指令在途**态 ——
     *   1 = 「关闭中…」/ 0 = 「开启中…」/ -1 = 无在途指令。
     *
     * 来源 `CarStateBle.trunkPending()`：蓝牙开/关尾箱回执 ok 置位，真值到达或 8s 超时清零。
     * ⚠ 它只影响**文案**，不参与 `trunkFlag` 的车况判定 —— 页面绝不能因为
     *   "指令发出去了"就报"尾箱关"（安卓版要等箱盖真的落下才翻）。
     */
    @Local
    trunkPending: number;
    /**
     * 车窗开着的**扇位**（`左前`/`左后`/`右前`/`右后`；多扇开或非帧来源为空串）。
     * 单独提成 @Local 而不是在文案里现调：扇位来自 Frame3dProbe 的静态状态，
     * 不参与 @Local 依赖追踪 —— 现调的话"换了一扇窗但它们都算开着"（0→0）
     * 不会触发重绘，胶囊会停在旧扇位上。
     */
    @Local
    winLabel: string;
    private lockTimer: number;
    aboutToAppear(): void {
        store.init();
        this.soundOn = Preferences.soundEnabled();
        this.vibrateOn = Preferences.vibrateEnabled();
        this.syncLock();
        this.lockTimer = setInterval((): void => {
            this.syncLock();
        }, 2000);
    }
    /** 从 LockState 取一次锁状态（值没变就不写 @Local，避免无意义重绘）。 */
    private syncLock(): void {
        const f: number = LockState.flag();
        if (f !== this.lockFlag) {
            this.lockFlag = f;
        }
        // ★ 只比"来源种类"（帧/云端/无数据），不比"帧 3s 前"那种每秒都变的串 ——
        //   否则每 2 秒写一次 @Local，等于给首页定了个 2 秒的整页重绘节奏。
        const s: string = LockState.sourceKind();
        if (s !== this.lockSrc) {
            this.lockSrc = s;
        }
        // ★ 2026-11-08：电源 / 车窗同一次节拍里取（都是静态方法读内存，代价可忽略）。
        const e: number = CarStateBle.engineOn();
        if (e !== this.engineFlag) {
            this.engineFlag = e;
        }
        const w: number = CarStateBle.windowClosed();
        if (w !== this.winFlag) {
            this.winFlag = w;
        }
        const wl: string = CarStateBle.windowOpenLabel();
        if (wl !== this.winLabel) {
            this.winLabel = wl;
        }
        // ★ 2026-11-08 晚：后备箱（帧 b8.2 → 云端 → 缓存；回执自 3.06.35 起不再当车况）
        const t: number = CarStateBle.trunkClosed();
        if (t !== this.trunkFlag) {
            this.trunkFlag = t;
        }
        // ★ 3.06.35（方案 B）：指令在途态（1 = 关闭中 / 0 = 开启中 / -1 = 无）
        const tp: number = CarStateBle.trunkPending();
        if (tp !== this.trunkPending) {
            this.trunkPending = tp;
        }
    }
    /**
     * ★ 2026-11-03：Tab 改懒构建后本页会被销毁/重建（进后台释放非当前 Tab），
     *   之前本页常驻不需要清理 —— 现在必须把在途刷新的兜底计时器收掉，
     *   否则旧实例的 15s 定时器还会回来动 UI 状态。
     */
    aboutToDisappear(): void {
        if (this.refreshGuard >= 0) {
            clearTimeout(this.refreshGuard);
            this.refreshGuard = -1;
        }
        if (this.lockTimer >= 0) {
            clearInterval(this.lockTimer);
            this.lockTimer = -1;
        }
        this.refreshBusy = false;
        this.refreshing = false;
    }
    /** ★ 2026-11-01：Tab 常驻不重建，从设置页改过开关后靠可见性变化回读真源。 */
    private resyncToggles;
    /** 提示音开关：单击切换；2 秒内连点 5 次呼出音量设置弹层。 */
    private onSoundTap(): void {
        const now: number = Date.now();
        if (now - this.sndTapAt > 2000) {
            this.sndTaps = 0;
        }
        this.sndTapAt = now;
        this.sndTaps++;
        this.soundOn = !this.soundOn;
        Preferences.setSoundEnabled(this.soundOn);
        if (this.sndTaps >= 5) {
            this.sndTaps = 0;
            this.volPct = Math.round(SoundPlayer.getVolume() * 100);
            this.volSheet = true;
        }
    }
    /**
     * 临时下车开关：一次性模式 —— 离开**只上锁**（跳过熄火/关窗），
     * 走近解锁成功即自动关闭。生效逻辑在 BleDaemon.autoAction / runLeaveLockChain，这里只负责翻状态并广播。
     */
    private onTempTap(): void {
        store.setTempPark(!store.tempParkOn);
    }
    // ★ 3.06.11（用户：「删除洗车小憩模式」）：onWashTap 随首页那枚 ic_wash 圆钮一起下线。
    private buttons(): GridBtn[] {
        // ★ 2026-11-01（用户：「车辆控制增加车窗透气和关车窗按钮」）：
        //   airVent（云端 DOWNWINDOW）/ window（蓝牙 0x0C 白名单 + 云端 CLOSEWINDOW）
        //   均为 CarCommands 既有指令，直接入格；九宫格变 4×3。
        return [
            // ★ 2026-11-01（用户：「解锁上锁熄火三个开关中的图标分别放大20%」）：这三个键图标 24→29（+20%）
            { action: 'unlock', label: '解锁', icon: { "id": 0, "type": 30000, params: ['icons/hm_unlock.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, iconSize: 29 },
            { action: 'lock', label: '上锁', icon: { "id": 0, "type": 30000, params: ['icons/hm_lock.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, iconSize: 29 },
            // ★ 2026-11-01 fix78（用户：新素材重绘开/关尾箱图标，样式=解锁按钮）
            { action: 'trunk', label: '开尾箱', icon: { "id": 0, "type": 30000, params: ['icons/hm_trunk.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'trunkClose', label: '关尾箱', icon: { "id": 0, "type": 30000, params: ['icons/hm_trunkclose.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'airVent', label: '车窗透气', icon: { "id": 0, "type": 30000, params: ['icons/hm_window_vent.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'window', label: '关车窗', icon: { "id": 0, "type": 30000, params: ['icons/hm_window_close.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'flash', label: '闪灯', icon: { "id": 0, "type": 30000, params: ['icons/hm_flash.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'find', label: '寻车', icon: { "id": 0, "type": 30000, params: ['icons/hm_find.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'start', label: '启动', icon: { "id": 0, "type": 30000, params: ['icons/hm_bolt.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" } },
            { action: 'stall', label: '熄火', icon: { "id": 0, "type": 30000, params: ['icons/hm_start.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" }, iconSize: 29 },
        ];
    }
    /** 电量环的取值（未知按 0 画，但文案仍显示 `--`）。 */
    private batteryVal(): number {
        const b: number = store.status.battery;
        if (b < 0) {
            return 0;
        }
        return b > 100 ? 100 : b;
    }
    /** 总里程（云端 totalMileage；取不到显示 --）。 */
    private odoText(): string {
        const km: number = store.status.odometerKm;
        if (km < 0) {
            return '--';
        }
        return String(Math.round(km));
    }
    /** 除电量外的三格（续航 / 油量 / 燃油续航）。 */
    private restMetrics(): Metric[] {
        return store.metrics().slice(1);
    }
    /** 下发并如实提示结果。 */
    private fire(a: CarAction): void {
        CommandBus.dispatch(a, (o: ControlOutcome): void => {
            const title: string = commandLabel(a);
            let msg: string = title + '：';
            if (o.ok) {
                msg += (o.confirmed === false || o.uncertain === true) ? '已下发，未收到回执' : '车机已执行';
            }
            else {
                msg += o.detail.length > 0 ? o.detail : '失败';
            }
            if (o.via.length > 0) {
                msg += '（' + o.via + '）';
            }
            promptAction.showToast({ message: msg, duration: 2600 });
        });
    }
    /**
     * 危险动作二次确认。
     * ★ 3.06.94（对齐安卓 3.26.231 ★★★ 审核）：原来只有启动/开尾箱两个动作硬编码
     *   弹确认、其余直接发 —— 现在统一走 ConfirmGate 三档模式（默认只拦危险动作：
     *   解锁/后备箱开·关/启动/熄火/升窗/透气），每句说明"按下去会发生什么"，
     *   与安卓 cfmAsk 同语义；空调进二级页调参数不变。
     */
    private confirmFire(a: CarAction): void {
        if (a === 'acOn') {
            Router.push(Routes.CLIMATE);
            return;
        }
        cfmAsk(a, (): void => {
            this.fire(a);
        });
    }
    /**
     * 下拉刷新车况。
     *
     * ★ fix87（用户：「下拉顶部中间加一个刷新圆圈转圈圈来代表下拉刷新指令正在
     *   执行」）：原来首页只有 VehiclePage 上那个按钮能触发刷新，Scroll 上根本没有
     *   下拉手势（doRefresh 是个没人调用的死方法）。现在外层换成 Refresh 容器：
     *   下拉松手 → onRefreshing → 这里发指令，转圈由 Refresh 头部承担，
     *   指令回来（成功/失败）或超时兜底时收圈。
     *
     * 转圈必须由**指令真实结束**来收 —— 假收圈比不转更糟：用户以为刷新完了，
     * 实际数据还在路上。所以成功/失败都收，另外挂 15s 兜底防止云端无响应转到底。
     *
     * ★ 2026-11-12（用户：「下拉刷新时不提示未取到车况，直接显示最后一次数据」）：
     *   空串 = 没有新数据（未取到 / 车端还是旧帧），只收圈、不弹提示 —— 首页本来
     *   就显示着最后一份车况，弹一句"未取到"只会让人以为数据被清空了。
     */
    private doRefresh(): void {
        if (this.refreshBusy) {
            return;
        }
        this.refreshBusy = true;
        this.refreshing = true;
        CommandBus.refresh((ok: boolean, msg: string): void => {
            this.stopRefresh();
            if (msg.length > 0) {
                promptAction.showToast({ message: msg, duration: 2200 });
            }
        });
        if (this.refreshGuard >= 0) {
            clearTimeout(this.refreshGuard);
        }
        this.refreshGuard = setTimeout((): void => {
            this.refreshGuard = -1;
            if (this.refreshBusy) {
                Logger.add('[车况] 下拉刷新 15s 未返回 → 收圈（结果未知）');
                this.stopRefresh();
                promptAction.showToast({ message: '刷新超时，结果未知', duration: 2200 });
            }
        }, 15000);
    }
    /** 收圈（幂等）。 */
    private stopRefresh(): void {
        this.refreshBusy = false;
        this.refreshing = false;
        if (this.refreshGuard >= 0) {
            clearTimeout(this.refreshGuard);
            this.refreshGuard = -1;
        }
    }
    /** 下拉刷新头部：顶部居中的转圈 + 文案（Refresh 自绘 builder）。 */
    refreshHeader(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ⚠ 高度必须固定（64vp = Refresh 默认头部高）：给 100% 会把头部区域撑开，
            //   非刷新态也占一截把标题往下顶（真机首版踩过）。
            Row.create({ space: 8 });
            // ⚠ 高度必须固定（64vp = Refresh 默认头部高）：给 100% 会把头部区域撑开，
            //   非刷新态也占一截把标题往下顶（真机首版踩过）。
            Row.width('100%');
            // ⚠ 高度必须固定（64vp = Refresh 默认头部高）：给 100% 会把头部区域撑开，
            //   非刷新态也占一截把标题往下顶（真机首版踩过）。
            Row.height(64);
            // ⚠ 高度必须固定（64vp = Refresh 默认头部高）：给 100% 会把头部区域撑开，
            //   非刷新态也占一截把标题往下顶（真机首版踩过）。
            Row.justifyContent(FlexAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            LoadingProgress.create();
            LoadingProgress.width(22);
            LoadingProgress.height(22);
            LoadingProgress.color(theme.p.accent);
        }, LoadingProgress);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('正在刷新车况…');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        // ⚠ 高度必须固定（64vp = Refresh 默认头部高）：给 100% 会把头部区域撑开，
        //   非刷新态也占一截把标题往下顶（真机首版踩过）。
        Row.pop();
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
            //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
            //   其余页面照它对齐（Backdrop 用同一组参数）。
            Stack.create({ alignContent: Alignment.TopStart });
            // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
            //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
            //   其余页面照它对齐（Backdrop 用同一组参数）。
            Stack.width('100%');
            // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
            //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
            //   其余页面照它对齐（Backdrop 用同一组参数）。
            Stack.height('100%');
            // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
            //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
            //   其余页面照它对齐（Backdrop 用同一组参数）。
            Stack.backgroundColor(Color.Transparent);
            // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
            //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
            //   其余页面照它对齐（Backdrop 用同一组参数）。
            Stack.onVisibleAreaChange([0.95, 1.0], (rising: boolean, ratio: number): void => {
                if (rising) {
                    this.resyncToggles();
                }
            });
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix87：外层 Refresh —— 下拉即刷新车况，头部是自绘的转圈（refreshHeader）。
            // ★ @ComponentV2 里 $$ 不生效（V1 语法）→ 用 V2 的 !! 双向绑定；
            //   之前头部在静止态常显就是这个原因。
            Refresh.create({ refreshing: this.refreshing, $refreshing: newValue => { this.refreshing = newValue; }, builder: this.refreshHeader.bind(this) });
            // ★ fix87：外层 Refresh —— 下拉即刷新车况，头部是自绘的转圈（refreshHeader）。
            // ★ @ComponentV2 里 $$ 不生效（V1 语法）→ 用 V2 的 !! 双向绑定；
            //   之前头部在静止态常显就是这个原因。
            Refresh.onRefreshing((): void => {
                this.doRefresh();
            });
            // ★ fix87：外层 Refresh —— 下拉即刷新车况，头部是自绘的转圈（refreshHeader）。
            // ★ @ComponentV2 里 $$ 不生效（V1 语法）→ 用 V2 的 !! 双向绑定；
            //   之前头部在静止态常显就是这个原因。
            Refresh.width('100%');
            // ★ fix87：外层 Refresh —— 下拉即刷新车况，头部是自绘的转圈（refreshHeader）。
            // ★ @ComponentV2 里 $$ 不生效（V1 语法）→ 用 V2 的 !! 双向绑定；
            //   之前头部在静止态常显就是这个原因。
            Refresh.height('100%');
        }, Refresh);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.scrollBar(BarState.Off);
            Scroll.edgeEffect(EdgeEffect.None);
            Scroll.width('100%');
            Scroll.height('100%');
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.constraintSize({ minHeight: '100%' });
            Column.padding({ left: SP.page, right: SP.page, top: 0, bottom: 104 });
        }, Column);
        // ★ 2026-11-01（用户：「将车辆型号胶囊移动至车辆卡片上方」）：
        //   型号/刷新时间移出车模卡，置于卡片上方（左对齐）。
        this.modelBadge.bind(this)();
        this.photoHero.bind(this)();
        // ★ 2026-11-01：四项数据已移入 photoHero 卡片底部半透明横条，
        //   独立 metricsGlass 数据卡不再调用（Builder 暂留便于恢复）。
        // ★ 2026-11-01：云在线等四个状态胶囊已移入 photoHero 卡片右上，
        //   卡片外 pillRow 不再调用（Builder 暂留便于恢复）。
        this.gridBody.bind(this)();
        {
            this.observeComponentCreation2((elmtId, isInitialRender) => {
                if (isInitialRender) {
                    let componentCall = new 
                    // ★ fix85（用户：「加入空调控制面板，有开、关、温度设定功能」）：
                    //   九宫格下方新增空调面板卡——开/关 + 温度 ±（17~32℃）。
                    //   温度有改动时经云端下发（蓝牙 0x03 帧没有温度位），未改动则走
                    //   蓝牙快速开；不进二级页也能完成日常调温。
                    AcPanel(this, {}, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/home/HomeView.ets", line: 414, col: 11 });
                    ViewV2.create(componentCall);
                    let paramsLambda = () => {
                        return {};
                    };
                    componentCall.paramsGenerator_ = paramsLambda;
                }
                else {
                    this.updateStateVarsOfChildByElmtId(elmtId, {});
                }
            }, { name: "AcPanel" });
        }
        // ★ fix81（用户：「删除车辆页的工作日志」）：原「工作日志」卡整块下线，
        //   换成里程与能耗卡（总里程 / 纯电里程 / HEV 里程 / 平均能耗 / 今日累计）。
        // ★ fix83（用户：「将平均能耗与今日累计分开到另一张卡片，放在最下面」）：
        //   里程卡只留三格里程；平均能耗 / 今日累计拆成 energyCard 置底。
        this.mileageCard.bind(this)();
        this.energyCard.bind(this)();
        Column.pop();
        Scroll.pop();
        // ★ fix87：外层 Refresh —— 下拉即刷新车况，头部是自绘的转圈（refreshHeader）。
        // ★ @ComponentV2 里 $$ 不生效（V1 语法）→ 用 V2 的 !! 双向绑定；
        //   之前头部在静止态常显就是这个原因。
        Refresh.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-01：提示音音量弹层（置于 Scroll 之上，最后渲染天然盖住内容）
            if (this.volSheet) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.volSheetBlock.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-10-30（用户：「按这套音乐 App 风格做一版」）：
        //   车辆页有自己的一层背景（车照虚化 + 青光 + 压暗）——**这一层保留**，
        //   其余页面照它对齐（Backdrop 用同一组参数）。
        Stack.pop();
    }
    /** 车辆型号胶囊：★ 2026-11-01（用户：「将车辆型号胶囊移动至车辆卡片上方」）
     *  自车模卡内左上角上移出卡，置于卡片上方左对齐。两行内容不变——
     *  第一行车型（store.title()，@Trace 响应式），第二行云端数据刷新时间
     *  （store.ageText()。★ 2026-11-12 取消有效期判断：不再有"数据过期变警告色"，
     *   服务器最后返回什么就显示什么）。样式沿用原胶囊
     *  （深色半透明底 + 细白边），外层 Column 只负责左对齐。 */
    /** 卡片上方标题区：★ 2026-11-01（用户：「车型 + 云端刷新时间两行参考原UI放置」）：
     *  去掉胶囊底，按原版 Web UI 形态——第一行车型大字标题，第二行
     *  「刷新于 HH:mm:ss」（车端上报时刻；数据过期整行变警告色）。 */
    modelBadge(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 3 });
            Column.alignItems(HorizontalAlign.Start);
            Column.width('100%');
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-01（用户：「在唐L DM-p标题那一行增加提示音开关、临时用车开关」）：
            //   标题行右侧加两枚图标开关（高度与标题行一致）——
            //   · 提示音（喇叭 ic_sound）：单击开/关（Preferences.soundEnabled 真源），
            //     2 秒内连点 5 次呼出音量设置弹层（SoundPlayer.setVolumeUser）；
            //   · 临时停车（ic_tpark 实心剪影：P + 时钟）：单击开/关（store.tempParkOn 真源）。
            //     ★ 2026-11-03（用户：把右上角临时停车按钮换成新图标）——原用自动启停
            //     ic_startstop（一个圈内 I/O 符号），与「临时下车」语义对不上；换成新做的
            //     24 视框实心剪影图，和 ic_sound 一样走 fillColor 染色（20vp 落在 28 圆钮内）。
            //   开 = 主题青色，关 = 暗灰，与 Tab 图标同一套状态配色。
            //   · 两枚图标各包一层 28×28 圆形描边（★ fix34 用户：「加上边框，高度与标题行一致」），
            //     容器高度=标题行高 28vp，细白描边与玻璃卡同色。
            Row.create();
            // ★ 2026-11-01（用户：「在唐L DM-p标题那一行增加提示音开关、临时用车开关」）：
            //   标题行右侧加两枚图标开关（高度与标题行一致）——
            //   · 提示音（喇叭 ic_sound）：单击开/关（Preferences.soundEnabled 真源），
            //     2 秒内连点 5 次呼出音量设置弹层（SoundPlayer.setVolumeUser）；
            //   · 临时停车（ic_tpark 实心剪影：P + 时钟）：单击开/关（store.tempParkOn 真源）。
            //     ★ 2026-11-03（用户：把右上角临时停车按钮换成新图标）——原用自动启停
            //     ic_startstop（一个圈内 I/O 符号），与「临时下车」语义对不上；换成新做的
            //     24 视框实心剪影图，和 ic_sound 一样走 fillColor 染色（20vp 落在 28 圆钮内）。
            //   开 = 主题青色，关 = 暗灰，与 Tab 图标同一套状态配色。
            //   · 两枚图标各包一层 28×28 圆形描边（★ fix34 用户：「加上边框，高度与标题行一致」），
            //     容器高度=标题行高 28vp，细白描边与玻璃卡同色。
            Row.width('100%');
            // ★ 2026-11-01（用户：「在唐L DM-p标题那一行增加提示音开关、临时用车开关」）：
            //   标题行右侧加两枚图标开关（高度与标题行一致）——
            //   · 提示音（喇叭 ic_sound）：单击开/关（Preferences.soundEnabled 真源），
            //     2 秒内连点 5 次呼出音量设置弹层（SoundPlayer.setVolumeUser）；
            //   · 临时停车（ic_tpark 实心剪影：P + 时钟）：单击开/关（store.tempParkOn 真源）。
            //     ★ 2026-11-03（用户：把右上角临时停车按钮换成新图标）——原用自动启停
            //     ic_startstop（一个圈内 I/O 符号），与「临时下车」语义对不上；换成新做的
            //     24 视框实心剪影图，和 ic_sound 一样走 fillColor 染色（20vp 落在 28 圆钮内）。
            //   开 = 主题青色，关 = 暗灰，与 Tab 图标同一套状态配色。
            //   · 两枚图标各包一层 28×28 圆形描边（★ fix34 用户：「加上边框，高度与标题行一致」），
            //     容器高度=标题行高 28vp，细白描边与玻璃卡同色。
            Row.height(28);
            // ★ 2026-11-01（用户：「在唐L DM-p标题那一行增加提示音开关、临时用车开关」）：
            //   标题行右侧加两枚图标开关（高度与标题行一致）——
            //   · 提示音（喇叭 ic_sound）：单击开/关（Preferences.soundEnabled 真源），
            //     2 秒内连点 5 次呼出音量设置弹层（SoundPlayer.setVolumeUser）；
            //   · 临时停车（ic_tpark 实心剪影：P + 时钟）：单击开/关（store.tempParkOn 真源）。
            //     ★ 2026-11-03（用户：把右上角临时停车按钮换成新图标）——原用自动启停
            //     ic_startstop（一个圈内 I/O 符号），与「临时下车」语义对不上；换成新做的
            //     24 视框实心剪影图，和 ic_sound 一样走 fillColor 染色（20vp 落在 28 圆钮内）。
            //   开 = 主题青色，关 = 暗灰，与 Tab 图标同一套状态配色。
            //   · 两枚图标各包一层 28×28 圆形描边（★ fix34 用户：「加上边框，高度与标题行一致」），
            //     容器高度=标题行高 28vp，细白描边与玻璃卡同色。
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.title());
            Text.fontSize(21);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(theme.p.text);
            Text.layoutWeight(1);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.create();
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.width(28);
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.height(28);
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.justifyContent(FlexAlign.Center);
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.alignItems(HorizontalAlign.Center);
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.borderRadius(14);
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
            // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
            //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
            // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
            //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
            //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
            //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
            //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
            //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
            //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
            Column.margin({ right: 10 });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/ic_tab_ble.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(13);
            Image.height(13);
            Image.fillColor(store.linkState === 2 ? theme.p.accent : theme.p.textDim);
            Image.draggable(false);
        }, Image);
        // ★ fix82：通道标识（原九宫格标题行右侧的 云端/蓝牙）挪到车型名后，
        //   样式对齐旁边的提示音按钮（同高 28、同圆角 14、同细描边）。
        // ★ 2026-11-05（用户：「将顶部的云端胶囊里边的文字替换为蓝牙图标，蓝牙连接时亮，
        //   蓝牙未连接时灰，图标与 tab 栏的蓝牙标保持一致」）：
        //   · 字（「云端」/「蓝牙」）整段删掉，只剩图标；胶囊从 28 高 × 自适应宽 收成 28×28 圆形钮；
        //   · 图标资源与 tab 栏第 2 个 tab 同一份 ic_tab_ble.svg，19→13vp 适配圆钮；
        //   · 亮/灰不再看 channelHint（那是**仲裁出来的控车通道**，云端通道时也会同时
        //     写着「蓝牙（不通则落云）」），改看真实链路态 linkState：
        //     2 = GATT 已连 → 主题青色；0/1（未连 / 仅广播兜底）→ 暗灰。
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width(28);
            Column.height(28);
            Column.justifyContent(FlexAlign.Center);
            Column.alignItems(HorizontalAlign.Center);
            Column.borderRadius(14);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
            Column.onClick((): void => {
                this.onSoundTap();
            });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/ic_sound.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(20);
            Image.height(20);
            Image.fillColor(this.soundOn ? theme.p.accent : theme.p.textDim);
            Image.draggable(false);
        }, Image);
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width(28);
            Column.height(28);
            Column.margin({ left: 10 });
            Column.justifyContent(FlexAlign.Center);
            Column.alignItems(HorizontalAlign.Center);
            Column.borderRadius(14);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
            Column.onClick((): void => {
                this.onTempTap();
            });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/ic_tpark.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(20);
            Image.height(20);
            Image.fillColor(store.tempParkOn ? theme.p.accent : theme.p.textDim);
            Image.draggable(false);
        }, Image);
        Column.pop();
        // ★ 2026-11-01（用户：「在唐L DM-p标题那一行增加提示音开关、临时用车开关」）：
        //   标题行右侧加两枚图标开关（高度与标题行一致）——
        //   · 提示音（喇叭 ic_sound）：单击开/关（Preferences.soundEnabled 真源），
        //     2 秒内连点 5 次呼出音量设置弹层（SoundPlayer.setVolumeUser）；
        //   · 临时停车（ic_tpark 实心剪影：P + 时钟）：单击开/关（store.tempParkOn 真源）。
        //     ★ 2026-11-03（用户：把右上角临时停车按钮换成新图标）——原用自动启停
        //     ic_startstop（一个圈内 I/O 符号），与「临时下车」语义对不上；换成新做的
        //     24 视框实心剪影图，和 ic_sound 一样走 fillColor 染色（20vp 落在 28 圆钮内）。
        //   开 = 主题青色，关 = 暗灰，与 Tab 图标同一套状态配色。
        //   · 两枚图标各包一层 28×28 圆形描边（★ fix34 用户：「加上边框，高度与标题行一致」），
        //     容器高度=标题行高 28vp，细白描边与玻璃卡同色。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-05（用户：「首页的时间戳文案仅保留 刷新于22:08:29（车端上报时刻），
            //   其他全部删除」）：去掉尾部「（可能已过期）」——文案只剩车端上报的时分秒；
            //   过期与否仍靠颜色区分（新鲜=暗灰，过期=警告色），不再用文字解释。
            // ★ 2026-11-08（用户：「充电状态下在首页时间戳行显示充电功率及充电剩余时间，
            //   字体绿色、字号同时间戳、断开充电自动隐藏，文字末端与下方卡片右边源对齐」）：
            //   · 时间戳行改成 Row(width 100%)：左边仍是最左对齐的时间戳，右边挂充电读数；
            //     Blank() 把右侧读数顶到行尾 —— 行的右边界就是内容列右边界，与下方玻璃卡
            //     的右边线严格同一条竖线（卡片也是这条列的 100% 宽，两者共用 SP.page 内边距）。
            //   · 字号固定 11.5 / 颜色固定 theme.p.ok（与状态胶囊「充电中」同一枚绿），
            //     不跟时间戳的过期变色联动：充电读数描述的是车，不是数据新鲜度。
            //   · 是否显示只认 store.chargeText() 非空 —— 它内部已判 `charging === 1`，
            //     断开充电（含插枪未充）返回空串，这里 `if` 直接不挂载，自动隐藏。
            // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
            //   时间戳行不再按 5 分钟 statusFresh 变警告色 —— 固定暗灰。
            //   服务器最后返回什么就显示什么（AppStore 的快照回填就是那层缓存），
            //   有新数据即时更新，没有就维持最后值，不再有"过期"这个概念。
            // ★ 2026-11-12 晚（用户：「时间戳后追加的缓存 27 分钟前删除」）：这行只留
            //   「刷新于 HH:mm:ss」，后面不挂任何后缀 —— 缓不缓存从数据本身看得出来，
            //   多一枚小字只是噪声（文案口径回到 2026-11-05 的约定）。
            Row.create();
            // ★ 2026-11-05（用户：「首页的时间戳文案仅保留 刷新于22:08:29（车端上报时刻），
            //   其他全部删除」）：去掉尾部「（可能已过期）」——文案只剩车端上报的时分秒；
            //   过期与否仍靠颜色区分（新鲜=暗灰，过期=警告色），不再用文字解释。
            // ★ 2026-11-08（用户：「充电状态下在首页时间戳行显示充电功率及充电剩余时间，
            //   字体绿色、字号同时间戳、断开充电自动隐藏，文字末端与下方卡片右边源对齐」）：
            //   · 时间戳行改成 Row(width 100%)：左边仍是最左对齐的时间戳，右边挂充电读数；
            //     Blank() 把右侧读数顶到行尾 —— 行的右边界就是内容列右边界，与下方玻璃卡
            //     的右边线严格同一条竖线（卡片也是这条列的 100% 宽，两者共用 SP.page 内边距）。
            //   · 字号固定 11.5 / 颜色固定 theme.p.ok（与状态胶囊「充电中」同一枚绿），
            //     不跟时间戳的过期变色联动：充电读数描述的是车，不是数据新鲜度。
            //   · 是否显示只认 store.chargeText() 非空 —— 它内部已判 `charging === 1`，
            //     断开充电（含插枪未充）返回空串，这里 `if` 直接不挂载，自动隐藏。
            // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
            //   时间戳行不再按 5 分钟 statusFresh 变警告色 —— 固定暗灰。
            //   服务器最后返回什么就显示什么（AppStore 的快照回填就是那层缓存），
            //   有新数据即时更新，没有就维持最后值，不再有"过期"这个概念。
            // ★ 2026-11-12 晚（用户：「时间戳后追加的缓存 27 分钟前删除」）：这行只留
            //   「刷新于 HH:mm:ss」，后面不挂任何后缀 —— 缓不缓存从数据本身看得出来，
            //   多一枚小字只是噪声（文案口径回到 2026-11-05 的约定）。
            Row.width('100%');
            // ★ 2026-11-05（用户：「首页的时间戳文案仅保留 刷新于22:08:29（车端上报时刻），
            //   其他全部删除」）：去掉尾部「（可能已过期）」——文案只剩车端上报的时分秒；
            //   过期与否仍靠颜色区分（新鲜=暗灰，过期=警告色），不再用文字解释。
            // ★ 2026-11-08（用户：「充电状态下在首页时间戳行显示充电功率及充电剩余时间，
            //   字体绿色、字号同时间戳、断开充电自动隐藏，文字末端与下方卡片右边源对齐」）：
            //   · 时间戳行改成 Row(width 100%)：左边仍是最左对齐的时间戳，右边挂充电读数；
            //     Blank() 把右侧读数顶到行尾 —— 行的右边界就是内容列右边界，与下方玻璃卡
            //     的右边线严格同一条竖线（卡片也是这条列的 100% 宽，两者共用 SP.page 内边距）。
            //   · 字号固定 11.5 / 颜色固定 theme.p.ok（与状态胶囊「充电中」同一枚绿），
            //     不跟时间戳的过期变色联动：充电读数描述的是车，不是数据新鲜度。
            //   · 是否显示只认 store.chargeText() 非空 —— 它内部已判 `charging === 1`，
            //     断开充电（含插枪未充）返回空串，这里 `if` 直接不挂载，自动隐藏。
            // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
            //   时间戳行不再按 5 分钟 statusFresh 变警告色 —— 固定暗灰。
            //   服务器最后返回什么就显示什么（AppStore 的快照回填就是那层缓存），
            //   有新数据即时更新，没有就维持最后值，不再有"过期"这个概念。
            // ★ 2026-11-12 晚（用户：「时间戳后追加的缓存 27 分钟前删除」）：这行只留
            //   「刷新于 HH:mm:ss」，后面不挂任何后缀 —— 缓不缓存从数据本身看得出来，
            //   多一枚小字只是噪声（文案口径回到 2026-11-05 的约定）。
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.syncAtText());
            Text.fontSize(11.5);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (store.chargeText().length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                        //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                        Text.create(store.chargeText());
                        // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                        //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                        Text.fontSize(11.5);
                        // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                        //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                        Text.fontColor(store.status.charging === 1 ? theme.p.ok : theme.p.warn);
                        // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                        //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                        Text.maxLines(1);
                        // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                        //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    // ★ 3.06.94（对齐安卓 3.26.228）：「已插枪（未充电）」是提示态不是充电态，
                    //   用 warn 色与「正在充电」的绿区分（安卓同口径 chgCls='warn'）。
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        // ★ 2026-11-05（用户：「首页的时间戳文案仅保留 刷新于22:08:29（车端上报时刻），
        //   其他全部删除」）：去掉尾部「（可能已过期）」——文案只剩车端上报的时分秒；
        //   过期与否仍靠颜色区分（新鲜=暗灰，过期=警告色），不再用文字解释。
        // ★ 2026-11-08（用户：「充电状态下在首页时间戳行显示充电功率及充电剩余时间，
        //   字体绿色、字号同时间戳、断开充电自动隐藏，文字末端与下方卡片右边源对齐」）：
        //   · 时间戳行改成 Row(width 100%)：左边仍是最左对齐的时间戳，右边挂充电读数；
        //     Blank() 把右侧读数顶到行尾 —— 行的右边界就是内容列右边界，与下方玻璃卡
        //     的右边线严格同一条竖线（卡片也是这条列的 100% 宽，两者共用 SP.page 内边距）。
        //   · 字号固定 11.5 / 颜色固定 theme.p.ok（与状态胶囊「充电中」同一枚绿），
        //     不跟时间戳的过期变色联动：充电读数描述的是车，不是数据新鲜度。
        //   · 是否显示只认 store.chargeText() 非空 —— 它内部已判 `charging === 1`，
        //     断开充电（含插枪未充）返回空串，这里 `if` 直接不挂载，自动隐藏。
        // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
        //   时间戳行不再按 5 分钟 statusFresh 变警告色 —— 固定暗灰。
        //   服务器最后返回什么就显示什么（AppStore 的快照回填就是那层缓存），
        //   有新数据即时更新，没有就维持最后值，不再有"过期"这个概念。
        // ★ 2026-11-12 晚（用户：「时间戳后追加的缓存 27 分钟前删除」）：这行只留
        //   「刷新于 HH:mm:ss」，后面不挂任何后缀 —— 缓不缓存从数据本身看得出来，
        //   多一枚小字只是噪声（文案口径回到 2026-11-05 的约定）。
        Row.pop();
        Column.pop();
    }
    /** ★ 2026-11-01（用户：「连续点击5次弹窗设置提示音音量」）：
     *  全屏半透明遮罩 + 居中音量卡——百分比大字 + 0~100% 步进 5 滑条
     *  （onChange 即改 SoundPlayer.setVolumeUser，下一条提示音立即生效），
     *  「试听」走正式播放通道放解锁音，「完成」关闭。 */
    volSheetBlock(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.width('100%');
            Column.height('100%');
            Column.justifyContent(FlexAlign.Center);
            Column.alignItems(HorizontalAlign.Center);
            Column.backgroundColor('#A0000000');
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 14 });
            Column.width('82%');
            Column.padding(20);
            Column.borderRadius(RAD.card);
            Column.backgroundColor(ON_DARK.sheet);
            Column.border({ width: 1, color: ON_DARK.strokeStrong });
            Column.shadow({ radius: 24, color: '#A0000000', offsetY: 12 });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('提示音音量');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.volPct + '%');
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.accent);
            Text.fontWeight(FontWeight.Bold);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Slider.create({ value: this.volPct, min: 0, max: 100, step: 5, style: SliderStyle.OutSet });
            Slider.width('100%');
            Slider.onChange((v: number, mode: SliderChangeMode): void => {
                this.volPct = Math.round(v);
                SoundPlayer.setVolumeUser(this.volPct / 100);
            });
        }, Slider);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ── ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，
            //      开关放在音量调节卡片中，音效开关不要影响振动开关」）──
            //   放在音量卡里的理由：两者都是「车动了我怎么知道」的反馈设置，同一处改最顺手；
            //   但开关**各自独立**（vibrate_on / sound_on 两个键，见 Preferences 注释）：
            //   关掉提示音（开会、哄睡）时振动照旧；反过来也成立。
            //   本卡恒深底（ON_DARK.sheet），所以文字用 ON_DARK 色，不用随主题翻转的 theme.p。
            Row.create();
            // ── ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，
            //      开关放在音量调节卡片中，音效开关不要影响振动开关」）──
            //   放在音量卡里的理由：两者都是「车动了我怎么知道」的反馈设置，同一处改最顺手；
            //   但开关**各自独立**（vibrate_on / sound_on 两个键，见 Preferences 注释）：
            //   关掉提示音（开会、哄睡）时振动照旧；反过来也成立。
            //   本卡恒深底（ON_DARK.sheet），所以文字用 ON_DARK 色，不用随主题翻转的 theme.p。
            Row.width('100%');
            // ── ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，
            //      开关放在音量调节卡片中，音效开关不要影响振动开关」）──
            //   放在音量卡里的理由：两者都是「车动了我怎么知道」的反馈设置，同一处改最顺手；
            //   但开关**各自独立**（vibrate_on / sound_on 两个键，见 Preferences 注释）：
            //   关掉提示音（开会、哄睡）时振动照旧；反过来也成立。
            //   本卡恒深底（ON_DARK.sheet），所以文字用 ON_DARK 色，不用随主题翻转的 theme.p。
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 3 });
            Column.alignItems(HorizontalAlign.Start);
            Column.layoutWeight(1);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('解锁 / 上锁振动');
            Text.fontSize(FS.body);
            Text.fontColor(ON_DARK.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('只对「走近自动解锁 / 离开自动上锁」生效；不随手动按钮，也不受上面的提示音开关影响');
            Text.fontSize(10);
            Text.fontColor(ON_DARK.dim);
            Text.lineHeight(14);
        }, Text);
        Text.pop();
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Toggle.create({ type: ToggleType.Switch, isOn: this.vibrateOn });
            Toggle.selectedColor(ON_DARK.accent);
            Toggle.onChange((v: boolean): void => {
                this.vibrateOn = v;
                Preferences.setVibrateEnabled(v);
                if (v) {
                    // 打开时当场试一记（解锁那种两短振），确认马达真的会动
                    Haptics.preview(true);
                }
            });
        }, Toggle);
        Toggle.pop();
        // ── ★ 2026-11-08（用户：「走近自动解锁、离开自动上锁增加振动提醒，
        //      开关放在音量调节卡片中，音效开关不要影响振动开关」）──
        //   放在音量卡里的理由：两者都是「车动了我怎么知道」的反馈设置，同一处改最顺手；
        //   但开关**各自独立**（vibrate_on / sound_on 两个键，见 Preferences 注释）：
        //   关掉提示音（开会、哄睡）时振动照旧；反过来也成立。
        //   本卡恒深底（ON_DARK.sheet），所以文字用 ON_DARK 色，不用随主题翻转的 theme.p。
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 10 });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('试听');
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.accent);
            Text.padding({ left: 14, right: 14, top: 8, bottom: 8 });
            Text.borderRadius(RAD.pill);
            Text.border({ width: 1, color: theme.p.accent });
            Text.onClick((): void => {
                SoundPlayer.forAction('unlock').catch((e: Error): void => {
                    promptAction.showToast({ message: '播放失败：' + e.message });
                });
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.create('试振');
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.fontSize(FS.body);
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.fontColor(theme.p.accent);
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.padding({ left: 14, right: 14, top: 8, bottom: 8 });
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.borderRadius(RAD.pill);
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.border({ width: 1, color: theme.p.accent });
            // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
            //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
            //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
            //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
            //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
            //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
            //   自动动作的振动就是有效的。不弹窗、不占页面。
            Text.onClick((): void => {
                Haptics.selfTest();
                promptAction.showToast({
                    message: '先振一记（解锁款）；6 秒后再振一记 —— 现在可退回桌面，验证后台也能振',
                    duration: 4000,
                });
            });
        }, Text);
        // ── ★ 2026-11-08（用户：「测试自动解锁自动锁车的振动」）──
        //   为什么要有它：自动解锁/上锁的振动发生在 **App 在后台、手机在兜里**时，
        //   前台"打开开关时那一次试振"证明不了后台还能不能振 —— 这正是
        //   `physicalFeedback` 时代"试振有感、自动无感"的坑。
        //   点一下：立刻两短振（解锁款）+ 6 秒后再来一记（上锁款）。
        //   中间这 6 秒正好够退回桌面，第二记若还能感到 ⇒ 后台无焦点也振得动，
        //   自动动作的振动就是有效的。不弹窗、不占页面。
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('完成');
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.onAccent);
            Text.fontWeight(FontWeight.Medium);
            Text.padding({ left: 14, right: 14, top: 8, bottom: 8 });
            Text.borderRadius(RAD.pill);
            Text.backgroundColor(theme.p.accent);
            Text.onClick((): void => {
                this.volSheet = false;
            });
        }, Text);
        Text.pop();
        Row.pop();
        Column.pop();
        Column.pop();
    }
    /**
     * 胎压小胶囊（贴在车图对应轮胎上方，样式与桌面卡片一致）。
     * 位置用 offset 控制，按 han_dark.png 里量出来的轮心摆放。
     */
    /**
     * 胎压小胶囊（贴在车图对应轮胎上方，样式与桌面卡片一致）。
     * ★ 2026-11-01：改用**百分比**定位 + markAnchor 居中 —— 车图换成侧视 3/4
     *   车模（car_top2.png，1316×761，卡片按 1.73 宽高比自适应）后，轮位只跟
     *   图片比例走，不再受屏幕宽度影响。
     */
    tirePill(label: string, kpa: number, fx: string, fy: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create({ alignContent: Alignment.Center });
            Stack.width(58);
            Stack.height(21);
            Stack.position({ x: fx, y: fy });
            Stack.markAnchor({ x: '50%', y: '50%' });
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width(58);
            Row.height(21);
            Row.borderRadius(10.5);
            Row.backgroundColor(ON_DARK.tint);
            Row.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Row);
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 2 });
            Row.alignItems(VerticalAlign.Top);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.tireText(kpa));
            Text.fontSize(11.5);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(ON_DARK.text);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('kPa');
            Text.fontSize(5.5);
            Text.fontColor(ON_DARK.dim);
            Text.margin({ top: 4 });
        }, Text);
        Text.pop();
        Row.pop();
        Stack.pop();
    }
    // ── ★ fix90：车模卡主题感知色 ──
    // 深色沿用 ON_DARK 恒定深色层（观感零变化）；浅色对齐其他玻璃卡：
    // 白玻璃底（cardGlassDeep）+ 灰蓝细描边 + 深色文字，解决浅色模式下
    // 白字压浅底看不清的问题。
    private heroText(): string {
        return theme.isDark ? ON_DARK.text : theme.p.text;
    }
    private heroSub(): string {
        return theme.isDark ? ON_DARK.sub : theme.p.textSub;
    }
    private heroDim(): string {
        return theme.isDark ? ON_DARK.dim : theme.p.textDim;
    }
    private heroPillBg(): string {
        return theme.isDark ? ON_DARK.pill : theme.p.cardGlassDeep;
    }
    private heroPillStroke(): string {
        return theme.isDark ? ON_DARK.hairline : theme.p.hairlineStrong;
    }
    /** 车照主卡。★ 2026-11-01（用户：「车辆卡片换为透明背景，不再支持换背景图，
     *  将轮廓图放在车辆卡片正中间」）：卡片去渐变底/去阴影只留细描边，
     *  长按换图 / 双击还原手势删除，车图固定为 car_outline.png（1210×526
     *  透明底白描边俯视轮廓），Contain 铺满宽度、在卡片内水平垂直居中。
     *  ★ fix90（用户：「浅色模式下车辆信息卡片看不清楚，参考其他卡片，
     *  在浅色模式下变为黑色字体，浅色底色」）：浅色模式卡片给白玻璃底
     *  （cardGlass）+ 灰蓝描边，与页面其他卡片同一套；深色模式保持透明底 +
     *  细白描边不变。车模按主题切图：深色用白描边 car_frosted.png，
     *  浅色用深描边 car_frosted_light.png（由白描边版按亮度压暗生成）。 */
    photoHero(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create({ alignContent: Alignment.BottomStart });
            Stack.width('100%');
            Stack.aspectRatio(1316 / 761);
            Stack.borderRadius(RAD.m);
            Stack.clip(true);
            Stack.backgroundColor(theme.isDark ? Color.Transparent : theme.p.cardGlass);
            Stack.border({ width: 1, color: theme.isDark ? ON_DARK.stroke : theme.p.cardGlassStroke });
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
            //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
            //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
            //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
            //     车模 Contain 居中放入框内，不再与底部数据条层叠；
            //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
            //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
            //     沿 Y 轴均匀分布（上、中、下三段等距）。
            Column.create();
            // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
            //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
            //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
            //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
            //     车模 Contain 居中放入框内，不再与底部数据条层叠；
            //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
            //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
            //     沿 Y 轴均匀分布（上、中、下三段等距）。
            Column.width('100%');
            // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
            //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
            //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
            //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
            //     车模 Contain 居中放入框内，不再与底部数据条层叠；
            //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
            //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
            //     沿 Y 轴均匀分布（上、中、下三段等距）。
            Column.height('100%');
            // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
            //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
            //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
            //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
            //     车模 Contain 居中放入框内，不再与底部数据条层叠；
            //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
            //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
            //     沿 Y 轴均匀分布（上、中、下三段等距）。
            Column.padding({ left: 12, right: 12, top: 8, bottom: 64 });
            // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
            //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
            //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
            //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
            //     车模 Contain 居中放入框内，不再与底部数据条层叠；
            //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
            //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
            //     沿 Y 轴均匀分布（上、中、下三段等距）。
            Column.hitTestBehavior(HitTestMode.None);
        }, Column);
        // ★ fix88（用户：「将云离线、未充电、已上锁、已熄火、车窗关合并显示在一个
        //   胶囊内，均匀分布」）：原 5 枚独立胶囊（fix86 的云/充电/锁/上下电/车窗）
        //   合并为 1 枚长条胶囊，内部 5 段等宽均匀分布，段间 1vp 细竖线分隔。
        this.statusPillRow.bind(this)();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // —— 隐藏框（透明，无底色无边框）：装车模 + 胎压两行 ——
            Stack.create({ alignContent: Alignment.Center });
            // —— 隐藏框（透明，无底色无边框）：装车模 + 胎压两行 ——
            Stack.width('100%');
            // —— 隐藏框（透明，无底色无边框）：装车模 + 胎压两行 ——
            Stack.layoutWeight(1);
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-01（用户连续两次「车模放大10%」）：55.4%×1.1≈60.9%，
            //   Contain 居中不变。
            // ★ fix98（用户：「将车模替换为这个」→ car_topview_wheels-模型22-dark.svg）：
            //   换用户 CAD 生成的新车模（横向、车头朝左、带四轮实心块）。
            //   深色用 dark 版（car_wheels_dark.png，半透明白车身+浅车窗，
            //   深底上 subtle）；浅色用同几何的配色反转版（car_wheels_light.png，
            //   浅描边+深灰车窗）—— 两图由同一 SVG 渲染，alpha 通道共享，
            //   已裁到 1464×662 紧致 bbox。旧 car_frosted*.png 留档不再引用。
            Image.create({ "id": -1, "type": 30000, params: [theme.isDark ? 'car/car_wheels_dark.png' : 'car/car_wheels_light.png'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            // ★ 2026-11-01（用户连续两次「车模放大10%」）：55.4%×1.1≈60.9%，
            //   Contain 居中不变。
            // ★ fix98（用户：「将车模替换为这个」→ car_topview_wheels-模型22-dark.svg）：
            //   换用户 CAD 生成的新车模（横向、车头朝左、带四轮实心块）。
            //   深色用 dark 版（car_wheels_dark.png，半透明白车身+浅车窗，
            //   深底上 subtle）；浅色用同几何的配色反转版（car_wheels_light.png，
            //   浅描边+深灰车窗）—— 两图由同一 SVG 渲染，alpha 通道共享，
            //   已裁到 1464×662 紧致 bbox。旧 car_frosted*.png 留档不再引用。
            Image.width('60.9%');
            // ★ 2026-11-01（用户连续两次「车模放大10%」）：55.4%×1.1≈60.9%，
            //   Contain 居中不变。
            // ★ fix98（用户：「将车模替换为这个」→ car_topview_wheels-模型22-dark.svg）：
            //   换用户 CAD 生成的新车模（横向、车头朝左、带四轮实心块）。
            //   深色用 dark 版（car_wheels_dark.png，半透明白车身+浅车窗，
            //   深底上 subtle）；浅色用同几何的配色反转版（car_wheels_light.png，
            //   浅描边+深灰车窗）—— 两图由同一 SVG 渲染，alpha 通道共享，
            //   已裁到 1464×662 紧致 bbox。旧 car_frosted*.png 留档不再引用。
            Image.height('60.9%');
            // ★ 2026-11-01（用户连续两次「车模放大10%」）：55.4%×1.1≈60.9%，
            //   Contain 居中不变。
            // ★ fix98（用户：「将车模替换为这个」→ car_topview_wheels-模型22-dark.svg）：
            //   换用户 CAD 生成的新车模（横向、车头朝左、带四轮实心块）。
            //   深色用 dark 版（car_wheels_dark.png，半透明白车身+浅车窗，
            //   深底上 subtle）；浅色用同几何的配色反转版（car_wheels_light.png，
            //   浅描边+深灰车窗）—— 两图由同一 SVG 渲染，alpha 通道共享，
            //   已裁到 1464×662 紧致 bbox。旧 car_frosted*.png 留档不再引用。
            Image.objectFit(ImageFit.Contain);
            // ★ 2026-11-01（用户连续两次「车模放大10%」）：55.4%×1.1≈60.9%，
            //   Contain 居中不变。
            // ★ fix98（用户：「将车模替换为这个」→ car_topview_wheels-模型22-dark.svg）：
            //   换用户 CAD 生成的新车模（横向、车头朝左、带四轮实心块）。
            //   深色用 dark 版（car_wheels_dark.png，半透明白车身+浅车窗，
            //   深底上 subtle）；浅色用同几何的配色反转版（car_wheels_light.png，
            //   浅描边+深灰车窗）—— 两图由同一 SVG 渲染，alpha 通道共享，
            //   已裁到 1464×662 紧致 bbox。旧 car_frosted*.png 留档不再引用。
            Image.draggable(false);
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
            //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
            //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
            //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
            //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
            //   （上、中、下三段间距相等，不贴上下边）。
            // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
            //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
            //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
            //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
            //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
            //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
            //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
            //   上端状态胶囊两端精确对齐。
            Column.create();
            // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
            //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
            //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
            //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
            //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
            //   （上、中、下三段间距相等，不贴上下边）。
            // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
            //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
            //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
            //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
            //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
            //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
            //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
            //   上端状态胶囊两端精确对齐。
            Column.width('100%');
            // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
            //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
            //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
            //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
            //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
            //   （上、中、下三段间距相等，不贴上下边）。
            // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
            //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
            //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
            //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
            //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
            //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
            //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
            //   上端状态胶囊两端精确对齐。
            Column.height('100%');
            // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
            //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
            //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
            //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
            //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
            //   （上、中、下三段间距相等，不贴上下边）。
            // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
            //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
            //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
            //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
            //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
            //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
            //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
            //   上端状态胶囊两端精确对齐。
            Column.justifyContent(FlexAlign.SpaceEvenly);
            // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
            //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
            //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
            //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
            //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
            //   （上、中、下三段间距相等，不贴上下边）。
            // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
            //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
            //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
            //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
            //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
            //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
            //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
            //   上端状态胶囊两端精确对齐。
            Column.hitTestBehavior(HitTestMode.None);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.justifyContent(FlexAlign.SpaceBetween);
        }, Row);
        this.tirePillEx.bind(this)('右前', 1);
        this.tirePillEx.bind(this)('右后', 3);
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.justifyContent(FlexAlign.SpaceBetween);
        }, Row);
        this.tirePillEx.bind(this)('左前', 0);
        this.tirePillEx.bind(this)('左后', 2);
        Row.pop();
        // ★ 2026-11-01（用户：「胎压数值胶囊分别两边对齐车辆状态胶囊，
        //   Y轴均匀分布」）：胎压从轮位绝对定位改回随流两行——
        //   行宽 100%（外层 Column 已有 left/right 12 内边距，与顶部
        //   状态胶囊行两端精确对齐）+ SpaceBetween 两端分布；
        //   justifyContent SpaceEvenly 使两行沿 Y 轴均匀分布
        //   （上、中、下三段间距相等，不贴上下边）。
        // ★ fix96（用户：「现在车模为横向布置，车头向左，车轮显示位置需要
        //   根据车模调整」）：车模横向、车头朝左（f95 放大图实证：前挡弧线
        //   与后视镜在左半部）。俯视且车头朝左时，中国左舵车的左侧朝画面
        //   下方 —— 正确轮位：左上=右前、右上=右后、左下=左前、右下=左后。
        //   原「上排 左前/右前、下排 左后/右后」是纵向车（车头朝上）的布局。
        //   同时胎压列宽与原「顶部长胶囊」同宽（100%，两者同一 Column 内
        //   同 left/right 内边距），两行 SpaceBetween 使胎压胶囊两端与
        //   上端状态胶囊两端精确对齐。
        Column.pop();
        // —— 隐藏框（透明，无底色无边框）：装车模 + 胎压两行 ——
        Stack.pop();
        // ★ 2026-11-01（用户：「在车况卡片中车况胶囊与续航状态栏中间加一个隐藏的框，
        //   将车辆图片放进去，胎压数值分别两边对齐车辆状态胶囊，Y轴均匀分布」）：
        //   卡片纵向改为三段——顶部胶囊行 / 中间隐藏框 / 底部数据条：
        //   · 隐藏框透明无边框（layoutWeight(1) 占满胶囊行与数据条之间），
        //     车模 Contain 居中放入框内，不再与底部数据条层叠；
        //   · 胎压两行移入隐藏框：行宽 100% + SpaceBetween，左右两端与
        //     顶部胶囊行两端精确对齐；justifyContent SpaceEvenly 使两行
        //     沿 Y 轴均匀分布（上、中、下三段等距）。
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.create();
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.width('100%');
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.height(64);
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.alignItems(VerticalAlign.Center);
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.backgroundColor(theme.isDark ? ON_DARK.glass : theme.p.cardGlassDeep);
            // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
            //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
            //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
            //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
            // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
            //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
            //   _hmBatteryItem / _hmEvRangeItem）。
            Row.border({ width: { top: 1 }, color: theme.isDark ? ON_DARK.hairline : theme.p.hairline });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!isFuelCar(store.status)) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.metricBlock.bind(this)(0, '电量', false);
                    this.metricBlock.bind(this)(1, '纯电续航', false);
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.metricBlock.bind(this)(2, '油量', false);
        this.metricBlock.bind(this)(3, '燃油续航', false);
        // ★ 2026-11-01（用户：「将电量，纯电续航，油量，燃油续航放在车辆卡片内，
        //   设置为半透明显示」）：四项数据做成卡片底部半透明玻璃横条
        //   （背景 25% 透明深色 + 顶部 1vp 分隔线，透出车模下半部），
        //   数据仍走 metricBlock 现取 store，@Trace 响应式刷新。
        // ★ 3.06.94（对齐安卓 3.26.260）：燃油车没有电量/纯电续航语义（云端这两项是
        //   占位值）—— 底部数据条隐藏前两格，只剩油量 / 燃油续航（安卓同样隐藏
        //   _hmBatteryItem / _hmEvRangeItem）。
        Row.pop();
        Stack.pop();
    }
    /** 数据玻璃卡：4 格 + 细分隔线。（暂留备用，未调用） */
    metricsGlass(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(84);
            Row.alignItems(VerticalAlign.Center);
            Row.borderRadius(RAD.m);
            Row.backgroundColor(theme.p.cardGlassDeep);
            Row.border({ width: 1, color: ON_DARK.strokeStrong });
            Row.shadow({ radius: 22, color: '#59000000', offsetY: 10 });
        }, Row);
        // ★ fix86：电量改与油量同色（白），accent 参数保留仅作备用
        this.metricBlock.bind(this)(0, '电量', false);
        this.metricBlock.bind(this)(1, '纯电 km', false);
        this.metricBlock.bind(this)(2, '油量', false);
        this.metricBlock.bind(this)(3, '燃油 km', false);
        Row.pop();
    }
    /**
     * ★ 2026-11-03（用户：「将电量数值在充电状态下显示为绿色，同时有呼吸灯效果」）：
     *   当前是否**真的在充电**。
     *
     * 严格用 `charging === YES`（后端口径 = chargeState==1）。刻意不用
     *   `chargeRaw > 0` / `chargePhase.indexOf('charging')` —— 插枪未充（chargeState=15）
     *   不是充电，不该亮绿呼吸（CloudController 那边就是为修这个才把口径收紧的）。
     */
    private chargingNow(): boolean {
        return store.status.charging === YES;
    }
    /** 单项数据（★ 值必须在这里现取 store：@Builder 按值传参不会随数据刷新）。 */
    metricBlock(idx: number, label: string, accent: boolean, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 7 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Center);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 2 });
            Row.alignItems(VerticalAlign.Bottom);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 2026-11-03（用户：「电量数值充电时绿色 + 呼吸灯」）：
            //   只有「电量」这一格（idx 0）在充电时换成呼吸组件，其余格与原来完全一致。
            //   条件读 store.status → @Trace 依赖，充电启停时这里会重建，
            //   组件挂载/卸载即呼吸动画的启停边界（见 ChargeBreathText 注释）。
            if (idx === 0 && this.chargingNow()) {
                this.ifElseBranchUpdateFunction(0, () => {
                    {
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            if (isInitialRender) {
                                let componentCall = new ChargeBreathText(this, {
                                    text: store.metrics()[idx].val,
                                    color: theme.p.ok,
                                    glow: theme.isDark ? '#8C3ED598' : '#660E9F6E',
                                    fontSize: 21,
                                }, undefined, elmtId, () => { }, { page: "entry/src/main/ets/feature/home/HomeView.ets", line: 931, col: 11 });
                                ViewV2.create(componentCall);
                                let paramsLambda = () => {
                                    return {
                                        text: store.metrics()[idx].val,
                                        color: theme.p.ok,
                                        glow: theme.isDark ? '#8C3ED598' : '#660E9F6E',
                                        fontSize: 21
                                    };
                                };
                                componentCall.paramsGenerator_ = paramsLambda;
                            }
                            else {
                                this.updateStateVarsOfChildByElmtId(elmtId, {
                                    text: store.metrics()[idx].val,
                                    color: theme.p.ok,
                                    glow: theme.isDark ? '#8C3ED598' : '#660E9F6E',
                                    fontSize: 21
                                });
                            }
                        }, { name: "ChargeBreathText" });
                    }
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(store.metrics()[idx].val);
                        Text.fontSize(21);
                        Text.fontWeight(FontWeight.Bold);
                        Text.fontColor(accent ? (theme.isDark ? ON_DARK.accent : theme.p.accent) : this.heroText());
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (store.metrics()[idx].unit.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(store.metrics()[idx].unit);
                        Text.fontSize(9);
                        Text.fontColor(this.heroDim());
                        Text.margin({ bottom: 8 });
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(9);
            Text.fontColor(this.heroSub());
        }, Text);
        Text.pop();
        Column.pop();
    }
    /** 状态胶囊（卡片外旧排布，暂留备用）：云在线 / 锁态 / 上下电 / 车窗。 */
    pillRow(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 7 });
            Row.width('100%');
        }, Row);
        this.pill.bind(this)(0);
        this.pill.bind(this)(1);
        this.pill.bind(this)(2);
        this.pill.bind(this)(3);
        Row.pop();
    }
    pill(kind: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 4 });
            Row.padding({ left: 9, right: 9, top: 7, bottom: 7 });
            Row.borderRadius(14);
            Row.backgroundColor(ON_DARK.pill);
            Row.border({ width: 1, color: ON_DARK.hairline });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('●');
            Text.fontSize(8);
            Text.fontColor(this.pillDot(kind));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.pillText(kind));
            Text.fontSize(10);
            Text.fontColor(this.pillOn(kind) ? ON_DARK.text : ON_DARK.sub);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /**
     * 充电状态胶囊（★ fix86，用户：「充电状态放在顶端的云端胶囊旁边，
     * 充电中（绿）/未充电（灰）」）。
     * ⚠ fix88 起已被 statusPillRow() 合并进统一长胶囊，本 Builder 暂留备用（无调用方）。
     * ⚠ 2026-11-08 晚：长胶囊第 2 段已让给「尾箱开/关」（用户要求），
     *   充电中与否现在只在电量那一格用绿字 + 呼吸提示，这里不会再有调用方。
     */
    chargePill(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 4 });
            Row.padding({ left: 9, right: 9, top: 7, bottom: 7 });
            Row.borderRadius(14);
            Row.backgroundColor(ON_DARK.pill);
            Row.border({ width: 1, color: ON_DARK.hairline });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('●');
            Text.fontSize(8);
            Text.fontColor(store.status.charging === 1 ? theme.p.ok : theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.status.charging === 1 ? '充电中' : '未充电');
            Text.fontSize(10);
            Text.fontColor(store.status.charging === 1 ? ON_DARK.text : ON_DARK.sub);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /**
     * 车辆状态长胶囊（★ fix88，用户：「将云离线、未充电、已上锁、已熄火、
     * 车窗关合并显示在一个胶囊内，均匀分布」）。
     *
     * 形态：单枚胶囊（同 pill() 的深色半透明底 + 1vp 描边 + 14 圆角），
     * 内部 5 段——云 / 尾箱 / 锁 / 上下电 / 车窗，顺序沿用 fix86 的视觉顺序
     * （★ 2026-11-08 晚：第 2 段原为「充电中/未充电」，用户要求换成尾箱开/关）。
     * 均匀分布：每段 layoutWeight(1) 等宽均分（不随文案长短（云在线↔已解锁↔车窗—）
     * 左右漂移），段内「● + 文案」水平居中；段间 1vp × 12vp 细竖线分隔。
     * 文案/颜色全部在 statusText/statusDot/statusOn 里现取 store，
     * 保证 @Trace 数据刷新时同一帧更新。
     */
    statusPillRow(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
            Row.height(28);
            Row.borderRadius(14);
            Row.backgroundColor(this.heroPillBg());
            Row.border({ width: 1, color: this.heroPillStroke() });
            Row.hitTestBehavior(HitTestMode.None);
        }, Row);
        this.statusCell.bind(this)(0);
        this.statusDivider.bind(this)();
        this.statusCell.bind(this)(1);
        this.statusDivider.bind(this)();
        this.statusCell.bind(this)(2);
        this.statusDivider.bind(this)();
        this.statusCell.bind(this)(3);
        this.statusDivider.bind(this)();
        this.statusCell.bind(this)(4);
        Row.pop();
    }
    /** 长胶囊内的单段状态（等宽 + 居中）。 */
    statusCell(kind: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 3 });
            Row.layoutWeight(1);
            Row.height('100%');
            Row.justifyContent(FlexAlign.Center);
            Row.alignItems(VerticalAlign.Center);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('●');
            Text.fontSize(7);
            Text.fontColor(this.statusDot(kind));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.statusText(kind));
            Text.fontSize(9.5);
            Text.fontColor(this.statusOn(kind) ? this.heroText() : this.heroSub());
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
        }, Text);
        Text.pop();
        Row.pop();
    }
    /** 段间细分隔线（深色 15% 白 / 浅色灰蓝发丝线，1vp 宽 12vp 高）。 */
    statusDivider(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.vertical(true);
            Divider.height(12);
            Divider.strokeWidth(1);
            Divider.color(this.heroPillStroke());
        }, Divider);
    }
    /**
     * 长胶囊第 kind 段的文案（0 云 / 1 尾箱 / 2 锁 / 3 上下电 / 4 车窗）。
     * ⚠ 必须现取 store，@Builder 按值传参不会随数据刷新。
     * ★ 2026-11-07：门锁一段改读 `this.lockFlag`（0x3D 帧优先，见字段注释）。
     * ★ 2026-11-08 晚（用户：「把车况卡片中的未充电胶囊换为尾箱开/关」）：
     *   第 1 段由「充电中/未充电」改为后备箱开闭 —— 充电中与否在电量那一格
     *   已有绿字呼吸提示，胶囊位置让给尾箱更有用。
     */
    private statusText(kind: number): string {
        if (kind === 0) {
            return store.status.online === 1 ? '云在线' : '云离线';
        }
        if (kind === 1) {
            return this.trunkWord();
        }
        if (kind === 2) {
            return this.lockWord();
        }
        if (kind === 3) {
            return this.powerWord();
        }
        return this.winWord();
    }
    /**
     * 尾箱文案：尾箱关 / 尾箱开 / 尾箱—。
     *
     * ★ 2026-11-08 晚：配色口径**照抄车窗** —— 关（正常）绿、开（待关注）黄、
     *   没数据灰。取数优先蓝牙：0x3D 帧 b8.2 → 蓝牙开/关尾箱回执 → 云端，
     *   判定全部收口在 `CarStateBle.trunkClosed()`，本页不做任何判定。
     */
    private trunkWord(): string {
        // ★ 3.06.35（方案 B）：在途期间只写「…中」，不宣布"已关/已开"
        if (this.trunkPending === 1) {
            return '关闭中…';
        }
        if (this.trunkPending === 0) {
            return '开启中…';
        }
        if (this.trunkFlag === 1) {
            return '尾箱关';
        }
        return this.trunkFlag === 0 ? '尾箱开' : '尾箱—';
    }
    /**
     * 电源文案：已启动 / 空调运行 / 已熄火 / —。
     * ★ 2026-11-08：改读 `this.engineFlag`（蓝牙熄火回执优先，云端兜底，见 CarStateBle）。
     * ★ 2026-11-09 夜（用户：「打开空调后车况卡片仍显示熄火」）：新增「空调运行」。
     *   实测（app_ac.log 23:46~23:47，F53 回执「车身反馈：空调已开」期间）：
     *   云端帧始终 powerGear=1 / engineOn=0 —— **比亚迪远程空调不给整车上电**，
     *   「已熄火」是云端真值、官方 App 同口径；但电源格只写已熄火会让人以为
     *   指令没生效。现在熄火 + acOn=1 时显「空调运行」（青色点亮，见 statusDot），
     *   空调关掉（acOn=0）后自然退回「已熄火」。已启动仍优先。
     */
    /**
     * 电源文案：已启动 / 已熄火 / —。
     * ★ 2026-11-08：改读 `this.engineFlag`（蓝牙熄火回执优先，云端兜底，见 CarStateBle）。
     * ★ 2026-11-10（用户定版）：不引入「空调运行」——远程空调不给整车上电，
     *   熄火 + 空调开时仍按云端真值显示「已熄火」（官方 App 同口径）。
     */
    private powerWord(): string {
        if (this.engineFlag === 1) {
            return '已启动';
        }
        return this.engineFlag === 0 ? '已熄火' : '—';
    }
    /**
     * 车窗文案：车窗关 / 左前开 / 车窗开 / 车窗—（帧或回执或云端，见 CarStateBle）。
     *
     * ★ 2026-11-08 14:24（四窗槽位实车标定后）：帧可用且**恰好一扇**开着时，
     *   直接报是哪一扇；多扇开或结论来自回执/云端（它们只说得出"有开"）就退回
     *   "车窗开"——不编扇位。
     * ★ 2026-11-09 夜（用户：「车况卡片中的车窗显示修改为，例如：左前开」）：
     *   标签由 `左前 97%` 改成 `左前开`（胶囊窄，开度百分比留在诊断面板）。
     */
    private winWord(): string {
        if (this.winFlag === 1) {
            return '车窗关';
        }
        if (this.winFlag === 0) {
            return this.winLabel.length > 0 ? this.winLabel : '车窗开';
        }
        return '车窗—';
    }
    /** 门锁文案：已上锁 / 已解锁 / —（两个来源都没有数据）。 */
    private lockWord(): string {
        if (this.lockFlag === 1) {
            return '已上锁';
        }
        return this.lockFlag === 0 ? '已解锁' : '—';
    }
    /** 门锁状态点：已锁绿 / 未锁黄 / 无数据灰。 */
    private lockDot(): string {
        if (this.lockFlag === 1) {
            return theme.p.ok;
        }
        return this.lockFlag === 0 ? theme.p.warn : theme.p.textDim;
    }
    /**
     * 长胶囊状态点配色：正常绿 / 待关注黄（已解锁、车窗开、尾箱开）/
     * 无数据或关闭态灰。
     * ★ 2026-11-08 晚：第 1 段由充电改为尾箱，配色与车窗同一套
     *   （关绿 / 开黄 / 没数据灰）。
     */
    private statusDot(kind: number): string {
        if (kind === 0) {
            return store.status.online === 1 ? theme.p.ok : theme.p.textDim;
        }
        if (kind === 1) {
            // ★ 3.06.35：箱盖正在动（关闭中/开启中）用黄点，别用"正常绿"
            if (this.trunkPending >= 0) {
                return theme.p.warn;
            }
            return this.trunkFlag === 1 ? theme.p.ok
                : (this.trunkFlag === 0 ? theme.p.warn : theme.p.textDim);
        }
        if (kind === 2) {
            return this.lockDot();
        }
        if (kind === 3) {
            return this.engineFlag === 1 ? theme.p.ok : theme.p.textDim;
        }
        return this.winFlag === 1 ? theme.p.ok
            : (this.winFlag === 0 ? theme.p.warn : theme.p.textDim);
    }
    /** 长胶囊文字亮度：处于「正常/生效」态用主文字色，否则降为次级灰。 */
    private statusOn(kind: number): boolean {
        if (kind === 0) {
            return store.status.online === 1;
        }
        if (kind === 1) {
            // 尾箱关着才算「正常」（开着是真问题：淋雨/失窃风险）；在途期间不算正常
            return this.trunkPending < 0 && this.trunkFlag === 1;
        }
        if (kind === 2) {
            return this.lockFlag === 1;
        }
        if (kind === 3) {
            return this.engineFlag === 1;
        }
        return this.winFlag === 1;
    }
    /** 四轮胎压胶囊：★ 2026-11-01（用户：「参考车辆状态胶囊分别生成四轮的胎压值」）
     *  样式与 pill() 同款（深色半透明底 + ● 状态点 + 文字），内容为 轮位 + kPa 值。
     *  ● 颜色：220~300kPa 绿 / 越界或未上报 黄·灰。
     *  ★ 2026-11-01（用户：「胎压按照2×2平行排列，与状态胶囊两端对齐」→
     *  「根据车轮位置调整胎压胶囊的位置」→ 又改回「胎压数值胶囊分别两边
     *  对齐车辆状态胶囊，Y轴均匀分布」）：最终形态为随流布局——隐藏框内
     *  两行 SpaceBetween（两端与状态胶囊行对齐）+ SpaceEvenly 垂直均匀；
     *  hitTestBehavior=None 不挡卡片手势。
     *
     *  ★ fix101（用户：「胎压显示 -- 但日志里数值是好的」）：第三个踩中
     *  「@Builder 按值传参在 V2 里不参与刷新」的坑（fix94 蓝牙三列、fix97 里程能耗
     *  同款）。首帧时车况还没到（闸门后补写），builder 拿到的 kpa 永远是首帧的 -1，
     *  之后 store 更新也不会重跑 → 胎压胶囊恒 --。改为传**轮位号**、内部现取 store。 */
    tirePillEx(label: string, corner: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 3 });
            Row.padding({ left: 9, right: 9, top: 4, bottom: 4 });
            Row.borderRadius(14);
            Row.backgroundColor(this.heroPillBg());
            Row.border({ width: 1, color: this.heroPillStroke() });
            Row.hitTestBehavior(HitTestMode.None);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('●');
            Text.fontSize(8);
            Text.fontColor(this.tireDot(store.tireKpa(corner)));
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(10);
            Text.fontColor(this.heroSub());
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.tireText(store.tireKpa(corner)));
            Text.fontSize(10.5);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(this.heroText());
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('kPa');
            Text.fontSize(7);
            Text.fontColor(this.heroSub());
            Text.margin({ top: 2 });
        }, Text);
        Text.pop();
        Row.pop();
    }
    /** 胎压状态点：未上报灰、越界（<220 或 >300kPa）黄、正常绿。 */
    private tireDot(kpa: number): string {
        if (kpa < 0) {
            // ★ fix90：未上报灰随主题（浅色下 ON_DARK.sub 白灰不可见）
            return theme.isDark ? ON_DARK.sub : theme.p.textDim;
        }
        if (kpa < 220 || kpa > 300) {
            return theme.p.warn;
        }
        return theme.p.ok;
    }
    /** ★ 状态胶囊的文案必须在方法里现取 store（@Builder 传参不会随数据刷新）。
     *  ★ 2026-11-01（用户指定文案与配色，空调/尾箱胶囊已删除）：
     *    云在线(绿)/云离线(灰) · 已上锁(绿)/已解锁(黄) · 已启动(绿)/已熄火(灰)
     *    车窗开(黄)/车窗关(绿)，4×1 一行四枚；未上报（—）仍灰显。 */
    private pillText(kind: number): string {
        if (kind === 0) {
            return store.status.online === 1 ? '云在线' : '云离线';
        }
        if (kind === 1) {
            return this.lockWord();
        }
        if (kind === 2) {
            return this.powerWord();
        }
        return this.winWord();
    }
    private pillDot(kind: number): string {
        if (kind === 0) {
            return store.status.online === 1 ? theme.p.ok : theme.p.textDim;
        }
        if (kind === 1) {
            return this.lockDot();
        }
        if (kind === 2) {
            // 已启动绿 / 已熄火灰（用户指定配色）
            return this.engineFlag === 1 ? theme.p.ok : theme.p.textDim;
        }
        // 车窗：已关绿、有开黄、未上报灰（与锁车胶囊同一套规则）
        return this.winFlag === 1 ? theme.p.ok
            : (this.winFlag === 0 ? theme.p.warn : theme.p.textDim);
    }
    private pillOn(kind: number): boolean {
        if (kind === 0) {
            return store.status.online === 1;
        }
        if (kind === 1) {
            return this.lockFlag === 1;
        }
        if (kind === 2) {
            return this.engineFlag === 1;
        }
        return this.winFlag === 1;
    }
    /**
     * 旧车图 Builder（已随换图功能一并删除，无调用方）。
     * ⚠ 不要按主题换内置图：rawfile 里的 `car-default-light.jpg` 是一张 **SUV** 图，
     *   而本车是 汉 DM-i，浅色下换它会变成"显示错车"。
     */
    dot(text: string, on: boolean, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 4 });
            Row.layoutWeight(1);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('●');
            Text.fontSize(9);
            Text.fontColor(on ? theme.p.ok : theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(text);
            Text.fontSize(FS.cap);
            Text.fontColor(on ? theme.p.text : theme.p.textSub);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
    }
    /** 控车九宫格。 */
    gridBody(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.create();
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.columnsTemplate('1fr 1fr 1fr 1fr 1fr');
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.rowsGap(SP.s);
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.columnsGap(SP.s);
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.width('100%');
            // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
            //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
            //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
            Grid.height(140);
        }, Grid);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            ForEach.create();
            const forEachItemGenFunction = _item => {
                const b = _item;
                {
                    const itemCreation2 = (elmtId, isInitialRender) => {
                        GridItem.create(() => { }, false);
                    };
                    const observedDeepRender = () => {
                        this.observeComponentCreation2(itemCreation2, GridItem);
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            // 用 Stack 叠一层：按钮本体 + 右上角蓝牙角标
                            Stack.create({ alignContent: Alignment.TopEnd });
                            // 用 Stack 叠一层：按钮本体 + 右上角蓝牙角标
                            Stack.width('100%');
                            // 用 Stack 叠一层：按钮本体 + 右上角蓝牙角标
                            Stack.height(66);
                        }, Stack);
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            Column.create({ space: 6 });
                            Column.width('100%');
                            Column.height('100%');
                            Column.justifyContent(FlexAlign.Center);
                            Column.backgroundColor(theme.p.cardGlass);
                            Column.borderRadius(RAD.m);
                            Column.border({ width: 1, color: store.busyAction === b.action ? theme.p.accent : theme.p.cardGlassStroke });
                            Column.shadow({ radius: 14, color: '#4D000000', offsetY: 6 });
                            Column.clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.94 });
                            Column.onClick((): void => {
                                this.confirmFire(b.action);
                            });
                        }, Column);
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            If.create();
                            if (store.busyAction === b.action) {
                                this.ifElseBranchUpdateFunction(0, () => {
                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                        LoadingProgress.create();
                                        LoadingProgress.width(22);
                                        LoadingProgress.height(22);
                                        LoadingProgress.color(theme.p.accent);
                                    }, LoadingProgress);
                                });
                            }
                            else {
                                this.ifElseBranchUpdateFunction(1, () => {
                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                        // 第 1 组：细线性。⚠ 不能用 fillColor —— 它会把"只描边"的 SVG 填成实心块；
                                        // 颜色已写进 SVG 的 stroke，这里只用 opacity 表达"执行中变暗"。
                                        Image.create(b.icon);
                                        // 第 1 组：细线性。⚠ 不能用 fillColor —— 它会把"只描边"的 SVG 填成实心块；
                                        // 颜色已写进 SVG 的 stroke，这里只用 opacity 表达"执行中变暗"。
                                        Image.width(b.iconSize ?? 24);
                                        // 第 1 组：细线性。⚠ 不能用 fillColor —— 它会把"只描边"的 SVG 填成实心块；
                                        // 颜色已写进 SVG 的 stroke，这里只用 opacity 表达"执行中变暗"。
                                        Image.height(b.iconSize ?? 24);
                                        // 第 1 组：细线性。⚠ 不能用 fillColor —— 它会把"只描边"的 SVG 填成实心块；
                                        // 颜色已写进 SVG 的 stroke，这里只用 opacity 表达"执行中变暗"。
                                        Image.opacity(store.busyAction.length > 0 ? 0.35 : 1);
                                        // 第 1 组：细线性。⚠ 不能用 fillColor —— 它会把"只描边"的 SVG 填成实心块；
                                        // 颜色已写进 SVG 的 stroke，这里只用 opacity 表达"执行中变暗"。
                                        Image.draggable(false);
                                    }, Image);
                                });
                            }
                        }, If);
                        If.pop();
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            Text.create(b.label);
                            Text.fontSize(10);
                            Text.fontColor(store.busyAction.length > 0 ? theme.p.textDim : theme.p.textSub);
                        }, Text);
                        Text.pop();
                        Column.pop();
                        this.observeComponentCreation2((elmtId, isInitialRender) => {
                            If.create();
                            if (store.channelHint.indexOf('蓝牙') >= 0 && store.busyAction !== b.action) {
                                this.ifElseBranchUpdateFunction(0, () => {
                                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                                        Image.create({ "id": 0, "type": 30000, params: ['icons/ic_tab_ble.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
                                        Image.width(11);
                                        Image.height(11);
                                        Image.fillColor(theme.p.accent);
                                        Image.opacity(0.75);
                                        Image.draggable(false);
                                        Image.margin({ top: 7, right: 7 });
                                    }, Image);
                                });
                            }
                            else {
                                this.ifElseBranchUpdateFunction(1, () => {
                                });
                            }
                        }, If);
                        If.pop();
                        // 用 Stack 叠一层：按钮本体 + 右上角蓝牙角标
                        Stack.pop();
                        GridItem.pop();
                    };
                    observedDeepRender();
                }
            };
            this.forEachUpdateFunction(elmtId, this.buttons(), forEachItemGenFunction, (b: GridBtn) => b.action, false, false);
        }, ForEach);
        ForEach.pop();
        // ★ fix82（用户：「删除车辆控制那行字，将同行的云端移动至车型名称后面
        //   参考喇叭样式放在一行」）：原「车辆控制 + 云端/蓝牙」标题行整行删除，
        //   通道标识改为标题行紧跟在车型名后面的小胶囊（见 modelBadge）。
        Grid.pop();
        Column.pop();
    }
    /** 单项数据：大数字 + 上标单位 + 底部小标签。 */
    metricCell(idx: number, label: string, icon: Resource, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 2 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
            Column.padding({ left: 6 });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 3 });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create(icon);
            Image.width(13);
            Image.height(13);
            Image.opacity(0.85);
            Image.draggable(false);
        }, Image);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.metrics()[idx].val);
            Text.fontSize(FS.h2);
            Text.fontColor(idx === 0 ? ON_DARK.accent : ON_DARK.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (store.metrics()[idx].unit.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(store.metrics()[idx].unit);
                        Text.fontSize(9);
                        Text.fontColor(ON_DARK.dim);
                        Text.margin({ bottom: 7 });
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(9);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Column.pop();
    }
    /** 右侧：俯视车 + 四轮胎压（190179 素材，四角标注）。
     *  ★ fix95：改走 store.tireKpa(corner) 统一口径（与首页胶囊、官方 APP 同一轮位语义），
     *  并在数值下加官方同款 bar 口径（2.80），方便和比亚迪 APP 逐轮核对。 */
    tirePanel(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Stack.create();
            Stack.width(124);
            Stack.height(150);
        }, Stack);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Image.create({ "id": 0, "type": 30000, params: ['icons/car_top.svg'], "bundleName": "com.tangl.car.hmos", "moduleName": "entry" });
            Image.width(76);
            Image.height(150);
            Image.draggable(false);
            Image.position({ x: 22, y: 0 });
        }, Image);
        this.tireCorner.bind(this)(0, 0, 22);
        this.tireCorner.bind(this)(1, 92, 22);
        this.tireCorner.bind(this)(2, 0, 108);
        this.tireCorner.bind(this)(3, 92, 108);
        Stack.pop();
    }
    /** 详情页单轮读数：上 kPa（主体），下 bar（官方 APP 同口径）。 */
    tireCorner(corner: number, x: number, y: number, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 1 });
            Column.position({ x: x, y: y });
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.tireText(store.tireKpa(corner)));
            Text.fontSize(11);
            Text.fontColor(theme.p.text);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(store.tireBarText(store.tireKpa(corner)) + ' bar');
            Text.fontSize(7.5);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Column.pop();
    }
    /**
     * 里程卡（★ fix81 新增；★ fix83 拆分，用户：「将平均能耗与今日累计分开到
     * 另一张卡片，放在最下面」）。
     *
     * 取数口径（照原 H5 定稿版）：
     *   · 总里程      ← 云端 totalMileage（status.odometerKm）
     *   · HEV 里程    ← 云端 hevMileage（status.hevMileageKm）
     *   · 纯电里程    ← 总里程 − HEV 里程（云端没有单独字段，两值都在才算）
     * 任一取不到一律显示「--」，不拿 0 冒充。
     */
    mileageCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.padding(SP.m);
            Column.backgroundColor(theme.p.cardGlassSoft);
            Column.borderRadius(RAD.m);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
            Column.shadow({ radius: 18, color: '#40000000', offsetY: 8 });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('里程');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 通道状态从原「工作日志」卡头保留下来（台账卡下线，这行信息还有用）
            Text.create(store.linkText());
            // 通道状态从原「工作日志」卡头保留下来（台账卡下线，这行信息还有用）
            Text.fontSize(FS.cap);
            // 通道状态从原「工作日志」卡头保留下来（台账卡下线，这行信息还有用）
            Text.fontColor(store.handshakeVerified ? theme.p.ok : theme.p.textDim);
        }, Text);
        // 通道状态从原「工作日志」卡头保留下来（台账卡下线，这行信息还有用）
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
            Row.alignItems(VerticalAlign.Top);
        }, Row);
        // ★ fix97（用户：「纯电里程、HEV里程及平均能耗不显示数值，同步云端数据」）：
        //   原先 kmIntText(this.evKm()) 等算好字符串**按值传给 @Builder**——V2 值参数
        //   非响应式，页面创建时是 -- 就永远 --（fix94 蓝牙三列同款 bug）。改为只传
        //   常量列号，mileCell 内部经 mileVal() 现读 store，云端帧到达即刷新。
        // ★ 3.06.94（对齐安卓 3.26.260 ★★★）：燃油车没有混动/纯电里程语义
        //   （云端 hevMileage 恒 0），「总里程 − HEV」会把全程算成纯电 —— 燃油车
        //   只留「总里程」一格，不做假差值；纯电车型同样隐藏 HEV 里程。
        this.mileCell.bind(this)('总里程', 0, 'km');
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (!isFuelCar(store.status)) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.mileCell.bind(this)('纯电里程', 1, 'km');
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (!isPureEv(store.status)) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.mileCell.bind(this)('HEV 里程', 2, 'km');
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Row.pop();
        Column.pop();
    }
    /**
     * 能耗与今日累计卡（★ fix83，用户：「将平均能耗与今日累计分开到另一张卡片，
     * 放在最下面」）。
     *   · 平均能耗  ← 云端能耗**原串**（status.consumeRaw，与安卓 `brief.consumption` 同源
     *                同口径；单位按用户要求换成 `kW·h / L / 100km`，数字不动）
     *   · 今日累计  ← 本地采样 + 0 点插值估算（MileageTrack，云端无当日字段）
     *
     * ★ 2026-11-07：数值字号与里程卡统一到 FS.h2；「今日累计」列起点对齐上方卡的
     *   「HEV 里程」列（66% + 间距 8，推导见下方 Row 注释）。
     */
    energyCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.s });
            Column.width('100%');
            Column.padding(SP.m);
            Column.backgroundColor(theme.p.cardGlassSoft);
            Column.borderRadius(RAD.m);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
            Column.shadow({ radius: 18, color: '#40000000', offsetY: 8 });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(isFuelCar(store.status) ? '油耗与今日' : '能耗与今日');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('云端 / 本机估算');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
            Row.alignItems(VerticalAlign.Top);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ fix97：同 mileageCard——常量列号 + 内部现读 store（0 平均能耗 / 1 今日累计）。
            //
            // ★ 2026-11-07（用户：「今日累计数据右移至与上方卡片的 HEV 里程对齐」）：
            //   里程卡三列等宽 c = (W−16)/3（间距 8），第 3 列起点 = 2c + 16 = (2W+16)/3。
            //   这里让第一格宽 = **66%**（≈ 2c + 8），再跟一个 8vp 间距 ⇒
            //   第 2 格起点 = 0.66W + 8，与「HEV 里程」那一列的 x 重合
            //   （真机实测：HEV 862px / 今日累计 864px，差 2px ≈ 0.6vp，肉眼无感）。
            //   用权重 2:1 + 间距 16 也能对齐，但第一格只剩 232vp；而平均能耗整串
            //   20pt 时实测要 251vp（单位已改 9pt 小字后约 170vp，塞得下，但列宽仍按
            //   最短串留余量：云端格式不受我们控制）。66% 多给 8vp，且对齐误差为 0。
            Column.create();
            // ★ fix97：同 mileageCard——常量列号 + 内部现读 store（0 平均能耗 / 1 今日累计）。
            //
            // ★ 2026-11-07（用户：「今日累计数据右移至与上方卡片的 HEV 里程对齐」）：
            //   里程卡三列等宽 c = (W−16)/3（间距 8），第 3 列起点 = 2c + 16 = (2W+16)/3。
            //   这里让第一格宽 = **66%**（≈ 2c + 8），再跟一个 8vp 间距 ⇒
            //   第 2 格起点 = 0.66W + 8，与「HEV 里程」那一列的 x 重合
            //   （真机实测：HEV 862px / 今日累计 864px，差 2px ≈ 0.6vp，肉眼无感）。
            //   用权重 2:1 + 间距 16 也能对齐，但第一格只剩 232vp；而平均能耗整串
            //   20pt 时实测要 251vp（单位已改 9pt 小字后约 170vp，塞得下，但列宽仍按
            //   最短串留余量：云端格式不受我们控制）。66% 多给 8vp，且对齐误差为 0。
            Column.width('66%');
            // ★ fix97：同 mileageCard——常量列号 + 内部现读 store（0 平均能耗 / 1 今日累计）。
            //
            // ★ 2026-11-07（用户：「今日累计数据右移至与上方卡片的 HEV 里程对齐」）：
            //   里程卡三列等宽 c = (W−16)/3（间距 8），第 3 列起点 = 2c + 16 = (2W+16)/3。
            //   这里让第一格宽 = **66%**（≈ 2c + 8），再跟一个 8vp 间距 ⇒
            //   第 2 格起点 = 0.66W + 8，与「HEV 里程」那一列的 x 重合
            //   （真机实测：HEV 862px / 今日累计 864px，差 2px ≈ 0.6vp，肉眼无感）。
            //   用权重 2:1 + 间距 16 也能对齐，但第一格只剩 232vp；而平均能耗整串
            //   20pt 时实测要 251vp（单位已改 9pt 小字后约 170vp，塞得下，但列宽仍按
            //   最短串留余量：云端格式不受我们控制）。66% 多给 8vp，且对齐误差为 0。
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        // ★ 3.06.94（对齐安卓 3.26.260）：燃油车这一行是「油耗」（L/100km），不是泛称「能耗」。
        this.energyCell.bind(this)(isFuelCar(store.status) ? '平均油耗' : '平均能耗', 0, '');
        // ★ fix97：同 mileageCard——常量列号 + 内部现读 store（0 平均能耗 / 1 今日累计）。
        //
        // ★ 2026-11-07（用户：「今日累计数据右移至与上方卡片的 HEV 里程对齐」）：
        //   里程卡三列等宽 c = (W−16)/3（间距 8），第 3 列起点 = 2c + 16 = (2W+16)/3。
        //   这里让第一格宽 = **66%**（≈ 2c + 8），再跟一个 8vp 间距 ⇒
        //   第 2 格起点 = 0.66W + 8，与「HEV 里程」那一列的 x 重合
        //   （真机实测：HEV 862px / 今日累计 864px，差 2px ≈ 0.6vp，肉眼无感）。
        //   用权重 2:1 + 间距 16 也能对齐，但第一格只剩 232vp；而平均能耗整串
        //   20pt 时实测要 251vp（单位已改 9pt 小字后约 170vp，塞得下，但列宽仍按
        //   最短串留余量：云端格式不受我们控制）。66% 多给 8vp，且对齐误差为 0。
        Column.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create();
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.energyCell.bind(this)('今日累计', 1, 'km');
        Column.pop();
        Row.pop();
        Column.pop();
    }
    /**
     * ★ fix97：能耗格取值口（src：0 平均能耗 / 1 今日累计）。同 mileVal，现读 store。
     */
    private energyVal(src: number): string {
        if (src === 0) {
            return this.consumeText();
        }
        return this.kmOneText(store.todayKm);
    }
    /**
     * 能耗卡的格子（与上方里程卡同字号、同基线）。
     *
     * ★ 2026-11-07（用户：「将平均能耗数据字体高度与里程数据保持一致」「今日累计…
     *   字体高度与平均能耗的字体高度保持一致」）：
     *   数值统一 FS.h2（20）——与 mileCell 完全同档；行距 3、单位 9 也与里程卡一致，
     *   两张卡挨着放时几个数字的视觉重量与基线都是齐的。
     *
     * ★ 2026-11-07 二次（用户：「将 KW·h、L、km 作为单位，与今日累计后面的 km 保持
     *   显示一致」）：平均能耗不再整串一个 Text，而是按 `consumeSegs()` 切成
     *   「数值 20pt 白 / 单位 9pt 灰贴基线」交替排布 —— 与「今日累计 + km」同一套口径。
     *   顺带解决了上一版靠 `letterSpacing(-0.8)` 硬挤的问题：单位降到 9pt 后整串
     *   自然宽度从 251vp 掉到 170vp 左右，不需要再压字距，字距恢复正常。
     */
    energyCell(label: string, src: number, unit: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 3 });
            Column.width('100%');
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 3 });
            Row.alignItems(VerticalAlign.Bottom);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (src === 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        // 平均能耗：数值/单位交替（段数随云端串变化，用 ForEach 铺开）
                        ForEach.create();
                        const forEachItemGenFunction = (_item, idx: number) => {
                            const seg = _item;
                            this.observeComponentCreation2((elmtId, isInitialRender) => {
                                Text.create(seg.t);
                                Text.fontSize(seg.unit ? 9 : FS.h2);
                                Text.fontColor(seg.unit ? theme.p.textDim : theme.p.text);
                                Text.fontWeight(seg.unit ? FontWeight.Normal : FontWeight.Medium);
                                Text.margin({ bottom: seg.unit ? 3 : 0 });
                                Text.maxLines(1);
                            }, Text);
                            Text.pop();
                        };
                        this.forEachUpdateFunction(elmtId, this.consumeSegs(), forEachItemGenFunction, (seg: ConsumeSeg, idx: number) => idx.toString() + '|' + seg.t, true, true);
                    }, ForEach);
                    // 平均能耗：数值/单位交替（段数随云端串变化，用 ForEach 铺开）
                    ForEach.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.energyVal(src));
                        Text.fontSize(FS.h2);
                        Text.fontColor(theme.p.text);
                        Text.fontWeight(FontWeight.Medium);
                        Text.maxLines(1);
                        Text.textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (unit.length > 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(unit);
                                    Text.fontSize(9);
                                    Text.fontColor(theme.p.textDim);
                                    Text.margin({ bottom: 3 });
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                });
            }
        }, If);
        If.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Column.pop();
    }
    /**
     * ★ fix97：里程格取值口（src：0 总里程 / 1 纯电 / 2 HEV）。
     * 修 @Builder 值参数不刷新：builder 内现读 store，随 @Trace 变化重建。
     */
    private mileVal(src: number): string {
        if (src === 0) {
            return this.kmIntText(store.status.odometerKm);
        }
        if (src === 1) {
            return this.kmIntText(this.evKm());
        }
        return this.kmIntText(store.status.hevMileageKm);
    }
    /** 一格：大数字 + 小单位 + 灰标签。★ fix97：val 改常量 src，内部现读。 */
    mileCell(label: string, src: number, unit: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: 3 });
            Column.layoutWeight(1);
            Column.alignItems(HorizontalAlign.Start);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: 3 });
            Row.alignItems(VerticalAlign.Bottom);
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.mileVal(src));
            Text.fontSize(FS.h2);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (unit.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(unit);
                        Text.fontSize(9);
                        Text.fontColor(theme.p.textDim);
                        Text.margin({ bottom: 3 });
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(label);
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Column.pop();
    }
    /** 纯电里程 = 总里程 − HEV 里程（任一缺失返回 -1）。 */
    private evKm(): number {
        const odo: number = store.status.odometerKm;
        const hev: number = store.status.hevMileageKm;
        if (odo < 0 || hev < 0) {
            return -1;
        }
        const ev: number = odo - hev;
        return ev < 0 ? 0 : ev;
    }
    /** 整数公里（千分位）；取不到 --。 */
    private kmIntText(km: number): string {
        if (!isFinite(km) || km < 0) {
            return '--';
        }
        return this.group(Math.round(km));
    }
    /** 一位小数公里（今日累计用）；取不到 --。 */
    private kmOneText(km: number): string {
        if (!isFinite(km) || km < 0) {
            return '--';
        }
        return (Math.round(km * 10) / 10).toFixed(1);
    }
    /**
     * 平均能耗 —— 与安卓同源同数，只把单位汉化项换成符号（见 consumeUnit）。
     *
     * 安卓 `renderTrips()`：`var _cons = b.consumption || '--'; stConsume.textContent = _cons;`
     * 即 `brief.consumption`（云端 `totalConsumption / consumption / energyConsumption`
     * 之一，`toString()` 后原样）直接塞进统计卡，**不四舍五入、不拆复合串**：
     *   · 唐 L DM-p → `(11.5度+2.9升)/百公里` → 显示 `(11.5kW·h+2.9L)/100km`
     *   · 纯电车型 → `6.7kW·h/100km`（原本就是符号，原样保留）
     *   · 旧键 `energyConsumption` → `17.9+0.0`（无单位，原样保留）
     *
     * ★ 2026-11-07（用户：「将平均能耗数据显示与安卓版对齐」）：旧实现只取 `+` 前数字并
     *   四舍五入成 `17.9`，油耗那段丢了、单位也没了，和安卓摆在一起就是两个数。
     *   现在数字一字不改；云端没给就 `--`（绝不编 0）。
     */
    private consumeText(): string {
        const raw: string = store.status.consumeRaw;
        if (raw !== undefined && raw !== null && raw.length > 0) {
            return this.consumeUnit(raw);
        }
        // 老快照没有 consumeRaw 字段（升级前落盘的），退回数值口径，别突然变 --。
        const c: number = store.status.consume;
        if (!isFinite(c) || c < 0) {
            return '--';
        }
        const r: number = Math.round(c * 10) / 10;
        return (r % 1 === 0) ? String(r) : r.toFixed(1);
    }
    /**
     * ★ 2026-11-07（用户：「将度换为 KW·h、升换为 L、百公里换为 100km」）：
     * 云端能耗串是**中文单位**（`(11.5度+2.9升)/百公里`），与仪表盘 / 官方英文口径
     * （`(11.5kW·h+2.9L)/100km`）不一致；云端自己其实也给了英文串
     * （`totalConsumptionEn`），但两串的数值精度不保证一致，所以**不换数据源、
     * 只换单位**，数字始终来自安卓同源的那一个键。
     *
     * 替换顺序不能乱：
     *   · 「每百公里」必须在「百公里」前，否则会留下一个孤零零的「每」；
     *   · 「百公里」必须在「公里」前，否则变成「百km」；
     *   · 「千瓦时」必须在「度」前（否则「千瓦时」里的「度」不会被误伤，但保留这条
     *     是为了让 `千瓦时` 这种写法也能统一成 `kW·h`）。
     *
     * ⚠ 只动**显示**，`status.consumeRaw` 仍然保存云端原文 —— 日志排查时看到的
     *   永远是车云真正发过来的那一串。
     */
    private consumeUnit(raw: string): string {
        let t: string = raw;
        t = t.split('每百公里').join('100km');
        t = t.split('百公里').join('100km');
        t = t.split('公里').join('km');
        t = t.split('千米').join('km');
        t = t.split('千瓦时').join('kW·h');
        t = t.split('度').join('kW·h');
        t = t.split('升').join('L');
        return t;
    }
    /**
     * 把能耗串切成「数值 / 单位」交替的片段，供 energyCell 分字号渲染。
     *
     * ★ 2026-11-07（用户：「将 KW·h、L、km 作为单位，与今日累计后面的 km 保持显示一致」）
     *
     * 做法：从左到右扫描，每到一个位置先试 `CONSUME_UNITS`（长词优先），命中即把
     * 攒着的字符 flush 成数值段、再压入单位段；不命中就把该字符并进数值段。
     * 例：
     *   `(11.5kW·h+2.9L)/100km`
     *     → [(11.5] [kW·h] [+2.9] [L] [)] [/100km]
     *   `17.9+0.0`（旧键，无单位）
     *     → [17.9+0.0]（只有一段，渲染结果与改造前一致）
     *   `--`
     *     → [--]
     *
     * 为什么不用正则：ArkTS 的 `RegExp` 也能做，但这里需要**保序切分且区分单位/数值**，
     * 边扫边判比事后配组更直白，也不依赖 Number() 的宽容度（`(11.5` 这种带括号的
     * 前半段根本无法数值化，但依然要原样显示）。
     */
    private consumeSegs(): ConsumeSeg[] {
        const s: string = this.consumeText();
        const out: ConsumeSeg[] = [];
        let buf: string = '';
        let i: number = 0;
        while (i < s.length) {
            let hit: string = '';
            for (let k = 0; k < CONSUME_UNITS.length; k++) {
                const u: string = CONSUME_UNITS[k];
                if (u.length > 0 && s.startsWith(u, i)) {
                    hit = u;
                    break;
                }
            }
            if (hit.length > 0) {
                if (buf.length > 0) {
                    const v: ConsumeSeg = { t: buf, unit: false };
                    out.push(v);
                    buf = '';
                }
                const un: ConsumeSeg = { t: hit, unit: true };
                out.push(un);
                i += hit.length;
            }
            else {
                buf += s.charAt(i);
                i++;
            }
        }
        if (buf.length > 0) {
            const tail: ConsumeSeg = { t: buf, unit: false };
            out.push(tail);
        }
        if (out.length === 0) {
            const only: ConsumeSeg = { t: s, unit: false };
            out.push(only);
        }
        return out;
    }
    /** 12345 → 12,345。 */
    private group(n: number): string {
        const s: string = String(n);
        let out: string = '';
        for (let i = 0; i < s.length; i++) {
            if (i > 0 && (s.length - i) % 3 === 0) {
                out += ',';
            }
            out += s.charAt(i);
        }
        return out;
    }
    rerender() {
        this.updateDirtyElements();
    }
}
class ChargeBreathText extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.initParam("text", (params && "text" in params) ? params.text : '');
        this.initParam("color", (params && "color" in params) ? params.color : '#3ED598');
        this.initParam("glow", (params && "glow" in params) ? params.glow : '#8C3ED598');
        this.initParam("fontSize", (params && "fontSize" in params) ? params.fontSize : 21);
        this.alpha = 1;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.resetParam("text", (params && "text" in params) ? params.text : '');
        this.resetParam("color", (params && "color" in params) ? params.color : '#3ED598');
        this.resetParam("glow", (params && "glow" in params) ? params.glow : '#8C3ED598');
        this.resetParam("fontSize", (params && "fontSize" in params) ? params.fontSize : 21);
        this.alpha = 1;
    }
    @Param
    readonly text: string;
    /** 数字颜色（调用方传 theme.p.ok）。 */
    @Param
    readonly color: string;
    /** 光晕色（带 alpha 的同色），随透明度一起呼吸 → 像充电指示灯。 */
    @Param
    readonly glow: string;
    @Param
    readonly fontSize: number;
    /** 当前不透明度，由循环动画来回驱动。 */
    @Local
    alpha: number;
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.text);
            Text.fontSize(this.fontSize);
            Text.fontWeight(FontWeight.Bold);
            Text.fontColor(this.color);
            Text.opacity(this.alpha);
            Text.textShadow({ radius: 10, color: this.glow, offsetX: 0, offsetY: 0 });
            Text.onAppear((): void => {
                // Alternate + iterations:-1 = 1 → 0.42 → 1 → … 无限往返；
                // 1.1s 单程配 EaseInOut 最接近人眼熟悉的"呼吸"节奏（与电量环上限 100 无关）。
                Context.animateTo({
                    duration: 1100,
                    curve: Curve.EaseInOut,
                    iterations: -1,
                    playMode: PlayMode.Alternate,
                }, (): void => {
                    this.alpha = 0.42;
                });
            });
        }, Text);
        Text.pop();
    }
    public updateStateVars(params) {
        if (params === undefined) {
            return;
        }
        if ("text" in params) {
            this.updateParam("text", params.text);
        }
        if ("color" in params) {
            this.updateParam("color", params.color);
        }
        if ("glow" in params) {
            this.updateParam("glow", params.glow);
        }
        if ("fontSize" in params) {
            this.updateParam("fontSize", params.fontSize);
        }
    }
    rerender() {
        this.updateDirtyElements();
    }
}
