#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class FProperty;
bool IsDataScalarContainerProperty(FProperty* Property);
bool DataScalarContainerObservedSafe(FProperty* Property, const void* Address, int32& Work);
bool ParseDataScalarContainerValue(const TSharedPtr<FJsonObject>& Value);
bool DataScalarContainerValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value);
bool DataScalarContainerValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value);
bool WriteDataScalarContainerValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value);
TSharedPtr<FJsonObject> SnapshotDataScalarContainerValue(FProperty* Property, const void* Address, bool* Limited = nullptr);
