#pragma once
#include "CoreMinimal.h"
struct FDataAssetResolution
{
    UObject* Object = nullptr;
    bool bWasResident = false;
    bool bLoadAttempted = false;
    bool bTargetReturnedByLoad = false;
    FString Error;
};
FDataAssetResolution ResolveDataAssetTarget(const FString& ObjectPath, UClass* RequiredBase = nullptr);
