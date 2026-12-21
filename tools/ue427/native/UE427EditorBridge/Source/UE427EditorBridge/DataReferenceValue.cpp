#include "DataReferenceValue.h"
#include "Misc/PackageName.h"
#include "UObject/SoftObjectPath.h"
#include "UObject/UnrealType.h"

namespace DataReferenceValue
{
using J = TSharedPtr<FJsonObject>;
bool Text(const FString& Value, int32 Limit) { if (Value.IsEmpty() || Value.Len() > Limit || Value.TrimStartAndEnd() != Value) return false; for (TCHAR Char : Value) if (Char < 32 || (Char >= 127 && Char <= 159)) return false; return true; }
bool Path(const FString& Value)
{
    if (Value.IsEmpty()) return true;
    if (!Text(Value, 1024) || Value.Contains(TEXT(":")) || !FPackageName::IsValidObjectPath(Value)) return false;
    const FString Package = FPackageName::ObjectPathToPackageName(Value), Object = FPackageName::ObjectPathToObjectName(Value);
    return (Package.StartsWith(TEXT("/Game/")) || Package.StartsWith(TEXT("/Engine/"))) && FPackageName::IsValidLongPackageName(Package) && !Object.IsEmpty() && Value == Package + TEXT(".") + Object;
}
FObjectPropertyBase* Property(FProperty* Value, FString& Type)
{
    if (!Value || Value->ArrayDim != 1 || Value->HasAnyPropertyFlags(CPF_InstancedReference | CPF_ContainsInstancedReference)) return nullptr;
    if (Value->GetClass() == FObjectProperty::StaticClass()) Type = TEXT("hard_ref");
    else if (Value->GetClass() == FSoftObjectProperty::StaticClass()) Type = TEXT("soft_ref");
    else return nullptr;
    FObjectPropertyBase* Result = CastField<FObjectPropertyBase>(Value); return Result && IsValid(Result->PropertyClass) ? Result : nullptr;
}
bool Metadata(FProperty* Value, const J& Input, FObjectPropertyBase*& Out, FString& Type, FString& ObjectPath)
{
    FString ClaimedType, ClaimedClass; Out = Property(Value, Type);
    return Out && ParseDataReferenceValue(Input) && Input->TryGetStringField(TEXT("type"), ClaimedType) && ClaimedType == Type && Input->TryGetStringField(TEXT("classPath"), ClaimedClass) && ClaimedClass == Out->PropertyClass->GetPathName() && Input->TryGetStringField(TEXT("objectPath"), ObjectPath);
}
bool Compatible(UObject* Object, FObjectPropertyBase* Prop, const FString& Path)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOuter() == Object->GetOutermost() && Object->GetOutermost() != GetTransientPackage() && Object->GetPathName() == Path && Object->IsA(Prop->PropertyClass);
}
FString Verification(FObjectPropertyBase* Prop, const FString& Path)
{
    if (Path.IsEmpty()) return TEXT("null"); UObject* Resident = FindObject<UObject>(nullptr, *Path); if (!Resident) return TEXT("unverified"); return Compatible(Resident, Prop, Path) ? TEXT("verified") : TEXT("incompatible");
}
}
bool ParseDataReferenceValue(const TSharedPtr<FJsonObject>& Value)
{
    if (!Value.IsValid() || Value->Values.Num() != 3) return false; FString Type, ClassPath, ObjectPath;
    return Value->TryGetStringField(TEXT("type"), Type) && (Type == TEXT("hard_ref") || Type == TEXT("soft_ref")) && Value->TryGetStringField(TEXT("classPath"), ClassPath) && DataReferenceValue::Text(ClassPath, 1024) && ClassPath.StartsWith(TEXT("/")) && Value->TryGetStringField(TEXT("objectPath"), ObjectPath) && DataReferenceValue::Path(ObjectPath);
}
bool DataReferenceValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value)
{
    FObjectPropertyBase* Prop = nullptr; FString Type, Path; if (!Address || !DataReferenceValue::Metadata(Property, Value, Prop, Type, Path)) return false;
    if (Type == TEXT("hard_ref")) { UObject* Current = CastFieldChecked<FObjectProperty>(Prop)->GetObjectPropertyValue(Address); return Path.IsEmpty() ? Current == nullptr : IsValid(Current) && Current->GetPathName() == Path; }
    const FSoftObjectPtr Current = CastFieldChecked<FSoftObjectProperty>(Prop)->GetPropertyValue(Address); return Current.ToSoftObjectPath() == FSoftObjectPath(Path);
}
bool DataReferenceNeedsLoad(FProperty* Property, const TSharedPtr<FJsonObject>& Value, FString& ObjectPath, UClass*& RequiredBase)
{
    FObjectPropertyBase* Prop = nullptr; FString Type; if (!DataReferenceValue::Metadata(Property, Value, Prop, Type, ObjectPath) || Type != TEXT("hard_ref") || ObjectPath.IsEmpty() || FindObject<UObject>(nullptr, *ObjectPath)) return false; RequiredBase = Prop->PropertyClass; return true;
}
bool DataReferenceValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value)
{
    FObjectPropertyBase* Prop = nullptr; FString Type, Path; if (!DataReferenceValue::Metadata(Property, Value, Prop, Type, Path)) return false;
    const FString Verified = DataReferenceValue::Verification(Prop, Path); return Verified == TEXT("null") || Verified == TEXT("verified") || (Type == TEXT("soft_ref") && Verified == TEXT("unverified"));
}
bool WriteDataReferenceValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value)
{
    FObjectPropertyBase* Prop = nullptr; FString Type, Path; if (!Address || !DataReferenceValue::Metadata(Property, Value, Prop, Type, Path) || !DataReferenceValueValidate(Property, Value)) return false;
    if (Type == TEXT("hard_ref")) { UObject* Resident = Path.IsEmpty() ? nullptr : FindObject<UObject>(nullptr, *Path); if (!Path.IsEmpty() && (!Resident || !DataReferenceValue::Compatible(Resident, Prop, Path))) return false; CastFieldChecked<FObjectProperty>(Prop)->SetObjectPropertyValue(Address, Resident); }
    else CastFieldChecked<FSoftObjectProperty>(Prop)->SetPropertyValue(Address, FSoftObjectPtr(FSoftObjectPath(Path)));
    return true;
}
TSharedPtr<FJsonObject> SnapshotDataReferenceValue(FProperty* Property, const void* Address, FString& Verification)
{
    Verification.Reset(); FString Type; FObjectPropertyBase* Prop = DataReferenceValue::Property(Property, Type); if (!Prop || !Address) return nullptr; FString Path;
    if (Type == TEXT("hard_ref")) { UObject* Current = CastFieldChecked<FObjectProperty>(Prop)->GetObjectPropertyValue(Address); if (Current) { if (!IsValid(Current)) return nullptr; Path = Current->GetPathName(); } }
    else Path = CastFieldChecked<FSoftObjectProperty>(Prop)->GetPropertyValue(Address).ToSoftObjectPath().ToString();
    auto Value = MakeShared<FJsonObject>(); Value->SetStringField(TEXT("type"), Type); Value->SetStringField(TEXT("classPath"), Prop->PropertyClass->GetPathName()); Value->SetStringField(TEXT("objectPath"), Path); if (!ParseDataReferenceValue(Value)) return nullptr;
    Verification = DataReferenceValue::Verification(Prop, Path); return Value;
}
