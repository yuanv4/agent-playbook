#include "PlaySessionController.h"
#include "BridgeUtils.h"
#include "Editor.h"
#include "Engine/World.h"
#include "IAutomationControllerModule.h"
#include "IAutomationReport.h"
#include "Misc/App.h"
#include "Misc/AutomationEvent.h"
#include "Misc/AutomationTest.h"
#include "Modules/ModuleManager.h"
#include "PlayInEditorDataTypes.h"
#include "UObject/GarbageCollection.h"

namespace
{
bool IsPieActiveOrQueued()
{
    return GEditor && (GEditor->PlayWorld != nullptr || GEditor->IsPlaySessionInProgress() || GEditor->IsPlaySessionRequestQueued());
}

FString AutomationEventTypeToString(EAutomationEventType Type)
{
    switch (Type)
    {
    case EAutomationEventType::Error: return TEXT("error");
    case EAutomationEventType::Warning: return TEXT("warning");
    default: return TEXT("info");
    }
}

void GatherLeafReports(const TArray<TSharedPtr<IAutomationReport>>& Reports, TMap<FString, TSharedPtr<IAutomationReport>>& OutByPath)
{
    for (const TSharedPtr<IAutomationReport>& Report : Reports)
    {
        if (!Report.IsValid()) continue;
        TArray<TSharedPtr<IAutomationReport>>& Children = Report->GetChildReports();
        if (Children.Num() > 0)
        {
            GatherLeafReports(Children, OutByPath);
        }
        else
        {
            OutByPath.Add(Report->GetFullTestPath(), Report);
        }
    }
}
}

FPlaySessionController& GetPlaySessionController()
{
    static FPlaySessionController Instance;
    return Instance;
}

bool IsPlayControlBusy(FString& Reason)
{
    if (!IsInGameThread()) { Reason = TEXT("not_game_thread"); return true; }
    if (IsGarbageCollecting()) { Reason = TEXT("garbage_collection"); return true; }
    if (GIsSavingPackage) { Reason = TEXT("package_save"); return true; }
    return false;
}

void FPlaySessionController::Start()
{
    if (bStarted) return;
    bStarted = true;
    PostPieHandle = FEditorDelegates::PostPIEStarted.AddRaw(this, &FPlaySessionController::OnPostPieStarted);
    EndPieHandle = FEditorDelegates::EndPIE.AddRaw(this, &FPlaySessionController::OnEndPie);
}

void FPlaySessionController::Stop()
{
    if (!bStarted) return;
    bStarted = false;
    if (PostPieHandle.IsValid())
    {
        FEditorDelegates::PostPIEStarted.Remove(PostPieHandle);
        PostPieHandle.Reset();
    }
    if (EndPieHandle.IsValid())
    {
        FEditorDelegates::EndPIE.Remove(EndPieHandle);
        EndPieHandle.Reset();
    }
    if (AutoController.IsValid())
    {
        if (AutoRefreshedHandle.IsValid()) AutoController->OnTestsRefreshed().Remove(AutoRefreshedHandle);
        if (AutoCompleteHandle.IsValid()) AutoController->OnTestsComplete().Remove(AutoCompleteHandle);
        AutoRefreshedHandle.Reset();
        AutoCompleteHandle.Reset();
        AutoController.Reset();
    }
    bOwnsActivePie = false;
    bPieStartRequested = false;
    bPieStopRequested = false;
    OwnedPieRunId.Empty();
    AutoPhase = EAutoRunPhase::Idle;
    AutoState = TEXT("idle");
}

void FPlaySessionController::OnPostPieStarted(bool)
{
    if (bPieStartRequested)
    {
        bPieStartRequested = false;
        bOwnsActivePie = true;
    }
    else
    {
        bOwnsActivePie = false;
        bPieStopRequested = false;
        OwnedPieRunId.Empty();
    }
}

void FPlaySessionController::OnEndPie(bool)
{
    bOwnsActivePie = false;
    bPieStartRequested = false;
    bPieStopRequested = false;
    OwnedPieRunId.Empty();
}

