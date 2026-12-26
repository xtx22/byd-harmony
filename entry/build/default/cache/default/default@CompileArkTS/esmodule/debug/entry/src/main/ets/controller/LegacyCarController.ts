import type { CarController, ControlResult } from './CarController';
import { findCommand, commandLabel } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import type { CarAction } from "@normalized:N&&&entry/src/main/ets/controller/CarCommands&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { LegacyAuth, LegacyAuthImpl } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { LegacyFrames } from "@normalized:N&&&entry/src/main/ets/ble/LegacyFrames&";
import { BleDownlink } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 3.03.57L（2026-11-12）：Legacy「老钥匙」蓝牙直控实现 —— 移植自 2.06L，与 DkCarController 同构。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 *   3.03 的蓝牙通道只有 DK（新钥匙，.so 密文认证）一条实现：
 *     `isReady()` 硬性要求 `scan_dk` 非空。
 *   而老钥匙车（authBluetoothProtocol=0）云端**只下发 shared_bt_password、不下发 dk**
 *   ⇒ 3.03 在这类车上「连得上但永远解不开锁」，只能走云端兜底。
 *
 *   2.06L 已经把老钥匙链路全量对照分析出来了（纯软件，零 .so）：
 *     ① 版本帧 → 0x22
 *     ② 动态 KA（16 位 DH：随机 g/p、随机指数 a）→ 0x20 带 g2 → TEA 会话密钥
 *     ③ 密文 UserId/Pwd → 0x21E2 code=1
 *     ④ 密文 ctrl 帧（内嵌 CRC32(uid11‖pwd14)）→ 0x24E5 code=1 / 0x3D
 *   本文件只做「通道适配」，算法全在 LegacyAuth / LegacyCipher / LegacyFrames 里，
 *   与 2.06L 逐字节一致（含 基准自检向量）。
 *
 * ── 与 DK 通道的唯一差别 ───────────────────────────────────────────────────
 *   凭据换路：DK 用 `scan_dk`；Legacy 用 `scan_pwd`(pwd14) + 手机号候选（uid11）。
 *   预算口径、就绪判定结构、回落云端的边界完全一致，便于统一维护。
 *
 * ── fail-safe（比 2.06L 更严，因为 3.03 的码表扩容过）──────────────────────
 *   2.06L 直接把 `spec.bleCmd` 当老钥匙码发。但老钥匙协议只有下面这几个码在
 *   安卓侧有过明确出处（0x05 解锁 / 0x07 上锁 / 0x1a 开尾箱 / 0x18 关尾箱 / 0x0a 寻车）；
 *   3.03 新增的 start(0x02)/acOn(0x03)/acOff(0x08)/window(0x0c)/flash(0x16)/stall(0x09)
 *   **只在 DK 通道标定过**，老钥匙通道是否同码未经真机验证。
 *   发错码最坏会触发相反动作（把车解锁），所以默认只放行「核心 5 码」中的解锁/锁车，
 *   其余动作一律返回「不支持」→ 由 ControlChannel 直接走云端，不试蓝牙、不白等。
 *   想试扩展码：设置页「老钥匙扩展控车码」开关（默认关），开了才放行 EXT 列表。
 */
