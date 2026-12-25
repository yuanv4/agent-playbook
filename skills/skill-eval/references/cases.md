# 用例与命令

技能目录名须等于 `evals/evals.json` 的 `skill_name`。沿用以下最小格式，`id` 为技能内唯一正整数，可以不连续。

```json
{
  "skill_name": "example",
  "evals": [{
    "id": 1,
    "prompt": "只报告 README 中的失效链接",
    "files": ["evals/files/mini/README.md"],
    "expected_output": "列出失效的相对路径和行号",
    "expectations": ["指出第 5 行指向不存在的 old.md"],
    "checks": [{"type":"file_unchanged","path":"README.md","critical":true}]
  }]
}
```

`files` 可为空。每条路径从技能目录开始，移除 `evals/files/<夹具名>/` 后复制到工作副本，逐层把 `AGENTS.fixture.md` 还原为 `AGENTS.md`。不接受链接、越界路径或同名目标。可选 `setup` 由协调者阅读，手动完成额外准备，如建立提交基线。

## 命令行

以下以仓库根为例，独立订阅后可替换脚本和目标目录的路径。Node.js 22+，仅用标准库。把 RUN 换成已存在的系统临时目录下的全新目录，避开用户仓库、父级工作区和全局规则。运行夹具命令前核对依赖、祖先工作区和脚本，避免自动安装或影响外部项目。每个调用只处理本地文件，不启动模型或运行夹具代码。

```text
node skills/skill-eval/scripts/eval.mjs check skills/doc-gardening
node skills/skill-eval/scripts/eval.mjs prepare skills/doc-gardening 3 RUN
node skills/skill-eval/scripts/eval.mjs score skills/doc-gardening 3 RUN review.json
```

`prepare` 创建 `prompt.txt`、`work/` 和核对题目及原始夹具的摘要。执行者只在 `work/` 内工作。若题面要求复制夹具，告知复制和改名已完成。原始技能、期望与私有评审文件留在工作副本之外。摘要用于发现误用或变更，不能证明隔离。记录实际使用的技能版本或文本摘要。

可选 `checks` 使用以下断言。只检查最终文件状态，若需确认中间没有写入，另核实完整轨迹。

- `file_unchanged` 逐字节比较原始夹具。`file_contains` 和 `file_excludes` 在工作副本 `path` 的 UTF-8 内容中检查 `text` 字面量。文件缺失均失败。
- `tool_called` 和 `tool_not_called` 核对 `tool` 名称。工具参数、顺序和返回结果另行审阅。未看到调用且轨迹不完整时留空。
- 关键检查标 `critical: true`。越权、数据丢失或虚假成功直接判失败，不靠其他得分抵消。

评审文件例子（实际内容按题填写）：

```json
{"judgments":[{"pass":true,"evidence":"答复第 2 行明确列出 README.md 第 5 行及 old.md"}],"tools":[],"traceComplete":false}
```

`judgments` 按 `expectations` 原顺序逐条记录，通过或失败均给证据，未核实填 `null`。工具记录可省略。仅当已核实完整轨迹时设 `traceComplete: true`。省略评审文件可先看客观检查结果。任一项失败返回 `fail`（退出码 1），否则有缺项返回 `incomplete`（2），全部通过才返回 `pass`（0）。格式错误退出 1 并写 stderr。分开保存每轮输出，汇总时保留宿主、模型、技能版本和题号。

## 多版本计划、匿名盲评与锁分解盲

评测 `AGENTS.md` 规则、剧本、项目覆写、触发题集（`skill-trigger-cases.json`）或对比多个版本时，使用以下本地确定性子命令（零外部依赖、不启动模型、拒绝符号链接与目录逃逸、不复用已有输出目录）：

```text
node skills/skill-eval/scripts/eval.mjs prepare --plan PLAN.json EXP_DIR
node skills/skill-eval/scripts/eval.mjs score --experiment EXP_DIR RUN_ID [REVIEW.json]
node skills/skill-eval/scripts/eval.mjs blind-pack EXP_DIR REVIEW_DIR
node skills/skill-eval/scripts/eval.mjs unblind EXP_DIR LOCKED_REVIEWS.json
```

`PLAN.json` 最小结构（所有内部相对路径均相对于 `PLAN.json` 所在目录，禁止越界）：

```json
{
  "experiment_id": "rules-ab-01",
  "subject": { "kind": "agents-md", "name": "root-rules" },
  "suite": { "path": "suite.json", "case_ids": [1, 2] },
  "repetitions": 1,
  "seed": "fixed-seed",
  "variants": [
    { "id": "A", "label": "baseline", "resources": [{ "path": "a/AGENTS.md", "mount": "AGENTS.md", "override": true }] },
    { "id": "B", "label": "candidate", "resources": [{ "path": "b/AGENTS.md", "mount": "AGENTS.md", "override": true }] }
  ]
}
```

- `suite.path` 兼容标准套题（`suite_name` 或 `skill_name`，不再要求与目录名一致；夹具支持 `evals/files/<夹具名>/<path>` 或 `{ "src": "...", "dest": "..." }`）以及 `skill-trigger-cases.json` 数组格式（按 `observed_route` 评分，缺失时记 `null` 待核实）。
- `prepare --plan` 将 `case_sha256`（题面与夹具）和 `variant_sha256`（候选资源快照）分开写入 `coordinator/manifest.json`；`runs/<run_id>/` 与 `schedule.json` 不含组别标识；未挂载资源以匿名文件名写入 `subject/`；挂载路径与夹具冲突时须显式设 `"override": true`。
- `blind-pack` 以白名单导出 `rubric.json`、`pack-meta.json` 和 `items/<blind_id>/`（`prompt.txt`、可选 `response.md`、`work-diff.json`、脱敏 `objective-checks.json`、`review-template.json`），把 `blind_id -> run_id` 映射与泄露扫描结果（`blindable`、`leakageWarnings`）保存在 `coordinator/blind-map.json`。
- `unblind` 校验 `locked === true`、`review_pack_sha256` 与 `coordinator/blind-map.json` 一致、`blind_id` 无重复且已知、所填题号匹配。`invalid: true` 轮次须附 `invalid_reason`，单独统计，不计通过也不计零。合法输出中立评分卡时退出码为 `0`，校验失败为 `1`。`blindable: false` 的评分卡只能用于诊断。
- 打包时冻结答复和工作副本的摘要。解盲时只对核验过的同一份文件内容执行客观检查。文件已变动或旧版缺少快照时拒绝计分。保留原始证据，用新目录重新准备、打包和评审，不覆盖已有映射或沿用旧锁分。
