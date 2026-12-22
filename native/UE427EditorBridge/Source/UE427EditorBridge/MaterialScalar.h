#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Materials/MaterialLayersFunctions.h"
#include "MaterialSources.h"
class UMaterialInstanceConstant;
struct FMaterialScalarLevel
{
    FString Path;
    bool bLocal = false;
    float Local = 0;
    FGuid LocalGuid;
    bool operator==(const FMaterialScalarLevel& Other) const { return Path == Other.Path && bLocal == Other.bLocal && (!bLocal || (Local == Other.Local && LocalGuid == Other.LocalGuid)); }
};
struct FMaterialScalarSource
{
    FGuid Guid; FString Owner;
    float Default = 0;
    bool operator==(const FMaterialScalarSource& Other) const { return Guid == Other.Guid && Owner == Other.Owner && Default == Other.Default; }
};
struct FMaterialScalarObservation
{
    FMaterialParameterInfo Info;
    TArray<FMaterialScalarSource> Sources;
    TArray<FMaterialScalarLevel> Levels;
    FString BasePath; FMaterialLayerIdentity Layer; TArray<FString> Functions;
    float Effective = 0;
    bool operator==(const FMaterialScalarObservation& Other) const { return Info == Other.Info && Sources == Other.Sources && Levels == Other.Levels && BasePath == Other.BasePath && Layer == Other.Layer && Functions == Other.Functions && Effective == Other.Effective; }
};
struct FMaterialScalarEffects
{
    bool bModify = false, bPre = false, bWrite = false, bPost = false;
};
TSharedPtr<FJsonObject> MaterialScalarJson(const FMaterialScalarObservation& Observation);
bool ObserveMaterialScalar(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialScalarObservation& Out, FString& Error);
bool ApplyMaterialScalar(UMaterialInstanceConstant* Instance, const FMaterialScalarObservation& Expected, float Value, const FGuid& TransactionId, FMaterialScalarEffects& Effects, FString& Error);
