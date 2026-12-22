# UE4.27 MCP Server

使用 Node.js 22.19+（22 系列）或 24+、npm/npx 与 Git，通过 `npx -y github:yuanv4/agent-playbook#release` 启动（由 `main` 通过 CI 自动发布到 `release` 分支；启动时需能访问 GitHub，服务已打包全部 JS 依赖，启动后离线功能不依赖 Editor）。服务只使用 stdio，可跨多个 UE 项目复用；`UE427_ROOT` 可选，设为 UE4.27 引擎安装目录的绝对路径作为默认 `engineRoot`。

离线读取目录可用 `ue427_read` 和 `{"action":"discover"}` 验证。连接 Editor 前需显式设置 `UE427_IPC=1`。服务按风险拆分 16 个工具并附带 MCP `ToolAnnotations`（`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`），由宿主在调用前审批，不再依赖服务端 `elicitation/create` 表单。动态原生查询与动作统一经 `ue427_native` 调用并保留 C++ 桥 grant 校验。完整配置见包内 `docs/mcp.md`（源码仓库位于 `tools/ue427/docs/mcp.md`）。独立脚本的入口见同目录结构下的 `docs/ue427-toolkit.md`。
