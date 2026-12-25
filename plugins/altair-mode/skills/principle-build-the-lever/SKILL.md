---
name: principle-build-the-lever
description: "Apply to non-trivial edits, migrations and repeatable checks. Build the tool that does it or proves it (codemod, script, generator, or a skill your subagents follow) instead of working by hand. The tool is the artifact a reviewer can rerun."
disable-model-invocation: true
---

# Build the Lever

Stay within the user's scope. For advice or a judgment call, give a concrete example and a way to check it without writing files. For repeatable checks, reuse existing tests or tools first.

For non-trivial implementation work, build the tool that does it (a codemod, script, generator, or rerunnable check). Skip the tool for a couple of obvious edits.

- Do the first unit by hand, then build the tool and prove it by rerunning it on that unit. Make it safe to rerun.
- A deterministic tool beats fan-out. If delegation is authorized and useful, write the recipe, the verification contract, and the fences as one skill the delegates read and cannot edit.
- For a recurring failure, leave a rerunnable regression test or check in the diff. Show it catches the old failure and accepts a nearby valid case. Commit only when authorized.
- Build the smallest script that does or proves the job, never a framework.
