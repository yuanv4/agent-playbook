---
name: dsh-grill-me
description: "Use /dsh-grill-me to sharpen a plan or design through DSH question cards (拷打方案、追问需求、澄清设计), with glossary and decision capture. Editing this skill does not start an interview."
disable-model-invocation: true
---

# DSH grill me

Call the skill tool for `grilling` and `domain-modeling`. Follow their interview and documentation rules with these DSH overrides:

- Use `ask_user_question` for every interview question and final confirmation, replacing `grilling`'s Markdown questionnaire. Keep its decision dependencies and recommended answers. Put supporting context before the call without duplicating questions in chat.
- Treat skipped items as deferred. Assume neither an answer nor permission, and do not ask them again. Continue independent branches and report unresolved dependencies. Pending or cancelled calls also leave decisions unresolved.
- If question cards are unavailable, explain the limitation and offer plain-text continuation. Switch only after the user chooses it. A delegate unable to ask the user returns unresolved questions to its parent.
- Respect the user's documentation and implementation scope. Summary confirmation alone does not authorize new implementation work.

Adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills/blob/main/skills/productivity/grill-me/SKILL.md) and [grill-with-docs](https://github.com/mattpocock/skills/blob/main/skills/engineering/grill-with-docs/SKILL.md). The latter supplies glossary and ADR capture.
