if (!("finalizeConstruction" in ViewPU.prototype)) {
    Reflect.set(ViewPU.prototype, "finalizeConstruction", () => { });
}
import type common from "@ohos:app.ability.common";
import image from "@ohos:multimedia.image";
import promptAction from "@ohos:promptAction";
import { theme } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/ThemeStore&";
import { FS, RAD, SP } from "@normalized:N&&&entry/src/main/ets/app/DesignSystem/Tokens&";
import { AppCtx } from "@normalized:N&&&entry/src/main/ets/app/AppContext&";
import { store } from "@normalized:N&&&entry/src/main/ets/core/store/AppStore&";
import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
import { BydKeyAuth } from "@normalized:N&&&entry/src/main/ets/common/BydKeyAuth&";
import type { AuthPhase, KeyAuthSession } from "@normalized:N&&&entry/src/main/ets/common/BydKeyAuth&";
import { QrGenerator } from "@normalized:N&&&entry/src/main/ets/common/QrGenerator&";
import { GattProbe } from "@normalized:N&&&entry/src/main/ets/ble/GattProbe&";
import { LegacyAuth, LegacyAuthImpl } from "@normalized:N&&&entry/src/main/ets/ble/LegacyAuth&";
import { LegacyPrepare } from "@normalized:N&&&entry/src/main/ets/service/LegacyPrepare&";
import type { LegacyStatus } from "@normalized:N&&&entry/src/main/ets/service/LegacyPrepare&";
export class AccountPage extends ViewV2 {
    constructor(parent, params, __localStorage, elmtId = -1, paramsLambda, extraInfo) {
        super(parent, elmtId, extraInfo);
        this.authorized = false;
        this.tokenFp = '—';
        this.family = '—';
        this.dkFp = '—';
        this.vin = '—';
        this.authAt = '—';
        this.busy = false;
        this.refreshing = false;
        this.qrOpen = false;
        this.qr = null;
        this.qrSize = 0;
        this.phase = '';
        this.statusText = '';
        this.familyHint = '';
        this.keyReady = false;
        this.keyType = '未授权';
        this.kfWhy = '';
        this.kfTipOpen = false;
        this.carBound = '未绑定';
        this.legacyPhone = '';
        this.legacyMsg = '';
        this.legacyNeedPhone = false;
        this.legacyCool = 0;
        this.legacyCoolFail = 0;
        this.zeroAcc = '';
        this.zeroPwd = '';
        this.zeroOpen = false;
        this.session = null;
        this.finalizeConstruction();
    }
    public resetStateVarsOnReuse(params: Object): void {
        this.authorized = false;
        this.tokenFp = '—';
        this.family = '—';
        this.dkFp = '—';
        this.vin = '—';
        this.authAt = '—';
        this.busy = false;
        this.refreshing = false;
        this.qrOpen = false;
        this.qr = null;
        this.qrSize = 0;
        this.phase = '';
        this.statusText = '';
        this.familyHint = '';
        this.keyReady = false;
        this.keyType = '未授权';
        this.kfWhy = '';
        this.kfTipOpen = false;
        this.carBound = '未绑定';
        this.legacyPhone = '';
        this.legacyMsg = '';
        this.legacyNeedPhone = false;
        this.legacyCool = 0;
        this.legacyCoolFail = 0;
        this.zeroAcc = '';
        this.zeroPwd = '';
        this.zeroOpen = false;
    }
    @Local
    authorized: boolean;
    @Local
    tokenFp: string;
    @Local
    family: string;
    @Local
    dkFp: string;
    @Local
    vin: string;
    @Local
    authAt: string;
    @Local
    busy: boolean;
    // 静默刷新与扫码授权分开：否则扫码时按钮会误显示「刷新中…」
    @Local
    refreshing: boolean;
    // ★★★ 2026-11-15（用户：「账号与授权界面点击重新扫码授权后在本页展开二维码即可，
    //   不再弹出后续界面」）：二维码流程从原来的独立「扫码授权」页搬进本卡内联展开。
    //   `qrOpen` 控制展开、`qr` 是渲染好的 PixelMap；整个链路仍是 BydKeyAuth 那一套（校时/出码/轮询/换 token）。
    @Local
    qrOpen: boolean;
    @Local
    qr: image.PixelMap | null;
    @Local
    qrSize: number;
    @Local
    phase: string;
    @Local
    statusText: string;
    @Local
    familyHint: string;
    // ★ 3.06.05：安卓「钥匙授权」卡三行 + 老钥匙补救入口
    /** 本机钥匙是否就绪（DK 看 dk/授权态，老钥匙看 密码 + uid11 齐不齐）。 */
    @Local
    keyReady: boolean;
    /** 钥匙类型一句话（DK 新钥匙 / 老钥匙 / 未授权）。 */
    @Local
    keyType: string;
    /** 判族依据（长按「钥匙类型」弹出的说明，口径照抄安卓 qKeyFamily）。 */
    @Local
    kfWhy: string;
    @Local
    kfTipOpen: boolean;
    /** 当前车机（MAC 已绑定 / 未绑定）。 */
    @Local
    carBound: string;
    /** 老钥匙手机号输入与动作反馈。 */
    @Local
    legacyPhone: string;
    @Local
    legacyMsg: string;
    /**
     * ★ 3.06.13（对齐安卓 3.24.22）：扫码成功后「这台车取不到 11 位手机号」的那一次提示。
     *   安卓是扫完码延迟 1.5s 弹一个只有「保存 / 取消」的小层；鸿蒙入口本来就在本页，
     *   所以改成卡内高亮一块「补填车主手机号」+ 跳过，效果同款（不挡住已扫下来的钥匙）。
     */
    @Local
    legacyNeedPhone: boolean;
    /**
     * ★ 3.06.45：老钥匙冷却剩余秒数（0=未冷却）。
     *   冷却期所有控车都走云端，用户看不出原因 —— 这里亮一块条并给「立即重试」。
     */
    @Local
    legacyCool: number;
    @Local
    legacyCoolFail: number;
    /** ★ 3.06.06 零扫码：登录账号 / 密码（落 BYD_ACCOUNT / BYD_PASSWORD，老钥匙直接派生 pwd14）。 */
    @Local
    zeroAcc: string;
    @Local
    zeroPwd: string;
    @Local
    zeroOpen: boolean;
    private session: KeyAuthSession | null;
    aboutToAppear(): void {
        this.reload();
    }
    aboutToDisappear(): void {
        // 只在失败态收尾：用户可能只是切走一会儿，进行中的授权不打断（与原扫码授权页同口径）。
        if (this.phase === 'fail') {
            BydKeyAuth.cancel();
        }
    }
    private reload(): void {
        this.authorized = Preferences.keyAuthorized() || Preferences.scanGet('token').length > 0;
        const token: string = Preferences.scanGet('token');
        this.tokenFp = token.length > 8
            ? (token.substring(0, 4) + '****' + token.substring(token.length - 4))
            : (token.length > 0 ? token : '—');
        const f: string = Preferences.scanGet('family');
        this.family = f === 'dk' ? 'DK 新钥匙' : (f.length > 0 ? 'Legacy 老钥匙' : '—');
        // ★ 3.06.05：钥匙类型 / 本机钥匙 / 当前车机 —— 对齐安卓账户页「钥匙授权」卡三行。
        //   族判定不只看 scan_family（覆盖安装/静默刷新都可能丢），走 Preferences.resolveKeyFamily()：
        //   扫码结论 → 协议号 → 凭据形态 → 历史台账。
        const kf = Preferences.resolveKeyFamily();
        this.keyType = kf.family === 'dk' ? 'DK 新钥匙'
            : (kf.family === 'legacy' ? '老钥匙' : '未授权');
        this.kfWhy = kf.why + '（来源：' + kf.source + '）';
        this.keyReady = kf.family === 'dk'
            ? (Preferences.scanGet('dk').trim().length > 0)
            : LegacyAuthImpl.hasCreds();
        // ★★★ 2026-11-22（用户：「账号与授权里显示已绑定 C6:7C…，蓝牙界面显示真身 F9:45…」）：
        //   两处口径必须统一。`ble_target_mac` 在 BLE5 车上只是**当前可连地址**（RPA，10~20s
        //   轮换一次，还会被 CarEmitter 的"跟随主路"改写），拿它当"绑定身份"展示是错的：
        //   用户看到的那串地址下一秒就变了，还会和蓝牙页的真身对不上。
        //   恒定身份是 `ble_target_id`（真身），故这里真身优先；老车没有真身才回退显示地址
        //   （老车地址是固定的，显示地址是准确的）。
        const bMac: string = Preferences.bleTargetMac();
        const bId: string = Preferences.bleTargetId();
        this.carBound = (bMac.length === 0 && bId.length === 0) ? '未绑定'
            : (bId.length > 0 ? ('已绑定 真身 ' + bId) : ('已绑定 地址 ' + bMac));
        const dk: string = Preferences.scanGet('dk');
        this.dkFp = dk.length > 0 ? BydKeyAuth.fp(dk) : '无（走蓝牙密码）';
        const v: string = Preferences.scanGet('vin');
        this.vin = v.length > 0 ? v : '—';
        const atStr: string = Preferences.scanGet('auth_at');
        const n: number = atStr.length > 0 ? parseInt(atStr) : Preferences.keyAuthAt();
        // ★ fix77：授权态变化同步到全局（「我的」页授权卡响应式刷新）
        store.refreshKeyOn();
        this.authAt = n > 0 ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '—';
        // ★ 3.06.45：冷却态一并刷新（这块要能自己消失，不能只在点击后重算）
        this.legacyCool = LegacyAuth.cooldownLeftSec();
        this.legacyCoolFail = LegacyAuth.getFailCount();
    }
    private toast(msg: string): void {
        promptAction.showToast({ message: msg, duration: 2400 });
    }
    /**
     * ★★★ 2026-11-15：本页内联扫码授权（原「扫码授权」页的逻辑原样搬过来）。
     *   点「重新扫码授权」不再 Router.push 到下一页，而是在同一张卡里把二维码展开。
     */
    private async startAuth(): Promise<void> {
        const ctx: common.UIAbilityContext | null = AppCtx.get();
        if (this.busy || ctx === null) {
            if (ctx === null) {
                this.toast('上下文未就绪，请重进 App');
            }
            return;
        }
        this.qrOpen = true;
        this.busy = true;
        this.phase = 'init';
        this.qr = null;
        this.qrSize = 0;
        this.familyHint = '';
        this.statusText = '正在准备加密通道…';
        Logger.add('[钥匙授权] 启动扫码授权（账号与授权页内联）');
        try {
            await BydKeyAuth.start(ctx, (phase: AuthPhase, msg: string, s: KeyAuthSession): void => {
                this.phase = phase;
                this.statusText = msg;
                Logger.add('[钥匙授权] ' + phase + '：' + msg);
                if (phase === 'qr' && s.matrix.size > 0) {
                    Logger.add('[内联扫码] phase=qr matrix=' + s.matrix.size + ' 即将渲染');
                    this.renderQr(s);
                }
                if (phase === 'confirm' || phase === 'ok' || phase === 'fail') {
                    this.session = s;
                }
                if (phase === 'ok') {
                    this.familyHint = '协议族：' + s.familyLabel() +
                        (s.dk.length > 0 ? '（dk 已获取）' : '（无 dk，走蓝牙密码认证）');
                    this.busy = false;
                    this.qr = null;
                    this.qrSize = 0;
                    this.qrOpen = false;
                    this.reload();
                    this.toast('授权成功');
                    // ★ 3.06.13（对齐安卓 3.24.22）：老钥匙车扫完码但没有 11 位手机号 → 立刻点名补填。
                    //   判据与安卓一致：只有**钥匙家族 = legacy 且材料已齐但缺号**才提示；
                    //   DK 车 / 云端已经给了号的情况一律不打扰。
                    if (LegacyPrepare.status(true).needPhone) {
                        this.legacyNeedPhone = true;
                        this.legacyPhone = '';
                        this.toast('授权成功，但这台车没给手机号：请补填「车主手机号」才能连上蓝牙');
                        Logger.add('[老钥匙] 扫码成功但缺 uid11 → 已提示补填车主手机号');
                    }
                }
                if (phase === 'fail') {
                    this.busy = false;
                }
            }, (s: KeyAuthSession): void => {
                this.session = s;
                Logger.add('[钥匙授权] 成功 uuid=' + s.uuid + ' 家族=' + s.family);
                // 授权落盘后若布防中且已连接，立即用新钥匙跑 DK 认证（不等下个连接窗口）
                GattProbe.kickArmedProbe();
            });
        }
        catch (e) {
            Logger.add('[钥匙授权] 启动异常：' + (e as Error).message);
            this.statusText = '启动失败：' + (e as Error).message;
        }
        finally {
            this.busy = false;
        }
    }
    /** 把会话矩阵渲染成可扫码的 PixelMap（与原扫码授权页完全一致的参数）。 */
    private async renderQr(s: KeyAuthSession): Promise<void> {
        try {
            const scale: number = this.qrScaleFor(s.matrix.size);
            const rgba = QrGenerator.toRgba(s.matrix, scale, 4);
            const pm: image.PixelMap = await image.createPixelMap(rgba.buffer, {
                size: { width: rgba.width, height: rgba.height },
                pixelFormat: image.PixelMapFormat.RGBA_8888,
                srcPixelFormat: image.PixelMapFormat.RGBA_8888,
                editable: false,
            });
            this.qr = pm;
            this.qrSize = rgba.width;
            Logger.add('[内联扫码] 渲染完成 w=' + rgba.width + ' scale=' + scale + ' matrix=' + s.matrix.size);
        }
        catch (e) {
            Logger.add('[钥匙授权] 二维码渲染失败：' + (e as Error).message);
            this.toast('二维码渲染失败');
        }
    }
    private qrScaleFor(size: number): number {
        const maxPx: number = 280;
        const scale: number = Math.floor(maxPx / (size + 8));
        return Math.max(4, scale);
    }
    /** 收起并取消当前扫码（卡片恢复成「重新扫码授权」按钮）。 */
    private cancelAuth(): void {
        BydKeyAuth.cancel();
        this.busy = false;
        this.qr = null;
        this.qrSize = 0;
        this.qrOpen = false;
        this.phase = '';
        this.statusText = '';
        this.familyHint = '';
        this.toast('已取消授权');
    }
    /** 静默刷新钥匙（用托管会话，不扫码）。 */
    private async refreshKey(): Promise<void> {
        const ctx: common.UIAbilityContext | null = AppCtx.get();
        if (this.refreshing || ctx === null) {
            return;
        }
        this.refreshing = true;
        try {
            const r: string = await BydKeyAuth.refreshSilently(ctx);
            this.toast(r);
            Logger.add('[授权] 静默刷新：' + r);
        }
        catch (e) {
            this.toast('刷新失败：' + (e as Error).message);
        }
        finally {
            this.refreshing = false;
            this.reload();
        }
    }
    private clearAuth(): void {
        AlertDialog.show({
            title: '清除本机授权？',
            message: '清除后蓝牙钥匙与云端同时失效，需要重新扫码。车本身不受影响。',
            primaryButton: {
                value: '取消',
                action: (): void => {
                },
            },
            secondaryButton: {
                value: '清除',
                fontColor: theme.p.danger,
                action: (): void => {
                    Preferences.clearKeyAuth().then((): void => {
                        // ★ 3.06.06：连登录凭据一起清 —— 否则老钥匙会靠 md5(旧密码) 继续认证，
                        //   出现"授权已清、蓝牙却还能解锁"的最坏现象。
                        Preferences.clearBydCredential();
                        Preferences.scanPutAll([['token', ''], ['dk', ''], ['session', ''], ['sign_token', ''],
                            ['phone_cands', ''], ['uid_good', '']])
                            .then((): void => {
                            this.reload();
                            this.toast('已清除授权');
                        });
                    });
                },
            },
        });
    }
    initialRender() {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Scroll.create();
            Scroll.width('100%');
            Scroll.height('100%');
            Scroll.align(Alignment.Top);
            Scroll.scrollBar(BarState.Off);
            Scroll.backgroundColor(Color.Transparent);
        }, Scroll);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.l });
            Column.width('100%');
            Column.padding({ left: SP.page, right: SP.page, top: 0, bottom: SP.xxl });
        }, Column);
        // ★ 2026-11-05（用户：「将授权卡片上移至账号与授权下面，同时将该页的两个卡片合并为一个」）：
        //   原来「本机授权（只读信息）」与「重新扫码授权（动作）」两张玻璃卡上下叠着，
        //   信息区与动作区被一条 16vp 的缝硬切开；现在合成一张：状态 → 说明 → 明细 →
        //   分隔 → 动作，一眼从「有没有授权」读到「下一步点哪」。
        this.authCard.bind(this)();
        this.tips.bind(this)();
        Column.pop();
        Scroll.pop();
    }
    /** 授权卡（合并版）：状态 + 明细 + 动作，同卡内用分隔线分段。 */
    authCard(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.padding(SP.l);
            Column.backgroundColor(theme.p.cardGlass);
            Column.borderRadius(RAD.card);
            Column.border({ width: 1, color: theme.p.cardGlassStroke });
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('本机授权');
            Text.fontSize(FS.h3);
            Text.fontColor(theme.p.text);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.authorized ? '已授权' : '未授权');
            Text.fontSize(FS.cap);
            Text.fontColor(this.authorized ? theme.p.ok : theme.p.danger);
            Text.padding({ left: SP.s, right: SP.s, top: SP.xxs, bottom: SP.xxs });
            Text.borderRadius(RAD.pill);
            Text.border({ width: 1, color: this.authorized ? theme.p.ok : theme.p.danger });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('一次扫码同时打通「蓝牙钥匙 + 云端」，云端车况与云端控车都不需要账号密码。');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 3.06.05（对齐安卓 3.24.00 账户页「钥匙授权」卡）：三行状态先行，明细在后。
            //   安卓 L1717「本机钥匙」/ L1722「钥匙类型」/ L1724「当前车机」同序。
            Row.create();
            // ★ 3.06.05（对齐安卓 3.24.00 账户页「钥匙授权」卡）：三行状态先行，明细在后。
            //   安卓 L1717「本机钥匙」/ L1722「钥匙类型」/ L1724「当前车机」同序。
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('本机钥匙');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.keyReady ? '已就绪' : '缺失');
            Text.fontSize(FS.sub);
            Text.fontColor(this.keyReady ? theme.p.ok : theme.p.danger);
        }, Text);
        Text.pop();
        // ★ 3.06.05（对齐安卓 3.24.00 账户页「钥匙授权」卡）：三行状态先行，明细在后。
        //   安卓 L1717「本机钥匙」/ L1722「钥匙类型」/ L1724「当前车机」同序。
        Row.pop();
        this.keyTypeRow.bind(this)();
        this.row.bind(this)('当前车机', this.carBound);
        this.row.bind(this)('令牌', this.tokenFp);
        this.row.bind(this)('密钥', this.dkFp);
        this.row.bind(this)('车架号', this.vin);
        this.row.bind(this)('授权时间', this.authAt);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // 老钥匙凭据块（DK 车不显示）
            if (this.keyType !== 'DK 新钥匙') {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.legacyBlock.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.qrOpen || this.busy ? '授权中…' : (this.authorized ? '重新扫码授权' : '扫码授权'));
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.bg);
            Text.fontWeight(FontWeight.Medium);
            Text.width('100%');
            Text.textAlign(TextAlign.Center);
            Text.padding({ top: SP.m, bottom: SP.m });
            Text.borderRadius(RAD.m);
            Text.backgroundColor(theme.p.accent);
            Text.onClick((): void => {
                // ★★★ 2026-11-15（用户：「点击重新扫码授权后在本页展开二维码即可，不再弹出后续界面」）
                //   展开后再点一次同一个按钮 = 收起（不再另开页面/弹层）。
                if (this.qrOpen) {
                    this.cancelAuth();
                }
                else if (!this.busy) {
                    this.startAuth();
                }
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★★★ 2026-11-15：二维码在本卡内联展开（原来是跳独立「扫码授权」页）
            if (this.qrOpen) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.qrPanel.bind(this)();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.refreshing ? '刷新中…' : '静默刷新钥匙');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textSub);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: theme.p.textSub });
            Text.onClick((): void => {
                this.refreshKey();
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('清除授权');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.danger);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.padding(SP.s);
            Text.borderRadius(RAD.m);
            Text.border({ width: 1, color: theme.p.danger });
            Text.onClick((): void => {
                this.clearAuth();
            });
        }, Text);
        Text.pop();
        Row.pop();
        Column.pop();
    }
    /**
     * ★★★ 2026-11-15：内联二维码面板 —— 视觉**完全照搬原「扫码授权」页的二维码卡**
     *   （白底大码 + 一行提示 + 通栏关闭条），只是位置从独立页挪到本卡内展开，不再跳页。
     */
    qrPanel(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Column.create({ space: SP.m });
            Column.width('100%');
            Column.alignItems(HorizontalAlign.Center);
        }, Column);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.qr !== null) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Image.create(this.qr);
                        Image.width(this.qrSize);
                        Image.height(this.qrSize);
                        Image.borderRadius(RAD.m);
                        Image.backgroundColor('#FFFFFF');
                    }, Image);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.statusText);
                        Text.fontSize(FS.body);
                        Text.fontColor(theme.p.text);
                        Text.textAlign(TextAlign.Center);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        If.create();
                        if (this.familyHint.length > 0) {
                            this.ifElseBranchUpdateFunction(0, () => {
                                this.observeComponentCreation2((elmtId, isInitialRender) => {
                                    Text.create(this.familyHint);
                                    Text.fontSize(FS.cap);
                                    Text.fontColor(theme.p.accent);
                                    Text.textAlign(TextAlign.Center);
                                    Text.width('100%');
                                }, Text);
                                Text.pop();
                            });
                        }
                        else {
                            this.ifElseBranchUpdateFunction(1, () => {
                            });
                        }
                    }, If);
                    If.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.busy ? '正在连接比亚迪服务器…' : '正在生成二维码…');
                        Text.fontSize(FS.body);
                        Text.fontColor(theme.p.textSub);
                        Text.textAlign(TextAlign.Center);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.statusText.length > 0 ? this.statusText : '正在准备…');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                        Text.textAlign(TextAlign.Center);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.create();
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.width('100%');
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.height(44);
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.justifyContent(FlexAlign.Center);
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.borderRadius(RAD.m);
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.backgroundColor('#26000000');
            // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
            Row.onClick((): void => {
                this.cancelAuth();
            });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('关闭');
            Text.fontSize(FS.body);
            Text.fontColor(theme.p.textSub);
        }, Text);
        Text.pop();
        // ★ 关闭条：整行可点（原来只有文字窄带，真机常点不中）
        Row.pop();
        Column.pop();
    }
    tips(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('云端返回 9002 / 9003（会话失效）时，重新扫码即可恢复；蓝牙直控不依赖云端，钥匙有效就能用。');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
            Text.width('100%');
            Text.padding(SP.m);
            Text.backgroundColor('#26000000');
            Text.borderRadius(RAD.m);
        }, Text);
        Text.pop();
    }
    /**
     * 「钥匙类型」一行（对齐安卓账户页 kvKeyFamily）。
     *
     * 安卓把这一行做成**可直接读的判据**，而不是让用户靠"会不会回传车况"猜：
     * DK 新钥匙 / 老钥匙 / 未授权。说明挂在长按上（本工程统一口径：不用 ? 图标）。
     */
    keyTypeRow(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('钥匙类型');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
            Text.onTouch((e?: TouchEvent): void => {
                if (e === undefined) {
                    return;
                }
                if (e.type === TouchType.Down) {
                    this.kfTipOpen = true;
                }
                else if (e.type === TouchType.Up || e.type === TouchType.Cancel) {
                    this.kfTipOpen = false;
                }
            });
            Text.bindPopup(this.kfTipOpen, {
                message: this.kfTipTip(),
                placement: Placement.Bottom,
                enableArrow: true,
                autoCancel: false,
                radius: RAD.card,
                backgroundBlurStyle: BlurStyle.BACKGROUND_THIN,
                popupColor: theme.p.cardFloat,
                shadow: ShadowStyle.OUTER_DEFAULT_MD,
                messageOptions: { textColor: theme.p.text, font: { size: 12, weight: FontWeight.Normal } }
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.keyType);
            Text.fontSize(FS.sub);
            Text.fontColor(this.keyType === 'DK 新钥匙' ? theme.p.ok
                : (this.keyType === '老钥匙' ? theme.p.warn : theme.p.danger));
        }, Text);
        Text.pop();
        Row.pop();
    }
    /** 钥匙类型的长按说明（三分支文案照抄安卓 qKeyFamily，只做中文收敛）。 */
    private kfTipTip(): string {
        if (this.keyType === 'DK 新钥匙') {
            return '判定依据：' + this.kfWhy + '。\n'
                + 'DK 新钥匙认证时会带回 dk，之后车会回传车况（上电、主驾门、静止时长），'
                + '所以能做车内 / 车外推断。授权状态存在本机，覆盖安装不会丢；'
                + '只有卸载重装或清除授权才会回到「未授权」。';
        }
        if (this.keyType === '老钥匙') {
            return '判定依据：' + this.kfWhy + '。\n'
                + '老钥匙认证只用「蓝牙密码 + 授权账号手机号」，不带 dk，车也不回传车况 —— '
                + '所以判不出人在车内还是车外，车内外判据只能靠信标。\n'
                + '状态同样存在本机，覆盖安装不会丢。想让这台车变成 DK，得车端本身支持 DK 并重新走一次授权。';
        }
        return '判定依据：' + this.kfWhy + '。\n'
            + '本机还没有任何授权痕迹（协议号、协议状态、dk 三样全空），所以现在既不能说它是 DK，'
            + '也不能说是老钥匙 —— 这不是「识别错了」，是「还没识别过」。\n'
            + '点下面的「扫码授权钥匙」走一遍，回来后这一行会自动变成 DK 新钥匙或老钥匙。';
    }
    /**
     * 老钥匙凭据块（对齐 3.03.57L LegacyPrepare + 安卓账户页"钥匙授权"卡信息密度）。
     *
     * 为什么放在授权卡里、不放蓝牙页：老钥匙是**授权的一种形态**，
     * 用户排查"为什么解不开锁"时第一反应就是来这里看"授权到底齐不齐"。
     */
    legacyBlock(parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Divider.create();
            Divider.color(theme.p.divider);
        }, Divider);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('老钥匙（Legacy）');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.accent);
            Text.fontWeight(FontWeight.Medium);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(LegacyPrepare.status(true).family === 'legacy' ? '本车走老钥匙协议' : '待判定');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('蓝牙密码');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(LegacyPrepare.status(true).hasPwd
                ? (LegacyPrepare.status(true).pwdSrc === 'login' ? '已获取（由登录密码派生）' : '已获取（扫码下发）')
                : '未获取（扫码下发，或填登录账号密码）');
            Text.fontSize(FS.sub);
            Text.fontColor(LegacyPrepare.status(true).hasPwd ? theme.p.ok : theme.p.danger);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('授权手机号');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.phoneLine());
            Text.fontSize(FS.sub);
            Text.fontColor(this.phoneOk() ? theme.p.ok : theme.p.danger);
            Text.maxLines(1);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('认证会话');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(this.sessionLine());
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 3.06.06（对齐安卓「零扫码」）：登录账号 + 密码即钥匙，不必扫码。
            //   安卓把这块放在账户页隐藏的登录框里（3.15.110 起默认隐藏、只在扫码打不开时用），
            //   本工程没有登录入口，所以在这里给一个显式、可折叠的小块。
            if (this.zeroOpen) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('零扫码（登录账号即钥匙）：uid11 取账号手机号，pwd14 = md5(密码)[0:14]。'
                            + '扫码下发过蓝牙密码时仍以扫码值为准，这条只作兜底。');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: SP.s });
                        Row.width('100%');
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        TextInput.create({ text: this.zeroAcc, placeholder: '比亚迪账号（手机号）' });
                        TextInput.layoutWeight(1);
                        TextInput.height(36);
                        TextInput.fontSize(FS.sub);
                        TextInput.fontColor(theme.p.text);
                        TextInput.placeholderColor(theme.p.textDim);
                        TextInput.backgroundColor('#26000000');
                        TextInput.borderRadius(RAD.m);
                        TextInput.onChange((vv: string): void => {
                            this.zeroAcc = vv;
                        });
                    }, TextInput);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        TextInput.create({ text: this.zeroPwd, placeholder: '登录密码' });
                        TextInput.type(InputType.Password);
                        TextInput.layoutWeight(1);
                        TextInput.height(36);
                        TextInput.fontSize(FS.sub);
                        TextInput.fontColor(theme.p.text);
                        TextInput.placeholderColor(theme.p.textDim);
                        TextInput.backgroundColor('#26000000');
                        TextInput.borderRadius(RAD.m);
                        TextInput.onChange((vv: string): void => {
                            this.zeroPwd = vv;
                        });
                    }, TextInput);
                    Row.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: SP.s });
                        Row.width('100%');
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('保存并认证');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.bg);
                        Text.height(36);
                        Text.layoutWeight(1);
                        Text.textAlign(TextAlign.Center);
                        Text.backgroundColor(theme.p.accent);
                        Text.borderRadius(RAD.m);
                        Text.onClick((): void => {
                            const r = LegacyPrepare.saveLogin(this.zeroAcc, this.zeroPwd);
                            this.legacyMsg = r.msg;
                            this.toast(r.msg);
                            this.reload();
                        });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('收起');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.height(36);
                        Text.layoutWeight(1);
                        Text.textAlign(TextAlign.Center);
                        Text.border({ width: 1, color: theme.p.textSub });
                        Text.borderRadius(RAD.m);
                        Text.onClick((): void => {
                            this.zeroOpen = false;
                        });
                    }, Text);
                    Text.pop();
                    Row.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('零扫码（登录账号 + 密码即成老钥匙）');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.accent);
                        Text.width('100%');
                        Text.onClick((): void => {
                            this.zeroOpen = true;
                            // 回填已存账号（密码不回填，避免明文停留在界面）
                            this.zeroAcc = Preferences.bydAccount();
                        });
                    }, Text);
                    Text.pop();
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // ★ 3.06.45（诊断包 diag-20261122-115427 实证）：连续 4 次认证失败 → 进冷却，
            //   这期间 LegacyCarController.isReady() 直接 false，解锁/上电全部落到云端。
            //   ★ 3.06.46：冷却从 15 分钟缩回 1 分钟（对齐 1.61 实测可用版），本卡片照样显示，
            //   只是"剩 Xs"通常只剩几十秒——仍然是"为什么现在全是云端"的唯一可见解释。
            //   旧实现只有一个小按钮能解冷却，用户根本看不出原因 → 这里点名 + 一键重试。
            if (this.legacyCool > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.xs });
                        Column.width('100%');
                        Column.padding(SP.s);
                        Column.margin({ top: SP.xxs });
                        Column.backgroundColor('#26FFB020');
                        Column.borderRadius(RAD.m);
                        Column.border({ width: 1, color: theme.p.danger });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('老钥匙认证冷却中（连续 ' + this.legacyCoolFail + ' 次失败）');
                        Text.fontSize(FS.sub);
                        Text.fontColor(theme.p.danger);
                        Text.fontWeight(FontWeight.Medium);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('冷却剩 ' + this.legacyCool + 's。这段时间蓝牙通道整体让位，解锁/上锁/上电全部走云端'
                            + '（更慢、要唤醒车机）。点「立即重试」= 清冷却 + 立刻重连认证；'
                            + '刚重新扫过码的话，新蓝牙密码会在下一轮自动生效。');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: SP.s });
                        Row.width('100%');
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('立即重试');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.bg);
                        Text.height(32);
                        Text.layoutWeight(1);
                        Text.textAlign(TextAlign.Center);
                        Text.backgroundColor(theme.p.accent);
                        Text.borderRadius(RAD.s);
                        Text.onClick((): void => {
                            const r = LegacyPrepare.retryAuth();
                            this.legacyMsg = r.msg;
                            this.toast(r.msg);
                            this.reload();
                        });
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('等它自己恢复');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.height(32);
                        Text.layoutWeight(1);
                        Text.textAlign(TextAlign.Center);
                        Text.border({ width: 1, color: theme.p.textSub });
                        Text.borderRadius(RAD.s);
                        Text.onClick((): void => {
                            this.toast('冷却到期后会自动再认证一轮；期间控车走云端也能用');
                        });
                    }, Text);
                    Text.pop();
                    Row.pop();
                    Column.pop();
                });
            }
            // 手填号（云端静默刷新经常不再回号，这里是一次性补救；填过就永不被扫码覆盖）
            // ★ 3.06.13（对齐安卓 3.24.22 的补填层）：
            //   扫码成功后若「有密码、没号」，这里会亮一块黄条点名要补填；
            //   跳过 = 安卓的「取消」——钥匙已经在了，只是这台车可能连不上蓝牙。
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            // 手填号（云端静默刷新经常不再回号，这里是一次性补救；填过就永不被扫码覆盖）
            // ★ 3.06.13（对齐安卓 3.24.22 的补填层）：
            //   扫码成功后若「有密码、没号」，这里会亮一块黄条点名要补填；
            //   跳过 = 安卓的「取消」——钥匙已经在了，只是这台车可能连不上蓝牙。
            if (this.legacyNeedPhone) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Column.create({ space: SP.xs });
                        Column.width('100%');
                        Column.padding(SP.s);
                        Column.margin({ top: SP.xxs });
                        Column.backgroundColor('#26FFB020');
                        Column.borderRadius(RAD.m);
                        Column.border({ width: 1, color: theme.p.warn });
                    }, Column);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('这台车取不到「车主手机号」');
                        Text.fontSize(FS.sub);
                        Text.fontColor(theme.p.warn);
                        Text.fontWeight(FontWeight.Medium);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('老钥匙认证的 uid11 就是蓝牙授权账号的手机号。云端这次没给号（账号体系里常常不给），'
                            + '不填这台车就连不上蓝牙。随时可以在本页再补一次。');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Row.create({ space: SP.s });
                        Row.width('100%');
                    }, Row);
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create('暂不填（跳过）');
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textSub);
                        Text.height(32);
                        Text.layoutWeight(1);
                        Text.textAlign(TextAlign.Center);
                        Text.border({ width: 1, color: theme.p.textSub });
                        Text.borderRadius(RAD.s);
                        Text.onClick((): void => {
                            this.legacyNeedPhone = false;
                            this.toast('已跳过：这台车可能连不上蓝牙，随时可在本页再扫一次补填');
                        });
                    }, Text);
                    Text.pop();
                    Row.pop();
                    Column.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
            Row.margin({ top: SP.xxs });
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            TextInput.create({ text: this.legacyPhone, placeholder: '蓝牙授权账号手机号（11 位）' });
            TextInput.type(InputType.Number);
            TextInput.maxLength(11);
            TextInput.layoutWeight(1);
            TextInput.height(36);
            TextInput.fontSize(FS.sub);
            TextInput.fontColor(theme.p.text);
            TextInput.placeholderColor(theme.p.textDim);
            TextInput.backgroundColor('#26000000');
            TextInput.borderRadius(RAD.m);
            TextInput.border({ width: this.legacyNeedPhone ? 1 : 0, color: theme.p.warn });
            TextInput.onChange((vv: string): void => {
                this.legacyPhone = vv;
            });
        }, TextInput);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('保存');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.bg);
            Text.height(36);
            Text.padding({ left: SP.m, right: SP.m });
            Text.backgroundColor(theme.p.accent);
            Text.borderRadius(RAD.m);
            Text.onClick((): void => {
                const r = LegacyPrepare.setPhone(this.legacyPhone);
                this.legacyMsg = r.msg;
                this.toast(r.msg);
                if (r.ok) {
                    // 补填成功 → 黄条收掉（安卓保存成功即关层）
                    this.legacyNeedPhone = false;
                }
                this.reload();
            });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create({ space: SP.s });
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('一键准备');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.bg);
            Text.height(36);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.backgroundColor(theme.p.accent);
            Text.borderRadius(RAD.m);
            Text.onClick((): void => {
                const r = LegacyPrepare.run(true);
                this.legacyMsg = r.msg;
                this.toast(r.msg);
            });
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('重试认证');
            Text.fontSize(FS.cap);
            Text.fontColor(theme.p.textSub);
            Text.height(36);
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.Center);
            Text.border({ width: 1, color: theme.p.textSub });
            Text.borderRadius(RAD.m);
            Text.onClick((): void => {
                const r = LegacyPrepare.retryAuth();
                this.legacyMsg = r.msg;
                this.toast(r.msg);
                this.reload();
            });
        }, Text);
        Text.pop();
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            // 扩展控车码（默认关；开错最坏触发相反动作，所以必须显式打开）
            Row.create();
            // 扩展控车码（默认关；开错最坏触发相反动作，所以必须显式打开）
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create('扩展控车码');
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
            Text.layoutWeight(1);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Toggle.create({ type: ToggleType.Switch, isOn: LegacyPrepare.status(true).extCodes });
            Toggle.selectedColor(theme.p.accent);
            Toggle.onChange((on: boolean): void => {
                LegacyPrepare.setExtCodes(on);
                this.toast(on ? '已放行尾箱/寻车/闪灯/熄火/车窗/空调'
                    : '仅放行解锁/上锁');
            });
        }, Toggle);
        Toggle.pop();
        // 扩展控车码（默认关；开错最坏触发相反动作，所以必须显式打开）
        Row.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (this.legacyMsg.length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(this.legacyMsg);
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.textDim);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            If.create();
            if (LegacyPrepare.selfTestText().length > 0) {
                this.ifElseBranchUpdateFunction(0, () => {
                    this.observeComponentCreation2((elmtId, isInitialRender) => {
                        Text.create(LegacyPrepare.selfTestText());
                        Text.fontSize(FS.cap);
                        Text.fontColor(theme.p.danger);
                        Text.width('100%');
                    }, Text);
                    Text.pop();
                });
            }
            else {
                this.ifElseBranchUpdateFunction(1, () => {
                });
            }
        }, If);
        If.pop();
    }
    private phoneOk(): boolean {
        const s: LegacyStatus = LegacyPrepare.status(true);
        return s.phone.length > 0 && s.uidCands > 0;
    }
    private phoneLine(): string {
        const s: LegacyStatus = LegacyPrepare.status(true);
        if (s.phoneMasked.length > 0) {
            return s.phoneMasked + ' · uid11 候选 ' + s.uidCands + ' 个';
        }
        return s.needPhone ? '缺号（填一次即可）' : '未填 · 候选 ' + s.uidCands + ' 个';
    }
    private sessionLine(): string {
        const s: LegacyStatus = LegacyPrepare.status(true);
        if (s.cooldownLeft > 0) {
            return '冷却中 ' + s.cooldownLeft + 's（期间走云端）';
        }
        return s.session ? '已认证' : '未建立（连接后自动认证）';
    }
    row(k: string, v: string, parent = null) {
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Row.create();
            Row.width('100%');
        }, Row);
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(k);
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.textDim);
        }, Text);
        Text.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Blank.create();
        }, Blank);
        Blank.pop();
        this.observeComponentCreation2((elmtId, isInitialRender) => {
            Text.create(v);
            Text.fontSize(FS.sub);
            Text.fontColor(theme.p.text);
            Text.maxLines(1);
            Text.textOverflow({ overflow: TextOverflow.Ellipsis });
            Text.layoutWeight(1);
            Text.textAlign(TextAlign.End);
        }, Text);
        Text.pop();
        Row.pop();
    }
    rerender() {
        this.updateDirtyElements();
    }
}
