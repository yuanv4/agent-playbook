#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Materials/MaterialLayersFunctions.h"
#include "MaterialSources.h"
class UMaterialInstanceConstant;
struct FMaterialVectorLevel
{
    FString Path;
    bool bLocal = false;
    FLinearColor Local = FLinearColor::Transparent;
    FGuid LocalGuid;
    bool operator==(const FMaterialVectorLevel& Other) const { return Path == Other.Path && bLocal == Other.bLocal && (!bLocal || (Local == Other.Local && LocalGuid == Other.LocalGuid)); }
};
struct FMaterialVectorSource
{
    FGuid Guid;
    FLinearColor Default = FLinearColor::Transparent;
    bool operator==(const FMaterialVectorSource& Other) const { return Guid == Other.Guid && Default == Other.Default; }
};
struct FMaterialVectorObservation
{
    FMaterialParameterInfo Info;
    TArray<FMaterialVectorSource> Sources;
    TArray<FMaterialVectorLevel> Levels;
    FString BasePath; FMaterialLayerIdentity Layer;
    FLinearColor Effective = FLinearColor::Transparent;
    bool operator==(const FMaterialVectorObservation& Other) const { return Info == Other.Info && Sources == Other.Sources && Levels == Other.Levels && BasePath == Other.BasePath && Layer == Other.Layer && Effective == Other.Effective; }
};
struct FMaterialVectorEffects
{
    bool bModify = false, bPre = false, bWrite = false, bPost = false;
};
TSharedPtr<FJsonObject> MaterialVectorJson(const FMaterialVectorObservation& Observation);
bool ObserveMaterialVector(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialVectorObservation& Out, FString& Error);
bool ApplyMaterialVector(UMaterialInstanceConstant* Instance, const FMaterialVectorObservation& Expected, FLinearColor Value, const FGuid& TransactionId, FMaterialVectorEffects& Effects, FString& Error);
