#include "BlueprintAssetResolver.h"
#include "AssetRegistryModule.h"
#include "Engine/Blueprint.h"
#include "WidgetBlueprint.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"

namespace
{
bool MatchesKind(UObject* Object, EBlueprintAssetKind Kind)
{
    if (!IsValid(Object)) return false;
    switch (Kind)
    {
    case EBlueprintAssetKind::Blueprint: return Object->GetClass() == UBlueprint::StaticClass();
    case EBlueprintAssetKind::WidgetBlueprint: return Object->GetClass() == UWidgetBlueprint::StaticClass();
    case EBlueprintAssetKind::BlueprintOrWidget: return Object->GetClass() == UBlueprint::StaticClass() || Object->GetClass() == UWidgetBlueprint::StaticClass();
    case EBlueprintAssetKind::Class: return Cast<UClass>(Object) != nullptr;
    case EBlueprintAssetKind::Struct: return Cast<UScriptStruct>(Object) != nullptr;
    case EBlueprintAssetKind::Enum: return Cast<UEnum>(Object) != nullptr;
    }
    return false;
}
}

FBlueprintAssetResolution ResolveBlueprintAsset(const FString& ObjectPath, EBlueprintAssetKind Kind)
{
    FBlueprintAssetResolution Result;
    if (!IsInGameThread() || ObjectPath.Len() > 1024 || ObjectPath.Contains(TEXT(":")) || !ObjectPath.StartsWith(TEXT("/")))
    { Result.Error = TEXT("invalid_type_object_path"); return Result; }
    const FString PackageName = FPackageName::ObjectPathToPackageName(ObjectPath);
    const FString ObjectName = FPackageName::ObjectPathToObjectName(ObjectPath);
    if (!FPackageName::IsValidLongPackageName(PackageName, true) || ObjectName.IsEmpty() || ObjectPath != PackageName + TEXT(".") + ObjectName)
    { Result.Error = TEXT("invalid_type_object_path"); return Result; }
    UObject* Resident = FindObject<UObject>(nullptr, *ObjectPath);
    if (Resident)
    {
        Result.bWasResident = true;
        if (!MatchesKind(Resident, Kind) || Resident->GetPathName() != ObjectPath) { Result.Error = TEXT("type_object_mismatch"); return Result; }
        Result.Object = Resident;
        return Result;
    }
    if (PackageName.StartsWith(TEXT("/Script/"))) { Result.Error = TEXT("native_type_not_loaded"); return Result; }
    if (!PackageName.StartsWith(TEXT("/Game/"))) { Result.Error = TEXT("type_object_scope_unsupported"); return Result; }
    const FString BaseName = FPackageName::GetShortName(PackageName);
    const bool bGeneratedClass = Kind == EBlueprintAssetKind::Class;
    if (ObjectName != BaseName + (bGeneratedClass ? TEXT("_C") : TEXT(""))) { Result.Error = TEXT("type_object_path_unsupported"); return Result; }
    const FString AssetPath = PackageName + TEXT(".") + BaseName;
    FString Filename;
    if (!FPackageName::DoesPackageExist(PackageName, nullptr, &Filename) || !Filename.EndsWith(FPackageName::GetAssetPackageExtension(), ESearchCase::IgnoreCase))
    { Result.Error = TEXT("type_asset_not_on_disk"); return Result; }
    IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get();
    const FAssetData Data = Registry.GetAssetByObjectPath(FName(*AssetPath), true);
    const FName Expected = Kind == EBlueprintAssetKind::Struct ? FName(TEXT("UserDefinedStruct")) : Kind == EBlueprintAssetKind::Enum ? FName(TEXT("UserDefinedEnum")) : Kind == EBlueprintAssetKind::WidgetBlueprint ? UWidgetBlueprint::StaticClass()->GetFName() : UBlueprint::StaticClass()->GetFName();
    const bool bExpectedClass = Data.AssetClass == Expected || ((Kind == EBlueprintAssetKind::BlueprintOrWidget || Kind == EBlueprintAssetKind::Class) && Data.AssetClass == UWidgetBlueprint::StaticClass()->GetFName());
    if (!Data.IsValid() || Data.ObjectPath.ToString() != AssetPath || !bExpectedClass || Data.HasAnyPackageFlags(PKG_ContainsMap))
    { Result.Error = TEXT("type_asset_index_unverified"); return Result; }
    Result.bLoadAttempted = true;
    UObject* Loaded = LoadObject<UObject>(nullptr, *ObjectPath);
    if (!MatchesKind(Loaded, Kind) || Loaded->GetPathName() != ObjectPath || Loaded->GetOutermost()->GetName() != PackageName)
    { Result.Error = TEXT("type_object_mismatch_after_load"); return Result; }
    Result.Object = Loaded;
    Result.bTargetReturnedByLoad = true;
    return Result;
}
