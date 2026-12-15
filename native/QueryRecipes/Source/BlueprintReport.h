#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class UBlueprint;

// Builds the Blueprint/UMG view payload (functions, inherited contracts, graphs, widgets,
// animations) into an already-enveloped receipt. Kept out of the request/dispatch seam so
// the dispatcher deals only with protocol facts.
bool BuildBlueprintReport(UBlueprint* BP, const TSharedRef<FJsonObject>& Report, const FString& View,
    const TArray<FString>& MemberNames, bool& bPartial, FString& Error);
