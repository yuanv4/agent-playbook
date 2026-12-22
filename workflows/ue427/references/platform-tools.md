# UE4.27 平台独立工具

以下 Python 脚本随 UE4.27 MCP 包与源码仓库一起分发，位于工具包根目录的 `scripts/platform/`（源码仓库位于 `tools/ue427/scripts/platform/`）下。

## 设备档案解析（`device_profiles.py`）

- 路径：`scripts/platform/device_profiles.py`
- 接收按优先级排列的 INI 路径，解析受支持的 Android 匹配规则、iOS 硬件标识与档案继承。
- 项目回归测试应传入本工程的规则文件与预期档位。

## 已签名 APK 压缩（`compact_apk.py`）

- 路径：`scripts/platform/compact_apk.py`
- 可选的 UAT 后置操作；执行 `python -B scripts/platform/compact_apk.py --help` 查看完整参数。
- 使用同一签名证书，核对 ZIP 负载、压缩方法与 16 KiB 对齐，验证通过且体积减小后才发布到新文件。
- 需使用支持 `zipalign -P 16` 的 Android Build Tools，并保留原始 APK。
