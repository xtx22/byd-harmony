# tangl-car-hm-devEco · 鸿蒙车控工程

HarmonyOS 手机端比亚迪（BYD）车控 App 的 **DevEco Studio 工程源码**。
纯原生 **ArkTS / ArkUI** 实现（包内 0 个 Web 组件、0 个 H5 页面、无跨平台框架），
通过 **BLE GATT 客户端**直连车机，白盒 AES 加密底座由 C++ N-API + 预编译 so 提供。

- 版本：3.03（versionCode 303）
- 包名：`com.tangl.car.hmos`

## 一、环境要求

| 项目 | 版本 |
|---|---|
| DevEco Studio | 5.0 及以上（本工程用 6.x 验证） |
| HarmonyOS SDK | targetSdk 26.0.0，compatibleSdk 6.1.1(24) |
| JDK | 17（DevEco 自带即可） |
| 设备 | 鸿蒙手机（HarmonyOS NEXT / 6.x），需开启开发者模式与 USB 调试 |

## 二、打开与构建

1. DevEco Studio → `File → Open`，选中**含 `build-profile.json5` 的那一层**目录；
2. 等待 Sync 完成（首次会按 `oh-package.json5` 下载 `oh_modules`，需联网）；
3. 顶部选择设备 → `Run`。

命令行构建（可选）：

```bash
export JAVA_HOME="<DevEco>/jbr"
export DEVECO_SDK_HOME="<DevEco>/sdk"
node "<DevEco>/tools/hvigor/bin/hvigorw.js" \
  --mode module -p product=default assembleHap --no-daemon
```

产物：`entry/build/default/outputs/default/entry-default-signed.hap`

## 三、签名

先看 `build-profile.json5` → `app.signingConfigs[0].material` 里是**真实路径**还是**占位符**：

- 若是形如 `C:\Users\<你的账户>\.ohos\config\*.p12` 的真实路径 + 口令 ⇒ 这是开发者本机自用包，
  在同一台电脑上可直接构建装机；
- 若是 `<改为你的调试证书 .cer 绝对路径>` 一类占位符 ⇒ 这是**脱敏分发包**（签名材料已移除），
  需要自己生成一次（永久复用）：
  `File → Project Structure → Signing Configs` → 勾选 `Automatically generate signature`
  → 登录华为账号 → OK，DevEco 会自动把真实路径与口令回填进 `build-profile.json5`。

> 换到别的电脑时，本机证书路径不存在、口令也随证书失效，构建会报签名错误 —— 按上面第二条重新生成即可。

## 四、目录结构

```
tangl-car-hm-devEco/
├── AppScope/                     应用级配置（app.json5：包名 / 版本 / 图标）
├── entry/
│   ├── src/main/
│   │   ├── ets/
│   │   │   ├── MainAbility/      入口 Ability（守护启动、前后台切换）
│   │   │   ├── pages/            Root.ets：导航壳 + 自定义玻璃 tab 栏
│   │   │   ├── feature/          各页面：车辆 / 蓝牙 / 台账 / 我的 / 设置 / 调试 / 空调
│   │   │   ├── ble/              BLE 扫描、GATT 连接、广播解析、DK 认证、PHY 探针
│   │   │   ├── service/          BleDaemon：扫描-连接-自动走近解锁守护
│   │   │   ├── proximity/        邻近判定引擎、示波器记录
│   │   │   ├── controller/       云端控车、蓝牙联动、动作链
│   │   │   ├── common/           账号、偏好设置、控车台账、日志、白盒算法（Wbsk.ts）
│   │   │   ├── app/              设计令牌、主题、路由、通用组件
│   │   │   └── model/            车况数据模型
│   │   ├── cpp/                  N-API 原生模块（白盒 AES 底座）+ CMakeLists.txt
│   │   ├── resources/rawfile/    byd（密钥/查找表）、icons（单色 SVG）、车模与音效
│   │   └── module.json5          模块配置（蓝牙 / 定位 / 后台长时任务等权限）
│   ├── libs/arm64-v8a/           预编译 so（libwbsk_crypto_tool.so）
│   └── build-profile.json5       模块构建配置（含 externalNativeOptions）
├── hvigor/ · hvigorfile.ts       hvigor 构建脚本
├── build-profile.json5           工程构建配置（product / signingConfigs）
└── oh-package.json5              工程依赖描述
```

## 五、包内已排除的内容

- `entry/build/`、`entry/.cxx/`、`.hvigor/`、`oh_modules/`、`.idea/`、`.preview/`、`_logs/`（真机日志与截图）
- 已构建的 `*.hap` —— 源码包与安装包**分开交付**：源码包只含可编译工程，
  安装包另附同目录的 `*.hap` 文件，不塞进 zip。


## 六、说明

- 本项目为个人学习 / 研究性质，请勿商用、勿公开传播；
- 蓝牙控车有实车风险：自动解锁 / 锁车前请确认人在车旁；
- 云端控车接口有频控，触发风控会临时失败，通常几分钟后自动恢复。
