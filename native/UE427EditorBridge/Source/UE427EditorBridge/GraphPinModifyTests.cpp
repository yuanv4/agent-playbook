#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_IfThenElse.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphPinModifyTest, "UE427EditorBridge.Graph.PinModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FGraphPinModifyTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/GraphPinModify_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_PinModify"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("GraphPinModifyTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("PinModifyGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);
    UK2Node_IfThenElse* Node = NewObject<UK2Node_IfThenElse>(Graph);
    Graph->AddNode(Node, false, false);
    Node->CreateNewGuid();
    Node->AllocateDefaultPins();
    UEdGraphPin* Pin = Node->GetConditionPin();
    if (!TestNotNull(TEXT("branch Condition pin"), Pin)) return false;
    const TSharedRef<FJsonObject> Spec = MakeShared<FJsonObject>();
    Spec->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
    Spec->SetStringField(TEXT("pin_name"), Pin->PinName.ToString());
    Spec->SetStringField(TEXT("direction"), TEXT("input"));
    Spec->SetStringField(TEXT("id"), Pin->PinId.ToString());
    Spec->SetStringField(TEXT("category"), Pin->PinType.PinCategory.ToString());
    Spec->SetStringField(TEXT("subcategory"), Pin->PinType.PinSubCategory.ToString());
    Spec->SetStringField(TEXT("subcategory_object"), TEXT(""));
    Spec->SetNumberField(TEXT("container"), 0);
    Spec->SetBoolField(TEXT("is_reference"), false);
    Spec->SetBoolField(TEXT("is_const"), false);
    auto Request = [&](const FString& Value)
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("graph_set_pin"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("graph_path"), Graph->GetPathName());
        Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
        Op->SetObjectField(TEXT("pin"), Spec);
        Op->SetStringField(TEXT("expected_default_value"), Pin->DefaultValue);
        Op->SetStringField(TEXT("value"), Value);
        return Op;
    };
    Pin->DefaultValue = TEXT("false");
    FString Error;
    TestTrue(TEXT("normal pin setting succeeds"), ApplyGraphEdit(BP, Request(TEXT("true")), MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("normal pin setting changes actual value"), Pin->DefaultValue, FString(TEXT("true")));
    UObject* Targets[] = { BP, Graph, Node };
    const TCHAR* Labels[] = { TEXT("Blueprint Modify"), TEXT("graph Modify"), TEXT("node Modify") };
    for (int32 Boundary = 0; Boundary < 3; ++Boundary)
    {
        // Empty authored text is a legitimate initial bool-pin default. While
        // staging explicit false, a callback changes it to true. All three raw
        // values differ, so neither no-op handling nor target equality can mask it.
        // Never destroy/reconstruct a pin: failure is safe and observable.
        Pin->DefaultValue = TEXT("");
        const TSharedRef<FJsonObject> Op = Request(TEXT("false"));
        bool CallbackRan = false;
        UObject* Target = Targets[Boundary];
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object != Target || CallbackRan) return;
            CallbackRan = true;
            Pin->DefaultValue = TEXT("true");
        });
        // Only fixture objects: setup and previous assertions run in the same frame.
        for (UObject* Object : Targets) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Object);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        const bool Accepted = ApplyGraphEdit(BP, Op, Result, Error);
        FCoreUObjectDelegates::OnObjectModified.Remove(Handle);
        TestTrue(FString(Labels[Boundary]) + TEXT(" callback executed"), CallbackRan);
        TestFalse(FString(Labels[Boundary]) + TEXT(" stale pin CAS rejected"), Accepted);
        TestEqual(FString(Labels[Boundary]) + TEXT(" callback value preserved"), Pin->DefaultValue, FString(TEXT("true")));
        TestTrue(FString(Labels[Boundary]) + TEXT(" attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestTrue(FString(Labels[Boundary]) + TEXT(" error reported"), !Error.IsEmpty());
    }
    // Initial stale requests must fail before any Modify attempt.
    Pin->DefaultValue = TEXT("false");
    const TSharedRef<FJsonObject> Stale = Request(TEXT("true"));
    Pin->DefaultValue = TEXT("true");
    const TSharedRef<FJsonObject> StaleResult = MakeShared<FJsonObject>();
    TestFalse(TEXT("initial stale default rejected"), ApplyGraphEdit(BP, Stale, StaleResult, Error));
    TestFalse(TEXT("initial stale default no mutation attempt"), StaleResult->GetBoolField(TEXT("mutation_attempted")));

    for (int32 Mode = 0; Mode < 4; ++Mode)
    for (int32 Boundary = 0; Boundary < 3; ++Boundary)
    {
        // New node per destructive case; no stale pin is accessed after callback.
        Node = NewObject<UK2Node_IfThenElse>(Graph);
        Graph->AddNode(Node, false, false);
        Node->CreateNewGuid();
        Node->AllocateDefaultPins();
        Pin = Node->GetConditionPin();
        Pin->DefaultValue = TEXT("false");
        Spec->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        Spec->SetStringField(TEXT("id"), Pin->PinId.ToString());
        const TSharedRef<FJsonObject> Op = Request(TEXT("true"));
        UObject* CurrentTargets[] = { BP, Graph, Node };
        UObject* Target = CurrentTargets[Boundary];
        bool CallbackRan = false;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object != Target || CallbackRan) return;
            CallbackRan = true;
            if (Mode == 0) Node->RemovePin(Pin);
            else if (Mode == 1) Node->DestroyNode();
            else if (Mode == 2)
            {
                Node->ReconstructNode();
                Node->GetConditionPin()->PinId = FGuid::NewGuid();
                Node->GetConditionPin()->DefaultValue = TEXT("false");
            }
            else BP->UbergraphPages.Remove(Graph);
        });
        for (UObject* Object : CurrentTargets) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Object);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        const bool Accepted = ApplyGraphEdit(BP, Op, Result, Error);
        FCoreUObjectDelegates::OnObjectModified.Remove(Handle);
        TestTrue(TEXT("destructive callback fired"), CallbackRan);
        TestFalse(TEXT("destructive callback invalidates CAS"), Accepted);
        TestEqual(TEXT("destructive conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
        TestTrue(TEXT("destructive callback attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        if (Mode == 0) TestNull(TEXT("removed Condition stays absent"), Node->FindPin(UEdGraphSchema_K2::PN_Condition));
        else if (Mode == 1) TestFalse(TEXT("removed node stays absent"), Graph->Nodes.Contains(Node));
        else if (Mode == 2) TestEqual(TEXT("replacement pin remains unchanged"), Node->GetConditionPin()->DefaultValue, FString(TEXT("false")));
        else
        {
            TestFalse(TEXT("removed graph stays absent"), BP->UbergraphPages.Contains(Graph));
            TestEqual(TEXT("detached graph pin untouched"), Node->GetConditionPin()->DefaultValue, FString(TEXT("false")));
            BP->UbergraphPages.Add(Graph); // Restore fixture membership for next case.
        }
    }
    return true;
}
#endif
