#include "OpsHost.h"
#include "EditorBusy.h"
#include "HAL/PlatformProcess.h"
#include "Modules/ModuleManifest.h"
#include "NativeModule.h"
#include "OpsAbi.h"
#include "OpsRouting.h"
#include "QueryImagePolicy.h"
#include "ReceiptBuilder.h"
#include "RequestGate.h"
#include <type_traits>

namespace OpsHost
{
using namespace NativeModule;
using FEntry = int (*)(const char*, unsigned, void*, UE427OpsAbi::FEmit);
static_assert(std::is_same<UE427OpsAbi::FDescribe, FEntry>::value, "Describe ABI");
static_assert(std::is_same<UE427OpsAbi::FValidate, FEntry>::value, "Validate ABI");
static_assert(std::is_same<UE427OpsAbi::FRun, FEntry>::value, "Run ABI");
static_assert(std::is_same<decltype(&CopyOutput), UE427OpsAbi::FEmit>::value, "Emitter ABI");

// A lossy UTF-8 conversion must never turn malformed DLL output into a
// successful business receipt. Also reject embedded NULs.
bool DecodeOpsJson(const TArray<uint8>& Bytes, TSharedPtr<FJsonObject>& Object)
{
    if (!Bytes.Num() || Bytes.Contains(0)) return false;
    FUTF8ToTCHAR Decoded(reinterpret_cast<const ANSICHAR*>(Bytes.GetData()), Bytes.Num());
    const FString Text(Decoded.Length(), Decoded.Get());
    FTCHARToUTF8 Encoded(*Text);
    if (Encoded.Length() != Bytes.Num() || FMemory::Memcmp(Encoded.Get(), Bytes.GetData(), Bytes.Num()) != 0) return false;
    return FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object) && Object.IsValid();
}

struct FDomain
{
    FString Name;
    TArray<FString> Operations, Capabilities;
};
const FDomain Domains[] = {
    { TEXT("ActorOps"), { TEXT("actor_batch") }, { TEXT("actor_batch_v1") } },
    { TEXT("DataOps"), { TEXT("data_batch"), TEXT("read_data_structure") },
        { TEXT("data_batch_typed_containers_v10"), TEXT("data_structure_typed_containers_v8") } },
    { TEXT("MaterialOps"), { TEXT("material_batch"), TEXT("read_material_structure") },
        { TEXT("material_batch_v5"), TEXT("material_structure_v4") } },
    { TEXT("BlueprintOps"), { TEXT("create_blueprint"), TEXT("blueprint_batch"), TEXT("read_blueprint_structure"), TEXT("discover_blueprint_graph") },
        { TEXT("blueprint_create_v3"), TEXT("blueprint_batch_v4"), TEXT("blueprint_unlua_bind_v1"), TEXT("blueprint_delete_nodes_v1"),
          TEXT("widget_set_variable_v1"), TEXT("widget_animation_playback_range_v1"), TEXT("blueprint_structure_v3"), TEXT("blueprint_graph_discovery_v2") } },
};

bool ExactSet(const TArray<FString>& Values, const TArray<FString>& Expected)
{
    if (Values.Num() != Expected.Num()) return false;
    for (const FString& Key : Expected)
        if (!Values.ContainsByPredicate([&](const FString& Value) { return Value.Equals(Key, ESearchCase::CaseSensitive); })) return false;
    return true;
}

struct FResident
{
#if PLATFORM_WINDOWS
    HMODULE Handle = nullptr; // Process lifetime, including quarantined loads.
#endif
    UE427OpsAbi::FDescribe Describe = nullptr;
    UE427OpsAbi::FValidate Validate = nullptr;
    UE427OpsAbi::FRun Run = nullptr;
    TArray<FString> Imports;
    bool bQuarantined = true;
};
struct FActive
{
    FString DllSha256;
    uint64 Generation = 0;
    UE427OpsAbi::FValidate Validate = nullptr;
    UE427OpsAbi::FRun Run = nullptr;
};
struct FQuota
{
    uint32 Attempts = 0;
};
uint64 ImageBytes = 0;
TMap<FString, FResident> Residents;
TMap<FString, FQuota> Quotas;
TMap<FString, FActive> ActiveOps;
TMap<FString, FString> Diagnostics;
FString OpsSession, OpsEpoch, OpsEngineBuildId, OpsEngineRoot, ActiveManifestSha256;
uint64 LastGeneration = 0;

