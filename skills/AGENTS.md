# Agent Skills（`skills/` 规范与索引）

所有模式、原子技能与原则统一置于 `skills/<name>/`，由 `scripts/skill-discovery.mjs` 发现并打包进插件。本文件仅作源码仓库指令与索引，不随发布包输出。

## 维护护栏

- **单目录自包含**：相对链接不逃出技能目录；同级技能仅在模式 `SKILL.md` 以纯文本写 `../<name>/SKILL.md` 并在缺失时安全降级。
- **索引与触发**：增删改名同步更新下方索引（`scripts/check-repo.mjs` 双向校验）与 `tests/fixtures/bundled-skills.mjs`；手动技能（`disable-model-invocation: true`）须提交 `agents/openai.yaml`（`allow_implicit_invocation: false`），`description <= 500` 字符；评测放 `evals/`（构建自动剔除）。

## 技能索引（26 项）

### 工作流模式（2 项，手动）

| 技能 | 说明 |
| --- | --- |
| [`altair-mode`](altair-mode/SKILL.md) | 跨宿主通用工程总模式（8 本剧本、9 字段检查点与 `worker.md`） |
| [`ue427`](ue427/SKILL.md) | UE4.27 领域模式（4 本剧本、项目覆写护栏、16 个按风险拆分 MCP 工具） |

#### 项目覆写

业务仓在 `<project-root>/.agents/playbooks/ue427/` 放置可选 `project.yaml` 与补丁，在 `skills/ue427/` 下运行 `node scripts/check-playbooks.mjs <project-root> --show`（其他目录加 `--skill-dir <目录>`）。`project.yaml` 仅允许白名单标量/简单列表键，不支持别名、标签、命令替换或空值。补丁通过 `extends` 继承内置剧本，同锚点按文件名与文内顺序合并；仅非保护步骤 `context` 允许一次 `## Replace: context`，受保护步骤只可 `Before`/`After` 补充或收紧且正文不得削弱安全边界；漂移、冲突或条件不明即停报错。

### 原子技能（16 项）

| 技能 | 调用 | 说明 |
| --- | --- | --- |
| [`benchmark-checklist`](benchmark-checklist/SKILL.md) | 手动 | 性能数据 6 维核查 |
| [`blast-radius`](blast-radius/SKILL.md) | 手动 | 跨 diff 影响面与实测安全核查 |
| [`codebase-design`](codebase-design/SKILL.md) | 自动 | 深模块、接缝与架构成形 |
| [`diagnosing-bugs`](diagnosing-bugs/SKILL.md) | 自动 | 复杂缺陷与性能回退 6 阶段排查 |
| [`doc-ablation`](doc-ablation/SKILL.md) | 自动 | Agent 指令精简、规则下沉与盲评选组 |
| [`doc-gardening`](doc-gardening/SKILL.md) | 自动 | 文档断链、过时命令与孤儿页巡检 |
| [`domain-modeling`](domain-modeling/SKILL.md) | 自动 | 领域术语表、ADR 与状态图 |
| [`experience-capture`](experience-capture/SKILL.md) | 自动 | 复用经验筛选与按层级固化 |
| [`file-hygiene`](file-hygiene/SKILL.md) | 自动 | 防止工作区与持久路径残留杂文件 |
| [`grilling`](grilling/SKILL.md) | 自动 | 开放决策分轮设计树追问 |
| [`instruction-design`](instruction-design/SKILL.md) | 自动 | Agent 技能/剧本/原则/规则的评估、准入与演进 |
| [`interrogate`](interrogate/SKILL.md) | 手动 | 只读对抗式审查（仅保留实锤问题） |
| [`skill-eval`](skill-eval/SKILL.md) | 自动 | 技能触发、执行与越界评测 |
| [`tdd`](tdd/SKILL.md) | 手动 | 低成本本地测试路径先红后绿 |
| [`technical-writing`](technical-writing/SKILL.md) | 手动 | Diátaxis 分层写作与去 AI 腔 |
| [`worktree-cleanup`](worktree-cleanup/SKILL.md) | 手动 | 安全清理当前 Git worktree 及本地分支 |

### 按需工程原则（8 项，全部手动）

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

## 上游归宿摘要

完整 58 项来源署名见 `config/plugin/THIRD-PARTY-LICENSES.txt`，已退役旧名（含 `ops-compose`）由 `tests/fixtures/bundled-skills.mjs` 机械防回流。
