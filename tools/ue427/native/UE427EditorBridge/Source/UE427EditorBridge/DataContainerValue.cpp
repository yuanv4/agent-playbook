#include "DataContainerValue.h"
#include "DataStructValue.h"
#include "DataScalarContainerValue.h"
#include "Engine/UserDefinedStruct.h"
#include "UObject/UnrealType.h"
#include <cmath>

namespace DataContainerValue
{
using J = TSharedPtr<FJsonObject>;
bool Integer(const TSharedPtr<FJsonValue>& Value, int32& Out)
{
    if (!Value.IsValid() || Value->Type != EJson::Number) return false; const double Number = Value->AsNumber();
    if (!FMath::IsFinite(Number) || Number < MIN_int32 || Number > MAX_int32 || FMath::FloorToDouble(Number) != Number || (Number == 0 && std::signbit(Number))) return false;
    Out = int32(Number); return true;
}
bool Int(FProperty* Property) { return Property && Property->ArrayDim == 1 && Property->GetClass() == FIntProperty::StaticClass(); }
FStructProperty* Struct(FProperty* Property) { return Property && Property->ArrayDim == 1 && Property->GetClass() == FStructProperty::StaticClass() && DataStructPropertySupported(Property) ? CastFieldChecked<FStructProperty>(Property) : nullptr; }
FString Kind(FProperty* Property)
{
    if (!Property || Property->ArrayDim != 1) return FString();
    if (Property->GetClass() == FArrayProperty::StaticClass()) { auto Array = CastFieldChecked<FArrayProperty>(Property); if (Struct(Array->Inner)) return TEXT("struct_array"); }
    if (Property->GetClass() == FMapProperty::StaticClass()) { auto Map = CastFieldChecked<FMapProperty>(Property); if (Int(Map->KeyProp) && Struct(Map->ValueProp)) return TEXT("int_struct_map"); }
    return FString();
}
FStructProperty* StructElement(FProperty* Property, const FString& Type)
{
    if (Type == TEXT("struct_array")) { auto Array = CastField<FArrayProperty>(Property); return Array ? Struct(Array->Inner) : nullptr; }
    if (Type == TEXT("int_struct_map")) { auto Map = CastField<FMapProperty>(Property); return Map ? Struct(Map->ValueProp) : nullptr; }
    return nullptr;
}
bool Metadata(FStructProperty* Property, const J& Value)
{
    if (!Property || !Property->Struct || !Value.IsValid()) return false; FString Path, Guid;
    if (!Value->TryGetStringField(TEXT("structPath"), Path) || Path != Property->Struct->GetPathName()) return false;
    if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Property->Struct)) return User->Guid.IsValid() && Value->TryGetStringField(TEXT("structGuid"), Guid) && Guid == User->Guid.ToString(EGuidFormats::Digits).ToLower();
    return !Value->HasField(TEXT("structGuid"));
}
bool Fill(FProperty* Property, void* Address, const J& Value, bool CheckTransform)
{
    if (!Value.IsValid() || !Address || !ParseDataContainerValue(Value)) return false; FString Type; const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
    if (!Value->TryGetStringField(TEXT("type"), Type) || Type != Kind(Property) || !Value->TryGetArrayField(TEXT("values"), Items) || !Items) return false;
    FStructProperty* Element = StructElement(Property, Type); if ((Type == TEXT("struct_array") || Type == TEXT("int_struct_map")) && !Metadata(Element, Value)) return false;
    if (FArrayProperty* Array = CastField<FArrayProperty>(Property)) {
        FScriptArrayHelper Helper(Array, Address); Helper.EmptyValues(); if (Items->Num() > 0) Helper.AddValues(Items->Num());
        for (int32 I = 0; I < Items->Num(); ++I) { FString Error; if (!MaterializeDataStructValue(Element, Helper.GetRawPtr(I), (*Items)[I]->AsObject(), CheckTransform, Error)) return false; }
        return true;
    }
    FMapProperty* Map = CastField<FMapProperty>(Property); if (!Map) return false; FScriptMapHelper Helper(Map, Address); Helper.EmptyValues();
    for (const auto& Entry : *Items) { const J Pair = Entry.IsValid() ? Entry->AsObject() : nullptr; int32 Key; if (!Pair.IsValid() || !Integer(Pair->TryGetField(TEXT("key")), Key) || Helper.FindMapIndexWithKey(&Key) != INDEX_NONE) return false;
        FDefaultConstructedPropertyElement Temporary(Element); FString Error; const auto Field = Pair->TryGetField(TEXT("value")); if (!Field.IsValid() || !MaterializeDataStructValue(Element, Temporary.GetObjAddress(), Field->AsObject(), CheckTransform, Error)) return false; Helper.AddPair(&Key, Temporary.GetObjAddress());
    }
    return true;
}
bool Observed(FProperty* Property, const void* Address)
{
    if (!Address) return false; const FString Type = Kind(Property); FStructProperty* Element = StructElement(Property, Type); if (!Element) return false; int32 Work = 0;
    if (auto* Array = CastField<FArrayProperty>(Property)) { FScriptArrayHelper Helper(Array, Address); if (Helper.Num() > 64) return false; for (int32 I = 0; I < Helper.Num(); ++I) if (!DataStructValueObservedSafe(Element, Helper.GetRawPtr(I), Work)) return false; return true; }
    if (auto* Map = CastField<FMapProperty>(Property)) { FScriptMapHelper Helper(Map, Address); if (Helper.Num() > 64 || Helper.GetMaxIndex() > 1024) return false; for (int32 I = 0; I < Helper.GetMaxIndex(); ++I) if (Helper.IsValidIndex(I) && !DataStructValueObservedSafe(Element, Helper.GetValuePtr(I), Work)) return false; return true; } return false;
}
bool StructMetadataValid(const J& Value, FString& Path, FString& Guid)
{
    if (!Value->TryGetStringField(TEXT("structPath"), Path) || Path.IsEmpty() || Path.Len() > 1024 || !Path.StartsWith(TEXT("/")) || Path.TrimStartAndEnd() != Path) return false; for (const TCHAR Char : Path) if (Char < 32 || (Char >= 127 && Char <= 159)) return false;
    if (Value->HasField(TEXT("structGuid"))) { if (!Value->TryGetStringField(TEXT("structGuid"), Guid) || Guid.Len() != 32 || Guid == FString::ChrN(32, TEXT('0'))) return false; for (const TCHAR Char : Guid) if (!((Char >= TEXT('0') && Char <= TEXT('9')) || (Char >= TEXT('a') && Char <= TEXT('f')))) return false; }
    return Value->Values.Num() == (Guid.IsEmpty() ? 3 : 4);
}
bool StructItem(const TSharedPtr<FJsonValue>& Value, const FString& Path, const FString& Guid, int32& Work)
{
    const J Item = Value.IsValid() ? Value->AsObject() : nullptr; FString Type, ItemPath, ItemGuid;
    return Item.IsValid() && Item->TryGetStringField(TEXT("type"), Type) && Type == TEXT("struct") && Item->TryGetStringField(TEXT("structPath"), ItemPath) && ItemPath == Path && (Guid.IsEmpty() ? !Item->HasField(TEXT("structGuid")) : Item->TryGetStringField(TEXT("structGuid"), ItemGuid) && ItemGuid == Guid) && ParseDataStructValue(Item, 0, Work);
}
}

