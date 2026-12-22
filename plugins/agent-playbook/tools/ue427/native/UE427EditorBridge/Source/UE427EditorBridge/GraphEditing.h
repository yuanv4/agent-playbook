#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class UBlueprint;

// One operation, caller must serialize requests. No save or explicit full compile.
// Structural edits may compile the skeleton and affect child Blueprints and instances.
bool ApplyGraphEdit(UBlueprint* Blueprint, const TSharedRef<FJsonObject>& Operation,
    const TSharedRef<FJsonObject>& Result, FString& Error);