FBridgePieOwnership FPlaySessionController::GetPieOwnership() const
{
    FBridgePieOwnership Info;
    const bool bPlaying = GEditor && GEditor->PlayWorld != nullptr;
    const bool bQueued = GEditor && GEditor->IsPlaySessionRequestQueued();

    if (!bPlaying && !bQueued)
    {
        Info.bOwnedByBridge = false;
        Info.RunId.Empty();
        Info.State = TEXT("idle");
        Info.bStopRequested = false;
        return Info;
    }

    Info.bOwnedByBridge = bOwnsActivePie;
    Info.RunId = bOwnsActivePie ? OwnedPieRunId : FString();
    Info.bStopRequested = bOwnsActivePie && (bPieStopRequested || (GEditor && GEditor->ShouldEndPlayMap()));

    if (Info.bStopRequested) Info.State = TEXT("stopping");
    else if (bPlaying) Info.State = TEXT("running");
    else Info.State = TEXT("starting");
    return Info;
}

void FPlaySessionController::OnAutomationTestsRefreshed()
{
    if (AutoState != TEXT("running") || AutoPhase != EAutoRunPhase::Discovering || !AutoController.IsValid()) return;
    if (AutoController->GetNumDeviceClusters() == 0) return;

    if (bAutoCancelRequested)
    {
        AutoPhase = EAutoRunPhase::Idle;
        AutoState = TEXT("cancelled");
        return;
    }

    AutoController->SetFilter(MakeShareable(new AutomationFilterCollection()));
    AutoController->SetVisibleTestsEnabled(false);

    TArray<FString> EnabledPaths;
    for (const FAutomationQueuedTest& Q : AutoQueue) EnabledPaths.Add(Q.FullPath);
    AutoController->SetEnabledTests(EnabledPaths);

    AutoPhase = EAutoRunPhase::RunningTests;
    AutoController->RunTests(true);
}

void FPlaySessionController::CollectAutomationReports()
{
    if (!AutoController.IsValid()) return;
    TMap<FString, TSharedPtr<IAutomationReport>> ByPath;
    GatherLeafReports(AutoController->GetReports(), ByPath);

    AutoResults.Reset();
    for (const FAutomationQueuedTest& Q : AutoQueue)
    {
        TSharedPtr<IAutomationReport>* Found = ByPath.Find(Q.FullPath);
        if (!Found || !Found->IsValid()) continue;
        const TSharedPtr<IAutomationReport>& Report = *Found;
        const EAutomationState TestState = Report->GetState(0, 0);
        if (TestState != EAutomationState::Success && TestState != EAutomationState::Fail) continue;

        const FAutomationTestResults& Res = Report->GetResults(0, 0);
        FAutomationTestResultItem Item;
        Item.TestName = Q.TestName;
        Item.FullPath = Q.FullPath;
        Item.bPassed = (TestState == EAutomationState::Success) && (Res.GetErrorTotal() == 0);
        Item.Errors = Res.GetErrorTotal();
        Item.Warnings = Res.GetWarningTotal();
        const TArray<FAutomationExecutionEntry>& Entries = Res.GetEntries();
        Item.TotalEvents = Entries.Num();
        constexpr int32 MaxEventsPerTest = 32;
        for (int32 i = 0; i < Entries.Num() && i < MaxEventsPerTest; ++i)
        {
            Item.Events.Add({ AutomationEventTypeToString(Entries[i].Event.Type), Entries[i].Event.Message });
        }
        AutoResults.Add(MoveTemp(Item));
    }
}

void FPlaySessionController::OnAutomationTestsComplete()
{
    if (AutoState != TEXT("running") || AutoPhase != EAutoRunPhase::RunningTests) return;
    CollectAutomationReports();
    AutoPhase = EAutoRunPhase::Idle;
    AutoState = bAutoCancelRequested ? TEXT("cancelled") : TEXT("completed");
}

void FPlaySessionController::Tick()
{
    if (!IsInGameThread()) return;

    if (bPieStartRequested && GEditor && !GEditor->PlayWorld && !GEditor->IsPlaySessionRequestQueued())
    {
        bPieStartRequested = false;
        bOwnsActivePie = false;
        bPieStopRequested = false;
        OwnedPieRunId.Empty();
    }

    TickAutomation();
}

