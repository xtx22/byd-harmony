import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { CmdLogStore } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import type { CmdLogEntry } from "@normalized:N&&&entry/src/main/ets/common/CmdLogStore&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { AppState } from "@normalized:N&&&entry/src/main/ets/common/AppState&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { DkAuth } from "@normalized:N&&&entry/src/main/ets/ble/DkAuth&";
import { LegacyAuth } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { BleDownlink, DownCmd } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { CarStateBle } from "@normalized:N&&&entry/src/main/ets/proximity/CarStateBle&";
import { GearProbe } from "@normalized:N&&&entry/src/main/ets/proximity/GearProbe&";
import { LockState } from "@normalized:N&&&entry/src/main/ets/proximity/LockState&";
import { WirelessCharge } from "@normalized:N&&&entry/src/main/ets/service/WirelessCharge&";
/**
 * ★★★ 2026-11-24（用户：「将安卓的微动版块移植到鸿蒙」）—— **微动（门把手按压）解锁**。
 *
 * 出处：安卓 3.26.45（卓易通里跑的那一版）「微动解锁」设置页 + 2026-11-24 23:43 诊断日志。
 * 鸿蒙 3.06.74 之前有过一版「按门把手/后备箱补解锁」，2026-11-11 被整段删除；本文件是
 * **照安卓现状重写**的一版，不复用旧代码（旧版只有 0x3D 触发，没有方案 1/2、没有遥控
 * 通道 0x10/0x43、没有掐链降级）。
 *
 * ════════════════════════════════════════════════════════════════════════
 * 一、安卓的两个方案（设置页原文，逐条对齐）
 *
 *   方案 1 · 0x28 被动（默认）
 *     · **不发 0x10**。车机在门把手被碰时会自己把 0x28 从「未就绪」跳到真实值，
 *       我们见到「未就绪 → 真实值」的迁移就按锁位发一条相反指令。
 *     · 优点：不需要进遥控通道，最省电、最不打扰车机。
 *     · 缺点：本车实测 0x23 / 0x28 的「启动态」常驻 01（2026-11-24 日志里 0x23 全程
 *       档位=01、微动=00 不变），能不能醒要看车机固件 —— 日志里本轮 5 轮订阅后
 *       一条 0x28 都没收到，所以这条路径在本车**暂时是空转**，留着等固件/车型对上。
 *
 *   方案 2 · 0x10 主动
 *     · 连接稳定 + **熄火** + 档位不在 R/D + 信号 ≥ 门槛（默认 -55dBm）⇒ 发一条 0x10
 *       点亮遥控通道；通道自己保活 2 分钟，到点发 0x43 退出。
 *     · 按压门把手时车机在 0x23 里把「微动位」置 1 ⇒ 按锁位发相反指令。
 *     · 每 15s 最多动作一次（同一次按压会连报几帧微动=1，必须只发一条指令）。
 *     · 点亮后 45s 内被车机主动掐链，累计 2 次 ⇒ 判「本车不支持 0x10」，自动落回方案 1。
 *
 * 二、动作口径（两个方案共用）
 *     锁位 = 1（已锁）→ 发 0x05 解锁
 *     锁位 = 0（未锁）→ 发 0x07 上锁；若「微动锁车后自动关车窗」开 ⇒ 1.5s 后补 0x0C
 *     锁位未知（-1）→ **不动**。宁可这次不响应，也不能在不知道车锁没锁的时候瞎发 ——
 *       一旦把「已锁」误判成「未锁」，用户碰一下门把手反而把车锁上，人被关在车外。
 *
 * 三、安全闸（缺一条都不动作）
 *     ① 微动总开关开；② **解锁方向**要求熄火（0x23 熄火位 / 0x3D 电源位，读不到按熄火）；
 *        ★ 3.06.81：**上锁方向不要求熄火**（着车停在 P/N 也能碰一下锁车），档位闸照旧；
 *     ③ 档位不在 R/D（0x23 优先，0x28 兜底）；④ 信号新鲜（≤15s）且 ≥ 门槛（仅方案 2 点亮）；
 *     ⑤ 不在 15s 静默窗内；⑥ 有活会话（DK / 老钥匙），没会话只记日志不硬发。
 *
 * 四、与安卓已知差异（必须写清，否则现场会误判成"移植失败"）
 *     · 老钥匙（legacy）**只支持动作帧**（0x05/0x07/0x0C 走 TEA 会话），状态帧订阅是
 *       so 里的另一套密封，本端没有那段代码 ⇒ 老钥匙下方案 2 不点亮、方案 1 收不到 0x28，
 *       日志会明确写「老钥匙暂不支持状态订阅」，不会静默装作在工作。
 *     · 「0x23 + 车机主动掐链」这条指纹**没有**当作按压判据。安卓靠它兜底，是因为它已经
 *       确认过"掐链只由微动引起"；本端没有逐条对照的现场证据，拿断链当开门依据，误判一次
 *       就是半夜自己把车解锁。所以只在日志里记「疑似微动掐链」，不发指令。
 *
 * ════════════════════════════════════════════════════════════════════════
 * 帧字段（iN 编号沿用安卓 3.26.22 录屏口径：i0 = 命令码本身，整帧下标 = iN + 2）：
 *   0x23 主状态：`i0=0x23 | i1 档位 | i2 新能源启动 | i3 燃油启动 | i4 车门 |
 *                i5 允许遥控行驶 | i6 不允许原因（bit3 = 刹车踩下）| i7 微动 | …`
 *        ⇒ data[3]=档位、data[4]/[5]=启动位、data[6]=车门、data[9]=微动。
 *        ⚠ `i1` 的编码与 0x28 那套**不是同一套**（本工程 3.06.65 实证：0x23 P 挡 = i1=03，
 *          0x28 是 01=P/02=R/04=D）。所以 **i1 只做日志与显示，不参与档位安全闸** ——
 *          拿一个没标定全的车挡码去判「是不是 R/D」，错了就是行驶中开门。档位闸只信 0x28。
 *        ⚠ 微动位在 i7，官方「按下值 = 1(0x01)；恒 00 = 通道没开、没人按」。
 *   0x28 辅助状态 A（≥17 字节）：`i14 = 微动`（官方按下值 = 1）。data[16] = 微动位。
 */
