#pragma once
#include "CoreMinimal.h"
class FReceiptBuilder;
struct FValidatedRequest;
void ExecuteQuery(const FValidatedRequest&, FReceiptBuilder&);
