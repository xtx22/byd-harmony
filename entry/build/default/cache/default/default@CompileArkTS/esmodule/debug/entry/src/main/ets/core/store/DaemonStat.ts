import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * 守护健康计数（按天聚合，保留 7 天）。
 *
 * 为什么单独存：解冻 / 长时任务重申请这些事件**只在日志里**，日志是按天滚动的大文件，
 * 现算又慢又不准（app.log 一度 6MB）。这里只累加计数，写入失败静默 —— **绝不允许**
 * 因为统计把守护搞挂。
 *
 * 存储格式刻意不用 JSON：ArkTS 严格模式下解析任意 JSON 要写一堆类型断言，
 * 用一行一天的紧凑串更稳、更好排查：
 *   `20261030,3,28000,1` = 日期,解冻次数,最长静默ms,任务重申请次数
 * 多条用 ';' 连接，整串放 Preferences 的 `daemon_stat` 键。
 */
const KEY: string = 'daemon_stat';
const KEEP_DAYS: number = 7;
/** 一天的计数。 */
export interface DayStat {
    day: string;
    thaw: number;
    maxGapMs: number;
    reapply: number;
}
class DaemonStatImpl {
    private cache: DayStat[] | null = null;
    private today(): string {
        const d: Date = new Date();
        const m: string = (d.getMonth() + 1) < 10 ? '0' + (d.getMonth() + 1) : '' + (d.getMonth() + 1);
        const day: string = d.getDate() < 10 ? '0' + d.getDate() : '' + d.getDate();
        return d.getFullYear() + m + day;
    }
    private parse(): DayStat[] {
        const out: DayStat[] = [];
        const raw: string = Preferences.get(KEY, '');
        if (raw.length === 0) {
            return out;
        }
        for (const row of raw.split(';')) {
            const p: string[] = row.split(',');
            if (p.length < 4) {
                continue;
            }
            const t: number = Number(p[1]);
            const g: number = Number(p[2]);
            const r: number = Number(p[3]);
            out.push({
                day: p[0],
                thaw: isNaN(t) ? 0 : t,
                maxGapMs: isNaN(g) ? 0 : g,
                reapply: isNaN(r) ? 0 : r,
            });
        }
        return out;
    }
    private load(): DayStat[] {
        if (this.cache === null) {
            this.cache = this.parse();
        }
        return this.cache;
    }
    private persist(list: DayStat[]): void {
        // 只留最近 7 天
        const keep: DayStat[] = list.length > KEEP_DAYS ? list.slice(list.length - KEEP_DAYS) : list;
        const rows: string[] = [];
        for (const d of keep) {
            rows.push(d.day + ',' + d.thaw + ',' + d.maxGapMs + ',' + d.reapply);
        }
        this.cache = keep;
        try {
            Preferences.put(KEY, rows.join(';'));
        }
        catch (e) {
            // 统计写盘失败不影响守护
        }
    }
    private bump(day: string): DayStat {
        const list: DayStat[] = this.load();
        for (const d of list) {
            if (d.day === day) {
                return d;
            }
        }
        const fresh: DayStat = { day: day, thaw: 0, maxGapMs: 0, reapply: 0 };
        list.push(fresh);
        this.cache = list;
        return fresh;
    }
    /** 记一次解冻（gapMs = 冻结了多久）。 */
    markThaw(gapMs: number): void {
        try {
            const d: DayStat = this.bump(this.today());
            d.thaw++;
            if (gapMs > d.maxGapMs) {
                d.maxGapMs = gapMs;
            }
            this.persist(this.load());
        }
        catch (e) {
        }
    }
    /** 记一次长时任务重申请。 */
    markReapply(): void {
        try {
            const d: DayStat = this.bump(this.today());
            d.reapply++;
            this.persist(this.load());
        }
        catch (e) {
        }
    }
    /**
     * 最近 N 天汇总（默认 7 天；台账页可切 1 / 3 / 7 天）。
     * ★ 2026-10-31（用户：「分析区域要能选近 1/3/7 天」）：加了 days 参数。
     */
    summary(days: number = KEEP_DAYS): DayStat {
        let thaw: number = 0;
        let maxGap: number = 0;
        let reapply: number = 0;
        const day: string = this.today();
        const since: string = this.daysAgo(days);
        for (const d of this.load()) {
            // 只算最近 N 个自然日内的（字符串比较对 yyyyMMdd 有效）
            if (d.day >= since) {
                thaw += d.thaw;
                reapply += d.reapply;
                if (d.maxGapMs > maxGap) {
                    maxGap = d.maxGapMs;
                }
            }
        }
        return { day: day, thaw: thaw, maxGapMs: maxGap, reapply: reapply };
    }
    private daysAgo(days: number): string {
        const span: number = (days <= 0 ? KEEP_DAYS : days) * 24 * 3600 * 1000;
        const t: number = Date.now() - span;
        const d: Date = new Date(t);
        const m: string = (d.getMonth() + 1) < 10 ? '0' + (d.getMonth() + 1) : '' + (d.getMonth() + 1);
        const day: string = d.getDate() < 10 ? '0' + d.getDate() : '' + d.getDate();
        return d.getFullYear() + m + day;
    }
}
export const DaemonStat: DaemonStatImpl = new DaemonStatImpl();
