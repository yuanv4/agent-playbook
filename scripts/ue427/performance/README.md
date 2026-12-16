# UE4.27 性能探针

[build_capture_probe.py](build_capture_probe.py) 用已构建的 Windows UE4.27 Editor 的可信 UBT 响应文件编译探针，引擎自带的 Python 3.7 可直接运行。构建将结果写到独立的系统临时目录，成功后输出 DLL 路径。宿主负责核对运行进程和引擎 ABI，只在游戏线程调用探针，并在卸载后删除本次构建目录。

在工具包根目录运行。将示例中的引擎目录与两个响应文件路径换为实际路径。

```powershell
python -B scripts/ue427/performance/build_capture_probe.py capture_query `
  --engine-root 'D:/UE_4.27' `
  --compile-response 'C:/Build/Module.Example.cpp.obj.response' `
  --link-response 'C:/Build/UE4Editor-Example.dll.response'
```

| 探针 | 导出 |
| --- | --- |
| `capture_query` | `IsStatsCaptureActive()` 与 `IsAutomationTestActive()` 查询当前原生状态，`int` 返回 0 或 1。 |
| `engine_state` | `FrameEngineSmooth()`、`FrameEngineForceDisableSmooth()`、`FrameEngineFixed()` 返回布尔设置的 `int`。`FrameEngineUpper()` 和 `FrameEngineLower()` 返回平滑帧率的 `float` 界限。未初始化或无界限时返回 -1。 |
| `frame_capture` | `FrameCsvState()` 的 bit 0 表示录制，bit 1 表示写文件。`FrameCsvStart(folder, file)` 接收两个宽字符路径，`FrameCsvStop()` 请求停止。两者返回 `void`，调用方需确认状态以及原生日志与 CSV 完整性。 |

同一进程已有 CSV 采集或写文件时，等待现有所有者完成。安排采样时先确定工作负载、输出位置与进程归属，采集期间只停止本次发起的录制。现有桥的 `ue427_play` 与 `ue427_inspect_runtime` 可管理 PIE / Automation 及读取有界日志。

[standalone_session.py](standalone_session.py) 封装 Windows 的独立游戏进程。项目调用方提供 `engine`、`project`、已有 `output` 目录和地图包名 `map_path`，可指定宽、高和 `session_prefix`。UE4.27 的 PythonScriptPlugin 须允许项目的回环远程执行。`start()` 从新出现的节点中核对项目根、PID、游戏身份及目标地图是否驻留。调用方在 `finally` 中调用 `close()`，检查退出码与清理结果，并在所属进程退出后恢复本轮的源码切换。项目玩法准备、CSV 采集与证据合同仍由调用方负责。

WiiSport 保留 `standalone_session.py`、`build_capture_probe.py`、`native_capture_query.cpp` 和 `native_frame_capture.cpp` 的字节同步副本，以在单独检出游戏时使用。
