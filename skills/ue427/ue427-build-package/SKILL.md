---
name: ue427-build-package
description: UE4.27 的 UBT、UHT、Live Coding、Cook、UAT、Gradle 或打包部署失败时，从完整命令与日志定位首个因果错误，核对环境与最小复验命令，在获准范围内验证修复。打包成功后的运行 Crash 交 ue427-diagnose；已定位的模块边界迁移交 ue427-system-change；桥接插件部署问题交 ue427-bridge。
---

# 从首错定位构建阶段

DSH 用原生工具，其他宿主用同名 MCP 工具。 [MCP 指南](../../../docs/mcp.md)

优先通过 `ue427_build`（`check` / `plan` / `compile` / `diagnose_log`）完成 UE4.27 静态预检、受控构建与结构化首错诊断；绝不静默回退 Hot Reload。

核对 Android 或 iOS 设备档案、或压缩已签名 APK 时，使用 [平台独立工具](../../../docs/workflows/ue427-toolkit.md#平台)。

## 输入

从完整原始命令、Target/平台/配置、引擎位置、失败日志路径与首错上下文开始。缺日志时保留该缺口，先从现有脚本和配置确定命令，不能猜一个 UAT 参数组合。

## 步骤

1. 按日志精确区分阶段：UHT（反射头解析）、UBT（模块依赖与 C++ 编译链接）、Cook、Stage、Pak、Gradle、Deploy，不要把模块依赖错误笼统标为“UHT/UBT”。指出第一条具有因果信息的错误及其前后文，后续退出码只作结果。Editor 成功不能证明 Shipping 依赖或 Cook 内容正确。
2. 读取当前 checkout 的 Target.cs、Build.cs、`.uproject`、相关 `.uplugin` 与平台配置；核对引擎 `Build.version` 和实际路径（不要盲信注册表路径）。
3. 用本项目已存在的构建脚本/历史命令和当前 `Engine/Build/BatchFiles/Build.bat`、`RunUAT.bat` 确认最小复验。输出可复制命令、cwd、前置 SDK/签名条件与预计写入目录。
4. 查 [4.27 模块和 Editor 宏参考](../../../docs/workflows/ue427-reference.md)。若首错证明 Runtime 引入 Editor 依赖或公开接口 Cook 失败，转交 `ue427-system-change`；若属于本地桥接插件编译/部署问题，转交 `ue427-bridge`。
5. 在业务任务明确允许构建且输出位置可写时，串行运行最窄复验（构建期间冻结源码与文档）；否则只提供命令并标“未运行”。不要用一次 Editor 构建代替 Shipping 验收。

## 完成与停止

阶段、首错和环境已确认，修复有对应目标复验才标解决。日志或 SDK 缺失时交付范围明确的诊断和下一操作，保留未验证。

## 相邻反例

打包已成功但运行 Crash，交 `ue427-diagnose` 并带运行日志；不是重跑所有打包阶段。
