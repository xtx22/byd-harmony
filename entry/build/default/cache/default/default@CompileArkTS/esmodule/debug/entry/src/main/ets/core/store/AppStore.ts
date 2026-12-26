import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import type { StateSnapshot } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { dataTimeMs, emptyStatus, heroMetrics, statusAgeSec, triText } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { CarStatus, Metric } from "@normalized:N&&&entry/src/main/ets/model/CarStatus&";
import type { ControlOutcome } from '../../service/BleDaemon';
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { SettingsBus } from "@normalized:N&&&entry/src/main/ets/common/SettingsBus&";
import { MileageTrack } from "@normalized:N&&&entry/src/main/ets/core/store/MileageTrack&";
import { PowerProbe } from "@normalized:N&&&entry/src/main/ets/proximity/PowerProbe&";
import { CarStateBle } from "@normalized:N&&&entry/src/main/ets/proximity/CarStateBle&";
import { CarPower } from "@normalized:N&&&entry/src/main/ets/proximity/CarPower&";
/**
 * 全局车控状态中心（ArkUI V2）。
 *
 * 这一层替代旧版的 `CarNativeBridge → window.Q.onStatus/onBleState` 跨桥回推：
 *   内核（AppState / BleDaemon）只认 AppState 这一套状态源，AppStore 订阅它，
 *   把快照拆进 @Trace 字段；页面读 store 就自动刷新，不再有"字符串 JSON 过桥"。
 *
 * ★ 为什么一个字段都不能少：旧 H5 的每个渲染函数都靠这些字段，
 *   漏一个就会出现"某块永远显示 --"（旧版踩过：rssiFilt 缺失导致蓝牙页信号常年 --）。
 */
