#pragma once
#include "CoreMinimal.h"
#include "Json.h"

bool CreateBlueprintAsset(const FString& AssetPath, const FString& ParentClassPath, const FString& Kind, const TSharedRef<FJsonObject>& Out, FString& Error);
