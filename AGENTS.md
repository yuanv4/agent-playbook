# Agent Playbook

核心目标：将跨项目、跨宿主可复用的工作方法沉淀为可独立订阅的技能（`skills/`），并将高频强边界操作工程化为独立分发的工具服务（当前为 `tools/ue427/`）。详细布局与 MCP 使用见 [README.md](README.md) 与 [tools/ue427/docs/mcp.md](tools/ue427/docs/mcp.md)。

## 决策边界

- **宿主无关与独立交付**：`skills/` 与 `tools/` 不得耦合特定宿主或同步工具。
- **Fail-closed 与安全边界**：离线能力不依赖 Editor/子进程；实时访问须显式启用 `UE427_IPC=1`。加载、副作用操作及动态原生代码执行由宿主前置审批，MCP 服务通过工具拆分、参数约束和 `ToolAnnotations` 声明执行范围；保留原生模块信任/grant 校验，编辑与保存分离，结果不明时禁止自动重放。
- **护栏优先于散文**：可机械检查的约束优先下沉到 [lint-invariants.mjs](scripts/lint-invariants.mjs)、Schema 或测试，不在文档重复规则。

技能平铺在 `skills/<name>/`。UE4.27 仅公开 [ue427](skills/ue427/SKILL.md)，工具用语义化恢复契约。业务差异留在项目的 `.agents/playbooks/ue427/`，按[项目覆写](skills/README.md#项目覆写)校验，禁止放宽保护步骤。

## 维护与验证

- 增删或改名技能同步更新 [catalog.mjs](skills/catalog.mjs) 与 [skills/README.md](skills/README.md)；外部精选技能在 [upstream-skills.json](skills/upstream-skills.json) 锁定 commit SHA，通过每日同步 PR 更新，不直接复制进 `main`。独立 UE4.27 MCP 产物与聚合技能均仅在 CI 与测试期间构建于临时目录并自动发布到 `release` 分支（不写入仓库内）。
- 变更后按影响范围运行：`npm run check`、`npm run check:package`、Python 回归（`python -B -m unittest discover -s tests/ue427/audio` / `tests/ue427/platform`）与 `git diff --check`。
