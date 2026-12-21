#pragma once
#include "CoreMinimal.h"
#include "Json.h"

// Game-thread snapshot of the current Editor world's attached levels only.
// Does not load worlds/levels or enumerate every loaded streaming-level asset.
bool InspectEditorWorld(const FString& PackageName, const TSharedRef<FJsonObject>& Out, FString& Error);
