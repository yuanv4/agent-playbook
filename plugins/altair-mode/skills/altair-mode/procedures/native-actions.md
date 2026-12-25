# 动态原生动作

在 `preflight` 核对 `report.action_trust.version` 为 `ue427-session-action-v1`。经 `ue427_native` 传 `mode="action"`、`slot`（`edit.*`、`write.*` 或 `control.*`）、项目、会话、`target` 和 `params`。新增或替换时另传 `actionCandidate`（构建证据绝对路径），后续调用省略以复用会话 pin。服务在调用前写入绑定完整输入的短期 grant 供 C++ 桥校验。

在源码仓库用 `node tools/ue427/dev/prepare-action.mjs --slot write.note --file tools/ue427/native/ActionExamples/WriteNote.inl` 预览，获构建授权后追加 `--build --engine-root <绝对路径>`。DLL 无沙箱，先审查源码与来源。每次只执行一项明确操作，编辑（`ue427_edit`）和保存（`ue427_save`）分开调用。调用后核对回执和实际状态，结果不明禁止重放。
