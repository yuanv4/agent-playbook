# TypeScript 实践参考

读写 `.ts` / `.tsx` 文件时按需查阅，优先与 `principle-boundary-discipline` 配合。

| 规则 | 实践要点 |
| --- | --- |
| 判别联合 | 用字面量 `kind` 字段表达互斥状态，杜绝一堆可选字段的松散对象袋。 |
| 构造性建模 | 让非法值无法被构造（如 `[T, ...T[]]` 表非空、`start` + `duration` 表区间），少写事后补救判断。 |
| 品牌类型 | 用 `& { readonly __brand: "X" }` 区分同类原始值，仅在通过校验守卫后构造，禁止裸 `as`。 |
| 边界校验 | 外部数据统一标 `unknown`，在入口用 Schema 解析并推断类型（如 `z.infer`），内部信任领域类型。 |
| 禁随意断言 | 尽量避免 `as`；收窄优先级：判别 `switch` > `in` > `typeof`/`instanceof` > 真实校验守卫 > `as`。 |
| 穷举检查 | 在 `default` 分支写 `const _exhaustive: never = x;` 让编译器拦截遗漏分支。 |
| `satisfies` 优先 | 用 `satisfies` 校验结构而不丢失字面量类型。 |
| 类型复用 | 优先用 `Pick`/`Omit`/`Parameters`/`ReturnType`/`Awaited`/`typeof` 派生类型，减少手工双份维护。 |
| 命名参数对象 | 多参数函数优先收对象参数（热路径除外），降低传参错位风险。 |
| 真实测试与日志 | 不 mock 能直接运行的本机模块；生产代码用结构化日志而非散落 `console.log`。 |
