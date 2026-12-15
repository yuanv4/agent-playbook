# UE4.27 命令行使用指南

这份指南也随 UE 工作流导出。技能目录本身不带可执行程序。在能运行命令的宿主中，先确认使用的是预期的本地安装。

```powershell
Get-Command ue427.cmd
ue427.cmd --version
ue427.cmd --help
ue427.cmd schema read
ue427.cmd read discover
```

如果命令没有加入 PATH，可用本地安装目录的 `node_modules\.bin\ue427.cmd`。从仓库或解包目录运行时，把下文的 `ue427` 换成 `node src/cli/ue427.mjs`。支持 Node.js 22.19 及更高的 22 系列或 24 及以上版本。Windows 已用 Node.js 24.19 验证。每条命令独立运行，结束后退出。

宿主不能运行命令或找不到 CLI 时，仍可阅读工作流和参考资料、分析用户提供的日志和历史证据。只有确认具备执行权限后才能运行命令。DSH 另有原生工具入口，使用它时应标明实际调用方式。

## 从工作流中的工具名查找命令

运行 `ue427 --help`，按括号中的工具名查命令和动作。例如，`ue427_inspect_runtime` 对应 `ue427 inspect`。用 `ue427 schema inspect` 查看参数和约束。`ue427 python` 需要 Editor Python 插件和单独授权，可在 Editor 内执行任意代码，没有沙箱。

另外可用 `ue427 performance` 分析已有性能样本，或用 `ue427 lookup` 按原请求 ID 回查。

## 输入与离线操作

- `--project` 可用绝对或相对路径。省略时从当前目录逐层向上找最近且唯一的 `.uproject`。同层多个项目需显式选择。项目文件只能标识目标，不能证明引擎版本。
- 标量用短横线形式传值，例如 `--package-path /Game`、`--recursive true`、`--max-output-bytes 65536`。复杂对象和数组使用 `--input 文件` 或管道 `--input -`，键名沿用 Schema。输入为单个 UTF-8 JSON 对象，最多 1 MiB、32 层。拒绝重复键、冲突、未知字段和非有限数字。
- `read discover` 无目标时列出离线目录。用 `--content properties` 缩小范围。历史读取在输入对象的 `source` 字段提供完整原始来源，包含请求、会话、构建、选择条件和回执路径。分页沿用同一来源和 `cursor`。回执只证明历史观测，不能据此断言当前状态或编辑安全。
- 历史回执必须在显式项目目录内，省略项目时限当前目录。`search inventory` 的 `roots` 使用项目内的绝对目录和挂载点，例如 `[{"directory":"C:/Demo/Content","mountPath":"/Game"}]`。检查 `coverage` 中的遗漏和截断。跳过重定向子目录，拒绝越界、链接根和重叠挂载。
- `build diagnose_log` 和 `performance` 只读取当前目录树内的文件。日志诊断成功返回并不表示该次构建成功，请看 `result.succeeded` 和 `firstCausalError`。性能结论以原始字节、样本身份及可比性为准。`build plan` 可探测本机进程，离线计划不接受会话。

```powershell
ue427 read discover --content properties --max-output-bytes 65536
ue427 build diagnose_log --log-path .\build.log
ue427 performance --csv sample.csv --log run.log --metadata sample.json --observation-log observed.log
```

## 授权后连接 Editor

先核实目标项目和操作范围。下例的路径、资产和会话都是占位值，项目需已经加载兼容桥。`check` 只检查磁盘。`status` 可能返回维护需求。`preflight` 检查运行时能力和身份，`verify` 检查当前会话兼容性。磁盘状态无法证明实际加载。

```powershell
$project = 'C:\Demo\Demo.uproject'
ue427 bridge check --project $project
ue427 bridge status --project $project --ipc
$session = '替换为本次握手返回的会话'
ue427 bridge preflight --project $project --session $session --ipc
ue427 search assets --package-path /Game --project $project --session $session --ipc
ue427 read --content blueprint.structure --target /Game/BP_Demo --project $project --session $session --confirm
```

- `--ipc` 仅允许本次查询与 Editor 通信，可能写入通信文件。除初始桥检查外，实时读取和编辑要带原项目及会话。会话过期时停止操作，重新核对身份和初值。
- `search graph`、`blueprint.structure`、`data.structure` 和 `material.structure` 可能加载依赖并触发 PostLoad 或回调。使用 `--confirm` 在人工控制的终端逐次确认，包含该动作所需的握手。查看 stderr 中的目标、参数和影响，只在同意当前步骤时输入提示中的动作名。非交互环境拒绝执行，不能以管道输入、环境变量或通用同意开关代替。
- `properties`、`widget.tree` 等查询还需要 `--ipc --manifest 文件`。清单格式为 `ue427-query-artifacts-v1`，必须以 `recipeId` 和 `queryHash` 唯一匹配。CLI 核对会话、引擎标识格式、桥版本、工具链和策略字段、导入列表、预算、DLL 路径和 SHA-256。默认产物根为清单父目录，可显式指定 `--artifact-root 目录`。Editor 独立核对已批准清单、运行时身份、路径和导入。缺少清单会保留 `query_artifact_unavailable`，不会自行编译、部署或切换查询。生成源码无法证明模块能加载。`registry` 族和 `static_mesh` 仍禁用实时读取，独立的 `search assets` 保留。

