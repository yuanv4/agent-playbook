# Agent Skills

按下表选择技能，安装或同步 `SKILL.md` 所在的整个目录。例如要巡检文档，引入 `skills/custom/doc-gardening/` 即可。同步时保留子目录，无需导出。

## 目录约定

- 新增或改名时，同步更新 [catalog.mjs](catalog.mjs) 和下方索引。
- `SKILL.md` 和 `references/` 的相对链接只指向本技能目录内的文件，确保单独同步后仍可用。
- 手动触发技能（`disable-model-invocation: true`）在源码中静态维护 `agents/openai.yaml`（`allow_implicit_invocation: false`），供支持的宿主直接识别。
- 评测夹具放在技能目录的 `evals/` 子目录中，不影响运行时加载。

## 分类与技能清单

### `ue427/`（UE4.27 专项工作流，配套独立 MCP 服务）

使用 `ue427_*` 工具前，先[注册服务](../tools/ue427/docs/mcp.md#注册服务)并[离线自检](../tools/ue427/docs/mcp.md#离线使用)。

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
| [`doc-ablation`](custom/doc-ablation/SKILL.md) | 精简 Agent 指令、下沉规则、制定裁剪策略并选组。仅 full 实验需另订阅 `skill-eval` |
| [`doc-gardening`](custom/doc-gardening/SKILL.md) | 巡检仓库 Markdown 文档、导航与断链修复 |
| [`experience-capture`](custom/experience-capture/SKILL.md) | 完成任务后仅提示已验证且值得复用的新经验，按用户选择沉淀 |
| [`file-hygiene`](custom/file-hygiene/SKILL.md) | 临时文件与工作区洁净规范 |
| [`harmonyos-screen-events`](custom/harmonyos-screen-events/SKILL.md) | 为 Cocos2d-x Lua 游戏补齐 HarmonyOS 息屏/亮屏事件链 |
| [`ops-compose`](custom/ops-compose/SKILL.md) | Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维 |
| [`skill-eval`](custom/skill-eval/SKILL.md) | 复跑技能用例、评估触发与行为、隔离实验和盲评评分卡 |

## 使用补充

### 复跑技能用例（`skill-eval`）

用 [`skill-eval`](custom/skill-eval/SKILL.md) 复跑各技能的 `evals/evals.json`（例如 `/skill-eval doc-gardening 3` 在独立副本上验证文档修复），独立脚本用法见[用例与命令](custom/skill-eval/references/cases.md)。文档精简的分组、阈值与[选组计算](custom/doc-ablation/references/experiment.md)由 `doc-ablation` 维护，`skill-eval` 提供通用隔离实验与盲评方法；仓库 CI 校验用例、夹具和评分器，实际模型执行由宿主完成。

### 启用经验提示（`experience-capture`）

[`experience-capture`](custom/experience-capture/SKILL.md) 在任务完成时筛选新经验，默认只提示，用户选择后再沉淀。技能订阅本身不保证宿主在收尾时主动调用；如需主动提示，可在宿主中配置以下全局指令：

> 完成有实质性发现的任务后，用 experience-capture 判断是否有已验证、可复用且尚未沉淀的经验。有则在交付结果后简短提示，无则省略。遵守用户指定的输出格式。

## 外部精选技能

以下为日常高频复用的外部技能精选，源码保留在上游仓库按需引入，不直接复制到本仓；仅在需要长期私有改造或纳入本仓评测时再转入 `skills/custom/`。

### [`backnotprop/pstack`](https://github.com/backnotprop/pstack)

| 技能 | 选用场景 |
| --- | --- |
| `architect` | 编码前推演模块边界、类型签名与状态归属，比较方案后再落地 |
| `how` | 追踪代码路径、调用链与层级归属，回答“某机制如何工作” |
| `why` | 从提交历史与讨论记录追溯设计动机、权衡与回归引入点 |
| `tdd` | 在测试路径清晰且成本低时，先写失败复现测试再修复验证 |
| `benchmark-checklist` | 报告或依据性能数据前，核查瓶颈、可重复性与测试有效性 |
| `typescript-best-practices` | 读写 TypeScript 时的类型收窄与安全实践（先遵循 `principle-type-system-discipline`） |
| `correct` | 将反复被纠正的 Agent 失误固化为架构、类型、lint 或测试约束 |
| `figure-it-out` | 面对无现成剧本的复杂或长周期任务，先设计分阶段假设验证工作流 |
| `show-me-your-work` | 长周期或无人值守任务中维护单一 TSV 决策与证据轨迹 |
| `principle-boundary-discipline` | 在系统边界集中做校验与解析，内部信任领域类型并保持核心逻辑纯函数化 |
| `principle-type-system-discipline` | 用类型系统消除非法状态、区分语义原语并穷举分支 |

### [`mattpocock/skills`](https://github.com/mattpocock/skills)

| 技能 | 选用场景 |
| --- | --- |
| `grilling` / `grill-me` | 分轮追问设计树与边界决策，在动手前充分压测方案 |
| `codebase-design` | 以“深模块（deep modules）”原则划分接口、接缝与可测性 |
| `domain-modeling` | 提炼项目统一语言，持续沉淀 `GLOSSARY.md` 与 ADR |
| `diagnosing-bugs` | 复杂缺陷与性能回退的结构化排查循环（先建复现反馈环，再做假设验证） |
| `handoff` | 将当前会话压缩为系统临时目录中的交接文档，便于新会话无缝续作 |
