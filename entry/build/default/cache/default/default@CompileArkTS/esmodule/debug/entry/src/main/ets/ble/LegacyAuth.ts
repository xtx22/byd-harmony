import ble from "@ohos:bluetooth.ble";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { BleDownlink, DownCmd } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import type { DownFrame } from "@normalized:N&&&entry/src/main/ets/ble/BleDownlink&";
import { LegacyFrames } from "@normalized:N&&&entry/src/main/ets/ble/LegacyFrames&";
import { LegacyCipher } from "@normalized:N&&&entry/src/main/ets/ble/LegacyCipher&";
import { AuthQuiet } from "@normalized:N&&&entry/src/main/ets/ble/AuthQuiet&";
/**
 * Legacy（老钥匙）握手认证与控车状态机 —— TEA 密文路（对齐官方库）。
 *
 * ★ 2026-10-24 逆转完成（基准记录 4 会话逐字节验证，见本地验证脚本）：
 *   ① 版本帧 → 0x22（真机实证 229/229 应答）
 *   ② 动态 KA 帧（16 位 DH：随机素数 g/p、随机指数 a）→ 车机应答 0x20 带 g2
 *      → shared = g2^a mod p，key = [crc32(shared), crc32(p^g), crc32(pub), crc32(g2)]
 *   ③ UserId 帧（TEA 密文，5B B5 + enc(16B) + F5 FA）→ 车机一般不单独应答
 *   ④ Pwd 帧  （TEA 密文）→ 等 0x21E2 code=1 ⇒ 认证通过
 *   ⑤ 认证通过后同会话发密文 ctrl 帧，等 0x24E5 code=1 / 0x3D 执行确认。
 *
 * 会话态：uid11 + pwd14 + ctrl 序号 + 会话密钥 key（KA 帧每换一轮，key 跟着换）。
 */
export class LegacySession {
    /** 命中的 uid11（蓝牙授权账号手机号前 11 位）。 */
    uid11: string = '';
    /** 14B 蓝牙钥匙密码材料。 */
    pwd14: Uint8Array = new Uint8Array(0);
    /** ctrl 帧序号（BE16），从 1 起、写成功才 +1。 */
    ctrlSeq: number = 1;
    /** 本会话 TEA 密钥（4×u32，由最近一次 KA 交换推导）。 */
    key: number[] = [];
    /** ★ 3.06.19：KA 应答里的 verify（payload[7..8]），只做记录/诊断用（对齐安卓 parseVerifyCode）。 */
    verify: number = -1;
    /**
     * ★ 3.06.24：本会话走**明文 CRC 帧**（key 为空）而非 G_dh 密文帧。
     *   由来：密文路四轮全回 code=37，明文对照轮若被接受就说明车机只认明文形态。
     *   true 时 sendCtrl 用 `LegacyFrames.ctrlFrameCrc`，不吃 key。
     */
    plain: boolean = false;
}
export interface LegacyOutcome {
    ok: boolean;
    title: string;
    detail: string;
    session: LegacySession | null;
}
const VERSION_FRAME: string = '5AA5D1017351FF4AEC29CDBAABF2FBE346E0F5FA';
/** wake/唤醒帧：`5A A5 D5 00 00 F5 FA`（7B，无 CRC、无负载）—— 官方前置序列第一帧。 */
const WAKE_FRAME: string = '5AA5D50000F5FA';
/**
 * ★ 3.06.07（时序整体对齐安卓 3.24.00 `BleAuthSession` 常量）：
 *   唤醒① → 50ms → 唤醒② → 400ms → 版本帧 → 200ms → KA 帧 → 180ms → UserId → 180ms → Pwd。
 *   旧值（120/120/100/80）是黄金实测那台的"最快路径"，对运算慢的车机余量不足 ——
 *   安卓实测同一台车机"版本帧 1 秒后才回包"，900ms 阈值一次过、一次超时，
 *   于是把版本/KA 两步的逐帧超时放到 1600ms（STEP_LEGACY_SLOW_MS）。
 */
const WAKE1_TO_WAKE2_MS = 50;
const WAKE2_TO_VERSION_MS = 400;
/**
 * ★★ 3.06.25（走近提速 · 第 5 条「事件驱动」）：
 *
 *   3.06.07 那一版把「版本帧 → KA」「KA → UserId」「UserId → Pwd」都写成**固定 sleep**，
 *   逻辑是"车机大概要这么久"。但实际链路是应答驱动的：版本帧一回 0x22，就说明车机
 *   已经进了下一状态，再空等 200ms 是白等；KA 一回 0x20 也一样。
 *
 *   现在：每步只留一个**最短守卫**（防同一条 ATT 通道上背靠背写撞 busy），
 *   真正的节拍由"上一帧的应答到达时刻"决定。三段合计省 ~0.6~0.9s。
 *   ⚠ 唤醒②→版本帧仍保留 400ms：那一段**前面没有应答可等**，是车机从休眠醒来的
 *     真实等待，不能砍。
 */
const STEP_GUARD_MS = 60;
/** 兼容旧名：收到版本应答后到发 KA 的守卫（原 200ms 固定等待 → 60ms）。 */
const VERSION_TO_KA_MS = STEP_GUARD_MS;
const STEP_GAP_MS = 350;
/** 认证帧间隔（安卓 AUTH_INTERVAL_MS=180：KA→UserId→Pwd 两跳） */
const AUTH_FRAME_GAP_MS = 180;
/**
 * ★ 3.06.25：KA 应答 → UserId 的间隔。
 *   黄金实测是"KA 应答后 6ms 就发 UserId"——车机一给 0x20，DH 就已完成，可以立刻发。
 *   徒 60ms 守卫（防同连接背靠背写 busy）。
 */
const KA_TO_UID_MS = STEP_GUARD_MS;
/**
 * ★ 3.06.25：UserId → Pwd 的间隔。
 *   安卓 `sendUserIdThenPwd` 是 43ms；原来用了 180ms（多等 137ms/候选 × 候选数）。
 *   取 80ms：既贴近安卓，又给车机留一点解析余量。
 */
const UID_TO_PWD_MS = 80;
/**
 * ★ 3.06.25：应答轮询粒度 100ms → 60ms。
 *   `frameAfter` 是纯内存查表（下行帧早已由通知回调存好），轮询再密也不额外耗射频；
 *   100ms 的粒度等于每帧应答平均多等 50ms，四跳就白扔 ~0.2s。
 */
