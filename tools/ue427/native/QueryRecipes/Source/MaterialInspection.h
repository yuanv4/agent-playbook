#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "AssetResolver.h"
#include "PropertyReadTypes.h"

bool InspectMaterialAsset(const FResolvedAsset& Resolved, const FReadFieldSets& FieldSets, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error);
