# 个人工作手册维护指南

本包承载个人实践中可反复使用的做法。用通用技能记录跨项目经验，用角色配置组合指令、模型和技能。UE4.27 适配器负责专项能力。共享契约在 [角色模型](src/model.ts)，宿主入口在 [插件入口](src/index.ts)。界面只操作版本化快照，配置写入集中在 [角色存储](src/store.ts)。

- 角色通过 DSH 原生子代理服务启动。保留原生预设与权限边界，插件主入口注册个人命令 `skills/playbook/SKILL.md` 和 `workflows/pstack/<name>/SKILL.md` 下的工作流。UE 适配器单独注册 `workflows/ue427/<name>/SKILL.md`。通用手动命令保留 `disable-model-invocation: true`。
- 宿主适配层不得向离线读取核心引入 DSH 或 Editor 依赖。不要改变未获授权的项目、桥接或用户配置。
- 使用宿主工具查询工作区历史。临时验证放入系统临时目录的唯一子目录，完成后清理。
- 变更后运行 `npm run check`、`npm run check:package` 与 `git diff --check`。提交前重新生成 `dist/`。区分真实宿主检查、模拟子代理调用与实际 Editor 验证。

## UE4.27 维护范围

- **下游产品交付物**：`workflows/ue427/` 下的 5 个 `ue427-*` 技能、[ue427-reference.md](docs/workflows/ue427-reference.md) 与 [tools.js](src/core/tools.js) 工具 Schema，面向使用本插件开发 UE4.27 项目的智能体。
- **可执行护栏**：UE4.27 C++ 规则、模块分层、工具契约与文档断链检查已固化在 [lint-invariants.mjs](scripts/lint-invariants.mjs)，提交前必须通过 `npm run lint:invariants` 与相关测试，不要把可机械检查的规则写回散文。

## 下游 UE4.27 盲法消融评估

新增、扩写或重构 `workflows/ue427/ue427-*`、`docs/workflows/ue427-reference.md` 或工具 Schema 描述前，按以下流程用实证验证收益。

1. **抽样真实任务**：从 `D:\witisports-lfs\` 及其子 worktree（用 `git -C D:\witisports-lfs worktree list` 列出）抽样 1–2 个有代表性的真实 UE4.27 任务，覆盖以下至少一类。
   - 蓝图/UMG/数据/材质读取、CAS 批量编辑或工具边界判断
   - 离线性能证据核验与结论归因
   - UHT/UBT/Cook/Android Shipping 打包首错定位、Runtime 模块依赖或 GC/异步生命周期修复
2. **隔离副本**：将抽样所需的最小任务上下文复制到独立临时目录（禁止修改 `D:\witisports-lfs\` 及其活动 worktree），并从 [tools.js](src/core/tools.js) 导出当前真实工具 Schema 注入测试工作区。
3. **预登记精简规则**：运行前先书面锁定门槛（默认：较大文本集的中位数得分须比更小文本集高出 **≥ 2.0 分**，否则丢弃较大文本集）。
4. **三条件 × 3 次隔离复现**：在仅文本集不同的干净隔离目录中各跑 3 次全新子会话。
   - **A**：候选完整文本集（改动后的 Skills 与参考文档）
   - **B**：精简对照集（改动前基线或仅核心领域 Skills + [ue427-reference.md](docs/workflows/ue427-reference.md)）
   - **C**：零 Skill 基线（仅工具 Schema + 最简概览）
5. **泄露审计与双盲评分**。
   - 审计全部子会话事件流，核实无跨工作区或系统提示词泄露，并统计实际打开的 Skill 与文档。
   - 剥离分支名、SHA、路径后随机打乱顺序，使用自动化探测测试与独立异构评判模型共同评分。
6. **结果收敛**：未达预登记门槛的文本一律删除；反复出现的失败模式优先编码进 [tools.js](src/core/tools.js) 工具 Schema、[lint-invariants.mjs](scripts/lint-invariants.mjs) 或自动化测试，而不是新增说明文字。
