#pragma once
#include "CoreMinimal.h"
#include "ComponentScalar.h"
#include "Json.h"
bool ParseDataScalarValue(const TSharedPtr<FJsonObject>& Value, FComponentScalar& Out);
TSharedRef<FJsonObject> DataScalarJson(const FComponentScalar& Value);
