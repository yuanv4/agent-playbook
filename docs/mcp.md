# UE4.27 MCP 使用指南

DSH、Codex、Claude Desktop、Claude Code、Antigravity IDE 等宿主均共用同一个本地 stdio 服务，可通过 Magpie 统一分发给全部 Agent，也可按需在各宿主单独注册。

[工具清单](#工具与参数) · [离线发现](#离线使用) · [保持编辑器会话](#保持编辑器会话) · [查询预检](#预检独立查询) · [动态动作](#动态加载编辑写入和运行控制动作) · [编辑预检](#查编辑参数和预检请求) · [蓝图续读](#分段读取大型蓝图) · [连接 Editor](#连接-editor-与确认操作) · [删除节点](#删除事件图节点) · [绑定 UnLua](#绑定-unlua-模块) · [结果不明时的处理](#执行边界与恢复) · [独立脚本](workflows/ue427-toolkit.md)

## 注册服务

使用 Node.js 22.19+（22 系列）或 24+。从仓库根运行 `npm run build`，入口为 `dist/mcp/bin/server.mjs`。独立 MCP 包解压后用 `bin/server.mjs`。单个 MCP 实例可跨多个 UE 项目复用；按宿主选一条命令，把引擎目录（可选）和入口换成实际绝对路径。

```powershell
codex mcp add --env "UE427_ROOT=C:/UE_4.27" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
claude mcp add --transport stdio ue427 --env "UE427_ROOT=C:/UE_4.27" -- node "C:/Playbook/dist/mcp/bin/server.mjs"
agy mcp add -e "UE427_ROOT=C:/UE_4.27" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
```

上面的 `claude` 和 `agy` 命令适用于各自的 CLI。桌面客户端在其 MCP 配置中注册同一个本地 Node.js 入口和环境变量。若宿主在 `PATH` 中找不到 `node`，改用其绝对路径。注册与状态检查见 [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)、[Claude Code](https://code.claude.com/docs/en/mcp) 和 [Antigravity](https://antigravity.google/docs/mcp/?tab=cli)。

| 服务进程环境变量 | 用途 |
| --- | --- |
| `UE427_ROOT` | 可选。指向已存在的本机 UE4.27 引擎安装目录，供桥接检查、准备、部署、构建计划、编译及实时读取的自动维护使用。支持 `engineRoot` 的操作优先用显式参数，其次用此变量，两者均省略时按 `.uproject` 的 `EngineAssociation` 查注册表。 |
| `UE427_IPC` | 仅 `1` 允许访问 Editor。紧跟环境参数再加 `--env UE427_IPC=1`（Antigravity 用 `-e UE427_IPC=1`）。 |
| `UE427_QUERY_DIALOG` | 默认使用宿主的 MCP 表单。可选 `windows`，仅当宿主未声明表单能力时允许新原生查询使用独立的 Windows 确认框。 |
| `UE427_MANIFEST` | 可选。指定时仅使用该静态清单（绝对路径）。未指定时按项目和会话查找[动态查询](#在当前编辑器会话授权查询)。 |
| `UE427_ARTIFACT_ROOT` | 仅配合 `UE427_MANIFEST` 使用（绝对路径）。默认取清单父目录。 |

Windows 上的本机文件和目录使用带盘符的绝对路径，如 `C:/UE_4.27`。服务拒绝 UNC、无盘符路径、符号链接和目录联接。UE 资产包名仍用 `/Game/…`。

## 工具与参数

用 `tools/list` 查参数，按原字段名提交 JSON 对象。成功响应的业务字段位于 `result` 内，下文省略此前缀。

| 工具 | 用途 |
| --- | --- |
| `ue427_bridge` | 桥的磁盘检查、运行态握手、构建准备、部署和验证 |
| `ue427_search` | AssetRegistry 搜索、蓝图节点搜索或离线资产盘点 |
| `ue427_read` | 发现读取配方和编辑参数、离线预检、读取资产或展开历史回执 |
| `ue427_edit` | 创建、CAS 批量编辑、保存指定资产包或执行原生编辑和写入动作 |
| `ue427_inspect_runtime` | 有界日志、运行状态、已有编译诊断和截图 |
| `ue427_play` | PIE、Automation 和原生运行控制动作 |
| `ue427_python` | 在启用 PythonScriptPlugin 的 Editor 内运行 Python |
| `ue427_build` | 构建计划、静态预检、编译或离线日志首错诊断 |
| `ue427_lookup` | 用 `project`、`session`、`requestId` 查询原请求状态和回执 |
| `ue427_performance` | 核验离线性能证据，或汇总单份帧耗 CSV |

## 离线使用

用 `ue427_read` 查询目录，无需项目或 Editor。省略 `target`，传 `{"action":"discover"}` 取索引，或用 `{"action":"discover","content":"blueprint.structure"}` 直接取该主题的参数和示例。带 `target` 的属性发现会访问 Editor。

- **项目范围**由 `project` 指向的 `.uproject` 确定。离线回执、资产盘点与截图限于该项目目录。仅凭 `source` 续读时，`source.project` 也须指向有效的本机 `.uproject`。`ue427_lookup` 必须传原项目。
- **续读**时原样传回 `source`，保留内容和选择条件。若有 `nextCursor`，将它传给 `cursor`。[固定蓝图结构](#分段读取大型蓝图)用 `projection`。编辑前重新读取当前值。
- **盘点资产**用 `ue427_search` 的 `inventory`。`roots` 指定项目内绝对目录，例如 `[{"directory":"C:/Projects/Demo/Content","mountPath":"/Game"}]`。跳过链接子目录，拒绝越界、链接根及重叠目录。查 `coverage.reasons`、`coverage.truncated` 和 `counts.omittedEntries`。
- **诊断构建**用 `ue427_build`，传 `{"action":"diagnose_log","logPath":"C:/Projects/Demo/Saved/Logs/build.log"}`。诊断成功后仍须查 `succeeded` 和 `firstCausalError`。`plan` 可检查本机进程，不接收 `session`。
- **核验性能**用 `ue427_performance`，传绝对路径 `csv`、`log`、`metadata` 及可选 `observationLog`。已有调用可省略 `action`，默认 `verify`。只有 CSV 时传 `{"action":"summarize","csv":"C:/Projects/Demo/Saved/Profiling/sample.csv","trimEdgeMs":1000}`，获取帧耗分位数、帧预算和长帧分布。CSV 摘要只描述本文件的观测，环境身份和收益需配套证据。

## 保持编辑器会话

先用 `ue427_bridge` 的 `check` 查看磁盘安装与进程归属。需要访问 Editor 时启用 IPC，按[握手与授权步骤](#连接-editor-与确认操作)继续。

| `check` 结果 | 下一步 |
| --- | --- |
| `deployment: "not_needed"` | 直接用 `status` 握手。运行中的 Editor 本身不要求升级。 |
| `deployment: "deferred"` | 经授权可先 `prepare`。保留当前任务与已有回执，继续独立工作。相关 Editor 自然退出后再 `check`，另行确认 `deploy`。没有后台部署。 |
| `deployment: "conflict"` | 核对冲突副本。维护时先备份，再手动移出插件搜索目录。 |
| `deployment: "available"` | 当前未发现阻塞进程。仅在确需升级时部署，替换前会再次检查。 |

`editorCount` 是总数。`editorScope.blocking` 包含同引擎、同项目及无法确定归属的进程。已确认无关的其他引擎可继续运行。部署后重新握手、读取目标并确认脏状态。单独调用 `verify` 只验证实时协议，不能证明同版本的磁盘文件已经更新。

当前桥接版本为 `0.12.3`（`Version 18`）。实时读取、截图、编辑和运行控制均要求当前构建。旧桥只能通过 `preflight` 或 `verify` 诊断版本差异，历史缓存不授予实时访问。已保存的回执仍可通过 `source` 离线分析。升级插件后需重新启动编辑器，用 `verify` 确认已加载新桥。旧的查询和动作 DLL 需按新构建标识重新准备。

## 预检独立查询

把计划中的常驻对象读取改为 `validate_query`。示例中的项目须存在，`session` 换成原握手值。

```json
{
  "action": "validate_query", "content": "blueprint",
  "project": "C:/Projects/Demo/Demo.uproject", "session": "demo",
  "target": "/Game/BP_Demo"
}
```

服务核对请求大小、宿主清单中的唯一条目、会话、桥版本字段和 DLL 摘要。成功时返回 `recipeId`、`queryHash`、`bridge` 与 `sha256`。预检不加载 DLL，不联系 Editor，也不验证实时会话、原生批准清单或资产驻留状态。实际读取要另行调用。缺少查询产物时先核对清单和独立 DLL。若问题只涉及蓝图结构，可单独授权读取 `blueprint.structure`。

### 在源码仓库单独编译查询

遇到 `query_artifact_unavailable`，先核对 `recovery.preparation` 的配方和摘要。源码仓库提供以下命令，独立 MCP 包能验证、暂存和调用已编译的候选，不包含构建器。默认只打印计划，不需要 Editor、引擎或项目文件。

```powershell
npm run prepare:query -- --recipe widget.tree
npm run prepare:query -- --request ./ue427-read.json
```

`--request` 接收原始 `ue427_read` 参数 JSON。受限的 `cpp.query` 必须使用这种方式。核对计划的 `queryHash` 和 `bridge`，确认要构建后，在有已编译 UE4.27 Editor 和 VS2019 的 Win64 机器上运行以下命令。受限纹理查询要求 4.27.2。

```powershell
npm run prepare:query -- --recipe widget.tree --build --engine-root C:/UE_4.27
```

UBT 在 `dist/queries/q-*/` 下新建的空项目中使用预编译引擎，只构建指定模块。该项目禁用默认引擎插件和已安装的桥，构建参数禁用 Hot Reload 和引擎产物变更。失败时查看该目录的 `BuildQuery.log`。成功后清理本次构建的中间文件，`query-candidate.json` 记录源码与 DLL 摘要、工具链、引擎 BuildId、导出入口和实际导入列表。命令不启动或关闭 Editor，不部署、不加载 DLL，也不修改批准清单。

### 在当前编辑器会话授权查询

**首次使用新 DLL 时，用户在当前宿主里确认一次。** 同一项目、同一 Editor 会话中的相同查询和清单可跨客户端复用。更换 DLL、清单内容、会话或撤销授权后需重新确认。加载资产、编辑、保存和构建等操作各自的权限保持独立。

1. 用 `ue427_bridge` 的 `preflight` 确认 `report.runtimePreflight.compatible` 为 `true`，`report.query_trust.version` 为 `ue427-session-query-v2`，取得 `report.session`。旧桥需要一次升级，可等编辑器自然退出后再部署。新版桥无需为新增查询重启或改 INI。
2. 首次对已驻留资产调用 `ue427_read` 时，代理将构建结果的 `evidence` 绝对路径作为 `queryCandidate` 传入。此参数仅适用于实时原生查询。已有会话清单时可省略。

```json
{
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话 GUID",
  "content": "widget.tree",
  "target": "/Game/UI/WBP_Main",
  "queryCandidate": "C:/Playbook/dist/queries/q-示例/query-candidate.json"
}
```

3. 宿主显示查询、项目、本次目标、DLL 来源和摘要。**DLL 拥有编辑器进程权限**，请核实代码来源。确认后，同一次请求会将候选写入项目的 `Saved/UE427EditorBridge/Queries/<session>/`、加载并读取。拒绝替换会保留原清单。后续读取省略 `queryCandidate` 即可。
4. Codex、Claude Desktop、Antigravity IDE 等客户端按连接时声明的 [MCP 表单能力](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) 协商。缺少表单时默认阻止首次加载。若用户预先设置了 `UE427_QUERY_DIALOG=windows`，仅此情形可用 Windows 窗口。拒绝、取消、超时或表单报错后禁止换渠道追问或自动重试。
5. 在 `report.query_trust.pins` 查看当前授权。应急撤销时可在 Editor 控制台使用 `UE427.Query.Revoke <queryHash>` 或 `UE427.Query.Revoke all`。最多同时批准 128 条。会话结束后授权失效，暂存文件保留。

宿主在确认后向 `%LOCALAPPDATA%/UE427EditorBridge/QueryApprovals/<session>/` 写入与请求 ID 绑定、有效期 30 秒的决定，调用结束时清理。原生桥核对项目、会话、撤销状态、清单、DLL 和导入，成功加载并找到入口后在内存记录清单摘要。此机制信任本机同一 Windows 账户和 MCP 宿主，无法隔离该账户下的恶意进程。工具参数不接受授权决定。

遇到 `query_session_approval_required` 或 `query_manifest_untrusted`，核对当前会话、授权和清单是否变化。源码仓库的 `stage:query` 仅供手动暂存，不授予运行权限。显式配置 `UE427_MANIFEST` 时仅使用静态清单，不能传 `queryCandidate`。该模式仍需核对 Editor 的 `[UE427EditorBridge.QueryTrust]` 配置（`ManifestPath`、`ManifestSha256`、`ArtifactRoot`）。

## 动态加载编辑、写入和运行控制动作

用 `ue427_bridge` 的 `preflight` 检查 `report.runtimePreflight.compatible` 为 `true`，`report.action_trust.version` 为 `ue427-session-action-v1`，且能力列表包含 `native_action_v1`。只支持查询授权的旧桥需要先升级一次。之后可在同一项目、同一编辑器会话中新增、替换和撤销动作，无需重启编辑器。MCP 服务更新后，已连接客户端需重新连接以刷新工具参数。

| MCP 工具 | `action` | `slot` 示例 | 仓库示例与作用 |
| --- | --- | --- | --- |
| `ue427_edit` | `native` | `edit.bounds` | `native/ActionExamples/EditWorld.inl` 检查当前世界路径和期望值，在撤销组内修改世界边界检查开关，不保存 |
| `ue427_edit` | `native` | `write.note` | `native/ActionExamples/WriteNote.inl` 在项目 Saved 下新建文件，拒绝覆盖 |
| `ue427_play` | `native` | `control.fps` | `native/ActionExamples/ControlFPS.inl` 检查帧率上限后修改进程设置 |

**只加载审查过的 DLL。** 原生代码拥有编辑器进程权限。动作分类决定工具路由和忙碌检查，无法限制 DLL 实际能做的事。编辑与写入在 PIE 中被阻止，运行控制沿用播放控制的忙碌检查。内置批次、保存、PIE 归属校验和查询授权规则保持独立。自定义动作需自行校验目标、期望值、写入范围和运行归属。一次调用只实现一个明确操作，编辑和保存分开提交。不要用动作绕过已有工具的限制。

### 构建和调用

在源码仓库用本地 Win64 UE4.27 和 VS2019 构建。省略 `--build` 可只看计划和代码摘要。MCP 不接收 C++ 源码，也不会自动编译。独立 MCP 包可直接使用已有构建证据。

```powershell
npm run prepare:action -- --slot write.note --file native/ActionExamples/WriteNote.inl --build --engine-root C:/UE_4.27
```

将输出中的 `evidence` 绝对路径填入 `actionCandidate`。下例传给 `ue427_edit`，会实际创建文件。

```json
{
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话 GUID",
  "action": "native",
  "slot": "write.note",
  "target": "Saved/ActionNote.txt",
  "params": { "text": "Demo" },
  "actionCandidate": "C:/Playbook/dist/actions/a-示例/action-candidate.json"
}
```

- **新增和替换**。同一 `slot` 对应一个生效版本。先确认信任新 DLL 和清单，再单独确认本次执行的目标及参数。任一表单拒绝、取消或超时即停止。不会自动换渠道重试，`UE427_QUERY_DIALOG=windows` 仅供查询使用。
- **再次调用**。省略 `actionCandidate` 使用已生效版本。跨客户端仅复用代码授权，**每次执行都需 MCP 表单确认**。用 `preflight` 的 `report.action_trust.pins` 查看动作名和清单摘要，最多 128 项。授权变化会使等待中的旧许可失效。
- **撤销**。在编辑器控制台执行 `UE427.Action.Revoke write.note`，或用 `UE427.Action.Revoke all` 清空动作授权。不会撤销查询、回滚已执行的操作或中断正在运行的代码。撤销或切换会话后，须重新提供候选并确认。
- **失败处理**。加载前失败保留原版本。新 DLL 通过核验、加载且找到入口后成为生效版本，即使随后业务执行失败。检查回执 `slot`、`manifest`、`sha256`、`result` 和 `possibly_modified`。超时或结果不明时用 `ue427_lookup` 按原项目、会话和请求 ID 回查，并核实现场，禁止自动重放。

### 实现和授权边界

本地源文件实现 `bool RunAction(const TSharedRef<FJsonObject>& Input, const TSharedRef<FJsonObject>& Result)`。输入为 `slot`、`target` 和 `params`，序列化后最多 8 KiB。构建脚本生成独立的 `UE427ActionRun` 入口并根据返回值设置 `result.status`。动作必须在游戏线程同步完成，返回即卸载 DLL。禁止遗留回调、线程、静态注册、对象类型或指向模块内代码的引用。输出上限 1 MiB，30 秒预算在返回时检查，不能强制终止原生代码。

服务按内容摘要将 DLL 和清单暂存到项目 `Saved/UE427EditorBridge/Actions/<session>/`，会话结束后文件保留。每次确认后，宿主在 `%LOCALAPPDATA%/UE427EditorBridge/ActionApprovals/<session>/` 创建 30 秒有效的一次性许可，绑定项目、会话、授权状态、请求 ID、动作名、新旧清单摘要和完整输入。桥在加载前校验并消费许可，独立核对引擎、模块摘要、导入和入口。与查询一样，该机制信任本地 Windows 账户和 MCP 宿主，清单和源码摘要不能证明代码来源。

## 查编辑参数和预检请求

用 `ue427_read` 的 `discover` 和 `editAction` 查批次。指定 `op` 可取 `operationSchema`，`#/$defs/…` 从该对象根部解析。材质批次省略 `op`。

| 目标 | 传给 `ue427_read` 的参数 |
| --- | --- |
| 列出蓝图和 UMG 操作 | `{"action":"discover","editAction":"batch"}` |
| 查新增变量的字段及类型 | `{"action":"discover","editAction":"batch","op":"add_variable"}` |
| 查数据表增行的期望值 | `{"action":"discover","editAction":"data_batch","op":"add_row"}` |
| 查材质参数的期望值 | `{"action":"discover","editAction":"material_batch"}` |
| 查 Actor 变换操作 | `{"action":"discover","editAction":"actor_batch","op":"set_transform"}` |

预检只传 `action` 和 `edit`。在 `edit` 内填写完整的 `ue427_edit` 参数，包括 `project` 的绝对路径和 `session`。以下示例仅检查保存请求。

```json
{
  "action": "validate_edit",
  "edit": {
    "action": "save", "project": "C:/Projects/Demo/Demo.uproject",
    "session": "demo", "packages": ["/Game/BP_Demo"]
  }
}
```

`status="valid"` 表示本地参数、引用和大小检查通过。含项目、会话与请求 ID 的完整请求最多 65,536 个 UTF-8 字节。`published=false`、`liveStateChecked=false` 表示未提交、未检查实时状态。执行前核对当前会话、目标、脏状态与期望值，另行授权后将 `edit` 内的对象传给 `ue427_edit`。

## 分段读取大型蓝图

首次读取 `content="blueprint.structure"` 可能加载蓝图。用 `coverage.completeForScope` 判断原生采集是否完整，`output.omissions` 说明省略原因。离线翻页只能取回已采集的事实。

1. 若输出超预算，从 `graphIndex` 取节点路径。索引也放不下时，从 `recovery.collections` 查数组长度，用 `{"pointer":"/graphs/0/name"}` 定位第一张图。
2. 之后调用 `ue427_read`，原样传回 `source` 并设置 `projection`。用 `{"pointer":"/graphs/0/nodes","offset":0,"limit":2}` 取前两个节点，用 `{"pointer":"/graphs/0/nodes/1/pins","offset":0,"limit":4}` 取第二个节点的前四个引脚。
3. 有 `nextProjection` 时把它作为新的 `projection`。窗口仍超预算时保持 `offset`，减小 `limit` 或深入到具体字段。

## 连接 Editor 与确认操作

1. 用 `ue427_bridge` 的 `check` 检查磁盘安装。访问 Editor 前先获授权并设置 `UE427_IPC=1`。用 `status` 或 `preflight` 核对项目、能力与会话，`verify` 核对已加载的桥。
2. 实时查询、编辑和运行控制带上项目与握手返回的 `session`。例如给 `ue427_search` 传 `{"action":"assets","packagePath":"/Game","project":"C:/Projects/Demo/Demo.uproject","session":"替换为本次握手返回的会话"}`。会话变更后重新核对身份和初值。
3. 除[会话查询](#在当前编辑器会话授权查询)外，加载资产、编辑、写文件、运行控制、编译和桥维护还需 [MCP 表单](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)（`elicitation/create`）。用户逐步确认参数和影响，缺少表单能力、拒绝或取消均会阻止该步骤。

`ue427_search` 的 `graph` 以及 `ue427_read` 的 `blueprint.structure`、`data.structure` 和 `material.structure` 可能加载目标与依赖并触发 PostLoad 或回调。`properties`、`widget.tree` 等查询需要会话授权或已批准的静态清单。清单格式为 `ue427-query-artifacts-v1`，以 `recipeId` 和 `queryHash` 唯一匹配。服务核对会话、引擎标识格式、桥版本、工具链与策略字段、导入列表、预算、DLL 路径和 SHA-256，Editor 再核对批准清单与运行时身份。缺少适用清单时检查 `query_artifact_unavailable`。查询不会自动编译或部署，`registry` 族和 `static_mesh` 禁用实时读取。

## 删除事件图节点

握手须报告 `blueprint_delete_nodes_v1`。从最新 `blueprint.structure` 回执中选定一张可编辑的顶层 K2 事件图。`graph` 传 `{ "name": "EventGraph" }` 或 `{ "guid": "图的 GUID" }`。填写该图删除前的节点总数 `expectedNodeCount`（含注释，1 至 256），再从该图 `nodes[].guid` 复制要删除的节点 GUID。以下操作可放入 `batch.operations`。

```json
{
  "opId": "remove_events", "op": "delete_nodes",
  "graph": { "name": "EventGraph" }, "expectedNodeCount": 2,
  "nodeGuids": ["0123456789ABCDEF0123456789ABCDEF", "11111111111111111111111111111111"]
}
```

清空整张图时，先核对采集完整性，再将全部 GUID 放进同一条操作。GUID 必须非零且不重复。节点删除会断开相应连线，拒绝函数图、受保护节点、折叠图节点和时间轴。`compileAfter` 须为 `true`（默认）。执行后核对 `end_boundary`、`remaining_count` 和编译结果，重新读取确认后另行 `save`。

## 绑定 UnLua 模块

握手须报告 `blueprint_unlua_bind_v1`，项目须加载 UnLua。可先把以下对象作为 `edit` [离线预检](#查编辑参数和预检请求)，核实当前值后再传给 `ue427_edit`。

```json
{
  "action": "batch", "asset": "/Game/BP_Demo",
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话",
  "batch": {
    "expectedDirty": false,
    "operations": [{
      "opId": "bind_lua", "op": "unlua_bind", "expectedModule": "",
      "module": "Demo.UI.WBP_Main"
    }]
  }
}
```

未添加接口或 `GetModuleName` 返回空串时，`expectedModule` 填空串。改绑仅支持直接返回字符串常量，填写现有模块名并区分大小写。新旧模块名须不同，最多 256 字符，按点号分段，每段匹配 `[A-Za-z_][A-Za-z0-9_]*`。

`end_boundary` 记录事务结束、显式编译前的绑定值。该操作只改蓝图内存。自行准备 Lua 脚本，用 `ue427_edit` 的 `save` 单独保存资产。

## 执行边界与恢复

1. 编辑前重读目标，使用实际观测值、精确浮点值与脏状态。批次在首错处停止，检查已生效的部分。撤销组不保证完整回滚。蓝图批次 `compileAfter` 默认开启，关闭它仍可能触发结构编译。创建、编译和保存分别确认。保存用 `ue427_edit` 的 `save` 并明列 `packages`，例如 `["/Game/BP_Demo"]`，随后读回。
2. 截图在 `output_path` 提供项目内的绝对 PNG 路径，MCP 回执返回路径。替换文件需 `overwrite: true`。启动 PIE 或 Automation 后保留 `run_id`，停止时使用同一会话。收到 `stop_requested` 或取消等待后，查询状态直至确认终止。Python 在 Editor 中无沙箱，执行前核对全部代码与影响并单独授权。
3. `ue427_build` 的 `compile` 在项目文件旁创建 `.ue427-build.lock` 后缀的锁目录，多会话间共享互斥。跳过静态检查、关闭 Editor 和成功后重开分别确认。`mode: "live_coding"` 与 `headerChanged: true` 冲突。当前桥声明 `compile_supported=false` 时 Live Coding 不可用。构建结果不明时检查 `lockPath`、所有者、构建进程树与回执，在确认结束前保留锁。
4. `ue427_bridge` 的 `prepare` 只构建缓存。`deploy` 影响使用同一引擎的所有项目，缓存构建、引擎部署、项目启用覆盖和重开分别确认。按[编辑器归属](#保持编辑器会话)判断阻塞，维护操作拒绝 `closeEditor: true`。已部署后拒绝重开时，保留部署和备份信息。

检查结果中的 `ok`、`result` 或 `error`、`code`、`output.complete` 和 `truncated`。构建可使用自身的 `timeoutMs`，工具返回内容可用对应 schema 中的预算字段限制。取消请求会传给核心，外部进程和 Editor 操作可能仍在执行。

请求已发出但结果不明时，保留 `project`、`session`、`requestId`、`receiptPath` 和 `recovery`。调用 `ue427_lookup` 时沿用原项目、原会话和请求 ID，即使 Editor 已重启。`accepted`、`running`、`not_found` 或 `unknown` 时保留未完成状态。`completed` 后仍要核对回执状态和已生效部分。禁止自动重放编辑、保存、脚本、构建或部署。
