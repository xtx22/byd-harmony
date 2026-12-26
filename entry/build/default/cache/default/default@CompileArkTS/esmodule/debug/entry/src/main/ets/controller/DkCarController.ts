import type { CarController, ControlResult } from './CarController';
import { findCommand, commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { BleRuntime } from "@normalized:N&&&entry/src/main/ets/controller/BleRuntime&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { DkAuth, DkReuseError } from "@normalized:N&&&entry/src/main/ets/ble/DkAuth&";
import { BleDownlink, DownCmd } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Forensics } from "@normalized:N&&&entry/src/main/ets/common/Forensics&";
import { Frame3dProbe } from "@normalized:N&&&entry/src/main/ets/proximity/Frame3dProbe&";
import { CcpProbe } from "@normalized:N&&&entry/src/main/ets/service/CcpProbe&";
/**
 * ★ 2026-10-27（用户：「熄火和关窗不能蓝牙直发，增加蓝牙直发」）：
 * DK 真机标定补充表条目 —— 隐藏卡「DK 码标定试验」对某码真机试验通过后写入。
 * 码值必须验证过（车机回执 ✓ **且** 车辆动作符合预期），禁止猜测写入。
 */
export interface DkCalEntry {
    cmd: number; // 标定通过的 DK 控车码（1~255）
    ts: number; // 标定时间（epoch ms）
    note: string; // 标定备注
}
/** testSend 的结果（0x24E5 回执或失败原因，原样回报 H5）。 */
export interface DkTestResult {
    ok: boolean;
    detail: string;
    code: number;
}
/**
 * ★ v11（2026-10-09）：DK 蓝牙直控实现 —— 替换 BydBleKey（.so 占位通道）。
 *
 * 通道能力（今天真机全链路通关的路径，原样复用）：
 *   布防中的 GattProbe 每个连接窗口自动跑 DK 握手认证（DkAuth.run），
 *   认证通过后会话（SK/CK）常驻直到断链；本通道只负责：
 *     等会话就位（三态预算）→ DkAuth.sendCtrl(cmd) → 等 0x24E5 执行回执。
 *
 * ── 三态动态等待预算（取代一刀切 15s，2026-10-09 方案定稿）────────────────
 *   A 连接+会话在手      → 0ms 立即发（黄金路径，实测 ~1s 出结果）
 *   B 车机踢线重连在途   → 等调用方预算（手动/靠近=6s；自动锁车=4s——信号衰减快）
 *   C 无信号/探针未跑    → 0.5s 快试即走（等也等不来，立刻让位云端）
 *   预算只是上限：等待循环每 400ms 检查一次，A 态命中即刻发送。
 *
 * ── DK 控车码白名单（安卓 BydBleSignClient.CALIBRATED_CODES 真机标定 + 用户指定）──
 *   0x05 解锁 / 0x07 上锁 / 0x18 关尾箱 / 0x1a 开尾箱 / 0x0a 寻车 / 0x16 闪灯 /
 *   0x09 熄火 / 0x0c 关窗 / 0x02 启动 / 0x03 开空调 / 0x08 关空调。
 *   其余未标定动作 —— **禁直发**：
 *   安卓原版 fail-safe 原则：错码可能触发完全相反的动作（最坏把车解锁）。
 *   未标定指令返回失败 + 明确原因，由 ControlChannel 自动回落云端。
 */
