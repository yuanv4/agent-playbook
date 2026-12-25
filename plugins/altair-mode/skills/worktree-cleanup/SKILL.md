---
name: worktree-cleanup
description: 仅在明确要求清理当前附加 Git 工作树时使用。先核对身份、未跟踪和忽略文件、提交去向与授权范围。删除本地分支需另有明确要求。
disable-model-invocation: true
---

# 安全移除当前附加工作树

只给方案或检查时停在核对结果。清理工作树不自动包含删除本地分支、推送、清理其他工作树或远端操作。

## 核实目标

1. 从当前目录运行 `git rev-parse --show-toplevel`、`git rev-parse HEAD`、`git branch --show-current` 和 `git worktree list --porcelain`。记录当前树、提交、分支和主树。对照实际绝对路径，不按目录名猜测。脚本解析含特殊字符的路径时用 `--porcelain -z`。
2. 当前为主树、裸仓、未登记、已锁定、路径身份不一致或检查失败时立即停止。分支名为空表示 detached HEAD，不存在可顺带删除的分支。
3. 运行 `git status --porcelain=v1 --ignored --untracked-files=all --ignore-submodules=none`。逐项核对已暂存、未暂存、未跟踪、忽略文件和子模块。可能丢失的内容未获明确处置前停止。不要输出私密文件内容、自动 stash、重置或强制删除。

## 确认提交去向

- 从任务和仓库确认应保留提交的目标引用。用 `git merge-base --is-ancestor HEAD <目标引用>` 核对当前提交已包含在该引用中。退出码 1 表示未包含，其他非零表示检查失败。无上游或 detached HEAD 同样要核对，不能直接假定主分支名或把当前 HEAD 自身当目标。
- 有上游时再查 `git log '@{u}..HEAD' --oneline`。本地跟踪引用可能过期。提交未合并、未推送、引用缺失或状态不明时先保留，说明风险，待明确处置。不自动推送或放弃。

## 移除与复验

1. 从工作树之外的已确认主仓目录操作，复核同一目标、分支、HEAD 和文件状态。期间有变化即停。
2. 仅在移除已获明确授权时执行 `git worktree remove -- "<目标绝对路径>"`。命令失败立即停止。用 `git worktree list --porcelain` 和路径存在性复查目标已移除，其他树未受影响。
3. 仅在另有删除本地分支的明确要求时，核对分支仍指向记录的提交且未被别的工作树使用，再运行 `git branch -d -- "<分支名>"` 并复查。失败保留现场，禁自动升级到 `-D`、`--force` 或全局 `prune`。
