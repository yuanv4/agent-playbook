# 个人工作手册 · 工作流与 UE4.27 工具

七项通用工作流用于调查、设计、测试和复核。五项 UE4.27 工作流覆盖开发、系统变更、诊断、打包和桥接维护。模型选择、并发额度和子代理由宿主负责。缺少并行能力时按相同清单顺序执行，注明未独立复核。

## 独立使用 UE 命令行

仓库和解包目录可直接用 Node.js 启动，无需安装 DSH 或开发依赖。先从不访问项目和 Editor 的命令开始。

```powershell
node src/cli/ue427.mjs --version
node src/cli/ue427.mjs --help
node src/cli/ue427.mjs schema read
node src/cli/ue427.mjs read discover
```

需要 Windows 命令入口时，在仓库用 `npm pack --ignore-scripts --pack-destination <现有输出目录>` 生成本地归档。在独立的空目录中安装归档后即可调用。

```powershell
npm install --offline --ignore-scripts --no-save --no-package-lock C:\Packages\dsh-playbook-1.0.0.tgz
.\node_modules\.bin\ue427.cmd schema read
.\node_modules\.bin\ue427.cmd read discover
```

[CLI 使用指南](docs/cli.md) 列出 8 个 UE 工具的命令映射、离线证据、查询清单、项目选择、权限与退出码。实时操作要求项目中已有可用的原生桥。`--ipc` 只授权查询通信，加载、编辑、编译、保存等需人工逐步确认，非交互环境拒绝执行。

## 独立使用工作流

在仓库或解包目录运行以下命令。目标是一个尚不存在的目录，命令不会更新已有项目或个人设置。使用独立导出脚本只需要 Node.js。

```powershell
node scripts/export-skills.mjs codex .\my-workflows general
node scripts/export-skills.mjs claude .\ue-workflows ue427
```

最后一个参数可选 `general`、`ue427` 或 `all`（默认）。工作流正文只有一份。通用包无需 DSH、Editor 或命令行工具。UE 包使用相对链接访问共享参考及离线性能分析模块，请保留整个导出目录结构。

