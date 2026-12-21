#pragma once

#include "CoreMinimal.h"
#include "Engine/DataAsset.h"
#include "ImpactGraphFixtureAsset.generated.h"

// UHT must see this type in every target configuration; only fixture execution is gated.
UCLASS()
class UImpactGraphFixtureAsset : public UDataAsset
{
    GENERATED_BODY()
public:
    UPROPERTY()
    UImpactGraphFixtureAsset* HardReference = nullptr;

    UPROPERTY()
    TSoftObjectPtr<UImpactGraphFixtureAsset> SoftReference;
};
