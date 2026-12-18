# Agent Skills

本目录为统一管理的便携技能库，按一级分类目录组织，供 Magpie 或其他 Agent 宿主按单技能路径直接订阅和同步，无需导出脚本。

## 目录约定

- 每个技能位于 `skills/<category>/<skill-name>/`，以 `SKILL.md` 为入口。
- 技能目录保持自包含：正文和 `references/` 中的相对链接均解析到本技能目录内部，不假定技能位于仓库根目录。
- 手动触发技能（`disable-model-invocation: true`）在源码中静态维护 `agents/openai.yaml`（`allow_implicit_invocation: false`），确保 Codex 等宿主直接识别。
- 评测夹具放在技能目录的 `evals/` 子目录中，不影响运行时加载。

## 分类与技能清单

### `general/`（手动调用工程命令）

| 技能 | 说明 |
| --- | --- |
| [`architect`](general/architect/SKILL.md) | 比较设计，划分类型、接口与模块边界 |
| [`benchmark-checklist`](general/benchmark-checklist/SKILL.md) | 核对性能工作量、限制因素、测量条件与结论边界 |
| [`how`](general/how/SKILL.md) | 追踪数据与调用路径，定位模块职责 |
| [`swarm`](general/swarm/SKILL.md) | 组织大范围并行调查、复核与覆盖范围汇总 |
| [`tdd`](general/tdd/SKILL.md) | 用失败行为测试复现、修复并复验回归 |
| [`typescript-best-practices`](general/typescript-best-practices/SKILL.md) | 检查输入边界、组件状态与类型收窄 |
| [`why`](general/why/SKILL.md) | 从提交与历史证据追溯设计动机与回归引入点 |

### `workflows/`（通用工作流）

| 技能 | 说明 |
| --- | --- |
| [`doc-ablation`](workflows/doc-ablation/SKILL.md) | 精简 Agent 指令文档、下沉规则与隔离消融评估 |
| [`doc-gardening`](workflows/doc-gardening/SKILL.md) | 巡检仓库 Markdown 文档、导航与断链修复 |
| [`file-hygiene`](workflows/file-hygiene/SKILL.md) | 临时文件与工作区洁净规范 |

### `ue427/`（UE4.27 专项工作流，配套独立 MCP 服务）

| 技能 | 说明 |
| --- | --- |
| [`ue427-mcp`](ue427/ue427-mcp/SKILL.md) | 注册、检查与排查本地 UE4.27 stdio MCP 服务 |
| [`ue427-bridge`](ue427/ue427-bridge/SKILL.md) | 检查、预检、准备、部署与验证 Editor 原生桥 |
| [`ue427-develop`](ue427/ue427-develop/SKILL.md) | UE4.27 资产搜索、读取、CAS 批量编辑与运行态验证闭环 |
| [`ue427-system-change`](ue427/ue427-system-change/SKILL.md) | 拆分 Runtime 模块、迁移系统边界与网络/反射契约 |
| [`ue427-diagnose`](ue427/ue427-diagnose/SKILL.md) | 定位运行态 Crash、异步回调异常与离线性能证据核验 |
| [`ue427-build-package`](ue427/ue427-build-package/SKILL.md) | 定位 UHT/UBT/Cook/UAT/Gradle 首错与最小复验 |

### `dsh/`（DSH 专属手动命令）

| 技能 | 说明 |
| --- | --- |
| [`dsh-grill-me`](dsh/dsh-grill-me/SKILL.md) | 通过 DSH 问题卡片追问需求与澄清设计（需环境中另行提供 `grilling` 与 `domain-modeling`） |
| [`dsh-handoff`](dsh/dsh-handoff/SKILL.md) | 生成会话交接文档与可粘贴的续作提示词（可选配合已安装的 `handoff`） |

### `domain/`（特定领域技能）

| 技能 | 说明 |
| --- | --- |
| [`harmonyos-screen-events`](domain/harmonyos-screen-events/SKILL.md) | 为 Cocos2d-x Lua 游戏补齐 HarmonyOS 息屏/亮屏事件链 |
| [`ops-compose`](domain/ops-compose/SKILL.md) | Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维 |
