#pragma once
#include "CoreMinimal.h"
#include "Json.h"
bool ReadDataStructure(const FString& AssetPath, const FString& Row, const TSharedRef<FJsonObject>& Out, FString& Error);
