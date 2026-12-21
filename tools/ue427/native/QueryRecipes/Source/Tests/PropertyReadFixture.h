#pragma once

#include "CoreMinimal.h"
#include "UObject/Object.h"
#include "PropertyReadFixture.generated.h"

UCLASS(Transient)
class UPropertyReadFixture : public UObject
{
    GENERATED_BODY()
public:
    UPROPERTY()
    TMap<int32, int32> MapValues;

    UPROPERTY()
    TSet<int32> SetValues;
};