void FPlaySessionController::TickAutomation()
{
    if (AutoState != TEXT("running") || !AutoController.IsValid()) return;
    AutoController->Tick();
    if (AutoPhase == EAutoRunPhase::RunningTests)
    {
        CollectAutomationReports();
        if (AutoController->GetTestState() != EAutomationControllerModuleState::Running)
        {
            AutoPhase = EAutoRunPhase::Idle;
            AutoState = bAutoCancelRequested ? TEXT("cancelled") : TEXT("completed");
        }
    }
}

void FPlaySessionController::WritePieState(const TSharedRef<FJsonObject>& Out) const
{
    const FBridgePieOwnership Ownership = GetPieOwnership();
    const bool bPlaying = GEditor && GEditor->PlayWorld != nullptr;
    auto PieObj = MakeShared<FJsonObject>();
    PieObj->SetBoolField(TEXT("active"), bPlaying);
    PieObj->SetBoolField(TEXT("simulating"), bPlaying && GEditor->bIsSimulatingInEditor);
    PieObj->SetBoolField(TEXT("paused"), bPlaying && GEditor->PlayWorld->IsPaused());
    PieObj->SetStringField(TEXT("world_name"), bPlaying ? GEditor->PlayWorld->GetName() : FString());
    PieObj->SetStringField(TEXT("state"), Ownership.State);
    PieObj->SetBoolField(TEXT("owned_by_bridge"), Ownership.bOwnedByBridge);
    PieObj->SetStringField(TEXT("run_id"), Ownership.RunId);
    PieObj->SetBoolField(TEXT("stop_requested"), Ownership.bStopRequested);
    Out->SetObjectField(TEXT("pie"), PieObj);
}

void FPlaySessionController::WriteAutomationState(const TSharedRef<FJsonObject>& Out) const
{
    auto AutoObj = MakeShared<FJsonObject>();
    AutoObj->SetStringField(TEXT("run_id"), AutoRunId);
    AutoObj->SetStringField(TEXT("state"), AutoState);
    AutoObj->SetBoolField(TEXT("cancel_requested"), bAutoCancelRequested);
    AutoObj->SetNumberField(TEXT("total_tests"), AutoQueue.Num());
    AutoObj->SetNumberField(TEXT("completed_tests"), AutoResults.Num());
    int32 PassedCount = 0;
    int32 FailedCount = 0;
    FJsonValues ResultsArr;
    for (const FAutomationTestResultItem& Item : AutoResults)
    {
        if (Item.bPassed) ++PassedCount; else ++FailedCount;
        auto Obj = MakeShared<FJsonObject>();
        Obj->SetStringField(TEXT("test_name"), Item.TestName);
        Obj->SetStringField(TEXT("full_path"), Item.FullPath);
        Obj->SetBoolField(TEXT("passed"), Item.bPassed);
        Obj->SetNumberField(TEXT("errors"), Item.Errors);
        Obj->SetNumberField(TEXT("warnings"), Item.Warnings);
        Obj->SetNumberField(TEXT("total_events"), Item.TotalEvents);
        FJsonValues EventsArr;
        for (const FAutomationEventItem& Ev : Item.Events)
        {
            auto EvObj = MakeShared<FJsonObject>();
            EvObj->SetStringField(TEXT("type"), Ev.Type);
            EvObj->SetStringField(TEXT("message"), Ev.Message);
            EventsArr.Add(MakeShared<FJsonValueObject>(EvObj));
        }
        Obj->SetArrayField(TEXT("events"), EventsArr);
        ResultsArr.Add(MakeShared<FJsonValueObject>(Obj));
    }
    AutoObj->SetNumberField(TEXT("passed_tests"), PassedCount);
    AutoObj->SetNumberField(TEXT("failed_tests"), FailedCount);
    FString CurrentTest;
    if (AutoState == TEXT("running") && AutoResults.Num() < AutoQueue.Num())
    {
        CurrentTest = AutoQueue[AutoResults.Num()].FullPath;
    }
    AutoObj->SetStringField(TEXT("current_test"), CurrentTest);
    AutoObj->SetArrayField(TEXT("results"), ResultsArr);
    Out->SetObjectField(TEXT("automation"), AutoObj);
}

