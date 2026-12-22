#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

bool ExecutePythonBridgeCommand(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
