为 DeepSeek Harness 提供 poteto 工作流，支持任务拆解、多 agent 协作、代码审查和验证。

- 在 Plugins → dsh-pstack 为不同任务角色配置模型和推理强度。`design` 负责视觉方向、交互、动效和设计验收，未配置时继承当前会话。
- `pstack_spawn` 的 `role` 选择模型路由，`agent_type` 选择本地任务指令，默认 `poteto-agent`。两者互不推断。
- 插件配置可用 `agentPreset` 指定正式 DSH 子 agent preset；`allowedAgentPresets` 是非空且无重复的允许列表，配置后调用方可用 `agent_preset` 选择。两者同时配置时默认值须在列表中。宿主负责解析 preset 并报告错误。
- 支持并行委派、方案比较和交叉审查。
- 可按会话开关，也可默认对新会话启用。

基于 [poteto's pstack](https://github.com/cursor/plugins/tree/main/pstack) 适配。MIT 许可。

## 同步与扩展

上游版本和文件清单以 `upstream.lock.json` 为准。`pstack/` 保存上游快照，`harness/pstack/dsh/adaptations/` 保存平台适配，`harness/pstack/dsh/generated/` 由生成器维护。不要直接修改快照或生成结果。

更新上游时，先修改 lock 中的 commit，再运行 `node scripts/fetch-upstream.mjs --update-lock` 和 `npm run sync:skills`。审查上游变化及适配失败后，运行 `npm run check` 和 `npm run check:package`。不要为通过检查直接刷新来源断言。详细边界见 [DSH 平台说明](harness/pstack/dsh/generated/HARNESS.md)。

自己的工作流放在项目或用户的 skill 目录中，独立使用 DSH 能力。它们不应进入上游快照、生成目录或上游重写规则。
