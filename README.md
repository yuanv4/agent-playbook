# 游戏开发工作流

在 DSH 的「插件 → 游戏开发工作流」中维护角色。一个角色包含职责、指令、模型候选和按顺序加载的技能。UE4.27 资产、构建与诊断工具共用这一个插件。UnLua 和 Cocos 项目也可以直接使用角色、模型与项目技能。

## 首次使用

1. 在本仓库安装开发依赖并执行 `npm run build`。在 DSH「插件 → 添加插件」选择仓库根目录。已通过本地目录链接安装的用户可直接使用原来的插件条目。
2. 如果同时启用了旧的「UE4.27 资产读取」，在切换时停用独立插件，重新加载合并插件。旧包先加载时，合并包会保留旧包注册的 UE 工具，避免重复。只需保留一个启用的 UE 提供方。
3. 打开「游戏开发工作流」。选中角色或点击「新建角色」，填写名称和稳定的角色 ID。添加模型后可挑选推理档位，用上下箭头排序。清空模型会继承当前对话。
4. 按名称搜索技能，或用 UE4.27 筛选。项目专用技能可直接输入名称。点击「保存更改」，设置从下次委派开始生效。
5. 在新会话输入「用 `role_list` 查看角色，再让 `explorer` 只读追踪背包刷新链路」。子代理会收到该角色的指令与本次任务。

## 角色与委派

- `role_list` 列出 ID、职责、模型顺序和技能。默认包含代码调查、功能开发、独立评审、界面设计、性能分析、UE 开发与 UE 诊断。
- `role_spawn` 每次只创建一个子代理。按顺序检查模型与推理档位，首个通过检查的候选生效。`route_index` 从 0 开始，显式指定后只检查这一项。已开始的任务不会因调用失败而自动重复执行。模型在目录中可用并不保证账户有额度。
- `name` 用于团队协作。默认后台启动。传 `run_in_background: false` 可等待结果。`role_interrupt` 按名称或会话 ID 请求中断。
- 模型清单按供应商和模型共用 30 秒缓存。收到宿主的适配器或模型变更事件时清空。页面的「刷新模型与技能」会重新请求目录，保留表单草稿。
- 插件保留 DSH 原有工具、代理预设和授权机制。它不要求使用固定角色分工，不向所有会话写入统一工作规则。

```js
const roles = await tools.role_list({})
const role = roles.find(item => item.id === 'ue-diagnose')
if (role) inspect(await tools.role_spawn({
  role: role.id, description: '排查关卡切换卡顿',
  prompt: '只读分析已有日志，列出有证据的原因和待验证项。不要运行编辑器。',
}))
```

## 工作流技能

通用工作流与 UE4.27 技能都在根目录 [skills](skills/)。本包从 [backnotprop/pstack 的固定版本](https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills) 中选取以下七项，按 DSH 角色路由和游戏项目的使用场景做了中文适配。上游采用 [MIT 许可](LICENSE)。

| 命令 | 选用建议 | 适用场景 |
| --- | --- | --- |
| [/how](skills/how/SKILL.md) | 必选 | 追踪现有系统的入口、状态归属与运行链路 |
| [/why](skills/why/SKILL.md) | 必选 | 查找历史设计原因、决策记录和回归引入点 |
| [/tdd](skills/tdd/SKILL.md) | 必选 | 用低成本回归用例复现并修复缺陷 |
| [/benchmark-checklist](skills/benchmark-checklist/SKILL.md) | 必选 | 核对性能瓶颈、测量条件和实际收益 |
| [/architect](skills/architect/SKILL.md) | 推荐 | 设计新系统，划分模块职责和接口 |
| [/typescript-best-practices](skills/typescript-best-practices/SKILL.md) | 推荐 | 检查 Cocos 项目的 TypeScript 类型、组件状态和输入边界 |
| [/swarm](skills/swarm/SKILL.md) | 手动 | 将大范围调查分给多个角色，核实证据并汇总 |

“必选”和“推荐”表示选用优先级。七项均保留上游的手动触发方式，无需开启全局模式。在聊天中输入 `/how 背包数据如何从 UnLua 刷新到 UMG`，或输入 `/swarm 只读调查场景切换后仍在执行的回调`。需要协作时使用 `role_list` 和 `role_spawn`，按你的角色和模型顺序派工。

