#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Materials/MaterialLayersFunctions.h"
class UMaterialInstanceConstant;
struct FMaterialStaticLevel
{
    FString Path;
    bool bLocal = false;
    bool Local = false;
    FGuid LocalGuid;
    bool operator==(const FMaterialStaticLevel& Other) const { return Path == Other.Path && bLocal == Other.bLocal && (!bLocal || (Local == Other.Local && LocalGuid == Other.LocalGuid)); }
};
struct FMaterialStaticSource
{
    FGuid Guid;
    bool Default = false;
    bool operator==(const FMaterialStaticSource& Other) const { return Guid == Other.Guid && Default == Other.Default; }
};
struct FMaterialStaticOther
{
    FMaterialParameterInfo Info; FGuid Guid; bool bOverride = false, Value = false;
    bool operator==(const FMaterialStaticOther& Other) const { return Info == Other.Info && Guid == Other.Guid && bOverride == Other.bOverride && Value == Other.Value; }
};
struct FMaterialStaticObservation
{
    FMaterialParameterInfo Info;
    TArray<FMaterialStaticSource> Sources;
    TArray<FMaterialStaticLevel> Levels;
    TArray<FMaterialStaticOther> Preserved;
    FString BasePath;
    FGuid ResolvedGuid, EffectiveGuid;
    bool Effective = false;
    bool operator==(const FMaterialStaticObservation& Other) const { return Info == Other.Info && Sources == Other.Sources && Levels == Other.Levels && Preserved == Other.Preserved && BasePath == Other.BasePath && ResolvedGuid == Other.ResolvedGuid && EffectiveGuid == Other.EffectiveGuid && Effective == Other.Effective; }
};
struct FMaterialStaticEffects
{
    bool bModify = false, bPre = false, bWrite = false, bPost = false;
};
TSharedPtr<FJsonObject> MaterialStaticJson(const FMaterialStaticObservation& Observation);
bool ObserveMaterialStatic(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialStaticObservation& Out, FString& Error);
bool ApplyMaterialStatic(UMaterialInstanceConstant* Instance, const FMaterialStaticObservation& Expected, bool Value, const FGuid& TransactionId, FMaterialStaticEffects& Effects, FString& Error);
