#include "BlueprintOpsEntry.h"
#include "BlueprintBatch.h"
#include "BlueprintCreate.h"
#include "BlueprintDiscovery.h"
#include "BlueprintStructure.h"
#include "Containers/StringConv.h"
#include "Misc/PackageName.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include <initializer_list>
#include <type_traits>

IMPLEMENT_MODULE(FDefaultModuleImpl, BlueprintOps)

static_assert(std::is_same<decltype(&UE427OpsDescribe), UE427OpsAbi::FDescribe>::value, "Describe ABI");
static_assert(std::is_same<decltype(&UE427OpsValidate), UE427OpsAbi::FValidate>::value, "Validate ABI");
static_assert(std::is_same<decltype(&UE427OpsRun), UE427OpsAbi::FRun>::value, "Run ABI");

namespace
{
using ECode = UE427OpsAbi::EReturnCode;
constexpr char Description[] = R"({"abiVersion":"ue427-ops-abi-v1","domain":"BlueprintOps","operations":["create_blueprint","blueprint_batch","read_blueprint_structure","discover_blueprint_graph"],"capabilities":["blueprint_create_v3","blueprint_batch_v4","blueprint_unlua_bind_v1","blueprint_delete_nodes_v1","widget_set_variable_v1","widget_animation_playback_range_v1","blueprint_structure_v3","blueprint_graph_discovery_v2"]})";
static_assert(sizeof(Description) - 1 <= UE427OpsAbi::DescribeMaxBytes, "BlueprintOps description budget");

struct FBlueprintOpsRequest
{
    FString Operation, Asset;
    FEditBatch EditBatch;
    FString ParentClassPath, BlueprintKind = TEXT("blueprint"), SearchOwner, SearchQuery;
    FBatchSelector SearchGraph;
    int32 SearchLimit = 0;
};

// Validate and Run parse the same frozen span. Validation never touches editor state.
bool ParseRequest(const char* InputUtf8, unsigned InputBytes, FBlueprintOpsRequest& Request, FString& Error)
{
    Error = TEXT("invalid_request_json");
    if (!InputUtf8 || !InputBytes || InputBytes >= MAX_int32) return false;
    FUTF8ToTCHAR Decoded(InputUtf8, static_cast<int32>(InputBytes));
    const FString Text(Decoded.Length(), Decoded.Get());
    FTCHARToUTF8 Encoded(*Text);
    TSharedPtr<FJsonObject> Body;
    if (static_cast<unsigned>(Encoded.Length()) != InputBytes || FMemory::Memcmp(Encoded.Get(), InputUtf8, InputBytes) ||
        !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Body) || !Body.IsValid()) return false;

