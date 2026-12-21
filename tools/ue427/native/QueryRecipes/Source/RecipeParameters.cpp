#include "RequestGate.h"
#include "BridgeUtils.h"
#include "RecipeSelectors.h"

#include "Misc/PackageName.h"

namespace
{
// One ordered parser for all three name filters. Member names now reject C0 controls and
// DEL/C1 exactly like property_names/row_names, and nothing is appended once a name was
// found invalid (the legacy loops appended after setting the invalid flag).
bool ParseNameFilter(const TSharedPtr<FJsonValue>& Value, TArray<FString>& Out)
{
    Out.Reset();
    if (!Value.IsValid()) return true;
    const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
    if (Value->Type != EJson::Array || !Value->TryGetArray(Items) || !Items ||
        Items->Num() == 0 || Items->Num() > BridgeLimits::MaxNames)
    {
        return false;
    }
    for (const TSharedPtr<FJsonValue>& Item : *Items)
    {
        FString Name;
        bool bValid = Item.IsValid() && Item->TryGetString(Name) && !Name.IsEmpty() &&
            Name.Len() <= BridgeLimits::MaxNameLength && Name.TrimStartAndEnd() == Name;
        for (TCHAR Character : Name)
        {
            if (Character < 32 || (Character >= 127 && Character <= 159)) bValid = false;
        }
        for (const FString& Existing : Out)
        {
            if (Existing.Equals(Name, ESearchCase::IgnoreCase)) bValid = false;
        }
        if (!bValid) return false;
        Out.Add(Name);
    }
    return true;
}
bool ParsePropertyRead(const TSharedRef<FJsonObject>& Body, FValidatedRequest& Request)
{
    const bool bRead = Request.Operation == TEXT("read");
    if (!bRead) return !Body->HasField(TEXT("target")) && !Body->HasField(TEXT("discover")) && !Body->HasField(TEXT("read_budget"));
    if (Request.View != TEXT("properties") || !Body->HasTypedField<EJson::Boolean>(TEXT("load_if_needed")) || Request.bLoadIfNeeded ||
        !Body->HasTypedField<EJson::String>(TEXT("session")) || Request.Session.IsEmpty()) return false;
    for (const auto& Field : Body->Values)
        if (Field.Key != TEXT("schema") && Field.Key != TEXT("request_id") && Field.Key != TEXT("operation") &&
            Field.Key != TEXT("view") && Field.Key != TEXT("project") && Field.Key != TEXT("session") &&
            Field.Key != TEXT("asset") && Field.Key != TEXT("load_if_needed") && Field.Key != TEXT("target") &&
            Field.Key != TEXT("property_names") && Field.Key != TEXT("discover") && Field.Key != TEXT("read_budget")) return false;
    const TSharedPtr<FJsonObject>* Target = nullptr;
    if (!Body->TryGetObjectField(TEXT("target"), Target) || !Target || !Target->IsValid()) return false;
    FString Kind;
    if (!(*Target)->TryGetStringField(TEXT("kind"), Kind)) return false;
    if (Kind == TEXT("object")) Request.Target.Kind = EPropertyTargetKind::Object;
    else if (Kind == TEXT("cdo")) Request.Target.Kind = EPropertyTargetKind::CDO;
    else if (Kind == TEXT("row")) Request.Target.Kind = EPropertyTargetKind::Row;
    else return false;
    for (const auto& Field : (*Target)->Values)
    {
        if (Field.Key != TEXT("kind") && Field.Key != TEXT("object_path") && Field.Key != TEXT("expected_class") && Field.Key != TEXT("row_name")) return false;
        if (!Field.Value.IsValid() || Field.Value->Type != EJson::String) return false;
    }
    if ((*Target)->HasField(TEXT("object_path")))
    {
        if (Kind != TEXT("object") || !(*Target)->TryGetStringField(TEXT("object_path"), Request.Target.ObjectPath) ||
            Request.Target.ObjectPath.IsEmpty() || FPackageName::ObjectPathToPackageName(Request.Target.ObjectPath) != Request.Asset) return false;
    }
    if ((*Target)->HasField(TEXT("expected_class")) &&
        (!(*Target)->TryGetStringField(TEXT("expected_class"), Request.Target.ExpectedClass) || Request.Target.ExpectedClass.IsEmpty())) return false;
    if (Kind == TEXT("row"))
    {
        TArray<FString> Row;
        const TSharedPtr<FJsonValue>* RowValue = (*Target)->Values.Find(TEXT("row_name"));
        if (!RowValue) return false;
        TArray<TSharedPtr<FJsonValue>> RowValues; RowValues.Add(*RowValue);
        if (!ParseNameFilter(MakeShared<FJsonValueArray>(RowValues), Row)) return false;
        Request.Target.RowName = Row[0];
    }
    else if ((*Target)->HasField(TEXT("row_name"))) return false;
    Request.Target.Requested = *Target;
    if (Body->HasField(TEXT("discover")) &&
        (!Body->HasTypedField<EJson::Boolean>(TEXT("discover")) || !Body->TryGetBoolField(TEXT("discover"), Request.bDiscover))) return false;
    if (!Request.bDiscover && Request.PropertyNames.Num() == 0) return false;
    if (Body->HasField(TEXT("read_budget")))
    {
        const TSharedPtr<FJsonObject>* Budget = nullptr;
        if (!Body->TryGetObjectField(TEXT("read_budget"), Budget) || !Budget || !Budget->IsValid()) return false;
        for (const auto& Field : (*Budget)->Values)
        {
            int32* Out = nullptr; int32 Min = 1, Max = 32;
            if (Field.Key == TEXT("max_depth")) Out = &Request.ReadBudget.MaxDepth;
            else if (Field.Key == TEXT("max_elements")) { Out = &Request.ReadBudget.MaxElements; Max = 65536; }
            else if (Field.Key == TEXT("max_bytes")) { Out = &Request.ReadBudget.MaxBytes; Min = 1024; Max = 1048576; }
            else return false;
            double Value = 0;
            if (!Field.Value.IsValid() || Field.Value->Type != EJson::Number || !Field.Value->TryGetNumber(Value) ||
                !FMath::IsFinite(Value) || Value < Min || Value > Max || Value != static_cast<int32>(Value)) return false;
            *Out = static_cast<int32>(Value);
        }
    }
    return true;
}
bool ParseFieldSets(const TSharedRef<FJsonObject>& Body, FValidatedRequest& Request)
{
    if (!Body->HasField(TEXT("field_sets"))) return true;
    const bool bMaterial = Request.Operation == TEXT("inspect") && Request.View == TEXT("material");
    const bool bNiagara = Request.Operation == TEXT("inspect_niagara");
    if (!bMaterial && !bNiagara) return false;
    const TSharedPtr<FJsonObject>* Sets = nullptr;
    if (!Body->TryGetObjectField(TEXT("field_sets"), Sets) || !Sets || !Sets->IsValid() || (*Sets)->Values.Num() == 0 || (*Sets)->Values.Num() > 7) return false;
    for (const auto& Set : (*Sets)->Values)
    {
        const bool bKey = bMaterial
            ? (Set.Key == TEXT("material") || Set.Key == TEXT("expression") || Set.Key == TEXT("instance") || Set.Key == TEXT("static_parameters"))
            : (Set.Key == TEXT("system") || Set.Key == TEXT("emitter") || Set.Key == TEXT("script") || Set.Key == TEXT("script_version") || Set.Key == TEXT("renderer") || Set.Key == TEXT("node") || Set.Key == TEXT("emitter_handle"));
        TArray<FString> Names;
        if (!bKey || !Set.Value.IsValid() || Set.Value->Type != EJson::Array) return false;
        if (!ParseNameFilter(Set.Value, Names)) return false;
        Request.FieldSets.Add(Set.Key, Names);
    }
    return true;
}

}

