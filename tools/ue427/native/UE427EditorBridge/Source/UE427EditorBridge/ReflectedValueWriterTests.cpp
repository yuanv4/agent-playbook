#if WITH_DEV_AUTOMATION_TESTS
#include "ReflectedValueWriter.h"
#include "UObject/EnumProperty.h"
#include "UObject/TextProperty.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "Misc/AutomationTest.h"
#include "UObject/UObjectIterator.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FReflectedValueResultTest, "UE427EditorBridge.Reflection.WriteResults", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FReflectedValueResultTest::RunTest(const FString& Parameters)
{
    TUniquePtr<FIntProperty> ScalarProperty(new FIntProperty(FFieldVariant(), FName(TEXT("Scalar")), RF_NoFlags));
    int32 Scalar = 42;
    FMapProperty* MapProperty = nullptr;
    FSetProperty* SetProperty = nullptr;
    for (TObjectIterator<UStruct> Type; Type && (!MapProperty || !SetProperty); ++Type)
    {
        for (TFieldIterator<FProperty> It(*Type); It && (!MapProperty || !SetProperty); ++It)
        {
            if ((*It)->HasAnyPropertyFlags(CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient)) continue;
            if (!MapProperty) MapProperty = CastField<FMapProperty>(*It);
            if (!SetProperty) SetProperty = CastField<FSetProperty>(*It);
        }
    }
    if (!MapProperty || !SetProperty) { AddError(TEXT("Loaded map and set properties required for fixture")); return false; }
    void* Map = FMemory::Malloc(MapProperty->GetSize(), MapProperty->GetMinAlignment());
    void* Set = FMemory::Malloc(SetProperty->GetSize(), SetProperty->GetMinAlignment());
    MapProperty->InitializeValue(Map);
    SetProperty->InitializeValue(Set);
    FReflectedValueWriter Writer(ReflectedValuePolicy(EReflectedValueScope::Data));
    const FReflectedValueResult MapResult = Writer.Write(MapProperty, Map, true);
    TestTrue(TEXT("map is unordered"), MapResult.bUnordered && !MapResult.bPartial && MapResult.Value->Type == EJson::Array);
    const FReflectedValueResult AfterMap = Writer.Write(ScalarProperty.Get(), &Scalar);
    TestTrue(TEXT("scalar after map is isolated"), !AfterMap.bUnordered && !AfterMap.bPartial && AfterMap.Value->AsString() == TEXT("42"));
    const FReflectedValueResult SetResult = Writer.Write(SetProperty, Set, true);
    TestTrue(TEXT("set is unordered"), SetResult.bUnordered && !SetResult.bPartial && SetResult.Value->Type == EJson::Array);
    const FReflectedValueResult AfterSet = Writer.Write(ScalarProperty.Get(), &Scalar);
    TestTrue(TEXT("scalar after set is isolated"), !AfterSet.bUnordered && !AfterSet.bPartial);

    const FReflectedValueResult Omitted = Writer.Write(nullptr, nullptr);
    TestTrue(TEXT("omission returned and marked partial"), Omitted.bPartial && Omitted.Value->AsObject()->GetStringField(TEXT("omitted")) == TEXT("unsupported_property_type"));
    const FReflectedValueResult AfterOmission = Writer.Write(ScalarProperty.Get(), &Scalar);
    TestTrue(TEXT("scalar after omission is complete while writer remains partial"), !AfterOmission.bPartial && !AfterOmission.bUnordered && Writer.IsPartial());
    FReflectedValueWriter ExplicitWriter(ReflectedValuePolicy(EReflectedValueScope::Data));
    const TSharedPtr<FJsonValue> Explicit = ExplicitWriter.Omit(TEXT("explicit"));
    TestTrue(TEXT("explicit omission retains marker and cumulative partial"), ExplicitWriter.IsPartial() && Explicit->AsObject()->GetStringField(TEXT("omitted")) == TEXT("explicit"));
    TestFalse(TEXT("explicit omission does not contaminate next write"), ExplicitWriter.Write(ScalarProperty.Get(), &Scalar).bPartial);

    TUniquePtr<FTextProperty> TextProperty(new FTextProperty(FFieldVariant(), FName(TEXT("TextArray")), RF_NoFlags));
    TextProperty->ArrayDim = 2;
    FText TextValues[2];
    const FReflectedValueResult Nested = Writer.Write(TextProperty.Get(), TextValues);
    TestTrue(TEXT("nested omissions mark the whole write partial"), Nested.bPartial && Nested.Value->AsArray().Num() == 2 && Nested.Value->AsArray()[0]->AsObject()->GetStringField(TEXT("omitted")) == TEXT("text_unavailable"));
    const FReflectedValueResult Element = Writer.Write(TextProperty.Get(), &TextValues[0], true);
    TestTrue(TEXT("element mode does not expand static array"), Element.bPartial && Element.Value->Type == EJson::Object);

    FReflectedValueWriter Niagara(ReflectedValuePolicy(EReflectedValueScope::Niagara));
    const FReflectedValueResult NiagaraMap = Niagara.Write(MapProperty, Map, true);
    TestTrue(TEXT("Niagara omits maps"), NiagaraMap.bPartial && !NiagaraMap.bUnordered && NiagaraMap.Value->AsObject()->GetStringField(TEXT("omitted")) == TEXT("unsupported_property_type"));
    const FReflectedValueResult NiagaraArray = Niagara.Write(TextProperty.Get(), TextValues);
    TestTrue(TEXT("Niagara omits static arrays"), NiagaraArray.bPartial && NiagaraArray.Value->AsObject()->GetStringField(TEXT("omitted")) == TEXT("unsupported_static_array"));
    MapProperty->DestroyValue(Map);
    SetProperty->DestroyValue(Set);
    FMemory::Free(Map);
    FMemory::Free(Set);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FReflectedValueTraversalTest, "UE427EditorBridge.Reflection.TraversalScopes", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FReflectedValueTraversalTest::RunTest(const FString& Parameters)
{
    UClass* EmitterClass = FindObject<UClass>(nullptr, TEXT("/Script/Niagara.NiagaraEmitter"));
    UObject* Emitter = EmitterClass ? NewObject<UObject>(GetTransientPackage(), EmitterClass) : nullptr;
    FProperty* Property = EmitterClass ? FindFProperty<FProperty>(EmitterClass, TEXT("bLocalSpace")) : nullptr;
    void* Value = (Emitter && Property) ? Property->ContainerPtrToValuePtr<void>(Emitter) : nullptr;
    if (!Value)
    {
        AddError(TEXT("Niagara emitter bool property unavailable; traversal test cannot run"));
        return false;
    }
    FReflectedValueTraversal Traversal;
    {
        FReflectedValueTraversal::FScope Active(Traversal, Property, Value, false);
        TestTrue(TEXT("first entry accepted"), Active.Entered);
        FReflectedValueTraversal::FScope Repeat(Traversal, Property, Value, false);
        TestFalse(TEXT("active repeated value rejected"), Repeat.Entered);
    }
    {
        FReflectedValueTraversal::FScope AfterExit(Traversal, Property, Value, false);
        TestTrue(TEXT("same value accepted after scope exit"), AfterExit.Entered);
    }
    {
        FReflectedValueTraversal::FScope Left(Traversal, Property, Value, false);
        int32 SiblingStorage = 7;
        FReflectedValueTraversal::FScope Sibling(Traversal, Property, &SiblingStorage, false);
        TestTrue(TEXT("sibling storage allowed while first branch active"), Sibling.Entered);
    }
    return true;
}
#endif
