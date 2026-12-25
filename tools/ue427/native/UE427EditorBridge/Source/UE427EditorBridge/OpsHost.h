#pragma once

#include "CoreMinimal.h"
#include "Json.h"

struct FValidatedRequest;
class FReceiptBuilder;

bool ValidateOpsModuleDeclaration(const FString& Domain, const TArray<FString>& Operations, const TArray<FString>& Capabilities);
void StartOpsHost(const FString& Session);
void StopOpsHost();
void WriteOpsStatus(const TSharedRef<FJsonObject>& Out, const TArray<const TCHAR*>& KernelCapabilities);
void ReloadOpsPack(const FValidatedRequest& Request, FReceiptBuilder& Receipt);
FString OpsDomainFor(const FString& Operation);
bool HasActiveOps(const FString& Domain);
bool BindOpsRequest(FValidatedRequest& Request, FString& Error);
void ExecuteOpsRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt);
