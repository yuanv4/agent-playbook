# Agent Playbook

跨项目、跨宿主复用的工作方法与工程工具库：将沉淀的工作流封装为可独立订阅的 **Agent Skills**（`skills/`），将高频、强边界操作封装为独立分发的 **UE4.27 MCP 服务与工具链**（`tools/ue427/`）。

> 使用技能或 UE4.27 MCP 服务（`npx`）均无需克隆或构建本仓库；仅在修改仓库代码时再安装依赖并运行检查。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `workflows/` | 基于 pstack playbooks 架构的自研工作流（如 `workflows/ue427/`） |
| `skills/` | 可独立复用的散技能、`catalog.mjs` 与 `upstream-skills.json` |
| `tools/ue427/` | UE4.27 工具栈：`mcp/`、`src/`、`native/`、`scripts/`（随包分发）与 `docs/` |
| `scripts/` | 仓库级检查、技能发现与插件构建脚本 |
| `tests/` | 分组测试：`repo/`（仓级）、`ue427/`（含 Python 回归）、`package/` 与 `fixtures/` |

## 技能库与工作流（`skills/`、`workflows/`）

从[技能索引](skills/README.md)挑选需要的技能或工作流。`release` 分支的 `skills/` 目录是正式订阅入口（由 CI 将 `workflows/`、`skills/` 与外部精选技能统一平铺聚合发布）；开发期也可以从 `main` 单独同步某一个 `SKILL.md` 所在目录使用。

- **通用技能（[`skills/`](skills/README.md#通用技能)）**：覆盖文档维护与精简、技能评测、经验沉淀、工作区洁净、Git worktree 清理与 Docker Compose 运维。技能评测方法与 `experience-capture` 的全局指令配置见[使用补充](skills/README.md#使用补充)。
- **UE4.27 专项工作流（[`workflows/ue427/`](skills/README.md#ue427ue427-专项工作流配套独立-mcp-服务)）**：覆盖 MCP 配置、原生桥维护、资产开发、系统变更、运行态诊断与构建打包，作为手动触发（`/ue427`）的模式入口（含 `worker.md` 子代理接力）按需加载内部剧本，支持可选联动同级技能与[项目覆写](skills/README.md#项目覆写)。
- **外部精选技能（[索引](skills/README.md#外部精选技能)）**：`main` 仅维护锁定清单 [skills/upstream-skills.json](skills/upstream-skills.json)，由[每日同步工作流](.github/workflows/sync-upstream-skills.yml)检测上游变化并自动提/更新滚动 PR；合入 `main` 后由 CI 将自研技能、工作流与精选外部技能平铺聚合发布到 `release` 分支的 `skills/` 目录。

## UE4.27 MCP 服务与工具（`tools/ue427/`）

### 注册与使用

环境要求：Node.js 22.19+（22 系列）或 24+、npm/npx、Git（启动时需能访问 GitHub；服务已打包全部 JS 依赖，启动后离线功能不依赖 Editor）。

1. **注册服务**：按[注册指南](tools/ue427/docs/mcp.md#注册服务)在宿主 stdio MCP 配置中使用 `npx -y github:yuanv4/agent-playbook#release`（由 `main` 自动发布到 `release` 分支）。
2. **离线验证**：先用[离线发现](tools/ue427/docs/mcp.md#离线使用)确认服务可用（不依赖 Editor）。
3. **连接 Editor**：实时访问需显式开启 `UE427_IPC=1`；服务按风险拆分 16 个工具并声明 MCP `ToolAnnotations`（7 个只读/离线，9 个加载/副作用/代码执行），加载、编辑、保存、构建、桥维护及会话级动态[原生查询](tools/ue427/docs/mcp.md#在当前编辑器会话授权查询) / [原生动作](tools/ue427/docs/mcp.md#动态加载编辑写入和运行控制动作)由[宿主前置审批](tools/ue427/docs/mcp.md#连接-editor-与确认操作)。
4. **自动发布**：推送到 `main` 且检查通过后，[CI 与发布工作流](.github/workflows/check.yml)会自动在临时目录构建并将已打包全部 JS 依赖的独立 MCP 包（通过 `package.json` `files` 白名单与 `skills/` 隔离）及聚合后的 `skills/` 目录一并发布到 `release` 分支（随包说明见 [tools/ue427/mcp/README.md](tools/ue427/mcp/README.md)）。

### 相关文档

| 文档 | 内容 |
| --- | --- |
| [UE4.27 MCP 使用指南](tools/ue427/docs/mcp.md) | 注册与环境变量、工具清单、离线预检、会话查询/动作授权、大型蓝图分段读取与异常恢复 |
| [UE4.27 独立工具](tools/ue427/docs/ue427-toolkit.md) | 离线性能分析与帧探针、SoundWave 音频辅助、设备档案解析与 APK 压缩脚本 |
| [UE4.27 版本参考](tools/ue427/docs/ue427-reference.md) | 反射与对象寿命、模块与编辑器边界、4.27 引擎行为核对要点 |

## 开发与验证

### 维护指引

- **技能与工作流维护**：增删、迁移或改名 `skills/`、`workflows/` 中的自研项时同步更新 [skills/catalog.mjs](skills/catalog.mjs) 与 [skills/README.md](skills/README.md)；增删外部精选技能时同步更新 [skills/upstream-skills.json](skills/upstream-skills.json) 与 [skills/README.md](skills/README.md)。
- **MCP 排查路径**：[服务入口](tools/ue427/mcp/server.mjs) → [工具执行器](tools/ue427/mcp/ue427/) → [核心模块](tools/ue427/src/) → [原生桥](tools/ue427/native/UE427EditorBridge/)。
- **规则与边界**：仓库级约定与 fail-closed 约束见 [AGENTS.md](AGENTS.md)。

**UE4.27 开发导航**

| 我要做什么 | 去哪里 |
| --- | --- |
| 修改 Agent 工作流程与剧本 | `workflows/ue427/` |
| 修改 MCP 与原生/Python 工具实现 | `tools/ue427/` |
| 增加回归测试 | `tools/ue427/tests/` |
| 修改构建、检查与开发辅助脚本 | `tools/ue427/dev/` |

### 检查命令

修改仓库代码时先在根目录运行 `pnpm install --frozen-lockfile`（需 Node.js 22.19+/24+、pnpm 10），再按变更影响范围运行以下检查（[Windows CI 与发布工作流](.github/workflows/check.yml)自动执行前 3 项及空白符检查，并在 `main` 通过后发布 `release` 分支）：

| 检查范围 | 命令 | 说明 |
| --- | --- | --- |
| 约束、读取覆盖与单元测试 | `npm run check` | 串行执行 `check:repo` 与 `check:ue427` |
| UE4.27 全套检查与插件运行时测试 | `npm run check:ue427` | 执行 UE 不变量、读取覆盖、JS 单测、插件运行时测试及 Python 回归 |
| 音频与平台 Python 回归 | `python -B -m unittest discover -s tools/ue427/tests/audio`<br>`python -B -m unittest discover -s tools/ue427/tests/platform` | Android SDK 环境变量见[源码仓库回归](tools/ue427/docs/ue427-toolkit.md#源码仓库回归) |
| 离线性能基准（可选） | `npm --prefix tools/ue427 run bench` | 测量内存回执与目录查询（不含 Editor）；`npm --prefix tools/ue427 run bench -- C:/baseline` 对比基线 |

其他开发辅助脚本（查询/动作预构建等）见 [package.json](package.json)。
