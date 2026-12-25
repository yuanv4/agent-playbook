# UE4.27 MCP 服务与原生桥接

先核对 [UE 安全与项目覆写](ue427.md)。注册与离线自检无须 Editor。实时和维护步骤按授权分别执行。

## 连接 UE4.27 MCP 服务

各支持 stdio MCP 的宿主通过 `altair-mode` 插件内置的 `mcp.json`（`node ${PLUGIN_ROOT}/tools/ue427/bin/server.mjs`，零 `node_modules` 依赖）启动 UE4.27 服务，单个服务实例可跨多个 UE 项目复用。完整环境变量、16 个工具分工与 `ToolAnnotations` 见 [MCP 配置与边界参考](../references/ue427/mcp-guide.md)。

1. **核对服务注册**：需要 Node.js 22.19+（22 系列）或 24+，确认宿主已加载 `altair-mode` 插件且仅注册 1 个 `ue427` stdio 服务。按需设置默认引擎目录 `UE427_ROOT`；实时连接 Editor 默认启用（强制离线时设 `UE427_IPC=0`）；会话授权无需设置 `UE427_MANIFEST` 和 `UE427_ARTIFACT_ROOT`。
2. **离线自检**：用宿主工具清单确认 16 个 `ue427_*` 工具、输入 schema 及 `annotations`，先调用 `ue427_read` 并传 `{"action":"discover"}` 查看离线读取目录。
3. **运行态握手**：需要实时观测时，传目标 `.uproject` 绝对路径调用 `ue427_bridge` 核实项目、实际加载的桥和 `session`。先确认 `preflight` 返回 `report.runtimePreflight.compatible` 为 `true`。版本不匹配时仅做诊断。
4. **宿主前置审批**：服务不再依赖 `elicitation/create` 表单，按真实副作用声明 `ToolAnnotations`（7 个只读/离线工具 `readOnlyHint: true`，9 个副作用工具 `readOnlyHint: false`）。个人 11/5 放行策略在宿主配置中声明，始终保持 5 个高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）逐次审批。结果不明时用 `ue427_lookup` 回查，禁止自动重放。
5. **动态原生能力**：原生查询与动作统一经 `ue427_native`（`mode="query"` / `mode="action"`）调用，C++ 桥继续校验短期 grant 与摘要，详见[读取恢复](reading-recovery.md)与[原生动作](native-actions.md)。

## 维护 UE4.27 原生桥接

所有宿主均通过 `ue427_bridge` 做只读检查，通过 `ue427_bridge_maintain` 执行维护。状态检查（`status` / `preflight` / `check` / `verify`）绝不扩大构建或部署（`prepare` / `deploy`）的授权。

说明权限或交接进度时，分别写清获准动作和已证实状态。`prepare` 成功只证明缓存已准备，`deploy` 成功只证明磁盘已更新。两者都不能证明当前 Editor 已加载新桥或可执行原生查询。

### 步骤

1. 确定项目的绝对 `.uproject` 路径。需要运行态握手时调用 `ue427_bridge`（`action: "preflight"` 或 `"status"`）；需要本地安装诊断时调用 `action: "check"`。
2. `check` 返回 `deployment: "not_needed"` 时直接握手。用 `preflight` 或 `verify` 诊断版本差异。旧桥不支持实时操作，历史缓存不能代替当前构建。
3. 需要新能力且获批后，先调用 `ue427_bridge_maintain`（`action: "prepare"`）构建缓存（用户可继续编辑）。`deployment: "deferred"` 时保留任务断点，待相关编辑器自然退出后重新 `check`，再另行调用 `ue427_bridge_maintain`（`action: "deploy"`；若 `.uproject` 默认禁用引擎插件或显式禁用了本桥，还须显式传 `enableProject: true`）。启用项目插件和 `reopenEditor: true` 各需独立授权，不从部署许可推导。
4. 部署后核对磁盘，再在新编辑器会话中调用 `ue427_bridge`（`action: "verify"`）。取得 `live_verified` 后重新读取目标与脏状态再恢复任务。

### 规则

- 普通读取与 `status` / `preflight` / `check` 只检查桥接与冲突，从不自动 `prepare` 或 `deploy`。
- 遇到 `server_build_mismatch` 时，先在宿主重连或重启 `ue427` MCP 服务再重跑 `check`。
- 用 `editorScope` 判断部署阻塞；不主动关闭任何编辑器；`ue427_bridge_maintain` 拒绝 `closeEditor: true`。
- `deploy` 先备份再替换 `<engineRoot>/Engine/Plugins/UE427EditorBridge`，同一引擎下所有项目共享该插件。
- 磁盘已部署不等于编辑器已加载；更新 JavaScript 不会更新原生 DLL。
- 撤销授权可在 Editor 控制台执行 `UE427.Query.Revoke <查询摘要|all>` 或 `UE427.Action.Revoke <slot|all>`。
- 不联网下载未知二进制，也不做定时后台更新。

### 完成标准

检查任务取得明确的安装/运行诊断；安装或升级任务取得 `live_verified`。失败时保留错误码与恢复步骤，并明确尚未完成的维护。
