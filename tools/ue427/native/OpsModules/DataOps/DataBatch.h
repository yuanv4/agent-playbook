#pragma once
#include "CoreMinimal.h"
#include "ComponentScalar.h"
#include "Json.h"

struct FDataFieldSelector
{
    FString Field, Owner, Row, RowStruct, RowStructGuid, FieldGuid;
    bool bTableRow = false;
};
enum class EDataValueKind : uint8 { Scalar, Struct, Container, Reference, AddRow, DeleteRow };
struct FDataSet
{
    FString OpId, SourceRow;
    FDataFieldSelector Target;
    FComponentScalar Expected, Value;
    EDataValueKind Kind = EDataValueKind::Scalar;
    TSharedPtr<FJsonObject> ExpectedComposite, ValueComposite;
};
struct FDataEditBatch
{
    bool bExpectedDirty = false;
    TArray<FDataSet> Operations;
};
struct FDataSetEffects
{
    bool bMutationAttempted = false, bModifyAttempted = false, bWriteAttempted = false, bPreNotification = false, bPostNotification = false;
    bool bObservedBefore = false, bObservedAfter = false;
    FComponentScalar Before, After;
    TSharedPtr<FJsonObject> CompositeBefore, CompositeAfter;
    FString ReferenceVerificationBefore, ReferenceVerificationAfter;
    bool bDependencyResolutionAttempted = false, bDependencyLoadAttempted = false, bDependencyTargetReturned = false;
    FString DependencyPath;
};
struct FDataOperationResult
{
    FString OpId, Status = TEXT("not_executed"), Error;
    FDataSetEffects Effects;
};
struct FDataBatchResult
{
    TArray<FDataOperationResult> Operations;
    bool bPossiblyModified = false, bTransactionLost = false;
    FString EndBoundary = TEXT("not_checked");
    TArray<TSharedPtr<FJsonValue>> EndObservations;
};
bool ExecuteDataBatchOnResident(UObject* Asset, const FDataEditBatch& Batch, FDataBatchResult& Result, FString& Error);
bool ExecuteDataBatch(const FString& AssetPath, const FDataEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error);
bool ParseDataBatch(const TSharedRef<FJsonObject>& Input, FDataEditBatch& Out, FString& Error);
bool ApplyDataSet(UObject* Asset, const FDataSet& Set, FDataSetEffects& Effects, FString& Error, const FGuid& OwnerId = FGuid(), int32 OwnerDepth = INDEX_NONE);
bool ApplyDataRow(UObject* Asset, const FDataSet& Set, FDataSetEffects& Effects, FString& Error, const FGuid& OwnerId, int32 OwnerDepth);
