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

遇到 reading.capability_gap 查[读取恢复](../procedures/reading-recovery.md)，动态操作查[原生动作](../procedures/native-actions.md)，Python 音频任务查[SoundWave](../references/audio-soundwave.md)。

## 步骤

1. **[context] 项目上下文**：按需读取目标项目的术语、目录约定与适用范围（可由项目补丁替换）。
2. **[handshake] 握手与定位**：用 `ue427_bridge` 的 `status` 取得当前 `session` 与能力集。`preflight` 只查运行态。版本不匹配、缺失或冲突时停止实时操作，用 [mcp-and-bridge](../procedures/mcp-and-bridge.md)，保留用户当前编辑会话。
3. **[observe] 定向观察**：用 `ue427_search` 定位资产，用 `ue427_load`（固定结构 / `graph`）或 `ue427_native`（`mode="query"`）读取最新结构与期望值；已有历史回执时直接传 `source` 给 `ue427_read` 做离线筛选与分页，不重复请求编辑器。
4. **[consumers] 公开反射契约核对**：若修改 C++ `UPROPERTY` / `UFUNCTION` / 结构体签名，先盘点受影响蓝图与数据表消费者，必要时移交 [system-change](system-change.md)。
5. **[edit] 最小批量修改**：用 `ue427_edit` 提交带精确期望值（CAS）的最小编辑批次。蓝图批次默认编译、不落盘；保存必须另行调用 `ue427_save`。Data/Material/Actor 批次按单撤销组执行并在回执中核对 `end_boundary`。
6. **[verify] 运行态验证**：修改完成后用 `ue427_inspect_runtime`（`logs` / `state` / `pie_status` / `automation_status`）、必要时 `ue427_screenshot` 与 `ue427_play`（自有 PIE 或 Automation）验证实际运行行为，不以“编译通过”替代行为验收。涉及 UMG/UnLua 界面或蓝图下沉时，额外核对目标 `.uasset` 控件树非空、旧蓝图冗余连线已清理，并在运行态确认预期 UI 动画与交互展示。

## 完成标准

同一开发目标完成“最新观察 → 最小编辑 → 日志/诊断/PIE 或 Automation 行为验证”，且回执无未解释失败、无遗留桥接自有 PIE，方可声明完成。

若同级存在技能 `tdd`、`interrogate` 或 `principle-prove-it-works`（按 `SKILL.md` 同级路径读取）可按需配合，缺失时按本剧本独立完成。
