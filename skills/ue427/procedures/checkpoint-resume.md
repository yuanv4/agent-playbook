# 跨阶段检查点

每次接力、阻塞或移交前记录一份，嵌套接力按后进先出恢复。

| 字段 | 内容 |
| --- | --- |
| goal | 原业务目标、项目和版本 |
| acceptance | 目标平台、配置和验收条件 |
| phase | 当前专项阶段 |
| resume_phase | 调用方阶段和下一步 |
| evidence | 来源、回执路径、已验证事实和限制 |
| pending | 缺失事实、待验证项 |
| allowed_io | 原授权的读写范围和限制 |
| effects | 已发生的副作用、脏包与清理责任 |
| unknown_outcomes | 未决操作的 project、session、requestId、receiptPath 和 recovery |

检查点仅记录历史，绝不充当授权凭证；专项阶段结束后必须返回 `resume_phase` 并核对 `acceptance`；跨会话恢复须重新握手、重读状态、禁止自动重放写入。仅离线任务重新核对文件身份，无需连接 Editor。未决请求用原身份调用 `ue427_lookup`，未能确认则保持阻塞。
