# Agent Playbook

跨项目、跨宿主复用的工作方法与工程工具库：全仓通过离线单遍构建发布为唯一 **Agent Plugins 1.0.0** 插件 `agent-playbook`，内含全部 **Agent Skills**（`skills/`）与独立闭环的 **UE4.27 MCP 服务与工具链**（`tools/ue427/`）。

> 直接安装 `release` 分支上的 `agent-playbook` 插件即可使用全部技能与 UE4.27 MCP 服务（无需克隆或构建本仓库）；仅在修改仓库代码时再安装依赖并运行检查。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `skills/` | 全部技能：`/altair-mode` 与 `/ue427` 模式入口、16 项原子技能与 8 组按需 `principle-*` 准则 |
| `config/plugin/` | 唯一整体插件 `agent-playbook` 静态清单、离线 Draft 2020-12 Schema 与第三方许可声明 |
| `tools/ue427/` | UE4.27 工具栈：`mcp/`、`src/`、`native/`、`scripts/`（随插件分发）、`dev/`、`tests/` 与 `docs/` |
| `scripts/` | 仓库级检查、技能发现、插件构建与发布版本门禁脚本 |
| `tests/` | 仓级测试：`repo/` 与 `fixtures/`（UE4.27 全部测试内聚于 `tools/ue427/tests/`） |

## 技能库与工作流（`skills/`）

从[技能索引](skills/README.md)查阅全部 26 项技能。全仓单遍离线构建为唯一插件 `agent-playbook`（含 `/altair-mode`、`/ue427`、精炼原子技能、8 组按需 `principle-*` 准则与 UE4.27 stdio MCP 服务）。