export class LegacyCarController implements CarController {
    static readonly BUDGET_MANUAL = 6000;
    static readonly BUDGET_AUTO_LOCK = 4000;
    static readonly BUDGET_NO_SIGNAL = 500;
    static readonly TOTAL_CAP_MS = 12000;
    /**
     * ★ 3.06.19：连接态 RSSI 低于这个值就不做 Legacy 认证（诊断包 09:36 实证：-107 时白等 9.6s）。
     * ★★★ 3.06.23（2026-11-21 诊断包）：-95 → **-105**。
     *   现网实测：连接态读数 13 个样本全在 -91~-97（69% 低于 -95），同一时段广播却是 -85
     *   —— 读数系统性偏低 10dB 以上。按 -95 判，等于**绝大多数连接都被判"弱信号→不做认证"**，
     *   蓝牙通路明明通着也从不干活，全部回落云端（动作耗时 1.7s → 17.2s 的那个 15.5s 空等
     *   就是这么来的）。下移到 -105 后，只有真正 -105 以下的读数才放弃。
     */
    static readonly WEAK_RSSI_DBM = -105;
    /**
     * 默认放行的老钥匙动作（帧格式与码值都有安卓出处，且锁车/解锁是安全动作，
     * 失败也有云端兜底与车况复核兜住）。
     */
    /**
     * ★ 3.06.22（对齐安卓 3.24.00）：**开/关空调提为核心码**。
     *
     *   3.24.00 的蓝牙码表与钥匙族无关：`CarActionRunner.bleCodeOf` 里
     *   `"ac_on" -> so("TURN_ON_AC")`、`"ac_off" -> so("TURN_OFF_AC")`，取到码就走蓝牙；
     *   老钥匙只是**帧封装不同**（`BleDirectSession.buildCtrlFrame`：老钥匙 →
     *   `createCtrlCmdFrameWithUserInfo(cmd, uid11, pwdHex)`），cmd 仍是同一个码。
     *   ⇒ 安卓的老钥匙车本来就能蓝牙开空调。
     *
     *   我们此前把 acOn/acOff 归进「EXT 扩展码（默认关）」，结果拉门「开空调」在
     *   老钥匙车上必然被拒（拉门通道还锁死蓝牙、不回落）→ 用户看到"拉了门没反应"。
     *   现在与解锁/上锁同级放行；帧仍是密文 ctrl（内嵌 CRC32 凭据），车机不认只是
     *   无 0x24E5 回执 → 如实记失败，不会误触发别的动作。
     */
    static readonly CORE_ACTIONS: CarAction[] = ['unlock', 'lock', 'acOn', 'acOff'];
    /**
     * 扩展码（同一帧格式，但码值只在本工程的 DK 通道标定过）。
     * 需要用户在设置里显式打开「老钥匙扩展控车码」才放行。
     */
    static readonly EXT_ACTIONS: CarAction[] = ['trunk', 'trunkClose', 'find', 'flash', 'stall', 'window'];
    /** 该动作老钥匙通道是否支持（供 ControlChannel 在等会话之前就分流）。 */
    static supports(action: CarAction): boolean {
        if (LegacyCarController.CORE_ACTIONS.indexOf(action) >= 0) {
            return true;
        }
        if (!Preferences.legacyExtCodes()) {
            return false;
        }
        return LegacyCarController.EXT_ACTIONS.indexOf(action) >= 0;
    }
    /** 支持面提示（台账/日志/设置页共用一份口径）。 */
    static supportHint(): string {
        const core: string = '解锁/上锁/开空调/关空调';
        return Preferences.legacyExtCodes()
            ? core + ' + 扩展（尾箱/寻车/闪灯/熄火/车窗）'
            : core + '（扩展码未开）';
    }
    isReady(): boolean {
        // 冷却期：不判就绪 → 仲裁直接走云端，省掉一轮 ~4s 的无效认证等待
        if (LegacyAuth.isCoolingDown()) {
            return false;
        }
        if (Preferences.bleTargetMac().length === 0) {
            return false;
        }
        // 族判定为 dk 时不抢通道（让 DkCarController 走）
        const fam = Preferences.resolveKeyFamily();
        if (fam.family === 'dk') {
            return false;
        }
        return LegacyAuthImpl.hasCreds();
    }
    readyHint(): string {
        if (Preferences.bleTargetMac().length === 0) {
            return '蓝牙直控未配置：先绑定车机';
        }
        if (LegacyAuth.isCoolingDown()) {
            return 'Legacy 连续 ' + LegacyAuth.getFailCount() + ' 次认证失败 → 冷却 '
                + LegacyAuth.cooldownLeftSec() + 's，期间走云端';
        }
        const hint: string = LegacyAuthImpl.credsHint();
        if (hint.length > 0) {
            return 'Legacy 老钥匙未就绪：' + hint;
        }
        const sess: boolean = LegacyAuth.hasSession();
        return 'Legacy 老钥匙就绪（uid 候选 ' + LegacyFrames.resolveUid11Cands().length
            + ' 个' + (sess ? '，会话在手' : '，待认证') + '）';
    }
    private resolveBudget(budgetMs: number): number {
        if (LegacyAuth.hasSession() && GattProbe.getDevice() !== null
            && GattProbe.getSendChar() !== null) {
            return 0;
        }
        if (GattProbe.getDevice() === null) {
            return Math.min(budgetMs, LegacyCarController.BUDGET_NO_SIGNAL);
        }
        return budgetMs;
    }
    /** 进展感知等待：终态 = 会话在手；进展 = 认证推进 / RSSI / 连接代次 / 下行水位线。 */
    private weakAbort: boolean = false;
    private weakSince: number = 0;
    private async waitSession(budgetMs: number): Promise<boolean> {
        const start: number = Date.now();
        let lastProgressAt: number = start;
        let lastProgressSeq: number = LegacyAuth.getProgressSeq();
        let lastKickAt: number = 0;
        let lastRssi: number = 100;
        let lastGen: number = -1;
        let lastCursor: number = -1;
        for (;;) {
            if (LegacyAuth.hasSession() && GattProbe.getDevice() !== null
                && GattProbe.getSendChar() !== null) {
                return true;
            }
            const now: number = Date.now();
            if (now - start > LegacyCarController.TOTAL_CAP_MS) {
                Logger.add('[Legacy通道] 触及硬封顶 ' + LegacyCarController.TOTAL_CAP_MS
                    + 'ms → 放弃蓝牙（切云端）');
                return false;
            }
            if (now - lastProgressAt >= budgetMs) {
                Logger.add('[Legacy通道] ' + Math.floor((now - lastProgressAt) / 1000)
                    + 's 无任何进展 → 放弃蓝牙（切云端）');
                return false;
            }
            const seq: number = LegacyAuth.getProgressSeq();
            if (seq !== lastProgressSeq) {
                lastProgressSeq = seq;
                lastProgressAt = now;
            }
            else if (GattProbe.getLastConnRssi() !== lastRssi) {
                lastRssi = GattProbe.getLastConnRssi();
                lastProgressAt = now;
            }
            else if (GattProbe.getConnectionGen() !== lastGen) {
                lastGen = GattProbe.getConnectionGen();
                lastProgressAt = now;
            }
            else if (BleDownlink.rxCursor() !== lastCursor) {
                lastCursor = BleDownlink.rxCursor();
                lastProgressAt = now;
            }
            // ★ 3.06.49（回退到 3.03L）：**删掉"等待中信号过弱就放弃"**。
            //   3.03L 的 waitSession 没有 WEAK_RSSI 这一档 —— 它只认"没进展"和硬封顶。
            //   老钥匙车在车尾/地库常年 -105~-110，原来那条会让认证根本不开始就甩云端。
            // 连接活着 + 凭据齐 + 无会话 → 主动跑一次认证（2.5s 间隔防连发）。
            // ★ 订阅在途时绝不 kick：布防侧会在 CCCD 成功后自己跑一轮，
            //   两处同时写特征必撞「The operation is busy」（2.06L 实录三次全 busy）。
            const dev = GattProbe.getDevice();
            const send = GattProbe.getSendChar();
            if (dev !== null && send !== null && LegacyAuthImpl.hasCreds()
                && !LegacyAuth.hasSession() && !LegacyAuth.isRunning()
                && !GattProbe.isSubscribing()
                && now - lastKickAt > 2500) {
                lastKickAt = now;
                Logger.add('[Legacy通道] 等待中主动发起 Legacy 认证');
                LegacyAuth.run(dev, send).then((out) => {
                    Logger.add('[Legacy通道] 自证认证：' + out.title);
                }).catch((e: Error) => {
                    Logger.add('[Legacy通道] 自证认证异常：' + e.message);
                });
            }
            await new Promise<void>((r) => { setTimeout(() => r(), 400); });
        }
    }
    async execute(action: CarAction, budgetMs: number = LegacyCarController.BUDGET_MANUAL): Promise<ControlResult> {
        const spec = findCommand(action);
        if (!LegacyCarController.supports(action)) {
            // 路由层正常会先分流；这里再挡一次，防止任何新调用点绕过 fail-safe。
            return {
                ok: false,
                detail: commandLabel(action) + '未验证老钥匙控车码（当前仅 '
                    + LegacyCarController.supportHint() + '）',
            };
        }
        if (!this.isReady()) {
            return { ok: false, detail: this.readyHint() };
        }
        // ★ 3.06.49（回退到 3.03L）：**删掉"RSSI 过弱就不做认证、直接走云端"**。
        //   3.03L 的 execute 没有任何 RSsi 前置判定，只要 isReady 就往下走。
        //   实测坑：老钥匙车在车尾 -105 以下很常见，原来那条会让解锁直接甩云端（用户体感"没试就失败"）。
        // A 态（会话在手）跳过补订阅；非 A 态先确保下行通知开着，否则收不到 0x21E2/0x24E5
        if (!LegacyAuth.hasSession()) {
            BleDownlink.setCapturing(true);
            GattProbe.armCaptureIfConnected();
        }
        const budget: number = this.resolveBudget(budgetMs);
        const waitStart: number = Date.now();
        this.weakAbort = false;
        this.weakSince = 0;
        Logger.add('[Legacy通道] ' + spec.label + '：无进展预算 ' + budget + 'ms（硬封顶 '
            + LegacyCarController.TOTAL_CAP_MS + 'ms）');
        // ★ 3.06.51：把「两轮各 3s 密文」改成「1.2s 密文 → 直发 → 1.2s 密文」。
        //   实测（20261122 两包，同一版本）：车机认这一帧时 0.2~0.3s 就回 0x24E5；
        //   不认时永远不回。原来的第 2 轮只是**重发同一路密文**（会话没换、密钥没变），
        //   必然再白等 3s —— 解锁 6.7s、锁车链 9s 的浪费全在这里。
        const ready: boolean = await this.waitSession(budget);
        if (!ready) {
            // 认证路拿不到会话 → 兜底直发带 CRC32 凭据的控车帧（ctrl 帧内嵌 uid‖pwd，
            // 理论上不依赖 0x21E2 是否通过；真机若仍沉默，就停在"认证算法未知"这个结论上）。
            const dv0 = GattProbe.getDevice();
            const sc0 = GattProbe.getSendChar();
            if (dv0 !== null && sc0 !== null) {
                Logger.add('[Legacy通道] 无 Legacy 会话 → 兜底直发控车帧（带 CRC32 凭据）');
                try {
                    const rd: string = await LegacyAuth.sendCtrlDirect(dv0, sc0, spec.bleCmd);
                    Logger.add('[Legacy通道] ' + spec.label + ' ✓ 直发成功 ' + rd);
                    return { ok: true, detail: rd + '（未经 0x21E2 认证，直发生效）' };
                }
                catch (ed) {
                    return {
                        ok: false,
                        detail: '蓝牙未就绪（等了 ' + (Date.now() - waitStart) + 'ms 无 Legacy 会话）；直发也失败：'
                            + (ed as Error).message,
                    };
                }
            }
            return {
                ok: false,
                detail: '蓝牙未就绪（等了 ' + (Date.now() - waitStart) + 'ms 无 Legacy 会话）',
            };
        }
        const dev = GattProbe.getDevice();
        const send = GattProbe.getSendChar();
        if (dev === null || send === null) {
            return { ok: false, detail: '蓝牙句柄失效' };
        }
        // ① 密文：有会话时的最快路径，正常 0.3s
        try {
            const r: string = await LegacyAuth.sendCtrl(dev, send, spec.bleCmd);
            Logger.add('[Legacy通道] ' + spec.label + ' ✓ ' + r);
            return { ok: true, detail: r };
        }
        catch (e) {
            const msg: string = (e as Error).message;
            Logger.add('[Legacy通道] ' + spec.label + ' ✗ 密文第 1 轮：' + msg);
            // 认证被明确拒绝时不再往下试（凭据问题换路也等不来）
            if (msg.indexOf('拒绝执行') >= 0) {
                return { ok: false, detail: msg };
            }
        }
        // ② 直发：不依赖会话密钥，同一条链路 0.3s 常能立刻执行
        Logger.add('[Legacy通道] 密文无应答 → 先走直发（CRC32 凭据）');
        try {
            const rd: string = await LegacyAuth.sendCtrlDirect(dev, send, spec.bleCmd);
            Logger.add('[Legacy通道] ' + spec.label + ' ✓ 直发成功 ' + rd);
            return { ok: true, detail: rd };
        }
        catch (ed) {
            Logger.add('[Legacy通道] 直发也未回：' + (ed as Error).message + ' → 密文再试一轮');
        }
        // ③ 密文再试一轮：只有"本拍瞬时丢包"才可能救回来，失败即如实报，交上层走云端
        try {
            const r2: string = await LegacyAuth.sendCtrl(dev, send, spec.bleCmd);
            Logger.add('[Legacy通道] ' + spec.label + ' ✓ 密文第 2 轮成功 ' + r2);
            return { ok: true, detail: r2 };
        }
        catch (e2) {
            const m2: string = (e2 as Error).message;
            Logger.add('[Legacy通道] ' + spec.label + ' ✗ 密文第 2 轮：' + m2);
            return { ok: false, detail: '密文与直发均无应答（' + m2 + '）' };
        }
    }
    async unlock(): Promise<ControlResult> {
        return this.execute('unlock');
    }
    async lock(): Promise<ControlResult> {
        return this.execute('lock');
    }
    /**
     * 锁车联动：与 DK 同款「先锁后补漏」—— 蓝牙只做核心锁车（0x07，安全步），
     * 关空调/熄火/关窗码在老钥匙通道未真机标定，不直发（最坏可能触发相反动作）；
     * 补漏由守护锁车成功后异步走云端，不阻塞、不推翻锁车结论。
     */
    async runLockChain(): Promise<ControlResult> {
        const r = await this.execute('lock', LegacyCarController.BUDGET_AUTO_LOCK);
        return {
            ok: r.ok,
            detail: r.ok ? r.detail + '（先锁已毕，补漏异步进行）' : r.detail,
        };
    }
}
