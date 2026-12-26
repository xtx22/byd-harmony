# 3.06.04 · 加入老钥匙（Legacy）蓝牙直控

参考包：`tangL-car-hm-V3.03.57L-desens-src-20261117.zip`（3.03.57L 老钥匙兼容版）
本版：`versionCode 364 / versionName 3.06.04`，已装机（设备 DEVICE_SN_0001）

## 一、为什么必须做这一版

老钥匙车 `authBluetoothProtocol=0`，云端 `watchBlueInfo` **只下发 `shared_bt_password`，不下发 `dk`**。
旧实现里 `DkCarController.isReady()` 硬性要求 `scan_dk`，于是老钥匙车永远 `false`
⇒ `ControlChannel` 每次都回落云端，蓝牙直控形同虚设。现象就是用户反复报的那句：
**连得上、但解不开锁；解锁上锁全是云端在走。**

## 二、移植了什么

### 1. 协议链路（4 个文件）

| 文件 | 作用 |
| --- | --- |
| `ble/LegacyCipher.ts` | 4 轮 TEA（delta `0x9E3779B9`）+ 会话密钥派生（`shared=g2^a mod p`，key = 4×crc32(BE16(…))） |
| `ble/LegacyFrames.ts` | 版本帧 / 动态 KA 帧（g2 在字节 5-6、crc8 覆盖 **17** 字节）/ 密文 UserId / 密文 Pwd / 密文 Ctrl |
| `ble/LegacyAuth.ts` | 握手 → UserId → Pwd → Ctrl 四步认证、会话保鲜（5min）、失败冷却（3 次 / 15min）、并发排队 |
| `controller/LegacyCarController.ts` | 老钥匙通道：`execute/unlock/lock`，手动预算 6s、自动 4s、无信号 0.5s、总上限 12s |

链路顺序（照参考包 README）：
`5AA5D101…`（等 0x22）→ 20B KA（等 0x20）→ `5B B5 + enc(uid) + F5 FA` → 密文 pwd（等 0x21E2 code=1）
→ 密文 ctrl（内嵌 `CRC32(uid11‖pwd14)`，等 0x24E5 code=1 / 0x3D）。

⚠ KA 帧**只能发一次**：车机每收到一次 KA 就重开私钥，双发必然失配。

### 2. 族判定与路由

- `Preferences.resolveKeyFamily()`：扫码结论（`scan_family`）→ 协议号（`scan_proto`）→ 凭据形态
  （有 `dk`=DK；无 `dk` 有 `pwd`=老钥匙）→ 历史台账旁证。判定带 `source/why`，界面直接显示。
- `ControlChannel`：`bleDk` / `bleLegacy` 双实例，`bleCtrl()` 按族取用（未定族时"谁就绪用谁"），
  新增 `bleFamily() / bleSupports() / bleCalibratedHint()`；`bleHint()` 加「老钥匙·/DK·」前缀。
- 未标定码直走云端那条判断、以及快手"蓝牙已连接优先直控"的 why，都改成按族取支持面。

### 3. 手机号 uid11 的自动抓取

老钥匙认证的第二个因子是**蓝牙授权账号手机号**，而云端静默刷新经常不再回 `phone`。
- `LegacyFrames.capturePhoneOnce()`：进程内一次性，来源 ①登录账号 ②`scan_cloud_phone` ③`identifier`；
- `LegacyPrepare.autoCapture()`：再补一路「本地配置 JSON（`ble_phone/phone/mobile`）」——
  这一路只能留在 `.ets` 里（ArkTS 禁止 `.ts` import `.ets`）；
- 抓到的号走同步写 `scanPutSync('phone')`：同一拍就要被 `resolveUid11Cands()` 读到，
  异步 put 晚一拍就得白跑一整轮认证。
- **手填号优先级最高且永不被扫码覆盖**（`BydKeyAuth.save()` 对 `phone` 做空值保护），
  本版另加 `scan_cloud_phone` 双写，留一份"云端曾经说过什么"的旁证。

### 4. 守护 / 探针接线（GattProbe）

