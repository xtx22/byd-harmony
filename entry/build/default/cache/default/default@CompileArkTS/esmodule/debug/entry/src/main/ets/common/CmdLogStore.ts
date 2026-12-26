import type common from "@ohos:app.ability.common";
import fs from "@ohos:file.fs";
import promptAction from "@ohos:promptAction";
import util from "@ohos:util";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 控车台账（对应安卓 CmdLogStore：每一次控车都留痕，可导出复盘）。
 *
 * 记什么：时间、指令、触发方式（手动/自动·走近/自动·离开）、通道（蓝牙/云端）、
 *         结果、详情、耗时。
 * 存哪：应用沙箱 filesDir/cmd_log.json（环形，最多 500 条），另可导出 CSV。
 * 为什么单独存文件而不是 preferences：台账会持续变长，preferences 更适合放配置项。
 */
const MAX_ENTRIES = 500;
/**
 * ★ 2026-11-08（用户：「台账列表仅显示及保留最近三天」）：超出天数的记录在落盘前裁掉。
 * ★ 2026-11-17（用户：「app.log 及操作台账保存…跟随我自己设置的保留上限天数」）：
 *   不再写死 3 天，改为**跟随调试页那个「保留天数」**（`Logger.getKeepDays()`，
 *   落盘在 `Preferences.logKeepDays()`）。日志与台账从此是同一个口径。
 */
