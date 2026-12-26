import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { SettingsBus } from "@normalized:N&&&entry/src/main/ets/common/SettingsBus&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 2026-11-16（用户：「抑制中放临时下车、洗车/小憩模式…」）：
 *
 * ⚠ **先纠正一个容易做错的地方**：这两个功能鸿蒙**早就有了**，本文件不是它们的实现，
 *   只是给「临时下车」补一层**窗口到期**（安卓有、本端原来没有）。
 *
 *   现有实现（不动，全部沿用）：
 *     · 临时下车 = `Preferences.tempParkEnabled()`（键 `temp_park`）：
 *       离开方向**只上锁**、跳过熄火/关窗；走近自动解锁不受影响；
 *       解锁成功后自动关闭（+ 90s 软静默），见 `BleDaemon.autoAction` 的 tempPark 段。
 *     · 洗车/小憩 = `Preferences.carWashEnabled()`（键 `car_wash`）：
 *       两个方向全部自动指令静音；行驶 10s / 断链 10s 两个自愈会自动关。
 *   两者都有 `SettingsBus.setTempPark / setCarWash` 作为唯一写入口（落盘 + 广播 UI）。
 *
 * ───────────────────── 本文件补的是什么（对齐安卓 `InCarProbe.tempAway`）─────────────────────
 *   安卓的临停是个**定时窗口**（`tempUntil`）：到点自己失效，另有 60 分钟硬上限
 *   （`TEMP_AWAY_MAX_MS`），车速 ≥ 5 km/h 立即取消（`cancelTempAway("speed")`）。
 *   本端原来是纯开关，开到就一直在 —— 磁力碰一下开出来的临停如果忘了关，
 *   之后每次离开都"只上锁不熄火/不关窗"，用户会以为车坏了。
 *   ⇒ 这里只做三件事：
 *     ① `enter()`：打开现有开关 + 记到期时刻（磁力触发与手动都能用）；
 *     ② `checkExpire()`：到期 / 车速≥5 自动关（**只关"带到期时刻"的那次**，
 *        用户手动打开、没有到期时刻的临停不碰 —— 手动的意图必须尊重）；
 *     ③ `statusText()`：给 UI 显示还剩多久。
 *   ⚠ 到期时刻放**内存**，进程重启即丢 —— 与"开关本身落盘"配合后的语义是：
 *     重启后开关还在，但不再有到期保护（等价于用户手动开的临停）。
 */
export class TempAway {
    /** 安卓 `TEMP_AWAY_MAX_MS`：临停硬上限 60 分钟。 */
    private static readonly MAX_MS: number = 60 * 60 * 1000;
    /** 到期时刻（0 = 没有带期限的临停）。 */
    private static until: number = 0;
    private static by: string = '';
    /**
     * 进入/刷新临停窗口（对齐 `enterTempAway(minutes, by)`）：分钟数 1~60，再套 60 分钟上限。
     * @param by "mag" = 碰磁铁；"manual" = 界面
     */
    static enter(minutes: number, by: string): void {
        let m: number = Math.floor(minutes);
        if (m < 1) {
            m = 1;
        }
        if (m > 60) {
            m = 60;
        }
        const span: number = Math.min(m * 60000, TempAway.MAX_MS);
        TempAway.until = Date.now() + span;
        TempAway.by = by;
        if (!Preferences.tempParkEnabled()) {
            SettingsBus.setTempPark(true);
        }
        Logger.add('临时下车 ▶ 已进入（' + m + ' 分钟，触发=' +
            (by === 'mag' ? '碰磁铁（跳变/缓进 ≥ 门槛）' : '手动') +
            '）—— 离开方向按临停勾选执行（"' + Preferences.tempParkActionsSel() +
            (Preferences.tempParkActionsSel().length === 0 ? '"= 未勾任何动作，离开不执行' : '"') +
            '）；走近解锁照常，解锁成功即自动结束；到点或车速≥5 也自动结束');
    }
    /** 还在窗口内？（没有到期时刻的"手动临停"不算窗口，由开关本身表达） */
    static active(): boolean {
        return TempAway.until > 0 && Date.now() < TempAway.until && Preferences.tempParkEnabled();
    }
    static remainSec(): number {
        if (!TempAway.active()) {
            return 0;
        }
        return Math.max(0, Math.floor((TempAway.until - Date.now()) / 1000));
    }
    /**
     * 到期检查（`BleDaemon.autoAction` 入口每次都调，代价是两次布尔比较）：
     *   · 开关已被用户/解锁流程关掉 ⇒ 清掉到期时刻；
     *   · 到期 ⇒ 关开关；
     *   · 车速 ≥ 5 km/h ⇒ 关开关（对齐 `cancelTempAway("speed")`：车开走了人当然在车上）。
     * 只处理带到期时刻的那些，手动开的（until=0）一律不动。
     */
    static checkExpire(speedKmh: number): void {
        if (TempAway.until <= 0) {
            return;
        }
        if (!Preferences.tempParkEnabled()) {
            TempAway.until = 0;
            TempAway.by = '';
            return;
        }
        if (speedKmh >= 5) {
            TempAway.until = 0;
            SettingsBus.setTempPark(false);
            Logger.add('临时下车 ▶ 已取消（车速 ' + Math.round(speedKmh) + ' km/h）');
            return;
        }
        if (Date.now() >= TempAway.until) {
            TempAway.until = 0;
            SettingsBus.setTempPark(false);
            Logger.add('临时下车 ▶ 已到期自动结束');
        }
    }
    /** 界面一行读数（带期限的窗口才显示剩余；纯手动开关由开关本身表达）。 */
    static statusText(): string {
        if (!Preferences.tempParkEnabled()) {
            return '未开启';
        }
        if (!TempAway.active()) {
            return '已开启（手动，无期限）';
        }
        const s: number = TempAway.remainSec();
        const mm: number = Math.floor(s / 60);
        const ss: number = s % 60;
        return '已开启（剩 ' + (mm > 0 ? mm + ' 分 ' : '') + ss + ' 秒' +
            (TempAway.by === 'mag' ? '，碰磁铁触发' : '') + '）';
    }
    /** 手动清掉到期时刻（用户关掉开关时顺带调，避免"关掉又开来还剩几秒"的错乱）。 */
    static forget(): void {
        TempAway.until = 0;
        TempAway.by = '';
    }
}
