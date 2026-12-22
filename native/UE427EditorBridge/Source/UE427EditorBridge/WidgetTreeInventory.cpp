#include "WidgetTreeInventory.h"
#include "Blueprint/WidgetTree.h"
#include "Components/NamedSlotInterface.h"
#include "Blueprint/UserWidget.h"
#include "UObject/UnrealType.h"
#include "Components/PanelSlot.h"
#include "Components/PanelWidget.h"
#include "Components/Widget.h"

FWidgetTreeInventory CollectWidgetTree(UWidgetTree* Tree, FWidgetInventoryBudget* SharedBudget)
{
    FWidgetTreeInventory Result;
    if (!IsValid(Tree)) { Result.bComplete = false; Result.bInvalid = true; return Result; }
    if (!Tree->RootWidget) return Result;
    const TWeakObjectPtr<UWidgetTree> TreeIdentity(Tree);
    const TWeakObjectPtr<UWidget> RootIdentity(Tree->RootWidget);
    TArray<FWidgetTreeEntry> Pending; FWidgetTreeEntry Root; Root.Widget = Tree->RootWidget; Pending.Add(Root);
    TMap<UWidget*, UWidget*> Owners; Owners.Add(Tree->RootWidget, nullptr); int32 Work = 0;
    auto Invalid = [&]() { Result.bComplete = false; Result.bInvalid = true; };
    auto Consume = [&]() { ++Work; if (SharedBudget) ++SharedBudget->Work; if (Work <= 2048 && (!SharedBudget || SharedBudget->Work <= SharedBudget->Limit)) return true; Result.bComplete = false; Result.bBudgetExhausted = true; return false; };
    auto Enqueue = [&](UWidget* Widget, UWidget* Parent, FName NamedSlot, int32 PanelIndex) {
        if (!Consume()) return;
        if (TreeIdentity.Get() != Tree || !IsValid(Widget) || Widget->GetOuter() != Tree) { Invalid(); return; }
        for (UWidget* Ancestor = Parent; Ancestor;)
        {
            if (!Consume()) return;
            if (Ancestor == Widget) { Result.bComplete = false; Result.bCycle = true; return; }
            UWidget** Next = Owners.Find(Ancestor);
            if (!Next) { Invalid(); return; }
            Ancestor = *Next;
        }
        FWidgetTreeEntry Edge; Edge.Widget = Widget; Edge.Parent = Parent; Edge.NamedSlot = NamedSlot; Edge.PanelIndex = PanelIndex; Result.Edges.Add(Edge);
        if (UWidget** Existing = Owners.Find(Widget))
        {
            if (*Existing == Parent) ++Result.SharedEdges;
            else { Result.bComplete = false; Result.bOwnershipConflict = true; }
            return;
        }
        if (Owners.Num() >= 1024) { Result.bComplete = false; Result.bBudgetExhausted = true; return; }
        Owners.Add(Widget, Parent); FWidgetTreeEntry Entry; Entry.Widget = Widget; Entry.Parent = Parent; Entry.NamedSlot = NamedSlot; Entry.PanelIndex = PanelIndex; Pending.Add(Entry);
    };
    while (Pending.Num() && !Result.bBudgetExhausted)
    {
        const FWidgetTreeEntry Entry = Pending.Pop(false); UWidget* Widget = Entry.Widget.Get();
        if (TreeIdentity.Get() != Tree || Tree->RootWidget != RootIdentity.Get()) { Invalid(); break; }
        if (!IsValid(Widget) || Widget->GetOuter() != Tree) { Invalid(); continue; }
        Result.Entries.Add(Entry);
        if (!Entry.Parent.IsValid() && Widget->Slot) Invalid();
        if (UUserWidget* UserWidget = Cast<UUserWidget>(Widget))
        {
            FArrayProperty* Bindings = FindFProperty<FArrayProperty>(UUserWidget::StaticClass(), TEXT("NamedSlotBindings"));
            FStructProperty* BindingType = Bindings ? CastField<FStructProperty>(Bindings->Inner) : nullptr;
            FNameProperty* NameProperty = BindingType ? FindFProperty<FNameProperty>(BindingType->Struct, TEXT("Name")) : nullptr;
            FObjectPropertyBase* ContentProperty = BindingType ? FindFProperty<FObjectPropertyBase>(BindingType->Struct, TEXT("Content")) : nullptr;
            if (!Bindings || !BindingType || !NameProperty || !ContentProperty || !ContentProperty->PropertyClass->IsChildOf(UWidget::StaticClass())) { Invalid(); break; }
            FScriptArrayHelper Values(Bindings, Bindings->ContainerPtrToValuePtr<void>(UserWidget)); TSet<FName> Names;
            if (Values.Num() > 2048 - Work) { Result.bComplete = false; Result.bBudgetExhausted = true; break; }
            for (int32 Index = 0; Index < Values.Num(); ++Index)
            {
                if (!Consume()) break;
                const void* Binding = Values.GetRawPtr(Index);
                const FName Name = NameProperty->GetPropertyValue_InContainer(Binding);
                UWidget* Content = Cast<UWidget>(ContentProperty->GetObjectPropertyValue_InContainer(Binding));
                if (Name.IsNone() || Names.Contains(Name) || !IsValid(Content)) { Invalid(); continue; }
                Names.Add(Name);
                if (Content->Slot && !IsValid(Content->Slot)) { Invalid(); continue; }
                Enqueue(Content, Widget, Name, INDEX_NONE);
            }
        }
        else if (Cast<INamedSlotInterface>(Widget)) { Result.bComplete = false; Result.bUnsupportedNamedHost = true; }
        if (TreeIdentity.Get() != Tree || !Entry.Widget.IsValid() || Entry.Widget.Get() != Widget || Widget->GetOuter() != Tree) { Invalid(); break; }
        if (UPanelWidget* Panel = Cast<UPanelWidget>(Widget))
        {
            const TArray<UPanelSlot*>& Slots = Panel->GetSlots();
            if (Slots.Num() > 2048 - Work) { Result.bComplete = false; Result.bBudgetExhausted = true; break; }
            for (int32 Index = 0; Index < Slots.Num(); ++Index)
            {
                UPanelSlot* Slot = Slots[Index];
                if (!IsValid(Slot) || Slot->GetOuter() != Panel || Slot->Parent != Panel || !IsValid(Slot->Content) || Slot->Content->Slot != Slot) { if (!Consume()) break; Invalid(); continue; }
                Enqueue(Slot->Content, Widget, NAME_None, Index);
                if (Result.bBudgetExhausted) break;
            }
        }
    }
    if (TreeIdentity.Get() != Tree || Tree->RootWidget != RootIdentity.Get()) Invalid();
    return Result;
}
