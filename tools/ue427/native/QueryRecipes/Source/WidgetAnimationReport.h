#pragma once
#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

class UWidgetBlueprint;
void AddWidgetAnimationStructure(UWidgetBlueprint* Blueprint, const TSharedRef<FJsonObject>& Report);
