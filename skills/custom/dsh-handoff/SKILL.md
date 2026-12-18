---
name: dsh-handoff
description: "Use /dsh-handoff to write a handoff document and a paste-ready prompt for manual continuation. Discussing or editing this skill does not start a handoff."
argument-hint: "What should the next session do?"
disable-model-invocation: true
---

# DSH handoff

Produce only a handoff document and a paste-ready continuation prompt. Leave session creation and prompt delivery to the user. Editing this skill does not start a handoff.

1. Use the supplied task, or the current unfinished work when no task is supplied. Locate the installed `handoff` skill by name through skill discovery and read its instruction file directly. Apply only its document-writing rules. If it is unavailable, compose the document using the requirements below.
2. Save the document in a unique subdirectory of the OS-provided temporary directory. Include the objective, working directory or worktree, scope, completed work, verification results, remaining work, relevant file paths, pending decisions, and permission constraints. Keep the document available for manual continuation.
3. Read the saved document back. Check that it contains enough context to resume the task and that its paths and stated results match the available evidence.
4. Write a prompt that first asks the receiving session to read the document at its absolute path. Include the objective, working directory or worktree, scope, next action, and permission constraints. State that access settings are not assumed to transfer.
5. Return only the document link and the prompt in a copyable code block. For an explicit document-only request, return only the document link. Stop after returning these outputs.

Document composition is adapted from Matt Pocock's [handoff](https://github.com/mattpocock/skills/blob/main/skills/productivity/handoff/SKILL.md).
