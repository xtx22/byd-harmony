import hilog from "@ohos:hilog";
import fs from "@ohos:file.fs";
import util from "@ohos:util";
import type common from "@ohos:app.ability.common";
import promptAction from "@ohos:promptAction";
/**
 * 日志：内存环 + 落盘滚动裁剪（对齐安卓 AppLog + LogUploader）。
 * - 7 天保留 + 文件过大滚动（本版用单文件 + 行数上限近似）。
 * - UI / 守护 / 通知都读它。
 */
const TAG = 'Logger';
const MAX_LINES = 2000;
/**
 * ★ 1.74 耗电/存储治理：单文件上限 8MB，超了就滚动成 app.log.1（旧的直接删）。
 *
 * 为什么必须滚动：旧实现每行 `openSync → writeSync → closeSync`，实测 app.log 撑到
 * 41.5MB（一天十几万行，光 RSSI 逐样本日志就占一半）。文件越大，每次 open/close
 * 的元数据开销越高，前台耗时占比因此虚高。
 */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/**
 * ★ 2026-11-17：同一天最多保留几段（每段约 8MB）。8 段 = 64MB/天，
 *   与"按天保留"叠加后最坏占用 ≈ 64MB × 保留天数。超了删当天最早的段。
 */
const SEG_PER_DAY = 8;
/**
 * ★ 2026-11-17：冷启动把 app.log 尾部回填进内存环的读取上限。
 *   为什么必须回填：内存环是进程级的，进程被系统冻结后重建 / 被强杀重启，
 *   `Logger.snapshot()` 与诊断包用的 `Logger.allText()` 都会变成空的 ——
 *   用户看到的就是「掉后台日志就没了」，而磁盘上的 app.log 其实还在。
 */
const TAIL_LOAD_BYTES = 768 * 1024;
/** 打不开文件时的重试冷却（避免每行都去撞一次 open 失败）。 */
const FILE_RETRY_MS = 60 * 1000;
/**
 * ★ 2026-11-03（appfreeze 复盘）：落盘改**批量异步**。
 *
 *   旧实现每条日志一次 `writeSync` —— 全在主线程。GATT 探针在后台建链失败时
 *   每轮打 3~5 行，加上车况轮询，日志风暴期等于把主线程持续压在小文件 IO 上。
 *   07:38 那次卡死的诱因里就有系统存储服务拥塞（07:36 sa_main CONGESTION），
 *   同步写在这种时候会被放大成几十毫秒一次。
 *
 *   现在改成：入队 → 1 秒后一次性 `writeSync` 多行（1 次系统调用替 N 次），
 *   队列顶到上限（400 行 / 256KB）才提前刷。代价是进程被强杀时最多丢 1 秒日志，
 *   而这 1 秒本来也写不进去（主线程已卡死）。
 */
