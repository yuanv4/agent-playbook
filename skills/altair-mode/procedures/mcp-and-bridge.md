# UE4.27 MCP 服务与原生桥接

先核对 [UE 安全与项目覆写](ue427.md)。注册与离线自检无须 Editor，实时和维护按授权分别执行。

## 连接 UE4.27 MCP 服务

各宿主经 `altair-mode` 插件 `mcp.json`（`node ${PLUGIN_ROOT}/tools/ue427/bin/server.mjs`，零 `node_modules`）启动单个跨项目复用的 `ue427` stdio 服务。环境变量、16 工具分工与 `ToolAnnotations` 见 [MCP 配置与边界参考](../references/ue427/mcp-guide.md)。

1. **核对服务与离线自检**：需 Node.js 22.19+ 或 24+，确认仅注册 1 个 `ue427` 服务；用 `ue427_read`（`{"action":"discover"}`）验证离线目录。
2. **运行态握手**：传绝对 `.uproject` 路径调 `ue427_bridge`（`preflight` / `status`）确认兼容与当前 `session`。版本不匹配时只做诊断。
3. **动态原生能力**：查询与动作经 `ue427_native` 调用，详见[读取恢复](reading-recovery.md)与[原生动作](native-actions.md)。

## 维护 UE4.27 原生桥接与 Ops Pack

`ue427_bridge` 只读检查，`ue427_bridge_maintain` 执行维护；检查绝不授予构建或部署权限。交接进度时区分获准动作与已证实状态：`prepare` 只证明缓存与构建证明就绪，冷 `deploy` 只证明磁盘已更新，两者都不代表 Editor 已加载；热更新成功才代表目标 `session` 已激活新 Ops DLL 并提交信任。

### 步骤

1. 调 `ue427_bridge`（`check`）查看内核与 Ops 状态；均无需更新时直接握手。
2. 获批后调 `ue427_bridge_maintain`（`prepare`）构建微内核缓存与官方 Ops DLL 证明（用户可继续编辑），审阅返回的 `candidateManifestSha256`、`approvedImports` 与 `addedImports`。
3. **冷部署微内核**（需升级微内核时）：若 `deployment: "deferred"` 则保留断点，等阻塞 Editor 自然退出后重新 `check`，再审批 `deploy`（同步装 Ops 须显式传 `candidateManifestSha256` 及审阅后的 `approvedImports`；`enableProject` 与 `reopenEditor` 另行授权）。重启 Editor 后调 `verify` 取得 `live_verified` 再恢复任务。
4. **热更新 Ops DLL**（微内核已匹配、`opsDeployment: "hot_update_available"`）：完成 `prepare` 后，审批 `deploy` 并传 `reloadOps: true`、当前 `session`、`candidateManifestSha256`（导入表有变时附完整 `approvedImports`），免重启 Editor 生效。仅作用于当前 `session`，同引擎其他 Editor 需分别热更新或自然重启。
5. **异常恢复**：半提交（`activated_not_committed`）仅传 `recoverTransactionId` 调 `deploy` 补写磁盘信任，不重跑激活；结果不明（`unknown`）按原 `project`/`session`/`requestId` 调 `ue427_lookup`，禁止自动重放；排队跨代被拒（`ops_generation_changed_while_queued`）重读状态后再决定。

### 规则

- 只读检查从不自动 `prepare` 或 `deploy`；遇 `server_build_mismatch` 先重启 MCP 服务再 `check`。
- 不主动关闭 Editor（拒绝 `closeEditor`）；遇 `deploy_busy` 先核实 `lockOwner`，不盲删锁。
- 冷部署替换 `<engineRoot>/Engine/Plugins/UE427EditorBridge`（同引擎项目共享）；更新 JS 不会更新原生 DLL。
- Ops 回滚须切回对应官方源码重新 `prepare` 并走热更新审批；不联网下载未知二进制，不做后台自动更新。
- 撤销动态查询/动作授权可在 Editor 控制台执行 `UE427.Query.Revoke <查询摘要|all>` 或 `UE427.Action.Revoke <slot|all>`。

### 完成标准

检查取得明确诊断；冷升级取得 `live_verified`；热更新/恢复取得成功回执（非半提交或日志失败）。失败时保留错误码、事务/请求身份与未完成项。
