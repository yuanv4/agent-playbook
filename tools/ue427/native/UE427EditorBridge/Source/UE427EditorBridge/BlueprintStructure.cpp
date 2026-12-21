#include "BlueprintStructure.h"
#include "BlueprintAssetResolver.h"
#include "BlueprintGraphInventory.h"
#include "WidgetTreeInventory.h"
#include "WidgetDependencyCheck.h"
#include "WidgetSlotPadding.h"
#include "Components/PanelSlot.h"
#include "Blueprint/UserWidget.h"
#include "ComponentTemplateInventory.h"
#include "ComponentScalar.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SCS_Node.h"
#include "Components/ActorComponent.h"
#include "WidgetBlueprint.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Widget.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "Engine/Blueprint.h"
#include "Engine/Level.h"
#include "Engine/LevelScriptBlueprint.h"
#include "Engine/World.h"
#include "Misc/PackageName.h"
#include "UObject/UObjectGlobals.h"

TSharedRef<FJsonObject> SerializeBlueprintPinType(const FEdGraphPinType& Type)
{
    auto Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("category"), Type.PinCategory.ToString());
    Out->SetStringField(TEXT("subcategory"), Type.PinSubCategory.IsNone() ? TEXT("") : Type.PinSubCategory.ToString());
    Out->SetStringField(TEXT("container"), Type.ContainerType == EPinContainerType::Array ? TEXT("array") : Type.ContainerType == EPinContainerType::Set ? TEXT("set") : Type.ContainerType == EPinContainerType::Map ? TEXT("map") : TEXT("none"));
    Out->SetBoolField(TEXT("isReference"), Type.bIsReference); Out->SetBoolField(TEXT("isConst"), Type.bIsConst); Out->SetBoolField(TEXT("isWeakPointer"), Type.bIsWeakPointer); Out->SetBoolField(TEXT("isUObjectWrapper"), Type.bIsUObjectWrapper);
    if (UObject* Object = Type.PinSubCategoryObject.Get()) Out->SetStringField(TEXT("object"), Object->GetPathName());
    const FSimpleMemberReference& Member = Type.PinSubCategoryMemberReference;
    if (Member.MemberParent || !Member.MemberName.IsNone() || Member.MemberGuid.IsValid()) {
        auto Ref = MakeShared<FJsonObject>();
        if (IsValid(Member.MemberParent)) Ref->SetStringField(TEXT("parent"), Member.MemberParent->GetPathName());
        if (!Member.MemberName.IsNone()) Ref->SetStringField(TEXT("name"), Member.MemberName.ToString());
        if (Member.MemberGuid.IsValid()) Ref->SetStringField(TEXT("guid"), Member.MemberGuid.ToString());
        Out->SetObjectField(TEXT("member"), Ref);
    }
    if (Type.ContainerType == EPinContainerType::Map) {
        const FEdGraphTerminalType& Terminal = Type.PinValueType; auto Value = MakeShared<FJsonObject>();
        Value->SetStringField(TEXT("category"), Terminal.TerminalCategory.ToString()); Value->SetStringField(TEXT("subcategory"), Terminal.TerminalSubCategory.IsNone() ? TEXT("") : Terminal.TerminalSubCategory.ToString());
        Value->SetBoolField(TEXT("isConst"), Terminal.bTerminalIsConst); Value->SetBoolField(TEXT("isWeakPointer"), Terminal.bTerminalIsWeakPointer); Value->SetBoolField(TEXT("isUObjectWrapper"), Terminal.bTerminalIsUObjectWrapper);
        if (UObject* Object = Terminal.TerminalSubCategoryObject.Get()) Value->SetStringField(TEXT("object"), Object->GetPathName());
        Out->SetObjectField(TEXT("valueType"), Value);
    }
    return Out;
}

