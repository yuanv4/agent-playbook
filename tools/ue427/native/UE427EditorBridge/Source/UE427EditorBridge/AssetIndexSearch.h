#pragma once
#include "CoreMinimal.h"
#include "Json.h"

bool SearchAssetIndex(const FString& PackagePath, bool bRecursive, int32 Limit, const TSharedRef<FJsonObject>& Out, FString& Error);