TSharedRef<FJsonObject> Pack()
{
    auto Result = MakeShared<FJsonObject>();
    Result->SetStringField(TEXT("epoch"), OpsEpoch);
    Result->SetStringField(TEXT("engineRoot"), OpsEngineRoot);
    Result->SetStringField(TEXT("engineBuildId"), OpsEngineBuildId);
    Result->SetStringField(TEXT("bridgeBuildId"), BridgeIdentity::BuildId());
    Result->SetStringField(TEXT("abiVersion"), UE427_OPS_ABI_VERSION);
    Result->SetStringField(TEXT("activeManifestSha256"), ActiveManifestSha256);
    auto Modules = MakeShared<FJsonObject>();
    for (const auto& Domain : Domains)
    {
        if (const FActive* Active = ActiveOps.Find(Domain.Name))
        {
            auto Module = MakeShared<FJsonObject>();
            Module->SetStringField(TEXT("dllSha256"), Active->DllSha256);
            Module->SetNumberField(TEXT("generation"), static_cast<double>(Active->Generation));
            FJsonValues Operations, Capabilities;
            for (const FString& Name : Domain.Operations) AddString(Operations, Name);
            for (const FString& Name : Domain.Capabilities) AddString(Capabilities, Name);
            Module->SetArrayField(TEXT("operations"), Operations);
            Module->SetArrayField(TEXT("capabilities"), Capabilities);
            Modules->SetObjectField(Domain.Name, Module);
        }
    }
    Result->SetArrayField(TEXT("builtinDomains"), FJsonValues{});
    Result->SetObjectField(TEXT("modules"), Modules);
    auto Issues = MakeShared<FJsonObject>();
    for (const auto& Issue : Diagnostics) Issues->SetStringField(Issue.Key, Issue.Value);
    Result->SetObjectField(TEXT("diagnostics"), Issues);
    return Result;
}

#if PLATFORM_WINDOWS
bool Strings(const TSharedPtr<FJsonObject>& Object, const FString& Key, TArray<FString>& Values)
{
    const FJsonValues* Items = nullptr;
    if (!Object->TryGetArrayField(Key, Items) || !Items) return false;
    for (const auto& Item : *Items)
    {
        if (!Item.IsValid() || Item->Type != EJson::String || Item->AsString().IsEmpty() || Values.Contains(Item->AsString())) return false;
        Values.Add(Item->AsString());
    }
    return true;
}

bool Declaration(const TSharedPtr<FJsonObject>& Object, const FString& Domain)
{
    TArray<FString> Operations, Capabilities;
    return Matches(Object, TEXT("domain"), Domain) && Matches(Object, TEXT("abiVersion"), UE427_OPS_ABI_VERSION) &&
        Strings(Object, TEXT("operations"), Operations) && Strings(Object, TEXT("capabilities"), Capabilities) &&
        ValidateOpsModuleDeclaration(Domain, Operations, Capabilities);
}

bool DescribeMatches(const TSharedPtr<FJsonObject>& Description, const FString& Domain, const TArray<FString>& Imports)
{
    if (!Declaration(Description, Domain)) return false;
    // PE imports are authoritative. A module that also reports them must agree.
    for (const TCHAR* Key : { TEXT("imports"), TEXT("approvedImports") })
    {
        if (!Description->HasField(Key)) continue;
        TArray<FString> Names;
        if (!Strings(Description, Key, Names)) return false;
        for (FString& Name : Names) Name = Name.ToLower();
        if (!ExactSet(Names, Imports)) return false;
    }
    return true;
}

bool ReadDocument(const FString& Path, TSharedPtr<FJsonObject>& Object, const FString& Expected = FString())
{
    FLockedImage File;
    TArray<uint8> Bytes;
    FString Hash;
    return File.Read(Path, 256 * 1024, Bytes, Hash) && (Expected.IsEmpty() || Hash.Equals(Expected, ESearchCase::CaseSensitive)) &&
        OpsHost::DecodeOpsJson(Bytes, Object);
}

