#include "DataAssetResolver.h"
#include "AssetRegistryModule.h"
#include "Engine/Blueprint.h"
#include "Engine/DataAsset.h"
#include "Engine/DataTable.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

namespace DataAssetLoading
{
bool Index(IAssetRegistry& Registry, const FString& ObjectPath, FAssetData& Out)
{
    if (!ObjectPath.StartsWith(TEXT("/Game/")) || ObjectPath.Contains(TEXT(":")) || !FPackageName::IsValidObjectPath(ObjectPath)) return false;
    const FString Package = FPackageName::ObjectPathToPackageName(ObjectPath), Name = FPackageName::ObjectPathToObjectName(ObjectPath);
    if (!FPackageName::IsValidLongPackageName(Package) || Name != FPackageName::GetShortName(Package) || ObjectPath != Package + TEXT(".") + Name) return false;
    FString Filename; if (!FPackageName::DoesPackageExist(Package, nullptr, &Filename) || !Filename.EndsWith(FPackageName::GetAssetPackageExtension(), ESearchCase::IgnoreCase)) return false;
    Registry.ScanFilesSynchronous({ Filename }, false); Out = Registry.GetAssetByObjectPath(FName(*ObjectPath), true);
    return Out.IsValid() && Out.ObjectPath.ToString() == ObjectPath && !Out.HasAnyPackageFlags(PKG_ContainsMap);
}
bool ClassTag(const FString& Export, FString& Path, bool& Blueprint)
{
    const FString NativePrefix(TEXT("Class'")), BlueprintPrefix(TEXT("BlueprintGeneratedClass'")); Blueprint = Export.StartsWith(BlueprintPrefix);
    const FString& Prefix = Blueprint ? BlueprintPrefix : NativePrefix; if (!Export.StartsWith(Prefix) || !Export.EndsWith(TEXT("'")) || Export.Len() <= Prefix.Len() + 1) return false;
    Path = Export.Mid(Prefix.Len(), Export.Len() - Prefix.Len() - 1); return Path.Len() <= 1024 && Path.StartsWith(TEXT("/")) && !Path.Contains(TEXT(":"));
}
bool DataClass(IAssetRegistry& Registry, const FAssetData& Target, FString& TargetClassPath, UClass* RequiredBase)
{
    FString Export; if (!Target.GetTagValue(FName(TEXT("NativeClass")), Export)) return false;
    TSet<FString> Seen; bool MatchesRequired = RequiredBase == nullptr;
    for (int32 Depth = 0; Depth < 8; ++Depth) {
        FString ClassPath; bool Blueprint = false; if (!ClassTag(Export, ClassPath, Blueprint) || Seen.Contains(ClassPath)) return false; Seen.Add(ClassPath); if (RequiredBase && ClassPath == RequiredBase->GetPathName()) MatchesRequired = true;
        if (Depth == 0) { TargetClassPath = ClassPath; if (Target.AssetClass.ToString() != FPackageName::ObjectPathToObjectName(ClassPath)) return false; }
        if (!Blueprint) { UClass* Class = FindObject<UClass>(nullptr, *ClassPath); return IsValid(Class) && Class->GetPathName() == ClassPath && Class->HasAnyClassFlags(CLASS_Native) && Class->IsChildOf(UDataAsset::StaticClass()) && (MatchesRequired || Class->IsChildOf(RequiredBase)); }
        const FString Package = FPackageName::ObjectPathToPackageName(ClassPath), Name = FPackageName::GetShortName(Package); if (ClassPath != Package + TEXT(".") + Name + TEXT("_C")) return false;
        FAssetData BlueprintData; if (!Index(Registry, Package + TEXT(".") + Name, BlueprintData) || BlueprintData.AssetClass != UBlueprint::StaticClass()->GetFName()) return false;
        FString Generated; if (!BlueprintData.GetTagValue(FName(TEXT("GeneratedClass")), Generated) || Generated != Export || !BlueprintData.GetTagValue(FName(TEXT("ParentClass")), Export)) return false;
    }
    return false;
}
bool Usable(UObject* Object, const FString& ObjectPath)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOuter() == Object->GetOutermost() && Object->GetOutermost() != GetTransientPackage() && Object->GetPathName() == ObjectPath;
}
}
FDataAssetResolution ResolveDataAssetTarget(const FString& ObjectPath, UClass* RequiredBase)
{
    FDataAssetResolution Result; if (!IsInGameThread() || ObjectPath.Len() > 1024) { Result.Error = TEXT("invalid_data_asset_path"); return Result; }
    UObject* Resident = FindObject<UObject>(nullptr, *ObjectPath); Result.bWasResident = Resident != nullptr;
    if (Resident) { if (!DataAssetLoading::Usable(Resident, ObjectPath) || (RequiredBase && !Resident->IsA(RequiredBase))) Result.Error = TEXT("data_asset_not_instance"); else Result.Object = Resident; return Result; }
    IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get(); FAssetData Data; FString ClassPath;
    if (!DataAssetLoading::Index(Registry, ObjectPath, Data)) { Result.Error = TEXT("data_asset_index_unverified"); return Result; }
    const bool Table = Data.AssetClass == UDataTable::StaticClass()->GetFName(); if ((Table && RequiredBase && !UDataTable::StaticClass()->IsChildOf(RequiredBase)) || (!Table && !DataAssetLoading::DataClass(Registry, Data, ClassPath, RequiredBase))) { Result.Error = TEXT("data_asset_index_unverified"); return Result; }
    Result.bLoadAttempted = true; UObject* Loaded = LoadObject<UObject>(nullptr, *ObjectPath); Result.bTargetReturnedByLoad = IsValid(Loaded) && Loaded->GetPathName() == ObjectPath;
    if (!DataAssetLoading::Usable(Loaded, ObjectPath) || (RequiredBase && !Loaded->IsA(RequiredBase)) || (Table ? Loaded->GetClass() != UDataTable::StaticClass() : (!Loaded->IsA<UDataAsset>() || Loaded->GetClass()->GetPathName() != ClassPath))) { Result.Error = TEXT("data_asset_mismatch_after_load"); return Result; }
    Result.Object = Loaded; return Result;
}
