import sensor from "@ohos:sensor";
import display from "@ohos:display";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 2026-11-07（用户：「移植口袋遮挡补偿」/ 对齐安卓 `PocketSense.kt` 3.20.62）：
 *
 *   **手机揣兜 / 放包里 ⇒ 自动把进出场阈值往下挪，掏出手机立刻还原。**
 *
 * ## 为什么需要（安卓侧实测，同一物理位置）
 *   手拿到车边 -63dBm，揣兜只有 -73~-78dBm —— 差 **10~15dB**。而判定窗只有 10dB
 *   （进 -70 / 离 -80）⇒ 揣兜走近永远上穿不了 -70，人贴到车边也不解锁（"罚站"）。
 *   鸿蒙此前只有「趋势解锁」这一条替代路径（窗内净提升 ≥ 8dB 也认走近），
 *   但那是**固定 8dB** 容差：差 14dB 的人照样罚站，差 2dB 的人反而放得太松。
 *   本模块把它变成**按真实遮挡量自动调节**。
 *
 * ## 怎么判断"在口袋里"（只用硬件传感器，不靠猜 RSSI）
 *   ① 主判据 `SensorId.PROXIMITY`：距离传感器被遮挡（塞进兜/包/抽屉，红外被挡）。
 *      它是 on-change 型、硬件中断、μA 级功耗，常驻不耗电。
 *   ② 兜底 `SensorId.AMBIENT_LIGHT`：照度 < DARK_LUX 且屏幕熄灭（仅当无距离传感器）。
 *   ③ **必须同时屏幕熄灭**：亮屏手持靠近脸也会挡住距离传感器（打电话姿势），
 *      那不是口袋。人在兜里走路时屏幕必然是灭的，这一条几乎不误伤。
 *   ④ 状态翻转要**连续稳定 STABLE_MS** 才算数 —— 手在口袋边碰一下不算。
 *
 * ## 补偿量怎么来
 *   掏出那一刻比较「兜内 3 秒中位」与「掏出后 3 秒中位」，差值 ≈ 纯粹遮挡衰减，用 α=0.3 慢速学习并落盘。
 *   ★ 2026-11-15（用户：「仅保留开启关闭入口即可」）：不再允许手填固定值 ——
 *     学过就用学习值，还没学过按 10dB 兜底；不在口袋里一律 0（不补偿）。
 *
 * ## 边界（写死，不许含糊）
 *   · 本机没有可用传感器 ⇒ **完全不启用**，补偿恒 0，行为与改动前逐位一致；
 *   · 补偿**只动判定阈值**（进/离同时下移，迟滞带宽度不变），不动净化层、不动曲率；
 *   · 只在**熄屏 + 遮挡**时生效，亮屏时不生效（哪怕传感器说被挡住）；
 *   · 翻转后 GUARD 期内两个方向都不判（塞兜被当成走远会误锁，掏出被当成走近会误解锁）。
 */
