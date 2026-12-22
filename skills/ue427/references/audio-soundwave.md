# UE4.27 SoundWave 制作辅助模块

脚本 `scripts/audio/soundwave.py`（源码仓库位于 `tools/ue427/scripts/audio/soundwave.py`）随 UE4.27 MCP 包与源码仓库一起分发，可在启用 Python Editor Script Plugin 与 Editor Scripting Utilities 的 UE4.27 Editor Python 中导入使用（将所在目录加入 `sys.path`，或复制到项目脚本目录）。

## 接口

- `import_soundwave(source, package_path, replace_existing=False)`：将单个 WAV 导入到指定包路径（如 `/Game/Audio/SW_Example`），核对返回对象为目标 SoundWave，且不自动保存包。调用方负责 PIE 与脏包检查、资产配置及显式保存。
- `export_soundwave(sound, target)`：导出到已有目录下的新 WAV 路径，不保存资产。
- `verify_wav_pcm(source, actual)`：比较格式参数与 PCM 字节（允许 RIFF 容器元数据不同）。

配合兼容桥接时，可通过 `ue427_python` 调用项目脚本；执行前须核对项目边界与写入范围，且 PIE 期间禁用。