@ObservedV2
export class AppStore {
    /** 连接态 RSSI（无效 -100）。 */
    @Trace
    rssi: number = -100;
    /** 净化后的 EMA 值（判定实际用的，NaN=无效）。 */
    @Trace
    rssiFilt: number = Number.NaN;
    /** 邻近状态文案：安全区域 / 靠近 / 远离。 */
    @Trace
    proximity: string = '安全区域';
    /** DK 握手是否已验签通过。 */
    @Trace
    handshakeVerified: boolean = false;
    /** 钥匙是否就绪（蓝牙或云端任一可用）。 */
    @Trace
    keyReady: boolean = false;
    /** 扫描健康描述。 */
    @Trace
    scanHealth: string = '尚未启动';
    /** 最近一次建链失败的原始错误（空=没有失败）。 */
    @Trace
    linkError: string = '';
    /** ★ fix87：距最近一帧本车广播的秒数（-1 = 从未收到）。 */
    @Trace
    advAgeSec: number = -1;
    /** ★ fix94：真实链路态（0 未连接 / 1 仅广播兜底 / 2 GATT 已连接）。 */
    @Trace
    linkState: number = 0;
    /** ★ fix94：距最近一次可用样本的秒数（-1 = 从未取到）；信号格据此判真伪。 */
    @Trace
    sampleAgeSec: number = -1;
    /** 守护是否在跑。 */
    @Trace
    daemonRunning: boolean = false;
    /** ★ fix77：钥匙授权态（扫码授权成功/清除后 refreshKeyOn 刷新；「我的」页响应式显示）。 */
    @Trace
    keyOn: boolean = false;
    /** 当前控车通道说明。 */
    @Trace
    channelHint: string = '未配置';
    /** 车况全量。 */
    @Trace
    status: CarStatus = emptyStatus();
    /** 最近一次控车结果摘要。 */
    @Trace
    lastCmd: string = '';
    /** 最近一次车身回执。 */
    @Trace
    lastReceipt: string = '';
    /** 车型名（云端）。 */
    @Trace
    vehModel: string = '';
    /** 车牌（脱敏显示用）。 */
    @Trace
    vehPlate: string = '';
    // —— 交互态（不属于内核快照，但页面需要） ——
    /** 正在下发的指令（空=空闲）；按钮据此转圈。 */
    @Trace
    busyAction: string = '';
    /** 最近一次指令结局。 */
    @Trace
    lastOutcomeText: string = '';
    /** 最近一次结局是否成功（用于着色）。 */
    @Trace
    lastOutcomeOk: boolean = true;
    // ★ 2026-11-12（用户：「首页车况取消有效期判断，服务器最后返回什么就显示什么」）：
    //   原 `@Trace fresh`（5 分钟 statusFresh）删除 —— 它唯一消费者是首页时间戳行的
    //   过期警告色，那一行已改固定色。"过期"概念从首页展示层整体退场：
    //   服务器最后返回什么就显示什么（快照回填是缓存层），有新值即时更新。
    /** ★ fix81：今日累计里程 km（云端没有当日里程字段，本地采样 + 插值估算，
     *  算法见 MileageTrack；0 = 今天还没跑或只采到一条无从估算）。 */
    @Trace
    todayKm: number = 0;
    private bound: boolean = false;
    /**
     * ★ fix100（用户：「18:16~18:17 打开软件切换 tab 时闪退」）——**首帧闸门**。
     *
     *   真机证据（hilog 18:16:59 / 18:17:02）：主线程卡在**同一帧 vSyncTask** 里
     *   8 秒（THREAD_BLOCK_3S → 6S），native 栈全在 libace 渲染。
     *   那一帧正好压着「回前台拉到的车况帧」：apply() 一次性写 100+ 个 @Trace，
     *   整页（车卡/胶囊/胎压/里程/能耗）全部失效重建，和首帧渲染排队挤在一帧里。
     *
     *   所以**首帧完成之前不写 @Trace**，只留下最新一份快照（中间帧直接丢弃，
     *   车况本来就是"最新态覆盖"，丢中间帧无副作用）；首帧后一次性补上。
     */
    private gateOpen: boolean = false;
    /** 闸门关闭期间攒下的最新快照（只有一个槽位）。 */
    private pendingSnap: StateSnapshot | null = null;
    /**
     * ★ 2026-11-03（appfreeze 复盘）：apply() 的**代次**。
     *
     *   07:38 那次 THREAD_BLOCK_6S 的栈顶是 skia/rosen_text 的文本对象析构，
     *   说明卡死的直接现场就是"页面整体重建"。而 apply() 一次性写 14 个 @Trace，
     *   其中 `status` 是整对象替换 —— 首页车卡 / 四格 Hero / 胎压胶囊 / 状态胶囊
     *   全部在同一次失效里重建，和首帧渲染挤进同一个 vSyncTask。
     *
     *   现在把这一次写入拆成 **3 片，各占一帧**（帧 0 链路态 / 帧 1 车况 / 帧 2 元信息）。
     *   车况那一片是重活，独占一帧后就不再和别的失败重建叠加。
     *   每片执行前比对代次：期间来了更新快照，旧代次的分片直接丢弃（最新覆盖语义不变）。
     */
    private applyGen: number = 0;
    /**
     * ★ 2026-11-07（用户：「临时下车打开时不执行离开自动锁车动作（包含锁车、熄火、关窗）」）：
     *
     *   开关是**一次性模式**：打开期间离开方向一个自动指令都不发；走近解锁成功后由服务层
     *   自动关闭。关闭动作发生在 BleDaemon，页面里的控件必须跟着翻，否则用户看到"还勾着"
     *   却已经在按三件套执行。所以开关状态收进 store：唯一真源 + @Trace，任何一层写都被广播到这里。
     */
    @Trace
    tempParkOn: boolean = false;
    /**
     * ★ 2026-11-08（用户：「增加洗车/小憩模式，打开之后所有自动指令均不下发，手动关闭后恢复」）：
     *
     *   与 tempParkOn 同构（唯一真源 + @Trace + 广播），但语义不同：
     *   洗车/小憩模式**两个方向**都静音自动指令，平时**不会自动关闭** —— 只能由用户手动关。
     *   ★ 2026-11-10（用户：「识别到车辆行驶状态自动关闭洗车模式」）：新增例外 ——
     *   BleDaemon.watchCarWashDriving 检测到行驶证据（持续 10s）会经 SettingsBus.setCarWash(false)
     *   写回这里，下面的 watchCarWash 订阅负责把 UI 开关跟着翻过来。
     *   ★ 2026-11-12（用户：「…ble 蓝牙断开连接 10s 后也自动关闭」）：第二个例外 ——
     *   BleDaemon.watchCarWashLinkLost 发现「连过车机、之后断开 10s 未回连」同样写回这里。
     */
    @Trace
    carWashOn: boolean = false;
    /** 订阅内核状态（幂等，Shell 启动时调一次）。 */
    init(): void {
        // 每次都回读真源（切页重建 / 主动刷新都能纠正 UI 缓存），代价是一次偏好读
        this.tempParkOn = Preferences.tempParkEnabled();
        this.carWashOn = Preferences.carWashEnabled();
        if (this.bound) {
            return;
        }
        this.bound = true;
        // 服务层（BleDaemon 自动关闭）或别的页面改开关 → 这里统一接住
        SettingsBus.watchTempPark((on: boolean): void => {
            this.tempParkOn = on;
        });
        SettingsBus.watchCarWash((on: boolean): void => {
            this.carWashOn = on;
        });
        AppState.addListener((s: StateSnapshot): void => {
            if (!this.gateOpen) {
                this.pendingSnap = s;
                return;
            }
            this.apply(s);
        });
        this.armGateFallback();
        this.refreshKeyOn();
        Logger.add('[状态中心] 已订阅内核状态');
    }
    /**
     * ★ 2026-11-08（用户：「APP 在后台早上切回首页时被卡掉，点 TAB 栏卡主」）：
     * 首帧闸门的 3s 超时兜底。openGate/closeGate 每次都重新武装 ——
     * closeGate 之后若回前台的重建流程有任何一环没走到 openGate，数据也不会永久冻住。
     */
    private armGateFallback(): void {
        setTimeout((): void => {
            if (!this.gateOpen) {
                Logger.add('[状态中心] 首帧闸门超时兜底 → 强制放行');
                this.openGate();
            }
        }, 3000);
    }
    /**
     * ★ 2026-11-08：**后台闸门**。进后台（Root 的 UiLife onBg 钩子）调用。
     *
     *   为什么后台也不能写 @Trace：守护每轮 pushState 都会 apply() 一次（保活节拍下
     *   约 10~35s 一次）。页面在后台不渲染，但这些写入会把整棵页树的组件持续标脏 ——
     *   后台挂 5~6 小时就是上千次脏标记。回前台那一帧要把「surface 重建 + 整夜积压的
     *   脏组件全量重布局」一次算清，实测能顶穿 6 秒（11-07 08:06 卡 5366ms、
     *   11-08 09:00 直接被 AppFreeze 杀进程冷重启）。
     *
     *   关闸后监听器只留**最新一份快照**（单槽位，中间帧丢弃，最新覆盖语义不变）；
     *   回前台重建当前页后由 openGate() 放行 —— 与冷启动首帧闸门同一套机制。
     */
    closeGate(): void {
        if (!this.gateOpen) {
            return;
        }
        this.gateOpen = false;
        this.pendingSnap = null;
        this.armGateFallback();
    }
    /** 临时下车开关：UI 只调这里（落盘 + 广播，其他页面与服务层同步翻状态）。 */
    setTempPark(on: boolean): void {
        SettingsBus.setTempPark(on);
    }
    /** 洗车/小憩模式开关：UI 只调这里（落盘 + 广播）。服务层不会自动关它。 */
    setCarWash(on: boolean): void {
        SettingsBus.setCarWash(on);
    }
    /**
     * ★ fix100：首帧完成后放行车况写入（Root 首屏 onAppear 调用；init 另有 3s 兜底）。
     *   攒下的快照用 setTimeout(0) 推到**下一帧**再写 —— 首帧那一帧必须留干净。
     */
    openGate(): void {
        if (this.gateOpen) {
            return;
        }
        this.gateOpen = true;
        // ★ 2026-11-15：闸门一开就把空调镜像对齐一次，免得空调卡在冷启动时先按 -1 显示「开启」等一拍。
        this.syncAcOn();
        const p: StateSnapshot | null = this.pendingSnap;
        this.pendingSnap = null;
        if (p === null) {
            return;
        }
        Logger.add('[状态中心] 首帧已完成 → 补写攒下的车况帧');
        const snap: StateSnapshot = p;
        setTimeout((): void => {
            this.apply(snap);
        }, 0);
    }
    /** ★ fix77：重读钥匙授权态（授权成功 / 清除授权 / 切到「我的」页时调用）。 */
    refreshKeyOn(): void {
        this.keyOn = Preferences.keyAuthorized() || Preferences.scanGet('token').length > 0;
    }
    /**
     * ★ 2026-11-03：分帧写入入口。
     *
     * 三片各占一帧：0ms 链路态 → 24ms 车况（最重）→ 48ms 元信息。
     * 为什么要延迟而不是 setTimeout(0) 连发：0ms 的回调可能仍落在当前这一帧的
     * 尾部队列里，等于没分。24ms ≈ 1.5 帧（60Hz），保证车况那一片单独占一帧。
     */
    /**
     * ★ 2026-11-15：空调状态的**响应式镜像**（1 开 / 0 关 / -1 未知）。
     *
     * 为什么需要它：真值在 `CarPower` 的静态缓存里（0x3D 帧到达即写），那股写入**不经过**
     * @Trace，所以界面不会因为"帧到了"而重绘 —— 空调卡按钮会一直停在上一拍的样子。
     * 这里在每轮 pushState 的 apply() 里比一次，只有变了才写 @Trace（后台闸门关着时不写，
     * 理由同 apply 的 appfreeze 复盘），于是帧一变、最多一拍（约 1s）界面就跟上。
     *
     * 取数口径仍走 `acOnState()`：帧优先 → 云端 acOn → 熄火兜底。
     */
    @Trace
    acOnView: number = -1;
    private syncAcOn(): void {
        if (!this.gateOpen) {
            return;
        }
        const v: number = this.acOnState();
        if (v !== this.acOnView) {
            // ★ 证据优先（用户一贯要求）：每次空调显示翻面都留一行日志，含来源（帧/云端/熄火兜底）。
            Logger.add('[空调] 车辆页状态 ' + AppStore.acWord(this.acOnView) + ' → ' + AppStore.acWord(v) +
                '（来源 ' + CarPower.sourceText() + '）');
            this.acOnView = v;
        }
    }
    private static acWord(v: number): string {
        if (v === 1) {
            return '开';
        }
        if (v === 0) {
            return '关';
        }
        return '未知';
    }
    private apply(s: StateSnapshot): void {
        const gen: number = ++this.applyGen;
        this.syncAcOn();
        setTimeout((): void => {
            if (gen !== this.applyGen) {
                return;
            }
            this.applyLink(s);
        }, 0);
        setTimeout((): void => {
            if (gen !== this.applyGen) {
                return;
            }
            this.applyStatus(s);
        }, 24);
        setTimeout((): void => {
            if (gen !== this.applyGen) {
                return;
            }
            this.applyMeta(s);
        }, 48);
    }
    /** 片①：链路 / 设备态（都是标量，只有小节点依赖）。 */
    private applyLink(s: StateSnapshot): void {
        this.rssi = s.rssi;
        this.rssiFilt = s.rssiFilt;
        this.proximity = s.proximity;
        this.handshakeVerified = s.handshakeVerified;
        this.keyReady = s.keyReady;
        this.scanHealth = s.scanHealth;
        this.linkError = s.linkError;
        this.linkState = s.linkState;
        this.sampleAgeSec = s.sampleAgeSec;
        this.advAgeSec = s.advAgeSec;
        this.daemonRunning = s.daemonRunning;
        this.channelHint = s.channelHint;
    }
    /** 片②：车况（整对象替换 + 落盘 + 里程采样，单片独占一帧）。 */
    private applyStatus(s: StateSnapshot): void {
        const st: CarStatus = s.carStatus;
        // ★ 2026-11-09 晚（用户：「复现安卓的 3 分钟上电回执能力」）：
        //   电源位排查采样 —— **必须放在下面"快照回填"之前**。
        //   回填会把本帧缺失的 engineOn 用旧快照补上，拿补过的值去对齐帧侧页号，
        //   等于"用旧结论验证旧结论"，样本会全部失真。
        //   空壳帧（staleFrame）不采：它本身就是车机没上报，云端那份是停车前的旧值。
        //   标签用 `CarStateBle.engineOn()` 而不是 `st.engineOn`：前者已综合蓝牙回执
        //   （指令执行的硬事件、无延迟），后者是云端原始值（上电后头一分钟还是"熄火"）。
        if (st.staleFrame !== true) {
            PowerProbe.note(st, CarStateBle.engineOn());
        }
        // ★ 2026-11-09（用户：「LAST_STATUS 改成每次成功都落盘，读取条件太窄，冷启动常整页 --」）：
        //
        // 旧行为的两个毛病：
        //   ① **回填条件太窄**：只在「电量/续航/里程三项全空」时才读快照 —— 可冷启动经常
        //      拿到的是"电量有、续航空、胎压空"的半份帧，于是首页一半 `--` 却不去补；
        //   ② **写入是全量覆盖**：某一拍只回了电量，就把上一份完整的快照整个替换掉，
        //      下一次冷启动能补的字段反而更少。
        // 现在改成「逐字段补、合并式写」：
        //   · 本帧缺什么，就用快照里那个字段补（哪怕只缺一个）；
        //   · 本帧是真数据（非空壳）时，把本帧**有效**字段并进旧快照再落盘，
        //     不拿一份残缺帧把旧快照削掉。
        // 这样快照会随时间"取各帧最优"，冷启动能拼出尽量完整的一页。
        const raw: string = Preferences.lastStatusRaw();
        let snap: CarStatus | null = null;
        if (raw.length > 0) {
            try {
                snap = JSON.parse(raw) as CarStatus;
            }
            catch (e) {
                Logger.add('[状态中心] 上次快照解析失败：' + (e as Error).message);
            }
        }
        if (snap !== null) {
            // 本帧是不是"一项核心数值都没有"（典型：冷启动/车机休眠空壳）。
            // 注意必须在补字段**之前**判 —— 补完就看不出来了。
            const coreMissing: boolean = st.battery < 0 && st.rangeKm < 0 && st.odometerKm < 0;
            const filled: number = AppStore.copyFields(st, snap, true);
            if (filled > 0) {
                // ★ 时间戳：整帧没核心数值 ⇒ 界面上这批数其实来自快照，时间必须退回快照那次，
                //   否则顶栏会把旧数据标成"刚刚"，用户以为车刚上报过（旧实现无条件这么做，
                //   这里只在"确实整帧空壳"时退回，避免部分帧把新数据标旧）。
                if (coreMissing && snap.updateAt > 0) {
                    st.updateAt = snap.updateAt;
                }
                Logger.add('[状态中心] 本帧缺 ' + filled + ' 个字段 → 用上次快照补齐' +
                    (coreMissing ? '（整帧无核心数值，时间戳退回快照）' : ''));
            }
        }
        // 落盘：空壳帧（staleFrame）不写 —— 它本身就是"车机没上报"，写进去只会污染快照。
        if (st.staleFrame !== true) {
            AppStore.saveSnapshot(st);
        }
        if (st.tireFL < 0 && st.tireFR < 0 && st.tireRL < 0 && st.tireRR < 0) {
            const last: number[] = Preferences.tireLast();
            if (last[0] >= 0 || last[1] >= 0 || last[2] >= 0 || last[3] >= 0) {
                st.tireFL = last[0];
                st.tireFR = last[1];
                st.tireRL = last[2];
                st.tireRR = last[3];
            }
        }
        else {
            Preferences.setTireLast(st.tireFL, st.tireFR, st.tireRL, st.tireRR);
        }
        this.status = st;
        // ★ fix81：每帧车况都喂给里程采样器（内部自带清洗：≤0/倒退/暴涨/没变化都丢），
        //   再用采样序列反推今日累计里程（云端只给总里程，没有当日字段）。
        MileageTrack.record(st.odometerKm);
        this.todayKm = MileageTrack.todayKm();
    }
    /**
     * ★ 2026-11-09（用户：「LAST_STATUS 改成每次成功都落盘」）：
     * 把 `src` 里**有效**的字段搬进 `dst`，返回搬了几个。
     *
     * @param onlyMissing true = 只补 `dst` 缺的（冷启动回填）；
     *                    false = 有效值直接覆盖（写入快照时用）
     *
     * 「有效」按字段类型判：数值/三态 `>= 0`（-1 是未知哨兵），字符串非空。
     * `movingAt` / `updateAt` / `source` / `staleFrame` 不参与 —— 它们描述的是
     * "哪一次取数、本地怎么判"，不是车况本身，混进来会让时间戳和判据互相污染。
     *
     * ⚠ `speedKmh` 单独处理：
     *   · 回填时**不补** —— 昨天的车速对今天没有任何意义，补上反而会让人以为车在动；
     *   · 写快照时**照抄（含 -1）** —— 本帧没测到速度就把快照里的旧速度清掉，
     *     否则下次冷启动会拿着一个陈旧车速去参与「行驶中禁止锁车」之类的判断。
     */
    private static copyFields(dst: CarStatus, src: CarStatus, onlyMissing: boolean): number {
        let n: number = 0;
        if (src.battery >= 0 && (!onlyMissing || dst.battery < 0)) {
            dst.battery = src.battery;
            n++;
        }
        if (src.rangeKm >= 0 && (!onlyMissing || dst.rangeKm < 0)) {
            dst.rangeKm = src.rangeKm;
            n++;
        }
        if (src.fuelPercent >= 0 && (!onlyMissing || dst.fuelPercent < 0)) {
            dst.fuelPercent = src.fuelPercent;
            n++;
        }
        if (src.fuelRangeKm >= 0 && (!onlyMissing || dst.fuelRangeKm < 0)) {
            dst.fuelRangeKm = src.fuelRangeKm;
            n++;
        }
        if (src.odometerKm >= 0 && (!onlyMissing || dst.odometerKm < 0)) {
            dst.odometerKm = src.odometerKm;
            n++;
        }
        if (src.hevMileageKm >= 0 && (!onlyMissing || dst.hevMileageKm < 0)) {
            dst.hevMileageKm = src.hevMileageKm;
            n++;
        }
        if (src.consume >= 0 && (!onlyMissing || dst.consume < 0)) {
            dst.consume = src.consume;
            n++;
        }
        if (src.inCarTemp > -100 && (!onlyMissing || dst.inCarTemp <= -100)) {
            dst.inCarTemp = src.inCarTemp;
            n++;
        }
        if (src.outCarTemp > -100 && (!onlyMissing || dst.outCarTemp <= -100)) {
            dst.outCarTemp = src.outCarTemp;
            n++;
        }
        if (src.acSetTemp > -100 && (!onlyMissing || dst.acSetTemp <= -100)) {
            dst.acSetTemp = src.acSetTemp;
            n++;
        }
        if (src.coolantTemp > -100 && (!onlyMissing || dst.coolantTemp <= -100)) {
            dst.coolantTemp = src.coolantTemp;
            n++;
        }
        if (src.tireFL >= 0 && (!onlyMissing || dst.tireFL < 0)) {
            dst.tireFL = src.tireFL;
            n++;
        }
        if (src.tireFR >= 0 && (!onlyMissing || dst.tireFR < 0)) {
            dst.tireFR = src.tireFR;
            n++;
        }
        if (src.tireRL >= 0 && (!onlyMissing || dst.tireRL < 0)) {
            dst.tireRL = src.tireRL;
            n++;
        }
        if (src.tireRR >= 0 && (!onlyMissing || dst.tireRR < 0)) {
            dst.tireRR = src.tireRR;
            n++;
        }
        if (src.chargeRate >= 0 && (!onlyMissing || dst.chargeRate < 0)) {
            dst.chargeRate = src.chargeRate;
            n++;
        }
        if (src.chargeLeftMin >= 0 && (!onlyMissing || dst.chargeLeftMin < 0)) {
            dst.chargeLeftMin = src.chargeLeftMin;
            n++;
        }
        if (src.powerGear >= 0 && (!onlyMissing || dst.powerGear < 0)) {
            dst.powerGear = src.powerGear;
            n++;
        }
        if (src.vehState >= 0 && (!onlyMissing || dst.vehState < 0)) {
            dst.vehState = src.vehState;
            n++;
        }
        if (src.chargeRaw >= 0 && (!onlyMissing || dst.chargeRaw < 0)) {
            dst.chargeRaw = src.chargeRaw;
            n++;
        }
        // 三态（1 是 / 0 否 / -1 未知）
        if (src.locked >= 0 && (!onlyMissing || dst.locked < 0)) {
            dst.locked = src.locked;
            n++;
        }
        if (src.doorClosed >= 0 && (!onlyMissing || dst.doorClosed < 0)) {
            dst.doorClosed = src.doorClosed;
            n++;
        }
        if (src.leftFrontOpen >= 0 && (!onlyMissing || dst.leftFrontOpen < 0)) {
            dst.leftFrontOpen = src.leftFrontOpen;
            n++;
        }
        if (src.windowClosed >= 0 && (!onlyMissing || dst.windowClosed < 0)) {
            dst.windowClosed = src.windowClosed;
            n++;
        }
        if (src.trunkClosed >= 0 && (!onlyMissing || dst.trunkClosed < 0)) {
            dst.trunkClosed = src.trunkClosed;
            n++;
        }
        if (src.engineOn >= 0 && (!onlyMissing || dst.engineOn < 0)) {
            dst.engineOn = src.engineOn;
            n++;
        }
        if (src.acOn >= 0 && (!onlyMissing || dst.acOn < 0)) {
            dst.acOn = src.acOn;
            n++;
        }
        if (src.charging >= 0 && (!onlyMissing || dst.charging < 0)) {
            dst.charging = src.charging;
            n++;
        }
        if (src.chargeGun >= 0 && (!onlyMissing || dst.chargeGun < 0)) {
            dst.chargeGun = src.chargeGun;
            n++;
        }
        if (src.online >= 0 && (!onlyMissing || dst.online < 0)) {
            dst.online = src.online;
            n++;
        }
        // ★ 3.06.94（对齐安卓 3.26.293）：风向/座椅/方向盘回读并入快照（哨兵见字段注释：
        //   seat_* / ac_wind_mode 用 -1，sw_heat 用 -2 —— 都只在"本帧有效值"时才搬运）。
        if (src.acWindMode >= 0 && (!onlyMissing || dst.acWindMode < 0)) {
            dst.acWindMode = src.acWindMode;
            n++;
        }
        if (src.seatHeat >= 0 && (!onlyMissing || dst.seatHeat < 0)) {
            dst.seatHeat = src.seatHeat;
            n++;
        }
        if (src.seatVent >= 0 && (!onlyMissing || dst.seatVent < 0)) {
            dst.seatVent = src.seatVent;
            n++;
        }
        if (src.swHeat >= -1 && (!onlyMissing || dst.swHeat < -1)) {
            dst.swHeat = src.swHeat;
            n++;
        }
        if (src.seatType >= 0 && (!onlyMissing || dst.seatType < 0)) {
            dst.seatType = src.seatType;
            n++;
        }
        // ★ 3.06.94（对齐安卓 3.26.260）：oil_known 三态同样并入（0 才是"确证不上报"）。
        if (src.oilKnown >= 0 && (!onlyMissing || dst.oilKnown < 0)) {
            dst.oilKnown = src.oilKnown;
            n++;
        }
        if (src.winKnownN >= 0 && (!onlyMissing || dst.winKnownN < 0)) {
            dst.winKnownN = src.winKnownN;
            n++;
        }
        if (src.winOpenN >= 0 && (!onlyMissing || dst.winOpenN < 0)) {
            dst.winOpenN = src.winOpenN;
            n++;
        }
        // 字符串（能耗原始串 / 充电分档 / 充电提示）
        if (AppStore.hasText(src.consumeRaw) && (!onlyMissing || !AppStore.hasText(dst.consumeRaw))) {
            dst.consumeRaw = src.consumeRaw;
            n++;
        }
        if (AppStore.hasText(src.chargePhase) && (!onlyMissing || !AppStore.hasText(dst.chargePhase))) {
            dst.chargePhase = src.chargePhase;
            n++;
        }
        if (AppStore.hasText(src.chargeTip) && (!onlyMissing || !AppStore.hasText(dst.chargeTip))) {
            dst.chargeTip = src.chargeTip;
            n++;
        }
        // ★ 3.06.94（对齐安卓 3.26.260）：能源类型是慢变属性，帧里缺了就沿用上帧，
        //   避免单帧不带 energyType 时首页燃油/纯电分流来回闪。
        if (AppStore.hasText(src.energyType) && (!onlyMissing || !AppStore.hasText(dst.energyType))) {
            dst.energyType = src.energyType;
            n++;
        }
        // 车端采集时刻：只有拿到非 0 才搬（0 表示"这次没给"，别把旧的清掉）
        if (src.dataTime > 0 && (!onlyMissing || dst.dataTime <= 0)) {
            dst.dataTime = src.dataTime;
            n++;
        }
        // 速度：见方法头注 —— 只写不填
        if (!onlyMissing) {
            dst.speedKmh = src.speedKmh;
        }
        return n;
    }
    /** 字符串是否有内容（ArkTS 里 `undefined.length` 会抛，先判类型）。 */
    private static hasText(v: string): boolean {
        return typeof v === 'string' && v.length > 0;
    }
    /**
     * ★ 2026-11-09：把本帧**有效字段并进旧快照**再落盘（不再是整份覆盖）。
     *
     * 为什么不能整份覆盖：云端/扫码线经常回"半份帧"（只有电量、没有续航/胎压），
     * 整份写会把上一份更完整的快照削掉 —— 于是越用越空，冷启动反而更缺数据。
     *
     * 什么算"值得落盘"：至少要有电量/续航/里程之一。三项全无的帧多半是空壳变体，
     * 写了只会污染下一轮的回填。
     */
    private static saveSnapshot(st: CarStatus): void {
        const hasCore: boolean = st.battery >= 0 || st.rangeKm >= 0 || st.odometerKm >= 0;
        if (!hasCore) {
            return;
        }
        let base: CarStatus = st;
        const raw: string = Preferences.lastStatusRaw();
        if (raw.length > 0) {
            try {
                const old: CarStatus = JSON.parse(raw) as CarStatus;
                AppStore.copyFields(old, st, false);
                base = old;
            }
            catch (e) {
                // 旧快照坏了就用本帧重建，比继续留一份坏数据好
                base = st;
            }
        }
        if (st.updateAt > 0) {
            base.updateAt = st.updateAt;
        }
        Preferences.setLastStatusRaw(JSON.stringify(base));
    }
    /** 片③：元信息（车名 / 车牌 / 最近指令）。 */
    private applyMeta(s: StateSnapshot): void {
        this.lastCmd = s.lastCmd;
        this.lastReceipt = s.lastReceipt;
        this.vehModel = s.vehModel;
        this.vehPlate = s.vehPlate;
    }
    // —————————————— 派生展示 ——————————————
    /**
     * ★ fix95：胎压取数**唯一口径**（corner：0 左前 / 1 右前 / 2 左后 / 3 右后）。
     *
     * 为什么收敛成一个口子：11-01 首页曾经在展示层对四轮做过一次「轮换」，
     * 而详情页/官方口径都是直取 ⇒ 同一份数据两处显示不同，肉眼逐轮对比官方 APP
     * 全错位。云端字段本身语义就正确（leftFrontTirepressure = 左前），
     * 这里按语义给值，谁也不许再在展示层搬轮子。
     */
    tireKpa(corner: number): number {
        const s: CarStatus = this.status;
        if (corner === 0) {
            return s.tireFL;
        }
        if (corner === 1) {
            return s.tireFR;
        }
        if (corner === 2) {
            return s.tireRL;
        }
        return s.tireRR;
    }
    /** 胎压显示（kPa；未上报 -> --）。 */
    tireText(kpa: number): string {
        if (kpa < 0) {
            return '--';
        }
        return Math.round(kpa).toString();
    }
    /**
     * ★ fix95：官方 APP 的显示口径（bar，两位小数，如 2.80）。
     * 用户「数值跟官方 APP 不一致」里有一半是单位错觉：我们 280 kPa，官方 2.8 bar。
     * 详情页因此改成「280 kPa / 2.80 bar」双口径，一眼可比。
     */
    tireBarText(kpa: number): string {
        if (kpa < 0) {
            return '--';
        }
        return (kpa / 100).toFixed(2);
    }
    /** Hero 四格（电量 / 纯电续航 / 油量 / 燃油续航）。 */
    metrics(): Metric[] {
        return heroMetrics(this.status);
    }
    /** 标题：车名优先，取不到回落产品名。 */
    title(): string {
        return this.vehModel.length > 0 ? this.vehModel : 'BYD无感';
    }
    /**
     * 电源状态（启动/熄火）。
     * ★ 2026-11-15（连车实测：「熄火和启动不能根据车辆实时状态改变」）：
     *   改读 `CarStateBle.engineOn()` —— 它现在是 **0x3D 帧优先**（b5 电源位），
     *   其次蓝牙回执，最后云端。原先直读 `status.engineOn`（云端快照）只能等云端轮询。
     */
    powerText(): string {
        return triText(CarStateBle.engineOn(), '已启动', '已熄火');
    }
    /** 门锁状态。 */
    lockText(): string {
        return triText(this.status.locked, '已锁车', '未锁车');
    }
    /**
     * 车窗状态（★ 2026-11-01：首页新增车窗状态胶囊）。
     * 全关 = windowClosed 明确为 1；有开 = 0；未知显示 —。
     * ★ 2026-11-01（用户指定文案）：车窗开(黄)/车窗关(绿)。
     */
    winText(): string {
        if (this.status.windowClosed === 1) {
            return '车窗关';
        }
        if (this.status.windowClosed === 0) {
            return '车窗开';
        }
        return '车窗—';
    }
    /** 尾箱状态（★ 2026-11-01：首页新增尾箱状态胶囊；用户指定文案「尾箱打开/尾箱关闭」）。 */
    trunkText(): string {
        if (this.status.trunkClosed === 1) {
            return '尾箱关闭';
        }
        if (this.status.trunkClosed === 0) {
            return '尾箱打开';
        }
        return '尾箱—';
    }
    /**
     * ★ 2026-11-15（用户：「车辆页空调状态也与蓝牙读取的状态对齐」）：
     * 空调三态**唯一出口** —— 帧优先（0x3D b15 bit4-5 `airConditionerStatus`，20s 内新鲜），
     * 帧判不出才吃云端 `acOn`（getStatusNow 的 ac_switch），再不行按「已熄火 ⇒ 空调关」兜底
     * （车机下电时官方接口常把 air_run_state 返回 null，照三态写 — 会与「已熄火」自相矛盾）。
     *
     * 为什么要有这个函数：以前首页空调卡按钮读 `store.status.acOn`（**纯云端**）、
     * 车况胶囊 `acText()` 读帧，于是同屏两块空调状态能互相打脸 —— 蓝牙连着、车机在推帧时
     * 云端那条 ac_switch 可能十几秒没刷新，甚至熄灭后压根不复位。
     * 现在首页胶囊、空调卡、空调二级页全部走这里，一个数。
     *
     * @returns 1 = 开 / 0 = 关 / -1 = 判不出
     */
    acOnState(): number {
        const ac: number = CarPower.acOn();
        if (ac === 0 || ac === 1) {
            return ac;
        }
        if (CarStateBle.engineOn() === 0) {
            return 0;
        }
        return -1;
    }
    /**
     * 空调状态。
     * ★ 与 H5 同一条业务规则：已熄火 = 整车下电 = 空调必然关。
     *   车机熄灭后官方接口常把 air_run_state 返回 null，若照三态写 --，
     *   会出现「已熄火」与「空调」两枚状态自相矛盾的观感。
     */
    acText(): string {
        // ★ 2026-11-15：口径收敛到 acOnState()（帧优先，帧没有才云端，再不行按熄火兜底）。
        return triText(this.acOnState(), '空调开', '空调关');
    }
    /** 车机在线。 */
    onlineText(): string {
        return triText(this.status.online, '云在线', '云端离线');
    }
    /**
     * 车端上报时刻（★ 2026-11-05 用户：「首页的时间戳文案仅保留：刷新于22:08:29
     * （车端上报时刻），其他全部删除」）。
     *
     *   现在只留 **时:分:秒** —— 日期、「· 车端数据滞后 N 分钟」、界面上的
     *   「（可能已过期）」全部去掉。取值口径不变，仍是 dataTime（车端上报时刻），
     *   不是本机拉接口的 updateAt。
     *
     * ★ fix95（保留原因，别改回去）：早先显示的是 updateAt —— **本地拉接口的时刻**。
     *   车机休眠时云端把停车前的旧帧反复重发，updateAt 永远是「刚刚」，界面写着 21:33
     *   的车况、车端数据其实是 21:23（真机实测差 10 分钟）。所以这里必须认 dataTime。
     */
    syncAtText(): string {
        const s: CarStatus = this.status;
        const dt: number = dataTimeMs(s);
        const ms: number = dt > 0 ? dt : s.updateAt;
        if (ms <= 0) {
            return '刷新于 --';
        }
        const d: Date = new Date(ms);
        const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
        return '刷新于 ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }
    /**
     * 充电中的「功率 + 剩余时间」文案（★ 2026-11-08 用户：「充电状态下在首页时间戳行
     * 显示充电功率及充电剩余时间，字体绿色、字号同时间戳、断开充电自动隐藏，
     * 文字末端与下方卡片右边源对齐」）。
     *
     *   返回 **空串 = 不在充电**（调用处直接不渲染，断开充电即自动消失）；
     *   只在 `charging === 1`（真在充电）时出字带功率 —— 与胶囊「充电中」同一口径，
     *   避免「没在充却报功率」。★ 3.06.94（对齐安卓 3.26.228）：插枪未充不再沉默，
     *   出「已插枪（未充电）」纯文字（不带功率），未知档仍不显示。
     *
     *   数据来源：chargeRate（云端 rate，整数 kW）+ chargeLeftMin（云端
     *   remainingHours/remainingMinutes 换算出的分钟）。两者都缺时退化成「充电中」，
     *   不至于让这一行凭空消失又留着用户不知所以。
     *
     * ★ 2026-11-08（用户：「文案修改为 充电剩余*小时*分钟·*KW」）：
     *   排版收敛成「剩余时间在前、功率在后、中点分隔」：
     *     充电剩余2小时34分钟·6KW / 充电剩余45分钟·6KW / 即将充满·6KW
     *   缺一路就整段不拼：只有时间 → 「充电剩余2小时34分钟」；只有功率 → 「充电6KW」；
     *   都没有 → 「充电中」。单位用大写 KW（用户给的模板写法），与前版 kW 不同是有意的。
     */
    chargeText(): string {
        const s: CarStatus = this.status;
        if (s.charging !== 1) {
            // ★ 3.06.94（对齐安卓 3.26.228）：3.15.52 把「插枪未充」并进「未充电」后
            //   枪插没插看不出来 —— 非充电态也单独报枪位。只出文字，绝不带功率
            //   （保持本函数「没在充不报功率」的既有口径）。
            if (s.chargePhase === 'gun' || (s.charging !== 1 && s.chargeGun === 1)) {
                return '已插枪（未充电）';
            }
            return '';
        }
        let time: string = '';
        if (s.chargeLeftMin > 0) {
            const h: number = Math.floor(s.chargeLeftMin / 60);
            const m: number = s.chargeLeftMin % 60;
            if (h > 0) {
                time = '充电剩余' + h + '小时' + m + '分钟';
            }
            else {
                time = '充电剩余' + m + '分钟';
            }
        }
        else if (s.chargeLeftMin === 0) {
            time = '即将充满';
        }
        let power: string = '';
        if (s.chargeRate > 0) {
            power = s.chargeRate + 'KW';
        }
        if (time.length > 0 && power.length > 0) {
            return time + '·' + power;
        }
        if (time.length > 0) {
            return time;
        }
        if (power.length > 0) {
            return '充电' + power;
        }
        return '充电中';
    }
    /** 车况年龄文案。 */
    ageText(): string {
        const sec: number = statusAgeSec(this.status);
        if (sec < 0) {
            return '尚未取到车况';
        }
        if (sec < 60) {
            return sec + ' 秒前更新';
        }
        if (sec < 3600) {
            return Math.floor(sec / 60) + ' 分钟前更新';
        }
        return Math.floor(sec / 3600) + ' 小时前更新';
    }
    /** RSSI 展示（无效显示 --）。 */
    rssiText(): string {
        if (!Number.isFinite(this.rssiFilt)) {
            return this.rssi > -100 && this.rssi < 0 ? this.rssi + ' dBm' : '--';
        }
        return Math.round(this.rssiFilt) + ' dBm';
    }
    /** 蓝牙是否已连上（用握手/通道粗判，真实连接态由守护日志给出）。 */
    linkText(): string {
        if (this.linkError.length > 0) {
            return '建链异常';
        }
        if (this.handshakeVerified) {
            return '已认证';
        }
        return this.keyReady ? '钥匙就绪' : '未就绪';
    }
    // —————————————— 交互态 ——————————————
    /** 标记某条指令开始下发。 */
    setBusy(action: string): void {
        this.busyAction = action;
    }
    /** 清空 busy。 */
    clearBusy(): void {
        this.busyAction = '';
    }
    /** 记录一次指令结局。 */
    recordOutcome(o: ControlOutcome): void {
        const head: string = o.ok ? (o.confirmed === false ? '已下发·未确认' : '成功') : '失败';
        const via: string = o.via.length > 0 ? '｜' + o.via : '';
        this.lastOutcomeText = head + via + (o.detail.length > 0 ? '｜' + o.detail : '');
        this.lastOutcomeOk = o.ok;
    }
}
/** 全局唯一状态中心。 */
export const store: AppStore = new AppStore();
