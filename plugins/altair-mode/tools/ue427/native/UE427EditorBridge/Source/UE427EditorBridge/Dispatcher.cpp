#include "Dispatcher.h"
#include "QueryHost.h"
#include "ActionHost.h"
#include "BridgeUtils.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "RuntimeIdentity.h"
#include "PlaySessionController.h"
#include "PythonBridge.h"
#include "LiveCodingBridge.h"
#include "AssetSave.h"
#include "RuntimeInspect.h"
#include "ViewContract.h"
#include "DataTableEditing.h"
#include "DataStructure.h"
#include "Engine/DataTable.h"
#include "BlueprintEditing.h"
#include "GraphEditing.h"
#include "BlueprintSearch.h"
#include "BlueprintCreate.h"
#include "BlueprintBatch.h"
#include "BlueprintStructure.h"
#include "BlueprintDiscovery.h"
#include "Engine/Blueprint.h"
#include "Editor.h"
#include "Misc/PackageName.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

// Editor-busy policy lives here, not in request validation: it is editor state, not a
// property of the request body. Kept as the last gate before any asset interaction.
bool IsEditorBusy(FString& Reason)
{
    if (!IsInGameThread()) { Reason = TEXT("not_game_thread"); return true; }
    if (IsGarbageCollecting()) { Reason = TEXT("garbage_collection"); return true; }
    if (GIsSavingPackage) { Reason = TEXT("package_save"); return true; }
    if (IsLoading()) { Reason = TEXT("object_loading"); return true; }
    // Preserve the more specific synchronous loading reason when both apply.
    if (IsAsyncLoading()) { Reason = TEXT("async_loading"); return true; }
    if (GEditor && GEditor->PlayWorld) { Reason = TEXT("pie_active"); return true; }
    return false;
}

namespace
{
FString ObjectPathForPackage(const FString& Asset)
{
    return Asset + TEXT(".") + FPackageName::GetShortName(Asset);
}

void WriteCapabilities(const TSharedRef<FJsonObject>& Out, const TArray<const TCHAR*>& Capabilities)
{
    FJsonValues Values;
    for (const TCHAR* Capability : Capabilities) AddString(Values, Capability);
    Out->SetArrayField(TEXT("capabilities"), Values);
}

void DispatchStatus(const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetStatus(TEXT("ready"));
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    Out->SetStringField(TEXT("plugin_version"), BridgeIdentity::PluginVersion());
    Out->SetStringField(TEXT("module"), BridgeIdentity::ModuleName());
    Out->SetStringField(TEXT("report_version"), Contract.ReportVersion);
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    WriteCapabilities(Out, Contract.Capabilities);
    WriteRuntimeIdentity(Out);
    WriteQueryTrustStatus(Out);
    WriteActionTrustStatus(Out);
}

void DispatchBlueprintEdit(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    WriteCapabilities(Out, Contract.Capabilities);
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    Out->SetBoolField(TEXT("saved"), false);
    Out->SetBoolField(TEXT("atomic"), false);
    Out->SetBoolField(TEXT("may_have_modified"), false);
    UBlueprint* BP = FindObject<UBlueprint>(nullptr, *ObjectPathForPackage(Request.Asset));
    if (!BP) { Receipt.Fail(TEXT("asset_not_loaded")); return; }
    Out->SetStringField(TEXT("asset"), ObjectPath(BP));
    if (BP->bBeingCompiled) { Receipt.Fail(TEXT("blueprint_compiling"), TEXT("busy")); return; }
    if (!Request.EditOperation.IsValid()) { Receipt.Fail(TEXT("invalid_edit_operations")); return; }
    FString Error, Op;
    Request.EditOperation->TryGetStringField(TEXT("op"), Op);
    if (Op == TEXT("graph_add_call_node") || Op == TEXT("graph_add_node") ||
        Op == TEXT("graph_add_widget_variable_node") || Op == TEXT("graph_add_library_call"))
    {
        Receipt.Fail(TEXT("graph_node_creation_disabled_pending_reentrancy_validation"), TEXT("unsupported"));
        return;
    }
    // The operation may have engine side effects even when it reports failure.
    Out->SetBoolField(TEXT("may_have_modified"), true);
    const bool bGraph = Op == TEXT("graph_add_node") || Op == TEXT("graph_add_variable_node") || Op == TEXT("graph_add_call_node") || Op == TEXT("graph_add_widget_click") || Op == TEXT("graph_move_node") ||
        Op == TEXT("graph_delete_node") || Op == TEXT("graph_connect") ||
        Op == TEXT("graph_disconnect") || Op == TEXT("graph_set_pin");
    const bool bApplied = bGraph
        ? ApplyGraphEdit(BP, Request.EditOperation.ToSharedRef(), Out, Error)
        : ApplyBlueprintEdit(BP, Request.EditOperation.ToSharedRef(), Out, Error);
    if (!bApplied)
    {
        Receipt.Fail(Error.IsEmpty() ? TEXT("edit_failed") : Error);
        return;
    }
    Receipt.SetStatus(TEXT("ok"));
}

void DispatchDataTableEdit(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    WriteCapabilities(Out, Contract.Capabilities);
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    UDataTable* Table = FindObject<UDataTable>(nullptr, *ObjectPathForPackage(Request.Asset));
    if (!Table) { Receipt.Fail(TEXT("asset_not_loaded")); return; }
    Out->SetStringField(TEXT("asset"), ObjectPath(Table));
    if (!Request.EditOperation.IsValid()) { Receipt.Fail(TEXT("invalid_edit_operations")); return; }
    FString Error;
    if (!ApplyDataTableEdit(Table, Request.EditOperation.ToSharedRef(), Out, Error))
    {
        Receipt.Fail(Error.IsEmpty() ? TEXT("edit_failed") : Error);
        return;
    }
    Receipt.SetStatus(TEXT("ok"));
}

}

void DispatchRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
    FViewContract Contract;
    if (Request.Operation == TEXT("status")) { FindViewContract(TEXT("status"), TEXT("full"), Contract); DispatchStatus(Contract, Receipt); return; }
    if (Request.Operation == TEXT("native_action"))
    {
        FString Busy;
        if (Request.ActionSlot.StartsWith(TEXT("control.")) ? IsPlayControlBusy(Busy) : IsEditorBusy(Busy))
        { Receipt.Fail(Busy, TEXT("busy")); return; }
        WriteCapabilities(Receipt.Get(), { TEXT("native_action_v1") });
        ExecuteNativeAction(Request, Receipt);
        return;
    }
    if (Request.Operation == TEXT("play_control"))
    {
        FString PlayBusyReason;
        if (IsPlayControlBusy(PlayBusyReason)) { Receipt.Fail(PlayBusyReason, TEXT("busy")); return; }
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("play_control_v1") });
        FString Error;
        if (!GetPlaySessionController().ExecutePlayControl(Request.PlayParams, Out, Error))
        {
            Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_play_request") : Error);
            return;
        }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("inspect_runtime"))
    {
        FString InspectBusyReason;
        if (IsRuntimeInspectBusy(InspectBusyReason)) { Receipt.Fail(InspectBusyReason, TEXT("busy")); return; }
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("runtime_inspect_v1") });
        FString Error;
        if (!ExecuteRuntimeInspect(Request.RuntimeParams, Out, Error))
        {
            Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_runtime_inspect_request") : Error);
            return;
        }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    FString Reason;
    if (IsEditorBusy(Reason)) { Receipt.Fail(Reason, TEXT("busy")); return; }
    if (Request.Operation == TEXT("save_packages"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("explicit_save_v1") });
        DispatchSavePackages(Request.SavePackages, Receipt);
        return;
    }
    if (Request.Operation == TEXT("live_coding"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("live_coding_v1") });
        if (!Request.LiveCodingParams.IsValid()) { Receipt.Fail(TEXT("invalid_live_coding_request")); return; }
        DispatchLiveCoding(Request.LiveCodingParams.ToSharedRef(), Receipt);
        return;
    }
    if (Request.Operation == TEXT("exec_python"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("python_exec_v1") });
        FString Error;
        if (!ExecutePythonBridgeCommand(Request.PythonParams, Out, Error))
        {
            Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_python_request") : Error);
            return;
        }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("discover_blueprint_graph"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId()); WriteCapabilities(Out, { TEXT("blueprint_graph_discovery_v2") });
        FString Error; if (!DiscoverBlueprintGraph(Request.Asset, Request.SearchGraph, Request.SearchOwner, Request.SearchQuery, Request.SearchLimit, Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("read_blueprint_structure"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId()); WriteCapabilities(Out, { TEXT("blueprint_structure_v3") });
        FString Error; if (!ReadBlueprintStructure(Request.Asset, Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("read_material_structure"))
    {
        const TSharedRef<FJsonObject> Out=Receipt.Get(); Out->SetStringField(TEXT("build_id"),BridgeIdentity::BuildId()); WriteCapabilities(Out,{TEXT("material_structure_v4")}); FString Error;
        if (Request.RowNames.Num()!=4 || !ReadMaterialStructure(Request.Asset,Request.RowNames[0],Request.RowNames[1],Request.RowNames[2],FCString::Atoi(*Request.RowNames[3]),Out,Error)) { Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_material_name") : Error); return; } Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("actor_batch"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("actor_batch_v1") });
        FString Error;
        if (!Request.ActorBatch.IsValid() || !ExecuteActorBatch(Request.Asset, *Request.ActorBatch, Out, Error))
        {
            Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_actor_batch") : Error);
            return;
        }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("material_batch"))
    {
        const TSharedRef<FJsonObject> Out=Receipt.Get(); Out->SetStringField(TEXT("build_id"),BridgeIdentity::BuildId()); WriteCapabilities(Out,{TEXT("material_batch_v5")}); FString Error;
        if (!Request.MaterialBatch.IsValid() || !ExecuteMaterialBatch(Request.Asset,*Request.MaterialBatch,Out,Error)) { Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_material_batch") : Error); return; } Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("read_data_structure"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get(); Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId()); WriteCapabilities(Out, { TEXT("data_structure_typed_containers_v8") });
        FString Error; if (!ReadDataStructure(Request.Asset, Request.RowNames.Num() ? Request.RowNames[0] : FString(), Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("data_batch"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId()); WriteCapabilities(Out, { TEXT("data_batch_typed_containers_v10") });
        FString Error; if (!Request.DataBatch.IsValid() || !ExecuteDataBatch(Request.Asset, *Request.DataBatch, Out, Error)) { Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_data_batch") : Error); return; }
        Receipt.SetStatus(TEXT("ok")); return;
    }
    if (Request.Operation == TEXT("blueprint_batch"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        TArray<const TCHAR*> Capabilities = { TEXT("blueprint_batch_v4") };
        const bool bIncludesUnLuaBind = Request.EditBatch.IsValid() && Request.EditBatch->Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchUnLuaBind>(); });
        if (bIncludesUnLuaBind) Capabilities.Add(TEXT("blueprint_unlua_bind_v1"));
        if (Request.EditBatch.IsValid() && Request.EditBatch->Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchDeleteNodes>(); })) Capabilities.Add(TEXT("blueprint_delete_nodes_v1"));
        if (Request.EditBatch.IsValid() && Request.EditBatch->Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchWidgetSetVariable>(); })) Capabilities.Add(TEXT("widget_set_variable_v1"));
        if (Request.EditBatch.IsValid() && Request.EditBatch->Operations.ContainsByPredicate(
            [](const FBatchOperation& Op) { return Op.Data.IsType<FBatchWidgetAnimationPlaybackRange>(); })) Capabilities.Add(TEXT("widget_animation_playback_range_v1"));
        WriteCapabilities(Out, Capabilities);
        FString Error;
        if (!Request.EditBatch.IsValid() || !ExecuteBlueprintBatch(Request.Asset, *Request.EditBatch, Out, Error)) { Receipt.Fail(Error.IsEmpty() ? TEXT("invalid_edit_batch") : Error); return; }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("create_blueprint"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("blueprint_create_v3") });
        FString Error;
        if (!CreateBlueprintAsset(Request.Asset, Request.ParentClassPath, Request.BlueprintKind, Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("search_assets"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("asset_index_search_v1") });
        FString Error;
        if (!SearchBlueprintAssetIndex(Request.PackagePath, Request.bRecursive, Request.SearchLimit, Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("query")) { ExecuteQuery(Request, Receipt); return; }
    if (Request.Operation == TEXT("edit_blueprint")) { FindViewContract(Request.Operation, Request.View, Contract); DispatchBlueprintEdit(Request, Contract, Receipt); return; }
    Receipt.Fail(TEXT("legacy_read_operation_disabled"), TEXT("unsupported"));
}
