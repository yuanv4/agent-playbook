# Agent Skills

从 `dist/skills` 解包后的根目录或仓库根目录运行 Node.js 22.19+（22 系列）或 24+。选择 `codex`、`claude` 或 `antigravity`，并使用父目录已存在的新目录作为目标。

```powershell
node skills/export.mjs codex ./codex-workflows all
node skills/export.mjs claude ./claude-workflows ue427
node skills/export.mjs antigravity ./antigravity-workflows general
```

工作流组为 `all`（默认）、`ue427` 或 `general`。导出内容为技能和参考资料，请保留导出目录的结构。`ue427` 和 `all` 附带 `ue427-mcp` 接入指南。要在宿主中调用 UE4.27 工具，按导出目录的 `docs/mcp.md` 注册独立的 MCP 服务。