    FString Schema, Id, Project, Session;
    Error = TEXT("schema_or_project_mismatch");
    if (!Body->TryGetStringField(TEXT("schema"), Schema) || !Schema.Equals(TEXT("ue427-editor-request-v1")) ||
        !Body->TryGetStringField(TEXT("request_id"), Id) || Id.IsEmpty() ||
        !Body->TryGetStringField(TEXT("project"), Project) || Project.IsEmpty() ||
        !Body->TryGetStringField(TEXT("operation"), Request.Operation)) return false;
    if (Body->HasTypedField<EJson::String>(TEXT("session"))) Body->TryGetStringField(TEXT("session"), Session);
    Body->TryGetStringField(TEXT("asset"), Request.Asset);
    Error.Reset();
    auto Reject = [&](const TCHAR* Code) { Error = Code; return false; };
    auto OnlyFields = [&Body](std::initializer_list<const TCHAR*> Extra)
    {
        TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset") };
        for (const TCHAR* Key : Extra) Allowed.Add(Key);
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return false;
        return true;
    };
    auto ValidTarget = [&Request]()
    {
        return Request.Asset.Len() <= 512 && Request.Asset.StartsWith(TEXT("/Game/")) &&
            FPackageName::IsValidLongPackageName(Request.Asset, false);
    };
    if (Request.Operation.Equals(TEXT("discover_blueprint_graph")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("graph_discovery_requires_session"));
        if (!OnlyFields({ TEXT("graph"), TEXT("owner"), TEXT("query"), TEXT("limit") })) return Reject(TEXT("invalid_graph_discovery_fields"));
        const TSharedPtr<FJsonObject>* Graph = nullptr;
        double Limit = 0;
        if (!ValidTarget() || !Body->TryGetObjectField(TEXT("graph"), Graph) || !Graph || !Graph->IsValid() ||
            !ParseBlueprintGraphSelector(Graph->ToSharedRef(), Request.SearchGraph) ||
            !Body->HasTypedField<EJson::String>(TEXT("query")) || !Body->TryGetStringField(TEXT("query"), Request.SearchQuery) || Request.SearchQuery.Len() > 100 ||
            !Body->HasTypedField<EJson::Number>(TEXT("limit")) || !Body->TryGetNumberField(TEXT("limit"), Limit) || Limit < 1 || Limit > 100 || FMath::FloorToDouble(Limit) != Limit)
            return Reject(TEXT("invalid_graph_discovery"));
        if (Body->HasField(TEXT("owner")) && (!Body->TryGetStringField(TEXT("owner"), Request.SearchOwner) ||
            Request.SearchOwner.Len() > 1024 || !Request.SearchOwner.StartsWith(TEXT("/")))) return Reject(TEXT("invalid_graph_discovery_owner"));
        for (TCHAR C : Request.SearchQuery) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return Reject(TEXT("invalid_graph_discovery"));
        Request.SearchLimit = static_cast<int32>(Limit);
        return true;
    }
    if (Request.Operation.Equals(TEXT("read_blueprint_structure")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("structure_read_requires_session"));
        if (!OnlyFields({})) return Reject(TEXT("invalid_structure_read_fields"));
        if (!ValidTarget()) return Reject(TEXT("invalid_structure_read_target"));
        return true;
    }
    if (Request.Operation.Equals(TEXT("blueprint_batch")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("batch_requires_session"));
        if (!OnlyFields({ TEXT("batch") })) return Reject(TEXT("invalid_batch_fields"));
        const TSharedPtr<FJsonObject>* Batch = nullptr;
        FString ParseError;
        if (!ValidTarget() || !Body->TryGetObjectField(TEXT("batch"), Batch) || !Batch || !Batch->IsValid() ||
            !ParseBlueprintBatch(Batch->ToSharedRef(), Request.EditBatch, ParseError)) return Reject(TEXT("invalid_edit_batch"));
        return true;
    }
    if (Request.Operation.Equals(TEXT("create_blueprint")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("create_requires_session"));
        if (!OnlyFields({ TEXT("parent_class"), TEXT("blueprint_kind") })) return Reject(TEXT("invalid_create_fields"));
        if (!ValidTarget() || !Body->TryGetStringField(TEXT("parent_class"), Request.ParentClassPath) ||
            Request.ParentClassPath.Len() > 1024 || !Request.ParentClassPath.StartsWith(TEXT("/"))) return Reject(TEXT("invalid_blueprint_create"));
        if (Body->HasField(TEXT("blueprint_kind")) && !Body->TryGetStringField(TEXT("blueprint_kind"), Request.BlueprintKind))
            return Reject(TEXT("invalid_blueprint_create"));
        if ((Request.BlueprintKind != TEXT("blueprint") && Request.BlueprintKind != TEXT("widget_blueprint")) ||
            (Request.BlueprintKind == TEXT("widget_blueprint")) != (Request.ParentClassPath == TEXT("/Script/UMG.UserWidget")))
            return Reject(TEXT("invalid_blueprint_create"));
        return true;
    }
    return Reject(TEXT("legacy_read_operation_disabled"));
}

