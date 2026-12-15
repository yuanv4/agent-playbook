#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class UObject;

// Result of the single guarded asset-resolution seam. The dispatcher writes residency
// from this struct; the readers only ever receive the resolved object.
struct FResolvedAsset
{
    UObject* Asset = nullptr;
    bool bWasLoaded = false;
    bool bLoadedByRequest = false;
    bool bLoadIfNeeded = false;
    FString ErrorCode;
};

// Resolves resident objects only. For a missing object, returns asset_not_loaded when
// loading is not requested, or asset_loading_disabled_pending_registry_synchronization
// when it is. Blueprint resolution in the dispatcher is separate and also resident-only.
FResolvedAsset ResolveAsset(const FString& ObjectPath, bool bLoadIfNeeded);

// Writes load_if_needed/was_loaded/loaded_by_request; shared by every view so residency
// cannot drift between readers.
void WriteResidency(const TSharedRef<FJsonObject>& Report, const FResolvedAsset& Resolved);
