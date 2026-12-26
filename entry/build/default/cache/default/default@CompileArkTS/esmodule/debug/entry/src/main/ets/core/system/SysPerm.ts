import abilityAccessCtrl from "@ohos:abilityAccessCtrl";
import type common from "@ohos:app.ability.common";
import type { Permissions } from "@ohos:abilityAccessCtrl";
import type Want from "@ohos:app.ability.Want";
import type { BusinessError } from "@ohos:base";
import notificationManager from "@ohos:notificationManager";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 系统权限与保活入口。
 *
 * 旧版这些能力散在 `CarNativeBridge` 的 8 个桥方法里（permState / requestBlePerm /
 * requestPerm / openAppDetails / openAutoStart / requestBattery / hasBlePerm …），
 * 现在收成一个类：UI 只关心"有没有 / 要不要授权 / 去哪修"。
 */
export class SysPerm {
    /** 蓝牙控车必需的权限（HarmonyOS NEXT 用 ACCESS_BLUETOOTH 取代了 SCAN/CONNECT/ADVERTISE）。 */
    static readonly BLE: Permissions[] = [
        'ohos.permission.ACCESS_BLUETOOTH',
        'ohos.permission.LOCATION',
        'ohos.permission.APPROXIMATELY_LOCATION',
    ];
    /** 单个权限是否已授予。 */
    static granted(ctx: common.UIAbilityContext, p: Permissions): boolean {
        try {
            const at: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
            const g: abilityAccessCtrl.GrantStatus = at.checkAccessTokenSync(ctx.applicationInfo.accessTokenId, p);
            return g === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
        }
        catch (e) {
            Logger.add('[权限] 查询失败 ' + p + '：' + (e as Error).message);
            return false;
        }
    }
    /** 蓝牙三件套是否齐全。 */
    static bleAllGranted(ctx: common.UIAbilityContext): boolean {
        for (const p of SysPerm.BLE) {
            if (!SysPerm.granted(ctx, p)) {
                return false;
            }
        }
        return true;
    }
    /** 逐个申请蓝牙权限，返回是否全部授予。 */
    static async requestBle(ctx: common.UIAbilityContext): Promise<boolean> {
        try {
            const at: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
            const res = await at.requestPermissionsFromUser(ctx, SysPerm.BLE);
            let all: boolean = true;
            for (let i = 0; i < res.authResults.length; i++) {
                if (res.authResults[i] !== 0) {
                    all = false;
                }
            }
            Logger.add('[权限] 申请蓝牙权限 → ' + (all ? '全部授予' : '部分被拒'));
            return all;
        }
        catch (e) {
            Logger.add('[权限] 申请异常：' + (e as Error).message);
            return false;
        }
    }
    /**
     * 打开本应用的系统详情页（电池优化 / 自启动 / 后台限制都在这一页里改）。
     *
     * ⚠ 真机验证过的坑（2026-10-20）：`ohos.want.action.app.details` 隐式 intent
     *   在鸿蒙 NEXT 上会弹「暂无可用打开方式」；必须显式拉系统设置 +
     *   `uri: application_info_entry` + `parameters.pushParams`。
     */
    static openAppDetails(ctx: common.UIAbilityContext): void {
        const bundle: string = ctx.abilityInfo.bundleName;
        const want: Want = {
            bundleName: 'com.huawei.hmos.settings',
            abilityName: 'com.huawei.hmos.settings.MainAbility',
            uri: 'application_info_entry',
            parameters: { pushParams: bundle },
        };
        try {
            ctx.startAbility(want).then((): void => {
                Logger.add('[权限] 已打开应用详情页');
            }).catch((e: BusinessError): void => {
                Logger.add('[权限] 打开应用详情失败：' + e.message);
            });
        }
        catch (e) {
            Logger.add('[权限] 打开应用详情异常：' + (e as Error).message);
        }
    }
    /** 应用通知当前是否开启（脏数据/异常一律按未开启处理）。 */
    static async notifyEnabled(): Promise<boolean> {
        try {
            return await notificationManager.isNotificationEnabled();
        }
        catch (e) {
            return false;
        }
    }
    /**
     * ★ 2026-11-01（用户：「后台保活/电池优化更改为通知栏管理」）：
     * 通知栏管理入口 —— 未开启通知时拉系统授权弹窗（requestEnableNotification）；
     * 已开启或授权被拒/异常时，落到应用详情页（通知管理在其内）。
     */
    static async manageNotify(ctx: common.UIAbilityContext): Promise<void> {
        let on: boolean = false;
        try {
            on = await notificationManager.isNotificationEnabled();
            if (!on) {
                await notificationManager.requestEnableNotification(ctx);
                Logger.add('[通知] 通知授权弹窗已发起');
                return;
            }
        }
        catch (e) {
            Logger.add('[通知] 通知开关操作异常：' + (e as Error).message);
        }
        SysPerm.openAppDetails(ctx);
    }
}
