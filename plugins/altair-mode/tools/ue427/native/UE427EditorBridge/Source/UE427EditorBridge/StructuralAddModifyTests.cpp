#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FStructuralAddModifyTest, "UE427EditorBridge.Blueprint.StructuralAddModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FStructuralAddModifyTest::RunTest(const FString&)
{
    // Each operation has a positive control, an observation-only Modify callback,
    // and a post-helper callback that changes the newly added graph's name.
    for (int32 Case = 0; Case < 6; ++Case)
    {
        const bool IsFunction = Case < 3;
        const int32 Mode = Case % 3;
        const FString Label = FString(IsFunction ? TEXT("function") : TEXT("macro")) + FString::Printf(TEXT(" case %d: "), Mode);
        UPackage* Package = CreatePackage(*(TEXT("/Temp/StructuralAddModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_StructuralAddModify"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("StructuralAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        if (!TestEqual(Label + TEXT("fixture function count"), BP->FunctionGraphs.Num(), 0) ||
            !TestEqual(Label + TEXT("fixture macro count"), BP->MacroGraphs.Num(), 0)) return false;

        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), IsFunction ? TEXT("add_function_graph") : TEXT("add_macro_graph"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedGraph"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        bool Fired = false;
        bool AttemptVisibleAtNotification = false;
        bool EffectsVisibleAtNotification = false;
        bool CallbackRenameSucceeded = false;
        UEdGraph* CallbackGraph = nullptr;
        FGuid CallbackGuid;
        const FDelegateHandle ModifyHandle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Mode != 1 || Object != BP || Fired) return;
            Fired = true;
            bool Attempt = false;
            AttemptVisibleAtNotification = Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt;
            const TArray<TSharedPtr<FJsonValue>>* Effects = nullptr;
            EffectsVisibleAtNotification = Result->TryGetArrayField(TEXT("side_effects"), Effects) && Effects && Effects->Num() > 0;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(ModifyHandle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Mode != 2 || Object != BP || Fired) return;
            // AddFunctionGraph/AddMacroGraph insert the member before calling
            // MarkBlueprintAsStructurallyModified. Its MarkBlueprintAsModified
            // property notification follows skeleton compilation (UE4.27).
            TArray<UEdGraph*>& Graphs = IsFunction ? BP->FunctionGraphs : BP->MacroGraphs;
            for (UEdGraph* Graph : Graphs)
            {
                if (!Graph || Graph->GetFName() != FName(TEXT("RequestedGraph"))) continue;
                Fired = true;
                CallbackGraph = Graph;
                CallbackGuid = Graph->GraphGuid;
                // Never occupy RequestedGraph before CreateNewGraph: that helper
                // ensures on a name collision and renames the existing object.
                // Rename only the completed graph to a fresh name, without Modify.
                CallbackRenameSucceeded = Graph->Rename(TEXT("CallbackGraph"), nullptr,
                    REN_NonTransactional | REN_DoNotDirty | REN_DontCreateRedirectors);
                break;
            }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        // Arm the outer notification once. Neither callback resets suppression.
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        bool Attempt = false;
        TestTrue(Label + TEXT("attempt disclosed after call"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        const TArray<UEdGraph*>& Graphs = IsFunction ? BP->FunctionGraphs : BP->MacroGraphs;
        const TArray<UEdGraph*>& OtherGraphs = IsFunction ? BP->MacroGraphs : BP->FunctionGraphs;
        TestEqual(Label + TEXT("other graph category remains empty"), OtherGraphs.Num(), 0);
        if (!TestEqual(Label + TEXT("exactly one graph member"), Graphs.Num(), 1)) continue;
        UEdGraph* Added = Graphs[0];
        if (!TestNotNull(Label + TEXT("added graph"), Added)) continue;
        TestTrue(Label + TEXT("exact graph class"), Added->GetClass() == UEdGraph::StaticClass());
        TestTrue(Label + TEXT("exact K2 schema"), Added->Schema == UEdGraphSchema_K2::StaticClass());
        TestTrue(Label + TEXT("graph belongs to requested Blueprint"), Added->GetOuter() == BP);
        TestTrue(Label + TEXT("graph has valid Guid"), Added->GraphGuid.IsValid());
        if (Mode == 2)
        {
            TestTrue(Label + TEXT("post callback fired"), Fired);
            TestTrue(Label + TEXT("callback Rename succeeded"), CallbackRenameSucceeded);
            TestFalse(Label + TEXT("post-helper name conflict rejected"), Accepted);
            TestTrue(Label + TEXT("post-helper error reported"), !Error.IsEmpty());
            TestTrue(Label + TEXT("callback member identity retained"), Added == CallbackGraph);
            TestTrue(Label + TEXT("callback Guid retained"), Added->GraphGuid == CallbackGuid);
            TestEqual(Label + TEXT("callback name retained"), Added->GetName(), FString(TEXT("CallbackGraph")));
        }
        else
        {
            TestTrue(Label + TEXT("normal add accepted"), Accepted);
            TestTrue(Label + TEXT("normal add has no error"), Error.IsEmpty());
            TestEqual(Label + TEXT("literal requested name"), Added->GetName(), FString(TEXT("RequestedGraph")));
            FString ReturnedGuid;
            TestTrue(Label + TEXT("returned Guid identifies added member"),
                Result->TryGetStringField(TEXT("graph_guid"), ReturnedGuid) && ReturnedGuid == Added->GraphGuid.ToString());
            if (Mode == 1)
            {
                TestTrue(Label + TEXT("outer Modify callback fired"), Fired);
                TestTrue(Label + TEXT("attempt visible before outer Modify notification"), AttemptVisibleAtNotification);
                TestTrue(Label + TEXT("side effects visible before outer Modify notification"), EffectsVisibleAtNotification);
            }
            else TestFalse(Label + TEXT("positive control has no callback mutation"), Fired);
        }
    }
    return true;
}
#endif
