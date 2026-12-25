# 读取能力缺口恢复

能力或配置不可用时报 configuration gap，编译与部署须分别授权。

当 `ue427_read`（离线回执）或 `ue427_native`（`mode="query"`）无法回答当前问题、配方缺少事实或缺少匹配查询时：

1. 保留断点（`task`、`question`、`missing_facts`、已有 `source` 与原 `allowed_io`），不丢失业务验收条件。
2. 优先分类为：参数/选择器错误（修正后重查）、预算不足（对同一 `source` 用 `ue427_read` 离线翻页或缩小字段集）、已有配方可覆盖（改用精确配方名）、新查询/基础设施缺口（在原授权范围内做最小扩展并验证），或明确禁用路径（如 Registry/StaticMesh 实时读取，不得绕过禁用分支）。
3. 缺少查询 DLL 时，用 `ue427_read` 的 `validate_query` 离线核对宿主清单与产物。仅在允许实时访问和加载资产时，蓝图结构才可改用 `ue427_load`（`content="blueprint.structure"`），可能触发 PostLoad。仅限离线时停在能力缺口。缺查询本身不要求更新桥或重启编辑器。
4. 有 Altair Mode 源码仓库时，按 `recovery.preparation.repositoryPreview` 预览独立查询计划，核对 `queryHash` 和桥版本。获构建授权后追加 `--build --engine-root <引擎绝对路径>` 生成候选。独立 MCP 包可直接使用已有候选。
5. 若 `preflight` 的 `report.query_trust.version` 为 `ue427-session-query-v2`，经宿主审批调用 `ue427_native`（`mode="query"`）并传入 `queryCandidate`（构建输出 `evidence` 绝对路径）。同一次调用完成暂存、校验、写 grant 和读取；后续省略 `queryCandidate`。拒绝、取消或超时后停止。配置了 `UE427_MANIFEST` 时只用静态清单。
6. 取得缺失事实后携带来源与 limitations 返回原任务。缺口未补齐前原业务任务保持未完成。按[检查点](checkpoint-resume.md)恢复。离线时只核对现有证据，获准恢复实时访问后才重新握手、重读目标。禁止自动重放写入。
