#pragma once
#include "CoreMinimal.h"
#include "Json.h"
struct FValidatedRequest;
struct FResolvedAsset;
bool InspectProperties(const FValidatedRequest& Request, const FResolvedAsset& Resolved,
    const TSharedRef<FJsonObject>& Report, bool& bComplete, FString& Error);
