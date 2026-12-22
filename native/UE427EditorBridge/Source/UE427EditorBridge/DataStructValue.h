#pragma once
#include "CoreMinimal.h"
#include "Json.h"
class FProperty;
bool DataStructPropertySupported(FProperty* Property);
bool DataStructValueObservedSafe(FProperty* Property, const void* Address, int32& Work);
bool MaterializeDataStructValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, bool CheckTransform, FString& Error);
bool ParseDataStructValue(const TSharedPtr<FJsonObject>& Value, int32 Depth, int32& Work);
bool DataStructValueMatches(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, FString& Error);
bool DataStructValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value, FString& Error);
bool WriteDataStructValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value, FString& Error);
TSharedPtr<FJsonObject> SnapshotDataStructValue(FProperty* Property, const void* Address, FString& Error);
