# 个人工作手册 · DSH Playbook

把你在实际工作中反复用到的做法留给下一次。用 `/playbook` 复盘刚完成的任务，把有效的步骤写进角色指令。多个角色都要用到的方法，可以整理成独立技能。

## 从一次纠正开始

比如整理会议纪要时，你把一句「争取下周上线」从行动清单挪回了待议事项。以后遇到类似表述，希望助手也这样处理。

1. 在当前对话中输入 `/playbook 把这次区分建议和承诺的做法整理成简短的会议纪要指令`。
2. 检查草稿，留下自己认可的部分。命令默认只回复文本，不会自动改写角色、保存对话或发布内容。
3. 在 DSH 的「插件 → 个人工作手册」里新建角色，名称填「会议纪要整理」，ID 填 `meeting-notes`。把下面这样的做法贴入「指令」，点击「保存更改」。

   > 依据原始记录分列已确认的决定和待讨论的建议。只把明确承诺的行动列入清单，负责人或期限缺失时写「待确认」。交付前逐条回查原文。

4. 下次提供会议记录后，告诉助手「请用 `meeting-notes` 角色整理这份记录」，并将本次材料放进委派任务。

同样的方法也可以用来整理调研资料、核对月报口径，或记录一次故障排查中真正有用的检查。再次使用时发现例外，就把适用条件补到原指令中。

## 安装与升级

安装开发依赖并运行 `npm run build`，然后在 DSH「插件 → 添加插件」选择仓库根目录。插件的安装包名是 `dsh-playbook`，本地目录名可自定。

从 `dsh-pstack` 升级时，先移除旧的本地插件链接，再把更新后的目录添加为「个人工作手册」。两个包注册相同的角色工具，请只启用一个。独立的「UE4.27 资产读取」也可停用，相关功能已随本包提供。

保存的角色继续使用 `$DSH_HOME/agent-router.json`。首次使用时若只有 `$DSH_HOME/pstack-dsh.json`，会只读导入并保留原文件、模型顺序与推理档位。导入时角色 ID 统一为小写，连续分隔符改为连字符，同名冲突会阻止覆盖。旧格式导入时会补齐缺少的默认角色。已经保存为新格式的角色列表保持原样。

## 角色与技能

角色说明「这类工作由谁做、怎样交付」。为角色填写职责和指令，按需要添加模型、推理档位和技能。模型列表为空时继承当前对话。新安装默认提供资料整理、代码调查、功能开发、独立评审、界面设计、性能分析和两个 UE 专项角色。

技能适合在多处使用，或需要随项目一起维护的做法。角色页可以按名称或描述搜索，点「仅可绑定」查看能随角色加载的技能。输入 `/` 查看手动命令。

例如，启用了项目文件系统技能提供方后，可将下面的内容放到 `.agents/skills/source-check/SKILL.md`，供调研和编辑角色共用。

```markdown
---
name: source-check
description: 核对摘要中引用的结论、数字和适用范围。
---

回到原始材料，逐条核对数字的单位、时间范围与统计口径。
列出出处和无法确认的内容。口径不同时，先说明差异再比较。
```

把 `source-check` 添加到相应角色并保存。委派前会按发起者的项目和权限检查技能，子代理按配置顺序加载。缺失的技能和仅限手动调用的命令不能随角色加载。角色指令不会扩大代理权限。

## 手动命令

在聊天中直接输入命令和任务，例如 `/swarm 分别核实月报的原始记录、统计口径和计算公式`。

| 命令 | 适合什么时候用 |
| --- | --- |
| [/playbook](skills/playbook/SKILL.md) | 任务结束时，提炼下次能复用的步骤、例外和检查方法 |
| [/swarm](workflows/pstack/swarm/SKILL.md) | 分头调查多份材料，复核依据并汇总结论 |
| [/how](workflows/pstack/how/SKILL.md) | 追踪一次操作背后的数据和调用路径 |
| [/why](workflows/pstack/why/SKILL.md) | 从历史记录还原决策依据和回归引入点 |
| [/architect](workflows/pstack/architect/SKILL.md) | 比较系统设计，划分模块职责和接口 |
| [/tdd](workflows/pstack/tdd/SKILL.md) | 用失败的行为测试复现缺陷，再修复和复验 |
| [/benchmark-checklist](workflows/pstack/benchmark-checklist/SKILL.md) | 核对性能对比的工作量、测量条件和实际收益 |
| [/typescript-best-practices](workflows/pstack/typescript-best-practices/SKILL.md) | 检查 TypeScript 的外部输入、组件状态和类型收窄 |

