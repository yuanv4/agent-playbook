#pragma once
#include "CoreMinimal.h"
#include "Json.h"
struct FRecipeRequest;
struct FResolvedAsset;
bool InspectProperties(const FRecipeRequest& Request, const FResolvedAsset& Resolved,
    const TSharedRef<FJsonObject>& Report, bool& bComplete, FString& Error);