export class DkCarController implements CarController {
    /**
     * 内置白名单 —— ★ 2026-10-28 起按「**动作**」判定，不再按码值判定。
     *
     * 为什么必须按动作：0x0c 历史上是「关空调」的旧值（实测回执 ✓ 但车不断电，
     * 语义不符已弃用），若白名单仍按**码值**比对，任何被写进 0x0c 的动作都会
     * 连带把 acOff 一起放行 —— 一个码值被两个动作蹭用，fail-safe 就破了。
     * 按 action 判定则「谁标定过就只放谁」，码值变化不影响判据。
     *
     * 成员与真机标定结论（每一项都有观测记录，不许猜码）：
     *   unlock     0x05  ✓ 2026-10-09 复验
     *   lock       0x07  ✓ 2026-10-09 复验
     *   trunk      0x1a  ✓（开尾箱；曾误标成关窗，v11 勘误）
     *   trunkClose 0x18  ✓
     *   find       0x0a  ✓
     *   stall      0x09  ✓ 2026-10-27 本车实测：车确实熄火（⚠ 0x24E5 回执在
     *                       熄火下电瞬间可能丢失，所以"无回执"≠"没执行"）
     *   window     0x0c  2026-10-28 按用户指令内置（同值 acOff 不因此放行）
     *   flash      0x16  2026-10-30 按用户指令内置（闪灯）
     *   start      0x02  2026-11-01 按用户指令内置（启动）
     *   acOn       0x03  2026-11-01 按用户指令内置（开空调）
     *   acOff      0x08  2026-11-01 按用户指令内置（关空调；原 0x0c 同值旧码作废）
     *
     * ★ 2026-10-27：扩容走「真机标定补充表」（dk_cal_extra），只认试验通过的码。
     */
    private static readonly DK_CALIBRATED_ACTIONS: CarAction[] = ['unlock', 'lock', 'trunk', 'trunkClose', 'find', 'flash', 'stall', 'window',
        'start', 'acOn', 'acOff'];
    // ────── 真机标定补充表（dk_cal_extra，持久化）──────────────────────────
    /** 读补充表（容忍脏数据：非法条目直接丢弃）。 */
    static calExtras(): Record<string, DkCalEntry> {
        const out: Record<string, DkCalEntry> = {};
        const raw: string = Preferences.dkCalExtra();
        if (raw.length === 0) {
            return out;
        }
        try {
            const o = JSON.parse(raw) as Record<string, DkCalEntry>;
            const ks: string[] = Object.keys(o);
            for (const k of ks) {
                const e = o[k];
                if (e && typeof e.cmd === 'number' && e.cmd > 0 && e.cmd <= 255) {
                    out[k] = { cmd: e.cmd, ts: typeof e.ts === 'number' ? e.ts : 0, note: e.note || '' };
                }
            }
        }
        catch (e) {
            Logger.add('[DK标定] 标定表脏数据（JSON 解析失败）→ 按空表处理');
        }
        return out;
    }
    /** 写入一条标定补充（action → cmd）。 */
    static setCalExtra(action: string, cmd: number, note: string): void {
        // ★ 1.77：标定即证据 → 顺带清 BleRuntime 的「不支持蓝牙」判定（若曾被写死）。
        BleRuntime.resetUnsupported(action);
        const m: Record<string, DkCalEntry> = DkCarController.calExtras();
        m[action] = { cmd: cmd, ts: Date.now(), note: note };
        Preferences.setDkCalExtra(JSON.stringify(m));
    }
    /** 移除一条标定补充。返回是否真的移除了。 */
    static removeCalExtra(action: string): boolean {
        const m: Record<string, DkCalEntry> = DkCarController.calExtras();
        if (m[action] === undefined) {
            return false;
        }
        const out: Record<string, DkCalEntry> = {};
        const ks: string[] = Object.keys(m);
        for (const k of ks) {
            if (k !== action) {
                out[k] = m[k];
            }
        }
        Preferences.setDkCalExtra(JSON.stringify(out));
        return true;
    }
    /** 生效码：真机标定补充优先，否则指令表内置值。 */
    static effectiveCmd(action: CarAction): number {
        const e = DkCarController.calExtras()[action];
        if (e !== undefined) {
            return e.cmd;
        }
        return findCommand(action).bleCmd;
    }
    /** 解析 H5 传来的码值（0x09 / 09 / 9 均按 16 进制）；非法返回 -1。 */
    static parseCalCode(s: string): number {
        const t: string = (s || '').trim().toLowerCase().replace(/^0x/, '');
        if (!/^[0-9a-f]{1,2}$/.test(t)) {
            return -1;
        }
        const v: number = parseInt(t, 16);
        if (isNaN(v) || v < 1 || v > 255) {
            return -1;
        }
        return v;
    }
    /** DK 会话是否就绪（试验工具回显用）。 */
    static sessionReady(): boolean {
        return DkAuth.hasSession() && GattProbe.getDevice() !== null &&
            GattProbe.getSendChar() !== null;
    }
    /**
     * ★ 2026-10-27（用户：「DK未标定码0×0关车窗、DK未标定码0×9熄火这两个问题可以修复吗」）：
     * 该指令是否允许 DK 蓝牙直发 —— 白名单判定的**单一出口**。
     * 内置动作白名单 + 真机标定补充表（试验通过才写入）。
     * ControlChannel 路由层用它把未标定指令直接调度去云端；本类 execute() 里的
     * 白名单检查保留作最后一道 fail-safe。
     *
     * ★ 2026-10-28：判据从「码值在不在表里」改成「动作在不在表里」——
     *   码值共用（0x0c 同时出现在关空调/关窗的历史值上）时，按码判定会
     *   连带放行没标定过的动作。补充表本来就是按 action 存的，这里对齐。
     */
    static supports(action: CarAction): boolean {
        if (DkCarController.DK_CALIBRATED_ACTIONS.indexOf(action) >= 0) {
            return true;
        }
        return DkCarController.calExtras()[action] !== undefined;
    }
    /** 白名单人类可读清单（路由解释 / 日志用），含已标定补充。 */
    static calibratedHint(): string {
        let s: string = '解锁/上锁/开尾箱/关尾箱/寻车/闪灯/熄火/关车窗/启动/开空调/关空调';
        const m: Record<string, DkCalEntry> = DkCarController.calExtras();
        const ks: string[] = Object.keys(m);
        for (const k of ks) {
            s += '；' + commandLabel(k as CarAction) + '=0x' + m[k].cmd.toString(16) + '（真机标定）';
        }
        return s;
    }
    /**
     * ★ v53：**无进展容忍预算**（ms）——不是"总等待时长"。
     *
     * ## 为什么改口径（用户明确纠正过一次）
     *   旧口径是"总时长预算"：6s 内没拿到会话就失败。把它拉到 10s 只会让用户
     *   **站着多等 4 秒**，并没有解决连接建立慢这个根因。
     *
     * ## v53 的进展感知超时（progress-based liveness）
     *   预算**只在没有可观测进展时扣**。出现下列任一进展，立即把 lastProgressAt
     *   置为 now（等于免费续期）：
     *     ① GATT 连接代数推进（重连成功）
     *     ② 收到任意有效 RSSI（链路在动）
     *     ③ DK 认证阶段推进（wake / apprnd / authframe / wait2bd8，各算一次）
     *     ④ BleDownlink 水位线前进（真收到车机帧）
     *     ⑤ 会话句柄建立
     *
     *   结果：**慢而健康**的连接能自己走完（体感是"它在动"）；
     *         **卡死**的连接 6s 内一步没动 → 立即失败切云端（不用干等）。
     *   这比单纯加长严格更优：对慢连接宽容，对卡死连接零容忍。
     *
     *   ⚠ 硬封顶 TOTAL_CAP_MS：无进展虽不计，但总墙钟仍要封顶，
     *     防止"一直有微小进展"的连接无限占用。
     */
    static readonly BUDGET_MANUAL = 6000; // 无进展容忍 6s（手动/自动靠近）
    static readonly BUDGET_AUTO_LOCK = 4000; // 自动锁车·信号弱型
    static readonly BUDGET_NO_SIGNAL = 500; // 无信号快试（让位云端）
    /** ★ v53：无进展预算的硬封顶（总墙钟）。 */
    static readonly TOTAL_CAP_MS = 12000;
    /**
     * ★★★ 2026-11-19（用户：「按 A+B+C 改一版」／12:47 诊断包复盘）：
     * **补偿轮最低预算**。补偿轮的第 1 轮预算来自 A 态 = 0ms，旧代码把它原样
     * 用在第 2 轮 → `waitSession(0)` 第一圈就 `stale(0) >= 0` 立即判失败，
     * 于是「重建连接成功（实测 38ms）+ 认证成功（3s 后 2BD8=01）」全部白做，
     * 台账直接标「蓝牙不通降级」。12:47:15 的 `0s 无任何进展 → 放弃蓝牙`
     * 就是这么来的。补偿轮必须至少给足一次「建链 + 服务发现 + CCCD + DK 三步认证」
     * 的时间（真机 3s 量级），取 6s：够走完，且硬封顶 12s 仍兜住。
     */
    static readonly COMP_BUDGET_MIN = 6000;
    isReady(): boolean {
        return Preferences.bleTargetMac().length > 0 && Preferences.scanGet('dk').length > 0;
    }
    readyHint(): string {
        if (Preferences.bleTargetMac().length === 0) {
            return '蓝牙直控未配置：先绑定车机';
        }
        if (Preferences.scanGet('dk').length === 0) {
            return '蓝牙直控未授权：请扫码导入钥匙';
        }
        return 'DK 钥匙就绪';
    }
    /**
     * 三态预算计算：A 态 0ms；调用方预算为上限。
     * @param budgetMs 调用方给的预算上限（手动/自动场景各异）
     */
    private resolveBudget(budgetMs: number): number {
        // A 态：会话+句柄全在手 → 立即发，不等待
        if (DkAuth.hasSession() && GattProbe.getDevice() !== null && GattProbe.getSendChar() !== null) {
            return 0;
        }
        // C 态信号征兆：探针没有 device 句柄（从未连上/已释放）→ 只给 0.5s 快试
        if (GattProbe.getDevice() === null) {
            return Math.min(budgetMs, DkCarController.BUDGET_NO_SIGNAL);
        }
        return budgetMs;
    }
    /**
     * ★ v53 进展感知等待（取代旧的"倒扣预算"）。
     *
     * 进展来源（任一命中即视为有进展 → 重置无进展计时）：
     *   ① 会话+句柄就绪（终态，直接返回 true）
     *   ② GattProbe 连接代数推进 / RSSI 刷新
     *   ③ DK 认证阶段推进（DkAuth.getProgressSeq() 单调递增）
     *   ④ BleDownlink 水位线前进
     */
    private async waitSession(budgetMs: number): Promise<boolean> {
        const start: number = Date.now();
        let lastProgressAt: number = start;
        let lastProgressSeq: number = DkAuth.getProgressSeq();
        let lastKickAt: number = 0;
        // ★ 改进③：水位线 + 2AD6 计数 —— 持续 flag=00 且零 flag=01 提前放弃
        const waitBase: number = BleDownlink.rxCursor();
        for (;;) {
            // ① 终态：会话在手
            if (DkAuth.hasSession() && GattProbe.getDevice() !== null &&
                GattProbe.getSendChar() !== null) {
                return true;
            }
            const now: number = Date.now();
            if (now - start > DkCarController.TOTAL_CAP_MS) {
                Forensics.budget('cap', now - start, 0, 'busyWait');
                Logger.add('[DK通道] 触及硬封顶 ' + DkCarController.TOTAL_CAP_MS +
                    'ms → 放弃蓝牙（切云端）');
                return false;
            }
            // 无进展时长超过预算 → 放弃（**不在进展中就立刻走**，不给干等机会）
            const stale: number = now - lastProgressAt;
            if (stale >= budgetMs) {
                Forensics.budget('stale', stale, 0, 'stale');
                Logger.add('[DK通道] ' + Math.floor(stale / 1000) +
                    's 无任何进展 → 放弃蓝牙（切云端），不等了');
                return false;
            }
            // ②③④ 进展检测
            const seq: number = DkAuth.getProgressSeq();
            if (seq !== lastProgressSeq) {
                lastProgressSeq = seq;
                lastProgressAt = now;
                Forensics.budget('auth', now - start, budgetMs - (now - lastProgressAt), 'session');
            }
            else if (GattProbe.getLastConnRssi() !== DkCarController.LAST_RSSI) {
                DkCarController.LAST_RSSI = GattProbe.getLastConnRssi();
                lastProgressAt = now;
            }
            else if (GattProbe.getConnectionGen() !== DkCarController.LAST_GEN) {
                DkCarController.LAST_GEN = GattProbe.getConnectionGen();
                lastProgressAt = now;
            }
            else if (BleDownlink.rxCursor() !== DkCarController.LAST_CURSOR) {
                DkCarController.LAST_CURSOR = BleDownlink.rxCursor();
                lastProgressAt = now;
            }
            // ★ 改进③：2AD6 flag=00 持续 → 车机自己说"未就绪"，再等也等不来。
            //   02:30 实录：flag=00 ×4 + 认证排队超时，把 12s 预算烧满才降级云端，
            //   用户多站 9 秒。判据：等待期内 ≥3 条 flag=00 且**零条** flag=01
            //   （来过一条 01 就说明就绪了，条件自动失效）；最短观察 2s，
            //   防把 wake 响应期的个别 00 误杀。
            if (now - start > DkCarController.NOT_READY_MIN_MS) {
                let n00: number = 0;
                let n01: number = 0;
                const recents = BleDownlink.recent(40);
                for (let i = 0; i < recents.length; i++) {
                    const fr = recents[i];
                    if ((fr.seq || 0) <= waitBase || fr.cmd !== DownCmd.CHALLENGE ||
                        fr.raw.length < 10) {
                        continue;
                    }
                    if (parseInt(fr.raw.substring(8, 10), 16) === 0x00) {
                        n00++;
                    }
                    else {
                        n01++;
                    }
                }
                if (n00 >= DkCarController.NOT_READY_FRAMES && n01 === 0) {
                    Forensics.budget('cap', now - start, 0, 'notReady');
                    Logger.add('[DK通道] 车机持续未就绪（2AD6 flag=00 ×' + n00 +
                        '，零 flag=01）→ 提前放弃蓝牙（切云端），不再烧预算');
                    return false;
                }
            }
            // 连接活着 + 有钥匙材料 + 无会话 → 主动跑一次认证
            // ★ 改进②：冷静窗 + 指数退避 —— 重建后 6s 内不打认证（车机 DK 恢复窗），
            //   认证失败后间隔翻倍（2.5s → 8s 封顶），不再 2.5s 固定间隔把车机打满。
            const dev = GattProbe.getDevice();
            const send = GattProbe.getSendChar();
            const dkHex: string = Preferences.scanGet('dk').trim();
            if (dev !== null && send !== null && dkHex.length > 0
                && !DkAuth.hasSession() && !DkAuth.isRunning()
                && now >= DkCarController.authCalmUntil
                && now - lastKickAt > DkCarController.kickGapMs) {
                lastKickAt = now;
                Logger.add('[DK通道] 等待中主动发起认证（连接活着但无会话；间隔 '
                    + DkCarController.kickGapMs + 'ms'
                    + (now < DkCarController.authCalmUntil ? '' : '，冷静窗已过') + '）');
                Forensics.auth('session', false, 0);
                DkAuth.run(dev, send, dkHex).then((out: {
                    title: string;
                }) => {
                    const okAuth: boolean = out.title.indexOf('成功') >= 0 ||
                        out.title.indexOf('通过') >= 0;
                    Logger.add('[DK通道] 自证认证：' + out.title);
                    // 失败 → 退避翻倍（封顶 8s）；成功 → 归零恢复灵敏
                    DkCarController.kickGapMs = okAuth ? 2500
                        : Math.min(DkCarController.kickGapMs * 2, 8000);
                    Forensics.auth('session', okAuth, 0);
                }).catch((e: Error) => {
                    Logger.add('[DK通道] 自证认证异常：' + e.message);
                    DkCarController.kickGapMs = Math.min(DkCarController.kickGapMs * 2, 8000);
                    Forensics.auth('session', false, 0);
                });
            }
            await new Promise<void>((r) => { setTimeout(() => r(), 400); });
        }
    }
    /** 进展快照（跨调用保持，静态便于对比）。 */
    private static LAST_RSSI: number = 100;
    private static LAST_GEN: number = -1;
    private static LAST_CURSOR: number = -1;
    // ══ ★ 2026-11-08（凌晨 02:27 复盘，用户：「把上面 1+2+3 实现掉」）════════
    //  那晚的死循环：无 0x24E5 → 强制断链清会话 → 重连后 12s 里反复抢认证
    //  （busy / 排队超时），而车机 2AD6 flag=00 自己说"未就绪" —— 每条指令都
    //  等满 12s 才降级云端。下面三个量分别掐断这个循环的三个环节。
    /** ★ 改进②：DK 冷静窗 —— 重建/断链后这么长时间内 waitSession 不再主动抢认证。 */
    static readonly AUTH_CALM_MS = 6000;
    /** 冷静窗截止时刻（epoch ms，0 = 无）。forceRebuild 时设置。 */
    private static authCalmUntil: number = 0;
    /**
     * ★ 改进②：认证重试间隔（指数退避）。首次主动 kick 仍 2.5s；
     * 每失败一次翻倍（封顶 8s），成功归零。日志实证 2.5s 固定间隔会在
     * 车机"未就绪"恢复窗里把认证打满（12s 内 4+ 次全 busy/排队超时）。
     */
    private static kickGapMs: number = 2500;
    /** ★ 改进③：持续见到这么多条 2AD6 flag=00 且零 flag=01 → 车机明确说没就绪。 */
    static readonly NOT_READY_FRAMES = 3;
    /** ★ 改进③：提前放弃的最短观察期（太短会把 wake 响应期的正常 00 误杀）。 */
    static readonly NOT_READY_MIN_MS = 2000;
    /** ★ 改进①：幂等验车的帧新鲜度上限（0x3D 事件驱动，回执前后常伴随新帧；没有就不硬等）。 */
    static readonly VERIFY_FRESH_MS = 9000;
    /**
     * ★ 改进①：无 0x24E5 回执时先验车 —— 车已在目标状态就别断链。
     *
     * ## 背景（02:27 复盘）
     *   车已到位时车机对重复指令**幂等无回执**（02:29:29 微动补解锁：车其实已解锁，
     *   无回执被判"复用失败"→ forceRebuild 清掉刚建好的会话 → 重连认证被拒 0x60
     *   → 恶性循环）。其实只要看一眼 0x3D 车况帧就知道车已经到位了。
     *
     * ## 判据（只用蓝牙帧自证，不查云端 —— 云端正是要省的兜底）
     *   · lock    → freshLockFlag()==1（四门锁全 2 = 整车已锁）
     *   · unlock  → freshLockFlag()==0（四门锁任一为 1 = 未锁）
     *   · trunk   → b8.2 == 1（开）
     *   · trunkClose → b8.2 == 2（关）
     *   其余动作（寻车/闪灯/启动/空调/关窗/熄火）帧上无对应证据位，一律返回空串
     *   维持原行为（熄火另有专门分支先行处理）。
     *
     * @returns 非空 = 车已到位的证据文案；空串 = 无法确认到位（走原补偿）。
     */
    private static verifyArrived(action: CarAction): string {
        const age: number = Frame3dProbe.validAgeMs();
        if (age < 0 || age > DkCarController.VERIFY_FRESH_MS) {
            return '';
        }
        const sec: number = Math.round(age / 1000);
        const ageTxt: string = '（0x3D 帧 ' + (sec < 1 ? '刚刚' : sec + 's 前') + '）';
        if (action === 'lock') {
            if (Frame3dProbe.freshLockFlag(DkCarController.VERIFY_FRESH_MS) === 1) {
                return '锁位=已上锁' + ageTxt;
            }
        }
        else if (action === 'unlock') {
            if (Frame3dProbe.freshLockFlag(DkCarController.VERIFY_FRESH_MS) === 0) {
                return '锁位=未上锁' + ageTxt;
            }
        }
        else if (action === 'trunk') {
            if (Frame3dProbe.trunkLidVal() === Frame3dProbe.LID_OPEN) {
                return '后备箱已开（b8.2=1）' + ageTxt;
            }
        }
        else if (action === 'trunkClose') {
            if (Frame3dProbe.trunkLidVal() === Frame3dProbe.LID_CLOSED) {
                return '后备箱已关（b8.2=2）' + ageTxt;
            }
        }
        return '';
    }
    /**
     * 执行一条 DK 控车指令。
     * @param action 指令
     * @param budgetMs BLE 等待预算上限（默认手动档 6s）
     */
    async execute(action: CarAction, budgetMs: number = DkCarController.BUDGET_MANUAL): Promise<ControlResult> {
        const spec = findCommand(action);
        // 白名单 fail-safe：未标定码一律不发（安卓原版同款护栏）
        // ★ v57i：0x0c 作为「关空调」的试验开关已删（实测回执 ✓ 车无反应）；
        //   ★ 2026-11-01 起关空调改用 0x08 并经用户指定入白名单，与关窗 0x0c 彻底分开。
        // ★ 2026-10-27：正常流程下路由层（ControlChannel.run）已用 supports() 把
        //   未标定指令调度去云端，走到这里说明「锁定蓝牙」偏好或旁路入口 —— 如实拒绝。
        if (!DkCarController.supports(action)) {
            return {
                ok: false,
                detail: 'DK 未标定码 0x' + spec.bleCmd.toString(16) + '（' + spec.label
                    + '），禁止蓝牙直发，请走云端',
            };
        }
        // ★ 2026-10-27：发送用**生效码** —— 真机标定补充表里该动作有自己的码时用它，
        //   否则用指令表内置值。白名单 supports() 已在上方放行。
        const effCmd: number = DkCarController.effectiveCmd(action);
        if (!this.isReady()) {
            return { ok: false, detail: this.readyHint() };
        }
        // ★ v15 A2/v24：控车通道自备订阅——但**A 态（会话在手）时跳过**：
        //   会话在手 = 认证通过过 = 订阅当时必然已成功，重复补写是"自己和自己
        //   抢 GATT 写通道"（19:11:40 实测：解锁帧与订阅写并发 → busy 双重试）。
        //   只在非 A 态（要等认证、可能没订阅）时才补。
        if (!DkAuth.hasSession()) {
            BleDownlink.setCapturing(true);
            GattProbe.armCaptureIfConnected();
        }
        const budget: number = this.resolveBudget(budgetMs);
        const waitStart: number = Date.now();
        Logger.add('[DK通道] ' + spec.label + '：无进展预算 ' + budget + 'ms（硬封顶 ' +
            DkCarController.TOTAL_CAP_MS + 'ms）'
            + (budget === 0 ? '（会话在手，立即发送）' : '（等待认证窗口，有进展就续期）'));
        Forensics.budget('start', 0, budget, budget === 0 ? 'none' : 'stale');
        // ★ v23：写入失败（busy/订阅回调占用/车机踢线窗口）→ **回 waitSession 重等
        //   一轮再写**（最多 2 轮）。19:04 实测：原地 300ms 重写会撞进同一个
        //   "订阅进行期+踢线重连"窗口连败 3 次；回等一轮让订阅完成、重连稳定。
        // ★★★ 2026-10-23（对齐上游 3.16.77，用户：「控车复用长连接，复用失败立刻改
        //   新建连接+认证重发同一码」）：两轮语义重新划分 ——
        //     第 1 轮：复用长连接（既有 A/B/C 态预算）；
        //     若抛 DkReuseError（链路假活：写入失败/回执超时）→ **立刻新建连接**
        //     （forceRebuild：踢掉僵尸长连接+会话作废）→ 重新认证 → **重发同一码**；
        //     若车机明确拒绝（0x24E5 code≠1，普通 Error）→ 链路活着、会话有效，
        //     重建无意义，直接失败返回（不烧重试）。
        for (let round: number = 0; round < 2; round++) {
            // ★ 2026-11-19：补偿轮预算不得为 0 —— 0ms 会在第一圈就判 stale，白瞎重建+认证。
            //   第 1 轮也留 1.5s 兜底：A 态预算 0 的含义是"会话在手立即发"，一旦会话在这
            //   一刻刚好掉了，0ms 会让它连"重连中"都不等就切云端（waitSession 首圈即 stale）。
            const roundBudget: number = round === 0
                ? (budget === 0 ? 1500 : budget)
                : Math.max(budget, DkCarController.COMP_BUDGET_MIN);
            if (round > 0) {
                Logger.add('[DK通道] 补偿轮 ' + (round + 1) + '：等新建连接完成认证后重发同一码（'
                    + roundBudget + 'ms 无进展预算；原预算 ' + budget + 'ms）');
            }
            const ready: boolean = await this.waitSession(roundBudget);
            if (!ready) {
                return {
                    ok: false,
                    detail: '蓝牙未就绪（等了 ' + (Date.now() - waitStart) + 'ms 无会话）',
                };
            }
            const dev = GattProbe.getDevice();
            const send = GattProbe.getSendChar();
            if (dev === null || send === null) {
                return { ok: false, detail: '蓝牙句柄失效' };
            }
            // ★ 2026-11-19（A 改）：发送前记下「0x2BD8=0x60 水位」与「下行帧水位」。
            //   用途：无回执时区分「车已下电（帧停了）」与「认证态失效（车还在推帧 + 0x60 并发）」。
            const stage060Before: number = BleDownlink.notReadySeq();
            const rxBefore: number = BleDownlink.rxCursor();
            try {
                const r: string = await DkAuth.sendCtrl(dev, send, effCmd);
                Logger.add('[DK通道] ' + spec.label + '（0x' + effCmd.toString(16) + '） ✓ ' + r);
                // ★★★ 2026-11-14：动作成功 = 会话确定活着 → 顺手现拉一帧车况（`0xE7`）。
                //   已从"一次性探针"升级为**常驻能力**：受 `adv_ccp_query` 开关 + 最小间隔限流，
                //   被拒即自动关闸（见 service/CcpProbe.ts）。fire-and-forget：它失败不影响本次动作结论。
                CcpProbe.maybeRunAsync(spec.label + '成功后');
                return { ok: true, detail: r };
            }
            catch (e) {
                const msg: string = (e as Error).message;
                // ★ 2026-11-19（A 改）：无回执时刻，车机是否并发回了 0x2BD8=0x60？
                //   命中且**链路仍在推帧** ⇒ 认证态/密钥态失效（指令被丢，不是"写进去了没回执"），
                //   应重认证后重发；否则才可能是真下电（熄火那一类）。
                const stage060Hit: boolean = BleDownlink.notReadySeq() > stage060Before;
                const framesStillComing: boolean = BleDownlink.rxCursor() > rxBefore;
                if (stage060Hit) {
                    Logger.add('[DK通道] ' + spec.label + ' 无回执期间收到 0x2BD8=0x60'
                        + '（阶段/密钥态未就绪）' + (framesStillComing ? '，且车机仍在推帧' : '，链路已静默')
                        + ' → 判「认证态失效」而非「下电丢失」');
                }
                // ★★★ 2026-10-28（熄火 0x09 入内置白名单的同批）：熄火的回执天然不可靠。
                //   真机实测：0x09 发下去车确实熄火，但 0x24E5 回执**丢失**——熄火瞬间整车下电，
                //   车机来不及把执行结果发回来。这不是"链路假活"，重建连接+重新认证+重发同一码
                //   只会白烧 10s 以上（车已经断了，重发也不会回），所以**不重建、不重发**，
                //   如实返回「已发送·无回执」，由 ControlChannel 回落云端做二次确认/兜底。
                //   判据只认"回执超时"这一种：写入失败（busy/踢线）仍走正常补偿。
                //   ★ 2026-11-19（A 改）例外：若同窗出现 0x60 且车机仍在推帧，说明**车没下电、
                //   只是认证态失效**（12:47 实证：0x36 每秒 2 帧、2 分钟后同一会话 0x05 解锁成功），
                //   这时"下电丢失"的前提不成立，必须走重认证重发，而不是直接交云端。
                if (action === 'stall' && msg.indexOf('回执') >= 0 && !(stage060Hit && framesStillComing)) {
                    Logger.add('[DK通道] 熄火已写入但无回执（下电瞬间回执丢失属正常）→ 不重建重发，交云端确认');
                    return { ok: false, detail: '已发送·无回执（熄火下电瞬间常见）' };
                }
                if (e instanceof DkReuseError) {
                    // ★★ 改进①（2026-11-08 凌晨复盘，掐断死循环的入口）：
                    //   "回执超时"（车机没回 0x24E5）≠ "指令没执行"。车已到位时车机
                    //   幂等无回执（02:29:29 实录：车早已被云端解锁，蓝牙补解锁无回执
                    //   → 被判复用失败 → 强制断链清掉刚建好的会话 → 重连认证被拒
                    //   → 12s 恶性循环）。现在先看 0x3D 帧车到没到位：
                    //   到位 → 幂等生效，**保留会话**直接报成功（动作链不用再降级云端）；
                    //   未到位 → 才走原"新建连接重发"补偿。
                    if (msg.indexOf('未回执行结果帧') >= 0) {
                        const hit: string = DkCarController.verifyArrived(action);
                        if (hit.length > 0) {
                            Logger.add('[DK通道] ' + spec.label + ' 无回执但' + hit +
                                ' → 幂等生效，保留蓝牙会话（不重建不重发）');
                            return { ok: true, detail: '车已到位（无回执·幂等生效）——' + hit };
                        }
                        Logger.add('[DK通道] ' + spec.label + ' 无回执且帧上未见目标状态 → 走重建重发');
                    }
                    if (round >= 1) {
                        Logger.add('[DK通道] ' + spec.label + ' ✗ 新建重发仍失败：' + msg);
                        return { ok: false, detail: msg };
                    }
                    // ★ 3.16.77 补偿主路径：新建连接 + 重新认证 + 重发同一码。
                    //   先把抓取打开 —— 重建后的新 device 只有在 capturing=true 时才会
                    //   注册下行监听，否则 2AD6/2BD8/24E5 一条都收不到（认证必挂）。
                    //   ★ 改进②：重建即开冷静窗 —— 车机 DK 刚被打过一轮（busy/无回执），
                    //   重连后的恢复窗里抢认证只会 busy/排队超时（02:29:36 实录），6s 内
                    //   waitSession 不再主动 kick 认证，让连接先稳下来。
                    BleDownlink.setCapturing(true);
                    DkCarController.authCalmUntil = Date.now() + DkCarController.AUTH_CALM_MS;
                    GattProbe.getInstance().forceRebuild('控车复用失败：' + msg);
                    continue;
                }
                // 车机明确拒绝：车机有回应 = 链路活着、会话有效，重建/重发无意义
                Logger.add('[DK通道] ' + spec.label + ' ✗ 车机拒绝（链路正常，不重建）：' + msg);
                return { ok: false, detail: msg };
            }
        }
        return { ok: false, detail: '蓝牙写入失败（重试轮耗尽）' };
    }
    /**
     * ★ 2026-10-27（用户：「熄火和关窗不能蓝牙直发，增加蓝牙直发」）：真机标定试验发送。
     *
     * 经现有 DK 会话**直发任意码**并等待 0x24E5 回执 —— 与 execute() 共用同一套
     * 三态预算 / 进展感知等待 / 复用失败新建重建，唯独**不做白名单拦截**
     * （试验工具存在的意义就是试码）。安全约束在 H5 侧：二次确认 + 提示人要在车边。
     *
     * 回执三种结局（都如实回报，由人在车边判断"车到底做了什么"）：
     *   code=1          → 车机受理执行（✓ 还要人眼确认动作是否符合预期才算标定通过）
     *   code≠1          → 车机明确拒绝（该码无效/语义不符）
     *   3s 未回执(DkReuseError) → 链路假活，新建连接重发一轮；仍无回执 = 车机对此码静默
     */
    static async testSend(code: number): Promise<DkTestResult> {
        return new DkCarController().testSendImpl(code);
    }
    private async testSendImpl(code: number): Promise<DkTestResult> {
        if (!this.isReady()) {
            return { ok: false, detail: this.readyHint(), code: code };
        }
        BleDownlink.setCapturing(true);
        GattProbe.armCaptureIfConnected();
        const budget: number = this.resolveBudget(DkCarController.BUDGET_MANUAL);
        Logger.add('[DK标定] 试验发送 0x' + code.toString(16) +
            '（预算 ' + budget + 'ms，硬封顶 ' + DkCarController.TOTAL_CAP_MS + 'ms）');
        for (let round: number = 0; round < 2; round++) {
            if (round > 0) {
                Logger.add('[DK标定] 补偿轮 2：新建连接重发 0x' + code.toString(16));
            }
            const ready: boolean = await this.waitSession(budget);
            if (!ready) {
                return { ok: false, detail: '蓝牙未就绪（等不到 DK 会话，预算 ' + budget + 'ms）', code: code };
            }
            const dev = GattProbe.getDevice();
            const send = GattProbe.getSendChar();
            if (dev === null || send === null) {
                return { ok: false, detail: '蓝牙句柄失效', code: code };
            }
            try {
                const r: string = await DkAuth.sendCtrl(dev, send, code);
                Logger.add('[DK标定] 0x' + code.toString(16) + ' ✓ ' + r);
                return { ok: true, detail: r, code: code };
            }
            catch (e) {
                const msg: string = (e as Error).message;
                if (e instanceof DkReuseError && round === 0) {
                    Logger.add('[DK标定] 复用失败 → 新建连接重试：' + msg);
                    DkCarController.authCalmUntil = Date.now() + DkCarController.AUTH_CALM_MS;
                    GattProbe.getInstance().forceRebuild('标定试验复用失败：' + msg);
                    continue;
                }
                Logger.add('[DK标定] 0x' + code.toString(16) + ' ✗ ' + msg);
                return { ok: false, detail: msg, code: code };
            }
        }
        return { ok: false, detail: '试验发送失败（重试轮耗尽）', code: code };
    }
    async unlock(): Promise<ControlResult> {
        return this.execute('unlock');
    }
    async lock(): Promise<ControlResult> {
        return this.execute('lock');
    }
}
