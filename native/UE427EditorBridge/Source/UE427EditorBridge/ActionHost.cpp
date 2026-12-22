#include "ActionHost.h"
#include "NativeModule.h"
#include "QueryImagePolicy.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "ViewContract.h"
#include "HAL/IConsoleManager.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformTime.h"
#include "Misc/EngineVersion.h"
#include "Misc/App.h"
#include "Modules/ModuleManifest.h"

namespace
{
using namespace NativeModule;
FString ActionSession, ActionBuild, ActionEpoch;
TMap<FString, FString> ActionPins;
IConsoleObject* ActionCommand = nullptr;

FString ActionRoot()
{
    return NormalizePath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("UE427EditorBridge/Actions"), ActionSession));
}

FString ActionEngine()
{
    return FEngineVersion::Current().ToString() + TEXT("|") + FApp::GetBuildVersion();
}

#if PLATFORM_WINDOWS
void RevokeAction(const TArray<FString>& Args)
{
    if (!IsInGameThread() || NativeModule::Executing || Args.Num() != 1) return;
    if (Args[0] == TEXT("all")) ActionPins.Reset();
    else ActionPins.Remove(Args[0]);
    ActionEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits);
    UE_LOG(LogTemp, Display, TEXT("UE427 action approval revoked: %s"), *Args[0]);
}

// A pin approves only the code. Even a pinned module needs a fresh, exact
// invocation grant from the MCP host. Consume it before any loader side effects.
bool ConsumeGrant(const FValidatedRequest& Request)
{
    FGuid Id;
    const FString Base = FPlatformProcess::UserSettingsDir();
    if (Base.IsEmpty() || FPaths::IsRelative(Base) ||
        !FGuid::ParseExact(Request.RequestId, EGuidFormats::DigitsWithHyphens, Id) ||
        !Request.RequestId.Equals(Id.ToString(EGuidFormats::DigitsWithHyphens), ESearchCase::IgnoreCase)) return false;
    const FString Path = FPaths::Combine(Base, TEXT("UE427EditorBridge/ActionApprovals"), ActionSession, Request.RequestId + TEXT(".json"));
    TSharedPtr<FJsonObject> Grant;
    {
        FLockedImage File;
        TArray<uint8> Bytes;
        FString Ignored;
        if (!File.Read(Path, 65536, Bytes, Ignored) || !DecodeJson(Bytes, Grant)) return false;
    }
    double Expiry = 0;
    const double Now = static_cast<double>(FDateTime::UtcNow().ToUnixTimestamp());
    FString Project;
    return Matches(Grant, TEXT("version"), TEXT("ue427-action-approval-v1")) &&
        Matches(Grant, TEXT("session"), ActionSession) && Matches(Grant, TEXT("epoch"), ActionEpoch) &&
        Matches(Grant, TEXT("requestId"), Request.RequestId) &&
        Grant->TryGetStringField(TEXT("project"), Project) &&
        NormalizePath(Project).Equals(NormalizePath(Request.Project), ESearchCase::IgnoreCase) &&
        Matches(Grant, TEXT("slot"), Request.ActionSlot) && Matches(Grant, TEXT("manifest"), Request.ActionPin) &&
        Matches(Grant, TEXT("previousPin"), ActionPins.FindRef(Request.ActionSlot)) &&
        Matches(Grant, TEXT("input"), Request.ActionInput) &&
        Grant->TryGetNumberField(TEXT("expires"), Expiry) && Expiry > Now && Expiry <= Now + 30 &&
        DeleteFileW(*Path);
}
#endif
}

void StartActionTrust(const FString& Session)
{
#if PLATFORM_WINDOWS
    FModuleManifest Engine;
    if (!FModuleManifest::TryRead(FModuleManifest::GetFileName(FPlatformProcess::BaseDir(), false), Engine) || Engine.BuildId.IsEmpty()) return;
    ActionSession = Session;
    ActionBuild = Engine.BuildId;
    ActionEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits);
    ActionCommand = IConsoleManager::Get().RegisterConsoleCommand(TEXT("UE427.Action.Revoke"),
        TEXT("Revoke a native action: edit.name, write.name, control.name or all"),
        FConsoleCommandWithArgsDelegate::CreateStatic(&RevokeAction));
#endif
}

void StopActionTrust()
{
    if (ActionCommand) IConsoleManager::Get().UnregisterConsoleObject(ActionCommand, false);
    ActionCommand = nullptr;
    ActionPins.Reset();
    ActionSession.Reset();
    ActionBuild.Reset();
    ActionEpoch.Reset();
}

void WriteActionTrustStatus(const TSharedRef<FJsonObject>& Out)
{
    if (!ActionCommand || ActionSession.IsEmpty()) return;
    const auto Trust = MakeShared<FJsonObject>();
    Trust->SetStringField(TEXT("version"), TEXT("ue427-session-action-v1"));
    Trust->SetStringField(TEXT("epoch"), ActionEpoch);
    Trust->SetStringField(TEXT("engine"), ActionEngine());
    Trust->SetStringField(TEXT("engineBuildId"), ActionBuild);
    Trust->SetStringField(TEXT("root"), ActionRoot());
    const auto Pins = MakeShared<FJsonObject>();
    for (const auto& Pair : ActionPins) Pins->SetStringField(Pair.Key, Pair.Value);
    Trust->SetObjectField(TEXT("pins"), Pins);
    Out->SetObjectField(TEXT("action_trust"), Trust);
}