FGateResult GateRecipeParameters(const TSharedRef<FJsonObject>& Body, const FString& ExpectedId, const FGateContext& Context)
{
    FGateResult Result;
    FValidatedRequest& Request = Result.Request;

    FString Schema, BodyId;
    const bool bFields = Body->TryGetStringField(TEXT("schema"), Schema) &&
        Body->TryGetStringField(TEXT("operation"), Request.Operation) &&
        Body->TryGetStringField(TEXT("project"), Request.Project) &&
        Body->TryGetStringField(TEXT("request_id"), BodyId) && BodyId == ExpectedId;
    Request.RequestId = BodyId;
    const bool bProjectOk = bFields && Schema == TEXT("ue427-editor-request-v1") &&
        NormalizePath(Request.Project).Equals(NormalizePath(Context.ProjectFile), ESearchCase::IgnoreCase);

    // Omitted policy stays memory-only for legacy Pi clients. Never coerce JSON values.
    bool bLoadIfNeeded = false;
    const TSharedPtr<FJsonValue>* LoadIfNeededValue = Body->Values.Find(TEXT("load_if_needed"));
    const bool bLoadIfNeededValid = !LoadIfNeededValue ||
        ((*LoadIfNeededValue).IsValid() && (*LoadIfNeededValue)->Type == EJson::Boolean && (*LoadIfNeededValue)->TryGetBool(bLoadIfNeeded));
    Request.bLoadIfNeeded = bLoadIfNeeded;

    const TSharedPtr<FJsonValue>* ViewValue = Body->Values.Find(TEXT("view"));
    const bool bViewValid = !ViewValue || ((*ViewValue).IsValid() && (*ViewValue)->TryGetString(Request.View) &&
        (Request.View == TEXT("full") || Request.View == TEXT("functions") ||
            Request.View == TEXT("defaults") || Request.View == TEXT("data") || Request.View == TEXT("material") || Request.View == TEXT("static_mesh") || Request.View == TEXT("registry") || Request.View == TEXT("world") || Request.View == TEXT("properties")));

    const TSharedPtr<FJsonValue>* SessionValue = Body->Values.Find(TEXT("session"));
    FString RequestSession;
    if (SessionValue && (*SessionValue).IsValid() && !(*SessionValue)->IsNull())
    {
        (*SessionValue)->TryGetString(RequestSession);
    }
    Request.Session = RequestSession;

    const TSharedPtr<FJsonValue>* MemberNamesValue = Body->Values.Find(TEXT("member_names"));
    const TSharedPtr<FJsonValue>* PropertyNamesValue = Body->Values.Find(TEXT("property_names"));
    const TSharedPtr<FJsonValue>* RowNamesValue = Body->Values.Find(TEXT("row_names"));

    const bool bMemberNamesValid = ParseNameFilter(MemberNamesValue ? *MemberNamesValue : TSharedPtr<FJsonValue>(), Request.MemberNames);
    const bool bPropertyNamesValid = ParseNameFilter(PropertyNamesValue ? *PropertyNamesValue : TSharedPtr<FJsonValue>(), Request.PropertyNames);
    const bool bRowNamesValid = ParseNameFilter(RowNamesValue ? *RowNamesValue : TSharedPtr<FJsonValue>(), Request.RowNames);

    FString NiagaraSelectorError;
    const bool bNiagaraSelectorsValid = ParseNiagaraSelectors(Body, Request.NiagaraSections, Request.NiagaraObjectPaths, NiagaraSelectorError);
    const bool bHasNiagaraSelectors = Body->HasField(TEXT("sections")) || Body->HasField(TEXT("object_paths"));

    Body->TryGetStringField(TEXT("asset"), Request.Asset);

    const bool bEdit = Request.Operation == TEXT("edit_blueprint") || Request.Operation == TEXT("edit_data_table");
    const TSharedPtr<FJsonValue>* OperationsValue = Body->Values.Find(TEXT("operations"));
    const TArray<TSharedPtr<FJsonValue>>* Operations = nullptr;
    const TSharedPtr<FJsonObject>* OperationObject = nullptr;
    const bool bEditOperationsValid = OperationsValue && (*OperationsValue).IsValid() &&
        (*OperationsValue)->Type == EJson::Array && (*OperationsValue)->TryGetArray(Operations) &&
        Operations && Operations->Num() == 1 && (*Operations)[0].IsValid() &&
        (*Operations)[0]->Type == EJson::Object && (*Operations)[0]->TryGetObject(OperationObject) &&
        OperationObject && OperationObject->IsValid();
    if (bEditOperationsValid) Request.EditOperation = *OperationObject;
    bool bEditFieldsValid = true;
    if (bEdit)
    {
        for (const auto& Field : Body->Values)
        {
            if (Field.Key != TEXT("schema") && Field.Key != TEXT("request_id") &&
                Field.Key != TEXT("operation") && Field.Key != TEXT("project") &&
                Field.Key != TEXT("session") && Field.Key != TEXT("asset") &&
                Field.Key != TEXT("operations")) bEditFieldsValid = false;
        }
    }

    const bool bCachedPaths = Request.Operation == TEXT("cached_registry_subpaths");
    const bool bDiscovery = Request.Operation == TEXT("discover_registry") || bCachedPaths;
    bool bDiscoveryFieldsValid = true;
    if (bDiscovery)
    {
        for (const auto& Field : Body->Values)
            if (Field.Key != TEXT("schema") && Field.Key != TEXT("request_id") && Field.Key != TEXT("operation")
                && Field.Key != TEXT("project") && Field.Key != TEXT("session") && Field.Key != TEXT("package_path")
                && Field.Key != TEXT("recursive") && Field.Key != TEXT("tag_names") && Field.Key != TEXT("asset_class") && Field.Key != TEXT("load_if_needed")) bDiscoveryFieldsValid = false;
        bDiscoveryFieldsValid &= Body->TryGetStringField(TEXT("package_path"), Request.PackagePath)
            && IsRegistryDiscoveryPath(Request.PackagePath)
            && Body->HasTypedField<EJson::Boolean>(TEXT("recursive")) && Body->TryGetBoolField(TEXT("recursive"), Request.bRecursive)
            && LoadIfNeededValue && bLoadIfNeededValid && !bLoadIfNeeded;
        if (bCachedPaths && (Body->HasField(TEXT("asset_class")) || Body->HasField(TEXT("tag_names")))) bDiscoveryFieldsValid = false;
        if (Body->HasField(TEXT("asset_class")))
            bDiscoveryFieldsValid &= Body->HasTypedField<EJson::String>(TEXT("asset_class")) && Body->TryGetStringField(TEXT("asset_class"), Request.AssetClass) && IsRegistryDiscoveryClass(Request.AssetClass);
        Request.bHasTagNames = Body->HasField(TEXT("tag_names"));
        if (Request.bHasTagNames)
        {
            const TSharedPtr<FJsonValue>* Tags = Body->Values.Find(TEXT("tag_names"));
            bDiscoveryFieldsValid &= ParseNameFilter(*Tags, Request.TagNames);
            for (const FString& Name : Request.TagNames)
                if (!IsRegistryDiscoveryClass(Name) || Name.Equals(TEXT("None"), ESearchCase::IgnoreCase)) bDiscoveryFieldsValid = false;
        }
    }

    const bool bPropertyReadValid = ParsePropertyRead(Body, Request);
    const bool bFieldSetsValid = ParseFieldSets(Body, Request);

    // The ordered rule table is the validation contract. Order is data; do not reorder.
    struct FGateRule
    {
        bool bApplies;
        FString Error;
    };
    const FGateRule Rules[] =
    {
        { !bProjectOk, TEXT("schema_or_project_mismatch") },
        { !bLoadIfNeededValid, TEXT("invalid_load_if_needed") },
        { bDiscovery && !bDiscoveryFieldsValid, TEXT("invalid_discovery_fields") },
        { !bDiscovery && (Body->HasField(TEXT("package_path")) || Body->HasField(TEXT("recursive")) || Body->HasField(TEXT("asset_class")) || Body->HasField(TEXT("tag_names"))), TEXT("discovery_fields_require_discover_registry") },
        { Request.Operation != TEXT("inspect") && Request.Operation != TEXT("inspect_niagara") && Request.Operation != TEXT("read") && !bDiscovery && LoadIfNeededValue != nullptr, TEXT("load_if_needed_requires_inspect") },
        { !bViewValid || (Request.Operation == TEXT("inspect_niagara") && Request.View != TEXT("full")), TEXT("unsupported_view") },
        { SessionValue != nullptr && (*SessionValue).IsValid() && !(*SessionValue)->IsNull() &&
            (RequestSession.IsEmpty() || RequestSession != Context.Session), TEXT("wrong_editor_session") },
        { !bPropertyReadValid, TEXT("invalid_property_read") },
        { !bFieldSetsValid, TEXT("invalid_field_sets") },
        { !bPropertyNamesValid, TEXT("invalid_property_names") },
        { PropertyNamesValue != nullptr && Request.Operation != TEXT("read") && (Request.Operation != TEXT("inspect") ||
            (Request.View != TEXT("defaults") && Request.View != TEXT("data"))), TEXT("property_names_require_defaults_or_data") },
        { !bRowNamesValid, TEXT("invalid_row_names") },
        { RowNamesValue != nullptr && (Request.Operation != TEXT("inspect") || Request.View != TEXT("data")), TEXT("row_names_require_data") },
        { Request.View == TEXT("defaults") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_defaults") },
        { Request.View == TEXT("data") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_data") },
        { Request.View == TEXT("material") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_material") },
        { Request.View == TEXT("static_mesh") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_static_mesh") },
        { Request.View == TEXT("registry") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_registry") },
        { Request.View == TEXT("registry") && bLoadIfNeeded, TEXT("registry_never_loads_assets") },
        { Request.View == TEXT("world") && MemberNamesValue != nullptr, TEXT("member_names_not_valid_for_world") },
        { Request.View == TEXT("world") && bLoadIfNeeded, TEXT("world_never_loads_assets") },
        { !bMemberNamesValid, TEXT("invalid_member_names") },
        { Request.Operation != TEXT("inspect") && MemberNamesValue != nullptr, TEXT("member_names_require_inspect") },
        { !bNiagaraSelectorsValid, NiagaraSelectorError },
        { bHasNiagaraSelectors && Request.Operation != TEXT("inspect_niagara"), TEXT("niagara_selectors_require_inspect_niagara") },
        { bEdit && (!SessionValue || !(*SessionValue).IsValid() || (*SessionValue)->Type != EJson::String || RequestSession.IsEmpty() || RequestSession != Context.Session), TEXT("edit_requires_session") },
        { bEdit && !bEditFieldsValid, TEXT("invalid_edit_fields") },
        { bEdit && !bEditOperationsValid, TEXT("invalid_edit_operations") },
        { !bEdit && OperationsValue != nullptr, TEXT("operations_require_edit") },
    };
    for (const FGateRule& Rule : Rules)
    {
        if (!Rule.bApplies) continue;
        Result.ErrorCode = Rule.Error;
        return Result;
    }
    Result.bAccepted = true;
    return Result;
}
