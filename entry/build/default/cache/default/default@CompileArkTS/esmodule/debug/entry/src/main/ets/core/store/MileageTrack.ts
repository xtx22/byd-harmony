import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
export interface OdoSample {
    /** 采样时刻（epoch 秒）。 */
    t: number;
    /** 总里程 km（already 保留小数，里程表本身是 0.1km 精度）。 */
    mi: number;
}
const KEY: string = 'odo_samples';
const MAX_SAMPLES: number = 400;
/** 采样保留天数（今日估算只用得到今天与前一天的样本，留 3 天足够）。 */
const KEEP_DAYS: number = 3;
export class MileageTrack {
    /** 会话内缓存：车况每 N 秒一拍，避免每次都 JSON.parse。 */
    private static cache: OdoSample[] | null = null;
    private static load(): OdoSample[] {
        if (MileageTrack.cache !== null) {
            return MileageTrack.cache;
        }
        const raw: string = Preferences.scanGet(KEY);
        let out: OdoSample[] = [];
        if (raw.length > 0) {
            try {
                const arr: OdoSample[] = JSON.parse(raw) as OdoSample[];
                for (let i = 0; i < arr.length; i++) {
                    const x: OdoSample = arr[i];
                    if (!isFinite(x.t) || !isFinite(x.mi) || x.mi <= 0) {
                        continue;
                    }
                    const last: OdoSample | undefined = out.length > 0 ? out[out.length - 1] : undefined;
                    if (last !== undefined) {
                        const d: number = x.mi - last.mi;
                        if (d < 0 || d > 200 || d < 0.5) {
                            continue;
                        }
                    }
                    out.push({ t: x.t, mi: x.mi } as OdoSample);
                }
            }
            catch (e) {
                Logger.add('[里程] 采样解析失败：' + (e as Error).message);
                out = [];
            }
        }
        MileageTrack.cache = out;
        return out;
    }
    private static save(arr: OdoSample[]): void {
        MileageTrack.cache = arr;
        try {
            Preferences.scanPut(KEY, JSON.stringify(arr));
        }
        catch (e) {
            Logger.add('[里程] 采样落盘失败：' + (e as Error).message);
        }
    }
    /**
     * 记录一帧总里程（每次车况刷新调一次）。
     * 帧不合法（≤0 / 没变化 / 倒退 / 暴涨）直接忽略，不污染采样序列。
     */
    static record(miKm: number): void {
        if (!isFinite(miKm) || miKm <= 0) {
            return;
        }
        // 里程表是 0.1km 精度，统一保留一位小数
        const mi: number = Math.round(miKm * 10) / 10;
        const arr: OdoSample[] = MileageTrack.load();
        if (arr.length > 0) {
            const last: OdoSample = arr[arr.length - 1];
            const d: number = mi - last.mi;
            if (d < 0.5 || d > 200) {
                return;
            }
        }
        const now: number = Math.floor(Date.now() / 1000);
        arr.push({ t: now, mi: mi } as OdoSample);
        // 只留最近 KEEP_DAYS 天 + 上限条数（先按时间裁剪，再按条数兜底）
        const cutoff: number = now - KEEP_DAYS * 24 * 3600;
        while (arr.length > 0 && arr[0].t < cutoff) {
            arr.shift();
        }
        while (arr.length > MAX_SAMPLES) {
            arr.shift();
        }
        MileageTrack.save(arr);
    }
    /**
     * 今日累计里程（km）。
     * @returns ≥0 的公里数；0 = 今天还没跑（或只采到一条、无从估算）。
     */
    static todayKm(): number {
        const arr: OdoSample[] = MileageTrack.load();
        if (arr.length === 0) {
            return 0;
        }
        const d: Date = new Date();
        d.setHours(0, 0, 0, 0);
        const t0: number = Math.floor(d.getTime() / 1000);
        let iFirst: number = -1;
        for (let i = 0; i < arr.length; i++) {
            if (arr[i].t >= t0) {
                iFirst = i;
                break;
            }
        }
        if (iFirst < 0) {
            // 今天还没有采样（车况没刷新过）—— 当作今天还没跑
            return 0;
        }
        const lastToday: OdoSample = arr[arr.length - 1];
        const firstToday: OdoSample = arr[iFirst];
        let km: number = 0;
        if (iFirst > 0 && firstToday.t > arr[iFirst - 1].t) {
            // 有跨日基线：按时间线性插值出「今天 0 点」的里程
            const prev: OdoSample = arr[iFirst - 1];
            let frac: number = (t0 - prev.t) / (firstToday.t - prev.t);
            if (frac < 0) {
                frac = 0;
            }
            else if (frac > 1) {
                frac = 1;
            }
            const baseMi: number = prev.mi + (firstToday.mi - prev.mi) * frac;
            km = lastToday.mi - baseMi;
        }
        else if (arr.length - iFirst >= 2) {
            // 今天有多条但缺跨日基线：以今天第一条为基线
            km = lastToday.mi - firstToday.mi;
        }
        if (!isFinite(km) || km < 0) {
            return 0;
        }
        return Math.round(km * 10) / 10;
    }
}
