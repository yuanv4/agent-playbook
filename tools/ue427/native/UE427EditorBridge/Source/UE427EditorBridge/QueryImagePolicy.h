#pragma once
#include "CoreMinimal.h"
// Audits bytes before the Windows loader can run module initialization.
bool AuditQueryImage(const TArray<uint8>& Bytes, const TArray<FString>& ApprovedImports, FString& Error, const TCHAR* Entry = TEXT("UE427QueryRun"));
bool AuditNativeImage(const TArray<uint8>& Bytes, const TArray<FString>& ApprovedImports,
    const TArray<FString>& RequiredExports, bool bRequireExactImports, FString& Error, uint32* OutSizeOfImage = nullptr);