- `forceRebuild()` 与断链回调各加 `LegacyAuth.clearSession()` —— KA 派生的会话密钥绑在本次连接上，断链即失效；
- 新增 `GattProbe.isSubscribing()`（CCCD 订阅在途），认证 kick 避开订阅写，防 `operation is busy`；
- `autoProbeIfArmed`：先判族，老钥匙就跑 `LegacyAuth.run`，不再因 `dkHex.length === 0` 直接 return；
  缺凭据时的提示也按族区分（老钥匙说"缺蓝牙密码/缺授权手机号"，不再笼统说"未扫码授权"）；
- `beat()` 加两条：①老钥匙会话保鲜（闲置 > 5min 换新密钥）②已连接但无会话 → 60s 去抖重试认证；
- 心跳拍与 `checkLinkHealth` 的"认证占队列就让位"判断，现在同时认 DK 与 Legacy。

### 5. 界面（不新增板块）

用户已定死「蓝牙页只分控车 / 抑制 / 磁力 / 信标」，所以老钥匙卡**挂在控车板块内**：
族判定、蓝牙密码、授权手机号（脱敏）、认证会话/冷却、手填手机号、扩展控车码开关、
一键准备 / 重试认证、帧算法自检结果。

### 6. fail-safe 口径

老钥匙通道默认**只放行 unlock / lock**（有安卓出处 + 失败可回落云端）。
尾箱/寻车/闪灯/熄火/车窗/空调只在 DK 通道标定过，老钥匙是否同码未经真机验证，
发错码最坏触发相反动作（把车解锁）⇒ 做成默认关闭的「扩展控车码」开关。

## 三、真机验证

- 装机：`hdc install -r entry-default-signed.hap` → `versionCode 364 / 3.06.04` ✓
- 启动日志：`[老钥匙] ✓ 帧算法 + 密文自检全部通过（基准向量逐字节一致）` ✓
- 车不在旁边，建链 5s 超时属正常（无车可连）；等车边再看这两条：
  - `[老钥匙] 族判定=legacy（凭据）→ 跑 Legacy 认证：…`
  - `[老钥匙] ✓ 认证成功（…）` / `[老钥匙] 已发 KA（保鲜）`

## 四、3.06.05：老钥匙并入「账号与授权」（对齐安卓 3.24.00 账户页）

安卓 3.24.00 的归属很明确：老钥匙不是一块独立设置，而是**授权的一种形态**，
摊在账户页「钥匙授权」卡里（`ui/index.html` L1705-1734）：

| 安卓行 | 本工程落地 |
| --- | --- |
| 本机钥匙（已就绪 / 缺失） | 授权卡首行，绿/红 |
| 钥匙类型（DK 新钥匙 / 老钥匙 / 未授权） | 第二行，长按弹说明（判据 + 影响 + 覆盖安装行为，文案照抄安卓 qKeyFamily） |
| 当前车机（已绑定 / 未绑定） | 第三行，显示绑定 MAC |
| 扫码授权钥匙 / 移除授权 | 原有「扫码授权」「清除授权」按钮 |
| —— | 老钥匙块（仅非 DK 车显示）：蓝牙密码、授权手机号（脱敏 + uid11 候选数）、认证会话/冷却、手填手机号、一键准备 / 重试认证、扩展控车码开关、帧算法自检 |

蓝牙页同时**撤掉 3.06.04 那张老钥匙卡** —— 回到用户定的「只有控车 / 抑制 / 磁力 / 信标四个板块」。

判族不再只看 `scan_family`：走 `Preferences.resolveKeyFamily()`（扫码结论 → 协议号 → 凭据形态 → 历史台账），
所以覆盖安装、静默刷新丢字段时也能读对，这一点与安卓「判据落 SharedPreferences、覆盖安装不丢」同口径。

### 3.06.06：老钥匙「零扫码」路（与安卓对齐）

安卓 3.24.00 的老钥匙可以完全不靠扫码（`LegacyBleFrames.resolvePwd14` L299-309）：

