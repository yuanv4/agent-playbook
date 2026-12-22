#include "BlueprintBatch.h"
#include "BlueprintBatchInternal.h"
#include "BlueprintAssetResolver.h"
#include "BlueprintGraphInventory.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "EdGraphToken.h"
#include "Engine/Blueprint.h"
#include "K2Node_CallFunction.h"
#include "K2Node_Composite.h"
#include "K2Node_FunctionTerminator.h"
#include "K2Node_Timeline.h"
#include "K2Node_VariableGet.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/CompilerResultsLog.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "Kismet2/StructureEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "ScopedTransaction.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

namespace BlueprintBatchImplementation
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool SelectValue(const FBatchSelector& Selector, const FString& Kind, const FBatchContext& Context, FString& Value, bool& bGuid)
{
    bGuid = Selector.Kind != FBatchSelector::EKind::Name;
    if (Selector.Kind != FBatchSelector::EKind::Ref) { Value = Selector.Value; return true; }
    const FStableIdentity* Result = Context.Completed.Find(Selector.Value);
    if (!Result || Result->Kind != Kind) return false;
    Value = Result->Guid; return true;
}
UEdGraph* Graph(const FBatchContext& Context, const FBatchSelector& Selector)
{
    UBlueprint* BP = Context.Blueprint(); if (!BP) return nullptr;
    FString Value; bool bGuid = false; if (!SelectValue(Selector, TEXT("graph"), Context, Value, bGuid)) return nullptr;
    FGuid Guid; if (bGuid && !FGuid::Parse(Value, Guid)) return nullptr;
    const FBlueprintGraphInventory Inventory = CollectBlueprintGraphs(BP); if (!Inventory.bComplete) return nullptr;
    const TArray<UEdGraph*>& Graphs = Inventory.Graphs; UEdGraph* Found = nullptr;
    for (UEdGraph* G : Graphs) if (IsValid(G) && (bGuid ? G->GraphGuid == Guid : G->GetName().Equals(Value, ESearchCase::IgnoreCase))) { if (Found) return nullptr; Found = G; }
    return Found;
}
FBPVariableDescription* Variable(const FBatchContext& Context, const FBatchSelector& Selector)
{
    UBlueprint* BP = Context.Blueprint(); if (!BP) return nullptr;
    FString Value; bool bGuid = false; if (!SelectValue(Selector, TEXT("variable"), Context, Value, bGuid)) return nullptr;
    FGuid Guid; if (bGuid && !FGuid::Parse(Value, Guid)) return nullptr;
    FBPVariableDescription* Found = nullptr;
    for (FBPVariableDescription& V : BP->NewVariables) if (bGuid ? V.VarGuid == Guid : V.VarName.ToString().Equals(Value, ESearchCase::IgnoreCase)) { if (Found) return nullptr; Found = &V; }
    return Found;
}
UEdGraphNode* Node(const FBatchContext& Context, UEdGraph* G, const FBatchSelector& Selector)
{
    if (!Context.Blueprint() || !IsValid(G)) return nullptr;
    FString Value; bool bGuid = false; if (!SelectValue(Selector, TEXT("node"), Context, Value, bGuid)) return nullptr;
    FGuid Guid; if (bGuid && !FGuid::Parse(Value, Guid)) return nullptr;
    UEdGraphNode* Found = nullptr;
    for (UEdGraphNode* N : G->Nodes) if (IsValid(N) && N->GetOuter() == G && (bGuid ? N->NodeGuid == Guid : N->GetName().Equals(Value, ESearchCase::IgnoreCase))) { if (Found) return nullptr; Found = N; }
    return Found;
}
UEdGraphPin* Pin(const FBatchContext& Context, UEdGraph* G, const FBatchPinSelector& Selector)
{
    UEdGraphNode* N = Node(Context, G, Selector.Node); if (!N) return nullptr;
    UEdGraphPin* Found = nullptr;
    const EEdGraphPinDirection Direction = Selector.Direction == TEXT("input") ? EGPD_Input : EGPD_Output;
    for (UEdGraphPin* P : N->Pins) if (P && P->GetOwningNodeUnchecked() == N && !P->bOrphanedPin && P->Direction == Direction && P->PinName.ToString().Equals(Selector.Name, ESearchCase::IgnoreCase)) { if (Found) return nullptr; Found = P; }
    return Found;
}
bool NameAvailable(UBlueprint* BP, const FString& Name)
{
    if (!IsValid(BP) || Name.IsEmpty() || Name.Len() > 100 || !CollectBlueprintGraphs(BP).bComplete) return false;
    FKismetNameValidator Validator(BP);
    return Validator.IsValid(Name) == EValidatorResult::Ok && FBlueprintEditorUtils::IsGraphNameUnique(BP, FName(*Name));
}
bool AllowedCategory(const FString& Category)
{
    TArray<TSharedPtr<UEdGraphSchema_K2::FPinTypeTreeInfo>> Roots;
    GetDefault<UEdGraphSchema_K2>()->GetVariableTypeTree(Roots, ETypeTreeFilter::RootTypesOnly);
    for (const auto& Item : Roots) if (Item.IsValid() && Item->GetPinType(false).PinCategory.ToString() == Category) return true;
    return false;
}
bool Terminal(const FBatchTerminalType& In, FEdGraphTerminalType& Out, bool& DependencyLoadAttempted, FString& Error)
{
    if (!AllowedCategory(In.Category)) return Fail(Error, TEXT("variable_type_not_allowed"));
    const FName Category(*In.Category); UObject* Object = nullptr;
    const bool bSelf = In.Subcategory == UEdGraphSchema_K2::PSC_Self.ToString();
    if (!In.Subcategory.IsEmpty() && (!bSelf || !In.ObjectPath.IsEmpty() || (Category != UEdGraphSchema_K2::PC_Object && Category != UEdGraphSchema_K2::PC_SoftObject))) return Fail(Error, TEXT("variable_subcategory_not_supported"));
    if (!In.ObjectPath.IsEmpty())
    {
        if (!GetDefault<UEdGraphSchema_K2>()->DoesTypeHaveSubtypes(Category) && Category != UEdGraphSchema_K2::PC_Byte) return Fail(Error, TEXT("variable_type_object_not_allowed"));
        EBlueprintAssetKind Kind;
        if (Category == UEdGraphSchema_K2::PC_Struct) Kind = EBlueprintAssetKind::Struct;
        else if (Category == UEdGraphSchema_K2::PC_Enum || Category == UEdGraphSchema_K2::PC_Byte) Kind = EBlueprintAssetKind::Enum;
        else Kind = EBlueprintAssetKind::Class;
        FBlueprintAssetResolution Resolved = ResolveBlueprintAsset(In.ObjectPath, Kind); DependencyLoadAttempted |= Resolved.bLoadAttempted; Object = Resolved.Object.Get();
        if (!Object) { Error = Resolved.Error; return false; }
        if (UClass* Class = Cast<UClass>(Object)) { if (!UEdGraphSchema_K2::IsAllowableBlueprintVariableType(Class) || Class->HasAnyClassFlags(CLASS_Deprecated) || (Category == UEdGraphSchema_K2::PC_Interface) != Class->HasAnyClassFlags(CLASS_Interface)) return Fail(Error, TEXT("variable_type_not_allowed")); }
        else if (UScriptStruct* Struct = Cast<UScriptStruct>(Object)) { if (!UEdGraphSchema_K2::IsAllowableBlueprintVariableType(Struct) || FStructureEditorUtils::IsStructureValid(Struct, nullptr) != FStructureEditorUtils::EStructureError::Ok) return Fail(Error, TEXT("variable_type_not_allowed")); }
        else if (UEnum* Enum = Cast<UEnum>(Object)) { if (!UEdGraphSchema_K2::IsAllowableBlueprintVariableType(Enum)) return Fail(Error, TEXT("variable_type_not_allowed")); }
    }
    else if (GetDefault<UEdGraphSchema_K2>()->DoesTypeHaveSubtypes(Category) && !bSelf) return Fail(Error, TEXT("variable_type_missing_object"));
    Out.TerminalCategory = Category; Out.TerminalSubCategory = FName(*In.Subcategory); Out.TerminalSubCategoryObject = Object; Out.bTerminalIsConst = In.bConst; Out.bTerminalIsWeakPointer = In.bWeak;
    return true;
}
bool VariableType(const FBatchVariableType& In, FEdGraphPinType& Out, bool& DependencyLoadAttempted, FString& Error)
{
    if (In.Key.bConst || In.Key.bWeak || In.Value.bConst || In.Value.bWeak || In.bReference || In.bWrapper || In.bHasMember) return Fail(Error, TEXT("variable_type_flags_not_supported"));
    FEdGraphTerminalType Key, Value;
    if (!Terminal(In.Key, Key, DependencyLoadAttempted, Error)) return false;
    if (In.bHasValue && !Terminal(In.Value, Value, DependencyLoadAttempted, Error)) return false;
    Out.PinCategory = Key.TerminalCategory; Out.PinSubCategory = Key.TerminalSubCategory; Out.PinSubCategoryObject = Key.TerminalSubCategoryObject; Out.bIsUObjectWrapper = In.bWrapper;
    Out.ContainerType = In.Container == TEXT("array") ? EPinContainerType::Array : In.Container == TEXT("set") ? EPinContainerType::Set : In.Container == TEXT("map") ? EPinContainerType::Map : EPinContainerType::None;
    if (In.bHasValue) Out.PinValueType = Value;
    if ((Out.IsSet() || Out.IsMap()) && !FBlueprintEditorUtils::HasGetTypeHash(Out)) return Fail(Error, TEXT("variable_key_not_hashable"));
    return true;
}
bool AddVariable(FBatchContext& Context, const FAddBatchVariable& Data, FOperationResult& Result, FString& Error)
{
    FEdGraphPinType Type; if (!VariableType(Data.Type, Type, Result.bDependencyLoadAttempted, Error)) return false;
    UBlueprint* BP = Context.Blueprint(); if (!BP || !NameAvailable(BP, Data.Name)) return Fail(Error, TEXT("variable_name_unavailable"));
    Result.bMutationAttempted = true; BP->Modify(); BP = Context.Blueprint();
    if (!BP || !NameAvailable(BP, Data.Name) || (!Data.Type.Key.ObjectPath.IsEmpty() && (!Type.PinSubCategoryObject.IsValid() || Type.PinSubCategoryObject->GetPathName() != Data.Type.Key.ObjectPath)) || (Data.Type.bHasValue && !Data.Type.Value.ObjectPath.IsEmpty() && (!Type.PinValueType.TerminalSubCategoryObject.IsValid() || Type.PinValueType.TerminalSubCategoryObject->GetPathName() != Data.Type.Value.ObjectPath))) return Fail(Error, TEXT("variable_context_changed"));
    const bool Added = FBlueprintEditorUtils::AddMemberVariable(BP, FName(*Data.Name), Type);
    BP = Context.Blueprint(); if (!Added || !BP) return Fail(Error, TEXT("variable_add_failed_after_mutation"));
    FBatchSelector ByName; ByName.Value = Data.Name; FBPVariableDescription* V = Variable(Context, ByName);
    if (!V || !V->VarGuid.IsValid() || V->VarType != Type || V->VarType.bIsConst != Type.bIsConst || V->VarType.bIsWeakPointer != Type.bIsWeakPointer || V->VarType.bIsReference != Type.bIsReference || V->VarType.bIsUObjectWrapper != Type.bIsUObjectWrapper || (!Data.Type.Key.ObjectPath.IsEmpty() && (!Type.PinSubCategoryObject.IsValid() || Type.PinSubCategoryObject->GetPathName() != Data.Type.Key.ObjectPath)) || (Data.Type.bHasValue && !Data.Type.Value.ObjectPath.IsEmpty() && (!Type.PinValueType.TerminalSubCategoryObject.IsValid() || Type.PinValueType.TerminalSubCategoryObject->GetPathName() != Data.Type.Value.ObjectPath))) return Fail(Error, TEXT("variable_postcondition_failed"));
    FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = V->VarGuid.ToString(); if (Variable(Context, ByGuid) != V) return Fail(Error, TEXT("variable_identity_ambiguous"));
    Result.IdentityKind = TEXT("variable"); Result.Identity = ByGuid.Value; return true;
}
bool AddFunction(FBatchContext& Context, const FAddBatchFunction& Data, FOperationResult& Result, FString& Error)
{
    UBlueprint* BP = Context.Blueprint(); if (!BP || !NameAvailable(BP, Data.Name)) return Fail(Error, TEXT("function_name_unavailable"));
    Result.bMutationAttempted = true; BP->Modify(); BP = Context.Blueprint();
    if (!BP || !NameAvailable(BP, Data.Name)) return Fail(Error, TEXT("function_context_changed"));
    UEdGraph* Created = FBlueprintEditorUtils::CreateNewGraph(BP, FName(*Data.Name), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    TWeakObjectPtr<UEdGraph> Identity(Created); Created = nullptr; BP = Context.Blueprint();
    if (!BP || !Identity.IsValid() || Identity->GetOuter() != BP || Identity->GetName() != Data.Name) return Fail(Error, TEXT("function_create_context_changed"));
    FBlueprintEditorUtils::AddFunctionGraph<UClass>(BP, Identity.Get(), true, nullptr);
    BP = Context.Blueprint(); if (!BP || !Identity.IsValid() || !BP->FunctionGraphs.Contains(Identity.Get()) || Identity->GetName() != Data.Name || !Identity->GraphGuid.IsValid()) return Fail(Error, TEXT("function_postcondition_failed"));
    FBatchSelector ByName; ByName.Value = Data.Name; FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Identity->GraphGuid.ToString();
    if (Graph(Context, ByName) != Identity.Get() || Graph(Context, ByGuid) != Identity.Get()) return Fail(Error, TEXT("function_ambiguous"));
    Result.IdentityKind = TEXT("graph"); Result.Identity = ByGuid.Value; return true;
}
bool GraphStable(const FBatchContext& Context, const FBatchSelector& Selector, const TWeakObjectPtr<UEdGraph>& Identity, const FGuid& Guid, const FString& Name)
{
    FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Guid.ToString();
    return Guid.IsValid() && Identity.IsValid() && Graph(Context, Selector) == Identity.Get() && Graph(Context, ByGuid) == Identity.Get() && Identity->GraphGuid == Guid && Identity->GetName() == Name;
}
bool NodeStable(const FBatchContext& Context, const FBatchSelector& Selector, const TWeakObjectPtr<UEdGraph>& G, const FGuid& GraphGuid, const FString& GraphName, const TWeakObjectPtr<UEdGraphNode>& N)
{
    return GraphStable(Context, Selector, G, GraphGuid, GraphName) && N.IsValid() && N->GetOuter() == G.Get() && G->Nodes.Contains(N.Get());
}
bool AddGetter(FBatchContext& Context, const FAddBatchGetter& Data, FOperationResult& Result, FString& Error)
{
    UEdGraph* Current = Graph(Context, Data.Graph); FBPVariableDescription* Var = Variable(Context, Data.Variable);
    if (!Current || !Var || !Var->VarGuid.IsValid()) return Fail(Error, TEXT("selector_not_unique_or_missing"));
    TWeakObjectPtr<UEdGraph> G(Current); const FGuid GraphGuid = Current->GraphGuid, VariableGuid = Var->VarGuid; const FString GraphName = Current->GetName(), VariableName = Var->VarName.ToString();
    Var = nullptr; Current = nullptr;
    Result.bMutationAttempted = true; UBlueprint* BP = Context.Blueprint(); BP->Modify(); BP = nullptr;
    Var = Variable(Context, Data.Variable);
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !Var || Var->VarGuid != VariableGuid || Var->VarName.ToString() != VariableName) return Fail(Error, TEXT("getter_context_changed"));
    Var = nullptr; G->Modify();
    Var = Variable(Context, Data.Variable);
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !Var || Var->VarGuid != VariableGuid || Var->VarName.ToString() != VariableName) return Fail(Error, TEXT("getter_context_changed"));
    Var = nullptr;
    TWeakObjectPtr<UEdGraphNode> N(NewObject<UK2Node_VariableGet>(G.Get(), NAME_None, RF_Transactional));
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !N.IsValid() || N->GetOuter() != G.Get()) return Fail(Error, TEXT("getter_changed_during_create"));
    G->AddNode(N.Get(), false, false);
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N)) return Fail(Error, TEXT("getter_changed_during_create"));
    Var = Variable(Context, Data.Variable); BP = Context.Blueprint();
    if (!Var || Var->VarGuid != VariableGuid || Var->VarName.ToString() != VariableName || !BP || !BP->SkeletonGeneratedClass || !FindFProperty<FProperty>(BP->SkeletonGeneratedClass, FName(*VariableName))) return Fail(Error, TEXT("getter_variable_unavailable"));
    UK2Node_VariableGet* Getter = CastChecked<UK2Node_VariableGet>(N.Get()); FGuid MutableGuid = VariableGuid;
    Getter->VariableReference.SetSelfMember(FName(*VariableName), MutableGuid); Getter->NodePosX = Data.X; Getter->NodePosY = Data.Y; Getter->CreateNewGuid();
    Getter->PostPlacedNewNode(); Getter = nullptr;
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N)) return Fail(Error, TEXT("getter_changed_during_placement"));
    N->AllocateDefaultPins();
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N) || !N->NodeGuid.IsValid() || !N->FindPin(FName(*VariableName))) return Fail(Error, TEXT("getter_postcondition_failed"));
    const FGuid NodeGuid = N->NodeGuid; BP = Context.Blueprint(); FBlueprintEditorUtils::MarkBlueprintAsModified(BP); BP = nullptr;
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N) || N->NodeGuid != NodeGuid || N->NodePosX != Data.X || N->NodePosY != Data.Y || !N->FindPin(FName(*VariableName))) return Fail(Error, TEXT("getter_changed_after_notification"));
    Getter = Cast<UK2Node_VariableGet>(N.Get()); if (!Getter || Getter->VariableReference.GetMemberGuid() != VariableGuid || Getter->VariableReference.GetMemberName() != FName(*VariableName) || !Getter->VariableReference.IsSelfContext()) return Fail(Error, TEXT("getter_variable_changed"));
    FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = NodeGuid.ToString(); if (Node(Context, G.Get(), ByGuid) != N.Get()) return Fail(Error, TEXT("node_identity_ambiguous"));
    Result.IdentityKind = TEXT("node"); Result.Identity = ByGuid.Value; return true;
}
UFunction* Function(const FBatchContext& Context, const FAddBatchCall& Data, UEdGraph* Target, bool& DependencyLoadAttempted)
{
    UBlueprint* BP = Context.Blueprint(); if (!BP || !IsValid(Target) || !BP->SkeletonGeneratedClass) return nullptr;
    const TWeakObjectPtr<UEdGraph> TargetIdentity(Target); Target = nullptr; BP = nullptr;
    UFunction* Found = nullptr;
    if (Data.bExternal) {
        const FBlueprintAssetResolution Owner = ResolveBlueprintAsset(Data.Owner, EBlueprintAssetKind::Class); DependencyLoadAttempted |= Owner.bLoadAttempted;
        UClass* Class = Cast<UClass>(Owner.Object.Get()); if (!Class) return nullptr;
        Found = Class->FindFunctionByName(FName(*Data.FunctionName), EIncludeSuperFlag::ExcludeSuper);
        if (!Found || Found->GetOuterUClass() != Class || Found->GetName() != Data.FunctionName) return nullptr;
    } else {
        BP = Context.Blueprint(); UEdGraph* Source = Graph(Context, Data.LocalFunction); if (!BP || !BP->SkeletonGeneratedClass || !Source || !BP->FunctionGraphs.Contains(Source)) return nullptr;
        Found = BP->SkeletonGeneratedClass->FindFunctionByName(Source->GetFName(), EIncludeSuperFlag::ExcludeSuper);
    }
    TWeakObjectPtr<UFunction> FunctionIdentity(Found); Found = nullptr; BP = Context.Blueprint(); Target = TargetIdentity.Get();
    if (!BP || !BP->SkeletonGeneratedClass || !Target || !FunctionIdentity.IsValid()) return nullptr;
    const auto* Schema = Cast<UEdGraphSchema_K2>(Target->GetSchema());
    const uint32 Types = UEdGraphSchema_K2::FT_Imperative | UEdGraphSchema_K2::FT_Pure | UEdGraphSchema_K2::FT_Const | UEdGraphSchema_K2::FT_Protected;
    const bool Allowed = Schema && Schema->CanFunctionBeUsedInGraph(BP->SkeletonGeneratedClass, FunctionIdentity.Get(), Target, Types, false);
    return Allowed && Context.Blueprint() && TargetIdentity.IsValid() && FunctionIdentity.IsValid() ? FunctionIdentity.Get() : nullptr;
}
bool AddCall(FBatchContext& Context, const FAddBatchCall& Data, FOperationResult& Result, FString& Error)
{
    UEdGraph* Current = Graph(Context, Data.Graph); if (!Current) return Fail(Error, TEXT("selector_not_unique_or_missing"));
    TWeakObjectPtr<UEdGraph> G(Current); const FGuid GraphGuid = Current->GraphGuid; const FString GraphName = Current->GetName();
    if (!Function(Context, Data, Current, Result.bDependencyLoadAttempted) || !GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("function_not_callable_in_graph"));
    Result.bMutationAttempted = true; UBlueprint* BP = Context.Blueprint(); BP->Modify();
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("call_context_changed"));
    G->Modify(); if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("call_context_changed"));
    TWeakObjectPtr<UEdGraphNode> N(NewObject<UK2Node_CallFunction>(G.Get(), NAME_None, RF_Transactional));
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !N.IsValid() || N->GetOuter() != G.Get()) return Fail(Error, TEXT("call_changed_during_create"));
    G->AddNode(N.Get(), false, false);
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N)) return Fail(Error, TEXT("call_changed_during_create"));
    UFunction* Target = Function(Context, Data, G.Get(), Result.bDependencyLoadAttempted);
    if (!Target || !NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N)) return Fail(Error, TEXT("call_function_changed"));
    UK2Node_CallFunction* Call = CastChecked<UK2Node_CallFunction>(N.Get()); Call->SetFromFunction(Target); Call->NodePosX = Data.X; Call->NodePosY = Data.Y; Call->CreateNewGuid(); Call->PostPlacedNewNode(); Call = nullptr; Target = nullptr;
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N)) return Fail(Error, TEXT("call_changed_during_placement"));
    N->AllocateDefaultPins();
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N) || !N->NodeGuid.IsValid() || N->Pins.Num() == 0) return Fail(Error, TEXT("call_postcondition_failed"));
    const FGuid NodeGuid = N->NodeGuid; BP = Context.Blueprint(); FBlueprintEditorUtils::MarkBlueprintAsModified(BP); BP = nullptr;
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N) || N->NodeGuid != NodeGuid || N->NodePosX != Data.X || N->NodePosY != Data.Y || N->Pins.Num() == 0) return Fail(Error, TEXT("call_changed_after_notification"));
    const TWeakObjectPtr<UFunction> Expected(Function(Context, Data, G.Get(), Result.bDependencyLoadAttempted));
    if (!NodeStable(Context, Data.Graph, G, GraphGuid, GraphName, N) || !Expected.IsValid()) return Fail(Error, TEXT("call_function_changed"));
    Call = Cast<UK2Node_CallFunction>(N.Get()); if (!Call || Call->FunctionReference.GetMemberName() != Expected->GetFName()) return Fail(Error, TEXT("call_function_changed"));
    if (Data.bExternal) { if (Call->GetTargetFunction() != Expected.Get()) return Fail(Error, TEXT("call_function_changed")); }
    else { UEdGraph* Local = Graph(Context, Data.LocalFunction); if (!Local || Call->FunctionReference.GetMemberGuid() != Local->GraphGuid) return Fail(Error, TEXT("call_function_changed")); }
    FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = NodeGuid.ToString(); if (Node(Context, G.Get(), ByGuid) != N.Get()) return Fail(Error, TEXT("node_identity_ambiguous"));
    Result.IdentityKind = TEXT("node"); Result.Identity = ByGuid.Value; return true;
}
bool DeleteNodes(FBatchContext& Context, const FBatchDeleteNodes& Data, FOperationResult& Result, FString& Error)
{
    UBlueprint* BP = Context.Blueprint();
    const TWeakObjectPtr<UEdGraph> G(Graph(Context, Data.Graph));
    if (!BP || !G.IsValid() || G->GetOuter() != BP || !BP->UbergraphPages.Contains(G.Get()) || !G->bEditable
        || !Cast<UEdGraphSchema_K2>(G->GetSchema())) return Fail(Error, TEXT("delete_nodes_requires_event_graph"));
    if (G->Nodes.Num() != Data.ExpectedNodeCount) return Fail(Error, TEXT("delete_nodes_count_mismatch"));
    const FGuid GraphGuid = G->GraphGuid;
    const FString GraphName = G->GetName();
    TMap<FGuid, TWeakObjectPtr<UEdGraphNode>> Remaining;
    for (UEdGraphNode* N : G->Nodes)
    {
        if (!IsValid(N) || N->GetOuter() != G.Get() || !N->NodeGuid.IsValid() || Remaining.Contains(N->NodeGuid))
            return Fail(Error, TEXT("delete_nodes_invalid_identity"));
        Remaining.Add(N->NodeGuid, TWeakObjectPtr<UEdGraphNode>(N));
    }
    // Engine deletion can invoke graph callbacks. Never retarget a replacement node.
    const auto Stable = [&]()
    {
        if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || G->GetOuter() != BP || !BP->UbergraphPages.Contains(G.Get())
            || !G->bEditable || !Cast<UEdGraphSchema_K2>(G->GetSchema()) || G->Nodes.Num() != Remaining.Num()) return false;
        TSet<FGuid> Seen;
        for (UEdGraphNode* N : G->Nodes)
        {
            if (!IsValid(N) || N->GetOuter() != G.Get() || Remaining.FindRef(N->NodeGuid).Get() != N || Seen.Contains(N->NodeGuid)) return false;
            Seen.Add(N->NodeGuid);
        }
        return true;
    };
    const auto Deletable = [&](const FGuid& Id)
    {
        UEdGraphNode* N = Remaining.FindRef(Id).Get();
        if (!N || N->IsA<UK2Node_FunctionTerminator>() || N->IsA<UK2Node_Composite>() || N->IsA<UK2Node_Timeline>()) return false;
        for (UEdGraphPin* P : N->Pins)
        {
            if (!P || P->WasTrashed() || P->GetOwningNodeUnchecked() != N) return false;
            for (UEdGraphPin* Link : P->LinkedTo)
            {
                UEdGraphNode* Owner = Link ? Link->GetOwningNodeUnchecked() : nullptr;
                if (!IsValid(Owner) || Link->WasTrashed() || Remaining.FindRef(Owner->NodeGuid).Get() != Owner
                    || !Owner->Pins.Contains(Link) || !Link->LinkedTo.Contains(P)) return false;
            }
        }
        return N->CanUserDeleteNode() && Stable();
    };
    if (!Stable()) return Fail(Error, TEXT("delete_nodes_invalid_graph"));
    for (const FGuid& Id : Data.NodeGuids)
        if (!Deletable(Id)) return Fail(Error, TEXT("delete_nodes_missing_or_protected"));

    Result.bMutationAttempted = true;
    BP->Modify();
    if (!Stable()) return Fail(Error, TEXT("delete_nodes_context_changed"));
    G->Modify();
    for (const FGuid& Id : Data.NodeGuids)
    {
        if (!Stable() || !Deletable(Id)) return Fail(Error, TEXT("delete_nodes_context_changed"));
        Remaining.FindChecked(Id)->Modify();
        if (!Stable() || !Deletable(Id)) return Fail(Error, TEXT("delete_nodes_context_changed"));
        // RemoveNode clears watches and breakpoints, then DestroyNode calls Graph->RemoveNode and breaks links.
        FBlueprintEditorUtils::RemoveNode(BP, Remaining.FindChecked(Id).Get(), /*bDontRecompile=*/true);
        Remaining.Remove(Id);
    }
    if (!Stable()) return Fail(Error, TEXT("delete_nodes_postcondition_failed"));
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
    return Stable() || Fail(Error, TEXT("delete_nodes_changed_after_notification"));
}