bool Identity(const TSharedPtr<FJsonObject>& Object, const TCHAR* Schema)
{
    FString Root;
    return Matches(Object, TEXT("schema"), Schema) && Matches(Object, TEXT("abiVersion"), UE427_OPS_ABI_VERSION) &&
        Matches(Object, TEXT("bridgeBuildId"), BridgeIdentity::BuildId()) && Matches(Object, TEXT("engineBuildId"), OpsEngineBuildId) &&
        Object->TryGetStringField(TEXT("engineRoot"), Root) && !FPaths::IsRelative(Root) &&
        NormalizePath(Root).Equals(OpsEngineRoot, ESearchCase::IgnoreCase);
}

FString ProductRoot()
{
    return FPaths::Combine(OpsEngineRoot, TEXT("UE427BridgeOps"), SafeSegment(OpsEngineBuildId), SafeSegment(BridgeIdentity::BuildId()));
}

template<typename T>
T ResolveEntry(HMODULE Module, const char* Name)
{
    FARPROC Proc = GetProcAddress(Module, Name);
    static_assert(sizeof(T) == sizeof(Proc), "Unexpected Win64 procedure pointer");
    T Entry = nullptr;
    FMemory::Memcpy(&Entry, &Proc, sizeof(Entry));
    return Entry;
}

