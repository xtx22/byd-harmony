import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 2026-11-12（用户：「把白屏自愈（≤3 次重载）移植过来」）：
 *   UI 自愈看门狗 —— 从 V1.9.217 线（`pages/Index.ets` 的 Web 版）移植。
 *
 * ── 旧线原样（静态分析旧版实现还原，函数 Index.watchdog / probeBlank / reloadPage）──
 *   · 2 秒一拍 `setInterval(watchdog, 2000)`；
 *   · 首帧：8 秒内没等到 `Web.onPageEnd`（`pageLoaded` 仍 false）→ 重载，理由
 *     「首帧超时（8 秒未完成 onPageEnd）」；
 *   · 冻醒：相邻两拍间隔 > 60 秒 → 重载，理由「进程冻醒（主循环静默 Ns）」；
 *   · 白屏：每 5 拍（即 10 秒）`runJavaScript` 读
 *     `document.readyState + '|' + document.body.children.length`，
 *     不是 `complete` 或子节点为 0 → 重载，理由「页面空白（readyState=…，DOM 子节点 N）」；
 *     探测成功则把 `refreshTries` 清零（偶发一次成功后不累计，下次还有额度）；
 *   · 重载动作 `reloadPage`：`refreshTries >= 3` 只打 error 不重载；
 *     否则 `refreshTries++` → `pageLoaded = false` → `appearAt = now` →
 *     `controller.refresh()`（WebView 重新加载页面）。
 *
 * ── 本工程为什么不能照抄 ──
 *   1.9 线的界面是 WebView（H5），`refresh()` 就是重新加载页面；本工程是纯 ArkTS
 *   （Root + MainTabs + 各 feature View），没有 DOM、没有 `refresh()`。所以三处替换：
 *     1) 「DOM 探测」→ `getComponentUtils().getRectangleById(探针 id)` 查内容区节点
 *        是否真的挂上且有尺寸（查不到会抛 → 按空白处理），再叠一条状态判据
 *        「当前 Tab 的内容树是否已构建」（`tabsCtl.built`）—— 后者覆盖
 *        「Tabs 有尺寸、但当前页只剩骨架占位」这个 DOM 探测覆盖不到的盲区。
 *     2) 「refresh()」→ 先清二级页栈 + 卸载并重建当前 Tab 的内容树
 *        （复用 MainTabs 已有的 vXxx 懒构建开关，天然销毁/重建）；
 *        末次（第 3 次）仍判断为空白才升级为整页 `replaceUrl`。
 *     3) 「后台」→ 旧线没有前后台概念（Web 页一直在），本工程刚做完
 *        「回前台 120ms 再重建内容区」的优化（见 Root.scheduleFgRebuild），
 *        若照旧线在回前台那一拍判冻醒，会和那次重建抢同一帧。
 *        所以：后台暂停判定，回前台重置心跳并给 3 秒宽限。
 *
 * ── 为什么放在 .ts 而不是 .ets ──
 *   这里全是定时器与计数，不需要 ArkUI 上下文；真正的「探测」和「重载」由 Root
 *   通过 SelfHealHost 注入（.ets 可以 import .ts，反过来不行 —— 编译错 10605999）。
 */
/** 内容区探针 id（MainTabs 根 Stack 上打这个 id，Root 用它查尺寸）。 */
export const SELFHEAL_PROBE_ID: string = 'selfheal_probe';
/** 注入点：由 Root 提供两个能力（探测、重载）。 */
export class SelfHealHost {
    /** 重载。last = 这一次是第 3 次（额度用尽的最后一次），实现方可升级为整页重载。 */
    reload: (reason: string, last: boolean) => void = (): void => { };
    /** 活性探测：true = 内容区正常；false = 空白 / 查不到 / 只剩骨架。 */
    probe: () => boolean = (): boolean => true;
}
/** 节奏（与旧线一一对应，改之前先读文件头的静态分析结论）。 */
const TICK_MS: number = 2000; // 旧线 setInterval(watchdog, 2000)
const FIRST_FRAME_MS: number = 8000; // 旧线：8 秒首帧红线
const FROZEN_GAP_MS: number = 60000; // 旧线：60 秒主循环静默 = 冻醒
const PROBE_EVERY: number = 5; // 旧线：5 拍 = 10 秒探一次
const MAX_TRIES: number = 3; // 旧线：3 次上限
/**
 * 重载后的探测宽限。旧线靠 `pageLoaded = false` 重新等 8 秒首帧来达到同样效果；
 * 本工程的首帧标志只对冷启动有效（见 tick 里的说明），所以单列一个宽限。
 */
