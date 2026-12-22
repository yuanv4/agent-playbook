#if WITH_DEV_AUTOMATION_TESTS
#include "RequestGate.h"
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "Misc/AutomationTest.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FQueryRequestGateTest, "UE427EditorBridge.Query.Gate", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FQueryRequestGateTest::RunTest(const FString&)
{
    FGateContext Context;
    Context.ProjectFile = TEXT("C:/Example/Test.uproject");
    Context.Session = TEXT("test-session");
    const TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), TEXT("test-id"));
    Body->SetStringField(TEXT("project"), Context.ProjectFile);
    Body->SetStringField(TEXT("session"), Context.Session);
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    Body->SetStringField(TEXT("operation"), TEXT("status"));
    Body->SetField(TEXT("session"), MakeShared<FJsonValueNull>());
    TestTrue(TEXT("unbound status accepts the client null session"), GateRequest(Body, TEXT("test-id"), Context).bAccepted);
    Body->SetStringField(TEXT("session"), Context.Session);
    for (const TCHAR* Operation : {TEXT("inspect"), TEXT("read"), TEXT("inspect_niagara"), TEXT("discover_registry"), TEXT("cached_registry_subpaths")})
    {
        Body->SetStringField(TEXT("operation"), Operation);
        const FGateResult Gate = GateRequest(Body, TEXT("test-id"), Context);
        TestFalse(TEXT("legacy live entry is rejected"), Gate.bAccepted);
        TestEqual(TEXT("legacy rejection reason"), Gate.ErrorCode, FString(TEXT("legacy_read_operation_disabled")));
    }
    Body->SetStringField(TEXT("operation"), TEXT("query"));
    Body->SetStringField(TEXT("view"), TEXT("query"));
    Body->SetBoolField(TEXT("load_if_needed"), false);
    Body->SetObjectField(TEXT("query"), MakeShared<FJsonObject>());
    const TSharedRef<FJsonObject> Parameters = MakeShared<FJsonObject>();
    Body->SetObjectField(TEXT("parameters"), Parameters);
    Parameters->SetStringField(TEXT("operation"), TEXT("inspect"));
    for (const TCHAR* View : {TEXT("registry"), TEXT("static_mesh")})
    {
        Parameters->SetStringField(TEXT("view"), View);
        const FGateResult Gate = GateRequest(Body, TEXT("test-id"), Context);
        TestFalse(TEXT("disabled result domain cannot be routed as query"), Gate.bAccepted);
        TestEqual(TEXT("disabled query reason"), Gate.ErrorCode, FString(TEXT("query_domain_disabled")));
    }
    Parameters->SetStringField(TEXT("view"), TEXT("full"));
    TestTrue(TEXT("generic query passes structural gate before independent trust validation"), GateRequest(Body, TEXT("test-id"), Context).bAccepted);
    Body->SetBoolField(TEXT("load_if_needed"), true);
    TestEqual(TEXT("query cannot request loading"), GateRequest(Body, TEXT("test-id"), Context).ErrorCode, FString(TEXT("query_never_loads_assets")));
    Body->SetBoolField(TEXT("load_if_needed"), false);
    Body->SetField(TEXT("session"), MakeShared<FJsonValueNull>());
    TestEqual(TEXT("query requires a bound session"), GateRequest(Body, TEXT("test-id"), Context).ErrorCode, FString(TEXT("query_requires_session")));
    Body->SetStringField(TEXT("session"), TEXT("other-session"));
    TestEqual(TEXT("query cannot cross sessions"), GateRequest(Body, TEXT("test-id"), Context).ErrorCode, FString(TEXT("wrong_editor_session")));
    return !HasAnyErrors();
}
#endif
