# UE4.27 按需检查

先核对当前工作树的引擎关联和 `Engine/Build/Build.version`。以下路径相对于目标引擎根目录。从 [Altair 工程模式](../../../skills/altair-mode/SKILL.md) 选择 [develop](../../../skills/altair-mode/playbooks/ue427/develop.md)、[system-change](../../../skills/altair-mode/playbooks/ue427/system-change.md)、[diagnose](../../../skills/altair-mode/playbooks/ue427/diagnose.md)、[build-package](../../../skills/altair-mode/playbooks/ue427/build-package.md)。

## 反射与对象寿命

把 `*.generated.h` 放在反射头的最后一条 `#include`，其后仍可有 UCLASS 和类声明。核对 `Engine/Source/Programs/UnrealHeaderTool/Private/HeaderParser.cpp` 和 `Engine/Source/Runtime/Engine/Classes/Components/SceneComponent.h`。

可达 UObject 中，GC 会追踪 `UPROPERTY()` 强对象引用。持有者不可达时，该成员无法单独保活目标。未反射的裸指针和弱引用都不保活，给弱引用加 `UPROPERTY` 也不改变这一点。

访问 `TWeakObjectPtr<T>` 前检查有效性。非 UObject 持有者需要强持有时，在 `FGCObject` 有效注册期内通过 `AddReferencedObjects(FReferenceCollector&)` 显式报告引用，仅继承无效。

在目标引擎中核对 GC 与弱引用实现。

- `Engine/Source/Runtime/CoreUObject/Private/UObject/GarbageCollection.cpp`
- `Engine/Source/Runtime/CoreUObject/Public/UObject/WeakObjectPtr.h`
- `Engine/Source/Runtime/CoreUObject/Public/UObject/GCObject.h`

## 模块、编辑器与蓝图消费者

用 `WITH_EDITOR` 包裹编辑器行为，用 `WITH_EDITORONLY_DATA` 包裹编辑器专用数据。两者不可互换，后者也不能判断 Editor 是否正在运行。按目标配置核对声明、实现与序列化路径。

逐个工作树核对 `.uproject`、`.uplugin`、`.Build.cs` 与 `.Target.cs`。Runtime 直接或间接依赖 UnrealEd、UMGEditor 等模块时，Editor 构建可能成功，非 Editor 目标仍可能失败。

改名公开蓝图函数、属性或引脚前，检查原生代码、Blueprint、UnLua 和已保存资产中的引用。仅搜索名称无法排除资产引用。逐项核对节点 GUID、连线、实例覆盖、序列化数据、默认值与地图实例。

## 版本适配

默认按 UE4.27 / PhysX 工作。[4.27 物理文档](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics?application_version=4.27) 说明默认 PhysX，本工作流不推荐 Chaos。

Enhanced Input 在 [4.27 文档](https://dev.epicgames.com/documentation/en-us/unreal-engine/enhanced-input?application_version=4.27) 中是 Experimental。仅当目标 checkout 已启用插件，并有输入类配置和实际使用证据时才适用。引擎包含插件不构成迁移依据。

排除依赖 `TObjectPtr<T>`、Lumen、Nanite、World Partition、One File Per Actor、Mass Entity、Iris 的实现建议。审查须判断实际建议含义，不能把禁用说明中的术语当作建议。UE5 API 的同名示例也需回到目标 4.27 声明核实。

4.27 的 Python 暴露接口与原生 C++ 不等价。先核实实际可调用接口。局部 Niagara 展示调整在现有 GUI 中能完成时，不为填补 Python API 缺口建立新插件。NullRHI 加载证明结构，不能证明视觉、相机曝光或手感。
