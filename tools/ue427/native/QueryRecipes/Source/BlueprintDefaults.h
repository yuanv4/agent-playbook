#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class UBlueprint;
bool InspectBlueprintDefaults(UBlueprint* BP, const TSharedRef<FJsonObject>& Report, const TArray<FString>& PropertyNames, FString& Error);