void ExecuteNativeAction(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
#if PLATFORM_WINDOWS
    using namespace NativeModule;
    const auto Out = Receipt.Get();
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    Out->SetStringField(TEXT("operation"), TEXT("native_action"));
    Out->SetStringField(TEXT("slot"), Request.ActionSlot);
    Out->SetStringField(TEXT("manifest"), Request.ActionPin);
    Out->SetBoolField(TEXT("possibly_modified"), false);
    if (!IsInGameThread() || NativeModule::Executing) { Receipt.Fail(TEXT("action_busy"), TEXT("busy")); return; }
    TGuardValue<bool> Guard(NativeModule::Executing, true);
    if (!ActionCommand || Request.Session != ActionSession || !HashText(Request.ActionPin) ||
        (!ActionPins.Contains(Request.ActionSlot) && ActionPins.Num() >= 128) || !ConsumeGrant(Request))
    { Receipt.Fail(TEXT("action_approval_required"), TEXT("unsupported")); return; }

    FLockedImage ManifestFile, Image;
    TArray<uint8> Bytes;
    FString Digest, Sha;
    TSharedPtr<FJsonObject> Manifest;
    const TArray<TSharedPtr<FJsonValue>>* Imports = nullptr;
    if (!ManifestFile.Read(ActionRoot() / (Request.ActionPin + TEXT(".json")), 1024 * 1024, Bytes, Digest) ||
        Digest != Request.ActionPin || !DecodeJson(Bytes, Manifest) ||
        !Matches(Manifest, TEXT("version"), TEXT("ue427-session-action-v1")) ||
        !Matches(Manifest, TEXT("slot"), Request.ActionSlot) || !Matches(Manifest, TEXT("session"), ActionSession) ||
        !Matches(Manifest, TEXT("engine"), ActionEngine()) || !Matches(Manifest, TEXT("engineBuildId"), ActionBuild) ||
        !Matches(Manifest, TEXT("bridge"), BridgeIdentity::BuildId()) ||
        !Manifest->TryGetStringField(TEXT("sha256"), Sha) || !HashText(Sha) ||
        !Manifest->TryGetArrayField(TEXT("imports"), Imports) || !Imports || !Imports->Num() || Imports->Num() > 4096)
    { Receipt.Fail(TEXT("action_manifest_invalid")); return; }
    TArray<FString> Allowed;
    for (const auto& Value : *Imports)
    {
        FString Name;
        if (!Value.IsValid() || !Value->TryGetString(Name) || Name.IsEmpty()) { Receipt.Fail(TEXT("action_import_invalid")); return; }
        Allowed.Add(Name);
    }
    const FString Path = ActionRoot() / (Sha + TEXT(".dll"));
    FString Error;
    if (!Image.Read(Path, 128 * 1024 * 1024, Bytes, Digest) || Digest != Sha) { Receipt.Fail(TEXT("action_digest_mismatch")); return; }
    if (!AuditQueryImage(Bytes, Allowed, Error, TEXT("UE427ActionRun"))) { Receipt.Fail(Error); return; }
    if (GetModuleHandleW(*Path)) { Receipt.Fail(TEXT("action_already_loaded")); return; }
    Out->SetStringField(TEXT("sha256"), Sha);
    Out->SetBoolField(TEXT("possibly_modified"), true);
    Image.Module = LoadLibraryExW(*Path, nullptr, LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!Image.Module) { Receipt.Fail(TEXT("action_load_failed")); return; }
    using FRun = int (*)(const char*, unsigned, void*, void (*)(void*, const char*, unsigned));
    FRun Run = reinterpret_cast<FRun>(GetProcAddress(Image.Module, "UE427ActionRun"));
    if (!Run) { Receipt.Fail(TEXT("action_entry_missing")); return; }
    if (ActionPins.FindRef(Request.ActionSlot) != Request.ActionPin)
    {
        ActionPins.Add(Request.ActionSlot, Request.ActionPin);
        ActionEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits);
    }
    FTCHARToUTF8 Input(*Request.ActionInput);
    FOutput Output;
    Output.Limit = 1024 * 1024;
    const double Start = FPlatformTime::Seconds();
    const int Code = Run(Input.Get(), static_cast<unsigned>(Input.Length()), &Output, &CopyOutput);
    TSharedPtr<FJsonObject> Result;
    if (Output.bExceeded || FPlatformTime::Seconds() - Start > 30) { Receipt.Fail(TEXT("action_budget_exhausted")); return; }
    if (!DecodeJson(Output.Bytes, Result)) { Receipt.Fail(TEXT("action_output_invalid")); return; }
    Out->SetObjectField(TEXT("result"), Result);
    if (Code != 0 || !Matches(Result, TEXT("status"), TEXT("ok"))) { Receipt.Fail(TEXT("action_failed")); return; }
    Receipt.SetStatus(TEXT("ok"));
#else
    Receipt.Fail(TEXT("action_platform_unsupported"), TEXT("unsupported"));
#endif
}
