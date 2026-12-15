# UE4.27 MCP 使用指南

UE4.27 MCP 是供 Codex、Claude Code 和 Antigravity 共用的本地 stdio 服务。DSH 可使用原生适配器。

## 注册服务

使用 Node.js 22.19+（22 系列）或 24+。从仓库根目录运行 `npm run build` 得到 `dist/mcp/bin/server.mjs`，或从已打包的 MCP 服务归档解包后定位 `bin/server.mjs`。把示例中的路径换成实际项目工作目录和该入口文件的绝对路径，然后按宿主选择命令。

```powershell
codex mcp add --env "UE427_ROOT=C:/Projects/Demo" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
claude mcp add --transport stdio --env "UE427_ROOT=C:/Projects/Demo" ue427 -- node "C:/Playbook/dist/mcp/bin/server.mjs"
agy mcp add -e "UE427_ROOT=C:/Projects/Demo" ue427 node "C:/Playbook/dist/mcp/bin/server.mjs"
```

宿主启动 `node` 并通过 stdio 与服务通信。若宿主的 `PATH` 中没有 Node.js，使用 Node 可执行文件的绝对路径。注册和查看服务状态的命令见宿主官方文档。 [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Claude Code](https://code.claude.com/docs/en/mcp) · [Antigravity](https://antigravity.google/docs/mcp/?tab=cli)

| 服务进程环境变量 | 用途 |
| --- | --- |
| `UE427_ROOT` | 必填。指定绝对工作目录，通常为 `.uproject` 所在目录。项目与本地文件路径受该目录约束，越界请求会被拒绝。 |
| `UE427_IPC` | 仅 `1` 允许与 Editor 通信。可在注册命令中增加 `--env UE427_IPC=1`，Antigravity 使用 `-e UE427_IPC=1`。 |
| `UE427_MANIFEST` | 可选。宿主配置的已批准查询产物清单，可位于 `UE427_ROOT` 之外。 |
| `UE427_ARTIFACT_ROOT` | 可选。宿主配置的查询产物根目录，可位于 `UE427_ROOT` 之外，默认使用清单的父目录。 |

## 工具与参数

通过客户端发现工具（MCP `tools/list`）并传入 JSON 参数对象。字段沿用 UE 核心 schema，例如 `packagePath`、`maxOutputBytes`、`parentClass`。运行时工具中已有的 `output_path`、`run_id` 等字段也按 schema 原样传入。

| 工具 | 用途 |
| --- | --- |
| `ue427_bridge` | 桥的磁盘检查、运行态握手、构建准备、部署和验证 |
| `ue427_search` | AssetRegistry 搜索、蓝图节点搜索或离线资产盘点 |
| `ue427_read` | 发现读取配方、读取 UE 资产结构或离线展开历史回执 |
| `ue427_edit` | 创建、CAS 批量编辑或保存指定资产包 |
| `ue427_inspect_runtime` | 有界日志、运行状态、已有编译诊断和截图 |
| `ue427_play` | PIE 与 Automation 运行控制 |
| `ue427_python` | 在启用 PythonScriptPlugin 的 Editor 内运行 Python |
| `ue427_build` | 构建计划、静态预检、编译或离线日志首错诊断 |
| `ue427_lookup` | 用 `project`、`session`、`requestId` 查询原请求状态和回执 |
| `ue427_performance` | 用 `csv`、`log`、`metadata` 及可选 `observationLog` 核验离线性能证据 |

## 离线使用

先调用 `ue427_read`，参数传 `{"action":"discover"}`，无需项目或 Editor。可传 `content` 缩小读取目录范围。`ue427_build` 的 `diagnose_log` 使用 `{"action":"diagnose_log","logPath":"logs/build.log"}`。检查 `result.succeeded` 和 `firstCausalError` 以区分诊断是否成功与构建是否成功。

- 相对本地路径按 `UE427_ROOT` 解析。`ue427_lookup` 须传原项目。其他工具需要项目时可显式传 `project`，省略时只检查 `UE427_ROOT` 目录下的 `.uproject`，且必须恰好找到一个。调用参数中的项目、显式引擎和缓存目录、日志与性能文件都受 `UE427_ROOT` 约束。项目文件仅标识目标，运行时版本由握手核实。
- 历史读取的 `source` 保留原请求、会话、构建、选择条件及 `receiptPath`。分页沿用同一来源和 `cursor`。回执记录历史观测，编辑前重新读取当前值。
- `ue427_search` 的 `inventory` 使用明确的 `roots`，例如 `[{"directory":"C:/Projects/Demo/Content","mountPath":"/Game"}]`。检查 `coverage` 中的遗漏和截断。跳过重定向子目录，拒绝越界、链接根和重叠挂载。
- `ue427_performance` 的结论基于样本原始字节、身份和可比性。`ue427_build` 的 `plan` 可检查本机进程，离线计划不接收 `session`。

## 连接 Editor 与确认操作

1. 使用 `ue427_bridge` 的 `check` 检查磁盘安装。确认已获准通信并启用 `UE427_IPC=1` 后，用 `status` 或 `preflight` 核对项目、运行时能力和会话。`verify` 检查实际加载的桥是否兼容。
2. 所有实时操作都要求 `UE427_IPC=1`。握手后，后续实时查询、编辑和运行控制带上项目与返回的 `session`。例如调用 `ue427_search`，传入 `{"action":"assets","packagePath":"/Game","project":"C:/Projects/Demo/Demo.uproject","session":"替换为本次握手返回的会话"}`。会话改变后重新核对身份和初值。
3. 可能加载资产、编辑或写入文件，以及运行控制、编译和桥维护，同时要求 `UE427_IPC=1` 和客户端支持 MCP 表单确认（`elicitation/create`）。表单展示当前步骤、参数和预计影响，由用户逐步确认。客户端缺少表单能力或用户拒绝、取消时，服务拒绝该步骤。 [MCP 表单规范](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

`ue427_search` 的 `graph` 以及 `ue427_read` 的 `blueprint.structure`、`data.structure` 和 `material.structure` 可能加载目标与依赖并触发 PostLoad 或回调。`properties`、`widget.tree` 等查询还需配置 `UE427_MANIFEST`。清单格式为 `ue427-query-artifacts-v1`，以 `recipeId` 和 `queryHash` 唯一匹配。服务核对会话、引擎标识格式、桥版本、工具链与策略字段、导入列表、预算、DLL 路径和 SHA-256，Editor 再核对批准清单与运行时身份。缺少适用清单时检查 `query_artifact_unavailable`。查询不会自动编译或部署，`registry` 族和 `static_mesh` 禁用实时读取。

## 绑定 UnLua 模块

调用 `ue427_edit` 并传入以下参数。编辑器握手须报告 `blueprint_unlua_bind_v1`，目标项目须加载 UnLua。

```json
{
  "action": "batch",
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话",
  "asset": "/Game/BP_Demo",
  "batch": {
    "expectedDirty": false,
    "operations": [
      {
        "opId": "bind_lua",
        "op": "unlua_bind",
        "expectedModule": "",
        "module": "GameFlight.FJ_mainfile.UI.WBP_FJ_mainview"
      }
    ]
  }
}
```

尚未添加接口或 `GetModuleName` 直接返回空串时，将 `expectedModule` 设为空串。改绑时填写已有的模块名，比较区分大小写。模块名最多 256 字符，由点号分隔，每段以 ASCII 字母或下划线开头，其余字符可为 ASCII 字母、数字或下划线。改绑只接受蓝图上直接返回字符串常量的 `GetModuleName` 实现。`end_boundary` 会报告事务结束时、显式编译前观测到的绑定值。此操作只修改蓝图内存状态，Lua 脚本文件由调用方准备，资产通过 `ue427_edit` 的 `save` 操作单独保存。

## 执行边界与恢复

1. 编辑前重读目标，使用实际观测值、精确浮点值与脏状态。批次在首错处停止，检查已生效的部分。撤销组不保证完整回滚。蓝图批次 `compileAfter` 默认开启，关闭它仍可能触发结构编译。创建、编译和保存分别确认。保存用 `ue427_edit` 的 `save` 并明列 `packages`，例如 `["/Game/BP_Demo"]`，随后读回。
2. 截图在 `output_path` 提供项目内的绝对 PNG 路径，MCP 回执返回路径。替换文件需 `overwrite: true`。启动 PIE 或 Automation 后保留 `run_id`，停止时使用同一会话。收到 `stop_requested` 或取消等待后，查询状态直至确认终止。Python 在 Editor 中无沙箱，执行前核对全部代码与影响并单独授权。
3. `ue427_build` 的 `compile` 在项目文件旁创建 `.ue427-build.lock` 后缀的锁目录，MCP 与 DSH 共享互斥。跳过静态检查、关闭 Editor 和成功后重开分别确认。`mode: "live_coding"` 与 `headerChanged: true` 冲突。当前桥声明 `compile_supported=false` 时 Live Coding 不可用。构建结果不明时检查 `lockPath`、所有者、构建进程树与回执，在确认结束前保留锁。
4. `ue427_bridge` 的 `prepare` 只构建缓存。`deploy` 影响使用同一引擎的所有项目，缓存构建、引擎部署、项目启用覆盖和重开分别确认。运行中的 Editor 会阻止部署，维护操作拒绝 `closeEditor: true`。已部署后拒绝重开时，保留部署和备份信息。

检查结果中的 `ok`、`result` 或 `error`、`code`、`output.complete` 和 `truncated`。构建可使用自身的 `timeoutMs`，工具返回内容可用对应 schema 中的预算字段限制。取消请求会传给核心，外部进程和 Editor 操作可能仍在执行。

请求已发出但结果不明时，保留 `project`、`session`、`requestId`、`receiptPath` 和 `recovery`。调用 `ue427_lookup` 时沿用原项目、原会话和请求 ID，即使 Editor 已重启。`accepted`、`running`、`not_found` 或 `unknown` 时保留未完成状态。`completed` 后仍要核对回执状态和已生效部分。禁止自动重放编辑、保存、脚本、构建或部署。
