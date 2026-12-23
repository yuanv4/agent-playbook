# Altair Mode Release

此分支由 `main` 通过离线单遍构建发布，只提供唯一整体插件 `altair-mode`（符合 Agent Plugins 1.0.0 规范）。

## 安装

- **Antigravity**：

  ```bash
  agy plugin install https://github.com/yuanv4/altair-mode/tree/release/plugins/altair-mode
  ```

  > Antigravity 直接安装 `plugins/altair-mode`（`.agents/plugins/marketplace.json` 为 Codex 本地市场索引）；加载插件内 `mcp.json` 需宿主启用 Agent Plugins 1.0.0 支持（`enable-agent-plugins-spec`）。

- **Codex**：

  ```bash
  codex plugin marketplace add yuanv4/altair-mode --ref release
  codex plugin add altair-mode@altair-mode
  ```

## 内容与入口

- 手动工作流入口：`/altair-mode`（通用工程总模式）与 `/ue427`（UE4.27 领域快捷模式）。
- 精炼技能与按需原则：位于 `plugins/altair-mode/skills/`。
- UE4.27 本地 stdio MCP 服务：位于 `plugins/altair-mode/tools/ue427/bin/server.mjs`（零 `node_modules` 依赖）。

## 安全与环境变量

- MCP 服务默认允许连接运行中的 Editor（需要强制离线时在宿主环境中显式设置 `UE427_IPC=0`）；如需指定引擎路径，可设置 `UE427_ROOT`。
- 16 个工具按真实副作用声明 MCP `ToolAnnotations`：7 个只读/离线工具标 `readOnlyHint: true`；9 个副作用工具（`ue427_load`、`ue427_screenshot`、`ue427_edit`、`ue427_play` 及 5 个高影响工具 `ue427_save`、`ue427_compile`、`ue427_bridge_maintain`、`ue427_native`、`ue427_python`）标 `readOnlyHint: false`。个人 11/5 放行偏好（放行中间 4 项并保留 5 项高影响审批）请在宿主配置中设置，详见 `plugins/altair-mode/tools/ue427/docs/mcp.md`。
- **从旧版 `agent-playbook` 升级迁移**：若此前安装过 `agent-playbook` 插件（或配置过独立 `ue427` stdio MCP 服务），请先卸载/移除旧插件与旧 MCP 条目，再安装 `altair-mode`，避免双份技能与同名 `ue427` MCP 服务冲突。
- 第三方许可声明与改编说明见 `plugins/altair-mode/THIRD-PARTY-LICENSES.txt`。
