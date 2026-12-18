# UE4.27 MCP 配置与边界参考

所有支持 MCP 的宿主（通过 Magpie 统一注册，或直接配置到 DSH、Codex、Claude Code、Antigravity）共用同一个本地 stdio 服务。

## 启动与环境变量

- 运行时：Node.js `22.19+`（22 系列）或 `24+`。
- 入口：源码仓库执行 `npm run build` 后使用 `dist/mcp/bin/server.mjs` 的绝对路径；解包后的独立 MCP 包使用 `bin/server.mjs`。
- 环境变量：
  - `UE427_ROOT`（可选）：已存在的本机 UE4.27 引擎安装绝对目录（不可为 UNC、符号链接或目录联接），作为 `ue427_bridge`（`check`/`prepare`/`deploy`）、`ue427_build`（`plan`/`compile`）及实时读取自动预检（`autoMaintenance`）的默认 `engineRoot`；调用参数显式传 `engineRoot` 时可覆盖，未设置时按 `.uproject` 的 `EngineAssociation` 查注册表。
  - `UE427_IPC`（可选）：仅设为 `1` 时允许访问运行中的 Editor；未设置时仅离线功能可用。
  - `UE427_MANIFEST`（可选）：已批准的查询产物清单（`ue427-query-artifacts-v1`，绝对本地路径）。
  - `UE427_ARTIFACT_ROOT`（可选）：配合 `UE427_MANIFEST` 使用，默认取清单父目录。

## 工具清单（10 个）

| 工具 | 用途 |
| --- | --- |
| `ue427_bridge` | 桥接磁盘检查（`check`）、运行态握手（`status`/`preflight`）、`prepare`、`deploy`、`verify` |
| `ue427_search` | AssetRegistry 搜索（`assets`）、蓝图节点调色板（`graph`）、离线资产盘点（`inventory`） |
| `ue427_read` | 离线目录发现（`discover`）、编辑预检（`validate_edit`）、资产读取、历史回执续读与分段投影 |
| `ue427_edit` | 创建蓝图、CAS 批量编辑（蓝图/UMG/数据/材质/Actor）与显式 `save` |
| `ue427_inspect_runtime` | 有界日志（`logs`）、运行态与编译诊断（`state`）、落盘截图（`screenshot`） |
| `ue427_play` | PIE 与 Automation 运行控制 |
| `ue427_python` | 启用 PythonScriptPlugin 的 Editor 内执行 Python（无沙箱，PIE 期间禁用） |
| `ue427_build` | 构建计划（`plan`）、静态预检（`check`）、编译（`compile`）、离线日志诊断（`diagnose_log`） |
| `ue427_lookup` | 按 `project`、`session`、`requestId` 回查不明请求的状态与回执 |
| `ue427_performance` | 离线性能证据核验（`verify`）或单份帧耗 CSV 汇总（`summarize`） |

## 关键边界

- 路径边界：所有工具的 `project`、`engineRoot`、`cacheRoot`、`expectedPluginPath`、日志与性能文件均须传本机盘符绝对路径（拒绝相对路径、无盘符斜线路径、UNC 与符号链接/联接）；离线回执、资产盘点与截图严格限制在目标 `.uproject` 所在项目目录内。
- 离线验证：传 `ue427_read` 参数 `{"action":"discover"}` 查读取目录，传 `{"action":"discover","editAction":"batch"}` 查编辑操作 schema，传 `{"action":"validate_edit","edit":{...}}` 做离线预检。
- 确认门禁：加载资产、编辑、写文件、运行控制、编译与桥维护需客户端支持 MCP 表单确认（`elicitation/create`）；缺表单能力、拒绝或取消会直接阻止。
- 结果不明恢复：保留 `project`、`session`、`requestId`、`receiptPath` 与 `recovery`，使用 `ue427_lookup` 回查，禁止自动重放编辑、保存、脚本、构建或部署。
