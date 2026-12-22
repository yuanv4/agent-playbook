# Agent Playbook

沉淀跨项目、跨宿主复用的工作方法与工程工具。详细布局与 MCP 使用见 [README.md](README.md) 与 [tools/ue427/docs/mcp.md](tools/ue427/docs/mcp.md)。

## 源码职责

- `skills/` 存放全部模式入口（`altair-mode`、`ue427`）、精炼原子技能与按需 `principle-*` 准则，均保持单目录自包含，由目录扫描自动发现并打包。
- `tools/` 存放独立分发的工程工具（当前为 `tools/ue427/`），不耦合特定宿主或同步工具。

## 编排与交付边界

- **工作流编排**：需显式进入的持续工作模式用手动入口，独立任务保留自动技能；入口按目标选唯一主剧本，专项按需加载、完成后返回原阶段；主会话凭真实证据负责最终验收，子代理委派须显式传递不可放宽的安全边界且不得扩大授权。
- **独立交付与同级联动**：自研技能与工作流均保持单目录自包含，同级技能仅作可选增强，缺失时不得削弱核心流程、安全约束或验收标准。
- **统一发布**：全部技能共享 `skills/` 唯一名称空间，增删或改名同步更新 [skills/README.md](skills/README.md)。上游方法论已彻底内化，完整 MIT 署名见 [THIRD-PARTY-LICENSES.txt](config/plugin/THIRD-PARTY-LICENSES.txt)。全仓通过单遍离线构建输出唯一 Agent Plugins 1.0.0 插件 `agent-playbook`，版本号在 [plugin.json](config/plugin/plugin.json) 手动维护，发布前由 [check-release-version.mjs](scripts/check-release-version.mjs) 执行同版本漂移与降级 fail-closed 拦截。

## UE4.27 安全边界

- 仅公开 [ue427](skills/ue427/SKILL.md) 领域快捷模式（`/altair-mode` 遇 UE 域任务经检查点切入，禁互相递归），工具用语义化恢复契约；业务差异留在项目 `.agents/playbooks/ue427/`，按[项目覆写](skills/README.md#项目覆写)校验，禁止放宽保护步骤。
- 离线能力不依赖 Editor/子进程；实时访问默认启用（设 `UE427_IPC=0` 可强制离线）。MCP 服务按个人自用分级声明 11 个自动放行工具（7 个只读/离线 + `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`）与 5 个前置审批高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）；保留原生模块信任/grant 校验，编辑与保存分离，结果不明时禁止自动重放。

## 维护与验证

- **护栏优先于散文**：可机械检查的约束优先下沉到 [check-repo.mjs](scripts/check-repo.mjs)、[check-invariants.mjs](tools/ue427/dev/check-invariants.mjs)、[check-release-version.mjs](scripts/check-release-version.mjs)、Schema 或测试，不在文档重复规则。
- 变更后按影响范围运行：`npm run check`、`npm run check:repo`、`npm run check:ue427`、`npm run build:plugin`、Python 回归（`python -B -m unittest discover -s tools/ue427/tests/audio` / `tools/ue427/tests/platform`）与 `git diff --check`。