bool FPlaySessionController::ExecutePieStart(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("simulate") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_play_fields"); return false; }
    }
    bool bSimulate = false;
    if (Params->HasField(TEXT("simulate")) && !Params->TryGetBoolField(TEXT("simulate"), bSimulate))
    {
        Error = TEXT("invalid_play_simulate");
        return false;
    }
    if (!GEditor) { Error = TEXT("editor_unavailable"); return false; }
    if (IsPieActiveOrQueued())
    {
        WritePieState(Out);
        Error = TEXT("pie_already_active");
        return false;
    }
    if (AutoState == TEXT("running"))
    {
        Error = TEXT("automation_already_running");
        return false;
    }

    FRequestPlaySessionParams SessionParams;
    SessionParams.SessionDestination = EPlaySessionDestinationType::InProcess;
    SessionParams.WorldType = bSimulate ? EPlaySessionWorldType::SimulateInEditor : EPlaySessionWorldType::PlayInEditor;

    OwnedPieRunId = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    bPieStartRequested = true;
    bOwnsActivePie = true;
    bPieStopRequested = false;

    GEditor->RequestPlaySession(SessionParams);
    WritePieState(Out);
    Out->SetBoolField(TEXT("started_requested"), true);
    return true;
}

bool FPlaySessionController::ExecutePieStatus(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    for (const auto& Field : Params->Values)
    {
        if (Field.Key != TEXT("action")) { Error = TEXT("invalid_play_fields"); return false; }
    }
    WritePieState(Out);
    return true;
}

bool FPlaySessionController::ExecutePieStop(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("run_id") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_play_fields"); return false; }
    }
    FString ExpectedRunId;
    if (Params->HasField(TEXT("run_id")) && (!Params->TryGetStringField(TEXT("run_id"), ExpectedRunId) || ExpectedRunId.IsEmpty() || ExpectedRunId.Len() > 128))
    {
        Error = TEXT("invalid_play_run_id");
        return false;
    }
    if (!GEditor) { Error = TEXT("editor_unavailable"); return false; }

    if (!IsPieActiveOrQueued())
    {
        WritePieState(Out);
        Out->SetBoolField(TEXT("stop_requested"), false);
        Out->SetBoolField(TEXT("stopped"), true);
        return true;
    }

    if (!bOwnsActivePie)
    {
        WritePieState(Out);
        Error = TEXT("pie_not_owned_by_bridge");
        return false;
    }

    if (!ExpectedRunId.IsEmpty() && ExpectedRunId != OwnedPieRunId)
    {
        WritePieState(Out);
        Error = TEXT("pie_run_id_mismatch");
        return false;
    }

    bPieStopRequested = true;
    if (GEditor->PlayWorld == nullptr && GEditor->IsPlaySessionRequestQueued())
    {
        GEditor->CancelRequestPlaySession();
        if (!IsPieActiveOrQueued())
        {
            bOwnsActivePie = false;
            bPieStartRequested = false;
            bPieStopRequested = false;
            OwnedPieRunId.Empty();
        }
    }
    else
    {
        GEditor->RequestEndPlayMap();
    }

    const bool bAlreadyStopped = !IsPieActiveOrQueued();
    WritePieState(Out);
    Out->SetBoolField(TEXT("stop_requested"), true);
    Out->SetBoolField(TEXT("stopped"), bAlreadyStopped);
    return true;
}

