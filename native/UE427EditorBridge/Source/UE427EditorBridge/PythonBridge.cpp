#include "PythonBridge.h"
#include "BridgeUtils.h"
#include "Editor.h"
#include "ScopedTransaction.h"

#if UE427_BRIDGE_HAS_PYTHON_HEADERS
#include "UObject/ObjectMacros.h"
#include "UObject/Class.h"
#ifndef PYTHONSCRIPTPLUGIN_API
#define PYTHONSCRIPTPLUGIN_API
#endif
#include "IPythonScriptPlugin.h"
#endif

namespace
{
FString TruncateString(const FString& In, int32 MaxLen)
{
    if (In.Len() <= MaxLen) return In;
    return In.Left(MaxLen - 3) + TEXT("...");
}
}

bool ExecutePythonBridgeCommand(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    Out->SetBoolField(TEXT("sandboxed"), false);
    Out->SetBoolField(TEXT("undo_guarantees_full_rollback"), false);
    Out->SetBoolField(TEXT("may_have_external_or_disk_side_effects"), true);
    Out->SetBoolField(TEXT("timeout_does_not_prove_stopped"), true);

    if (!Params.IsValid())
    {
        Error = TEXT("invalid_python_request");
        return false;
    }

    if (GEditor && (GEditor->PlayWorld != nullptr || GEditor->IsPlaySessionInProgress() || GEditor->IsPlaySessionRequestQueued()))
    {
        Error = TEXT("pie_active");
        return false;
    }

    const TSet<FString> Allowed = {
        TEXT("code"), TEXT("execution_mode"), TEXT("file_execution_scope"),
        TEXT("unattended"), TEXT("undo_group"), TEXT("undo_description"),
    };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_python_fields"); return false; }
    }

    FString Code;
    if (!Params->TryGetStringField(TEXT("code"), Code) || Code.IsEmpty() || Code.Len() > 32768)
    {
        Error = TEXT("invalid_python_code");
        return false;
    }

    FString ModeStr = TEXT("execute_file");
    if (Params->HasField(TEXT("execution_mode")))
    {
        if (!Params->TryGetStringField(TEXT("execution_mode"), ModeStr) ||
            (ModeStr != TEXT("execute_statement") && ModeStr != TEXT("evaluate_statement") && ModeStr != TEXT("execute_file")))
        {
            Error = TEXT("invalid_python_execution_mode");
            return false;
        }
    }

    FString ScopeStr = TEXT("private");
    if (Params->HasField(TEXT("file_execution_scope")))
    {
        if (!Params->TryGetStringField(TEXT("file_execution_scope"), ScopeStr) ||
            (ScopeStr != TEXT("private") && ScopeStr != TEXT("public")))
        {
            Error = TEXT("invalid_python_file_scope");
            return false;
        }
    }

    bool bUnattended = true;
    if (Params->HasField(TEXT("unattended")) && !Params->TryGetBoolField(TEXT("unattended"), bUnattended))
    {
        Error = TEXT("invalid_python_unattended");
        return false;
    }

    bool bUndoGroup = true;
    if (Params->HasField(TEXT("undo_group")) && !Params->TryGetBoolField(TEXT("undo_group"), bUndoGroup))
    {
        Error = TEXT("invalid_python_undo_group");
        return false;
    }

    FString UndoDesc = TEXT("UE427 Bridge Python");
    if (Params->HasField(TEXT("undo_description")))
    {
        if (!Params->TryGetStringField(TEXT("undo_description"), UndoDesc) || UndoDesc.IsEmpty() || UndoDesc.Len() > 128)
        {
            Error = TEXT("invalid_python_undo_description");
            return false;
        }
    }

#if UE427_BRIDGE_HAS_PYTHON_HEADERS
    IPythonScriptPlugin* Python = IPythonScriptPlugin::Get();
    if (!Python || !Python->IsPythonAvailable())
    {
        Error = TEXT("python_plugin_unavailable");
        return false;
    }

    FPythonCommandEx Cmd;
    Cmd.Command = Code;
    Cmd.Flags = bUnattended ? EPythonCommandFlags::Unattended : EPythonCommandFlags::None;
    if (ModeStr == TEXT("evaluate_statement"))
    {
        Cmd.ExecutionMode = EPythonCommandExecutionMode::EvaluateStatement;
    }
    else if (ModeStr == TEXT("execute_file"))
    {
        Cmd.ExecutionMode = EPythonCommandExecutionMode::ExecuteFile;
    }
    else
    {
        Cmd.ExecutionMode = EPythonCommandExecutionMode::ExecuteStatement;
    }
    Cmd.FileExecutionScope = (ScopeStr == TEXT("public"))
        ? EPythonFileExecutionScope::Public
        : EPythonFileExecutionScope::Private;

    bool bSucceeded = false;
    if (bUndoGroup)
    {
        const FScopedTransaction Transaction(FText::FromString(UndoDesc));
        bSucceeded = Python->ExecPythonCommandEx(Cmd);
    }
    else
    {
        bSucceeded = Python->ExecPythonCommandEx(Cmd);
    }

    Out->SetBoolField(TEXT("executed"), true);
    Out->SetBoolField(TEXT("succeeded"), bSucceeded);
    Out->SetStringField(TEXT("execution_mode"), ModeStr);
    Out->SetBoolField(TEXT("undo_group_used"), bUndoGroup);
    Out->SetStringField(TEXT("command_result"), TruncateString(Cmd.CommandResult, 16384));

    constexpr int32 MaxLogEntries = 256;
    FJsonValues Logs;
    for (int32 i = 0; i < Cmd.LogOutput.Num() && i < MaxLogEntries; ++i)
    {
        const FPythonLogOutputEntry& Entry = Cmd.LogOutput[i];
        auto Obj = MakeShared<FJsonObject>();
        FString TypeStr = TEXT("info");
        if (Entry.Type == EPythonLogOutputType::Warning) TypeStr = TEXT("warning");
        else if (Entry.Type == EPythonLogOutputType::Error) TypeStr = TEXT("error");
        Obj->SetStringField(TEXT("type"), TypeStr);
        Obj->SetStringField(TEXT("output"), TruncateString(Entry.Output, 2048));
        Logs.Add(MakeShared<FJsonValueObject>(Obj));
    }
    Out->SetArrayField(TEXT("log_output"), Logs);
    Out->SetBoolField(TEXT("log_output_truncated"), Cmd.LogOutput.Num() > MaxLogEntries);
    return true;
#else
    Error = TEXT("python_plugin_unavailable");
    return false;
#endif
}
