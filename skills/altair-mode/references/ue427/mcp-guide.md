# UE4.27 MCP 配置与边界参考

各支持 stdio MCP 的宿主均通过 `altair-mode` 插件内置的 `mcp.json` 启动 UE4.27 服务（`${PLUGIN_ROOT}/tools/ue427/bin/server.mjs`，零 `node_modules` 依赖、无需 `npx` 联网拉取），单个服务实例可跨多个 UE 项目复用。服务不再要求客户端实现 MCP `elicitation/create` 表单，改为按风险拆分 **16 个工具**并声明 `ToolAnnotations`（`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`），统一由宿主在调用前审批。

## 启动与环境变量

- 运行时：Node.js `22.19+`（22 系列）或 `24+`。服务已打包全部 JS 依赖，启动后离线能力不依赖 Editor 或网络。
- 入口：由 `altair-mode` 插件 `mcp.json` 声明 `node ${PLUGIN_ROOT}/tools/ue427/bin/server.mjs`；源码仓库本地调试可用 `node tools/ue427/mcp/server.mjs`（先完成 `pnpm install --frozen-lockfile`）。
- 环境变量：
  - `UE427_ROOT`（可选）：已存在的本机 UE4.27 引擎安装绝对目录（不可为 UNC、符号链接或目录联接），作为 `ue427_bridge`（`check`）、`ue427_bridge_maintain`、`ue427_build`（`plan`）、`ue427_compile` 及实时读取自动预检的默认 `engineRoot`；调用参数显式传 `engineRoot` 时可覆盖，未设置时按 `.uproject` 的 `EngineAssociation` 查注册表。
  - `UE427_IPC`（可选）：默认启用实时 Editor 访问；设为 `0` 时强制离线并拒绝连接 Editor。
  - `UE427_MANIFEST` 指定静态清单的绝对路径，配置后禁止传 `queryCandidate`。省略时按项目和会话查找查询。
  - `UE427_ARTIFACT_ROOT`（可选）：配合 `UE427_MANIFEST` 使用，默认取清单父目录。

## 工具清单（16 个）

服务按真实副作用声明 `ToolAnnotations`（7 个只读/离线工具标 `readOnlyHint: true`，9 个副作用工具标 `readOnlyHint: false`）；下表“个人 11/5 策略”需在宿主审批配置中显式放行中间 4 项，始终保留 5 项高影响工具审批：

| 工具 | 注解 (`R/D/I/O`) | 个人 11/5 策略 | 用途 |
| --- | --- | --- | --- |
| `ue427_read` | `true/false/true/false` | Allow | 纯离线：`discover`、`validate_edit`、`validate_query`、历史回执续读与投影 |
| `ue427_search` | `true/false/true/false` | Allow | AssetRegistry 搜索（`assets`，支持 `limit`）、离线资产盘点（`inventory`） |
| `ue427_inspect_runtime` | `true/false/true/false` | Allow | 只读 `logs`、`state`、`pie_status`、`automation_list`、`automation_status` |
| `ue427_bridge` | `true/false/true/false` | Allow | 只读 `check`、`status`、`preflight`、`verify` |
| `ue427_build` | `true/false/true/false` | Allow | 只读 `plan`、`check`、`diagnose_log` |
| `ue427_lookup` | `true/false/true/false` | Allow | 按 `project`、`session`、`requestId` 回查不明请求的状态与回执 |
| `ue427_performance` | `true/false/true/false` | Allow | 离线性能证据核验（`verify`）或单份帧耗 CSV 汇总（`summarize`） |
| `ue427_load` | `false/false/false/false` | Allow（宿主配置） | 可能触发 PostLoad 的固定结构加载读（`blueprint.structure`/`data.structure`/`material.structure`）与蓝图 `graph` 发现 |
| `ue427_screenshot` | `false/true/false/false` | Allow（宿主配置） | 落盘 PNG 截图（项目内绝对路径，显式 `overwrite`；默认仅返路径 JSON，可选 `inlineImage: true` 附带 `<= 4 MiB` 校验 PNG） |
| `ue427_edit` | `false/true/false/false` | Allow（宿主配置） | 创建蓝图与内存批次 `batch`、`data_batch`、`material_batch`、`actor_batch`，不落盘 |
| `ue427_play` | `false/true/false/true` | Allow（宿主配置） | 仅控制自有 PIE，执行或停止 Automation |
| `ue427_save` | `false/true/false/false` | Ask | 显式 `packages[]` 保存到磁盘，禁 PIE |
| `ue427_compile` | `false/true/false/true` | Ask | 项目锁 UBT / Live Coding 编译，禁止静默 Hot Reload，关重开 Editor 需显式授权和参数 |
| `ue427_bridge_maintain` | `false/true/false/true` | Ask | 微内核与 Ops DLL 的 `prepare`、冷部署、热更新（`reloadOps`）及恢复（`recoverTransactionId`）；禁 `closeEditor` |
| `ue427_native` | `false/true/false/true` | 始终 Ask | 原生 DLL 查询（`mode="query"`）与动作（`mode="action"`） |
| `ue427_python` | `false/true/false/true` | 始终 Ask | 启用 PythonScriptPlugin 的 Editor 内执行 Python（无沙箱，PIE 期间禁用） |

> 升级后请不要给 `ue427/*` 整体开启自动放行；始终保留 5 个高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）调用前审批，并在宿主配置中按需放行 `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`（详见仓库 `tools/ue427/docs/mcp.md` 模板）。

## 关键边界

- 路径边界：所有工具的 `project`、`engineRoot`、`cacheRoot`、`expectedPluginPath`、日志与性能文件均须传本机盘符绝对路径（拒绝相对路径、无盘符斜线路径、UNC 与符号链接/联接）；离线回执、资产盘点与截图严格限制在目标 `.uproject` 所在项目目录内。
- 离线验证：传 `ue427_read` 参数 `{"action":"discover"}` 查读取目录，传 `{"action":"discover","editAction":"batch"}` 查编辑操作 schema，传 `{"action":"validate_edit","edit":{...}}` 预检编辑，传 `{"action":"validate_query",...}` 核对宿主清单和查询 DLL（不访问 Editor）。
- 官方 Ops Pack：业务域由 4 个随包官方 DLL 提供，未激活时返回 `ops_module_unavailable`；维护与热更新（`reloadOps: true`）走 30 秒一次性 grant，流程见 [MCP 与桥](../../procedures/mcp-and-bridge.md)。
- 动态原生查询/动作统一走 `ue427_native`：
  - `mode="query"`：核对 `report.query_trust.version` 为 `ue427-session-query-v2`，首次将构建证据 `query-candidate.json` 绝对路径传入 `queryCandidate`，后续省略复用会话 pin。
  - `mode="action"`：核对 `report.action_trust.version` 为 `ue427-session-action-v1`，传 `slot`（`edit.*`/`write.*`/`control.*`）、`target` 和 `params`；新增/替换时传 `actionCandidate`。每次执行均写入绑定完整输入的 30 秒一次性 grant 供 C++ 桥校验。
- 结果不明恢复：保留 `project`、`session`、`requestId`、`receiptPath` 与 `recovery`，使用 `ue427_lookup` 回查，禁止自动重放编辑、保存、脚本、构建或部署。
