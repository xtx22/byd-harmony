import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * ★ 3.06.26（对齐安卓 3.24.67「认证期提连接优先级 HIGH」）：
 *
 * 安卓在认证期调用 `GattClientDevice.requestConnectionPriority(HIGH)`，把连接间隔压低，
 * 让认证帧能尽快发出去、尽快拿到回执。
 *
 * 鸿蒙的 `@ohos.bluetooth.ble` **没有** connectionPriority 这一类接口
 * （已逐个核对 SDK `@ohos.bluetooth.ble.d.ts`：GattClientDevice 只有
 *  connect / disconnect / close / getServices / read / write / setBLEMtuSize / getRssiValue…，
 *  全文 grep `Priority` 零命中）——**这条能力在鸿蒙侧物理上不存在**。
 *
 * 于是本端用「让路」替代「提优先级」：把认证期看成一次**链路独占**，
 * 这期间所有旁路 ATT/HCI 活动一律让开，把队列留给认证帧：
 *   ① 连接态 RSSI 采样从 `ProximityConfig.RSSI_POLL_MS` 放宽到 `AUTH_QUIET_POLL_MS`
 *      （默认 500 → 1000ms，减少 HCI 命令排在认证帧前面）；
 *   ② 心跳读（`getDeviceName`）、链路体检、会话保鲜都跳过（`GattProbe.startAlive`）；
 *   ③ MTU 协商早就不做（3.06.05 起），这里再兜一层。
 *
 * 为什么用「计数」而不是布尔：认证有三条路会互相嵌套
 *   （自动探测 cert → 内部 keepalive、控车通道按需认证、保鲜重认证），
 *   布尔会被内层 `end()` 提前清掉，让外层剩下的半程失去独占。
 *
 * ⚠ 只放宽采样，不停止采样：判定引擎要靠 RSSI 判走近，认证期把采样停掉
 *   等于"连上了却不知道人在哪"。1s 一拍对解锁判定（去抖 + 概率窗）完全够用。
 */
export class AuthQuiet {
    /** 认证期 RSSI 采样间隔（安卓 HIGH 优先级的等价落点）。 */
    static readonly AUTH_QUIET_POLL_MS = 1000;
    private static depth: number = 0;
    private static sinceAt: number = 0;
    private static who: string = '';
    /** 进入认证（可重入）。 */
    static begin(why: string): void {
        AuthQuiet.depth += 1;
        if (AuthQuiet.depth === 1) {
            AuthQuiet.sinceAt = Date.now();
            AuthQuiet.who = why;
            Logger.add('[认证] ⚡ 链路独占开启（' + why + '）：RSSI 采样放宽到 '
                + AuthQuiet.AUTH_QUIET_POLL_MS + 'ms，心跳/体检/保鲜全部让路 —— '
                + '鸿蒙无 requestConnectionPriority，用「让路」替代安卓的 HIGH 优先级');
        }
    }
    /** 退出认证（与 begin 成对；内层退出不会提前解除独占）。 */
    static end(why: string): void {
        if (AuthQuiet.depth <= 0) {
            AuthQuiet.depth = 0;
            return;
        }
        AuthQuiet.depth -= 1;
        if (AuthQuiet.depth === 0 && AuthQuiet.sinceAt > 0) {
            const ms: number = Date.now() - AuthQuiet.sinceAt;
            AuthQuiet.sinceAt = 0;
            const who: string = AuthQuiet.who;
            AuthQuiet.who = '';
            Logger.add('[认证] ⚡ 链路独占解除（' + why + '，共 ' + (ms / 1000).toFixed(1)
                + 's，持有者=' + who + '）→ RSSI 采样与心跳恢复正常节奏');
        }
    }
    /** 现在是否处于认证独占期。 */
    static on(): boolean {
        return AuthQuiet.depth > 0;
    }
}
