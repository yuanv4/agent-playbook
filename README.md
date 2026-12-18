# 个人工作手册 · 技能库与 UE4.27 MCP 服务

[技能库](#技能库) · [UE4.27 MCP 服务](#构建与注册-ue427-mcp-服务) · [UE 独立工具](docs/workflows/ue427-toolkit.md) · [编辑预检](docs/mcp.md#查编辑参数和预检请求) · [大蓝图续读](docs/mcp.md#分段读取大型蓝图) · [验证入口](#验证入口)

本仓库统一维护个人 Agent Skills 与本地 UE4.27 stdio MCP 服务，不依赖任何特定宿主插件适配层。技能源码即分发物，直接通过 Magpie 等工具同步给 DSH、Codex、Claude Code、Antigravity 等全部 Agent；UE4.27 实时与离线工具统一经 `dist/mcp` 提供。

## 构建与注册 UE4.27 MCP 服务

在仓库根安装依赖（CI 使用 pnpm 10）。运行时需 Node.js 22.19+（22 系列）或 24+。

| 产出物 | 说明 | 源码 |
| --- | --- | --- |
| `skills/` | [自包含技能源码库](skills/README.md)（直接由 Magpie 订阅，无需导出） | [技能清单与解析](skills/catalog.mjs) |
| `dist/mcp` | [UE4.27 stdio MCP 服务](mcp/README.md) | [入口](mcp/server.mjs) · [执行器](mcp/ue427/) · [共享核心](src/) · [原生桥](native/UE427EditorBridge/) |

```powershell
pnpm install --frozen-lockfile
npm run build
npm pack ./dist/mcp --ignore-scripts
```

按[注册指南](docs/mcp.md#注册服务)在 Magpie 或宿主配置 `node` 与 `dist/mcp/bin/server.mjs` 的绝对路径，设置 `UE427_ROOT`，用[离线发现](docs/mcp.md#离线使用)验证连接。访问 Editor 需显式开启 `UE427_IPC=1`，加载和写入还需[逐步确认](docs/mcp.md#连接-editor-与确认操作)。

## 技能库

全部技能位于 `skills/<category>/<skill-name>/`，目录内自包含，可按单技能路径独立订阅。完整说明见 [技能库索引](skills/README.md)。

### 通用手动命令（`skills/general/`）

直接输入命令和任务（如 `/swarm ...`，Codex 使用 `$swarm`）；已静态附带 `agents/openai.yaml` 禁止模型隐式调用。

| 命令 | 适合什么时候用 |
| --- | --- |
| [/swarm](skills/general/swarm/SKILL.md) | 分头调查、复核与汇总 |
| [/how](skills/general/how/SKILL.md) | 追踪数据和调用路径 |
| [/why](skills/general/why/SKILL.md) | 追溯决策依据和回归引入点 |
| [/architect](skills/general/architect/SKILL.md) | 比较设计，划分模块和接口 |
| [/tdd](skills/general/tdd/SKILL.md) | 用失败测试复现、修复和复验 |
| [/benchmark-checklist](skills/general/benchmark-checklist/SKILL.md) | 核对工作量、测量条件和收益 |
| [/typescript-best-practices](skills/general/typescript-best-practices/SKILL.md) | 检查输入、组件状态和类型收窄 |

七项命令改编自 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills)，保留 [MIT 许可](LICENSE)。使用时无需上游仓库。

### 通用工作流（`skills/workflows/`）

- [doc-ablation](skills/workflows/doc-ablation/SKILL.md) 精简 Agent 指令文档、规则下沉与隔离消融评估。
- [doc-gardening](skills/workflows/doc-gardening/SKILL.md) 巡检仓库文档结构、导航与断链修复。
- [file-hygiene](skills/workflows/file-hygiene/SKILL.md) 临时文件隔离与工作区洁净规范。

### UE4.27 专项工作流（`skills/ue427/`）

- [ue427-mcp](skills/ue427/ue427-mcp/SKILL.md) 注册、自检与排查本地 UE4.27 stdio MCP 服务。
- [ue427-develop](skills/ue427/ue427-develop/SKILL.md) 读取资产，编辑并验证蓝图、UMG、数据、材质和 Actor。
- [ue427-system-change](skills/ue427/ue427-system-change/SKILL.md) 拆分 Runtime 模块，迁移网络与反射契约。
- [ue427-diagnose](skills/ue427/ue427-diagnose/SKILL.md) 定位运行时故障，核验[性能证据](skills/ue427/ue427-diagnose/references/performance.md)。
- [ue427-build-package](skills/ue427/ue427-build-package/SKILL.md) 定位 UHT、UBT、Cook、UAT 和 Gradle 首错。
- [ue427-bridge](skills/ue427/ue427-bridge/SKILL.md) 检查、预检、准备和部署原生桥。

仓库级版本事实见 [UE4.27 参考](docs/workflows/ue427-reference.md)，独立辅助脚本见 [UE4.27 独立工具](docs/workflows/ue427-toolkit.md)。

### DSH 专属命令与领域技能（`skills/dsh/`、`skills/domain/`）

- [dsh-grill-me](skills/dsh/dsh-grill-me/SKILL.md) 通过 DSH 问题卡片追问需求与澄清设计。
- [dsh-handoff](skills/dsh/dsh-handoff/SKILL.md) 生成会话交接文档与续作提示词。
- [harmonyos-screen-events](skills/domain/harmonyos-screen-events/SKILL.md) 为 Cocos2d-x Lua 游戏补齐 HarmonyOS 熄屏/亮屏事件链。
- [ops-compose](skills/domain/ops-compose/SKILL.md) Synology NAS 与 cloud host（Dockhand）Docker Compose 个人服务运维。

## 验证入口

[CI](.github/workflows/check.yml) 在 Windows 上运行 `npm run check`（约束检查、读取覆盖与单元测试）、`npm run check:package`（MCP 打包解包与 stdio 验证）及独立工具的 [Python 回归](docs/workflows/ue427-toolkit.md#源码仓库回归)。

[工具基准](scripts/benchmark-ue427.mjs)用 `npm run bench:ue`。对照另一份源码可运行 `npm run bench:ue -- C:/baseline`。测试使用内存回执和目录，计时不含 Editor。更多命令见 [npm 脚本](package.json)。
