#if WITH_DEV_AUTOMATION_TESTS
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "RequestGate.h"
#include "Engine/Blueprint.h"
#include "Misc/AutomationTest.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintEditDispatchGuardTest, "UE427EditorBridge.Blueprint.EditDispatchCreationGuard", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBlueprintEditDispatchGuardTest::RunTest(const FString& Parameters)
{
    const FString Name = TEXT("BP_EditGuard_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    const FString PackageName = TEXT("/Game/") + Name;
    UPackage* Package = CreatePackage(*PackageName);
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package, *Name, RF_Transient);
    if (!TestNotNull(TEXT("resident blueprint fixture"), Blueprint)) return false;
    Package->SetDirtyFlag(false);

    FValidatedRequest Request;
    Request.RequestId = TEXT("blueprint-edit-dispatch-guard");
    Request.Operation = TEXT("edit_blueprint");
    Request.Asset = PackageName;
    for (const TCHAR* Op : { TEXT("graph_add_call_node"), TEXT("graph_add_node"),
        TEXT("graph_add_widget_variable_node"), TEXT("graph_add_library_call"), TEXT("graph_move_node") })
    {
        const bool bDisabled = FCString::Strcmp(Op, TEXT("graph_move_node")) != 0;
        Request.EditOperation = MakeShared<FJsonObject>();
        Request.EditOperation->SetStringField(TEXT("op"), Op);
        FReceiptBuilder Receipt(TEXT("test-session"), TEXT("test-project"));
        Receipt.Begin(Request.RequestId, TEXT("pending"));
        DispatchRequest(Request, Receipt);
        const TSharedRef<FJsonObject>& Out = Receipt.Get();
        TestEqual(FString::Printf(TEXT("%s status"), Op), Out->GetStringField(TEXT("status")), FString(bDisabled ? TEXT("unsupported") : TEXT("error")));
        TestEqual(FString::Printf(TEXT("%s error"), Op), Out->GetStringField(TEXT("error")), FString(bDisabled
            ? TEXT("graph_node_creation_disabled_pending_reentrancy_validation") : TEXT("invalid_operation")));
        TestEqual(FString::Printf(TEXT("%s modification claim"), Op), Out->GetBoolField(TEXT("may_have_modified")), !bDisabled);
        TestFalse(FString::Printf(TEXT("%s not saved"), Op), Out->GetBoolField(TEXT("saved")));
        TestFalse(FString::Printf(TEXT("%s leaves package clean"), Op), Package->IsDirty());
        if (bDisabled) TestFalse(FString::Printf(TEXT("%s never enters graph editor"), Op), Out->HasField(TEXT("mutation_attempted")));
    }
    return true;
}
#endif