export class MicroSwitch {
    // ── 车控码（与安卓 CarCommands 同值）────────────────────────────────
    static readonly CMD_UNLOCK = 0x05;
    static readonly CMD_LOCK = 0x07;
    static readonly CMD_WIN_CLOSE = 0x0c;
    static readonly CMD_CHANNEL_IN = 0x10;
    static readonly CMD_CHANNEL_OUT = 0x43;
    /** ★ 2026-11-25 用户点名：「加入刹车上电选项，指令发送 0xfa」。不是 0x02，别"顺手统一"。 */
    static readonly CMD_BRAKE_POWER = 0xfa;
    /** ★ 3.06.94：上电方式=开空调时由 BleDaemon 注入（runAction acOn，只走蓝牙）。 */
    static onAcAlternative: (() => void) | null = null;
    // ── 时序（安卓设置页/日志实录）──────────────────────────────────────
    /** 遥控通道保活 2 分钟，到点发 0x43 退出。 */
    static readonly CHANNEL_HOLD_MS = 120000;
    /** 两次微动动作的最小间隔 15s（一次按压会连报多帧）。 */
    static readonly PRESS_MUTE_MS = 15000;
    /** ★ 3.06.84：判"不支持 0x10"的证据窗 —— 只有点亮后 ≤5s 的断链才算（原来 45s 太宽）。 */
    static readonly CUT_WINDOW_MS = 5000;
    /** ★ 3.06.89：连续几次「点亮 ≤5s 被掐、且 0x10 无任何受理凭据」才提示受理未知（只提示，不降级）。 */
    static readonly CUT_MAX = 3;
    /** 微动锁车后补关窗的延迟（等锁车回执落地）。 */
    static readonly WIN_DELAY_MS = 1500;
    /** 状态帧订阅：3 轮、每轮间隔 2s（对齐安卓 `interval=4` = 4×500ms；3.06.83 由 5 轮降为 3 轮）。 */
    static readonly SUB_ROUNDS = 3;
    static readonly SUB_GAP_MS = 2000;
    /** ★ 3.06.83：按压后暂停订阅写入 2s，让控车帧先走（每轮多一条 0x28 会抢写）。 */
    static readonly SUB_PAUSE_MS = 2000;
    /** ★ 3.06.87：写入撞上收链时，等重连+认证恢复的最长时间，够了就重发一次。 */
    static readonly RETRY_WAIT_MS = 8000;
    /** 0x23 帧的新鲜期：超过就不再用它的档位/熄火位。 */
    static readonly FRAME23_FRESH_MS = 20000;
    /** RSSI 新鲜期（AppState.sampleAgeSec 超过它就不点亮）。 */
    static readonly RSSI_FRESH_SEC = 15;
    /** 主动退出通道后 5s 内的断链不算"被掐"。 */
    static readonly CUT_IGNORE_MS = 5000;
    private static timer: number = 0;
    private static running: boolean = false;
    private static gen: number = -1;
    private static subDone: number = 0;
    private static nextSubAt: number = 0;
    /** ★ 3.06.89：一轮订阅正在写（一次只准一条在飞，见 ensureSubscription）。 */
    private static subInFlight: boolean = false;
    /** ★ 3.06.89：本连接是否已提示过「老钥匙不支持订阅」（每次连接只吵一次）。 */
    private static legacyLogged: boolean = false;
    /** ★ 3.06.83：按压打控车帧期间，订阅写入让路到这个时刻。 */
    private static subPauseUntil: number = 0;
    private static wasConn: boolean = false;
    private static lit: boolean = false;
    private static litAt: number = 0;
    private static holdUntil: number = 0;
    private static ignoreCutUntil: number = 0;
    private static muteUntil: number = 0;
    private static cutCount: number = 0;
    /** ★ 3.06.84：本窗口是否已拿到 0x10 的受理凭据（0x24E5 cmdEcho=0x10 code=1）。 */
    private static ch010Ok: boolean = false;
    private static ch010OkAt: number = 0;
    /** ★ 3.06.89：0x10 点亮后既没回执也没旁证 ⇒ 只标「受理未知」，不再据此降级方案。 */
    private static ch010Unknown: boolean = false;
    private static ch010UnknownAt: number = 0;
    /** 本次点亮窗内是否真的发过车控指令 —— 2026-11-25 上车实测补的判据，见 onLinkCut()。 */
    private static executedInWindow: boolean = false;
    /** 上一次被掐链的时刻（用于掐链后 3s 内不立刻重新点亮）。 */
    private static lastCutAt: number = 0;
    /** 关窗补发排队：链路在 1.5s 延迟里断了就记下来，等下次会话补发。 */
    private static pendingWinAt: number = 0;
    // ── 刹车上电（0xFA）─────────────────────────────────────────────────
    /** 0x23 i6 bit3 解出的刹车位：1 = 踩下 / 0 = 松开 / -1 = 没解出来。 */
    private static brake23: number = -1;
    private static brakeMuteUntil: number = 0;
    private static brakePowerCount: number = 0;
    // 0x23 上次解出的字段
    private static frame23At: number = 0;
    private static frame23Count: number = 0;
    private static gear23: number = -1;
    private static off23: number = -1;
    private static micro23: number = -1;
    // 0x28 就绪态（方案 1 的触发源）
    private static auxReady: boolean = false;
    private static auxSeen: number = 0;
    /** 0x28 i14 微动位上一次取值（-1 = 还没读到过）。 */
    private static auxMicro: number = -1;
    /** ★ 3.06.91：0x28 字节级详录的基线帧（每连接重建；只记录、不触发）。 */
    private static auxBase: Uint8Array | null = null;
    private static last28DiffAt: number = 0;
    private static lastEvent: string = '';
    // ── ★ 3.06.80（用户：「微动触发解锁上锁没有台账，加入操作台账」）──────────
    /** 本次按压动作的起始时刻（台账耗时用）。 */
    private static pressAt: number = 0;
    // ══════════════════════════════════════════════════════════════════
    // 生命周期
    // ══════════════════════════════════════════════════════════════════
    /** 幂等启动。由 BleDaemon 在守护启动时调用；未开任何相关开关时也只是挂一个 500ms 的空节拍。 */
    static start(): void {
        if (MicroSwitch.running) {
            return;
        }
        MicroSwitch.running = true;
        MicroSwitch.gen = -1;
        MicroSwitch.subDone = 0;
        // ★ 3.06.84 一次性迁移：旧判据（45s 证据窗 / 只看"窗内没发过指令"）把本车误标成
        //   「不支持 0x10」并落盘，导致之后连点亮都不点亮、永远看不到受理回执。
        //   升级后第一次启动清一次，让方案 2 重新跑真车验证；若真不支持，新判据会再置位。
        let schemeAfter: number = Preferences.microScheme();
        if (!Preferences.micro010ResetDone()) {
            if (Preferences.microNo010()) {
                Logger.add('[微动] 迁移：清除历史误置位「不支持 0x10」→ 恢复方案 2（0x10 主动）');
            }
            schemeAfter = 2;
            Preferences.setMicroNo010(false).then((): void => { }).catch((): void => { });
            Preferences.setMicroScheme(2).then((): void => { }).catch((): void => { });
            Preferences.setMicro010ResetDone(true).then((): void => { }).catch((): void => { });
        }
        MicroSwitch.timer = setInterval((): void => {
            try {
                MicroSwitch.tick();
            }
            catch (e) {
                Logger.add('[微动] 节拍异常：' + (e as Error).message);
            }
        }, 500);
        // 用迁移后的生效值打日志（落盘是异步的，直接再读会读到旧值，日志会写"方案=1"误导复盘）。
        Logger.add('[微动] 节拍已启动（微动=' + (Preferences.microOn() ? '开' : '关')
            + '｜方案=' + schemeAfter
            + '｜状态订阅=' + (Preferences.stateSubOn() ? '开' : '关') + '）'
            + (schemeAfter === 1
                ? '｜方案 1：触发用 0x23 微动位、不点灯；0x28 只详录不动作（待定标后开）' : ''));
    }
    static stop(): void {
        if (!MicroSwitch.running) {
            return;
        }
        MicroSwitch.running = false;
        if (MicroSwitch.timer !== 0) {
            clearInterval(MicroSwitch.timer);
            MicroSwitch.timer = 0;
        }
        MicroSwitch.lit = false;
        MicroSwitch.subDone = 0;
        Logger.add('[微动] 节拍已停止');
    }
    static isRunning(): boolean {
        return MicroSwitch.running;
    }
    /** 通道是否正点亮（UI 用）。 */
    static channelLit(): boolean {
        return MicroSwitch.lit;
    }
    /** 通道剩余保活秒数（0 = 没点亮）。 */
    static channelLeftSec(): number {
        if (!MicroSwitch.lit) {
            return 0;
        }
        const left: number = MicroSwitch.holdUntil - Date.now();
        return left > 0 ? Math.ceil(left / 1000) : 0;
    }
    /**
     * 一帧下行数据入口（由 BleDownlink 调用，data 是**整帧** A5 5A … F5 FA）。
     * 只认 0x23 / 0x28 / 0x36；其它码直接返回，零开销。
     */
    static onFrame(cmd: number, d: Uint8Array): void {
        if (!Preferences.microOn() && !Preferences.stateSubOn()) {
            return;
        }
        if (cmd === 0x23) {
            MicroSwitch.parse23(d);
        }
        else if (cmd === 0x28) {
            MicroSwitch.parse28(d);
        }
        else if (cmd === 0x36) {
            // 0x36 只做档位旁证（GearProbe 已解），这里不需要再解析。
            return;
        }
    }
    /** 主动动作一次（UI 上的"立即试一次"按钮用；同样走全部安全闸）。 */
    static pressNow(): void {
        MicroSwitch.onPress('手动');
    }
    // ══════════════════════════════════════════════════════════════════
    // 帧解析
    // ══════════════════════════════════════════════════════════════════
    private static byteAt(d: Uint8Array, idx: number): number {
        return idx >= 0 && idx < d.length ? d[idx] : -1;
    }
    /** 0x23 主状态：档位 / 熄火 / 微动位。 */
    private static parse23(d: Uint8Array): void {
        const gear: number = MicroSwitch.byteAt(d, 3);
        const ev: number = MicroSwitch.byteAt(d, 4);
        const fuel: number = MicroSwitch.byteAt(d, 5);
        const door: number = MicroSwitch.byteAt(d, 6);
        const allow: number = MicroSwitch.byteAt(d, 7);
        const reason: number = MicroSwitch.byteAt(d, 8);
        const micro: number = MicroSwitch.byteAt(d, 9);
        if (micro < 0) {
            return;
        }
        const prev: number = MicroSwitch.micro23;
        MicroSwitch.frame23At = Date.now();
        MicroSwitch.frame23Count++;
        MicroSwitch.gear23 = gear;
        MicroSwitch.off23 = (ev === 0 && fuel === 0) ? 0 : 1;
        MicroSwitch.micro23 = micro;
        if (prev >= 0 && prev !== micro) {
            Logger.add('[微动] 0x23 微动位 ' + prev + '→' + micro
                + '（i1=' + gear + '（0x23 编码，与 0x28 不同套）｜启动=' + MicroSwitch.off23
                + '｜车门=' + door + '｜允许遥控=' + allow + '｜原因=' + reason + '）');
        }
        // 微动按压（只在方案 2 生效；微动关着时下面这段不动作，但刹车沿照解不误）
        if (micro === 1 && prev !== 1) {
            // ★ 3.06.89：点亮窗内车机把微动位置 1 ⇒ 遥控通道确实在通 ⇒ 这就是「0x10 已被受理」
            //   的旁证（4 号车实测：从无 0x24E5 echo，但按压有「滴」一声且动作成功）。
            if (MicroSwitch.lit && !MicroSwitch.ch010Ok) {
                MicroSwitch.ch010Ok = true;
                MicroSwitch.ch010OkAt = Date.now();
                MicroSwitch.cutCount = 0;
                Logger.add('[微动] 0x10 点亮后收到 0x23 微动位上报 → 视为「0x10 已受理」（旁证，非 0x24E5 回执）');
            }
            // ★★★ 3.06.91（用户：「安卓方案 1 能成、鸿蒙方案 1 无反应」）：
            //   方案 1 原来只等 0x28 的 i14=1，实测该位在本车恒 0（另一台车是 FF），
            //   兜底「未就绪→真实值」又被 i14 可读短路 ⇒ 方案 1 没有任何触发源。
            //   本版把 0x23 微动位（本车唯一实证过的按压信号）也接进方案 1；
            //   方案 1 依然**不点亮 0x10**，只是不再空转。0x28 改为只记录、不动作（待定标）。
            if (Preferences.microOn()) {
                MicroSwitch.onPress(prev < 0 ? '0x23 首帧微动=1' : '0x23 微动位=1');
            }
        }
        // ★★★ 2026-11-25（刹车上电）：i6 bit3 = 0 且 i6 非 0 ⇒ 刹车踩下。
        //   只认「松开(0) → 踩下(1)」的沿：踩住不放时 0x23 每 2s 报一次 1，按沿判就不会连发。
        //   首个 0x23 帧不建立触发基线（prev = -1），避免"一连接就发现刹车正踩着"被当成新按压。
        const brake: number = MicroSwitch.brakeOf(reason);
        const prevBrake: number = MicroSwitch.brake23;
        MicroSwitch.brake23 = brake;
        if (brake === 1 && prevBrake === 0) {
            MicroSwitch.onBrakeDown('0x23 i6=0x' + MicroSwitch.hex2(reason));
        }
    }
    /**
     * 0x28 辅助状态 A：方案 1 的触发源。
     *
     * ⚠ 本端**没有任何一条 0x28 真机样本**（唐 L 历史日志 0 帧、2026-11-24 安卓日志 5 轮
     *   订阅后也是 0 帧），所以「就绪」只能按"载荷里出现了既不是 00 也不是 FF 的字节"来判。
     * 这不是拍脑袋：安卓对这一路的原话就是「从『未就绪』跳到真实值」，未就绪帧在协议里
     * 恒为 00/FF 填充。真机上如果 0x28 一到就是真实值（没有未就绪态），本判据不会触发，
     * 日志会留下每一帧原文，拿到样本后再按实际字节改（改点只有 `auxReadyOf` 一处）。
     */
    /**
     * ★★★ 3.06.91（用户：「方案 1 在鸿蒙不响应」）：**这一版 0x28 只记录、不动作**。
     *
     * 为什么先关掉动作：本车 i14 实测恒 0，而安卓方案 1 能成说明真正的按压位不是
     * （或不只是）i14。猜一个字节就开车门是拿车主的财产安全赌博，所以本版把 0x28
     * 的所有触发全部摘掉，只做**字节级详录**：首 5 帧全量 hex + 之后任何字节变化
     * 都带 `iN:旧→新` 打出来（1s 限频）。用户按压两次导日志，就能定标到底哪一位在动，
     * 3.06.92 再按实测字节开触发。
     *
     * 方案 1 的可用触发本版改由 0x23 微动位承担（见 parse23，不点亮 0x10）。
     */
    private static parse28(d: Uint8Array): void {
        MicroSwitch.auxSeen++;
        const micro: number = (d.length >= 18) ? MicroSwitch.byteAt(d, 16) : -1;
        if (micro === 0 || micro === 1) {
            MicroSwitch.auxMicro = micro;
        }
        MicroSwitch.auxReady = MicroSwitch.auxReadyOf(d);
        const now: number = Date.now();
        // ① 首 5 帧全量留证（每次连接重新计）
        if (MicroSwitch.auxSeen <= 5) {
            Logger.add('[微动][0x28详录] 第 ' + MicroSwitch.auxSeen + ' 帧 ' + MicroSwitch.payloadHex(d)
                + '（长 ' + d.length + 'B｜i14=' + micro + '｜就绪=' + MicroSwitch.auxReady + '）');
        }
        // ② 基线：帧长变了就重建，否则逐字节比对
        const base: Uint8Array | null = MicroSwitch.auxBase;
        if (base === null || base.length !== d.length) {
            MicroSwitch.auxBase = new Uint8Array(d);
            if (MicroSwitch.auxSeen > 5) {
                Logger.add('[微动][0x28详录] 重建基线（帧长变化 ' + d.length + 'B）：'
                    + MicroSwitch.payloadHex(d));
            }
            return;
        }
        const end: number = MicroSwitch.auxTail(d) ? d.length - 2 : d.length;
        const diffs: string[] = [];
        for (let i = 3; i < end; i++) {
            const a: number = base[i];
            const b: number = d[i];
            if (a !== b) {
                // 基线同步成最新值，避免同一次变化被反复报（也能看出持续态与一闪而过）
                base[i] = b;
                diffs.push('i' + (i - 2) + ':' + MicroSwitch.hex2(a) + '→' + MicroSwitch.hex2(b));
            }
        }
        if (diffs.length > 0 && (now - MicroSwitch.last28DiffAt) >= 1000) {
            MicroSwitch.last28DiffAt = now;
            Logger.add('[微动][0x28详录] 字节变化 ' + diffs.join(' ') + '｜全文 '
                + MicroSwitch.payloadHex(d));
        }
    }
    /** 0x28 帧尾是不是 F5 FA（校验尾），比对时先排掉。 */
    private static auxTail(d: Uint8Array): boolean {
        return d.length >= 2 && d[d.length - 2] === 0xf5 && d[d.length - 1] === 0xfa;
    }
    /** 0x28 是否已是"真实值"：载荷里出现非 00 / 非 FF 的字节即算。 */
    private static auxReadyOf(d: Uint8Array): boolean {
        const hasTail: boolean = d.length >= 2 && d[d.length - 2] === 0xf5 && d[d.length - 1] === 0xfa;
        const end: number = hasTail ? d.length - 2 : d.length;
        for (let i = 3; i < end; i++) {
            const b: number = d[i];
            if (b !== 0x00 && b !== 0xff) {
                return true;
            }
        }
        return false;
    }
    // ══════════════════════════════════════════════════════════════════
    // 节拍
    // ══════════════════════════════════════════════════════════════════
    private static tick(): void {
        const now: number = Date.now();
        MicroSwitch.ensureSubscription(now);
        const conn: boolean = GattProbe.isConnected();
        if (MicroSwitch.wasConn && !conn) {
            MicroSwitch.onLinkCut(now);
        }
        MicroSwitch.wasConn = conn;
        // ★ 2026-11-25 实测：车机执行完遥控通道指令后会立刻掐链（07:47 上锁 ack 后 0.25s 就断），
        //   "1.5s 后补关窗"必然撞在断链上。断链时把请求排进 pending，等下一次活会话补发一次。
        if (MicroSwitch.pendingWinAt > 0 && conn && DkAuth.hasSession()) {
            const ageSec: number = Math.round((now - MicroSwitch.pendingWinAt) / 1000);
            MicroSwitch.pendingWinAt = 0;
            if (ageSec <= 180) {
                Logger.add('[微动] 补发排队中的关窗（0x0C）：排队 ' + ageSec + 's 后链路恢复');
                MicroSwitch.sendCode(MicroSwitch.CMD_WIN_CLOSE).then((r: string): void => {
                    Logger.add('[微动] 0x0C（补发）结果：' + r);
                }).catch((e: Error): void => {
                    Logger.add('[微动] ✗ 0x0C（补发）失败：' + e.message);
                });
            }
            else {
                Logger.add('[微动] 关窗排队超过 180s（' + ageSec + 's）→ 丢弃（人早走了，关窗已无意义）');
            }
        }
        if (!Preferences.microOn()) {
            return;
        }
        if (Preferences.microScheme() !== 2 || Preferences.microNo010()) {
            return;
        }
        if (!conn || !DkAuth.hasSession()) {
            if (MicroSwitch.lit) {
                MicroSwitch.lit = false;
                Logger.add('[微动] 链路/会话没了 → 遥控通道按失效处理（不再等 0x43 回执）');
            }
            return;
        }
        if (MicroSwitch.lit) {
            if (now >= MicroSwitch.holdUntil) {
                MicroSwitch.closeChannel('保活 2 分钟到点');
            }
            return;
        }
        // 掐链后 3s 内不立刻重新点亮：实测车机掐链后 6s 就能再进，但连着点亮-掐链会让日志
        // 看起来像"通道坏了"；留 3s 做冷却，不影响下一次按压（人走到门边远不止 3s）。
        if (now - MicroSwitch.lastCutAt < 3000) {
            return;
        }
        if (!MicroSwitch.ignitionOff()) {
            return;
        }
        if (MicroSwitch.gearBlocked()) {
            return;
        }
        if (!MicroSwitch.rssiOk()) {
            return;
        }
        if (!(AppState.proximity === '靠近' || WirelessCharge.justPickedUp())) {
            return;
        }
        MicroSwitch.openChannel(WirelessCharge.justPickedUp() ? '刚离车（无线充电断开）' : '判近 + 信号达门槛');
    }
    /**
     * 状态帧订阅（0x23 / 0x32 / 0x36 / 0x28，0x28 自 3.06.82 起恒定订阅＝档位主源）。
     * 每条连接只投 3 轮（3.06.83 由 5 轮降为 3 轮），之后不再打扰车机；换连接代数（gen）才重来。
     * 按压后的 2s 内暂停投帧，控车帧优先（见 subPauseUntil）。
     */
    private static ensureSubscription(now: number): void {
        const gen: number = GattProbe.getConnectionGen();
        if (gen !== MicroSwitch.gen) {
            // ★ 2026-11-25 实测：车机掐链后 6s 内就自动重连，断链窗口比 500ms 节拍还短，
            //   光靠"看到 isConnected=false"会漏记。连接代数变了本身就是"换过链路"的铁证，
            //   所以在这里补一次掐链判定（onLinkCut 内部会按 executedInWindow / 45s 窗自己过滤）。
            if (MicroSwitch.gen >= 0 && MicroSwitch.lit) {
                MicroSwitch.onLinkCut(now);
            }
            MicroSwitch.gen = gen;
            MicroSwitch.subDone = 0;
            MicroSwitch.subInFlight = false;
            MicroSwitch.legacyLogged = false;
            MicroSwitch.nextSubAt = now;
            MicroSwitch.lit = false;
            MicroSwitch.micro23 = -1;
            MicroSwitch.auxReady = false;
            MicroSwitch.auxSeen = 0;
            MicroSwitch.auxBase = null;
            MicroSwitch.last28DiffAt = 0;
            MicroSwitch.frame23Count = 0;
            MicroSwitch.auxMicro = -1;
            MicroSwitch.brake23 = -1;
        }
        if (!Preferences.stateSubOn()) {
            return;
        }
        // ★ 3.06.89：老钥匙明确提示一次就停，不再每 2s 试一轮（1 号车整晚日志里 0 帧，
        //   连「微动不可用」的原因都没写，用户只能看到"不响应"）。
        if (Preferences.keyFamily() !== 'dk') {
            if (!MicroSwitch.legacyLogged) {
                MicroSwitch.legacyLogged = true;
                MicroSwitch.subDone = MicroSwitch.SUB_ROUNDS;
                Logger.add('[状态订阅] 本车为老钥匙（legacy，扫码认证）→ 无法订阅 0x23/0x28（密封由车厂 so 生成），'
                    + '微动不可用，需 DK 钥匙车型');
            }
            return;
        }
        if (MicroSwitch.subDone >= MicroSwitch.SUB_ROUNDS) {
            return;
        }
        if (!GattProbe.isConnected() || !DkAuth.hasSession()) {
            return;
        }
        // ★ 3.06.89：**串行化** —— 一轮没写完之前不再起第二轮。
        //   3.06.88 实测 21:51:46 / 21:51:51 两次 `订阅帧写入失败：Operation failed. Please call the
        //   interface only after the previous callback has been completed.`，并出现「第 4/3 轮完成」；
        //   原因是每轮 4 条订阅之间只隔 120ms、轮间 2s 又太短，回调没回来就写了下一帧。
        if (MicroSwitch.subInFlight) {
            return;
        }
        // ★ 3.06.83：按压后的 2s 内不投订阅帧 —— 微动是一次"人对车"的动作，控车帧优先走。
        if (now < MicroSwitch.subPauseUntil) {
            return;
        }
        if (now < MicroSwitch.nextSubAt) {
            return;
        }
        MicroSwitch.nextSubAt = now + MicroSwitch.SUB_GAP_MS;
        MicroSwitch.subInFlight = true;
        MicroSwitch.subRound().then((ok: boolean): void => {
            MicroSwitch.subInFlight = false;
            if (ok) {
                // 钳死上限：即使并发/重入也不允许出现「第 4/3 轮」
                MicroSwitch.subDone = Math.min(MicroSwitch.subDone + 1, MicroSwitch.SUB_ROUNDS);
                Logger.add('[状态订阅] 第 ' + MicroSwitch.subDone + '/' + MicroSwitch.SUB_ROUNDS + ' 轮完成');
            }
            else {
                MicroSwitch.subDone = MicroSwitch.SUB_ROUNDS;
            }
        }).catch((e: Error): void => {
            // ★ 3.06.89：写失败**不再永久放弃**（旧代码把 subDone 直接顶到上限，一次抖动就整连接不订阅）。
            //   这里只把下一轮推后 2s，等回调/链路恢复后继续。
            MicroSwitch.subInFlight = false;
            MicroSwitch.nextSubAt = Date.now() + MicroSwitch.SUB_GAP_MS;
            Logger.add('[状态订阅] 轮次异常（2s 后重试）：' + e.message);
        });
    }
    private static async subRound(): Promise<boolean> {
        const dev = GattProbe.getDevice();
        const sc = GattProbe.getSendChar();
        if (dev === null || sc === null || !DkAuth.hasSession()) {
            return false;
        }
        if (Preferences.keyFamily() !== 'dk') {
            Logger.add('[状态订阅] 老钥匙（legacy）暂不支持状态订阅：'
                + '0x23/0x28 的密封由车厂 so 生成，本端只移植了 TEA 车控帧 ⇒ 方案 2 不点亮、方案 1 空转');
            return false;
        }
        // ★ 3.06.82（用户：「目前能识别档位了吗 → 加」）：
        //   0x28 **恒定订阅**。原来只在「开微动 + 方案 1」时才追加 0x28，
        //   而本机设的是方案 2 ⇒ 从来没订阅过 0x28 ⇒ 本车 0x28 恒 0 帧 ⇒ 档位恒未知
        //   ⇒ `gearBlocked()` 恒 false（R/D 闸等于不存在）。
        //   0x28 既是档位主源（GearProbe），也是方案 1 的触发源；方案 2 下多这一路只多
        //   2~2.5Hz 只读状态帧，不改任何控车行为。
        const cmds: number[] = [0x23, 0x32, 0x36, 0x28];
        for (let i = 0; i < cmds.length; i++) {
            await DkAuth.sendSubscribeNoWait(dev, sc, cmds[i]);
            // ★ 3.06.89：条间距 120ms → 260ms。GATT 写是「上一次回调没回就不许再写」，
            //   120ms 在信号差时不够（3.06.88 实测报 `call the interface only after the previous
            //   callback has been completed`），这里给足回调时间。
            await MicroSwitch.sleep(260);
        }
        return true;
    }
    // ══════════════════════════════════════════════════════════════════
    // 遥控通道（方案 2）
    // ══════════════════════════════════════════════════════════════════
    private static openChannel(why: string): void {
        const dev = GattProbe.getDevice();
        const sc = GattProbe.getSendChar();
        if (dev === null || sc === null) {
            return;
        }
        MicroSwitch.lit = true;
        MicroSwitch.litAt = Date.now();
        MicroSwitch.holdUntil = MicroSwitch.litAt + MicroSwitch.CHANNEL_HOLD_MS;
        MicroSwitch.executedInWindow = false;
        // ★ 3.06.84：每个点亮窗口重新核一次 0x10 受理凭据。
        MicroSwitch.ch010Ok = false;
        MicroSwitch.ch010Unknown = false;
        const base: number = BleDownlink.rxCursor();
        Logger.add('[微动] ★ 点亮遥控通道（0x10）：' + why + '｜信号=' + MicroSwitch.rssiText()
            + '｜保活 ' + Math.round(MicroSwitch.CHANNEL_HOLD_MS / 1000) + 's');
        DkAuth.sendCtrlNoWait(dev, sc, MicroSwitch.CMD_CHANNEL_IN).then((): void => {
            Logger.add('[微动] 0x10 已写入（不等回执，安卓同口径 confirm=false）');
            MicroSwitch.watch010(base);
        }).catch((e: Error): void => {
            MicroSwitch.lit = false;
            Logger.add('[微动] ✗ 0x10 写入失败：' + e.message);
        });
    }
    private static closeChannel(why: string): void {
        const dev = GattProbe.getDevice();
        const sc = GattProbe.getSendChar();
        MicroSwitch.lit = false;
        MicroSwitch.executedInWindow = false;
        MicroSwitch.ignoreCutUntil = Date.now() + MicroSwitch.CUT_IGNORE_MS;
        if (dev === null || sc === null) {
            return;
        }
        Logger.add('[微动] 退出遥控通道（0x43）：' + why);
        DkAuth.sendCtrlNoWait(dev, sc, MicroSwitch.CMD_CHANNEL_OUT).then((): void => {
            Logger.add('[微动] 0x43 已写入');
        }).catch((e: Error): void => {
            Logger.add('[微动] 0x43 写入失败（不影响下次连接）：' + e.message);
        });
    }
    /**
     * ★ 3.06.84（用户：「提示本车不支持 0x10，其实上版已真车实测成功」）：
     *   点亮后盯 3s 的 **0x10 受理凭据** —— `0x24E5 cmdEcho=0x10 code=1`。
     *   拿到就是"车机认这条 0x10"的铁证：本窗口之后的任何断链都按正常收链，不算"不支持"。
     *   同时若历史误判还落着（micro_no_010=true），直接复位并恢复方案 2 —— 车已经用回执证明了。
     */
    private static watch010(base: number): void {
        let cursor: number = base;
        const t0: number = Date.now();
        const step = (): void => {
            const f = BleDownlink.frameAfter(DownCmd.CTRL, cursor);
            if (f !== null && f.raw.length >= 16) {
                const seq: number = f.seq === undefined ? 0 : f.seq;
                cursor = seq > 0 ? seq : (cursor + 1);
                const echo: number = parseInt(f.raw.substring(8, 10), 16);
                const res: number = parseInt(f.raw.substring(10, 12), 16);
                if (echo === 0x10 && res === 1) {
                    MicroSwitch.ch010Ok = true;
                    MicroSwitch.ch010OkAt = Date.now();
                    MicroSwitch.cutCount = 0;
                    Logger.add('[微动] 0x10 受理凭据到手（0x24E5 cmdEcho=0x10 code=1，'
                        + (Date.now() - t0) + 'ms）→ 本窗口断链不再计「不支持 0x10」');
                    if (Preferences.microNo010()) {
                        Preferences.setMicroNo010(false).then((): void => { }).catch((): void => { });
                        Preferences.setMicroScheme(2).then((): void => { }).catch((): void => { });
                        Logger.add('[微动] ★★ 实测 0x10 被车机受理 → 清除历史误判「本车不支持 0x10」，已恢复方案 2（0x10 主动）');
                    }
                    return;
                }
            }
            if (Date.now() - t0 < 3000) {
                setTimeout(step, 150);
            }
        };
        setTimeout(step, 150);
    }
    /** 断链处理：只有「点亮 ≤5s + 本窗 0x10 无受理凭据 + 本窗没发过控车帧」的断链才算证据。 */
    private static onLinkCut(now: number): void {
        const wasLit: boolean = MicroSwitch.lit;
        MicroSwitch.lit = false;
        if (!wasLit || now < MicroSwitch.ignoreCutUntil) {
            return;
        }
        MicroSwitch.lastCutAt = now;
        const ageMs: number = now - MicroSwitch.litAt;
        // ★★★ 2026-11-25 上车实测修正（原来这条判据是错的，会把正常车当"不支持 0x10"）：
        //   07:47 那次上锁 0x07 在 07:48.029 拿到 code=1 回执，07:48.280 —— **0.25s 后**车机就掐了链。
        //   也就是说：**车机执行完遥控通道指令就会掐链**，这是正常口径，不是"点亮即掐链"。
        //   旧逻辑只看"45s 内断链"，两次正常按压就会把用户的车误标成"不支持 0x10"并锁死方案 2。
        //   现在只有**本次点亮窗内一条指令都没发过**的断链才算证据。
        //
        // ★★★ 3.06.84（用户：「提示本车不支持 0x10，其实上版已真车实测成功」）：
        //   3.06.82 日志里 01:27:15 的 0x10 明明拿到 `A55A24E5100100...` code=1 回执，
        //   01:27:18 / 01:27:23 两次断链却仍被记成"点亮即掐链"→ 误置位并永久落回方案 1。
        //   加了两道闸：①本窗口一旦有 0x10 受理凭据，断链一律不计；②证据窗收紧到 5s。
        if (MicroSwitch.ch010Ok) {
            MicroSwitch.cutCount = 0;
            Logger.add('[微动] 断链（点亮 ' + Math.round(ageMs / 1000)
                + 's）但本窗口 0x10 已获受理（凭据 ' + Math.round((now - MicroSwitch.ch010OkAt) / 1000)
                + 's 前）→ 正常收链，不计「不支持 0x10」');
            return;
        }
        if (MicroSwitch.executedInWindow) {
            Logger.add('[微动] 执行后掐链（点亮 ' + Math.round(ageMs / 1000)
                + 's，本次窗内已发过指令）→ 正常口径，不计入"不支持 0x10"');
            MicroSwitch.cutCount = 0;
            return;
        }
        if (ageMs > MicroSwitch.CUT_WINDOW_MS) {
            MicroSwitch.cutCount = 0;
            Logger.add('[微动] 通道点亮 ' + Math.round(ageMs / 1000) + 's 后断链（超出 5s 证据窗，不计）');
            return;
        }
        MicroSwitch.cutCount++;
        Logger.add('[微动] ✗ 点亮 ' + Math.round(ageMs / 1000) + 's 后被车机主动掐链、本窗 0x10 无受理凭据、也没发过指令（第 '
            + MicroSwitch.cutCount + '/' + MicroSwitch.CUT_MAX + ' 次）');
        if (MicroSwitch.cutCount >= MicroSwitch.CUT_MAX) {
            MicroSwitch.cutCount = 0;
            // ★★★ 3.06.89（用户：「提示本车不支持 0x10，其实上版已真车实测成功」）：
            //   **彻底取消自动降级**。0x28 的 i14 在本机 / 2 / 4 / 5 号车实测恒为 0，
            //   方案 1 根本没有触发源 —— 从方案 2 降到方案 1 = 微动从此永不响应，
            //   而 0x10 只是「遥控通道」，本车 0x23 微动位并不依赖它（21:21 退出通道后 0x23 照常上报）。
            //   所以这里只记「受理未知」，方案仍留 2，继续用真实按压验证。
            MicroSwitch.ch010Unknown = true;
            MicroSwitch.ch010UnknownAt = Date.now();
            Logger.add('[微动] ★ 连续 ' + MicroSwitch.CUT_MAX
                + ' 次「点亮 ≤5s 被掐且 0x10 无回执」→ 记「0x10 受理未知」（**不降级方案 1**：0x28 i14 实测恒 0，降级等于不触发）');
        }
    }
    // ══════════════════════════════════════════════════════════════════
    // 按压 → 动作
    // ══════════════════════════════════════════════════════════════════
    private static onPress(src: string): void {
        const now: number = Date.now();
        if (now < MicroSwitch.muteUntil) {
            const left: number = Math.ceil((MicroSwitch.muteUntil - now) / 1000);
            Logger.add('[微动] 按压（' + src + '）落在 15s 静默窗内（剩 ' + left + 's）→ 不重复动作');
            return;
        }
        // ★ 3.06.81（用户：「微动锁车必须要熄火吗？如果有，就取消微动锁车的熄火限制」）：
        //   熄火闸只对**解锁**方向有意义（熄火态开门才算"走近上车"，也防行驶中误开门）；
        //   **上锁**不再要求熄火 —— 车还着着、人下车碰一下把手也要能锁上。
        //   ⚠ 档位闸（R/D）与锁位已知闸照旧保留：行驶中档位在 R/D 仍一律不动，
        //     所以这不是"行驶中随便上锁"，只是"着车但停车（P/N）时允许锁"。
        // ★★★ 3.06.89（用户：「解锁上锁方向判错」→ 方向判定换源）：
        //   旧版用 `LockState.flag()` 判方向，而它在连接期间不看帧龄 —— 本机 21:50 那次用的是
        //   **1833 秒前**的 0x3D；5 号车则出现车已解锁却发 0x05。方向错 = 把车主锁在车外。
        //   现在只用 `flagForDirection()`：60s 内的帧 → 我方 10 分钟内的指令 → 10 分钟内的云端；
        //   三源全过期就**不动作**（不写台账，只留日志），宁可漏一次。
        const locked: number = LockState.flagForDirection();
        if (locked < 0) {
            Logger.add('[微动] 按压（' + src + '）但没有任何新鲜锁位（' + LockState.dirSourceText()
                + '）→ 不动。宁可漏一次，也不能拿半小时前的锁位判方向');
            return;
        }
        const unlocking: boolean = locked === 1;
        if (unlocking && !MicroSwitch.ignitionOff()) {
            Logger.add('[微动] 按压（' + src + '）→ 本次是解锁，但车未熄火 → 不动（防止行驶中误开门）');
            return;
        }
        if (!unlocking && !MicroSwitch.ignitionOff()) {
            Logger.add('[微动] 按压（' + src + '）→ 本次是上锁，车未熄火也不拦（3.06.81 起取消锁车方向的熄火限制）');
        }
        if (MicroSwitch.gearBlocked()) {
            Logger.add('[微动] 按压（' + src + '）但档位在 R/D（' + MicroSwitch.gearName(MicroSwitch.currentGear())
                + '）→ 不动');
            return;
        }
        MicroSwitch.muteUntil = now + MicroSwitch.PRESS_MUTE_MS;
        MicroSwitch.executedInWindow = true;
        MicroSwitch.pressAt = now;
        // ★ 3.06.83：按压后的 2s 内不给车机投订阅帧，先把控车帧写进去。
        MicroSwitch.subPauseUntil = now + MicroSwitch.SUB_PAUSE_MS;
        const code: number = unlocking ? MicroSwitch.CMD_UNLOCK : MicroSwitch.CMD_LOCK;
        MicroSwitch.lastEvent = (locked === 1 ? '解锁' : '上锁') + '·' + src;
        Logger.add('[微动] ★ 按压（' + src + '）→ 锁位=' + (locked === 1 ? '已锁' : '未锁')
            + '（' + LockState.dirSourceText() + '）→ 发 0x' + MicroSwitch.hex2(code)
            + '（15s 内不再重复）');
        // ★★★ 3.06.86（用户：「微动执行上锁解锁，不复核，直发」）：
        //   锁/解锁彻底改成「直发」—— 只保证帧写进 GATT，**不盯回执、不按锁位复核**。
        //   口径：写成功即台账记成功（绿），耗时记下发耗时（几十 ms）；
        //         写失败才是失败（红），detail 带底层报错原文。
        //   原因：车机执行微动指令后常在同一秒掐链（3.06.82 实测 01:26:31），回执与后续 0x3D 锁位帧
        //   都可能拿不到；之前"迟到回执 + 6s 锁位复核"两次兜底，反而把已经成功的动作写成
        //   "未确认"或"仍为未锁"，还让用户以为动作耗时 6 秒。直发最稳，也最快。
        const costBase: number = now;
        MicroSwitch.sendWithRetry(code, 1).then((r: string): void => {
            const sendCost: number = Date.now() - costBase;
            Logger.add('[微动] 0x' + MicroSwitch.hex2(code) + ' 结果：' + r + '（下发 ' + sendCost + 'ms，直发不复核）');
            // ★ 3.06.89：写成功就记下"我方期望的新锁位"，供下一次按压判方向（帧可能几十秒后才回）。
            if (r.indexOf('已下发') >= 0 || r.indexOf('执行成功') >= 0) {
                LockState.noteSent(unlocking ? 0 : 1, now);
            }
            MicroSwitch.logPress(code, src, r, sendCost);
        }).catch((e: Error): void => {
            Logger.add('[微动] ✗ 0x' + MicroSwitch.hex2(code) + ' 失败：' + e.message);
            MicroSwitch.logPress(code, src, '失败：' + e.message, Date.now() - costBase);
        });
        if (locked === 0 && Preferences.microAutoWin()) {
            setTimeout((): void => {
                if (!GattProbe.isConnected() || !DkAuth.hasSession()) {
                    MicroSwitch.pendingWinAt = Date.now();
                    Logger.add('[微动] 1.5s 后链路已断（车机执行完就掐链）→ 关窗排队，等下次会话补发');
                    return;
                }
                Logger.add('[微动] 锁车后 ' + MicroSwitch.WIN_DELAY_MS + 'ms 补发关窗（0x0C）');
                MicroSwitch.sendCode(MicroSwitch.CMD_WIN_CLOSE).then((r: string): void => {
                    Logger.add('[微动] 0x0C 结果：' + r);
                }).catch((e: Error): void => {
                    Logger.add('[微动] ✗ 0x0C 失败：' + e.message);
                });
            }, MicroSwitch.WIN_DELAY_MS);
        }
    }
    /**
     * ★ 3.06.80（用户：「微动触发解锁上锁没有台账，加入操作台账」）：
     *   每一次微动触发都写一条控车台账 —— 微动走的是 **DkAuth 直发**，不经过 `BleDaemon.runAction`，
     *   所以此前只在 app.log 里留痕、台账页看不到（用户就是照台账复盘，看不到会以为"动作没发生"）。
     *
     *   口径对齐手动控车：trigger 记为「微动」，channel 固定「蓝牙」（微动只走直连，从不回落云端），
     *   detail 里带触发来源（门把手/0x28）、指令码与车机回执原文。
     *
     * @returns 写入的台账 ts（0 = 没写），供无回执复核时回填同一条。
     */
    private static logPress(code: number, src: string, result: string, sendCost: number): number {
        try {
            const isUnlock: boolean = code === MicroSwitch.CMD_UNLOCK;
            const ts: number = Date.now();
            // ★ 3.06.86：直发口径 —— 「已下发」就是成功（绿），不再有"未确认"这一档。
            const ok: boolean = result.indexOf('执行成功') >= 0 || result.indexOf('已下发') >= 0;
            const uncertain: boolean = false;
            /**
             * ★ 3.06.88（用户指定格式）：台账第二行只留一句话：「微动·解锁·已下发」。
             *   · 正常直发 → `已下发`
             *   · 撞收链后重发成功 → `已下发(重发：撞收链)`
             *   · 失败 → `失败(原因短语)`，原因取底层报错的第一段（如「车控帧写入失败」）
             */
            let note: string = '';
            if (ok) {
                note = result.indexOf('重发') >= 0 ? '已下发(重发：撞收链)' : '已下发';
            }
            else {
                let rest: string = result;
                const f: number = rest.indexOf('失败：');
                if (f >= 0) {
                    rest = rest.substring(f + 3);
                }
                const a: number = rest.indexOf('：');
                if (a > 0) {
                    rest = rest.substring(0, a);
                }
                const b: number = rest.indexOf('（');
                if (b > 0) {
                    rest = rest.substring(0, b);
                }
                note = '失败(' + rest + ')';
            }
            const entry: CmdLogEntry = {
                ts: ts,
                action: isUnlock ? 'unlock' : 'lock',
                label: isUnlock ? '解锁' : '上锁',
                trigger: '微动',
                channel: '蓝牙',
                ok: ok,
                uncertain: uncertain,
                // detail 仍写全（app.log / 导出复盘用），界面第二行只看 note
                detail: '碰门把手（' + src + '）· 0x' + MicroSwitch.hex2(code) + ' · ' + result,
                note: note,
                costMs: sendCost > 0 ? sendCost : 0,
            };
            CmdLogStore.add(entry);
            return ts;
        }
        catch (e) {
            Logger.add('[微动] 台账写入失败：' + (e as Error).message);
            return 0;
        }
    }
    /**
     * ★ 3.06.87（用户：「02:20:20 上锁成功，提示失败」）：
     *   实测：写 0x07 的同一秒车机掐链（`DK 会话被清除` + `GATT ✗ 断开`），
     *   GATT 写回调报 `Operation failed. Remote device has an error.`，
     *   但**帧已经送达**（车确实锁了）。这类"写入撞上收链"不是真失败。
     *
     *   处理：只在**链路类错误**上重试一次 —— 等重连+DK 认证恢复（最长 8s）后重发；
     *   重发成功就在台账里记成功（detail 标「重发」）。0x05/0x07 都是幂等指令，
     *   重发不会把已锁的车解锁，最坏是重复锁一次。
     *   非链路类错误（无会话、老钥匙未认证）不重试，照实记失败。
     */
    private static async sendWithRetry(code: number, attempt: number): Promise<string> {
        const r: string = await MicroSwitch.sendFast(code);
        if (attempt >= 2 || r.indexOf('失败') < 0) {
            return r;
        }
        if (!MicroSwitch.isLinkRace(r)) {
            return r;
        }
        Logger.add('[微动] 首次写 0x' + MicroSwitch.hex2(code) + ' 撞上收链（' + r + '）→ 等重连后重发一次');
        const ready: boolean = await MicroSwitch.waitLink(MicroSwitch.RETRY_WAIT_MS);
        if (!ready) {
            Logger.add('[微动] 重发前链路/会话仍未恢复（等满 ' + MicroSwitch.RETRY_WAIT_MS + 'ms）→ 按失败记');
            return r;
        }
        const r2: string = await MicroSwitch.sendWithRetry(code, attempt + 1);
        if (r2.indexOf('失败') >= 0) {
            return r2;
        }
        return r2 + '（重发：首次写入撞收链）';
    }
    /** 只有"链路层"失败值得重发一次；会话缺失/无连接不算（说明车机不在）。 */
    private static isLinkRace(r: string): boolean {
        const low: string = r.toLowerCase();
        return low.indexOf('remote device has an error') >= 0
            || low.indexOf('gatt') >= 0
            || low.indexOf('operation failed') >= 0
            // ★ 3.06.89：台账里出现过 3 次 `The connection is not established.（611ms）` ——
            //   这类也是"写的时候链路刚好没了"，与撞收链同性质，同样值得等重连后补一次。
            || low.indexOf('not be established') >= 0;
    }
    /** 轮询等链路 + DK 会话同时就绪。 */
    private static async waitLink(maxMs: number): Promise<boolean> {
        const t0: number = Date.now();
        while (Date.now() - t0 < maxMs) {
            if (GattProbe.isConnected() && DkAuth.hasSession()) {
                return true;
            }
            await new Promise<void>((resolve: (v: void) => void): void => {
                setTimeout((): void => resolve(), 600);
            });
        }
        return GattProbe.isConnected() && DkAuth.hasSession();
    }
    /**
     * ★ 3.06.83：**写帧即返回**，不等 0x24E5。
     *
     * 车机执行微动指令后常在 1s 内掐链，3s 回执窗注定白等（既判成失败又拖慢手感）。
     * 这里只保证"帧真的写进 GATT"，成功返回 `已下发（未等回执，counter=N）`。
     * 老钥匙（legacy）仍走原来的同步回执路径 —— 它的车控帧走另一套密封，不在此列。
     */
    private static async sendFast(code: number): Promise<string> {
        const dev = GattProbe.getDevice();
        const sc = GattProbe.getSendChar();
        if (dev === null || sc === null || !GattProbe.isConnected()) {
            return '无连接（链路已断）';
        }
        if (Preferences.keyFamily() === 'legacy') {
            if (!LegacyAuth.hasSession()) {
                return '老钥匙无会话（需先认证）';
            }
            try {
                return await LegacyAuth.sendCtrl(dev, sc, code);
            }
            catch (e) {
                return '失败：' + (e as Error).message;
            }
        }
        if (!DkAuth.hasSession()) {
            return 'DK 无会话（需先认证）';
        }
        try {
            const counter: number = await DkAuth.sendCtrlNoWait(dev, sc, code);
            return '已下发（未等回执，counter=' + counter + '）';
        }
        catch (e) {
            return '失败：' + (e as Error).message;
        }
    }
    private static async sendCode(code: number): Promise<string> {
        const dev = GattProbe.getDevice();
        const sc = GattProbe.getSendChar();
        if (dev === null || sc === null || !GattProbe.isConnected()) {
            return '无连接（链路已断）';
        }
        if (Preferences.keyFamily() === 'legacy') {
            if (!LegacyAuth.hasSession()) {
                return '老钥匙无会话（需先认证）';
            }
            try {
                return await LegacyAuth.sendCtrl(dev, sc, code);
            }
            catch (e) {
                return '失败：' + (e as Error).message;
            }
        }
        if (!DkAuth.hasSession()) {
            return 'DK 无会话（需先认证）';
        }
        try {
            return await DkAuth.sendCtrl(dev, sc, code);
        }
        catch (e) {
            return '失败：' + (e as Error).message;
        }
    }
    // ══════════════════════════════════════════════════════════════════
    // 刹车上电（0xFA）
    // ══════════════════════════════════════════════════════════════════
    /**
     * 0x23 i6（不允许原因）bit3 解刹车位。
     * 安卓原话（3.26.46 dex）：`刹车 = i6 bit3 = 0`、`刹车踩下（i6 bit3 = 0，i6=0x%02X）`。
     * ⚠ i6 == 0 时整个字段"没有任何原因"，bit3 天然是 0 —— 那不是"踩着刹车"，
     *   是"车况没给原因"。所以 i6 为 0 一律判未知，宁可不动作也不能凭空上电。
     */
    private static brakeOf(reason: number): number {
        if (reason <= 0) {
            return -1;
        }
        return (reason & 0x08) === 0 ? 1 : 0;
    }
    /**
     * 刹车「松开 → 踩下」沿：发 0xFA 给车上电。
     *
     * 安全闸（每条都会写日志，现场看不到动作时先看日志说了什么）：
     *   ① 开关开；② 状态帧订阅开（否则根本没有 0x23，判不了刹车）；
     *   ③ 车没上电（0x23 启动位=0 / 0x3D 电源位=0）；④ 档位不在 R/D；
     *   ⑤ 有活会话；⑥ 20s 静默窗（连踩两脚不连发两帧）。
     */
    private static onBrakeDown(src: string): void {
        if (!Preferences.brakePowerOn()) {
            return;
        }
        const now: number = Date.now();
        if (now < MicroSwitch.brakeMuteUntil) {
            Logger.add('[刹车上电] 刹车再次踩下但落在 20s 静默窗内（剩 '
                + Math.ceil((MicroSwitch.brakeMuteUntil - now) / 1000) + 's）→ 不重复发 0xFA');
            return;
        }
        if (!Preferences.stateSubOn()) {
            Logger.add('[刹车上电] 状态帧订阅关着 → 收不到 0x23，判不了刹车（先打开订阅）');
            return;
        }
        if (MicroSwitch.off23 === 1 || CarStateBle.engineOn() === 1) {
            Logger.add('[刹车上电] 刹车踩下但车已上电/未熄火 → 不补 0xFA');
            return;
        }
        if (MicroSwitch.gearBlocked()) {
            Logger.add('[刹车上电] 刹车踩下但档位在 R/D（'
                + MicroSwitch.gearName(MicroSwitch.currentGear()) + '）→ 不上电');
            return;
        }
        if (!GattProbe.isConnected() || (!DkAuth.hasSession() && !LegacyAuth.hasSession())) {
            Logger.add('[刹车上电] 刹车踩下但蓝牙会话没就绪 → 本次不发（按指令只走蓝牙，不回落云端）');
            return;
        }
        MicroSwitch.brakeMuteUntil = now + 20000;
        // ★ 3.06.94（对齐安卓 3.26.262）：刹车上电共用同一个「上电方式」二选一 ——
        //   开空调档走注入的 acOn 链（蓝牙 0x03），不上电档维持本工程用户点名的 0xFA
        //   （2026-11-25 口径：不是 0x02，别"顺手统一"—— 3.26.262 统一的是方式选择，
        //   没有要求改 0xFA 这条本车实测标定的上电位）。
        if (Preferences.get('door_start_cmd', 'power') === 'ac_on') {
            const fn: (() => void) | null = MicroSwitch.onAcAlternative;
            if (fn !== null) {
                Logger.add('[刹车上电] 上电方式=开空调 → 改发蓝牙 0x03（0xFA 本次不发）');
                fn();
            }
            else {
                Logger.add('[刹车上电] 上电方式=开空调，但 acOn 链未注入 → 本次不发');
            }
            return;
        }
        Logger.add('[刹车上电] ★ 刹车踩下（' + src + '）→ 发 0xFA 上电'
            + '｜信号 ' + MicroSwitch.rssiText());
        MicroSwitch.sendCode(MicroSwitch.CMD_BRAKE_POWER).then((r: string): void => {
            Logger.add('[刹车上电] 0xFA 结果：' + r);
            if (r.indexOf('成功') >= 0) {
                MicroSwitch.brakePowerCount++;
            }
            if (r.indexOf('未回执行结果帧') >= 0) {
                Logger.add('[刹车上电] 0xFA 无回执（上电类指令常见）：3s 后按 0x23 启动位/0x3D 电源位复核');
                setTimeout((): void => {
                    const powered: boolean = MicroSwitch.off23 === 1 || CarStateBle.engineOn() === 1;
                    Logger.add('[刹车上电] 0xFA 复核 → ' + (powered ? '已上电（指令生效）'
                        : '仍熄火（车机没执行，可松开刹车再踩一次）'));
                }, 3000);
            }
        }).catch((e: Error): void => {
            Logger.add('[刹车上电] ✗ 0xFA 失败：' + e.message);
        });
    }
    /** 界面状态行：开关 / 已发次数 / 刹车位现状。 */
    static brakeStatusText(): string {
        if (!Preferences.brakePowerOn()) {
            return '未启用';
        }
        const b: string = MicroSwitch.brake23 === 1 ? '刹车正踩着'
            : MicroSwitch.brake23 === 0 ? '等踩刹车' : '还没收到 0x23';
        return '0xFA｜已发 ' + MicroSwitch.brakePowerCount + ' 次｜' + b;
    }
    // ══════════════════════════════════════════════════════════════════
    // 安全闸
    // ══════════════════════════════════════════════════════════════════
    /** 熄火判定：0x23 熄火位（新鲜）→ 0x3D 电源位 → 读不到按熄火（安卓同口径）。 */
    private static ignitionOff(): boolean {
        if (MicroSwitch.frame23At > 0
            && Date.now() - MicroSwitch.frame23At <= MicroSwitch.FRAME23_FRESH_MS
            && MicroSwitch.off23 >= 0) {
            return MicroSwitch.off23 === 0;
        }
        const e: number = CarStateBle.engineOn();
        return e !== 1;
    }
    /**
     * 当前档位**只认 0x28**（GearProbe 已实测标定 01=P / 02=R / 03=N / 04=D）。
     * 0x23 的 i1 是另一套编码（本工程 3.06.65 实证 P=03），绝不能拿来当 R/D 判据。
     * -1 = 未知（未知一律不拦，但日志会写明是按"档位未知"放行的）。
     */
    private static currentGear(): number {
        return GearProbe.freshGear(MicroSwitch.FRAME23_FRESH_MS);
    }
    private static gearBlocked(): boolean {
        const g: number = MicroSwitch.currentGear();
        return g === 2 || g === 4; // R / D（0x28 口径）
    }
    /** 信号是否达门槛。只在方案 2 点亮通道时使用，动作本身不再卡信号（按压已证明人在车边）。 */
    private static rssiOk(): boolean {
        const r: number = AppState.rssiFilt;
        if (Number.isNaN(r)) {
            return false;
        }
        const age: number = AppState.sampleAgeSec;
        if (age >= 0 && age > MicroSwitch.RSSI_FRESH_SEC) {
            return false;
        }
        return r >= Preferences.microRssiGate();
    }
    private static rssiText(): string {
        const r: number = AppState.rssiFilt;
        if (Number.isNaN(r)) {
            return '--';
        }
        return Math.round(r) + 'dBm（门槛 ' + Preferences.microRssiGate() + '）';
    }
    // ══════════════════════════════════════════════════════════════════
    // 文案
    // ══════════════════════════════════════════════════════════════════
    static statusText(): string {
        if (!Preferences.microOn()) {
            return '未启用';
        }
        // ★ 3.06.89：老钥匙（扫码认证）订阅不了 0x23/0x28 —— 直接把「不可用」写在状态行，
        //   不再显示成「方案 2 · 通道未点亮」让人以为是信号问题。
        if (Preferences.keyFamily() !== 'dk') {
            return '不可用（本车为老钥匙 legacy，无法订阅 0x23/0x28；需 DK 钥匙车型）';
        }
        const scheme: number = Preferences.microScheme();
        const f23: string = '｜0x23 ×' + MicroSwitch.frame23Count;
        // ★ 3.06.82：档位现状一眼可见（0x28 口径；未知时明写「档位未知·不拦」）。
        const g: number = MicroSwitch.currentGear();
        const gTxt: string = '｜档位 ' + (g > 0 ? GearProbe.nameOf(g) : '未知');
        if (scheme === 2 && !Preferences.microNo010()) {
            const acc: string = MicroSwitch.ch010Ok ? '｜0x10 已受理'
                : (MicroSwitch.ch010Unknown ? '｜0x10 受理未知（无回执，仍按方案 2 跑）' : '');
            if (MicroSwitch.lit) {
                return '方案 2（0x10）· 通道点亮中 · 剩 ' + MicroSwitch.channelLeftSec() + 's' + acc + gTxt + f23;
            }
            return '方案 2（0x10）· 通道未点亮｜信号 ' + MicroSwitch.rssiText() + acc + gTxt + f23;
        }
        const why: string = Preferences.microNo010() ? '（0x10 未获受理，未点亮）' : '';
        const aux: string = MicroSwitch.auxSeen > 0
            ? '0x28 已收 ' + MicroSwitch.auxSeen + ' 帧（只记录待定标）' : '尚未收到 0x28';
        return '方案 1（被动·不点灯）' + why + '｜触发 0x23 微动位｜' + aux + gTxt + f23;
    }
    /**
     * ★ 3.06.89：诊断包专用 —— 把「微动为什么不响应」需要的证据在本机就算完。
     * 一行一个结论，导出的 diag 里直接能看，不用再翻 3 万行日志。
     */
    static diagLines(): string[] {
        const fAge: number = MicroSwitch.frame23At > 0 ? Date.now() - MicroSwitch.frame23At : -1;
        const lines: string[] = [
            '微动 = ' + (Preferences.microOn() ? '开' : '关')
                + '｜方案 = ' + Preferences.microScheme()
                + '｜状态订阅 = ' + (Preferences.stateSubOn() ? '开' : '关')
                + '｜钥匙族 = ' + Preferences.keyFamily(),
            '微动 信号门槛 = ' + Preferences.microRssiGate() + 'dBm｜当前 = ' + MicroSwitch.rssiText(),
            '0x10 受理 = ' + (MicroSwitch.ch010Ok ? '已确认（凭据 ' + Math.round((Date.now() - MicroSwitch.ch010OkAt) / 1000) + 's 前）'
                : (MicroSwitch.ch010Unknown ? '未知（无 0x24E5 回执，连续掐链 ' + MicroSwitch.CUT_MAX + ' 次）' : '未点亮/无凭据'))
                + '｜已置位"不支持0x10" = ' + (Preferences.microNo010() ? '是' : '否')
                + '｜掐链计数 = ' + MicroSwitch.cutCount,
            '0x23 帧 = ' + MicroSwitch.frame23Count + ' 条'
                + '｜帧龄 = ' + (fAge >= 0 ? Math.round(fAge / 1000) + 's' : '无帧')
                + '｜微动位 = ' + MicroSwitch.micro23
                + '｜启动位 = ' + MicroSwitch.off23
                + '｜刹车位 = ' + MicroSwitch.brake23,
            '0x28 帧 = ' + MicroSwitch.auxSeen + ' 条｜i14 微动 = ' + MicroSwitch.auxMicro
                + '｜就绪 = ' + (MicroSwitch.auxReady ? '是' : '否'),
            '订阅进度 = ' + MicroSwitch.subDone + '/' + MicroSwitch.SUB_ROUNDS
                + '（写入中 = ' + (MicroSwitch.subInFlight ? '是' : '否') + '）',
            '方向锁位 = ' + LockState.dirSourceText() + '（值 ' + LockState.flagForDirection() + '）',
        ];
        return lines;
    }
    static gearName(g: number): string {
        if (g === 1) {
            return 'P';
        }
        if (g === 2) {
            return 'R';
        }
        if (g === 3) {
            return 'N';
        }
        if (g === 4) {
            return 'D';
        }
        return '未知';
    }
    private static payloadHex(d: Uint8Array): string {
        const hasTail: boolean = d.length >= 2 && d[d.length - 2] === 0xf5 && d[d.length - 1] === 0xfa;
        const end: number = hasTail ? d.length - 2 : d.length;
        let s: string = '';
        for (let i = 2; i < end; i++) {
            s += MicroSwitch.hex2(d[i]);
        }
        return s.length > 0 ? s : '(空)';
    }
    private static hex2(v: number): string {
        const n: number = v < 0 ? v + 256 : v;
        return n < 16 ? '0' + n.toString(16).toUpperCase() : n.toString(16).toUpperCase();
    }
    private static sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => {
            setTimeout(() => resolve(), ms);
        });
    }
}
