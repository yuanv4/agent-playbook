#pragma once
#include "CoreMinimal.h"
#include "Json.h"
struct FEdGraphPinType;
TSharedRef<FJsonObject> SerializeBlueprintPinType(const FEdGraphPinType& Type);
bool ReadBlueprintStructure(const FString& AssetPath, const TSharedRef<FJsonObject>& Out, FString& Error);
