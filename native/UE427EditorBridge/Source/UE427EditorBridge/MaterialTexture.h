#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Materials/MaterialLayersFunctions.h"
#include "MaterialSources.h"
class UMaterialInstanceConstant;
struct FMaterialTextureLevel
{
    FString Path;
    bool bLocal = false;
    FString Local;
    FGuid LocalGuid;
    bool operator==(const FMaterialTextureLevel& Other) const { return Path == Other.Path && bLocal == Other.bLocal && (!bLocal || (Local == Other.Local && LocalGuid == Other.LocalGuid)); }
};
struct FMaterialTextureSource
{
    FGuid Guid;
    FString Default; int32 Sampler = 0;
    bool operator==(const FMaterialTextureSource& Other) const { return Guid == Other.Guid && Default == Other.Default && Sampler == Other.Sampler; }
};
struct FMaterialTextureObservation
{
    FMaterialParameterInfo Info;
    TArray<FMaterialTextureSource> Sources;
    TArray<FMaterialTextureLevel> Levels;
    FString BasePath; FMaterialLayerIdentity Layer;
    FString Effective;
    bool operator==(const FMaterialTextureObservation& Other) const { return Info == Other.Info && Sources == Other.Sources && Levels == Other.Levels && BasePath == Other.BasePath && Layer == Other.Layer && Effective == Other.Effective; }
};
struct FMaterialTextureEffects
{
    bool bModify = false, bPre = false, bWrite = false, bPost = false;
};
TSharedPtr<FJsonObject> MaterialTextureJson(const FMaterialTextureObservation& Observation);
bool ObserveMaterialTexture(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialTextureObservation& Out, FString& Error);
bool ApplyMaterialTexture(UMaterialInstanceConstant* Instance, const FMaterialTextureObservation& Expected, class UTexture2D* Value, const FGuid& TransactionId, FMaterialTextureEffects& Effects, FString& Error);
