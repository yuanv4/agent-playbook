#include "BlueprintSearch.h"
#include "AssetRegistryModule.h"
#include "Misc/PackageName.h"
#include "Modules/ModuleManager.h"

bool SearchBlueprintAssetIndex(const FString& PackagePath, bool bRecursive, int32 Limit, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    if (!IsInGameThread() || Limit < 1 || Limit > 100 || PackagePath.Len() > 512 || PackagePath.EndsWith(TEXT("/")) || !FPackageName::IsValidLongPackageName(PackagePath, true))
    {
        Error = TEXT("invalid_asset_search");
        return false;
    }
    IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get();
    const bool bScanningBefore = Registry.IsLoadingAssets();
    FARFilter Filter;
    Filter.PackagePaths.Add(FName(*PackagePath));
    Filter.bRecursivePaths = bRecursive;
    Filter.bIncludeOnlyOnDiskAssets = true;
    TArray<TSharedPtr<FJsonValue>> Results;
    bool bTruncated = false;
    const bool bEnumerated = Registry.EnumerateAssets(Filter, [&](const FAssetData& Asset)
    {
        if (Results.Num() == Limit) { bTruncated = true; return false; }
        const TSharedRef<FJsonObject> Item = MakeShared<FJsonObject>();
        Item->SetStringField(TEXT("object_path"), Asset.ObjectPath.ToString());
        Item->SetStringField(TEXT("package_name"), Asset.PackageName.ToString());
        Item->SetStringField(TEXT("asset_name"), Asset.AssetName.ToString());
        Item->SetStringField(TEXT("asset_class"), Asset.AssetClass.ToString());
        Results.Add(MakeShared<FJsonValueObject>(Item));
        return true;
    });
    if (!bEnumerated) { Error = TEXT("asset_index_query_failed"); return false; }
    const bool bScanningAfter = Registry.IsLoadingAssets();
    Out->SetArrayField(TEXT("results"), Results);
    Out->SetStringField(TEXT("scope"), TEXT("asset_registry_disk_index"));
    Out->SetBoolField(TEXT("recursive"), bRecursive);
    Out->SetStringField(TEXT("package_path"), PackagePath);
    Out->SetNumberField(TEXT("limit"), Limit);
    Out->SetBoolField(TEXT("truncated"), bTruncated);
    Out->SetBoolField(TEXT("initial_scan_active"), bScanningBefore || bScanningAfter);
    Out->SetBoolField(TEXT("complete_for_scope"), !bTruncated && !bScanningBefore && !bScanningAfter);
    return true;
}
