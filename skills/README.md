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
- [`harmonyos-screen-events`](harmonyos-screen-events/SKILL.md)
- [`ops-compose`](ops-compose/SKILL.md)
- [`skill-eval`](skill-eval/SKILL.md)
- [`ue427`](ue427/SKILL.md)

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
- [`principle-boundary-discipline`](principle-boundary-discipline/SKILL.md)
- [`principle-encode-lessons-in-structure`](principle-encode-lessons-in-structure/SKILL.md)
- [`principle-prove-it-works`](principle-prove-it-works/SKILL.md)
- [`principle-type-system-discipline`](principle-type-system-discipline/SKILL.md)
- [`show-me-your-work`](show-me-your-work/SKILL.md)
- [`statechart`](statechart/SKILL.md)
- [`tdd`](tdd/SKILL.md)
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
