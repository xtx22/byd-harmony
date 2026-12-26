import FormExtensionAbility from "@ohos:app.form.FormExtensionAbility";
import formBindingData from "@ohos:app.form.formBindingData";
import type Want from "@ohos:app.ability.Want";
import { addFormId, removeFormId, loadSnapshotForForm } from "@normalized:N&&&entry/src/main/ets/widget/WidgetBridge&";
import { BleDaemon } from "@normalized:N&&&entry/src/main/ets/service/BleDaemon&";
import type { CarAction } from '../../controller/CarCommands';
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/** 卡片按钮允许触发的动作白名单（防止异常参数乱发指令）。 */
const CARD_CMDS: string[] = ['unlock', 'lock', 'trunk', 'acOn', 'refresh'];
export default class EntryFormAbility extends FormExtensionAbility {
    onAddForm(want: Want): formBindingData.FormBindingData {
        const formId: string = (want.parameters?.['ohos.extra.param.key.form_identity'] ?? '') as string;
        if (formId.length > 0) {
            addFormId(this.context, formId);
        }
        const snap: Record<string, Object> = loadSnapshotForForm(this.context);
        Logger.add('[卡片] onAddForm formId=' + formId.substring(0, 8) + '… 键数=' + Object.keys(snap).length);
        return formBindingData.createFormBindingData(snap);
    }
    onRemoveForm(formId: string): void {
        if (formId.length > 0) {
            removeFormId(this.context, formId);
        }
    }
    onUpdateForm(formId: string): formBindingData.FormBindingData {
        // 系统定时刷新：只读缓存（不发网络），保证卡片数据最终不悬空
        const snap: Record<string, Object> = loadSnapshotForForm(this.context);
        Logger.add('[卡片] onUpdateForm formId=' + formId.substring(0, 8) + '… 键数=' + Object.keys(snap).length);
        return formBindingData.createFormBindingData(snap);
    }
    /** ★ v54：卡片按钮消息（刷新/解锁/锁车/尾箱/空调）。
     *  本 SDK 签名是 (formId, message: string) —— params 以 JSON 字符串传入。 */
    onFormEvent(formId: string, message: string): void {
        let cmd = '';
        try {
            const p: Record<string, Object> = JSON.parse(message) as Record<string, Object>;
            cmd = ((p['cmd'] ?? '') as string).trim();
        }
        catch (e) {
            Logger.add('[卡片] message 解析失败：' + message);
            return;
        }
        Logger.add('[卡片] onFormEvent cmd=' + cmd);
        if (CARD_CMDS.indexOf(cmd) < 0) {
            return; // 非白名单，忽略
        }
        try {
            if (cmd === 'refresh') {
                // 真实拉一次车况；成功后 AppState.updateCarStatus → syncWidgets 自动回推卡片
                BleDaemon.ensureStarted();
                BleDaemon.refreshStatus(true).then((msg: string) => {
                    Logger.add('[卡片] 刷新完成：' + msg);
                }).catch((e: Error) => {
                    Logger.add('[卡片] 刷新失败：' + e.message);
                });
            }
            else {
                // 控车：先保证守护就绪（蓝牙通道/云端会话），再走标准控车链路
                BleDaemon.ensureStarted();
                BleDaemon.manualControl(cmd as CarAction);
            }
        }
        catch (e) {
            Logger.add('[卡片] 事件处理异常：' + (e as Error).message);
        }
    }
}
