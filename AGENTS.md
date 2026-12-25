# Altair Mode

跨项目、跨宿主工程方法与工具库。入口：[skills/AGENTS.md](skills/AGENTS.md)、[发布说明](config/plugin/README.md)、[MCP 指南](tools/ue427/docs/mcp.md)、[MCP 随包说明](tools/ue427/mcp/README.md)、[UE4.27 参考](tools/ue427/docs/ue427-reference.md)。

## 红线与发布

- **技能编排**：`skills/` 单目录自包含，同级技能缺失不降级安全与流程边界；唯一工作流入口 `/altair-mode` 手动触发，单主剧本推进、禁止递归重入；子代理须传递红线，主会话实测验收。
- **指令与技能消融门禁**：本仓任何涉及技能、剧本、原则、`AGENTS.md` 或指令文档的变更，提交前必须按 [instruction-change](skills/altair-mode/playbooks/instruction-change.md) 走完完整隔离盲评消融（零豁免）；纯业务代码变更仍走常规测试与审查。
- **插件发布**：离线单遍构建 `altair-mode`，在 [plugin.json](config/plugin/plugin.json) 手动维护版本号、增删改名技能时同步 [skills/AGENTS.md](skills/AGENTS.md)，由 [check-release-version.mjs](scripts/check-release-version.mjs) 执行 fail-closed 校验；署名见 [THIRD-PARTY-LICENSES.txt](config/plugin/THIRD-PARTY-LICENSES.txt)。
- **UE4.27 安全**：离线优先、实时默认开（`UE427_IPC=0` 强制离线）；16 个工具按真实副作用在 [operations.mjs](tools/ue427/src/contract/operations.mjs) 声明 `ToolAnnotations`，个人 11/5 放行配在宿主侧（见 [宿主审批配置模板](tools/ue427/docs/mcp.md#宿主审批配置模板)），5 个高影响工具始终审批；保留原生 grant、Bridge 子动作独立授权、编辑/保存分离、禁不明结果重放与[项目覆写](skills/AGENTS.md#项目覆写)保护。

## 护栏与验证

- 机械约束优先下沉到 [check-repo.mjs](scripts/check-repo.mjs)、[check-invariants.mjs](tools/ue427/dev/check-invariants.mjs)、[check-release-version.mjs](scripts/check-release-version.mjs)、Schema 或测试。
- 按改动范围跑 `npm run check`、`npm run build:plugin -- --output <dir>`、Python 回归（`tools/ue427/tests/audio` / `platform`）与 `git diff --check`。
