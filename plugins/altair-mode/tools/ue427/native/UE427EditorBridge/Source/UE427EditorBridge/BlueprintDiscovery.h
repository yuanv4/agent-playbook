#pragma once
#include "BlueprintBatch.h"
bool DiscoverBlueprintGraph(const FString& AssetPath, const FBatchSelector& Graph, const FString& OwnerPath, const FString& Query, int32 Limit, const TSharedRef<FJsonObject>& Out, FString& Error);