const STEP_POLL_MS = 60;
/**
 * ★ 3.06.33（用户「全动」第 1 条）：逐帧应答超时 1600 → **800ms**。
 *
 * 依据：车机实测应答多在 100~300ms 回来（KA 应答 0x20、版本应答 0x22 均如此），
 *   1600ms 是给"车机刚休眠/极慢帧"留的余量，代价却是**每次失败都要空等满 1.6s**：
 *   UserId 候选有 2~3 个（手填 phone / 云端 cloud_phone / 扫码 phone_cands），
 *   命中不是第一个时白等 1.6s×N，失败路径更是 4~8s —— 这正是"站到门边还要等"的主因。
 *   800ms 仍有 2.5~8 倍余量；真要遇到慢帧，多判一次失败也只是走外层重建，
 *   而原来那 1.6s 是**确定**白等。
 *
 * ⚠ 回退法：把这三处超时同时改回 1600，其它逻辑不受影响。
 */
const STEP_LEGACY_SLOW_MS = 800;
/** 口令帧应答超时（安卓 STEP_SLOW_MS，原与版本/KA 同档 1600；3.06.33 同步降到 800）。 */
const AUTH_WAIT_MS = 800;
/**
 * ★ 3.06.24：认证应答的"回声窗"。只有在上行写成功之后这么长时间内到的 0x21E2
 *   才算"对我们帧的应答"；超出即视为车机自发推送，**不可**作为认证通过依据。
 *   （实测自发帧与请求无关：23:55:57 那次 code=1 前 4 分钟我们没有上行。）
 */
const AUTH_ECHO_MAX_MS = 1200;
/** 认证排队等待上限（ms），与 DkAuth 同款互斥策略。 */
const QUEUE_WAIT_MS = 2500;
/** 认证会话保鲜阈值：闲置超过该时长则重发 KA 帧（GattProbe 心跳拍里调用）。 */
export const LEGACY_KEEPALIVE_MS = 5 * 60 * 1000;
/**
 * ★ 3.06.33（用户「全动」第 3 条）：**会话可复用的有效期**，与"保鲜节奏"分开。
 *
 * 旧实现把两件事用一个常量（`LEGACY_KEEPALIVE_MS=5min`）表示：
 *   · 5 分钟一到 ⇒ `run()` 判"会话不再有效" ⇒ **整轮从唤醒帧重跑**（~1.5s 起，失败更久）；
 *   · 同时 `keepaliveIfNeeded()` 也 5 分钟发一次 KA 保鲜。
 * 结果是"刚过 5 分钟就降价"——用户走开一会儿回来，必然重认证。
 *
 * 现在拆开：
 *   · `LEGACY_KEEPALIVE_MS` 仍是 **保鲜节奏**（每 5 分钟发一次 KA，换新密钥、让链路不闲、车机侧会话态持续有流量）；
 *   · 本常量为 **可复用窗口**（10 分钟）：保鲜做过一次（`lastAuthOkAt` 被刷新）就顺延，
 *     因此只要链路不断、保鲜没失败，会话可以一直续下去。
 *   · 兜底见 `keepaliveIfNeeded()`：保鲜的 KA 交换失败 ⇒ 立刻清会话（不装"我还新鲜"）。
 */
export const LEGACY_SESSION_TTL_MS = 10 * 60 * 1000;
/**
 * 认证失败冷却：连续失败到上限后暂停自动认证一段时间。
 *
 * ★ 存在的理由（体验护栏，不是花架子）：
 *   Legacy 明文认证在本车**尚未真机通过过**（0x21E2 code=1 从未出现）。
 *   若不设闸，每次靠近解锁都会先跑一整轮认证（~4s）才失败回落云端，
 *   用户体感就是"走近了半天才开"。失败到上限即进入冷却，冷却期内
 *   Legacy 通道直接判未就绪 → 就近daemon立刻走云端，不留体感黑洞。
 *   有新成功则计数清零（万一哪次真过了，立即恢复 BLE 直控）。
 */
export const LEGACY_FAIL_MAX = 3;
/**
 * ★ 3.06.46（用户：「1.61 能老钥匙蓝牙直控，为什么」→「仅与老钥匙相关的更改」）：
 *   冷却 15min → **1min**，回到 1.61 的参数。
 *
 * 1.61 静态分析实证（旧版实现 → `LegacyAuthImpl.recordFail`）：
 *   `cooldownUntil = now + LEGACY_COOLDOWN_MS`，其 `LEGACY_COOLDOWN_MS` 编译期常量是
 *   `0xEA60` = **60000**（日志原话「进入冷却 1 分钟」）。当前版本 15min 是后来的改动。
 *
 * 为什么这一条决定「能不能直控」：
 *   `LegacyCarController.isReady()` 冷却期恒 false ⇒ 上线仲裁根本不进 execute()，
 *   连 `认证路失败 → 兜底直发控车帧（带 CRC32 凭据）` 那条兜底都轮不到跑。
 *   封 15 分钟 = 15 分钟内车在旁边也一律走云端；封 1 分钟 = 下一分钟就能再撞一次窗口。
 * 代价（明写）：车机侧会被更频繁地试认证；号填错时会持续撞，所以 code=40
 *   的「补填车主手机号」提示必须保留（见 runImpl 末段 setLegacyPhonePending）。
 */
export const LEGACY_COOLDOWN_MS = 60 * 1000;
/**
 * ★★★ 3.06.24（2026-11-21 诊断包实证）：「车机忙 / 重复认证」类拒绝码的短退避。
 *
 * 证据：同一 uid/pwd、同一晚，正式认证的密文 UserId/Pwd 帧**四次全部**回
 *   `0x21E2 code=37`（23:53:57/58、23:54:02/03、23:58:47、23:59:08 每轮两帧成对）；
 *   而唐L 那台车同样的流程回的是 `code=40`。所以 37 不是"号码没授权"（用户已确认
 *   该号就是授权账号），更像"帧被拒（密文形态/会话态）"。
 * 关键：**它不该和 40 同权进 15 分钟冷却**。15 分钟封死 ⇒ 冷却期内所有控车走云端，
 *   走近解锁实测从 1.7s 变成 17.2s（其中 15.5s 是空等蓝牙）。
 * 现在 37 只做短退避：5s → 15s → 60s（封顶 60s），且**不计入** failCount。
 */
