#pragma once
#include "CoreMinimal.h"

class UBlueprint;
class UClass;
class UObject;

enum class EBlueprintAssetKind { Blueprint, WidgetBlueprint, BlueprintOrWidget, Class, Struct, Enum };
struct FBlueprintAssetResolution
{
    TWeakObjectPtr<UObject> Object;
    bool bWasResident = false;
    bool bTargetReturnedByLoad = false;
    bool bLoadAttempted = false;
    FString Error;
};
FBlueprintAssetResolution ResolveBlueprintAsset(const FString& ObjectPath, EBlueprintAssetKind Kind);