bool LoadDomain(const FString& Domain, const FString& Sha, const TArray<FString>& Imports, FActive& Active, FString& Error)
{
    const FString Key = Domain + TEXT("_") + Sha;
    FResident* Resident = Residents.Find(Key);
    const bool bExisting = Resident != nullptr;
    if (bExisting)
    {
        if (Resident->bQuarantined) { Error = TEXT("ops_image_quarantined"); return false; }
        if (!ExactSet(Resident->Imports, Imports)) { Error = TEXT("ops_imports_changed"); return false; }
    }
    else
    {
        FQuota& Quota = Quotas.FindOrAdd(Domain);
        if (Quota.Attempts >= 32) { Error = TEXT("ops_load_attempt_limit"); return false; }
        ++Quota.Attempts;
        Resident = &Residents.Add(Key, FResident());
        const FString Path = FPaths::Combine(ProductRoot(), TEXT("modules"), Key + TEXT(".dll"));
        FLockedImage Image;
        TArray<uint8> Bytes;
        FString Hash;
        if (!Image.Read(Path, 128 * 1024 * 1024, Bytes, Hash) || !Hash.Equals(Sha, ESearchCase::CaseSensitive))
        { Error = TEXT("ops_dll_hash_mismatch"); return false; }
        const TArray<FString> Required = { ANSI_TO_TCHAR(UE427OpsAbi::DescribeExport), ANSI_TO_TCHAR(UE427OpsAbi::ValidateExport), ANSI_TO_TCHAR(UE427OpsAbi::RunExport) };
        uint32 SizeOfImage = 0;
        if (!AuditNativeImage(Bytes, Imports, Required, true, Error, &SizeOfImage)) return false;
        if (ImageBytes + SizeOfImage > 256ull * 1024 * 1024) { Error = TEXT("ops_image_budget"); return false; }
        ImageBytes += SizeOfImage;
        if (GetModuleHandleW(*Path)) { Error = TEXT("ops_untracked_module"); return false; }
        Image.Module = LoadLibraryExW(*Path, nullptr, LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        Resident->Handle = Image.DetachModule();
        if (!Resident->Handle) { Error = TEXT("ops_load_failed"); return false; }
        Resident->Describe = ResolveEntry<UE427OpsAbi::FDescribe>(Resident->Handle, UE427OpsAbi::DescribeExport);
        Resident->Validate = ResolveEntry<UE427OpsAbi::FValidate>(Resident->Handle, UE427OpsAbi::ValidateExport);
        Resident->Run = ResolveEntry<UE427OpsAbi::FRun>(Resident->Handle, UE427OpsAbi::RunExport);
        Resident->Imports = Imports;
    }
    FOutput Out;
    Out.Limit = UE427OpsAbi::DescribeMaxBytes;
    TSharedPtr<FJsonObject> Description;
    if (!Resident->Describe || !Resident->Validate || !Resident->Run ||
        Resident->Describe(nullptr, 0, &Out, &CopyOutput) != 0 || Out.bExceeded ||
        !OpsHost::DecodeOpsJson(Out.Bytes, Description) || !DescribeMatches(Description, Domain, Imports))
    {
        Resident->bQuarantined = true;
        Error = TEXT("ops_describe_invalid");
        return false;
    }
    Resident->bQuarantined = false;
    Active.DllSha256 = Sha;
    Active.Validate = Resident->Validate;
    Active.Run = Resident->Run;
    return true;
}

bool Activate(const FString& Sha, const TSharedPtr<FJsonObject>& Authority, bool bCold, FString& Error)
{
    TSharedPtr<FJsonObject> Manifest;
    const TSharedPtr<FJsonObject>* Approved = nullptr;
    const FJsonValues* Modules = nullptr;
    if (!HashText(Sha) || OpsEngineBuildId.IsEmpty() ||
        !ReadDocument(FPaths::Combine(ProductRoot(), TEXT("manifests"), Sha + TEXT(".json")), Manifest, Sha) ||
        !Identity(Manifest, TEXT("ue427-ops-pack-v1")) || !Manifest->TryGetArrayField(TEXT("modules"), Modules) ||
        !Modules || Modules->Num() < 1 || Modules->Num() > 4 ||
        !Authority->TryGetObjectField(TEXT("approvedImports"), Approved) || !Approved || !Approved->IsValid() ||
        (*Approved)->Values.Num() != Modules->Num())
    { Error = TEXT("ops_manifest_invalid"); return false; }

    struct FPending
    {
        FString Domain, Digest;
        TArray<FString> Imports;
    };
    TArray<FPending> Pending;
    TSet<FString> Seen;
    for (const auto& Value : *Modules)
    {
        const TSharedPtr<FJsonObject>* Module = nullptr;
        FString Domain, Digest;
        TArray<FString> Imports, Declared;
        if (!Value.IsValid() || !Value->TryGetObject(Module) || !Module || !Module->IsValid() ||
            !(*Module)->TryGetStringField(TEXT("domain"), Domain) || Seen.Contains(Domain) || !Declaration(*Module, Domain) ||
            !(*Module)->TryGetStringField(TEXT("dllSha256"), Digest) || !HashText(Digest) ||
            !Strings(*Approved, Domain, Imports) || !Strings(*Module, TEXT("imports"), Declared) || !ExactSet(Imports, Declared))
        { Error = TEXT("ops_declaration_invalid"); return false; }
        Seen.Add(Domain);
        Pending.Add(FPending{ Domain, Digest, MoveTemp(Imports) });
    }

    // Validate the entire manifest before allowing even the first DLL to initialize.
    TMap<FString, FActive> Next;
    for (const FPending& Item : Pending)
    {
        const FString& Domain = Item.Domain;
        FActive Entry;
        if (!LoadDomain(Domain, Item.Digest, Item.Imports, Entry, Error))
        {
            Diagnostics.Add(Domain, Error);
            if (!bCold) return false;
            continue;
        }
        Next.Add(Domain, Entry);
    }
    // No callbacks while committing. Even when reusing a resident A after B,
    // only an uninterrupted activation can retain its queue generation.
    for (auto& Pair : Next)
    {
        const FActive* Previous = ActiveOps.Find(Pair.Key);
        Pair.Value.Generation = OpsRouting::Generation(Previous, Pair.Value, LastGeneration);
        Diagnostics.Remove(Pair.Key);
    }
    ActiveOps = MoveTemp(Next);
    ActiveManifestSha256 = Sha;
    OpsEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits).ToLower();
    return true;
}

