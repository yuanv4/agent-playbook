# Agent Playbook

沉淀跨项目、跨宿主复用的工作方法与工程工具。详细布局与 MCP 使用见 [README.md](README.md) 与 [tools/ue427/docs/mcp.md](tools/ue427/docs/mcp.md)。

## 源码职责

- `skills/` 存放可独立复用的散技能（单项操作、通用方法与原则），成熟后可组合或沉淀到工作流。
- `workflows/` 存放基于 pstack playbooks 架构的自研工作流（承担任务路由、阶段推进与验收）；优先组合已有技能，领域专属步骤留在工作流内部。
- `tools/` 存放独立分发的工程工具（当前为 `tools/ue427/`），不耦合特定宿主或同步工具。

## 编排与交付边界

- **工作流编排**：需显式进入的持续工作模式用手动入口，独立任务保留自动技能；入口按目标选唯一主剧本，专项按需加载、完成后返回原阶段；主会话凭真实证据负责最终验收，子代理委派须显式传递不可放宽的安全边界且不得扩大授权。
- **独立交付与同级联动**：自研技能与工作流均保持单目录自包含，同级技能仅作可选增强，缺失时不得削弱核心流程、安全约束或验收标准。
- **统一发布**：`skills/`、`workflows/` 与 [upstream-skills.json](skills/upstream-skills.json) 共享全局唯一名称空间；增删、迁移或改名同步更新 [catalog.mjs](skills/catalog.mjs) 与 [skills/README.md](skills/README.md)。外部精选技能保持上游原样锁定，通过每日同步 PR 更新，不直接复制进 `main`。CI 仅在临时目录构建独立 MCP 包，并将自研技能、工作流与外部精选技能统一平铺发布到 `release` 分支的 `skills/`。

## UE4.27 安全边界

- 仅公开 [ue427](workflows/ue427/SKILL.md) 工作流，工具用语义化恢复契约；业务差异留在项目 `.agents/playbooks/ue427/`，按[项目覆写](skills/README.md#项目覆写)校验，禁止放宽保护步骤。
- 离线能力不依赖 Editor/子进程；实时访问须显式启用 `UE427_IPC=1`。加载、副作用操作及动态原生代码执行由宿主前置审批，MCP 服务通过工具拆分、参数约束和 `ToolAnnotations` 声明执行范围；保留原生模块信任/grant 校验，编辑与保存分离，结果不明时禁止自动重放。

## 维护与验证

- **护栏优先于散文**：可机械检查的约束优先下沉到 [check-repo.mjs](scripts/check-repo.mjs)、[check-invariants.mjs](tools/ue427/dev/check-invariants.mjs)、Schema 或测试，不在文档重复规则。
- 变更后按影响范围运行：`npm run check`、`npm run check:repo`、`npm run check:ue427`、`npm run build:plugin`、Python 回归（`python -B -m unittest discover -s tools/ue427/tests/audio` / `tools/ue427/tests/platform`）与 `git diff --check`。
