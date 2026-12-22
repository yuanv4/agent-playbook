# Synology NAS：访问与 Compose 操作

本文件仅适用于 Synology NAS。既有工作负载默认用 Compose 管理，避免 DSM UI 与 CLI 并发修改同一项目；常规维护优先用 Compose，不用单独的 `docker restart`/`docker run` 替代现有定义。确有诊断需要时可使用已有 Docker 能力，但临时诊断不成为项目权威来源。本文件不适用于 cloud host。

## 访问与身份

执行用户要求的远端任务时，使用已有 `~/.ssh/config` 中 `<nas-ssh-alias>` 配置，必要时轻量确认目标与可信 host key；不输出整份配置、不读取私钥。使用 `BatchMode=yes`，不得关闭 host-key 检查或清除 known_hosts。host key 变化、身份明显不符时停止并核实；每次不必重做全配置审计。

```sh
# 本地执行；目标与有效 SSH 配置须已核实。预期为登录远端的非交互会话；不改变远端状态。
ssh -F "$HOME/.ssh/config" -o BatchMode=yes <nas-ssh-alias>
```

- 如需专用部署身份，使用已有已知身份引用与 `IdentitiesOnly=yes`，只引用、不读密钥。
- 远端用 `hostname`、`id` 轻量确认身份；已有主机历史信息不必每次重新审批。目标不符或 host key 变化时停止。
- 非交互 sudo 被拒绝或要求密码时报告具体限制，不索取交互密码；不修改 sudoers/socket 权限、不加入 docker 组或通过特权容器绕过访问控制。

## 白名单 Compose 引擎

以下须在已核实为 Synology NAS 的远端 shell 执行；输入是固定允许路径，不需秘密。探测只运行非交互版本查询，预期选中一条引擎；探测失败看具体错误，不能继续改用未知二进制或安装替代品。

```sh
if sudo -n /usr/local/bin/docker compose version; then
  compose() { sudo -n /usr/local/bin/docker compose "$@"; }
elif sudo -n /var/packages/ContainerManager/target/usr/bin/docker-compose version; then
  compose() { sudo -n /var/packages/ContainerManager/target/usr/bin/docker-compose "$@"; }
else
  printf '%s\n' 'Known Compose paths unavailable; inspect errors and discover installed Compose paths if needed.' >&2
  exit 2
fi
```

上述是已知 `sudo -n` 白名单/Compose 引擎路径，优先使用并按目标任务实际探测。若软件路径变化，可有限发现已安装 Compose 引擎路径并验证其能力，不因旧路径硬锁而放弃正常维护；遇到密码需求或策略拒绝，报告实际错误，不尝试绕权。区分命令/plugin 不存在与权限错误；`version` 成功不证明 daemon 或后续子命令可用。选定后在操作中固定同一引擎；按实测版本的 `--help` 核实选项，不假定 `--wait`、`--dry-run`、JSON 输出均支持。独立 SSH shell 不继承函数。

## 固定项目上下文

变更前核对实际项目根目录（历史常见路径 `/volume/<pool>/docker/<project>` 只是线索）、完整 `-f` 文件和顺序、project name、profiles、环境来源、服务、挂载及数据卷。实际路径/名称必须现场确认。目录名不证明项目身份；标签可提供线索但需与既有部署命令核验。

默认盘点当前任务涉及且已核实的 Compose 项目。先填实际 Compose project name（须由既有部署上下文/可信线索核实；<legacy-controller> 对象名不自动等于 Compose project name），再确保变量非空；过滤条件使用实际 Compose project 标签。预期仅返回名称、Compose 项目标签、镜像引用、状态。权限拒绝时可使用该主机已有合法 sudo/Docker 能力继续，不换身份绕过。

```sh
PROJECT_NAME='<verified-compose-project-name>'
[ -n "$PROJECT_NAME" ] || { printf '%s\n' 'Compose project name is required' >&2; exit 2; }
sudo -n /usr/local/bin/docker ps -a \
  --filter "label=com.docker.compose.project=$PROJECT_NAME" \
  --format '{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Image}}\t{{.Status}}'
```

若任务已给出确切容器 ID/名称，可直接使用下方单容器 inspect 模板，不必先盘点项目。整机容器元数据盘点并非默认需求；仅在任务确需时使用，仍只返回必要字段：

```sh
sudo -n /usr/local/bin/docker ps -a \
  --format '{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Image}}\t{{.Status}}'
```

仅针对任务涉及的项目/确切容器进一步查询所需字段。模板中不取环境值、完整 labels 或完整 inspect：

```sh
# 远端；先将名称替换为已核实容器。预期为有限身份/生命周期字段；查询失败按权限/版本分流，不追加无界字段。
sudo -n /usr/local/bin/docker inspect --format \
  '{{.Name}} {{.Config.Image}} {{.Image}} {{.State.Status}} {{.State.StartedAt}} {{.RestartCount}}' \
  '<verified-container>'
```

