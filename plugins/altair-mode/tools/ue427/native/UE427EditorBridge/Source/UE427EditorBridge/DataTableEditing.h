#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class UDataTable;

// Caller enforces session, authorization, game-thread/busy gates and loaded-asset admission.
// Failure can follow editor callbacks or a write; never retry or roll back automatically.
bool ApplyDataTableEdit(UDataTable* Table, const TSharedRef<FJsonObject>& Operation,
    const TSharedRef<FJsonObject>& Result, FString& Error);
