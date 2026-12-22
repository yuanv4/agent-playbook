# AGENTS

- 写干净、可维护的代码，注意边界情况并认真检查工作。
- 提交前必须运行 `pnpm test`。
- 所有弹窗组件必须使用 CSS Modules，禁止内联 style。
- 禁止在 `src/` 下使用 `console.log`。
- 修改 `prisma/schema.prisma` 后必须先运行 `pnpm gen:types`，否则 typecheck 会静默读取旧产物。
