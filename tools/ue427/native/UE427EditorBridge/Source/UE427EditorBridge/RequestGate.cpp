#include "RequestGate.h"
#include "BridgeUtils.h"
#include "NativeModule.h"
#include "OpsHost.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "Misc/PackageName.h"

static bool ValidateRequestEnvelope(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId,
    const FGateContext& Context, FValidatedRequest& Request, FString& OutError)
{
    auto Reject = [&](const TCHAR* Error) { OutError = Error; return false; };
    FString Schema;
    if (!Body->TryGetStringField(TEXT("schema"), Schema) || Schema != TEXT("ue427-editor-request-v1") ||
        !Body->TryGetStringField(TEXT("request_id"), Request.RequestId) || Request.RequestId != ExpectedId ||
        !Body->TryGetStringField(TEXT("project"), Request.Project) ||
        !NormalizePath(Request.Project).Equals(NormalizePath(Context.ProjectFile), ESearchCase::IgnoreCase) ||
        !Body->TryGetStringField(TEXT("operation"), Request.Operation)) return Reject(TEXT("schema_or_project_mismatch"));
    if (Request.Operation == TEXT("edit_blueprint") || Request.Operation == TEXT("edit_data_table"))
        return Reject(TEXT("legacy_edit_operation_disabled"));
    if (Body->HasField(TEXT("operations"))) return Reject(TEXT("unexpected_operations"));
    Body->TryGetStringField(TEXT("view"), Request.View);
    Body->TryGetStringField(TEXT("asset"), Request.Asset);
    const TSharedPtr<FJsonValue>* SessionValue = Body->Values.Find(TEXT("session"));
    if (SessionValue && (!SessionValue->IsValid() || (!(*SessionValue)->IsNull() && (!Body->TryGetStringField(TEXT("session"), Request.Session) || Request.Session != Context.Session)))) return Reject(TEXT("wrong_editor_session"));
    return true;
}

