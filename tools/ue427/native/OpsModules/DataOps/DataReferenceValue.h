#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class FProperty;
bool ParseDataReferenceValue(const TSharedPtr<FJsonObject>& Value);
bool DataReferenceValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value);
bool DataReferenceValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value);
bool DataReferenceNeedsLoad(FProperty* Property, const TSharedPtr<FJsonObject>& Value, FString& ObjectPath, UClass*& RequiredBase);
bool WriteDataReferenceValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value);
TSharedPtr<FJsonObject> SnapshotDataReferenceValue(FProperty* Property, const void* Address, FString& Verification);
