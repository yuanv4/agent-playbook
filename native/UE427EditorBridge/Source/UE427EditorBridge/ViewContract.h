#pragma once

#include "CoreMinimal.h"
#include "Json.h"

// Frozen plugin identity. The native-contract test cross-checks these literals against
// UE427EditorBridge.uplugin, so a version bump has exactly one native edit point.
namespace BridgeIdentity
{
const TCHAR* PluginVersion();
const TCHAR* ModuleName();
const TCHAR* BuildId();
}

// One frozen envelope contract per accepted (operation, view). Every report_version,
// build_id, capability, scope and limitation wire string lives in ViewContract.cpp only,
// so the envelope cannot drift between the dispatcher and the individual readers.
struct FViewContract
{
    const TCHAR* ReportVersion = nullptr;
    TArray<const TCHAR*> Capabilities;
    const TCHAR* Scope = nullptr;
    bool bCompleteAlwaysTrue = true;
    TArray<const TCHAR*> Limitations;
};

// Returns false when the (operation, view) pair has no contract, i.e. the request cannot
// be served. Used by the dispatcher after the request gate accepted the envelope.
bool FindViewContract(const FString& Operation, const FString& View, FViewContract& Out);

// Capability list announced by the status handshake (a superset of every view's caps).
TArray<const TCHAR*> StatusCapabilities();
