#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphRenameModifyTest, "UE427EditorBridge.Blueprint.GraphRenameModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FGraphRenameModifyTest::RunTest(const FString&)
{
    for (int32 Case = -1; Case < 15; ++Case)
    {
        UPackage* Package = CreatePackage(*(TEXT("/Temp/GraphRenameModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_RenameModify"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("GraphRenameModifyTest"));
        if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("OriginalGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
        FBlueprintEditorUtils::AddFunctionGraph<UClass>(BP, Graph, true, nullptr);
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("rename_graph"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("guid"), Graph->GraphGuid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("OriginalGraph"));
        Op->SetStringField(TEXT("new_name"), TEXT("RequestedGraph"));
        const int32 Mode = Case < 0 ? -1 : Case / 2;
        if (Case == 10) Op->SetStringField(TEXT("expected_name"), TEXT("StaleName"));
        if (Case == 11) Op->SetStringField(TEXT("guid"), FGuid::NewGuid().ToString());
        if (Case == 12) Op->SetBoolField(TEXT("expected_dirty"), !Package->IsDirty());
        if (Case == 13) Op->SetStringField(TEXT("new_name"), TEXT("OriginalGraph"));
        UObject* Target = Case < 0 ? nullptr : (Case % 2 == 0 ? static_cast<UObject*>(BP) : static_cast<UObject*>(Graph));
        bool Fired = false;
        bool CallbackRenameSucceeded = false;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object != Target || Fired || Case >= 10) return;
            Fired = true;
            if (Mode == 0)
                CallbackRenameSucceeded = Graph->Rename(TEXT("CallbackGraph"), nullptr, REN_DontCreateRedirectors | REN_DoNotDirty);
            else if (Mode == 1) BP->FunctionGraphs.Remove(Graph);
            else if (Mode == 2)
            {
                FBPVariableDescription Variable;
                Variable.VarName = TEXT("RequestedGraph"); Variable.VarGuid = FGuid::NewGuid();
                Variable.VarType.PinCategory = UEdGraphSchema_K2::PC_Boolean;
                BP->NewVariables.Add(Variable);
            }
            else if (Mode == 3)
            {
                BP->FunctionGraphs.Remove(Graph);
                UEdGraph* Replacement = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("ReplacementGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
                Replacement->GraphGuid = Graph->GraphGuid; BP->FunctionGraphs.Add(Replacement);
            }
            else { BP->FunctionGraphs.Remove(Graph); BP->MacroGraphs.Add(Graph); }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Case != 14 || Object != BP || Fired) return;
            Fired = true;
            CallbackRenameSucceeded = Graph->Rename(TEXT("CallbackGraph"), nullptr, REN_DontCreateRedirectors | REN_DoNotDirty);
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Graph);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        if (Case < 0)
        {
            TestTrue(TEXT("normal rename accepted"), Accepted);
            TestEqual(TEXT("normal rename literal name"), Graph->GetName(), FString(TEXT("RequestedGraph")));
            TestTrue(TEXT("normal graph remains member"), BP->FunctionGraphs.Contains(Graph));
            TestTrue(TEXT("normal rename attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
            continue;
        }
        if (Case >= 10 && Case <= 13)
        {
            TestFalse(TEXT("initial rename stale rejected"), Accepted);
            TestFalse(TEXT("initial rename no attempt"), Result->GetBoolField(TEXT("mutation_attempted")));
            TestEqual(TEXT("initial graph name untouched"), Graph->GetName(), FString(TEXT("OriginalGraph")));
            continue;
        }
        TestTrue(TEXT("rename callback fired"), Fired);
        TestFalse(TEXT("rename conflict rejected"), Accepted);
        TestTrue(TEXT("rename conflict attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestTrue(TEXT("rename conflict error reported"), !Error.IsEmpty());
        if (Mode == 0 || Case == 14)
        {
            if (Case == 14) TestEqual(TEXT("post rename failure disclosed"), Error, FString(TEXT("rename_postcondition_failed_after_mutation")));
            TestTrue(TEXT("callback Rename succeeded"), CallbackRenameSucceeded);
            TestEqual(TEXT("callback name preserved"), Graph->GetName(), FString(TEXT("CallbackGraph")));
            TestTrue(TEXT("callback renamed graph remains member"), BP->FunctionGraphs.Contains(Graph));
        }
        else
        {
            if (Mode != 2) TestFalse(TEXT("callback graph removal preserved"), BP->FunctionGraphs.Contains(Graph));
            if (Mode == 2) TestTrue(TEXT("callback variable retained"), BP->NewVariables.ContainsByPredicate([](const FBPVariableDescription& V) { return V.VarName == FName(TEXT("RequestedGraph")); }));
            if (Mode == 4) TestTrue(TEXT("callback macro membership retained"), BP->MacroGraphs.Contains(Graph));
            TestEqual(TEXT("removed graph not renamed"), Graph->GetName(), FString(TEXT("OriginalGraph")));
        }
    }
    return true;
}
#endif