FGateResult GateRequest(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context)
{
    FGateResult Result;
    auto Reject = [&](const TCHAR* Error) { Result.ErrorCode = Error; return Result; };
    FValidatedRequest& Request = Result.Request;
    if (!ValidateRequestEnvelope(Body, ExpectedId, Context, Request, Result.ErrorCode)) return Result;
    if (Request.Operation == TEXT("status")) { Result.bAccepted = true; return Result; }
    if (Request.Operation == TEXT("native_action"))
    {
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("slot"), TEXT("manifest"), TEXT("input") };
        for (const auto& Pair : Body->Values) if (!Allowed.Contains(Pair.Key)) return Reject(TEXT("unexpected_action_field"));
        if (Request.Session.IsEmpty() || Request.Session != Context.Session ||
            !Body->TryGetStringField(TEXT("slot"), Request.ActionSlot) || Request.ActionSlot.Len() > 72 ||
            !(Request.ActionSlot.StartsWith(TEXT("edit."), ESearchCase::CaseSensitive) ||
              Request.ActionSlot.StartsWith(TEXT("write."), ESearchCase::CaseSensitive) ||
              Request.ActionSlot.StartsWith(TEXT("control."), ESearchCase::CaseSensitive)) ||
            !Body->TryGetStringField(TEXT("manifest"), Request.ActionPin) || Request.ActionPin.Len() != 64 ||
            !Body->TryGetStringField(TEXT("input"), Request.ActionInput) || Request.ActionInput.IsEmpty() || Request.ActionInput.Len() > 8192)
            return Reject(TEXT("invalid_native_action"));
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("ops_reload"))
    {
        const TArray<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"),
            TEXT("session"), TEXT("transaction_id"), TEXT("manifest_sha256"), TEXT("expected_runtime_manifest_sha256") };
        for (const auto& Pair : Body->Values)
            if (!Allowed.ContainsByPredicate([&](const FString& Key) { return Key.Equals(Pair.Key); }) ||
                !Pair.Value.IsValid() || Pair.Value->Type != EJson::String) return Reject(TEXT("unexpected_ops_reload_field"));
        FGuid Transaction, RequestGuid;
        if (Body->Values.Num() != Allowed.Num() || !Request.Operation.Equals(TEXT("ops_reload")) ||
            !Body->GetStringField(TEXT("schema")).Equals(TEXT("ue427-editor-request-v1")) ||
            !Request.RequestId.Equals(ExpectedId) || !FGuid::ParseExact(ExpectedId, EGuidFormats::DigitsWithHyphens, RequestGuid) ||
            Request.Session.IsEmpty() || !Request.Session.Equals(Context.Session) ||
            !Body->TryGetStringField(TEXT("transaction_id"), Request.TransactionId) ||
            !FGuid::ParseExact(Request.TransactionId, EGuidFormats::DigitsWithHyphens, Transaction) ||
            !Body->TryGetStringField(TEXT("manifest_sha256"), Request.ManifestSha256) || !NativeModule::HashText(Request.ManifestSha256) ||
            !Body->TryGetStringField(TEXT("expected_runtime_manifest_sha256"), Request.ExpectedRuntimeManifestSha256) ||
            (!Request.ExpectedRuntimeManifestSha256.IsEmpty() && !NativeModule::HashText(Request.ExpectedRuntimeManifestSha256)))
            return Reject(TEXT("invalid_ops_reload"));
        Result.bAccepted = true;
        return Result;
    }
    Request.OpsBound.Domain = OpsDomainFor(Request.Operation);
    if (!Request.OpsBound.Domain.IsEmpty())
    {
        if (!HasActiveOps(Request.OpsBound.Domain)) return Reject(TEXT("ops_module_unavailable"));
        // Bind and run against the same snapshot, independent of the transport's JSON tree.
        if (!FJsonSerializer::Serialize(Body, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Request.OpsInputUtf8)))
            return Reject(TEXT("invalid_request_json"));
        if (!BindOpsRequest(Request, Result.ErrorCode)) return Result;
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("exec_python"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("python_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("python") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_python_fields"));
        const TSharedPtr<FJsonObject>* PyObj = nullptr;
        if (!Body->TryGetObjectField(TEXT("python"), PyObj) || !PyObj || !PyObj->IsValid()) return Reject(TEXT("invalid_python_request"));
        Request.PythonParams = *PyObj;
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("play_control"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("play_control_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("play") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_play_fields"));
        const TSharedPtr<FJsonObject>* PlayObj = nullptr;
        if (!Body->TryGetObjectField(TEXT("play"), PlayObj) || !PlayObj || !PlayObj->IsValid()) return Reject(TEXT("invalid_play_request"));
        Request.PlayParams = *PlayObj;
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("save_packages"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("save_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("packages") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_save_fields"));
        const TArray<TSharedPtr<FJsonValue>>* PkgArray = nullptr;
        if (!Body->TryGetArrayField(TEXT("packages"), PkgArray) || !PkgArray || PkgArray->Num() < 1 || PkgArray->Num() > 64) return Reject(TEXT("invalid_save_packages"));
        TSet<FString> Seen;
        for (const TSharedPtr<FJsonValue>& Val : *PkgArray)
        {
            FString Pkg;
            if (!Val.IsValid() || !Val->TryGetString(Pkg) || Pkg.Len() > 512 || !Pkg.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Pkg) || Seen.Contains(Pkg.ToLower()))
                return Reject(TEXT("invalid_save_packages"));
            Seen.Add(Pkg.ToLower());
            Request.SavePackages.Add(Pkg);
        }
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("live_coding"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("live_coding_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("live_coding") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_live_coding_fields"));
        const TSharedPtr<FJsonObject>* LcObj = nullptr;
        if (!Body->TryGetObjectField(TEXT("live_coding"), LcObj) || !LcObj || !LcObj->IsValid()) return Reject(TEXT("invalid_live_coding_request"));
        Request.LiveCodingParams = *LcObj;
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("inspect_runtime"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("runtime_inspect_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("runtime") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_runtime_inspect_fields"));
        const TSharedPtr<FJsonObject>* RuntimeObj = nullptr;
        if (!Body->TryGetObjectField(TEXT("runtime"), RuntimeObj) || !RuntimeObj || !RuntimeObj->IsValid()) return Reject(TEXT("invalid_runtime_inspect_request"));
        Request.RuntimeParams = *RuntimeObj;
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("search_assets"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("search_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("package_path"), TEXT("recursive"), TEXT("limit") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_search_fields"));
        double Limit = 0;
        if (!Body->TryGetStringField(TEXT("package_path"), Request.PackagePath) || Request.PackagePath.Len() > 512 || Request.PackagePath.EndsWith(TEXT("/")) || !FPackageName::IsValidLongPackageName(Request.PackagePath, true) ||
            !Body->TryGetBoolField(TEXT("recursive"), Request.bRecursive) || !Body->TryGetNumberField(TEXT("limit"), Limit) || Limit < 1 || Limit > 100 || FMath::FloorToDouble(Limit) != Limit) return Reject(TEXT("invalid_asset_search"));
        Request.SearchLimit = static_cast<int32>(Limit);
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("query"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("query_requires_session"));
        if (Request.View != TEXT("query")) return Reject(TEXT("unsupported_view"));
        const TSet<FString> QueryAllowedFields = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("view"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("query"), TEXT("parameters"), TEXT("load_if_needed") };
        for (const auto& Field : Body->Values)
            if (!QueryAllowedFields.Contains(Field.Key)) return Reject(TEXT("invalid_query_fields"));
        bool bLoad = true;
        if (!Body->HasTypedField<EJson::Boolean>(TEXT("load_if_needed")) || !Body->TryGetBoolField(TEXT("load_if_needed"), bLoad) || bLoad) return Reject(TEXT("query_never_loads_assets"));
        const TSharedPtr<FJsonObject>* Query = nullptr;
        const TSharedPtr<FJsonObject>* Parameters = nullptr;
        if (!Body->TryGetObjectField(TEXT("query"), Query) || !Query || !Query->IsValid() ||
            !Body->TryGetObjectField(TEXT("parameters"), Parameters) || !Parameters || !Parameters->IsValid()) return Reject(TEXT("invalid_query_request"));
        if (!FPackageName::IsValidLongPackageName(Request.Asset, true)) return Reject(TEXT("invalid_query_asset"));
        FString ResultView, ResultOperation;
        (*Parameters)->TryGetStringField(TEXT("view"), ResultView);
        (*Parameters)->TryGetStringField(TEXT("operation"), ResultOperation);
        if (ResultView == TEXT("registry") || ResultView == TEXT("static_mesh") || ResultOperation == TEXT("discover_registry") || ResultOperation == TEXT("cached_registry_subpaths")) return Reject(TEXT("query_domain_disabled"));
        Request.Query = *Query;
        Request.Parameters = *Parameters;
        Request.QueryEnvelope = Body;
        Result.bAccepted = true;
        return Result;
    }
    return Reject(TEXT("legacy_read_operation_disabled"));
}
