import picker from "@ohos:file.picker";
import fs from "@ohos:file.fs";
import type common from "@ohos:app.ability.common";
import type { BusinessError } from "@ohos:base";
import { Logger } from "@normalized:N&&&entry/src/main/ets/common/Logger&";
/**
 * 把一段文本写成文件，**目录由用户自己挑**。
 *
 * ★ 2026-11-12（用户：「调试与日志中的导出日志和导出台账功能调整为点击相应按钮时
 *   台账及日志文件自行选择文件夹」）：
 *   以前的导出写死在沙箱 `filesDir/app_log.txt`，导完还得靠 hdc 一条条拉，
 *   对普通用户等于"导出了但拿不到"。现在点按钮就弹系统文件选择器，落点由用户决定。
 *
 * ## 为什么用「另存为」而不是「先选文件夹再自建文件」
 *   最初的实现是两步：`DocumentSelectMode.FOLDER` 选目录 → `fs.openSync(目录URI + '/' + 名字,
 *   CREATE)`。**11-12 真机实测第二步失败**：`13900002 No such file or directory`，
 *   path 是 `file://docs/storage/Users/currentUser/Download/UCDownloads/app_log_….txt`。
 *   原因是文档框架的 URI 只能打开**已存在**的条目，在目录 URI 下凭空 CREATE 不被接受 ——
 *   预建文件本来就是 picker 的职责。
 *   于是改成一步 `save()`：同一个对话框里既能切目录、又能改文件名，picker 预建空文件后
 *   把带写权限的 URI 交给我们，直接写内容即可。用户看到的步骤反而更少。
 */
export class FileExport {
    /**
     * 弹「另存为」→ 写文件。
     * @param ctx UIAbilityContext（picker 只认 UIAbilityContext）
     * @param fileName 默认文件名（用户可在对话框里改）
     * @param content 文本内容（UTF-8 写入）
     */
    static async saveText(ctx: common.UIAbilityContext, fileName: string, content: string): Promise<ExportResult> {
        try {
            const opts: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
            opts.newFileNames = [fileName];
            const p: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
            const uris: string[] = await p.save(opts);
            if (uris === undefined || uris.length === 0) {
                return { ok: false, uri: '', reason: 'cancel' };
            }
            const uri: string = uris[0];
            // Picker 已预建空文件，这里 TRUNC 覆盖即可（别再 CREATE，重复创建会报已存在）
            const f: fs.File = fs.openSync(uri, fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
            try {
                fs.writeSync(f.fd, content);
            }
            finally {
                fs.closeSync(f);
            }
            return { ok: true, uri: uri, reason: '' };
        }
        catch (e) {
            const msg: string = FileExport.errText(e);
            // ★ 取消时 save() 是**抛异常**（13900042 / Operation cancelled / 用户取消），
            //   不是返回空数组 —— 只判空数组的话，一取消就被当成"导出失败"弹红字。
            if (FileExport.isCancel(msg)) {
                Logger.add('[导出] 用户取消（' + msg + '）');
                return { ok: false, uri: '', reason: 'cancel' };
            }
            // 选择器整体不可用（极老版本 / 系统裁剪）时兜底写沙箱，别让功能彻底失效
            Logger.add('[导出] 选择器失败（' + msg + '）→ 回退到应用目录');
            const sb: string = FileExport.writeSandbox(ctx, fileName, content);
            return sb.length > 0
                ? { ok: true, uri: sb, reason: 'sandbox' }
                : { ok: false, uri: '', reason: msg };
        }
    }
    /**
     * ★ 2026-11-15（诊断包）：弹「另存为」→ 把**已生成的二进制文件**（zip）拷进用户选的位置。
     *
     * 和 `saveText` 同一套选择器逻辑（选择器预建空文件，再拿带写权限的 URI 覆盖内容），
     * 区别只在"内容是字节流"：源文件在缓存里，按大小读进 ArrayBuffer 再写过去。
     * 这是 `DiagPack` 写不进 Download 时的兜底路径。
     */
    static async saveFile(ctx: common.UIAbilityContext, fileName: string, srcPath: string): Promise<ExportResult> {
        try {
            const opts: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
            opts.newFileNames = [fileName];
            // ★ 2026-11-15：钉死默认落点 = 我的手机/Download。
            //   不设这一条，选择器会记住「上一次用了哪个目录」，用户存过一次别处，
            //   下一次就默认到别处去了 —— 和「默认存到我的手机/Download」的承诺不符。
            opts.defaultFilePathUri = 'file://docs/storage/Users/currentUser/Download';
            const p: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
            const uris: string[] = await p.save(opts);
            if (uris === undefined || uris.length === 0) {
                return { ok: false, uri: '', reason: 'cancel' };
            }
            const uri: string = uris[0];
            const size: number = fs.statSync(srcPath).size;
            const buf: ArrayBuffer = new ArrayBuffer(size);
            const src: fs.File = fs.openSync(srcPath, fs.OpenMode.READ_ONLY);
            let read: number = 0;
            try {
                read = fs.readSync(src.fd, buf, { offset: 0, length: size });
            }
            finally {
                fs.closeSync(src);
            }
            const dst: fs.File = fs.openSync(uri, fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
            try {
                fs.writeSync(dst.fd, buf, { offset: 0, length: read });
            }
            finally {
                fs.closeSync(dst);
            }
            return { ok: true, uri: uri, reason: '' };
        }
        catch (e) {
            const msg: string = FileExport.errText(e);
            if (FileExport.isCancel(msg)) {
                Logger.add('[导出] 用户取消（' + msg + '）');
                return { ok: false, uri: '', reason: 'cancel' };
            }
            Logger.add('[导出] 另存为失败（' + msg + '）');
            return { ok: false, uri: '', reason: msg };
        }
    }
    /** 兜底：写进沙箱 filesDir（hdc 可拉，普通用户不可见，故 UI 会单独说明）。 */
    private static writeSandbox(ctx: common.UIAbilityContext, fileName: string, content: string): string {
        const path: string = ctx.filesDir + '/' + fileName;
        try {
            const f: fs.File = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
            try {
                fs.writeSync(f.fd, content);
            }
            finally {
                fs.closeSync(f);
            }
            return path;
        }
        catch (e) {
            Logger.add('[导出] 回退写沙箱也失败：' + FileExport.errText(e));
            return '';
        }
    }
    /** 文件名时间戳：20261112-190233（本地时间，秒级，连点两次也不会撞名）。 */
    static stamp(): string {
        const d: Date = new Date();
        const p = (n: number): string => (n < 10 ? '0' + n : String(n));
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
            `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }
    private static isCancel(msg: string): boolean {
        return msg.indexOf('13900042') >= 0 || msg.indexOf('ancel') >= 0 || msg.indexOf('取消') >= 0;
    }
    private static errText(e: Object): string {
        const be: BusinessError = e as BusinessError;
        if (be !== undefined && be.message !== undefined) {
            return be.code !== undefined ? (be.code + ' ' + be.message) : be.message;
        }
        return (e as Error).message;
    }
}
/**
 * 导出结果。
 * `reason`：'' 正常 / 'cancel' 用户取消 / 'sandbox' 选择器不可用、已退回应用目录 / 其它 = 错误信息。
 */
export interface ExportResult {
    ok: boolean;
    uri: string;
    reason: string;
}
