#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class UBlueprint;

// One operation only. Caller must enforce authorization, at-most-once dispatch, session
// binding and loaded-asset admission. A transaction is not an automatic rollback.
// `mutation_attempted` is true before engine mutation, even on failure; it does not
// assert that a change occurred. Dirty and name-absence checks are not a state revision.
bool ApplyBlueprintEdit(UBlueprint* BP, const TSharedRef<FJsonObject>& Operation,
    const TSharedRef<FJsonObject>& Result, FString& Error);
