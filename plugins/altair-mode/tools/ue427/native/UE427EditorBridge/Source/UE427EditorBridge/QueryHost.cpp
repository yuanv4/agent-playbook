#include "QueryHost.h"
#include "QueryImagePolicy.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "BridgeUtils.h"
#include "ViewContract.h"
#include "Containers/StringConv.h"
#include "HAL/PlatformTime.h"
#include "HAL/IConsoleManager.h"
#include "HAL/PlatformProcess.h"
#include "Modules/ModuleManifest.h"
#include "Misc/ConfigCacheIni.h"
#include "Misc/EngineVersion.h"
#include "Misc/App.h"
#include "Misc/PackageName.h"
#include "Misc/FileHelper.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonReader.h"
#include "NativeModule.h"

bool NativeModule::Executing = false;
using namespace NativeModule;

namespace
{
// Authority is held only by this Editor process. Staging or replacing files
// cannot grant trust, and a query request can never supply its own pin.
FString QuerySession;
FString QueryEngineBuild;
TMap<FString, FString> QueryPins;
FString QueryEpoch;
IConsoleObject* RevokeCommand = nullptr;

FString QueryEngine()
{
    return FEngineVersion::Current().ToString() + TEXT("|") + FApp::GetBuildVersion();
}

FString SessionQueryRoot()
{
    return NormalizePath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("UE427EditorBridge"), TEXT("Queries"), QuerySession));
}

bool SessionEntry(const TSharedPtr<FJsonObject>& Manifest, const FString& Hash)
{
    FString Project, Recipe, Path, Digest;
    const TArray<TSharedPtr<FJsonValue>>* Entries = nullptr;
    const TSharedPtr<FJsonObject>* Item = nullptr;
    if (!Manifest->TryGetStringField(TEXT("project"), Project) ||
        !Matches(Manifest, TEXT("engineBuildId"), QueryEngineBuild) ||
        !NormalizePath(Project).Equals(NormalizePath(FPaths::GetProjectFilePath()), ESearchCase::IgnoreCase) ||
        !Manifest->TryGetArrayField(TEXT("entries"), Entries) || !Entries || Entries->Num() != 1 ||
        !(*Entries)[0].IsValid() || !(*Entries)[0]->TryGetObject(Item) || !Item || !Item->IsValid()) return false;
    const TSharedPtr<FJsonObject>& Entry = *Item;
    return Matches(Entry, TEXT("session"), QuerySession) &&
        Matches(Entry, TEXT("engine"), QueryEngine()) &&
        Matches(Entry, TEXT("bridge"), BridgeIdentity::BuildId()) &&
        Matches(Entry, TEXT("queryHash"), Hash) &&
        Entry->TryGetStringField(TEXT("recipeId"), Recipe) && !Recipe.IsEmpty() &&
        Entry->TryGetStringField(TEXT("sha256"), Digest) && HashText(Digest) &&
        Entry->TryGetStringField(TEXT("path"), Path) && !FPaths::IsRelative(Path) &&
        NormalizePath(Path).Equals(SessionQueryRoot() / (Digest + TEXT(".dll")), ESearchCase::IgnoreCase);
}

#if PLATFORM_WINDOWS
// Grants come from the local MCP process after a user decision. They are
// outside project storage and bound to one request. Never read consent from
// the public query envelope, the DLL or its manifest.
bool ReadHostGrant(const FValidatedRequest& Request, const FString& QueryHash, const FString& Pin)
{
    FGuid Id;
    if (!FGuid::ParseExact(Request.RequestId, EGuidFormats::DigitsWithHyphens, Id) ||
        !Request.RequestId.Equals(Id.ToString(EGuidFormats::DigitsWithHyphens), ESearchCase::IgnoreCase)) return false;
    const FString Base = FPlatformProcess::UserSettingsDir();
    if (Base.IsEmpty() || FPaths::IsRelative(Base)) return false;
    const FString Path = FPaths::Combine(Base, TEXT("UE427EditorBridge/QueryApprovals"), QuerySession, Request.RequestId + TEXT(".json"));
    FLockedImage File;
    TArray<uint8> Bytes;
    FString Ignored;
    TSharedPtr<FJsonObject> Grant;
    if (!File.Read(Path, 16384, Bytes, Ignored) || !DecodeJson(Bytes, Grant)) return false;
    FString Project;
    double Expiry = 0;
    const double Now = static_cast<double>(FDateTime::UtcNow().ToUnixTimestamp());
    return Matches(Grant, TEXT("version"), TEXT("ue427-host-approval-v1")) &&
        Matches(Grant, TEXT("session"), QuerySession) && Matches(Grant, TEXT("epoch"), QueryEpoch) &&
        Matches(Grant, TEXT("requestId"), Request.RequestId) &&
        Grant->TryGetStringField(TEXT("project"), Project) &&
        NormalizePath(Project).Equals(NormalizePath(Request.Project), ESearchCase::IgnoreCase) &&
        Matches(Grant, TEXT("queryHash"), QueryHash) && Matches(Grant, TEXT("manifestSha256"), Pin) &&
        Matches(Grant, TEXT("previousPin"), QueryPins.FindRef(QueryHash)) &&
        Grant->TryGetNumberField(TEXT("expires"), Expiry) && Expiry > Now && Expiry <= Now + 30;
}