export class PocketSense {
    /** 照度低于此值（lux）视为"暗"。裤兜/包里 0~2 lux，室内桌面 80~300 lux。 */
    private static readonly DARK_LUX: number = 10;
    /** 翻转稳定期：连续这么久的候选状态一致才提交。 */
    private static readonly STABLE_MS: number = 800;
    /** 未学习到实际遮挡量之前的保守默认补偿（安卓实测 10~15dB 的下沿）。 */
    static readonly DEFAULT_OFFSET_DB: number = 10;
    /** 学习用：翻转前后各取这么长的窗口做中位数对比。 */
    private static readonly LEARN_WIN_MS: number = 3000;
    /** 翻转后两个方向都不判的静默期（对齐安卓 pocket.guardMs 默认 3000）。 */
    private static readonly FLIP_GUARD_MS: number = 3000;
    /** 学习值落盘键（dB；0 = 还没学过）。 */
    private static readonly KEY_LEARN_DB: string = 'pocket_learn_db';
    private static started: boolean = false;
    private static proxOk: boolean = false;
    private static lightOk: boolean = false;
    private static covered: boolean = false;
    private static dark: boolean = false;
    private static inPocketNow: boolean = false;
    private static lastFlipAt: number = 0;
    /** 候选状态的起始时刻（用于 STABLE_MS 稳定判定）。 */
    private static candSince: number = 0;
    private static candValue: boolean = false;
    /** 最近的净化样本（[时间, 值]），用于学习遮挡衰减。 */
    private static samples: number[][] = [];
    /** 学到的遮挡量（0 = 没学过，走默认值）。 */
    private static learnedDb: number = 0;
    /** 传感器探测结论（给界面显示的"人话"）。 */
    private static probeText: string = '未探测';
    /** 翻转回调：参数 = 翻转后是否处于遮挡态。上层用它重建净化窗 / 打日志。 */
    static onFlip: (inPocket: boolean) => void = (_v: boolean): void => { };
    /** 开始监听（幂等）。App 起守护时调用一次即可。 */
    static start(): void {
        if (PocketSense.started) {
            return;
        }
        PocketSense.started = true;
        PocketSense.learnedDb = Preferences.getInt(PocketSense.KEY_LEARN_DB, 0);
        try {
            const list: sensor.Sensor[] = sensor.getSensorListSync();
            let hasProx: boolean = false;
            let hasLight: boolean = false;
            for (let i = 0; i < list.length; i++) {
                if (list[i].sensorId === sensor.SensorId.PROXIMITY) {
                    hasProx = true;
                }
                else if (list[i].sensorId === sensor.SensorId.AMBIENT_LIGHT) {
                    hasLight = true;
                }
            }
            if (hasProx) {
                sensor.on(sensor.SensorId.PROXIMITY, (data: sensor.ProximityResponse): void => {
                    PocketSense.proxOk = true;
                    // 距离传感器：读到 0（或极近）即"被遮挡"。多数机型遮挡时 distance=0。
                    PocketSense.covered = data.distance >= 0 && data.distance <= 1;
                    PocketSense.recompute();
                });
            }
            if (hasLight) {
                sensor.on(sensor.SensorId.AMBIENT_LIGHT, (data: sensor.LightResponse): void => {
                    PocketSense.lightOk = true;
                    PocketSense.dark = data.intensity < PocketSense.DARK_LUX;
                    PocketSense.recompute();
                });
            }
            if (hasProx) {
                PocketSense.probeText = '距离传感器可用';
            }
            else if (hasLight) {
                PocketSense.probeText = '无距离传感器，走光感兜底';
            }
            else {
                PocketSense.probeText = '本机无距离/光感传感器 → 补偿不生效';
            }
            Logger.add('[口袋] 传感器探测：' + PocketSense.probeText +
                '（设备传感器 ' + list.length + ' 个）');
        }
        catch (e) {
            PocketSense.probeText = '传感器注册失败：' + (e as Error).message;
            Logger.add('[口袋] ' + PocketSense.probeText);
        }
    }
    /** 停止监听（停守护时调用；传感器本身是硬件中断，不停也不耗电）。 */
    static stop(): void {
        if (!PocketSense.started) {
            return;
        }
        PocketSense.started = false;
        try {
            if (PocketSense.proxOk) {
                sensor.off(sensor.SensorId.PROXIMITY);
            }
            if (PocketSense.lightOk) {
                sensor.off(sensor.SensorId.AMBIENT_LIGHT);
            }
        }
        catch (e) {
            Logger.add('[口袋] 反注册异常：' + (e as Error).message);
        }
    }
    /** 屏幕是否熄灭 —— 遮挡必须与熄屏同时成立，否则"贴脸打电话"会被当成口袋。 */
    private static screenOff(): boolean {
        try {
            const d: display.Display = display.getDefaultDisplaySync();
            return d.state === display.DisplayState.STATE_OFF;
        }
        catch (e) {
            // 取不到屏幕状态时按"亮屏"处理：宁可不补偿，也不要在错误的时机挪阈值。
            return false;
        }
    }
    /** 候选状态 = 遮挡(或暗) 且 熄屏。做 STABLE_MS 稳定判定后再提交。 */
    private static recompute(): void {
        const want: boolean = PocketSense.screenOff()
            && (PocketSense.proxOk ? PocketSense.covered : PocketSense.dark);
        if (want === PocketSense.inPocketNow) {
            PocketSense.candSince = 0;
            return;
        }
        const now: number = Date.now();
        if (PocketSense.candSince === 0 || PocketSense.candValue !== want) {
            PocketSense.candSince = now;
            PocketSense.candValue = want;
            return;
        }
        if (now - PocketSense.candSince < PocketSense.STABLE_MS) {
            return;
        }
        PocketSense.candSince = 0;
        PocketSense.commit(want);
    }
    private static commit(inPocket: boolean): void {
        const wasIn: boolean = PocketSense.inPocketNow;
        PocketSense.inPocketNow = inPocket;
        PocketSense.lastFlipAt = Date.now();
        // 掏出瞬间学一次：此时样本里"兜内 3s"和"掏出后 3s"都齐了。
        if (wasIn && !inPocket) {
            PocketSense.learnOnExit();
        }
        Logger.add('[口袋] 翻转 → ' + (inPocket ? '塞进兜/包（阈值下移）' : '掏出（阈值还原）') +
            '，当前补偿 ' + PocketSense.effectiveOffsetDb() + 'dB');
        try {
            PocketSense.onFlip(inPocket);
        }
        catch (e) {
            Logger.add('[口袋] 翻转回调异常：' + (e as Error).message);
        }
    }
    /** 由判定链每轮喂一个**净化后**的 RSSI，用于学习遮挡量（成本可忽略）。 */
    static feedClean(rssi: number): void {
        if (isNaN(rssi) || rssi >= 0) {
            return;
        }
        const now: number = Date.now();
        PocketSense.samples.push([now, rssi]);
        const cut: number = now - 2 * PocketSense.LEARN_WIN_MS;
        while (PocketSense.samples.length > 0 && PocketSense.samples[0][0] < cut) {
            PocketSense.samples.shift();
        }
    }
    /**
     * 掏出时学习：`[now-6s, now-3s)` = 兜内窗口，`[now-3s, now)` = 掏出后窗口，
     * 两个中位数之差即遮挡衰减。样本不足或差值离谱（≤0 / >40dB）一律不学。
     */
    private static learnOnExit(): void {
        const now: number = Date.now();
        const inside: number[] = [];
        const outside: number[] = [];
        for (let i = 0; i < PocketSense.samples.length; i++) {
            const t: number = PocketSense.samples[i][0];
            const v: number = PocketSense.samples[i][1];
            if (t >= now - 2 * PocketSense.LEARN_WIN_MS && t < now - PocketSense.LEARN_WIN_MS) {
                inside.push(v);
            }
            else if (t >= now - PocketSense.LEARN_WIN_MS) {
                outside.push(v);
            }
        }
        if (inside.length < 3 || outside.length < 3) {
            return;
        }
        inside.sort((a: number, b: number): number => a - b);
        outside.sort((a: number, b: number): number => a - b);
        const medIn: number = inside[Math.floor(inside.length / 2)];
        const medOut: number = outside[Math.floor(outside.length / 2)];
        const diff: number = medOut - medIn;
        if (diff <= 0 || diff > 40) {
            return;
        }
        const prev: number = PocketSense.learnedDb > 0
            ? PocketSense.learnedDb : PocketSense.DEFAULT_OFFSET_DB;
        const next: number = Math.round(prev * 0.7 + diff * 0.3);
        PocketSense.learnedDb = Math.max(0, Math.min(25, next));
        Preferences.put(PocketSense.KEY_LEARN_DB, PocketSense.learnedDb);
        Logger.add('[口袋] 实测遮挡衰减 ' + Math.round(diff) + 'dB → 学习值 ' +
            PocketSense.learnedDb + 'dB');
    }
    /** 当前是否处于"口袋/包里"。 */
    static inPocket(): boolean {
        return PocketSense.inPocketNow;
    }
    /** 是否刚翻转（静默期内两个方向都不判）。 */
    static inFlipGuard(): boolean {
        return PocketSense.lastFlipAt > 0
            && Date.now() - PocketSense.lastFlipAt < PocketSense.FLIP_GUARD_MS;
    }
    /**
     * 生效的阈值下移量（dB）。0 = 不补偿。
     * 只有两种情况 compensate：开关打开 **且** 现在确实在口袋里（熄屏 + 传感器遮挡）。
     * 补偿量只走自动学习：学过就用学习值，没学过按 DEFAULT_OFFSET_DB(10) 兜底，上限 25dB。
     */
    static effectiveOffsetDb(): number {
        if (!PocketParams.enabled() || !PocketSense.inPocketNow) {
            return 0;
        }
        const learned: number = PocketSense.learnedDb > 0
            ? PocketSense.learnedDb : PocketSense.DEFAULT_OFFSET_DB;
        return Math.min(learned, 25);
    }
    /**
     * 解锁方向的下移量。与锁车方向同值 —— 原来「仅解锁才补偿」的开关已删（2026-11-15），
     * 因为默认值本来就是「两个方向一起补」，删掉开关等于行为不变、少一个看不懂的旋钮。
     */
    static offsetForUnlock(): number {
        return PocketSense.effectiveOffsetDb();
    }
    /** 锁车方向的下移量 —— 与解锁同一个值（原来的「仅解锁」开关已删）。 */
    static offsetForLock(): number {
        return PocketSense.effectiveOffsetDb();
    }
}
/**
 * 口袋补偿的参数门面。
 *
 * ★ 2026-11-15（用户：「仅保留开启关闭入口即可」）：只剩一个开关。
 *   补偿量固定走「自动学习」，未学过时按 10dB 兜底；不在口袋里不补偿。
 *   原来那三个键（pocket_unlock_only / pocket_offset_db / pocket_max_offset_db）
 *   已不再读写 —— 留在盘里也不会影响行为。
 * 单独一个门面而不是直接调 AdvParams：AdvParams 会 import ProximityConfig，
 *   而本模块被 ProximityEngine 消费、ProximityConfig 又被 AdvParams 写 —— 直接互引会成环。
 */
export class PocketParams {
    static enabled(): boolean {
        return Preferences.get('pocket_enable', '1') !== '0';
    }
    static setEnabled(on: boolean): Promise<void> {
        return Preferences.put('pocket_enable', on ? '1' : '0');
    }
}