bool FPlaySessionController::ExecuteAutomationList(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("filter"), TEXT("limit") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_play_fields"); return false; }
    }
    FString Filter;
    if (Params->HasField(TEXT("filter")) && (!Params->TryGetStringField(TEXT("filter"), Filter) || Filter.Len() > 256))
    {
        Error = TEXT("invalid_automation_filter");
        return false;
    }
    int32 Limit = 100;
    if (Params->HasField(TEXT("limit")))
    {
        double RawLimit = 0;
        if (!Params->TryGetNumberField(TEXT("limit"), RawLimit) || !FMath::IsFinite(RawLimit) || RawLimit < 1 || RawLimit > 500 || FMath::FloorToDouble(RawLimit) != RawLimit)
        {
            Error = TEXT("invalid_automation_limit");
            return false;
        }
        Limit = static_cast<int32>(RawLimit);
    }

    TArray<FAutomationTestInfo> AllTests;
    FAutomationTestFramework::Get().SetRequestedTestFilter(EAutomationTestFlags::FilterMask);
    FAutomationTestFramework::Get().GetValidTestNames(AllTests);
    AllTests.Sort([](const FAutomationTestInfo& A, const FAutomationTestInfo& B) { return A.GetFullTestPath() < B.GetFullTestPath(); });

    int32 TotalMatching = 0;
    bool bTruncated = false;
    FJsonValues TestsArr;
    for (const FAutomationTestInfo& Info : AllTests)
    {
        const FString FullPath = Info.GetFullTestPath();
        const FString TestName = Info.GetTestName();
        if (!Filter.IsEmpty() && !FullPath.Contains(Filter, ESearchCase::IgnoreCase) && !TestName.Contains(Filter, ESearchCase::IgnoreCase))
        {
            continue;
        }
        ++TotalMatching;
        if (TestsArr.Num() >= Limit)
        {
            bTruncated = true;
            continue;
        }
        auto Obj = MakeShared<FJsonObject>();
        Obj->SetStringField(TEXT("test_name"), TestName);
        Obj->SetStringField(TEXT("full_path"), FullPath);
        Obj->SetStringField(TEXT("display_name"), Info.GetDisplayName());
        TestsArr.Add(MakeShared<FJsonValueObject>(Obj));
    }

    Out->SetNumberField(TEXT("total_matching"), TotalMatching);
    Out->SetBoolField(TEXT("truncated"), bTruncated);
    Out->SetArrayField(TEXT("tests"), TestsArr);
    return true;
}

bool FPlaySessionController::ExecuteAutomationRun(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("tests"), TEXT("match_prefix") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_play_fields"); return false; }
    }
    const IAutomationControllerManagerPtr Controller = FModuleManager::LoadModuleChecked<IAutomationControllerModule>(TEXT("AutomationController")).GetAutomationController();
    if (!Controller.IsValid()) { Error = TEXT("automation_controller_unavailable"); return false; }
    if (AutoState == TEXT("running") || Controller->GetTestState() == EAutomationControllerModuleState::Running)
    {
        WriteAutomationState(Out);
        Error = TEXT("automation_already_running");
        return false;
    }
    if (IsPieActiveOrQueued())
    {
        WritePieState(Out);
        Error = TEXT("pie_active");
        return false;
    }

    const TArray<TSharedPtr<FJsonValue>>* Requested = nullptr;
    if (!Params->TryGetArrayField(TEXT("tests"), Requested) || !Requested || Requested->Num() < 1 || Requested->Num() > 32)
    {
        Error = TEXT("invalid_automation_tests");
        return false;
    }
    bool bMatchPrefix = false;
    if (Params->HasField(TEXT("match_prefix")) && !Params->TryGetBoolField(TEXT("match_prefix"), bMatchPrefix))
    {
        Error = TEXT("invalid_automation_match_prefix");
        return false;
    }

    TArray<FString> RequestedNames;
    for (const TSharedPtr<FJsonValue>& Val : *Requested)
    {
        FString Name;
        if (!Val.IsValid() || !Val->TryGetString(Name) || Name.IsEmpty() || Name.Len() > 256)
        {
            Error = TEXT("invalid_automation_tests");
            return false;
        }
        RequestedNames.Add(Name);
    }

    TArray<FAutomationTestInfo> AllTests;
    FAutomationTestFramework::Get().SetRequestedTestFilter(EAutomationTestFlags::FilterMask);
    FAutomationTestFramework::Get().GetValidTestNames(AllTests);
    AllTests.Sort([](const FAutomationTestInfo& A, const FAutomationTestInfo& B) { return A.GetFullTestPath() < B.GetFullTestPath(); });

    TArray<FAutomationQueuedTest> Resolved;
    TSet<FString> Seen;
    for (const FString& Query : RequestedNames)
    {
        bool bMatched = false;
        for (const FAutomationTestInfo& Info : AllTests)
        {
            const FString FullPath = Info.GetFullTestPath();
            const FString TestName = Info.GetTestName();
            const bool bExact = FullPath.Equals(Query, ESearchCase::IgnoreCase) || TestName.Equals(Query, ESearchCase::IgnoreCase);
            const bool bPrefix = bMatchPrefix && (FullPath.StartsWith(Query + TEXT("."), ESearchCase::IgnoreCase) || TestName.StartsWith(Query + TEXT("."), ESearchCase::IgnoreCase));
            if (bExact || bPrefix)
            {
                bMatched = true;
                if (!Seen.Contains(FullPath))
                {
                    if (Resolved.Num() >= 64) { Error = TEXT("automation_queue_limit_exceeded"); return false; }
                    Seen.Add(FullPath);
                    Resolved.Add({ TestName, FullPath });
                }
            }
        }
        if (!bMatched)
        {
            Error = TEXT("automation_test_not_found");
            return false;
        }
    }

    if (!AutoController.IsValid())
    {
        AutoController = Controller;
        AutoController->Init();
        AutoRefreshedHandle = AutoController->OnTestsRefreshed().AddRaw(this, &FPlaySessionController::OnAutomationTestsRefreshed);
        AutoCompleteHandle = AutoController->OnTestsComplete().AddRaw(this, &FPlaySessionController::OnAutomationTestsComplete);
    }

    AutoRunId = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    AutoState = TEXT("running");
    AutoPhase = EAutoRunPhase::Discovering;
    bAutoCancelRequested = false;
    AutoQueue = MoveTemp(Resolved);
    AutoResults.Reset();

    AutoController->SetRequestedTestFlags(EAutomationTestFlags::FilterMask);
    AutoController->SetNumPasses(1);
    AutoController->RequestAvailableWorkers(FApp::GetSessionId());

    WriteAutomationState(Out);
    return true;
}

