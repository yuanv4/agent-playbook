#include "DataStructValue.h"
#include "DataScalarValue.h"
#include "DataScalarContainerValue.h"
#include "Engine/UserDefinedStruct.h"
#include "Kismet2/StructureEditorUtils.h"
#include "ReflectedFields.h"
#include "UObject/StructOnScope.h"
#include "UObject/UnrealType.h"

namespace DataStructValue
{
using J = TSharedPtr<FJsonObject>;
bool Fields(const J& Value, std::initializer_list<const TCHAR*> Required, std::initializer_list<const TCHAR*> Optional = {})
{
    if (!Value.IsValid()) return false; TSet<FString> Allowed;
    for (const TCHAR* Key : Required) { if (!Value->HasField(Key)) return false; Allowed.Add(Key); }
    for (const TCHAR* Key : Optional) Allowed.Add(Key);
    for (const auto& Pair : Value->Values) if (!Allowed.Contains(Pair.Key)) return false;
    return true;
}
bool Text(const FString& Value, int32 Limit)
{
    if (Value.IsEmpty() || Value.Len() > Limit || Value.TrimStartAndEnd() != Value) return false;
    for (TCHAR C : Value) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false;
    return true;
}
bool Guid(const FString& Value)
{
    FGuid Parsed; return Value.Len() == 32 && FGuid::ParseExact(Value, EGuidFormats::Digits, Parsed) && Parsed.IsValid() && Parsed.ToString(EGuidFormats::Digits).ToLower() == Value;
}
bool Object(const J& Parent, const TCHAR* Key, J& Out)
{
    const TSharedPtr<FJsonObject>* Ptr = nullptr; if (!Parent.IsValid() || !Parent->TryGetObjectField(Key, Ptr) || !Ptr || !Ptr->IsValid()) return false; Out = *Ptr; return true;
}
bool Scalar(const J& Value, FComponentScalar& Out)
{
    return ParseDataScalarValue(Value, Out);
}
bool Eligible(const FProperty* Property)
{
    return Property && Property->ArrayDim == 1 && Property->HasAnyPropertyFlags(CPF_Edit)
        && !Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnTemplate | CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient | CPF_InstancedReference | CPF_ContainsInstancedReference);
}
bool Structure(UScriptStruct* Struct, TArray<FProperty*>& Properties, TMap<FString, FString>& FieldGuids)
{
    if (!IsValid(Struct) || Struct->IsUnreachable()) return false;
    UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct);
    if (User) {
        if (User->GetClass() != UUserDefinedStruct::StaticClass() || User->Status != UDSS_UpToDate || User->PrimaryStruct.IsValid() || !User->Guid.IsValid()) return false;
    } else {
        const FString Name = Struct->GetPathName();
        const bool Known = (Name == TEXT("/Script/CoreUObject.Vector") && Struct == TBaseStructure<FVector>::Get()) || (Name == TEXT("/Script/CoreUObject.Vector2D") && Struct == TBaseStructure<FVector2D>::Get()) || (Name == TEXT("/Script/CoreUObject.Rotator") && Struct == TBaseStructure<FRotator>::Get()) || (Name == TEXT("/Script/CoreUObject.Quat") && Struct == TBaseStructure<FQuat>::Get()) || (Name == TEXT("/Script/CoreUObject.Transform") && Struct == TBaseStructure<FTransform>::Get()) || (Name == TEXT("/Script/CoreUObject.LinearColor") && Struct == TBaseStructure<FLinearColor>::Get());
        if (!Known) return false;
    }
    for (TFieldIterator<FProperty> It(Struct, EFieldIteratorFlags::IncludeSuper); It; ++It) { if (Properties.Num() >= 16 || !Eligible(*It)) return false; Properties.Add(*It); }
    if (Properties.Num() == 0) return false;
    if (User) {
        FPropertyReadBudget Limits; FPropertyReadBudgetState Budget(Limits);
        auto Identity = ReflectedFields::SchemaIdentity(User, Properties, &Budget);
        bool Valid = false; const TArray<TSharedPtr<FJsonValue>>* FieldsArray = nullptr;
        if (!Identity->TryGetBoolField(TEXT("identity_valid"), Valid) || !Valid || !Identity->TryGetArrayField(TEXT("fields"), FieldsArray) || !FieldsArray || FieldsArray->Num() != Properties.Num()) return false;
        for (const auto& Item : *FieldsArray) { const J Field = Item->AsObject(); FString Name, Id; bool FieldValid = false; if (!Field.IsValid() || !Field->TryGetStringField(TEXT("name"), Name) || !Field->TryGetStringField(TEXT("guid"), Id) || !Guid(Id) || !Field->TryGetBoolField(TEXT("identity_valid"), FieldValid) || !FieldValid || FieldGuids.Contains(Name)) return false; FGuid Parsed; if (!FGuid::ParseExact(Id, EGuidFormats::Digits, Parsed)) return false; const FName FieldName(*Name, FNAME_Find); FProperty* Property = FindFProperty<FProperty>(User, FieldName); if (FieldName == NAME_None || FieldName.ToString() != Name || FStructureEditorUtils::GetGuidFromPropertyName(FieldName) != Parsed || FStructureEditorUtils::GetPropertyByGuid(User, Parsed) != Property) return false; FieldGuids.Add(Name, Id); }
    }
    return true;
}
bool SafeLayout(UScriptStruct* Struct, int32 Depth, int32& Work)
{
    if (Depth > 4 || ++Work > 128) return false; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Structure(Struct, Properties, Guids)) return false;
    for (FProperty* Property : Properties) {
        if (++Work > 128) return false;
        if (FStructProperty* Nested = CastField<FStructProperty>(Property)) { if (!SafeLayout(Nested->Struct, Depth + 1, Work)) return false; }
        else if (IsDataScalarContainerProperty(Property)) continue;
        else if (!CastField<FBoolProperty>(Property) && !CastField<FIntProperty>(Property) && !CastField<FFloatProperty>(Property) && !CastField<FNameProperty>(Property) && !CastField<FStrProperty>(Property) && !CastField<FEnumProperty>(Property) && !CastField<FByteProperty>(Property)) return false;
    }
    return true;
}
bool Observed(FStructProperty* Property, const void* Address, int32 Depth, int32& Work)
{
    if (!Property || !Address || Depth > 4 || ++Work > 128) return false; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Structure(Property->Struct, Properties, Guids)) return false;
    for (FProperty* Child : Properties) { if (++Work > 128) return false; const void* ChildAddress = Child->ContainerPtrToValuePtr<void>(Address); if (auto* Nested = CastField<FStructProperty>(Child)) { if (!Observed(Nested, ChildAddress, Depth + 1, Work)) return false; } else if (IsDataScalarContainerProperty(Child) && !DataScalarContainerObservedSafe(Child, ChildAddress, Work)) return false; } return true;
}
bool Populate(FStructProperty* Property, void* Address, const J& Value, bool CheckTransform, int32 Depth, FString& Error)
{
    if (!Property || !Address || !Value.IsValid() || Depth > 4) return false;
    UScriptStruct* Struct = Property->Struct; TArray<FProperty*> Properties; TMap<FString, FString> Guids;
    if (!Structure(Struct, Properties, Guids)) return false;
    FString Path, StructGuid; J Values;
    if (!Value->TryGetStringField(TEXT("structPath"), Path) || Path != Struct->GetPathName() || !Object(Value, TEXT("fields"), Values) || Values->Values.Num() != Properties.Num()) return false;
    if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct)) { if (!Value->TryGetStringField(TEXT("structGuid"), StructGuid) || StructGuid != User->Guid.ToString(EGuidFormats::Digits).ToLower()) return false; }
    else if (Value->HasField(TEXT("structGuid"))) return false;
    for (FProperty* Child : Properties) {
        const TSharedPtr<FJsonObject>* EntryPtr = nullptr; if (!Values->TryGetObjectField(Child->GetName(), EntryPtr) || !EntryPtr || !EntryPtr->IsValid()) return false;
        const J& Entry = *EntryPtr; FString Owner, FieldGuid; J Inner;
        if (!Entry->TryGetStringField(TEXT("owner"), Owner) || !Child->GetOwnerStruct() || Owner != Child->GetOwnerStruct()->GetPathName() || !Object(Entry, TEXT("value"), Inner)) return false;
        if (Guids.Num()) { const FString* ExpectedGuid = Guids.Find(Child->GetName()); if (!ExpectedGuid || !Entry->TryGetStringField(TEXT("fieldGuid"), FieldGuid) || FieldGuid != *ExpectedGuid) return false; }
        else if (Entry->HasField(TEXT("fieldGuid"))) return false;
        void* ChildAddress = Child->ContainerPtrToValuePtr<void>(Address);
        if (FStructProperty* Nested = CastField<FStructProperty>(Child)) { if (!Populate(Nested, ChildAddress, Inner, CheckTransform, Depth + 1, Error)) return false; }
        else if (IsDataScalarContainerProperty(Child)) { if (!WriteDataScalarContainerValue(Child, ChildAddress, Inner)) return false; }
        else { FComponentPropertyLocation Location; Location.Leaf = Child; Location.Address = ChildAddress; Location.Chain.Add(Child); FComponentScalar ScalarValue; if (!Scalar(Inner, ScalarValue) || !ValidateComponentScalar(Location, ScalarValue, Error) || !WriteComponentScalar(Location, ScalarValue, Error)) return false; }
    }
    if (CheckTransform && Struct->GetPathName() == TEXT("/Script/CoreUObject.Transform") && !reinterpret_cast<const FTransform*>(Address)->IsRotationNormalized()) { Error = TEXT("data_transform_rotation_invalid"); return false; }
    return true;
}
J Snapshot(FStructProperty* Property, const void* Address, int32 Depth, int32& Work, FString& Error)
{
    if (!Property || !Address) return nullptr; if (Depth > 4 || ++Work > 128) { Error = TEXT("data_snapshot_incomplete"); return nullptr; }
    UScriptStruct* Struct = Property->Struct; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Structure(Struct, Properties, Guids)) return nullptr;
    auto Result = MakeShared<FJsonObject>(); Result->SetStringField(TEXT("type"), TEXT("struct")); Result->SetStringField(TEXT("structPath"), Struct->GetPathName());
    if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct)) Result->SetStringField(TEXT("structGuid"), User->Guid.ToString(EGuidFormats::Digits).ToLower());
    auto FieldsObject = MakeShared<FJsonObject>();
    for (FProperty* Child : Properties) {
        const void* ChildAddress = Child->ContainerPtrToValuePtr<void>(Address); auto Entry = MakeShared<FJsonObject>(); Entry->SetStringField(TEXT("owner"), Child->GetOwnerStruct()->GetPathName());
        if (const FString* Id = Guids.Find(Child->GetName())) Entry->SetStringField(TEXT("fieldGuid"), *Id);
        J Inner;
        if (FStructProperty* Nested = CastField<FStructProperty>(Child)) Inner = Snapshot(Nested, ChildAddress, Depth + 1, Work, Error);
        else if (IsDataScalarContainerProperty(Child)) { bool Limited = false; Inner = SnapshotDataScalarContainerValue(Child, ChildAddress, &Limited); if (!Inner.IsValid()) { if (Limited) Error = TEXT("data_snapshot_incomplete"); return nullptr; } Work += Inner->GetArrayField(TEXT("values")).Num() * 2 + 1; if (Work > 128) { Error = TEXT("data_snapshot_incomplete"); return nullptr; } }
        else { if (++Work > 128) { Error = TEXT("data_snapshot_incomplete"); return nullptr; } if (FStrProperty* String = CastField<FStrProperty>(Child)) if (String->GetPropertyValue(ChildAddress).Len() > 1024) return nullptr; FComponentPropertyLocation Location; Location.Leaf = Child; Location.Address = const_cast<void*>(ChildAddress); Location.Chain.Add(Child); FComponentScalar ScalarValue, Parsed; if (!ReadComponentScalar(Location, ScalarValue, Error)) return nullptr; Inner = DataScalarJson(ScalarValue); if (!Scalar(Inner, Parsed)) return nullptr; }
        if (!Inner.IsValid()) return nullptr; Entry->SetObjectField(TEXT("value"), Inner); FieldsObject->SetObjectField(Child->GetName(), Entry);
    }
    Result->SetObjectField(TEXT("fields"), FieldsObject); return Result;
}
}

