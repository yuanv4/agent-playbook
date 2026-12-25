#pragma once
#include "ComponentScalar.h"
#include "Json.h"
#include <initializer_list>

namespace BlueprintBatchParsing
{
bool Fields(const TSharedPtr<FJsonObject>& Obj, std::initializer_list<const TCHAR*> Required, std::initializer_list<const TCHAR*> Optional = {});
bool Text(const FString& Value, int32 Max = 256);
bool Scalar(const TSharedPtr<FJsonObject>& Obj, FComponentScalar& Out);
}