const FLUSH_MS = 1000;
const FLUSH_MAX_LINES = 400;
const FLUSH_MAX_BYTES = 256 * 1024;
export class Logger {
    private static listeners: Array<(line: string) => void> = [];
    private static buffer: string[] = [];
    private static filePath: string = '';
    /** ★ 1.74：常开文件句柄（-1 = 未打开）。 */
    private static fd: number = -1;
    /** 当前文件已写字节数（近似值，用于滚动判定）。 */
    private static bytes: number = 0;
    /** 上次 open 失败时刻（0 = 没失败过）。 */
    private static failAt: number = 0;
    /** ★ 2026-11-03：待落盘的行（见 FLUSH_MS 注释）。 */
    private static pending: string[] = [];
    private static pendingBytes: number = 0;
    /** 批量刷盘定时器（-1 = 未挂）。 */
    private static flushTimer: number = -1;
    // —— 精简日志 / 保留天数（移植 carkey 版，设置页与调试页用） ——
    private static quiet: boolean = false;
    private static keepDays: number = 3;
    private static lastTickAt: number = 0;
    /**
     * ★ 2026-11-04（日志噪音治理）：debug 行是否也落盘。默认**关**。
     *
     *   背景：今日 23,863 行日志里 GATT 探针占 11,349 行（47.6%），其中「心跳 OK」2,850、
     *   「RSSI=」762、「已注册下行帧监听」1,603 —— 全是稳态心跳噪音，把 11:35 那种
     *   关键判定段落彻底埋掉，事后排障得靠 grep 捞。
     *
     *   现在这三类走 `Logger.debug()`：默认只进 hilog（DevEco 可实时看），
     *   **不进内存环、不落盘、不推 UI**，app.log 只留状态变化与异常。
     *   需要逐帧复盘时调 `setVerboseFile(true)`（或开 forensics.csv，它才是逐轮采样）。
     */
    private static verboseFile: boolean = false;
    /** 精简模式下丢弃的高频噪声行。 */
    private static readonly NOISE: Array<string> = [
        '[F53] TICK', '[F53] RSSI=', '[F53] STATE',
        '[手表]', '[云][v48诊断]', '[扫码云] 车况 OK',
        '[下行]', '[滤波]', '[GATT探针] RSSI=',
        '[云] 车况解析'
    ];
    private static isNoise(line: string): boolean {
        for (const p of Logger.NOISE) {
            if (line.indexOf(p) >= 0) {
                return true;
            }
        }
        return false;
    }
    static setQuiet(on: boolean): void {
        Logger.quiet = on;
    }
    static isQuiet(): boolean {
        return Logger.quiet;
    }
    static setKeepDays(days: number): void {
        Logger.keepDays = days > 0 ? days : 3;
    }
    static getKeepDays(): number {
        return Logger.keepDays;
    }
    private static stampOf(d: Date): string {
        const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
        return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
    }
    /**
     * ★ 移植 carkey：按天轮转 + 过期清理（App 启动时调一次即可）。
     * ① app.log 的最后修改日期不是今天 → 改名为 app.log.YYYYMMDD
     * ② 删除保留天数之外的归档
     * 全程 try/catch：日志轮转失败绝不能影响守护。
     */
    static rotateIfNeeded(): void {
        if (!Logger.filePath) {
            return;
        }
        // ★ 2026-11-03：改名之前先把攒下的行落干净，否则会跟着 rename 跑到归档文件里
        Logger.flushBeforeSwitch();
        try {
            const dir: string = Logger.filePath.substring(0, Logger.filePath.lastIndexOf('/'));
            let needRotate: boolean = false;
            let stamp: string = '';
            try {
                const st = fs.statSync(Logger.filePath);
                const md = new Date(st.mtime * 1000);
                const today = new Date();
                const sameDay: boolean = md.getFullYear() === today.getFullYear()
                    && md.getMonth() === today.getMonth() && md.getDate() === today.getDate();
                if (!sameDay) {
                    needRotate = true;
                    stamp = Logger.stampOf(md);
                }
            }
            catch (e) {
                needRotate = false; // 文件不存在 = 首次运行，无需轮转
            }
            if (needRotate && stamp.length > 0) {
                Logger.closeFd();
                fs.renameSync(Logger.filePath, dir + '/app.log.' + stamp);
                const f = fs.openSync(Logger.filePath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.APPEND);
                fs.closeSync(f);
                Logger.fd = -1;
                Logger.bytes = 0;
            }
            // 清理过期归档
            // ★ 2026-11-17（用户：「保存…跟随我自己设置的保留上限天数」）：
            //   ① 旧版 8MB 滚动留下的 `app.log.1` 先按它的 mtime 改名成「日期」归档，
            //      纳入统一保留策略 —— 否则它既不会被清理，又在下次滚动时被 unlink 掉。
            //   ② 归档名现在有两种：`app.log.YYYYMMDD`（按天轮转）与
            //      `app.log.YYYYMMDD-HHMMSS`（当天超 8MB 分段）。两者都取前 8 位当日期判龄。
            try {
                const legacy: string = dir + '/app.log.1';
                if (fs.accessSync(legacy)) {
                    const st1 = fs.statSync(legacy);
                    const md1 = new Date(st1.mtime * 1000);
                    const tgt: string = dir + '/app.log.' + Logger.stampOf(md1) + '-legacy';
                    if (!fs.accessSync(tgt)) {
                        fs.renameSync(legacy, tgt);
                    }
                    else {
                        fs.unlinkSync(legacy);
                    }
                }
            }
            catch (e) { /* 迁移失败不影响主流程 */ }
            const names: string[] = fs.listFileSync(dir);
            const nowMs: number = Date.now();
            for (const n of names) {
                if (n.indexOf('app.log.') !== 0) {
                    continue;
                }
                const s: string = n.substring('app.log.'.length);
                if (s.length < 8) {
                    continue;
                }
                const y = Number.parseInt(s.substring(0, 4));
                const mo = Number.parseInt(s.substring(4, 6));
                const dd = Number.parseInt(s.substring(6, 8));
                if (Number.isNaN(y) || Number.isNaN(mo) || Number.isNaN(dd)) {
                    continue;
                }
                const ageDays: number = (nowMs - new Date(y, mo - 1, dd).getTime()) / 86400000;
                if (ageDays > Logger.keepDays) {
                    try {
                        fs.unlinkSync(dir + '/' + n);
                    }
                    catch (e) { /* 单个删除失败忽略 */ }
                }
            }
        }
        catch (e) {
            hilog.error(0x0000, TAG, 'rotate failed: %{public}s', JSON.stringify(e));
        }
    }
    static setFilePath(p: string): void {
        if (Logger.filePath === p && Logger.fd >= 0)
            return;
        // ★ 2026-11-03：切路径前把队列写进**当前**文件，否则这些行会丢进新文件的开头
        Logger.flushBeforeSwitch();
        Logger.closeFd();
        Logger.filePath = p;
        Logger.bytes = 0;
        Logger.failAt = 0;
        // ★ 2026-11-03：先体检上一次会话（必须在按天轮转之前 —— 轮转会把旧文件改名走）
        Logger.auditPreviousSession();
        // ★ 移植 carkey：路径就绪后按天轮转一次 + 清理过期归档（幂等）
        Logger.rotateIfNeeded();
        // ★ 2026-11-17：把磁盘上的尾巴回填进内存环（进程重建后日志页/诊断包不再"清空"）
        Logger.loadTailIntoBuffer();
    }
    /**
     * ★ 2026-11-17（用户：「保存不要掉后台就清空」）：冷启动把 app.log 尾部读回内存环。
     *
     *   背景：`Logger.buffer` 是进程内静态数组，进程被 Doze 冻结后重建、或被强杀重启，
     *   数组就是空的 —— 调试页 `snapshot()` 与诊断包 `allText()` 于是只显示本次启动后的行，
     *   与磁盘 `app.log`（可能有几十 MB 历史）完全对不上，这是「掉后台就清空」的直接原因。
     *   这里只读尾部 `TAIL_LOAD_BYTES`（足够填满 MAX_LINES=2000 行），冷启动一次性开销。
     *   全程 try/catch：读失败就当没历史，绝不影响启动。
     */
    private static loadTailIntoBuffer(): void {
        if (Logger.filePath.length === 0)
            return;
        try {
            const size: number = fs.statSync(Logger.filePath).size;
            if (size <= 0)
                return;
            const readLen: number = size > TAIL_LOAD_BYTES ? TAIL_LOAD_BYTES : size;
            const f: fs.File = fs.openSync(Logger.filePath, fs.OpenMode.READ_ONLY);
            let text: string = '';
            try {
                const buf: ArrayBuffer = new ArrayBuffer(readLen);
                fs.readSync(f.fd, buf, { offset: size - readLen, length: readLen });
                const dec: util.TextDecoder = util.TextDecoder.create('utf-8', { ignoreBOM: true });
                text = dec.decodeToString(new Uint8Array(buf));
            }
            finally {
                fs.closeSync(f);
            }
            // 从中段切进来时，第一行多半是半截 → 丢掉
            const lines: string[] = text.split('\n');
            if (readLen < size && lines.length > 0) {
                lines.shift();
            }
            const tail: string[] = [];
            for (const ln of lines) {
                if (ln.length > 0)
                    tail.push(ln);
            }
            const keep: string[] = tail.length > MAX_LINES ? tail.slice(tail.length - MAX_LINES) : tail;
            if (keep.length === 0)
                return;
            Logger.buffer = keep;
            // ★ 2026-11-17：一行自检 —— 排障时要能证明"冷启动确实把历史回填了"，
            //   否则又会被当成"日志掉了"。每次启动只写一条，不构成噪音。
            Logger.add('[日志] 冷启动回填 ' + keep.length + ' 行（' + keep[0] + ' 起）');
            // 同步给已挂的监听者（调试页在冷启动时可能已经注册）
            for (const l of Logger.listeners) {
                for (const ln of keep) {
                    try {
                        l(ln);
                    }
                    catch (e) { /* ignore */ }
                }
            }
        }
        catch (e) { /* 读失败忽略 */ }
    }
    /**
     * ★ 2026-11-03（appfreeze 复盘）：上一次会话是不是"话没说完就没了"。
     *
     * 背景：07:38 那次是 APP_FREEZE / THREAD_BLOCK_6S，进程直接被 SIGKILL，
     *   应用侧什么都没留下（连崩溃日志都没有），只能事后去系统故障库挖。
     *
     * 判据（两个独立来源，取更晚的那个作为"死亡时刻"）：
     *   ① `forensics.csv` 的 mtime —— 诊断日志开着时 TICK 约 1 行/秒，
     *      文件最后写入时刻几乎就是进程停止的时刻（误差 < 2s）；
     *   ② `app.log` 尾行的时间戳 —— 诊断关着时的退路。
     *   与本次启动相隔 ≥ 2 分钟即报一条线索。
     *
     * ⚠ 措辞用"疑似"：正常退到后台被系统回收也会这样，
     *   真正的定性还得看系统的 APP_FREEZE / crash 记录。
     */
    private static auditPreviousSession(): void {
        if (Logger.filePath.length === 0) {
            return;
        }
        try {
            Logger.auditImpl();
        }
        catch (e) {
            // 审计本身绝不能影响启动，但要留痕（否则排障时又会以为是"没执行"）
            setTimeout((): void => {
                Logger.add('[自检] 上次会话审计失败：' + (e as Error).message);
            }, 0);
        }
    }
    private static auditImpl(): void {
        const nowMs: number = Date.now();
        let deadAt: number = 0;
        let src: string = '';
        // ① 诊断 CSV：最后写入时刻
        const slash: number = Logger.filePath.lastIndexOf('/');
        if (slash > 0) {
            const csv: string = Logger.filePath.substring(0, slash) + '/forensics.csv';
            try {
                const st = fs.statSync(csv);
                if (st.size > 0 && st.mtime > 0) {
                    deadAt = st.mtime * 1000;
                    src = '诊断CSV';
                }
            }
            catch (e) {
                // 没开诊断日志 = 正常，走 ②
            }
        }
        // ② app.log 尾行时间（比 ① 更晚就用它）
        const tailMs: number = Logger.lastLogLineMs();
        if (tailMs > deadAt) {
            deadAt = tailMs;
            src = 'app.log尾行';
        }
        if (deadAt <= 0) {
            setTimeout((): void => {
                Logger.add('[自检] 上次会话无痕可查（首次启动或日志已被清理）');
            }, 0);
            return;
        }
        const gap: number = nowMs - deadAt;
        const d: Date = new Date(deadAt);
        const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
        const when: string = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
        const gapText: string = gap < 60000 ? (Math.floor(gap / 1000) + ' 秒')
            : (gap < 3600000 ? (Math.floor(gap / 60000) + ' 分钟')
                : (Math.floor(gap / 3600000) + ' 小时 ' + Math.floor((gap % 3600000) / 60000) + ' 分'));
        const head: string = gap < 120000 ? '[自检] 上次会话正常收尾于 ' : '[自检] 上次会话疑似非正常终止：结束于 ';
        const tail: string = gap < 120000 ? ''
            : '（冻死/强杀/掉电都会这样，系统故障库可定性）';
        const line: string = head + when + '（' + src + '），距本次启动 ' + gapText + tail;
        // ⚠ 这一行必须等 setFilePath 走完（含按天轮转）再写，否则跨天时会被写进昨天的归档
        setTimeout((): void => {
            Logger.add(line);
        }, 0);
    }
    /** 读 app.log 尾行并解析成绝对毫秒（按"今天/昨天"折算，跨零点也对）。 */
    private static lastLogLineMs(): number {
        let tail: string = '';
        try {
            const size: number = fs.statSync(Logger.filePath).size;
            if (size <= 0) {
                return 0;
            }
            const readLen: number = size > 8192 ? 8192 : size;
            const f: fs.File = fs.openSync(Logger.filePath, fs.OpenMode.READ_ONLY);
            try {
                const buf: ArrayBuffer = new ArrayBuffer(readLen);
                fs.readSync(f.fd, buf, { offset: size - readLen, length: readLen });
                const dec: util.TextDecoder = util.TextDecoder.create('utf-8', { ignoreBOM: true });
                tail = dec.decodeToString(new Uint8Array(buf));
            }
            finally {
                fs.closeSync(f);
            }
        }
        catch (e) {
            return 0;
        }
        const lines: string[] = tail.split('\n');
        let lastLine: string = '';
        for (let i = lines.length - 1; i >= 0; i--) {
            if (lines[i].trim().length > 0) {
                lastLine = lines[i].trim();
                break;
            }
        }
        if (lastLine.length === 0) {
            return 0;
        }
        // ★ 2026-11-04：兼容两种首列 —— 新 `[YYYY-MM-DD HH:MM:SS]` / 旧 `[HH:MM:SS]`。
        //   升级后第一次运行读到的尾行还是旧格式，不能因此判定"无痕可查"。
        const mm = lastLine.match(/^\[(?:(\d{4})-(\d{2})-(\d{2})\s+)?(\d{2}):(\d{2}):(\d{2})\]/);
        if (mm === null) {
            return 0;
        }
        if (mm[1] !== undefined) {
            // 有日期：直接构造绝对时刻，不再需要"比现在晚就算昨天"的猜测
            return new Date(Number.parseInt(mm[1]), Number.parseInt(mm[2]) - 1, Number.parseInt(mm[3]), Number.parseInt(mm[4]), Number.parseInt(mm[5]), Number.parseInt(mm[6]), 0).getTime();
        }
        const d: Date = new Date();
        d.setHours(Number.parseInt(mm[4]), Number.parseInt(mm[5]), Number.parseInt(mm[6]), 0);
        let ms: number = d.getTime();
        if (ms > Date.now()) {
            ms -= 86400000; // 尾行时间"晚于现在" = 其实是昨天写的
        }
        return ms;
    }
    static setVerboseFile(on: boolean): void {
        Logger.verboseFile = on;
    }
    static isVerboseFile(): boolean {
        return Logger.verboseFile;
    }
    /**
     * ★ 2026-11-04：debug 级日志（稳态心跳 / 逐次 RSSI 采样 / 重复注册）。
     *
     *   **不进内存环、不落盘、不推 UI**，只走 hilog.debug —— 这类行一天几千条，
     *   留着只会把真正的判定/异常埋掉。需要落盘复盘时先 `setVerboseFile(true)`。
     *
     *   判据：只在「状态没变、数值在噪声内」时用它；凡是状态翻转、异常、首次建立
     *   契约的事件必须仍走 `add()`（否则排障时会以为"没执行"）。
     */
    static debug(line: string): void {
        const d = new Date();
        const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
        hilog.debug(0x0000, TAG, '%{public}s', '[' + p(d.getHours()) + ':' + p(d.getMinutes()) +
            ':' + p(d.getSeconds()) + '] ' + line);
        if (Logger.verboseFile) {
            Logger.add(line);
        }
    }
    static add(line: string): void {
        // ★ 移植 carkey：精简模式下丢噪声行（hilog / 内存环 / 落盘 / UI 全部跳过）。
        //   ⚠ 例外：TICK 每 30 秒保留一条「心跳」——自检靠日志时间戳判断"冻结空白"。
        if (Logger.quiet) {
            if (line.indexOf('[F53] TICK') >= 0) {
                const nowMs: number = Date.now();
                if (nowMs - Logger.lastTickAt < 30000) {
                    return;
                }
                Logger.lastTickAt = nowMs;
            }
            else if (Logger.isNoise(line)) {
                return;
            }
        }
        // ★ v51b：弃用 toLocaleTimeString —— 鸿蒙 ICU 的 zh-CN 会产出 "24:43:44" 这类
        //   非法小时（hourCycle=h24 怪癖），改为手动格式化，保证 00-23。
        // ★ 2026-11-04：首列补日期 —— 旧格式只有 HH:MM:SS，跨天后同一天里出现两次
        //   相同的 "00:00:12"，导出切日只能靠"时间倒退 600s"猜翻页点（第 30142 行那种），
        //   一旦进程被冻结跨零点就猜错。格式 `[YYYY-MM-DD HH:MM:SS]` 可直接按日期切。
        const d = new Date();
        const p = (n: number): string => (n < 10 ? '0' + n : '' + n);
        const t = '' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
            ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
        const full = `[${t}] ${line}`;
        hilog.info(0x0000, TAG, '%{public}s', full);
        Logger.buffer.push(full);
        if (Logger.buffer.length > MAX_LINES) {
            Logger.buffer.splice(0, Logger.buffer.length - MAX_LINES);
        }
        for (const l of Logger.listeners) {
            try {
                l(full);
            }
            catch (e) { /* ignore */ }
        }
        Logger.appendToFile(full);
    }
    /**
     * ★ 2026-11-03：入队（不再每行同步写盘）。
     *   真正落盘在 flushNow()：由 1s 定时器或队列上限触发。
     */
    private static appendToFile(line: string): void {
        if (Logger.filePath.length === 0)
            return;
        Logger.pending.push(line);
        Logger.pendingBytes += line.length + 1;
        if (Logger.pending.length >= FLUSH_MAX_LINES || Logger.pendingBytes >= FLUSH_MAX_BYTES) {
            // 队列顶到上限：立刻刷（频率取决于日志量，正常远低于 1 次/秒）
            Logger.flushNow();
            return;
        }
        Logger.armFlush();
    }
    /** 挂一次批量刷盘（已有则复用，不重复挂）。 */
    private static armFlush(): void {
        if (Logger.flushTimer !== -1)
            return;
        Logger.flushTimer = setTimeout((): void => {
            Logger.flushTimer = -1;
            Logger.flushNow();
        }, FLUSH_MS);
    }
    /** 把队列里攒下的行一次性写入（一次 writeSync 替 N 次）。 */
    private static flushNow(): void {
        if (Logger.flushTimer !== -1) {
            clearTimeout(Logger.flushTimer);
            Logger.flushTimer = -1;
        }
        if (Logger.pending.length === 0)
            return;
        if (Logger.filePath.length === 0) {
            Logger.pending = [];
            Logger.pendingBytes = 0;
            return;
        }
        if (!Logger.ensureOpen()) {
            // 打不开就丢掉这一批（内存不能无限涨），ensureOpen 内部有 60s 冷却
            Logger.pending = [];
            Logger.pendingBytes = 0;
            return;
        }
        const chunk: string = Logger.pending.join('\n') + '\n';
        const size: number = chunk.length;
        Logger.pending = [];
        Logger.pendingBytes = 0;
        try {
            if (Logger.bytes >= MAX_FILE_BYTES || Logger.bytes + size >= MAX_FILE_BYTES) {
                Logger.roll();
                if (Logger.fd < 0)
                    return;
            }
            fs.writeSync(Logger.fd, chunk);
            Logger.bytes += size;
        }
        catch (e) {
            // 写失败（fd 失效 / 空间不足）→ 关句柄，60s 后自然重开，不阻塞主流程
            Logger.closeFd();
            Logger.failAt = Date.now();
        }
    }
    /** ★ 2026-11-03：切换/轮转文件前先把队列落干净，免得写进旧文件或丢行。 */
    private static flushBeforeSwitch(): void {
        if (Logger.pending.length === 0) {
            if (Logger.flushTimer !== -1) {
                clearTimeout(Logger.flushTimer);
                Logger.flushTimer = -1;
            }
            return;
        }
        Logger.flushNow();
    }
    private static closeFd(): void {
        if (Logger.fd < 0)
            return;
        try {
            fs.closeSync(Logger.fd);
        }
        catch (e) {
            /* ignore */
        }
        Logger.fd = -1;
    }
    /**
     * 打开（或复用）文件句柄。
     * ⚠ 必须带 READ_WRITE（或 WRITE_ONLY）：只给 CREATE|APPEND 时文件不可写，
     *   writeSync 会失败并打印 `file_api: Failed to write file for -9`(EBADF)。
     */
    private static ensureOpen(): boolean {
        if (Logger.fd >= 0)
            return true;
        if (Logger.failAt > 0 && Date.now() - Logger.failAt < FILE_RETRY_MS)
            return false;
        try {
            const f = fs.openSync(Logger.filePath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.APPEND);
            Logger.fd = f.fd;
            try {
                Logger.bytes = fs.statSync(Logger.filePath).size;
            }
            catch (e) {
                Logger.bytes = 0;
            }
            Logger.failAt = 0;
            return true;
        }
        catch (e) {
            Logger.failAt = Date.now();
            return false;
        }
    }
    /**
     * 滚动分段：当前文件改名为**带时刻的归档**，随后重建新文件。
     *
     * ★ 2026-11-17（用户：「app.log 及操作台账保存不要掉后台就清空，跟随自己设置的
     *   保留上限天数」）——旧实现是 `app.log → app.log.1`，而且**先 unlink 旧的 .1**。
     *   真机取证：11-17 12:06，app.log 撑到 8.9MB 滚成 .1，于是 `app.log` 从 12:06 重新开始，
     *   界面上/诊断包里就表现为「日志被清空」；下一次滚动再把 .1 也删掉，更早的记录彻底没了。
     *
     *   现在：
     *   ① 归档名带时刻 `app.log.YYYYMMDD-HHMMSS`，**不覆盖、不删除**同一天已归档的段；
     *   ② 只按「保留天数」清理（由 `rotateIfNeeded` 做）；
     *   ③ 同一天段数上限 `SEG_PER_DAY`，超了才删当天最早的 —— 防一天写爆存储。
     */
    private static roll(): void {
        Logger.closeFd();
        const p = Logger.filePath;
        const d = new Date();
        const q = (n: number): string => (n < 10 ? '0' + n : '' + n);
        const stamp: string = Logger.stampOf(d) + '-' + q(d.getHours()) + q(d.getMinutes()) + q(d.getSeconds());
        const dir: string = p.substring(0, p.lastIndexOf('/'));
        const seg: string = p + '.' + stamp;
        try {
            if (fs.accessSync(seg)) {
                fs.unlinkSync(seg);
            }
        }
        catch (e) { /* 同名段（同一秒内两次滚动）先删掉，避免 rename 失败 */ }
        try {
            fs.renameSync(p, seg);
        }
        catch (e) {
            /* 改名失败就继续往原文件写（空间满等），不让日志功能整个失效 */
        }
        // 当天段数上限：超了删当天最早的段
        try {
            const today: string = Logger.stampOf(d);
            const segs: string[] = [];
            for (const n of fs.listFileSync(dir)) {
                if (n.indexOf('app.log.' + today + '-') === 0 && n.length > ('app.log.'.length + 9)) {
                    segs.push(n);
                }
            }
            segs.sort();
            while (segs.length > SEG_PER_DAY) {
                const old: string = segs.shift() as string;
                try {
                    fs.unlinkSync(dir + '/' + old);
                }
                catch (e) { /* ignore */ }
            }
        }
        catch (e) { /* 段数清理失败不影响写入 */ }
        Logger.bytes = 0;
        Logger.ensureOpen();
    }
    static addListener(l: (line: string) => void): void {
        if (!Logger.listeners.includes(l))
            Logger.listeners.push(l);
    }
    static removeListener(l: (line: string) => void): void {
        const i = Logger.listeners.indexOf(l);
        if (i >= 0)
            Logger.listeners.splice(i, 1);
    }
    static snapshot(lines: number = 200): string[] {
        return Logger.buffer.slice(-lines);
    }
    /**
     * ★ 2026-11-12（用户：「导出日志…点击按钮时自行选择文件夹」）：
     * 全量内存日志的纯文本，供 `FileExport` 写到用户挑的目录。
     *
     * 为什么不复用 `exportLog(ctx)`：那条路把文件钉死在沙箱 `filesDir/app_log.txt`，
     * 导完还要 hdc 拉。这里只负责"给出文本"，落盘位置交给调用方。
     */
    static allText(): string {
        return Logger.buffer.join('\n') + '\n';
    }
    /**
     * 导出内存日志到 filesDir/app_log.txt（配合 hdc 拉出来看）。
     *
     * @deprecated ★ 2026-11-12：调试页已改走 `FileExport.saveText()`（用户自己选目录），
     *   这里不再有调用点。保留是因为它仍是"没有任何 UI 上下文时也能落盘"的唯一手段 ——
     *   以后写自动化脚本或自检报告还会用到。
     */
    static exportLog(ctx: common.UIAbilityContext): string {
        const path = ctx.filesDir + '/app_log.txt';
        try {
            const f = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
            fs.writeSync(f.fd, Logger.buffer.join('\n') + '\n');
            fs.closeSync(f);
            promptAction.showToast({ message: '日志已导出', duration: 2000 });
            Logger.add('日志已导出：' + path);
            return path;
        }
        catch (e) {
            promptAction.showToast({ message: '导出失败：' + (e as Error).message });
            return '';
        }
    }
}