| 宿主参数 | 项目发现目录 | 显式调用和匹配 |
| --- | --- | --- |
| `dsh` | `.agents/skills` | 启用文件系统提供方时可输入 `/how`，也可通过插件提供相同技能，避免重复安装 |
| `codex` | `.agents/skills` | `$how`，通用技能使用 [Codex 调用策略](https://github.com/openai/codex/blob/main/codex-rs/skills/src/assets/samples/skill-creator/references/openai_yaml.md) 禁止隐式触发 |
| `claude` | `.claude/skills` | `/how`，[Claude Code 手动限制](https://code.claude.com/docs/en/skills) 使用 `disable-model-invocation` |
| `antigravity` | `.agents/skills` | 保留手动标记，独立技能的触发行为以[目标客户端](https://antigravity.google/docs/skills/)为准 |

DSH 插件和导出脚本共用[工作流清单](src/workflows.mjs)。七项通用工作流只供手动调用，五项 UE 技能允许宿主匹配。内置技能的名称或触发设置与清单不符时，插件跳过该项，导出脚本在写入前报错。

## DSH 插件

使用 Node.js 22.19+（22 系列）或 24+，用 pnpm 安装开发依赖并运行 `npm run build`。在 DSH 中添加仓库根目录即可使用 `dsh-playbook`。若独立 UE 包已先加载，本包保留其工具以免重复注册。

本次升级移除了角色路由、模型配置、设置页面及相关 HTTP 接口。旧角色文件不再读取、导入或写入。`/playbook` 复盘暂缓，旧稿仅在仓库归档。

## 手动命令

在聊天中直接输入命令和任务，例如 `/swarm 分别核实月报的原始记录、统计口径和计算公式`。

| 命令 | 适合什么时候用 |
| --- | --- |
| [/swarm](workflows/pstack/swarm/SKILL.md) | 分头调查多份材料，复核依据并汇总结论 |
| [/how](workflows/pstack/how/SKILL.md) | 追踪一次操作背后的数据和调用路径 |
| [/why](workflows/pstack/why/SKILL.md) | 从历史记录还原决策依据和回归引入点 |
| [/architect](workflows/pstack/architect/SKILL.md) | 比较系统设计，划分模块职责和接口 |
| [/tdd](workflows/pstack/tdd/SKILL.md) | 用失败的行为测试复现缺陷，再修复和复验 |
| [/benchmark-checklist](workflows/pstack/benchmark-checklist/SKILL.md) | 核对性能对比的工作量、测量条件和实际收益 |
| [/typescript-best-practices](workflows/pstack/typescript-best-practices/SKILL.md) | 检查 TypeScript 的外部输入、组件状态和类型收窄 |

七项命令改编自 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills)，保留 [MIT 许可](LICENSE)。使用时无需上游仓库。

## 专项工作流 · UE4.27

以下技能可由宿主按任务匹配。DSH 按代理工作区显示 8 个 UE 工具，要求当前目录或上级目录有 `.uproject`，同一目录的检测结果最多缓存一秒。项目标记不能证明引擎版本。宿主审批控制操作权限，插件安装不会自动部署原生桥。

- [ue427-develop](workflows/ue427/ue427-develop/SKILL.md) 用于日常 UE4.27 资产读取、蓝图/UMG/数据/材质/Actor 编辑与验证闭环
- [ue427-system-change](workflows/ue427/ue427-system-change/SKILL.md) 用于 Runtime 模块拆分、系统边界与网络/反射契约迁移
- [ue427-diagnose](workflows/ue427/ue427-diagnose/SKILL.md) 用于运行时故障定位与离线性能证据核验（含 [performance.md](workflows/ue427/ue427-diagnose/references/performance.md)）
- [ue427-build-package](workflows/ue427/ue427-build-package/SKILL.md) 用于 UHT、UBT、Cook、UAT、Gradle 打包首错定位
- [ue427-bridge](workflows/ue427/ue427-bridge/SKILL.md) 用于原生桥接检查、预检、构建准备与部署
- [ue427-reference.md](docs/workflows/ue427-reference.md) 用于 UE4.27 反射、GC、模块与版本事实

## 验证范围

四种宿主的隔离目录均核对了 12 项技能的原始字节、名称、触发元数据、相对链接和许可。通用组可单独导出。UE 组附带命令指南，技能正文中的 DSH 工具名保持原样。

| 宿主 | 发现及显式调用的证据 | 未验证部分 |
| --- | --- | --- |
| DSH Desktop 0.3.0-rc.2 | 安装版服务加载插件和独立导出目录。内存会话与模拟代理验证了 7 项手动命令的正文注入和调用限制、5 项 UE 技能对模型可见、按项目启用工具及卸载重载 | GUI 操作、真实模型自动选择、通过代理执行 CLI |
| Claude Code 2.1.347 | 隔离 `--bare` 仅设工作目录时未发现项目技能。显式 `--add-dir` 后发现 12 项技能和 12 项斜杠命令，`/how` 正文注入，普通输入未注入 | 使用本机回环模拟模型，工具已禁用。未验证真实模型自动匹配或运行命令 |
| Codex | 已验证项目目录和 7 项通用技能的 `allow_implicit_invocation: false` | 未发现可用客户端，显式调用、自动匹配及命令执行待验 |
| Antigravity Desktop 2.40.1 | 已核对桌面程序版本和导出布局，未找到独立 `agy` 命令 | 未启用个人桌面会话，技能发现、显式调用、手动限制、自动匹配及命令执行待验 |

Windows 纯 Node 和 npm 命令入口已独立运行。模拟 Editor 验证会话、清单、超时回查、分阶段授权和并发互斥。四端都没有真实 Editor 验收。后续在单独获准的测试项目中使用同一案例，先核对版本、项目、桥状态和结构读取，验证清单缺失时的诊断，再获准做最小可逆修改，核对未自动保存，单独获准保存并读回。记录实际调用的是 CLI 还是 DSH 工具。

## 验证入口

本地与 CI 共用 [npm 脚本](package.json)。运行 `npm run check:package` 时，设置 `DSH_INSTALL_DIR` 才会验证安装版 DSH 的加载与卸载。桌面归档还需 `DSH_NODE_EXECUTABLE`。
