---
name: ue427
description: UE4.27 项目开发、资产与蓝图编辑、UMG、PIE 验证、Runtime 模块与 RPC 权威迁移、Crash 和性能 CSV 诊断、UBT/Cook/Shipping 打包、stdio MCP 注册与 Editor 原生桥维护。按目标选择剧本，保留原授权与验收条件。
---

# UE4.27 工作入口

离线优先，离线能力不依赖 Editor 或子进程。所有宿主通过同一 MCP 服务调用工具。实时访问、加载与副作用须显式确认，编辑与保存分开确认。禁止静默 Hot Reload。审批拒绝、取消或超时即停，不换渠道重试；只读参数或选择器错误可修正参数后重查。结果不明时保留项目、会话、requestId、receiptPath 和 recovery，用 `ue427_lookup` 回查，禁止自动重放。

执行前检查目标项目 `.agents/playbooks/ue427/`。若存在，从本技能目录运行 [scripts/check-playbooks.mjs](scripts/check-playbooks.mjs)，命令为 `node scripts/check-playbooks.mjs <project-root> --show`。显式读取 `project.yaml`（若有）与对应剧本的 `*.md` 补丁，按文件名和文内顺序仅应用条件匹配项。`when` 只供判断，绝不执行。条件不匹配的 Replace 使用 fallback 原文。补丁只能补充或收紧，不能覆盖受保护步骤或扩大权限。无法解析、条件不明、违反安全规则或冲突时停止并报错。

## 按目标选择

| 入口 | 适用任务 | 相邻反例与接力 |
| --- | --- | --- |
| [日常开发](playbooks/develop.md) | HUD、数据、材质、Actor 和行为验证 | RPC 权威迁移转系统变更，未知故障转诊断 |
| [系统变更](playbooks/system-change.md) | Runtime 拆分、状态流与反射契约 | 局部改值走开发，未知构建首错先走打包 |
| [运行诊断](playbooks/diagnose.md) | Crash、异步异常、性能 CSV | Cook 失败转打包，定位后转开发或系统变更 |
| [构建打包](playbooks/build-package.md) | UHT、UBT、Live Coding、UAT、Gradle | 包后闪退转诊断，依赖泄漏转系统变更 |

纯 MCP 注册排查、工具缺失、通信失败或桥维护直达 [MCP 与桥](procedures/mcp-and-bridge.md)。切换阶段前保存[检查点](procedures/checkpoint-resume.md)，专项结束返回原阶段核对验收。

## 工具分工

| 工具 | 用途 | 关键边界 |
| --- | --- | --- |
| `ue427_bridge` | `status` / `preflight` / `check` / `verify` / `prepare` / `deploy` | 按 action 独立授权，状态检查不授权部署 |
| `ue427_search` | `assets`（AssetRegistry 索引）、`graph`（蓝图节点调色板）、`inventory`（离线清单） | 目录查询不加载资产；`graph` 可能加载目标与依赖 |
| `ue427_read` | 蓝图、UMG、`blueprint.structure`、`data.structure`、`material.structure`、World、Niagara 与离线回执展开 | 加载为显式标注副作用；Registry/StaticMesh 实时读取保持禁用 |
| `ue427_edit` | `create_blueprint`、`batch`、`data_batch`、`material_batch`、`actor_batch`（含 spawn/delete）、`save`、`native` | 顺序单撤销组，不默认保存；`save` 需显式 `packages[]` 且禁 PIE |
| `ue427_inspect_runtime` | `logs`、`state`（含 `dirty_packages` 与编译诊断）、`screenshot`（落盘返回路径） | 不隐式编译或启 PIE；`-NullRHI` 拒绝截图 |
| `ue427_build` | `plan`、`check`（UE4.27 静态预检）、`compile`（UBT/Live Coding）、`diagnose_log` | 单并发锁；禁静默 Hot Reload；关重开 Editor 需显式传参 |
| `ue427_play` | `pie_start` / `pie_status` / `pie_stop`、`automation_list` / `automation_run` / `automation_status` / `automation_stop`、`native` | 仅停止桥接自有 PIE，尊重用户已有 PIE；取消不误报已停止 |
| `ue427_python` | 编辑器内 Python，如 [SoundWave 导入与校验](references/audio-soundwave.md) | 无沙箱。核对写入范围，PIE 期间禁用，撤销组不保证回滚 |