bool FPlaySessionController::ExecuteAutomationStatus(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    for (const auto& Field : Params->Values)
    {
        if (Field.Key != TEXT("action")) { Error = TEXT("invalid_play_fields"); return false; }
    }
    WriteAutomationState(Out);
    return true;
}

bool FPlaySessionController::ExecuteAutomationStop(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("run_id") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_play_fields"); return false; }
    }
    FString ExpectedRunId;
    if (Params->HasField(TEXT("run_id")) && (!Params->TryGetStringField(TEXT("run_id"), ExpectedRunId) || ExpectedRunId.IsEmpty() || ExpectedRunId.Len() > 128))
    {
        Error = TEXT("invalid_play_run_id");
        return false;
    }
    if (AutoState != TEXT("running"))
    {
        WriteAutomationState(Out);
        Out->SetBoolField(TEXT("stop_requested"), false);
        Out->SetBoolField(TEXT("stopped"), true);
        return true;
    }
    if (!ExpectedRunId.IsEmpty() && ExpectedRunId != AutoRunId)
    {
        WriteAutomationState(Out);
        Error = TEXT("automation_run_id_mismatch");
        return false;
    }

    bAutoCancelRequested = true;
    if (AutoPhase == EAutoRunPhase::Discovering)
    {
        AutoPhase = EAutoRunPhase::Idle;
        AutoState = TEXT("cancelled");
    }
    else if (AutoController.IsValid())
    {
        AutoController->StopTests();
    }
    WriteAutomationState(Out);
    Out->SetBoolField(TEXT("stop_requested"), true);
    Out->SetBoolField(TEXT("stopped"), AutoState != TEXT("running"));
    return true;
}

bool FPlaySessionController::ExecutePlayControl(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    if (!Params.IsValid())
    {
        Error = TEXT("invalid_play_request");
        return false;
    }
    FString Action;
    if (!Params->TryGetStringField(TEXT("action"), Action) || Action.IsEmpty())
    {
        Error = TEXT("invalid_play_action");
        return false;
    }
    Out->SetStringField(TEXT("action"), Action);

    if (Action == TEXT("pie_start")) return ExecutePieStart(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("pie_status")) return ExecutePieStatus(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("pie_stop")) return ExecutePieStop(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("automation_list")) return ExecuteAutomationList(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("automation_run")) return ExecuteAutomationRun(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("automation_status")) return ExecuteAutomationStatus(Params.ToSharedRef(), Out, Error);
    if (Action == TEXT("automation_stop")) return ExecuteAutomationStop(Params.ToSharedRef(), Out, Error);

    Error = TEXT("unsupported_play_action");
    return false;
}
