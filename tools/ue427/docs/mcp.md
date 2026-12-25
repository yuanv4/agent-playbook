# UE4.27 MCP 使用指南

各支持 stdio MCP 的宿主均通过同一发布入口按需启动 UE4.27 stdio 服务，单个服务实例可跨多个 UE 项目复用。服务不再要求客户端实现 MCP `elicitation/create` 表单，改为按风险拆分 **16 个工具**并声明 `ToolAnnotations`，统一由宿主在调用前审批。

[工具清单](#工具与参数) · [离线发现](#离线使用) · [保持编辑器会话](#保持编辑器会话) · [查询预检](#预检独立查询) · [动态动作](#动态加载编辑写入和运行控制动作) · [编辑预检](#查编辑参数和预检请求) · [蓝图续读](#分段读取大型蓝图) · [连接 Editor](#连接-editor-与确认操作) · [删除节点](#删除事件图节点) · [绑定 UnLua](#绑定-unlua-模块) · [结果不明时的处理](#执行边界与恢复) · [独立脚本](ue427-toolkit.md)

## 注册服务

需要 Node.js 22.19+（22 系列）或 24+。推荐直接安装 `release` 分支上的唯一整体插件 `altair-mode`（符合 Agent Plugins 1.0.0 规范）：插件内 `mcp.json` 通过 `node ${PLUGIN_ROOT}/tools/ue427/bin/server.mjs` 启动已打包全部 JavaScript 依赖的本地 stdio 服务（零 `node_modules`，无需 `npx` 或构建仓库），默认允许连接运行中的 Editor（需要强制离线时设 `UE427_IPC=0`）：

- **Antigravity**：

  ```bash
  agy plugin install https://github.com/yuanv4/altair-mode/tree/release/plugins/altair-mode
  ```

- **Codex**：

  ```bash
  codex plugin marketplace add yuanv4/altair-mode --ref release
  codex plugin add altair-mode@altair-mode
  ```

如需独立注册 stdio MCP 或在宿主配置中显式传入 `UE427_ROOT` / `UE427_IPC`，可将 `command` 指向 `node` 并引用已安装插件内的 `tools/ue427/bin/server.mjs`：

```json
{
  "mcpServers": {
    "ue427": {
      "command": "node",
      "args": ["<plugin-root>/tools/ue427/bin/server.mjs"],
      "env": {
        "UE427_ROOT": "C:/UE_4.27"
      }
    }
  }
}
```

| 服务进程环境变量 | 用途 |
| --- | --- |
| `UE427_ROOT` | 可选。指向已存在的本机 UE4.27 引擎安装目录，供 `ue427_bridge`（`check`）、`ue427_bridge_maintain`、`ue427_build`（`plan`）、`ue427_compile` 及实时读取的自动维护使用。支持 `engineRoot` 的操作优先用显式参数，其次用此变量，两者均省略时按 `.uproject` 的 `EngineAssociation` 查注册表。 |
| `UE427_IPC` | 默认开启实时 Editor 访问；设为 `0` 时强制离线并拒绝连接 Editor。 |
| `UE427_MANIFEST` | 可选。指定时仅使用该静态清单（绝对路径）。未指定时按项目和会话查找[动态查询](#在当前编辑器会话授权查询)。 |
| `UE427_ARTIFACT_ROOT` | 仅配合 `UE427_MANIFEST` 使用（绝对路径）。默认取清单父目录。 |

Windows 上的本机文件和目录使用带盘符的绝对路径，如 `C:/UE_4.27`。服务拒绝 UNC、无盘符路径、符号链接和目录联接。UE 资产包名仍用 `/Game/…`。

## 工具与参数

用 `tools/list` 查参数和 `annotations`，按原字段名提交 JSON 对象。成功响应的业务字段位于 `result` 内，下文省略此前缀。注解列为 `R/D/I/O`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）。

| 工具 | 注解 (`R/D/I/O`) | 严格默认 | 个人 11/5 策略 | 用途 |
| --- | --- | --- | --- | --- |
| `ue427_read` | `true/false/true/false` | Allow | Allow | 纯离线：`discover`、回执展开、`validate_edit`、`validate_query` |
| `ue427_search` | `true/false/true/false` | Allow | Allow | `assets`（AssetRegistry 索引，支持 `limit`）或离线 `inventory` 盘点 |
| `ue427_inspect_runtime` | `true/false/true/false` | Allow | Allow | 只读 `logs`、`state`、`pie_status`、`automation_list`、`automation_status` |
| `ue427_bridge` | `true/false/true/false` | Allow | Allow | 只读 `status`、`preflight`、`check`、`verify` |
| `ue427_build` | `true/false/true/false` | Allow | Allow | 只读 `plan`、`check`、`diagnose_log` |
| `ue427_lookup` | `true/false/true/false` | Allow | Allow | 用 `project`、`session`、`requestId` 回查原请求状态和回执 |
| `ue427_performance` | `true/false/true/false` | Allow | Allow | 离线性能证据 `verify` 或帧耗 CSV `summarize` |
| `ue427_load` | `false/false/false/false` | Ask | Allow | 固定结构加载读（`blueprint.structure`、`data.structure`、`material.structure`）与蓝图 `graph` 发现 |
| `ue427_screenshot` | `false/true/false/false` | Ask | Allow | 截图落盘（项目内绝对 PNG 路径，显式 `overwrite`；默认仅返路径 JSON，可选 `inlineImage: true` 附带经校验 PNG） |
| `ue427_edit` | `false/true/false/false` | Ask | Allow | 创建蓝图及四类内存批次（`batch`/`data_batch`/`material_batch`/`actor_batch`），不落盘 |
| `ue427_play` | `false/true/false/true` | Ask | Allow | PIE 启停与 Automation 执行/停止 |
| `ue427_save` | `false/true/false/false` | Ask | Ask | 显式 `packages[]` 持久化保存，禁 PIE |
| `ue427_compile` | `false/true/false/true` | Ask | Ask | 项目锁 UBT / Live Coding 编译（显式 `closeEditor`/`reopenEditor`） |
| `ue427_bridge_maintain` | `false/true/false/true` | Ask | Ask | 微内核与 Ops DLL 的 `prepare`、冷部署、热更新（`reloadOps`）及恢复（`recoverTransactionId`）；禁 `closeEditor` |
| `ue427_native` | `false/true/false/true` | 始终 Ask | 始终 Ask | 原生 DLL 查询（`mode: "query"`）与动作（`mode: "action"`） |
| `ue427_python` | `false/true/false/true` | 始终 Ask | 始终 Ask | 在启用 PythonScriptPlugin 的 Editor 内运行 Python（无沙箱） |

> 升级提示：请始终保留 5 个高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）的调用前审批，不要给 `ue427/*` 整体开启自动放行；若此前安装过旧版 `agent-playbook` 插件或旧的独立 `ue427` stdio MCP 配置，请先卸载或移除以免冲突。

### 宿主审批配置模板

服务本身按真实副作用声明 `ToolAnnotations`（不通过伪造 `readOnlyHint: true` 绕过审批或影响并行调度）。如需启用个人 11/5 顺滑模式（自动放行 7 个只读工具 + `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`，保留 5 个高影响工具审批），请在宿主侧显式配置：

- **Codex（`~/.codex/config.toml`）**：
  - **通过插件安装（推荐：`altair-mode@altair-mode`）**：插件内置的 MCP 工具使用 `plugins."<plugin>".mcp_servers.<server>.tools.<tool>` 命名空间：
    - 个人 11/5 模板（仅显式放行 4 个日常操作工具，5 个高影响工具保持审批）：

      ```toml
      [plugins."altair-mode@altair-mode".mcp_servers.ue427.tools.ue427_load]
      approval_mode = "approve"
      [plugins."altair-mode@altair-mode".mcp_servers.ue427.tools.ue427_screenshot]
      approval_mode = "approve"
      [plugins."altair-mode@altair-mode".mcp_servers.ue427.tools.ue427_edit]
      approval_mode = "approve"
      [plugins."altair-mode@altair-mode".mcp_servers.ue427.tools.ue427_play]
      approval_mode = "approve"
      ```

    - 严格模式模板（Codex 在 `on-request` 下默认放行 `destructiveHint: false` 的 `ue427_load`，需显式加提示）：

      ```toml
      [plugins."altair-mode@altair-mode".mcp_servers.ue427.tools.ue427_load]
      approval_mode = "prompt"
      ```

  - **独立注册 stdio MCP（未使用插件安装时）**：使用顶层 `[mcp_servers.ue427.tools.<tool>]`（个人 11/5 放行 `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`，或严格模式给 `ue427_load` 设 `approval_mode = "prompt"`）。

- **Antigravity**：在插件/MCP 工具权限规则中对 `altair-mode_ue427` 逐工具设置 Allow（个人 11/5 放行 `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`；严格模式仅放行 7 个只读工具），并对 `ue427_save`、`ue427_compile`、`ue427_bridge_maintain`、`ue427_native`、`ue427_python` 始终保持 Ask。

## 离线使用

用 `ue427_read` 查询目录，无需项目或 Editor。省略 `target`，传 `{"action":"discover"}` 取索引，或用 `{"action":"discover","content":"blueprint.structure"}` 直接取该主题的参数和示例。常驻对象实时读取与属性发现使用 `ue427_native`（`mode: "query"`）。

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
| `deployment: "deferred"` | 经授权可先用 `ue427_bridge_maintain` 执行 `prepare`。保留当前任务与已有回执，继续独立工作。相关 Editor 自然退出后再 `check`，另行通过 `ue427_bridge_maintain` 审批 `deploy`。没有后台部署。 |
| `deployment: "conflict"` | 核对冲突副本。维护时先备份，再手动移出插件搜索目录。 |
| `deployment: "available"` | 当前未发现阻塞进程。仅在确需升级时部署，替换前会再次检查。 |

`editorCount` 是总数。`editorScope.blocking` 包含同引擎、同项目及无法确定归属的进程。已确认无关的其他引擎可继续运行。部署后重新握手、读取目标并确认脏状态。单独调用 `verify` 只验证实时协议，不能证明同版本的磁盘文件已经更新。

当前桥接版本为 `0.14.0`（`Version 21`）。实时读取、截图、编辑和运行控制均要求当前构建。旧桥只能通过 `preflight` 或 `verify` 诊断版本差异，历史缓存不授予实时访问。已保存的回执仍可通过 `ue427_read` 的 `source` 离线分析。升级插件后需重新启动编辑器，用 `verify` 确认已加载新桥。旧的查询和动作 DLL 需按新构建标识重新准备。

## Ops Pack 的部署与恢复

微内核 `UE427EditorBridge`（`UE427EditorBridge-0.14.0-ops-v1`，Version 21）负责会话、校验、排队与 DLL 调度；历史 `0.10.0`–`0.13.0` 回执仍可离线读取。4 个官方业务域源码位于 `native/OpsModules/`，构建为独立 DLL 激活后才上报能力，未激活返回 `ops_module_unavailable`：

- `ActorOps`（`actor_batch`）、`DataOps`（`data_batch`、`read_data_structure`）、`MaterialOps`（`material_batch`、`read_material_structure`）、`BlueprintOps`（`create_blueprint`、`blueprint_batch`、`read_blueprint_structure`、`discover_blueprint_graph`）。

### 部署、热更新与恢复

1. **检查与准备**：`ue427_bridge`（`check`）查看内核与 `opsDeployment`；`ue427_bridge_maintain`（`prepare`）构建微内核缓存与 Ops 证明，审阅返回的 `candidateManifestSha256`、`approvedImports` 与 `addedImports`（禁止通过 MCP 传源码或 DLL 路径）。
2. **冷部署**：关闭阻塞 Editor 后调 `deploy`。显式传 `candidateManifestSha256`（新增/变化导入须附完整 `approvedImports`）才会同步安装 Ops；`enableProject` 与 `reopenEditor` 各自审批。
3. **热更新（免重启 Editor）**：内核已匹配且完成 `prepare` 后，调 `deploy` 传 `reloadOps: true`、当前 `session`、`candidateManifestSha256`（导入表变化时附完整 `approvedImports`），不可启用 `enableProject` 或 `reopenEditor`。仅作用于当前 `session`，同引擎其他 Editor 需分别热更新或重启（`ops_other_sessions_unchanged` / `ops_session_manifest_differs`）；提交后的信任记录影响后续启动。
4. **恢复与回滚**：半提交（`activated_not_committed`）仅传 `recoverTransactionId` 调 `deploy` 补写磁盘信任；结果不明（`unknown`）用原身份查 `ue427_lookup`，禁重放；遇 `deploy_busy` 核实 `lockOwner`，不盲删锁。回滚须切回对应旧官方源码重新 `prepare` 并热更新（跨代排队请求返回 `ops_generation_changed_while_queued`，重读状态勿重放）。

### 离线探针与信任边界

- Win64 离线验证：`node tools/ue427/dev/check-ops-abi.mjs`（clang++ ABI/回滚/预算探针，不加载 UE）；`node tools/ue427/dev/build-ops-pack.mjs --engine-root <引擎> --cache-root <缓存> [--domain <域>] [--approval-base <目录>]`（UBT + `dumpbin` 静态审计，默认构全 4 域，不部署、不写信任）。
- **信任边界**：Ops DLL 具备完整 Editor 进程权限，仅信任随包源码、本机工具链、宿主审批与用户目录 `%LOCALAPPDATA%/UE427EditorBridge/`（`OpsProvenance`/`OpsTrust`/`OpsTransactions`/`OpsApprovals` 30 秒一次性 grant）；产物不可变存放在 `<engineRoot>/UE427BridgeOps/<engineBuildId>/<bridgeBuildId>/`。内核固定 9 操作路由，拒绝特权入口，加载前校验 SHA-256、Win64 PE、常驻导入与直出导出，进程内不调用 `FreeLibrary`（旧文件仅在 `dryRunCleanupCandidates` 列出，不自动删除）。Query 与 Action 使用各自独立 grant，不共享 Ops 权限。

## 预检独立查询

把计划中的常驻对象读取改为 `ue427_read` 的 `validate_query`。示例中的项目须存在，`session` 换成原握手值。

```json
{
  "action": "validate_query", "content": "blueprint",
  "project": "C:/Projects/Demo/Demo.uproject", "session": "demo",
  "target": "/Game/BP_Demo"
}
```

服务核对请求大小、宿主清单中的唯一条目、会话、桥版本字段和 DLL 摘要。成功时返回 `recipeId`、`queryHash`、`bridge` 与 `sha256`。预检不加载 DLL，不联系 Editor，也不验证实时会话、原生批准清单或资产驻留状态。实际读取改用 `ue427_native`（`mode: "query"`）。缺少查询产物时先核对清单和独立 DLL。若问题只涉及蓝图结构，可改用 `ue427_load` 读取 `blueprint.structure`。

### 在源码仓库单独编译查询

遇到 `query_artifact_unavailable`，先核对 `recovery.preparation` 的配方和摘要。源码仓库提供以下命令，独立 MCP 包能验证、暂存和调用已编译的候选，不包含构建器。默认只打印计划，不需要 Editor、引擎或项目文件。

```powershell
node tools/ue427/dev/prepare-query.mjs --recipe widget.tree
node tools/ue427/dev/prepare-query.mjs --request ./ue427-read.json
```

`--request` 接收原始读取参数 JSON。受限的 `cpp.query` 必须使用这种方式。核对计划的 `queryHash` 和 `bridge`，确认要构建后，在有已编译 UE4.27 Editor 和 VS2019 的 Win64 机器上运行以下命令。受限纹理查询要求 4.27.2。

```powershell
node tools/ue427/dev/prepare-query.mjs --recipe widget.tree --build --engine-root C:/UE_4.27
```

UBT 在 `tools/ue427/dist/queries/q-*/` 下新建的空项目中使用预编译引擎，只构建指定模块。该项目禁用默认引擎插件和已安装的桥，构建参数禁用 Hot Reload 和引擎产物变更。失败时查看该目录的 `BuildQuery.log`。成功后清理本次构建的中间文件，`query-candidate.json` 记录源码与 DLL 摘要、工具链、引擎 BuildId、导出入口和实际导入列表。命令不启动或关闭 Editor，不部署、不加载 DLL，也不修改批准清单。

### 在当前编辑器会话授权查询

**首次使用新 DLL 时，经宿主审批调用一次 `ue427_native`（`mode: "query"`）。** 同一项目、同一 Editor 会话中的相同查询和清单可跨客户端复用。更换 DLL、清单内容、会话或撤销授权后需重新提交候选并审批。加载资产、编辑、保存和构建等操作各自通过独立工具隔离。

1. 用 `ue427_bridge` 的 `preflight` 确认 `report.runtimePreflight.compatible` 为 `true`，`report.query_trust.version` 为 `ue427-session-query-v2`，取得 `report.session`。旧桥需要一次升级，可等编辑器自然退出后再部署。新版桥无需为新增查询重启或改 INI。
2. 首次对已驻留资产调用 `ue427_native`（`mode: "query"`）时，代理将构建结果的 `evidence` 绝对路径作为 `queryCandidate` 传入。已有会话清单时可省略。

```json
{
  "mode": "query",
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话 GUID",
  "content": "widget.tree",
  "target": "/Game/UI/WBP_Main",
  "queryCandidate": "C:/AltairMode/tools/ue427/dist/queries/q-示例/query-candidate.json"
}
```

3. **DLL 拥有编辑器进程权限**，宿主审批前请核实代码来源与候选路径。获批后，同一次请求会将候选写入项目的 `Saved/UE427EditorBridge/Queries/<session>/`、写入短期 grant、由 C++ 桥核验加载并读取。后续读取省略 `queryCandidate` 即可。
4. 在 `report.query_trust.pins` 查看当前授权。应急撤销时可在 Editor 控制台使用 `UE427.Query.Revoke <queryHash>` 或 `UE427.Query.Revoke all`。最多同时批准 128 条。会话结束后授权失效，暂存文件保留。

MCP 服务向 `%LOCALAPPDATA%/UE427EditorBridge/QueryApprovals/<session>/` 写入与请求 ID 绑定、有效期 30 秒的许可，调用结束时清理。原生桥无需重编，继续核对项目、会话、撤销状态、清单、DLL 和导入，成功加载并找到入口后在内存记录清单摘要。显式配置 `UE427_MANIFEST` 时仅使用静态清单，不能传 `queryCandidate`。

## 动态加载编辑、写入和运行控制动作

用 `ue427_bridge` 的 `preflight` 检查 `report.runtimePreflight.compatible` 为 `true`，`report.action_trust.version` 为 `ue427-session-action-v1`，且能力列表包含 `native_action_v1`。只支持查询授权的旧桥需要先升级一次。

| `slot` 示例 | 仓库示例与作用 |
| --- | --- |
| `edit.bounds` | `tools/ue427/native/ActionExamples/EditWorld.inl` 检查当前世界路径和期望值，在撤销组内修改世界边界检查开关，不保存 |
| `write.note` | `tools/ue427/native/ActionExamples/WriteNote.inl` 在项目 Saved 下新建文件，拒绝覆盖 |
| `control.fps` | `tools/ue427/native/ActionExamples/ControlFPS.inl` 检查帧率上限后修改进程设置 |

**只加载审查过的 DLL。** 原生代码拥有编辑器进程权限。动作分类决定内部路由和忙碌检查，无法限制 DLL 实际能做的事。编辑与写入在 PIE 中被阻止，运行控制沿用播放控制的忙碌检查。

### 构建和调用

在源码仓库用本地 Win64 UE4.27 和 VS2019 构建。省略 `--build` 可只看计划和代码摘要。MCP 不接收 C++ 源码，也不会自动编译。独立 MCP 包可直接使用已有构建证据。

```powershell
node tools/ue427/dev/prepare-action.mjs --slot write.note --file tools/ue427/native/ActionExamples/WriteNote.inl --build --engine-root C:/UE_4.27
```

将输出中的 `evidence` 绝对路径填入 `actionCandidate`。下例传给 `ue427_native`，会实际创建文件。

```json
{
  "mode": "action",
  "project": "C:/Projects/Demo/Demo.uproject",
  "session": "替换为本次握手返回的会话 GUID",
  "slot": "write.note",
  "target": "Saved/ActionNote.txt",
  "params": { "text": "Demo" },
  "actionCandidate": "C:/AltairMode/tools/ue427/dist/actions/a-示例/action-candidate.json"
}
```

- **新增和替换**：同一 `slot` 对应一个生效版本，通过 `actionCandidate` 传入新候选。
- **再次调用**：省略 `actionCandidate` 使用已生效版本，但每次调用仍须宿主审批并写入绑定完整输入的新 grant。用 `preflight` 的 `report.action_trust.pins` 查看动作名和清单摘要，最多 128 项。
- **撤销**：在编辑器控制台执行 `UE427.Action.Revoke write.note`，或用 `UE427.Action.Revoke all` 清空动作授权。
- **失败处理**：加载前失败保留原版本。检查回执 `slot`、`manifest`、`sha256`、`result` 和 `possibly_modified`。超时或结果不明时用 `ue427_lookup` 回查，禁止自动重放。

### 实现和授权边界

本地源文件实现 `bool RunAction(const TSharedRef<FJsonObject>& Input, const TSharedRef<FJsonObject>& Result)`。输入为 `slot`、`target` 和 `params`，序列化后最多 8 KiB。输出上限 1 MiB，30 秒预算在返回时检查，不能强制终止原生代码。

服务按内容摘要将 DLL 和清单暂存到项目 `Saved/UE427EditorBridge/Actions/<session>/`。每次调用前，服务在 `%LOCALAPPDATA%/UE427EditorBridge/ActionApprovals/<session>/` 创建 30 秒有效的一次性许可，绑定项目、会话、授权状态、请求 ID、动作名、新旧清单摘要和完整输入。桥在加载前校验并消费许可。

## 查编辑参数和预检请求

用 `ue427_read` 的 `discover` 和 `editAction` 查批次。指定 `op` 可取 `operationSchema`，`#/$defs/…` 从该对象根部解析。材质批次省略 `op`。

| 目标 | 传给 `ue427_read` 的参数 |
| --- | --- |
| 列出蓝图和 UMG 操作 | `{"action":"discover","editAction":"batch"}` |
| 查控件变量开关（`widget_set_variable`） | `{"action":"discover","editAction":"batch","op":"widget_set_variable"}` |
| 查控件动画播放区间（`widget_animation_playback_range`） | `{"action":"discover","editAction":"batch","op":"widget_animation_playback_range"}` |
| 查新增变量的字段及类型 | `{"action":"discover","editAction":"batch","op":"add_variable"}` |
| 查数据表增行的期望值 | `{"action":"discover","editAction":"data_batch","op":"add_row"}` |
| 查材质参数的期望值 | `{"action":"discover","editAction":"material_batch"}` |
| 查 Actor 变换操作 | `{"action":"discover","editAction":"actor_batch","op":"set_transform"}` |

预检只传 `action` 和 `edit`。在 `edit` 内填写完整的编辑请求参数（含 `save` 预检），包括 `project` 的绝对路径和 `session`。

```json
{
  "action": "validate_edit",
  "edit": {
    "action": "save", "project": "C:/Projects/Demo/Demo.uproject",
    "session": "demo", "packages": ["/Game/BP_Demo"]
  }
}
```

`status="valid"` 表示本地参数、引用和大小检查通过。执行时编辑传给 `ue427_edit`，保存传给 `ue427_save`。

## 分段读取大型蓝图

首次用 `ue427_load` 读取 `content="blueprint.structure"` 可能加载蓝图。用 `coverage.completeForScope` 判断原生采集是否完整，`output.omissions` 说明省略原因。离线翻页用 `ue427_read` 传入 `source` 与 `projection`。

1. 若输出超预算，从 `graphIndex` 取节点路径。索引也放不下时，从 `recovery.collections` 查数组长度，用 `{"pointer":"/graphs/0/name"}` 定位第一张图。
2. 之后调用 `ue427_read`，原样传回 `source` 并设置 `projection`。用 `{"pointer":"/graphs/0/nodes","offset":0,"limit":2}` 取前两个节点，用 `{"pointer":"/graphs/0/nodes/1/pins","offset":0,"limit":4}` 取第二个节点的前四个引脚。
3. 有 `nextProjection` 时把它作为新的 `projection`。窗口仍超预算时保持 `offset`，减小 `limit` 或深入到具体字段。

## 连接 Editor 与确认操作

1. 用 `ue427_bridge` 的 `check` 检查磁盘安装。默认允许访问运行中的 Editor（仅在设置 `UE427_IPC=0` 时强制离线）。用 `status` 或 `preflight` 核对项目、能力与会话，`verify` 核对已加载的桥。
2. 实时查询、编辑和运行控制带上项目与握手返回的 `session`。例如给 `ue427_search` 传 `{"action":"assets","packagePath":"/Game","project":"C:/Projects/Demo/Demo.uproject","session":"替换为本次握手返回的会话"}`。
3. 宿主根据 16 个工具的拆分边界与真实 `ToolAnnotations` 在调用前审批（7 个只读工具 `readOnlyHint: true`，9 个副作用工具 `readOnlyHint: false`）。个人 11/5 放行偏好请按[宿主审批配置模板](#宿主审批配置模板)配置，始终保持 5 个高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）调用前审批。

`ue427_load` 的 `graph`、`blueprint.structure`、`data.structure` 和 `material.structure` 可能加载目标与依赖并触发 PostLoad 或回调。常驻对象 DLL 查询与原生动作统一走 `ue427_native`。`registry` 族和 `static_mesh` 禁用实时读取。

## 删除事件图节点

握手须报告 `blueprint_delete_nodes_v1`。从最新 `blueprint.structure` 回执中选定一张可编辑的顶层 K2 事件图。`graph` 传 `{ "name": "EventGraph" }` 或 `{ "guid": "图的 GUID" }`。填写该图删除前的节点总数 `expectedNodeCount`（含注释，1 至 256），再从该图 `nodes[].guid` 复制要删除的节点 GUID。以下操作可放入 `ue427_edit` 的 `batch.operations`。

```json
{
  "opId": "remove_events", "op": "delete_nodes",
  "graph": { "name": "EventGraph" }, "expectedNodeCount": 2,
  "nodeGuids": ["0123456789ABCDEF0123456789ABCDEF", "11111111111111111111111111111111"]
}
```

清空整张图时，先核对采集完整性，再将全部 GUID 放进同一条操作。`compileAfter` 须为 `true`（默认）。执行后核对 `end_boundary`、`remaining_count` 和编译结果，重新读取确认后另行调用 `ue427_save`。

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

未添加接口或 `GetModuleName` 返回空串时，`expectedModule` 填空串。改绑仅支持直接返回字符串常量，填写现有模块名并区分大小写。`end_boundary` 记录事务结束、显式编译前的绑定值。该操作只改蓝图内存，保存需另行调用 `ue427_save`。

## 执行边界与恢复

1. 编辑前重读目标，使用实际观测值、精确浮点值与脏状态。批次在首错处停止，检查已生效的部分。撤销组不保证完整回滚。保存用 `ue427_save` 并明列 `packages`，例如 `["/Game/BP_Demo"]`，随后读回。
2. 截图用 `ue427_screenshot`，在 `output_path` 提供项目内的绝对 PNG 路径。替换文件需 `overwrite: true`。默认仅返回 JSON 路径；需要客户端直接看图时传 `inlineImage: true`，服务仅对同一校验路径下 `<= 4 MiB` 的常规 PNG 文件附带 `image/png` 内容块，读取/校验不通过时软降级保留 `ok: true` 并在 `inlineImageOmitted.reason` 说明原因（不重拍）。启动 PIE 或 Automation 用 `ue427_play` 并保留 `run_id`，状态查询用 `ue427_inspect_runtime`。`ue427_python` 在 Editor 中无沙箱。
3. `ue427_compile` 在项目文件旁创建 `.ue427-build.lock` 后缀的锁目录，多会话间共享互斥。`mode: "live_coding"` 与 `headerChanged: true` 冲突。构建结果不明时检查 `lockPath`、所有者、构建进程树与回执，在确认结束前保留锁。
4. `ue427_bridge_maintain` 的 `prepare` 构建缓存并记录 Ops 证明。普通 `deploy` 要求缓存已通过 `prepare` 就绪、影响使用同一引擎的所有项目、拒绝 `closeEditor: true`，且在需要改写 `.uproject` 启用插件时须显式传 `enableProject: true`。按[编辑器归属](#保持编辑器会话)判断阻塞。

请求已发出但结果不明时，保留 `project`、`session`、`requestId`、`receiptPath` 和 `recovery`。调用 `ue427_lookup` 时沿用原项目、原会话和请求 ID，即使 Editor 已重启。禁止自动重放编辑、保存、脚本、构建或部署。
