import { common, bundleManager } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { zlib, BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { Logger } from './Logger';
import { CmdLogStore } from './CmdLogStore';
import { Preferences } from './Preferences';
import { CarEmitter } from '../ble/CarEmitter';
import { AdvParams } from '../proximity/AdvParams';
import { COMMANDS } from '../controller/CarCommands';
import { CarPower } from '../proximity/CarPower';
import { CarStateBle } from '../proximity/CarStateBle';
import { LockState } from '../proximity/LockState';
import { MicroSwitch } from '../proximity/MicroSwitch';
import { PocketParams } from '../proximity/PocketSense';
import { store } from '../core/store/AppStore';
import { FileExport, ExportResult } from './FileExport';

/**
 * ★★ 2026-11-15（用户：「将调试与日志中的导出日志和导出台账CSV合并为导出诊断包，
 *   导出数据的原则对齐安卓端，文件保存的位置默认在我的手机/Download」）。
 *
 * ## 为什么要合并
 *   两条导出各自弹一次选择器、各自落一个文件，用户要发给别人得记得"两个都发"；
 *   安卓 3.23.69 那边一直是**一个 zip**（`diag-YYYYMMDD-HHMMSS.zip`：诊断正文 + 示波器截图 +
 *   README），随手一丢就能复盘。这里对齐那个口径。
 *
 * ## 安卓包的结构（真机诊断包 diag-20261115-105522.zip 实测）
 *   diag-<stamp>.txt   环境 / 设置（含每项说明）/ 运行日志
 *   scope-<stamp>.png  导出那一刻的示波器画面
 *   README.txt         包里有什么、怎么用
 * 本端同样一个 zip，内容按本端能力等价映射：
 *   diag-<stamp>.txt   环境 / 当前车况 / 蓝牙车控码 / 你改过的设置 / 全部可调参数 / 运行日志
 *   cmd_log-<stamp>.csv 操作台账（五态口径，带 BOM 便于 Excel 直开）
 *   README.txt
 *
 * ## 落点：默认写 我的手机/Download
 *   `environment.getUserDownloadDir()` 返回**已预授权**的 Download 沙箱路径（不是 URI），
 *   直接 `fs.copyFileSync` 就能落进去 —— 用户点一下、文件就在"文件管理 → 下载"里，
 *   不用再走一遍文件选择器。只有该接口不可用（权限 201 / 能力不支持 801）时才退回
 *   原来的"另存为"对话框，保证功能不会因为一个 API 缺失就彻底失效。
 *
 * ## 为什么先写缓存再压缩
 *   `zlib.compressFile` 只吃**应用沙箱路径**，且压目录时目录不能为空；
 *   所以先在 `cacheDir/diag-<stamp>/` 里把三个文件写齐，再压成
 *   `cacheDir/diag-<stamp>.zip`，最后拷到 Download。
 */
export class DiagPack {

  /**
   * 导出诊断包。
   * @param ctx UIAbilityContext
   * @param title 问题标题（★ 3.06.13 对齐安卓 3.24.43：必填，写进封面括号与「问题描述」段）
   * @param desc  问题内容（同样必填，写进「问题描述」段）
   * @returns ExportResult（reason：'' / 'cancel' / 'download' 直接落下载目录 / 'sandbox' 兜底）
   */
  static async export(ctx: common.UIAbilityContext, title: string = '', desc: string = ''): Promise<ExportResult> {
    const stamp: string = FileExport.stamp();
    const base: string = 'diag-' + stamp;
    const dir: string = ctx.cacheDir + '/' + base;
    const zipPath: string = ctx.cacheDir + '/' + base + '.zip';

    // ── 1. 三个文件写进缓存目录 ─────────────────────────────
    try {
      if (!fs.accessSync(dir)) {
        fs.mkdirSync(dir);
      }
    } catch (e) {
      // 目录已存在时 accessSync 各版本行为不一致，直接 mkdir 失败也不致命
      try {
        fs.mkdirSync(dir);
      } catch (e2) {
        Logger.add('[诊断包] 建目录失败：' + DiagPack.errText(e2));
      }
    }
    const txt: string = DiagPack.buildText(stamp, title, desc);
    const csv: string = CmdLogStore.csvText();
    try {
      DiagPack.writeText(dir + '/' + base + '.txt', txt);
      DiagPack.writeText(dir + '/cmd_log-' + stamp + '.csv',
        csv.length > 0 ? csv : '时间,指令,触发,通道,结果,耗时ms,详情\n');
      DiagPack.writeText(dir + '/README.txt', DiagPack.readme(stamp));
    } catch (e) {
      Logger.add('[诊断包] 写文件失败：' + DiagPack.errText(e));
      return { ok: false, uri: '', reason: '写文件失败：' + DiagPack.errText(e) };
    }

    // ── 2. 压缩（旧的同名 zip 先删，compressFile 不覆盖）─────────
    try {
      if (fs.accessSync(zipPath)) {
        fs.unlinkSync(zipPath);
      }
    } catch (e) {
      // 不存在就不用删
    }
    try {
      const opts: zlib.Options = { level: zlib.CompressLevel.COMPRESS_LEVEL_DEFAULT_COMPRESSION };
      await zlib.compressFile(dir, zipPath, opts);
    } catch (e) {
      Logger.add('[诊断包] 压缩失败：' + DiagPack.errText(e));
      return { ok: false, uri: '', reason: '压缩失败：' + DiagPack.errText(e) };
    }

    // ── 3. 落盘：系统「另存为」选择器（默认停在 Download）─────────
    // ★ 海豹分支：READ_WRITE_DOWNLOAD_DIRECTORY 是受限 ACL 权限且开放设备范围仅
    //   PC/2in1/平板（手机不可申请，AGC 过检报 7014），已移除该权限与直写 Download
    //   逻辑，统一走选择器保存。
    const r: ExportResult = await FileExport.saveFile(ctx, base + '.zip', zipPath);
    return r;
  }

  private static writeText(path: string, text: string): void {
    const f: fs.File = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(f.fd, text);
    } finally {
      fs.closeSync(f);
    }
  }

  private static sizeText(path: string): string {
    try {
      return Math.round(fs.statSync(path).size / 1024) + 'KB';
    } catch (e) {
      return '大小未知';
    }
  }

  private static errText(e: Object): string {
    const be: BusinessError = e as BusinessError;
    if (be !== undefined && be.message !== undefined) {
      return be.code !== undefined ? (be.code + ' ' + be.message) : be.message;
    }
    return (e as Error).message;
  }

  // ── README（对齐安卓那份的口吻）─────────────────────────
  private static readme(stamp: string): string {
    return '海豹 控车 · 诊断包（' + stamp + '）\n' +
      '─────────────────────────────────────\n' +
      'diag-' + stamp + '.txt       诊断正文：环境 / 当前车况 / 蓝牙车控码 / 你的设置 / 运行日志\n' +
      'cmd_log-' + stamp + '.csv   操作台账（成功 / 未确认 / 部分完成 / 未执行 / 失败 五态，Excel 直开）\n' +
      '\n' +
      '怎么用：把整个 zip（或里面的 txt + csv）发给 AI，说清现象即可。\n' +
      '例：『20:15 那次自动锁车人在车里没熄火，为什么还是锁了？』\n';
  }

  // ── 诊断正文 ───────────────────────────────────────────
  /**
   * ★ 3.06.13（对齐安卓 3.24.43）：标题/内容两个入参。
   *   安卓 `DiagExport.export(ctx, png, meta, ti, de)` 把用户填的「问题标题 / 问题内容」
   *   写进诊断正文：封面标题带括号接标题、正文多一段「问题描述 · 标题 ：/内容 ：」。
   *   这两行是排障的第一现场，比一堆参数更值钱 —— 少了它们，收到包的人只能靠猜。
   */
  static buildText(stamp: string, title: string = '', desc: string = ''): string {
    const d: Date = new Date();
    const p = (n: number): string => (n < 10 ? '0' + n : String(n));
    const t: string = title.trim();
    const de: string = desc.trim();
    const sb: string[] = [];

    sb.push('════════════════════════════════════════════════════════════');
    // 安卓 3.24.43 的 header 变体：`秦L 车机助手 · 诊断包（标题）` —— 括号内接标题
    sb.push(' 海豹 控车 · 诊断包' + (t.length > 0 ? '（' + t + '）' : ''));
    sb.push('════════════════════════════════════════════════════════════');
    sb.push('');
    sb.push('导出时间 ：' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()));
    sb.push('App 版本 ：' + DiagPack.versionText());
    sb.push('HarmonyOS：' + DiagPack.safeDev('osFull'));
    sb.push('机型     ：' + DiagPack.safeDev('productModel'));
    sb.push('车牌     ：' + DiagPack.textOrDash(Preferences.vehPlate()));
    sb.push('车机 MAC ：' + DiagPack.textOrDash(Preferences.bleTargetMac()));
    // ★ 3.06.27（BLE5 多发射器）：真身与发射器台账 —— 排障时先看这两行：
    //   · 真身恒定、地址轮换；对不上云端 MAC 就直接说明"云端给的是真身"；
    //   · 路数 = 同车当前有几路发射器在广播，主路 = 这一次拿哪一路建连。
    sb.push('车机真身 ：' + DiagPack.textOrDash(CarEmitter.identityText()));
    sb.push('发射器   ：' + CarEmitter.summary());
    sb.push('');
    // ── 问题描述（★ 3.24.43 新增段，位置同安卓：封面之后、清单之前）──────
    sb.push('── 问题描述 ───────────────────────────────────────────────');
    sb.push('标题 ：' + (t.length > 0 ? t : '（未填）'));
    sb.push('内容 ：' + (de.length > 0 ? de : '（未填）'));
    sb.push('');
    sb.push('── 这个包里有什么 ─────────────────────────────────────────');
    sb.push(' 1) diag-' + stamp + '.txt     ：环境 + 当前车况 + 蓝牙车控码 + 你的设置 + 运行日志');
    sb.push(' 2) cmd_log-' + stamp + '.csv  ：操作台账（五态，Excel 直开）');
    sb.push(' 3) README.txt                ：这份说明');
    sb.push('');
    sb.push('── 怎么用 ─────────────────────────────────────────────────');
    sb.push(' 把本文件（最好连 csv 一起）发给 AI，说清「什么时候、看到什么、期望什么」即可。');
    sb.push(' 例：『20:15 那次自动锁车人在车里没熄火，为什么还是锁了车？』');
    sb.push('');

    // ── 一、当前车况 ─────────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 一、当前车况（帧 / 云端一致性自查）');
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 电源     ：' + DiagPack.powerWord(CarPower.readyLight()) +
      '（powerGear=' + CarPower.powerGear() + ' / readyLight=' + CarPower.frameReady() + '）');
    sb.push(' 空调     ：' + DiagPack.triWord(store.acOnState()) + '（帧优先 → 云端 acOn → 熄火兜底）');
    sb.push(' 门锁     ：' + DiagPack.lockWord(LockState.flag()) + '（帧 b7/b8 → 回执 → 云端）');
    sb.push(' 车窗     ：' + CarStateBle.windowOpenLabel());
    sb.push(' 尾箱     ：' + DiagPack.triWordPlus(CarStateBle.trunkClosed()) + '（1=关 / 0=开）');
    sb.push(' 数据来源 ：' + CarPower.sourceText());
    sb.push(' 最近指令 ：' + DiagPack.textOrDash(store.lastCmd));
    sb.push(' 最近回执 ：' + DiagPack.textOrDash(store.lastReceipt));
    sb.push('');

    // ── 二、蓝牙车控码 ───────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 二、蓝牙车控码（本机内置映射真值）');
    sb.push('════════════════════════════════════════════════════════════');
    let codes: string = '';
    for (const c of COMMANDS) {
      if (c.bleCmd > 0) {
        codes += ' ' + c.label + '=0x' + DiagPack.hex2(c.bleCmd);
      }
    }
    sb.push(codes.length > 0 ? codes : ' （无内置码）');
    sb.push(' ★ bleCmd=0 的动作只能走云端（未标定）；内置白名单外一律不直发。');
    sb.push('');

    // ── 三、你改过的设置 ─────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 三、你改过的设置（★ 只列非默认值 —— 排查时先看这里）');
    sb.push('════════════════════════════════════════════════════════════');
    const diff: string[] = DiagPack.settingsDiff();
    if (diff.length === 0) {
      sb.push(' （全部为默认值）');
    } else {
      for (const line of diff) {
        sb.push(' ' + line);
      }
    }
    sb.push('');

    // ── 四、全部可调参数 ─────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 四、全部可调参数（当前值 / 默认值）');
    sb.push('════════════════════════════════════════════════════════════');
    for (const line of DiagPack.allParams()) {
      sb.push(' ' + line);
    }
    sb.push('');

    // ── 五、功能开关 ─────────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 五、功能开关（决定「该不该动手」，不决定信号怎么算）');
    sb.push('════════════════════════════════════════════════════════════');
    for (const line of DiagPack.switches()) {
      sb.push(' ' + line);
    }
    sb.push('');

    // ── 六、建链自检（BLE 链路证据汇总，不用电脑也能判）──────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 六、建链自检（BLE 链路证据汇总 · 2026-11-17 新增）');
    sb.push('════════════════════════════════════════════════════════════');
    for (const line of DiagPack.linkCheck()) {
      sb.push(' ' + line);
    }
    sb.push('');

    // ── 七、运行日志 ─────────────────────────────
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(' 七、运行日志（按时间正序，越靠后越新）');
    sb.push('════════════════════════════════════════════════════════════');
    sb.push(Logger.allText());
    sb.push('');

    return sb.join('\n');
  }

  /**
   * ★★★ 2026-11-17（用户：「车与电脑不在一起，让 APP 收集日志可以吗」）：
   *   把判断「为什么一直是待命」需要的证据**在手机内就算完**，用户只需要导出这个包。
   *
   * 判据（都是本轮诊断现场验证过的）：
   *   · `connectable=false`  ⇒ 车机只发**不可连广播**，connect 必然永远停在 state=1（车机侧责任）
   *   · 有 state=1、无 state=2 ⇒ 连接请求发出去了但 ACL 没建成（射频/车机侧）
   *   · `已停止（连接已释放）` 次数多 ⇒ 客户端被反复拆（"点得越勤越连不上"）
   *   · `扫描退场`/`恢复扫描` 不成对 ⇒ 建链退场窗口没配对释放
   */
  private static linkCheck(): string[] {
    const out: string[] = [];
    const text: string = Logger.allText();
    const lines: string[] = text.length > 0 ? text.split('\n') : [];
    const count = (needle: string): number => {
      let n: number = 0;
      for (const l of lines) {
        if (l.indexOf(needle) >= 0) n++;
      }
      return n;
    };
    const lastOf = (needle: string): string => {
      let hit: string = '';
      for (const l of lines) {
        if (l.indexOf(needle) >= 0) hit = l;
      }
      return hit;
    };
    const s1: number = count('连接态变更 state=1');
    const s2: number = count('连接态变更 state=2');
    const s0: number = count('连接态变更 state=0');
    const s3: number = count('连接态变更 state=3');
    const tried: number = count('发起连接（gen=');
    const linked: number = count('✓ 已连接');
    const rehang: number = count('重挂登记');
    const giveup: number = count('建链超过 12000ms 未成功');
    const torn: number = count('已停止（连接已释放）');
    const holdOn: number = count('发起建链 → 扫描退场');
    const holdOff: number = count('建链结束（');
    const keepUi: number = count('建链已在途，不拆客户端');
    const connFalse: number = count('connectable=false');
    const connTrue: number = count('connectable=true');

    out.push('发起连接 = ' + tried + ' 次｜✓ 已连接 = ' + linked + ' 次｜重挂登记 = ' + rehang + ' 次');
    out.push('回调分布：state=1 ' + s1 + ' / state=2 ' + s2 + ' / state=0 ' + s0 + ' / state=3 ' + s3);
    out.push('建链超时放弃 = ' + giveup + ' 次｜客户端被拆「已停止（连接已释放）」= ' + torn + ' 次');
    out.push('扫描退场 = ' + holdOn + ' 次｜退场结束恢复 = ' + holdOff + ' 次｜「建链在途不拆客户端」= ' + keepUi + ' 次');
    out.push('本车广播 connectable：true ' + connTrue + ' 次 / false ' + connFalse + ' 次');
    out.push('最后一次发起连接：' + (lastOf('发起连接（gen=') || '（无）'));
    out.push('最后一次连上：' + (lastOf('✓ 已连接') || '（无）'));
    out.push('末次 connectable 取值：' + (lastOf('connectable=') || '（本次未收到本车帧）'));

    // ── 结论行：把"该看哪"直接写出来 ───────────────
    let verdict: string = '';
    if (tried === 0) {
      verdict = '没发起过连接 ⇒ 守护/扫描没起来，先看日志里有没有「▶ 启动」与「发起连接」';
    } else if (linked > 0) {
      verdict = '有连上过 ⇒ 链路能力没问题，查的是"什么时候掉"（看 state=2 之后的第一条 state=0/3）';
    } else if (connFalse > 0 && connTrue === 0) {
      verdict = '★ 车机广播 connectable=false ⇒ 车机只发不可连广播（休眠态），APP 侧无解，'
        + '需车机唤醒（解锁/拉门/上电）后再试';
    } else if (s2 === 0) {
      verdict = '★ 有发起、无 state=2 ⇒ 连接请求发出但 ACL 没建成；'
        + (torn > 0 ? '且客户端被拆过 ' + torn + ' 次（点得越勤越连不上）' : '客户端没被拆，属射频/车机侧');
    } else {
      verdict = 'state=2 出现过 ⇒ 链路层能建，问题在 ATT/服务发现或认证阶段';
    }
    out.push('');
    out.push('【自检结论】' + verdict);
    if (holdOn - holdOff > 1) {
      out.push('【提示】扫描退场 ' + holdOn + ' 次、恢复 ' + holdOff + ' 次 —— 差 '
        + (holdOn - holdOff) + ' 次没配对，说明有建链没走完就断了（看是不是"重挂"后一直没放弃）');
    }
    return out;
  }

  // ── 小工具 ─────────────────────────────────────────
  private static versionText(): string {
    try {
      const info: bundleManager.BundleInfo =
        bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      return info.versionName + '（versionCode ' + info.versionCode + '）';
    } catch (e) {
      return '未知';
    }
  }

  private static lockWord(v: number): string {
    if (v === 1) {
      return '已上锁';
    }
    if (v === 0) {
      return '未上锁';
    }
    return '未知';
  }

  private static safeDev(field: string): string {
    try {
      if (field === 'osFull') {
        return deviceInfo.osFullName;
      }
      return deviceInfo.productModel;
    } catch (e) {
      return '未知';
    }
  }

  private static textOrDash(v: string): string {
    return typeof v === 'string' && v.length > 0 ? v : '—';
  }

  private static powerWord(v: number): string {
    if (v === 1) {
      return '已启动';
    }
    if (v === 0) {
      return '已熄火';
    }
    return '未知';
  }

  private static triWord(v: number): string {
    if (v === 1) {
      return '开';
    }
    if (v === 0) {
      return '关';
    }
    return '未知';
  }

  private static triWordPlus(v: number): string {
    if (v === 1) {
      return '是';
    }
    if (v === 0) {
      return '否';
    }
    return '未知';
  }

  private static hex2(v: number): string {
    const s: string = (v & 0xFF).toString(16).toUpperCase();
    return s.length < 2 ? '0' + s : s;
  }

  /** 非默认项：`prox.emaAlpha 信号平滑度 = 0.35（默认 0.2）`。 */
  private static settingsDiff(): string[] {
    const out: string[] = [];
    for (const f of DiagPack.flatParams()) {
      const def: string = AdvParams.defaultOf(f.key);
      if (def.length > 0 && def !== f.value) {
        out.push(f.key + ' ' + f.label + ' = ' + f.value + '（默认 ' + def + '）');
      }
    }
    return out;
  }

  /** 全部参数：`prox.emaAlpha 信号平滑度 = 0.20（默认 0.20）`。 */
  private static allParams(): string[] {
    const out: string[] = [];
    for (const f of DiagPack.flatParams()) {
      const def: string = AdvParams.defaultOf(f.key);
      out.push(f.key + ' ' + f.label + ' = ' + f.value +
        (def.length > 0 ? '（默认 ' + def + '）' : ''));
    }
    return out;
  }

  /** AdvParams.snapshot() 是给 H5 的 JSON，这里摊平成 {key,label,value}。 */
  private static flatParams(): Array<ParamRow> {
    const rows: Array<ParamRow> = [];
    try {
      const s: string = AdvParams.snapshot();
      const obj = JSON.parse(s) as SnapshotShape;
      for (const g of obj.groups) {
        for (const it of g.items) {
          rows.push({ key: it.key, label: it.label, value: it.value });
        }
      }
    } catch (e) {
      Logger.add('[诊断包] 参数快照解析失败：' + DiagPack.errText(e));
    }
    return rows;
  }

  /** 功能开关（默认值写死在服务层，这里只做展示）。 */
  private static switches(): string[] {
    const on = (v: boolean): string => v ? '开' : '关';
    const rows: string[] = [
      '走近自动解锁 = ' + on(Preferences.autoNearEnabled()),
      '离开自动锁车 = ' + on(Preferences.autoFarEnabled()),
      // ★ 3.06.11：洗车/小憩模式已整体下线，诊断摘要不再输出这一行。
      // ★ 3.06.12：临停动作空串 = 不勾任何动作（离开什么都不执行），摘要要写明"未勾/不执行"。
      '临时下车 = ' + (on(store.tempParkOn) + '（动作：' +
        (Preferences.tempParkActionsSel().length > 0 ? Preferences.tempParkActionsSel() : '未勾·不执行') + '）'),
      '提示音 = ' + on(Preferences.soundEnabled()),
      '振动 = ' + on(Preferences.vibrateEnabled()),
      '口袋遮挡补偿 = ' + on(PocketParams.enabled()),
      '取证记录 = ' + on(Preferences.forensicsOn()) + '（关 = 日志只留关键节点）',
      '静默日志 = ' + on(Logger.isQuiet()),
      '日志保留 = ' + Logger.getKeepDays() + ' 天'
    ];
    // ★ 3.06.89：微动专项结论（方向源 / 0x10 受理 / 0x23·0x28 帧况 / 订阅进度）
    for (const line of MicroSwitch.diagLines()) {
      rows.push(line);
    }
    return rows;
  }
}

interface ParamRow {
  key: string;
  label: string;
  value: string;
}

interface SnapshotItem {
  key: string;
  label: string;
  value: string;
}

interface SnapshotGroup {
  key: string;
  items: SnapshotItem[];
}

interface SnapshotShape {
  ok: boolean;
  groups: SnapshotGroup[];
}
