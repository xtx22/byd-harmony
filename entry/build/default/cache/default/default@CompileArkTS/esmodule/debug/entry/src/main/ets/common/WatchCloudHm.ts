import { WatchApiClient, WatchApiError } from "@normalized:N&&&entry/src/main/ets/common/WatchApiClient&";
import type { J } from "@normalized:N&&&entry/src/main/ets/common/WatchApiClient&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
const SESSION_KEY: string = 'session';
const VEHBASIC_KEY: string = 'veh_basic';
const SERIAL_TTL_MS: number = 10 * 60 * 1000;
const CTRL_POLL: number = 10;
const CTRL_GAP_MS: number = 1500;
const RT_POLL: number = 6;
const RT_GAP_MS: number = 1200;
/** 一次车况查询结果。 */
export class WatchStatus {
    realtime: string = ''; // vehicleRealTimeResult 明文（主车况）
    hvac: string = ''; // statusNow 明文（空调座舱键，失败为空）
}
/** 车辆基础参数（安卓 VehBasic）：autoType/energyType/tboxVersion/airType。 */
class VehBasic {
    autoType: string = '';
    energyType: string = '0';
    tboxVersion: string = '1';
    airType: string = '';
}
/** 控车结果（对齐安卓 command 的 ack 三态）。 */
export class WatchCtrlResult {
    ack: string = ''; // success / unconfirmed / failed
    detail: string = '';
    ok(): boolean {
        return this.ack === 'success' || this.ack === 'unconfirmed';
    }
}
function deepStr(text: string, key: string): string {
    let out: string = '';
    let hit: boolean = false;
    if (text.length === 0) {
        return out;
    }
    try {
        JSON.parse(text, (k: string, v: Object) => {
            if (!hit && k === key && v !== null) {
                let s: string = String(v);
                // ★ 2026-10-18：去掉 s!=='0' 过滤——identifierType 合法值就是 "0"，
                //   安卓 optString 保留 "0"（只有 null/空串才算缺）。
                if (s.length > 0 && s !== 'null') {
                    out = s;
                    hit = true;
                }
            }
            return v;
        });
    }
    catch (e) {
        return '';
    }
    return out;
}
export class WatchCloudHm {
    private static inst: WatchCloudHm | null = null;
    static shared(): WatchCloudHm {
        if (WatchCloudHm.inst === null) {
            WatchCloudHm.inst = new WatchCloudHm();
        }
        return WatchCloudHm.inst;
    }
    private lastSerial: string = '';
    private lastSerialAt: number = 0;
    private basic: VehBasic = new VehBasic();
    private basicLoaded: boolean = false;
    private basicTriedAt: number = 0;
    /** 本机是否有可用扫码会话（signToken+encryToken 齐）。 */
    hasSession(): boolean {
        let js: string = Preferences.scanGet(SESSION_KEY);
        if (js.length === 0) {
            return false;
        }
        return deepStr(js, 'sign_token').length > 0 && deepStr(js, 'encry_token').length > 0;
    }
    /** 会话指纹（encryToken+signToken）：变了 = 用户重新扫码成功过。 */
    sessionKey(): string {
        let js: string = Preferences.scanGet(SESSION_KEY);
        return deepStr(js, 'encry_token') + '|' + deepStr(js, 'sign_token');
    }
    /** 会话里是否有云控口令（没有 ⇒ 控车要走官方账号通道或重新扫码）。 */
    hasPassword(): boolean {
        return deepStr(Preferences.scanGet(SESSION_KEY), 'watch_password').length > 0;
    }
    /**
     * ★ 2026-11-16（用户「对齐安卓」）：会话**确证死亡**（9001 被顶 / 9002 过期）时，
     *   把落盘会话清掉。
     *
     * 为什么必须清：安卓 `WatchQrService.clearSession()` 只 `remove('ble_watch_session')`
     * （日志「[扫码] 会话已失效被清除（云端 9001：其他设备取过钥匙）」）。删完
     * `hasSession()` 为 false，后续请求**根本发不出去** —— 所以重启 / 回前台 / 手动刷新
     * 都不会再拿死会话去打一次云。鸿蒙这边原先只置内存 `watchDead`，落盘 session 原样
     * 留着，于是每次进程重启都再撞一次 9001（14:52/15:01/15:40/15:46/15:51 五处实证）。
     *
     * 口令必须保留：安卓把口令单存 `ble_watch_pwd`，清会话不会丢口令。这里把 session
     * 缩写成「只含 watch_password」的 JSON —— `hasSession()` 因 sign/encry 为空返回 false
     * （不会再发请求），`hasPassword()` 仍为 true（云端控车不必重新扫码拿口令）。
     *
     * 同时清 `token` / `sign_token` 两个散键：UI 的「已授权」判定读的是 `scanGet('token')`
     * （`AppStore.ets` L226 / `AccountPage.ets` L56），不清就会显示“已授权”但一用就 9001。
     */
    async clearDeadSession(why: string): Promise<void> {
        let js: string = Preferences.scanGet(SESSION_KEY);
        let pwd: string = js.length > 0 ? deepStr(js, 'watch_password') : '';
        let keep: string = pwd.length > 0 ? ('{"watch_password":"' + pwd + '"}') : '';
        await Preferences.scanPutAll([['session', keep], ['token', ''], ['sign_token', '']]);
        Logger.add('[会话档] 已清掉落盘死会话（' + why + '）：session/token/sign_token 清空'
            + (pwd.length > 0 ? '，云控口令保留' : '，无口令可保留'));
    }
    /** 从落盘会话还原客户端（不校验有效性，调用处自行 try/catch）。 */
    private client(): WatchApiClient | null {
        let js: string = Preferences.scanGet(SESSION_KEY);
        if (js.length === 0) {
            return null;
        }
        let imei: string = deepStr(js, 'watch_imei');
        let encry: string = deepStr(js, 'encry_token');
        if (imei.length === 0 || encry.length === 0) {
            return null;
        }
        let c: WatchApiClient = new WatchApiClient(imei);
        c.signToken = deepStr(js, 'sign_token');
        c.encryToken = encry;
        c.appChannel = deepStr(js, 'app_channel');
        c.identifier = deepStr(js, 'identifier');
        c.identifierType = deepStr(js, 'identifier_type');
        c.objective = deepStr(js, 'objective');
        c.vehicleBrand = deepStr(js, 'vehicle_brand');
        c.appVersion = deepStr(js, 'app_version').length > 0 ? deepStr(js, 'app_version') : '470';
        c.softType = deepStr(js, 'soft_type').length > 0 ? deepStr(js, 'soft_type') : '0';
        c.terminalType = deepStr(js, 'terminal_type');
        c.passWord = deepStr(js, 'watch_password');
        c.support = deepStr(js, 'support');
        return c;
    }
    private vinOf(js: string): string {
        let vin: string = deepStr(js, 'objective').trim();
        if (vin.length > 0) {
            return vin;
        }
        vin = deepStr(js, 'vin').trim();
        if (vin.length > 0) {
            return vin;
        }
        return Preferences.keyVin().trim();
    }
    private loadBasic(): void {
        if (this.basicLoaded) {
            return;
        }
        let js: string = Preferences.scanGet(VEHBASIC_KEY);
        if (js.length > 0) {
            let b: VehBasic = new VehBasic();
            b.autoType = deepStr(js, 'auto_type');
            let et: string = deepStr(js, 'energy_type');
            b.energyType = et.length > 0 ? et : '0';
            let tv: string = deepStr(js, 'tbox_version');
            b.tboxVersion = tv.length > 0 ? tv : '1';
            b.airType = deepStr(js, 'air_type');
            this.basic = b;
        }
        this.basicLoaded = true;
    }
    private async saveBasic(): Promise<void> {
        let b: VehBasic = this.basic;
        let parts: string[] = [
            '"auto_type": "' + b.autoType.replace(/"/g, '') + '"',
            '"energy_type": "' + b.energyType.replace(/"/g, '') + '"',
            '"tbox_version": "' + b.tboxVersion.replace(/"/g, '') + '"',
            '"air_type": "' + b.airType.replace(/"/g, '') + '"'
        ];
        let js: string = '{' + parts.join(', ') + '}';
        await Preferences.scanPut(VEHBASIC_KEY, js);
    }
    /** 补挖车辆基础参数（autoType/energyType/tboxVersion/airType），缓存落盘。
     *  ★ 5 分钟冷却：vehicleInfo 补挖失败会 code=2（风控），不能跟着车况轮询每 15s 撞一次。 */
    private async ensureBasic(c: WatchApiClient): Promise<VehBasic> {
        this.loadBasic();
        if (this.basic.autoType.length > 0) {
            return this.basic;
        }
        if (Date.now() - this.basicTriedAt < 5 * 60 * 1000) {
            return this.basic;
        }
        this.basicTriedAt = Date.now();
        try {
            let text: string = (await c.vehicleInfo()).text();
            let b: VehBasic = new VehBasic();
            b.autoType = deepStr(text, 'autoType');
            if (b.autoType.length === 0) {
                b.autoType = deepStr(text, 'auto_type');
            }
            let et: string = deepStr(text, 'energyType');
            if (et.length === 0) {
                et = deepStr(text, 'energy_type');
            }
            b.energyType = et.length > 0 ? et : '0';
            let tv: string = deepStr(text, 'tboxVersion');
            if (tv.length === 0) {
                tv = deepStr(text, 'tbox_version');
            }
            b.tboxVersion = tv.length > 0 ? tv : '1';
            let at: string = deepStr(text, 'airType');
            if (at.length === 0) {
                at = deepStr(text, 'air_type');
            }
            b.airType = at.trim();
            if (b.autoType.length > 0) {
                this.basic = b;
                this.basicLoaded = true;
                await this.saveBasic();
                Logger.add('[扫码云] 车辆基础参数已缓存 autoType=' + b.autoType +
                    ' energyType=' + b.energyType + ' tbox=' + b.tboxVersion);
            }
        }
        catch (e) {
            Logger.add('[扫码云] 车辆基础参数补挖失败（用缺省继续）：' + (e as Error).message);
        }
        return this.basic;
    }
    private rememberSerial(s: string): void {
        if (s.length > 0) {
            this.lastSerial = s;
            this.lastSerialAt = Date.now();
        }
    }
    private freshSerial(): string {
        if (this.lastSerial.length === 0) {
            return '';
        }
        if (Date.now() - this.lastSerialAt > SERIAL_TTL_MS) {
            return '';
        }
        return this.lastSerial;
    }
    /**
     * 缓存的车辆 airType（★ 2026-11-09 夜：空调 remoteMode 要用它 ——
     * 安卓 WatchCloud.command 传 vb.airType，官方 resolveOpenAirRemoteMode：
     * 3→4 / 4→5 / 其他→0。之前 Harmony 侧硬编码传 ''，remoteMode 恒 0，
     * 与参考实现不一致）。未挖到车辆基础参数时为 ''，行为退回旧值。
     */
    cachedAirType(): string {
        return this.basic.airType.trim();
    }
    /** 空调参数（照安卓 airParams：温度收敛 17~33，编码 = 温度-16）。 */
    airParams(temp: number, airType: string): string {
        let t: number = Math.min(Math.max(temp, 17), 33) - 16;
        let at: string = airType.trim();
        let rm: number = 0;
        if (at === '3') {
            rm = 4;
        }
        else if (at === '4') {
            rm = 5;
        }
        let parts: string[] = [
            '"acSwitch": 0', '"airControl": 0', '"airDefrost": 0', '"airFastTempDown": 0',
            '"airFastTempUp": 0', '"airVentilate": 0', '"circleMode": 0',
            '"copilotSettingTemp": ' + t, '"copilotVentilation": 0', '"defrost": 0',
            '"mainSettingTemp": ' + t, '"mainVentilation": 0', '"remoteMode": ' + rm,
            '"timeSpan": 1', '"ventilate": 0', '"windLevel": 0', '"windMode": 0'
        ];
        return '{' + parts.join(', ') + '}';
    }
    /** 非空调指令的空参数（照安卓 ZERO_PARAMS）。 */
    zeroParams(): string {
        let keys: string[] = ['acSwitch', 'airControl', 'airDefrost', 'airFastTempDown',
            'airFastTempUp', 'airVentilate', 'circleMode', 'copilotSettingTemp', 'copilotVentilation',
            'defrost', 'mainSettingTemp', 'mainVentilation', 'remoteMode', 'timeSpan', 'ventilate',
            'windLevel', 'windMode'];
        let parts: string[] = [];
        for (let i = 0; i < keys.length; i++) {
            parts.push('"' + keys[i] + '": 0');
        }
        return '{' + parts.join(', ') + '}';
    }
    /** 车况快照原文（statusNow 明文 JSON 文本，供 CloudController.parseRealtime 消费）。 */
    async statusNowText(): Promise<string> {
        let c: WatchApiClient | null = this.client();
        if (c === null) {
            throw new WatchApiError('本机没有扫码授权会话');
        }
        let vin: string = this.vinOf(Preferences.scanGet(SESSION_KEY));
        if (vin.length === 0) {
            throw new WatchApiError('扫码会话里没有 VIN');
        }
        let j: J = await c.statusNow(vin);
        return j.text();
    }
    /** 车辆档案原文（vehicleInfo 明文 JSON，供 refreshVehProfile 取 autoType/autoPlate）。 */
    async vehInfoText(): Promise<string> {
        let c: WatchApiClient | null = this.client();
        if (c === null) {
            throw new WatchApiError('本机没有扫码授权会话');
        }
        return await c.vehicleInfoText();
    }
    /**
     * ★★ 完整车况（对齐安卓 WatchCloud.brief）：
     *   ① vehicleRealTimeRequest 触发车端上报（响应带 requestSerial，顺手缓存给控车用）
     *   ② 轮询 vehicleRealTimeResult 最多 6 次 × 1.2s，等响应出现 "time" 字段（车端已上报）
     *   ③ statusNow 拿空调座舱键（runCatching 口径：失败不影响主车况）
     * 本车 statusNow 单独调会 code=230（数据请求失败）——安卓同样把它当可选补充，
     * 主车况必须走 RealTime 链路，这正是本次真机验证出的差异点。
     */
    /**
     * ★ fix101：扫码通道的唤醒节流。云端 `remoteAwakeRequest` 是给车机发唤醒指令，
     *   每拍（轮询 120s）都敲一次等于不让车睡 —— 5 分钟一次，手动刷新可强制。
     */
    private static lastAwakeAt: number = 0;
    private static readonly AWAKE_GAP_MS: number = 5 * 60 * 1000;
    /** ★ fix101：车端上报时刻多旧算「车机在睡」（秒）。 */
    private static readonly STALE_SEC: number = 180;
    /** 一次「触发上报 + 轮询结果」：拿到带 time 的帧就返回，超时返回 null。 */
    private async pollOnce(c: WatchApiClient, vin: string, vb: VehBasic, version: string): Promise<J | null> {
        const rt: J = await c.vehicleRealTimeRequest(vin, vb.energyType, version, vb.tboxVersion);
        const serial: string = rt.str('requestSerial');
        this.rememberSerial(serial);
        if (serial.length === 0) {
            return null;
        }
        for (let i: number = 0; i < RT_POLL; i++) {
            const res: J = await c.vehicleRealTimeResult(vin, vb.energyType, vb.tboxVersion, serial, version, c.support);
            if (res.has('time')) {
                return res;
            }
            if (i < RT_POLL - 1) {
                await WatchCloudHm.sleep(RT_GAP_MS);
            }
        }
        return null;
    }
    /** 帧里 `time`（车端上报时刻）距今多少秒；-1 = 报文没有可用时间戳。 */
    private ageSecOf(j: J): number {
        const raw: string = j.str('time');
        if (raw.length === 0) {
            return -1;
        }
        let t: number = Number(raw);
        if (isFinite(t) === false || t <= 0) {
            return -1;
        }
        if (t > 100000000000) {
            t = Math.floor(t / 1000);
        }
        return Math.floor(Date.now() / 1000) - t;
    }
    async brief(forceWake: boolean = false): Promise<WatchStatus> {
        let c: WatchApiClient | null = this.client();
        if (c === null) {
            throw new WatchApiError('本机没有扫码授权会话');
        }
        let vin: string = this.vinOf(Preferences.scanGet(SESSION_KEY));
        if (vin.length === 0) {
            throw new WatchApiError('扫码会话里没有 VIN');
        }
        let vb: VehBasic = await this.ensureBasic(c);
        // ★★ 2026-10-18 真机实锤：RT 端点必须用 getToken 下发的 appVersion（本车=570）。
        //   写死 470 → code=-1「公共参数缺少或者错误」；对齐安卓 getAppVersion()（会话吸收值）。
        let version: string = c.appVersion.length > 0 ? c.appVersion : '470';
        let done: J | null = await this.pollOnce(c, vin, vb, version);
        if (done === null) {
            throw new WatchApiError('车况轮询超时（车机未上报，请稍后重试）');
        }
        // ★ fix101（用户：「显示刷新于 21:23:23，刷新不了」）：
        //   原判据是「响应里有 time 字段 = 车端已上报」——**错的**。车机休眠时云端照样
        //   把停车前最后一帧带着 time 重发（真机：realtime=2469 字符、数值全同、
        //   time 恒为 21:23:23），于是永远判成功、永远不唤醒，刷新时间冻住。
        //   现在按**车端时刻的新鲜度**判定：超过 3 分钟就算车机在睡 → 唤醒 → 重取一次。
        const ageSec: number = this.ageSecOf(done);
        if (ageSec > WatchCloudHm.STALE_SEC) {
            const now: number = Date.now();
            const canWake: boolean = forceWake ||
                (now - WatchCloudHm.lastAwakeAt >= WatchCloudHm.AWAKE_GAP_MS);
            if (canWake) {
                WatchCloudHm.lastAwakeAt = now;
                try {
                    await c.remoteAwake(vin);
                    Logger.add('[扫码云] 车端数据滞后 ' + Math.round(ageSec / 60) +
                        ' 分钟（车机休眠、云端在重发旧帧）→ 已发唤醒指令，2.5s 后重取');
                }
                catch (e) {
                    Logger.add('[扫码云] 唤醒失败（保留上一帧）：' + (e as Error).message);
                }
                await WatchCloudHm.sleep(2500);
                const again: J | null = await this.pollOnce(c, vin, vb, version);
                if (again !== null) {
                    const a2: number = this.ageSecOf(again);
                    if (a2 >= 0 && a2 < ageSec) {
                        done = again;
                        Logger.add('[扫码云] 唤醒成功：车端已上报新帧（滞后 ' + Math.round(a2 / 60) + ' 分钟）');
                    }
                    else {
                        Logger.add('[扫码云] 唤醒后车机仍未上报（设防/地库无信号），保留上一帧');
                    }
                }
            }
            else {
                Logger.add('[扫码云] 车端数据滞后 ' + Math.round(ageSec / 60) +
                    ' 分钟（唤醒节流中，稍后自动重试）');
            }
        }
        // ② 结果成型
        let out: WatchStatus = new WatchStatus();
        const serial: string = done.str('requestSerial');
        out.realtime = done.text();
        // ③ 空调快照（可选，失败不阻断）
        try {
            out.hvac = await this.statusNowText();
        }
        catch (e) {
            Logger.add('[扫码云] 空调快照失败（不影响车况）：' + (e as Error).message);
        }
        Logger.add('[扫码云] 车况 OK：realtime=' + out.realtime.length + ' 字符 serial=' +
            serial.substring(0, 8) + '… hvac=' + out.hvac.length + ' 字符');
        return out;
    }
    /**
     * 云端控车全链路（对齐安卓 WatchCloud.command）。
     * @param cloudCmd watch 指令名（LOCKDOOR / OPENDOOR / OPENAIR / CLOSEAIR / …）
     * @param params controlParamsMap 原文（空调用 airParams()，其余 zeroParams()）
     * @param tempLabel 日志用的指令中文名
     */
    async control(cloudCmd: string, params: string, tempLabel: string): Promise<WatchCtrlResult> {
        let c: WatchApiClient | null = this.client();
        if (c === null) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'failed';
            r.detail = '本机没有扫码授权会话，请先扫码授权';
            return r;
        }
        let js: string = Preferences.scanGet(SESSION_KEY);
        let vin: string = this.vinOf(js);
        if (vin.length === 0) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'failed';
            r.detail = '扫码会话里没有 VIN，请重新扫码授权';
            return r;
        }
        if (c.passWord.length === 0) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'failed';
            r.detail = '授权记录里没有云控口令（passWord）—— 请重新扫码授权一次';
            return r;
        }
        let vb: VehBasic = await this.ensureBasic(c);
        let version: string = c.appVersion.length > 0 ? c.appVersion : '470'; // ★ 同 brief：用 getToken 下发的 appVersion
        // ① requestSerial：vehicleRealTimeRequest 响应里带，缓存 10 分钟
        let serial: string = this.freshSerial();
        if (serial.length === 0) {
            try {
                let rt: J = await c.vehicleRealTimeRequest(vin, vb.energyType, version, vb.tboxVersion);
                serial = rt.str('requestSerial');
                this.rememberSerial(serial);
                Logger.add('[扫码云] 车况触发 OK：serial=' + serial.substring(0, 12) + '…');
            }
            catch (e) {
                Logger.add('[扫码云] 车况触发失败（继续控车，无流水号可能被拒）：' + (e as Error).message);
            }
        }
        if (serial.length === 0) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'failed';
            r.detail = '拿不到车况串号（requestSerial），无法云控 —— 车机可能离线，稍后再试';
            return r;
        }
        // ② 唤醒（失败不阻断，对齐安卓）
        try {
            await c.remoteAwake(vin);
        }
        catch (e) {
            Logger.add('[扫码云] 唤醒失败（继续下发）：' + (e as Error).message);
        }
        // ③ 下发
        let res: J;
        try {
            res = await c.remoteControl(vin, vb.tboxVersion, serial, vb.autoType, c.passWord, cloudCmd, params, version, '0');
        }
        catch (e) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'failed';
            r.detail = '云端下发失败：' + (e as Error).message;
            Logger.add('[扫码云] ' + tempLabel + ' 下发失败：' + r.detail);
            return r;
        }
        let ackUuid: string = res.str('uuid');
        if (ackUuid.length === 0) {
            let r: WatchCtrlResult = new WatchCtrlResult();
            r.ack = 'unconfirmed';
            // ★ 1.96（2026-10-30 用户：「云端已受理（响应无流水号）（199ms）」→「云端已受理」）：
            //   台账文案去掉流水号/耗时的噪声；原始响应仍在下面这行运行日志里可查。
            r.detail = '云端已受理';
            Logger.add('[扫码云] ' + tempLabel + ' → 云端已受理（响应无流水号）：' + res.text().substring(0, 160));
            return r;
        }
        // ④ 回执轮询：10 次 × 1.5s；"res":2 车端已确认 / "res":3 拒绝
        for (let i: number = 0; i < CTRL_POLL; i++) {
            let plain: string = '';
            try {
                plain = await c.remoteControlResultPlain(vin, vb.tboxVersion, ackUuid, cloudCmd, version);
            }
            catch (e) {
                Logger.add('[扫码云] 回执轮询第 ' + (i + 1) + ' 次异常：' + (e as Error).message);
            }
            if (plain.indexOf('"res":2') >= 0) {
                let r: WatchCtrlResult = new WatchCtrlResult();
                r.ack = 'success';
                r.detail = '车端已确认执行';
                Logger.add('[扫码云] ' + tempLabel + ' → 车端已确认（res=2，第 ' + (i + 1) + ' 轮）');
                return r;
            }
            if (plain.indexOf('"res":3') >= 0) {
                let r: WatchCtrlResult = new WatchCtrlResult();
                r.ack = 'failed';
                r.detail = '车端拒绝或未执行该指令（res=3）—— 车辆可能离线';
                Logger.add('[扫码云] ' + tempLabel + ' → 车端拒绝（res=3）');
                return r;
            }
            if (i < CTRL_POLL - 1) {
                await WatchCloudHm.sleep(CTRL_GAP_MS);
            }
        }
        let r2: WatchCtrlResult = new WatchCtrlResult();
        r2.ack = 'unconfirmed';
        r2.detail = '云端已受理、车端未回执（' + CTRL_POLL + ' 轮超时）';
        Logger.add('[扫码云] ' + tempLabel + ' → ' + r2.detail);
        return r2;
    }
    private static sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => {
            setTimeout(() => resolve(), ms);
        });
    }
}