- **总工作流模式（[`altair-mode`](skills/altair-mode/SKILL.md)）**：手动入口（`/altair-mode`），覆盖调查、设计、特性、诊断、重构、审查、验证建设与多阶段推进 8 本剧本、9 字段检查点与统一 `worker.md`。
- **UE4.27 快捷模式（[`ue427`](skills/ue427/SKILL.md)）**：手动入口（`/ue427`），覆盖开发、系统变更、诊断、构建打包 4 本剧本与[项目覆写](skills/README.md#项目覆写)护栏；与 `/altair-mode` 经检查点接力且禁止互相递归。
- **上游内化说明**：`pstack` 与 `mattpocock/skills` 方法论已精炼内化至 `skills/`，去向记录见[技能索引](skills/README.md#上游内化与裁剪记录)，MIT 署名见 [THIRD-PARTY-LICENSES.txt](config/plugin/THIRD-PARTY-LICENSES.txt)。

## UE4.27 MCP 服务与工具（`tools/ue427/`）

### 注册与使用

环境要求：Node.js 22.19+（22 系列）或 24+。插件已打包全部 JS 依赖，零 `node_modules`，离线功能不依赖 Editor。

1. **安装插件与注册服务**：按 [release 安装模板](config/plugin/README.md) 或[注册指南](tools/ue427/docs/mcp.md#注册服务)在 Antigravity / Codex 中安装 `agent-playbook` 插件（`mcp.json` 自动拉起 `${PLUGIN_ROOT}/tools/ue427/bin/server.mjs`）。
2. **离线验证**：先用[离线发现](tools/ue427/docs/mcp.md#离线使用)确认服务可用（不依赖 Editor）。
3. **连接 Editor**：实时访问默认启用（设 `UE427_IPC=0` 可强制离线）；服务按风险拆分 16 个工具并声明 MCP `ToolAnnotations`（11 个自动放行：7 个只读/离线 + `ue427_load`/`ue427_screenshot`/`ue427_edit`/`ue427_play`；5 个高影响前置审批：`ue427_save`、`ue427_compile`、`ue427_bridge_maintain` 及会话级动态[原生查询](tools/ue427/docs/mcp.md#在当前编辑器会话授权查询) / [原生动作](tools/ue427/docs/mcp.md#动态加载编辑写入和运行控制动作) `ue427_native` 与 `ue427_python`，详见[连接与审批说明](tools/ue427/docs/mcp.md#连接-editor-与确认操作)）。
4. **手动定版与单遍发布**：插件版本号由 [config/plugin/plugin.json](config/plugin/plugin.json) 手动维护；推送到 `main` 且检查通过后，[CI 与发布工作流](.github/workflows/check.yml)执行一次离线构建并经 [check-release-version.mjs](scripts/check-release-version.mjs) 校验（同版本内容变更拒绝发布并要求升版），通过 `.tar` + SHA-256 传递同一份已冒烟产物发布至 `release` 分支（MCP 随包说明见 [tools/ue427/mcp/README.md](tools/ue427/mcp/README.md)）。

### 相关文档

| 文档 | 内容 |
| --- | --- |
| [UE4.27 MCP 使用指南](tools/ue427/docs/mcp.md) | 注册与环境变量、工具清单、离线预检、会话查询/动作授权、大型蓝图分段读取与异常恢复 |
| [UE4.27 独立工具](tools/ue427/docs/ue427-toolkit.md) | 离线性能分析与帧探针、SoundWave 音频辅助、设备档案解析与 APK 压缩脚本 |
| [UE4.27 版本参考](tools/ue427/docs/ue427-reference.md) | 反射与对象寿命、模块与编辑器边界、4.27 引擎行为核对要点 |

## 开发与验证

### 维护指引

- **技能与工作流维护**：增删或改名 `skills/` 中的目录时同步更新 [skills/README.md](skills/README.md)（`scripts/check-repo.mjs` 强制校验双向一致）。
- **MCP 排查路径**：[服务入口](tools/ue427/mcp/server.mjs) → [工具执行器](tools/ue427/mcp/ue427/) → [核心模块](tools/ue427/src/) → [原生桥](tools/ue427/native/UE427EditorBridge/)。
- **规则与边界**：仓库级约定与 fail-closed 约束见 [AGENTS.md](AGENTS.md)。

**UE4.27 开发导航**

| 我要做什么 | 去哪里 |
| --- | --- |
| 修改 Agent 工作流程与剧本 | `skills/altair-mode/`、`skills/ue427/` |
| 修改 MCP 与原生/Python 工具实现 | `tools/ue427/` |
| 增加回归测试 | `tools/ue427/tests/` |
| 修改构建、检查与开发辅助脚本 | `tools/ue427/dev/` |

### 检查命令

修改仓库代码时先在根目录运行 `pnpm install --frozen-lockfile`（需 Node.js 22.19+/24+、pnpm 10），再按变更影响范围运行以下检查（[CI 与发布工作流](.github/workflows/check.yml)拆分运行 `check-repo`、`check-ue427` 与单次离线 `build-and-smoke`，在 `main` 全部通过且版本门禁放行后发布 `release` 分支）：

| 检查范围 | 命令 | 说明 |
| --- | --- | --- |
| 约束、读取覆盖与全部测试 | `npm run check` | 串行执行 `check:repo` 与 `check:ue427` |
| 零 UE 仓级检查 | `npm run check:repo` | 校验文档、链接、技能发现、插件配置/Schema 与发布版本门禁（不依赖 UE 构建） |
| UE4.27 全套检查与插件运行时测试 | `npm run check:ue427` | 执行 UE 不变量、读取覆盖、JS 单测、插件运行时测试及 Python 回归 |
| 离线单遍插件构建 | `npm run build:plugin -- --output <abs-dir>` | 构建完整 `release` 布局（也可设置 `PLAYBOOK_BUILD_ROOT`） |
| 音频与平台 Python 回归 | `python -B -m unittest discover -s tools/ue427/tests/audio`<br>`python -B -m unittest discover -s tools/ue427/tests/platform` | Android SDK 环境变量见[源码仓库回归](tools/ue427/docs/ue427-toolkit.md#源码仓库回归) |
| 离线性能基准（可选） | `npm --prefix tools/ue427 run bench` | 测量内存回执与目录查询（不含 Editor）；`npm --prefix tools/ue427 run bench -- C:/baseline` 对比基线 |

其他开发辅助脚本（查询/动作预构建等）见 [package.json](package.json) 与 [tools/ue427/package.json](tools/ue427/package.json)。
