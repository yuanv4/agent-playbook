#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "IAutomationControllerManager.h"

struct FBridgePieOwnership
{
    bool bOwnedByBridge = false;
    FString RunId;
    FString State = TEXT("idle");
    bool bStopRequested = false;
};

class FPlaySessionController final
{
public:
    void Start();
    void Stop();
    void Tick();

    FBridgePieOwnership GetPieOwnership() const;
    bool ExecutePlayControl(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);

private:
    void OnPostPieStarted(bool bIsSimulating);
    void OnEndPie(bool bIsSimulating);
    void OnAutomationTestsRefreshed();
    void OnAutomationTestsComplete();
    void CollectAutomationReports();
    void TickAutomation();
    void WritePieState(const TSharedRef<FJsonObject>& Out) const;
    void WriteAutomationState(const TSharedRef<FJsonObject>& Out) const;

    bool ExecutePieStart(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecutePieStatus(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecutePieStop(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecuteAutomationList(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecuteAutomationRun(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecuteAutomationStatus(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);
    bool ExecuteAutomationStop(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error);

    FDelegateHandle PostPieHandle;
    FDelegateHandle EndPieHandle;
    FDelegateHandle AutoRefreshedHandle;
    FDelegateHandle AutoCompleteHandle;
    bool bStarted = false;

    // PIE ownership tracking
    bool bOwnsActivePie = false;
    bool bPieStartRequested = false;
    bool bPieStopRequested = false;
    FString OwnedPieRunId;

    // Automation run tracking via IAutomationControllerManager
    struct FAutomationQueuedTest
    {
        FString TestName;
        FString FullPath;
    };
    struct FAutomationEventItem
    {
        FString Type;
        FString Message;
    };
    struct FAutomationTestResultItem
    {
        FString TestName;
        FString FullPath;
        bool bPassed = false;
        int32 Errors = 0;
        int32 Warnings = 0;
        int32 TotalEvents = 0;
        TArray<FAutomationEventItem> Events;
    };
    enum class EAutoRunPhase : uint8
    {
        Idle,
        Discovering,
        RunningTests,
    };
    IAutomationControllerManagerPtr AutoController;
    EAutoRunPhase AutoPhase = EAutoRunPhase::Idle;
    FString AutoRunId;
    FString AutoState = TEXT("idle"); // idle | running | completed | cancelled
    bool bAutoCancelRequested = false;
    TArray<FAutomationQueuedTest> AutoQueue;
    TArray<FAutomationTestResultItem> AutoResults;
};

FPlaySessionController& GetPlaySessionController();
bool IsPlayControlBusy(FString& Reason);
