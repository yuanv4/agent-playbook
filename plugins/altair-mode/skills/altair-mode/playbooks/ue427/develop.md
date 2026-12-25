---
id: ue427.develop
protected_steps:
  - handshake
  - observe
  - edit
  - verify
  - consumers
---

# UE4.27 开发闭环

先核对 [UE 安全与项目覆写](../../procedures/ue427.md)。遇到 `reading.capability_gap` 查[读取恢复](../../procedures/reading-recovery.md)，动态操作查[原生动作](../../procedures/native-actions.md)，Python 音频任务查[SoundWave](../../references/ue427/audio-soundwave.md)。

## 步骤

1. **[context] 项目上下文**：按需读取目标项目的术语、目录约定与适用范围（可由项目补丁替换）。
2. **[handshake] 握手与定位**：离线只读时先查现有回执，不能连 Editor 时保留实时缺口。获准后用 `ue427_bridge` 的 `preflight` 确认兼容，再用 `status` 取得当前 `session` 与能力集。`preflight` 只查运行态。版本不匹配、缺失或冲突时停止实时操作，用 [mcp-and-bridge](../../procedures/mcp-and-bridge.md)，保留用户当前编辑会话。
3. **[observe] 定向观察**：用 `ue427_search` 定位资产，用 `ue427_load`（固定结构 / `graph`）或 `ue427_native`（`mode="query"`）读取最新结构与期望值；历史回执可传 `source` 给 `ue427_read` 离线筛选与分页，不可代替编辑前对当前会话和期望值的核对。
4. **[consumers] 公开反射契约核对**：若修改 C++ `UPROPERTY` / `UFUNCTION` / 结构体签名，先盘点受影响蓝图与数据表消费者，必要时移交 [system-change](system-change.md)。
5. **[edit] 最小批量修改**：只读任务不编辑。获准修改且不在 PIE 时，先用 `ue427_read` 的 `validate_edit` 预检语法，再用 `ue427_edit` 提交最小批次，精确匹配最新期望值（CAS，浮点保留原始 binary32）。蓝图默认编译、不落盘。Data/Material/Actor 批次核对 `end_boundary`。失败可能留下部分修改，先核对回执和脏包，禁止假定回滚。保存须单独授权、审批并显式调用 `ue427_save`。
6. **[verify] 运行态验证**：先区分验证现状与准备测试数据。前者直接使用已有状态，不写入。后者若需改值，必须另有编辑授权，在 PIE 外重读原值，按上一步做 CAS 并确认回执后再启动。用 `ue427_inspect_runtime`（`logs` / `state` / `pie_status` / `automation_status`）、必要时 `ue427_screenshot` 与 `ue427_play`（自有 PIE 或 Automation）验证实际运行行为，不以“编译通过”替代行为验收。UMG 或 UnLua 界面需核对控件树非空、冗余连线已清理，运行时检查动画与交互。数据联动要对照行键、预期值和实际显示，切换后再返回，排除陈旧状态。

## 完成标准

只读任务交付观察证据即可。变更任务须完成“最新观察 → 最小编辑 → 日志/诊断/PIE 或 Automation 行为验证”，且回执无未解释失败、无遗留桥接自有 PIE，方可声明完成。
