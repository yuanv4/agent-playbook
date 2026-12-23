#include "DataRowValue.h"
#include "DataScalarValue.h"
#include "ComponentScalar.h"
#include "DataContainerValue.h"
#include "DataReferenceValue.h"
#include "DataStructValue.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "Kismet2/StructureEditorUtils.h"
#include "ReflectedFields.h"
#include "UObject/UnrealType.h"

namespace DataRowValue
{
using J = TSharedPtr<FJsonObject>;
bool Text(const FString& Value, int32 Limit) { if (Value.IsEmpty() || Value.Len() > Limit || Value.TrimStartAndEnd() != Value) return false; for (TCHAR Char : Value) if (Char < 32 || (Char >= 127 && Char <= 159)) return false; return true; }
bool Guid(const FString& Value) { FGuid Parsed; return Value.Len() == 32 && FGuid::ParseExact(Value, EGuidFormats::Digits, Parsed) && Parsed.IsValid() && Parsed.ToString(EGuidFormats::Digits).ToLower() == Value; }
bool Scalar(const J& Value, FComponentScalar& Out) { return ParseDataScalarValue(Value, Out); }
bool Layout(UScriptStruct* Struct, TArray<FProperty*>& Properties, TMap<FString, FString>& Guids)
{
    if (!IsValid(Struct) || Struct->IsUnreachable() || (Struct->StructFlags & (STRUCT_SerializeNative | STRUCT_PostSerializeNative | STRUCT_IdenticalNative | STRUCT_ImportTextItemNative | STRUCT_ExportTextItemNative)) != 0) return false;
    UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct); if (User) { if (User->GetClass() != UUserDefinedStruct::StaticClass() || User->Status != UDSS_UpToDate || User->PrimaryStruct.IsValid() || !User->Guid.IsValid()) return false; } else if (!Struct->IsChildOf(FTableRowBase::StaticStruct())) return false;
    for (TFieldIterator<FProperty> It(Struct, EFieldIteratorFlags::IncludeSuper); It; ++It) { FProperty* Property = *It; if (Properties.Num() >= 16 || !Property || Property->ArrayDim != 1 || !Property->HasAnyPropertyFlags(CPF_Edit) || Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnTemplate | CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient | CPF_InstancedReference | CPF_ContainsInstancedReference)) return false; Properties.Add(Property); }
    if (Properties.Num() == 0) return false;
    if (User) { FPropertyReadBudget Limits; FPropertyReadBudgetState Budget(Limits); auto Identity = ReflectedFields::SchemaIdentity(User, Properties, &Budget); bool Valid = false; const TArray<TSharedPtr<FJsonValue>>* Fields = nullptr; if (!Identity->TryGetBoolField(TEXT("identity_valid"), Valid) || !Valid || !Identity->TryGetArrayField(TEXT("fields"), Fields) || !Fields || Fields->Num() != Properties.Num()) return false;
        for (const auto& Item : *Fields) { const J Field = Item->AsObject(); FString Name, Id; bool FieldValid = false; if (!Field.IsValid() || !Field->TryGetStringField(TEXT("name"), Name) || !Field->TryGetStringField(TEXT("guid"), Id) || !Guid(Id) || !Field->TryGetBoolField(TEXT("identity_valid"), FieldValid) || !FieldValid || Guids.Contains(Name)) return false; FGuid Parsed; if (!FGuid::ParseExact(Id, EGuidFormats::Digits, Parsed)) return false; const FName FieldName(*Name, FNAME_Find); FProperty* Property = FindFProperty<FProperty>(User, FieldName); if (FieldName == NAME_None || FieldName.ToString() != Name || FStructureEditorUtils::GetGuidFromPropertyName(FieldName) != Parsed || FStructureEditorUtils::GetPropertyByGuid(User, Parsed) != Property) return false; Guids.Add(Name, Id); }
    }
    return true;
}
bool FieldValue(const J& Value)
{
    if (!Value.IsValid()) return false; FString Type; if (!Value->TryGetStringField(TEXT("type"), Type)) return false; int32 Work = 0; FComponentScalar ScalarValue;
    if (Type == TEXT("struct")) return ParseDataStructValue(Value, 0, Work);
    if (Type == TEXT("struct_array") || Type == TEXT("int_struct_map") || Type == TEXT("scalar_array") || Type == TEXT("scalar_set") || Type == TEXT("scalar_map")) return ParseDataContainerValue(Value);
    if (Type == TEXT("hard_ref") || Type == TEXT("soft_ref")) return ParseDataReferenceValue(Value);
    return Scalar(Value, ScalarValue);
}
}
bool DataRowLayoutIdentity(UScriptStruct* Struct, TArray<FProperty*>& Properties)
{
    Properties.Reset(); TMap<FString, FString> Guids; return DataRowValue::Layout(Struct, Properties, Guids);
}
bool ParseDataRowValue(const TSharedPtr<FJsonObject>& Value)
{
    using namespace DataRowValue; if (!Value.IsValid() || Value->Values.Num() < 3 || Value->Values.Num() > 4) return false; FString Type, Path, StructGuid; const J* Fields = nullptr;
    if (!Value->TryGetStringField(TEXT("type"), Type) || Type != TEXT("row") || !Value->TryGetStringField(TEXT("structPath"), Path) || !Text(Path, 1024) || !Path.StartsWith(TEXT("/")) || !Value->TryGetObjectField(TEXT("fields"), Fields) || !Fields || !Fields->IsValid() || (*Fields)->Values.Num() < 1 || (*Fields)->Values.Num() > 16) return false;
    for (const auto& Pair : Value->Values) if (Pair.Key != TEXT("type") && Pair.Key != TEXT("structPath") && Pair.Key != TEXT("structGuid") && Pair.Key != TEXT("fields")) return false;
    if (Value->HasField(TEXT("structGuid")) && (!Value->TryGetStringField(TEXT("structGuid"), StructGuid) || !Guid(StructGuid))) return false;
    for (const auto& Pair : (*Fields)->Values) { if (!Text(Pair.Key, 256) || !Pair.Value.IsValid()) return false; const J Entry = Pair.Value->AsObject(); FString Owner, Id; const J* Inner = nullptr; if (!Entry.IsValid() || Entry->Values.Num() < 2 || Entry->Values.Num() > 3 || !Entry->TryGetStringField(TEXT("owner"), Owner) || !Text(Owner, 1024) || !Owner.StartsWith(TEXT("/")) || !Entry->TryGetObjectField(TEXT("value"), Inner) || !Inner || !FieldValue(*Inner)) return false; for (const auto& Field : Entry->Values) if (Field.Key != TEXT("owner") && Field.Key != TEXT("value") && Field.Key != TEXT("fieldGuid")) return false; if (Entry->HasField(TEXT("fieldGuid")) && (!Entry->TryGetStringField(TEXT("fieldGuid"), Id) || !Guid(Id))) return false; }
    return true;
}
TSharedPtr<FJsonObject> SnapshotDataRowValue(UScriptStruct* Struct, const void* Address, bool* Limited)
{
    if (Limited) *Limited = false; using namespace DataRowValue; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Address || !Layout(Struct, Properties, Guids)) return nullptr; auto Value = MakeShared<FJsonObject>(); Value->SetStringField(TEXT("type"), TEXT("row")); Value->SetStringField(TEXT("structPath"), Struct->GetPathName()); if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct)) Value->SetStringField(TEXT("structGuid"), User->Guid.ToString(EGuidFormats::Digits).ToLower()); auto Fields = MakeShared<FJsonObject>();
    for (FProperty* Property : Properties) { const void* FieldAddress = Property->ContainerPtrToValuePtr<void>(Address); J Typed; FString Error, Verification; bool FieldLimited = false; if (CastField<FStructProperty>(Property)) { Typed = SnapshotDataStructValue(Property, FieldAddress, Error); FieldLimited = Error == TEXT("data_snapshot_incomplete"); } else if (CastField<FArrayProperty>(Property) || CastField<FSetProperty>(Property) || CastField<FMapProperty>(Property)) Typed = SnapshotDataContainerValue(Property, FieldAddress, &FieldLimited); else if (CastField<FObjectPropertyBase>(Property)) Typed = SnapshotDataReferenceValue(Property, FieldAddress, Verification); else { FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = const_cast<void*>(FieldAddress); FComponentScalar ScalarValue; if (ReadComponentScalar(Location, ScalarValue, Error)) Typed = DataScalarJson(ScalarValue); }
        if (!Typed.IsValid() || !FieldValue(Typed)) { if (Limited && FieldLimited) *Limited = true; return nullptr; } auto Entry = MakeShared<FJsonObject>(); Entry->SetStringField(TEXT("owner"), Property->GetOwnerStruct()->GetPathName()); if (const FString* Id = Guids.Find(Property->GetName())) Entry->SetStringField(TEXT("fieldGuid"), *Id); Entry->SetObjectField(TEXT("value"), Typed.ToSharedRef()); Fields->SetObjectField(Property->GetName(), Entry); }
    Value->SetObjectField(TEXT("fields"), Fields); if (!ParseDataRowValue(Value)) return nullptr; return Value;
}
bool DataRowValueValidForCopy(UScriptStruct* Struct, const void* Address, const TSharedPtr<FJsonObject>& Value)
{
    using namespace DataRowValue; if (!DataRowValueMatches(Struct, Address, Value)) return false; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Layout(Struct, Properties, Guids)) return false; const J Fields = Value->GetObjectField(TEXT("fields"));
    for (FProperty* Property : Properties) { const J Inner = Fields->GetObjectField(Property->GetName())->GetObjectField(TEXT("value")); const void* FieldAddress = Property->ContainerPtrToValuePtr<void>(Address); FString Error;
        if (CastField<FStructProperty>(Property)) { if (!DataStructValueValidate(Property, Inner, Error)) return false; } else if (CastField<FArrayProperty>(Property) || CastField<FSetProperty>(Property) || CastField<FMapProperty>(Property)) { if (!DataContainerValueValidate(Property, Inner)) return false; } else if (CastField<FObjectPropertyBase>(Property)) { if (!DataReferenceValueValidate(Property, Inner)) return false; } else { FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = const_cast<void*>(FieldAddress); FComponentScalar ScalarValue; if (!Scalar(Inner, ScalarValue) || !ValidateComponentScalar(Location, ScalarValue, Error)) return false; }
    }
    return true;
}
bool DataRowValueMatches(UScriptStruct* Struct, const void* Address, const TSharedPtr<FJsonObject>& Value)
{
    using namespace DataRowValue; if (!Address || !ParseDataRowValue(Value)) return false; TArray<FProperty*> Properties; TMap<FString, FString> Guids; if (!Layout(Struct, Properties, Guids) || Value->GetStringField(TEXT("structPath")) != Struct->GetPathName()) return false; FString Id; if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct)) { if (!Value->TryGetStringField(TEXT("structGuid"), Id) || Id != User->Guid.ToString(EGuidFormats::Digits).ToLower()) return false; } else if (Value->HasField(TEXT("structGuid"))) return false; const J Fields = Value->GetObjectField(TEXT("fields")); if (Fields->Values.Num() != Properties.Num()) return false;
    for (FProperty* Property : Properties) { const J* EntryPtr = nullptr; if (!Fields->TryGetObjectField(Property->GetName(), EntryPtr) || !EntryPtr || !EntryPtr->IsValid()) return false; const J& Entry = *EntryPtr; FString Owner, FieldGuid; if (!Entry->TryGetStringField(TEXT("owner"), Owner) || Owner != Property->GetOwnerStruct()->GetPathName()) return false; if (const FString* ExpectedGuid = Guids.Find(Property->GetName())) { if (!Entry->TryGetStringField(TEXT("fieldGuid"), FieldGuid) || FieldGuid != *ExpectedGuid) return false; } else if (Entry->HasField(TEXT("fieldGuid"))) return false; const J Inner = Entry->GetObjectField(TEXT("value")); const void* FieldAddress = Property->ContainerPtrToValuePtr<void>(Address); FString Error;
        if (CastField<FStructProperty>(Property)) { if (!DataStructValueMatches(Property, const_cast<void*>(FieldAddress), Inner, Error)) return false; } else if (CastField<FArrayProperty>(Property) || CastField<FSetProperty>(Property) || CastField<FMapProperty>(Property)) { if (!DataContainerValueMatches(Property, FieldAddress, Inner)) return false; } else if (CastField<FObjectPropertyBase>(Property)) { if (!DataReferenceValueMatches(Property, FieldAddress, Inner)) return false; } else { FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = const_cast<void*>(FieldAddress); FComponentScalar ScalarValue; if (!Scalar(Inner, ScalarValue) || !MatchesComponentScalar(Location, ScalarValue)) return false; }
    }
    return true;
}
