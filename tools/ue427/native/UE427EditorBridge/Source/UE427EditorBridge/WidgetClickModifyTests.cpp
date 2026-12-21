#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Blueprint/WidgetTree.h"
#include "WidgetBlueprint.h"
#include "Components/Button.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_ComponentBoundEvent.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetClickModifyTest, "UE427EditorBridge.Graph.WidgetClickModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetClickModifyTest::RunTest(const FString&)
{
    const TCHAR* Cases[] = { TEXT("normal"), TEXT("BP Modify"), TEXT("Graph Modify"), TEXT("post structural notification") };
    for (int32 Case = 0; Case < 4; ++Case)
    {
        const FString Label = FString(Cases[Case]) + TEXT(": ");
        UPackage* Package = CreatePackage(*(TEXT("/Temp/WidgetClickModify_") + FGuid::NewGuid().ToString()));
        UWidgetBlueprint* BP = Cast<UWidgetBlueprint>(FKismetEditorUtilities::CreateBlueprint(UUserWidget::StaticClass(), Package,
            TEXT("WBP_WidgetClickModify"), BPTYPE_Normal, UWidgetBlueprint::StaticClass(), UWidgetBlueprintGeneratedClass::StaticClass(), TEXT("WidgetClickModifyTest")));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        UWidgetTree* Tree = BP->WidgetTree;
        if (!TestNotNull(Label + TEXT("fixture tree"), Tree)) return false;
        UButton* Button = Tree->ConstructWidget<UButton>(UButton::StaticClass(), TEXT("ProbeButton"));
        if (!TestNotNull(Label + TEXT("fixture Button"), Button)) return false;
        Tree->RootWidget = Button;
        Button->bIsVariable = true;
        Button->AddToRoot();
        ON_SCOPE_EXIT { Button->RemoveFromRoot(); };
        UEdGraph* Graph = BP->UbergraphPages.Num() ? BP->UbergraphPages[0] : nullptr;
        if (!Graph)
        {
            Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("EventGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
            FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);
        }
        if (!TestNotNull(Label + TEXT("fixture graph"), Graph)) return false;
        Graph->AddToRoot();
        ON_SCOPE_EXIT { Graph->RemoveFromRoot(); };
        FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
        FKismetEditorUtilities::CompileBlueprint(BP);
        if (!TestTrue(Label + TEXT("fixture compiled"), BP->IsUpToDate())) return false;
        const TArray<UEdGraphNode*> Before = Graph->Nodes;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("graph_add_widget_click"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("graph_path"), Graph->GetPathName());
        Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
        Op->SetNumberField(TEXT("expected_node_count"), Before.Num());
        Op->SetStringField(TEXT("widget_path"), Button->GetPathName());
        Op->SetStringField(TEXT("widget_name"), TEXT("ProbeButton"));
        Op->SetNumberField(TEXT("x"), 17);
        Op->SetNumberField(TEXT("y"), 23);
        UObject* Target = Case == 1 ? static_cast<UObject*>(BP) : Case == 2 ? static_cast<UObject*>(Graph) : nullptr;
        int32 Fired = 0;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (!Target || Object != Target || Fired != 0) return;
            ++Fired;
            // Only invalidate the authored precondition: no recursive Modify, compile or destruction.
            Button->bIsVariable = false;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Case != 3 || Object != BP || Fired != 0) return;
            ++Fired;
            Button->bIsVariable = false;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Graph);
        FString Error;
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        const bool Applied = ApplyGraphEdit(BP, Op, Result, Error);
        bool Attempted = false;
        TestTrue(Label + TEXT("mutation attempt disclosed"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempted) && Attempted);
        const TArray<TSharedPtr<FJsonValue>>* Effects = nullptr;
        TestTrue(Label + TEXT("side effects disclosed"), Result->TryGetArrayField(TEXT("side_effects"), Effects) && Effects && Effects->Num() > 0);
        for (UEdGraphNode* Original : Before) TestTrue(Label + TEXT("original graph member retained"), Graph->Nodes.Contains(Original));
        if (Case != 0)
        {
            TestEqual(Label + TEXT("strict callback fired once"), Fired, 1);
            TestFalse(Label + TEXT("callback authored state retained"), Button->bIsVariable);
            TestFalse(Label + TEXT("changed widget precondition rejected"), Applied);
            TestFalse(Label + TEXT("rejection has error"), Error.IsEmpty());
            if (Case != 3) TestTrue(Label + TEXT("no graph member added or reordered"), Graph->Nodes == Before);
            else TestEqual(Label + TEXT("post rejection does not roll back created node"), Graph->Nodes.Num(), Before.Num() + 1);
        }
        else
        {
            TestTrue(Label + TEXT("normal event accepted"), Applied);
            TestTrue(Label + TEXT("normal result has no error"), Error.IsEmpty());
            TestEqual(Label + TEXT("no callback"), Fired, 0);
            TestTrue(Label + TEXT("normal variable flag retained"), Button->bIsVariable);
            TestEqual(Label + TEXT("exactly one node added"), Graph->Nodes.Num(), Before.Num() + 1);
            UK2Node_ComponentBoundEvent* Event = nullptr;
            for (UEdGraphNode* Node : Graph->Nodes) if (!Before.Contains(Node)) Event = Cast<UK2Node_ComponentBoundEvent>(Node);
            if (TestNotNull(Label + TEXT("created bound event"), Event))
            {
                TestEqual(Label + TEXT("button property"), Event->ComponentPropertyName, FName(TEXT("ProbeButton")));
                TestEqual(Label + TEXT("click delegate"), Event->DelegatePropertyName, FName(TEXT("OnClicked")));
                TestTrue(Label + TEXT("delegate owner"), Event->DelegateOwnerClass == UButton::StaticClass());
                TestEqual(Label + TEXT("event x"), Event->NodePosX, 17);
                TestEqual(Label + TEXT("event y"), Event->NodePosY, 23);
                FString GuidText; FGuid Guid;
                TestTrue(Label + TEXT("returned event identity"), Result->TryGetStringField(TEXT("node_guid"), GuidText) && FGuid::Parse(GuidText, Guid) && Guid.IsValid() && Guid == Event->NodeGuid);
            }
        }
    }
    return true;
}
#endif
