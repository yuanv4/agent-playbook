#include "ComponentScalar.h"
#include "Components/ActorComponent.h"
#include "Dom/JsonObject.h"
#include "UObject/UnrealType.h"
#include "UObject/EnumProperty.h"

namespace
{
bool ScalarFail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
UEnum* EnumOf(FProperty* Property)
{
    if (FEnumProperty* P = CastField<FEnumProperty>(Property)) return P->GetEnum();
    if (FByteProperty* P = CastField<FByteProperty>(Property)) return P->Enum;
    return nullptr;
}
FNumericProperty* EnumStorage(FProperty* Property)
{
    if (FEnumProperty* P = CastField<FEnumProperty>(Property)) return P->GetUnderlyingProperty();
    return CastField<FByteProperty>(Property);
}
bool AllowedStruct(UScriptStruct* Struct)
{
    return Struct == TBaseStructure<FVector>::Get() || Struct == TBaseStructure<FRotator>::Get() || Struct == TBaseStructure<FTransform>::Get() || Struct == TBaseStructure<FQuat>::Get() || Struct == TBaseStructure<FLinearColor>::Get();
}
}
bool LocateComponentProperty(UActorComponent* Component, const FString& Path, FComponentPropertyLocation& Out, FString& Error)
{
    Out = FComponentPropertyLocation(); if (!IsValid(Component) || Path.IsEmpty() || Path.Len() > 256) return ScalarFail(Error, TEXT("component_property_invalid"));
    TArray<FString> Parts; Path.ParseIntoArray(Parts, TEXT("."), false); if (Parts.Num() < 1 || Parts.Num() > 4) return ScalarFail(Error, TEXT("component_property_invalid"));
    UStruct* Owner = Component->GetClass(); void* Container = Component;
    for (int32 I = 0; I < Parts.Num(); ++I) {
        if (Parts[I].IsEmpty() || Parts[I].Len() > 100) return ScalarFail(Error, TEXT("component_property_invalid"));
        FProperty* Property = FindFProperty<FProperty>(Owner, *Parts[I]);
        if (!Property || Property->ArrayDim != 1 || Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnTemplate | CPF_Transient | CPF_Deprecated) || !Property->HasAnyPropertyFlags(CPF_Edit)) return ScalarFail(Error, TEXT("component_property_not_editable"));
        void* Address = Property->ContainerPtrToValuePtr<void>(Container); if (!Address) return ScalarFail(Error, TEXT("component_property_invalid"));
        Out.Chain.Add(Property);
        if (I + 1 == Parts.Num()) { Out.Leaf = Property; Out.Address = Address; return true; }
        FStructProperty* Struct = CastField<FStructProperty>(Property);
        if (!Struct || !AllowedStruct(Struct->Struct) || Struct->Struct == TBaseStructure<FQuat>::Get()) return ScalarFail(Error, TEXT("component_property_unsupported"));
        Owner = Struct->Struct; Container = Address;
    }
    return ScalarFail(Error, TEXT("component_property_invalid"));
}
bool ReadComponentScalar(const FComponentPropertyLocation& Location, FComponentScalar& Out, FString& Error)
{
    Out = FComponentScalar(); FProperty* P = Location.Leaf; void* Address = Location.Address; if (!P || !Address) return ScalarFail(Error, TEXT("component_property_invalid"));
    if (UEnum* Enum = EnumOf(P)) { FNumericProperty* Storage = EnumStorage(P); if (!Storage) return ScalarFail(Error, TEXT("component_property_unsupported")); const int64 Value = Storage->GetSignedIntPropertyValue(Address); if (!Enum->IsValidEnumValue(Value)) return ScalarFail(Error, TEXT("component_enum_invalid")); Out.Type = TEXT("enum"); Out.EnumPath = Enum->GetPathName(); Out.Text = Enum->GetNameStringByValue(Value); return true; }
    if (FBoolProperty* Bool = CastField<FBoolProperty>(P)) { Out.Type = TEXT("bool"); Out.Boolean = Bool->GetPropertyValue(Address); return true; }
    if (FIntProperty* Int = CastField<FIntProperty>(P)) { Out.Type = TEXT("int"); Out.Integer = Int->GetPropertyValue(Address); return true; }
    if (FFloatProperty* Float = CastField<FFloatProperty>(P)) { Out.Type = TEXT("float"); Out.Number = Float->GetPropertyValue(Address); return FMath::IsFinite(Out.Number) || ScalarFail(Error, TEXT("component_float_invalid")); }
    if (FNameProperty* Name = CastField<FNameProperty>(P)) { Out.Type = TEXT("name"); Out.Text = Name->GetPropertyValue(Address).ToString(); return true; }
    if (FStrProperty* String = CastField<FStrProperty>(P)) { Out.Type = TEXT("string"); Out.Text = String->GetPropertyValue(Address); return true; }
    return ScalarFail(Error, TEXT("component_property_unsupported"));
}
bool ValidateComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Value, FString& Error)
{
    FComponentScalar Current; if (!ReadComponentScalar(Location, Current, Error)) return false;
    if (Current.Type != Value.Type) return ScalarFail(Error, TEXT("component_property_type_mismatch"));
    if (Value.Type == TEXT("enum")) { UEnum* Enum = EnumOf(Location.Leaf); const int64 Number = Enum ? Enum->GetValueByNameString(Value.Text) : INDEX_NONE; if (!Enum || Enum->GetPathName() != Value.EnumPath) return ScalarFail(Error, TEXT("component_enum_mismatch")); if (Number == INDEX_NONE || !Enum->IsValidEnumValue(Number) || Enum->HasMetaData(TEXT("Hidden"), Enum->GetIndexByValue(Number))) return ScalarFail(Error, TEXT("component_enum_invalid")); }
    if (Value.Type == TEXT("float") && (!FMath::IsFinite(Value.Number) || !FMath::IsFinite(float(Value.Number)))) return ScalarFail(Error, TEXT("component_float_invalid"));
    if ((Value.Type == TEXT("name") || Value.Type == TEXT("string")) && Value.Text.Len() > 1024) return ScalarFail(Error, TEXT("component_value_invalid"));
    return true;
}
bool WriteComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Value, FString& Error)
{
    if (!ValidateComponentScalar(Location, Value, Error)) return false;
    FProperty* P = Location.Leaf; void* Address = Location.Address;
    if (Value.Type == TEXT("enum")) { UEnum* Enum = EnumOf(P); FNumericProperty* Storage = EnumStorage(P); if (!Enum || !Storage || Enum->GetPathName() != Value.EnumPath) return ScalarFail(Error, TEXT("component_enum_mismatch")); const int64 Number = Enum->GetValueByNameString(Value.Text); if (Number == INDEX_NONE || !Enum->IsValidEnumValue(Number)) return ScalarFail(Error, TEXT("component_enum_invalid")); Storage->SetIntPropertyValue(Address, uint64(Number)); return true; }
    if (Value.Type == TEXT("bool")) { CastFieldChecked<FBoolProperty>(P)->SetPropertyValue(Address, Value.Boolean); return true; }
    if (Value.Type == TEXT("int")) { CastFieldChecked<FIntProperty>(P)->SetPropertyValue(Address, Value.Integer); return true; }
    if (Value.Type == TEXT("float")) { const float Number = float(Value.Number); if (!FMath::IsFinite(Value.Number) || !FMath::IsFinite(Number)) return ScalarFail(Error, TEXT("component_float_invalid")); CastFieldChecked<FFloatProperty>(P)->SetPropertyValue(Address, Number); return true; }
    if (Value.Type == TEXT("name")) { CastFieldChecked<FNameProperty>(P)->SetPropertyValue(Address, FName(*Value.Text)); return true; }
    if (Value.Type == TEXT("string")) { CastFieldChecked<FStrProperty>(P)->SetPropertyValue(Address, Value.Text); return true; }
    return ScalarFail(Error, TEXT("component_property_unsupported"));
}
bool EqualComponentScalar(const FComponentScalar& A, const FComponentScalar& B)
{
    if (A.Type != B.Type) return false;
    if (A.Type == TEXT("bool")) return A.Boolean == B.Boolean;
    if (A.Type == TEXT("int")) return A.Integer == B.Integer;
    if (A.Type == TEXT("float")) return A.Number == double(float(B.Number));
    if (A.Type == TEXT("enum")) return A.EnumPath == B.EnumPath && A.Text == B.Text;
    if (A.Type == TEXT("string")) return A.Text.Equals(B.Text, ESearchCase::CaseSensitive);
    return A.Text == B.Text;
}
bool MatchesComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Expected)
{
    FComponentScalar Actual; FString Error; if (!ReadComponentScalar(Location, Actual, Error) || Actual.Type != Expected.Type) return false;
    if (Expected.Type == TEXT("name")) { FNameProperty* Property = CastField<FNameProperty>(Location.Leaf); if (!Property) return false; const FName Name(*Expected.Text, FNAME_Find); if (Name == NAME_None && !Expected.Text.IsEmpty() && !Expected.Text.Equals(TEXT("None"), ESearchCase::IgnoreCase)) return false; return Property->GetPropertyValue(Location.Address) == Name; }
    if (Expected.Type == TEXT("enum")) { UEnum* Enum = EnumOf(Location.Leaf); FNumericProperty* Storage = EnumStorage(Location.Leaf); if (!Enum || !Storage || Enum->GetPathName() != Expected.EnumPath) return false; const int64 Number = Enum->GetValueByNameString(Expected.Text); return Number != INDEX_NONE && Enum->IsValidEnumValue(Number) && Storage->GetSignedIntPropertyValue(Location.Address) == Number; }
    return EqualComponentScalar(Actual, Expected);
}
TSharedRef<FJsonObject> ComponentScalarJson(const FComponentScalar& Value)
{
    auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("type"), Value.Type);
    if (Value.Type == TEXT("bool")) Json->SetBoolField(TEXT("value"), Value.Boolean);
    else if (Value.Type == TEXT("int")) Json->SetNumberField(TEXT("value"), Value.Integer);
    else if (Value.Type == TEXT("float")) Json->SetNumberField(TEXT("value"), Value.Number);
    else { Json->SetStringField(TEXT("value"), Value.Text); if (Value.Type == TEXT("enum")) Json->SetStringField(TEXT("enumPath"), Value.EnumPath); }
    return Json;
}
void CollectComponentScalars(UActorComponent* Component, int32& Work, TArray<TSharedPtr<FJsonValue>>& Values, bool& Truncated)
{
    struct FPending { UStruct* Owner; FString Prefix; int32 Depth; }; TArray<FPending> Pending;
    if (!IsValid(Component)) { Truncated = true; return; }
    Pending.Add({Component->GetClass(), FString(), 0}); TSet<FString> Seen;
    while (Pending.Num()) {
        FPending Item = Pending.Pop(false);
        for (TFieldIterator<FProperty> It(Item.Owner); It; ++It) {
            if (++Work > 4096 || Values.Num() >= 128) { Truncated = true; return; }
            FProperty* Property = *It; const FString Path = Item.Prefix.IsEmpty() ? Property->GetName() : Item.Prefix + TEXT(".") + Property->GetName();
            if (Seen.Contains(Path)) continue; Seen.Add(Path);
            FComponentPropertyLocation Location; FComponentScalar Scalar; FString Error;
            if (!LocateComponentProperty(Component, Path, Location, Error)) continue;
            if (ReadComponentScalar(Location, Scalar, Error)) {
                if (Scalar.Text.Len() > 1024 || Scalar.EnumPath.Len() > 1024) continue;
                auto Row = MakeShared<FJsonObject>(); Row->SetStringField(TEXT("path"), Path); Row->SetObjectField(TEXT("value"), ComponentScalarJson(Scalar)); Values.Add(MakeShared<FJsonValueObject>(Row));
            } else if (Item.Depth < 3) {
                FStructProperty* Struct = CastField<FStructProperty>(Property); if (Struct && AllowedStruct(Struct->Struct)) Pending.Add({Struct->Struct, Path, Item.Depth + 1});
            }
        }
    }
}