bool RunRequest(const FBlueprintOpsRequest& Request, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    bool bOk = false;
    if (Request.Operation.Equals(TEXT("discover_blueprint_graph")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("blueprint_graph_discovery_v2")) });
        bOk = DiscoverBlueprintGraph(Request.Asset, Request.SearchGraph, Request.SearchOwner, Request.SearchQuery, Request.SearchLimit, Out, Error);
    }
    else if (Request.Operation.Equals(TEXT("read_blueprint_structure")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("blueprint_structure_v3")) });
        bOk = ReadBlueprintStructure(Request.Asset, Out, Error);
    }
    else if (Request.Operation.Equals(TEXT("blueprint_batch")))
    {
        TArray<TSharedPtr<FJsonValue>> Capabilities = { MakeShared<FJsonValueString>(TEXT("blueprint_batch_v4")) };
        if (Request.EditBatch.Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchUnLuaBind>(); }))
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("blueprint_unlua_bind_v1")));
        if (Request.EditBatch.Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchDeleteNodes>(); }))
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("blueprint_delete_nodes_v1")));
        if (Request.EditBatch.Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchWidgetSetVariable>(); }))
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("widget_set_variable_v1")));
        if (Request.EditBatch.Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchWidgetAnimationPlaybackRange>(); }))
            Capabilities.Add(MakeShared<FJsonValueString>(TEXT("widget_animation_playback_range_v1")));
        Out->SetArrayField(TEXT("capabilities"), Capabilities);
        bOk = ExecuteBlueprintBatch(Request.Asset, Request.EditBatch, Out, Error);
        if (!bOk && Error.IsEmpty()) Error = TEXT("invalid_edit_batch");
    }
    else if (Request.Operation.Equals(TEXT("create_blueprint")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("blueprint_create_v3")) });
        bOk = CreateBlueprintAsset(Request.Asset, Request.ParentClassPath, Request.BlueprintKind, Out, Error);
    }
    return bOk;
}

int EmitText(const FString& Text, unsigned Limit, void* Ctx, UE427OpsAbi::FEmit Emit, ECode Code)
{
    FTCHARToUTF8 Utf8(*Text);
    const unsigned Length = static_cast<unsigned>(Utf8.Length());
    if (Length > Limit) return static_cast<int>(ECode::BudgetExceeded);
    Emit(Ctx, Utf8.Get(), Length);
    return static_cast<int>(Code);
}
}

extern "C" __declspec(dllexport) int UE427OpsDescribe(const char*, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit || InputBytes) return static_cast<int>(ECode::Error);
    try
    {
        Emit(Ctx, Description, sizeof(Description) - 1);
        return static_cast<int>(ECode::Ok);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsValidate(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Error;
        FBlueprintOpsRequest Request;
        if (ParseRequest(InputUtf8, InputBytes, Request, Error)) return static_cast<int>(ECode::Ok);
        return EmitText(Error, UE427OpsAbi::ValidateMaxBytes, Ctx, Emit, ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsRun(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Error, Text;
        FBlueprintOpsRequest Request;
        const auto Out = MakeShared<FJsonObject>();
        const bool bParsed = ParseRequest(InputUtf8, InputBytes, Request, Error);
        const bool bOk = bParsed && RunRequest(Request, Out, Error);
        if (!bParsed)
        {
            Out->SetBoolField(TEXT("possibly_modified"), false);
            Out->SetBoolField(TEXT("saved"), false);
        }
        Out->SetStringField(TEXT("operation"), Request.Operation);
        Out->SetStringField(TEXT("status"), bOk ? TEXT("ok") : TEXT("error"));
        if (!bOk && !Error.IsEmpty()) Out->SetStringField(TEXT("error"), Error);
        if (!FJsonSerializer::Serialize(Out, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text)))
            return static_cast<int>(ECode::Error);
        return EmitText(Text, UE427OpsAbi::RunMaxBytes, Ctx, Emit, bOk ? ECode::Ok : ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}
