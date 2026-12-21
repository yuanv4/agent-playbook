#include "ReflectedValueWriter.h"
#include "BridgeUtils.h"
#include "UObject/EnumProperty.h"
#include "UObject/TextProperty.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#if WITH_DEV_AUTOMATION_TESTS
#include "Misc/AutomationTest.h"
#include "UObject/UObjectIterator.h"
#endif

namespace
{
FReflectedValuePolicy MakePolicy(EReflectedValueScope Scope)
{
    FReflectedValuePolicy Policy;
    switch (Scope)
    {
    case EReflectedValueScope::Data:
        Policy.bSkipTransient = true;
        Policy.bOmitWeakAndLazy = true;
        Policy.bEnumUnknownAsObject = true;
        break;
    case EReflectedValueScope::Material:
        Policy.bSkipTransient = true;
        Policy.bOmitWeakAndLazy = true;
        break;
    case EReflectedValueScope::Niagara:
        // Niagara keeps its historical envelope: no transient filtering, static arrays,
        // maps and sets are explicit omissions, weak/lazy references resolve as leaves.
        Policy.bSkipTransient = false;
        Policy.bExpandStaticArrays = false;
        Policy.bExpandMapsAndSets = false;
        Policy.bOmitWeakAndLazy = false;
        Policy.bOmitRawParameterBytes = true;
        Policy.NonFiniteReason = TEXT("non_finite_number");
        break;
    case EReflectedValueScope::Defaults:
    default:
        Policy.bSkipTransient = true;
        Policy.bOmitWeakAndLazy = true;
        break;
    }
    return Policy;
}
}

// One table: every per-view reflected-value policy is declared here and nowhere else.
const FReflectedValuePolicy& ReflectedValuePolicy(EReflectedValueScope Scope)
{
    static const FReflectedValuePolicy Table[] = {
        MakePolicy(EReflectedValueScope::Defaults),
        MakePolicy(EReflectedValueScope::Data),
        MakePolicy(EReflectedValueScope::Material),
        MakePolicy(EReflectedValueScope::Niagara),
    };
    const int32 TableSize = static_cast<int32>(UE_ARRAY_COUNT(Table));
    const int32 Index = FMath::Clamp(static_cast<int32>(Scope), 0, TableSize - 1);
    return Table[Index];
}

FReflectedValueWriter::FReflectedValueWriter(const FReflectedValuePolicy& InPolicy, FPropertyReadBudgetState* InBudget)
    : Budget(InBudget), Policy(InPolicy)
{
}

TSharedPtr<FJsonValue> FReflectedValueWriter::Omit(const TCHAR* Reason)
{
    bPartial = true;
    bWritePartial = true;
    TSharedRef<FJsonObject> Marker = MakeShared<FJsonObject>();
    Marker->SetStringField(TEXT("omitted"), Reason);
    return MakeShared<FJsonValueObject>(Marker);
}

FReflectedValueResult FReflectedValueWriter::Write(FProperty* Property, const void* Data, bool bElement)
{
    bWritePartial = false;
    bUnordered = false;
    FReflectedValueResult Result;
    Result.Value = WriteRecursive(Property, Data, bElement);
    Result.bPartial = bWritePartial;
    Result.bUnordered = bUnordered;
    return Result;
}

TSharedPtr<FJsonValue> FReflectedValueWriter::String(const FString& Value)
{
    if (Budget && !Budget->String(Value)) return Omit(TEXT("read_budget_exhausted"));
    return MakeShared<FJsonValueString>(Value);
}
bool FReflectedValueWriter::VisitSlot()
{
    return !Budget || Budget->Charge(32, 1);
}
TSharedPtr<FJsonValue> FReflectedValueWriter::WriteRecursive(FProperty* Property, const void* Data, bool bElement)
{
    if (!Budget) return WriteValue(Property, Data, bElement);
    if (Budget->bExhausted || Budget->Depth >= Budget->Limits.MaxDepth || !Budget->Charge(64, 1))
    {
        Budget->bExhausted = true;
        return Omit(TEXT("read_budget_exhausted"));
    }
    TGuardValue<int32> Depth(Budget->Depth, Budget->Depth + 1);
    return WriteValue(Property, Data, bElement);
}