bool ReadBlueprintStructure(const FString& AssetPath, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const FString ObjectPath = AssetPath + TEXT(".") + FPackageName::GetShortName(AssetPath);
    const FBlueprintAssetResolution Resolved = ResolveBlueprintAsset(ObjectPath, EBlueprintAssetKind::BlueprintOrWidget);
    bool bWasResident = Resolved.bWasResident;
    bool bLoadAttempted = Resolved.bLoadAttempted;
    bool bTargetLoadedByRequest = Resolved.bTargetReturnedByLoad;
    UBlueprint* BP = Cast<UBlueprint>(Resolved.Object.Get());
    bool bLevelScriptBlueprint = false;
    FString ResolvedError = Resolved.Error;

    if (!IsValid(BP) && Resolved.Error == TEXT("type_object_mismatch"))
    {
        UWorld* World = FindObject<UWorld>(nullptr, *ObjectPath);
        if (IsValid(World) && World->GetPathName() == ObjectPath)
        {
            bWasResident = true;
            bLoadAttempted = false;
            bTargetLoadedByRequest = false;
            ULevel* PersistentLevel = World->PersistentLevel;
            ULevelScriptBlueprint* LevelBP = IsValid(PersistentLevel) ? PersistentLevel->GetLevelScriptBlueprint(/*bDontCreate=*/ true) : nullptr;
            if (IsValid(LevelBP))
            {
                BP = LevelBP;
                bLevelScriptBlueprint = true;
            }
            else
            {
                ResolvedError = TEXT("level_script_blueprint_absent");
            }
        }
    }

    Out->SetStringField(TEXT("asset"), ObjectPath); Out->SetBoolField(TEXT("target_was_resident"), bWasResident); Out->SetBoolField(TEXT("target_load_attempted"), bLoadAttempted); Out->SetBoolField(TEXT("target_loaded_by_request"), bTargetLoadedByRequest); Out->SetBoolField(TEXT("dependency_load_side_effects_possible"), true); Out->SetBoolField(TEXT("saved"), false);
    if (!IsValid(BP) || (!bLevelScriptBlueprint && BP->GetPathName() != ObjectPath))
    {
        if (ResolvedError == TEXT("type_asset_not_on_disk"))
        {
            FString Filename;
            if (FPackageName::DoesPackageExist(AssetPath, nullptr, &Filename) && Filename.EndsWith(FPackageName::GetMapPackageExtension(), ESearchCase::IgnoreCase))
            {
                Error = TEXT("level_not_resident");
                return false;
            }
        }
        Error = ResolvedError.IsEmpty() ? TEXT("blueprint_unavailable") : ResolvedError;
        return false;
    }
    Out->SetStringField(TEXT("scope"), TEXT("authored_blueprint_structure")); Out->SetBoolField(TEXT("dirty"), BP->GetOutermost()->IsDirty());
    if (IsValid(BP->ParentClass)) Out->SetStringField(TEXT("parent_class"), BP->ParentClass->GetPathName());
    UWidgetBlueprint* WidgetBP = Cast<UWidgetBlueprint>(BP);
    Out->SetStringField(TEXT("asset_kind"), WidgetBP ? TEXT("widget_blueprint") : bLevelScriptBlueprint ? TEXT("level_script_blueprint") : TEXT("blueprint"));
    if (bLevelScriptBlueprint) Out->SetStringField(TEXT("blueprint_object_path"), BP->GetPathName());
    bool bWidgetComplete = true;
    if (WidgetBP)
    {
        UWidgetTree* Tree = WidgetBP->WidgetTree; const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
        auto WidgetTree = MakeShared<FJsonObject>(); TArray<TSharedPtr<FJsonValue>> Widgets, Edges; bool bSerializationInvalid = false; int32 NamedSlotWork = 0;
        WidgetTree->SetStringField(TEXT("scope"), TEXT("reachable_from_root"));
        WidgetTree->SetStringField(TEXT("root"), IsValid(Tree) && IsValid(Tree->RootWidget) ? Tree->RootWidget->GetPathName() : TEXT(""));
        for (const FWidgetTreeEntry& Entry : Inventory.Entries)
        {
            UWidget* Widget = Entry.Widget.Get(); if (!IsValid(Widget) || Widget->GetOuter() != Tree) { bSerializationInvalid = true; continue; }
            auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("name"), Widget->GetName()); Item->SetStringField(TEXT("path"), Widget->GetPathName()); Item->SetStringField(TEXT("class"), Widget->GetClass()->GetPathName()); Item->SetBoolField(TEXT("is_variable"), Widget->bIsVariable);
            if (Cast<UUserWidget>(Widget)) { TArray<FName> SlotNames; const bool bKnown = GetWidgetNamedSlots(Widget->GetClass(), SlotNames, &NamedSlotWork); Item->SetBoolField(TEXT("named_slots_known"), bKnown); if (bKnown) { TArray<TSharedPtr<FJsonValue>> Names; for (FName Name : SlotNames) Names.Add(MakeShared<FJsonValueString>(Name.ToString())); Item->SetArrayField(TEXT("named_slots"), Names); } }
            Widgets.Add(MakeShared<FJsonValueObject>(Item));
        }
        for (const FWidgetTreeEntry& Entry : Inventory.Edges)
        {
            UWidget* Parent = Entry.Parent.Get(); UWidget* Child = Entry.Widget.Get(); if (!IsValid(Parent) || !IsValid(Child) || Parent->GetOuter() != Tree || Child->GetOuter() != Tree) { bSerializationInvalid = true; continue; }
            auto Edge = MakeShared<FJsonObject>(); Edge->SetStringField(TEXT("parent"), Parent->GetPathName()); Edge->SetStringField(TEXT("child"), Child->GetPathName()); Edge->SetStringField(TEXT("kind"), Entry.NamedSlot.IsNone() ? TEXT("panel") : TEXT("named_slot"));
            if (Entry.NamedSlot.IsNone()) {
                Edge->SetNumberField(TEXT("index"), Entry.PanelIndex); UPanelSlot* Slot = Child->Slot;
                if (!IsValid(Slot) || Slot->GetOuter() != Parent || Slot->Content != Child) { bSerializationInvalid = true; continue; }
                Edge->SetStringField(TEXT("slot_class"), Slot->GetClass()->GetPathName()); FMargin Padding;
                if (ReadWidgetPadding(Slot, Padding)) { auto Value = MakeShared<FJsonObject>(); Value->SetNumberField(TEXT("left"), Padding.Left); Value->SetNumberField(TEXT("top"), Padding.Top); Value->SetNumberField(TEXT("right"), Padding.Right); Value->SetNumberField(TEXT("bottom"), Padding.Bottom); Edge->SetObjectField(TEXT("padding"), Value); }
            } else Edge->SetStringField(TEXT("slot"), Entry.NamedSlot.ToString());
            Edges.Add(MakeShared<FJsonValueObject>(Edge));
        }
        bWidgetComplete = Inventory.bComplete && !bSerializationInvalid;
        WidgetTree->SetArrayField(TEXT("widgets"), Widgets); WidgetTree->SetArrayField(TEXT("edges"), Edges); WidgetTree->SetBoolField(TEXT("complete_for_scope"), bWidgetComplete); WidgetTree->SetBoolField(TEXT("invalid"), Inventory.bInvalid || bSerializationInvalid); WidgetTree->SetBoolField(TEXT("cycle"), Inventory.bCycle); WidgetTree->SetBoolField(TEXT("ownership_conflict"), Inventory.bOwnershipConflict); WidgetTree->SetBoolField(TEXT("budget_exhausted"), Inventory.bBudgetExhausted); WidgetTree->SetBoolField(TEXT("unsupported_named_host"), Inventory.bUnsupportedNamedHost); WidgetTree->SetNumberField(TEXT("shared_edges"), Inventory.SharedEdges);
        Out->SetObjectField(TEXT("widget_tree"), WidgetTree);
    }
    bool bComponentsComplete = true;
    if (!WidgetBP && !bLevelScriptBlueprint)
    {
        const FComponentTemplateInventory ComponentInventory = CollectComponentTemplates(BP); bool bSerializationInvalid = false;
        TArray<TSharedPtr<FJsonValue>> Components; int32 ScalarWork = 0;
        for (const FComponentTemplateEntry& Entry : ComponentInventory.Entries)
        {
            USCS_Node* Node = Entry.Node.Get(); UBlueprintGeneratedClass* Declaration = Entry.DeclarationClass.Get(); UActorComponent* Effective = Entry.Effective.Get();
            if (!IsValid(Node) || !IsValid(Declaration) || !IsValid(Effective) || !IsValid(Node->ComponentTemplate)) { bSerializationInvalid = true; continue; }
            auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("guid"), Node->VariableGuid.ToString()); Item->SetStringField(TEXT("name"), Node->GetVariableName().ToString()); Item->SetStringField(TEXT("declaration_class"), Declaration->GetPathName()); Item->SetStringField(TEXT("declaration_template"), Node->ComponentTemplate->GetPathName()); Item->SetStringField(TEXT("effective_template"), Effective->GetPathName()); Item->SetStringField(TEXT("class"), Effective->GetClass()->GetPathName()); Item->SetStringField(TEXT("parent_guid"), Entry.ParentGuid.IsValid() ? Entry.ParentGuid.ToString() : TEXT("")); Item->SetStringField(TEXT("external_parent_name"), Node->ParentComponentOrVariableName.ToString()); Item->SetStringField(TEXT("external_parent_owner"), Node->ParentComponentOwnerClassName.ToString()); Item->SetBoolField(TEXT("external_parent_native"), Node->bIsParentComponentNative); Item->SetStringField(TEXT("attach_socket"), Node->AttachToName.ToString()); Item->SetBoolField(TEXT("inherited"), Entry.bInherited); Item->SetBoolField(TEXT("is_override"), Entry.bOverride); TArray<TSharedPtr<FJsonValue>> Scalars; bool ScalarsTruncated = false; CollectComponentScalars(Effective, ScalarWork, Scalars, ScalarsTruncated); Item->SetArrayField(TEXT("properties"), Scalars); Item->SetBoolField(TEXT("properties_truncated"), ScalarsTruncated); Components.Add(MakeShared<FJsonValueObject>(Item));
        }
        bComponentsComplete = ComponentInventory.bComplete && !bSerializationInvalid;
        auto Templates = MakeShared<FJsonObject>(); Templates->SetStringField(TEXT("scope"), TEXT("reachable_scs_roots")); Templates->SetStringField(TEXT("property_scope"), TEXT("edit_flag_supported_scalars")); Templates->SetArrayField(TEXT("nodes"), Components); Templates->SetBoolField(TEXT("complete_for_scope"), bComponentsComplete); Templates->SetBoolField(TEXT("invalid"), ComponentInventory.bInvalid || bSerializationInvalid); Templates->SetBoolField(TEXT("cycle"), ComponentInventory.bCycle); Templates->SetBoolField(TEXT("budget_exhausted"), ComponentInventory.bBudgetExhausted); Out->SetObjectField(TEXT("component_templates"), Templates);
    }
    bool Truncated = false; int32 NodeCount = 0, PinCount = 0, LinkCount = 0, InvalidNodes = 0, InvalidPins = 0, InvalidLinks = 0;
    TArray<TSharedPtr<FJsonValue>> Variables, Graphs;
    for (const FBPVariableDescription& V : BP->NewVariables)
    {
        if (Variables.Num() >= 128) { Truncated = true; break; }
        auto Item = MakeShared<FJsonObject>(); auto Type = SerializeBlueprintPinType(V.VarType);
        Item->SetStringField(TEXT("name"), V.VarName.ToString()); Item->SetStringField(TEXT("guid"), V.VarGuid.ToString());
        Item->SetObjectField(TEXT("type"), Type); Variables.Add(MakeShared<FJsonValueObject>(Item));
    }
    const FBlueprintGraphInventory Inventory = CollectBlueprintGraphs(BP);
    for (UEdGraph* Graph : Inventory.Graphs)
    {
        if (Graphs.Num() >= 64) { Truncated = true; break; }
        auto G = MakeShared<FJsonObject>(); G->SetStringField(TEXT("name"), Graph->GetName()); G->SetStringField(TEXT("guid"), Graph->GraphGuid.ToString()); G->SetBoolField(TEXT("function"), BP->FunctionGraphs.Contains(Graph));
        TArray<TSharedPtr<FJsonValue>> Nodes;
        for (UEdGraphNode* Node : Graph->Nodes)
        {
            if (NodeCount >= 256) { Truncated = true; break; } ++NodeCount;
            if (!IsValid(Node) || Node->GetOuter() != Graph) { ++InvalidNodes; continue; }
            auto N = MakeShared<FJsonObject>(); N->SetStringField(TEXT("name"), Node->GetName()); N->SetStringField(TEXT("guid"), Node->NodeGuid.ToString()); N->SetStringField(TEXT("class"), Node->GetClass()->GetPathName()); N->SetNumberField(TEXT("x"), Node->NodePosX); N->SetNumberField(TEXT("y"), Node->NodePosY);
            TArray<TSharedPtr<FJsonValue>> Pins;
            for (UEdGraphPin* Pin : Node->Pins)
            {
                if (PinCount >= 1024) { Truncated = true; break; } ++PinCount;
                if (!Pin || Pin->GetOwningNodeUnchecked() != Node) { ++InvalidPins; continue; }
                auto P = MakeShared<FJsonObject>(); P->SetStringField(TEXT("name"), Pin->PinName.ToString()); P->SetStringField(TEXT("guid"), Pin->PinId.ToString()); P->SetStringField(TEXT("direction"), Pin->Direction == EGPD_Input ? TEXT("input") : TEXT("output")); P->SetStringField(TEXT("category"), Pin->PinType.PinCategory.ToString()); P->SetBoolField(TEXT("orphaned"), Pin->bOrphanedPin);
                TArray<TSharedPtr<FJsonValue>> Links;
                for (UEdGraphPin* Other : Pin->LinkedTo) { if (LinkCount >= 2048) { Truncated = true; break; } ++LinkCount; UEdGraphNode* Owner = Other ? Other->GetOwningNodeUnchecked() : nullptr; if (!IsValid(Owner) || Owner->GetOuter() != Graph || !Graph->Nodes.Contains(Owner) || !Owner->Pins.Contains(Other)) { ++InvalidLinks; continue; } auto L = MakeShared<FJsonObject>(); L->SetStringField(TEXT("node_guid"), Owner->NodeGuid.ToString()); L->SetStringField(TEXT("pin_guid"), Other->PinId.ToString()); L->SetStringField(TEXT("pin_name"), Other->PinName.ToString()); Links.Add(MakeShared<FJsonValueObject>(L)); }
                P->SetArrayField(TEXT("links"), Links); Pins.Add(MakeShared<FJsonValueObject>(P));
            }
            N->SetArrayField(TEXT("pins"), Pins); Nodes.Add(MakeShared<FJsonValueObject>(N));
        }
        G->SetArrayField(TEXT("nodes"), Nodes); Graphs.Add(MakeShared<FJsonValueObject>(G));
    }
    auto Omissions = MakeShared<FJsonObject>(); Omissions->SetNumberField(TEXT("invalid_graphs"), Inventory.Invalid); Omissions->SetBoolField(TEXT("graph_cycle"), Inventory.bCycle); Omissions->SetBoolField(TEXT("graph_budget"), Inventory.bBudgetExhausted); Omissions->SetNumberField(TEXT("invalid_nodes"), InvalidNodes); Omissions->SetNumberField(TEXT("invalid_pins"), InvalidPins); Omissions->SetNumberField(TEXT("invalid_links"), InvalidLinks);
    Out->SetObjectField(TEXT("omissions"), Omissions); Out->SetArrayField(TEXT("variables"), Variables); Out->SetArrayField(TEXT("graphs"), Graphs); Out->SetBoolField(TEXT("truncated"), Truncated); Out->SetBoolField(TEXT("complete_for_scope"), !Truncated && Inventory.bComplete && !InvalidNodes && !InvalidPins && !InvalidLinks && bWidgetComplete && bComponentsComplete);
    return true;
}
