# UE4.27 MCP 配置与边界参考

各支持 stdio MCP 的宿主均通过 `npx` 启动 UE4.27 服务，单个服务实例可跨多个 UE 项目复用。

## 启动与环境变量

- 运行时：Node.js `22.19+`（22 系列）或 `24+`、npm/npx 与 Git（启动时需能访问 GitHub；服务已打包全部 JS 依赖，启动后离线能力不依赖 Editor）。
- 入口：通过 `npx -y github:yuanv4/agent-playbook#release` 启动（由 `main` 通过 CI 自动发布到 `release` 分支；Windows 无 shell 宿主改用 `cmd.exe /d /s /c npx -y github:yuanv4/agent-playbook#release`）。
- 环境变量：
  - `UE427_ROOT`（可选）：已存在的本机 UE4.27 引擎安装绝对目录（不可为 UNC、符号链接或目录联接），作为 `ue427_bridge`（`check`/`prepare`/`deploy`）、`ue427_build`（`plan`/`compile`）及实时读取自动预检（`autoMaintenance`）的默认 `engineRoot`；调用参数显式传 `engineRoot` 时可覆盖，未设置时按 `.uproject` 的 `EngineAssociation` 查注册表。
  - `UE427_IPC`（可选）：仅设为 `1` 时允许访问运行中的 Editor；未设置时仅离线功能可用。
  - `UE427_MANIFEST` 指定静态清单的绝对路径，配置后禁止传 `queryCandidate`。省略时按项目和会话查找查询。
  - `UE427_QUERY_DIALOG=windows` 可在客户端未声明 MCP 表单能力时用 Windows 窗口确认新原生查询。默认缺少表单则阻止加载。
  - `UE427_ARTIFACT_ROOT`（可选）：配合 `UE427_MANIFEST` 使用，默认取清单父目录。

## 工具清单（10 个）

| 工具 | 用途 |
| --- | --- |
| `ue427_bridge` | 桥接磁盘检查（`check`）、运行态握手（`status`/`preflight`）、`prepare`、`deploy`、`verify` |
| `ue427_search` | AssetRegistry 搜索（`assets`）、蓝图节点调色板（`graph`）、离线资产盘点（`inventory`） |
| `ue427_read` | 离线目录发现（`discover`）、编辑与查询预检（`validate_edit`/`validate_query`）、资产读取、历史回执续读与分段投影 |
| `ue427_edit` | 创建蓝图、CAS 批量编辑（蓝图/UMG/数据/材质/Actor）、显式 `save` 与原生编辑/写入动作（`native`） |
| `ue427_inspect_runtime` | 有界日志（`logs`）、运行态与编译诊断（`state`）、落盘截图（`screenshot`） |
| `ue427_play` | PIE、Automation 与原生运行控制动作（`native`） |
| `ue427_python` | 启用 PythonScriptPlugin 的 Editor 内执行 Python（无沙箱，PIE 期间禁用） |
| `ue427_build` | 构建计划（`plan`）、静态预检（`check`）、编译（`compile`）、离线日志诊断（`diagnose_log`） |
| `ue427_lookup` | 按 `project`、`session`、`requestId` 回查不明请求的状态与回执 |
| `ue427_performance` | 离线性能证据核验（`verify`）或单份帧耗 CSV 汇总（`summarize`） |

## 关键边界

- 路径边界：所有工具的 `project`、`engineRoot`、`cacheRoot`、`expectedPluginPath`、日志与性能文件均须传本机盘符绝对路径（拒绝相对路径、无盘符斜线路径、UNC 与符号链接/联接）；离线回执、资产盘点与截图严格限制在目标 `.uproject` 所在项目目录内。
- 离线验证：传 `ue427_read` 参数 `{"action":"discover"}` 查读取目录，传 `{"action":"discover","editAction":"batch"}` 查编辑操作 schema，传 `{"action":"validate_edit","edit":{...}}` 预检编辑。已知项目、会话和目标时，将常驻对象查询的 `action` 改为 `validate_query`，核对宿主清单和查询 DLL，不访问 Editor。
- 在 `preflight` 确认 `report.runtimePreflight.compatible` 为 `true`，再核对 `report.action_trust.version` 为 `ue427-session-action-v1`。用 `ue427_edit` 的 `edit.*`、`write.*` 或 `ue427_play` 的 `control.*` 动作名作为 `slot`，传 `action="native"`、项目、会话、`target` 和 `params`。新增或替换时另传 `actionCandidate`（构建证据绝对路径）。首次确认代码，每次单独确认执行。Windows 查询弹窗不适用。
- 新查询也要求当前桥，核对 `report.query_trust.version` 为 `ue427-session-query-v2`，将构建证据 `query-candidate.json` 的绝对路径作为 `queryCandidate` 传给实时 `ue427_read`。宿主确认一次后可跨客户端复用同一编辑器会话中的同一清单。更换 DLL 或清单需要重新确认。
- 其他加载资产、编辑、写文件、运行控制、编译与桥维护仍需 MCP 表单确认（`elicitation/create`）。拒绝或取消后停止，禁止换渠道重试。
- 结果不明恢复：保留 `project`、`session`、`requestId`、`receiptPath` 与 `recovery`，使用 `ue427_lookup` 回查，禁止自动重放编辑、保存、脚本、构建或部署。
