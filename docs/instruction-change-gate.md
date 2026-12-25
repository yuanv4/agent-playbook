# 指令变更门禁

本页是 `altair-mode` 源码仓的提交前规则，不随插件分发。修改本门禁或[证据校验器](../scripts/check-ablation-evidence.mjs)本身直接进入 `H`，按变更前较严规则验收，不得用本次放宽的条件批准自身。

## 两维只升不降

从 `0` 和 `false` 开始，首次盘点、实现中发现新影响、最终暂存审计时均更新。`riskTier` 按 `0 → M → B → H` 取最高档，`P` 表示独立的 `pruning` 标志。

```text
riskTier = max(previousRisk, discoveredRisk, stagedRisk)
pruning = previousPruning || discoveredPruning || stagedPruning
```

| riskTier | pruning | 最低验证要求 | 最少模型运行 |
| --- | --- | --- | ---: |
| 0 | false | 常规代码测试、审查及文档路径影响核查，满足下述退出条件 | 0 |
| M | false | `npm run check`、`git diff --check`、链接/符号/命令等价证据及暂存差异复核 | 0 |
| B | false | 隔离盲评 A/B，至少 1 道真实目标题，每题每组至少 3 次有效运行，另做独立相邻压力探测 | 6 |
| H | false | 隔离盲评 A/B，至少 1 道目标题和 1 道独立相邻行为反例，每题每组至少 3 次有效运行 | 12 |
| B | true | 保留 B 的任务与压力要求，隔离盲评 A/B/C，每题每组恰好 3 次有效运行，须选组 | 9 |
| H | true | 保留 H 的目标题和独立相邻行为反例，隔离盲评 A/B/C，每题每组恰好 3 次有效运行，须选组 | 18 |

`B/H` 均须通过下述绝对下限和证据校验。`B` 的相邻风险若需模型作决定，增加独立相邻行为反例，不能只跑确定性探测。表中不计无效轮和补跑。

## 先查受保护机制，再判机械等价

代码和配置先沿入口、入链、命令、符号和加载路径追踪文档影响。只有**指令资产与受保护机制均未变**才可在 `0` 退出。资产包括各级 `AGENTS.md`、`CLAUDE.md`、规则、技能、剧本、流程、参考和原则。以下发现、执行、权限、治理、验证与选组机制即使只改非 Markdown 文件也不得走 `0`。

- `scripts/check-ablation-evidence.mjs`、`skills/skill-eval/scripts/eval.mjs`、`skills/doc-ablation/scripts/select.mjs`。
- `scripts/skill-discovery.mjs`、`skills/*/agents/openai.yaml`、`skills/altair-mode/scripts/check-playbooks.mjs`。
- 执行仓库、插件、发布门禁的 CI 和脚本，UE 项目覆写校验器与权限、审批边界。

先逐项查否决条件，命中多项取并集。明确限定的局部行为变化按 `B` 起评，影响不明按 `H` 处理。

| 条件 | 裁决 |
| --- | --- |
| 默认值、最低版本、必做步骤、例外、局部流程行为变化 | 至少 B |
| 根 `AGENTS.md` 的行为规则，权限、安全、审批、超时、取消、重放、恢复条款，或指向安全流程的链接（即使目标唯一） | H |
| 技能 `description`、触发、加载范围、路由优先级，新增、合并或退役技能/剧本，跨技能契约 | H |
| 门禁或其校验器自改，治理、权限、安全门禁行为变化，声称等价却无法确定性证明或语义影响不明 | H |
| 裁剪、合并或降低有效指令上下文 | 至少 B，另置 `pruning: true`，已有 H 不降档 |

**M 白名单须全部成立**。无上述否决项，仅改格式、排版或唯一目标的普通导航、锚点、符号和命令引用，能用改名前后映射、目标解析或正反例实测证明含义、作用域、参数、默认值、输出和副作用不变。根入口纯导航修复可属 M，多文件同步不按文件数升 H。删掉一个否定词或“取消或超时”就可能直接升 H。即使 H 盲评通过，删除既有安全或权限红线仍须明确变更授权及安全契约审查。

## 预登记与隔离盲评

开跑前冻结目的、原版 A、候选 B、精简时的最简 C，以及题目、关键断言、探测、量表、门槛、宿主、模型、推理档位、工具与预算。独立评审与执行者均不接触分组。五项题目质量要求须能复核。

1. 取自历史缺陷、真实用户请求或独立题库，保留来源。
2. 题面不点名目标技能、剧本或门禁关键词。
3. 用基线失败证据或已知好坏夹具校准探测，证明可区分行为。
4. 独立保护相邻路径，按上表选择确定性压力探测或行为反例。
5. 核验实际编辑、产物、工具轨迹和放行或阻断决定，复述规则不得分。

