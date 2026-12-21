# 个人工作手册 · 技能库与 UE4.27 MCP 服务

Agent Playbook 把项目中反复用到的工作方法写成可单独订阅的技能，把可重复执行的操作做成工具。换项目或 Agent 宿主时，可以继续使用同一套方法和工具。

## 技能库

从[技能索引](skills/README.md)选择任务，通过 Magpie 等工具同步整个技能目录到 Codex、Claude Code、Antigravity 或 DSH。只使用技能无需构建仓库。个别技能依赖特定宿主或其他技能，详见索引。

### 个人自制技能（`skills/custom/`）

[个人技能](skills/README.md#custom个人自制技能)覆盖需求澄清、会话交接、文档维护、工作区清理、HarmonyOS 适配和 Compose 运维。

### UE4.27 专项工作流（`skills/ue427/`）

[UE4.27 技能](skills/README.md#ue427ue427-专项工作流配套独立-mcp-服务)覆盖桥接、资产开发、系统变更、诊断和打包。核对引擎行为时查 [4.27 版本参考](docs/workflows/ue427-reference.md)，处理音频、性能采集和移动平台任务时查[独立工具](docs/workflows/ue427-toolkit.md)。

## 构建与注册 UE4.27 MCP 服务

使用 Node.js 22.19+（22 系列）或 24+ 和 pnpm 10，在仓库根运行以下命令。

```powershell
pnpm install --frozen-lockfile
npm run build
```

按[注册指南](docs/mcp.md#注册服务)配置 `dist/mcp/bin/server.mjs` 的绝对路径。先用[离线发现](docs/mcp.md#离线使用)验证连接。访问 Editor 需显式开启 `UE427_IPC=1`，加载和写入还需[逐步确认](docs/mcp.md#连接-editor-与确认操作)。如需分发独立包，运行 `npm pack ./dist/mcp --ignore-scripts`。

常用操作包括[预检编辑请求](docs/mcp.md#查编辑参数和预检请求)、[分段读取大型蓝图](docs/mcp.md#分段读取大型蓝图)和[回查结果不明的请求](docs/mcp.md#执行边界与恢复)。

## 验证入口

维护技能时同步更新[技能清单](skills/catalog.mjs)和[索引](skills/README.md)。排查工具调用时，从[服务入口](mcp/server.mjs)跟到[执行器](mcp/ue427/)、[共享核心](src/)及[原生桥](native/UE427EditorBridge/)。[独立包说明](mcp/README.md)随构建发布。

| 检查范围 | 在仓库根运行 |
| --- | --- |
| 约束、读取覆盖与单元测试 | `npm run check` |
| MCP 打包、解包与 stdio 调用 | `npm run check:package` |
| 音频和平台脚本 | [Python 离线回归](docs/workflows/ue427-toolkit.md#源码仓库回归) |

[Windows CI](.github/workflows/check.yml) 运行上述检查。另可用 `npm run bench:ue` 测量内存回执与目录查询，或用 `npm run bench:ue -- C:/baseline` 对比另一份源码。计时不含 Editor。其他命令见 [package.json](package.json)。