| 材料 | 安卓取值链 | 本工程落地 |
| --- | --- | --- |
| uid11 | `shared_bt_phone` → 号码候选 → **登录账号** → superId 切片（降级） | `resolveUid11Cands()`：scan_phone → cloud_phone → `BYD_ACCOUNT` → identifier |
| pwd14 | 云端 `shared_bt_password`（hex，base64 再兜）→ **`md5(登录密码)[0:14]`** | `resolvePwd14()`：scan_pwd hex → base64 → `md5(登录密码)[0:14]`；新增 `pwd14Source()` 标明来源 |

改动点：
- `Preferences`：新增 `bydAccount() / bydPassword() / setBydCredential() / clearBydCredential()`
  （复用早已存在的 `BYD_ACCOUNT` / `BYD_PASSWORD` 两个键 —— 此前**没有任何写入点**，
  所以"零扫码"在本工程等于不存在）。
- `BydAccount.login()`：登录成功时把账号 + 密码落盘（安卓 `BYD_USERNAME` / `BYD_PASSWORD` 同口径）。
- `LegacyFrames.resolvePwd14()`：补 `md5(登录密码)[0:14]` 兜底（仍以云端蓝牙密码优先）。
- `LegacyPrepare`：`status()` 增加 `pwdSrc`（scan / login）、`saveLogin(acc, pwd)` 一键保存并重认证；
  一键准备的提示改成"二选一：扫码 or 填登录账号密码"。
- 「账号与授权」页：老钥匙块新增可折叠的**零扫码**入口（账号 + 密码 → 保存并认证），
  蓝牙密码一行会标明"扫码下发 / 由登录密码派生"；**清除授权同时清登录凭据**，
  否则会出现"授权已清、蓝牙还能靠旧密码解锁"。

### 与安卓仍存的差异

安卓的 `BLE_WATCH_PHONE_CANDS`（云端下发的号码候选列表，一台车可能被授权给多个号）
本工程没有对应字段，uid11 候选只有「手填 / cloud_phone / 登录账号 / superId」四路。

## 五、上一版留下的待办（未动）

P0-2（断联 1.0s 即判锁）、D（0x3D 静默 24s 假确认）、E（CLOSEAIR 不得并记熄火成功）。

## 3.06.07 —— 老钥匙时序 / 自学习 / 重建整体对齐安卓 3.24.00

| 项 | 安卓 3.24.00 | 本工程 3.06.07 |
| --- | --- | --- |
| 唤醒①→唤醒② | 50ms（`BleAuthSession` sendFirstWakeOldKey） | 50ms |
| 唤醒②→版本帧 | 400ms（`SECOND_WAKE_TO_VERSION_MS`） | 400ms |
| 版本帧逐帧超时 | 1600ms（`STEP_LEGACY_SLOW_MS`，3.23.6 上调） | 1600ms（原 1200） |
| 版本应答→KA | 200ms（`VERSION_TO_KA_MS`） | 200ms（原 100） |
| 认证帧间隔 | 180ms（`AUTH_INTERVAL_MS`：KA→UserId→Pwd） | 180ms（原 80） |
| 口令帧等待 | 1600ms（`STEP_SLOW_MS`） | 1600ms（原 1500） |
| KA 应答校验 | `payload[9]` 非 0/0xFF 即失败 | 已补（原只看 g2） |
| uid 自学习 | 成功档位落盘 `BLE_UID_GOOD_IDX`，下次从该档起 | 新增 `scan_uid_good`（`Preferences.legacyUidGood`），成功即写、解析候选时提到首位 |
| 版本帧连续 2 轮无应答 | 不再同连接重跑，断开重建（3.23.6） | 计数 ≥2 → `takeRebuildRequest()`，下一拍 `GattProbe.forceRebuild` |

不改的：帧族（TEA 密文 userId/pwd/ctrl = 原厂 `createCtrlCmdFrameWithUserInfo` 的软件等价）、
KA 后不做 checkIkeyValid 拦截（安卓 3.16.17 明确"仅记录不拦截"）、失败 3 次/冷却 15 分钟等体验护栏。

仍存差异：安卓有 `BLE_WATCH_PHONE_CANDS`（云端下发的多号候选），本工程无对应字段，
uid 候选来自「手填 → 云端 phone → 登录账号 → superId 切片」四路。
