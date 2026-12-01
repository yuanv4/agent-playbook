为 DeepSeek Harness 提供 poteto 工作流，支持任务拆解、多 agent 协作、代码审查和验证。

- 在 Plugins → dsh-pstack 为不同任务角色配置模型和推理强度。`design` 负责视觉方向、交互、动效和设计验收，未配置时继承当前会话。
- 支持并行委派、方案比较和交叉审查。
- 可按会话开关，也可默认对新会话启用。

基于 [poteto's pstack](https://github.com/cursor/plugins/tree/main/pstack) 适配。MIT 许可。
