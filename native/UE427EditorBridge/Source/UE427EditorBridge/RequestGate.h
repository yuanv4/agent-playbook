#pragma once

#include "CoreMinimal.h"
#include "Json.h"
#include "BlueprintBatch.h"
#include "DataBatch.h"
#include "MaterialBatch.h"
#include "ActorBatch.h"
#include "PropertyReadTypes.h"

// A request body that passed every ordered gate rule. Parsing already happened; nothing
// here is reinterpreted, so the dispatcher only has to act on validated values.
struct FValidatedRequest
{
    FString RequestId, Operation, View = TEXT("full"), Project, Session, Asset;
    FString ActionSlot, ActionPin, ActionInput;
    FString PackagePath, AssetClass, ParentClassPath, BlueprintKind = TEXT("blueprint"), SearchQuery, SearchOwner;
    FBatchSelector SearchGraph;
    bool bRecursive = false;
    int32 SearchLimit = 0;
    bool bLoadIfNeeded = false;
    TArray<FString> TagNames;
    bool bHasTagNames = false;
    TArray<FString> MemberNames, PropertyNames, RowNames, NiagaraSections, NiagaraObjectPaths, SavePackages;
    FPropertyReadTarget Target;
    bool bDiscover = false;
    FPropertyReadBudget ReadBudget;
    FReadFieldSets FieldSets;
    TSharedPtr<FJsonObject> EditOperation;
    TSharedPtr<FEditBatch> EditBatch;
    TSharedPtr<FDataEditBatch> DataBatch;
    TSharedPtr<FMaterialEditBatch> MaterialBatch;
    TSharedPtr<FActorEditBatch> ActorBatch;
    TSharedPtr<FJsonObject> Query, Parameters, QueryEnvelope, RuntimeOptions, RuntimeParams, PlayParams, PythonParams, LiveCodingParams;
};

// Editor state the gate compares against; kept out of the request body.
struct FGateContext
{
    FString Session, ProjectFile;
};

struct FGateResult
{
    bool bAccepted = false;
    FString Status = TEXT("error");
    FString ErrorCode;
    FValidatedRequest Request;
};

// Applies the frozen, ordered validation rules. The first rule whose predicate holds wins;
// the rule table is the single source of request-validation precedence. Parse/size errors
// belong to the mailbox consumer, not to this gate.
FGateResult GateRequest(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context);
