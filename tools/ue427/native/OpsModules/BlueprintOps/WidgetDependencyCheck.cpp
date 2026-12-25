#include "WidgetDependencyCheck.h"
#include "WidgetTreeInventory.h"
#include "WidgetBlueprint.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Components/Widget.h"

namespace
{
bool Ready(UObject* Object) { return IsValid(Object) && !Object->HasAnyFlags(RF_NeedLoad | RF_NeedPostLoad | RF_NeedPostLoadSubobjects); }
}

bool GetWidgetNamedSlots(UClass* Class, TArray<FName>& Slots, int32* SharedWork)
{
    int32 LocalWork = 0; int32& Work = SharedWork ? *SharedWork : LocalWork;
    Slots.Reset(); UWidgetBlueprintGeneratedClass* Root = Cast<UWidgetBlueprintGeneratedClass>(Class); if (!Ready(Root)) return false;
    UWidgetBlueprintGeneratedClass* Selected = Root; TSet<UClass*> Seen;
    for (UWidgetBlueprintGeneratedClass* Current = Root; Current;)
    {
        if (++Work > 2048 || !Ready(Current) || Seen.Contains(Current) || Seen.Num() >= 64) return false; Seen.Add(Current);
        UWidgetBlueprint* Asset = Cast<UWidgetBlueprint>(Current->ClassGeneratedBy); if (!Ready(Asset) || Asset->GeneratedClass.Get() != Current) return false;
        UWidgetTree* Tree = Current->GetWidgetTreeArchetype(); if (Tree && (!Ready(Tree) || Tree->GetOuter() != Current)) return false;
        if (Tree && Tree->RootWidget) { if (!Ready(Tree->RootWidget) || Tree->RootWidget->GetOuter() != Tree) return false; Selected = Current; break; }
        UClass* Super = Current->GetSuperClass(); if (!Ready(Super)) return false;
        UWidgetBlueprintGeneratedClass* Next = Cast<UWidgetBlueprintGeneratedClass>(Super); if (!Next) { if (Super != UUserWidget::StaticClass()) return false; Selected = Root; break; } Current = Next;
    }
    if (Selected->NamedSlots.Num() > 1024) return false; TSet<FName> Unique;
    for (FName Name : Selected->NamedSlots) { if (++Work > 2048 || Name.IsNone() || Unique.Contains(Name)) return false; Unique.Add(Name); Slots.Add(Name); }
    return true;
}

EWidgetDependencyResult CheckWidgetDependencies(UWidgetBlueprint* Target, UClass* Candidate, int32 WorkLimit)
{
    if (!Ready(Target) || !Ready(Target->GeneratedClass.Get()) || !Ready(Candidate) || WorkLimit < 1 || WorkLimit > 4096) return EWidgetDependencyResult::Unknown;
    FWidgetInventoryBudget Budget; Budget.Limit = WorkLimit;
    auto Consume = [&]() { return ++Budget.Work <= Budget.Limit; };
    struct FFrame { UClass* Class = nullptr; TArray<UClass*> Dependencies; int32 Next = 0; bool bExpanded = false; };
    TArray<FFrame> Stack; FFrame First; First.Class = Candidate; Stack.Add(MoveTemp(First));
    TMap<UClass*, uint8> State;
    while (Stack.Num())
    {
        FFrame& Frame = Stack.Last(); UClass* Class = Frame.Class;
        if (!Frame.bExpanded)
        {
            if (!Consume()) return EWidgetDependencyResult::Budget;
            if (!Ready(Class)) return EWidgetDependencyResult::Unknown;
            if (Class == Target->GeneratedClass.Get() || Class->ClassGeneratedBy == Target) return EWidgetDependencyResult::Cycle;
            if (const uint8* Existing = State.Find(Class)) { if (*Existing == 1) return EWidgetDependencyResult::Cycle; Stack.Pop(false); continue; }
            State.Add(Class, 1); Frame.bExpanded = true;
            if (Class == UUserWidget::StaticClass()) continue;
            UWidgetBlueprintGeneratedClass* Generated = Cast<UWidgetBlueprintGeneratedClass>(Class);
            UWidgetBlueprint* Asset = Generated ? Cast<UWidgetBlueprint>(Generated->ClassGeneratedBy) : nullptr;
            if (!Ready(Generated) || !Ready(Asset) || Asset->GeneratedClass.Get() != Generated || !Ready(Asset->WidgetTree) || Asset->WidgetTree->GetOuter() != Asset) return EWidgetDependencyResult::Unknown;
            UClass* Super = Class->GetSuperClass(); if (!IsValid(Super)) return EWidgetDependencyResult::Unknown;
            if (!Consume()) return EWidgetDependencyResult::Budget; Frame.Dependencies.Add(Super);
            UWidgetTree* CompiledTree = Generated->GetWidgetTreeArchetype();
            if (CompiledTree && (!Ready(CompiledTree) || CompiledTree->GetOuter() != Generated)) return EWidgetDependencyResult::Unknown;
            UWidgetTree* Trees[] = { Asset->WidgetTree, CompiledTree };
            for (int32 TreeIndex = 0; TreeIndex < 2; ++TreeIndex)
            {
                UWidgetTree* Tree = Trees[TreeIndex]; if (!Tree || (TreeIndex && Tree == Trees[0])) continue;
                const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree, &Budget);
                if (!Inventory.bComplete) return Inventory.bBudgetExhausted ? EWidgetDependencyResult::Budget : EWidgetDependencyResult::Unknown;
                for (const FWidgetTreeEntry& Entry : Inventory.Entries)
                {
                    if (!Consume()) return EWidgetDependencyResult::Budget;
                    UWidget* Widget = Entry.Widget.Get(); if (!Ready(Widget)) return EWidgetDependencyResult::Unknown;
                    if (UUserWidget* Nested = Cast<UUserWidget>(Widget)) { UClass* NestedClass = Nested->GetClass(); if (!IsValid(NestedClass)) return EWidgetDependencyResult::Unknown; Frame.Dependencies.Add(NestedClass); }
                }
            }
        }
        if (Frame.Next >= Frame.Dependencies.Num()) { State[Class] = 2; Stack.Pop(false); continue; }
        UClass* Next = Frame.Dependencies[Frame.Next++];
        if (!Consume()) return EWidgetDependencyResult::Budget;
        if (const uint8* Existing = State.Find(Next)) { if (*Existing == 1) return EWidgetDependencyResult::Cycle; continue; }
        FFrame Child; Child.Class = Next; Stack.Add(MoveTemp(Child));
    }
    return EWidgetDependencyResult::Safe;
}
