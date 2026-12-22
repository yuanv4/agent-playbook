# Agent Playbook Release

此分支由 `main` 通过离线单遍构建发布，只提供唯一整体插件 `agent-playbook`（符合 Agent Plugins 1.0.0 规范）。

## 安装

- **Antigravity**：

  ```bash
  agy plugin install https://github.com/yuanv4/agent-playbook/tree/release/plugins/agent-playbook
  ```

  > Antigravity 直接安装 `plugins/agent-playbook`（`.agents/plugins/marketplace.json` 为 Codex 本地市场索引）；加载插件内 `mcp.json` 需宿主启用 Agent Plugins 1.0.0 支持（`enable-agent-plugins-spec`）。

- **Codex**：

  ```bash
  codex plugin marketplace add yuanv4/agent-playbook --ref release
  codex plugin add agent-playbook@agent-playbook
  ```

## 内容与入口

- 手动工作流入口：`/altair-mode`（通用工程总模式）与 `/ue427`（UE4.27 领域快捷模式）。
- 精炼技能与按需原则：位于 `plugins/agent-playbook/skills/`。
- UE4.27 本地 stdio MCP 服务：位于 `plugins/agent-playbook/tools/ue427/bin/server.mjs`（零 `node_modules` 依赖）。

## 安全与环境变量

- MCP 服务默认允许连接运行中的 Editor（需要强制离线时在宿主环境中显式设置 `UE427_IPC=0`）；如需指定引擎路径，可设置 `UE427_ROOT`。
- 16 个工具中 11 个（7 个只读/离线 + `ue427_load`、`ue427_screenshot`、`ue427_edit`、`ue427_play`）声明为自动放行；5 个高影响工具（`ue427_save`、`ue427_compile`、`ue427_bridge_maintain`、`ue427_native`、`ue427_python`）保持调用前审批。
- 工具清单、审批边界与恢复契约见 `plugins/agent-playbook/tools/ue427/docs/mcp.md`。
- 若此前配置过独立 `ue427` stdio MCP 服务，安装插件前请先禁用或移除旧条目以免遮蔽。
- 第三方许可声明与改编说明见 `plugins/agent-playbook/THIRD-PARTY-LICENSES.txt`。
