---
id: ue427.system-change
protected_steps:
  - ownership
  - baseline
  - consumers
  - slice
  - review
---

# 改一个系统边界

所有宿主均通过 UE4.27 MCP 服务调用 `ue427_*` 工具；工具缺失或服务未就绪时先按 [mcp-and-bridge](../procedures/mcp-and-bridge.md) 流程排查。

## 输入

从当前 owner、目标 owner、调用链或状态流开始。读取目标 checkout 的项目指令、相关 `.uproject`、`.uplugin`、Build.cs、Target.cs 和实现。按 [模块、宏与版本事实](../references/ue427-reference.md) 核对 4.27 边界。

## 步骤

1. **[context] 项目上下文**：按需读取目标项目的术语、目录约定与适用范围（可由项目补丁替换）。
2. **[ownership] 映射所有者**：覆盖 Runtime 模块拆分、所有者迁移与 RPC 权威和状态流变化。用表或简图记录当前 `owner → caller → state → consumer`。网络变化注明权威端、消息格式、触发时序、回放与旧消费者；模块变化注明 Runtime/Editor/UncookedOnly 及新增依赖边。缺失的 owner 从实现查，不让主程复述。
3. **[baseline] 固定基线**：固定一个旧行为基线，再画目标边界。沿新增依赖边查环和 Editor 传递依赖；区分 `WITH_EDITOR` 代码与 `WITH_EDITORONLY_DATA` 数据。网络检查真人与 AI 发送责任、重复/乱序/漏包及旧录像行为。
4. **[consumers] 盘点消费者**：若公开反射接口（`UPROPERTY` / `UFUNCTION` / 结构体）变化，使用 `ue427_search`、`ue427_load`（结构 / `graph`）或 `ue427_native`（`mode="query"`）盘点受影响的蓝图、UMG 与数据表消费者，把资产迁移与兼容风险纳入切片计划。
5. **[slice] 逐片验证**：选最小纵向切片，每片写消费者、差异、验证与回退条件。按授权实施并核对每片证据：Runtime 边界用非 Editor 目标证据，网络用服务端和客户端或旧录像输入，不用 Editor 成功替代。
6. **[review] 独立审查**：将完成的方案或差异交独立只读审查，核对所有权映射、前后契约、依赖边、复现、实测证据与剩余风险；阻断项未清零不宣布完成。

## 完成与停止

目标所有者和依赖方向已落定，相关消费者迁移完且各片证据齐全，独立审查无未解决阻断项，才标系统改动完成。不能为过渡方便保留无人消费的新旧双实现。

## 相邻反例

“Android Shipping 报 UnrealEd 依赖错误”先由 [build-package](build-package.md) 确认首错和目标；已经定位为依赖泄漏后才接力到这里。局部资产/蓝图调整交 [develop](develop.md)。

若同级存在技能 `architect`、`blast-radius`、`interrogate`、`principle-boundary-discipline` 或 `principle-migrate-callers-then-delete-legacy-apis`（按 `SKILL.md` 同级路径读取）可按需配合，缺失时按本剧本独立完成。
