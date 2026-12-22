---
name: file-hygiene
description: "Prevent stray files in the workspace and persistent system paths: avoid manual backups, unsolicited docs, and scratch artifacts; prefer in-memory pipes/chat output, isolate required temp files in OS temp dirs, and verify cleanliness before finishing. Use when editing files, running probes/tests, or creating intermediate artifacts. Do NOT use for user-requested deliverables or files required by project tooling."
---

# File Hygiene

- **Prefer in-memory & chat:** Use pipes, stdin/stdout, or inline commands (`python -c`, `node -e`) instead of temp files; put task summaries and explanations in chat, not on disk.
- **No manual backups:** Rely on VCS (e.g., Git) for rollback. Never create backup copies (`.bak`, `.orig`, `.old`, `_backup`, `_v2`, `.copy`) in the repo or persistent paths (`$HOME`, parent dirs, desktop).
- **No unsolicited files:** Never create unrequested summary/report/plan docs (`SUMMARY.md`, `NOTES.md`, `CHANGES.md`, `REPORT.md`), ad-hoc test/mock scripts, debug logs, or `.patch`/`.diff` artifacts in the workspace or persistent paths—not even temporarily.
- **Isolated OS temp:** If a temp file (or backup of a non-VCS file) is strictly required, isolate it in a unique directory via OS-native APIs (`mktemp -d`, `tempfile`, `os.tmpdir()`); never hardcode temp paths.
- **Safe cleanup:** Delete only self-created temp artifacts on exit or error (`trap` / `try-finally`). Never delete pre-existing or user-owned files.
- **Pre-finish check:** Before concluding any task that ran commands or touched files, run `git status --short` (in VCS repos) and verify any OS temp dir you created is removed. Delete any self-created untracked or unrequested leftovers before replying.
- **Exceptions:** User-requested deliverables and files strictly required by project tooling.