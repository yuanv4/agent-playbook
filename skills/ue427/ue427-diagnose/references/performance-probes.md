# UE4.27 Windows 性能探针与独立会话

下列脚本与原生探针源码随 UE4.27 MCP 包与源码仓库一起分发，位于 `scripts/performance/`（源码仓库位于 `tools/ue427/scripts/performance/`）。

## 编译原生帧探针（`build_capture_probe.py`）

使用已构建的 Windows UE4.27 Editor 的可信 UBT 响应文件编译探针（兼容引擎自带 Python 3.7）。结果写入独立系统临时目录并输出 DLL 路径。宿主须核对运行进程与引擎 ABI，仅在游戏线程调用探针，卸载后清理本次构建目录。

```powershell
python -B scripts/performance/build_capture_probe.py capture_query `
  --engine-root 'D:/UE_4.27' `
  --compile-response 'C:/Build/Module.Example.cpp.obj.response' `
  --link-response 'C:/Build/UE4Editor-Example.dll.response'
```

| 探针 | 导出函数 |
| --- | --- |
| `capture_query` | `IsStatsCaptureActive()`、`IsAutomationTestActive()` 返回当前原生状态（0/1） |
| `engine_state` | `FrameEngineSmooth()`、`FrameEngineForceDisableSmooth()`、`FrameEngineFixed()` 返回布尔（int）；`FrameEngineUpper()`、`FrameEngineLower()` 返回平滑帧率上下界（float，无界或未初始化返回 -1） |
| `frame_capture` | `FrameCsvState()`（bit 0 录制，bit 1 写文件）、`FrameCsvStart(folder, file)`、`FrameCsvStop()` |

同一进程已有 CSV 采集或写文件时等待现有所有者完成；采集期间只停止本次发起的录制。常规 PIE / Automation 与有界日志优先使用 `ue427_play` 与 `ue427_inspect_runtime`。

## 独立游戏会话（`standalone_session.py`）

封装 Windows 独立游戏进程。调用方提供 `engine`、`project`、已有 `output` 目录与 `map_path`（可选宽高与 `session_prefix`），要求 UE4.27 PythonScriptPlugin 允许回环远程执行。`start()` 校验项目根、PID、游戏身份与目标地图驻留；须在 `finally` 中调用 `close()` 并核对清理结果后再恢复源码切换。