个人命令 `/playbook` 独立存放在 `skills/playbook/`。`workflows/pstack/` 下的七项命令改编自 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills)，按 DSH 的委派方式做了中文适配，保留 [MIT 许可](LICENSE)。运行时无需上游仓库。

## 委派与保存

- `role_list` 返回当前可用的角色 ID、职责、模型顺序和技能。
- `role_spawn` 每次只创建一个子代理。按顺序检查模型与推理档位，首个通过检查的候选生效。`route_index` 从 0 开始，显式指定后只检查这一项。已开始的任务不会因调用失败而自动重复执行。模型在目录中可用并不保证账户有额度。
- `name` 用于团队协作。默认后台启动。传 `run_in_background: false` 可等待结果。`role_interrupt` 按名称或会话 ID 请求中断。
- 模型清单按供应商和模型共用 30 秒缓存。收到宿主的适配器或模型变更事件时清空。页面的「刷新模型与技能」会重新请求目录，保留表单草稿。
- 插件保留 DSH 原有工具、代理预设和授权机制。它不要求使用固定角色分工，不向所有会话写入统一工作规则。
- 设置写入使用文件锁、版本校验和原子替换。遇到并发修改，页面保留草稿。同步后再次保存会用本地草稿替换整个最新配置。

## 专项工作流 · UE4.27

`workflows/ue427/` 存放以下五项可绑定技能。在角色页搜索 `ue427` 即可找到它们。若旧的独立包先加载，本包保留它注册的 UE 工具以避免重复。
在含有 `.uproject` 的目录或其子目录中工作，宿主按代理工作区显示 8 个 UE 工具。切换目录时重新检测。同目录内的项目标记检测结果最多缓存一秒。工具权限取决于宿主审批，角色指令无法替代对编译、部署、写入或保存的授权。插件安装不会自动部署原生桥。

- [ue427-develop](workflows/ue427/ue427-develop/SKILL.md) 用于日常 UE4.27 资产读取、蓝图/UMG/数据/材质/Actor 编辑与验证闭环
- [ue427-system-change](workflows/ue427/ue427-system-change/SKILL.md) 用于 Runtime 模块拆分、系统边界与网络/反射契约迁移
- [ue427-diagnose](workflows/ue427/ue427-diagnose/SKILL.md) 用于运行时故障定位与离线性能证据核验（含 [performance.md](workflows/ue427/ue427-diagnose/references/performance.md)）
- [ue427-build-package](workflows/ue427/ue427-build-package/SKILL.md) 用于 UHT、UBT、Cook、UAT、Gradle 打包首错定位
- [ue427-bridge](workflows/ue427/ue427-bridge/SKILL.md) 用于原生桥接检查、预检、构建准备与部署
- [ue427-reference.md](docs/workflows/ue427-reference.md) 用于 UE4.27 反射、GC、模块与版本事实

## 验证

- `npm run check` 检查类型、构建、原生与文档约束、角色行为以及 UE 测试。
- `npm run check:package` 解压真实 npm 包并核对公开入口、客户端语法、查询生成与技能。设置 `DSH_INSTALL_DIR` 后会额外使用已安装的 DSH 服务验证工具、技能、保存和卸载重载。桌面版借助 `DSH_NODE_EXECUTABLE` 读取 Electron 归档。
- `npm run test:skills:host -- --slash playbook` 使用隔离的内存会话验证用户指令注入。
- `npm run benchmark` 运行当前实现。`npm run benchmark -- <旧版工作目录>` 可与旧版对照。旧版目录应含提交 `1d29bb7` 的源文件且能解析开发依赖。结果区分首次调用、连续调用和配置及模型数据准备，模拟模型服务并在子代理激活边界停止。
- `npm run check:read`、`npm run check:query` 和 `npm run check:analysis-recipes` 核对 UE 离线读取和查询。

UE 工具、读取配方、查询白名单与离线证据分别以 [工具声明](src/core/tools.js)、[读取注册表](src/reading/registry.mjs)、[查询策略](src/query/policy.mjs)和[性能证据](src/performance-evidence.mjs)为准。