角色页的技能搜索框中输入 `/` 可查看手动命令。只有可由模型加载的技能才能勾选并绑定角色，五项 UE4.27 技能仍支持绑定。

想添加项目工作流，在 DSH 已启用的技能目录下创建一个以技能名命名的子目录，放入 `SKILL.md`。在项目目录启用了 DSH 文件系统技能提供方时，可使用 `.agents/skills/lua-review/SKILL.md`。

```markdown
---
name: lua-review
description: 检查 UnLua 界面代码的生命周期与事件解绑。
---

只读追踪绑定和释放路径。给出关联文件、可复现问题与最小验证步骤。
```

在角色中添加 `lua-review` 并保存。派工前会在发起者的项目与权限范围内核对技能，随后要求子代理使用原生 `skill` 工具按顺序加载正文。缺失或标为 `disable-model-invocation: true` 的技能无法自动委派。子代理收到加载指令后仍受自身权限限制。

## 配置迁移

插件沿用安装包 ID `dsh-pstack`，避免原有本地链接和配置入口失效。运行时无上游技能树、生成器或预设依赖。初次使用时只读导入 `$DSH_HOME/pstack-dsh.json`，角色 ID 统一为小写，连续的分隔符转换为连字符。保留模型顺序和推理档位。遇到同名冲突时拒绝覆盖。

首次保存后使用 `$DSH_HOME/agent-router.json`，旧文件保留。设置写入带文件锁、版本校验和原子替换。遇到并发修改，页面保留草稿。同步前先确认是否需要保留其他人的改动。同步后再次保存会用本地草稿替换整个最新配置。

## UE4.27 开发

在含有 `.uproject` 的目录或其子目录中工作，宿主按代理工作区显示 8 个 UE 工具。切换目录时重新检测。同目录内的项目标记检测结果最多缓存一秒。工具权限取决于宿主审批，角色指令无法替代对编译、部署、写入或保存的授权。插件安装不会自动部署原生桥。

- [ue427-develop](skills/ue427-develop/SKILL.md) 用于日常 UE4.27 资产读取、蓝图/UMG/数据/材质/Actor 编辑与验证闭环
- [ue427-system-change](skills/ue427-system-change/SKILL.md) 用于Runtime 模块拆分、系统边界与网络/反射契约迁移
- [ue427-diagnose](skills/ue427-diagnose/SKILL.md) 用于运行时故障定位与离线性能证据核验（含 [performance.md](skills/ue427-diagnose/references/performance.md)）
- [ue427-build-package](skills/ue427-build-package/SKILL.md) 用于UHT、UBT、Cook、UAT、Gradle 打包首错定位
- [ue427-bridge](skills/ue427-bridge/SKILL.md) 用于原生桥接检查、预检、构建准备与部署
- [ue427-reference.md](docs/workflows/ue427-reference.md) 用于UE4.27 反射、GC、模块与版本事实

## 验证

- `npm run check` 检查类型、构建、原生与文档约束、角色行为以及 UE 测试。
- `npm run check:package` 解压真实 npm 包并核对公开入口、客户端语法、查询生成与技能。设置 `DSH_INSTALL_DIR` 后会额外使用已安装的 DSH 服务验证工具、技能、保存和卸载重载。桌面版借助 `DSH_NODE_EXECUTABLE` 读取 Electron 归档。
- `npm run test:skills:host -- --slash how` 使用隔离的内存会话验证用户指令注入。
- `npm run benchmark` 运行当前实现。`npm run benchmark -- <旧版工作目录>` 可与旧版对照。旧版目录应含提交 `1d29bb7` 的源文件且能解析开发依赖。结果区分首次调用、连续调用和配置及模型数据准备，模拟模型服务并在子代理激活边界停止。
- `npm run check:read`、`npm run check:query` 和 `npm run check:analysis-recipes` 核对 UE 离线读取和查询。

UE 工具、读取配方、查询白名单与离线证据分别以 [工具声明](src/core/tools.js)、[读取注册表](src/reading/registry.mjs)、[查询策略](src/query/policy.mjs)和[性能证据](src/performance-evidence.mjs)为准。
