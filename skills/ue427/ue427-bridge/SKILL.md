---
name: ue427-bridge
description: UE4.27 原生桥缺失、过旧、版本不匹配或副本冲突，或明确需要检查、预检、准备、部署和验证桥接安装时使用。通过 ue427_bridge 按 action 独立授权维护，区分磁盘部署与 Editor 实际加载。日常资产读取与编辑交 ue427-develop；UBT/Cook/打包首错交 ue427-build-package。
---

# 维护 UE4.27 原生桥接

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_bridge`；工具缺失或服务未就绪时先按 `ue427-mcp` 技能排查。

通过 `ue427_bridge` 执行桥接状态检查与维护。按原任务授权和宿主审批逐项执行；状态检查（`status` / `preflight` / `check` / `verify`）绝不扩大构建、关闭编辑器或部署（`prepare` / `deploy`）的授权。

## 步骤

1. 确定项目的绝对 `.uproject` 路径。需要运行态握手时调用 `ue427_bridge`（`action: "preflight"` 或 `"status"`）；需要本地安装诊断时调用 `action: "check"`。
2. 按返回的 `outcome` 与 `nextAction` 决定下一步：`prepare` 仅在缓存目录构建，`deploy` 才替换引擎插件，`verify` 在编辑器重启后执行新握手。
3. 仅在获得明确写授权与宿主审批后显式调用 `prepare` 或 `deploy`。只有只读检查授权时，返回诊断与下一步恢复动作。
4. 部署并重启编辑器后，调用 `action: "verify"` 确认返回 `status: "live_verified"`；若为 `live_version_mismatch` 说明运行中的编辑器仍加载旧 DLL。

## 规则

- 普通读取与 `status` / `preflight` / `check` 只检查桥接与冲突，从不自动 `prepare` 或 `deploy`。
- 桥接缺失、过旧、不匹配或存在冲突副本时如实返回维护状态，不伪装成成功。
- `deploy` 前必须关闭全部关联的 UE4Editor 进程；检测到运行中的编辑器将被拒绝部署。
- `deploy` 先备份再替换 `<engineRoot>/Engine/Plugins/UE427EditorBridge`，同一引擎下所有项目共享该插件。
- 磁盘已部署不等于编辑器已加载；更新 JavaScript 不会更新原生 DLL。
- 不联网下载未知二进制，也不做定时后台更新。

## 完成标准

检查任务取得明确的安装/运行诊断；安装或升级任务取得 `live_verified`。失败时保留错误码与恢复步骤，并明确尚未完成的维护。
