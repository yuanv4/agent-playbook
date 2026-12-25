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
#include "OpsHost.h"
#include "AssetIndexSearch.h"
#include "EditorBusy.h"

namespace
{
void DispatchStatus(const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetStatus(TEXT("ready"));
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    Out->SetStringField(TEXT("plugin_version"), BridgeIdentity::PluginVersion());
    Out->SetStringField(TEXT("module"), BridgeIdentity::ModuleName());
    Out->SetStringField(TEXT("report_version"), Contract.ReportVersion);
    Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    WriteOpsStatus(Out, Contract.Capabilities);
    WriteRuntimeIdentity(Out);
    WriteQueryTrustStatus(Out);
    WriteActionTrustStatus(Out);
}
}

void DispatchRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt)
{
    FViewContract Contract;
    if (Request.Operation == TEXT("status")) { FindViewContract(TEXT("status"), TEXT("full"), Contract); DispatchStatus(Contract, Receipt); return; }
    if (Request.Operation == TEXT("ops_reload")) { ReloadOpsPack(Request, Receipt); return; }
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
    if (!Request.OpsBound.Domain.IsEmpty() || Request.OpsBound.bBoundToOpsHost) { ExecuteOpsRequest(Request, Receipt); return; }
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
    if (Request.Operation == TEXT("search_assets"))
    {
        const TSharedRef<FJsonObject> Out = Receipt.Get();
        Out->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        WriteCapabilities(Out, { TEXT("asset_index_search_v1") });
        FString Error;
        if (!SearchAssetIndex(Request.PackagePath, Request.bRecursive, Request.SearchLimit, Out, Error)) { Receipt.Fail(Error); return; }
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    if (Request.Operation == TEXT("query")) { ExecuteQuery(Request, Receipt); return; }
    if (Request.Operation == TEXT("edit_blueprint") || Request.Operation == TEXT("edit_data_table"))
    {
        Receipt.Fail(TEXT("legacy_edit_operation_disabled"), TEXT("unsupported"));
        return;
    }
    Receipt.Fail(TEXT("legacy_read_operation_disabled"), TEXT("unsupported"));
}
