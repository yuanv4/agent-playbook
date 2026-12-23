#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

bool IsRuntimeInspectBusy(FString& Reason);
bool ExecuteRuntimeInspect(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