bool Connect(FBatchContext& Context, const FBatchConnect& Data, FOperationResult& Result, FString& Error)
{
    UEdGraph* Current = Graph(Context, Data.Graph); if (!Current) return Fail(Error, TEXT("selector_not_unique_or_missing"));
    TWeakObjectPtr<UEdGraph> G(Current); const FGuid GraphGuid = Current->GraphGuid; const FString GraphName = Current->GetName();
    UEdGraphPin* A = Pin(Context, Current, Data.A); UEdGraphPin* B = Pin(Context, Current, Data.B);
    if (!A || !B || A == B) return Fail(Error, TEXT("pin_selector_not_unique_or_missing"));
    const auto* Schema = Cast<UEdGraphSchema_K2>(Current->GetSchema()); if (!Schema || Schema->CanCreateConnection(A, B).Response != CONNECT_RESPONSE_MAKE) return Fail(Error, TEXT("connection_not_allowed"));
    A = nullptr; B = nullptr; Schema = nullptr; Current = nullptr;
    UBlueprint* BP = Context.Blueprint(); if (!BP || !GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("connection_context_changed"));
    Result.bMutationAttempted = true; BP->Modify(); BP = nullptr;
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("connection_context_changed"));
    G->Modify(); if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("connection_context_changed"));
    A = Pin(Context, G.Get(), Data.A); B = Pin(Context, G.Get(), Data.B); if (!A || !B) return Fail(Error, TEXT("connection_context_changed"));
    TWeakObjectPtr<UEdGraphNode> ANode(A->GetOwningNode()), BNode(B->GetOwningNode()); A = nullptr; B = nullptr;
    if (!ANode.IsValid() || !BNode.IsValid()) return Fail(Error, TEXT("connection_context_changed"));
    ANode->Modify();
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !ANode.IsValid() || !BNode.IsValid() || !G->Nodes.Contains(ANode.Get()) || !G->Nodes.Contains(BNode.Get())) return Fail(Error, TEXT("connection_context_changed"));
    BNode->Modify();
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !ANode.IsValid() || !BNode.IsValid() || !G->Nodes.Contains(ANode.Get()) || !G->Nodes.Contains(BNode.Get())) return Fail(Error, TEXT("connection_context_changed"));
    A = Pin(Context, G.Get(), Data.A); B = Pin(Context, G.Get(), Data.B); Schema = Cast<UEdGraphSchema_K2>(G->GetSchema());
    if (!A || !B || A->GetOwningNode() != ANode.Get() || B->GetOwningNode() != BNode.Get() || !Schema) return Fail(Error, TEXT("connection_context_changed"));
    const bool Allowed = Schema->CanCreateConnection(A, B).Response == CONNECT_RESPONSE_MAKE; A = nullptr; B = nullptr; Schema = nullptr;
    if (!Allowed || !GraphStable(Context, Data.Graph, G, GraphGuid, GraphName) || !ANode.IsValid() || !BNode.IsValid()) return Fail(Error, TEXT("connection_context_changed"));
    A = Pin(Context, G.Get(), Data.A); B = Pin(Context, G.Get(), Data.B); Schema = Cast<UEdGraphSchema_K2>(G->GetSchema());
    if (!A || !B || A->GetOwningNode() != ANode.Get() || B->GetOwningNode() != BNode.Get() || !Schema) return Fail(Error, TEXT("connection_context_changed"));
    const bool Connected = Schema->TryCreateConnection(A, B); A = nullptr; B = nullptr; Schema = nullptr;
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("connection_changed_after_mutation"));
    A = Pin(Context, G.Get(), Data.A); B = Pin(Context, G.Get(), Data.B);
    if (!Connected || !A || !B || A->GetOwningNode() != ANode.Get() || B->GetOwningNode() != BNode.Get() || !A->LinkedTo.Contains(B) || !B->LinkedTo.Contains(A)) return Fail(Error, TEXT("connection_postcondition_failed"));
    A = nullptr; B = nullptr; BP = Context.Blueprint(); FBlueprintEditorUtils::MarkBlueprintAsModified(BP); BP = nullptr;
    if (!GraphStable(Context, Data.Graph, G, GraphGuid, GraphName)) return Fail(Error, TEXT("connection_changed_after_notification"));
    A = Pin(Context, G.Get(), Data.A); B = Pin(Context, G.Get(), Data.B);
    if (!A || !B || A->GetOwningNode() != ANode.Get() || B->GetOwningNode() != BNode.Get() || !A->LinkedTo.Contains(B) || !B->LinkedTo.Contains(A)) return Fail(Error, TEXT("connection_changed_after_notification"));
    return true;
}
}