bool ParseDataStructValue(const TSharedPtr<FJsonObject>& Value, int32 Depth, int32& Work)
{
    using namespace DataStructValue;
    if (!Value.IsValid() || Depth > 4 || ++Work > 512) return false;
    FString Type; if (!Value->TryGetStringField(TEXT("type"), Type)) return false;
    if (Type != TEXT("struct")) { if (ParseDataScalarContainerValue(Value)) { Work += Value->GetArrayField(TEXT("values")).Num() * 2; return Work <= 512; } FComponentScalar Item; return Scalar(Value, Item); }
    FString Path, Id; J Members;
    if (!Fields(Value, {TEXT("type"), TEXT("structPath"), TEXT("fields")}, {TEXT("structGuid")}) || !Value->TryGetStringField(TEXT("structPath"), Path) || !Text(Path, 1024) || !Path.StartsWith(TEXT("/")) || (Value->HasField(TEXT("structGuid")) && (!Value->TryGetStringField(TEXT("structGuid"), Id) || !Guid(Id))) || !Object(Value, TEXT("fields"), Members) || Members->Values.Num() < 1 || Members->Values.Num() > 16) return false;
    TSet<FString> Names;
    for (const auto& Pair : Members->Values) {
        if (!Text(Pair.Key, 256) || Names.Contains(Pair.Key.ToLower())) return false; Names.Add(Pair.Key.ToLower());
        J Entry = Pair.Value.IsValid() ? Pair.Value->AsObject() : nullptr, Inner; FString Owner, FieldGuid;
        if (!Fields(Entry, {TEXT("owner"), TEXT("value")}, {TEXT("fieldGuid")}) || !Entry->TryGetStringField(TEXT("owner"), Owner) || !Text(Owner, 1024) || !Owner.StartsWith(TEXT("/")) || (Entry->HasField(TEXT("fieldGuid")) && (!Entry->TryGetStringField(TEXT("fieldGuid"), FieldGuid) || !Guid(FieldGuid))) || !Object(Entry, TEXT("value"), Inner) || !ParseDataStructValue(Inner, Depth + 1, Work)) return false;
    }
    return true;
}

