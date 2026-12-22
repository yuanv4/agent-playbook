# Agent Skills

技能平铺在 `skills/<name>/`，分组仅用于导航。按下表选择技能，安装或同步 `SKILL.md` 所在的整个目录。例如要巡检文档，引入 `skills/doc-gardening/` 即可。同步时保留子目录，无需导出。

## 目录约定

- 新增或改名时，同步更新 [catalog.mjs](catalog.mjs) 和下方索引。
- `SKILL.md` 和 `references/` 的相对链接只指向本技能目录内的文件，确保单独同步后仍可用。
- 手动触发技能（`disable-model-invocation: true`）在源码中静态维护 `agents/openai.yaml`（`allow_implicit_invocation: false`），供支持的宿主直接识别。
- 评测夹具放在技能目录的 `evals/` 子目录中，不影响运行时加载。

## 分类与技能清单

### `ue427/`（UE4.27 专项工作流，配套独立 MCP 服务）

使用 `ue427_*` 工具前，先[注册服务](../tools/ue427/docs/mcp.md#注册服务)并[离线自检](../tools/ue427/docs/mcp.md#离线使用)。

只订阅 [ue427](ue427/SKILL.md) 整个目录。入口按需加载 playbooks/ 下的[开发](ue427/playbooks/develop.md)、[系统变更](ue427/playbooks/system-change.md)、[诊断](ue427/playbooks/diagnose.md)或[打包](ue427/playbooks/build-package.md)。procedures/ 收纳[桥维护](ue427/procedures/mcp-and-bridge.md)、读取恢复、原生动作和[跨阶段检查点](ue427/procedures/checkpoint-resume.md)，references/ 共享事实与工具说明。

#### 项目覆写

业务仓在 `<project-root>/.agents/playbooks/ue427/` 放可选的 `project.yaml` 和 Markdown 补丁。在技能目录运行 [校验器](ue427/scripts/check-playbooks.mjs)，无需安装依赖。

```sh
node scripts/check-playbooks.mjs
node scripts/check-playbooks.mjs <project-root>
node scripts/check-playbooks.mjs <project-root> --show
```

从其他目录调用时可加 `--skill-dir <技能目录>`。配置仅接受 version、project、engine_root、uproject、targets、modules、conventions、verification、performance_thresholds、restrictions。使用两空格缩进的映射、标量或简单标量列表，注释独占一行。例如 `targets: [Game, GameServer]`。不支持别名、标签、命令替换或空值。

示例补丁 `hud.md` 直接继承内置剧本，id 唯一，id 和 when 均可省略。

```markdown
---
id: hud
extends: ue427.develop
when: 修改 HUD
---
## Before: verify
记录目标分辨率与 DPI。

## After: verify
对照验收清单复核按钮焦点。
```

同一锚点按文件名和文内顺序合并。仅非保护步骤允许一次 `## Replace: context`。受保护步骤只可 Before / After 补充或收紧。输出保留 when 条件供人工或代理判断，条件不匹配时忽略增量、替换回到 fallback 原文。校验器检查结构，执行前还须审查正文是否削弱安全边界。漂移、冲突或条件不明均停止报错。

### 通用技能

| 技能 | 说明 |
| --- | --- |
| [`doc-ablation`](doc-ablation/SKILL.md) | 精简 Agent 指令、下沉规则、制定裁剪策略并选组。仅 full 实验需另订阅 `skill-eval` |
| [`doc-gardening`](doc-gardening/SKILL.md) | 巡检仓库 Markdown 文档、导航与断链修复 |
| [`experience-capture`](experience-capture/SKILL.md) | 完成任务后仅提示已验证且值得复用的新经验，按用户选择沉淀 |
| [`file-hygiene`](file-hygiene/SKILL.md) | 临时文件与工作区洁净规范 |
| [`harmonyos-screen-events`](harmonyos-screen-events/SKILL.md) | 为 Cocos2d-x Lua 游戏补齐 HarmonyOS 息屏/亮屏事件链 |
| [`ops-compose`](ops-compose/SKILL.md) | Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维 |
| [`skill-eval`](skill-eval/SKILL.md) | 复跑技能用例、评估触发与行为、隔离实验和盲评评分卡 |

## 使用补充

### 复跑技能用例（`skill-eval`）

用 [`skill-eval`](skill-eval/SKILL.md) 复跑各技能的 `evals/evals.json`（例如 `/skill-eval doc-gardening 3` 在独立副本上验证文档修复），独立脚本用法见[用例与命令](skill-eval/references/cases.md)。文档精简的分组、阈值与[选组计算](doc-ablation/references/experiment.md)由 `doc-ablation` 维护，`skill-eval` 提供通用隔离实验与盲评方法；仓库 CI 校验用例、夹具和评分器，实际模型执行由宿主完成。

### 启用经验提示（`experience-capture`）

[`experience-capture`](experience-capture/SKILL.md) 在任务完成时筛选新经验，默认只提示，用户选择后再沉淀。技能订阅本身不保证宿主在收尾时主动调用；如需主动提示，可在宿主中配置以下全局指令：

> 完成有实质性发现的任务后，用 experience-capture 判断是否有已验证、可复用且尚未沉淀的经验。有则在交付结果后简短提示，无则省略。遵守用户指定的输出格式。

## 外部精选技能

以下为日常高频复用的外部技能精选。`main` 分支仅在 [upstream-skills.json](upstream-skills.json) 中锁定上游仓库、路径与 commit SHA（不直接复制源码）；每日定时工作流检测追踪路径变化后自动创建/更新滚动 PR，审查合入 `main` 后 CI 会将自研与精选外部技能平铺聚合发布到 `release` 分支的 `skills/` 目录，供下游单一分支订阅。若需长期私有改造或纳入本仓评测，再转入 `skills/` 并从锁定清单移除。

### [`backnotprop/pstack`](https://github.com/backnotprop/pstack)

配套依赖列区分上游硬依赖与独立可用项（可选互补仅供参考），本仓技能均可独立运行。

| 技能 | 选用场景 | 配套依赖 |
| --- | --- | --- |
| `architect` | 编码前推演模块边界、类型签名与状态归属，比较方案后再落地 | `arena`（上游依赖）；可选互补：`statechart` |
| `how` | 追踪代码路径、调用链与层级归属，回答“某机制如何工作” | 独立可用 |
| `why` | 从提交历史与讨论记录追溯设计动机、权衡与回归引入点 | 独立可用 |
| `tdd` | 在测试路径清晰且成本低时，先写失败复现测试再修复验证 | 独立可用 |
| `benchmark-checklist` | 报告或依据性能数据前，核查瓶颈、可重复性与测试有效性 | 独立可用 |
| `typescript-best-practices` | 读写 TypeScript 时的类型收窄与安全实践 | 建议先遵循 `principle-type-system-discipline` |
| `correct` | 将反复被纠正的 Agent 失误固化为架构、类型、lint 或测试约束 | 独立可用（可选互补：`principle-encode-lessons-in-structure`） |
| `figure-it-out` | 面对无现成剧本的复杂或长周期任务，先设计分阶段假设验证工作流 | 独立可用 |
| `show-me-your-work` | 长周期或无人值守任务中维护单一 TSV 决策与证据轨迹 | 独立可用 |
| `principle-boundary-discipline` | 在系统边界集中做校验与解析，内部信任领域类型并保持核心逻辑纯函数化 | 独立可用 |
| `principle-type-system-discipline` | 用类型系统消除非法状态、区分语义原语并穷举分支 | 独立可用 |
| `arena` | 对比候选设计与取舍 | 独立可用 |
| `statechart` | 画出状态、事件和转换 | 独立可用 |
| `blast-radius` | 核对改动波及的消费者 | `arena`、`how`、`why`、`unslop`（上游依赖） |
| `create-verification-skill` | 建立可重复的验证流程 | `maintain-verification-skill`（上游配对）；可选互补：`principle-prove-it-works` |
| `maintain-verification-skill` | 在行为变化后维护验证流程 | `create-verification-skill`（上游配对） |
| `interrogate` | 对代码或方案做跨模型/子代理对抗式审查，仅保留带真实运行实锤的问题 | 独立可用 |
| `unslop` | 清理冗余表达 | 独立可用 |
| `in-your-own-words` | 用自己的话复述理解 | 独立可用 |
| `principle-encode-lessons-in-structure` | 把经验转成结构约束 | 独立可用 |
| `principle-prove-it-works` | 用可复验证据证明行为 | 独立可用 |

### [`mattpocock/skills`](https://github.com/mattpocock/skills)

| 技能 | 选用场景 |
| --- | --- |
| `grilling` / `grill-me` | 分轮追问设计树与边界决策，在动手前充分压测方案 |
| `codebase-design` | 以“深模块（deep modules）”原则划分接口、接缝与可测性 |
| `domain-modeling` | 提炼项目统一语言，持续沉淀 `GLOSSARY.md` 与 ADR |
| `diagnosing-bugs` | 复杂缺陷与性能回退的结构化排查循环（先建复现反馈环，再做假设验证） |
| `handoff` | 将当前会话压缩为系统临时目录中的交接文档，便于新会话无缝续作 |
