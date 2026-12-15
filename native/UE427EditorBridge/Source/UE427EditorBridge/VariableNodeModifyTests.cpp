#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_VariableGet.h"
#include "K2Node_VariableSet.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableNodeModifyTest, "UE427EditorBridge.Graph.VariableNodeModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableNodeModifyTest::RunTest(const FString&)
{
    const TCHAR* Cases[] = { TEXT("normal get"), TEXT("normal set"), TEXT("set BP Modify"), TEXT("set Graph Modify"), TEXT("set post MarkModified") };
    for (int32 Case = 0; Case < 5; ++Case)
    {
        const FString Label = FString(Cases[Case]) + TEXT(": ");
        UPackage* Package = CreatePackage(*(TEXT("/Temp/VariableNodeModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_VariableNodeModify"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableNodeModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("VariableNodeGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
        FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);
        if (!TestNotNull(Label + TEXT("fixture graph"), Graph)) return false;
        FEdGraphPinType Type; Type.PinCategory = UEdGraphSchema_K2::PC_Int;
        if (!TestTrue(Label + TEXT("fixture variable added"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("ProbeValue"), Type))) return false;
        FKismetEditorUtilities::CompileBlueprint(BP);
        if (!TestTrue(Label + TEXT("fixture compiled"), BP->IsUpToDate()) || !TestEqual(Label + TEXT("one authored variable"), BP->NewVariables.Num(), 1)) return false;
        const FGuid VariableGuid = BP->NewVariables[0].VarGuid;
        const uint64 OriginalFlags = BP->NewVariables[0].PropertyFlags;
        if (!TestTrue(Label + TEXT("valid variable GUID"), VariableGuid.IsValid()) ||
            !TestFalse(Label + TEXT("fixture initially writable"), (OriginalFlags & CPF_BlueprintReadOnly) != 0)) return false;
        const TArray<UEdGraphNode*> Before = Graph->Nodes;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("graph_add_variable_node"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("graph_path"), Graph->GetPathName());
        Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
        Op->SetNumberField(TEXT("expected_node_count"), Before.Num());
        Op->SetStringField(TEXT("access"), Case == 0 ? TEXT("get") : TEXT("set"));
        Op->SetStringField(TEXT("variable_guid"), VariableGuid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("ProbeValue"));
        Op->SetStringField(TEXT("expected_type"), TEXT("int"));
        Op->SetNumberField(TEXT("x"), 17); Op->SetNumberField(TEXT("y"), 23);
        UObject* Target = Case == 2 ? static_cast<UObject*>(BP) : Case == 3 ? static_cast<UObject*>(Graph) : nullptr;
        int32 Fired = 0, Changed = 0;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (!Target || Object != Target || Fired != 0) return;
            ++Fired;
            // Do not compile, Modify, resize the array or touch reflected FProperty objects.
            for (FBPVariableDescription& Variable : BP->NewVariables) if (Variable.VarGuid == VariableGuid)
            {
                Variable.PropertyFlags |= CPF_BlueprintReadOnly;
                ++Changed;
            }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        // MarkBlueprintAsModified calls Blueprint->PostEditChangeProperty (UE4.27
        // BlueprintEditorUtils.cpp:2132); observe the real notification, never emit it here.
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Case != 4 || Object != BP || Fired != 0) return;
            ++Fired;
            for (FBPVariableDescription& Variable : BP->NewVariables) if (Variable.VarGuid == VariableGuid)
            {
                Variable.PropertyFlags |= CPF_BlueprintReadOnly;
                ++Changed;
            }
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
        const FBPVariableDescription* CurrentVariable = nullptr;
        int32 VariableMatches = 0;
        for (const FBPVariableDescription& Variable : BP->NewVariables) if (Variable.VarGuid == VariableGuid) { CurrentVariable = &Variable; ++VariableMatches; }
        TestEqual(Label + TEXT("original variable uniquely retained"), VariableMatches, 1);
        if (CurrentVariable) TestTrue(Label + TEXT("authored flags retained exactly"), CurrentVariable->PropertyFlags == (Case >= 2 ? OriginalFlags | CPF_BlueprintReadOnly : OriginalFlags));
        if (Case >= 2)
        {
            TestEqual(Label + TEXT("strict callback fired once"), Fired, 1);
            TestEqual(Label + TEXT("callback changed one GUID member"), Changed, 1);
            TestFalse(Label + TEXT("read-only conflict rejected"), Applied);
            TestFalse(Label + TEXT("rejection has error"), Error.IsEmpty());
            if (Case != 4) TestTrue(Label + TEXT("no graph member added or reordered"), Graph->Nodes == Before);
            else
            {
                TestEqual(Label + TEXT("post rejection leaves new node without rollback"), Graph->Nodes.Num(), Before.Num() + 1);
                for (UEdGraphNode* Original : Before) TestTrue(Label + TEXT("original member retained after post rejection"), Graph->Nodes.Contains(Original));
            }
        }
        else
        {
            TestTrue(Label + TEXT("normal node accepted"), Applied);
            TestTrue(Label + TEXT("normal result has no error"), Error.IsEmpty());
            TestEqual(Label + TEXT("no callback"), Fired, 0);
            TestEqual(Label + TEXT("exactly one node added"), Graph->Nodes.Num(), Before.Num() + 1);
            for (UEdGraphNode* Original : Before) TestTrue(Label + TEXT("original member retained"), Graph->Nodes.Contains(Original));
            UK2Node_Variable* Node = nullptr;
            for (UEdGraphNode* Candidate : Graph->Nodes) if (!Before.Contains(Candidate)) Node = Cast<UK2Node_Variable>(Candidate);
            if (TestNotNull(Label + TEXT("created variable node"), Node))
            {
                TestTrue(Label + TEXT("exact access class"), Node->GetClass() == (Case == 0 ? UK2Node_VariableGet::StaticClass() : UK2Node_VariableSet::StaticClass()));
                TestTrue(Label + TEXT("self reference"), Node->VariableReference.IsSelfContext());
                TestEqual(Label + TEXT("variable GUID"), Node->VariableReference.GetMemberGuid(), VariableGuid);
                TestEqual(Label + TEXT("variable name"), Node->VariableReference.GetMemberName(), FName(TEXT("ProbeValue")));
                TestEqual(Label + TEXT("node x"), Node->NodePosX, 17); TestEqual(Label + TEXT("node y"), Node->NodePosY, 23);
                UEdGraphPin* ValuePin = Node->FindPin(TEXT("ProbeValue"));
                if (TestNotNull(Label + TEXT("value pin"), ValuePin))
                {
                    TestEqual(Label + TEXT("int value pin"), ValuePin->PinType.PinCategory, UEdGraphSchema_K2::PC_Int);
                    TestTrue(Label + TEXT("value pin direction"), ValuePin->Direction == (Case == 0 ? EGPD_Output : EGPD_Input));
                }
                FString GuidText; FGuid NodeGuid;
                TestTrue(Label + TEXT("returned node identity"), Result->TryGetStringField(TEXT("node_guid"), GuidText) && FGuid::Parse(GuidText, NodeGuid) && NodeGuid.IsValid() && NodeGuid == Node->NodeGuid);
            }
        }
    }
    return true;
}
#endif
