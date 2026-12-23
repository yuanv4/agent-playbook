---
name: altair-mode
description: 跨宿主通用工程总工作流模式。按任务目标路由到调查、设计、特性交付、诊断、重构、审查、验证建设或多阶段推进剧本，统一管理检查点接力、子代理委派与实测验收；遇 UE4.27 域任务时切入 /ue427。
disable-model-invocation: true
---

# Altair 工程总模式

跨宿主的统一工程工作方式。默认保持低上下文占用、单所有权、最小改动与可复跑实测证据。

## 不可妥协红线

- **先复述再推进**：首轮用自己的话复述用户目标、验收条件与最小改动范围，选定唯一主剧本后再动手。
- **子代理必带规范**：派发任何子代理时，kickoff 首行必须写 `先读取 <path>/worker.md`（`<path>` 为本技能目录绝对路径，详见 [worker.md](worker.md)），只传目标、范围、文件路径与验收标准，禁止把大段日志或无关全文灌入主上下文。
- **先数据结构后逻辑**：修改代码前明确核心数据结构、单所有权与边界；能用类型、Schema、lint 或测试固化的约束，不靠散文重复叮嘱。
- **可逆自主、不可逆确认**：可逆的本地调查、修改、构建与测试直接推进并汇报结果；部署、删除数据、共享分支强推、对外发消息及需宿主审批的风险工具必须暂停确认。任何自主策略都不得越过审批红线。
- **真实证据验收**：每条结论附真实观察、文件路径或命令输出，不以“能编译”或口头推断代替运行验证；不把本可自行执行的检查推给用户。

## 双模式协同（与 `/ue427` 接力）

- 遇到 UE4.27 资产、蓝图、UMG、PIE、原生桥或 UBT/Cook/Shipping 打包任务时，按 [检查点与交接](procedures/checkpoint-resume.md) 保存 9 字段检查点后切入 `/ue427` 对应主剧本（位于同级路径 `../ue427/SKILL.md`），完成后返回 `resume_phase` 核对原验收标准；若 `/ue427` 缺失，按本模式红线做只读/离线调查并明确标出未验证的 UE 运行项，不放宽审批与禁重放边界。
- **禁止互相递归**：`/altair-mode` 与 `/ue427` 不得来回递归启动；进入 UE4.27 域后一律服从 `/ue427` 安全红线（冲突时取更严格规则）。

## 剧本路由

| 剧本 | 适用场景 | 相邻接力 |
| --- | --- | --- |
| [代码与动机调查](playbooks/investigation.md) | 梳理调用链、所有权、层级归属与提交历史动机 | 定位后按目标转设计、特性或诊断 |
| [架构与方案设计](playbooks/design.md) | 跨边界方案、无先例原型对比与开放决策对齐 | 方案定型后转特性或重构 |
| [特性交付](playbooks/feature.md) | 新增功能或扩展既有契约 | 跨模块未知任务转多阶段推进 |
| [缺陷与性能诊断](playbooks/diagnose.md) | 复现、二分排因、根因修复与性能基准核验 | 涉及 UE4.27 Crash/CSV 切 `/ue427` |
| [契约保全重构](playbooks/refactor.md) | 行为不变的结构整理、依赖收敛与旧入口清理 | 若暴露功能缺陷则拆出单修 |
| [代码与方案审查](playbooks/review.md) | 影响面分析、对抗式审查与注释/结构清理 | 发现阻断问题转诊断或特性 |
| [验证闭环建设](playbooks/verification.md) | 缺少脚本化验证时建立或校准可复跑验证入口 | 建好后返回原任务实测 |
| [多阶段复杂推进](playbooks/multi-phase.md) | 跨模块、无现成剧本或长周期任务的分阶段推进 | 每阶段结束落检查点 |

> 涉及 Agent 技能、剧本、原则或项目规则时，按需联动 `instruction-design`：评估去留、准入与职责取舍走 `design`，已定变更走 `feature`，审查或行为保全仍沿用对应剧本；仅评估时不改文件，允许以“拒绝新增”结案，行为变更须核验原有场景与相邻反例。

## 流程与参考

- [子代理工作规范](worker.md)：子代理必须遵守的红线与回报格式。
- [检查点与会话交接](procedures/checkpoint-resume.md)：9 字段检查点及系统临时目录交接规范。
- [子代理委派与并行切片](procedures/delegation.md)：何时起新子代理、如何切片并行与汇总证据。
- [TypeScript 实践参考](references/typescript-best-practices.md)：读写 `.ts`/`.tsx` 时的类型安全速查。

## 插件内按需技能与原则索引

插件内同级技能位于本 `SKILL.md` 所在目录的同级路径 `../<name>/SKILL.md`（相对本文件）。只在命中场景时读取对应技能全文；若运行环境缺少该同级技能，则直接按本模式剧本独立完成，不放宽安全与验收红线。回复中仅引用本次实际读取并改变了决策的原则。

| 类别 | 触发场景与技能 |
| --- | --- |
| 自动原子技能 | 开放设计决策 `grilling`；深模块与边界 `codebase-design`；领域术语/ADR/状态图 `domain-modeling`；复杂缺陷排查 `diagnosing-bugs`；指令设计与演进 `instruction-design`；文档整理 `doc-gardening`；指令精简 `doc-ablation`；技能评测 `skill-eval`；经验沉淀 `experience-capture`；工作区洁净 `file-hygiene` |
| 手动原子技能 | 性能数字核验 `benchmark-checklist`；影响面验证 `blast-radius`；对抗式审查 `interrogate`；低成本回归测试 `tdd`；技术写作与去冗余 `technical-writing`；清理 Git worktree `worktree-cleanup` |
| 按需工程原则 | `principle-boundary-discipline`、`principle-model-the-domain`、`principle-fix-root-causes`、`principle-prove-it-works`、`principle-build-the-lever`、`principle-sequence-verifiable-units`、`principle-minimize-reader-load`、`principle-make-operations-idempotent` |
