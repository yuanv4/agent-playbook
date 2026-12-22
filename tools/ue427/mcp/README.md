# UE4.27 MCP Server

使用 Node.js 22.19+（22 系列）或 24+、npm/npx 与 Git，通过 `npx -y github:yuanv4/agent-playbook#release` 启动（由 `main` 通过 CI 自动发布到 `release` 分支；启动时需能访问 GitHub，服务已打包全部 JS 依赖，启动后离线功能不依赖 Editor）。`release` 分支同时在 `skills/` 下聚合发布自研与精选外部技能，MCP 包通过 `files` 白名单与其隔离。服务只使用 stdio，可跨多个 UE 项目复用；`UE427_ROOT` 可选，设为 UE4.27 引擎安装目录的绝对路径作为默认 `engineRoot`。

离线读取目录可用 `ue427_read` 和 `{"action":"discover"}` 验证。连接 Editor 前需显式设置 `UE427_IPC=1`，有副作用的操作另需客户端交互确认。新原生查询通过 `ue427_read` 的 `queryCandidate` 在当前会话首次使用时确认，宿主之间可复用已批准的查询。使用 `ue427_edit` 或 `ue427_play` 的 `native` 动作可在会话内替换 DLL，每次执行均需独立表单确认。完整配置见包内 `docs/mcp.md`（源码仓库位于 `tools/ue427/docs/mcp.md`）。独立脚本的入口见同目录结构下的 `docs/ue427-toolkit.md`。