## 绑定 UnLua 模块

在 `ue427_edit` 的 `batch` 操作中发送以下蓝图批次。CLI 使用 `ue427 edit batch --project $project --session $session --input $file --confirm`，其中 `$file` 指向这段 JSON。编辑器握手须报告 `blueprint_unlua_bind_v1`，目标项目须加载 UnLua。

```json
{
  "asset": "/Game/BP_Demo",
  "batch": {
    "expectedDirty": false,
    "operations": [
      {
        "opId": "bind_lua",
        "op": "unlua_bind",
        "expectedModule": "",
        "module": "GameFlight.FJ_mainfile.UI.WBP_FJ_mainview"
      }
    ]
  }
}
```

首次绑定时将 `expectedModule` 设为空串。改绑时填写已有的模块名，比较区分大小写。模块名最多 256 字符，由点号分隔，每段以 ASCII 字母或下划线开头，其余字符可为 ASCII 字母、数字或下划线。改绑只接受蓝图上直接返回字符串常量的 `GetModuleName` 实现。`end_boundary` 会报告事务结束时、显式编译前观测到的绑定值。此操作只修改蓝图内存状态，Lua 脚本文件由调用方准备，资产通过 `edit save` 单独保存。

## 执行边界与恢复

1. 编辑前重新读取目标，将实际观测值、精确浮点值和脏状态带入批次。使用 `--input 文件 --confirm`。执行在首错处停止，检查已生效的部分。撤销组不保证完整回滚。蓝图批次 `compileAfter` 默认开启，关闭它仍可能触发结构编译。创建、编译和保存分别确认。`edit save` 只接受明列的 `packages`，例如 `{"packages":["/Game/BP_Demo"]}`。保存后另行读回。
2. 截图需项目内绝对 PNG 路径，替换文件还需 `--overwrite true`。启动 PIE 或 Automation 后保留 `run_id`，停止时使用同一会话和 `--run-id`。`stop_requested` 或取消等待不能证明已经终止。Python 需要单独核对全部代码与影响，不能借它绕过其他动作的授权。
3. `build compile` 在真实项目文件旁创建 `.ue427-build.lock` 后缀的锁目录。CLI 与 DSH 共享互斥。跳过静态检查、关闭 Editor 和成功后重开分别确认。显式选择 `--mode live_coding` 与 `--header-changed true` 冲突，会在构建前拒绝。当前原生桥声明 `compile_supported=false` 时，禁止把 Live Coding 当作可验证的编译路径。进程异常退出或结果不明时锁可能保留，检查 `lockPath`、所有者、构建进程树与回执。没有结束证据时保留锁。
4. `bridge prepare` 仅构建缓存。`deploy` 会影响共享该引擎的所有项目，缓存构建、引擎部署、项目启用覆盖和重开分别确认。任何 Editor 仍在运行都会阻止部署。维护操作拒绝 `--close-editor true`。已部署后拒绝重开仍须保留部署和备份信息。

除帮助和版本外，stdout 为单个 JSON。检查 `ok`、`result` 或 `error`，并查看 `code`、`output.complete` 和 `truncated`。`--output-limit` 默认 1 MiB，可设 4096 至 16777216 字节。核心的 `maxOutputBytes` 另行限制具体内容。`--timeout-ms` 最多 3600000 毫秒，默认 150000，桥和构建默认 1800000。构建自身的 `timeoutMs` 用 JSON 传入。取消会传给核心，部分步骤需等待外部进程退出。

退出码见 `ue427 --help`。返回 0 仍需检查结果范围和完整性。已发布的请求或构建结果不明时优先返回 6，即使等待超时或用户中断。

超时后保留 `project`、`session`、`requestId`、`receiptPath` 和 `recovery`。在新进程中可运行 `ue427 lookup --project $project --session $session --request-id 原请求ID --ipc`。使用提交时的会话，即使 Editor 已重启。`accepted`、`running`、`not_found` 和 `unknown` 都不能证明可以再发。`completed` 仍要核对回执状态和已生效部分。禁止自动重放编辑、保存、脚本、构建或部署。
