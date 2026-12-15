---
name: typescript-best-practices
description: 开发 Cocos 或其他 TypeScript 项目时，检查组件状态、外部输入和类型收窄，用编译检查和实际行为验证改动。
disable-model-invocation: true
---

# 用类型表达业务约束

先读项目当前的编译选项、数据来源和调用方。挑一条真实数据流，从输入到消费处逐段检查。只读审查时指出允许错误穿过的具体位置和最小改法。

在 Cocos Creator 中，沿一个场景或预制体追踪属性绑定、组件启用、事件订阅与释放。核对当前引擎版本和实际资源引用。编辑器注入的属性即使带有非空断言，仍要验证未绑定、节点销毁和异步加载晚于场景切换的情况。

## 在入口建立可信类型

- 文件、网络、跨进程消息和反序列化结果均以 `unknown` 接收，显式处理解析失败，避免让 `any` 进入业务层。优先复用仓库已有的运行时校验规则，并由它推导类型。把通用键值对象留在解析层，内部传递有明确名称的领域类型。
- 先用 `kind` 分支收窄已知联合，再考虑 `in`、`typeof`、`instanceof`。对未知值用 `in` 前先确认是非空对象。手写 `isX` 或 `hasX` 时逐项证明声明的约束，不能只看某个字段存在。
- 原始值容易混用时，引入品牌类型，只让真实校验产生品牌。发现 `as`、`!` 或「绝不会发生」的异常，追查入口缺失的校验和过宽的返回类型。只有已验证且编译器无法表达的事实才在局部断言。

## 让调用者只能组合合法状态

例如约定场景标识由 `scene_` 和十进制数字组成。用一个判别字段关联加载状态与必需的数据，新增分支时由 `never` 暴露遗漏。

```ts
type SceneId = string & { readonly __brand: 'SceneId' }
function isSceneId(value: unknown): value is SceneId {
  return typeof value === 'string' && /^scene_[0-9]+$/.test(value)
}

type SceneState =
  | { kind: 'loading' }
  | { kind: 'ready', id: SceneId }
  | { kind: 'failed', message: string }

function caption(state: SceneState): string {
  switch (state.kind) {
    case 'loading': return '加载中'
    case 'ready': return state.id
    case 'failed': return state.message
    default: {
      const unhandled: never = state
      return unhandled
    }
  }
}
```

空数组求和有合理结果，继续用 `T[]`。读取首项时，允许缺失就返回 `T | undefined`，必须有值就让入口校验后传入 `readonly [T, ...T[]]`。成对数据可用 `[T, T][]`。时间段用起点和经校验的非负时长表示，再推导终点。

## 减少重复并验证

从现有声明或生成类型用 `Pick`、`Omit`、`typeof`、`Parameters`、`ReturnType`、`Awaited` 推导所需部分。配置常量用 `satisfies` 检查形状，保留有用的字面量推断。多个易错位参数用具名对象，逐帧等热点先评估额外分配。

用项目实际配置运行类型检查。验证无效标识、空输入、缺少字段和未处理的新分支，区分编译期拒绝与运行时失败。尽量走真实组件和资源释放路径，界面改动在运行版本验证，仅替代本地无法运行的依赖。线上诊断用带事件名和关联标识的结构化日志。报告消除的非法状态、实测结果及仍需信任的边界。
