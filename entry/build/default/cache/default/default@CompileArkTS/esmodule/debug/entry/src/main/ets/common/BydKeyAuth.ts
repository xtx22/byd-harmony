import type common from "@ohos:app.ability.common";
import type resourceManager from "@ohos:resourceManager";
import { QrGenerator, QrMatrix } from "@normalized:N&&&entry/src/main/ets/common/QrGenerator&";
import { WatchChan } from "@normalized:N&&&entry/src/main/ets/common/WatchChan&";
import { WatchApiClient } from "@normalized:N&&&entry/src/main/ets/common/WatchApiClient&";
import { WatchCloudHm } from "@normalized:N&&&entry/src/main/ets/common/WatchCloudHm&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { LegacyAuth } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { CloudLoginLost } from "@normalized:N&&&entry/src/main/ets/common/CloudLoginLost&";
/**
 * BydKeyAuth —— 比亚迪「扫码授权钥匙」流程（逐字移植安卓 WatchQrService.kt）。
 *
 * 全在手机本地跑，只跟比亚迪官方服务器通信，不经任何第三方云端。
 *
 * 时序（与官方手表 App 一致）：
 *   ① 校时 getServerCurrentTime
 *   ② 出码 createQrCode → **服务器签发的 uuid**
 *   ③ 展示二维码 = "watchQRCode://yangwang=SEC_PRE" + uuid
 *   ④ 轮询 getQRCodeStatus，直到 appChannel 非空（= 官方 App 已点确认）
 *   ⑤ getToken(uuid) → signToken / encryToken
 *   ⑥ getVehicleInfo / getWatchBlueInfo → **真实 dk**
 *   ⑦ 落盘 + 会话托管（之后免再扫）
 *
 * ★★ ② 的 uuid 必须来自服务器。本地自造 uuid 时比亚迪 App 扫码必然报「二维码失效」。
 */