const RETRY_GRACE_MS: number = 8000;
/** 回前台宽限：让 Root.scheduleFgRebuild 那 120ms 的重建先落地，别一回来就判空白。 */
const FG_GRACE_MS: number = 3000;
export class SelfHeal {
    /** 当前持有者（Root 实例）。旧实例的 stop 不得杀掉新实例的定时器，见 stop()。 */
    private static host: SelfHealHost | null = null;
    private static timer: number = -1;
    /** 开局时刻（首帧红线的起点；每次重载后刷新）。 */
    private static appearAt: number = 0;
    /** 上一拍的时刻（冻醒检测的参照）。 */
    private static lastBeatAt: number = 0;
    /** 冷启动首帧是否已落地。⚠ 只置 true 不回 false（见 tick 的说明）。 */
    private static loaded: boolean = false;
    /** 已重载次数（0~3）。探测正常时清零。 */
    private static tries: number = 0;
    /** 探测节拍计数（每 PROBE_EVERY 拍探一次）。 */
    private static probeTick: number = 0;
    /** 是否在后台。后台不判冻醒、不探测。 */
    private static bg: boolean = false;
    /** 宽限截止时刻（此刻之前不探测、不判首帧）。 */
    private static graceUntil: number = 0;
    /**
     * 开始看守（Root.aboutToAppear 调用）。
     * 幂等：内部先清旧定时器，所以整页 replaceUrl 后新旧实例交替也不会双开。
     */
    static start(host: SelfHealHost): void {
        const now: number = Date.now();
        SelfHeal.host = host;
        SelfHeal.appearAt = now;
        SelfHeal.lastBeatAt = now;
        SelfHeal.loaded = false;
        SelfHeal.tries = 0;
        SelfHeal.probeTick = 0;
        SelfHeal.bg = false;
        SelfHeal.graceUntil = 0;
        if (SelfHeal.timer >= 0) {
            clearInterval(SelfHeal.timer);
        }
        SelfHeal.timer = setInterval((): void => {
            SelfHeal.tick();
        }, TICK_MS);
    }
    /**
     * 停止看守（Root.aboutToDisappear 调用）。
     *
     * ⚠ 必须带 host 参数：整页重载时新旧 Root 实例的 aboutToAppear /
     *   aboutToDisappear 先后顺序不受我们控制。若旧实例后跑 aboutToDisappear
     *   就把新实例刚起的定时器清掉，守卫直接失效。所以只有「自己还是当前
     *   持有者」时才真停。
     */
    static stop(host: SelfHealHost): void {
        if (SelfHeal.host !== host) {
            return;
        }
        SelfHeal.host = null;
        if (SelfHeal.timer >= 0) {
            clearInterval(SelfHeal.timer);
            SelfHeal.timer = -1;
        }
    }
    /** 首帧落地（Root 根节点的 onAppear 调用）。 */
    static markLoaded(): void {
        if (SelfHeal.loaded) {
            return;
        }
        SelfHeal.loaded = true;
        SelfHeal.probeTick = 0;
    }
    /** 进后台（UiLife 主钩子转发）。 */
    static onAppBg(): void {
        SelfHeal.bg = true;
        // 后台定时器会被系统节流，这段时间的 gap 毫无意义，先抹平
        SelfHeal.lastBeatAt = Date.now();
    }
    /** 回前台（UiLife 主钩子转发）。 */
    static onAppFg(): void {
        SelfHeal.bg = false;
        const now: number = Date.now();
        // ⚠ 关键：不重置的话，第一拍会把「后台被节流的几分钟」当成冻醒，一回来就重载
        SelfHeal.lastBeatAt = now;
        SelfHeal.probeTick = 0;
        const until: number = now + FG_GRACE_MS;
        if (SelfHeal.graceUntil < until) {
            SelfHeal.graceUntil = until;
        }
    }
    /** 2 秒一拍。判定顺序与旧线 watchdog 一致：首帧 → 冻醒 → 空白探测。 */
    private static tick(): void {
        const now: number = Date.now();
        const gap: number = now - SelfHeal.lastBeatAt;
        SelfHeal.lastBeatAt = now;
        // 后台：不判冻醒、不探测（后台本就不该动 UI，判了全是误报）
        if (SelfHeal.bg) {
            return;
        }
        // ① 首帧超时 —— 只对冷启动这一次开局有效。
        //   ⚠ 与旧线的差异：旧线每次 reloadPage 都把 pageLoaded 置回 false，重载后
        //   重新等 8 秒首帧。本工程的重载不重建 Root（只重建内容区），拿不到第二次
        //   onAppear，若照抄会 8 秒后立刻再超时、三次额度瞬间烧光。所以 loaded 只置
        //   true 不回落，重载后的验证交给 ②③ 的探测（配合 RETRY_GRACE_MS 宽限）。
        if (!SelfHeal.loaded) {
            if (SelfHeal.graceUntil > 0 && now < SelfHeal.graceUntil) {
                return;
            }
            if (now - SelfHeal.appearAt > FIRST_FRAME_MS) {
                SelfHeal.reload('首帧超时（' + Math.round(FIRST_FRAME_MS / 1000) + ' 秒未完成首屏挂载）', now);
            }
            return;
        }
        // ② 冻醒：前台跑着还出现 60 秒的拍间隔，说明主线程被冻/堵了一分钟以上
        if (gap > FROZEN_GAP_MS) {
            SelfHeal.reload('进程冻醒（主循环静默 ' + Math.round(gap / 1000) + 's）', now);
            return;
        }
        // ③ 空白探测：每 10 秒一次
        if (now < SelfHeal.graceUntil) {
            return;
        }
        SelfHeal.probeTick++;
        if (SelfHeal.probeTick < PROBE_EVERY) {
            return;
        }
        SelfHeal.probeTick = 0;
        let alive: boolean = true;
        try {
            const h: SelfHealHost | null = SelfHeal.host;
            alive = h !== null ? h.probe() : false;
        }
        catch (e) {
            // 旧线 catch 分支同样直接 reload（「DOM 探测失败」），这里保持一致
            alive = false;
        }
        if (alive) {
            if (SelfHeal.tries > 0) {
                Logger.add('[白屏自愈] 界面已恢复正常 → 重载计数清零（本次共用 ' + SelfHeal.tries + ' 次）');
            }
            SelfHeal.tries = 0;
        }
        else {
            SelfHeal.reload('内容区空白（探针查不到，或当前 Tab 只剩骨架）', now);
        }
    }
    /** 旧线 reloadPage 的等价物：额度检查 + 计数 + 日志 + 交给 Root 做实际动作。 */
    private static reload(reason: string, now: number): void {
        if (SelfHeal.tries >= MAX_TRIES) {
            // 旧线：「白屏自愈已到上限（3 次），停止重载：%s」—— 只记日志，不再动作
            Logger.add('[白屏自愈] 已到上限（' + MAX_TRIES + ' 次），停止重载：' + reason);
            return;
        }
        SelfHeal.tries++;
        const last: boolean = SelfHeal.tries >= MAX_TRIES;
        Logger.add('[白屏自愈] ' + reason + ' → 第 ' + SelfHeal.tries + ' 次重载' +
            (last ? '（末次：升级为整页重载）' : ''));
        SelfHeal.probeTick = 0;
        SelfHeal.appearAt = now;
        SelfHeal.graceUntil = now + RETRY_GRACE_MS;
        const h: SelfHealHost | null = SelfHeal.host;
        if (h === null) {
            return;
        }
        try {
            h.reload(reason, last);
        }
        catch (e) {
            Logger.add('[白屏自愈] 重载动作抛错：' + (e as Error).message);
        }
    }
}
