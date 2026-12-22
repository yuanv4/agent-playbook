---
name: worktree-cleanup
description: 安全清理当前 Git worktree 及其本地分支。仅在用户显式调用或明确要求清理当前 worktree 时执行。
disable-model-invocation: true
---

# Worktree 收尾清理流程

执行清理前，必须严格按以下顺序检查，任何安全检查不通过都应立即停止并向用户汇报：

## 1. 识别当前环境
- 运行 `git rev-parse --show-toplevel` 获取当前 worktree 路径（记为 `WT_PATH`）。
- 运行 `git branch --show-current` 获取当前分支名（记为 `BRANCH_NAME`）。
- 运行 `git worktree list --porcelain` 获取主仓库路径（列表中的第一个 `worktree` 路径，记为 `MAIN_PATH`）。
- **护栏**：如果 `WT_PATH` 等于 `MAIN_PATH`，说明当前在主仓库中，**立即中止**并告知用户。

## 2. 安全检查
- 运行 `git status --porcelain`：如果输出非空（存在未提交修改或未跟踪文件），**立即中止**，列出变动文件并询问用户如何处理。
- 检查远端同步状态：运行 `git status -sb` 或 `git log @{u}..HEAD --oneline`。如果存在未推送到远端的 commit，先暂停并向用户确认是否要先 push 或放弃。
- 若当前分支未配置上游（`@{u}` 报错）或处于 detached HEAD，改用 `git log <主分支>..HEAD --oneline` 检查未合并提交；只要存在未推送或未合并的 commit，同样先暂停并向用户确认，再进入第 3 步。

## 3. 执行清理（关键：先切出目录）
在 Windows 下，如果终端当前工作目录仍在 `WT_PATH` 内，删除会因目录占用而失败。必须先切到主仓库再执行清理：

```bash
cd "<MAIN_PATH>"
git worktree remove "<WT_PATH>"
git branch -d "<BRANCH_NAME>"
```

- 如果 `BRANCH_NAME` 为空（detached HEAD），跳过 `git branch -d`。
- 如果 `git branch -d` 因分支尚未合并而失败，**立即停止**并向用户确认后再决定是否使用 `git branch -D`。
- 如有残留元数据，可执行 `git worktree prune` 并运行 `git worktree list` 复核结果。