void RevokeSessionQuery(const TArray<FString>& Args)
{
    if (!IsInGameThread() || NativeModule::Executing || Args.Num() != 1) return;
    if (Args[0] == TEXT("all")) QueryPins.Reset();
    else if (HashText(Args[0])) QueryPins.Remove(Args[0]);
    else return;
    QueryEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits);
    UE_LOG(LogTemp, Display, TEXT("UE427 session query approval revoked: %s"), *Args[0]);
}
#endif
}

void StartQueryTrust(const FString& Session)
{
#if PLATFORM_WINDOWS
    FModuleManifest Engine;
    if (!FModuleManifest::TryRead(FModuleManifest::GetFileName(FPlatformProcess::BaseDir(), false), Engine) || Engine.BuildId.IsEmpty()) return;
    QueryEngineBuild = Engine.BuildId;
    QuerySession = Session;
    QueryEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits);
    RevokeCommand = IConsoleManager::Get().RegisterConsoleCommand(TEXT("UE427.Query.Revoke"),
        TEXT("Revoke session query approval: <query SHA-256> or all"),
        FConsoleCommandWithArgsDelegate::CreateStatic(&RevokeSessionQuery));
#endif
}

void StopQueryTrust()
{
    QueryEpoch.Reset();
    if (RevokeCommand) IConsoleManager::Get().UnregisterConsoleObject(RevokeCommand, false);
    RevokeCommand = nullptr;
    QueryPins.Reset();
    QuerySession.Reset();
    QueryEngineBuild.Reset();
}

void WriteQueryTrustStatus(const TSharedRef<FJsonObject>& Out)
{
    if (QuerySession.IsEmpty() || QueryEpoch.IsEmpty() || !RevokeCommand) return;
    const auto Trust = MakeShared<FJsonObject>();
    Trust->SetStringField(TEXT("version"), TEXT("ue427-session-query-v2"));
    Trust->SetStringField(TEXT("epoch"), QueryEpoch);
    Trust->SetStringField(TEXT("engine"), QueryEngine());
    Trust->SetStringField(TEXT("engineBuildId"), QueryEngineBuild);
    Trust->SetStringField(TEXT("root"), SessionQueryRoot());
    const auto Pins = MakeShared<FJsonObject>();
    for (const auto& Pair : QueryPins) Pins->SetStringField(Pair.Key, Pair.Value);
    Trust->SetObjectField(TEXT("pins"), Pins);
    Out->SetObjectField(TEXT("query_trust"), Trust);
}

