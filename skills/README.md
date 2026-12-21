# Agent Skills

按下表选择技能，订阅 `SKILL.md` 所在的整个目录。例如要巡检文档，向 Magpie 提供 `skills/custom/doc-gardening/`。同步时保留子目录，无需导出。

## 目录约定

- 新增或改名时，同步更新 [catalog.mjs](catalog.mjs) 和下方索引。
- `SKILL.md` 和 `references/` 的相对链接只指向本技能目录内的文件，确保单独同步后仍可用。
- 手动触发技能（`disable-model-invocation: true`）在源码中静态维护 `agents/openai.yaml`（`allow_implicit_invocation: false`），确保 Codex 等宿主直接识别。
- 评测夹具放在技能目录的 `evals/` 子目录中，不影响运行时加载。

## 分类与技能清单

### `ue427/`（UE4.27 专项工作流，配套独立 MCP 服务）

使用 `ue427_*` 工具前，先[注册服务](../docs/mcp.md#注册服务)并[离线自检](../docs/mcp.md#离线使用)。

| 技能 | 说明 |
| --- | --- |
| [`ue427-mcp`](ue427/ue427-mcp/SKILL.md) | 注册、检查与排查本地 UE4.27 stdio MCP 服务 |
| [`ue427-bridge`](ue427/ue427-bridge/SKILL.md) | 检查、预检、准备、部署与验证 Editor 原生桥 |
| [`ue427-develop`](ue427/ue427-develop/SKILL.md) | UE4.27 资产搜索、读取、CAS 批量编辑与运行态验证闭环 |
| [`ue427-system-change`](ue427/ue427-system-change/SKILL.md) | 拆分 Runtime 模块、迁移系统边界与网络/反射契约 |
| [`ue427-diagnose`](ue427/ue427-diagnose/SKILL.md) | 定位运行态 Crash、异步回调异常与离线性能证据核验 |
| [`ue427-build-package`](ue427/ue427-build-package/SKILL.md) | 定位 UHT/UBT/Cook/UAT/Gradle 首错与最小复验 |

### `custom/`（个人自制技能）

| 技能 | 说明 |
| --- | --- |
| [`doc-ablation`](custom/doc-ablation/SKILL.md) | 精简 Agent 指令文档、下沉规则与隔离消融评估 |
| [`doc-gardening`](custom/doc-gardening/SKILL.md) | 巡检仓库 Markdown 文档、导航与断链修复 |
| [`dsh-grill-me`](custom/dsh-grill-me/SKILL.md) | 手动命令：通过 DSH 问题卡片追问需求与澄清设计（需环境中另行提供 `grilling` 与 `domain-modeling`） |
| [`dsh-handoff`](custom/dsh-handoff/SKILL.md) | 手动命令：生成会话交接文档与可粘贴的续作提示词（可选配合已安装的 `handoff`） |
| [`file-hygiene`](custom/file-hygiene/SKILL.md) | 临时文件与工作区洁净规范 |
| [`harmonyos-screen-events`](custom/harmonyos-screen-events/SKILL.md) | 为 Cocos2d-x Lua 游戏补齐 HarmonyOS 息屏/亮屏事件链 |
| [`ops-compose`](custom/ops-compose/SKILL.md) | Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维 |
