cmake_minimum_required(VERSION 3.5.0)
project(wbskshim C)

set(CMAKE_C_STANDARD 11)

# ── 不把本机构建路径写进 .so ──
#   CMake 默认会把 IMPORTED_LOCATION / 构建目录拼成 DT_RPATH 塞进产物，
#   结果 libwbskshim.so 里就留下了 "C:/Users/<本机账户>/WorkBuddy/.../entry/build/..."
#   这类绝对路径字符串（strip 也删不掉，因为它在 .dynstr 里）。
#   设备上这些路径根本不存在，纯属垃圾，且会把开发者本机目录结构带进交付包。
#   → 2026-11-11 出脱敏版时关闭，运行期 libwbsk_crypto_tool.so / liblog / libdl
#     都由 loader 在 hap 自己的 libs/arm64-v8a 目录解析，不依赖 RPATH。
set(CMAKE_SKIP_BUILD_RPATH TRUE)
set(CMAKE_SKIP_RPATH TRUE)

# ── liblog 桩 ──
#   原厂 .so 唯一用到的 Android 专有符号是 __android_log_print，用 WBSK_LOG=1 可打开转储。
add_library(log SHARED liblog_stub.c)
set_target_properties(log PROPERTIES OUTPUT_NAME log)

# ── libdl 桩 ──
#   原厂 .so 的 DT_NEEDED 含 libdl.so（bionic 历史遗留），鸿蒙无此库，必须补同名空库，
#   否则运行期加载失败（其 UND 符号中并无任何 dl* 函数）。
add_library(dl SHARED libdl_stub.c)
set_target_properties(dl PROPERTIES OUTPUT_NAME dl)

# ── 导入原厂白盒 .so（链接期依赖；运行期由 loader 自动挂 DT_NEEDED 链）──
#   已用 .verify/patch_wbsk.js 清掉其 .dynsym 里的 7 个 STB_LOCAL 链接器符号，
#   否则 ld.lld 报「found local symbol ... in global part」拒绝链接。
add_library(wbsk SHARED IMPORTED GLOBAL)
set_target_properties(wbsk PROPERTIES
    IMPORTED_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../../../libs/arm64-v8a/libwbsk_crypto_tool.so")

# ── NAPI 模块（ArkTS 侧 import … from 'libwbskshim.so'）──
add_library(wbskshim SHARED napi_init.c)
target_link_libraries(wbskshim PRIVATE wbsk log dl ace_napi.z)