bool ParseDataContainerValue(const TSharedPtr<FJsonObject>& Value)
{
    if (ParseDataScalarContainerValue(Value)) return true;
    if (!Value.IsValid()) return false; FString Type, Path, Guid; const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
    if (!Value->TryGetStringField(TEXT("type"), Type) || !Value->TryGetArrayField(TEXT("values"), Items) || !Items || Items->Num() > 64) return false;
    if ((Type != TEXT("struct_array") && Type != TEXT("int_struct_map")) || !DataContainerValue::StructMetadataValid(Value, Path, Guid)) return false;
    int32 Work = 0;
    for (const auto& Item : *Items) { int32 Number; if (Type == TEXT("int_struct_map")) { const auto Pair = Item.IsValid() ? Item->AsObject() : nullptr; if (!Pair.IsValid() || Pair->Values.Num() != 2 || !DataContainerValue::Integer(Pair->TryGetField(TEXT("key")), Number) || !DataContainerValue::StructItem(Pair->TryGetField(TEXT("value")), Path, Guid, Work)) return false; } else if (!DataContainerValue::StructItem(Item, Path, Guid, Work)) return false; }
    return true;
}
bool DataContainerValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value)
{
    if (ParseDataScalarContainerValue(Value)) return DataScalarContainerValueMatches(Property, Address, Value);
    if (!DataContainerValue::Observed(Property, Address)) return false; FDefaultConstructedPropertyElement Temporary(Property); if (!DataContainerValue::Fill(Property, Temporary.GetObjAddress(), Value, false)) return false; return Property->Identical(Address, Temporary.GetObjAddress(), PPF_None);
}
bool DataContainerValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value)
{
    if (ParseDataScalarContainerValue(Value)) return DataScalarContainerValueValidate(Property, Value);
    if (DataContainerValue::Kind(Property).IsEmpty()) return false; FDefaultConstructedPropertyElement Temporary(Property); return DataContainerValue::Fill(Property, Temporary.GetObjAddress(), Value, true) && DataContainerValue::Observed(Property, Temporary.GetObjAddress()) && SnapshotDataContainerValue(Property, Temporary.GetObjAddress()).IsValid();
}
bool WriteDataContainerValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value)
{
    if (ParseDataScalarContainerValue(Value)) return WriteDataScalarContainerValue(Property, Address, Value);
    if (!DataContainerValue::Observed(Property, Address)) return false; FDefaultConstructedPropertyElement Temporary(Property); if (!DataContainerValue::Fill(Property, Temporary.GetObjAddress(), Value, true) || !DataContainerValue::Observed(Property, Temporary.GetObjAddress()) || !SnapshotDataContainerValue(Property, Temporary.GetObjAddress()).IsValid()) return false; Property->CopyCompleteValue(Address, Temporary.GetObjAddress()); return true;
}
TSharedPtr<FJsonObject> SnapshotDataContainerValue(FProperty* Property, const void* Address, bool* Limited)
{
    if (Limited) *Limited = false;
    const FString Type = DataContainerValue::Kind(Property); if (Type.IsEmpty()) return SnapshotDataScalarContainerValue(Property, Address, Limited); if (!Address) return nullptr; TArray<TSharedPtr<FJsonValue>> Items; FStructProperty* Element = DataContainerValue::StructElement(Property, Type); FString Error; int32 Work = 0;
    if (FArrayProperty* Array = CastField<FArrayProperty>(Property)) { FScriptArrayHelper Helper(Array, Address); if (Helper.Num() > 64) { if (Limited) *Limited = true; return nullptr; } for (int32 I = 0; I < Helper.Num(); ++I) { auto Item = SnapshotDataStructValue(Element, Helper.GetRawPtr(I), Error); if (!Item.IsValid()) { if (Limited && Error == TEXT("data_snapshot_incomplete")) *Limited = true; return nullptr; } if (!ParseDataStructValue(Item, 0, Work) || Work > 128) { if (Limited) *Limited = true; return nullptr; } Items.Add(MakeShared<FJsonValueObject>(Item)); } }
    else if (FMapProperty* Map = CastField<FMapProperty>(Property)) { FScriptMapHelper Helper(Map, Address); if (Helper.Num() > 64 || Helper.GetMaxIndex() > 1024) { if (Limited) *Limited = true; return nullptr; } for (int32 I = 0; I < Helper.GetMaxIndex(); ++I) if (Helper.IsValidIndex(I)) { auto Pair = MakeShared<FJsonObject>(); Pair->SetNumberField(TEXT("key"), CastFieldChecked<FIntProperty>(Map->KeyProp)->GetPropertyValue(Helper.GetKeyPtr(I))); auto Item = SnapshotDataStructValue(Element, Helper.GetValuePtr(I), Error); if (!Item.IsValid()) { if (Limited && Error == TEXT("data_snapshot_incomplete")) *Limited = true; return nullptr; } if (!ParseDataStructValue(Item, 0, Work) || Work > 128) { if (Limited) *Limited = true; return nullptr; } Pair->SetObjectField(TEXT("value"), Item); Items.Add(MakeShared<FJsonValueObject>(Pair)); } }
    if (!DataContainerValue::Observed(Property, Address)) { if (Limited) *Limited = true; return nullptr; }
    auto Result = MakeShared<FJsonObject>(); Result->SetStringField(TEXT("type"), Type); Result->SetArrayField(TEXT("values"), Items); if (Element) { Result->SetStringField(TEXT("structPath"), Element->Struct->GetPathName()); if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Element->Struct)) Result->SetStringField(TEXT("structGuid"), User->Guid.ToString(EGuidFormats::Digits).ToLower()); } if (!ParseDataContainerValue(Result)) return nullptr; return Result;
}
