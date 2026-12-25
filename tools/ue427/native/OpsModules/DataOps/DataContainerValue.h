#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class FProperty;
bool ParseDataContainerValue(const TSharedPtr<FJsonObject>& Value);
bool DataContainerValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value);
bool DataContainerValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value);
bool WriteDataContainerValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value);
TSharedPtr<FJsonObject> SnapshotDataContainerValue(FProperty* Property, const void* Address, bool* Limited = nullptr);
