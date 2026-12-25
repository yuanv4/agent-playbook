#include "ReflectedValueWriter.h"
#include "BridgeUtils.h"
#include "UObject/EnumProperty.h"
#include "UObject/TextProperty.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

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
