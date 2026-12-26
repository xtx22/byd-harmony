import { findCommand } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarController, ControlResult } from './CarController';
import { DkCarController } from "@normalized:N&&&entry/src/main/ets/controller/DkCarController&";
import { LegacyCarController } from "@normalized:N&&&entry/src/main/ets/controller/LegacyCarController&";
import { CloudController } from "@normalized:N&&&entry/src/main/ets/controller/CloudController&";
import { BleRuntime } from "@normalized:N&&&entry/src/main/ets/controller/BleRuntime&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { Preferences, ChannelPref } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { BydAccount } from "@normalized:N&&&entry/src/main/ets/common/BydAccount&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { CarStateBle } from "@normalized:N&&&entry/src/main/ets/proximity/CarStateBle&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
/**
 * 控车通道仲裁（★ 本轮新增：把"蓝牙还是云端"从硬二选一变成可解释的调度）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────────
 *   原来 BleDaemon.runAction 里只有一句：
 *       useBle = bleKey.isReady() && mac.length > 0
 *       useCloud = !useBle && cloud.isReady()
 *   这是**硬二选一**，有三个说不清的问题：
 *     ① 用户选了蓝牙，但蓝牙当时没连上 → 悄悄走云端，界面上还是"蓝牙直控"，
 *        事后完全看不出到底走了哪条路；
 *     ② 蓝牙"就绪"但下发失败（车机休眠/密文被拒）→ **直接判失败**，不会回落云端。
 *        而车机休眠恰恰是安卓侧日志里的高频场景；
 *     ③ 无法做对照实验。验证蓝牙链路本身是否可用时，需要能强制"只走蓝牙、别回落"，
 *        否则失败就被回落掩盖，永远不知道是链路问题还是凭据问题。
 *
 * ── 仲裁规则 ────────────────────────────────────────────────────────────────
 *   偏好 auto  ：蓝牙就绪且连上 → 走蓝牙；否则云端。蓝牙**下发失败再自动补一次云端**。
 *   偏好 ble   ：只走蓝牙。不就绪/失败就是失败，**不回落**（用于验证蓝牙链路）。
 *   偏好 cloud ：只走云端（省电、避开车机唤醒失败，官方 App 的"远程控车"就是这个路径）。
 *
 * ── 为什么"失败补云"要放在执行后而不是执行前 ────────────────────────────────
 *   蓝牙失败是**常态而非异常**：车机休眠（`2bd8` 未唤醒）、单次写被拒、密文被判无效，
 *   都只说明"这一刻没通"。若因此就让用户重试，遥控钥匙的可用性会差得离谱。
 *   而车况回执会兜住安全性：最终结论以车身反馈为准，不会出现"以为锁了其实没锁"。
 *
 * ── 留痕 ────────────────────────────────────────────────────────────────────
 *   仲裁过程全程写 Logger，且把"为什么走这条通道"带进台账 detail，
 *   历史页一眼能看出：这次是蓝牙通的、还是蓝牙不通落的云、还是用户强制锁的通道。
 */
