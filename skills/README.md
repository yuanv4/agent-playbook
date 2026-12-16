# Agent Skills

从 `dist/skills` 解包后的根目录或仓库根目录运行 Node.js 22.19+（22 系列）或 24+。选择 `codex`、`claude`、`antigravity` 或 `dsh`，并使用父目录已存在的新目录作为目标。

```powershell
node skills/export.mjs codex ./codex-workflows all
node skills/export.mjs claude ./claude-workflows ue427
node skills/export.mjs antigravity ./antigravity-workflows general
```

工作流组为 `all`（默认）、`ue427` 或 `general`。请保留导出目录的结构。`ue427` 和 `all` 包含 UE4.27 独立脚本和 `docs/workflows/ue427-toolkit.md` 使用说明。Codex、Claude Code 和 Antigravity 的 UE 导出另附 `ue427-mcp` 接入技能，按导出目录的 `docs/mcp.md` 注册独立 MCP 服务。DSH 工具由原生适配器提供。
