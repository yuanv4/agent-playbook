#if WITH_DEV_AUTOMATION_TESTS
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "RequestGate.h"
#include "Editor.h"
#include "Misc/AutomationTest.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAsyncDispatcherIdleTest, "UE427EditorBridge.Dispatcher.AsyncIdle", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FAsyncDispatcherIdleTest::RunTest(const FString&)
{
    // This test does not enqueue a real asynchronous load or cover its busy branch.
    if (!IsInGameThread() || IsGarbageCollecting() || GIsSavingPackage || IsLoading()
        || IsAsyncLoading() || (GEditor && GEditor->PlayWorld))
    {
        AddError(TEXT("Dispatcher idle precondition failed."));
        return false;
    }
    FValidatedRequest Request;
    Request.RequestId = TEXT("async-dispatcher-idle");
    Request.Operation = TEXT("inspect");
    Request.View = TEXT("functions");
    Request.Asset = TEXT("/Game/DSH_AsyncDispatcherMissing_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    Request.bLoadIfNeeded = false;
    FReceiptBuilder Receipt(TEXT("test-session"), TEXT("test-project"));
    Receipt.Begin(Request.RequestId, TEXT("pending"));
    DispatchRequest(Request, Receipt);
    TestEqual(TEXT("legacy inspection is refused before asset resolution"), Receipt.Get()->GetStringField(TEXT("error")), FString(TEXT("legacy_read_operation_disabled")));
    TestEqual(TEXT("legacy inspection is unsupported"), Receipt.Get()->GetStringField(TEXT("status")), FString(TEXT("unsupported")));
    return !HasAnyErrors();
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAsyncDispatcherStatusTest, "UE427EditorBridge.Dispatcher.StatusWhileBusy", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FAsyncDispatcherStatusTest::RunTest(const FString&)
{
    if (!IsInGameThread() || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading())
    {
        AddError(TEXT("Dispatcher status test precondition failed."));
        return false;
    }
    struct FScopedSavingFlag
    {
        FScopedSavingFlag() { GIsSavingPackage = true; }
        ~FScopedSavingFlag() { GIsSavingPackage = false; }
    } SavingFlag;
    FValidatedRequest Request;
    Request.RequestId = TEXT("async-dispatcher-status");
    Request.Operation = TEXT("status");
    FReceiptBuilder Status(TEXT("test-session"), TEXT("test-project"));
    Status.Begin(Request.RequestId, TEXT("pending"));
    DispatchRequest(Request, Status);
    TestEqual(TEXT("status remains available while busy"), Status.Get()->GetStringField(TEXT("status")), FString(TEXT("ready")));
    TestTrue(TEXT("runtime identity remains available while busy"), Status.Get()->HasTypedField<EJson::Object>(TEXT("runtime_identity")));
    Request.Operation = TEXT("inspect");
    Request.View = TEXT("functions");
    Request.Asset = TEXT("/Game/DSH_AsyncDispatcherMissing");
    FReceiptBuilder Inspect(TEXT("test-session"), TEXT("test-project"));
    Inspect.Begin(Request.RequestId, TEXT("pending"));
    DispatchRequest(Request, Inspect);
    TestEqual(TEXT("inspection reports busy"), Inspect.Get()->GetStringField(TEXT("status")), FString(TEXT("busy")));
    TestEqual(TEXT("inspection reports package save"), Inspect.Get()->GetStringField(TEXT("error")), FString(TEXT("package_save")));
    return !HasAnyErrors();
}
#endif
