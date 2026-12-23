---
name: ue427
description: UE4.27 项目开发、资产与蓝图编辑、UMG、PIE 验证、Runtime 模块与 RPC 权威迁移、Crash 和性能 CSV 诊断、UBT/Cook/Shipping 打包、stdio MCP 注册与 Editor 原生桥维护。按目标选择剧本，保留原授权与验收条件。
disable-model-invocation: true
---

# UE4.27 工作模式

## 不可妥协红线

- 首轮先复述用户目标、验收条件与最小改动范围，从下表匹配唯一主剧本，把合并后的步骤写入 todolist 再推进。
- 派发任何子代理时，kickoff 首行必须写 `先读取 <path>/worker.md`（`<path>` 为本技能目录绝对路径，详见 [worker.md](worker.md)）；因 `/ue427` 禁用自动触发，子代理默认看不到本技能。
- 离线优先，离线能力不依赖 Editor 或子进程；实时访问默认启用（设 `UE427_IPC=0` 可强制离线）。所有宿主经统一 `altair-mode` 插件提供的 MCP 服务调用 16 个按风险拆分的工具，服务按真实副作用声明 `ToolAnnotations`（7 个只读/离线工具标 `readOnlyHint: true`，9 个加载/写盘/编辑/运行控制/编译/维护/原生/Python 工具标 `readOnlyHint: false`，不要求 `elicitation/create`）；个人 11/5 放行偏好在宿主审批配置中声明。
- 双模式协同：`/ue427` 是 UE4.27 领域快捷入口；从 `/altair-mode` 检查点切入时执行本域主剧本并在完成后返回原阶段，**严禁与 `/altair-mode` 互相递归启动**。
- 编辑（`ue427_edit`）与保存（`ue427_save`）分离；禁止静默 Hot Reload；审批拒绝、取消或超时即停，不换渠道重试（只读参数或选择器错误可修正重查）。
- 结果不明时保留 `project`、`session`、`requestId`、`receiptPath` 与 `recovery`，用 `ue427_lookup` 回查，禁止自动重放。

## 项目覆写

执行前检查目标项目 `.agents/playbooks/ue427/`。若存在，从本技能目录运行 [scripts/check-playbooks.mjs](scripts/check-playbooks.mjs)，命令为 `node scripts/check-playbooks.mjs <project-root> --show`。显式读取 `project.yaml`（若有）与对应剧本的 `*.md` 补丁，按文件名和文内顺序仅应用条件匹配项。`when` 只供判断，绝不执行。条件不匹配的 Replace 使用 fallback 原文。补丁只能补充或收紧，不能覆盖受保护步骤或扩大权限。无法解析、条件不明、违反安全规则或冲突时停止并报错。

## 按目标选择

| 入口 | 适用任务 | 相邻反例与接力 |
| --- | --- | --- |
| [日常开发](playbooks/develop.md) | HUD、数据、材质、Actor 和行为验证 | RPC 权威迁移转系统变更，未知故障转诊断 |
| [系统变更](playbooks/system-change.md) | Runtime 拆分、状态流与反射契约 | 局部改值走开发，未知构建首错先走打包 |
| [运行诊断](playbooks/diagnose.md) | Crash、异步异常、性能 CSV | Cook 失败转打包，定位后转开发或系统变更 |
| [构建打包](playbooks/build-package.md) | UHT、UBT、Live Coding、UAT、Gradle | 包后闪退转诊断，依赖泄漏转系统变更 |

纯 MCP 注册排查、工具缺失、通信失败或桥维护直达 [MCP 与桥](procedures/mcp-and-bridge.md)。切换阶段前保存[检查点](procedures/checkpoint-resume.md)，专项结束返回原阶段核对验收。

## 插件内同级技能按需协同（可选）

同一插件内同级技能位于本 `SKILL.md` 所在目录的同级路径 `../<name>/SKILL.md`（相对本文件）。命中下方场景时先读取对应技能全文再执行；缺失时自动降级，仅凭本目录独立完成。

| 触发场景 | 协同方式 |
| --- | --- |
| 代码路径与历史动机 | 通用调查流程可切 `/altair-mode` `investigation` 剧本（不递归重入模式） |
| 跨边界设计与影响面 | `codebase-design`、`blast-radius` |
| 复杂缺陷排查与性能数据核验 | `diagnosing-bugs`、`benchmark-checklist` |
| 低成本回归测试与对抗式审查 | `tdd`、`interrogate` |
| 核心验收、根因与边界原则 | `principle-prove-it-works`、`principle-fix-root-causes`、`principle-boundary-discipline`、`principle-sequence-verifiable-units` |

## 子代理分工

- 主会话拥有主剧本、todolist 与所有子代理派发；大回执筛选、只读代码/日志追踪与独立只读审查优先委托子代理以保护主上下文。
- kickoff 除首行 `worker.md` 路径外，只传目标、范围、文件路径与验收条件；默认起新子代理，仅在必须复用未提交改动或运行中进程时续接。主会话对 diff 与回执负总责。

## 回复与验收

- 结论先行，短句陈述；每条断言附真实观察、回执路径或运行/构建实测证据，未验证项明确标出；不把本可自行运行的检查推给用户。

## 工具分工（16 个）

| 工具 | 类别 | 用途与关键边界 |
| --- | --- | --- |
| `ue427_read` | 只读/离线 | `discover`、`validate_edit`、`validate_query`、历史回执续读与投影；不连 Editor |
| `ue427_search` | 只读 | `assets`（AssetRegistry 索引）、`inventory`（离线清单）；不加载资产 |
| `ue427_inspect_runtime` | 只读 | `logs`、`state`、`pie_status`、`automation_list`、`automation_status` |
| `ue427_bridge` | 只读 | `status` / `preflight` / `check` / `verify`；不含维护写操作 |
| `ue427_build` | 只读 | `plan`、`check`（静态预检）、`diagnose_log`；不含编译 |
| `ue427_lookup` | 只读 | 按原项目、会话、`requestId` 回查不明请求状态与回执 |
| `ue427_performance` | 只读/离线 | 离线性能证据 `verify` 或单份帧耗 CSV `summarize` |
| `ue427_load` | 加载读 | `blueprint.structure`、`data.structure`、`material.structure`、`graph`（可能触发 PostLoad） |
| `ue427_screenshot` | 写文件 | 项目内绝对 PNG 截图（显式 `overwrite`；默认仅返路径，可选 `inlineImage: true`；`-NullRHI` 拒绝） |
| `ue427_edit` | 写内存 | `create_blueprint`、`batch`、`data_batch`、`material_batch`、`actor_batch`（不落盘） |
| `ue427_save` | 写磁盘 | 显式 `packages[]` 保存 `.uasset/.umap`，禁 PIE |
| `ue427_play` | 运行控制 | `pie_start`/`pie_stop`、`automation_run`/`automation_stop`（仅停自有 PIE） |
| `ue427_compile` | 编译 | 单并发锁 UBT/Live Coding；禁静默 Hot Reload；关重开 Editor 需显式传参 |
| `ue427_bridge_maintain` | 桥维护 | `prepare`（缓存）、`deploy`（共享插件，需先 `prepare`、禁 `closeEditor`、改 `.uproject` 需显式 `enableProject: true`） |
| `ue427_native` | 原生 DLL | `mode=query`（常驻查询/`cpp.query`）或 `mode=action`（`edit.*`/`write.*`/`control.*`） |
| `ue427_python` | 任意代码 | 编辑器内 Python（如 [SoundWave](references/audio-soundwave.md)），无沙箱，禁 PIE |
