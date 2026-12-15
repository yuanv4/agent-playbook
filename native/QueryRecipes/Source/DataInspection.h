#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "AssetResolver.h"

bool InspectDataAsset(const FResolvedAsset& Resolved, const TArray<FString>& PropertyNames,
    const TArray<FString>& RowNames, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error);
