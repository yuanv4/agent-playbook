# UE4.27 MCP Server

从仓库根运行 `npm run build`。向宿主注册 `node` 和 `dist/mcp/bin/server.mjs` 的绝对路径。解包后使用 `bin/server.mjs`。服务只使用 stdio，可跨多个 UE 项目复用；`UE427_ROOT` 可选，设为 UE4.27 引擎安装目录的绝对路径作为默认 `engineRoot`。

离线读取目录可用 `ue427_read` 和 `{"action":"discover"}` 验证。连接 Editor 前需显式设置 `UE427_IPC=1`，有副作用的操作另需客户端交互确认。新原生查询通过 `ue427_read` 的 `queryCandidate` 在当前会话首次使用时确认，宿主之间可复用已批准的查询。使用 `ue427_edit` 或 `ue427_play` 的 `native` 动作可在会话内替换 DLL，每次执行均需独立表单确认。完整配置见解包目录中的 `docs/mcp.md`（源码仓库位于 `tools/ue427/docs/mcp.md`）。独立脚本的入口见同目录结构下的 `docs/ue427-toolkit.md`。
