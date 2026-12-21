# 个人工作手册 · 技能库与 UE4.27 MCP 服务

Agent Playbook 把项目中反复用到的工作方法写成可单独订阅的技能，把可重复执行的操作做成工具。换项目或 Agent 宿主时，可以继续使用同一套方法和工具。

## 技能库

从[技能索引](skills/README.md)选择任务，将对应技能目录安装或同步到支持 Agent Skills 的宿主。只使用技能无需构建仓库。个别技能依赖配套工具或其他技能，日常搭配的[外部精选技能](skills/README.md#外部精选技能)见同一索引。

### 个人自制技能（`skills/custom/`）

[个人技能](skills/README.md#custom个人自制技能)覆盖文档维护、工作区清理、HarmonyOS 适配和 Compose 运维。

用 [skill-eval](skills/custom/skill-eval/SKILL.md) 复跑各技能的 `evals/evals.json`。例如 `/skill-eval doc-gardening 3` 在独立副本上验证文档修复。文档精简的分组、阈值与[选组计算](skills/custom/doc-ablation/references/experiment.md)由 `doc-ablation` 维护，`skill-eval` 提供通用实验和盲评方法。现有 CI 检查用例、夹具和评分器，实际模型执行由宿主完成。[用例与命令](skills/custom/skill-eval/references/cases.md)包含独立脚本用法。

[experience-capture](skills/custom/experience-capture/SKILL.md) 在任务完成时筛选新经验，默认只提示，用户选择后再沉淀。技能订阅本身不保证宿主在收尾时调用。需要主动提示时，可在宿主中配置下面这句全局指令：

> 完成有实质性发现的任务后，用 experience-capture 判断是否有已验证、可复用且尚未沉淀的经验。有则在交付结果后简短提示，无则省略。遵守用户指定的输出格式。

### UE4.27 专项工作流（`skills/ue427/`）

[UE4.27 技能](skills/README.md#ue427ue427-专项工作流配套独立-mcp-服务)覆盖桥接、资产开发、系统变更、诊断和打包。核对引擎行为时查 [4.27 版本参考](tools/ue427/docs/ue427-reference.md)，处理音频、性能采集和移动平台任务时查[独立工具](tools/ue427/docs/ue427-toolkit.md)。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `skills/` | 可按目录独立同步的技能（`custom/` 与 `ue427/`） |
| `tools/ue427/` | UE4.27 工具栈：`mcp/`、`src/`、`native/`、`scripts/`（随包分发）与 `docs/` |
| `scripts/` | 仓库构建、约束检查与测试调度（`ue427/` 下为源码仓 UE 开发辅助脚本） |
| `tests/` | 分组测试：`repo/`（仓级）、`ue427/`（UE 专项含 Python 回归）、`package/` 与 `fixtures/` |

## 构建与注册 UE4.27 MCP 服务

使用 Node.js 22.19+（22 系列）或 24+ 和 pnpm 10，在仓库根运行以下命令。

```powershell
pnpm install --frozen-lockfile
npm run build
```

按[注册指南](tools/ue427/docs/mcp.md#注册服务)配置 `dist/mcp/bin/server.mjs` 的绝对路径。先用[离线发现](tools/ue427/docs/mcp.md#离线使用)验证连接。访问 Editor 需显式开启 `UE427_IPC=1`，加载和写入还需[逐步确认](tools/ue427/docs/mcp.md#连接-editor-与确认操作)。如需分发独立包，运行 `npm pack ./dist/mcp --ignore-scripts`。

新查询 DLL 首次使用时在宿主中确认一次。同一编辑器会话可跨宿主复用该授权，无需复制控制台命令或重启编辑器。首次使用需支持会话授权的桥，详见[配置与撤销](tools/ue427/docs/mcp.md#在当前编辑器会话授权查询)。

[原生编辑、写入和运行控制动作](tools/ue427/docs/mcp.md#动态加载编辑写入和运行控制动作)也可在会话内新增、替换和撤销。每次执行都需要单独确认目标与参数。

常用操作包括[保持编辑器会话](tools/ue427/docs/mcp.md#保持编辑器会话)、[预检独立查询](tools/ue427/docs/mcp.md#预检独立查询)、[单独编译查询 DLL](tools/ue427/docs/mcp.md#在源码仓库单独编译查询)、[预检编辑请求](tools/ue427/docs/mcp.md#查编辑参数和预检请求)、[分段读取大型蓝图](tools/ue427/docs/mcp.md#分段读取大型蓝图)和[回查结果不明的请求](tools/ue427/docs/mcp.md#执行边界与恢复)。

## 验证入口

维护技能时同步更新[技能清单](skills/catalog.mjs)和[索引](skills/README.md)。排查工具调用时，从[服务入口](tools/ue427/mcp/server.mjs)跟到[执行器](tools/ue427/mcp/ue427/)、[核心模块](tools/ue427/src/)及[原生桥](tools/ue427/native/UE427EditorBridge/)。[独立包说明](tools/ue427/mcp/README.md)随构建发布。

| 检查范围 | 在仓库根运行 |
| --- | --- |
| 约束、读取覆盖与单元测试 | `npm run check` |
| MCP 打包、解包与 stdio 调用 | `npm run check:package` |
| 音频和平台脚本 | [Python 离线回归](tools/ue427/docs/ue427-toolkit.md#源码仓库回归) |

[Windows CI](.github/workflows/check.yml) 运行上述检查。另可用 `npm run bench:ue` 测量内存回执与目录查询，或用 `npm run bench:ue -- C:/baseline` 对比另一份源码。计时不含 Editor。其他命令见 [package.json](package.json)。
