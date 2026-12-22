#pragma once
#include "CoreMinimal.h"
class UWidgetBlueprint;
class UClass;
enum class EWidgetDependencyResult { Safe, Cycle, Budget, Unknown };
EWidgetDependencyResult CheckWidgetDependencies(UWidgetBlueprint* Target, UClass* Candidate, int32 WorkLimit = 4096);
bool GetWidgetNamedSlots(UClass* Class, TArray<FName>& Slots, int32* SharedWork = nullptr);
