#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Blueprint/WidgetTree.h"
#include "WidgetBlueprint.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/TextBlock.h"
#include "Components/SpinBox.h"
#include "Components/Button.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetAddModifyTest, "UE427EditorBridge.Blueprint.WidgetAddModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetAddModifyTest::RunTest(const FString&)
{
    const TCHAR* Cases[] = { TEXT("normal TextBlock"), TEXT("BP"), TEXT("Tree"), TEXT("Parent"), TEXT("Widget"), TEXT("Slot"), TEXT("post notification"), TEXT("normal SpinBox"), TEXT("normal Button with existing child"), TEXT("post graph name conflict") };
    for (int32 Case = 0; Case < 10; ++Case)
    {
        const FString Label = FString(Cases[Case]) + TEXT(": ");
        UPackage* Package = CreatePackage(*(TEXT("/Temp/WidgetAddModify_") + FGuid::NewGuid().ToString()));
        // Match the real WidgetBlueprintFactory's Blueprint and generated-class types.
        UWidgetBlueprint* BP = Cast<UWidgetBlueprint>(FKismetEditorUtilities::CreateBlueprint(UUserWidget::StaticClass(), Package,
            TEXT("WBP_WidgetAddModify"), BPTYPE_Normal, UWidgetBlueprint::StaticClass(), UWidgetBlueprintGeneratedClass::StaticClass(), TEXT("WidgetAddModifyTest")));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        UWidgetTree* Tree = BP->WidgetTree;
        if (!TestNotNull(Label + TEXT("fixture tree"), Tree)) return false;
        UCanvasPanel* Parent = Tree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), TEXT("OriginalCanvas"));
        UCanvasPanel* Replacement = Tree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), TEXT("CallbackCanvas"));
        if (!TestNotNull(Label + TEXT("fixture parent"), Parent) || !TestNotNull(Label + TEXT("fixture replacement"), Replacement)) return false;
        // Keep both canvases alive even while one is unreachable from RootWidget.
        Parent->AddToRoot();
        Replacement->AddToRoot();
        ON_SCOPE_EXIT { Replacement->RemoveFromRoot(); Parent->RemoveFromRoot(); };
        Tree->RootWidget = Parent;
        TArray<UWidget*> Before;
        Tree->GetAllWidgets(Before);
        if (!TestEqual(Label + TEXT("fixture has one reachable widget"), Before.Num(), 1) ||
            !TestTrue(Label + TEXT("fixture parent reachable"), Before.Contains(Parent))) return false;

        UTextBlock* ExistingChild = nullptr;
        UCanvasPanelSlot* ExistingSlot = nullptr;
        TArray<TSharedPtr<FJsonValue>> ExpectedChildren;
        if (Case == 8)
        {
            ExistingChild = Tree->ConstructWidget<UTextBlock>(UTextBlock::StaticClass(), TEXT("ExistingChild"));
            ExistingChild->SetText(FText::FromString(TEXT("Keep existing text")));
            ExistingSlot = Parent->AddChildToCanvas(ExistingChild);
            if (!TestNotNull(Label + TEXT("existing slot"), ExistingSlot)) return false;
            ExistingSlot->SetPosition(FVector2D(3, 4));
            ExistingSlot->SetSize(FVector2D(50, 60));
            ExpectedChildren.Add(MakeShared<FJsonValueString>(ExistingChild->GetPathName()));
        }
        UEdGraph* RivalGraph = Case == 9 ? FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("OtherGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass()) : nullptr;
        if (Case == 9 && !TestNotNull(Label + TEXT("precreated independent graph"), RivalGraph)) return false;
        if (RivalGraph) RivalGraph->AddToRoot();
        ON_SCOPE_EXIT { if (RivalGraph) RivalGraph->RemoveFromRoot(); };
        bool CallbackRenameSucceeded = false;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("widget_add"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("parent_path"), Parent->GetPathName());
        Op->SetStringField(TEXT("expected_parent_class"), TEXT("/Script/UMG.CanvasPanel"));
        Op->SetArrayField(TEXT("expected_children"), ExpectedChildren);
        Op->SetStringField(TEXT("name"), TEXT("RequestedChild"));
        Op->SetStringField(TEXT("widget_class"), Case == 7 ? TEXT("SpinBox") : Case == 8 ? TEXT("Button") : TEXT("TextBlock"));
        Op->SetBoolField(TEXT("is_variable"), (Case == 7 || Case == 8));
        Op->SetStringField(TEXT("text"), (Case == 7 || Case == 8) ? TEXT("") : TEXT("Requested text"));
        Op->SetNumberField(TEXT("spin_value"), Case == 7 ? 7.5 : 0);
        Op->SetNumberField(TEXT("x"), 17);
        Op->SetNumberField(TEXT("y"), 23);
        Op->SetNumberField(TEXT("width"), 120);
        Op->SetNumberField(TEXT("height"), 30);
        UObject* Target = Case == 1 ? static_cast<UObject*>(BP) : Case == 2 ? static_cast<UObject*>(Tree) : Case == 3 ? static_cast<UObject*>(Parent) : nullptr;
        bool Fired = false;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            const bool IsNewWidget = Case == 4 && Object->GetOuter() == Tree && Object->GetFName() == FName(TEXT("RequestedChild")) && Object->IsA<UTextBlock>();
            UCanvasPanelSlot* ModifiedSlot = Case == 5 ? Cast<UCanvasPanelSlot>(Object) : nullptr;
            const bool IsNewSlot = ModifiedSlot && ModifiedSlot->Parent == Parent && ModifiedSlot->Content && ModifiedSlot->Content->GetFName() == FName(TEXT("RequestedChild"));
            if (Fired || (Object != Target && !IsNewWidget && !IsNewSlot)) return;
            Fired = true;
            // No allocation, destruction or recursive Modify: only change reachability.
            Tree->RootWidget = Replacement;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if ((Case != 6 && Case != 9) || Object != BP || Fired) return;
            Fired = true;
            if (Case == 9)
            {
                // Structural skeleton compilation has finished before this notification.
                // Keep the empty graph outside FunctionGraphs until now, so no compiler
                // sees an empty function or the competing requested name in this call.
                CallbackRenameSucceeded = RivalGraph->Rename(TEXT("RequestedChild"), nullptr, REN_DontCreateRedirectors | REN_NonTransactional);
                BP->FunctionGraphs.Add(RivalGraph);
            }
            else Tree->RootWidget = Replacement;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        // Enable only the three outer notifications, never clear suppression in a callback.
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Tree);
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Parent);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        TestTrue(Label + TEXT("attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        if (Case == 0 || (Case == 7 || Case == 8))
        {
            TestTrue(Label + TEXT("add accepted"), Accepted);
            TestTrue(Label + TEXT("no error"), Error.IsEmpty());
            TestFalse(Label + TEXT("no callback"), Fired);
            TestTrue(Label + TEXT("root unchanged"), Tree->RootWidget == Parent);
            TestEqual(Label + TEXT("one child added"), Parent->GetChildrenCount(), Case == 8 ? 2 : 1);
            UWidget* Child = Parent->GetChildAt(Case == 8 ? 1 : 0);
            if (!TestNotNull(Label + TEXT("widget added"), Child)) return false;
            TestEqual(Label + TEXT("literal child name"), Child->GetName(), FString(TEXT("RequestedChild")));
            TestEqual(Label + TEXT("variable flag"), bool(Child->bIsVariable), (Case == 7 || Case == 8));
            if (Case == 0)
            {
                UTextBlock* Text = Cast<UTextBlock>(Child);
                if (!TestNotNull(Label + TEXT("TextBlock class"), Text)) return false;
                TestEqual(Label + TEXT("literal text"), Text->GetText().ToString(), FString(TEXT("Requested text")));
            }
            if (Case == 7)
            {
                USpinBox* Spin = Cast<USpinBox>(Child);
                if (!TestNotNull(Label + TEXT("SpinBox class"), Spin)) return false;
                TestEqual(Label + TEXT("literal spin value"), Spin->GetValue(), 7.5f);
            }
            if (Case == 8)
            {
                TestTrue(Label + TEXT("Button class"), Child->GetClass() == UButton::StaticClass());
                TestTrue(Label + TEXT("existing child order retained"), Parent->GetChildAt(0) == ExistingChild);
                TestTrue(Label + TEXT("existing slot retained"), ExistingChild->Slot == ExistingSlot);
                TestEqual(Label + TEXT("existing text retained"), ExistingChild->GetText().ToString(), FString(TEXT("Keep existing text")));
                TestTrue(Label + TEXT("existing position retained"), ExistingSlot->GetPosition() == FVector2D(3, 4));
                TestTrue(Label + TEXT("existing size retained"), ExistingSlot->GetSize() == FVector2D(50, 60));
            }
            TestTrue(Label + TEXT("child belongs to tree"), Child->GetOuter() == Tree);
            UCanvasPanelSlot* Slot = Cast<UCanvasPanelSlot>(Child->Slot);
            if (!TestNotNull(Label + TEXT("canvas slot added"), Slot)) return false;
            TestTrue(Label + TEXT("literal position"), Slot->GetPosition() == FVector2D(17, 23));
            TestTrue(Label + TEXT("literal size"), Slot->GetSize() == FVector2D(120, 30));
            continue;
        }
        if (Case == 9)
        {
            TestTrue(Label + TEXT("post callback fired"), Fired);
            TestTrue(Label + TEXT("callback Rename succeeded"), CallbackRenameSucceeded);
            TestFalse(Label + TEXT("post name conflict rejected"), Accepted);
            TestTrue(Label + TEXT("post conflict error reported"), !Error.IsEmpty());
            TestTrue(Label + TEXT("callback graph remains member"), BP->FunctionGraphs.Contains(RivalGraph));
            TestEqual(Label + TEXT("callback graph name preserved"), RivalGraph->GetName(), FString(TEXT("RequestedChild")));
            TestTrue(Label + TEXT("root unchanged"), Tree->RootWidget == Parent);
            TestEqual(Label + TEXT("already added child retained"), Parent->GetChildrenCount(), 1);
            UWidget* Child = Parent->GetChildAt(0);
            if (!TestNotNull(Label + TEXT("already added widget retained"), Child)) return false;
            TestEqual(Label + TEXT("already added widget name"), Child->GetName(), FString(TEXT("RequestedChild")));
            continue;
        }
        TestTrue(Label + TEXT("callback fired"), Fired);
        TestFalse(Label + TEXT("unreachable parent rejected"), Accepted);
        TestTrue(Label + TEXT("conflict error reported"), !Error.IsEmpty());
        TestTrue(Label + TEXT("original parent still alive"), IsValid(Parent));
        TestTrue(Label + TEXT("original tree retained"), BP->WidgetTree == Tree);
        TestTrue(Label + TEXT("callback root preserved"), Tree->RootWidget == Replacement);
        TArray<UWidget*> After;
        Tree->GetAllWidgets(After);
        TestEqual(Label + TEXT("only callback root reachable"), After.Num(), 1);
        TestTrue(Label + TEXT("callback root reachable"), After.Contains(Replacement));
        TestFalse(Label + TEXT("old parent remains unreachable"), After.Contains(Parent));
        TestEqual(Label + TEXT("callback canvas remains empty"), Replacement->GetChildrenCount(), 0);
        if (Case <= 4) TestEqual(Label + TEXT("no child added to old parent"), Parent->GetChildrenCount(), 0);
        if (Case <= 3) TestTrue(Label + TEXT("target child not constructed"), FindObject<UObject>(Tree, TEXT("RequestedChild")) == nullptr);
        if (Case == 4)
            TestNotNull(Label + TEXT("constructed widget retained after callback"), FindObject<UTextBlock>(Tree, TEXT("RequestedChild")));
        if (Case == 5)
        {
            TestEqual(Label + TEXT("child already attached before slot notification"), Parent->GetChildrenCount(), 1);
            UWidget* Child = Parent->GetChildAt(0);
            if (!TestNotNull(Label + TEXT("attached child retained"), Child)) return false;
            TestEqual(Label + TEXT("attached requested child"), Child->GetName(), FString(TEXT("RequestedChild")));
            UCanvasPanelSlot* Slot = Cast<UCanvasPanelSlot>(Child->Slot);
            if (!TestNotNull(Label + TEXT("attached slot retained"), Slot)) return false;
            // UE4.27 CanvasPanelSlot constructor uses offsets (0,0,100,30).
            TestTrue(Label + TEXT("position not written after conflict"), Slot->GetPosition() == FVector2D(0, 0));
            TestTrue(Label + TEXT("size not written after conflict"), Slot->GetSize() == FVector2D(100, 30));
        }
        // Post-notification rejection reports an already-mutated operation, not rollback.
    }
    return true;
}
#endif