bool ConsumeOpsGrant(const FValidatedRequest& Request, TSharedPtr<FJsonObject>& Grant)
{
    const FString Base = FPlatformProcess::UserSettingsDir();
    FGuid Guid;
    if (Base.IsEmpty() || FPaths::IsRelative(Base) || OpsSession.IsEmpty() ||
        !Request.Session.Equals(OpsSession, ESearchCase::CaseSensitive) ||
        !FGuid::ParseExact(Request.RequestId, EGuidFormats::DigitsWithHyphens, Guid)) return false;
    const FString Path = FPaths::Combine(Base, TEXT("UE427EditorBridge/OpsApprovals"), OpsSession, Request.RequestId + TEXT(".json"));
    if (!ReadDocument(Path, Grant)) return false;
    const double Now = static_cast<double>(FDateTime::UtcNow().ToUnixTimestamp());
    double Expires = 0;
    FString GrantProject;
    const TArray<FString> Fields = { TEXT("version"), TEXT("session"), TEXT("requestId"), TEXT("transactionId"),
        TEXT("project"), TEXT("epoch"), TEXT("expectedRuntimeManifestSha256"), TEXT("candidateManifestSha256"),
        TEXT("approvedImports"), TEXT("expires") };
    TArray<FString> Keys;
    Grant->Values.GetKeys(Keys);
    return ExactSet(Keys, Fields) && Matches(Grant, TEXT("version"), TEXT("ue427-ops-reload-v1")) &&
        Matches(Grant, TEXT("session"), OpsSession) && Matches(Grant, TEXT("requestId"), Request.RequestId) &&
        Matches(Grant, TEXT("transactionId"), Request.TransactionId) && Matches(Grant, TEXT("epoch"), OpsEpoch) &&
        Matches(Grant, TEXT("expectedRuntimeManifestSha256"), ActiveManifestSha256) &&
        Request.ExpectedRuntimeManifestSha256.Equals(ActiveManifestSha256, ESearchCase::CaseSensitive) &&
        Matches(Grant, TEXT("candidateManifestSha256"), Request.ManifestSha256) &&
        Grant->HasTypedField<EJson::Object>(TEXT("approvedImports")) &&
        Grant->TryGetStringField(TEXT("project"), GrantProject) &&
        NormalizePath(GrantProject).Equals(NormalizePath(Request.Project), ESearchCase::IgnoreCase) &&
        Grant->HasTypedField<EJson::Number>(TEXT("expires")) && Grant->TryGetNumberField(TEXT("expires"), Expires) &&
        Expires > Now && Expires <= Now + 30 && FMath::FloorToDouble(Expires) == Expires && DeleteFileW(*Path);
}
#endif
}

bool ValidateOpsModuleDeclaration(const FString& Domain, const TArray<FString>& Operations, const TArray<FString>& Capabilities)
{
    for (const auto& Allowed : OpsHost::Domains)
        if (Allowed.Name.Equals(Domain, ESearchCase::CaseSensitive))
            return OpsHost::ExactSet(Operations, Allowed.Operations) && OpsHost::ExactSet(Capabilities, Allowed.Capabilities);
    return false;
}

FString OpsDomainFor(const FString& Operation)
{
    for (const auto& Domain : OpsHost::Domains)
        for (const FString& Name : Domain.Operations)
            if (Name.Equals(Operation, ESearchCase::CaseSensitive)) return Domain.Name;
    return FString();
}

bool HasActiveOps(const FString& Domain) { return OpsHost::ActiveOps.Contains(Domain); }

void StopOpsHost()
{
    using namespace OpsHost;
    ActiveOps.Reset();
    Residents.Reset();
    Quotas.Reset();
    LastGeneration = 0;
    ImageBytes = 0;
    Diagnostics.Reset();
    ActiveManifestSha256.Reset();
    OpsSession.Reset();
    OpsEpoch.Reset();
    OpsEngineRoot.Reset();
    OpsEngineBuildId.Reset();
}

