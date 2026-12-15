---
name: ue427-mcp
description: 在 Codex、Claude Code 或 Antigravity 中注册、检查或调用独立的 UE4.27 MCP 服务。遇到 ue427_read 等工具缺失、Editor 桥通信失败、需要离线发现能力或需要确认加载及写操作时使用。
---

# 连接 UE4.27 MCP 服务

按导出根目录的 `docs/mcp.md` 注册独立的 stdio 服务。用 Node.js 22.19+（22 系列）或 24+ 启动构建产物 `dist/mcp/bin/server.mjs` 的绝对路径。使用已解包的 MCP 服务时，从解包目录定位 `bin/server.mjs`。在服务环境设置绝对工作目录 `UE427_ROOT`，需要连接 Editor 时经授权设置 `UE427_IPC=1`，编译查询配方按需设置 `UE427_MANIFEST` 和 `UE427_ARTIFACT_ROOT`。

1. 用宿主的工具清单确认同名 `ue427_*` 工具及输入 schema。先调用 `ue427_read` 并传 `{"action":"discover"}` 查看离线读取目录。工具缺失时，检查是否导出完整 UE 组并注册了服务。
2. 需要实时观测时，先通过 `ue427_bridge` 核实项目、实际加载的桥和 `session`。后续请求沿用该项目与会话。路径须在工作目录边界内。
3. 加载、写入或运行控制需要用户在宿主的 MCP 表单逐步确认。缺少表单支持或确认时，服务会拒绝该步骤。
4. 结果不明时用 `ue427_lookup` 按原项目、会话和 `requestId` 回查。记录已生效的步骤、离线与实时证据及未验证项。
