# Agent Skills

`main` 分支中，散技能存放在 `skills/<name>/`，基于 pstack playbooks 架构的自研工作流存放在 `workflows/<name>/`；CI 会将两者与锁定清单中的外部精选技能统一平铺发布到 `release` 分支的 `skills/` 目录供下游订阅。按下表选择技能或工作流，安装或同步 `SKILL.md` 所在的整个目录，保留子目录即可。

## 目录约定

- 新增、迁移或改名时，同步更新 [catalog.mjs](catalog.mjs) 和下方索引。
- `SKILL.md` 和 `references/` 的相对链接只指向本技能目录内的文件，确保单独同步后仍可用。
- 手动触发技能（`disable-model-invocation: true`）在源码中静态维护 `agents/openai.yaml`（`allow_implicit_invocation: false`），供支持的宿主直接识别。
- 评测夹具放在技能目录的 `evals/` 子目录中，不影响运行时加载。

## 分类与技能清单

### `ue427/`（UE4.27 专项工作流，配套独立 MCP 服务）

使用 `ue427_*` 工具前，先[注册服务](../tools/ue427/docs/mcp.md#注册服务)并[离线自检](../tools/ue427/docs/mcp.md#离线使用)。

只订阅 [ue427](../workflows/ue427/SKILL.md) 整个目录。`/ue427` 为手动触发模式入口（`disable-model-invocation: true`，附静态 `agents/openai.yaml` 与子代理接力规则 `worker.md`），目录内保持自包含，按需加载 playbooks/ 下的[开发](../workflows/ue427/playbooks/develop.md)、[系统变更](../workflows/ue427/playbooks/system-change.md)、[诊断](../workflows/ue427/playbooks/diagnose.md)或[打包](../workflows/ue427/playbooks/build-package.md)，并在同级存在 `../<name>/SKILL.md` 时可选联动通用技能与原则（单独订阅时自动降级独立完成）。procedures/ 收纳[桥维护](../workflows/ue427/procedures/mcp-and-bridge.md)、读取恢复、原生动作和[跨阶段检查点](../workflows/ue427/procedures/checkpoint-resume.md)，references/ 共享事实与工具说明。

#### 项目覆写

业务仓在 `<project-root>/.agents/playbooks/ue427/` 放可选的 `project.yaml` 和 Markdown 补丁。在技能目录运行 [校验器](../workflows/ue427/scripts/check-playbooks.mjs)，无需安装依赖。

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
| [`ops-compose`](ops-compose/SKILL.md) | Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维 |
| [`skill-eval`](skill-eval/SKILL.md) | 复跑技能用例、评估触发与行为、隔离实验和盲评评分卡 |
| [`worktree-cleanup`](worktree-cleanup/SKILL.md) | 安全检查并清理当前 Git worktree 及其本地分支 |

## 使用补充

### 复跑技能用例（`skill-eval`）

用 [`skill-eval`](skill-eval/SKILL.md) 复跑各技能的 `evals/evals.json`（例如 `/skill-eval doc-gardening 3` 在独立副本上验证文档修复），独立脚本用法见[用例与命令](skill-eval/references/cases.md)。文档精简的分组、阈值与[选组计算](doc-ablation/references/experiment.md)由 `doc-ablation` 维护，`skill-eval` 提供通用隔离实验与盲评方法；仓库 CI 校验用例、夹具和评分器，实际模型执行由宿主完成。

### 启用经验提示（`experience-capture`）

[`experience-capture`](experience-capture/SKILL.md) 在任务完成时筛选新经验，默认只提示，用户选择后再沉淀。技能订阅本身不保证宿主在收尾时主动调用；如需主动提示，可在宿主中配置以下全局指令：

> 完成有实质性发现的任务后，用 experience-capture 判断是否有已验证、可复用且尚未沉淀的经验。有则在交付结果后简短提示，无则省略。遵守用户指定的输出格式。

## 外部精选技能

以下为日常高频复用的外部技能精选。`main` 分支仅在 [upstream-skills.json](upstream-skills.json) 中锁定上游仓库、路径与 commit SHA（不直接复制源码）；每日定时工作流检测追踪路径变化后自动创建/更新滚动 PR，审查合入 `main` 后 CI 会将自研与精选外部技能平铺聚合发布到 `release` 分支的 `skills/` 目录，供下游单一分支订阅。若需长期私有改造或纳入本仓评测，再转入 `skills/` 并从锁定清单移除。

### [`backnotprop/pstack`](https://github.com/backnotprop/pstack)

以下精选的 45 个 pstack 技能全部带有 `disable-model-invocation: true`，平时不占自动触发上下文：通过 `/poteto-mode`（内置 22 个任务剧本与多宿主 Harness 映射）统一调度，也可按 `/<name>` 手动单点调用。

#### 模式入口与流程技能（21 个）

| 技能 | 选用场景 |
| --- | --- |
| `poteto-mode` | 统一模式入口与路由（内置 22 个任务剧本、原则索引与多宿主 Harness 映射） |
| `architect` | 编码前推演模块边界、类型签名与状态归属，比较方案后再落地 |
| `arena` | 并行产出多个候选方案或实现，对比取舍并择优整合 |
| `benchmark-checklist` | 报告或依据性能数据前，核查瓶颈、可重复性与测试有效性 |
| `blast-radius` | 核对改动波及的消费者并用运行证据证明安全性 |
| `correct` | 将反复被纠正的 Agent 失误固化为架构、类型、lint 或测试约束 |
| `create-verification-skill` | 为缺乏脚本化验证的项目建立可重复的验证技能 |
| `figure-it-out` | 面对无现成剧本的复杂或长周期任务，先设计分阶段假设验证工作流 |
| `how` | 追踪代码路径、调用链与层级归属，回答“某机制如何工作” |
| `in-your-own-words` | 动手前用自己的话复述问题与目标 |
| `interrogate` | 对代码或方案做对抗式审查，仅保留带真实运行实锤的问题 |
| `maintain-verification-skill` | 在行为变化后维护与校准验证技能 |
| `no-comments` | 审查并清理冗余或掩盖问题的注释，将约束沉淀为结构或测试 |
| `show-me-your-work` | 长周期或无人值守任务中维护单一 TSV 决策与证据轨迹 |
| `statechart` | 用状态图可视化状态、事件和转换 |
| `swarm` | 并行派发多个子代理覆盖切片或竞速，汇总为单一报告 |
| `tdd` | 在测试路径清晰且成本低时，先写失败复现测试再修复验证 |
| `technical-writing` | 技术文档、README、PR 描述与提交说明的分层写作规范 |
| `typescript-best-practices` | 读写 TypeScript 时的类型收窄与安全实践 |
| `unslop` | 清理 AI 腔与冗余表达 |
| `why` | 从提交历史与讨论记录追溯设计动机、权衡与回归引入点 |

#### 工程原则（24 条）

| 技能 | 原则要点 |
| --- | --- |
| `principle-attack-the-premise` | 同一前提下两次修复失败时，先直接证伪该前提 |
| `principle-boundary-discipline` | 在系统边界集中校验与解析，内部信任领域类型并保持纯函数 |
| `principle-build-the-lever` | 非平凡工作优先编写可复跑的脚本、检查器或生成器 |
| `principle-encode-lessons-in-structure` | 重复提示优先转为类型、lint、元数据或测试约束 |
| `principle-exhaust-the-design-space` | 无先例的新交互或架构先做 2-3 个原型对比 |
| `principle-experience-first` | 产品与 UX 权衡以用户体验优先于实现便利 |
| `principle-explain-the-number` | 信任或引用测量数字前，查明瓶颈并排除伪测量 |
| `principle-fix-root-causes` | 追溯症状至首个出错点根治，不用防御判断掩盖非法状态 |
| `principle-foundational-thinking` | 写逻辑前先定核心数据结构、脚手架顺序与共享状态 |
| `principle-guard-the-context-window` | 大输出与批量读取交给子代理，主线程只保留摘要 |
| `principle-laziness-protocol` | 偏向删除与解决问题的最小改动，收敛重复决策 |
| `principle-make-operations-idempotent` | 命令与生命周期步骤在崩溃重试后收敛至同一终态 |
| `principle-migrate-callers-then-delete-legacy-apis` | 同一波次迁移调用方并删除旧 API，不留兼容垫片 |
| `principle-minimize-reader-load` | 压缩无价值抽象层与隐藏状态，缩小可变作用域 |
| `principle-model-the-domain` | 用状态机、类型模型、表或 reducer 替代分散条件分支 |
| `principle-never-block-on-the-human` | 可逆工作直接推进并汇报结果，仅在不可逆操作暂停确认 |
| `principle-outcome-oriented-execution` | 分阶段重写与迁移直接收敛目标架构，不维持临时兼容态 |
| `principle-prove-it-works` | 用真实产物与运行结果验证，不以“能编译”或自述代替 |
| `principle-redesign-from-first-principles` | 新需求按第一性原理重塑设计，而非外挂补丁 |
| `principle-separate-before-serializing-shared-state` | 并发写入先拆分目标消除共享，仅对真实不变量串行化 |
| `principle-sequence-verifiable-units` | 将多步改动与提交拆为各自可验证的小单元 |
| `principle-subtract-before-you-add` | 先删除死代码与冗余校验，再在简化基础上新增 |
| `principle-test-behavior-not-implementation` | 断言用户可观察行为，避免绑定内部实现细节 |
| `principle-type-system-discipline` | 用类型消除非法状态、区分语义原语并穷举分支 |

### [`mattpocock/skills`](https://github.com/mattpocock/skills)

| 技能 | 选用场景 |
| --- | --- |
| `grilling` / `grill-me` | 分轮追问设计树与边界决策，在动手前充分压测方案 |
| `codebase-design` | 以“深模块（deep modules）”原则划分接口、接缝与可测性 |
| `domain-modeling` | 提炼项目统一语言，持续沉淀 `GLOSSARY.md` 与 ADR |
| `diagnosing-bugs` | 复杂缺陷与性能回退的结构化排查循环（先建复现反馈环，再做假设验证） |
| `handoff` | 将当前会话压缩为系统临时目录中的交接文档，便于新会话无缝续作 |
