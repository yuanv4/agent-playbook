# Agent Playbook

跨项目、跨宿主复用的工作方法与工程工具库：将沉淀的工作流封装为可独立订阅的 **Agent Skills**（`skills/`），将高频、强边界操作封装为独立分发的 **UE4.27 MCP 服务与工具链**（`tools/ue427/`）。

> 仅使用技能无需安装依赖或构建仓库；需要 UE4.27 MCP 服务或修改仓库代码时再执行构建与检查。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `skills/` | 可按目录独立同步的技能库，分为 `custom/`（通用自制）与 `ue427/`（UE4.27 专项） |
| `tools/ue427/` | UE4.27 工具栈：`mcp/`、`src/`、`native/`、`scripts/`（随包分发）与 `docs/` |
| `scripts/` | 仓库构建、约束检查与测试调度（`scripts/ue427/` 为源码仓 UE 辅助脚本） |
| `tests/` | 分组测试：`repo/`（仓级）、`ue427/`（含 Python 回归）、`package/` 与 `fixtures/` |

## 技能库（`skills/`）

从[技能索引](skills/README.md)挑选需要的技能，将 `SKILL.md` 所在的整个目录同步或安装到支持 Agent Skills 的宿主即可使用。

- **个人自制技能（[`skills/custom/`](skills/README.md#custom个人自制技能)）**：覆盖文档维护与精简、技能评测、经验沉淀、工作区洁净、HarmonyOS 息屏适配与 Docker Compose 运维。技能评测方法与 `experience-capture` 的全局指令配置见[使用补充](skills/README.md#使用补充)。
- **UE4.27 专项工作流（[`skills/ue427/`](skills/README.md#ue427ue427-专项工作流配套独立-mcp-服务)）**：覆盖 MCP 配置、原生桥维护、资产开发、系统变更、运行态诊断与构建打包，配套下方 UE4.27 工具链使用。
- **外部精选技能（[索引](skills/README.md#外部精选技能)）**：记录日常搭配的上游精选技能及适用场景，按需从上游引入。

## UE4.27 MCP 服务与工具（`tools/ue427/`）

### 构建与注册

环境要求：Node.js 22.19+（22 系列）或 24+、pnpm 10。在仓库根目录执行：

```powershell
pnpm install --frozen-lockfile
npm run build
```

1. **注册服务**：按[注册指南](tools/ue427/docs/mcp.md#注册服务)在宿主 stdio MCP 配置中指向 `dist/mcp/bin/server.mjs` 的绝对路径。
2. **离线验证**：先用[离线发现](tools/ue427/docs/mcp.md#离线使用)确认服务可用（不依赖 Editor）。
3. **连接 Editor**：实时访问需显式开启 `UE427_IPC=1`；资产加载、编辑、保存、构建、桥维护及会话级动态[原生查询](tools/ue427/docs/mcp.md#在当前编辑器会话授权查询) / [原生动作](tools/ue427/docs/mcp.md#动态加载编辑写入和运行控制动作)均需宿主[逐步确认](tools/ue427/docs/mcp.md#连接-editor-与确认操作)。
4. **独立分发（可选）**：运行 `npm pack ./dist/mcp --ignore-scripts` 打包独立 MCP 包（随包说明见 [tools/ue427/mcp/README.md](tools/ue427/mcp/README.md)）。

### 相关文档

| 文档 | 内容 |
| --- | --- |
| [UE4.27 MCP 使用指南](tools/ue427/docs/mcp.md) | 注册与环境变量、工具清单、离线预检、会话查询/动作授权、大型蓝图分段读取与异常恢复 |
| [UE4.27 独立工具](tools/ue427/docs/ue427-toolkit.md) | 离线性能分析与帧探针、SoundWave 音频辅助、设备档案解析与 APK 压缩脚本 |
| [UE4.27 版本参考](tools/ue427/docs/ue427-reference.md) | 反射与对象寿命、模块与编辑器边界、4.27 引擎行为核对要点 |

## 开发与验证

### 维护指引

- **技能维护**：增删或改名技能时同步更新 [skills/catalog.mjs](skills/catalog.mjs) 与 [skills/README.md](skills/README.md)。
- **MCP 排查路径**：[服务入口](tools/ue427/mcp/server.mjs) → [工具执行器](tools/ue427/mcp/ue427/) → [核心模块](tools/ue427/src/) → [原生桥](tools/ue427/native/UE427EditorBridge/)。
- **规则与边界**：仓库级约定与 fail-closed 约束见 [AGENTS.md](AGENTS.md)。

### 检查命令

在仓库根目录按变更影响范围运行（[Windows CI](.github/workflows/check.yml) 自动执行前 3 项及空白符检查）：

| 检查范围 | 命令 | 说明 |
| --- | --- | --- |
| 约束、读取覆盖与单元测试 | `npm run check` | 串行执行 `lint:invariants`、`check:read`、`test:unit` |
| MCP 打包与 stdio 集成 | `npm run check:package` | 打包、解包并验证独立包 stdio 调用 |
| 音频与平台 Python 回归 | `python -B -m unittest discover -s tests/ue427/audio`<br>`python -B -m unittest discover -s tests/ue427/platform` | Android SDK 环境变量见[源码仓库回归](tools/ue427/docs/ue427-toolkit.md#源码仓库回归) |
| 离线性能基准（可选） | `npm run bench:ue` | 测量内存回执与目录查询（不含 Editor）；`npm run bench:ue -- C:/baseline` 对比基线 |

其他开发辅助脚本（查询/动作预构建等）见 [package.json](package.json)。
