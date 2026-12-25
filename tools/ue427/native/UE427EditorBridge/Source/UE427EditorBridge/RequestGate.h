#pragma once

#include "CoreMinimal.h"
#include "Json.h"

#include "OpsAbi.h"

struct FOpsBoundModule
{
    bool bBoundToOpsHost = false;
    FString Domain, DllSha256;
    uint64 Generation = 0;
    UE427OpsAbi::FRun RunFn = nullptr;
};

// The kernel queues the envelope and opaque input. Only Ops DLLs own typed batches.
struct FValidatedRequest
{
    FString RequestId, Operation, View = TEXT("full"), Project, Session, Asset;
    FOpsBoundModule OpsBound;
    FString TransactionId, ManifestSha256, ExpectedRuntimeManifestSha256;
    FString OpsInputUtf8;
    FString ActionSlot, ActionPin, ActionInput;
    FString PackagePath;
    bool bRecursive = false;
    int32 SearchLimit = 0;
    TArray<FString> SavePackages;
    TSharedPtr<FJsonObject> Query, Parameters, QueryEnvelope, RuntimeParams, PlayParams, PythonParams, LiveCodingParams;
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

FGateResult GateRequest(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context);
