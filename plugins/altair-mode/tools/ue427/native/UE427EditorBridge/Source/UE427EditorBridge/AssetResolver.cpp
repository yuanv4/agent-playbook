#include "AssetResolver.h"
#include "UObject/UObjectGlobals.h"

FResolvedAsset ResolveAsset(const FString& ObjectPath, bool bLoadIfNeeded)
{
    FResolvedAsset Resolved;
    Resolved.bLoadIfNeeded = bLoadIfNeeded;
    Resolved.Asset = FindObject<UObject>(nullptr, *ObjectPath);
    Resolved.bWasLoaded = Resolved.Asset != nullptr;
    if (!Resolved.Asset && bLoadIfNeeded)
    {
        // Registry entry lifetime is not proven safe against concurrent mutation.
        Resolved.ErrorCode = TEXT("asset_loading_disabled_pending_registry_synchronization");
        return Resolved;
    }
    if (!Resolved.Asset) Resolved.ErrorCode = TEXT("asset_not_loaded");
    return Resolved;
}

void WriteResidency(const TSharedRef<FJsonObject>& Report, const FResolvedAsset& Resolved)
{
    Report->SetBoolField(TEXT("load_if_needed"), Resolved.bLoadIfNeeded);
    Report->SetBoolField(TEXT("was_loaded"), Resolved.bWasLoaded);
    Report->SetBoolField(TEXT("loaded_by_request"), Resolved.bLoadedByRequest);
}
