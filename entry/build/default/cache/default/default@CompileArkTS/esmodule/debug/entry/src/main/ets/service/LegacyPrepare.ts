import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { ConfigStore } from "@normalized:N&&&entry/src/main/ets/common/ConfigStore&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { LegacyFrames } from "@normalized:N&&&entry/src/main/ets/ble/LegacyFrames&";
import { LegacyCipher } from "@normalized:N&&&entry/src/main/ets/ble/LegacyCipher&";
import { LegacyAuth, LegacyAuthImpl } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import { WatchCipher } from "@normalized:N&&&entry/src/main/ets/common/WatchCipher&";
/**
 * ★ 3.03.57L（2026-11-12）：老钥匙（Legacy）准备与手机号抓取。
 *
 * ── 这个文件存在的唯一理由 ────────────────────────────────────────────────
 *   老钥匙认证 = 蓝牙密码（shared_bt_password → pwd14）+ **车主手机号前 11 位（uid11）**。
 *   云端 `watchBlueInfo` **不保证**带手机号：实测同一账号，扫码一次带、静默刷新就不带。
 *   一旦 `scan_phone` 为空，认证必定停在「缺少 uid11 候选」——
 *   现象是**车机连上了却解不开锁**，用户完全看不出是"缺个手机号"。
 *
 *   所以这里做四件事（对齐 2.06L 的 legacyPrepare 口径）：
 *     ① 判族：老钥匙 / DK / 未定，并给出判定依据
 *     ② 缺号时**自动抓取**：账号本身是手机号 → 配置里的 ble_phone → 扫码会话里的号
 *     ③ 材料齐 → 重启守护触发重连认证；不齐 → 明确说缺什么，不笼统"未接入"
 *     ④ 手填入口：用户自己填一次就永久落 `scan_phone`
 *
 * ── 为什么手机号不能只靠扫码 ──────────────────────────────────────────────
 *   两个手机号账号是常见场景（云端登录号 ≠ 蓝牙授权号），车机只认**蓝牙授权账号**。
 *   云端就算给了号，也可能给的是登录号。手填优先，且**永不被扫码覆盖**（见 BydKeyAuth.save）。
 */
