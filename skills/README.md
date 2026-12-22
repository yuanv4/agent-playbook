# Agent Skills

`agent-playbook` 将全部模式入口、原子技能与按需原则统一收归 `skills/<name>/`，由 `scripts/skill-discovery.mjs` 按目录自动发现并打包进唯一插件 `plugins/agent-playbook/skills/`。

## 目录约定

- 所有技能保持单目录自包含，`SKILL.md` 与 `references/` / `playbooks/` / `procedures/` 的相对链接不得逃出本技能目录。
- 增删或改名技能时同步更新下方索引（`scripts/check-repo.mjs` 强制校验双向一致）。
- 手动技能（`disable-model-invocation: true`）须静态提交 `agents/openai.yaml`（`allow_implicit_invocation: false`）。
- 评测夹具放在 `evals/` 子目录，构建插件时自动剔除，不影响运行时加载。

## 技能索引（26 项）

### 工作流模式（2 项，手动）

| 技能 | 调用 | 说明 |
| --- | --- | --- |
| [`altair-mode`](altair-mode/SKILL.md) | 手动 | 跨宿主通用工程总模式（8 本剧本、9 字段检查点接力与统一 `worker.md`） |
| [`ue427`](ue427/SKILL.md) | 手动 | UE4.27 领域快捷模式（4 本剧本、项目覆写护栏、16 个按风险拆分 MCP 工具） |

#### 项目覆写

业务仓在 `<project-root>/.agents/playbooks/ue427/` 放可选的 `project.yaml` 和 Markdown 补丁。在 `skills/ue427/` 目录运行校验器，无需安装依赖：

```sh
node scripts/check-playbooks.mjs
node scripts/check-playbooks.mjs <project-root>
node scripts/check-playbooks.mjs <project-root> --show
```

从其他目录调用时可加 `--skill-dir <技能目录>`。`project.yaml` 仅接受 `version`、`project`、`engine_root`、`uproject`、`targets`、`modules`、`conventions`、`verification`、`performance_thresholds`、`restrictions`，使用两空格缩进的映射、标量或简单标量列表，不支持别名、标签、命令替换或空值。

示例补丁 `hud.md` 直接继承内置剧本，`id` 唯一，`id` 和 `when` 均可省略：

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

同一锚点按文件名和文内顺序合并。仅非保护步骤 `context` 允许一次 `## Replace: context`。受保护步骤只可 `Before` / `After` 补充或收紧，执行前还须审查正文语义不得削弱安全边界。漂移、冲突或条件不明均停止报错。

### 原子技能（16 项）

| 技能 | 调用 | 说明 |
| --- | --- | --- |
| [`benchmark-checklist`](benchmark-checklist/SKILL.md) | 手动 | 报告或依据性能数据前，核查瓶颈、配置对齐、上限、错误数、可重复性与真实工作 |
| [`blast-radius`](blast-radius/SKILL.md) | 手动 | 跳出 diff 核查消费者、wire 协议与生命周期破坏，用实测证明核心安全前提 |
| [`codebase-design`](codebase-design/SKILL.md) | 自动 | 深模块设计、接缝选择与架构成形（吸收 `architect`） |
| [`diagnosing-bugs`](diagnosing-bugs/SKILL.md) | 自动 | 复杂缺陷与性能回退的 6 阶段排查循环（先建紧反馈环） |
| [`doc-ablation`](doc-ablation/SKILL.md) | 自动 | 精简 Agent 指令、下沉规则、制定裁剪策略并选组 |
| [`doc-gardening`](doc-gardening/SKILL.md) | 自动 | 巡检与修复文档断链、过时命令与孤儿页 |
| [`domain-modeling`](domain-modeling/SKILL.md) | 自动 | 领域术语表、节制 ADR 与状态转换图（吸收 `statechart`） |
| [`experience-capture`](experience-capture/SKILL.md) | 自动 | 筛选复用经验并按“架构→类型→lint→测试→文档”分层固化（吸收 `correct`） |
| [`file-hygiene`](file-hygiene/SKILL.md) | 自动 | 防止工作区与持久路径残留临时文件、手工备份或未请求文档 |
| [`grilling`](grilling/SKILL.md) | 自动 | 针对尚未拍板的开放决策做分轮设计树追问 |
| [`interrogate`](interrogate/SKILL.md) | 手动 | 只读对抗式审查，仅保留带运行实锤的问题 |
| [`ops-compose`](ops-compose/SKILL.md) | 自动 | 个人 NAS / 云主机 Docker Compose 运维与排障 |
| [`skill-eval`](skill-eval/SKILL.md) | 自动 | 评测技能触发、执行与越界行为，复跑 `evals.json` |
| [`tdd`](tdd/SKILL.md) | 手动 | 低成本本地测试路径下先写失败复现测试再最小修复 |
| [`technical-writing`](technical-writing/SKILL.md) | 手动 | Diátaxis 分层写作规范与去 AI 腔清单（吸收 `unslop`） |
| [`worktree-cleanup`](worktree-cleanup/SKILL.md) | 手动 | 安全清理当前 Git worktree 及其本地分支（已收紧为仅显式触发） |

