#include "RequestGate.h"
#include "BridgeUtils.h"
#include "Misc/PackageName.h"

FGateResult GateRequest(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context)
{
    FGateResult Result;
    auto Reject = [&](const TCHAR* Error) { Result.ErrorCode = Error; return Result; };
    FValidatedRequest& Request = Result.Request;
    FString Schema;
    if (!Body->TryGetStringField(TEXT("schema"), Schema) || Schema != TEXT("ue427-editor-request-v1") ||
        !Body->TryGetStringField(TEXT("request_id"), Request.RequestId) || Request.RequestId != ExpectedId ||
        !Body->TryGetStringField(TEXT("project"), Request.Project) ||
        !NormalizePath(Request.Project).Equals(NormalizePath(Context.ProjectFile), ESearchCase::IgnoreCase) ||
        !Body->TryGetStringField(TEXT("operation"), Request.Operation)) return Reject(TEXT("schema_or_project_mismatch"));
    Body->TryGetStringField(TEXT("view"), Request.View);
    Body->TryGetStringField(TEXT("asset"), Request.Asset);
    const TSharedPtr<FJsonValue>* SessionValue = Body->Values.Find(TEXT("session"));
    if (SessionValue && (!SessionValue->IsValid() || (!(*SessionValue)->IsNull() && (!Body->TryGetStringField(TEXT("session"), Request.Session) || Request.Session != Context.Session)))) return Reject(TEXT("wrong_editor_session"));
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
    if (Request.Operation == TEXT("discover_blueprint_graph"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("graph_discovery_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("graph"), TEXT("owner"), TEXT("query"), TEXT("limit") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_graph_discovery_fields"));
        const TSharedPtr<FJsonObject>* Graph = nullptr; double Limit = 0;
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset) || !Body->TryGetObjectField(TEXT("graph"), Graph) || !Graph || !Graph->IsValid() || !ParseBlueprintGraphSelector(Graph->ToSharedRef(), Request.SearchGraph) || !Body->TryGetStringField(TEXT("query"), Request.SearchQuery) || Request.SearchQuery.Len() > 100 || !Body->TryGetNumberField(TEXT("limit"), Limit) || Limit < 1 || Limit > 100 || FMath::FloorToDouble(Limit) != Limit) return Reject(TEXT("invalid_graph_discovery"));
        if (Body->HasField(TEXT("owner")) && (!Body->TryGetStringField(TEXT("owner"), Request.SearchOwner) || Request.SearchOwner.Len() > 1024 || !Request.SearchOwner.StartsWith(TEXT("/")))) return Reject(TEXT("invalid_graph_discovery_owner"));
        for (TCHAR C : Request.SearchQuery) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return Reject(TEXT("invalid_graph_discovery"));
        Request.SearchLimit = static_cast<int32>(Limit); Result.bAccepted = true; return Result;
    }
    if (Request.Operation == TEXT("read_blueprint_structure"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("structure_read_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_structure_read_fields"));
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset)) return Reject(TEXT("invalid_structure_read_target"));
        Result.bAccepted = true; return Result;
    }
    if (Request.Operation == TEXT("read_material_structure") || Request.Operation == TEXT("material_batch"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("material_requires_session"));
        const bool Read = Request.Operation == TEXT("read_material_structure");
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), Read ? TEXT("name") : TEXT("batch"), Read ? TEXT("kind") : TEXT("batch"), Read ? TEXT("association") : TEXT("batch"), Read ? TEXT("index") : TEXT("batch") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_material_fields"));
        if (Request.Asset.Len()>512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset)) return Reject(TEXT("invalid_material_target"));
        if (Read) { FString Name; if (!Body->TryGetStringField(TEXT("name"),Name) || Name.IsEmpty() || Name.Len()>128 || Name.TrimStartAndEnd()!=Name) return Reject(TEXT("invalid_material_name")); for (TCHAR C:Name) if (C<0x20 || (C>=0x7f && C<=0x9f)) return Reject(TEXT("invalid_material_name")); Request.RowNames.Add(Name); FString Kind; if (!Body->TryGetStringField(TEXT("kind"),Kind) || (Kind!=TEXT("scalar") && Kind!=TEXT("vector") && Kind!=TEXT("static_switch") && Kind!=TEXT("texture"))) return Reject(TEXT("invalid_material_kind")); Request.RowNames.Add(Kind); FString Association; double Index=0; if (!Body->TryGetStringField(TEXT("association"),Association) || !Body->TryGetNumberField(TEXT("index"),Index) || !(Association==TEXT("global") ? Index==-1 : Association==TEXT("layer") && Kind!=TEXT("static_switch") && Index>=0 && Index<4 && Index==FMath::FloorToDouble(Index))) return Reject(TEXT("invalid_material_identity")); Request.RowNames.Add(Association); Request.RowNames.Add(FString::FromInt((int32)Index)); }
        else { const TSharedPtr<FJsonObject>* Batch=nullptr; if (!Body->TryGetObjectField(TEXT("batch"),Batch) || !Batch || !Batch->IsValid()) return Reject(TEXT("invalid_material_batch")); Request.MaterialBatch=MakeShared<FMaterialEditBatch>(); FString Error; if (!ParseMaterialBatch(Batch->ToSharedRef(),*Request.MaterialBatch,Error)) return Reject(TEXT("invalid_material_batch")); }
        Result.bAccepted=true; return Result;
    }
    if (Request.Operation == TEXT("read_data_structure"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("data_read_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("row") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_data_read_fields"));
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset)) return Reject(TEXT("invalid_data_read_target"));
        if (Body->HasField(TEXT("row"))) { FString Row; if (!Body->TryGetStringField(TEXT("row"), Row) || Row.IsEmpty() || Row.Len() > 256 || Row.TrimStartAndEnd() != Row) return Reject(TEXT("invalid_data_row")); for (TCHAR C : Row) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return Reject(TEXT("invalid_data_row")); Request.RowNames.Add(Row); }
        Result.bAccepted = true; return Result;
    }
    if (Request.Operation == TEXT("data_batch"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("batch_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("batch") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_batch_fields"));
        const TSharedPtr<FJsonObject>* BatchObject = nullptr;
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset) || !Body->TryGetObjectField(TEXT("batch"), BatchObject) || !BatchObject || !BatchObject->IsValid()) return Reject(TEXT("invalid_data_batch"));
        Request.DataBatch = MakeShared<FDataEditBatch>(); FString ParseError;
        if (!ParseDataBatch(BatchObject->ToSharedRef(), *Request.DataBatch, ParseError)) return Reject(TEXT("invalid_data_batch"));
        Result.bAccepted = true; return Result;
    }
    if (Request.Operation == TEXT("actor_batch"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("batch_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("batch") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_batch_fields"));
        const TSharedPtr<FJsonObject>* BatchObject = nullptr;
        if (Request.Asset.Len() > 512 || (!Request.Asset.StartsWith(TEXT("/Game/")) && !Request.Asset.StartsWith(TEXT("/Temp/"))) || !FPackageName::IsValidLongPackageName(Request.Asset, true) || !Body->TryGetObjectField(TEXT("batch"), BatchObject) || !BatchObject || !BatchObject->IsValid()) return Reject(TEXT("invalid_actor_batch"));
        Request.ActorBatch = MakeShared<FActorEditBatch>(); FString ParseError;
        if (!ParseActorBatch(BatchObject->ToSharedRef(), *Request.ActorBatch, ParseError)) return Reject(TEXT("invalid_actor_batch"));
        Result.bAccepted = true; return Result;
    }
    if (Request.Operation == TEXT("blueprint_batch"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("batch_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("batch") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_batch_fields"));
        const TSharedPtr<FJsonObject>* BatchObject = nullptr;
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset) || !Body->TryGetObjectField(TEXT("batch"), BatchObject) || !BatchObject || !BatchObject->IsValid()) return Reject(TEXT("invalid_edit_batch"));
        Request.EditBatch = MakeShared<FEditBatch>(); FString ParseError;
        if (!ParseBlueprintBatch(BatchObject->ToSharedRef(), *Request.EditBatch, ParseError)) return Reject(TEXT("invalid_edit_batch"));
        Result.bAccepted = true;
        return Result;
    }
    if (Request.Operation == TEXT("create_blueprint"))
    {
        if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("create_requires_session"));
        const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset"), TEXT("parent_class"), TEXT("blueprint_kind") };
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return Reject(TEXT("invalid_create_fields"));
        if (Request.Asset.Len() > 512 || !Request.Asset.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(Request.Asset) || !Body->TryGetStringField(TEXT("parent_class"), Request.ParentClassPath) || Request.ParentClassPath.Len() > 1024 || !Request.ParentClassPath.StartsWith(TEXT("/"))) return Reject(TEXT("invalid_blueprint_create"));
        if (Body->HasField(TEXT("blueprint_kind")) && !Body->TryGetStringField(TEXT("blueprint_kind"), Request.BlueprintKind)) return Reject(TEXT("invalid_blueprint_create"));
        if ((Request.BlueprintKind != TEXT("blueprint") && Request.BlueprintKind != TEXT("widget_blueprint")) || (Request.BlueprintKind == TEXT("widget_blueprint") && Request.ParentClassPath != TEXT("/Script/UMG.UserWidget")) || (Request.BlueprintKind == TEXT("blueprint") && Request.ParentClassPath == TEXT("/Script/UMG.UserWidget"))) return Reject(TEXT("invalid_blueprint_create"));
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
    if (Request.Operation == TEXT("edit_data_table")) return Reject(TEXT("legacy_edit_operation_disabled"));
    const bool bEdit = Request.Operation == TEXT("edit_blueprint");
    if (!bEdit) return Reject(TEXT("legacy_read_operation_disabled"));
    if (Request.Session.IsEmpty() || Request.Session != Context.Session) return Reject(TEXT("edit_requires_session"));
    if (!FPackageName::IsValidLongPackageName(Request.Asset)) return Reject(TEXT("unsupported_operation_or_request"));
    for (const auto& Field : Body->Values)
        if (Field.Key != TEXT("schema") && Field.Key != TEXT("request_id") && Field.Key != TEXT("operation") && Field.Key != TEXT("project") &&
            Field.Key != TEXT("session") && Field.Key != TEXT("asset") && Field.Key != TEXT("operations")) return Reject(TEXT("invalid_edit_fields"));
    const TArray<TSharedPtr<FJsonValue>>* Operations = nullptr;
    const TSharedPtr<FJsonObject>* Operation = nullptr;
    if (!Body->TryGetArrayField(TEXT("operations"), Operations) || !Operations || Operations->Num() != 1 ||
        !(*Operations)[0].IsValid() || !(*Operations)[0]->TryGetObject(Operation) || !Operation || !Operation->IsValid()) return Reject(TEXT("invalid_edit_operations"));
    Request.EditOperation = *Operation;
    Result.bAccepted = true;
    return Result;
}