void StartOpsHost(const FString& Session)
{
    using namespace OpsHost;
    StopOpsHost();
    OpsSession = Session;
    OpsEpoch = FGuid::NewGuid().ToString(EGuidFormats::Digits).ToLower();
#if PLATFORM_WINDOWS
    OpsEngineRoot = DeriveEngineRoot();
    FModuleManifest Engine;
    if (!FModuleManifest::TryRead(FModuleManifest::GetFileName(FPlatformProcess::BaseDir(), false), Engine) || Engine.BuildId.IsEmpty())
    { Diagnostics.Add(TEXT("trust"), TEXT("engine_build_unavailable")); return; }
    OpsEngineBuildId = Engine.BuildId;
    const FString Base = FPlatformProcess::UserSettingsDir();
    const FString Prefix = EngineRootHash16(OpsEngineRoot);
    if (Prefix.IsEmpty() || Base.IsEmpty() || FPaths::IsRelative(Base) || NativeModule::Executing || !IsInGameThread()) return;
    const FString File = Prefix + TEXT("_") + SafeSegment(OpsEngineBuildId) + TEXT("_") + SafeSegment(BridgeIdentity::BuildId()) + TEXT(".json");
    const FString Path = FPaths::Combine(Base, TEXT("UE427EditorBridge/OpsTrust"), File);
    if (!FPaths::FileExists(Path)) return;
    TGuardValue<bool> Guard(NativeModule::Executing, true);
    TSharedPtr<FJsonObject> Trust;
    FString Sha, Error;
    if (!ReadDocument(Path, Trust) || !Identity(Trust, TEXT("ue427-ops-trust-v1")) ||
        !Trust->TryGetStringField(TEXT("activeManifestSha256"), Sha) || !Activate(Sha, Trust, true, Error))
        Diagnostics.Add(TEXT("trust"), Error.IsEmpty() ? FString(TEXT("ops_trust_invalid")) : Error);
#endif
}

void WriteOpsStatus(const TSharedRef<FJsonObject>& Out, const TArray<const TCHAR*>& KernelCapabilities)
{
    TArray<FString> Names;
    for (const TCHAR* Name : KernelCapabilities)
    {
        bool bOwned = false;
        for (const auto& Domain : OpsHost::Domains) if (Domain.Capabilities.Contains(Name)) bOwned = true;
        if (!bOwned) Names.AddUnique(Name);
    }
    for (const auto& Domain : OpsHost::Domains)
        if (HasActiveOps(Domain.Name))
            for (const auto& Name : Domain.Capabilities) Names.AddUnique(Name);
    FJsonValues Capabilities;
    for (const auto& Name : Names) AddString(Capabilities, Name);
    Out->SetArrayField(TEXT("capabilities"), Capabilities);
    Out->SetObjectField(TEXT("ops_pack"), OpsHost::Pack());
}

void ReloadOpsPack(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
    FString BusyReason;
    Receipt.Get()->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    Receipt.Get()->SetStringField(TEXT("transaction_id"), Request.TransactionId);
    Receipt.Get()->SetBoolField(TEXT("possibly_modified"), false);
    if (!IsInGameThread() || NativeModule::Executing || IsOpsReloadBusy(BusyReason))
    { Receipt.Fail(BusyReason.IsEmpty() ? FString(TEXT("ops_busy")) : BusyReason, TEXT("busy")); return; }
#if PLATFORM_WINDOWS
    TGuardValue<bool> Guard(NativeModule::Executing, true);
    TSharedPtr<FJsonObject> Grant;
    if (!OpsHost::ConsumeOpsGrant(Request, Grant)) { Receipt.Fail(TEXT("ops_grant_invalid")); return; }
    FString Error;
    if (!OpsHost::Activate(Request.ManifestSha256, Grant, false, Error)) { Receipt.Fail(Error); return; }
    WriteOpsStatus(Receipt.Get(), StatusCapabilities());
    Receipt.SetStatus(TEXT("ok"));
#else
    Receipt.Fail(TEXT("ops_platform_unsupported"));
#endif
}