### 单文件 Compose 上下文

在同一 NAS shell 用真实已核实输入定义并调用。只适用于实际只有一个文件且无额外 profile 等上下文的项目。预期所有 Compose 子命令使用一致项目/文件/环境；错误先停，不自动新建 `.env`。

```sh
PROJECT_ROOT='/volume/<pool>/docker/<verified-project>'
PROJECT_NAME='<verified-existing-project-name>'
COMPOSE_FILE="$PROJECT_ROOT/<verified-compose-file>"
ENV_FILE='' # 仅原部署使用显式 --env-file 时填入已核实路径
cd "$PROJECT_ROOT" || exit 2
[ -r "$COMPOSE_FILE" ] || { printf '%s\n' 'Compose file not readable' >&2; exit 2; }
project_compose() {
  if [ -n "$ENV_FILE" ]; then
    compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
  else
    compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" "$@"
  fi
}
```

### 多文件/多上下文

在同一 NAS shell 显式列出按原部署顺序核实的每个文件、环境文件和 profile；不拼接用户数据、不用 `eval`。模板需逐项替换，不可直接运行：

```sh
PROJECT_ROOT='/volume/<pool>/docker/<verified-project>'
PROJECT_NAME='<verified-existing-project-name>'
BASE_FILE="$PROJECT_ROOT/<verified-base-file>"
OVERRIDE_FILE="$PROJECT_ROOT/<verified-override-file>"
ENV_FILE="$PROJECT_ROOT/<verified-env-file>" # 仅确有显式 env file 时使用
cd "$PROJECT_ROOT" || exit 2
[ -r "$BASE_FILE" ] && [ -r "$OVERRIDE_FILE" ] || exit 2
project_compose() {
  compose -p "$PROJECT_NAME" -f "$BASE_FILE" -f "$OVERRIDE_FILE" \
    --env-file "$ENV_FILE" --profile '<verified-profile>' "$@"
}
```

如果既有上下文没有显式 `--env-file`，删除该参数；有多个 profile/override 时逐个固定列明。审查完整展开后的命令，核对 `config --quiet` 与既有运行状态；不得据模板自行补全未知配置。

## 查询与变更模板

执行位置均为已核实 NAS shell，使用已定义 `project_compose` 和任务涉及的确切服务。输入占位符先替换；命令失败就说明原因并重新盘点，不顺带扩展到其他服务。

```sh
# 只读上下文校验：检查解析状态但不打印展开配置；成功不证明业务健康。
project_compose config --quiet
# 只读服务状态：按当前 Compose 版本使用经核实的参数。
project_compose ps
```

日志可能含秘密/业务数据。为排障可直接读取相关服务的有限日志，优先短时间窗和小行数；不要把无关秘密带入聊天或报告。

```sh
# 项目级/多服务排障可读取该项目相关服务的有限日志；单服务时可加服务名筛选。
project_compose logs --tail 50
# project_compose logs --tail 50 '<verified-service-a>' '<verified-service-b>'
```

| 意图 | 命令模板 | 影响与失败处理 |
|---|---|---|
| 重启现有服务 | `project_compose restart '<service>'` | 中断服务；不应用新配置或镜像。按用户任务执行，失败后重新盘点。 |
| 拉取镜像 | `project_compose pull '<service>'` | 改变本地镜像缓存/tag 指向；不等于运行容器更新。按当前项目拉取策略执行。 |
| 本地构建 | `project_compose build '<service>'` | 消耗资源并可能覆盖标签；确认构建定义和影响。 |
| 应用配置/镜像 | `project_compose up -d '<service>'` | 可能拉取/构建/重建、处理依赖或触发初始化/迁移；按任务范围执行，失败后重新盘点。 |

这张表是动作选择，不是顺序执行清单。是否拉取/构建取决于项目策略和实际版本；不能把 `up` 等同仅启动。先核实相关依赖和挂载源，防止 bind mount 缺失时创建空目录。只操作任务范围内的服务；`up` 可能启动依赖，不要默认加 `--no-deps` 或其他 flag。清理不是部署步骤。

## NAS 特有故障

- sudo / socket 权限失败：尝试该主机已有合法路径；若 `sudo -n` 确实拒绝或要求密码，报告具体限制，不改权限、不换容器绕权。
- 项目/数据目录、环境文件缺失：核对上下文与权限，不建空文件/目录，不打印秘密。
- 空间不足：列出有界证据；不要夹带批量清理/`prune`，用户明确要求单个清理对象时仅处理该对象。
- SSH 中断/命令超时：重新核对身份、容器和已发生动作后再决定下一步，禁止盲目重放。
- DSM 升级、RAID/存储池修复、账号/sudoers 管理不属于此技能。
