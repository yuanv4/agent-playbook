# Agent Playbook Release

此分支由 `main` 通过 CI 自动构建并发布，统一提供：

- **UE4.27 MCP 服务**：`npx -y github:yuanv4/agent-playbook#release`（使用说明见 [docs/mcp.md](../docs/mcp.md)）
- **聚合技能库**：`skills/<name>/`（自研技能 + 按 `skills/upstream-skills.json` 锁定版本聚合的外部精选技能）

元数据见 [manifest.json](manifest.json)，外部技能许可证汇总见 [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt)。

## 自研技能

- [`doc-ablation`](doc-ablation/SKILL.md)
- [`doc-gardening`](doc-gardening/SKILL.md)
- [`experience-capture`](experience-capture/SKILL.md)
- [`file-hygiene`](file-hygiene/SKILL.md)
- [`ops-compose`](ops-compose/SKILL.md)
- [`skill-eval`](skill-eval/SKILL.md)
- [`ue427`](ue427/SKILL.md)
- [`worktree-cleanup`](worktree-cleanup/SKILL.md)

## 外部精选技能

### [`backnotprop/pstack`](https://github.com/backnotprop/pstack) @ `8dc8b6a`

- [`architect`](architect/SKILL.md)
- [`arena`](arena/SKILL.md)
- [`benchmark-checklist`](benchmark-checklist/SKILL.md)
- [`blast-radius`](blast-radius/SKILL.md)
- [`correct`](correct/SKILL.md)
- [`create-verification-skill`](create-verification-skill/SKILL.md)
- [`figure-it-out`](figure-it-out/SKILL.md)
- [`how`](how/SKILL.md)
- [`in-your-own-words`](in-your-own-words/SKILL.md)
- [`interrogate`](interrogate/SKILL.md)
- [`maintain-verification-skill`](maintain-verification-skill/SKILL.md)
- [`no-comments`](no-comments/SKILL.md)
- [`poteto-mode`](poteto-mode/SKILL.md)
- [`principle-attack-the-premise`](principle-attack-the-premise/SKILL.md)
- [`principle-boundary-discipline`](principle-boundary-discipline/SKILL.md)
- [`principle-build-the-lever`](principle-build-the-lever/SKILL.md)
- [`principle-encode-lessons-in-structure`](principle-encode-lessons-in-structure/SKILL.md)
- [`principle-exhaust-the-design-space`](principle-exhaust-the-design-space/SKILL.md)
- [`principle-experience-first`](principle-experience-first/SKILL.md)
- [`principle-explain-the-number`](principle-explain-the-number/SKILL.md)
- [`principle-fix-root-causes`](principle-fix-root-causes/SKILL.md)
- [`principle-foundational-thinking`](principle-foundational-thinking/SKILL.md)
- [`principle-guard-the-context-window`](principle-guard-the-context-window/SKILL.md)
- [`principle-laziness-protocol`](principle-laziness-protocol/SKILL.md)
- [`principle-make-operations-idempotent`](principle-make-operations-idempotent/SKILL.md)
- [`principle-migrate-callers-then-delete-legacy-apis`](principle-migrate-callers-then-delete-legacy-apis/SKILL.md)
- [`principle-minimize-reader-load`](principle-minimize-reader-load/SKILL.md)
- [`principle-model-the-domain`](principle-model-the-domain/SKILL.md)
- [`principle-never-block-on-the-human`](principle-never-block-on-the-human/SKILL.md)
- [`principle-outcome-oriented-execution`](principle-outcome-oriented-execution/SKILL.md)
- [`principle-prove-it-works`](principle-prove-it-works/SKILL.md)
- [`principle-redesign-from-first-principles`](principle-redesign-from-first-principles/SKILL.md)
- [`principle-separate-before-serializing-shared-state`](principle-separate-before-serializing-shared-state/SKILL.md)
- [`principle-sequence-verifiable-units`](principle-sequence-verifiable-units/SKILL.md)
- [`principle-subtract-before-you-add`](principle-subtract-before-you-add/SKILL.md)
- [`principle-test-behavior-not-implementation`](principle-test-behavior-not-implementation/SKILL.md)
- [`principle-type-system-discipline`](principle-type-system-discipline/SKILL.md)
- [`show-me-your-work`](show-me-your-work/SKILL.md)
- [`statechart`](statechart/SKILL.md)
- [`swarm`](swarm/SKILL.md)
- [`tdd`](tdd/SKILL.md)
- [`technical-writing`](technical-writing/SKILL.md)
- [`typescript-best-practices`](typescript-best-practices/SKILL.md)
- [`unslop`](unslop/SKILL.md)
- [`why`](why/SKILL.md)

### [`mattpocock/skills`](https://github.com/mattpocock/skills) @ `6634aff`

- [`codebase-design`](codebase-design/SKILL.md)
- [`diagnosing-bugs`](diagnosing-bugs/SKILL.md)
- [`domain-modeling`](domain-modeling/SKILL.md)
- [`grill-me`](grill-me/SKILL.md)
- [`grilling`](grilling/SKILL.md)
- [`handoff`](handoff/SKILL.md)
