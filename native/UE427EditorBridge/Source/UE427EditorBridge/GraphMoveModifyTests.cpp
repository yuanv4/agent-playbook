#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_IfThenElse.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphMoveModifyTest, "UE427EditorBridge.Graph.MoveModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FGraphMoveModifyTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/GraphMoveModify_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_MoveModify"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("GraphMoveModifyTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("MoveModifyGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);
    UK2Node_IfThenElse* Node = NewObject<UK2Node_IfThenElse>(Graph);
    Graph->AddNode(Node, false, false);
    Node->CreateNewGuid();
    Node->AllocateDefaultPins();
    auto Request = [&]()
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("graph_move_node"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("graph_path"), Graph->GetPathName());
        Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
        Op->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        Op->SetNumberField(TEXT("expected_x"), 17);
        Op->SetNumberField(TEXT("expected_y"), -23);
        Op->SetNumberField(TEXT("x"), 101);
        Op->SetNumberField(TEXT("y"), 202);
        return Op;
    };
    Node->NodePosX = 17;
    Node->NodePosY = -23;
    FString Error;
    TestTrue(TEXT("normal move succeeds"), ApplyGraphEdit(BP, Request(), MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("normal move X"), Node->NodePosX, 101);
    TestEqual(TEXT("normal move Y"), Node->NodePosY, 202);
    UObject* Targets[] = { BP, Graph, Node };
    const TCHAR* Labels[] = { TEXT("Blueprint Modify"), TEXT("graph Modify"), TEXT("node Modify") };
    for (int32 Boundary = 0; Boundary < 3; ++Boundary)
    {
        Node->NodePosX = 17;
        Node->NodePosY = -23;
        const TSharedRef<FJsonObject> Op = Request();
        bool CallbackRan = false;
        UObject* Target = Targets[Boundary];
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object != Target || CallbackRan) return;
            CallbackRan = true;
            Node->NodePosX = 303;
            Node->NodePosY = 404;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        for (UObject* Object : Targets) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Object);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        const bool Accepted = ApplyGraphEdit(BP, Op, Result, Error);
        TestTrue(FString(Labels[Boundary]) + TEXT(" callback executed"), CallbackRan);
        TestFalse(FString(Labels[Boundary]) + TEXT(" stale coordinate CAS rejected"), Accepted);
        TestEqual(FString(Labels[Boundary]) + TEXT(" callback X preserved"), Node->NodePosX, 303);
        TestEqual(FString(Labels[Boundary]) + TEXT(" callback Y preserved"), Node->NodePosY, 404);
        TestTrue(FString(Labels[Boundary]) + TEXT(" attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestTrue(FString(Labels[Boundary]) + TEXT(" error reported"), !Error.IsEmpty());
    }
    for (int32 StaleKind = 0; StaleKind < 4; ++StaleKind)
    {
        Node->NodePosX = 17; Node->NodePosY = -23;
        const TSharedRef<FJsonObject> Op = Request();
        if (StaleKind == 0) Op->SetNumberField(TEXT("expected_x"), 18);
        if (StaleKind == 1) Op->SetNumberField(TEXT("expected_y"), -24);
        if (StaleKind == 2) Op->SetStringField(TEXT("node_guid"), FGuid::NewGuid().ToString());
        if (StaleKind == 3) Op->SetStringField(TEXT("graph_guid"), FGuid::NewGuid().ToString());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        TestFalse(TEXT("stale initial snapshot rejected"), ApplyGraphEdit(BP, Op, Result, Error));
        TestFalse(TEXT("stale initial no attempt"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("stale initial X untouched"), Node->NodePosX, 17);
        TestEqual(TEXT("stale initial Y untouched"), Node->NodePosY, -23);
    }
    for (int32 Mode = 0; Mode < 5; ++Mode)
    for (int32 Boundary = 0; Boundary < 3; ++Boundary)
    {
        Node = NewObject<UK2Node_IfThenElse>(Graph);
        Graph->AddNode(Node, false, false);
        Node->CreateNewGuid(); Node->AllocateDefaultPins();
        Node->NodePosX = 17; Node->NodePosY = -23;
        const TSharedRef<FJsonObject> Op = Request();
        UObject* CurrentTargets[] = { BP, Graph, Node };
        UObject* Target = CurrentTargets[Boundary];
        UK2Node_IfThenElse* Replacement = nullptr;
        UEdGraph* DuplicateGraph = nullptr;
        bool Fired = false;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object != Target || Fired) return;
            Fired = true;
            if (Mode == 0) Node->DestroyNode();
            else if (Mode == 1) BP->UbergraphPages.Remove(Graph);
            else if (Mode == 2 || Mode == 3)
            {
                if (Mode == 2) Graph->Nodes.Remove(Node);
                Replacement = NewObject<UK2Node_IfThenElse>(Graph);
                Graph->AddNode(Replacement, false, false);
                Replacement->NodeGuid = Node->NodeGuid;
                Replacement->NodePosX = 17; Replacement->NodePosY = -23;
            }
            else
            {
                DuplicateGraph = FBlueprintEditorUtils::CreateNewGraph(BP, NAME_None, UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
                DuplicateGraph->GraphGuid = Graph->GraphGuid;
                BP->UbergraphPages.Add(DuplicateGraph);
            }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        for (UObject* Object : CurrentTargets) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Object);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        TestFalse(TEXT("membership/identity conflict rejected"), ApplyGraphEdit(BP, Op, Result, Error));
        TestTrue(TEXT("membership/identity callback fired"), Fired);
        TestEqual(TEXT("membership/identity conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
        TestTrue(TEXT("membership/identity attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("original node X untouched"), Node->NodePosX, 17);
        TestEqual(TEXT("original node Y untouched"), Node->NodePosY, -23);
        if (Mode == 0 || Mode == 2) TestFalse(TEXT("removed node stays absent"), Graph->Nodes.Contains(Node));
        if (Mode == 1)
        {
            TestFalse(TEXT("removed graph stays absent"), BP->UbergraphPages.Contains(Graph));
            BP->UbergraphPages.Add(Graph);
        }
        if (Replacement)
        {
            TestEqual(TEXT("replacement X untouched"), Replacement->NodePosX, 17);
            TestEqual(TEXT("replacement Y untouched"), Replacement->NodePosY, -23);
            Graph->Nodes.Remove(Replacement);
        }
        if (DuplicateGraph) BP->UbergraphPages.Remove(DuplicateGraph);
    }
    Node = NewObject<UK2Node_IfThenElse>(Graph);
    Graph->AddNode(Node, false, false); Node->CreateNewGuid(); Node->AllocateDefaultPins();
    Node->NodePosX = 17; Node->NodePosY = -23;
    bool PostFired = false;
    const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
    {
        if (Object != BP || PostFired) return;
        PostFired = true;
        Node->NodePosX = 303; Node->NodePosY = 404;
    });
    ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
    const TSharedRef<FJsonObject> PostResult = MakeShared<FJsonObject>();
    TestFalse(TEXT("post-notification conflict rejected"), ApplyGraphEdit(BP, Request(), PostResult, Error));
    TestTrue(TEXT("post-notification callback fired"), PostFired);
    TestTrue(TEXT("post-notification attempt disclosed"), PostResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("post-notification conflict code"), Error, FString(TEXT("node_position_changed_after_mutation")));
    TestEqual(TEXT("post-notification X preserved"), Node->NodePosX, 303);
    TestEqual(TEXT("post-notification Y preserved"), Node->NodePosY, 404);
    return true;
}
#endif
