#include "QueryHost.h"
#include "QueryImagePolicy.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "BridgeUtils.h"
#include "ViewContract.h"
#include "Containers/StringConv.h"
#include "HAL/PlatformTime.h"
#include "Misc/ConfigCacheIni.h"
#include "Misc/EngineVersion.h"
#include "Misc/App.h"
#include "Misc/PackageName.h"
#include "Misc/FileHelper.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonReader.h"
#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include <bcrypt.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

namespace
{
bool bExecutingQuery = false;
bool HashText(const FString& Text)
{
    if (Text.Len() != 64) return false;
    for (TCHAR C : Text) if (!((C >= '0' && C <= '9') || (C >= 'a' && C <= 'f'))) return false;
    return true;
}
struct FOutput
{
    TArray<uint8> Bytes;
    int32 Limit = 0;
    bool bExceeded = false;
};
void CopyOutput(void* Context, const char* Data, unsigned Count)
{
    FOutput& Out = *static_cast<FOutput*>(Context);
    if (Out.bExceeded) return;
    if (!Data || Count > static_cast<unsigned>(Out.Limit - Out.Bytes.Num())) { Out.bExceeded = true; return; }
    Out.Bytes.Append(reinterpret_cast<const uint8*>(Data), static_cast<int32>(Count));
}
bool DecodeJson(const TArray<uint8>& Bytes, TSharedPtr<FJsonObject>& Out)
{
    if (Bytes.Num() == 0) return false;
    FUTF8ToTCHAR Utf8(reinterpret_cast<const ANSICHAR*>(Bytes.GetData()), Bytes.Num());
    return FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Utf8.Length(), Utf8.Get())), Out) && Out.IsValid();
}
#if PLATFORM_WINDOWS
struct FLockedImage
{
    HANDLE File = INVALID_HANDLE_VALUE;
    HMODULE Module = nullptr;
    TArray<HANDLE> Directories;
    ~FLockedImage() { if (Module) FreeLibrary(Module); if (File != INVALID_HANDLE_VALUE) CloseHandle(File); for (HANDLE Directory : Directories) CloseHandle(Directory); }
    bool Read(const FString& Path, int32 MaxBytes, TArray<uint8>& Bytes, FString& Hash)
    {
        if (FPaths::IsRelative(Path) || Path.Contains(TEXT("..")) || Path.StartsWith(TEXT("\\\\"))) return false;
        FString Parent = FPaths::GetPath(NormalizePath(Path));
        while (Parent.Len() > 3)
        {
            HANDLE Directory = CreateFileW(*Parent, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (Directory == INVALID_HANDLE_VALUE) return false;
            Directories.Add(Directory);
            BY_HANDLE_FILE_INFORMATION Information;
            if (!GetFileInformationByHandle(Directory, &Information) || (Information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
            const FString Next = FPaths::GetPath(Parent);
            if (Next == Parent) return false;
            Parent = Next;
        }
        File = CreateFileW(*Path, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (File == INVALID_HANDLE_VALUE) return false;
        WCHAR FinalPath[32768];
        DWORD Length = GetFinalPathNameByHandleW(File, FinalPath, UE_ARRAY_COUNT(FinalPath), FILE_NAME_NORMALIZED);
        if (!Length || Length >= UE_ARRAY_COUNT(FinalPath)) return false;
        FString Canonical(FinalPath);
        Canonical.RemoveFromStart(TEXT("\\\\?\\"));
        if (!NormalizePath(Canonical).Equals(NormalizePath(Path), ESearchCase::IgnoreCase)) return false;
        LARGE_INTEGER Size;
        if (!GetFileSizeEx(File, &Size) || Size.QuadPart < 1 || Size.QuadPart > MaxBytes) return false;
        Bytes.SetNumUninitialized(static_cast<int32>(Size.QuadPart));
        DWORD ReadCount = 0;
        if (!ReadFile(File, Bytes.GetData(), Bytes.Num(), &ReadCount, nullptr) || ReadCount != static_cast<DWORD>(Bytes.Num())) return false;
        BCRYPT_ALG_HANDLE Algorithm = nullptr;
        if (BCryptOpenAlgorithmProvider(&Algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) < 0) return false;
        uint8 Digest[32];
        DWORD ObjectBytes = 0, PropertyBytes = 0;
        NTSTATUS Status = BCryptGetProperty(Algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&ObjectBytes), sizeof(ObjectBytes), &PropertyBytes, 0);
        TArray<uint8> HashObject;
        if (Status >= 0) HashObject.SetNumUninitialized(ObjectBytes);
        BCRYPT_HASH_HANDLE Hasher = nullptr;
        if (Status >= 0) Status = BCryptCreateHash(Algorithm, &Hasher, HashObject.GetData(), HashObject.Num(), nullptr, 0, 0);
        if (Status >= 0) Status = BCryptHashData(Hasher, Bytes.GetData(), Bytes.Num(), 0);
        if (Status >= 0) Status = BCryptFinishHash(Hasher, Digest, sizeof(Digest), 0);
        if (Hasher) BCryptDestroyHash(Hasher);
        BCryptCloseAlgorithmProvider(Algorithm, 0);
        if (Status < 0) return false;
        Hash = BytesToHex(Digest, UE_ARRAY_COUNT(Digest)).ToLower();
        return true;
    }
};
#endif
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
    if (!IsInGameThread() || bExecutingQuery) { Receipt.Fail(TEXT("query_reentrant_or_wrong_thread"), TEXT("busy")); return; }
    TGuardValue<bool> Executing(bExecutingQuery, true);
    const auto Query = Request.Query;
    const TSharedPtr<FJsonObject>* Artifact = nullptr;
    FString Version, RecipeId, QueryHash;
    if (!Query.IsValid() || !Query->TryGetStringField(TEXT("version"), Version) || Version != TEXT("ue427-cpp-query-v1") ||
        !Query->TryGetStringField(TEXT("recipeId"), RecipeId) || RecipeId.IsEmpty() ||
        !Query->TryGetStringField(TEXT("queryHash"), QueryHash) || !HashText(QueryHash) ||
        !Query->TryGetObjectField(TEXT("artifact"), Artifact) || !Artifact || !Artifact->IsValid()) { Receipt.Fail(TEXT("invalid_query_spec")); return; }
    FString ManifestPath, ManifestPin, ArtifactRoot;
    if (!GConfig || !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ManifestPath"), ManifestPath, GEngineIni) ||
        !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ManifestSha256"), ManifestPin, GEngineIni) || !HashText(ManifestPin) ||
        !GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("ArtifactRoot"), ArtifactRoot, GEngineIni) || FPaths::IsRelative(ArtifactRoot))
    { Receipt.Fail(TEXT("query_trust_not_configured"), TEXT("unsupported")); return; }
#if PLATFORM_WINDOWS
    FLockedImage ManifestFile;
    TArray<uint8> ManifestBytes;
    FString ActualManifestHash;
    TSharedPtr<FJsonObject> Manifest;
    if (!ManifestFile.Read(ManifestPath, 1024 * 1024, ManifestBytes, ActualManifestHash) || ActualManifestHash != ManifestPin || !DecodeJson(ManifestBytes, Manifest))
    { Receipt.Fail(TEXT("query_manifest_untrusted")); return; }
    const TArray<TSharedPtr<FJsonValue>>* Entries = nullptr;
    FString ManifestSchema;
    if (!Manifest->TryGetStringField(TEXT("schema"), ManifestSchema) || ManifestSchema != TEXT("ue427-query-artifacts-v1") || !Manifest->TryGetArrayField(TEXT("entries"), Entries) || !Entries || Entries->Num() > 1024) { Receipt.Fail(TEXT("query_manifest_invalid")); return; }
    TSharedPtr<FJsonObject> Approved;
    for (const auto& Value : *Entries)
    {
        const TSharedPtr<FJsonObject>* Candidate = nullptr;
        FString Id, Hash;
        if (!Value.IsValid() || !Value->TryGetObject(Candidate) || !Candidate || !Candidate->IsValid()) continue;
        if ((*Candidate)->TryGetStringField(TEXT("recipeId"), Id) && Id == RecipeId && (*Candidate)->TryGetStringField(TEXT("queryHash"), Hash) && Hash == QueryHash)
        { if (Approved.IsValid()) { Receipt.Fail(TEXT("query_manifest_ambiguous")); return; } Approved = *Candidate; }
    }
    if (!Approved.IsValid()) { Receipt.Fail(TEXT("query_not_approved"), TEXT("unsupported")); return; }
    FString Path, Sha256, Engine, Bridge, Toolchain, Policy, Session;
    if (!Approved->TryGetStringField(TEXT("path"), Path) || !Approved->TryGetStringField(TEXT("sha256"), Sha256) || !HashText(Sha256) ||
        !Approved->TryGetStringField(TEXT("engine"), Engine) || Engine != FEngineVersion::Current().ToString() + TEXT("|") + FApp::GetBuildVersion() ||
        !Approved->TryGetStringField(TEXT("bridge"), Bridge) || Bridge != BridgeIdentity::BuildId() ||
        !Approved->TryGetStringField(TEXT("toolchain"), Toolchain) || Toolchain.IsEmpty() ||
        !Approved->TryGetStringField(TEXT("policy"), Policy) || Policy.IsEmpty() ||
        !Approved->TryGetStringField(TEXT("session"), Session) || Session != Request.Session)
    { Receipt.Fail(TEXT("query_runtime_identity_mismatch")); return; }
    const TPair<const TCHAR*, FString> Pins[] = {
        TPair<const TCHAR*, FString>(TEXT("path"), Path), TPair<const TCHAR*, FString>(TEXT("sha256"), Sha256),
        TPair<const TCHAR*, FString>(TEXT("engine"), Engine), TPair<const TCHAR*, FString>(TEXT("bridge"), Bridge),
        TPair<const TCHAR*, FString>(TEXT("toolchain"), Toolchain), TPair<const TCHAR*, FString>(TEXT("policy"), Policy)};
    for (const auto& Pin : Pins) { FString Actual; if (!(*Artifact)->TryGetStringField(Pin.Key, Actual) || Actual != Pin.Value) { Receipt.Fail(TEXT("query_artifact_identity_mismatch")); return; } }
    FString Root = NormalizePath(ArtifactRoot); Root.RemoveFromEnd(TEXT("/"));
    const FString FullPath = NormalizePath(Path);
    if (!FullPath.StartsWith(Root + TEXT("/"), ESearchCase::IgnoreCase) || !FPaths::GetExtension(Path).Equals(TEXT("dll"), ESearchCase::IgnoreCase))
    { Receipt.Fail(TEXT("query_artifact_path_rejected")); return; }
    double OutputLimit = 0, Duration = 0;
    if (!Approved->TryGetNumberField(TEXT("maxOutputBytes"), OutputLimit) || OutputLimit < 1024 || OutputLimit > 16 * 1024 * 1024 || OutputLimit != static_cast<int32>(OutputLimit) ||
        !Approved->TryGetNumberField(TEXT("maxDurationMs"), Duration) || Duration < 1 || Duration > 30000)
    { Receipt.Fail(TEXT("query_manifest_budget_invalid")); return; }
    FString CancellationDirectory;
    GConfig->GetString(TEXT("UE427EditorBridge.QueryTrust"), TEXT("CancellationDirectory"), CancellationDirectory, GEngineIni);
    auto Cancelled = [&]() { return !CancellationDirectory.IsEmpty() && !FPaths::IsRelative(CancellationDirectory) && !Request.RequestId.Contains(TEXT("/")) && !Request.RequestId.Contains(TEXT("\\")) && !Request.RequestId.Contains(TEXT("..")) && FPaths::FileExists(FPaths::Combine(CancellationDirectory, Request.RequestId + TEXT(".cancel"))); };
    if (Cancelled()) { Receipt.Fail(TEXT("query_cancelled")); return; }
    FLockedImage Image;
    TArray<uint8> ImageBytes;
    FString ActualHash;
    if (!Image.Read(Path, 128 * 1024 * 1024, ImageBytes, ActualHash) || ActualHash != Sha256) { Receipt.Fail(TEXT("query_artifact_hash_mismatch")); return; }
    const TArray<TSharedPtr<FJsonValue>>* ImportValues = nullptr;
    TArray<FString> ApprovedImports;
    if (!Approved->TryGetArrayField(TEXT("approvedImports"), ImportValues) || !ImportValues) { Receipt.Fail(TEXT("query_manifest_imports_missing")); return; }
    for (const auto& Value : *ImportValues) { FString Name; if (!Value.IsValid() || !Value->TryGetString(Name) || Name.IsEmpty()) { Receipt.Fail(TEXT("query_manifest_imports_invalid")); return; } ApprovedImports.Add(Name); }
    FString ImageError;
    if (!AuditQueryImage(ImageBytes, ApprovedImports, ImageError)) { Receipt.Fail(ImageError); return; }
    Image.Module = LoadLibraryExW(*FullPath, nullptr, LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!Image.Module) { Receipt.Fail(TEXT("query_module_load_failed")); return; }
    using FRun = int (*)(const char*, unsigned, void*, void (*)(void*, const char*, unsigned));
    FRun Run = reinterpret_cast<FRun>(GetProcAddress(Image.Module, "UE427QueryRun"));
    if (!Run) { Receipt.Fail(TEXT("query_entry_missing")); return; }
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
    if (LogicalOperation != TEXT("cpp"))
    {
    FString ResultStatus;
    if (!Result->TryGetStringField(TEXT("status"), ResultStatus)) { Receipt.Fail(TEXT("query_recipe_status_missing")); return; }
    if (ResultStatus != TEXT("ok"))
    {
        FString Code;
        Result->TryGetStringField(TEXT("error"), Code);
        Out->SetObjectField(TEXT("result"), Result);
        Receipt.Fail(Code.IsEmpty() ? TEXT("query_recipe_failed") : Code, ResultStatus == TEXT("busy") || ResultStatus == TEXT("unsupported") ? ResultStatus : TEXT("error"));
        return;
    }
    const TPair<const TCHAR*, FString> ResultPins[] = {
        TPair<const TCHAR*, FString>(TEXT("request_id"), Request.RequestId), TPair<const TCHAR*, FString>(TEXT("session"), Request.Session),
        TPair<const TCHAR*, FString>(TEXT("project"), NormalizePath(Request.Project)), TPair<const TCHAR*, FString>(TEXT("build_id"), BridgeIdentity::BuildId())};
    for (const auto& Pin : ResultPins)
    {
        FString Actual;
        if (Result->HasField(Pin.Key) && (!Result->TryGetStringField(Pin.Key, Actual) || Actual != Pin.Value)) { Receipt.Fail(TEXT("query_result_identity_mismatch")); return; }
        Result->SetStringField(Pin.Key, Pin.Value);
    }
    FString ResultAsset;
    if (Result->HasField(TEXT("asset")) && (!Result->TryGetStringField(TEXT("asset"), ResultAsset) ||
        (ResultAsset != Request.Asset && FPackageName::ObjectPathToPackageName(ResultAsset) != Request.Asset)))
    { Receipt.Fail(TEXT("query_result_identity_mismatch")); return; }
    if (!Result->HasField(TEXT("asset"))) Result->SetStringField(TEXT("asset"), Request.Asset);
    for (const TCHAR* Key : {TEXT("operation"), TEXT("view")})
    {
        FString Expected, Actual;
        if (Request.Parameters->HasField(Key))
        {
            if (!Request.Parameters->TryGetStringField(Key, Expected) || (Result->HasField(Key) && (!Result->TryGetStringField(Key, Actual) || Actual != Expected)))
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
    if (LogicalOperation != TEXT("cpp")) Result->TryGetBoolField(TEXT("complete_for_scope"), bComplete);
    Receipt.CompleteEnvelope(Contract, bComplete);
    Receipt.SetStatus(TEXT("ok"));
#else
    Receipt.Fail(TEXT("query_platform_unsupported"), TEXT("unsupported"));
#endif
}