export const LEGACY_BUSY_BACKOFF_MS = 5000;
/** 37 连续命中的次数（成功或 40 即清零）。 */
/** 37 退避的封顶值（ms）。 */
export const LEGACY_BUSY_MAX_MS = 60 * 1000;
/**
 * ★ 3.06.24：同一连接 / 短时间内不重复跑整轮认证。
 *   病根：旧实现每次连上都重跑「唤醒×2 + 版本 + KA + UID + PWD」，
 *   车机那边同一时刻有两条认证在飞 ⇒ 成对回 37。60s 内最多跑一轮（手动重试除外）。
 *
 * ★ 3.06.46（用户：「仅与老钥匙相关的更改」）：**归零**，回到 1.61 ——
 *   1.61 的导出常量只有 `LEGACY_COOLDOWN_MS / LEGACY_FAIL_MAX / LEGACY_KEEPALIVE_MS`
 *   三个，根本没有这道 60s 闸；它的重试节奏靠"冷却 1 分钟"控制。
 *   两道闸叠加的后果是：冷却 1min 到点后还要再等最多 60s 才能重试，
 *   实际"下一次可试"要 2 分钟，与 1.61 的手感差一倍。
 *   注意：`run()` 里判据是 `Date.now() - lastReplyFailAt < 0`，恒 false ⇒ 整段自然失效，
 *   日志也不会打（不会出现除以 0 的情况）；保留常量名是为了不破坏任何引用点。
 */
