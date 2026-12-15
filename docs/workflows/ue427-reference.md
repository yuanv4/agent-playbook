# UE4.27 按需检查

本页提供版本事实。日常资产与反射接口核对见 [ue427-develop](../../workflows/ue427/ue427-develop/SKILL.md)，依赖与系统边界变更见 [ue427-system-change](../../workflows/ue427/ue427-system-change/SKILL.md)，诊断见 [ue427-diagnose](../../workflows/ue427/ue427-diagnose/SKILL.md)。先核对目标 checkout 的引擎关联及 `Engine/Build/Build.version`。下列源码位置均相对于目标引擎根，不代表已检查本次工程。

## 反射与对象寿命

反射头的 `*.generated.h` 必须是最后一条 `#include`，不是文件最后一行。UCLASS 和类声明仍在它后面。核对 `Engine/Source/Programs/UnrealHeaderTool/Private/HeaderParser.cpp` 及 `Engine/Source/Runtime/Engine/Classes/Components/SceneComponent.h` 中的 include 顺序。

可达 UObject 中，反射系统能追踪的 `UPROPERTY()` 强对象引用参与 GC 保活。未反射裸指针不会因放在 C++ 成员中自动保活。对象本身不可达时，成员也不能自行保证存活。`UPROPERTY` 标记的弱引用仍是弱引用。

`TWeakObjectPtr<T>` 不保活对象，访问前按生命周期检查有效性。非 UObject 持有者确需强持有 UObject 时，可在 `FGCObject` 的有效注册寿命内实现 `AddReferencedObjects(FReferenceCollector&)`，显式报告所持引用。只继承而不报告对象没有效果。

按需核对目标引擎的以下实现。

- `Engine/Source/Runtime/CoreUObject/Private/UObject/GarbageCollection.cpp`
- `Engine/Source/Runtime/CoreUObject/Public/UObject/WeakObjectPtr.h`
- `Engine/Source/Runtime/CoreUObject/Public/UObject/GCObject.h`

## 模块、编辑器与蓝图消费者

`WITH_EDITOR` 包裹编辑器行为代码，`WITH_EDITORONLY_DATA` 包裹编辑器专用数据，不能互换。后者不等价于当前正在运行 Editor。核对声明、实现及序列化路径在目标配置中的一致性。

模块类型和目标来自当前 checkout 的 `.uproject`、`.uplugin`、`.Build.cs` 与 `.Target.cs`。Runtime 对 UnrealEd、UMGEditor 等模块的直接或传递依赖可能使非 Editor 目标失败。仅 Editor 构建成功不排除泄漏。不同 worktree 的依赖须分别核对。

公开蓝图函数、属性、引脚可能被原生、Blueprint、UnLua 和已保存资产消费。名称扫描只是线索，不能证明没有资产引用。改名可能影响节点 GUID、连线、实例 override、序列化数据、默认值与地图实例。消费者查询与常规核对归 `ue427-develop`，跨模块反射契约迁移归 `ue427-system-change`。

## 版本适配

默认按 UE4.27 / PhysX 工作。[4.27 物理文档](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics?application_version=4.27) 说明默认 PhysX，本工作流不推荐 Chaos。

Enhanced Input 在 [4.27 文档](https://dev.epicgames.com/documentation/en-us/unreal-engine/enhanced-input?application_version=4.27) 中是 Experimental。仅当目标 checkout 已启用插件，并有输入类配置和实际使用证据时才适用。引擎包含插件不构成迁移依据。

排除依赖 `TObjectPtr<T>`、Lumen、Nanite、World Partition、One File Per Actor、Mass Entity、Iris 的实现建议。审查须判断实际建议含义，不能把禁用说明中的术语当作建议。UE5 API 的同名示例也需回到目标 4.27 声明核实。

4.27 的 Python 暴露接口与原生 C++ 不等价。先核实实际可调用接口。局部 Niagara 展示调整在现有 GUI 中能完成时，不为填补 Python API 缺口建立新插件。NullRHI 加载证明结构，不能证明视觉、相机曝光或手感。
