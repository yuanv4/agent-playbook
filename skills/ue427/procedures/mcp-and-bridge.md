# UE4.27 MCP 服务与原生桥接

## 连接 UE4.27 MCP 服务

各支持 stdio MCP 的宿主通过 `npx` 启动 UE4.27 服务，单个服务实例可跨多个 UE 项目复用。完整环境变量、10 个工具分工与确认边界见 [MCP 配置与边界参考](../references/mcp-guide.md)。

1. **核对服务注册**：需要 Node.js 22.19+（22 系列）或 24+、npm/npx 与 Git（启动时需能访问 GitHub；Windows 无 shell 宿主改用 `cmd.exe /d /s /c npx ...`），通过 `npx -y github:yuanv4/agent-playbook#release` 启动。按需设置默认引擎目录 `UE427_ROOT`；需要连接 Editor 时经授权设置 `UE427_IPC=1`；会话授权无需设置 `UE427_MANIFEST` 和 `UE427_ARTIFACT_ROOT`，两者用于静态清单。
2. **离线自检**：用宿主工具清单确认 `ue427_*` 工具及输入 schema，先调用 `ue427_read` 并传 `{"action":"discover"}` 查看离线读取目录。工具缺失时检查宿主的 MCP 注册状态。
3. **运行态握手**：需要实时观测时，传目标 `.uproject` 绝对路径调用 `ue427_bridge` 核实项目、实际加载的桥和 `session`。先确认 `preflight` 返回 `report.runtimePreflight.compatible` 为 `true`。版本不匹配时仅做诊断。后续请求沿用该项目与会话，回执、资产盘点与截图路径须在项目目录内。
4. 新原生查询通过 `ue427_read` 的 `queryCandidate` 触发一次宿主确认。支持会话授权的桥可跨宿主复用同一清单。仅在宿主缺少表单时可预先配置 `UE427_QUERY_DIALOG=windows`。拒绝或取消后停止。
5. 动态原生动作需 `preflight` 确认 `report.action_trust.version` 为 `ue427-session-action-v1`，经 `ue427_edit`/`ue427_play` 的 `native` 动作调用（参数与 `actionCandidate` 见[参考](../references/mcp-guide.md)）；首次确认代码，每次单独确认执行，Windows 查询弹窗不适用。
6. 其他加载、写入或运行控制仍需在宿主的 MCP 表单逐步确认。结果不明时用 `ue427_lookup` 按原项目、会话和 `requestId` 回查，禁止自动重放。

## 维护 UE4.27 原生桥接

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_bridge`；工具缺失或服务未就绪时先按上方注册流程排查。

通过 `ue427_bridge` 执行桥接状态检查与维护。按原任务授权和宿主审批逐项执行；状态检查（`status` / `preflight` / `check` / `verify`）绝不扩大构建、关闭编辑器或部署（`prepare` / `deploy`）的授权。

### 步骤

1. 确定项目的绝对 `.uproject` 路径。需要运行态握手时调用 `ue427_bridge`（`action: "preflight"` 或 `"status"`）；需要本地安装诊断时调用 `action: "check"`。
2. `check` 返回 `deployment: "not_needed"` 时直接握手。用 `preflight` 或 `verify` 诊断版本差异。旧桥不支持实时操作，历史缓存不能代替当前构建。
3. 需要新能力且获得明确写授权与宿主审批后，可在用户继续编辑时调用 `prepare` 构建缓存。`deployment: "deferred"` 时保留任务断点，继续其他工作。等待相关编辑器自然退出后重新 `check`，再单独授权 `deploy`。只读授权只返回诊断与恢复动作。
4. 部署后核对磁盘，再在新编辑器会话中调用 `verify`。取得 `live_verified` 后重新读取目标与脏状态再恢复任务。若为 `live_version_mismatch`，核对实际加载路径和版本。

### 规则

- 普通读取与 `status` / `preflight` / `check` 只检查桥接与冲突，从不自动 `prepare` 或 `deploy`。
- 桥接缺失、过旧、不匹配或存在冲突副本时如实返回维护状态，不伪装成成功。
- 遇到 `server_build_mismatch` 时，说明宿主长驻 MCP 服务滞后于磁盘构建，先在宿主重连或重启 `ue427` MCP 服务再重跑 `check`，不要误判为升级 Editor 插件。
- 用 `editorScope` 判断部署阻塞。同一引擎、同一项目及归属不明的进程会阻止替换。不要要求用户关闭已确认无关的编辑器，也不主动关闭任何编辑器。
- `deploy` 先备份再替换 `<engineRoot>/Engine/Plugins/UE427EditorBridge`，同一引擎下所有项目共享该插件。
- 磁盘已部署不等于编辑器已加载；更新 JavaScript 不会更新原生 DLL。
- 新查询的授权能力以 `preflight` 的 `report.query_trust.version` 为准。支持 `ue427-session-query-v2` 时按[读取恢复](reading-recovery.md) 在首次读取时由宿主确认一次，新增查询无需重启。旧桥待编辑器自然退出后再升级。用户可在 Editor 控制台用 `UE427.Query.Revoke <查询摘要>` 撤销单项，或用 `UE427.Query.Revoke all` 清空本会话授权。
- 新动作需要 `preflight` 返回 `report.action_trust.version = ue427-session-action-v1`。用 `report.action_trust.pins` 核对生效版本。编辑器控制台 `UE427.Action.Revoke <slot>` 撤销单项，`UE427.Action.Revoke all` 撤销全部动作。查询授权独立。
- 不联网下载未知二进制，也不做定时后台更新。

### 完成标准

检查任务取得明确的安装/运行诊断；安装或升级任务取得 `live_verified`。失败时保留错误码与恢复步骤，并明确尚未完成的维护。
