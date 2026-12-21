# UE4.27 MCP 使用指南

DSH、Codex、Claude Code、Antigravity 等宿主均共用同一个本地 stdio 服务，可通过 Magpie 统一分发给全部 Agent，也可按需在各宿主单独注册。

[工具清单](#工具与参数) · [离线发现](#离线使用) · [编辑预检](#查编辑参数和预检请求) · [蓝图续读](#分段读取大型蓝图) · [连接 Editor](#连接-editor-与确认操作) · [删除节点](#删除事件图节点) · [绑定 UnLua](#绑定-unlua-模块) · [结果不明时的处理](#执行边界与恢复) · [独立脚本](workflows/ue427-toolkit.md)

## 注册服务

使用 Node.js 22.19+（22 系列）或 24+。从仓库根运行 `npm run build`，入口为 `dist/mcp/bin/server.mjs`。独立 MCP 包解压后用 `bin/server.mjs`。单个 MCP 实例可跨多个 UE 项目复用；按宿主选一条命令，把引擎目录（可选）和入口换成实际绝对路径。

```powershell
codex mcp add --env "UE427_ROOT=C:/UE_4.27" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
claude mcp add --transport stdio ue427 --env "UE427_ROOT=C:/UE_4.27" -- node "C:/Playbook/dist/mcp/bin/server.mjs"
agy mcp add -e "UE427_ROOT=C:/UE_4.27" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
```

若宿主在 `PATH` 中找不到 `node`，改用其绝对路径。注册与状态检查见 [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)、[Claude Code](https://code.claude.com/docs/en/mcp) 和 [Antigravity](https://antigravity.google/docs/mcp/?tab=cli)。

| 服务进程环境变量 | 用途 |
| --- | --- |
| `UE427_ROOT` | 可选。指向已存在的本机 UE4.27 引擎安装目录，供桥接检查、准备、部署、构建计划、编译及实时读取的自动维护使用。支持 `engineRoot` 的操作优先用显式参数，其次用此变量，两者均省略时按 `.uproject` 的 `EngineAssociation` 查注册表。 |
| `UE427_IPC` | 仅 `1` 允许访问 Editor。紧跟环境参数再加 `--env UE427_IPC=1`（Antigravity 用 `-e UE427_IPC=1`）。 |
| `UE427_MANIFEST` | 可选。宿主提供的已批准查询产物清单（绝对路径）。 |
| `UE427_ARTIFACT_ROOT` | 仅配合 `UE427_MANIFEST` 使用（绝对路径）。默认取清单父目录。 |

Windows 上的本机文件和目录使用带盘符的绝对路径，如 `C:/UE_4.27`。服务拒绝 UNC、无盘符路径、符号链接和目录联接。UE 资产包名仍用 `/Game/…`。

## 工具与参数

用 `tools/list` 查参数，按原字段名提交 JSON 对象。成功响应的业务字段位于 `result` 内，下文省略此前缀。

| 工具 | 用途 |
| --- | --- |
| `ue427_bridge` | 桥的磁盘检查、运行态握手、构建准备、部署和验证 |
| `ue427_search` | AssetRegistry 搜索、蓝图节点搜索或离线资产盘点 |
| `ue427_read` | 发现读取配方和编辑参数、离线预检、读取资产或展开历史回执 |
| `ue427_edit` | 创建、CAS 批量编辑或保存指定资产包 |
| `ue427_inspect_runtime` | 有界日志、运行状态、已有编译诊断和截图 |
| `ue427_play` | PIE 与 Automation 运行控制 |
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
3. 加载、编辑、写文件、运行控制、编译和桥维护还需 [MCP 表单](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)（`elicitation/create`）。用户逐步确认参数和影响，缺少表单能力、拒绝或取消均会阻止该步骤。

`ue427_search` 的 `graph` 以及 `ue427_read` 的 `blueprint.structure`、`data.structure` 和 `material.structure` 可能加载目标与依赖并触发 PostLoad 或回调。`properties`、`widget.tree` 等查询还需配置 `UE427_MANIFEST`。清单格式为 `ue427-query-artifacts-v1`，以 `recipeId` 和 `queryHash` 唯一匹配。服务核对会话、引擎标识格式、桥版本、工具链与策略字段、导入列表、预算、DLL 路径和 SHA-256，Editor 再核对批准清单与运行时身份。缺少适用清单时检查 `query_artifact_unavailable`。查询不会自动编译或部署，`registry` 族和 `static_mesh` 禁用实时读取。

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
4. `ue427_bridge` 的 `prepare` 只构建缓存。`deploy` 影响使用同一引擎的所有项目，缓存构建、引擎部署、项目启用覆盖和重开分别确认。运行中的 Editor 会阻止部署，维护操作拒绝 `closeEditor: true`。已部署后拒绝重开时，保留部署和备份信息。

检查结果中的 `ok`、`result` 或 `error`、`code`、`output.complete` 和 `truncated`。构建可使用自身的 `timeoutMs`，工具返回内容可用对应 schema 中的预算字段限制。取消请求会传给核心，外部进程和 Editor 操作可能仍在执行。

请求已发出但结果不明时，保留 `project`、`session`、`requestId`、`receiptPath` 和 `recovery`。调用 `ue427_lookup` 时沿用原项目、原会话和请求 ID，即使 Editor 已重启。`accepted`、`running`、`not_found` 或 `unknown` 时保留未完成状态。`completed` 后仍要核对回执状态和已生效部分。禁止自动重放编辑、保存、脚本、构建或部署。
