# 动态原生动作

在 `preflight` 核对 `report.action_trust.version` 为 `ue427-session-action-v1`。用 `ue427_edit` 的 `edit.*`、`write.*` 或 `ue427_play` 的 `control.*` 动作名作为 `slot`，传 `action="native"`、项目、会话、`target` 和 `params`。新增或替换时另传 `actionCandidate`（构建证据绝对路径）。首次确认代码，每次单独确认执行。Windows 查询弹窗不适用。

在源码仓库用 `npm run prepare:action -- --slot write.note --file tools/ue427/native/ActionExamples/WriteNote.inl` 预览，获构建授权后追加 `--build --engine-root <绝对路径>`。DLL 无沙箱，先审查源码与来源。每次只执行一项明确操作，编辑和保存分开确认。调用后核对回执和实际状态，结果不明禁止重放。
