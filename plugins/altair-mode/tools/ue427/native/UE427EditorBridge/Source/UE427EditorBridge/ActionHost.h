#pragma once
#include "CoreMinimal.h"
class FReceiptBuilder;
struct FValidatedRequest;
void ExecuteNativeAction(const FValidatedRequest&, FReceiptBuilder&);
void StartActionTrust(const FString& Session);
void StopActionTrust();
void WriteActionTrustStatus(const TSharedRef<class FJsonObject>& Out);
