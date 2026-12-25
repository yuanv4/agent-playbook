---
name: altair-mode
description: 手动工程工作流。按交付目标选择调查、设计、指令与技能变更、特性、诊断、重构、审查、验证或多阶段推进。UE4.27 项目按需加载专项规范。
disable-model-invocation: true
---

# Altair 工程模式

先用一句话复述目标、验收条件与改动范围。**只选一本主剧本**。只读、只给方案或只分析既有证据的请求，到该交付边界即止。引用其他流程不会扩大授权。

## 按交付物选路

按交付目标选路。涉及 UE4.27 时，任何任务先读 [领域规则与专项选路](procedures/ue427.md)。

| 主剧本 | 用于 | 容易混淆的情况 |
| --- | --- | --- |
| [调查](playbooks/investigation.md) | 解释调用链、状态所有者或历史动机 | 有待定位的故障走诊断 |
| [设计](playbooks/design.md) | 比较方案、决定边界或只读评估指令去留 | 落盘改指令/技能走指令与技能变更；已定代码方案走特性 |
| [指令与技能变更](playbooks/instruction-change.md) | 新增、修改、精简或退役技能、剧本、原则、`AGENTS.md` 或规则（提交前零豁免走完整盲评消融） | 仅评估不改文件走设计；纯业务代码变更走特性/重构 |
| [审查](playbooks/review.md) | 只读评审现有 diff、代码或方案 | 找到问题不自动开修 |
| [验证建设](playbooks/verification.md) | 建立或校准可复跑的检查、测试或 CI | 新功能附带测试仍走特性 |
| [多阶段推进](playbooks/multi-phase.md) | 多个有独立验收条件的里程碑 | 跨文件本身无需分阶段 |
| [特性](playbooks/feature.md) | 新增业务代码行为、扩展接口或实现已定设计 | 外部行为不变走重构；改技能/指令文档走指令与技能变更 |
| [重构](playbooks/refactor.md) | 保持契约，收敛代码所有权、迁移内部调用方 | 对外破坏性变更先确认迁移方案；改技能/指令走指令与技能变更 |
| [通用诊断](playbooks/diagnose.md) | 定位异常、CI 失败或性能回退 | 领域故障按专项规范分流 |

## 执行与恢复

- 在授权范围内自主推进可逆本地工作。部署、删除数据、共享分支强推和对外发消息须有明确授权。不得绕过宿主审批。UE 离线优先，`UE427_IPC=0` 强制离线。编辑与保存分离，拒绝、取消或超时即停，结果不明禁止重放。未能读取 UE 安全规范时只做离线只读核对。
- 改代码前明确数据形状、状态所有者和外部契约。优先用类型、Schema 或回归测试固定约束。按用户实际入口验证，给出路径、命令、回执和未验证项。编译通过只能证明编译结果。
- 直接命中剧本就从该剧本开始。中途切换阶段、阻塞或移交才留 [9 字段检查点](procedures/checkpoint-resume.md)。同一时刻只推进当前阶段，专项结束返回 `resume_phase` 复核原验收。无需启动其他模式，禁止递归。
- 只有宿主和任务允许时才按 [委派流程](procedures/delegation.md) 切片。每次派发首行必须写 `先读取 <path>/worker.md`，替换为本技能目录绝对路径，见 [worker.md](worker.md)。无法委派则主会话顺序执行，亲自核对差异和实测结果。

## 按需补充

同级技能路径为 `../<name>/SKILL.md`。只读取与任务相关且允许调用的技能。缺失时由本目录独立执行，保留所有审批、影响面与验收要求。仅在明确调用时使用手动技能和原则。

- 开放决策用 `grilling`，模块边界用 `codebase-design`，术语和状态图用 `domain-modeling`，复杂排障用 `diagnosing-bugs`。读写 TS 可查 [TypeScript 实践](references/typescript-best-practices.md)。
- 技能与指令变更统一按 [指令与技能变更](playbooks/instruction-change.md) 推进并联动：`instruction-design`（准入与路由裁决，可拒绝新增或下沉检查）、`doc-ablation`（精简去重与选组）、`skill-eval`（隔离执行与匿名盲评）。文档导航与断链用 `doc-gardening`，工作区清理见 `file-hygiene`，经验筛选见 `experience-capture`。
- 手动技能有 `benchmark-checklist`、`blast-radius`、`handoff`、`interrogate`、`tdd`、`technical-writing`、`worktree-cleanup`。按需工程原则见 [原则索引](references/principles.md)。
