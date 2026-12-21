#pragma once
#include "CoreMinimal.h"
class FReceiptBuilder;
struct FValidatedRequest;
void ExecuteQuery(const FValidatedRequest&, FReceiptBuilder&);
void StartQueryTrust(const FString& Session);
void StopQueryTrust();
void WriteQueryTrustStatus(const TSharedRef<class FJsonObject>& Out);
