#include "BlueprintBatchInternal.h"
#include "BlueprintAssetResolver.h"
#include "WidgetTreeInventory.h"
#include "WidgetDependencyCheck.h"
#include "WidgetSlotPadding.h"
#include "WidgetBlueprint.h"
#include "Animation/WidgetAnimation.h"
#include "MovieScene.h"
#include "BlueprintGraphInventory.h"
#include "K2Node_Variable.h"
#include "K2Node_ComponentBoundEvent.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Widget.h"
#include "Components/PanelWidget.h"
#include "Components/PanelSlot.h"
#include "Components/NamedSlot.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"

namespace BlueprintBatchImplementation
{
namespace
{
bool FailWidget(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool CheckNestedWidget(UWidgetBlueprint* Target, UClass* Class, FString& Error)
{
    if (!Class->IsChildOf(UUserWidget::StaticClass())) return true;
    const EWidgetDependencyResult Result = CheckWidgetDependencies(Target, Class);
    return Result == EWidgetDependencyResult::Safe || FailWidget(Error, Result == EWidgetDependencyResult::Cycle ? TEXT("widget_circular_reference") : Result == EWidgetDependencyResult::Budget ? TEXT("widget_dependency_budget") : TEXT("widget_dependency_unknown"));
}
UWidgetBlueprint* WidgetBlueprint(const FBatchContext& Context) { return Cast<UWidgetBlueprint>(Context.Blueprint()); }
UWidget* SelectWidget(const FBatchContext& Context, UWidgetTree* Tree, const FWidgetTreeInventory& Inventory, const FBatchSelector& Selector)
{
    FString Value = Selector.Value; bool bPath = Selector.Kind == FBatchSelector::EKind::Path;
    if (Selector.Kind == FBatchSelector::EKind::Ref) { const FStableIdentity* Identity = Context.Completed.Find(Value); if (!Identity || Identity->Kind != TEXT("widget")) return nullptr; Value = Identity->Guid; bPath = true; }
    if (Selector.Kind == FBatchSelector::EKind::Guid || !Inventory.bComplete) return nullptr;
    UWidget* Found = nullptr;
    for (const FWidgetTreeEntry& Entry : Inventory.Entries) { UWidget* Widget = Entry.Widget.Get(); if (!IsValid(Widget) || Widget->GetOuter() != Tree) return nullptr; if ((bPath ? Widget->GetPathName() : Widget->GetName()) == Value) { if (Found) return nullptr; Found = Widget; } }
    return Found;
}
bool Stable(const FBatchContext& Context, const TWeakObjectPtr<UWidgetTree>& Tree, const TWeakObjectPtr<UPanelWidget>& Panel, const TArray<TWeakObjectPtr<UWidget>>& Children, const TWeakObjectPtr<UWidget>& Root)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* T = Tree.Get();
    if (!BP || !T || (!Root.IsExplicitlyNull() && !Root.IsValid()) || (!Panel.IsExplicitlyNull() && !Panel.IsValid()) || BP->WidgetTree != T || T->RootWidget != Root.Get() || !CollectWidgetTree(T).bComplete) return false;
    UPanelWidget* P = Panel.Get(); if (!P) return Children.Num() == 0;
    if (P->GetOuter() != T || P->GetChildrenCount() != Children.Num()) return false;
    for (int32 I = 0; I < Children.Num(); ++I) if (!Children[I].IsValid() || P->GetChildAt(I) != Children[I].Get()) return false;
    return true;
}
}
bool WidgetAdd(FBatchContext& Context, const FBatchWidgetAdd& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree); if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UPanelWidget* Parent = Data.bHasParent ? Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.Parent)) : nullptr;
    if ((Data.bHasParent && (!Parent || !Parent->CanAddMoreChildren() || Data.Index > Parent->GetChildrenCount())) || (!Data.bHasParent && Tree->RootWidget)) return FailWidget(Error, TEXT("widget_placement_invalid"));
    FKismetNameValidator Validator(BP);
    if (Validator.IsValid(Data.Name) != EValidatorResult::Ok || FindObjectFast<UObject>(Tree, FName(*Data.Name))) return FailWidget(Error, TEXT("widget_name_unavailable"));
    TWeakObjectPtr<UWidgetTree> TreeIdentity(Tree); TWeakObjectPtr<UPanelWidget> ParentIdentity(Parent); TWeakObjectPtr<UWidget> RootIdentity(Tree->RootWidget); TArray<TWeakObjectPtr<UWidget>> Children;
    if (Parent) for (int32 I = 0; I < Parent->GetChildrenCount(); ++I) Children.Add(Parent->GetChildAt(I));
    const FBlueprintAssetResolution ClassResolution = ResolveBlueprintAsset(Data.ClassPath, EBlueprintAssetKind::Class); Result.bDependencyLoadAttempted |= ClassResolution.bLoadAttempted;
    UClass* WidgetClass = Cast<UClass>(ClassResolution.Object.Get());
    if (!WidgetClass) { Error = ClassResolution.Error; return false; }
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity)) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!WidgetClass->IsChildOf(UWidget::StaticClass()) || WidgetClass->HasAnyClassFlags(CLASS_Abstract | CLASS_Deprecated | CLASS_NewerVersionExists)) return FailWidget(Error, TEXT("widget_class_not_allowed"));
    TWeakObjectPtr<UClass> ClassIdentity(WidgetClass); BP = WidgetBlueprint(Context);
    if (!BP || !CheckNestedWidget(BP, WidgetClass, Error)) return false;
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !ClassIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    Result.bMutationAttempted = true; BP->SetFlags(RF_Transactional); BP->Modify();
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity)) return FailWidget(Error, TEXT("widget_context_changed"));
    Tree = TreeIdentity.Get(); Tree->SetFlags(RF_Transactional); Tree->Modify();
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity)) return FailWidget(Error, TEXT("widget_context_changed"));
    if (ParentIdentity.IsValid()) { ParentIdentity->SetFlags(RF_Transactional); ParentIdentity->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity)) return FailWidget(Error, TEXT("widget_context_changed")); }
    BP = WidgetBlueprint(Context); Tree = TreeIdentity.Get(); WidgetClass = ClassIdentity.Get();
    if (!BP || !Tree || !WidgetClass || WidgetClass->GetPathName() != Data.ClassPath || FindObjectFast<UObject>(Tree, FName(*Data.Name))) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!CheckNestedWidget(BP, WidgetClass, Error)) return false;
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !ClassIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    UWidget* Widget = Tree->ConstructWidget<UWidget>(WidgetClass, FName(*Data.Name)); TWeakObjectPtr<UWidget> WidgetIdentity(Widget); Widget = nullptr; Tree = nullptr;
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity)) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!WidgetIdentity.IsValid() || WidgetIdentity->GetOuter() != TreeIdentity.Get() || WidgetIdentity->GetName() != Data.Name) return FailWidget(Error, TEXT("widget_construction_failed"));
    WidgetIdentity->SetFlags(RF_Transactional); WidgetIdentity->Modify();
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid() || WidgetIdentity->GetOuter() != TreeIdentity.Get()) return FailWidget(Error, TEXT("widget_context_changed"));
    WidgetIdentity->OnCreationFromPalette();
    if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid() || !ClassIdentity.IsValid() || WidgetIdentity->GetOuter() != TreeIdentity.Get() || WidgetIdentity->GetClass() != ClassIdentity.Get() || WidgetIdentity->GetName() != Data.Name || WidgetIdentity->Slot) return FailWidget(Error, TEXT("widget_context_changed"));
    if (Data.bHasParent) {
        Parent = ParentIdentity.Get(); Widget = WidgetIdentity.Get(); if (!Parent || !Widget || !Parent->CanAddMoreChildren()) return FailWidget(Error, TEXT("widget_context_changed"));
        UPanelSlot* Slot = Parent->AddChild(Widget); TWeakObjectPtr<UPanelSlot> SlotIdentity(Slot);
        if (!SlotIdentity.IsValid() || !ParentIdentity.IsValid() || !WidgetIdentity.IsValid() || WidgetIdentity->Slot != SlotIdentity.Get() || SlotIdentity->Parent != ParentIdentity.Get() || ParentIdentity->GetChildrenCount() != Children.Num() + 1 || ParentIdentity->GetChildAt(Children.Num()) != WidgetIdentity.Get() || Data.Index > Children.Num()) return FailWidget(Error, TEXT("widget_add_failed"));
        BP = WidgetBlueprint(Context); if (!BP || BP->WidgetTree != TreeIdentity.Get() || TreeIdentity->RootWidget != RootIdentity.Get() || SlotIdentity->GetOuter() != ParentIdentity.Get() || WidgetIdentity->GetOuter() != TreeIdentity.Get() || !CollectWidgetTree(TreeIdentity.Get()).bComplete) return FailWidget(Error, TEXT("widget_context_changed"));
        for (int32 I = 0; I < Children.Num(); ++I) if (!Children[I].IsValid() || ParentIdentity->GetChildAt(I) != Children[I].Get()) return FailWidget(Error, TEXT("widget_context_changed"));
        if (Data.Index < Children.Num()) { ParentIdentity->ShiftChild(Data.Index, WidgetIdentity.Get()); }
        if (!ParentIdentity.IsValid() || !WidgetIdentity.IsValid() || ParentIdentity->GetChildAt(Data.Index) != WidgetIdentity.Get() || WidgetIdentity->GetParent() != ParentIdentity.Get()) return FailWidget(Error, TEXT("widget_placement_changed"));
    } else { TreeIdentity->RootWidget = WidgetIdentity.Get(); }
    const FString Path = WidgetIdentity->GetPathName(); BP = WidgetBlueprint(Context); if (!BP || BP->WidgetTree != TreeIdentity.Get() || !CollectWidgetTree(TreeIdentity.Get()).bComplete) return FailWidget(Error, TEXT("widget_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
    BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr; Widget = Tree ? FindObject<UWidget>(nullptr, *Path) : nullptr;
    if (!BP || !Tree || !IsValid(Widget) || Widget->GetOuter() != Tree || !CollectWidgetTree(Tree).bComplete) return FailWidget(Error, TEXT("widget_identity_changed"));
    if (Data.bHasParent) { Inventory = CollectWidgetTree(Tree); Parent = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.Parent)); if (!Parent || Parent->GetChildAt(Data.Index) != Widget || Widget->GetParent() != Parent) return FailWidget(Error, TEXT("widget_placement_changed")); }
    else if (Tree->RootWidget != Widget) return FailWidget(Error, TEXT("widget_placement_changed"));
    Result.IdentityKind = TEXT("widget"); Result.Identity = Path; return true;
}
bool WidgetDetach(FBatchContext& Context, const FBatchWidgetDetach& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr; if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree); if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UWidget* Widget = SelectWidget(Context, Tree, Inventory, Data.Widget); UPanelWidget* Parent = Data.bHasParent ? Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.ExpectedParent)) : nullptr;
    if (!Widget || (Data.bHasParent ? (!Parent || Widget->GetParent() != Parent) : Tree->RootWidget != Widget)) return FailWidget(Error, TEXT("widget_parent_mismatch"));
    int32 Edges = 0; for (const FWidgetTreeEntry& Edge : Inventory.Edges) if (Edge.Widget.Get() == Widget) { ++Edges; if (!Edge.NamedSlot.IsNone()) return FailWidget(Error, TEXT("widget_parent_ambiguous")); }
    if ((Data.bHasParent && Edges != 1) || (!Data.bHasParent && Edges != 0)) return FailWidget(Error, TEXT("widget_parent_ambiguous"));
    TWeakObjectPtr<UWidgetTree> TreeIdentity(Tree); TWeakObjectPtr<UWidget> WidgetIdentity(Widget), RootIdentity(Tree->RootWidget); TWeakObjectPtr<UPanelWidget> ParentIdentity(Parent); TArray<TWeakObjectPtr<UWidget>> Children;
    if (Parent) for (int32 I = 0; I < Parent->GetChildrenCount(); ++I) Children.Add(Parent->GetChildAt(I));
    Result.bMutationAttempted = true; BP->SetFlags(RF_Transactional); BP->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    TreeIdentity->SetFlags(RF_Transactional); TreeIdentity->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    if (ParentIdentity.IsValid()) { ParentIdentity->SetFlags(RF_Transactional); ParentIdentity->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed")); }
    WidgetIdentity->SetFlags(RF_Transactional); WidgetIdentity->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    const FString DetachedPath = WidgetIdentity->GetPathName();
    if (WidgetIdentity->Slot) { TWeakObjectPtr<UPanelSlot> SlotIdentity(WidgetIdentity->Slot); SlotIdentity->SetFlags(RF_Transactional); SlotIdentity->Modify(); if (!Stable(Context, TreeIdentity, ParentIdentity, Children, RootIdentity) || !WidgetIdentity.IsValid() || !SlotIdentity.IsValid() || WidgetIdentity->Slot != SlotIdentity.Get()) return FailWidget(Error, TEXT("widget_context_changed")); }
    if (!TreeIdentity->RemoveWidget(WidgetIdentity.Get())) return FailWidget(Error, TEXT("widget_detach_failed"));
    BP = WidgetBlueprint(Context); if (!BP || BP->WidgetTree != TreeIdentity.Get() || !CollectWidgetTree(TreeIdentity.Get()).bComplete) return FailWidget(Error, TEXT("widget_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP); BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr;
    if (!BP || !Tree) return FailWidget(Error, TEXT("widget_context_changed"));
    Inventory = CollectWidgetTree(Tree); if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_context_changed"));
    for (const FWidgetTreeEntry& Entry : Inventory.Entries) if (Entry.Widget.IsValid() && Entry.Widget->GetPathName() == DetachedPath) return FailWidget(Error, TEXT("widget_detach_changed"));
    return true;
}
namespace
{
bool FindInstanceSlot(UUserWidget* Host, FName Name, UWidget* Occupant, UNamedSlot*& Out)
{
    Out = nullptr; UWidgetTree* Tree = Host ? Host->WidgetTree : nullptr;
    if (!Tree) return !Occupant || !Occupant->Slot;
    if (!IsValid(Tree) || Tree->GetOuter() != Host || Tree->HasAnyFlags(RF_ArchetypeObject | RF_ClassDefaultObject)) return false;
    if (!Tree->RootWidget) return !Occupant || !Occupant->Slot;
    TArray<UWidget*> Pending; Pending.Add(Tree->RootWidget); TSet<UWidget*> Seen; int32 Work = 0;
    while (Pending.Num()) {
        UWidget* Widget = Pending.Pop(false);
        if (++Work > 2048 || !IsValid(Widget) || Widget->GetOuter() != Tree || Seen.Contains(Widget) || Seen.Num() >= 1024) return false;
        Seen.Add(Widget);
        if (Widget->GetFName() == Name) { if (Out || Widget->GetClass() != UNamedSlot::StaticClass() || Widget->HasAnyFlags(RF_ArchetypeObject | RF_ClassDefaultObject)) return false; Out = Cast<UNamedSlot>(Widget); }
        if (UPanelWidget* Panel = Cast<UPanelWidget>(Widget)) {
            const TArray<UPanelSlot*>& Children = Panel->GetSlots(); if (Children.Num() > 2048 - Work) return false;
            for (UPanelSlot* ChildSlot : Children) {
                if (++Work > 2048 || !IsValid(ChildSlot) || ChildSlot->GetOuter() != Panel || ChildSlot->Parent != Panel || !IsValid(ChildSlot->Content) || ChildSlot->Content->Slot != ChildSlot) return false;
                UWidget* Child = ChildSlot->Content;
                if (Child->GetOuter() == Tree) Pending.Add(Child);
                else if (Widget->GetFName() != Name || Child != Occupant) return false;
            }
        }
    }
    return Out && Out->GetChildrenCount() == (Occupant ? 1 : 0) && (!Occupant || (Out->GetChildAt(0) == Occupant && Occupant->GetParent() == Out));
}
bool WidgetSlotChange(FBatchContext& Context, const FBatchSelector& HostSelector, const FString& SlotName, const FBatchSelector* ExpectedSelector, const FBatchWidgetSlotAdd* Add, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
    if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UUserWidget* Host = Cast<UUserWidget>(SelectWidget(Context, Tree, Inventory, HostSelector));
    if (!Host) return FailWidget(Error, TEXT("widget_slot_host_unavailable"));
    const FName Slot(*SlotName); TArray<FName> Slots;
    if (Slot.IsNone() || !GetWidgetNamedSlots(Host->GetClass(), Slots) || !Slots.Contains(Slot)) return FailWidget(Error, TEXT("widget_slot_unavailable"));
    UWidget* Old = Host->GetContentForSlot(Slot);
    UWidget* Expected = ExpectedSelector ? SelectWidget(Context, Tree, Inventory, *ExpectedSelector) : nullptr;
    if ((ExpectedSelector && (!Expected || Expected != Old)) || (!ExpectedSelector && Old)) return FailWidget(Error, TEXT("widget_slot_content_mismatch"));
    if (Old) {
        int32 Edges = 0; for (const FWidgetTreeEntry& Edge : Inventory.Edges) if (Edge.Widget.Get() == Old) { ++Edges; if (Edge.Parent.Get() != Host || Edge.NamedSlot != Slot) return FailWidget(Error, TEXT("widget_slot_content_ambiguous")); }
        if (Edges != 1 || Old->GetOuter() != Tree) return FailWidget(Error, TEXT("widget_slot_content_ambiguous"));
    }
    UNamedSlot* Physical = nullptr; if (!FindInstanceSlot(Host, Slot, Old, Physical)) return FailWidget(Error, TEXT("widget_slot_physical_unsupported"));
    FArrayProperty* Bindings = FindFProperty<FArrayProperty>(UUserWidget::StaticClass(), TEXT("NamedSlotBindings"));
    FStructProperty* Type = Bindings ? CastField<FStructProperty>(Bindings->Inner) : nullptr;
    FNameProperty* Name = Type ? FindFProperty<FNameProperty>(Type->Struct, TEXT("Name")) : nullptr;
    FObjectPropertyBase* Content = Type ? FindFProperty<FObjectPropertyBase>(Type->Struct, TEXT("Content")) : nullptr;
    if (!Bindings || !Type || !Name || !Content || !Content->PropertyClass->IsChildOf(UWidget::StaticClass())) return FailWidget(Error, TEXT("widget_slot_schema_unknown"));
    TWeakObjectPtr<UWidgetTree> TreeId(Tree); TWeakObjectPtr<UUserWidget> HostId(Host); TWeakObjectPtr<UWidget> RootId(Tree->RootWidget), OldId(Old); TWeakObjectPtr<UClass> HostClass(Host->GetClass());
    TWeakObjectPtr<UNamedSlot> PhysicalId(Physical); TWeakObjectPtr<UWidgetTree> InnerTreeId(Host->WidgetTree);
    auto StableSlot = [&](UWidget* Occupant) {
        UWidgetBlueprint* Current = WidgetBlueprint(Context); UWidgetTree* T = TreeId.Get(); UUserWidget* H = HostId.Get();
        if (!Current || !T || !H || !HostClass.IsValid() || Current->WidgetTree != T || (!RootId.IsExplicitlyNull() && !RootId.IsValid()) || T->RootWidget != RootId.Get() || H->GetOuter() != T || H->GetClass() != HostClass.Get() || H->WidgetTree != InnerTreeId.Get() || (!InnerTreeId.IsExplicitlyNull() && !InnerTreeId.IsValid()) || (!PhysicalId.IsExplicitlyNull() && !PhysicalId.IsValid()) || (!OldId.IsExplicitlyNull() && !OldId.IsValid())) return false;
        const FWidgetTreeInventory CurrentInventory = CollectWidgetTree(T); TArray<FName> CurrentSlots;
        UNamedSlot* CurrentPhysical = nullptr;
        return CurrentInventory.bComplete && SelectWidget(Context, T, CurrentInventory, HostSelector) == H && GetWidgetNamedSlots(H->GetClass(), CurrentSlots) && CurrentSlots.Contains(Slot) && H->GetContentForSlot(Slot) == OldId.Get() && (!OldId.IsValid() || OldId->GetOuter() == T) && FindInstanceSlot(H, Slot, Occupant, CurrentPhysical) && CurrentPhysical == PhysicalId.Get();
    };
    TWeakObjectPtr<UClass> WidgetClass;
    if (Add) {
        FKismetNameValidator Validator(BP);
        if (Validator.IsValid(Add->Name) != EValidatorResult::Ok || FindObjectFast<UObject>(Tree, FName(*Add->Name))) return FailWidget(Error, TEXT("widget_name_unavailable"));
        const FBlueprintAssetResolution Resolution = ResolveBlueprintAsset(Add->ClassPath, EBlueprintAssetKind::Class); Result.bDependencyLoadAttempted |= Resolution.bLoadAttempted;
        UClass* Class = Cast<UClass>(Resolution.Object.Get()); if (!Class) { Error = Resolution.Error; return false; }
        if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
        if (!Class->IsChildOf(UWidget::StaticClass()) || Class->HasAnyClassFlags(CLASS_Abstract | CLASS_Deprecated | CLASS_NewerVersionExists)) return FailWidget(Error, TEXT("widget_class_not_allowed"));
        WidgetClass = Class; BP = WidgetBlueprint(Context); if (!BP || !CheckNestedWidget(BP, Class, Error)) return false;
        if (!StableSlot(OldId.Get()) || !WidgetClass.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
    }
    Result.bMutationAttempted = true; BP = WidgetBlueprint(Context); BP->SetFlags(RF_Transactional); BP->Modify(); if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
    TreeId->SetFlags(RF_Transactional); TreeId->Modify(); if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
    HostId->SetFlags(RF_Transactional); HostId->Modify(); if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
    if (PhysicalId.IsValid()) { PhysicalId->SetFlags(RF_Transactional); PhysicalId->Modify(); if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed")); }
    if (OldId.IsValid()) {
        OldId->SetFlags(RF_Transactional); OldId->Modify(); if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
        if (OldId->Slot) { TWeakObjectPtr<UPanelSlot> OldSlot(OldId->Slot); OldSlot->SetFlags(RF_Transactional); OldSlot->Modify(); if (!OldSlot.IsValid() || !OldId.IsValid() || OldId->Slot != OldSlot.Get() || !StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed")); }
    }
    TWeakObjectPtr<UWidget> NewId;
    if (Add) {
        UClass* Class = WidgetClass.Get(); BP = WidgetBlueprint(Context);
        if (!Class || Class->GetPathName() != Add->ClassPath || !BP || FindObjectFast<UObject>(TreeId.Get(), FName(*Add->Name))) return FailWidget(Error, TEXT("widget_context_changed"));
        if (!CheckNestedWidget(BP, Class, Error)) return false;
        if (!StableSlot(OldId.Get()) || !WidgetClass.IsValid()) return FailWidget(Error, TEXT("widget_context_changed"));
        UWidget* NewWidget = TreeId->ConstructWidget<UWidget>(Class, FName(*Add->Name)); NewId = NewWidget; NewWidget = nullptr;
        if (!StableSlot(OldId.Get())) return FailWidget(Error, TEXT("widget_context_changed"));
        if (!NewId.IsValid() || NewId->GetOuter() != TreeId.Get() || NewId->GetName() != Add->Name || NewId->Slot) return FailWidget(Error, TEXT("widget_construction_failed"));
        NewId->SetFlags(RF_Transactional); NewId->Modify();
        if (!StableSlot(OldId.Get()) || !NewId.IsValid() || NewId->GetOuter() != TreeId.Get() || NewId->Slot) return FailWidget(Error, TEXT("widget_context_changed"));
        NewId->OnCreationFromPalette();
        if (!StableSlot(OldId.Get()) || !NewId.IsValid() || !WidgetClass.IsValid() || NewId->GetOuter() != TreeId.Get() || NewId->GetClass() != WidgetClass.Get() || NewId->GetName() != Add->Name || NewId->Slot) return FailWidget(Error, TEXT("widget_context_changed"));
    }
    if (PhysicalId.IsValid() && OldId.IsValid()) {
        if (!PhysicalId->RemoveChild(OldId.Get())) return FailWidget(Error, TEXT("widget_slot_detach_failed"));
        if (!StableSlot(nullptr) || !OldId.IsValid() || OldId->Slot) return FailWidget(Error, TEXT("widget_context_changed"));
    }
    if (PhysicalId.IsValid() && NewId.IsValid()) {
        UPanelSlot* NewSlot = PhysicalId->AddChild(NewId.Get());
        if (!IsValid(NewSlot) || !NewId.IsValid() || NewId->Slot != NewSlot || !StableSlot(NewId.Get())) return FailWidget(Error, TEXT("widget_slot_attach_failed"));
    } else if (!StableSlot(nullptr)) return FailWidget(Error, TEXT("widget_context_changed"));
    FScriptArrayHelper Values(Bindings, Bindings->ContainerPtrToValuePtr<void>(HostId.Get())); int32 Index = INDEX_NONE;
    for (int32 I = 0; I < Values.Num(); ++I) if (Name->GetPropertyValue_InContainer(Values.GetRawPtr(I)) == Slot) { if (Index != INDEX_NONE) return FailWidget(Error, TEXT("widget_slot_content_ambiguous")); Index = I; }
    if ((Index == INDEX_NONE) != OldId.IsExplicitlyNull()) return FailWidget(Error, TEXT("widget_context_changed"));
    if (Add) { if (Index == INDEX_NONE) Index = Values.AddValue(); uint8* Entry = Values.GetRawPtr(Index); Name->SetPropertyValue_InContainer(Entry, Slot); Content->SetObjectPropertyValue_InContainer(Entry, NewId.Get()); }
    else Values.RemoveValues(Index);
    const FString NewPath = NewId.IsValid() ? NewId->GetPathName() : FString(); BP = WidgetBlueprint(Context);
    UNamedSlot* CurrentPhysical = nullptr;
    if (!BP || !HostId.IsValid() || HostId->GetContentForSlot(Slot) != NewId.Get() || !CollectWidgetTree(TreeId.Get()).bComplete || !FindInstanceSlot(HostId.Get(), Slot, NewId.Get(), CurrentPhysical) || CurrentPhysical != PhysicalId.Get()) return FailWidget(Error, TEXT("widget_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP); BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr;
    if (!Tree) return FailWidget(Error, TEXT("widget_context_changed"));
    Inventory = CollectWidgetTree(Tree); Host = Cast<UUserWidget>(SelectWidget(Context, Tree, Inventory, HostSelector));
    UWidget* Actual = Host ? Host->GetContentForSlot(Slot) : nullptr;
    if (!Inventory.bComplete || !Host || (Add ? (!Actual || Actual->GetPathName() != NewPath || Actual->GetOuter() != Tree) : Actual != nullptr)) return FailWidget(Error, TEXT("widget_slot_changed"));
    if (Add) { Result.IdentityKind = TEXT("widget"); Result.Identity = NewPath; }
    return true;
}
}
bool WidgetSlotAdd(FBatchContext& Context, const FBatchWidgetSlotAdd& Data, FOperationResult& Result, FString& Error)
{
    return WidgetSlotChange(Context, Data.Host, Data.Slot, Data.bHasExpectedContent ? &Data.ExpectedContent : nullptr, &Data, Result, Error);
}
bool WidgetSlotClear(FBatchContext& Context, const FBatchWidgetSlotClear& Data, FOperationResult& Result, FString& Error)
{
    return WidgetSlotChange(Context, Data.Host, Data.Slot, &Data.ExpectedContent, nullptr, Result, Error);
}
bool WidgetPadding(FBatchContext& Context, const FBatchWidgetPadding& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree); if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UWidget* Widget = SelectWidget(Context, Tree, Inventory, Data.Widget); UPanelWidget* Parent = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.ExpectedParent));
    UPanelSlot* Slot = Widget ? Widget->Slot : nullptr; FMargin Current;
    if (!Widget || !Parent || Widget->GetParent() != Parent || !IsValid(Slot) || Slot->GetOuter() != Parent || Slot->Parent != Parent || Slot->Content != Widget) return FailWidget(Error, TEXT("widget_padding_parent_mismatch"));
    int32 Edges = 0; for (const FWidgetTreeEntry& Edge : Inventory.Edges) if (Edge.Widget.Get() == Widget) { ++Edges; if (Edge.Parent.Get() != Parent || !Edge.NamedSlot.IsNone()) return FailWidget(Error, TEXT("widget_padding_parent_mismatch")); }
    if (Edges != 1 || !ReadWidgetPadding(Slot, Current)) return FailWidget(Error, TEXT("widget_padding_unsupported"));
    if (Current != Data.Expected) return FailWidget(Error, TEXT("widget_padding_expected_mismatch"));
    TWeakObjectPtr<UWidgetTree> TreeId(Tree); TWeakObjectPtr<UWidget> WidgetId(Widget); TWeakObjectPtr<UPanelWidget> ParentId(Parent); TWeakObjectPtr<UPanelSlot> SlotId(Slot);
    auto StablePadding = [&](const FMargin& Expected) {
        UWidgetBlueprint* CurrentBP = WidgetBlueprint(Context); UWidgetTree* CurrentTree = TreeId.Get(); UWidget* W = WidgetId.Get(); UPanelWidget* P = ParentId.Get(); UPanelSlot* S = SlotId.Get(); FMargin Value;
        if (!CurrentBP || !CurrentTree || CurrentBP->WidgetTree != CurrentTree || !W || !P || !S || W->GetParent() != P || W->Slot != S || S->GetOuter() != P || S->Parent != P || S->Content != W || !ReadWidgetPadding(S, Value) || Value != Expected) return false;
        const FWidgetTreeInventory Check = CollectWidgetTree(CurrentTree); return Check.bComplete && SelectWidget(Context, CurrentTree, Check, Data.Widget) == W && SelectWidget(Context, CurrentTree, Check, Data.ExpectedParent) == P;
    };
    FStructProperty* InitialProperty = WidgetPaddingProperty(SlotId.Get()); if (!InitialProperty || !SlotId->CanEditChange(InitialProperty)) return FailWidget(Error, TEXT("widget_padding_unsupported"));
    if (!StablePadding(Data.Expected)) return FailWidget(Error, TEXT("widget_context_changed"));
    Result.bMutationAttempted = true; BP->SetFlags(RF_Transactional); BP->Modify(); if (!StablePadding(Data.Expected)) return FailWidget(Error, TEXT("widget_context_changed"));
    SlotId->SetFlags(RF_Transactional); SlotId->Modify(); if (!StablePadding(Data.Expected)) return FailWidget(Error, TEXT("widget_context_changed"));
    FStructProperty* Property = WidgetPaddingProperty(SlotId.Get()); if (!Property) return FailWidget(Error, TEXT("widget_padding_unsupported"));
    static_cast<UObject*>(SlotId.Get())->PreEditChange(Property); if (!StablePadding(Data.Expected)) return FailWidget(Error, TEXT("widget_context_changed"));
    Property = WidgetPaddingProperty(SlotId.Get()); if (!Property) return FailWidget(Error, TEXT("widget_context_changed"));
    const bool Editable = SlotId->CanEditChange(Property);
    if (!StablePadding(Data.Expected)) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!Editable) return FailWidget(Error, TEXT("widget_padding_unsupported"));
    Property = WidgetPaddingProperty(SlotId.Get()); if (!Property) return FailWidget(Error, TEXT("widget_context_changed"));
    *Property->ContainerPtrToValuePtr<FMargin>(SlotId.Get()) = Data.Value;
    FPropertyChangedEvent Event(Property, EPropertyChangeType::ValueSet); SlotId->PostEditChangeProperty(Event); if (!StablePadding(Data.Value)) return FailWidget(Error, TEXT("widget_context_changed"));
    SlotId->SynchronizeProperties(); if (!StablePadding(Data.Value)) return FailWidget(Error, TEXT("widget_context_changed"));
    BP = WidgetBlueprint(Context); if (!BP) return FailWidget(Error, TEXT("widget_context_changed")); FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
    BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr; if (!Tree) return FailWidget(Error, TEXT("widget_context_changed"));
    Inventory = CollectWidgetTree(Tree); Widget = SelectWidget(Context, Tree, Inventory, Data.Widget); Parent = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.ExpectedParent));
    if (!Inventory.bComplete || !Widget || !Parent || Widget->GetParent() != Parent || !ReadWidgetPadding(Widget->Slot, Current) || Current != Data.Value) return FailWidget(Error, TEXT("widget_padding_changed"));
    return true;
}
bool WidgetMove(FBatchContext& Context, const FBatchWidgetMove& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree); if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UWidget* Widget = SelectWidget(Context, Tree, Inventory, Data.Widget);
    UPanelWidget* From = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.ExpectedParent));
    UPanelWidget* To = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.Parent));
    if (!Widget || !From || !To || Widget->GetParent() != From || !Widget->Slot || Widget->Slot->GetOuter() != From) return FailWidget(Error, TEXT("widget_move_parent_mismatch"));
    int32 MatchingEdges = 0; for (const FWidgetTreeEntry& Edge : Inventory.Edges) if (Edge.Widget.Get() == Widget) { ++MatchingEdges; if (Edge.Parent.Get() != From || !Edge.NamedSlot.IsNone()) return FailWidget(Error, TEXT("widget_move_parent_mismatch")); }
    if (MatchingEdges != 1) return FailWidget(Error, TEXT("widget_move_parent_mismatch"));
    TArray<UWidget*> Queue; TSet<UWidget*> Seen; TMultiMap<UWidget*, UWidget*> ChildrenByParent; Queue.Add(Widget);
    for (const FWidgetTreeEntry& Edge : Inventory.Edges) if (Edge.Parent.IsValid() && Edge.Widget.IsValid()) ChildrenByParent.Add(Edge.Parent.Get(), Edge.Widget.Get());
    while (Queue.Num()) { UWidget* Current = Queue.Pop(false); if (Current == To) return FailWidget(Error, TEXT("widget_move_cycle")); if (Seen.Contains(Current)) continue; Seen.Add(Current); TArray<UWidget*> Children; ChildrenByParent.MultiFind(Current, Children); Queue.Append(Children); }
    const bool Same = From == To; const int32 FromIndex = From->GetChildIndex(Widget);
    if (FromIndex == INDEX_NONE || (Same ? Data.Index >= To->GetChildrenCount() : (Data.Index > To->GetChildrenCount() || !To->CanAddMoreChildren()))) return FailWidget(Error, TEXT("widget_placement_invalid"));
    TWeakObjectPtr<UWidgetTree> TreeId(Tree); TWeakObjectPtr<UPanelWidget> FromId(From), ToId(To); TWeakObjectPtr<UWidget> RootId(Tree->RootWidget), WidgetId(Widget); TWeakObjectPtr<UPanelSlot> SlotId(Widget->Slot);
    TArray<TWeakObjectPtr<UWidget>> FromChildren, ToChildren; for (int32 I = 0; I < From->GetChildrenCount(); ++I) FromChildren.Add(From->GetChildAt(I)); for (int32 I = 0; I < To->GetChildrenCount(); ++I) ToChildren.Add(To->GetChildAt(I));
    auto Selectors = [&]() { UWidgetTree* T = TreeId.Get(); if (!T) return false; const FWidgetTreeInventory Current = CollectWidgetTree(T); return Current.bComplete && SelectWidget(Context, T, Current, Data.Widget) == WidgetId.Get() && SelectWidget(Context, T, Current, Data.ExpectedParent) == FromId.Get() && SelectWidget(Context, T, Current, Data.Parent) == ToId.Get(); };
    auto Before = [&]() { return Selectors() && WidgetId.IsValid() && SlotId.IsValid() && WidgetId->Slot == SlotId.Get() && WidgetId->GetParent() == FromId.Get() && Stable(Context, TreeId, FromId, FromChildren, RootId) && Stable(Context, TreeId, ToId, ToChildren, RootId); };
    Result.bMutationAttempted = true; BP->SetFlags(RF_Transactional); BP->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed"));
    TreeId->SetFlags(RF_Transactional); TreeId->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed"));
    FromId->SetFlags(RF_Transactional); FromId->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!Same) { ToId->SetFlags(RF_Transactional); ToId->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed")); }
    WidgetId->SetFlags(RF_Transactional); WidgetId->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed"));
    SlotId->SetFlags(RF_Transactional); SlotId->Modify(); if (!Before()) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!Same) {
        UPanelSlot* NewSlot = ToId->AddChild(WidgetId.Get()); SlotId = NewSlot; FromChildren.RemoveAt(FromIndex); ToChildren.Add(WidgetId);
        if (!IsValid(NewSlot) || !WidgetId.IsValid() || WidgetId->Slot != NewSlot || WidgetId->GetParent() != ToId.Get() || !Stable(Context, TreeId, FromId, FromChildren, RootId) || !Stable(Context, TreeId, ToId, ToChildren, RootId) || !Selectors()) return FailWidget(Error, TEXT("widget_context_changed"));
    }
    TArray<TWeakObjectPtr<UWidget>>& FinalChildren = Same ? FromChildren : ToChildren; const int32 CurrentIndex = ToId->GetChildIndex(WidgetId.Get());
    if (CurrentIndex == INDEX_NONE || !SlotId.IsValid() || WidgetId->Slot != SlotId.Get()) return FailWidget(Error, TEXT("widget_context_changed"));
    ToId->ShiftChild(Data.Index, WidgetId.Get()); FinalChildren.RemoveAt(CurrentIndex); FinalChildren.Insert(WidgetId, Data.Index);
    if (!WidgetId.IsValid() || !SlotId.IsValid() || WidgetId->Slot != SlotId.Get() || WidgetId->GetParent() != ToId.Get() || !Stable(Context, TreeId, FromId, FromChildren, RootId) || (!Same && !Stable(Context, TreeId, ToId, ToChildren, RootId)) || !Selectors()) return FailWidget(Error, TEXT("widget_context_changed"));
    const FString WidgetPath = WidgetId->GetPathName(), ToPath = ToId->GetPathName(); BP = WidgetBlueprint(Context); if (!BP) return FailWidget(Error, TEXT("widget_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP); BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr; if (!Tree) return FailWidget(Error, TEXT("widget_context_changed"));
    Inventory = CollectWidgetTree(Tree); Widget = SelectWidget(Context, Tree, Inventory, Data.Widget); To = Cast<UPanelWidget>(SelectWidget(Context, Tree, Inventory, Data.Parent));
    if (!Inventory.bComplete || !Widget || !To || Widget->GetPathName() != WidgetPath || To->GetPathName() != ToPath || Widget->GetParent() != To || To->GetChildIndex(Widget) != Data.Index) return FailWidget(Error, TEXT("widget_move_changed"));
    return true;
}
namespace
{
TRangeBound<FFrameNumber> ToFrameBound(const FBatchFrameBound& Bound)
{
    if (Bound.Kind == FBatchFrameBound::EKind::Open) return TRangeBound<FFrameNumber>::Open();
    return Bound.Kind == FBatchFrameBound::EKind::Inclusive ? TRangeBound<FFrameNumber>::Inclusive(FFrameNumber(Bound.Frame)) : TRangeBound<FFrameNumber>::Exclusive(FFrameNumber(Bound.Frame));
}
TRange<FFrameNumber> ToFrameRange(const FBatchFrameRange& Range)
{
    return TRange<FFrameNumber>(ToFrameBound(Range.Lower), ToFrameBound(Range.Upper));
}
bool WidgetVariableReferenced(UWidgetBlueprint* BP, FName WidgetName, bool& bInventoryComplete)
{
    const FBlueprintGraphInventory Graphs = CollectBlueprintGraphs(BP);
    bInventoryComplete = Graphs.bComplete;
    if (!bInventoryComplete) return false;
    for (UEdGraph* Graph : Graphs.Graphs)
    {
        if (!IsValid(Graph)) continue;
        for (UEdGraphNode* Node : Graph->Nodes)
        {
            if (!IsValid(Node)) continue;
            if (const UK2Node_Variable* Var = Cast<UK2Node_Variable>(Node))
            {
                if (Var->VariableReference.GetMemberName() == WidgetName && (
                    Var->VariableReference.IsSelfContext()
                    || (BP->GeneratedClass && Var->VariableReference.GetMemberParentClass() == BP->GeneratedClass)
                    || (BP->SkeletonGeneratedClass && Var->VariableReference.GetMemberParentClass() == BP->SkeletonGeneratedClass)
                    || (BP->SkeletonGeneratedClass && Var->ReferencesVariable(WidgetName, BP->SkeletonGeneratedClass))
                    || (BP->GeneratedClass && Var->ReferencesVariable(WidgetName, BP->GeneratedClass))))
                    return true;
            }
            if (const UK2Node_ComponentBoundEvent* BoundEvent = Cast<UK2Node_ComponentBoundEvent>(Node))
            {
                if (BoundEvent->ComponentPropertyName == WidgetName) return true;
            }
        }
    }
    for (const FDelegateEditorBinding& Binding : BP->Bindings)
    {
        if (Binding.SourceProperty == WidgetName || (Binding.SourcePath.Segments.Num() > 0 && Binding.SourcePath.Segments[0].GetMemberName() == WidgetName))
            return true;
    }
    return false;
}
UWidgetAnimation* SelectWidgetAnimation(UWidgetBlueprint* BP, const FBatchSelector& Selector, FString& Error)
{
    if (!BP) { Error = TEXT("widget_blueprint_required"); return nullptr; }
    if (Selector.Kind != FBatchSelector::EKind::Name && Selector.Kind != FBatchSelector::EKind::Path) { Error = TEXT("widget_animation_unavailable"); return nullptr; }
    const bool bPath = Selector.Kind == FBatchSelector::EKind::Path;
    UWidgetAnimation* Found = nullptr;
    for (UWidgetAnimation* Anim : BP->Animations)
    {
        if (!IsValid(Anim) || Anim->GetOuter() != BP) { Error = TEXT("widget_animation_inventory_invalid"); return nullptr; }
        if ((bPath ? Anim->GetPathName() : Anim->GetName()) == Selector.Value)
        {
            if (Found) { Error = TEXT("widget_animation_ambiguous"); return nullptr; }
            Found = Anim;
        }
    }
    if (!Found) Error = TEXT("widget_animation_unavailable");
    return Found;
}
}
bool WidgetSetVariable(FBatchContext& Context, const FBatchWidgetSetVariable& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context); UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return FailWidget(Error, TEXT("widget_tree_unavailable"));
    FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
    if (!Inventory.bComplete) return FailWidget(Error, TEXT("widget_tree_incomplete"));
    UWidget* Widget = SelectWidget(Context, Tree, Inventory, Data.Widget);
    if (!Widget) return FailWidget(Error, TEXT("widget_unavailable"));
    if (bool(Widget->bIsVariable) != Data.bExpected) return FailWidget(Error, TEXT("widget_variable_expected_mismatch"));
    if (!Data.bValue)
    {
        bool bGraphsComplete = false;
        const bool bReferenced = WidgetVariableReferenced(BP, Widget->GetFName(), bGraphsComplete);
        if (!bGraphsComplete) return FailWidget(Error, TEXT("graph_inventory_incomplete"));
        if (bReferenced) return FailWidget(Error, TEXT("widget_variable_referenced"));
    }
    TWeakObjectPtr<UWidgetTree> TreeId(Tree); TWeakObjectPtr<UWidget> WidgetId(Widget);
    const FString WidgetPath = Widget->GetPathName();
    auto StableVar = [&](bool ExpectedVal) {
        UWidgetBlueprint* CurrentBP = WidgetBlueprint(Context); UWidgetTree* CurrentTree = TreeId.Get(); UWidget* W = WidgetId.Get();
        if (!CurrentBP || !CurrentTree || CurrentBP->WidgetTree != CurrentTree || !W || W->GetOuter() != CurrentTree || W->GetPathName() != WidgetPath || bool(W->bIsVariable) != ExpectedVal) return false;
        const FWidgetTreeInventory Check = CollectWidgetTree(CurrentTree);
        return Check.bComplete && SelectWidget(Context, CurrentTree, Check, Data.Widget) == W;
    };
    Result.bMutationAttempted = true;
    BP->SetFlags(RF_Transactional); BP->Modify(); if (!StableVar(Data.bExpected)) return FailWidget(Error, TEXT("widget_context_changed"));
    TreeId->SetFlags(RF_Transactional); TreeId->Modify(); if (!StableVar(Data.bExpected)) return FailWidget(Error, TEXT("widget_context_changed"));
    WidgetId->SetFlags(RF_Transactional); WidgetId->Modify(); if (!StableVar(Data.bExpected)) return FailWidget(Error, TEXT("widget_context_changed"));
    if (!Data.bValue)
    {
        bool bGraphsComplete = false;
        const bool bReferenced = WidgetVariableReferenced(WidgetBlueprint(Context), WidgetId->GetFName(), bGraphsComplete);
        if (!bGraphsComplete || bReferenced || !StableVar(Data.bExpected)) return FailWidget(Error, TEXT("widget_context_changed"));
    }
    WidgetId->bIsVariable = Data.bValue ? 1 : 0;
    if (!StableVar(Data.bValue)) return FailWidget(Error, TEXT("widget_context_changed"));
    BP = WidgetBlueprint(Context); if (!BP) return FailWidget(Error, TEXT("widget_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
    BP = WidgetBlueprint(Context); Tree = BP ? BP->WidgetTree : nullptr;
    if (!Tree) return FailWidget(Error, TEXT("widget_context_changed"));
    Inventory = CollectWidgetTree(Tree); Widget = SelectWidget(Context, Tree, Inventory, Data.Widget);
    if (!Inventory.bComplete || !Widget || Widget->GetPathName() != WidgetPath || bool(Widget->bIsVariable) != Data.bValue) return FailWidget(Error, TEXT("widget_variable_changed"));
    return true;
}
bool WidgetAnimationPlaybackRange(FBatchContext& Context, const FBatchWidgetAnimationPlaybackRange& Data, FOperationResult& Result, FString& Error)
{
    UWidgetBlueprint* BP = WidgetBlueprint(Context);
    if (!BP) return FailWidget(Error, TEXT("widget_blueprint_required"));
    UWidgetAnimation* Anim = SelectWidgetAnimation(BP, Data.Animation, Error);
    if (!Anim) return false;
    UMovieScene* Scene = Anim->GetMovieScene();
    if (!IsValid(Scene) || Scene->GetOuter() != Anim) return FailWidget(Error, TEXT("widget_animation_movie_scene_unavailable"));
    if (Scene->IsReadOnly()) return FailWidget(Error, TEXT("widget_animation_read_only"));
    if (Scene->IsPlaybackRangeLocked()) return FailWidget(Error, TEXT("widget_animation_playback_range_locked"));
    const FFrameRate Tick = Scene->GetTickResolution();
    if (Tick.Numerator <= 0 || Tick.Denominator <= 0) return FailWidget(Error, TEXT("widget_animation_invalid_tick_resolution"));
    const TRange<FFrameNumber> ExpectedRange = ToFrameRange(Data.Expected);
    if (Scene->GetPlaybackRange() != ExpectedRange) return FailWidget(Error, TEXT("widget_animation_playback_range_expected_mismatch"));
    const TRange<FFrameNumber> NewRange = ToFrameRange(Data.Value);
    if (!NewRange.GetLowerBound().IsInclusive() || !NewRange.GetUpperBound().IsExclusive() || NewRange.GetLowerBoundValue() >= NewRange.GetUpperBoundValue())
        return FailWidget(Error, TEXT("widget_animation_playback_range_invalid"));
    TWeakObjectPtr<UWidgetAnimation> AnimId(Anim); TWeakObjectPtr<UMovieScene> SceneId(Scene);
    const FString AnimPath = Anim->GetPathName(); const FString ScenePath = Scene->GetPathName();
    auto StableAnim = [&](const TRange<FFrameNumber>& Expected) {
        UWidgetBlueprint* CurrentBP = WidgetBlueprint(Context); UWidgetAnimation* A = AnimId.Get(); UMovieScene* S = SceneId.Get(); FString Ignored;
        return CurrentBP && A && S && A->GetOuter() == CurrentBP && S->GetOuter() == A && A->GetMovieScene() == S
            && A->GetPathName() == AnimPath && S->GetPathName() == ScenePath
            && !S->IsReadOnly() && !S->IsPlaybackRangeLocked()
            && S->GetTickResolution().Numerator > 0 && S->GetTickResolution().Denominator > 0
            && SelectWidgetAnimation(CurrentBP, Data.Animation, Ignored) == A
            && S->GetPlaybackRange() == Expected;
    };
    Result.bMutationAttempted = true;
    BP->SetFlags(RF_Transactional); BP->Modify(); if (!StableAnim(ExpectedRange)) return FailWidget(Error, TEXT("widget_animation_context_changed"));
    AnimId->SetFlags(RF_Transactional); AnimId->Modify(); if (!StableAnim(ExpectedRange)) return FailWidget(Error, TEXT("widget_animation_context_changed"));
    SceneId->SetFlags(RF_Transactional); SceneId->Modify(); if (!StableAnim(ExpectedRange)) return FailWidget(Error, TEXT("widget_animation_context_changed"));
    SceneId->SetPlaybackRange(NewRange, true);
    if (!StableAnim(NewRange)) return FailWidget(Error, TEXT("widget_animation_context_changed"));
    BP = WidgetBlueprint(Context); if (!BP) return FailWidget(Error, TEXT("widget_animation_context_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
    BP = WidgetBlueprint(Context); FString ReError; Anim = BP ? SelectWidgetAnimation(BP, Data.Animation, ReError) : nullptr;
    Scene = Anim ? Anim->GetMovieScene() : nullptr;
    if (!BP || !Anim || !Scene || Anim->GetPathName() != AnimPath || Scene->GetPathName() != ScenePath || Scene->GetOuter() != Anim || Scene->GetPlaybackRange() != NewRange)
        return FailWidget(Error, TEXT("widget_animation_playback_range_changed"));
    return true;
}
}
