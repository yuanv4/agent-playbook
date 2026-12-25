# 按需工程原则

只在明确调用时查同级原则。缺少相应技能时仍按主剧本执行。仅引用确实查阅且改变本次决策的原则。

| 判断 | 对应原则 |
| --- | --- |
| 输入在哪一层解析并拒绝 | `principle-boundary-discipline` |
| 谁持有状态，哪些转移合法 | `principle-model-the-domain` |
| 哪条观测能证伪根因假设 | `principle-fix-root-causes` |
| 什么证据能证明用户可见行为 | `principle-prove-it-works` |
| 重复检查能否交给工具 | `principle-build-the-lever` |
| 迁移如何分段验证和移除旧入口 | `principle-sequence-verifiable-units` |
| 删除哪层后读者仍能理解契约 | `principle-minimize-reader-load` |
| 哪些操作确定可安全重跑 | `principle-make-operations-idempotent` |
