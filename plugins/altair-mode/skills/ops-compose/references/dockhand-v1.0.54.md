# Dockhand API（v1.0.54 版本限定）

本参考记录 2026-10-21 核验的 Dockhand v1.0.54 路由与合同。仅在 API 任务需要时读，并轻量核对实际版本、环境 ID 和路由；版本变化再按对应资料重核。主机当前策略见 [cloud host](cloud-host.md)。官方参考：[v1.0.54 源码](https://github.com/Finsys/dockhand/tree/v1.0.54)、[Dockhand 手册](https://dockhand.pro/manual/)。纯本地文档任务不连接远端。

## 登录与环境

- `POST /api/auth/login`：由本机进程消费已有凭据源认证；认证失败按实际错误处理。
- `GET /api/environments`：提取任务所需环境 ID、名称和状态，避免无关连接/配置字段。
- `POST /api/environments/test`，JSON `{ "connectionType": "socket", "socketPath": "/var/run/docker.sock" }`：必要时测试本机 socket。验收看响应 `success`，不能只看 HTTP 200；这不代表业务健康。

## Stack 来源与 adopt

- `GET /api/stacks?env=<实际环境ID>`：必须传 `env`；不带时结果为空。只取任务所需字段。
- `GET /api/stacks/sources?env=<实际环境ID>`：用于核实来源；按需读取 `composePath`、`sourceType`。source 可含 repository 等敏感字段，不无差别回显。
- `POST /api/stacks/scan`，JSON `{ "path": "<经核实的中性扫描根目录>" }`：只扫描；按任务需要限制结果。
- `POST /api/stacks/adopt`，JSON `{ "stacks": [{ "name": "<已核实名称>", "composePath": "<已核实路径>" }], "environmentId": 1 }`：`1` 仅示例，替换为查询所得实际环境 ID，类型为数字而非字符串。adopt 是登记状态变更，不会 deploy、pull、recreate 或更新；用户任务包括纳管时可直接执行并验证 source/运行对象对应关系。不得把历史 `envPath` 当 v1.0.54 route 字段。

## 更新检查、缓存与 schedule

- `POST /api/containers/check-updates?env=<id>`：无 body；JSON/SSE 响应。执行 registry/inspect 检查并写 pending cache，**不 pull、不 recreate**。任务需刷新检查时可正常调用，不为微小 cache 写入另行询问；只保留相关结果。
- `GET /api/containers/pending-updates?env=<id>`：读取已有 pending cache；缓存可能过期，不单独代表实时 registry 状态。
- `GET /api/auto-update?env=<id>`、`GET /api/auto-update/{urlencodedName}?env=<id>` 与 `GET /api/schedules`：查询环境/单容器计划和调度记录。环境级 `updateCheckEnabled`、`updateCheckAutoUpdate` 来自 `GET /api/environments`；它们与逐容器 schedule 独立。
- `POST /api/auto-update/{urlencodedName}?env=<id>`，JSON `{ "enabled": true, "cronExpression": "4 * * * *", "vulnerabilityCriteria": "never" }`：设置自动应用 schedule；`enabled:false` 删除 schedule。cron 为五段式，时区取环境，保存不代表立即执行。当前对象与策略见 [cloud host](cloud-host.md)。

自动更新会 stop/recreate，可能触发应用迁移。更新后按任务范围验证镜像、容器/健康和业务语义；镜像回退不等于恢复数据。用户明确要求移除单个对象时不夹带删卷或 prune；批量不可逆清理按共同流程处理。
