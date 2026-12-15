# 个人工作手册 · 工作流与 UE4.27 工具

七项通用工作流用于调查、设计、测试和复核。五项 UE4.27 工作流覆盖开发、系统变更、诊断、打包和桥接维护。模型选择、并发额度和子代理由宿主负责。缺少并行能力时按相同清单顺序执行，注明未独立复核。

## 构建

默认构建生成两个可独立解包的产物。构建后的包只需 Node.js 22.19+（22 系列）或 24+ 即可运行。

| 产物 | 用途 | 源码 |
| --- | --- | --- |
| `dist/skills` | 技能库，向宿主导出技能与参考资料 | [skills](skills/) |
| `dist/mcp` | Codex、Claude Code、Antigravity 共用的 UE4.27 stdio 服务 | [服务入口](mcp/server.mjs) · [UE 执行器](mcp/ue427/) |

技能名称和触发策略见 [技能清单](skills/catalog.mjs)。UE 核心及原生桥源码分别在 [src](src/) 和 [native](native/)。

```powershell
pnpm install --frozen-lockfile
npm run build
npm pack ./dist/skills ./dist/mcp --ignore-scripts
```

## 导出技能

在仓库根目录或 `dist/skills` 解包后的根目录运行导出脚本。目标目录尚未存在，父目录须存在。脚本将技能与引用资料写入目标目录。

```powershell
node skills/export.mjs codex ./codex-workflows all
node skills/export.mjs claude ./claude-workflows ue427
node skills/export.mjs antigravity ./antigravity-workflows general
```

最后一个参数可选 `all`（默认）、`ue427` 或 `general`。七项通用技能供手动调用，五项 UE 工作流允许宿主匹配。UE 组还带 [ue427-mcp](skills/ue427-mcp/SKILL.md) 接入指南。导出内容为技能和参考资料，保留整个目录结构并在宿主中加载项目技能。

| 宿主参数 | 项目发现目录 | 显式调用和匹配 |
| --- | --- | --- |
| `codex` | `.agents/skills` | `$how`，通用技能通过 `allow_implicit_invocation: false` 禁止隐式触发。 [Codex 技能文档](https://learn.chatgpt.com/docs/build-skills) |
| `claude` | `.claude/skills` | `/how`，通用技能使用 `disable-model-invocation`。 [Claude Code 技能文档](https://code.claude.com/docs/en/skills) |
| `antigravity` | `.agents/skills` | 保留手动标记，触发行为以客户端为准。 [Antigravity 技能文档](https://antigravity.google/docs/skills/) |

## 注册 UE4.27 MCP 服务

构建后，宿主用 `node` 启动 `dist/mcp/bin/server.mjs` 的绝对路径。使用 `dist/mcp` 归档时，指定解包目录内 `bin/server.mjs` 的绝对路径。服务通过 stdio 通信，设置 `UE427_ROOT` 为绝对项目工作目录。需要连接 Editor 时设置 `UE427_IPC=1`，需要加载或写入时还须由支持 MCP 表单的宿主逐步确认。 [MCP 注册与工具指南](docs/mcp.md)

## 可选的 DSH 原生适配器

运行 `npm run build:dsh` 后，在 DSH 添加 `adapters/dsh/build` 以加载原生适配器。DSH 按代理工作区检测 `.uproject` 并提供八个原生 UE 工具，通过宿主审批控制操作权限。为同一个 DSH 会话选用原生入口即可，避免重复注册 MCP 工具。适配器安装与 Editor 原生桥部署是两项操作。 [DSH 适配源码](adapters/dsh/)

## 手动命令

在聊天中直接输入命令和任务，例如 `/swarm 分别核实月报的原始记录、统计口径和计算公式`。

| 命令 | 适合什么时候用 |
| --- | --- |
| [/swarm](skills/pstack/swarm/SKILL.md) | 分头调查多份材料，复核依据并汇总结论 |
| [/how](skills/pstack/how/SKILL.md) | 追踪一次操作背后的数据和调用路径 |
| [/why](skills/pstack/why/SKILL.md) | 从历史记录还原决策依据和回归引入点 |
| [/architect](skills/pstack/architect/SKILL.md) | 比较系统设计，划分模块职责和接口 |
| [/tdd](skills/pstack/tdd/SKILL.md) | 用失败的行为测试复现缺陷，再修复和复验 |
| [/benchmark-checklist](skills/pstack/benchmark-checklist/SKILL.md) | 核对性能对比的工作量、测量条件和实际收益 |
| [/typescript-best-practices](skills/pstack/typescript-best-practices/SKILL.md) | 检查 TypeScript 的外部输入、组件状态和类型收窄 |

七项命令改编自 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills)，保留 [MIT 许可](LICENSE)。使用时无需上游仓库。

## 专项工作流 · UE4.27

以下技能可由宿主按任务匹配。实时工作流通过 Editor 握手核对项目、引擎版本和原生桥。

- [ue427-develop](skills/ue427/ue427-develop/SKILL.md) 用于日常 UE4.27 资产读取、蓝图/UMG/数据/材质/Actor 编辑与验证闭环
- [ue427-system-change](skills/ue427/ue427-system-change/SKILL.md) 用于 Runtime 模块拆分、系统边界与网络/反射契约迁移
- [ue427-diagnose](skills/ue427/ue427-diagnose/SKILL.md) 用于运行时故障定位与离线性能证据核验（含 [performance.md](skills/ue427/ue427-diagnose/references/performance.md)）
- [ue427-build-package](skills/ue427/ue427-build-package/SKILL.md) 用于 UHT、UBT、Cook、UAT、Gradle 打包首错定位
- [ue427-bridge](skills/ue427/ue427-bridge/SKILL.md) 用于原生桥接检查、预检、构建准备与部署
- [ue427-reference.md](docs/workflows/ue427-reference.md) 用于 UE4.27 反射、GC、模块与版本事实

## 验证入口

本地与 CI 共用 [npm 脚本](package.json)。运行 `npm run check:package` 时，设置 `DSH_INSTALL_DIR` 才会验证安装版 DSH 的加载与卸载。桌面归档还需 `DSH_NODE_EXECUTABLE`。
