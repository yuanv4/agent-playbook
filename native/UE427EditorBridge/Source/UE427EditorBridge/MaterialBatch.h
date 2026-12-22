#pragma once
#include "MaterialScalar.h"
#include "MaterialVector.h"
#include "MaterialStatic.h"
#include "MaterialTexture.h"
#include "Json.h"
struct FMaterialScalarOperation { FString Id, Name, Kind; TSharedPtr<FJsonObject> Expected; float Value = 0; FLinearColor VectorValue = FLinearColor::Transparent; bool StaticValue = false; FString TextureValue; };
struct FMaterialEditBatch { bool bExpectedDirty = false; TArray<FMaterialScalarOperation> Operations; };
bool ParseMaterialBatch(const TSharedRef<FJsonObject>& Input, FMaterialEditBatch& Out, FString& Error);
bool ReadMaterialStructure(const FString& Asset, const FString& Name, const FString& Kind, const FString& Association, int32 Index, const TSharedRef<FJsonObject>& Out, FString& Error);
bool ExecuteMaterialBatch(const FString& Asset, const FMaterialEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error);
