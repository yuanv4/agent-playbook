#if WITH_DEV_AUTOMATION_TESTS
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "RequestGate.h"
#include "Misc/AutomationTest.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLegacyEditRejectionTest, "UE427EditorBridge.Request.LegacyEditRejection",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FLegacyEditRejectionTest::RunTest(const FString&)
{
    const FGateContext Context{ TEXT("test-session"), TEXT("C:/Test/Test.uproject") };
    const FString Id = TEXT("legacy-edit-test");
    const FString Disabled = TEXT("legacy_edit_operation_disabled");
    const TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), Id);
    Body->SetStringField(TEXT("project"), Context.ProjectFile);
    Body->SetStringField(TEXT("session"), Context.Session);
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    const TSharedRef<FJsonObject> Edit = MakeShared<FJsonObject>();
    Edit->SetStringField(TEXT("op"), TEXT("compile"));
    TArray<TSharedPtr<FJsonValue>> Operations;
    Operations.Add(MakeShared<FJsonValueObject>(Edit));
    Body->SetArrayField(TEXT("operations"), Operations);

    for (const TCHAR* Operation : { TEXT("edit_blueprint"), TEXT("edit_data_table") })
    {
        Body->SetStringField(TEXT("operation"), Operation);
        const FGateResult Gate = GateRequest(Body, Id, Context);
        TestFalse(TEXT("legacy edit rejected before claim"), Gate.bAccepted);
        TestEqual(TEXT("gate rejects legacy edit"), Gate.ErrorCode, Disabled);

        FValidatedRequest Request;
        Request.Operation = Operation;
        FReceiptBuilder Receipt(Context.Session, Context.ProjectFile);
        Receipt.Begin(Id, TEXT("pending"));
        DispatchRequest(Request, Receipt);
        TestEqual(TEXT("unsupported dispatch"), Receipt.Get()->GetStringField(TEXT("status")), FString(TEXT("unsupported")));
        TestEqual(TEXT("dispatch reports edit rejection"), Receipt.Get()->GetStringField(TEXT("error")), Disabled);
    }
    return true;
}
#endif
