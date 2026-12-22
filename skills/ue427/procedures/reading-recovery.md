# 读取能力缺口恢复

能力或配置不可用时报 configuration gap，编译与部署须分别授权。

当 `ue427_read` 无法回答当前问题、配方缺少事实或缺少匹配查询时：

1. 保留断点（`task`、`question`、`missing_facts`、已有 `source` 与原 `allowed_io`），不丢失业务验收条件。
2. 优先分类为：参数/选择器错误（修正后重查）、预算不足（对同一 `source` 离线翻页或缩小字段集）、已有配方可覆盖（改用精确配方名）、新查询/基础设施缺口（在原授权范围内做最小扩展并验证），或明确禁用路径（如 Registry/StaticMesh 实时读取，不得绕过禁用分支）。
3. 缺少查询 DLL 时，用 `ue427_read` 的 `validate_query` 和原读取参数离线核对宿主清单与产物。若只需蓝图结构，可单独授权读取 `blueprint.structure`，它可能加载资产。缺查询本身不要求更新桥或重启编辑器。
4. 有 Agent Playbook 源码仓库时，按 `recovery.preparation.repositoryPreview` 预览独立查询计划，核对 `queryHash` 和桥版本。在已有构建授权内追加 `--build --engine-root <引擎绝对路径>` 生成候选。独立 MCP 包可直接使用已有候选。
5. 若 `preflight` 的 `report.query_trust.version` 为 `ue427-session-query-v2`，在原实时 `ue427_read` 参数加入 `queryCandidate`，值取构建输出 `evidence` 的绝对路径。由宿主在首次加载或替换时确认一次，同一次调用完成暂存、校验和读取。后续省略此参数。不要另行索要口头确认或要求输入控制台命令。拒绝、取消或超时后停止。配置了 `UE427_MANIFEST` 时只用静态清单。
6. 取得缺失事实后携带来源与 limitations 返回原任务。缺口未补齐前原业务任务保持未完成。跨会话恢复时重新握手、重读目标，禁止自动重放写入。
