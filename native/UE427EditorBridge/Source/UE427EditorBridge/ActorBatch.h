#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Misc/TVariant.h"
#include "ComponentScalar.h"

struct FActorSelector
{
    enum class EKind { ObjectPath, Label } Kind = EKind::ObjectPath;
    FString Value;
};

struct FActorTransformValue
{
    FVector Location = FVector::ZeroVector;
    FRotator Rotation = FRotator::ZeroRotator;
    FVector Scale = FVector(1.f, 1.f, 1.f);
};

struct FActorSetTransformOp
{
    FActorSelector Actor;
    bool bWorldSpace = false;
    FActorTransformValue Expected;
    FActorTransformValue Value;
};

struct FActorSetPropertyOp
{
    FActorSelector Actor;
    FString Component;
    FString Property;
    FComponentScalar Expected;
    FComponentScalar Value;
};

struct FActorSetAttachmentOp
{
    FActorSelector Actor;
    bool bHasExpectedParent = false;
    FActorSelector ExpectedParent;
    bool bHasParent = false;
    FActorSelector Parent;
    FString ExpectedSocket;
    FString Socket;
    bool bKeepWorldTransform = true;
};

struct FActorSpawnOp
{
    FString ClassPath;
    bool bHasLabel = false;
    FString Label;
    bool bHasTransform = false;
    FActorTransformValue Transform;
    bool bHasFolder = false;
    FString Folder;
};

struct FActorDeleteOp
{
    FActorSelector Actor;
    bool bHasExpectedClass = false;
    FString ExpectedClass;
};

using FActorOperationData = TVariant<FActorSetTransformOp, FActorSetPropertyOp, FActorSetAttachmentOp, FActorSpawnOp, FActorDeleteOp>;

struct FActorBatchOperation
{
    FString OpId;
    FActorOperationData Data;
};

struct FActorEditBatch
{
    bool bExpectedDirty = false;
    TArray<FActorBatchOperation> Operations;
};

bool ParseActorBatch(const TSharedRef<FJsonObject>& Input, FActorEditBatch& Out, FString& Error);
bool ExecuteActorBatch(const FString& WorldPackagePath, const FActorEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error);
