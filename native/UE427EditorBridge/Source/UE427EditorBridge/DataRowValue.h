#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class UScriptStruct;
class FProperty;
bool DataRowLayoutIdentity(UScriptStruct* Struct, TArray<FProperty*>& Properties);
bool ParseDataRowValue(const TSharedPtr<FJsonObject>& Value);
bool DataRowValueMatches(UScriptStruct* Struct, const void* Address, const TSharedPtr<FJsonObject>& Value);
bool DataRowValueValidForCopy(UScriptStruct* Struct, const void* Address, const TSharedPtr<FJsonObject>& Value);
TSharedPtr<FJsonObject> SnapshotDataRowValue(UScriptStruct* Struct, const void* Address, bool* Limited = nullptr);