### 按需工程原则（8 项，全部手动）

每条原则统一采用“适用时机 / 动作 / 典型误区 / 验证证据”四段结构：

| 技能 | 整合来源 |
| --- | --- |
| [`principle-boundary-discipline`](principle-boundary-discipline/SKILL.md) | `boundary-discipline` + `type-system-discipline` |
| [`principle-build-the-lever`](principle-build-the-lever/SKILL.md) | `build-the-lever` + `encode-lessons-in-structure` |
| [`principle-fix-root-causes`](principle-fix-root-causes/SKILL.md) | `fix-root-causes` + `attack-the-premise` |
| [`principle-make-operations-idempotent`](principle-make-operations-idempotent/SKILL.md) | `make-operations-idempotent` + `separate-before-serializing-shared-state`（排除 UE 不明结果重放） |
| [`principle-minimize-reader-load`](principle-minimize-reader-load/SKILL.md) | `minimize-reader-load` + `laziness-protocol` + `subtract-before-you-add` |
| [`principle-model-the-domain`](principle-model-the-domain/SKILL.md) | `model-the-domain` + `foundational-thinking` + `redesign-from-first-principles` |
| [`principle-prove-it-works`](principle-prove-it-works/SKILL.md) | `prove-it-works` + `test-behavior-not-implementation` + `explain-the-number` |
| [`principle-sequence-verifiable-units`](principle-sequence-verifiable-units/SKILL.md) | `sequence-verifiable-units` + `migrate-callers-then-delete-legacy-apis` + `outcome-oriented-execution` |

## 上游内化与裁剪记录

以下记录覆盖原 7 项自研 + 45 项 `backnotprop/pstack@8dc8b6a` + 6 项 `mattpocock/skills@6634aff` = **58 项**的完整去向，完整 MIT 署名见 `config/plugin/THIRD-PARTY-LICENSES.txt`：

- **自研（7 项全部保留）**：`doc-ablation`、`doc-gardening`、`skill-eval`、`file-hygiene`、`ops-compose` 保留；`experience-capture` 保留并吸收 `correct`；`worktree-cleanup` 保留并收紧为手动触发。
- **`mattpocock/skills`（6 项）**：`grilling`、`codebase-design`、`domain-modeling`、`diagnosing-bugs` 保留并提炼；`handoff` 并入 `altair-mode` 的 `checkpoint-resume.md`；`grill-me`（纯别名）剔除。
- **`backnotprop/pstack` 流程技能（21 项）**：
  - 保留（5 项）：`benchmark-checklist`、`blast-radius`、`interrogate`、`tdd`、`technical-writing`（吸收 `unslop`）。
  - 并入/降级（14 项）：`poteto-mode` → `altair-mode`；`how`、`why` → `altair-mode` `investigation` 剧本；`architect` → `codebase-design` 与 `design` 剧本；`arena` → `design` 剧本；`correct` → `experience-capture`；`create-verification-skill`、`maintain-verification-skill` → `verification` 剧本；`figure-it-out`、`show-me-your-work` → `multi-phase` 剧本；`no-comments` → `review` 剧本；`statechart` → `domain-modeling`；`unslop` → `technical-writing`；`typescript-best-practices` → `altair-mode` 参考资料。
  - 取消独立入口（2 项）：`in-your-own-words` 并入 `altair-mode` 红线；`swarm` 并入 `altair-mode` `delegation.md`。
- **`backnotprop/pstack` 工程原则（24 项）**：
  - 精炼为 8 组按需原则（20 项）：`boundary-discipline` + `type-system-discipline`；`model-the-domain` + `foundational-thinking` + `redesign-from-first-principles`；`fix-root-causes` + `attack-the-premise`；`prove-it-works` + `test-behavior-not-implementation` + `explain-the-number`；`build-the-lever` + `encode-lessons-in-structure`；`sequence-verifiable-units` + `migrate-callers-then-delete-legacy-apis` + `outcome-oriented-execution`；`minimize-reader-load` + `laziness-protocol` + `subtract-before-you-add`；`make-operations-idempotent` + `separate-before-serializing-shared-state`。
  - 其余归宿（4 项）：`exhaust-the-design-space` 与 `experience-first` → `altair-mode` `design` 剧本；`guard-the-context-window` → `altair-mode` `worker.md` 与 `delegation.md`；`never-block-on-the-human` → 有限吸收进 `altair-mode`（仅可逆任务自主推进，严禁越过审批红线）。