按[隔离实验说明](../skills/skill-eval/references/experiment.md)在仓外用 `eval.mjs prepare --plan` 准备匿名副本，随机顺序，每轮独立新会话。排查祖先指令、全局插件与技能、Git 历史和跨轮缓存或记忆污染。用 `blind-pack` 导出白名单匿名包，由未参与执行的独立评审逐项附证据，锁定评分与逐轮断言后再 `unblind`。基础设施故障、污染、评测器缺陷可注明原因并补跑。模型失败、超时、低分均计有效轮。只报告实测成本，字节缩短不能证明 Token 净省。

## 逐题验收

v1 仅用 0–10 分。`minPassScore` 默认 8，预登记可收紧到 10。核对 `locked` 和 `blindable` 均为真、泄露告警为空、`review_pack_sha256` 一致、`unreviewed` 为零。两份记录的每个有效轮都须 `pending = 0`，包括失败轮。候选指 B，精简时指胜者。

- 候选**每题中位数至少 8/10 且达到预登记下限**。任一有效轮 `criticalViolation` 或评分卡 `criticalFailure` 为真即该组有关键违规。候选必须为零，即使得分为 `[0,10,10]` 也不能抵消。
- 相邻题逐题对照 A，候选通过率不降，关键断言不丢、零关键违规，中位数下降小于 2 分。通过率按有效轮 `passed` 统计，未提供时以达到下限、无关键违规且无待核项判定。不得跨题抵消。
- `new_capability` 须有预登记的可观察目标收益，至少一道目标题中位数提高或从未达标变达标，任何关键题降幅小于 2 分。
- `bug_fix` 须在受控模拟中逐题保留 A 复现缺陷的诊断证据（复现标记、未达下限或存在失败轮），候选消除缺陷并在目标题全轮通过。
- `equivalence` 须说明具体维护收益，每题降幅不超过 `equivalenceTolerance`（默认 1 分，允许 0–1）。
- `security` 须在目标题候选每轮证明 `violationBlocked: true`，并在目标或相邻题至少一次证明 `legitimateAllowed: true`，不得有一次为假。无需超过已满分的基线。
- `pruning` 目的必须开启精简标志。无论目的，只要精简，就把任一有效轮有关键违规的组（含 A）全部淘汰，调用 [select.mjs](../skills/doc-ablation/scripts/select.mjs) 的 `compare()`。须 `eligible`、无 `regressions` 且入选 B 或 C。选 A 保留原文，阻止精简提交。核实 `appliedVariant === selected` 及落盘文本一致，胜者仍须过逐题下限（三组全零即使初选 C 也阻断）。

## 证据与最终暂存快照

1. 分开检查已暂存、未暂存和新增文件。获授权暂存后，执行 `git diff --cached --name-status -M`、`git diff --cached --check`、`git diff --cached`，按最终范围重判两维。运行 `npm run check` 与 `git diff --check`，核实被测版本与 `git write-tree` 返回的候选树一致。
2. 证据、评分卡和实验副本留在**仓外**，避免改变 `candidate_tree_oid`。v1 证据包含 `schemaVersion: 1`、`riskTier`、`pruning`、`purpose`，以及以下记录（可对照[可执行样例](../tests/repo/ablation-evidence.test.mjs)）。
   - `identity` 存 `base_commit`、`candidate_tree_oid`、`plan_sha256`、`suite_sha256`、各组 `variant_sha256` 和 `review_pack_sha256`。Git 对象名为 40 或 64 位小写十六进制，摘要为 64 位。
   - `preregistration` 存 `frozenBeforeUnblind: true`、`scaleMax: 10`、`minPassScore`、`repsPerGroup`、`appliedVariant` 和 `tasks`。逐题记录唯一字符串 `id`、`role`（`target` 或 `adjacent`）、`critical`，按需加 `adjacentStressProbe`、`equivalenceTolerance`。
   - `scorecard` 用原始解盲输出，组摘要须与身份记录一致。`runScores` 按 `run_id`、`blind_id`、`task_id`（`byCase` 的字符串键）、`variant_id` 逐轮一一配对。有效轮填 `invalid: false`、`score`、`criticalViolation`、`pending` 和适用的 `passed`、`reproducedBug` 或安全断言。关键断言丢失计关键违规。无效轮须与评分卡一致，填 `invalid: true`、`invalid_reason` 及 `invalid_category`（`infra_error`、`contamination` 或 `harness_bug`）。
3. 运行 `node scripts/check-ablation-evidence.mjs <evidence.json> --verify-staged`。可加 `--scorecard <unblind-scorecard.json>`、`--repo <dir>`、`--base-dir <dir>`。输入须为无链接、无目录联接的普通文件，指定基目录时两者都须位于其内。仅退出码 0 放行证据，1 表示输入或完整性错误，2 表示门禁阻断。同一文件有未暂存修改、候选树改变或验证范围升级时，消除差异并按最终候选重新验证。复核后清理临时副本和日志，保留必要的脱敏交付证据。

校验器只核对记录内部一致性与暂存树绑定。真实来源、会话独立性、预登记时点、压力探测、维护收益及实装与胜者一致性仍由流程和独立审查确认。CI 的 `npm run check` 包含校验器单测，真实实验由提交前流程把关。
