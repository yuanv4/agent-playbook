---
name: ue427-develop
description: UE4.27 日常开发闭环（资产搜索、蓝图/UMG/数据/材质/Actor 读取与批量编辑、日志/编译诊断/PIE/Automation/截图运行验证及可选编辑器内 Python）。常规读取、编辑与编译诊断直调 ue427_* MCP 工具，并在读取能力缺口时保留断点与授权按最小扩展恢复。系统边界或网络权威变更交 ue427-system-change；未知 Crash 或性能证据分析交 ue427-diagnose；UBT/Cook/打包首错交 ue427-build-package；桥接安装或版本不匹配交 ue427-bridge。
---

# UE4.27 开发闭环

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_*` 工具；工具缺失或服务未就绪时先按 `ue427-mcp` 技能排查，结果不明时用 `ue427_lookup` 回查。

## 工具分工

| 工具 | 用途 | 关键边界 |
| --- | --- | --- |
| `ue427_bridge` | `status` / `preflight` / `check` / `verify` / `prepare` / `deploy` | 按 action 独立授权，状态检查不授权部署 |
| `ue427_search` | `assets`（AssetRegistry 索引）、`graph`（蓝图节点调色板）、`inventory`（离线清单） | 目录查询不加载资产；`graph` 可能加载目标与依赖 |
| `ue427_read` | 蓝图、UMG、`blueprint.structure`、`data.structure`、`material.structure`、World、Niagara 与离线回执展开 | 加载为显式标注副作用；Registry/StaticMesh 实时读取保持禁用 |
| `ue427_edit` | `create_blueprint`、`batch`、`data_batch`、`material_batch`、`actor_batch`（含 spawn/delete）、`save` | 顺序单撤销组，不默认保存；`save` 需显式 `packages[]` 且禁 PIE |
| `ue427_inspect_runtime` | `logs`、`state`（含 `dirty_packages` 与编译诊断）、`screenshot`（落盘返回路径） | 不隐式编译或启 PIE；`-NullRHI` 拒绝截图 |
| `ue427_build` | `plan`、`check`（UE4.27 静态预检）、`compile`（UBT/Live Coding）、`diagnose_log` | 单并发锁；禁静默 Hot Reload；关重开 Editor 需显式传参 |
| `ue427_play` | `pie_start` / `pie_status` / `pie_stop`、`automation_list` / `automation_run` / `automation_status` / `automation_stop` | 仅停止桥接自有 PIE，尊重用户已有 PIE；取消不误报已停止 |
| `ue427_python` | 编辑器内 Python，如 [SoundWave 导入与校验](references/audio-soundwave.md) | 无沙箱。核对写入范围，PIE 期间禁用，撤销组不保证回滚 |

## 步骤

1. **握手与定位**：先通过 `ue427_bridge`（`action: "preflight"` 或 `"status"`）取得当前 `session` 与能力集；若桥接缺失、过旧或存在多副本冲突，转交 `ue427-bridge`。
2. **定向观察**：用 `ue427_search` 定位资产或图节点，用 `ue427_read` 读取最新结构与期望值；已有历史回执时直接传 `source` 做离线筛选与分页，不重复请求编辑器。
3. **最小批量修改**：用 `ue427_edit` 提交带精确期望值（CAS）的最小编辑批次。蓝图批次默认编译、不默认保存；Data/Material/Actor 批次按单撤销组执行并在回执中核对 `end_boundary`。
4. **运行态验证**：修改完成后用 `ue427_inspect_runtime`（`logs` / `state` / 必要时 `screenshot`）与 `ue427_play`（自有 PIE 或 Automation）验证实际运行行为，不以“编译通过”替代行为验收。
5. **公开反射契约核对**：若修改 C++ `UPROPERTY` / `UFUNCTION` / 结构体签名，先盘点受影响蓝图与数据表消费者，必要时移交 `ue427-system-change`。

## 读取能力缺口恢复（原 query-gap 必要规则）

当 `ue427_read` 无法回答当前问题、配方缺少事实或缺少匹配查询时：

1. 保留断点（`task`、`question`、`missing_facts`、已有 `source` 与原 `allowed_io`），不丢失业务验收条件。
2. 优先分类为：参数/选择器错误（修正后重查）、预算不足（对同一 `source` 离线翻页或缩小字段集）、已有配方可覆盖（改用精确配方名）、新查询/基础设施缺口（在原授权范围内做最小扩展并验证），或明确禁用路径（如 Registry/StaticMesh 实时读取，不得绕过禁用分支）。
3. 取得缺失事实后携带来源与 limitations 返回原任务；缺口未补齐前原业务任务保持未完成。

## 完成标准

同一开发目标完成“最新观察 → 最小编辑 → 日志/诊断/PIE 或 Automation 行为验证”，且回执无未解释失败、无遗留桥接自有 PIE，方可声明完成。
