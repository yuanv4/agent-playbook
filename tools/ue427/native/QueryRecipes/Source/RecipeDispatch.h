#pragma once
#include "CoreMinimal.h"
class FReceiptBuilder;
struct FValidatedRequest;
void DispatchRecipeRequest(const FValidatedRequest&, FReceiptBuilder&);