/** 老钥匙准备/状态快照（界面直接渲染，不再二次推断）。 */
export interface LegacyStatus {
    /** 'legacy' / 'dk' / ''（未定） */
    family: string;
    /** 判族依据（一句话，直接显示）。 */
    familyWhy: string;
    /** 判族依据来自哪一路（扫码 / 协议号 / 凭据 / 历史台账 / 无）。 */
    familySrc: string;
    /** 是否已拿到蓝牙密码（pwd14 来源）。 */
    hasPwd: boolean;
    /** pwd14 来源：'scan'=云端 shared_bt_password / 'login'=md5(登录密码)[0:14] / ''=无。 */
    pwdSrc: string;
    /** 已存的手机号（明文，仅用于输入框回显 —— 界面其它地方一律用 masked）。 */
    phone: string;
    /** 脱敏手机号（138****8000）。 */
    phoneMasked: string;
    /** uid11 候选个数（手填 + 云端 + 账号兜底）。 */
    uidCands: number;
    /** 认证会话是否在手。 */
    session: boolean;
    /** 连续失败次数 / 冷却剩余秒数（0=未冷却）。 */
    failCount: number;
    cooldownLeft: number;
    /** 扩展控车码开关。 */
    extCodes: boolean;
    /** 车机 MAC 是否已绑定。 */
    macBound: boolean;
    /** 帧算法自检结果（'' = 通过；非空即移植走样，界面必须显示出来）。 */
    selfTest: string;
    /** 是否「缺手机号」这一种可修的就绪缺口。 */
    needPhone: boolean;
}
/** 准备动作的结果。 */
export interface LegacyPrepareResult {
    ok: boolean;
    msg: string;
    family: string;
    source: string;
    why: string;
    /** 本次自动抓到的号（脱敏）；空串=没抓到。 */
    captured: string;
}
export class LegacyPrepare {
    /** 归一成 11 位大陆手机号（去 +86 / 861… / 分隔符）；不像手机号返回空串。 */
    static normalizePhone(raw: string): string {
        let d: string = (raw === undefined || raw === null) ? '' : String(raw);
        d = d.replace(/[^0-9]/g, '');
        if (d.length > 11 && d.substring(0, 2) === '86') {
            d = d.substring(2);
        }
        if (d.length === 11 && d.substring(0, 1) === '1' && d.substring(1, 2) !== '0') {
            return d;
        }
        return '';
    }
    private static mask(phone: string): string {
        return phone.length === 11
            ? phone.substring(0, 3) + '****' + phone.substring(7) : '';
    }
    /** 自检结果缓存：LegacyCipher.selfTest 要暴破 16 位 DH 指数，绝不能每拍都跑。 */
    private static stCache: string = '';
    private static stDone: boolean = false;
    /** 帧算法自检（只跑一次，结果缓存；'' = 通过）。 */
    static selfTestText(): string {
        if (!LegacyPrepare.stDone) {
            const st: string | null = LegacyFrames.selfTest();
            const stc: string | null = LegacyCipher.selfTest();
            LegacyPrepare.stCache = st !== null ? ('帧算法自检失败：' + st)
                : (stc !== null ? ('密文自检失败：' + stc) : '');
            LegacyPrepare.stDone = true;
            if (LegacyPrepare.stCache.length > 0) {
                Logger.add('[老钥匙] ✗ 自检不通过：' + LegacyPrepare.stCache);
            }
            else {
                Logger.add('[老钥匙] ✓ 帧算法 + 密文自检全部通过（基准向量逐字节一致）');
            }
        }
        return LegacyPrepare.stCache;
    }
    /**
     * 当前状态快照（界面/日志共用）。
     * @param light true = 跳过自检（界面定时刷新用；自检只在首次/手动时跑）
     */
    static status(light: boolean = false): LegacyStatus {
        // ★ 3.03.57L：进页面第一眼就要看到"自动抓到的号"（一次性，抓不到就算了）
        LegacyFrames.capturePhoneOnce();
        const fam = Preferences.resolveKeyFamily();
        // ★ 3.06.06：pwd14 不再只看 scan_pwd —— 安卓零扫码路会用 md5(登录密码)[0:14]
        const pwdSrc: string = LegacyFrames.pwd14Source();
        const phone: string = LegacyPrepare.normalizePhone(Preferences.scanGet('phone').trim());
        const selfTest: string = light ? LegacyPrepare.stCache : LegacyPrepare.selfTestText();
        return {
            family: fam.family,
            familyWhy: fam.why,
            familySrc: fam.source,
            hasPwd: pwdSrc.length > 0,
            pwdSrc: pwdSrc,
            phone: phone,
            phoneMasked: LegacyPrepare.mask(phone),
            uidCands: LegacyFrames.resolveUid11Cands().length,
            session: LegacyAuth.hasSession(),
            failCount: LegacyAuth.getFailCount(),
            cooldownLeft: LegacyAuth.cooldownLeftSec(),
            extCodes: Preferences.legacyExtCodes(),
            macBound: Preferences.bleTargetMac().length > 0,
            selfTest: selfTest,
            needPhone: fam.family !== 'dk' && pwdSrc.length > 0
                && LegacyFrames.resolveUid11Cands().length === 0,
        };
    }
    /**
     * 自动抓取老钥匙手机号（只在 scan_phone 为空时跑）。
     *
     * 抓取顺序（命中即停，全部是"本机已有的事实"，不额外请求云端）：
     *   ① 比亚迪账号本身是 11 位手机号（最常见：登录号 = 蓝牙授权号）
     *   ② 配置 JSON 里的 ble_phone / phone / mobile（老版本/导入配置留下的）
     *   ③ 扫码会话里的 cloud_phone（扫码时云端给过、后来被静默刷新丢了）
     *
     * @returns 抓到的手机号；'' = 没抓到
     */
    static autoCapture(): string {
        // ★ 3.06.49（回退到 3.03L 口径，那张"一键准备"截图上的四路）：
        //   ① scan_phone 已有合法号 → 不动（3.03 也是"有就不覆盖"）
        //   ② 登录账号本身是手机号        → 来源「登录账号」
        //   ③ 配置 JSON ble_phone / mobile / byd_phone → 来源「配置(xxx)」
        //   ④ 扫码会话 cloud_phone        → 来源「扫码会话(cloud_phone)」← 这一路 3.06 曾砍掉，现在恢复
        //   每次「一键准备」都走一遍（不再 capturePhoneOnce 只抓一次）。
        const cur: string = LegacyPrepare.normalizePhone(Preferences.scanGet('phone').trim());
        if (cur.length > 0) {
            return '';
        }
        let hit: string = '';
        let from: string = '';
        const acct: string = LegacyPrepare.normalizePhone(Preferences.bydAccount());
        if (acct.length > 0) {
            hit = acct;
            from = '登录账号';
        }
        if (hit.length === 0) {
            try {
                const cfg: string = ConfigStore.getCachedRaw();
                if (cfg.length > 0) {
                    const o = JSON.parse(cfg) as Record<string, string>;
                    const keys: string[] = ['ble_phone', 'phone', 'mobile', 'byd_phone'];
                    for (let i = 0; i < keys.length; i++) {
                        const v: string = LegacyPrepare.normalizePhone((o[keys[i]] || ''));
                        if (v.length > 0) {
                            hit = v;
                            from = '配置(' + keys[i] + ')';
                            break;
                        }
                    }
                }
            }
            catch (e) {
                // 配置格式坏掉就当没有，绝不因为一个坏 JSON 把准备流程整死
            }
        }
        if (hit.length === 0) {
            const cloud: string = LegacyPrepare.normalizePhone(Preferences.scanGet('cloud_phone'));
            if (cloud.length > 0) {
                hit = cloud;
                from = '扫码会话(cloud_phone)';
            }
        }
        if (hit.length > 0) {
            Preferences.scanPutSync('phone', hit);
            Logger.add('[老钥匙] 已自动抓取授权手机号 ' + LegacyPrepare.mask(hit)
                + '（来源 ' + from + '）→ 落盘 scan_phone');
        }
        return hit;
    }
    /**
     * 一键准备（对齐 2.06L legacyPrepare）：判族 → 缺号自动抓 → 重启守护触发认证。
     *
     * @param restart true=材料齐时重启守护（会重新扫描+连接+认证）
     */
    static run(restart: boolean = true): LegacyPrepareResult {
        const fam = Preferences.resolveKeyFamily();
        // ★ 3.06.06：材料齐不齐按 pwd14 来源判（scan / md5(登录密码) 都算齐）
        const pwdSrc: string = LegacyFrames.pwd14Source();
        const mac: string = Preferences.bleTargetMac();
        let captured: string = '';
        let ok: boolean = false;
        let msg: string = '';
        if (fam.family === 'dk') {
            ok = true;
            msg = '本车协议族=DK 新钥匙，无需老钥匙准备（DK 通道走 scan_dk）';
        }
        else {
            if (pwdSrc.length === 0) {
                msg = '老钥匙凭据缺失：二选一 —— ①「扫码授权钥匙」扫一次（云端下发蓝牙密码）；'
                    + '② 在下方填「登录账号 + 密码」（零扫码路：uid11 用账号手机号、pwd14 用 md5(密码)）';
            }
            else {
                const phone: string = LegacyPrepare.normalizePhone(Preferences.scanGet('phone').trim());
                if (phone.length === 0) {
                    captured = LegacyPrepare.autoCapture();
                }
                const after: string = LegacyPrepare.normalizePhone(Preferences.scanGet('phone').trim());
                const cands: number = captured.length > 0 ? 1 : LegacyFrames.resolveUid11Cands().length;
                if (after.length === 0 && cands === 0) {
                    msg = '老钥匙已有密码材料（' + (pwdSrc === 'login' ? 'md5(登录密码)' : '云端蓝牙密码')
                        + '），但缺少授权手机号（uid11）—— 请在下方「老钥匙手机号」填一次'
                        + '（要填**蓝牙授权账号**的号，不是登录号）';
                }
                else if (mac.length === 0) {
                    ok = true;
                    msg = '老钥匙材料齐（手机号 ' + LegacyPrepare.mask(after) + '），但车机 MAC 未绑定：'
                        + '先点「立即连接」，扫到车机后自动绑定';
                }
                else {
                    ok = true;
                    msg = (captured.length > 0
                        ? '已自动抓取授权手机号 ' + LegacyPrepare.mask(captured) + '，'
                        : '老钥匙材料齐（手机号 ' + LegacyPrepare.mask(after) + '，'
                            + (pwdSrc === 'login' ? '密码来自登录账号' : '密码来自扫码下发') + '），')
                        + '正在重连并认证';
                    if (restart) {
                        try {
                            LegacyPrepare.restartGuard();
                        }
                        catch (e) {
                            // 守护没起来时重启无意义，静默跳过（认证会在连接建立后自动跑）
                        }
                    }
                }
            }
        }
        Logger.add('[老钥匙] 准备：' + msg + '｜族=' + (fam.family.length > 0 ? fam.family : '未定')
            + '（' + fam.source + '）');
        return {
            ok: ok,
            msg: msg,
            family: fam.family,
            source: fam.source,
            why: fam.why,
            captured: LegacyPrepare.mask(captured),
        };
    }
    /**
     * 重启守护（本工程的等价入口）。
     *
     * 参考包用的是 `BleDaemon.restartFromUser()`（3.03 系列有这个方法）；本工程 3.06
     * 把它并进了 `reviveNow()`（完整复活：重扫 + 建链 + 认证），对外语义相同。
     * 守护没起来时调用无意义 → 整段吞异常，绝不影响"填个手机号"这件事。
     */
    private static restartGuard(): void {
        try {
            BleDaemon.reviveNow();
        }
        catch (e) {
            Logger.add('[老钥匙] 重启守护失败（忽略）：' + (e as Error).message);
        }
    }
    /**
     * ★ 3.06.06（对齐安卓「零扫码」路）：保存登录账号 + 密码，直接当老钥匙凭据用。
     *
     * 安卓口径（LegacyBleFrames L262-309）：
     *   uid11 = 登录账号手机号（或扫码 shared_bt_phone）
     *   pwd14 = 云端 shared_bt_password；没有就 md5(登录密码)[0:14]
     * ⇒ 老钥匙车「登录过就能控车」，不需要扫码。
     *
     * 本工程此前没有登录 UI，也没有任何地方写 BYD_ACCOUNT / BYD_PASSWORD，
     * 所以这条路在界面上等于不存在。这里补一个显式入口，并把账号里的手机号
     * 顺手补成 uid11 候选（手填号仍然优先，不覆盖）。
     */
    static saveLogin(accRaw: string, pwdRaw: string): LegacyPrepareResult {
        const fam = Preferences.resolveKeyFamily();
        const acc: string = accRaw.trim();
        const pwd: string = pwdRaw.trim();
        if (acc.length < 3 || pwd.length < 3) {
            return {
                ok: false, msg: '登录账号或密码太短：账号填手机号（11 位），密码填比亚迪 App 登录密码',
                family: fam.family, source: fam.source, why: fam.why, captured: '',
            };
        }
        Preferences.setBydCredential(acc, pwd).catch((): void => {
            Logger.add('[老钥匙] ✗ 登录凭据落盘失败');
        });
        const p: string = LegacyPrepare.normalizePhone(acc);
        if (p.length > 0) {
            // ★ 3.06.49（对齐 3.03L 的 setPhone 语义）：填一次就**无条件覆盖** scan_phone，
            //   不再"仅当 scan_phone 为空才写"。原来那种写法让新号永远进不了 uid 候选，
            //   用户看到"已保存"但认证一直用旧号 —— 这就是「零扫码里手机号保存不了」。
            Preferences.scanPutSync('phone', p);
        }
        // pwd14 槽同步写：3.06.49 起 resolvePwd14 只认 scan('pwd')（与 3.03L 一致），
        // 所以零扫码填的密码必须落进这个槽，否则等于没填。
        const md5Hex: string = WatchCipher.md5Hex(pwd);
        if (md5Hex.length >= 28) {
            Preferences.scanPutSync('pwd', md5Hex.slice(0, 28));
        }
        // 换了凭据等于"我知道我在做什么"→ 清冷却，让下一轮立刻重认证
        LegacyAuth.clearCooldown();
        LegacyAuth.clearSession();
        LegacyPrepare.restartGuard();
        const msg: string = '已保存登录凭据（' + (p.length > 0 ? LegacyPrepare.mask(p) : acc)
            + '）：uid 候选已换成该号（排第一），pwd14 = md5(密码)[0:14]，正在重连认证';
        Logger.add('[老钥匙] ' + msg);
        return {
            ok: true, msg: msg,
            family: fam.family, source: fam.source, why: fam.why, captured: p.length > 0 ? LegacyPrepare.mask(p) : '',
        };
    }
    /**
     * 手填/改手机号（永久落 scan_phone，且不会被扫码覆盖）。
     *
     * ★ 3.06.13（对齐安卓 3.24.22 `setLegacyPhone`）：
     *   安卓只收 `replace(/\D/g,'').slice(0,11)` 后 `v.length!==11 || v[0]!=='1'` 判失败，
     *   文案是「请填 11 位手机号（1 开头）」；成功才关层并说「已保存：正在用这个号重新连接车机」，
     *   随后 800ms 触发重连。本端归一与校验同一套（normalizePhone），文案跟齐。
     */
    static setPhone(raw: string): LegacyPrepareResult {
        const p: string = LegacyPrepare.normalizePhone(raw);
        const fam = Preferences.resolveKeyFamily();
        if (p.length === 0) {
            return {
                ok: false,
                msg: '请填 11 位手机号（1 开头）',
                family: fam.family, source: fam.source, why: fam.why, captured: '',
            };
        }
        Preferences.scanPut('phone', p).then((): void => {
            Logger.add('[老钥匙] 手填授权手机号 = ' + LegacyPrepare.mask(p) + '（已落盘 scan_phone）');
        }).catch((): void => {
            Logger.add('[老钥匙] ✗ 手填手机号落盘失败');
        });
        // 手填是"我知道我在做什么"的信号 → 顺手清冷却，否则冷却期内（3.06.46 起 1 分钟）点了也不认证
        LegacyAuth.clearCooldown();
        try {
            LegacyPrepare.restartGuard();
        }
        catch (e) {
            // 同上，忽略
        }
        return {
            ok: true,
            msg: '已保存：正在用这个号重新连接车机（' + LegacyPrepare.mask(p) + '）',
            family: fam.family, source: fam.source, why: fam.why, captured: '',
        };
    }
    /** 重试认证：清冷却 + 清会话 + 重启守护（等价"我确认车就在旁边，再试一次"）。 */
    static retryAuth(): LegacyPrepareResult {
        const fam = Preferences.resolveKeyFamily();
        LegacyAuth.clearCooldown();
        LegacyAuth.clearSession();
        try {
            LegacyPrepare.restartGuard();
        }
        catch (e) {
            // 忽略
        }
        const msg: string = LegacyAuthImpl.hasCreds()
            ? '已清冷却与会话，重连后立即重新认证'
            : '重试前先补凭据：' + LegacyAuthImpl.credsHint();
        Logger.add('[老钥匙] 手动重试认证：' + msg);
        return {
            ok: LegacyAuthImpl.hasCreds(),
            msg: msg,
            family: fam.family, source: fam.source, why: fam.why, captured: '',
        };
    }
    /** 扩展控车码开关（默认关；开了才放行尾箱/寻车/闪灯/熄火/车窗/空调）。 */
    static setExtCodes(on: boolean): void {
        Preferences.setLegacyExtCodes(on).catch((): void => {
            Logger.add('[老钥匙] ✗ 扩展控车码开关落盘失败');
        });
        Logger.add('[老钥匙] 扩展控车码 = ' + (on ? '开（尾箱/寻车/闪灯/熄火/车窗/空调放行）' : '关（仅解锁/上锁）'));
    }
}
