import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 3.06.13（对齐安卓 3.24.16「扫码线登录失效」常驻提示条）。
 *
 * ## 安卓为什么非要有这条
 *   老钥匙车没有 dk（`hasDk=false`）、车机也不回 0x3D 回执 —— 也就是**锁没锁只能靠云端复核**；
 *   自动解锁失败的兜底同样走云端。云端登录一失效（9002 过期 / 9003 登录失效），
 *   这两条链路**同时**哑掉，用户感受到的只是"蓝牙不好使、又罚站"，根本不知道是登录掉了。
 *   所以安卓把这个状态**常驻**顶到界面上，直到用户重新扫码。
 *
 * ## 口径（与安卓 WatchApiClient 一致）
 *   · 登记：任何云端响应带 9001 / 9002 / 9003 → 记 code + 时刻 + 原文；
 *   · 清除：任何一次云端**成功**响应（安卓是"任何成功响应自动 clearLoginLost"）；
 *   · 静音：点 × 只静音**本次会话**（不落盘），下次冷启动照常弹；
 *   · 展示：每 30s 轮询一次快照 + 回前台重查（本端由 MainTabs 定时器驱动）。
 */
export interface CloudLostInfo {
    lost: boolean;
    code: string;
    at: number;
    msg: string;
    /** 一条可直接上屏的完整文案（含 code 与后果说明）。 */
    banner: string;
}
export class CloudLoginLost {
    private static lostCode: string = '';
    private static lostAt: number = 0;
    private static lostMsg: string = '';
    /** 点 × 后的会话内静音（只在内存，不落盘）。 */
    private static muted: boolean = false;
    /** 从任意云端错误文本里取 9001/9002/9003；没有就返回空串。 */
    static codeOf(raw: string): string {
        if (raw === undefined || raw === null || raw.length === 0) {
            return '';
        }
        const hit: RegExpMatchArray | null = raw.match(/900[123]/g);
        return (hit !== null && hit.length > 0) ? String(hit[0]) : '';
    }
    /** 登记一次登录失效（重复登记只更新时刻/原文，不刷日志）。 */
    static mark(raw: string): void {
        const code: string = CloudLoginLost.codeOf(raw);
        if (code.length === 0) {
            return;
        }
        const first: boolean = CloudLoginLost.lostCode.length === 0;
        CloudLoginLost.lostCode = code;
        CloudLoginLost.lostAt = Date.now();
        CloudLoginLost.lostMsg = raw.length > 160 ? raw.substring(0, 160) : raw;
        // 新的失效事件 → 解除上一次的静音（换了 code 说明是又掉了一次）
        if (first) {
            CloudLoginLost.muted = false;
            Logger.add('[云端登录] ✗ 登录失效（' + code + '）已登记：' + CloudLoginLost.lostMsg);
        }
    }
    /** 任一云端成功响应 → 清掉失效状态。 */
    static clear(why: string = ''): void {
        if (CloudLoginLost.lostCode.length === 0) {
            return;
        }
        Logger.add('[云端登录] ✓ 云端成功响应，清掉失效状态（原 ' + CloudLoginLost.lostCode
            + (why.length > 0 ? '，来源 ' + why : '') + '）');
        CloudLoginLost.lostCode = '';
        CloudLoginLost.lostAt = 0;
        CloudLoginLost.lostMsg = '';
        CloudLoginLost.muted = false;
    }
    static isLost(): boolean {
        return CloudLoginLost.lostCode.length > 0;
    }
    /** 点 ×：只静音本次会话。 */
    static mute(): void {
        CloudLoginLost.muted = true;
        Logger.add('[云端登录] 用户点了 ×：本次会话不再提示（不落盘，重启后照常）');
    }
    static info(): CloudLostInfo {
        const code: string = CloudLoginLost.lostCode;
        const banner: string = code.length === 0 ? ''
            : ('云端登录已失效（' + code + '）—— 蓝牙失败时无法用云端兜底，锁车复核也不可用。'
                + '请到「账号与授权」重新扫码登录。');
        return {
            lost: code.length > 0 && !CloudLoginLost.muted,
            code: code,
            at: CloudLoginLost.lostAt,
            msg: CloudLoginLost.lostMsg,
            banner: banner,
        };
    }
}
