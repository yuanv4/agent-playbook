---
id: ue427.diagnose
protected_steps:
  - reproduce
  - hypotheses
  - observe
  - repair
  - review
---

# 用观测区分原因

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_*` 工具；工具缺失或服务未就绪时先按 [mcp-and-bridge](../procedures/mcp-and-bridge.md) 流程排查。

## 输入

从原始症状、事件时间、checkout/版本、平台与配置、最短复现、调用栈或性能样本开始。现有日志只读；保留首个有效错误和上下文，不把连锁错误逐个修。

## 步骤

1. **[context] 项目上下文**：按需读取目标项目的术语、目录约定与适用范围（可由项目补丁替换）。
2. **[reproduce] 固定样本**：仅核验既有性能证据时无需连 Editor 或桥。获准新采集才查[性能探针](../references/performance-probes.md)。GC 检查包括 FGCObject。区分确定复现和偶发样本，记录频率依据、输入、地图切换/对象销毁时序。性能调查或核验已有 CSV、原生日志与 A/B 证据时，先读取[性能证据流程](../references/performance.md)，固定测量口径、环境和 allowed_io，再选择归因、离线复算或获准的采集。没有可比有效样本不声称优化。仅核验既有证据时，按该流程交回结论并停止。
3. **[hypotheses] 鉴别假设**：只列目前最有根据的两个原因，为它们选择会产生不同结果的一项观测。例如关卡退出后回调解引用，区分对象已销毁与异步回调顺序。按 [GC 和版本事实](../references/ue427-reference.md) 检查真实强持有者、弱引用和非 UObject 引用报告，不以“加个空判断”掩盖错误所有权。
4. **[observe] 采集观测**：在编辑器内定位运行时问题时，优先用 `ue427_inspect_runtime`（`logs` 有界游标、`state` 运行态与既有编译诊断、PIE/Automation 状态）、必要时 `ue427_screenshot` 与 `ue427_play`（可控 PIE / Automation）获取可复验观测。若设备/编辑器不可用，交唯一必要的下一观测和每个结果意味着什么，明确原因尚未证实。
5. **[repair] 根因移交**：原因已定位再改最小源头并重放原输入：局部资产/玩法切片可交 [develop](develop.md)，生命周期/网络/系统边界交 [system-change](system-change.md)。传递结构化根因与证据摘要，不要倾倒整份日志。
6. **[review] 独立审查**：Crash 或高影响修复完成后做独立只读风险审查，核对差异、原复现、回归证据和剩余风险。

## 完成与停止

能用观测排除竞争原因并通过原复现才认定根因修复；否则输出“未定位”及一项下一观测。只读诊断可以完成证据分析，不能声称修复已验证。

若同级存在技能 `how`、`why`、`diagnosing-bugs`、`benchmark-checklist`、`principle-fix-root-causes` 或 `principle-explain-the-number`（按 `SKILL.md` 同级路径读取）可按需配合，缺失时按本剧本独立完成。