const DEFAULT_KEEP_DAYS = 3;
/** 当前生效的保留天数（读 Logger 的单一来源，缺省 3 天）。 */
function keepDaysNow(): number {
    const d: number = Logger.getKeepDays();
    return d > 0 ? d : DEFAULT_KEEP_DAYS;
}
/** 「今天/昨天/前天」的零点时间戳（days=3 → 前天 00:00）。 */
export function daysAgoStart(days: number): number {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (days - 1));
    return d.getTime();
}
export interface CmdLogEntry {
    ts: number;
    action: string; // CarAction
    label: string; // 中文名
    trigger: string; // 手动 / 自动·走近 / 自动·离开
    channel: string; // 蓝牙 / 云端 / 无通道
    ok: boolean;
    detail: string;
    costMs: number;
    /**
     * ★ 3.06.88（用户给出微动台账格式）：
     * 微动条目的**行内短状态**，第二行渲染成「微动·解锁·已下发」这种一句话。
     * 取值：`已下发` / `已下发(重发：撞收链)` / `失败(车控帧写入失败)` …
     * 非微动条目为空，沿用原来的触发方式 + 详情行排版。
     */
    note?: string;
    /** ★ 2026-10-17：指令已下发但没等到车端回执（安卓口径 uncertain，界面上是黄色「未确认」）。 */
    uncertain?: boolean;
    /** ★ 2026-10-17：本该动作、但被门槛挡下（开关关闭/车况门控/冷却…），界面上是灰色「未执行」。 */
    skipped?: boolean;
    /**
     * ★ 2026-10-27（用户：「同一次自动锁车合并为一条日志后，会显示失败」）：
     * 主目标（锁车）已成功、但附加步骤（熄火/关车窗）有失败 → 橙「部分完成」。
     *
     * 为什么必须单独一档：三件套合并成一条后，如果沿用「所有步骤都成功才算成功」，
     * 只要关车窗云端抖一下（拿不到 requestSerial 是常态），整条「锁车动作」就变红
     * 「失败」—— 而车其实已经锁好、熄火了。用户看到红标只会得出一个错误结论：车没锁。
     * 现在 ok 只由**锁车**这一步决定，附加步骤失败只降级为 partial，红/橙语义分明。
     * ★ 2026-11-15（用户：「因车况本身就已锁/已关窗/已熄火而跳过的判定为成功」）：
     *   跳过（目标本已达成、指令不必发）**不再**降级为 partial —— 只有"发了但失败"才降级。
     */
    partial?: boolean;
    /**
     * ★ 2026-10-31（用户：「操作日志中每次因为蓝牙信号触发执行的阈值显示在最后」）：
     * 触发本次动作的蓝牙信号值（判定达成时刻的 EMA，取整 dBm，如 -83）。
     * 只对**自动触发**（自动·走近 / 自动·离开）有意义的写入；手动 / 兜底路径为 0
     * （桥层与 H5 对 0 值一律不显示）。H5 详情行尾部渲染为「信号-83dBm」。
     */
    rssi?: number;
    /**
     * ★ 2026-11-04（用户：「工作日志中的自动·走近/自动·离开行的末尾加入执行动作时的阈值」）：
     * 本次自动动作**判定达成时实际生效的阈值** + 触发信号，如
     * 「阈值 进入 -72dBm · 触发信号 -70dBm」；手动/兜底路径为空串（不显示）。
     * 为什么要存字符串而不是两个数字：阈值方向随动作而定（解锁看进入、锁车看离开），
     * 阈值还会随用户改设置漂移，落库时定格才是复盘可信的口径；界面与 CSV 直接透传。
     */
    thr?: string;
}
/** 台账统计（台账页顶部统计卡）。 */
export interface CmdLogStat {
    total: number; // 全部条数（含历史，最多 500）
    ok: number; // 成功
    unc: number; // 未确认
    skip: number; // 未执行
    bad: number; // 真失败
    today: number; // 今天 0 点之后的条数
    /**
     * ★ 2026-11-08（用户：「数据仅统计当日」）：今日口径的成功/失败条数。
     *   ok/bad 是台账里保留的全部记录（最长三天），卡片要的是"今天"，
     *   两者不能混用 —— 直接拿 ok/total 当日成功率会把昨天的成绩算进今天。
     */
    okToday: number;
    badToday: number;
    /**
     * ★ 2026-11-08（用户：「顶部的统计卡片累计次数不统计未执行的次数」）：
     *   今日「未执行」条数。被门槛挡下的记录不是一次真实动作，
     *   卡片要拿它把分母扣掉（累计 = today - skipToday）。
     */
    skipToday: number;
    lastTs: number; // 最近一条的时间（0 = 空台账）
}
class CmdLogStoreImpl {
    private entries: CmdLogEntry[] = [];
    private file: string = '';
    private loaded = false;
    // ★ 移植 carkey：变更订阅（台账页实时刷新用）
    private watchers: Array<() => void> = [];
    watch(cb: () => void): void {
        if (this.watchers.indexOf(cb) < 0) {
            this.watchers.push(cb);
        }
    }
    unwatch(cb: () => void): void {
        const i: number = this.watchers.indexOf(cb);
        if (i >= 0) {
            this.watchers.splice(i, 1);
        }
    }
    private emit(): void {
        for (const cb of this.watchers) {
            try {
                cb();
            }
            catch (e) {
                Logger.add('[台账] 刷新回调失败：' + (e as Error).message);
            }
        }
    }
    init(ctx: common.UIAbilityContext): void {
        this.file = ctx.filesDir + '/cmd_log.json';
        this.load();
    }
    private load(): void {
        if (this.loaded || !this.file)
            return;
        this.loaded = true;
        try {
            if (!fs.accessSync(this.file))
                return;
            const f = fs.openSync(this.file, fs.OpenMode.READ_ONLY);
            const size = fs.statSync(this.file).size;
            const buf = new ArrayBuffer(size);
            fs.readSync(f.fd, buf);
            fs.closeSync(f);
            // ★ 必须按 UTF-8 解码，不能用 String.fromCharCode 逐字节转 ——
            //   那是 Latin-1 语义：一个中文字符被拆成 3 个字节后会变成 3 个乱码字符。
            //   落盘时 writeSync(string) 默认就是 UTF-8，所以读回来也必须 UTF-8。
            const text = new Uint8Array(buf);
            const dec: util.TextDecoder = util.TextDecoder.create('utf-8');
            const s: string = dec.decodeToString(text);
            const parsed = JSON.parse(s) as CmdLogEntry[];
            if (parsed && parsed.length > 0) {
                this.entries = parsed;
            }
            // ★ 2026-11-08：开机读盘就把三天前的旧记录裁掉并回写（落盘只留最近三天）
            if (this.pruneOld()) {
                this.save();
            }
        }
        catch (e) {
            Logger.add('[台账] 读取历史失败（按空台账继续）：' + (e as Error).message);
        }
    }
    private save(): void {
        if (!this.file)
            return;
        try {
            const f = fs.openSync(this.file, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
            fs.writeSync(f.fd, JSON.stringify(this.entries));
            fs.closeSync(f);
        }
        catch (e) {
            Logger.add('[台账] 落盘失败：' + (e as Error).message);
        }
        this.emit();
    }
    /**
     * ★ 2026-11-08（用户：「台账列表仅显示及保留最近三天」）：裁掉三天前的记录。
     *   entries 按写入顺序（老→新）排列，所以只需看队头；命不中就立刻返回，
     *   正常路径零开销。裁剪结果由调用方（load/add）随之落盘。
     */
    private pruneOld(): boolean {
        const days: number = keepDaysNow();
        const cut = daysAgoStart(days);
        if (this.entries.length === 0 || this.entries[0].ts >= cut) {
            return false;
        }
        const before = this.entries.length;
        const kept: CmdLogEntry[] = [];
        for (const e of this.entries) {
            if (e.ts >= cut) {
                kept.push(e);
            }
        }
        this.entries = kept;
        Logger.add('[台账] 清理' + days + '天前记录 ' + (before - kept.length) + ' 条（余 ' + kept.length + ' 条）');
        return true;
    }
    add(e: CmdLogEntry): void {
        this.entries.push(e);
        this.pruneOld();
        if (this.entries.length > MAX_ENTRIES) {
            this.entries.splice(0, this.entries.length - MAX_ENTRIES);
        }
        this.save();
    }
    /**
     * 就地改写**最后一条**台账（用于「车身反馈回执」异步回填）。
     *
     * ★ 为什么需要：控车的即时反馈必须先落一条「已下发」给用户看，
     *   等回执（最快 1.2s、最多 7s）回来再补细节。
     *   如果回执另起一条，台账里同一次操作会出现两条记录，
     *   用户会以为控了两次；覆盖写则保持"一次操作一条记录"。
     */
    patchLast(detail: string, ok: boolean, costMs: number, uncertain?: boolean): void {
        if (this.entries.length === 0)
            return;
        const e: CmdLogEntry = this.entries[this.entries.length - 1];
        e.detail = detail;
        e.ok = ok;
        e.costMs = costMs;
        // ★ 3.06.83：复核结论要把黄标一起定性 —— 只改 ok 不改 uncertain 时，
        //   一条"其实已解锁"的记录会永远显示「未确认」，用户读成失败。
        //   undefined = 保持原值（旧调用点行为不变）。
        if (uncertain !== undefined) {
            e.uncertain = uncertain;
        }
        this.save();
    }
    /** ★ v46：最后一条的 ts（补核前记下，回调时比对——防止把补核写到新指令的记录上）。 */
    lastTs(): number {
        if (this.entries.length === 0)
            return 0;
        return this.entries[this.entries.length - 1].ts;
    }
    /** 最近 N 条（新在前）。 */
    recent(n: number): CmdLogEntry[] {
        const all = this.entries;
        const start = all.length > n ? all.length - n : 0;
        const out: CmdLogEntry[] = [];
        for (let i = all.length - 1; i >= start; i--) {
            out.push(all[i]);
        }
        return out;
    }
    count(): number {
        return this.entries.length;
    }
    /** 成功 / 失败统计。 */
    stat(): string {
        let ok = 0;
        for (const e of this.entries) {
            if (e.ok)
                ok++;
        }
        return '共 ' + this.entries.length + ' 条 · 成功 ' + ok + ' · 失败 ' + (this.entries.length - ok);
    }
    /**
     * 结构化统计（★ 2026-10-17：账户页「操作日志」的汇总行用）。
     *
     * 四态口径与界面一致，别再用 ok 二分会把「未执行/未确认」算成失败：
     *   ok=true → 成功；skipped=true → 未执行；uncertain=true → 未确认；其余 → 失败。
     * 优先级 skipped > uncertain：被门槛挡下的记录 ok=false 且语义是"没做"，
     * 先判 uncertain 会把它错标成"等回执"。
     */
    statObj(): CmdLogStat {
        const dayStart = daysAgoStart(1);
        let ok = 0;
        let unc = 0;
        let skip = 0;
        let bad = 0;
        let today = 0;
        let okToday = 0;
        let badToday = 0;
        let skipToday = 0;
        for (const e of this.entries) {
            const isToday: boolean = e.ts >= dayStart;
            if (isToday) {
                today++;
            }
            if (e.ok === true) {
                ok++;
                if (isToday) {
                    okToday++;
                }
            }
            else if (e.skipped === true) {
                skip++;
                if (isToday) {
                    skipToday++;
                }
            }
            else if (e.uncertain === true) {
                unc++;
            }
            else {
                bad++;
                if (isToday) {
                    badToday++;
                }
            }
        }
        const last = this.entries.length > 0 ? this.entries[this.entries.length - 1].ts : 0;
        const out: CmdLogStat = {
            total: this.entries.length, ok: ok, unc: unc, skip: skip, bad: bad,
            today: today, okToday: okToday, badToday: badToday, skipToday: skipToday, lastTs: last,
        };
        return out;
    }
    clear(): void {
        this.entries = [];
        this.save();
        Logger.add('[台账] 已清空');
    }
    /**
     * ★ 2026-11-12（用户：「导出台账…点击按钮时自行选择文件夹」）：
     * 台账 CSV 的纯文本（空台账返回空串），供 `FileExport` 写到用户挑的目录。
     * 落盘逻辑与 `exportCsv()` 共用同一份生成代码，避免两处格式跑偏。
     */
    /**
     * ★ 2026-11-15（用户：「所有动作都显示日志，包括跳过、失败、未执行、成功等」）：
     * 台账 CSV 的「结果」列以前只有 成功/失败 二态，把「未执行（被门槛挡下）」和
     * 「未确认（已下发没等到回执）」都硬算成失败 —— 导出复盘时根本分不清三种完全不同的情况。
     * 现在与界面四态口径一致（优先级照 TripsView：未执行 > 未确认 > 部分完成 > 成功 > 失败）。
     */
    private stateText(e: CmdLogEntry): string {
        if (e.skipped === true)
            return '未执行';
        if (e.ok === true && e.uncertain === true)
            return '未确认';
        if (e.ok === true && e.partial === true)
            return '部分完成';
        if (e.ok === true)
            return '成功';
        return '失败';
    }
    csvText(): string {
        if (this.entries.length === 0) {
            return '';
        }
        const sb: string[] = ['时间,指令,触发,通道,结果,耗时ms,详情'];
        for (const e of this.entries) {
            const t = new Date(e.ts).toLocaleString('zh-CN', { hour12: false });
            // ★ 2026-11-04：自动触发行把判定阈值拼在详情末尾（与界面上落在一行尾一致）。
            const detail: string = e.thr !== undefined && e.thr.length > 0
                ? e.detail + '；' + e.thr : e.detail;
            sb.push([t, e.label, e.trigger, e.channel, this.stateText(e),
                String(e.costMs), detail.replace(',', '，')].join(','));
        }
        // ★ 带UTF-8 BOM：Excel 打开无 BOM 的 UTF-8 CSV 会按本地编码(GBK)猜，
        //   结果中文全是乱码。CSV 是给人用Excel 看的，这一步必须做。
        return '﻿' + sb.join('\n') + '\n';
    }
    exportCsv(ctx: common.UIAbilityContext): string {
        if (this.entries.length === 0) {
            promptAction.showToast({ message: '台账为空', duration: 2000 });
            return '';
        }
        const path = ctx.filesDir + '/cmd_log.csv';
        const text: string = this.csvText();
        try {
            const f = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
            fs.writeSync(f.fd, text);
            fs.closeSync(f);
            Logger.add('[台账] CSV 已导出：' + path);
            promptAction.showToast({ message: '已导出 ' + this.entries.length + ' 条', duration: 2500 });
            return path;
        }
        catch (e) {
            Logger.add('[台账] 导出失败：' + (e as Error).message);
            return '';
        }
    }
}
export const CmdLogStore = new CmdLogStoreImpl();
/** 时间格式化：MM-DD HH:mm:ss。 */
export function fmtTime(ts: number): string {
    const d = new Date(ts);
    const p = (n: number): string => (n < 10 ? '0' + n : String(n));
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
