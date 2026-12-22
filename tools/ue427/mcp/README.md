# UE4.27 MCP Server

本服务随唯一整体插件 `agent-playbook`（Agent Plugins 1.0.0）分发，构建产物入口为 `plugins/agent-playbook/tools/ue427/bin/server.mjs`（esbuild 打包全部 JavaScript 依赖，零 `node_modules`，需 Node.js 22.19+ 或 24+）。服务只使用 stdio，可跨多个 UE 项目复用；`UE427_ROOT` 可选，设为 UE4.27 引擎安装目录的绝对路径作为默认 `engineRoot`。

离线读取目录可用 `ue427_read` 和 `{"action":"discover"}` 验证。服务默认允许连接运行中的 Editor，需要强制离线时设置 `UE427_IPC=0`。服务按风险拆分 16 个工具并附带 MCP `ToolAnnotations`（`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`）：11 个自动放行（7 个只读/离线 + `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`），5 个高影响工具（`ue427_save`/`ue427_compile`/`ue427_bridge_maintain`/`ue427_native`/`ue427_python`）保持宿主调用前审批，不再依赖服务端 `elicitation/create` 表单。动态原生查询与动作统一经 `ue427_native` 调用并保留 C++ 桥 grant 校验。

安装说明见 [config/plugin/README.md](../../../config/plugin/README.md)，完整工具与授权说明见 [docs/mcp.md](../docs/mcp.md)，独立脚本入口见 [docs/ue427-toolkit.md](../docs/ue427-toolkit.md)。