/** 协议族（安卓 onWatchQr 的 r.family）。 */
export type AuthFamily = '' | 'dk' | 'legacy';
/** 一次授权会话。 */
export class KeyAuthSession {
    uuid: string = ''; // 服务器签发的 uuid
    content: string = ''; // 二维码内容 = QR_PREFIX + uuid（无分隔符）
    matrix: QrMatrix = new QrMatrix();
    token: string = ''; // encryToken
    signToken: string = '';
    appChannel: string = '';
    dk: string = '';
    blueToothPassword: string = '';
    vin: string = '';
    mac: string = '';
    phone: string = '';
    keyNo: string = '';
    authProto: string = '';
    /** ★ 2026-11-17（对齐安卓 authBluetoothProtocolState）：1=车端已切新钥匙协议，0/空=老钥匙。 */
    protoState: string = '';
    family: AuthFamily = ''; // dk=新钥匙 / legacy=老钥匙
    // ★ 车辆基础参数（watch 通道 RealTime/控车用，随扫码落盘）
    autoType: string = '';
    energyType: string = '';
    tboxVersion: string = '';
    airType: string = '';
    familyLabel(): string {
        if (this.family === 'dk')
            return 'DK 新钥匙';
        if (this.family === 'legacy')
            return 'Legacy 老钥匙';
        return '待云端返回';
    }
}
/** 流程阶段（对齐安卓 emit 的 phase）。 */
export type AuthPhase = 'init' | 'qr' | 'confirm' | 'ok' | 'fail';
/** 进度回调。 */
export interface AuthProgress {
    (phase: AuthPhase, msg: string, session: KeyAuthSession): void;
}
/** 钥匙材料（对齐安卓 fetchKeyMaterial 返回的 JSONObject）。 */
class KeyMaterial {
    dk: string = '';
    pwd: string = '';
    phone: string = '';
    proto: string = '';
    /** ★ 2026-11-17：authBluetoothProtocolState（云端少给就用空串 → 落盘时清空）。 */
    protoState: string = '';
    mac: string = '';
    keyNo: string = '';
    vin: string = '';
    family: string = '';
    // ★ 2026-10-17（扫码一次全打通）：车辆基础参数随扫码一并落盘，
    //   之后 watch 通道控车/车况（vehicleRealTimeRequest 等）直接用，
    //   不再每次运行时调 vehicleInfo 补挖（会被风控 code=2 挡）。
    autoType: string = '';
    energyType: string = '';
    tboxVersion: string = '';
    airType: string = '';
}
const POLL_MS: number = 2500;
const ROUND_SECS: number = 110;
const MAX_ROUNDS: number = 6;
const SESSION_KEY: string = 'session';
export class BydKeyAuth {
    static readonly QR_PREFIX: string = 'watchQRCode://yangwang=SEC_PRE';
    private static running: boolean = false;
    /** ★ 会话代际（2026-10-17 真机修复"扫码后永远未绑定"）：
     *  旧实现用共享静态 running 布尔做取消标记 —— cancel() 置 false 后，
     *  新会话 start() 马上又置回 true，老会话醒来一看 running==true 就当自己还活着，
     *  继续轮询旧 uuid、110s 后还继续出新码顶掉界面正在展示的二维码。
     *  真机日志实锤：6 路 getQRCodeStatus 并发不退 + phase=qr 反复推送。
     *  现在：start/cancel 都让 gen 自增，每个会话记住自己的代际，
     *  代际对不上 = 已被新会话顶替，立即退出（不再被新会话"复活"）。 */
    private static gen: number = 0;
    /** ★ 2026-10-18：上一次取材料失败是否属于「会话已死」（9001 被顶 / 9002 过期），
     *  供 start() 给出正确话术，避免把"没扫码成功"说成"云端没给钥匙材料"。 */
    private static lastMaterialDead: boolean = false;
    private static chanReady: boolean = false;
    private static inited: boolean = false;
    static isRunning(): boolean {
        return BydKeyAuth.running;
    }
    /** 初始化加密通道（读 rawfile 物料 + 白盒 shim）。幂等。 */
    static async init(context: common.UIAbilityContext): Promise<boolean> {
        if (BydKeyAuth.inited) {
            return BydKeyAuth.chanReady;
        }
        BydKeyAuth.inited = true;
        try {
            let rm: resourceManager.ResourceManager = context.resourceManager;
            let preBuf: Uint8Array = await rm.getRawFileContent('byd/predata_tables.json');
            let keyBuf: Uint8Array = await rm.getRawFileContent('byd/wb_keys.json');
            WatchChan.initFromText(WatchChan.utf8(preBuf), WatchChan.utf8(keyBuf));
            if (!WatchChan.isReady()) {
                Logger.add('[扫码] 加密通道不可用：' + WatchChan.lastError());
                return false;
            }
            // 通道自检：对拍安卓实测向量，确认「白盒 + 置换 + checkcode」字节级无误
            let selfErr: string = WatchChan.selftest();
            if (selfErr.length > 0) {
                Logger.add('[扫码] ✗ 通道自检未通过：' + selfErr);
                return false;
            }
            BydKeyAuth.chanReady = true;
            Logger.add('[扫码] ✓ 加密通道自检通过（与安卓实测向量一致）');
            // ★ 2026-10-26：白盒三段诊断（A 完整链 / B 缺 out0 / C 裸调），
            //   用于解释启动自检④ 的裸往返为何不可能还原，也便于日后换机复验。
            Logger.add('[白盒诊断] ' + WatchChan.diag());
            return true;
        }
        catch (e) {
            Logger.add('[扫码] 通道初始化异常：' + (e as Error).message);
            return false;
        }
    }
    /** 本机是否已有扫码会话（决定走静默刷新还是弹授权）。 */
    static hasSession(): boolean {
        return Preferences.scanGet(SESSION_KEY).length > 0;
    }
    /**
     * 启动一次扫码授权（完整真实链路）。
     * @param onProgress 阶段回调（UI 靠它刷新二维码与状态文案）
     * @param onSession 授权成功回调，携带可落盘的会话
     */
    static async start(context: common.UIAbilityContext, onProgress: AuthProgress, onSession: (s: KeyAuthSession) => void): Promise<void> {
        if (BydKeyAuth.running) {
            return;
        }
        BydKeyAuth.gen++;
        const myGen: number = BydKeyAuth.gen;
        BydKeyAuth.running = true;
        try {
            await BydKeyAuth.flow(context, onProgress, onSession, myGen);
        }
        catch (e) {
            let msg: string = (e as Error).message;
            Logger.add('[扫码] 流程异常：' + msg);
            onProgress('fail', '扫码流程异常：' + msg, new KeyAuthSession());
        }
        finally {
            BydKeyAuth.running = false;
        }
    }
    /** 存活判定：未被 cancel、也未被更新的会话顶替。 */
    private static alive(myGen: number): boolean {
        return BydKeyAuth.running && BydKeyAuth.gen === myGen;
    }
    private static async flow(context: common.UIAbilityContext, onProgress: AuthProgress, onSession: (s: KeyAuthSession) => void, myGen: number): Promise<void> {
        onProgress('init', '正在准备加密通道…', new KeyAuthSession());
        if (!await BydKeyAuth.init(context)) {
            onProgress('fail', '加密通道不可用：' + WatchChan.lastError(), new KeyAuthSession());
            return;
        }
        for (let ver: number = 1; ver <= MAX_ROUNDS; ver++) {
            if (!BydKeyAuth.alive(myGen)) {
                return;
            }
            let c: WatchApiClient = new WatchApiClient(WatchApiClient.newWatchImei());
            // ★★ 2026-10-18 关键修复（用户「提示云端没给钥匙材料」）：
            //   全新 IMEI 的 client 必须**清空任何残留会话字段**。旧实现这里只 new 了对象，
            //   但 appChannel / signToken / encryToken 可能还带着上一轮的值 —— 后果有两个，
            //   真机日志全都对上了：
            //     ① 轮询判定「已确认」用的是 `c.appChannel.length > 0`，残留值让它在**第 1 次
            //        轮询（codeStatus=10000 未扫码）就误判确认** → 直接跳去取钥匙材料；
            //     ② getToken 用的还是旧 token，云端回 9001（旧手表已被顶），材料当然为空
            //        → 用户看到「云端没给钥匙材料」（其实压根没扫码成功）。
            //   现在：先清空，且"已确认"只认**本轮**轮询里新出现的 appChannel。
            c.appChannel = '';
            c.signToken = '';
            c.encryToken = '';
            c.identifier = '';
            c.identifierType = '';
            c.objective = '';
            c.passWord = '';
            c.support = '';
            try {
                await c.serverTime();
            }
            catch (e) {
                Logger.add('[扫码] 校时失败（继续）：' + (e as Error).message);
            }
            // ── ② 服务器出码（uuid 由比亚迪服务器签发）──
            let uuid: string = '';
            try {
                uuid = await WatchApiClient.optString(await c.createQrCode(), 'uuid');
            }
            catch (e) {
                Logger.add('[扫码] 第 ' + ver + ' 轮出码失败：' + (e as Error).message);
                await BydKeyAuth.sleep(3000);
                continue;
            }
            // ★ 2026-10-19（用户「钥匙授权常掉线」）：await 期间用户可能已点取消/重开弹层
            //   （H5 的 openWatchQr 每次都会先 watchQrCancel 再 watchQrStart）。
            //   旧实现只在**每个 await 之前**检查存活，取消后仍会把这一轮跑完 ——
            //   严重的是跑完 getToken 就等于在云端登记了这台"新手表"，把上一张码/上一会话顶掉，
            //   而本地因为流程被打断没有落盘 ⇒ 云端有新会话、本地是旧 token ⇒ 必然 9001。
            //   现在每个网络 await 之后都复核一次，取消即停，绝不越权换 token。
            if (!BydKeyAuth.alive(myGen)) {
                Logger.add('[扫码] 出码返回时流程已被取消 → 丢弃本轮（不换 token，不落盘）');
                return;
            }
            if (uuid.length === 0) {
                Logger.add('[扫码] 第 ' + ver + ' 轮服务器未返回 uuid');
                await BydKeyAuth.sleep(3000);
                continue;
            }
            // ── ③ 出二维码（内容 = QR_PREFIX + uuid，无分隔符）──
            let s: KeyAuthSession = new KeyAuthSession();
            s.uuid = uuid;
            s.content = BydKeyAuth.QR_PREFIX + uuid;
            s.matrix = QrGenerator.generate(s.content, 'M');
            Logger.add('[扫码] 第 ' + ver + ' 轮出码成功 uuid=' + uuid.substring(0, 16) + '… 版本' + s.matrix.version);
            onProgress('qr', '请用「比亚迪官方 App」扫这张码完成授权', s);
            // ── ④ 轮询等确认：判据 = appChannel 非空（对齐安卓）──
            let t0: number = Date.now();
            let lastCs: string = '';
            let confirmed: boolean = false;
            while (Date.now() - t0 < ROUND_SECS * 1000) {
                if (!BydKeyAuth.alive(myGen)) {
                    return;
                }
                try {
                    let cs: string = WatchApiClient.optString(await c.qrCodeStatus(uuid), 'codeStatus');
                    if (cs.length > 0 && cs !== lastCs) {
                        lastCs = cs;
                        Logger.add('[扫码] 状态 codeStatus=' + cs);
                    }
                    // ★ 2026-10-18：appChannel 由 qrCodeStatus 内部吸收（只有本轮响应带了才会填），
                    //   上面已在进入循环前清空 ⇒ 这里的非空值必然是**本次扫码**产生的，判定可靠。
                    if (c.appChannel.length > 0) {
                        confirmed = true;
                        break;
                    }
                }
                catch (e) {
                    Logger.add('[扫码] 轮询异常：' + (e as Error).message);
                }
                await BydKeyAuth.sleep(POLL_MS);
            }
            if (!confirmed) {
                Logger.add('[扫码] 第 ' + ver + ' 轮二维码超时/过期，自动换新码…');
                continue;
            }
            s.appChannel = c.appChannel;
            Logger.add('[扫码] ★ 官方 App 已确认 appChannel=' + c.appChannel);
            onProgress('confirm', '已确认，正在换取蓝牙钥匙…', s);
            // ── ⑤ 换 token（重试 3 次）──
            // ★ 2026-10-19（用户「钥匙授权常掉线」）：**换 token 是不可逆的顶号动作**。
            //   一旦发出，云端就把这台"新手表"登记为当前设备，旧的 encryToken 立刻 9001。
            //   所以这里加一道闸：如果用户在轮询到确认之后、换 token 之前点了取消/重开弹层，
            //   宁可本轮作废（下轮重新出码），也绝不发出一次"本地不会落盘"的 getToken ——
            //   旧实现正是在这种打断下把云端换成了新会话、本地仍是旧 token，
            //   之后每次请求都 9001，用户看到的就是"刚授权完又掉线"。
            if (!BydKeyAuth.alive(myGen)) {
                Logger.add('[扫码] 已确认但流程被取消 → 不换 token（避免云端顶号而本地未落盘）');
                return;
            }
            let tokenOk: boolean = false;
            for (let attempt: number = 1; attempt <= 3; attempt++) {
                if (attempt > 1 && !BydKeyAuth.alive(myGen)) {
                    Logger.add('[扫码] 换 token 重试前流程已取消 → 停止重试');
                    return;
                }
                try {
                    await c.getToken(uuid);
                    tokenOk = true;
                    break;
                }
                catch (e) {
                    Logger.add('[扫码] 换 token 第 ' + attempt + ' 次失败：' + (e as Error).message);
                    await BydKeyAuth.sleep(2000);
                }
            }
            if (!tokenOk) {
                Logger.add('[扫码] 换 token 连续失败，重新出码');
                continue;
            }
            s.token = c.encryToken;
            s.signToken = c.signToken;
            Logger.add('[扫码] token 就绪 encryToken=' + BydKeyAuth.fp(c.encryToken) +
                ' signToken=' + BydKeyAuth.fp(c.signToken));
            // ── ⑥ 取钥匙材料（重试 3 次；两端点都取 + 字段深搜）──
            let km: KeyMaterial | null = null;
            for (let attempt: number = 1; attempt <= 3; attempt++) {
                try {
                    km = await BydKeyAuth.fetchKeyMaterial(c);
                    if (km !== null && km.family.length > 0) {
                        break;
                    }
                }
                catch (e) {
                    Logger.add('[扫码] 取钥匙第 ' + attempt + ' 次失败：' + (e as Error).message);
                }
                await BydKeyAuth.sleep(2000);
            }
            if (km === null) {
                Logger.add('[扫码] ✗ 云端没给任何钥匙材料（既无 dk 也无蓝牙密码）');
                // ★ 2026-10-19（用户「钥匙授权常掉线」）：走到这里时 getToken **已经发过**
                //   —— 云端已经把这台设备登记成当前手表，旧 encryToken 此刻必然 9001。
                //   旧实现直接 return，把**旧 session** 留在本地：之后每次取车况都拿它去打云端
                //   → 稳定 9001 → H5 判定"授权已失效"→ 又弹扫码窗。用户感受就是"授权总在掉"。
                //   现在：确认是会话已死（9001/9002）时就把死会话清掉，状态如实回到"需重新扫码"。
                //   dk / 蓝牙密码**不清**（那是长期钥匙，蓝牙解锁不依赖云会话）。
                if (BydKeyAuth.lastMaterialDead) {
                    // ★ 2026-11-16：改走 WatchCloudHm.clearDeadSession —— 旧实现在这里把整条
                    //   `session` 写成空串，连带把**云控口令 `watch_password`** 一起抹了
                    //   （口令就存在 session JSON 里），于是"重新扫码后能控车、清一次会话又缺口令"。
                    //   新实现把 session 缩写成只含 watch_password：会话判死（hasSession()=false），
                    //   口令保住。安卓同语义：它清 ble_watch_session，口令另有 ble_watch_pwd。
                    await WatchCloudHm.shared().clearDeadSession('换 token 后确证会话已死');
                    Logger.add('[扫码] dk / 蓝牙密码保留，蓝牙解锁不受影响');
                }
                // ★ 2026-10-18：按真实原因给话术 —— 9001（本机 token 被别的手表顶掉）
                //   和 9002（token 过期）都不是"钥匙链路坏了"，不该让用户去官方 App 折腾钥匙。
                if (BydKeyAuth.lastMaterialDead) {
                    onProgress('fail', '本次授权没能建立有效会话（云端提示「已在其他手表设备登录」或登录已过期）。\n' +
                        '请点「重新出码」，用比亚迪官方 App 重新扫这张新码并在手机上点确认。', s);
                }
                else {
                    onProgress('fail', '已确认授权，但云端没给任何钥匙材料：既没有 dk（DK 新钥匙），也没有蓝牙密码（老钥匙）。\n' +
                        '① 若这台车已绑过蓝牙钥匙 → 请把日志反馈；\n' +
                        '② 若还没绑过 → 先到「比亚迪官方 App」里把蓝牙钥匙开通/绑定一次，再回来扫码。', s);
                }
                return;
            }
            s.dk = km.dk;
            s.blueToothPassword = km.pwd;
            s.phone = km.phone;
            s.vin = km.vin;
            s.mac = km.mac;
            s.keyNo = km.keyNo;
            s.authProto = km.proto;
            s.protoState = km.protoState;
            s.family = (km.family === 'dk') ? 'dk' : 'legacy';
            s.autoType = km.autoType;
            s.energyType = km.energyType;
            s.tboxVersion = km.tboxVersion;
            s.airType = km.airType;
            let famCn: string = (s.family === 'dk') ? 'DK 新钥匙' : '老钥匙（legacy）';
            Logger.add('[扫码] ★★ 授权完成：协议族=' + famCn + ' dk=' +
                (s.dk.length > 0 ? BydKeyAuth.fp(s.dk) : '无') +
                ' 蓝牙密码=' + (s.blueToothPassword.length > 0 ? s.blueToothPassword.length + '字符' : '无') +
                ' authProto=' + (s.authProto.length > 0 ? s.authProto : '(未给)'));
            Logger.add('[扫码] uid11 手机号 = ' +
                (s.phone.length > 0 ? BydKeyAuth.fp(s.phone) : '(云端未给 → 老钥匙 uid11 会退化)'));
            // ── ⑦ 落盘 ──
            await BydKeyAuth.save(c, s);
            BydKeyAuth.resetLegacyAfterRefresh('扫码授权', s.family);
            onSession(s);
            onProgress('ok', '授权成功：你的车是「' + famCn + '」，蓝牙解锁会走对应方案', s);
            return;
        }
        onProgress('fail', '连续 ' + MAX_ROUNDS + ' 轮二维码都没有被确认。请确认：用比亚迪官方 App 扫码，并在手机上点了「确认」。', new KeyAuthSession());
    }
    /**
     * ★ 双协议族识别（对齐安卓 fetchKeyMaterial）：
     *   有 dk                              ⇒ family=dk
     *   无 dk 但有 blueToothPassword        ⇒ family=legacy
     *   无 dk 但 authBluetoothProtocol == 0 ⇒ family=legacy
     *   都没有                              ⇒ null（真失败）
     * 老钥匙车云端根本不下发 dk，这是正常现象，**不能**判失败（安卓 3.14.107 修复的核心）。
     */
    private static async fetchKeyMaterial(c: WatchApiClient): Promise<KeyMaterial | null> {
        BydKeyAuth.lastMaterialDead = false;
        let vText: string = '';
        let wText: string = '';
        try {
            vText = await c.vehicleInfoText();
        }
        catch (e) {
            Logger.add('[扫码] vehicleInfo 通道失败：' + (e as Error).message);
        }
        try {
            wText = await c.watchBlueInfoText();
        }
        catch (e) {
            Logger.add('[扫码] watchBlueInfo 通道失败：' + (e as Error).message);
        }
        let km: KeyMaterial = new KeyMaterial();
        // ★ 3.06.08（对齐安卓 3.16.19 / BLE_WATCH_PHONE_CANDS）：键直取 + 全文正则双保险。
        //   ★ 探针日志（一次性确认用）：把两个端点全文里的 11 位号连**键路径**一起打出来，
        //   一眼就能看出云端给不给号、号藏在哪个字段（安卓的实证方式原样照搬）。
        const vPaths: string[] = WatchApiDeep.phonePaths(vText);
        const wPaths: string[] = WatchApiDeep.phonePaths(wText);
        const cands: string[] = [];
        const addCand = (p: string): void => {
            const at: number = p.lastIndexOf('=');
            if (at < 0) {
                return;
            }
            const num: string = p.substring(at + 1);
            if (/^1\d{10}$/.test(num) && cands.indexOf(num) < 0) {
                cands.push(num);
            }
        };
        for (let i = 0; i < vPaths.length; i++) {
            addCand(vPaths[i]);
        }
        for (let i = 0; i < wPaths.length; i++) {
            addCand(wPaths[i]);
        }
        if (cands.length > 0) {
            Preferences.scanPutSync('phone_cands', cands.join(','));
        }
        const mask = (p: string): string => {
            const at: number = p.lastIndexOf('=');
            if (at < 0) {
                return p;
            }
            const num: string = p.substring(at + 1);
            return num.length === 11 ? p.substring(0, at) + '=' + num.substring(0, 3) + '****' + num.substring(9) : p;
        };
        Logger.add('[扫码探针] ★ uid 号码候选（键直取 + 全文正则 1\\d{10}）共 ' + cands.length
            + ' 个' + (cands.length === 0 ? '（云端未给任何 11 位号码）' : ''));
        if (vPaths.length > 0) {
            Logger.add('[扫码探针] vehicleInfo 命中：' + vPaths.slice(0, 12).map(mask).join(' | '));
        }
        if (wPaths.length > 0) {
            Logger.add('[扫码探针] watchBlueInfo 命中：' + wPaths.slice(0, 12).map(mask).join(' | '));
        }
        Logger.add('[扫码探针] 全文长度 vehicleInfo=' + vText.length + ' watchBlueInfo=' + wText.length);
        km.dk = WatchApiClient.pick(vText, WdkKeys, wText, WdkKeys);
        km.pwd = WatchApiClient.pick(vText, WpwdKeys, wText, WpwdKeys);
        km.phone = WatchApiClient.pick(vText, WphoneKeys, wText, WphoneKeys);
        km.proto = WatchApiClient.pick(vText, WprotoKeys, wText, WprotoKeys);
        km.protoState = WatchApiClient.pick(vText, WprotoStateKeys, wText, WprotoStateKeys);
        km.mac = WatchApiClient.pick(vText, WmacKeys, wText, WmacKeys);
        km.keyNo = WatchApiClient.pick(vText, WnoKeys, wText, WnoKeys);
        km.vin = WatchApiClient.pick(vText, WvinKeys, wText, WvinKeys);
        // 车辆基础参数（watch 通道 RealTime/控车报文要用；vehicleInfo 明文里就有）
        km.autoType = WatchApiDeep.str(vText, 'autoType');
        if (km.autoType.length === 0) {
            km.autoType = WatchApiDeep.str(vText, 'auto_type');
        }
        km.energyType = WatchApiDeep.str(vText, 'energyType');
        if (km.energyType.length === 0) {
            km.energyType = WatchApiDeep.str(vText, 'energy_type');
        }
        km.tboxVersion = WatchApiDeep.str(vText, 'tboxVersion');
        if (km.tboxVersion.length === 0) {
            km.tboxVersion = WatchApiDeep.str(vText, 'tbox_version');
        }
        km.airType = WatchApiDeep.str(vText, 'airType');
        if (km.airType.length === 0) {
            km.airType = WatchApiDeep.str(vText, 'air_type');
        }
        if (km.dk.length > 0) {
            km.family = 'dk';
        }
        else if (km.pwd.length > 0) {
            km.family = 'legacy';
        }
        else if (km.proto === '0') {
            km.family = 'legacy';
        }
        if (km.family.length === 0) {
            // ★ 区分"会话过期"与"真没材料"—— 9002 时云端必然拿不到材料，
            //   旧提示"云端没给钥匙材料"会误导用户以为钥匙链路坏了（其实只是 token 过期）。
            if (vText.indexOf('9002') >= 0 || wText.indexOf('9002') >= 0) {
                Logger.add('[扫码] ✗ 会话已过期（9002 登录失效）—— 云端 token 约 20 分钟时效，请重新扫码授权');
                BydKeyAuth.lastMaterialDead = true;
                CloudLoginLost.mark(vText + ' ' + wText);
            }
            else if (vText.indexOf('9001') >= 0 || wText.indexOf('9001') >= 0) {
                Logger.add('[扫码] ✗ 会话被顶（9001 已在其他手表设备登录）—— 本机 token 已失效，需重新扫码');
                BydKeyAuth.lastMaterialDead = true;
                CloudLoginLost.mark(vText + ' ' + wText);
            }
            else {
                Logger.add('[扫码] 两个端点都无钥匙材料：dk=空 蓝牙密码=空 authProto=' +
                    (km.proto.length > 0 ? km.proto : '(云端未给)'));
                Logger.add('[扫码]   vehicleInfo 原始：' + vText.substring(0, 260));
                Logger.add('[扫码]   watchBlueInfo 原始：' + wText.substring(0, 260));
            }
            return null;
        }
        // ★ 成功也打印原始返回（截断 400 字符）—— keyNumber / 钥匙激活状态 / 多把钥匙
        //   这些字段只在原始 JSON 里可见，成功时不打就永远看不到（DK 认证排障刚需）。
        Logger.add('[扫码] ✓ 材料命中 family=' + km.family + ' keyNo='
            + (km.keyNo.length > 0 ? km.keyNo : '(未给)'));
        Logger.add('[扫码]   vehicleInfo 原始：' + vText.substring(0, 400));
        Logger.add('[扫码]   watchBlueInfo 原始：' + wText.substring(0, 400));
        // ★ 3.06.13（对齐安卓「任何成功响应自动清登录失效」）：材料拿到 = 会话有效
        CloudLoginLost.clear('扫码材料');
        return km;
    }
    /** 落盘：钥匙材料 + 会话托管（之后可静默刷新，免再扫）。 */
    private static async save(c: WatchApiClient, s: KeyAuthSession): Promise<void> {
        // 协议族钉死（两条链路各走各的、不再靠猜）
        let proto: string = s.authProto;
        if (proto.length === 0) {
            proto = s.dk.length > 0 ? '1' : '0';
        }
        // ★ 2026-10-19（用户「钥匙授权常掉线」）：**空值不得覆盖已有钥匙材料**。
        //   触发场景：会话刷新（refreshSilently）时云端只回其中一项（常见是只回
        //   blueToothPassword、dk 字段缺失），旧实现无条件写盘 ⇒ 把上次拿到的 dk
        //   写成空串 ⇒ 下次 BLE 认证无钥匙可用，用户看到"授权还在、车却解不开"。
        //   现在逐字段回退旧值：新值为空就沿用上一次的，只有明确给了新值才覆盖。
        const keepDk: string = s.dk.length > 0 ? s.dk : Preferences.scanGet('dk');
        const keepPwd: string = s.blueToothPassword.length > 0
            ? s.blueToothPassword : Preferences.scanGet('pwd');
        const keepToken: string = s.token.length > 0 ? s.token : Preferences.scanGet('token');
        const keepSign: string = s.signToken.length > 0 ? s.signToken : Preferences.scanGet('sign_token');
        const keepChan: string = s.appChannel.length > 0 ? s.appChannel : Preferences.scanGet('app_channel');
        if (keepDk !== s.dk || keepPwd !== s.blueToothPassword) {
            Logger.add('[扫码] 本次材料不全（dk=' + (s.dk.length > 0 ? '有' : '空') +
                ' 密码=' + (s.blueToothPassword.length > 0 ? '有' : '空') + '）→ 空项沿用旧值，不清钥匙');
        }
        // ★★ 2026-11-17（对齐安卓 WatchQrService.saveKey / BydLoginKeyFetch「只做加法」）：
        //   空值保护原先只覆盖 dk/pwd/token/sign_token/app_channel，**vin/mac/key_no/phone 仍是直写**。
        //   而静默刷新时云端只回一部分字段是常态（本类 L483-486 已写明），于是：
        //     · phone 被写成空 ⇒ 老钥匙 uid11 断源（LegacyFrames 直接读 scanGet('phone')）；
        //     · key_no 被写成空 ⇒ DkAuth 退化成 0→1→2 轮换猜槽；
        //     · mac 被写成空 ⇒ 后续重绑/诊断无云端权威值可用。
        //   现在这四项同样「新值为空就沿用旧值」，与安卓是同一条铁律。
        const keepVin: string = s.vin.trim().length > 0 ? s.vin.trim() : Preferences.scanGet('vin');
        const keepMac: string = s.mac.trim().length > 0 ? s.mac.trim() : Preferences.scanGet('mac');
        const keepPhone: string = s.phone.trim().length > 0 ? s.phone.trim() : Preferences.scanGet('phone');
        const keepFamily: string = s.family.length > 0 ? s.family : Preferences.scanGet('family');
        const keepProto: string = proto.length > 0 ? proto : Preferences.scanGet('proto');
        // ★★ 2026-11-17（对齐安卓 CredentialManager.saveWatchAuth L699-707 / keyNoByte）：
        //   keyNo 必须绑在「这一把 dk」上 —— 换钥匙/换车时旧 keyNo 自动作废。
        //     ① dk 变了（重新扫码授权）⇒ key_no 用本次云端值（云端不给就写空 = 归零语义），
        //        指纹同步换成新 dk 的前 8 位大写；
        //     ② dk 没变（静默刷新）⇒ 云端没给 key_no 就沿用旧值，不清。
        //   安卓原注释（3.16.31 PLATE_0013 keyState=0x00）：云端不给 keyNo 时若沿用历史残留，
        //   AppRnd 发的号与 spDks 记的号打架，车机直接 keyState=0。指纹就是这道防线的鸿蒙版。
        const oldDk: string = Preferences.scanGet('dk').trim();
        const dkChanged: boolean = s.dk.trim().length > 0 && s.dk.trim() !== oldDk;
        const keepKeyNo: string = dkChanged
            ? s.keyNo.trim()
            : (s.keyNo.trim().length > 0 ? s.keyNo.trim() : Preferences.scanGet('key_no'));
        const keepKeyNoFp: string = keepDk.trim().length >= 8 ? keepDk.trim().substring(0, 8).toUpperCase() : '';
        // protoState：安卓是「有则写、**无则清空**」（WatchQrService L638-644）——绝不留旧 state，
        //   否则老钥匙车会被误判成 DK 车。这一项**故意不做旧值回退**，与上面四项不同。
        const keepProtoState: string = s.protoState.trim();
        let jobs: Array<[
            string,
            string
        ]> = [
            ['dk', keepDk],
            ['pwd', keepPwd],
            ['token', keepToken],
            ['sign_token', keepSign],
            ['app_channel', keepChan],
            ['vin', keepVin],
            ['mac', keepMac],
            ['key_no', keepKeyNo],
            ['key_no_fp', keepKeyNoFp],
            ['phone', keepPhone],
            // ★ 3.06.04（对齐 3.03.57L 的 capturePhoneOnce 第③路）：扫码会话里云端给过的号
            //   另存一份 `scan_cloud_phone`。老钥匙 uid11 只能用**蓝牙授权账号**的号，而
            //   静默刷新经常不再回 phone —— 留这一份"云端曾经说过什么"的旁证，
            //   手填号（scan_phone）始终优先且不会被覆盖。
            ['cloud_phone', s.phone.trim().length > 0
                    ? s.phone.trim() : Preferences.scanGet('cloud_phone')],
            ['family', keepFamily],
            ['proto', keepProto],
            ['proto_state', keepProtoState],
            ['key_src', '扫码授权'],
            ['auth_at', '' + Date.now()]
        ];
        if (keepPhone !== s.phone || keepMac !== s.mac || keepKeyNo !== s.keyNo) {
            Logger.add('[扫码] 空值沿用旧值：phone=' + (keepPhone.length > 0 ? '有' : '空') +
                ' mac=' + (keepMac.length > 0 ? '有' : '空') +
                ' key_no=' + (keepKeyNo.length > 0 ? keepKeyNo : '(空→认证时归零轮换)'));
        }
        Logger.add('[扫码] keyNo 指纹 key_no_fp=' + (keepKeyNoFp.length > 0 ? keepKeyNoFp : '(无)') +
            (dkChanged ? '（dk 已变 → key_no 重置为云端值' + (s.keyNo.length > 0 ? s.keyNo : '空') + '）'
                : '（dk 未变 → key_no 保持') + ' · proto_state=' + (keepProtoState.length > 0 ? keepProtoState : '(云端未给，已清空)'));
        // 会话托管：把可复用字段一起存，之后静默刷新免扫码
        // ★★ 2026-11-16：口令兜底 —— 任何调用方还原 client 时漏带 passWord，都不能把
        //   落盘里的云控口令删掉（安卓 passWord 是 getToken 随会话下发、只增不减）。
        //   空值沿用旧值，与上面 dk/pwd 同一原则。
        if (c.passWord.length === 0) {
            const oldPwd: string = WatchApiDeep.str(Preferences.scanGet(SESSION_KEY), 'watch_password');
            if (oldPwd.length > 0) {
                c.passWord = oldPwd;
                Logger.add('[扫码] 本次会话未带云控口令 → 沿用落盘旧口令（不删，控车不受影响）');
            }
        }
        jobs.push([SESSION_KEY, WatchApiClient.sessionJson(c, s)]);
        await Preferences.scanPutAll(jobs);
        // ★ 车辆基础参数单独落盘（watch 通道 RealTime/控车报文直接用，免运行时补挖；
        //   键名与 WatchCloudHm.VEHBASIC_KEY 约定一致 = 'veh_basic'）
        if (s.autoType.length > 0 || s.energyType.length > 0 || s.tboxVersion.length > 0) {
            let vbJs: string = '{"auto_type": ' + JSON.stringify(s.autoType) +
                ', "energy_type": ' + JSON.stringify(s.energyType) +
                ', "tbox_version": ' + JSON.stringify(s.tboxVersion) +
                ', "air_type": ' + JSON.stringify(s.airType) + '}';
            await Preferences.scanPut('veh_basic', vbJs);
            Logger.add('[扫码] ✓ 车辆基础参数已落盘 autoType=' + s.autoType +
                ' energyType=' + s.energyType + ' tbox=' + s.tboxVersion);
        }
        // ★ 2026-10-17 真机修复（"当前车机 未绑定"）：车机 MAC 必须落到 **ble_target_mac**
        //   （对齐安卓 WatchQrService.saveKey：`ble_target_mac 为空时用云端权威值直绑，
        //   同时写 ble_car_identity`）—— 旧实现只写进 scan_mac，蓝牙守护/GattProbe 读
        //   bleTargetMac() 永远拿空 ⇒ 授权成功也显示未绑定、BLE 无法连接。
        if (s.mac.trim().length > 0 && Preferences.bleTargetMac().length === 0) {
            await Preferences.setBleTargetMac(s.mac.trim());
            Logger.add('[扫码] ✓ 已按云端权威值绑定车机 ' + s.mac.trim() + '（未绑定时直绑，与登录直取同源）');
        }
        // 同步给既有钥匙授权卡片（设置页展示用）
        // ★ 2026-10-19：key_token 是「是否已授权」的唯一判据（Preferences.keyAuthorized）。
        //   旧实现在 s.token 为空时会把 key_token 写成空 ⇒ 界面瞬间变"未授权"（掉线感）。
        //   这里用回退后的 keepToken，且 vin 用上面回退链算出的 keepVin（为空则再退 keyVin）。
        await Preferences.setKeyAuth(keepToken, keepVin.length > 0 ? keepVin : Preferences.keyVin());
        Logger.add('[扫码] 协议族已落盘 authBluetoothProtocol=' + proto +
            (proto === '0' ? '（老钥匙 → uid11 + 蓝牙密码）' : '（DK 新钥匙 → dk 认证）'));
        Logger.add('[扫码] ✓ 钥匙与会话已落盘（下次连接可静默刷新，无需再扫码）');
    }
    /**
     * 用已托管会话静默刷新钥匙（免扫码）。会话失效时返回失败说明，调用方再弹授权。
     */
    static async refreshSilently(context: common.UIAbilityContext): Promise<string> {
        if (!await BydKeyAuth.init(context)) {
            return '加密通道不可用';
        }
        let js: string = Preferences.scanGet(SESSION_KEY);
        if (js.length === 0) {
            return '本机还没有扫码授权记录';
        }
        let imei: string = WatchApiDeep.str(js, 'watch_imei');
        let encry: string = WatchApiDeep.str(js, 'encry_token');
        if (imei.length === 0 || encry.length === 0) {
            return '授权记录缺少关键字段';
        }
        let c: WatchApiClient = new WatchApiClient(imei);
        c.signToken = WatchApiDeep.str(js, 'sign_token');
        c.encryToken = encry;
        c.appChannel = WatchApiDeep.str(js, 'app_channel');
        c.identifier = WatchApiDeep.str(js, 'identifier');
        c.identifierType = WatchApiDeep.str(js, 'identifier_type');
        c.objective = WatchApiDeep.str(js, 'objective');
        c.vehicleBrand = WatchApiDeep.str(js, 'vehicle_brand');
        c.appVersion = WatchApiDeep.str(js, 'app_version');
        c.softType = WatchApiDeep.str(js, 'soft_type');
        c.terminalType = WatchApiDeep.str(js, 'terminal_type');
        // ★★ 2026-11-16 真机实锤（00:00:30 / 00:01:39「授权记录里没有云控口令」）：
        //   这里漏还原 passWord（云端 getToken 下发的云控口令），而下面 save() 会用
        //   sessionJson(c,s) **整段覆盖** session 键；sessionJson 只写非空字段 ⇒
        //   每跑一次静默刷新就把 watch_password 从授权记录里删掉，
        //   下一次云端控车立刻报「授权记录里没有云控口令（passWord）」。
        c.passWord = WatchApiDeep.str(js, 'watch_password');
        c.support = WatchApiDeep.str(js, 'support');
        try {
            let km: KeyMaterial | null = await BydKeyAuth.fetchKeyMaterial(c);
            if (km === null) {
                return '云端没给钥匙材料（dk 与蓝牙密码都没有）—— 通常是会话已被顶掉或过期，请重新扫码授权';
            }
            let s: KeyAuthSession = new KeyAuthSession();
            s.dk = km.dk;
            s.blueToothPassword = km.pwd;
            s.phone = km.phone;
            s.vin = km.vin;
            s.mac = km.mac;
            s.keyNo = km.keyNo;
            s.authProto = km.proto;
            s.protoState = km.protoState;
            s.family = (km.family === 'dk') ? 'dk' : 'legacy';
            s.autoType = km.autoType;
            s.energyType = km.energyType;
            s.tboxVersion = km.tboxVersion;
            s.airType = km.airType;
            s.token = c.encryToken;
            s.signToken = c.signToken;
            s.appChannel = c.appChannel;
            await BydKeyAuth.save(c, s);
            BydKeyAuth.resetLegacyAfterRefresh('静默刷新', s.family);
            let famCn: string = (s.family === 'dk') ? 'DK 新钥匙' : '老钥匙';
            return '已用托管授权刷新钥匙（' + famCn +
                (s.dk.length > 0 ? ' · dk ' + BydKeyAuth.fp(s.dk) : ' · 无 dk') + '），无需再扫码';
        }
        catch (e) {
            return '刷新失败：' + (e as Error).message;
        }
    }
    /**
     * ★ 3.06.45（诊断包 diag-20261122-115427 实证）：扫码/静默刷新拿到新凭据后必须解除老钥匙冷却。
     *
     *   旧实现里三个**手动**入口（手填手机号 / 重试认证 / 改登录凭据）都清冷却，
     *   唯独「授权成功」这条不清。于是 11:47:06 埋下的冷却（当时 15 分钟），
     *   把 11:49:54 刚换来的新蓝牙密码一直挡到 12:02:06 —— 新密码一次都没被试过，
     *   用户看到的就是「授权成功了还是永远走云端」。
     *
     *   同时清会话：旧会话是用旧密码建起来的，留着会让 `run()` 直接复用（10min TTL）。
     */
    private static resetLegacyAfterRefresh(where: string, fam: string): void {
        if (fam !== 'legacy') {
            return;
        }
        const cooling: number = LegacyAuth.cooldownLeftSec();
        const hadSession: boolean = LegacyAuth.hasSession();
        if (cooling <= 0 && !hadSession) {
            return;
        }
        LegacyAuth.clearCooldown('被「' + where + '」刷新凭据解除');
        if (hadSession) {
            LegacyAuth.clearSession();
        }
        Logger.add('[老钥匙] 凭据已刷新（' + where + '）→ 冷却已解除，下一轮连接用新密码重试');
    }
    static cancel(): void {
        // ★ 代际自增：正在跑的老会话会在下一个检查点自行退出（不能只置 running=false，
        //   否则会被紧接着的新 start() 把 running 置回 true 而"复活"——真机已实锤）。
        BydKeyAuth.gen++;
        BydKeyAuth.running = false;
        Logger.add('[扫码] 用户取消了授权');
    }
    /** 脱敏指纹（对齐安卓 fp）。 */
    static fp(s: string): string {
        if (s.length <= 10) {
            return 'len=' + s.length;
        }
        return s.substring(0, 6) + '…' + s.substring(s.length - 4) + '(' + s.length + '字符)';
    }
    private static sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => {
            setTimeout(() => resolve(), ms);
        });
    }
}
const WdkKeys: string[] = ['dk', 'bluetoothDk', 'watchBlueToothKey', 'empowerBluetoothKey'];
const WpwdKeys: string[] = ['blueToothPassword', 'bluetoothPassword', 'btPassword', 'shared_bt_password'];
const WphoneKeys: string[] = ['shared_bt_phone', 'phone', 'mobile', 'phoneNo', 'userPhone',
    'mobilePhone', 'bluetoothPhone', 'btPhone', 'account', 'username'];
