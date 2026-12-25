# UE4.27 版本、GC 与模块边界参考

先核对目标 checkout 的引擎关联及 `Engine/Build/Build.version`。下列引擎源码路径均相对于目标引擎根目录。

## 反射与对象寿命

- 反射头的 `*.generated.h` 必须是最后一条 `#include`（UCLASS 与类声明在其后）。核对 `Engine/Source/Programs/UnrealHeaderTool/Private/HeaderParser.cpp` 与 `Engine/Source/Runtime/Engine/Classes/Components/SceneComponent.h`。
- 可达 UObject 中，反射系统可追踪的 `UPROPERTY()` 强对象引用参与 GC 保活；未反射裸指针不会因存放在 C++ 成员中自动保活；对象自身不可达时其成员也不会保活。`UPROPERTY` 标记的弱引用仍是弱引用。
- `TWeakObjectPtr<T>` 不保活对象，访问前须按生命周期检查有效性。非 UObject 持有者确需强持有 UObject 时，可在 `FGCObject` 有效注册寿命内实现 `AddReferencedObjects(FReferenceCollector&)` 显式报告所持引用；仅继承而不报告无效。
- 引擎核对位置：`Engine/Source/Runtime/CoreUObject/Private/UObject/GarbageCollection.cpp`、`Public/UObject/WeakObjectPtr.h`、`Public/UObject/GCObject.h`。

## 模块、编辑器与蓝图消费者

- `WITH_EDITOR` 包裹编辑器行为代码，`WITH_EDITORONLY_DATA` 包裹编辑器专用数据，不可互换；后者不等价于当前正在运行 Editor。须核对声明、实现与序列化路径在目标配置中的一致性。
- 模块类型和目标以当前 checkout 的 `.uproject`、`.uplugin`、`.Build.cs` 与 `.Target.cs` 为准。Runtime 对 `UnrealEd`、`UMGEditor` 等模块的直接或传递依赖会使非 Editor 目标失败；仅 Editor 构建成功不能排除依赖泄漏；不同 worktree 须分别核对。
- 公开蓝图函数、属性、引脚可能被原生、Blueprint、UnLua 与已保存资产消费。名称扫描只是线索，不能证明无资产引用；改名可能影响节点 GUID、连线、实例 override、序列化数据、默认值与地图实例。日常消费者盘点归 [develop](../../playbooks/ue427/develop.md)，跨模块反射契约迁移归 [system-change](../../playbooks/ue427/system-change.md)。

## 版本适配（UE4.27）

- 默认按 UE4.27 / PhysX 工作（不推荐 Chaos）。
- Enhanced Input 在 UE4.27 中为 Experimental，仅当目标 checkout 已启用插件并有实际输入配置与使用证据时适用。
- 排除依赖 UE5 特性（`TObjectPtr<T>`、Lumen、Nanite、World Partition、One File Per Actor、Mass Entity、Iris）的实现建议；UE5 同名 API 示例须回到目标 4.27 头文件核实。
- 4.27 Python 暴露接口不等价于原生 C++，先核实实际可调用接口；`-NullRHI` 加载可证结构，不证明视觉、相机曝光或手感。