export const LEGACY_REAUTH_MIN_GAP_MS = 0;
export class LegacyAuthImpl {
    private session: LegacySession | null = null;
    private running: boolean = false;
    /** ★ 3.06.19：最近一次 KA 应答里的 verify（诊断用；-1=没解析到）。 */
    private lastKaVerify: number = -1;
    private progressSeq: number = 0;
    private lastAuthOkAt: number = 0;
    /** 连续认证失败次数（成功即清零）。 */
    private failCount: number = 0;
    /** 版本帧连续无应答轮数（安卓 3.23.6：满 2 轮就断开重建）。 */
    private verTimeoutStreak: number = 0;
    /** 已请求 GattProbe 断开重建（一拍内由保活拍消费并清零）。 */
    private rebuildRequested: boolean = false;
    /** 冷却截止时刻（epoch ms，0=未冷却）。 */
    private cooldownUntil: number = 0;
    /** ★ 3.06.24：37「车机忙」短退避截止时刻与连续次数。 */
    private busyUntil: number = 0;
    private busyStreak: number = 0;
    /** ★ 3.06.24：上一次跑完整轮认证的时刻（60s 节流用。 */
    private lastAttemptAt: number = 0;
    /** ★ 3.06.24：上一次**车机回过 0x21E2 拒绝码**的时刻（= 车机确实看到并拒了帧）。 */
    private lastReplyFailAt: number = 0;
    /** ★ 3.06.24：本连接上最后一次上行写成功的时刻（判 0x21E2 是否为自发帧）。 */
    private lastUpAt: number = 0;
    /** 直发控车帧（无会话路径）使用的序号计数器。 */
    private static DIRECT_SEQ: number = 1;
    hasSession(): boolean { return this.session !== null; }
    isRunning(): boolean { return this.running; }
    getProgressSeq(): number { return this.progressSeq; }
    getLastAuthOkAt(): number { return this.lastAuthOkAt; }
    getSession(): LegacySession | null { return this.session; }
    getFailCount(): number { return this.failCount; }
    /** ★ 3.06.07：取一次「请断开重建」请求（GattProbe 保活拍调用，取完即清）。 */
    takeRebuildRequest(): boolean {
        if (!this.rebuildRequested) {
            return false;
        }
        this.rebuildRequested = false;
        return true;
    }
    /** 是否处于认证失败冷却期（Legacy 通道此时应直接让位云端）。 */
    isCoolingDown(): boolean {
        return this.cooldownUntil > Date.now();
    }
    /** 冷却剩余秒数（0=未冷却）。 */
    cooldownLeftSec(): number {
        const left: number = this.cooldownUntil - Date.now();
        return left > 0 ? Math.ceil(left / 1000) : 0;
    }
    /** ★ 3.06.24：是否处于「车机忙」短退避（37 专用，别和 15 分钟冷却混为一谈）。 */
    isBusyBackoff(): boolean {
        return this.busyUntil > Date.now();
    }
    busyLeftSec(): number {
        const left: number = this.busyUntil - Date.now();
        return left > 0 ? Math.ceil(left / 1000) : 0;
    }
    /**
     * 记一次认证失败并按需进入冷却。
     *
     * ★ 3.06.49（回退到 3.03L 口径）：**不再按 code 分级**。
     *   3.03L 的 recordFail 静态分析里只有一个 60000 与你给的 code 无关的分支 ——
     *   code=37 也算一次失败，和 40/沉默同样计数，满 LEGACY_FAIL_MAX 就冷却 1 分钟。
     *   3.06.24~48 的「37 → 5s/15s/60s 短退避、不计 failCount」是后来的改良，
     *   但它让 37 场景永远停在"既不成功也不冷却"的中间态；按用户要求与 3.03 对齐后去掉。
     */
    private recordFail(reason: string, code: number = -1): void {
        this.busyStreak = 0;
        this.busyUntil = 0;
        this.failCount++;
        if (this.failCount >= LEGACY_FAIL_MAX) {
            this.cooldownUntil = Date.now() + LEGACY_COOLDOWN_MS;
            Logger.add('[老钥匙] 连续 ' + this.failCount + ' 次认证失败（' + reason
                + '）→ 进入冷却 ' + (LEGACY_COOLDOWN_MS / 60000) + ' 分钟，期间控车直接走云端');
        }
    }
    /** 随机动愿再次尝试（UI「重试蓝牙认证」按钮 / 用户重扫码后调用）。 */
    clearCooldown(why: string = '手动清除'): void {
        const left: number = this.cooldownLeftSec();
        this.failCount = 0;
        this.cooldownUntil = 0;
        this.busyStreak = 0;
        this.busyUntil = 0;
        this.lastAttemptAt = 0;
        this.lastReplyFailAt = 0;
        Logger.add('[老钥匙] 冷却已' + why + (left > 0 ? '（解除剩余 ' + left + 's）' : '')
            + '，下次触发重新走 Legacy 认证');
    }
    private markSuccess(): void {
        this.failCount = 0;
        this.cooldownUntil = 0;
        this.busyStreak = 0;
        this.busyUntil = 0;
    }
    /**
     * ★ 3.06.24：外部（半握手探测）确认「车机认可这套凭据」时调用。
     *   旧实现在这里什么都没记 —— 拿到的成功既不解除冷却也不清失败计数，
     *   于是下一次照样"冷却中"，用户看到的就是"明明通过过一次，还是永远走云端"。
     *   ⚠ 只有**我们主动发了 UserId/Pwd 之后**收到的 code=1 才算（车机在连接时会自发
     *     推 0x21E2，那种不能当认证结果，见 `BleHandshakeProbe` 的取帧口径）。
     */
    noteCarAccepted(how: string): void {
        Logger.add('[老钥匙] ★ 车机认可凭据（' + how + '）→ 清零失败计数/解除冷却');
        this.markSuccess();
    }
    /** 本机是否具备 Legacy 凭据（pwd14 + 至少一个 uid11 候选）。 */
    static hasCreds(): boolean {
        // ★ 3.06.49：这里**不再**调 capturePhoneOnce —— 3.03L 的 hasCreds 只做纯判定，
        //   抓号统一由 LegacyPrepare.autoCapture 在「一键准备」里每次走一遍。
        //   原来那版"只抓一次"会先把一个候选号写进 scan_phone，之后 autoCapture 看到
        //   "已有号"就再不纠正，等于把用户填的号永久挡在门外。
        return LegacyFrames.resolvePwd14() !== null
            && LegacyFrames.resolveUid11Cands().length > 0;
    }
    /** 凭据缺口提示（UI 用）。 */
    static credsHint(): string {
        if (LegacyFrames.resolvePwd14() === null) {
            return '缺少蓝牙钥匙密码：扫码授权的 shared_bt_password，或在「零扫码」填登录账号 + 密码';
        }
        if (LegacyFrames.resolveUid11Cands().length === 0) {
            return '缺少蓝牙授权账号手机号（uid11）：登录账号本身是手机号即可自动取，或手填一次';
        }
        return '';
    }
    clearSession(): void {
        if (this.session !== null) {
            Logger.add('[老钥匙] ⚠ 会话被清除（uid11='
                + this.session.uid11.substring(0, 3) + '****）');
        }
        this.session = null;
    }
    private step(): void {
        this.progressSeq++;
    }
    /** 认证互斥入口（与 DkAuth 同款：并发时排队等待，成功者会话共享）。 */
    async run(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic): Promise<LegacyOutcome> {
        // ★ 3.06.33：复用窗口从 5min 拉到 `LEGACY_SESSION_TTL_MS`（10min）。
        //   保鲜拍每 5min 刷新 `lastAuthOkAt`，所以链路不断时可一直复用，不再"过 5 分钟就整轮重跑"。
        if (this.session !== null && Date.now() - this.lastAuthOkAt < LEGACY_SESSION_TTL_MS) {
            Logger.add('[老钥匙] ✓ 会话仍有效（' + Math.round((Date.now() - this.lastAuthOkAt) / 1000)
                + 's 前认证通过）→ 跳过整轮重新认证');
            return { ok: true, title: '复用已建立的 Legacy 会话',
                detail: '会话建立于 ' + Math.round((Date.now() - this.lastAuthOkAt) / 1000) + 's 前',
                session: this.session };
        }
        // 冷却期内不再跑认证：省下这一轮 ~4s，让控车立刻走云端（见 LEGACY_FAIL_MAX 注释）
        if (this.isCoolingDown()) {
            return { ok: false, title: 'Legacy 认证冷却中（连续失败 ' + this.failCount + ' 次）',
                detail: '冷却剩余 ' + this.cooldownLeftSec() + 's，期间控车直接走云端。'
                    + '确认车机在旁边时可手动重试一次（会立即清除冷却）。', session: null };
        }
        // ★ 3.06.24：37 的短退避（不进冷却，只等几秒）
        if (this.isBusyBackoff()) {
            return { ok: false, title: '车机忙（0x21E2 code=37）→ 短退避 ' + this.busyLeftSec() + 's',
                detail: '不进冷却，' + this.busyLeftSec() + 's 后自动重试一次。',
                session: null };
        }
        // ★ 3.06.24（第 3 条）：车机刚拒过（回过 0x21E2）→ 60s 内不重复跑整轮，避免重连风暴。
        if (this.lastReplyFailAt > 0
            && Date.now() - this.lastReplyFailAt < LEGACY_REAUTH_MIN_GAP_MS) {
            const left: number = Math.ceil((LEGACY_REAUTH_MIN_GAP_MS - (Date.now() - this.lastReplyFailAt)) / 1000);
            Logger.add('[老钥匙] 距上次被拒仅 ' + Math.round((Date.now() - this.lastReplyFailAt) / 1000)
                + 's（阈值 ' + (LEGACY_REAUTH_MIN_GAP_MS / 1000) + 's）→ 本轮不重跑认证');
            return { ok: false, title: '刚被拒过，暂不重跑（' + left + 's 后可再试）',
                detail: '同一连接上重复认证会被车机回 37；' + left + 's 后自动再试一次。',
                session: null };
        }
        if (this.running) {
            const t0: number = Date.now();
            Logger.add('[老钥匙] 已有认证在跑 → 排队等待（最多 ' + QUEUE_WAIT_MS + 'ms）');
            while (this.running && Date.now() - t0 < QUEUE_WAIT_MS) {
                await LegacyAuthImpl.sleep(150);
            }
            if (this.hasSession()) {
                Logger.add('[老钥匙] ✓ 排队期间对方已认证成功 → 直接复用会话');
                return { ok: true, title: '复用并发认证的会话',
                    detail: '排队 ' + (Date.now() - t0) + 'ms 后复用', session: this.session };
            }
            if (this.running) {
                return { ok: false, title: 'Legacy 认证排队超时（另一调用方占用）',
                    detail: '等待 ' + QUEUE_WAIT_MS + 'ms 未空闲', session: null };
            }
        }
        this.running = true;
        // ★ 3.06.26（对齐安卓 3.24.67 认证期 HIGH 优先级）：整轮认证独占链路。
        AuthQuiet.begin('老钥匙认证');
        try {
            return await this.runImpl(dev, sendChar);
        }
        finally {
            AuthQuiet.end('老钥匙认证');
            this.running = false;
        }
    }
    /**
     * 动态 KA 交换：发随机 DH KA 帧 → 等 0x20 应答 → 解析 g2 → 推会话密钥。
     * ★ 应答格式（基准记录实证）：`A5 5A 20 00 00 g2hi g2lo …` —— g2 在**字节 5-6**，
     *   字节 3-4 恒为 00 00（早期按 3-4 解析拿到恒 0，密钥全错，车机不应 0x21E2）。
     * ★★ KA 帧**只能发一次**：车机对每次 KA 收报都会重开 DH 私钥（同一 KA 帧两次
     *   应答 g2 不同，实测 0x5427→0x09D1），双发会导致「用第一次密钥、车机用第二次
     *   状态」永远失配。基准官方时序：版本×1 → KA×1 → 6ms 后 UserId → Pwd。
     * 返回会话密钥（4×u32），失败 null。
     */
    private async kaExchange(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic, g2Mode: number = 0): Promise<number[] | null> {
        const mk = LegacyCipher.makeKaFrame();
        const base: number = BleDownlink.rxCursor();
        if (!(await this.write(dev, sendChar, mk.frame, 'KA 帧（G_dh 挑战，明文）'))) {
            return null;
        }
        const t0: number = Date.now();
        let g2: number = -1;
        while (Date.now() - t0 < STEP_LEGACY_SLOW_MS) {
            await LegacyAuthImpl.sleep(50);
            const fr = BleDownlink.frameAfter(DownCmd.KA, base);
            if (fr !== null && fr.raw.length >= 24) {
                // ★★★ 3.06.18（诊断包 09:36 复盘）：**字节偏移整体错位**，两个都是坑：
                //   ① 原来把 status 读在 raw[9]（char 18-19）—— 那是 **payload[7]**，
                //      本车实测 14 轮全是随机值（15/62/DA/74/11/21/02/0D/29/FA/5B/3D/7B/E3），
                //      于是每一轮 KA 都被判"status 非 0/0xFF → 本轮作废"，**一次都没走到 UserId**；
                //   ② 原来把 g2 读在 raw[5..6]（char 10-13）—— 那是 payload[3..4]，
                //      本车这四字节恒为 `00 01`，所以日志里 g2 永远是 0x1（DH 绝不可能是 1）。
                //   本车 0x20 应答的真实结构（payload = 去掉 A5 5A 前缀与 F5 FA 尾巴）：
                //     payload: 20 00 00 00 01 | 55 88 15 F1 | 00 00 | C6 8C 53 19 | 3A
                //              op  flag/seq   g2(2B)      verify(2B) 车机 ID(4B)   crc
                //     · g2     = payload[5..6] → raw char 14-17；
                //     · verify = payload[7..8] → raw char 18-21（安卓 `parseVerifyCode`，只记录）；
                //     · status = payload[9]    → raw char 22-23（本车 14 轮恒 0x00）。
                //   g2Mode=1 时改读后半 `payload[7..8]`（若车机把 g2/verify 顺序反过来，这一轮能兜住）。
                const p = 4; // payload 起点在 raw 字符串里的 char 偏移（A5 5A = 4 chars）
                // ★★ 3.06.50（回退到 3.03L 实测口径，这是"老钥匙通道不通"的真根因）：
                //   3.03L kaExchange 的静态分析里是 `raw.substring(0xA, 0xE)` —— 整帧 char 10..14，
                //   即 payload[3..4]（本车示例：0x20 应答 `A55A200000539565E0…` → g2=0x5395）。
                //   3.06.18 把这里改成 char 14..18（payload[5..6]），依据是**唐L(DK) 车**的应答形态；
                //   老钥匙车（PLATE_1001 / PLATE_1002）在 payload[5..6] 上不是挑战，派生出的 G_dh
                //   密钥全错 → 车机解不开 UserId/Pwd → 既不回 0x21、也不回 code=40，表现就是**彻底沉默**。
                //   g2Mode=1 保留旧窗口（char 14..18）做对照，便于新车型诊断。
                const g2Off: number = g2Mode === 0 ? 6 : 10;
                const altOff: number = g2Mode === 0 ? 10 : 6;
                const raws: string = fr.raw;
                const g2Hex: string = raws.substring(p + g2Off, p + g2Off + 4);
                const altHex: string = raws.substring(p + altOff, p + altOff + 4);
                const verHex: string = raws.substring(p + 14, p + 18);
                const stHex: string = raws.substring(p + 18, p + 20);
                const v: number = parseInt(g2Hex, 16);
                const st: number = parseInt(stHex, 16);
                const ver: number = parseInt(verHex, 16);
                const alt: number = parseInt(altHex, 16);
                if (!isNaN(v)) {
                    g2 = v;
                }
                if (!isNaN(ver)) {
                    this.lastKaVerify = ver;
                }
                Logger.add('[老钥匙] << KA 应答 ' + raws + ' → g2(c' + g2Mode + ')=0x'
                    + (g2 >= 0 ? g2.toString(16).toUpperCase() : '?')
                    + '（对照窗口 ' + (g2Mode === 0 ? 'payload[5..6]' : 'payload[3..4]') + '=0x'
                    + (isNaN(alt) ? '?' : alt.toString(16).toUpperCase()) + '）'
                    + ' verify=0x' + (isNaN(ver) ? '?' : ver.toString(16).toUpperCase())
                    + ' status=0x' + (isNaN(st) ? '?' : st.toString(16).toUpperCase()));
                // ★ 3.06.50（对齐 3.03L）：3.03L 的 kaExchange **没有任何 status/verify 校验**，
                //   拿到 g2 就直接 deriveKey。这里只保留"g2 解析不出来（NaN）才作废"，
                //   status/verify 只记录不判死 —— 各车型 payload 尾部排布不同，硬判会把能用的车杀掉。
                if (isNaN(v)) {
                    Logger.add('[老钥匙] ✗ KA 应答 g2 解析失败（原始 ' + raws + '）');
                    return null;
                }
                break;
            }
        }
        if (g2 < 0) {
            Logger.add('[老钥匙] ✗ 等待 0x20 超时');
            return null;
        }
        // ★ 不再补写 KA（车机每次收 KA 都重开私钥，双发必失配）；小停顿后直接推密钥，
        //   由调用方立即发 UserId —— 基准官方时序：应答→UserId 仅 6ms。
        await LegacyAuthImpl.sleep(KA_TO_UID_MS);
        return LegacyCipher.deriveKey(mk.g, mk.p, mk.a, mk.pub, g2);
    }
    private async runImpl(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic): Promise<LegacyOutcome> {
        // ── 0. 帧算法自检（明文帧向量 + 基准密文全链路）──
        const st: string | null = LegacyFrames.selfTest();
        if (st !== null) {
            return { ok: false, title: 'Legacy 帧算法自检失败：' + st,
                detail: '帧没发（算法移植走样时第一行日志就能看出来）。', session: null };
        }
        const stc: string | null = LegacyCipher.selfTest();
        if (stc !== null) {
            return { ok: false, title: 'Legacy 密文自检失败：' + stc,
                detail: 'TEA/DH 移植走样，帧没发。', session: null };
        }
        const pwd14: Uint8Array | null = LegacyFrames.resolvePwd14();
        const cands: string[] = LegacyFrames.resolveUid11Cands();
        if (pwd14 === null || cands.length === 0) {
            return { ok: false, title: 'Legacy 凭据缺失', detail: LegacyAuthImpl.credsHint(),
                session: null };
        }
        Logger.add('[老钥匙] 凭据：' + LegacyFrames.credSummary());
        // ★ 3.06.24：记下本轮开始时刻（60s 节流 + 冷却分级都以它为基准）。
        this.lastAttemptAt = Date.now();
        // ── ⓪ 唤醒（单帧，3.03L 口径：3.03 的 runImpl 只写一次 WAKE_FRAME）──────────
        await this.write(dev, sendChar, LegacyAuthImpl.unhex(WAKE_FRAME), '唤醒帧（明文）');
        await LegacyAuthImpl.sleep(WAKE2_TO_VERSION_MS);
        // ── ① 版本帧 → 0x22（只看有没有应答；3.03L 不校验 ver、不做断链重建）──
        const r1 = await this.sendAndWait(dev, sendChar, VERSION_FRAME, DownCmd.VERSION, STEP_LEGACY_SLOW_MS);
        if (!r1) {
            this.verTimeoutStreak = 0;
            return { ok: false, title: 'Legacy 握手失败：版本帧无 0x22 应答',
                detail: '车机可能休眠或不在 25s 存活窗口内，靠近车门重试。', session: null };
        }
        this.verTimeoutStreak = 0;
        this.step();
        await LegacyAuthImpl.sleep(VERSION_TO_KA_MS);
        // ── ② 一次 KA 服务全部候选（3.03L：kaExchange 在候选循环之外，只换一次密钥）──
        const key: number[] | null = await this.kaExchange(dev, sendChar);
        if (key === null) {
            return { ok: false, title: 'Legacy 握手部分成功：KA 帧无 0x20 应答',
                detail: '版本对齐但车机不进 KA 阶段 —— 常见于车机休眠或钥匙未在车机侧激活。',
                session: null };
        }
        this.step();
        // ── ③ 逐候选发 UserId/Pwd → 0x21E2 ─────────────────────────────────────
        //   ★ 3.06.49（回退到 3.03L）：同一密钥跑完所有候选；不判自发帧；
        //     不做 g2c1 死马诊断轮；不做明文对照轮。
        let lastCode: number = -1;
        for (let ci = 0; ci < cands.length; ci++) {
            const uid11: string = cands[ci];
            const masked: string = uid11.substring(0, 3) + '****' + uid11.substring(9);
            const uidFr: Uint8Array = LegacyCipher.encUserIdFrame(uid11, key);
            const pwdFr: Uint8Array = LegacyCipher.encPwdFrame(pwd14, key);
            const wUid: boolean = await this.write(dev, sendChar, uidFr, '用户ID·G_dh密文 ' + masked);
            if (!wUid) {
                continue;
            }
            await LegacyAuthImpl.sleep(UID_TO_PWD_MS);
            const basePwd: number = BleDownlink.rxCursor();
            const wPwd: boolean = await this.write(dev, sendChar, pwdFr, '口令·G_dh密文 ' + masked);
            if (!wPwd) {
                continue;
            }
            const auth = await this.waitAuth(basePwd, '等口令应答（密文，' + masked + '）');
            if (auth === null) {
                lastCode = -1;
                Logger.add('[老钥匙] 候选 ' + masked + ' 无应答，换下一个');
                continue;
            }
            if (auth.code === 1) {
                const s = new LegacySession();
                s.uid11 = uid11;
                s.pwd14 = pwd14.slice(0, 14);
                s.ctrlSeq = 1;
                s.key = key;
                s.verify = this.lastKaVerify;
                this.session = s;
                this.lastAuthOkAt = Date.now();
                this.markSuccess();
                Logger.add('[老钥匙] ★ 认证通过（0x21E2 code=1）命中 uid11=' + masked
                    + ' —— 可以发车控帧了');
                return {
                    ok: true,
                    title: '★★ Legacy 老钥匙认证通过（0x21E2 code=1）—— 全软件控车可用！',
                    detail: '命中 uid11=' + masked + '（候选 ' + (ci + 1) + '/' + cands.length
                        + '）。解锁/锁车按钮已就绪。',
                    session: s,
                };
            }
            lastCode = auth.code;
            Logger.add('[老钥匙] 候选 ' + masked + ' 被拒 code=' + auth.code);
        }
        // 车机沉默或明确拒绝 —— 凭据层的结果（区别于上面的链路失败）。
        if (lastCode >= 0) {
            this.lastReplyFailAt = Date.now();
        }
        if (lastCode === -1) {
            this.recordFail('认证帧无应答', -1);
            return { ok: false,
                title: 'Legacy 认证无应答（' + cands.length + ' 个候选 UserId/Pwd 全发过，车机没回 0x21）',
                detail: '已试 ' + this.failCount + ' 次。凭据：' + LegacyFrames.credSummary(),
                session: null };
        }
        this.recordFail('code=' + lastCode, lastCode);
        const verTxt: string = this.lastKaVerify >= 0
            ? '0x' + this.lastKaVerify.toString(16).toUpperCase() : '未解析';
        return { ok: false,
            title: 'Legacy 认证被拒：0x21E2 code=' + lastCode + '（' + cands.length + ' 个候选全试过）',
            detail: (lastCode === 40
                ? '40=凭据不认：候选号都不是车机绑定的手机号，或 pwd14 不对。'
                : '非常见拒绝码。')
                + 'KA verify=' + verTxt + '（本端当前不参与运算）。'
                + '凭据：' + LegacyFrames.credSummary(),
            session: null };
    }
    /**
     * ★ 直发控车帧（不走 0x21E2 认证，但走真实 TEA 密文）。
     *
     * why：ctrl 帧内嵌 CRC32(uid11‖pwd14)，凭据**随帧一起下发**；先做一轮动态
     *   KA 交换拿到会话密钥，再发密文 ctrl —— 与官方帧字节结构完全一致，
     *   问车机：不跑 0x21E2 认证流程，直接给带凭据的密文控车帧认不认？
     * 只在认证失败或无会话时作为兜底尝试，绝不替代正常认证。
     */
    async sendCtrlDirect(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic, cmd: number): Promise<string> {
        const pwd14: Uint8Array | null = LegacyFrames.resolvePwd14();
        const cands: string[] = LegacyFrames.resolveUid11Cands();
        if (pwd14 === null || cands.length === 0) {
            throw new Error('没有 Legacy 凭据（pwd14 / uid11），无法直发');
        }
        const key: number[] | null = await this.kaExchange(dev, sendChar);
        if (key === null) {
            throw new Error('KA 交换失败（无 0x20 应答），无法直发');
        }
        const seq: number = LegacyAuthImpl.DIRECT_SEQ++;
        const fr: Uint8Array = LegacyCipher.encCtrlFrame(cmd, seq, cands[0], pwd14, key);
        const BUSY_BACKOFF_MS: number[] = [300, 800, 1500];
        let written: boolean = false;
        for (let attempt = 0; attempt < 3 && !written; attempt++) {
            try {
                sendChar.characteristicValue = fr.buffer;
                await dev.writeCharacteristicValue(sendChar, ble.GattWriteType.WRITE);
                written = true;
            }
            catch (e) {
                const m: string = (e as Error).message;
                if ((m.indexOf('busy') >= 0 || m.indexOf('only after the previous callback') >= 0)
                    && attempt < 2) {
                    await LegacyAuthImpl.sleep(BUSY_BACKOFF_MS[attempt]);
                    continue;
                }
                throw new Error('直发控车帧写入失败：' + m);
            }
        }
        if (!written) {
            throw new Error('直发控车帧写入失败：多次重试仍 busy');
        }
        Logger.add('[老钥匙] >> 直发控车帧 cmd=0x' + LegacyAuthImpl.hex2(cmd)
            + ' seq=' + seq + ' ' + LegacyFrames.bytesHex(fr));
        const r: string = await this.waitExec(seq, 1500);
        Logger.add('[老钥匙] 直发结果：' + r);
        return r;
    }
    /**
     * 发车控帧（须先 run() 认证通过且连接未断）。
     * 帧：ctrlFrameCrc(cmd, seq, uid11, pwd14)；等 0x24E5 code=1 / 0x3D 执行确认。
     * busy 重试与 counter 语义照搬 DkAuth.sendCtrl（车机没收到帧 = seq 未消耗）。
     */
    async sendCtrl(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic, cmd: number): Promise<string> {
        const s: LegacySession | null = this.session;
        if (s === null) {
            throw new Error('没有有效 Legacy 会话（先认证）');
        }
        const BUSY_BACKOFF_MS: number[] = [300, 800, 1500];
        let usedSeq: number = s.ctrlSeq;
        let written: boolean = false;
        for (let attempt = 0; attempt < 3 && !written; attempt++) {
            // ★ 3.06.24：按会话形态选帧 —— 明文会话用 ctrlFrameCrc（不吃 key），密文会话照旧。
            const fr: Uint8Array = s.plain
                ? LegacyFrames.ctrlFrameCrc(cmd, s.ctrlSeq, s.uid11, s.pwd14)
                : LegacyCipher.encCtrlFrame(cmd, s.ctrlSeq, s.uid11, s.pwd14, s.key);
            try {
                sendChar.characteristicValue = fr.buffer;
                await dev.writeCharacteristicValue(sendChar, ble.GattWriteType.WRITE);
                written = true;
                usedSeq = s.ctrlSeq;
                s.ctrlSeq++;
                this.lastUpAt = Date.now();
                Logger.add('[老钥匙] >> 控车帧[' + (s.plain ? '明文CRC' : 'G_dh密文') + '] cmd=0x'
                    + LegacyAuthImpl.hex2(cmd) + ' seq=' + usedSeq + ' ' + LegacyFrames.bytesHex(fr));
            }
            catch (e) {
                const m: string = (e as Error).message;
                if ((m.indexOf('busy') >= 0 || m.indexOf('only after the previous callback') >= 0)
                    && attempt < 2) {
                    const gap: number = BUSY_BACKOFF_MS[attempt];
                    Logger.add('[老钥匙] 写入瞬态失败（' + m + '），' + gap + 'ms 后重写');
                    await LegacyAuthImpl.sleep(gap);
                    continue;
                }
                throw new Error('控车帧写入失败：' + m);
            }
        }
        if (!written) {
            throw new Error('控车帧写入失败：多次重试仍 busy');
        }
        return this.waitExec(usedSeq, 1200);
    }
    /**
     * 等执行结果帧：0x24E5（code 在 raw 字节 5）或 0x3D（执行确认）。
     * @param seq 本次发出的 ctrl 序号（仅用于回执文案）
     * ★ 3.06.51：超时从 3s 缩短为默认 1200ms。实测（PLATE_1003 / PLATE_1002 两包）
     *   车机若认这一帧，回 0x24E5 只用 0.2~0.3s；3s 只是让"不认"的车白等 3s，
     *   两轮就是 6s，直接拖垮解锁/锁车的体感。
     */
    private async waitExec(seq: number, timeoutMs: number = 1200): Promise<string> {
        const base: number = BleDownlink.rxCursor();
        const t0: number = Date.now();
        while (Date.now() - t0 < timeoutMs) {
            await LegacyAuthImpl.sleep(STEP_POLL_MS);
            const fE5 = BleDownlink.frameAfter(DownCmd.CTRL, base);
            if (fE5 !== null && fE5.raw.length >= 12) {
                const code: number = LegacyAuthImpl.byteAt(fE5.raw, 5);
                Logger.add('[老钥匙] << 24E5 cmdEcho=0x' + LegacyAuthImpl.hex2(LegacyAuthImpl.byteAt(fE5.raw, 4))
                    + ' code=' + code + ' seq=' + seq + ' ' + fE5.raw);
                if (code === 1) {
                    return '车机执行成功（0x24E5 code=1，seq=' + seq + '）';
                }
                throw new Error('车机拒绝执行：code=' + code + '（帧 ' + fE5.raw + '）');
            }
            const f3d = BleDownlink.frameAfter(DownCmd.CTRL2, base);
            if (f3d !== null) {
                return '车机确认已执行（0x3D，seq=' + seq + '）';
            }
        }
        throw new Error('车机未回执行结果帧（' + (timeoutMs / 1000) + 's 超时）');
    }
    /**
     * 会话保鲜：闲置超阈值且连接活着 → 新一轮 KA 交换（重置会话计时，同时换新密钥）。
     * 由 GattProbe 心跳拍调用；返回是否发了保鲜帧（发了就不再发设备名心跳）。
     */
    async keepaliveIfNeeded(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic): Promise<boolean> {
        if (this.session === null || this.running) {
            return false;
        }
        if (Date.now() - this.lastAuthOkAt < LEGACY_KEEPALIVE_MS) {
            return false;
        }
        Logger.add('[老钥匙] 会话闲置超 5 分钟 → 新一轮 KA 交换保鲜');
        // ★ 3.06.26：KA 交换同样占链路 —— 与整轮认证共用同一把独占锁。
        AuthQuiet.begin('老钥匙会话保鲜');
        let key: number[] | null = null;
        try {
            key = await this.kaExchange(dev, sendChar);
        }
        finally {
            AuthQuiet.end('老钥匙会话保鲜');
        }
        if (key === null) {
            // ★ 3.06.33（用户「全动」第 3 条·兜底）：保鲜的 KA 交换失败 ⇒ **立刻清会话**。
            //   旧实现无论成败都 `lastAuthOkAt = now`，等于骗自己"我还新鲜"：
            //   车机侧会话其实已丢，接下来发的控车帧用错密钥、静默失败，用户看到的是"点了没反应"。
            //   宁可掉回"要重新认证"，也不要带着失效密钥假装在线。
            Logger.add('[老钥匙] ✗ 保鲜 KA 交换失败 → 清会话（避免拿失效密钥继续发帧）');
            this.clearSession();
            return true;
        }
        if (this.session !== null) {
            this.session.key = key;
        }
        this.lastAuthOkAt = Date.now();
        return true;
    }
    // ── 底层收发 ─────────────────────────────────────────────────────────
    /**
     * 写特征（带 busy 退避重试）。
     * ★ 为什么要重试：布防探测的 CCCD 订阅与认证写会撞车，实测连出 3 次
     *   "The operation is busy"（06:52:33 实录）—— 不重试的话整轮认证白跑 6s。
     */
    private async write(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic, bytes: Uint8Array, what: string = ''): Promise<boolean> {
        const backoff: number[] = [200, 600, 1200];
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                sendChar.characteristicValue = bytes.buffer;
                await dev.writeCharacteristicValue(sendChar, ble.GattWriteType.WRITE);
                // ★ 3.06.24（第 4 条）：上行帧带**用途标签**入日志，与下行对称。
                //   旧日志只有裸 hex，事后无法判断「这条 0x21E2 是回给哪一帧的」。
                Logger.add('[老钥匙] >> ' + (what.length > 0 ? '[' + what + '] ' : '')
                    + bytes.length + 'B ' + LegacyFrames.bytesHex(bytes));
                this.lastUpAt = Date.now();
                return true;
            }
            catch (e) {
                const m: string = (e as Error).message;
                if ((m.indexOf('busy') >= 0 || m.indexOf('not complete') >= 0
                    || m.indexOf('not established') >= 0) && attempt < 2) {
                    await LegacyAuthImpl.sleep(backoff[attempt]);
                    continue;
                }
                Logger.add('[老钥匙] 写特征失败：' + m);
                return false;
            }
        }
        return false;
    }
    /** 等指定命令码应答（水位线口径，与 BleHandshakeProbe.sendAndWait 同款；3.06.20 返回帧体供版本号校验）。 */
    private async sendAndWait(dev: ble.GattClientDevice, sendChar: ble.BLECharacteristic, hex: string, expect: number, timeoutMs: number): Promise<DownFrame | null> {
        const base: number = BleDownlink.rxCursor();
        if (!(await this.write(dev, sendChar, LegacyFrames.hexToBytes(hex) ?? new Uint8Array(0)))) {
            return null;
        }
        const t0: number = Date.now();
        while (Date.now() - t0 < timeoutMs) {
            await LegacyAuthImpl.sleep(STEP_POLL_MS);
            const fr = BleDownlink.frameAfter(expect, base);
            if (fr !== null) {
                return fr;
            }
        }
        Logger.add('[老钥匙] ✗ 等待 0x' + LegacyAuthImpl.hex2(expect) + ' 超时');
        return null;
    }
    /**
     * 等 0x21 认证帧并解析 code（A5 5A 21 E2 <code>，code 在 raw 字节 4）。
     *
     * ★ 3.06.24（**防假会话**）：必须只在 `base` 之后**新到的帧**里取，并且**只能取一次**，
     *   一旦是车机在连接时**自发**推来的 0x21E2（我们没发帧）就不能当认证结果。
     *   证据：21 款宋 PLUS 那次 23:55:57 收到 code=1，但同一时刻我们**没有任何上行帧**
     *   —— 它和凭据无关。旧实现 `frameAfter(AUTH, base)` 不分来源，可能把它当成功，
     *   从而建出一个假会话（后面所有控车帧都白给）。
     *   现在：日志里明确标注「自发帧（不可作为认证凭据）」，调用方按 `spontaneous` 丢弃。
     */
    private async waitAuth(base: number, context: string = ''): Promise<{
        code: number;
        raw: string;
        spontaneous: boolean;
    } | null> {
        const tag: string = context.length > 0 ? '[' + context + '] ' : '';
        const t0: number = Date.now();
        while (Date.now() - t0 < AUTH_WAIT_MS) {
            await LegacyAuthImpl.sleep(STEP_POLL_MS);
            const fr = BleDownlink.frameAfter(DownCmd.AUTH, base);
            if (fr !== null) {
                let code = -1;
                if (fr.raw.length >= 10) {
                    const v: number = parseInt(fr.raw.substring(8, 10), 16);
                    if (!isNaN(v)) {
                        code = v;
                    }
                }
                // 上行帧是否紧跟在本帧之前 1.2s 内（认证应答必须在请求之后）
                const sentAgo: number = this.lastUpAt > 0 ? Date.now() - this.lastUpAt : -1;
                const spontaneous: boolean = sentAgo < 0 || sentAgo > AUTH_ECHO_MAX_MS;
                Logger.add('[老钥匙] 收到认证帧 ' + tag + fr.raw + ' → code=' + code
                    + '（上一上行帧 ' + (sentAgo < 0 ? '无记录' : sentAgo + 'ms 前')
                    + (spontaneous ? ' ⇒ **自发帧，不作为认证凭据**' : ' ⇒ 视为对本帧的应答') + '）');
                return { code: code, raw: fr.raw, spontaneous: spontaneous };
            }
        }
        return null;
    }
    /** hex 字符串 → 字节（不足长度返回空数组）。 */
    static unhex(h: string): Uint8Array {
        return LegacyFrames.hexToBytes(h) ?? new Uint8Array(0);
    }
    static byteAt(rawHex: string, byteIdx: number): number {
        const v: number = parseInt(rawHex.substring(byteIdx * 2, byteIdx * 2 + 2), 16);
        return isNaN(v) ? -1 : v;
    }
    static hex2(v: number): string {
        const s: string = (v & 0xFF).toString(16).toUpperCase();
        return s.length < 2 ? '0' + s : s;
    }
    static sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => { setTimeout(() => resolve(), ms); });
    }
}
export const LegacyAuth = new LegacyAuthImpl();
