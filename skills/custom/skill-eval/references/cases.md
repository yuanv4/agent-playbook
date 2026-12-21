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
node skills/custom/skill-eval/scripts/eval.mjs check skills/custom/doc-gardening
node skills/custom/skill-eval/scripts/eval.mjs prepare skills/custom/doc-gardening 3 RUN
node skills/custom/skill-eval/scripts/eval.mjs score skills/custom/doc-gardening 3 RUN review.json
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
