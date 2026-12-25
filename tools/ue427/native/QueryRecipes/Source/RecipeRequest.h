#pragma once
#include "PropertyReadTypes.h"

struct FRecipeRequest
{
    FString Operation, View = TEXT("full"), Session, Asset;
    TArray<FString> MemberNames, PropertyNames, RowNames, NiagaraSections, NiagaraObjectPaths;
    bool bLoadIfNeeded = false;
    bool bDiscover = false;
    FPropertyReadTarget Target;
    FPropertyReadBudget ReadBudget;
    FReadFieldSets FieldSets;
};

struct FGateContext
{
    FString Session, ProjectFile;
};

struct FGateResult
{
    bool bAccepted = false;
    FString ErrorCode;
    FRecipeRequest Request;
};

FGateResult GateRecipeParameters(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context);
