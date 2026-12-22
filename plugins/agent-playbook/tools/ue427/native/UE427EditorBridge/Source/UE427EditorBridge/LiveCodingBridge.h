#pragma once

#include "CoreMinimal.h"
#include "Json.h"

class FReceiptBuilder;

void DispatchLiveCoding(const TSharedRef<FJsonObject>& Params, FReceiptBuilder& Receipt);