export type ChannelId = 'ble' | 'cloud' | 'none';
export interface RouteDecision {
    /** 实际选中的通道。 */
    id: ChannelId;
    /** 人类可读名（台账/UI 用）。 */
    label: string;
    /** 为何这么选（一句话说清，不让调用方猜）。 */
    why: string;
    /** 备用通道（蓝牙失败可补发的目标）；null 表示不可回落。 */
    fallbackId: ChannelId | null;
}
export interface RouteOutcome {
    ok: boolean;
    /** 最终成功走的通道；两次都失败时为最后一次尝试的通道。 */
    id: ChannelId;
    label: string;
    detail: string;
    /** 是否发生了通道切换（用户/日志最关心的信息）。 */
    switched: boolean;
    /**
     * ★ 2026-11-19（C 改）：切换原因分类 —— 台账/UI 不再一律写"蓝牙不通降级"。
     *   rejected = 车机明确拒绝/未执行（车辆上电、遥控通道占用、白名单）；
     *   timeout  = 已下发但无 0x24E5 回执；
     *   link     = 链路不可用（未就绪/句柄失效/写入失败）——**只有这一类**才叫"蓝牙不通"。
     */
    switchKind?: 'rejected' | 'timeout' | 'link' | 'cloud2ble';
    /** 完整过程描述，直接进台账。 */
    narrative: string;
}
export class ControlChannel {
    // ★ v11（2026-10-09）：蓝牙通道从 BydBleKey（.so 占位，恒未就绪）换成
    //   DkCarController —— DK 协议真机通关路径（布防认证 + sendCtrl + 24E5 回执）。
    //
    // ★ 3.06.04（移植 3.03.57L）：蓝牙通道再按**协议族**分成两种实现：
    //   DK 新钥匙 → DkCarController（scan_dk + .so 密文）
    //   老钥匙     → LegacyCarController（scan_pwd + 手机号 uid11，纯软件 TEA）
    //   老钥匙车云端根本不下发 dk，旧实现 isReady() 恒 false ⇒ 永远走云端、
    //   蓝牙直控形同虚设（「连得上但解不开锁」就是这个原因）。
    private static bleDk: DkCarController | null = null;
    private static bleLegacy: LegacyCarController | null = null;
    private static cloud: CloudController | null = null;
    private static dk(): DkCarController {
        if (ControlChannel.bleDk === null) {
            ControlChannel.bleDk = new DkCarController();
        }
        return ControlChannel.bleDk;
    }
    private static legacy(): LegacyCarController {
        if (ControlChannel.bleLegacy === null) {
            ControlChannel.bleLegacy = new LegacyCarController();
        }
        return ControlChannel.bleLegacy;
    }
    /**
     * 当前生效的蓝牙控制器（唯一入口，所有就绪判定/提示/执行都从这里取）。
     *
     * ★ 未定族时"谁就绪用谁"：老钥匙就绪优先（它对 dk 为空是宽容的），都不就绪回 DK
     *   —— 让 DkCarController.readyHint() 的原文（"未扫码授权"）照旧显示，界面不退化。
     */
    private static bleCtrl(): CarController {
        const fam: string = Preferences.resolveKeyFamily().family;
        if (fam === 'legacy') {
            return ControlChannel.legacy();
        }
        if (fam === 'dk') {
            return ControlChannel.dk();
        }
        return ControlChannel.legacy().isReady() ? ControlChannel.legacy() : ControlChannel.dk();
    }
    /** 蓝牙通道当前是否走老钥匙协议（UI/日志用）。 */
    static bleFamily(): string {
        const fam: string = Preferences.resolveKeyFamily().family;
        if (fam.length > 0) {
            return fam;
        }
        return ControlChannel.legacy().isReady() ? 'legacy' : 'dk';
    }
    /**
     * 该动作蓝牙通道是否支持。
     * DK 与 Legacy 的支持面不同（老钥匙只放行核心码 + 可选的扩展码），
     * 路由层必须问当前生效的控制器，不能写死 DkCarController.supports()。
     */
    static bleSupports(action: CarAction): boolean {
        const fam: string = ControlChannel.bleFamily();
        return fam === 'legacy'
            ? LegacyCarController.supports(action)
            : DkCarController.supports(action);
    }
    /** 蓝牙支持面提示（台账/失败原因用，一份口径）。 */
    static bleCalibratedHint(): string {
        return ControlChannel.bleFamily() === 'legacy'
            ? '老钥匙：' + LegacyCarController.supportHint()
            : 'DK 白名单仅 ' + DkCarController.calibratedHint();
    }
    private static ctrl(id: ChannelId): CarController | null {
        if (id === 'ble') {
            return ControlChannel.bleCtrl();
        }
        if (id === 'cloud') {
            // ★ 2026-10-17：改用全局单例 —— 与 BleDaemon/状态轮询共享同一份
            //   lastStatus 缓存与限流冷却，锁车链的本地先行更新不再被别的实例打回。
            if (ControlChannel.cloud === null) {
                ControlChannel.cloud = CloudController.shared();
            }
            return ControlChannel.cloud;
        }
        return null;
    }
    /** 蓝牙"就绪" = 钥匙材料齐 + 车机已认定（MAC 已绑定）。 */
    private static bleReady(): boolean {
        const c = ControlChannel.ctrl('ble');
        if (c === null) {
            return false;
        }
        if (!c.isReady()) {
            return false;
        }
        return Preferences.bleTargetMac().length > 0;
    }
    private static cloudReady(): boolean {
        const c = ControlChannel.ctrl('cloud');
        return c !== null && c.isReady();
    }
    /** 蓝牙不可用时的原因（界面提示用，逐条列清而不是笼统说"未配置"）。 */
    static bleHint(): string {
        const c = ControlChannel.ctrl('ble');
        if (c === null) {
            return '蓝牙直控未初始化';
        }
        if (Preferences.bleTargetMac().length === 0) {
            return '蓝牙直控未配置：先绑定车机';
        }
        const fam: string = ControlChannel.bleFamily();
        const tag: string = fam === 'legacy' ? '老钥匙·' : 'DK·';
        return tag + c.readyHint();
    }
    static cloudHint(): string {
        const c = ControlChannel.ctrl('cloud');
        return c === null ? '云端未初始化' : c.readyHint();
    }
    /**
     * ★ 2026-11-19（C 改）：把蓝牙失败原因归到三类，供台账写准"到底为什么切云端"。
     *
     * 12:47 那次真因是「车机没执行（上电/遥控通道占用）+ 补偿预算 0ms 必败」，
     * 台账却写「蓝牙不通降级」——把三种完全不同的故障混成一句，复盘时必然误判。
     *
     * 判定优先级：timeout（已发出、等回执）→ rejected（车机明确拒）→ link（连不上）。
     */
    static classifyBleFail(detail: string): 'rejected' | 'timeout' | 'link' {
        const d: string = detail || '';
        if (d.indexOf('无回执') >= 0 || d.indexOf('未回执行结果帧') >= 0
            || d.indexOf('超时') >= 0 || d.indexOf('静默') >= 0) {
            return 'timeout';
        }
        if (d.indexOf('车机拒绝') >= 0 || d.indexOf('车机拒') >= 0
            || d.indexOf('拒绝执行') >= 0 || d.indexOf('未执行') >= 0
            || d.indexOf('未标定') >= 0 || d.indexOf('不支持') >= 0) {
            return 'rejected';
        }
        return 'link';
    }
    /** 台账后缀：三种措辞分开，只有 link 才叫"蓝牙不通"。 */
    static switchTag(kind?: 'rejected' | 'timeout' | 'link' | 'cloud2ble'): string {
        if (kind === 'rejected') {
            return '（车机未执行·已转云端）';
        }
        if (kind === 'timeout') {
            return '（无回执·已转云端）';
        }
        if (kind === 'link') {
            return '（蓝牙不通降级）';
        }
        if (kind === 'cloud2ble') {
            return '（云端失败·已转蓝牙）';
        }
        return '（已转云端）';
    }
    /**
     * 只做决策，不执行 —— 供 UI 在按下按钮**之前**就显示"这次会走哪条路"，
     * 免得用户点了才知道走了备用通道。
     */
    /**
     * @param lock ★ 2026-11-07（拉门自动上电，安卓 3.20.35「双向锁死」）：
     *   `'ble'` = 只走蓝牙、失败不许转云端；`'cloud'` = 只走云端、一个蓝牙帧都不试；
     *   `''`（默认）= 保持原有「按偏好决策 + auto 兜底」。
     *
     *   为什么拉门功能要单独锁：用户第三次强调「这个功能和主页按钮功能区分开，
     *   改这个功能不能影响主页按钮功能」。老车型车机不认 0x02，试一次白等 8 秒还会
     * 把 LIVE 链路掐断重连；而云端判据下若又去试蓝牙，等于选了两套判据同时开火。
     *   ⇒ 首页按钮 / 锁屏卡 / 通知 / 语音 都不传这个参数，行为完全不变。
     */
    static decide(lock: string = '', autoAway: boolean = false): RouteDecision {
        if (lock === 'ble') {
            return {
                id: 'ble',
                label: '蓝牙（拉门锁定）',
                why: '拉门功能选定「蓝牙车况」→ 只走蓝牙，失败如实记，不转云端',
                fallbackId: null,
            };
        }
        if (lock === 'cloud') {
            return {
                id: 'cloud',
                label: '云端（拉门锁定）',
                why: '拉门功能选定「云端车况」→ 只走云端，不试蓝牙',
                fallbackId: null,
            };
        }
        const pref = Preferences.channelPref();
        const bleOk = ControlChannel.bleReady();
        const cloudOk = ControlChannel.cloudReady();
        if (pref === ChannelPref.BLE) {
            // 强制蓝牙：不回落。这是"验证蓝牙链路"与"省电只走云端"的对照组。
            return {
                id: 'ble',
                label: '蓝牙（锁定）',
                why: bleOk ? '已按设置锁定蓝牙，不回落云端' : '已按设置锁定蓝牙，但蓝牙不可用 → 不会回落',
                fallbackId: null,
            };
        }
        if (pref === ChannelPref.CLOUD) {
            return {
                id: 'cloud',
                label: '云端（锁定）',
                why: '已按设置锁定云端',
                fallbackId: null,
            };
        }
        // auto
        if (bleOk) {
            // ★ v15b：蓝牙「材料就绪」+「GATT 连接活着」才走蓝牙；
            //   连接断着时走蓝牙要等重连（数秒），直接走云端更快——
            //   这就是车辆页徽标"有蓝牙显示蓝牙/无蓝牙显示云端"的路由真相。
            //
            // ★★★ 2026-11-13：判据从 `isConnected()` 换成 `isLinkUsable()`。
            //   前者只看系统回调 STATE_CONNECTED，会把「链路层连上、ATT 层没有对端」的
            //   假 LIVE 当成可用（本次真机日志 20:18:29 实证：已连接但 95s 零 ATT 应答）。
            //   一旦误判，用户点控车就要先空转 6s 等会话、再降级云端 —— 本次台账 4 次全是这样。
            //   真可用的定义见 GattProbe.isLinkUsable()：已连接 + 服务表 + 上下行特征都就位。
            if (GattProbe.getInstance().isLinkUsable()) {
                const famTag: string = ControlChannel.bleFamily() === 'legacy' ? '老钥匙' : 'DK';
                return {
                    id: 'ble',
                    label: '蓝牙',
                    why: '蓝牙已连接（' + famTag + '），优先直控',
                    // ★ 只有 auto 才允许失败补云 —— 这是"遥控钥匙该有的容错"。
                    fallbackId: cloudOk ? 'cloud' : null,
                };
            }
            if (cloudOk) {
                // ★★★ 3.06.90（用户：「自动动作优先蓝牙」）：自动·离开时，如果刚刚还连着 /
                //   正在建链 / 刚扫到本车广播，就先给蓝牙 3~5s（DkCarController 的
                //   BUDGET_AUTO_LOCK=4s 会走完建链+认证），失败再回落云端。
                //   08:34:35 那次是「建链在途 + 08:34:48 已扫到 -85dBm」却直接落云端，
                //   白白丢掉一次本可成功的蓝牙锁车。
                if (autoAway && ControlChannel.bleWorthWait()) {
                    return {
                        id: 'ble',
                        label: '蓝牙（等待重连）',
                        why: '自动·离开：' + ControlChannel.bleWaitHint() + ' → 先等蓝牙（≤4s），失败再云端',
                        fallbackId: 'cloud',
                    };
                }
                return {
                    id: 'cloud',
                    label: '云端',
                    why: '蓝牙钥匙就绪但未连接 → 走云端（比等重连更快）',
                    fallbackId: null,
                };
            }
            // 云端也不可用 → 硬着头皮走蓝牙（执行中会触发重连与自证认证）
            return {
                id: 'ble',
                label: '蓝牙',
                why: '蓝牙未连接且云端不可用 → 尝试蓝牙（将等待重连）',
                fallbackId: null,
            };
        }
        if (cloudOk) {
            const why: string = Preferences.bleTargetMac().length === 0
                ? '未绑定车机 → 走云端'
                : '蓝牙钥匙未就绪（' + ControlChannel.bleHint() + '）→ 走云端';
            return { id: 'cloud', label: '云端', why: why, fallbackId: null };
        }
        return {
            id: 'none',
            label: '无通道',
            why: ControlChannel.bleHint() + '｜' + ControlChannel.cloudHint(),
            fallbackId: null,
        };
    }
    /**
     * ★ 3.06.90：自动·离开时「值不值得先等蓝牙」。
     *
     * 三个入口（任一成立即等）：
     *   ① 有一轮建链正在途（`hasInflightConnect`）—— 车就在附近，等它出结果；
     *   ② 60s 内刚成功连过（`getLastConnOkAt`）—— 人刚走开，链路通常还能立刻回来；
     *   ③ 3s 内刚扫到本车广播（`AppState.advAgeSec`）—— 广播还在，建链有依据。
     *
     * 都不成立 ⇒ 车真不在范围里，落云端才是对的（不白等 4 秒）。
     */
    private static bleWorthWait(): boolean {
        try {
            const g = GattProbe.getInstance();
            if (g.hasInflightConnect()) {
                return true;
            }
            const okAt: number = g.getLastConnOkAt();
            if (okAt > 0 && Date.now() - okAt <= 60000) {
                return true;
            }
            const advAge: number = AppState.advAgeSec;
            if (advAge >= 0 && advAge <= 3) {
                return true;
            }
        }
        catch (e) {
            return false;
        }
        return false;
    }
    /** 「为什么值得等」一行字（写进路由 why / 台账）。 */
    private static bleWaitHint(): string {
        try {
            const g = GattProbe.getInstance();
            if (g.hasInflightConnect()) {
                return '建链在途';
            }
            const okAt: number = g.getLastConnOkAt();
            if (okAt > 0 && Date.now() - okAt <= 60000) {
                return '60s 内刚连过（' + Math.round((Date.now() - okAt) / 1000) + 's 前）';
            }
            const advAge: number = AppState.advAgeSec;
            if (advAge >= 0 && advAge <= 3) {
                return '刚扫到本车广播（' + advAge + 's 前）';
            }
        }
        catch (e) {
            return '';
        }
        return '';
    }
    /** 通道是否允许回落（UI 用来解释"为什么这次没回退"）。 */
    static canFallback(): boolean {
        return ControlChannel.decide().fallbackId !== null;
    }
    /**
     * 在指定通道上执行一条指令。
     *
     * ★ 2026-10-26：云端下发已改为**串行队列**（`CloudCmdQueue`），队列需要知道这次是
     *   手动还是自动 —— 手动不受"同动作 3 秒守卫"限制，自动（走近/离开/联动/兜底）受限。
     *   为什么不把这个参数加进 `CarController.execute`：蓝牙侧（DkCarController）用不到它，
     *   改接口会波及所有实现与调试入口；这里只对云端做一次向下转型。
     */
    private static exec(id: ChannelId, ctrl: CarController, action: CarAction, budgetMs: number, manual: boolean): Promise<ControlResult> {
        if (id === 'cloud' && ControlChannel.cloud !== null) {
            return ControlChannel.cloud.execute(action, budgetMs, manual);
        }
        return ctrl.execute(action, budgetMs);
    }
    /**
     * 执行一条指令，按仲裁结果选通道，必要时补备用通道。
     * @param bleBudgetMs 蓝牙通道等待预算（v11 三态动态预算：手动/靠近=6s、
     *                    自动锁车=4s、无信号=0.5s，由调用方按触发场景给出）。
     * @param manual 手动触发（用户点按）还是自动触发（走近/离开/联动/兜底）。
     *               透传给云端队列；缺省 true（保持既有调用点语义不变）。
     */
    static async run(action: CarAction, bleBudgetMs: number = 6000, manual: boolean = true, lock: string = '', autoAway: boolean = false): Promise<RouteOutcome> {
        const d: RouteDecision = ControlChannel.decide(lock, autoAway);
        if (d.id === 'none') {
            return { ok: false, id: 'none', label: d.label, detail: d.why, switched: false,
                narrative: '无通道：' + d.why };
        }
        // ★ fix85（用户：「加入空调控制面板，有开、关、温度设定功能」）：
        //   **开空调带温度参数时必须走云端**。
        //   DK 蓝牙控车帧 0x03 只表达「开空调」这一个动作，帧里没有温度位 ——
        //   若照旧先走蓝牙，温度会被静默丢掉：界面报「车机已执行」，车内却还是
        //   上一次的设定值，属于"假装成功"。温度只有云端 OPENAIR 的
        //   controlParamsMap（mainSettingTemp）能表达。
        //   故：带参数 → 先云端；云端失败再回落蓝牙（至少把空调开起来，并在
        //   detail 里明说"温度设定未生效"，不隐瞒）。「锁定蓝牙」偏好不绕此规则。
        if (action === 'acOn' && d.id === 'ble' && lock.length === 0
            && Preferences.channelPref() !== ChannelPref.BLE
            && BydAccount.pendingControlLen() > 0) {
            const cloudC = ControlChannel.ctrl('cloud');
            if (cloudC !== null && ControlChannel.cloudReady()) {
                const rc = await ControlChannel.exec('cloud', cloudC, action, bleBudgetMs, manual);
                if (rc.ok) {
                    Logger.add('[通道] 开空调带温度参数 → 走云端（DK 帧无温度位）：' + rc.detail);
                    // ★ 2026-11-10（用户：「只换说法：云端已受理·空调已开·温度25℃」）：
                    //   不再拼「（含温度设定）」—— 温度由台账层作为**最后一段**单独拼
                    //   （「温度25℃」，见 CmdReceipt.merge），这样它排在「空调已开」之后。
                    return {
                        ok: true, id: 'cloud', label: '云端',
                        detail: rc.detail,
                        switched: false,
                        narrative: '开空调带温度参数：DK 帧无温度位 → 走云端下发温度',
                    };
                }
                Logger.add('[通道] 云端开空调失败（' + rc.detail + '）→ 回落蓝牙（温度不生效）');
                const bleC = ControlChannel.ctrl('ble');
                if (bleC !== null && ControlChannel.bleReady()) {
                    // 云端失败时参数可能还没被 sign() 消费；蓝牙不带参数，先清掉避免污染后续指令
                    BydAccount.setPendingControlParams('');
                    const rb = await ControlChannel.exec('ble', bleC, action, bleBudgetMs, manual);
                    return {
                        ok: rb.ok, id: 'ble', label: '蓝牙',
                        detail: rb.ok
                            ? '云端失败（' + rc.detail + '）→ 已改走蓝牙开空调，温度设定未生效'
                            : '云端失败（' + rc.detail + '），蓝牙也失败：' + rb.detail,
                        switched: true,
                        switchKind: 'cloud2ble',
                        narrative: '开空调带温度参数 → 云端失败 → 回落蓝牙（不带温度）',
                    };
                }
                return {
                    ok: false, id: 'cloud', label: '云端', detail: rc.detail, switched: false,
                    narrative: '开空调带温度参数 → 云端失败，且蓝牙不可用',
                };
            }
            Logger.add('[通道] 开空调带温度参数但云端不可用 → 只能走蓝牙（温度不生效）');
            // 落到下面常规流程（d.id === 'ble'），参数清掉以免残留
            BydAccount.setPendingControlParams('');
        }
        // ★ 2026-10-27（用户：「DK未标定码0×0关车窗、DK未标定码0×9熄火这两个问题可以修复吗」）：
        //   未标定蓝牙直控码的指令（关车窗=哨兵 0、熄火=0x09 从未真机验证）不再
        //   "先试蓝牙 → 白名单拒发 → 回落云端"。旧流程功能上没问题（白名单拒绝
        //   发生在等会话之前，零时间损失），但台账/日志留下「蓝牙失败原因：DK
        //   未标定码…」—— 像出了错，实际云端执行是成功的。现在 auto 偏好下路由层
        //   直接调度云端，叙事改为「该指令蓝牙不支持 → 直走云端」。
        //   两个例外：
        //     · 「锁定蓝牙」偏好不绕 —— 那是验证蓝牙链路的对照组，如实失败才有意义；
        //     · 云端不可用时报失败原因里写清楚「蓝牙不支持 + 云端不可用」，不静默。
        // ★ 1.77（移植 qinl-car CarActionRunner 决策第 2 条）：本车已判定不支持蓝牙
        //   （BleRuntime：start/stall 连续 3 次无应答写死）→ 同样直走云端，不再试蓝牙。
        const bleUnsupported: boolean = BleRuntime.isUnsupported(action);
        if (d.id === 'ble' && lock.length === 0
            && Preferences.channelPref() !== ChannelPref.BLE
            && (!ControlChannel.bleSupports(action) || bleUnsupported)) {
            const cmdLabel: string = findCommand(action).label;
            const why: string = bleUnsupported
                ? '本车已判定不支持蓝牙（连续 3 次无应答）→ 强制走云端，不再试蓝牙'
                : cmdLabel + '未标定蓝牙直控码（' + ControlChannel.bleCalibratedHint() + '）→ 直走云端';
            const c = ControlChannel.ctrl('cloud');
            if (c !== null && ControlChannel.cloudReady()) {
                const r = await ControlChannel.exec('cloud', c, action, bleBudgetMs, manual);
                Logger.add('[通道] ' + why + ' → ' + (r.ok ? '成功' : '失败：' + r.detail));
                return {
                    ok: r.ok,
                    id: 'cloud',
                    label: '云端',
                    detail: r.ok ? (r.detail + '（' + cmdLabel + '未标定蓝牙码，直走云端）') : r.detail,
                    switched: false,
                    narrative: why,
                };
            }
            return {
                ok: false, id: 'ble', label: '蓝牙',
                detail: cmdLabel + '未标定蓝牙直控码，且云端不可用',
                switched: false,
                narrative: why + '，但云端不可用 → 失败',
            };
        }
        const first = ControlChannel.ctrl(d.id);
        if (first === null) {
            return { ok: false, id: 'none', label: d.label, detail: '通道未初始化', switched: false,
                narrative: d.label + ' 初始化失败' };
        }
        const r1 = await ControlChannel.exec(d.id, first, action, bleBudgetMs, manual);
        // ★ 1.77（qinl BleRuntime）：启动/熄火的蓝牙直发结果计入「无应答」判定 ——
        //   成功清零；「已发送·无回执」形态 +1，连续 3 次写死 unsupported（此后强制云端）。
        if (d.id === 'ble') {
            if (r1.ok) {
                BleRuntime.noteBleOk(action);
                // ★ 2026-11-08：蓝牙确认成功 ⇒ 记一笔"熄火 / 四窗已关"回执，
                //   首页电源/车窗胶囊据此在云端回写前先翻过来（见 CarStateBle）。
                CarStateBle.noteAck(action);
            }
            else {
                BleRuntime.noteBleFail(action, r1.detail);
            }
        }
        if (r1.ok) {
            return {
                ok: true, id: d.id, label: d.label, detail: r1.detail, switched: false,
                narrative: d.label + '：' + d.why,
            };
        }
        // 首选通道失败
        const fb = d.fallbackId;
        if (fb === null) {
            // 锁定通道就是不允许回落 —— 如实报失败，不偷偷换路。
            const suffix: string = d.id === 'ble' ? '（已锁定蓝牙，不回落云端）' : '';
            return {
                ok: false, id: d.id, label: d.label,
                detail: r1.detail + suffix, switched: false,
                narrative: d.label + '：' + d.why + ' → 失败：' + r1.detail + suffix,
            };
        }
        const second = ControlChannel.ctrl(fb);
        if (second === null) {
            return { ok: false, id: d.id, label: d.label, detail: r1.detail, switched: false,
                narrative: d.label + ' 失败且备用通道未初始化' };
        }
        const r2 = await ControlChannel.exec(fb, second, action, bleBudgetMs, manual);
        const narrative = d.label + '失败（' + r1.detail + '）→ 自动改走云端：' +
            (r2.ok ? '成功' : ('也失败（' + r2.detail + '）'));
        Logger.add('[通道] ' + narrative);
        return {
            ok: r2.ok,
            id: 'cloud',
            label: '云端',
            detail: r2.ok ? (r2.detail + '｜蓝牙失败原因：' + r1.detail) : r2.detail,
            switched: true,
            switchKind: ControlChannel.classifyBleFail(r1.detail),
            narrative: narrative,
        };
    }
}
