# cloud host：Compose 与 Dockhand

## 当前事实与操作约定

以下为 2026-10-21 核实的状态快照，执行相关任务时轻量复核；不是永久清单。目标为 `<user>@<cloud-host>`（`<cloud-hostname>`）。Dockhand 入口 `http://<tailnet-ip>:3553`，宿主机本地入口 `http://127.0.0.1:3553`。使用现有 SSH 配置、`BatchMode=yes` 和 `StrictHostKeyChecking=yes`；host key 变化或目标不符时停止核实。按 cloud 主机实际合法的 sudo/Docker/API 能力操作，不套用 NAS 白名单。

当前 Compose 定义（每个栈一个目录）：

- `/home/<user>/compose-stacks/<stack-name>/compose.yaml`
- Dockhand 面板：`/home/<user>/dockhand/compose.yaml`

当前唯一自动应用策略是 `<service>`：`enabled=true`、cron `4 * * * *`（UTC，每小时第 04 分）。其他对象均关闭；`<service-a>`、`<service-b>`、`<service-c>` 先前的 14/24/34 分计划已删除/disabled。环境级 `updateCheckEnabled` 与 `updateCheckAutoUpdate` 当时均为 false，且与逐容器 schedule 独立。相关维护用 `GET /api/auto-update?env=<id>`、`GET /api/schedules` 及目标容器 schedule 复核；不得扩大对象或频率，除非用户明确要求。

API 合同见 [Dockhand API v1.0.54](dockhand-v1.0.54.md)，实际版本变化时核对相关路由。

修改部署定义前核对来源与运行对象，保持单一写入者；来源冲突时暂停相关写入。更新、迁移或恢复按风险检查备份与恢复路径，不要求普通查询或重启先做完整备份。

迁移定义时只迁必要 Compose 文件和 `.env`，业务数据保持原绝对路径；核实相对路径、project/name、端口、网络名称/别名、挂载及 `network_mode: host`。不盲目复制 `./data`，避免创建空库。<reverse-proxy>/<tunnel> 使用 host network，纳管应原地 adopt、不为导入重建业务。**adopt 仅登记，不 deploy、pull、recreate 或更新。**

## 仅排障时读：历史线索与验证经验

以下是特定时点的历史记录；仅在相应故障/迁移任务相关时读取并现场复核，不作为当前权威来源。

- Dockhand v1.0.54 快照：端口绑定 loopback 与指定 tailnet IP、未绑定 `0.0.0.0`；<proxy> Docker bridge peer 也能访问容器 3000，因此不能声称仅 tailnet 可访问，<reverse-proxy>/<tunnel> 转发需按任务核实。`FEAT_API_DOCS` 默认关闭；需要时可受限读取，不暗中开放公网。社区 MCP 未安装，不能声称已有 MCP/token。初始凭据位置 `/home/<user>/dockhand/initial-admin.json`，可由本机工具按任务消费，可能已失效/删除；不回显内容、不擅自重置密码。
- 旧 `/home/<user>/<legacy-tool>/stacks`、runtime labels、`/app/data/projects` 是历史线索，不据此重写旧源或认定当前权威。2026-10-21 曾有六个业务容器加 Dockhand；不是永久服务清单。相关任务以 Dockhand `GET /api/stacks/sources?env=<实际环境ID>` 的 `composePath`/`sourceType`、运行对象和当前文件为准。
- <legacy-controller> 容器当时已 stop/rm，仅移除容器、未带 `-v`；`<legacy-volume>` 卷、旧镜像、`/home/<user>/<legacy-controller>/compose.yaml`、旧网络/备份保留。不要擅自恢复 <legacy-controller> 或删除旧数据。恢复旧 controller 配置前停 Dockhand 自动化以免双写。
- 网络曾验证 DockerHub `registry-1.docker.io`/`auth.docker.io` 直连 TCP 443 超时；Docker daemon 配置 mirror `https://<registry-mirror>` 不代理面板 HTTP。<proxy> external bridge `<proxy-network>`、alias `<proxy>` 可用；Dockhand 原版 Node 24.18.1 曾在 `HTTP_PROXY`/`HTTPS_PROXY=http://<proxy-host>:7890` 与 `NODE_USE_ENV_PROXY=1` 下正负控验证可用，`NO_PROXY` 仅需 localhost/loopback。升级运行时后重验；Node/Bun/Go 代理行为不同，`docker pull` 成功不证明面板 registry 检查可用。默认不启用全机代理/TUN，不公开 7890/9090。
- 镜像诊断需区分运行容器 `Image`、本地 tag ID、远端平台 manifest 与 `RepoDigests`，不混淆 config digest 和 manifest。`latest` 显示 up-to-date 不证明容器已重建；历史 image ID 不是永久期望。自动更新可能 stop/recreate 并触发应用迁移；按风险检查恢复路径，分层验收镜像、容器健康和业务语义。镜像回退不等于恢复数据。
- 历史备份目录线索 `/home/<user>/ops-backups/<legacy-controller>-<proxy>/...` 不代表最新备份或恢复演练。一般受保护备份可用 `/home/<user>/ops-backups/` 下时间戳路径，先检查空间、权限并核验完成。Dockhand volume helper cleanup 仅处理 `dockhand.volume.helper=true` 的 helper/过期缓存容器，不删业务卷/镜像、不等于 Docker prune；批量 prune 或删除未指定对象先询问。