const WprotoKeys: string[] = ['authBluetoothProtocol', 'bluetoothAuthProtocol', 'bluetooth_protocol'];
const WprotoStateKeys: string[] = ['authBluetoothProtocolState', 'bluetoothAuthProtocolState',
    'bluetooth_protocol_state', 'authBluetoothProtocolStatus'];
const WmacKeys: string[] = ['bluetoothMacAddress', 'btMacAddress'];
const WnoKeys: string[] = ['empowerBluetoothKeyNo', 'keyNumber'];
const WvinKeys: string[] = ['vin'];
/** 在响应全文里按键取值（对齐安卓 deepStr：任意层级深搜）。 */
class WatchApiDeep {
    static str(text: string, key: string): string {
        let out: string = '';
        let hit: boolean = false;
        if (text.length === 0) {
            return out;
        }
        try {
            JSON.parse(text, (k: string, v: Object) => {
                if (!hit && k === key && v !== null) {
                    let s: string = String(v);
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
    /**
     * ★ 3.06.08（对齐安卓 WatchQrService.phoneCandsOf）：把响应**全文**里所有 11 位
     * 手机号抓出来（不猜键名），同时记下它们所在的键路径 —— 这是确认"云端到底给不给号、
     * 号在哪个字段"的唯一可靠办法（安卓自己也是靠这条正则实证的）。
     *
     * 返回 ['keypath=number', ...]（键路径用于日志，号码由调用方脱敏）。
     */
    static phonePaths(text: string): string[] {
        const out: string[] = [];
        if (text.length === 0) {
            return out;
        }
        const re = /(^|[^0-9])(1\d{10})(?!\d)/g;
        // 先扫全文（键名/层级都不猜）
        let m: RegExpExecArray | null = re.exec(text);
        while (m !== null) {
            const num: string = m[2];
            if (out.indexOf('(全文)=' + num) < 0) {
                out.push('(全文)=' + num);
            }
            m = re.exec(text);
        }
        // 再按 JSON 键路径定位（能解析就给精确路径，解析失败只留全文命中）
        try {
            const walk = (obj: Object | null, path: string, depth: number): void => {
                if (obj === null || depth > 6) {
                    return;
                }
                if (typeof obj === 'string') {
                    const s: string = obj as string;
                    if (/^1\d{10}$/.test(s)) {
                        out.push(path + '=' + s);
                    }
                    return;
                }
                if (Array.isArray(obj)) {
                    const arr: Object[] = obj as Object[];
                    for (let i = 0; i < arr.length && i < 3; i++) {
                        walk(arr[i], path + '[' + i + ']', depth + 1);
                    }
                    return;
                }
                if (typeof obj === 'object') {
                    const rec = obj as Record<string, Object>;
                    const keys: string[] = Object.keys(rec);
                    for (let i = 0; i < keys.length; i++) {
                        walk(rec[keys[i]], path.length > 0 ? path + '.' + keys[i] : keys[i], depth + 1);
                    }
                }
            };
            JSON.parse(text, (k: string, v: Object) => v);
            walk(JSON.parse(text) as Object | null, '', 0);
        }
        catch (e) {
            // 明文解析失败（加密信封）→ 只有全文命中可用
        }
        return out;
    }
}