void ExecuteQuery(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    FViewContract Contract;
    FindViewContract(TEXT("query"), TEXT("query"), Contract);
    Receipt.SetEnvelope(Contract, TEXT("query"));
    Out->SetStringField(TEXT("operation"), TEXT("query"));
    Out->SetStringField(TEXT("view"), TEXT("query"));
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    Out->SetStringField(TEXT("asset"), Request.Asset);
    if (!IsInGameThread() || NativeModule::Executing) { Receipt.Fail(TEXT("query_reentrant_or_wrong_thread"), TEXT("busy")); return; }
    TGuardValue<bool> ExecutionGuard(NativeModule::Executing, true);
    const auto Query = Request.Query;
    const TSharedPtr<FJsonObject>* Artifact = nullptr;
    const FString Version = TEXT("ue427-cpp-query-v1");
    FString RecipeId, QueryHash;
    if (!Query.IsValid() || !Matches(Query, TEXT("version"), Version) ||
        !Query->TryGetStringField(TEXT("recipeId"), RecipeId) || RecipeId.IsEmpty() ||
        !Query->TryGetStringField(TEXT("queryHash"), QueryHash) || !HashText(QueryHash) ||
        !Query->TryGetObjectField(TEXT("artifact"), Artifact) || !Artifact || !Artifact->IsValid()) { Receipt.Fail(TEXT("invalid_query_spec")); return; }
    FString ManifestPath, ManifestPin, ArtifactRoot;
    FString RequestedPath;
    if (!(*Artifact)->TryGetStringField(TEXT("path"), RequestedPath)) { Receipt.Fail(TEXT("invalid_query_spec")); return; }
    const bool bSessionArtifact = !QuerySession.IsEmpty() && Request.Session.Equals(QuerySession, ESearchCase::CaseSensitive) &&
        NormalizePath(RequestedPath).StartsWith(SessionQueryRoot() + TEXT("/"), ESearchCase::IgnoreCase);
    if (bSessionArtifact)
    {
        ManifestPin = QueryPins.FindRef(QueryHash);
        ArtifactRoot = SessionQueryRoot();
        ManifestPath = ArtifactRoot / (QueryHash + TEXT(".json"));
    }
    else if (!GConfig || !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ManifestPath"), ManifestPath, GEngineIni) ||
        !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ManifestSha256"), ManifestPin, GEngineIni) || !HashText(ManifestPin) ||
        !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ArtifactRoot"), ArtifactRoot, GEngineIni) || FPaths::IsRelative(ArtifactRoot))
    { Receipt.Fail(TEXT("query_trust_not_configured"), TEXT("unsupported")); return; }
#if PLATFORM_WINDOWS
    FLockedImage ManifestFile;
    TArray<uint8> ManifestBytes;
    FString ActualManifestHash;
    TSharedPtr<FJsonObject> Manifest;
    if (!ManifestFile.Read(ManifestPath, 1024 * 1024, ManifestBytes, ActualManifestHash) || !DecodeJson(ManifestBytes, Manifest))
    { Receipt.Fail(TEXT("query_manifest_untrusted")); return; }
    const bool bPinned = ActualManifestHash.Equals(ManifestPin, ESearchCase::CaseSensitive);
    const bool bNewApproval = bSessionArtifact && !bPinned;
    if (bNewApproval)
    {
        if ((!QueryPins.Contains(QueryHash) && QueryPins.Num() >= 128) || !ReadHostGrant(Request, QueryHash, ActualManifestHash))
        { Receipt.Fail(TEXT("query_session_approval_required"), TEXT("unsupported")); return; }
    }
    else if (!bPinned)
    { Receipt.Fail(TEXT("query_manifest_untrusted")); return; }
    const TArray<TSharedPtr<FJsonValue>>* Entries = nullptr;
    if (!Matches(Manifest, TEXT("schema"), TEXT("ue427-query-artifacts-v1")) ||
        !Manifest->TryGetArrayField(TEXT("entries"), Entries) || !Entries || Entries->Num() > 1024)
    { Receipt.Fail(TEXT("query_manifest_invalid")); return; }
    TSharedPtr<FJsonObject> Approved;
    if (bSessionArtifact)
    {
        if (!SessionEntry(Manifest, QueryHash)) { Receipt.Fail(TEXT("query_runtime_identity_mismatch")); return; }
    }
    for (const auto& Value : *Entries)
    {
        const TSharedPtr<FJsonObject>* Candidate = nullptr;
        if (!Value.IsValid() || !Value->TryGetObject(Candidate) || !Candidate || !Candidate->IsValid()) continue;
        if (Matches(*Candidate, TEXT("recipeId"), RecipeId) && Matches(*Candidate, TEXT("queryHash"), QueryHash))
        { if (Approved.IsValid()) { Receipt.Fail(TEXT("query_manifest_ambiguous")); return; } Approved = *Candidate; }
    }
    if (!Approved.IsValid()) { Receipt.Fail(TEXT("query_not_approved"), TEXT("unsupported")); return; }
    const FString Engine = QueryEngine(), Bridge = BridgeIdentity::BuildId();
    FString Path, Sha256, Toolchain, Policy;
    if (!Approved->TryGetStringField(TEXT("path"), Path) || !Approved->TryGetStringField(TEXT("sha256"), Sha256) || !HashText(Sha256) ||
        !Matches(Approved, TEXT("engine"), Engine) || !Matches(Approved, TEXT("bridge"), Bridge) ||
        !Approved->TryGetStringField(TEXT("toolchain"), Toolchain) || Toolchain.IsEmpty() ||
        !Approved->TryGetStringField(TEXT("policy"), Policy) || Policy.IsEmpty() ||
        !Matches(Approved, TEXT("session"), Request.Session))
    { Receipt.Fail(TEXT("query_runtime_identity_mismatch")); return; }
    if (!RequestedPath.Equals(Path, ESearchCase::IgnoreCase) || !Matches(*Artifact, TEXT("sha256"), Sha256) ||
        !Matches(*Artifact, TEXT("engine"), Engine) || !Matches(*Artifact, TEXT("bridge"), Bridge) ||
        !Matches(*Artifact, TEXT("toolchain"), Toolchain) || !Matches(*Artifact, TEXT("policy"), Policy))
    { Receipt.Fail(TEXT("query_artifact_identity_mismatch")); return; }
    FString Root = NormalizePath(ArtifactRoot); Root.RemoveFromEnd(TEXT("/"));
    const FString FullPath = NormalizePath(Path);
    if (!FullPath.StartsWith(Root + TEXT("/"), ESearchCase::IgnoreCase) || !FPaths::GetExtension(Path).Equals(TEXT("dll"), ESearchCase::IgnoreCase))
    { Receipt.Fail(TEXT("query_artifact_path_rejected")); return; }
    double OutputLimit = 0, Duration = 0;
    if (!Approved->TryGetNumberField(TEXT("maxOutputBytes"), OutputLimit) || OutputLimit < 1024 || OutputLimit > 16 * 1024 * 1024 || OutputLimit != static_cast<int32>(OutputLimit) ||
        !Approved->TryGetNumberField(TEXT("maxDurationMs"), Duration) || Duration < 1 || Duration > 30000)
    { Receipt.Fail(TEXT("query_manifest_budget_invalid")); return; }
    FString CancellationDirectory;
    if (GConfig) GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("CancellationDirectory"), CancellationDirectory, GEngineIni);
    auto Cancelled = [&]() { return !CancellationDirectory.IsEmpty() && !FPaths::IsRelative(CancellationDirectory) && !Request.RequestId.Contains(TEXT("/")) && !Request.RequestId.Contains(TEXT("\\")) && !Request.RequestId.Contains(TEXT("..")) && FPaths::FileExists(FPaths::Combine(CancellationDirectory, Request.RequestId + TEXT(".cancel"))); };
    if (Cancelled()) { Receipt.Fail(TEXT("query_cancelled")); return; }
    FLockedImage Image;
    TArray<uint8> ImageBytes;
    FString ActualHash;
    if (!Image.Read(Path, 128 * 1024 * 1024, ImageBytes, ActualHash) || !ActualHash.Equals(Sha256, ESearchCase::CaseSensitive)) { Receipt.Fail(TEXT("query_artifact_hash_mismatch")); return; }
    const TArray<TSharedPtr<FJsonValue>>* ImportValues = nullptr;
    TArray<FString> ApprovedImports;
    if (!Approved->TryGetArrayField(TEXT("approvedImports"), ImportValues) || !ImportValues) { Receipt.Fail(TEXT("query_manifest_imports_missing")); return; }
    for (const auto& Value : *ImportValues) { FString Name; if (!Value.IsValid() || !Value->TryGetString(Name) || Name.IsEmpty()) { Receipt.Fail(TEXT("query_manifest_imports_invalid")); return; } ApprovedImports.Add(Name); }
    FString ImageError;
    if (!AuditQueryImage(ImageBytes, ApprovedImports, ImageError)) { Receipt.Fail(ImageError); return; }
    if (bSessionArtifact && GetModuleHandleW(*FullPath)) { Receipt.Fail(TEXT("query_module_already_loaded")); return; }
    Image.Module = LoadLibraryExW(*FullPath, nullptr, LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!Image.Module) { Receipt.Fail(TEXT("query_module_load_failed")); return; }
    using FRun = int (*)(const char*, unsigned, void*, void (*)(void*, const char*, unsigned));
    FRun Run = reinterpret_cast<FRun>(GetProcAddress(Image.Module, "UE427QueryRun"));
    if (!Run) { Receipt.Fail(TEXT("query_entry_missing")); return; }
    if (bNewApproval) QueryPins.Add(QueryHash, ActualManifestHash);
    FString Input;
    if (!FJsonSerializer::Serialize(Request.QueryEnvelope.ToSharedRef(), TJsonWriterFactory<>::Create(&Input))) { Receipt.Fail(TEXT("query_input_serialization_failed")); return; }
    FTCHARToUTF8 InputUtf8(*Input);
    FOutput Output; Output.Limit = static_cast<int32>(OutputLimit);
    const double Start = FPlatformTime::Seconds();
    const int Status = Run(InputUtf8.Get(), static_cast<unsigned>(InputUtf8.Length()), &Output, &CopyOutput);
    if (Cancelled() || Status == 3) { Receipt.Fail(TEXT("query_cancelled")); return; }
    if (Output.bExceeded || Status == 2 || (FPlatformTime::Seconds() - Start) * 1000 > Duration) { Receipt.Fail(TEXT("query_budget_exhausted")); return; }
    if (Status != 0) { Receipt.Fail(FString::Printf(TEXT("query_execution_status_%d"), Status)); return; }
    TSharedPtr<FJsonObject> Result;
    if (!DecodeJson(Output.Bytes, Result)) { Receipt.Fail(TEXT("query_output_invalid")); return; }
    FString LogicalOperation;
    Request.Parameters->TryGetStringField(TEXT("operation"), LogicalOperation);
    const bool bCpp = LogicalOperation.Equals(TEXT("cpp"), ESearchCase::CaseSensitive);
    if (!bCpp)
    {
        FString ResultStatus;
        if (!Result->TryGetStringField(TEXT("status"), ResultStatus)) { Receipt.Fail(TEXT("query_recipe_status_missing")); return; }
        if (!ResultStatus.Equals(TEXT("ok"), ESearchCase::CaseSensitive))
        {
            FString Code;
            Result->TryGetStringField(TEXT("error"), Code);
            Out->SetObjectField(TEXT("result"), Result);
            const bool bKnownStatus = ResultStatus.Equals(TEXT("busy"), ESearchCase::CaseSensitive) ||
                ResultStatus.Equals(TEXT("unsupported"), ESearchCase::CaseSensitive);
            Receipt.Fail(Code.IsEmpty() ? TEXT("query_recipe_failed") : Code, bKnownStatus ? ResultStatus : TEXT("error"));
            return;
        }
        const TPair<const TCHAR*, FString> ResultPins[] = {
            TPair<const TCHAR*, FString>(TEXT("request_id"), Request.RequestId), TPair<const TCHAR*, FString>(TEXT("session"), Request.Session),
            TPair<const TCHAR*, FString>(TEXT("project"), NormalizePath(Request.Project)), TPair<const TCHAR*, FString>(TEXT("build_id"), BridgeIdentity::BuildId())};
        for (const auto& Pin : ResultPins)
        {
            FString Actual;
            const auto Case = FCString::Strcmp(Pin.Key, TEXT("project")) == 0 ? ESearchCase::IgnoreCase : ESearchCase::CaseSensitive;
            if (Result->HasField(Pin.Key) && (!Result->TryGetStringField(Pin.Key, Actual) || !Actual.Equals(Pin.Value, Case)))
            { Receipt.Fail(TEXT("query_result_identity_mismatch")); return; }
            Result->SetStringField(Pin.Key, Pin.Value);
        }
        FString ResultAsset;
        if (Result->HasField(TEXT("asset")) && (!Result->TryGetStringField(TEXT("asset"), ResultAsset) ||
            (ResultAsset != Request.Asset && FPackageName::ObjectPathToPackageName(ResultAsset) != Request.Asset)))
        { Receipt.Fail(TEXT("query_result_identity_mismatch")); return; }
        if (!Result->HasField(TEXT("asset"))) Result->SetStringField(TEXT("asset"), Request.Asset);
        for (const TCHAR* Key : {TEXT("operation"), TEXT("view")})
        {
            FString Expected;
            if (Request.Parameters->HasField(Key))
            {
                if (!Request.Parameters->TryGetStringField(Key, Expected) || (Result->HasField(Key) && !Matches(Result, Key, Expected)))
                { Receipt.Fail(TEXT("query_result_contract_mismatch")); return; }
                Result->SetStringField(Key, Expected);
            }
        }
        Out->SetStringField(TEXT("asset"), Result->GetStringField(TEXT("asset")));
    }
    const TSharedRef<FJsonObject> Identity = MakeShared<FJsonObject>();
    Identity->SetStringField(TEXT("version"), Version); Identity->SetStringField(TEXT("recipeId"), RecipeId); Identity->SetStringField(TEXT("queryHash"), QueryHash);
    Identity->SetStringField(TEXT("artifactSha256"), Sha256); Identity->SetStringField(TEXT("policy"), Policy);
    Out->SetObjectField(TEXT("query"), Identity);
    Out->SetObjectField(TEXT("result"), Result);
    bool bComplete = true;
    if (!bCpp) Result->TryGetBoolField(TEXT("complete_for_scope"), bComplete);
    Receipt.CompleteEnvelope(Contract, bComplete);
    Receipt.SetStatus(TEXT("ok"));
#else
    Receipt.Fail(TEXT("query_platform_unsupported"), TEXT("unsupported"));
#endif
}
