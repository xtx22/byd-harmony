import { Preferences } from "@normalized:N&&&entry/src/main/ets/common/Preferences&";
/**
 * 车型识别档 —— 决定「认车时允许多宽的广播特征」。
 *
 * ═══════════════════════════════════════════════════════════════════════
 * �� 两个档的差别只有一个：**这一帧没有 6 字节 BYD 真身时，怎么办**。
 *
 *   `tangl`（默认）：维持现状 —— 只认 BYD 真身 / 已绑定地址。唐L 是固定地址老式广播，
 *     这套判据已在实车上跑了十几个版本，不动它。
 *
 *   `denza_z9`：腾势 Z9 这类新车用 **RPA 轮换地址**，且厂商数据格式未必仍是 6 字节。
 *     认车放宽为「真身 → 通用指纹（任意厂商/服务数据/品牌名）」，
 *     GATT 侧也允许在找不到 42590002/3 时按特征属性回退挑写/通知特征。
 *
 *   ⚠ 放宽只作用于"认车与选路"，不动认证协议本身：能不能解开锁仍取决于凭据/会话。
 *     识别对了、连上了、但认证不过 —— 这正是现场要看到的结论，不是要掩盖的失败。
 */
export const PROFILE_TANGL: string = 'tangl';
export const PROFILE_DENZA_Z9: string = 'denza_z9';
export class VehicleProfile {
    /** 当前档（默认 tangl）。 */
    static current(): string {
        return Preferences.advProfile();
    }
    static isDenza(): boolean {
        return VehicleProfile.current() === PROFILE_DENZA_Z9;
    }
    static label(): string {
        return VehicleProfile.isDenza()
            ? '腾势 Z9（RPA 轮换 · 放宽识别）'
            : '唐 L（真身 / 固定地址）';
    }
    static set(profile: string): void {
        Preferences.setAdvProfile(profile === PROFILE_DENZA_Z9 ? PROFILE_DENZA_Z9 : PROFILE_TANGL);
    }
    /** 名字是否像本品牌（腾势 / DENZA / Z9 / BYD）。 */
    static nameLooksDenza(name: string): boolean {
        const up: string = (name || '').toUpperCase();
        return up.length > 0
            && (up.indexOf('DENZA') >= 0 || up.indexOf('腾势') >= 0 || up.indexOf('Z9') >= 0 || up.indexOf('BYD') >= 0);
    }
    /**
     * 给探测卡用的一行判定（只描述"这帧有什么特征"，不做"必定是 Z9"的断言）。
     * @param mfrIds 厂商 ID 列表（十进制）
     * @param uuids  服务 UUID 列表（大写）
     */
    static judge(name: string, mfrIds: number[], uuids: string[]): string {
        const parts: string[] = [];
        if (VehicleProfile.nameLooksDenza(name)) {
            parts.push('名字像本品牌');
        }
        if (mfrIds.length > 0) {
            const ids: string[] = mfrIds.map((v: number) => '0x' + v.toString(16).toUpperCase());
            parts.push('厂商数据 ' + ids.join('/'));
        }
        if (uuids.length > 0) {
            parts.push('服务 UUID ' + uuids.length + ' 条');
        }
        if (parts.length === 0) {
            return '无品牌特征（未知设备）';
        }
        return parts.join(' · ');
    }
}
