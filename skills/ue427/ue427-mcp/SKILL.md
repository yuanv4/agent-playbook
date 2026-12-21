---
name: ue427-mcp
description: 在 Magpie、DSH、Codex、Claude Desktop、Claude Code 或 Antigravity IDE 中注册、检查或排查本地 UE4.27 MCP 服务。遇到 ue427_* 工具缺失、Editor 桥通信失败、需要离线发现能力或需要确认加载及写操作时使用。
---

# 连接 UE4.27 MCP 服务

所有宿主共用同一个本地 stdio MCP 服务。完整环境变量、10 个工具分工与确认边界见 [MCP 配置与边界参考](references/mcp-guide.md)。

1. **核对服务注册**：使用 Node.js 22.19+（22 系列）或 24+ 启动 `dist/mcp/bin/server.mjs`（或解包后的 `bin/server.mjs`）绝对路径。按需设置默认引擎目录 `UE427_ROOT`；需要连接 Editor 时经授权设置 `UE427_IPC=1`；会话授权无需设置 `UE427_MANIFEST` 和 `UE427_ARTIFACT_ROOT`，两者用于静态清单。
2. **离线自检**：用宿主工具清单确认 `ue427_*` 工具及输入 schema，先调用 `ue427_read` 并传 `{"action":"discover"}` 查看离线读取目录。工具缺失时检查 Magpie 或宿主的 MCP 注册状态。
3. **运行态握手**：需要实时观测时，传目标 `.uproject` 绝对路径调用 `ue427_bridge` 核实项目、实际加载的桥和 `session`。先确认 `preflight` 返回 `report.runtimePreflight.compatible` 为 `true`。版本不匹配时仅做诊断。后续请求沿用该项目与会话，回执、资产盘点与截图路径须在项目目录内。
4. 新原生查询通过 `ue427_read` 的 `queryCandidate` 触发一次宿主确认。支持会话授权的桥可跨宿主复用同一清单。仅在宿主缺少表单时可预先配置 `UE427_QUERY_DIALOG=windows`。拒绝或取消后停止。
5. 动态原生动作需 `preflight` 确认 `report.action_trust.version` 为 `ue427-session-action-v1`，经 `ue427_edit`/`ue427_play` 的 `native` 动作调用（参数与 `actionCandidate` 见[参考](references/mcp-guide.md)）；首次确认代码，每次单独确认执行，Windows 查询弹窗不适用。
6. 其他加载、写入或运行控制仍需在宿主的 MCP 表单逐步确认。结果不明时用 `ue427_lookup` 按原项目、会话和 `requestId` 回查，禁止自动重放。