TSharedPtr<FJsonValue> FReflectedValueWriter::WriteValue(FProperty* Property, const void* Data, bool bElement)
{
    if (!Property) return Omit(TEXT("unsupported_property_type"));
    FReflectedValueTraversal::FScope Scope(Traversal, Property, Data, bElement);
    if (!Scope.Entered) return Omit(TEXT("cyclic_value"));
    if (Policy.bSkipTransient &&
        (Property->HasAnyPropertyFlags(CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient) ||
            CastField<FDelegateProperty>(Property) || CastField<FMulticastDelegateProperty>(Property)))
    {
        return Omit(Policy.TransientReason);
    }
    if (Property->ArrayDim > 1 && !bElement)
    {
        if (!Policy.bExpandStaticArrays) return Omit(Policy.StaticArrayReason);
        FJsonValues Values;
        for (int32 Index = 0; Index < Property->ArrayDim; ++Index)
        {
            if (!VisitSlot()) { Values.Add(Omit(TEXT("read_budget_exhausted"))); break; }
            Values.Add(WriteRecursive(Property, static_cast<const uint8*>(Data) + Index * Property->ElementSize, true));
        }
        return MakeShared<FJsonValueArray>(Values);
    }
    if (FBoolProperty* BoolProperty = CastField<FBoolProperty>(Property))
    {
        return MakeShared<FJsonValueBoolean>(BoolProperty->GetPropertyValue(Data));
    }
    if (FEnumProperty* EnumProperty = CastField<FEnumProperty>(Property))
    {
        // Guard the lazy enum pointer: a missing enum must omit, never dereference.
        if (!EnumProperty->GetEnum()) return Omit(TEXT("enum_unavailable"));
        const int64 Number = EnumProperty->GetUnderlyingProperty()->GetSignedIntPropertyValue(Data);
        const FString Name = EnumProperty->GetEnum()->GetNameStringByValue(Number);
        if (Name.IsEmpty())
        {
            if (Policy.bEnumUnknownAsObject)
            {
                TSharedRef<FJsonObject> Unknown = MakeShared<FJsonObject>();
                Unknown->SetStringField(TEXT("enum_unknown_numeric"), LexToString(Number));
                return MakeShared<FJsonValueObject>(Unknown);
            }
            return Omit(TEXT("enum_unknown_value"));
        }
        return String(Name);
    }
    if (FNumericProperty* NumericProperty = CastField<FNumericProperty>(Property))
    {
        if (NumericProperty->IsFloatingPoint())
        {
            const double Number = NumericProperty->GetFloatingPointPropertyValue(Data);
            if (!FMath::IsFinite(Number)) return Omit(Policy.NonFiniteReason);
            return MakeShared<FJsonValueNumber>(Number);
        }
        return String(NumericProperty->GetNumericPropertyValueToString(Data));
    }
    if (FSoftObjectProperty* SoftProperty = CastField<FSoftObjectProperty>(Property))
    {
        return String(SoftProperty->GetPropertyValue(Data).ToSoftObjectPath().ToString());
    }
    if (CastField<FWeakObjectProperty>(Property) || CastField<FLazyObjectProperty>(Property))
    {
        if (Policy.bOmitWeakAndLazy) return Omit(Policy.WeakLazyReason);
    }
    if (FObjectPropertyBase* ObjectProperty = CastField<FObjectPropertyBase>(Property))
    {
        return String(ObjectPath(ObjectProperty->GetObjectPropertyValue(Data)));
    }
    if (FNameProperty* NameProperty = CastField<FNameProperty>(Property))
    {
        return String(NameProperty->GetPropertyValue(Data).ToString());
    }
    if (FStrProperty* StringProperty = CastField<FStrProperty>(Property))
    {
        const FString& Stored = StringProperty->GetPropertyValue(Data);
        return String(Stored);
    }
    // FText conversion may invoke custom text history outside this reflected-data scope.
    if (CastField<FTextProperty>(Property)) return Omit(TEXT("text_unavailable"));
    if (FStructProperty* StructProperty = CastField<FStructProperty>(Property))
    {
        // Guard the struct pointer: a missing struct must omit, never dereference.
        if (!StructProperty->Struct) return Omit(TEXT("struct_unavailable"));
        TSharedRef<FJsonObject> Value = MakeShared<FJsonObject>();
        for (TFieldIterator<FProperty> It(StructProperty->Struct); It; ++It)
        {
            if (!VisitSlot()) { Value->SetField(TEXT("__omitted"), Omit(TEXT("read_budget_exhausted"))); break; }
            FProperty* Field = *It;
            const FString FieldName = Field->GetName();
            if (Budget && !Budget->String(FieldName)) { Value->SetField(TEXT("__omitted"), Omit(TEXT("read_budget_exhausted"))); break; }
            if (Policy.bOmitRawParameterBytes && (FieldName == TEXT("ParameterData") || FieldName == TEXT("VarData")))
            {
                Value->SetField(FieldName, Omit(TEXT("raw_parameter_bytes_not_decoded")));
            }
            else
            {
                Value->SetField(FieldName, WriteRecursive(Field, Field->ContainerPtrToValuePtr<void>(Data)));
            }
        }
        return MakeShared<FJsonValueObject>(Value);
    }
    if (FArrayProperty* ArrayProperty = CastField<FArrayProperty>(Property))
    {
        FScriptArrayHelper Helper(ArrayProperty, Data);
        FJsonValues Values;
        for (int32 Index = 0; Index < Helper.Num(); ++Index)
        {
            if (!VisitSlot()) { Values.Add(Omit(TEXT("read_budget_exhausted"))); break; }
            Values.Add(WriteRecursive(ArrayProperty->Inner, Helper.GetRawPtr(Index)));
        }
        return MakeShared<FJsonValueArray>(Values);
    }
    if (Policy.bExpandMapsAndSets)
    {
        if (FMapProperty* MapProperty = CastField<FMapProperty>(Property))
        {
            bUnordered = true;
            FScriptMapHelper Helper(MapProperty, Data);
            FJsonValues Values;
            for (int32 Index = 0; Index < Helper.GetMaxIndex(); ++Index)
            {
                if (!VisitSlot()) { Values.Add(Omit(TEXT("read_budget_exhausted"))); break; }
                if (!Helper.IsValidIndex(Index)) continue;
                TSharedRef<FJsonObject> Pair = MakeShared<FJsonObject>();
                Pair->SetField(TEXT("key"), WriteRecursive(MapProperty->KeyProp, Helper.GetKeyPtr(Index)));
                Pair->SetField(TEXT("value"), WriteRecursive(MapProperty->ValueProp, Helper.GetValuePtr(Index)));
                Values.Add(MakeShared<FJsonValueObject>(Pair));
            }
            return MakeShared<FJsonValueArray>(Values);
        }
        if (FSetProperty* SetProperty = CastField<FSetProperty>(Property))
        {
            bUnordered = true;
            FScriptSetHelper Helper(SetProperty, Data);
            FJsonValues Values;
            for (int32 Index = 0; Index < Helper.GetMaxIndex(); ++Index)
            {
                if (!VisitSlot()) { Values.Add(Omit(TEXT("read_budget_exhausted"))); break; }
                if (!Helper.IsValidIndex(Index)) continue;
                Values.Add(WriteRecursive(SetProperty->ElementProp, Helper.GetElementPtr(Index)));
            }
            return MakeShared<FJsonValueArray>(Values);
        }
    }
    return Omit(TEXT("unsupported_property_type"));
}

#if WITH_DEV_AUTOMATION_TESTS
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
