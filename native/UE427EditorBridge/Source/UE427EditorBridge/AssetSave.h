#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class FReceiptBuilder;

void DispatchSavePackages(const TArray<FString>& Packages, FReceiptBuilder& Receipt);
