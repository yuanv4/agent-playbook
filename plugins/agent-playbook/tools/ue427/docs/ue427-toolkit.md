# UE4.27 独立工具

从源码仓库的 `tools/ue427/` 或已安装插件的 `tools/ue427/` 目录运行下文命令。项目地图、资产路径和设备策略由调用方提供。需要连接既有 Editor 时，可通过已配置的桥使用 [MCP 工具](mcp.md)。

## 性能

- 有既有 CSV 时用 [MCP 离线性能入口](mcp.md#离线使用) `ue427_performance`。用 `summarize` 汇总帧耗，配齐日志和采集元数据后可用 `verify`。源码仓库中的 Node.js 调用方也可使用 `tools/ue427/src/performance-evidence.mjs` 的 `summarizeFrameCsv` 和 `analyzePerformanceEvidence`。
- PIE、Automation 和日志分别使用 `ue427_play` 和 `ue427_inspect_runtime`。需要直接观察 CSV 录制状态或构建原生帧探针时，参阅 [Windows 性能探针](../scripts/performance/README.md)。

## 资产音频

用 [SoundWave 制作辅助模块](../scripts/audio/README.md)在 Editor Python 中导入和导出 WAV，并核对 PCM 数据。项目脚本管理资产命名、覆盖策略、衰减、绑定及显式保存。编辑器内执行要先核对项目和操作范围。

## 平台

- [设备档案解析](../scripts/platform/device_profiles.py)接收按优先级排列的 INI 路径，解析受支持的 Android 匹配规则、iOS 硬件标识与档案继承。项目测试应传入本工程的规则和预期档位。
- [APK 压缩](../scripts/platform/compact_apk.py)是可选的 UAT 后置操作。执行 `python -B scripts/platform/compact_apk.py --help`（源码仓库根下为 `tools/ue427/scripts/platform/compact_apk.py`）查看输入。使用同一签名证书，检查 ZIP 负载、压缩方法和 16 KiB 对齐，验证通过且体积减小才发布到新文件。使用支持 `zipalign -P 16` 的 Android Build Tools，并保留原始 APK。

## 源码仓库回归

在源码仓库根目录运行 Python 离线回归。

```powershell
python -B -m unittest discover -s tools/ue427/tests/audio
python -B -m unittest discover -s tools/ue427/tests/platform
```

为签名与对齐回归指定 `UE427_TEST_ANDROID_TOOLS`（例如 `build-tools/36.0.0`）和 `UE427_TEST_ANDROID_PLATFORM`（例如 `platforms/android-36`）的实际 SDK 路径。