bool BindOpsRequest(FValidatedRequest& Request, FString& Error)
{
    if (!IsInGameThread() || NativeModule::Executing) { Error = TEXT("ops_busy"); return false; }
    const auto* Active = OpsHost::ActiveOps.Find(Request.OpsBound.Domain);
    if (!Active || !Active->Validate || !Active->Run) { Error = TEXT("ops_module_unavailable"); return false; }
    TGuardValue<bool> Guard(NativeModule::Executing, true);
    FTCHARToUTF8 Input(*Request.OpsInputUtf8);
    NativeModule::FOutput Out;
    Out.Limit = UE427OpsAbi::ValidateMaxBytes;
    if (Active->Validate(Input.Get(), Input.Length(), &Out, &NativeModule::CopyOutput) != 0 || Out.bExceeded)
    {
        Error = TEXT("ops_validation_failed");
        if (!Out.bExceeded && OpsRouting::IsValidationCode(Out.Bytes.GetData(), Out.Bytes.Num()))
        {
            FUTF8ToTCHAR Decoded(reinterpret_cast<const ANSICHAR*>(Out.Bytes.GetData()), Out.Bytes.Num());
            Error = FString(Decoded.Length(), Decoded.Get());
        }
        return false;
    }
    Request.OpsBound.Generation = Active->Generation;
    Request.OpsBound.DllSha256 = Active->DllSha256;
    Request.OpsBound.RunFn = Active->Run;
    Request.OpsBound.bBoundToOpsHost = true;
    return true;
}

void ExecuteOpsRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
    using namespace NativeModule;
    const FOpsBoundModule& Bound = Request.OpsBound;
    const auto* Active = OpsHost::ActiveOps.Find(Bound.Domain);
    auto Fail = [&](const TCHAR* Code, bool bPossiblyModified)
    {
        Receipt.Fail(Code);
        Receipt.Get()->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        Receipt.Get()->SetBoolField(TEXT("possibly_modified"), bPossiblyModified);
    };
    if (!Bound.bBoundToOpsHost || !Active || Active->Generation != Bound.Generation ||
        Active->DllSha256 != Bound.DllSha256 || !Bound.RunFn || Active->Run != Bound.RunFn)
    { Fail(TEXT("ops_generation_changed_while_queued"), false); return; }
    if (!IsInGameThread() || NativeModule::Executing) { Fail(TEXT("ops_busy"), false); return; }
    FString Reason;
    if (IsEditorBusy(Reason))
    {
        Receipt.Fail(Reason, TEXT("busy"));
        Receipt.Get()->SetBoolField(TEXT("possibly_modified"), false);
        return;
    }
    TGuardValue<bool> Guard(NativeModule::Executing, true);
    FTCHARToUTF8 Input(*Request.OpsInputUtf8);
    FOutput Output;
    Output.Limit = UE427OpsAbi::RunMaxBytes;
    const auto Code = static_cast<UE427OpsAbi::EReturnCode>(Bound.RunFn(Input.Get(), Input.Length(), &Output, &CopyOutput));
    TSharedPtr<FJsonObject> Result;
    FString Status;
    if ((Code != UE427OpsAbi::EReturnCode::Ok && Code != UE427OpsAbi::EReturnCode::Error) ||
        Output.bExceeded || !OpsHost::DecodeOpsJson(Output.Bytes, Result) || !Result->HasTypedField<EJson::String>(TEXT("status")) ||
        !Result->TryGetStringField(TEXT("status"), Status) ||
        !(Status.Equals(TEXT("ok")) || Status.Equals(TEXT("error")) || Status.Equals(TEXT("busy")) || Status.Equals(TEXT("unsupported")) || Status.Equals(TEXT("partial")) ||
          Status.Equals(TEXT("failed")) || Status.Equals(TEXT("rejected")) || Status.Equals(TEXT("cancelled"))))
    { Fail(TEXT("ops_invalid_output"), true); return; }
    // Keep business failures intact. The host exclusively owns the envelope.
    auto Envelope = Receipt.NewReceipt(Request.RequestId, Status);
    Receipt.Get()->Values = MoveTemp(Result->Values);
    for (const auto& Pair : Envelope->Values)
    {
        Receipt.Get()->RemoveField(Pair.Key);
        Receipt.Get()->SetField(Pair.Key, Pair.Value);
    }
    Receipt.Get()->RemoveField(TEXT("build_id"));
    Receipt.Get()->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
}
