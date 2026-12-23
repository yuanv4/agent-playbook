#include "BlueprintBatchInternal.h"
#include "ComponentTemplateInventory.h"
#include "ComponentScalar.h"
#include "BlueprintAssetResolver.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SCS_Node.h"
#include "Engine/SimpleConstructionScript.h"
#include "Components/SceneComponent.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Engine/InheritableComponentHandler.h"
#include "Components/ActorComponent.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "UObject/UnrealType.h"

namespace BlueprintBatchImplementation
{
namespace
{
bool ComponentFail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool ComponentGuid(const FBatchContext& Context, const FBatchSelector& Selector, FGuid& Out)
{
    FString Value = Selector.Value; if (Selector.Kind == FBatchSelector::EKind::Ref) { const FStableIdentity* Identity = Context.Completed.Find(Value); if (!Identity || Identity->Kind != TEXT("component")) return false; Value = Identity->Guid; }
    else if (Selector.Kind != FBatchSelector::EKind::Guid) return false;
    return FGuid::Parse(Value, Out) && Out.IsValid();
}
bool FindComponent(UBlueprint* Blueprint, const FGuid& Guid, FComponentTemplateEntry& Out)
{
    const FComponentTemplateInventory Inventory = CollectComponentTemplates(Blueprint); if (!Inventory.bComplete) return false;
    bool Found = false; for (const FComponentTemplateEntry& Entry : Inventory.Entries) if (Entry.Node.IsValid() && Entry.Node->VariableGuid == Guid) { if (Found) return false; Found = true; Out = Entry; }
    return Found;
}
void BuildComponentChain(const FComponentPropertyLocation& Location, FEditPropertyChain& Chain)
{
    for (FProperty* Property : Location.Chain) Chain.AddTail(Property);
    Chain.SetActivePropertyNode(Location.Leaf); Chain.SetActiveMemberPropertyNode(Location.Chain[0]);
}
}
bool ComponentSet(FBatchContext& Context, const FBatchComponentSet& Data, FOperationResult& Result, FString& Error)
{
    UBlueprint* BP = Context.Blueprint(); FComponentTemplateEntry Entry; FGuid Guid;
    if (!ComponentGuid(Context, Data.Component, Guid) || !IsValid(BP) || !FindComponent(BP, Guid, Entry)) return ComponentFail(Error, TEXT("component_not_unique_or_incomplete"));
    USCS_Node* Node = Entry.Node.Get(); UActorComponent* Effective = Entry.Effective.Get();
    if (!Node || !Effective) return ComponentFail(Error, TEXT("component_context_changed"));
    FComponentPropertyLocation Location; FComponentScalar Current;
    if (!LocateComponentProperty(Effective, Data.Property, Location, Error) || !ReadComponentScalar(Location, Current, Error) || !ValidateComponentScalar(Location, Data.Value, Error)) return false;
    if (!EqualComponentScalar(Current, Data.Expected)) return ComponentFail(Error, TEXT("component_expected_mismatch"));
    TWeakObjectPtr<USCS_Node> NodeId(Node); TWeakObjectPtr<UActorComponent> EffectiveId(Effective); TWeakObjectPtr<UBlueprintGeneratedClass> DeclarationId(Entry.DeclarationClass);
    const bool Inherited = Entry.bInherited;
    auto Stable = [&](UActorComponent* Expected) {
        UBlueprint* CurrentBP = Context.Blueprint(); FComponentTemplateEntry CurrentEntry;
        return IsValid(CurrentBP) && NodeId.IsValid() && DeclarationId.IsValid() && FindComponent(CurrentBP, Guid, CurrentEntry) && CurrentEntry.Node.Get() == NodeId.Get() && CurrentEntry.DeclarationClass.Get() == DeclarationId.Get() && CurrentEntry.bInherited == Inherited && CurrentEntry.Effective.Get() == Expected;
    };
    auto CheckValue = [&](UActorComponent* Component, const FComponentScalar& Expected) {
        FComponentPropertyLocation Check; FComponentScalar Actual; FString LocalError;
        return IsValid(Component) && LocateComponentProperty(Component, Data.Property, Check, LocalError) && ReadComponentScalar(Check, Actual, LocalError) && EqualComponentScalar(Actual, Expected);
    };
    if (!Effective->CanEditChange(Location.Chain[0])) return ComponentFail(Error, TEXT("component_property_not_editable"));
    if (!EffectiveId.IsValid() || !Stable(EffectiveId.Get()) || !CheckValue(EffectiveId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
    Result.bMutationAttempted = true; BP->SetFlags(RF_Transactional); BP->Modify();
    if (!EffectiveId.IsValid() || !Stable(EffectiveId.Get()) || !CheckValue(EffectiveId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
    UActorComponent* Writable = EffectiveId.Get();
    if (Inherited) {
        BP = Context.Blueprint(); UInheritableComponentHandler* Handler = BP ? BP->GetInheritableComponentHandler(true) : nullptr;
        if (!IsValid(Handler) || !Stable(EffectiveId.Get()) || !CheckValue(EffectiveId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
        TWeakObjectPtr<UInheritableComponentHandler> HandlerId(Handler); Handler->SetFlags(RF_Transactional); Handler->Modify();
        if (!HandlerId.IsValid() || !EffectiveId.IsValid() || !Stable(EffectiveId.Get()) || !CheckValue(EffectiveId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
        FComponentKey Key(NodeId.Get()); if (!Key.IsValid()) return ComponentFail(Error, TEXT("component_context_changed"));
        Writable = HandlerId->GetOverridenComponentTemplate(Key);
        if (!Writable) Writable = HandlerId->CreateOverridenComponentTemplate(Key);
        if (!IsValid(Writable) || !HandlerId.IsValid() || !NodeId.IsValid() || HandlerId->GetOverridenComponentTemplate(FComponentKey(NodeId.Get())) != Writable || !Stable(Writable) || !CheckValue(Writable, Data.Expected)) return ComponentFail(Error, TEXT("component_override_failed"));
    } else if (Writable != NodeId->ComponentTemplate) return ComponentFail(Error, TEXT("component_context_changed"));
    TWeakObjectPtr<UActorComponent> WritableId(Writable); Writable->SetFlags(RF_Transactional); Writable->Modify();
    if (!WritableId.IsValid() || !Stable(WritableId.Get()) || !CheckValue(WritableId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
    if (!LocateComponentProperty(WritableId.Get(), Data.Property, Location, Error) || !ValidateComponentScalar(Location, Data.Value, Error)) return false;
    if (!WritableId->CanEditChange(Location.Chain[0])) return ComponentFail(Error, TEXT("component_property_not_editable"));
    if (!WritableId.IsValid() || !Stable(WritableId.Get()) || !CheckValue(WritableId.Get(), Data.Expected) || !LocateComponentProperty(WritableId.Get(), Data.Property, Location, Error)) return ComponentFail(Error, TEXT("component_context_changed"));
    FEditPropertyChain BeforeChain; BuildComponentChain(Location, BeforeChain); static_cast<UObject*>(WritableId.Get())->PreEditChange(BeforeChain);
    if (!WritableId.IsValid() || !Stable(WritableId.Get()) || !CheckValue(WritableId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
    if (!LocateComponentProperty(WritableId.Get(), Data.Property, Location, Error)) return false;
    const bool Editable = WritableId->CanEditChange(Location.Chain[0]);
    if (!WritableId.IsValid() || !Stable(WritableId.Get()) || !CheckValue(WritableId.Get(), Data.Expected)) return ComponentFail(Error, TEXT("component_context_changed"));
    if (!Editable) return ComponentFail(Error, TEXT("component_property_not_editable"));
    if (!LocateComponentProperty(WritableId.Get(), Data.Property, Location, Error) || !WriteComponentScalar(Location, Data.Value, Error)) return false;
    FEditPropertyChain AfterChain; BuildComponentChain(Location, AfterChain); FPropertyChangedEvent Changed(Location.Leaf, EPropertyChangeType::ValueSet); FPropertyChangedChainEvent ChainEvent(AfterChain, Changed); WritableId->PostEditChangeChainProperty(ChainEvent);
    if (!WritableId.IsValid() || !Stable(WritableId.Get()) || !CheckValue(WritableId.Get(), Data.Value)) return ComponentFail(Error, TEXT("component_context_changed"));
    BP = Context.Blueprint(); if (!IsValid(BP)) return ComponentFail(Error, TEXT("component_context_changed")); FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
    BP = Context.Blueprint(); FComponentTemplateEntry Final; if (!BP || !FindComponent(BP, Guid, Final) || !CheckValue(Final.Effective.Get(), Data.Value)) return ComponentFail(Error, TEXT("component_context_changed"));
    return true;
}
bool ComponentAdd(FBatchContext& Context, const FBatchComponentAdd& Data, FOperationResult& Result, FString& Error)
{
    UBlueprint* BP = Context.Blueprint(); USimpleConstructionScript* SCS = BP ? BP->SimpleConstructionScript : nullptr;
    if (!IsValid(SCS) || !Cast<UBlueprintGeneratedClass>(BP->GeneratedClass)) return ComponentFail(Error, TEXT("component_scs_unavailable"));
    FComponentTemplateInventory Inventory = CollectComponentTemplates(BP); if (!Inventory.bComplete) return ComponentFail(Error, TEXT("component_inventory_incomplete"));
    FGuid ParentGuid; FComponentTemplateEntry ParentEntry;
    if (Data.bHasParent && (!ComponentGuid(Context, Data.Parent, ParentGuid) || !FindComponent(BP, ParentGuid, ParentEntry) || !Cast<USceneComponent>(ParentEntry.Effective.Get()))) return ComponentFail(Error, TEXT("component_parent_invalid"));
    FKismetNameValidator Validator(BP); if (Validator.IsValid(Data.Name) != EValidatorResult::Ok) return ComponentFail(Error, TEXT("component_name_unavailable"));
    const FName ParentName = ParentEntry.Node.IsValid() ? ParentEntry.Node->GetVariableName() : NAME_None; const FName ParentOwnerName = ParentEntry.DeclarationClass.IsValid() ? ParentEntry.DeclarationClass->GetFName() : NAME_None;
    TWeakObjectPtr<USimpleConstructionScript> SCSId(SCS); TWeakObjectPtr<USCS_Node> ParentId(ParentEntry.Node); TWeakObjectPtr<UActorComponent> ParentTemplateId(ParentEntry.Effective);
    auto StableParent = [&]() {
        UBlueprint* Current = Context.Blueprint(); if (!IsValid(Current) || !SCSId.IsValid() || Current->SimpleConstructionScript != SCSId.Get()) return false;
        const FComponentTemplateInventory Check = CollectComponentTemplates(Current); if (!Check.bComplete) return false;
        if (!Data.bHasParent) return true; FComponentTemplateEntry Now;
        return ParentId.IsValid() && ParentTemplateId.IsValid() && FindComponent(Current, ParentGuid, Now) && Now.Node.Get() == ParentId.Get() && Now.Effective.Get() == ParentTemplateId.Get() && Now.bInherited == ParentEntry.bInherited;
    };
    const FBlueprintAssetResolution Resolution = ResolveBlueprintAsset(Data.ClassPath, EBlueprintAssetKind::Class); Result.bDependencyLoadAttempted |= Resolution.bLoadAttempted;
    UClass* Class = Cast<UClass>(Resolution.Object.Get()); if (!Class) { Error = Resolution.Error; return false; }
    if (!StableParent()) return ComponentFail(Error, TEXT("component_context_changed"));
    if (!Class->IsChildOf(UActorComponent::StaticClass()) || Class->HasAnyClassFlags(CLASS_Abstract | CLASS_Deprecated | CLASS_NewerVersionExists) || !FKismetEditorUtilities::IsClassABlueprintSpawnableComponent(Class) || (Data.bHasParent && !Class->IsChildOf(USceneComponent::StaticClass()))) return ComponentFail(Error, TEXT("component_class_not_allowed"));
    TWeakObjectPtr<UClass> ClassId(Class); Result.bMutationAttempted = true; BP = Context.Blueprint(); BP->SetFlags(RF_Transactional); BP->Modify(); if (!StableParent() || !ClassId.IsValid()) return ComponentFail(Error, TEXT("component_context_changed"));
    SCSId->SetFlags(RF_Transactional); SCSId->Modify(); if (!StableParent() || !ClassId.IsValid()) return ComponentFail(Error, TEXT("component_context_changed"));
    if (Data.bHasParent && !ParentEntry.bInherited) { ParentId->SetFlags(RF_Transactional); ParentId->Modify(); if (!StableParent() || !ClassId.IsValid()) return ComponentFail(Error, TEXT("component_context_changed")); }
    BP = Context.Blueprint(); FKismetNameValidator Recheck(BP); if (Recheck.IsValid(Data.Name) != EValidatorResult::Ok || ClassId->GetPathName() != Data.ClassPath) return ComponentFail(Error, TEXT("component_context_changed"));
    USCS_Node* Created = SCSId->CreateNode(ClassId.Get(), FName(*Data.Name)); TWeakObjectPtr<USCS_Node> CreatedId(Created);
    if (!CreatedId.IsValid() || !StableParent() || Created->GetSCS() != SCSId.Get() || !Created->VariableGuid.IsValid() || !IsValid(Created->ComponentTemplate) || Created->ComponentTemplate->GetClass() != ClassId.Get() || Created->GetVariableName() != FName(*Data.Name)) return ComponentFail(Error, TEXT("component_creation_failed"));
    CreatedId->SetFlags(RF_Transactional); CreatedId->Modify(); if (!CreatedId.IsValid() || !StableParent()) return ComponentFail(Error, TEXT("component_context_changed"));
    const FGuid CreatedGuid = CreatedId->VariableGuid;
    if (Data.bHasParent && !ParentEntry.bInherited) ParentId->AddChildNode(CreatedId.Get());
    else SCSId->AddNode(CreatedId.Get());
    if (!CreatedId.IsValid() || !StableParent() || CreatedId->GetSCS() != SCSId.Get()) return ComponentFail(Error, TEXT("component_context_changed"));
    if (Data.bHasParent && ParentEntry.bInherited) { CreatedId->SetParent(ParentId.Get()); if (!CreatedId.IsValid() || !StableParent()) return ComponentFail(Error, TEXT("component_context_changed")); }
    BP = Context.Blueprint(); FComponentTemplateEntry Added;
    if (!BP || !FindComponent(BP, CreatedGuid, Added) || Added.Node.Get() != CreatedId.Get() || Added.bInherited || (Data.bHasParent && (ParentEntry.bInherited ? (CreatedId->ParentComponentOrVariableName != ParentName || CreatedId->ParentComponentOwnerClassName != ParentOwnerName) : Added.ParentGuid != ParentGuid))) return ComponentFail(Error, TEXT("component_add_changed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP); BP = Context.Blueprint();
    FComponentTemplateEntry FinalParent; if (Data.bHasParent && (!BP || !FindComponent(BP, ParentGuid, FinalParent) || !FinalParent.Node.IsValid() || FinalParent.Node->GetVariableName() != ParentName || !FinalParent.DeclarationClass.IsValid() || FinalParent.DeclarationClass->GetFName() != ParentOwnerName)) return ComponentFail(Error, TEXT("component_context_changed"));
    if (!BP || !FindComponent(BP, CreatedGuid, Added) || Added.bInherited || !Added.Node.IsValid() || Added.Node->GetVariableName() != FName(*Data.Name) || !Added.Effective.IsValid() || Added.Effective->GetClass()->GetPathName() != Data.ClassPath || (Data.bHasParent && (ParentEntry.bInherited ? (Added.Node->ParentComponentOrVariableName != ParentName || Added.Node->ParentComponentOwnerClassName != ParentOwnerName) : Added.ParentGuid != ParentGuid))) return ComponentFail(Error, TEXT("component_add_changed"));
    Result.IdentityKind = TEXT("component"); Result.Identity = CreatedGuid.ToString(); return true;
}
}
