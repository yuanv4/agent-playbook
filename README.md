# 个人工作手册 · 工作流与 UE4.27 工具

[手动命令](#手动命令) · [UE 开发与诊断](#专项工作流--ue427) · [UE 独立工具](docs/workflows/ue427-toolkit.md) · [编辑预检](docs/mcp.md#查编辑参数和预检请求) · [大蓝图续读](docs/mcp.md#分段读取大型蓝图) · [验证入口](#验证入口)

模型、并发和子代理由宿主管理。无法并行时按清单顺序执行，注明未独立复核。

## 构建

在仓库根安装依赖（CI 使用 pnpm 10）。运行时需 Node.js 22.19+（22 系列）或 24+。

| 独立产物 | 说明 | 源码 |
| --- | --- | --- |
| `dist/skills` | [导出技能和参考资料](skills/README.md) | [导出脚本](skills/export.mjs) · [技能清单](skills/catalog.mjs) |
| `dist/mcp` | [UE4.27 stdio 服务](mcp/README.md) | [入口](mcp/server.mjs) · [执行器](mcp/ue427/) · [共享核心](src/) · [原生桥](native/UE427EditorBridge/) |

```powershell
pnpm install --frozen-lockfile
npm run build
npm pack ./dist/skills ./dist/mcp --ignore-scripts
```

## 导出技能

在仓库或技能包根目录运行。指定已有父目录下的新目录，保留导出结构。

```powershell
node skills/export.mjs codex ./codex-workflows all
```

`all`（默认）包括 `general`（七项手动技能）和 `ue427`（五项 UE 工作流）。非 DSH 宿主的 UE 组另附 [MCP 接入技能](skills/ue427-mcp/SKILL.md)。

| 宿主参数 | 项目发现目录 | 通用技能的调用方式 |
| --- | --- | --- |
| [`codex`](https://learn.chatgpt.com/docs/build-skills) | `.agents/skills` | `$how`，`allow_implicit_invocation: false` |
| [`claude`](https://code.claude.com/docs/en/skills) | `.claude/skills` | `/how`，`disable-model-invocation: true` |
| [`antigravity`](https://antigravity.google/docs/skills/) | `.agents/skills` | 保留手动标记，触发行为以客户端为准 |
| `dsh` | `.agents/skills` | `/how`，只导出技能与参考资料。工具见 [DSH 适配器](#可选的-dsh-原生适配器) |

## 注册 UE4.27 MCP 服务

按[注册指南](docs/mcp.md#注册服务)设置 `UE427_ROOT`，用[离线发现](docs/mcp.md#离线使用)验证连接。访问 Editor 需开启 `UE427_IPC=1`，加载和写入还需[逐步确认](docs/mcp.md#连接-editor-与确认操作)。

## 可选的 DSH 原生适配器

运行 `npm run build:dsh`，在 DSH 添加 `adapters/dsh/build`。[适配器](adapters/dsh/README.md)在会话工作目录或其祖先目录发现 `.uproject` 时启用八个工具，操作由宿主审批。同一会话避免重复注册 MCP。安装适配器不会部署 Editor 原生桥。

## 手动命令

直接输入命令和任务，例如 `/swarm 核实月报的原始记录、统计口径和计算公式`。Codex 使用 `$swarm`。

| 命令 | 适合什么时候用 |
| --- | --- |
| [/swarm](skills/pstack/swarm/SKILL.md) | 分头调查、复核与汇总 |
| [/how](skills/pstack/how/SKILL.md) | 追踪数据和调用路径 |
| [/why](skills/pstack/why/SKILL.md) | 追溯决策依据和回归引入点 |
| [/architect](skills/pstack/architect/SKILL.md) | 比较设计，划分模块和接口 |
| [/tdd](skills/pstack/tdd/SKILL.md) | 用失败测试复现、修复和复验 |
| [/benchmark-checklist](skills/pstack/benchmark-checklist/SKILL.md) | 核对工作量、测量条件和收益 |
| [/typescript-best-practices](skills/pstack/typescript-best-practices/SKILL.md) | 检查输入、组件状态和类型收窄 |

七项命令改编自 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills)，保留 [MIT 许可](LICENSE)。使用时无需上游仓库。

## 专项工作流 · UE4.27

宿主按任务匹配工作流。实时操作先握手核对项目、引擎版本和原生桥。

- [ue427-develop](skills/ue427/ue427-develop/SKILL.md) 读取资产，编辑并验证蓝图、UMG、数据、材质和 Actor。
- [ue427-system-change](skills/ue427/ue427-system-change/SKILL.md) 拆分 Runtime 模块，迁移网络与反射契约。
- [ue427-diagnose](skills/ue427/ue427-diagnose/SKILL.md) 定位运行时故障，核验[性能证据](skills/ue427/ue427-diagnose/references/performance.md)。
- [ue427-build-package](skills/ue427/ue427-build-package/SKILL.md) 定位 UHT、UBT、Cook、UAT 和 Gradle 首错。
- [ue427-bridge](skills/ue427/ue427-bridge/SKILL.md) 检查、预检、准备和部署原生桥。

反射、GC、模块和版本差异见 [UE4.27 参考](docs/workflows/ue427-reference.md)。可直接运行的编辑器辅助模块和终端脚本见 [UE4.27 独立工具](docs/workflows/ue427-toolkit.md)。

## 验证入口

[CI](.github/workflows/check.yml) 在 Windows 上运行 `npm run check`（类型、约束、读取覆盖和测试）、`npm run check:package`（解包验证）及独立工具的 [Python 回归](docs/workflows/ue427-toolkit.md#源码仓库回归)。[安装版 DSH 验证](scripts/test-runtime.mjs)依赖 `DSH_INSTALL_DIR`，读取桌面归档还需 `DSH_NODE_EXECUTABLE`。

[工具基准](scripts/benchmark-ue427.mjs)用 `npm run bench:ue`。对照另一份源码可运行 `npm run bench:ue -- C:/baseline`。测试使用内存回执和目录，计时不含 Editor。更多命令见 [npm 脚本](package.json)。
