---
name: ue427-bridge
description: UE4.27 原生桥缺失、过旧、版本不匹配或副本冲突，或明确需要检查、预检、准备、部署和验证桥接安装时使用。通过 ue427_bridge 按 action 独立授权维护，区分磁盘部署与 Editor 实际加载。日常资产读取与编辑交 ue427-develop；UBT/Cook/打包首错交 ue427-build-package。
---

# 维护 UE4.27 原生桥接

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_bridge`；工具缺失或服务未就绪时先按 `ue427-mcp` 技能排查。

通过 `ue427_bridge` 执行桥接状态检查与维护。按原任务授权和宿主审批逐项执行；状态检查（`status` / `preflight` / `check` / `verify`）绝不扩大构建、关闭编辑器或部署（`prepare` / `deploy`）的授权。

## 步骤

1. 确定项目的绝对 `.uproject` 路径。需要运行态握手时调用 `ue427_bridge`（`action: "preflight"` 或 `"status"`）；需要本地安装诊断时调用 `action: "check"`。
2. `check` 返回 `deployment: "not_needed"` 时直接握手。用 `preflight` 或 `verify` 诊断版本差异。旧桥不支持实时操作，历史缓存不能代替当前构建。
3. 需要新能力且获得明确写授权与宿主审批后，可在用户继续编辑时调用 `prepare` 构建缓存。`deployment: "deferred"` 时保留任务断点，继续其他工作。等待相关编辑器自然退出后重新 `check`，再单独授权 `deploy`。只读授权只返回诊断与恢复动作。
4. 部署后核对磁盘，再在新编辑器会话中调用 `verify`。取得 `live_verified` 后重新读取目标与脏状态再恢复任务。若为 `live_version_mismatch`，核对实际加载路径和版本。

## 规则

- 普通读取与 `status` / `preflight` / `check` 只检查桥接与冲突，从不自动 `prepare` 或 `deploy`。
- 桥接缺失、过旧、不匹配或存在冲突副本时如实返回维护状态，不伪装成成功。
- 用 `editorScope` 判断部署阻塞。同一引擎、同一项目及归属不明的进程会阻止替换。不要要求用户关闭已确认无关的编辑器，也不主动关闭任何编辑器。
- `deploy` 先备份再替换 `<engineRoot>/Engine/Plugins/UE427EditorBridge`，同一引擎下所有项目共享该插件。
- 磁盘已部署不等于编辑器已加载；更新 JavaScript 不会更新原生 DLL。
- 新查询的授权能力以 `preflight` 的 `report.query_trust.version` 为准。支持 `ue427-session-query-v2` 时按 `ue427-develop` 在首次读取时由宿主确认一次，新增查询无需重启。旧桥待编辑器自然退出后再升级。用户可在 Editor 控制台用 `UE427.Query.Revoke <查询摘要>` 撤销单项，或用 `UE427.Query.Revoke all` 清空本会话授权。
- 新动作需要 `preflight` 返回 `report.action_trust.version = ue427-session-action-v1`。用 `report.action_trust.pins` 核对生效版本。编辑器控制台 `UE427.Action.Revoke <slot>` 撤销单项，`UE427.Action.Revoke all` 撤销全部动作。查询授权独立。
- 不联网下载未知二进制，也不做定时后台更新。

## 完成标准

检查任务取得明确的安装/运行诊断；安装或升级任务取得 `live_verified`。失败时保留错误码与恢复步骤，并明确尚未完成的维护。
