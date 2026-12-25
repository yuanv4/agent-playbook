# Agent Skills（`skills/` 规范与索引）

工程模式、原子技能与原则统一置于 `skills/<name>/`，由 `scripts/skill-discovery.mjs` 发现并打包进插件。本文件仅作源码仓库指令与索引，不随发布包输出。

[2.1 上游对照](../docs/skill-baselines.md)记录原版、无技能、改编版和交付版的得分与取舍。[2.0 评测](../docs/skills-evaluation.md)记录工作流合并、每本剧本和各技能的初测。

## 维护护栏

- **单目录自包含**：相对链接不逃出技能目录；同级技能仅在模式 `SKILL.md` 以纯文本写 `../<name>/SKILL.md` 并在缺失时安全降级。
- **提交前消融门禁（零豁免）**：本仓凡修改任何技能、剧本、原则、`AGENTS.md` 或指令文档，提交前必须按 [`instruction-change`](altair-mode/playbooks/instruction-change.md) 剧本走完完整隔离盲评消融（`instruction-design` 准入与路由裁决 + `doc-ablation` 精简与选组 + `skill-eval` 隔离执行与匿名盲评），纯代码变更不受此门禁约束。
- **索引与触发**：增删改名同步更新下方索引（`scripts/check-repo.mjs` 双向校验）与 `tests/fixtures/bundled-skills.mjs`；手动技能（`disable-model-invocation: true`）须提交 `agents/openai.yaml`（`allow_implicit_invocation: false`），`description <= 500` 字符；单技能评测放 `evals/`（构建自动剔除）。跨版本对照使用[独立题库](../tests/fixtures/skill-baselines/cases.json)。

## 技能索引（26 项）

### 工作流模式（1 项，手动）

| 技能 | 说明 |
| --- | --- |
| [`altair-mode`](altair-mode/SKILL.md) | 入口列 9 本通用剧本（含提交前零豁免消融门禁的 `instruction-change`）。涉及 UE4.27 时先读领域规则，按需选择 4 本专项剧本之一或沿用通用交付目标。见 [UE 安全与项目覆写](altair-mode/procedures/ue427.md) |

#### 项目覆写

业务仓仍使用 `.agents/playbooks/ue427/`。从 `skills/altair-mode/` 运行 `node scripts/check-playbooks.mjs <project-root> --show`。仅 `ue427.*` 四本剧本接受覆写，只有 `context` 可替换一次。对照[覆写规则](altair-mode/procedures/ue427.md)检查条件和实际语义，校验通过不授予权限。

### 原子技能（17 项）

| 技能 | 调用 | 说明 |
| --- | --- | --- |
| [`benchmark-checklist`](benchmark-checklist/SKILL.md) | 手动 | 性能数据 7 项核查 |
| [`blast-radius`](blast-radius/SKILL.md) | 手动 | 跨 diff 影响面与实测安全核查 |
| [`codebase-design`](codebase-design/SKILL.md) | 自动 | 深模块、接缝与架构成形 |
| [`diagnosing-bugs`](diagnosing-bugs/SKILL.md) | 自动 | 复杂缺陷与性能回退 6 阶段排查 |
| [`doc-ablation`](doc-ablation/SKILL.md) | 自动 | Agent 指令精简、规则下沉与盲评选组（配合 `instruction-change` 剧本） |
| [`doc-gardening`](doc-gardening/SKILL.md) | 自动 | 文档断链、过时命令与孤儿页巡检 |
| [`domain-modeling`](domain-modeling/SKILL.md) | 自动 | 领域术语表、ADR 与状态图 |
| [`experience-capture`](experience-capture/SKILL.md) | 自动 | 复用经验筛选与按层级固化 |
| [`file-hygiene`](file-hygiene/SKILL.md) | 自动 | 防止工作区与持久路径残留杂文件 |
| [`grilling`](grilling/SKILL.md) | 自动 | 开放决策分轮设计树追问 |
| [`handoff`](handoff/SKILL.md) | 手动 | 将当前对话压缩为脱敏跨会话交接文档（写系统临时目录） |
| [`instruction-design`](instruction-design/SKILL.md) | 自动 | Agent 技能/剧本/原则/规则的准入、落点与路由冲突裁决（落盘变更经 `instruction-change` 过消融门禁） |
| [`interrogate`](interrogate/SKILL.md) | 手动 | 只读对抗式审查（仅保留实锤问题） |
| [`skill-eval`](skill-eval/SKILL.md) | 自动 | 技能与指令的隔离评测和匿名盲评引擎（支撑 `instruction-change` 提交前消融门禁） |
| [`tdd`](tdd/SKILL.md) | 手动 | 低成本本地测试路径先红后绿 |
| [`technical-writing`](technical-writing/SKILL.md) | 手动 | Diátaxis 分层写作与去 AI 腔 |
| [`worktree-cleanup`](worktree-cleanup/SKILL.md) | 手动 | 安全清理当前 Git worktree 及本地分支 |

### 按需工程原则（8 项，全部手动）

| 技能 | 2.1 取舍 |
| --- | --- |
| [`principle-boundary-discipline`](principle-boundary-discipline/SKILL.md) | 主来源原文。信任边界验证与纯函数 |
| [`principle-build-the-lever`](principle-build-the-lever/SKILL.md) | 恢复可复跑的交付要求，复用已有验证，保留只读边界 |
| [`principle-fix-root-causes`](principle-fix-root-causes/SKILL.md) | 原文增加重复失败时的证伪和用户结果复验 |
| [`principle-make-operations-idempotent`](principle-make-operations-idempotent/SKILL.md) | 加入并发发布和未知结果阻塞，按需读取 [UE 恢复](principle-make-operations-idempotent/references/ue427.md) |
| [`principle-minimize-reader-load`](principle-minimize-reader-load/SKILL.md) | 收紧可删除的转发层范围，保留外部契约 |
| [`principle-model-the-domain`](principle-model-the-domain/SKILL.md) | 主来源原文。状态建模与避免过度抽象 |
| [`principle-prove-it-works`](principle-prove-it-works/SKILL.md) | 补行为验证、端到端测量和提交授权 |
| [`principle-sequence-verifiable-units`](principle-sequence-verifiable-units/SKILL.md) | 补对外契约退役、责任方确认和回滚 |

## 上游归宿摘要

[许可与署名](../config/plugin/THIRD-PARTY-LICENSES.txt)随插件分发。[来源清单](../tests/fixtures/skill-baselines/sources.json)固定对照版本、各目标的直接来源及可选依赖。已退役旧名由 `tests/fixtures/bundled-skills.mjs` 检查。