bool DataStructPropertySupported(FProperty* Property)
{
    FStructProperty* Struct = CastField<FStructProperty>(Property); int32 Work = 0; return Struct && Struct->ArrayDim == 1 && DataStructValue::SafeLayout(Struct->Struct, 0, Work);
}
bool DataStructValueObservedSafe(FProperty* Property, const void* Address, int32& Work)
{
    return DataStructPropertySupported(Property) && DataStructValue::Observed(CastField<FStructProperty>(Property), Address, 0, Work);
}
bool MaterializeDataStructValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, bool CheckTransform, FString& Error)
{
    FStructProperty* Struct = CastField<FStructProperty>(Property); return Address && DataStructPropertySupported(Property) && DataStructValue::Populate(Struct, Address, Value, CheckTransform, 0, Error);
}
bool DataStructValueMatches(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, FString& Error)
{
    FStructProperty* Struct = CastField<FStructProperty>(Property); int32 Work = 0; if (!Struct || !DataStructValueObservedSafe(Property, Address, Work)) return false;
    FStructOnScope Temporary(Struct->Struct); if (!DataStructValue::Populate(Struct, Temporary.GetStructMemory(), Value, false, 0, Error)) return false;
    return Struct->Identical(Address, Temporary.GetStructMemory(), PPF_None);
}
bool DataStructValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value, FString& Error)
{
    FStructProperty* Struct = CastField<FStructProperty>(Property); int32 Work = 0; if (!Struct || !DataStructValue::SafeLayout(Struct->Struct, 0, Work)) return false;
    FStructOnScope Temporary(Struct->Struct); if (!DataStructValue::Populate(Struct, Temporary.GetStructMemory(), Value, true, 0, Error)) return false; Work = 0; return DataStructValueObservedSafe(Property, Temporary.GetStructMemory(), Work) && SnapshotDataStructValue(Property, Temporary.GetStructMemory(), Error).IsValid();
}
bool WriteDataStructValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, FString& Error)
{
    FStructProperty* Struct = CastField<FStructProperty>(Property); int32 Work = 0; if (!Struct || !DataStructValueObservedSafe(Property, Address, Work)) return false;
    FStructOnScope Temporary(Struct->Struct); if (!DataStructValue::Populate(Struct, Temporary.GetStructMemory(), Value, true, 0, Error)) return false; Work = 0; if (!DataStructValueObservedSafe(Property, Temporary.GetStructMemory(), Work) || !SnapshotDataStructValue(Property, Temporary.GetStructMemory(), Error).IsValid()) return false;
    Struct->CopyCompleteValue(Address, Temporary.GetStructMemory()); return true;
}
TSharedPtr<FJsonObject> SnapshotDataStructValue(FProperty* Property, const void* Address, FString& Error)
{
    Error.Reset(); FStructProperty* Struct = CastField<FStructProperty>(Property); int32 Work = 0; if (!Struct || !DataStructValue::SafeLayout(Struct->Struct, 0, Work)) return nullptr; Work = 0; auto Value = DataStructValue::Snapshot(Struct, Address, 0, Work, Error); Work = 0; return Value.IsValid() && ParseDataStructValue(Value, 0, Work) ? Value : nullptr;
}
