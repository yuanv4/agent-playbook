#include "GraphEditing.h"
#include "BridgeUtils.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "K2Node_IfThenElse.h"
#include "K2Node_ExecutionSequence.h"
#include "K2Node_CallFunction.h"
#include "K2Node_ComponentBoundEvent.h"
#include "WidgetBlueprint.h"
#include "WidgetGraphSchema.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "K2Node_FunctionEntry.h"
#include "K2Node_VariableGet.h"
#include "K2Node_VariableSet.h"
#include "UObject/UnrealType.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "ScopedTransaction.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#if WITH_DEV_AUTOMATION_TESTS
#include "Misc/AutomationTest.h"
#endif

namespace
{
bool GraphEditFail(FString& Error, const TCHAR* Code) { Error = Code; return false; }

bool Fields(const TSharedRef<FJsonObject>& Object, std::initializer_list<const TCHAR*> Names)
{
    if (Object->Values.Num() != static_cast<int32>(Names.size())) return false;
    for (const TCHAR* Name : Names) if (!Object->HasField(Name)) return false;
    return true;
}

bool Integer(const TSharedRef<FJsonObject>& Object, const TCHAR* Name, int32& Out)
{
    double Value;
    if (!Object->TryGetNumberField(Name, Value) || Value < -1000000 || Value > 1000000 || Value != FMath::TruncToDouble(Value)) return false;
    Out = static_cast<int32>(Value);
    return true;
}

UEdGraphNode* FindNode(UEdGraph* Graph, const FString& Text)
{
    FGuid Guid;
    if (!FGuid::Parse(Text, Guid) || !Guid.IsValid()) return nullptr;
    UEdGraphNode* Found = nullptr;
    for (UEdGraphNode* Node : Graph->Nodes) if (Node && Node->NodeGuid == Guid)
    {
        if (Found) return nullptr;
        Found = Node;
    }
    return Found;
}

UEdGraphPin* FindPin(UEdGraph* Graph, const TSharedPtr<FJsonObject>& Spec)
{
    if (!Spec.IsValid() || !Fields(Spec.ToSharedRef(), {TEXT("node_guid"), TEXT("pin_name"), TEXT("direction"), TEXT("id"), TEXT("category"), TEXT("subcategory"), TEXT("subcategory_object"), TEXT("container"), TEXT("is_reference"), TEXT("is_const")})) return nullptr;
    FString Guid, Name, Direction, IdText, Category, Subcategory, Object;
    FGuid Id; int32 Container; bool Reference, Const;
    if (!Spec->TryGetStringField(TEXT("node_guid"), Guid) || !Spec->TryGetStringField(TEXT("pin_name"), Name) ||
        !Spec->TryGetStringField(TEXT("direction"), Direction) || !Spec->TryGetStringField(TEXT("id"), IdText) ||
        !FGuid::Parse(IdText, Id) || !Id.IsValid() || !Spec->TryGetStringField(TEXT("category"), Category) ||
        !Spec->TryGetStringField(TEXT("subcategory"), Subcategory) || !Spec->TryGetStringField(TEXT("subcategory_object"), Object) ||
        !Integer(Spec.ToSharedRef(), TEXT("container"), Container) || !Spec->TryGetBoolField(TEXT("is_reference"), Reference) ||
        !Spec->TryGetBoolField(TEXT("is_const"), Const) || Name.IsEmpty() || Name.Len() > 128 ||
        (Direction != TEXT("input") && Direction != TEXT("output"))) return nullptr;
    UEdGraphNode* Node = FindNode(Graph, Guid);
    if (!Node) return nullptr;
    UEdGraphPin* Found = nullptr;
    for (UEdGraphPin* Pin : Node->Pins) if (Pin && Pin->PinName.ToString() == Name &&
        Pin->Direction == (Direction == TEXT("input") ? EGPD_Input : EGPD_Output))
    {
        if (Found) return nullptr;
        Found = Pin;
    }
    if (!Found || Found->PinId != Id || Found->PinType.PinCategory.ToString() != Category ||
        Found->PinType.PinSubCategory.ToString() != Subcategory || ObjectPath(Found->PinType.PinSubCategoryObject.Get()) != Object ||
        static_cast<int32>(Found->PinType.ContainerType) != Container || Found->PinType.bIsReference != Reference || Found->PinType.bIsConst != Const) return nullptr;
    for (UEdGraphPin* Pin : Node->Pins) if (Pin && Pin != Found && Pin->PinId == Id) return nullptr;
    return Found;
}

bool LinksMatch(UEdGraphPin* Pin, const TArray<TSharedPtr<FJsonValue>>* Expected)
{
    if (!Expected || Expected->Num() != Pin->LinkedTo.Num()) return false;
    TArray<UEdGraphPin*> Actual = Pin->LinkedTo;
    for (const auto& Item : *Expected)
    {
        const TSharedPtr<FJsonObject>* Obj = nullptr;
        if (!Item.IsValid() || !Item->TryGetObject(Obj) || !Obj || !Obj->IsValid() ||
            !Fields(Obj->ToSharedRef(), {TEXT("node_guid"),TEXT("pin_id"),TEXT("pin_name"),TEXT("direction")})) return false;
        FString NodeText, PinText, Name, Direction; FGuid NodeId, PinId;
        if (!(*Obj)->TryGetStringField(TEXT("node_guid"), NodeText) || !FGuid::Parse(NodeText, NodeId) || !NodeId.IsValid() ||
            !(*Obj)->TryGetStringField(TEXT("pin_id"), PinText) || !FGuid::Parse(PinText, PinId) || !PinId.IsValid() ||
            !(*Obj)->TryGetStringField(TEXT("pin_name"), Name) || !(*Obj)->TryGetStringField(TEXT("direction"), Direction)) return false;
        int32 Match = INDEX_NONE;
        for (int32 I = 0; I < Actual.Num(); ++I)
        {
            UEdGraphPin* Link = Actual[I];
            if (Link && Link->GetOwningNode() && Link->GetOwningNode()->NodeGuid == NodeId && Link->PinId == PinId &&
                Link->PinName.ToString() == Name && (Link->Direction == EGPD_Input ? TEXT("input") : TEXT("output")) == Direction)
            { if (Match != INDEX_NONE) return false; Match = I; }
        }
        if (Match == INDEX_NONE) return false;
        UEdGraphPin* Matched = Actual[Match];
        UEdGraphNode* Owner = Matched->GetOwningNode();
        if (!Owner || FindNode(Pin->GetOwningNode()->GetGraph(), NodeText) != Owner) return false;
        for (UEdGraphPin* Other : Owner->Pins) if (Other && Other != Matched && Other->PinId == PinId) return false;
        Actual.RemoveAt(Match);
    }
    return Actual.Num() == 0;
}

constexpr bool IsCheckedCallTarget(const void* Resolved, const void* Generated, const void* Skeleton)
{
    return Resolved && (Resolved == Generated || Resolved == Skeleton);
}
static_assert(!IsCheckedCallTarget(nullptr, nullptr, nullptr), "A null call target is never valid");

constexpr bool UnexpectedGraphIdentity(bool IsTarget, bool IsSource, bool MatchesTargetGuid, bool MatchesSourceGuid)
{
    return (MatchesTargetGuid && !IsTarget) || (MatchesSourceGuid && !IsSource);
}
static_assert(!UnexpectedGraphIdentity(false, true, false, true), "Source graph owns its GUID");
static_assert(UnexpectedGraphIdentity(false, false, false, true), "Duplicate source GUID is rejected");
static_assert(UnexpectedGraphIdentity(false, true, true, true), "Source cannot reuse target GUID");

bool CallGraphIdentitiesMatch(const TArray<UEdGraph*>& Graphs, const UEdGraph* Target, const UEdGraph* Source, const FGuid& TargetGuid, const FGuid& SourceGuid)
{
    if (!Target || !Source || Target == Source || !TargetGuid.IsValid() || !SourceGuid.IsValid() || TargetGuid == SourceGuid ||
        Target->GraphGuid != TargetGuid || Source->GraphGuid != SourceGuid) return false;
    int32 TargetMatches = 0, SourceMatches = 0;
    for (const UEdGraph* Current : Graphs)
    {
        if (!Current) continue;
        const bool IsTarget = Current == Target, IsSource = Current == Source;
        if (UnexpectedGraphIdentity(IsTarget, IsSource, Current->GraphGuid == TargetGuid, Current->GraphGuid == SourceGuid)) return false;
        if (IsTarget) ++TargetMatches;
        if (IsSource) ++SourceMatches;
    }
    return TargetMatches == 1 && SourceMatches == 1;
}

bool CallFunctionStillMatches(UFunction* Function, UClass* Owner, FName Name, uint32 Flags)
{
    if (!IsValid(Function) || !IsValid(Owner) || Function->GetOuterUClass() != Owner || Function->GetFName() != Name ||
        static_cast<uint32>(Function->FunctionFlags) != Flags || Function->GetSuperFunction() || !UEdGraphSchema_K2::CanUserKismetCallFunction(Function)) return false;
    int32 Matches = 0;
    for (TFieldIterator<UFunction> It(Owner, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        if (It->GetFName() == Name) { if (*It != Function) return false; ++Matches; }
    if (Matches != 1) return false;
    for (TFieldIterator<FProperty> It(Function, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        if (It->HasAnyPropertyFlags(CPF_Parm)) return false;
    const TCHAR* Forbidden[] = {TEXT("Latent"), TEXT("WorldContext"), TEXT("DefaultToSelf"), TEXT("HideSelfPin"), TEXT("BlueprintInternalUseOnly"), TEXT("DeprecatedFunction"), TEXT("ExpandEnumAsExecs"), TEXT("ExpandBoolAsExecs"), TEXT("CustomStructureParam"), TEXT("ArrayParm"), TEXT("ArrayTypeDependentParams"), TEXT("DeterminesOutputType"), TEXT("DynamicOutputParam"), TEXT("CompactNodeTitle"), TEXT("UnsafeDuringActorConstruction")};
    for (const TCHAR* Key : Forbidden) if (Function->HasMetaData(Key)) return false;
    return true;
}

void Attempt(const TSharedRef<FJsonObject>& Result)
{
    Result->SetBoolField(TEXT("mutation_attempted"), true);
    FJsonValues Effects;
    AddString(Effects, TEXT("transactional graph edit; schema and node callbacks may affect other state; no automatic rollback, compile or save"));
    Result->SetArrayField(TEXT("side_effects"), Effects);
}
}

bool ApplyGraphEdit(UBlueprint* BP, const TSharedRef<FJsonObject>& Operation,
    const TSharedRef<FJsonObject>& Result, FString& Error)
{
    Error.Reset();
    Result->SetBoolField(TEXT("mutation_attempted"), false);
    Result->SetArrayField(TEXT("side_effects"), FJsonValues());
    FString DisabledOp;
    if (Operation->TryGetStringField(TEXT("op"), DisabledOp) &&
        (DisabledOp == TEXT("graph_add_call_node") || DisabledOp == TEXT("graph_add_node") ||
         DisabledOp == TEXT("graph_add_widget_variable_node") || DisabledOp == TEXT("graph_add_library_call")))
    {
        Result->SetStringField(TEXT("op"), DisabledOp);
        return GraphEditFail(Error, TEXT("graph_node_creation_disabled_pending_reentrancy_validation"));
    }
    if (!IsInGameThread() || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading() || (GEditor && GEditor->PlayWorld)) return GraphEditFail(Error, TEXT("editor_busy"));
    if (!IsValid(BP) || BP->bBeingCompiled) return GraphEditFail(Error, TEXT("blueprint_unavailable"));
    bool ExpectedDirty;
    if (!Operation->TryGetBoolField(TEXT("expected_dirty"), ExpectedDirty)) return GraphEditFail(Error, TEXT("invalid_operation"));
    if (BP->GetOutermost()->IsDirty() != ExpectedDirty) return GraphEditFail(Error, TEXT("expected_dirty_mismatch"));
    FString Op, GraphPath, GraphGuidText; FGuid GraphGuid;
    if (!Operation->TryGetStringField(TEXT("op"), Op) || !Operation->TryGetStringField(TEXT("graph_path"), GraphPath) ||
        !Operation->TryGetStringField(TEXT("graph_guid"), GraphGuidText) || !FGuid::Parse(GraphGuidText, GraphGuid) || !GraphGuid.IsValid()) return GraphEditFail(Error, TEXT("invalid_operation"));
    Result->SetStringField(TEXT("op"), Op);
    TArray<UEdGraph*> Graphs;
    BP->GetAllGraphs(Graphs);
    UEdGraph* Graph = nullptr;
    for (UEdGraph* Candidate : Graphs) if (Candidate && ObjectPath(Candidate) == GraphPath)
    {
        if (Graph) return GraphEditFail(Error, TEXT("ambiguous_graph"));
        Graph = Candidate;
    }
    if (!Graph || Graph->GraphGuid != GraphGuid || !Graph->GetSchema() ||
        (Graph->GetSchema()->GetClass() != UEdGraphSchema_K2::StaticClass() &&
         !((Op == TEXT("graph_add_widget_click") && Graph->GetSchema()->GetClass() == UWidgetGraphSchema::StaticClass()) ||
           ((Op == TEXT("graph_add_widget_variable_node") || Op == TEXT("graph_add_library_call")) && Graph->GetSchema()->GetClass() == UWidgetGraphSchema::StaticClass()))))
        return GraphEditFail(Error, TEXT("graph_not_found_or_unsupported"));
    for (UEdGraph* Candidate : Graphs) if (Candidate && Candidate != Graph && Candidate->GraphGuid == GraphGuid) return GraphEditFail(Error, TEXT("ambiguous_graph"));
    const UEdGraphSchema* Schema = Graph->GetSchema();

    if (Op == TEXT("graph_add_widget_click"))
    {
        FString WidgetPath, WidgetName; int32 X, Y, Count;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("expected_node_count"), TEXT("widget_path"), TEXT("widget_name"), TEXT("x"), TEXT("y")}) ||
            !Operation->TryGetStringField(TEXT("widget_path"), WidgetPath) || WidgetPath.IsEmpty() || WidgetPath.Len() > 1024 ||
            !Operation->TryGetStringField(TEXT("widget_name"), WidgetName) || WidgetName.IsEmpty() || WidgetName.Len() > 100 ||
            !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        if (!WBP || !IsValid(WBP->WidgetTree) || !BP->IsUpToDate() || !IsValid(BP->SkeletonGeneratedClass) ||
            Count != Graph->Nodes.Num() || FBlueprintEditorUtils::IsGraphReadOnly(Graph) || !BP->UbergraphPages.Contains(Graph) ||
            !GetDefault<UK2Node_ComponentBoundEvent>()->IsCompatibleWithGraph(Graph)) return GraphEditFail(Error, TEXT("widget_event_state_mismatch"));
        TArray<UWidget*> Widgets; WBP->WidgetTree->GetAllWidgets(Widgets);
        UWidget* Widget = nullptr;
        for (UWidget* Candidate : Widgets) if (Candidate && (ObjectPath(Candidate) == WidgetPath || Candidate->GetName().Equals(WidgetName, ESearchCase::IgnoreCase)))
        {
            if (Widget || ObjectPath(Candidate) != WidgetPath || Candidate->GetName() != WidgetName) return GraphEditFail(Error, TEXT("widget_state_mismatch"));
            Widget = Candidate;
        }
        if (!IsValid(Widget) || Widget->GetClass() != UButton::StaticClass() || !Widget->bIsVariable || Widget->GetOuter() != WBP->WidgetTree) return GraphEditFail(Error, TEXT("widget_state_mismatch"));
        FObjectProperty* Property = FindFProperty<FObjectProperty>(BP->SkeletonGeneratedClass, Widget->GetFName());
        FMulticastDelegateProperty* Delegate = FindFProperty<FMulticastDelegateProperty>(UButton::StaticClass(), GET_MEMBER_NAME_CHECKED(UButton, OnClicked));
        if (!Property || Property->GetOwnerStruct() != BP->SkeletonGeneratedClass || Property->PropertyClass != UButton::StaticClass() || Property->ArrayDim != 1 ||
            !Delegate || Delegate->GetOwnerStruct() != UButton::StaticClass() || !Delegate->HasAnyPropertyFlags(CPF_BlueprintAssignable) || !Delegate->SignatureFunction ||
            ObjectPath(Delegate->SignatureFunction) != TEXT("/Script/UMG.OnButtonClickedEvent__DelegateSignature") || !Delegate->SignatureFunction->HasAllFunctionFlags(FUNC_Delegate | FUNC_MulticastDelegate) || Delegate->SignatureFunction->NumParms != 0) return GraphEditFail(Error, TEXT("widget_event_signature_mismatch"));
        for (TFieldIterator<FProperty> It(Delegate->SignatureFunction, EFieldIteratorFlags::ExcludeSuper); It; ++It)
            if (It->HasAnyPropertyFlags(CPF_Parm)) return GraphEditFail(Error, TEXT("widget_event_signature_mismatch"));
        for (UEdGraph* Current : Graphs) if (Current) for (UEdGraphNode* Existing : Current->Nodes)
            if (const UK2Node_ComponentBoundEvent* Event = Cast<UK2Node_ComponentBoundEvent>(Existing))
                if (Event->ComponentPropertyName == Widget->GetFName() && Event->DelegatePropertyName == Delegate->GetFName()) return GraphEditFail(Error, TEXT("widget_event_already_exists"));
        const FName CheckedWidgetName = Widget->GetFName();
        const FName CheckedDelegateName = Delegate->GetFName();
        const TWeakObjectPtr<UBlueprint> BlueprintIdentity(BP);
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<UWidgetTree> TreeIdentity(WBP->WidgetTree);
        const TWeakObjectPtr<UWidget> WidgetIdentity(Widget);
        const TWeakObjectPtr<UClass> SkeletonIdentity(BP->SkeletonGeneratedClass.Get());
        const TWeakObjectPtr<const UEdGraphSchema> SchemaIdentity(Schema);
        TArray<TWeakObjectPtr<UEdGraphNode>> OriginalNodes;
        for (UEdGraphNode* Existing : Graph->Nodes)
        {
            if (!IsValid(Existing)) return GraphEditFail(Error, TEXT("widget_event_state_mismatch"));
            OriginalNodes.Add(Existing);
        }
        // Reacquire reflected fields after each external notification; never dereference
        // a field cached across Modify or structural compilation.
        auto Refresh = [&](UK2Node_ComponentBoundEvent* Added, bool bBeforeCreate) -> bool
        {
            Property = nullptr; Delegate = nullptr;
            if (IsLoading() || IsAsyncLoading()) return false;
            if (!BlueprintIdentity.IsValid() || !GraphIdentity.IsValid() || !TreeIdentity.IsValid() || !WidgetIdentity.IsValid() ||
                !SchemaIdentity.IsValid() || BP->bBeingCompiled || WBP->WidgetTree != TreeIdentity.Get() ||
                Graph->GetSchema() != SchemaIdentity.Get() || Graph->GetOuter() != BP ||
                ObjectPath(Graph) != GraphPath || Graph->GraphGuid != GraphGuid || FBlueprintEditorUtils::IsGraphReadOnly(Graph) ||
                !GetDefault<UK2Node_ComponentBoundEvent>()->IsCompatibleWithGraph(Graph) || !IsValid(BP->SkeletonGeneratedClass)) return false;
            if (bBeforeCreate && (!SkeletonIdentity.IsValid() || BP->SkeletonGeneratedClass != SkeletonIdentity.Get() || !BP->IsUpToDate())) return false;
            int32 UberMembers = 0;
            for (UEdGraph* Page : BP->UbergraphPages) if (Page == Graph) ++UberMembers;
            if (UberMembers != 1 || Graph->Nodes.Num() != Count + (Added ? 1 : 0)) return false;
            int32 OriginalIndex = 0, AddedMembers = 0;
            for (UEdGraphNode* Current : Graph->Nodes)
            {
                if (Added && Current == Added) { ++AddedMembers; continue; }
                if (!OriginalNodes.IsValidIndex(OriginalIndex) || !OriginalNodes[OriginalIndex].IsValid() || Current != OriginalNodes[OriginalIndex].Get()) return false;
                ++OriginalIndex;
            }
            if (OriginalIndex != OriginalNodes.Num() || AddedMembers != (Added ? 1 : 0)) return false;
            for (const TWeakObjectPtr<UEdGraphNode>& Original : OriginalNodes)
            {
                if (!Original.IsValid()) return false;
                int32 Members = 0;
                for (UEdGraphNode* Current : Graph->Nodes) if (Current == Original.Get()) ++Members;
                if (Members != 1) return false;
            }
            TArray<UEdGraph*> CurrentGraphs; BP->GetAllGraphs(CurrentGraphs);
            int32 GraphMembers = 0, MatchingEvents = 0;
            for (UEdGraph* Current : CurrentGraphs)
            {
                if (!IsValid(Current)) return false;
                if (Current == Graph) ++GraphMembers;
                else if (ObjectPath(Current) == GraphPath || Current->GraphGuid == GraphGuid) return false;
                for (UEdGraphNode* Existing : Current->Nodes)
                {
                    if (!IsValid(Existing)) return false;
                    if (const UK2Node_ComponentBoundEvent* Event = Cast<UK2Node_ComponentBoundEvent>(Existing))
                        if (Event->ComponentPropertyName == CheckedWidgetName && Event->DelegatePropertyName == CheckedDelegateName)
                        {
                            if (Event != Added) return false;
                            ++MatchingEvents;
                        }
                }
            }
            if (GraphMembers != 1 || MatchingEvents != (Added ? 1 : 0)) return false;
            TArray<UWidget*> CurrentWidgets; TreeIdentity->GetAllWidgets(CurrentWidgets);
            int32 WidgetMembers = 0;
            for (UWidget* Current : CurrentWidgets)
            {
                if (!IsValid(Current)) return false;
                if (ObjectPath(Current) == WidgetPath || Current->GetName().Equals(WidgetName, ESearchCase::IgnoreCase))
                {
                    if (Current != WidgetIdentity.Get() || ObjectPath(Current) != WidgetPath || Current->GetName() != WidgetName) return false;
                    ++WidgetMembers;
                }
            }
            if (WidgetMembers != 1 || Widget->GetOuter() != TreeIdentity.Get() || Widget->GetClass() != UButton::StaticClass() || !Widget->bIsVariable) return false;
            Property = FindFProperty<FObjectProperty>(BP->SkeletonGeneratedClass, CheckedWidgetName);
            Delegate = FindFProperty<FMulticastDelegateProperty>(UButton::StaticClass(), CheckedDelegateName);
            if (!Property || Property->GetOwnerStruct() != BP->SkeletonGeneratedClass || Property->PropertyClass != UButton::StaticClass() || Property->ArrayDim != 1 ||
                !Delegate || Delegate->GetOwnerStruct() != UButton::StaticClass() || !Delegate->HasAnyPropertyFlags(CPF_BlueprintAssignable) || !Delegate->SignatureFunction ||
                ObjectPath(Delegate->SignatureFunction) != TEXT("/Script/UMG.OnButtonClickedEvent__DelegateSignature") ||
                !Delegate->SignatureFunction->HasAllFunctionFlags(FUNC_Delegate | FUNC_MulticastDelegate) || Delegate->SignatureFunction->NumParms != 0) return false;
            for (TFieldIterator<FProperty> It(Delegate->SignatureFunction, EFieldIteratorFlags::ExcludeSuper); It; ++It)
                if (It->HasAnyPropertyFlags(CPF_Parm)) return false;
            return true;
        };
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddWidgetClick", "Add Button Click Event"));
        Attempt(Result);
        FJsonValues Effects;
        AddString(Effects, TEXT("transactional event edit; structural modification may rebuild the skeleton and affect child Blueprints and instances; callbacks may affect other state; no automatic rollback or save"));
        Result->SetArrayField(TEXT("side_effects"), Effects);
        BP->Modify();
        if (!Refresh(nullptr, true)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (!Refresh(nullptr, true)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        // The engine creator's internal callbacks are not an atomic boundary.
        // Its destructor requires Finalize; only validate after the helper completes.
        FGraphNodeCreator<UK2Node_ComponentBoundEvent> Creator(*Graph);
        UK2Node_ComponentBoundEvent* Node = Creator.CreateNode(false);
        const TWeakObjectPtr<UK2Node_ComponentBoundEvent> NodeIdentity(Node);
        Node->InitializeComponentBoundEventParams(Property, Delegate); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize();
        if (!NodeIdentity.IsValid()) return GraphEditFail(Error, TEXT("widget_event_post_finalize_mismatch"));
        const FGuid CreatedGuid = Node->NodeGuid;
        auto EventMatches = [&]() -> bool
        {
            if (!NodeIdentity.IsValid() || !Refresh(Node, false) || Node->GetClass() != UK2Node_ComponentBoundEvent::StaticClass() || Node->GetOuter() != Graph ||
                !CreatedGuid.IsValid() || Node->NodeGuid != CreatedGuid || Node->NodePosX != X || Node->NodePosY != Y ||
                Node->ComponentPropertyName != CheckedWidgetName || Node->DelegatePropertyName != CheckedDelegateName || Node->DelegateOwnerClass != UButton::StaticClass()) return false;
            int32 Guids = 0;
            for (UEdGraphNode* Current : Graph->Nodes) if (Current->NodeGuid == CreatedGuid) ++Guids;
            return Guids == 1;
        };
        if (!EventMatches()) return GraphEditFail(Error, TEXT("widget_event_post_finalize_mismatch"));
        FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
        if (!EventMatches()) return GraphEditFail(Error, TEXT("widget_event_post_mark_mismatch"));
        Result->SetStringField(TEXT("node_guid"), CreatedGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_add_call_node"))
    {
        FString Name, FunctionPath, Flags, SourcePath, SourceGuidText; FGuid SourceGuid; int32 X, Y, Count;
        const TArray<TSharedPtr<FJsonValue>>* Parameters = nullptr;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("expected_node_count"), TEXT("x"), TEXT("y"), TEXT("function_name"), TEXT("expected_function_path"), TEXT("expected_flags_hex"), TEXT("expected_parameters"), TEXT("function_graph_path"), TEXT("function_graph_guid")}) ||
            !Operation->TryGetStringField(TEXT("function_name"), Name) || Name.IsEmpty() || Name.Len() > 100 ||
            !Operation->TryGetStringField(TEXT("expected_function_path"), FunctionPath) || FunctionPath.IsEmpty() || FunctionPath.Len() > 1024 ||
            !Operation->TryGetStringField(TEXT("expected_flags_hex"), Flags) || Flags.Len() != 8 ||
            !Operation->TryGetArrayField(TEXT("expected_parameters"), Parameters) || !Parameters || Parameters->Num() != 0 ||
            !Operation->TryGetStringField(TEXT("function_graph_path"), SourcePath) || SourcePath.IsEmpty() || SourcePath.Len() > 1024 ||
            !Operation->TryGetStringField(TEXT("function_graph_guid"), SourceGuidText) || !FGuid::Parse(SourceGuidText, SourceGuid) || !SourceGuid.IsValid() ||
            !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        if (Count != Graph->Nodes.Num() || FBlueprintEditorUtils::IsGraphReadOnly(Graph)) return GraphEditFail(Error, TEXT("graph_state_mismatch"));
        if (!BP->IsUpToDate() || !IsValid(BP->GeneratedClass) || !IsValid(BP->SkeletonGeneratedClass)) return GraphEditFail(Error, TEXT("function_state_mismatch"));
        UEdGraph* Source = nullptr;
        for (UEdGraph* Candidate : BP->FunctionGraphs) if (Candidate && (Candidate->GetName().Equals(Name, ESearchCase::IgnoreCase) || ObjectPath(Candidate) == SourcePath || Candidate->GraphGuid == SourceGuid))
        {
            if (Source || Candidate->GetName() != Name || ObjectPath(Candidate) != SourcePath || Candidate->GraphGuid != SourceGuid) return GraphEditFail(Error, TEXT("function_state_mismatch"));
            Source = Candidate;
        }
        if (!Source || Source == Graph || !Source->GetSchema() || Source->GetSchema()->GetGraphType(Source) != GT_Function) return GraphEditFail(Error, TEXT("function_not_supported"));
        for (UEdGraph* Candidate : Graphs) if (Candidate && Candidate != Source && Candidate->GraphGuid == SourceGuid) return GraphEditFail(Error, TEXT("function_state_mismatch"));
        int32 Entries = 0;
        for (UEdGraphNode* EntryNode : Source->Nodes) if (UK2Node_FunctionEntry* Entry = Cast<UK2Node_FunctionEntry>(EntryNode))
        {
            ++Entries;
            if (Entry->FunctionReference.GetMemberName().ToString() != Name || (!Entry->CustomGeneratedFunctionName.IsNone() && Entry->CustomGeneratedFunctionName.ToString() != Name)) return GraphEditFail(Error, TEXT("function_state_mismatch"));
        }
        if (Entries != 1) return GraphEditFail(Error, TEXT("function_state_mismatch"));
        UFunction* Function = nullptr; UFunction* Skeleton = nullptr;
        for (TFieldIterator<UFunction> It(BP->GeneratedClass, EFieldIteratorFlags::ExcludeSuper); It; ++It) if (It->GetName().Equals(Name, ESearchCase::IgnoreCase))
        { if (Function || It->GetName() != Name) return GraphEditFail(Error, TEXT("function_state_mismatch")); Function = *It; }
        for (TFieldIterator<UFunction> It(BP->SkeletonGeneratedClass, EFieldIteratorFlags::ExcludeSuper); It; ++It) if (It->GetName().Equals(Name, ESearchCase::IgnoreCase))
        { if (Skeleton || It->GetName() != Name) return GraphEditFail(Error, TEXT("function_state_mismatch")); Skeleton = *It; }
        if (!Function || !Skeleton || Function->GetOuterUClass() != BP->GeneratedClass || Skeleton->GetOuterUClass() != BP->SkeletonGeneratedClass ||
            ObjectPath(Function) != FunctionPath || FString::Printf(TEXT("%08x"), static_cast<uint32>(Function->FunctionFlags)) != Flags ||
            Function->FunctionFlags != Skeleton->FunctionFlags || Function->GetSuperFunction() || Skeleton->GetSuperFunction()) return GraphEditFail(Error, TEXT("function_state_mismatch"));
        const uint32 AllowedFlags = FUNC_Final | FUNC_Public | FUNC_BlueprintCallable | FUNC_BlueprintEvent;
        if ((static_cast<uint32>(Function->FunctionFlags) & ~AllowedFlags) != 0 || !Function->HasAllFunctionFlags(FUNC_BlueprintCallable) ||
            !UEdGraphSchema_K2::CanUserKismetCallFunction(Function) || !UEdGraphSchema_K2::CanUserKismetCallFunction(Skeleton)) return GraphEditFail(Error, TEXT("function_not_supported"));
        bool InvalidInterface = false;
        if (FBlueprintEditorUtils::FindFunctionInImplementedInterfaces(BP, Function->GetFName(), &InvalidInterface, true) || InvalidInterface) return GraphEditFail(Error, TEXT("function_not_supported"));
        UClass* const GeneratedClass = BP->GeneratedClass; UClass* const SkeletonClass = BP->SkeletonGeneratedClass;
        const FName FunctionName = Function->GetFName();
        const uint32 FunctionFlags = static_cast<uint32>(Function->FunctionFlags);
        if (!CallFunctionStillMatches(Function, GeneratedClass, FunctionName, FunctionFlags) ||
            !CallFunctionStillMatches(Skeleton, SkeletonClass, FunctionName, FunctionFlags)) return GraphEditFail(Error, TEXT("function_not_supported"));
        const UEdGraphSchema_K2* K2 = GetDefault<UEdGraphSchema_K2>();
        const uint32 AllowedTypes = UEdGraphSchema_K2::FT_Pure | UEdGraphSchema_K2::FT_Const | UEdGraphSchema_K2::FT_Protected | (K2->DoesGraphSupportImpureFunctions(Graph) ? UEdGraphSchema_K2::FT_Imperative : 0);
        if (!GetDefault<UK2Node_CallFunction>()->IsCompatibleWithGraph(Graph) || !K2->CanFunctionBeUsedInGraph(BP->GeneratedClass, Function, Graph, AllowedTypes, false)) return GraphEditFail(Error, TEXT("node_not_compatible"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddCallNode", "Add Blueprint Function Call"));
        Attempt(Result);
        BP->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        FGraphNodeCreator<UK2Node_CallFunction> Creator(*Graph);
        UK2Node_CallFunction* Node = Creator.CreateNode(false);
        Node->SetFromFunction(Function); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize();
        if (IsLoading() || IsAsyncLoading() || !IsValid(BP) || !IsValid(Graph) || !IsValid(Node) || !IsValid(Source) || !IsValid(Function) || !IsValid(Skeleton) ||
            !IsValid(GeneratedClass) || !IsValid(SkeletonClass) || BP->GeneratedClass != GeneratedClass || BP->SkeletonGeneratedClass != SkeletonClass ||
            !BP->FunctionGraphs.Contains(Source) || !Node->NodeGuid.IsValid() || FindNode(Graph, Node->NodeGuid.ToString()) != Node)
            return GraphEditFail(Error, TEXT("call_post_finalize_context_changed"));
        Result->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (IsLoading() || IsAsyncLoading() || !IsValid(BP) || !IsValid(Graph) || !IsValid(Node) || !IsValid(Function) || !IsValid(Skeleton) ||
            !IsValid(GeneratedClass) || !IsValid(SkeletonClass) || BP->GeneratedClass != GeneratedClass || BP->SkeletonGeneratedClass != SkeletonClass)
            return GraphEditFail(Error, TEXT("call_post_mark_context_changed"));
        UFunction* ResolvedFunction = Node->GetTargetFunction();
        if (IsLoading() || IsAsyncLoading() || !IsValid(BP) || !IsValid(Graph) || !IsValid(Node) || !IsValid(Source) || !IsValid(GeneratedClass) || !IsValid(SkeletonClass) ||
            BP->GeneratedClass != GeneratedClass || BP->SkeletonGeneratedClass != SkeletonClass ||
            !CallFunctionStillMatches(Function, GeneratedClass, FunctionName, FunctionFlags) || !CallFunctionStillMatches(Skeleton, SkeletonClass, FunctionName, FunctionFlags) || ObjectPath(Function) != FunctionPath)
            return GraphEditFail(Error, TEXT("call_post_resolve_context_changed"));
        TArray<UEdGraph*> CurrentGraphs; BP->GetAllGraphs(CurrentGraphs);
        int32 SourceMatches = 0;
        for (UEdGraph* Current : BP->FunctionGraphs)
            if (Current && (Current->GetName().Equals(Name, ESearchCase::IgnoreCase) || ObjectPath(Current) == SourcePath || Current->GraphGuid == SourceGuid))
            { if (Current != Source) return GraphEditFail(Error, TEXT("call_post_source_changed")); ++SourceMatches; }
        if (SourceMatches != 1 || Source->GetName() != Name || ObjectPath(Source) != SourcePath || Source->GraphGuid != SourceGuid)
            return GraphEditFail(Error, TEXT("call_post_source_changed"));
        if (!CallGraphIdentitiesMatch(CurrentGraphs, Graph, Source, GraphGuid, SourceGuid) || ObjectPath(Graph) != GraphPath || Graph->GraphGuid != GraphGuid || !Node->NodeGuid.IsValid() || FindNode(Graph, Node->NodeGuid.ToString()) != Node)
            return GraphEditFail(Error, TEXT("call_post_graph_changed"));
        if (!IsCheckedCallTarget(ResolvedFunction, Function, Skeleton) || !Node->FunctionReference.IsSelfContext() || Node->FunctionReference.GetMemberName() != FunctionName || Node->FunctionReference.GetMemberGuid() != SourceGuid || !Node->FunctionReference.GetMemberScopeName().IsEmpty())
            return GraphEditFail(Error, TEXT("call_post_resolution_mismatch"));
        if (Node->Pins.Num() != 3) return GraphEditFail(Error, TEXT("call_post_pin_mismatch"));
        TSet<FGuid> PinIds; bool HasExec = false, HasThen = false, HasSelf = false;
        for (UEdGraphPin* Pin : Node->Pins)
        {
            if (!Pin || !Pin->PinId.IsValid() || PinIds.Contains(Pin->PinId) || Pin->bOrphanedPin || Pin->LinkedTo.Num() || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty()) return GraphEditFail(Error, TEXT("call_post_pin_mismatch"));
            PinIds.Add(Pin->PinId);
            if (Pin->PinName == UEdGraphSchema_K2::PN_Execute && Pin->Direction == EGPD_Input && Pin->PinType.PinCategory == UEdGraphSchema_K2::PC_Exec) HasExec = true;
            else if (Pin->PinName == UEdGraphSchema_K2::PN_Then && Pin->Direction == EGPD_Output && Pin->PinType.PinCategory == UEdGraphSchema_K2::PC_Exec) HasThen = true;
            else if (Pin->PinName == UEdGraphSchema_K2::PN_Self && Pin->Direction == EGPD_Input && Pin->PinType.PinCategory == UEdGraphSchema_K2::PC_Object && Pin->PinType.PinSubCategory == UEdGraphSchema_K2::PSC_Self && !Pin->PinType.PinSubCategoryObject.IsValid()) HasSelf = true;
            else return GraphEditFail(Error, TEXT("call_post_pin_mismatch"));
        }
        if (!HasExec || !HasThen || !HasSelf) return GraphEditFail(Error, TEXT("call_post_pin_mismatch"));
        Result->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_add_widget_variable_node"))
    {
        FString WidgetName; int32 X, Y, Count;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("expected_node_count"), TEXT("widget_name"), TEXT("x"), TEXT("y")}) ||
            !Operation->TryGetStringField(TEXT("widget_name"), WidgetName) || WidgetName.IsEmpty() || WidgetName.Len() > 100 ||
            !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        if (!WBP || !IsValid(WBP->WidgetTree) || !BP->IsUpToDate() || !IsValid(BP->SkeletonGeneratedClass) || !IsValid(BP->GeneratedClass) ||
            Count != Graph->Nodes.Num() || FBlueprintEditorUtils::IsGraphReadOnly(Graph) || !BP->UbergraphPages.Contains(Graph) ||
            !GetDefault<UK2Node_VariableGet>()->IsCompatibleWithGraph(Graph)) return GraphEditFail(Error, TEXT("widget_variable_state_mismatch"));
        const FName WidgetNameId(*WidgetName);
        TArray<UWidget*> Widgets; WBP->WidgetTree->GetAllWidgets(Widgets);
        UWidget* Widget = nullptr;
        for (UWidget* Candidate : Widgets) if (Candidate && Candidate->GetName().Equals(WidgetName, ESearchCase::IgnoreCase))
        {
            if (Widget || !Candidate->GetName().Equals(WidgetName, ESearchCase::CaseSensitive)) return GraphEditFail(Error, TEXT("widget_variable_state_mismatch"));
            Widget = Candidate;
        }
        if (!IsValid(Widget) || !Widget->bIsVariable || Widget->GetOuter() != WBP->WidgetTree || !Widget->GetClass()->IsChildOf(UWidget::StaticClass()))
            return GraphEditFail(Error, TEXT("widget_variable_state_mismatch"));
        FObjectProperty* SkeletonProperty = FindFProperty<FObjectProperty>(BP->SkeletonGeneratedClass, WidgetNameId);
        FObjectProperty* GeneratedProperty = FindFProperty<FObjectProperty>(BP->GeneratedClass, WidgetNameId);
        if (!SkeletonProperty || !GeneratedProperty || SkeletonProperty->GetOwnerStruct() != BP->SkeletonGeneratedClass || GeneratedProperty->GetOwnerStruct() != BP->GeneratedClass ||
            SkeletonProperty->PropertyClass != Widget->GetClass() || GeneratedProperty->PropertyClass != Widget->GetClass() ||
            SkeletonProperty->ArrayDim != 1 || GeneratedProperty->ArrayDim != 1 || !SkeletonProperty->HasAnyPropertyFlags(CPF_BlueprintVisible))
            return GraphEditFail(Error, TEXT("widget_variable_state_mismatch"));
        FGuid Guid = FBlueprintEditorUtils::FindMemberVariableGuidByName(BP, WidgetNameId);
        if (!Guid.IsValid()) return GraphEditFail(Error, TEXT("widget_variable_state_mismatch"));
        const FName VariableName = WidgetNameId;
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddWidgetVariableNode", "Add Widget Variable Node"));
        Attempt(Result);
        BP->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        FGraphNodeCreator<UK2Node_VariableGet> Creator(*Graph);
        UK2Node_VariableGet* Node = Creator.CreateNode(false);
        Node->VariableReference.SetSelfMember(VariableName, Guid);
        Node->NodePosX = X; Node->NodePosY = Y;
        Creator.Finalize();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        if (!IsValid(Node) || !Node->NodeGuid.IsValid() || FindNode(Graph, Node->NodeGuid.ToString()) != Node || !Node->VariableReference.IsSelfContext() ||
            Node->VariableReference.GetMemberGuid() != Guid || Node->VariableReference.GetMemberName() != VariableName || Node->Pins.Num() == 0)
            return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        Result->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_add_library_call"))
    {
        FString FunctionPath; int32 X, Y, Count;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("expected_node_count"), TEXT("function_path"), TEXT("x"), TEXT("y")}) ||
            !Operation->TryGetStringField(TEXT("function_path"), FunctionPath) || FunctionPath.IsEmpty() || FunctionPath.Len() > 1024 ||
            !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        static const TCHAR* Allowed[] =
        {
            TEXT("/Script/WiiSportK2Nodes.SeaplaneFlightSpeedLibrary:ReadNormalMaxSpeed"),
            TEXT("/Script/WiiSportK2Nodes.SeaplaneFlightSpeedLibrary:SaveNormalMaxSpeed"),
            TEXT("/Script/UMG.SpinBox:GetValue"),
            TEXT("/Script/UMG.SpinBox:SetValue"),
            TEXT("/Script/UMG.TextBlock:SetText"),
            TEXT("/Script/Engine.KismetTextLibrary:Conv_StringToText")
        };
        bool bAllowed = false;
        for (const TCHAR* Entry : Allowed) if (FunctionPath == Entry) bAllowed = true;
        if (!bAllowed) return GraphEditFail(Error, TEXT("function_not_allowed"));
        UFunction* Function = FindObject<UFunction>(nullptr, *FunctionPath);
        if (!IsValid(Function) || Count != Graph->Nodes.Num() || FBlueprintEditorUtils::IsGraphReadOnly(Graph) ||
            !UEdGraphSchema_K2::CanUserKismetCallFunction(Function) || !GetDefault<UK2Node_CallFunction>()->IsCompatibleWithGraph(Graph))
            return GraphEditFail(Error, TEXT("function_not_supported"));
        const UEdGraphSchema_K2* K2 = GetDefault<UEdGraphSchema_K2>();
        const uint32 AllowedTypes = UEdGraphSchema_K2::FT_Pure | UEdGraphSchema_K2::FT_Const | UEdGraphSchema_K2::FT_Protected | (K2->DoesGraphSupportImpureFunctions(Graph) ? UEdGraphSchema_K2::FT_Imperative : 0);
        if (!K2->CanFunctionBeUsedInGraph(BP->GeneratedClass, Function, Graph, AllowedTypes, false)) return GraphEditFail(Error, TEXT("node_not_compatible"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddLibraryCall", "Add Native Function Call"));
        Attempt(Result);
        BP->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        FGraphNodeCreator<UK2Node_CallFunction> Creator(*Graph);
        UK2Node_CallFunction* Node = Creator.CreateNode(false);
        Node->SetFromFunction(Function);
        Node->NodePosX = X; Node->NodePosY = Y;
        Creator.Finalize();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        if (!IsValid(Node) || !Node->NodeGuid.IsValid() || FindNode(Graph, Node->NodeGuid.ToString()) != Node ||
            Node->GetTargetFunction() != Function || Node->Pins.Num() == 0)
            return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        Result->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_add_variable_node"))
    {
        FString Access, GuidText, Name, Type; FGuid Guid; int32 X, Y, Count;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("expected_node_count"), TEXT("x"), TEXT("y"), TEXT("access"), TEXT("variable_guid"), TEXT("expected_name"), TEXT("expected_type")}) ||
            !Operation->TryGetStringField(TEXT("access"), Access) || (Access != TEXT("get") && Access != TEXT("set")) ||
            !Operation->TryGetStringField(TEXT("variable_guid"), GuidText) || !FGuid::Parse(GuidText, Guid) || !Guid.IsValid() ||
            !Operation->TryGetStringField(TEXT("expected_name"), Name) || Name.IsEmpty() || Name.Len() > 100 ||
            !Operation->TryGetStringField(TEXT("expected_type"), Type) || !Integer(Operation, TEXT("x"), X) ||
            !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        FEdGraphPinType ExpectedType;
        if (Type == TEXT("bool")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_Boolean;
        else if (Type == TEXT("int")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_Int;
        else if (Type == TEXT("int64")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_Int64;
        else if (Type == TEXT("float")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_Float;
        else if (Type == TEXT("name")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_Name;
        else if (Type == TEXT("string")) ExpectedType.PinCategory = UEdGraphSchema_K2::PC_String;
        else return GraphEditFail(Error, TEXT("invalid_operation"));
        if (Count != Graph->Nodes.Num() || FBlueprintEditorUtils::IsGraphReadOnly(Graph)) return GraphEditFail(Error, TEXT("graph_state_mismatch"));
        const FBPVariableDescription* Variable = nullptr;
        for (const FBPVariableDescription& Entry : BP->NewVariables)
        {
            if (Entry.VarGuid == Guid || Entry.VarName.ToString().Equals(Name, ESearchCase::IgnoreCase))
            {
                if (Variable || Entry.VarGuid != Guid || Entry.VarName.ToString() != Name) return GraphEditFail(Error, TEXT("variable_state_mismatch"));
                Variable = &Entry;
            }
        }
        if (!Variable || Variable->VarType.bIsUObjectWrapper || Variable->VarType != ExpectedType || Variable->RepNotifyFunc != NAME_None ||
            (Variable->PropertyFlags & (CPF_Net | CPF_RepNotify)) != 0 ||
            Variable->FindMetaDataEntryIndexForKey(TEXT("BlueprintGetter")) != INDEX_NONE || Variable->FindMetaDataEntryIndexForKey(TEXT("BlueprintSetter")) != INDEX_NONE ||
            !BP->IsUpToDate() || !IsValid(BP->SkeletonGeneratedClass) || !IsValid(BP->GeneratedClass)) return GraphEditFail(Error, TEXT("variable_state_mismatch"));
        FProperty* SkeletonProperty = FindFProperty<FProperty>(BP->SkeletonGeneratedClass, Variable->VarName);
        FProperty* GeneratedProperty = FindFProperty<FProperty>(BP->GeneratedClass, Variable->VarName);
        const UEdGraphSchema_K2* K2 = GetDefault<UEdGraphSchema_K2>();
        FEdGraphPinType SkeletonType, GeneratedType;
        const uint64 RelevantFlags = CPF_BlueprintVisible | CPF_BlueprintReadOnly | CPF_Net | CPF_RepNotify;
        if (!SkeletonProperty || !GeneratedProperty || SkeletonProperty->GetOwnerStruct() != BP->SkeletonGeneratedClass || GeneratedProperty->GetOwnerStruct() != BP->GeneratedClass ||
            SkeletonProperty->ArrayDim != 1 || GeneratedProperty->ArrayDim != 1 || !K2->ConvertPropertyToPinType(SkeletonProperty, SkeletonType) ||
            !K2->ConvertPropertyToPinType(GeneratedProperty, GeneratedType) || SkeletonType != ExpectedType || GeneratedType != ExpectedType ||
            (SkeletonProperty->PropertyFlags & RelevantFlags) != (Variable->PropertyFlags & RelevantFlags) ||
            (GeneratedProperty->PropertyFlags & RelevantFlags) != (Variable->PropertyFlags & RelevantFlags) ||
            SkeletonProperty->RepNotifyFunc != NAME_None || GeneratedProperty->RepNotifyFunc != NAME_None ||
            SkeletonProperty->HasMetaData(TEXT("BlueprintGetter")) || SkeletonProperty->HasMetaData(TEXT("BlueprintSetter")) ||
            GeneratedProperty->HasMetaData(TEXT("BlueprintGetter")) || GeneratedProperty->HasMetaData(TEXT("BlueprintSetter"))) return GraphEditFail(Error, TEXT("variable_state_mismatch"));
        if (FBlueprintEditorUtils::IsPropertyReadableInBlueprint(BP, SkeletonProperty) != FBlueprintEditorUtils::EPropertyReadableState::Readable ||
            (Access == TEXT("set") && (FBlueprintEditorUtils::IsPropertyWritableInBlueprint(BP, SkeletonProperty) != FBlueprintEditorUtils::EPropertyWritableState::Writable || !K2->DoesGraphSupportImpureFunctions(Graph)))) return GraphEditFail(Error, TEXT("variable_not_accessible"));
        const UEdGraphNode* Template = Access == TEXT("get") ? Cast<UEdGraphNode>(GetDefault<UK2Node_VariableGet>()) : Cast<UEdGraphNode>(GetDefault<UK2Node_VariableSet>());
        if (!Template || !Template->IsCompatibleWithGraph(Graph)) return GraphEditFail(Error, TEXT("node_not_compatible"));
        const FName VariableName = Variable->VarName;
        const FBPVariableDescription OriginalVariable = *Variable;
        const TWeakObjectPtr<UBlueprint> BlueprintIdentity(BP);
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<const UEdGraphSchema> SchemaIdentity(Schema);
        const TWeakObjectPtr<UClass> SkeletonIdentity(BP->SkeletonGeneratedClass.Get());
        const TWeakObjectPtr<UClass> GeneratedIdentity(BP->GeneratedClass.Get());
        TArray<TWeakObjectPtr<UEdGraphNode>> OriginalNodes;
        for (UEdGraphNode* Existing : Graph->Nodes)
        {
            if (!IsValid(Existing)) return GraphEditFail(Error, TEXT("variable_node_state_mismatch"));
            OriginalNodes.Add(Existing);
        }
        // Do not retain a NewVariables array entry or reflected field across notifications.
        auto Refresh = [&](UK2Node_Variable* Added, bool bBeforeCreate) -> bool
        {
            if (IsLoading() || IsAsyncLoading()) return false;
            if (!BlueprintIdentity.IsValid() || !GraphIdentity.IsValid() || !SchemaIdentity.IsValid() ||
                !SkeletonIdentity.IsValid() || !GeneratedIdentity.IsValid() || BP->bBeingCompiled ||
                BP->SkeletonGeneratedClass != SkeletonIdentity.Get() || BP->GeneratedClass != GeneratedIdentity.Get() ||
                (bBeforeCreate && !BP->IsUpToDate()) || Graph->GetSchema() != SchemaIdentity.Get() ||
                ObjectPath(Graph) != GraphPath || Graph->GraphGuid != GraphGuid || Graph->GetOuter() != BP ||
                FBlueprintEditorUtils::IsGraphReadOnly(Graph) || !Template->IsCompatibleWithGraph(Graph) ||
                Graph->Nodes.Num() != Count + (Added ? 1 : 0)) return false;
            TArray<UEdGraph*> CurrentGraphs; BP->GetAllGraphs(CurrentGraphs);
            int32 GraphMembers = 0;
            for (UEdGraph* Current : CurrentGraphs)
            {
                if (!IsValid(Current)) return false;
                if (Current == Graph) ++GraphMembers;
                else if (ObjectPath(Current) == GraphPath || Current->GraphGuid == GraphGuid) return false;
            }
            if (GraphMembers != 1) return false;
            int32 OriginalIndex = 0, AddedMembers = 0;
            TSet<UEdGraphNode*> Seen;
            for (UEdGraphNode* Current : Graph->Nodes)
            {
                if (!IsValid(Current) || Seen.Contains(Current)) return false;
                Seen.Add(Current);
                if (Added && Current == Added) { ++AddedMembers; continue; }
                if (!OriginalNodes.IsValidIndex(OriginalIndex) || !OriginalNodes[OriginalIndex].IsValid() || Current != OriginalNodes[OriginalIndex].Get()) return false;
                ++OriginalIndex;
            }
            if (OriginalIndex != OriginalNodes.Num() || AddedMembers != (Added ? 1 : 0)) return false;
            const FBPVariableDescription* CurrentVariable = nullptr;
            for (const FBPVariableDescription& Entry : BP->NewVariables)
                if (Entry.VarGuid == Guid || Entry.VarName.ToString().Equals(Name, ESearchCase::IgnoreCase))
                {
                    if (CurrentVariable || Entry.VarGuid != Guid || Entry.VarName.ToString() != Name) return false;
                    CurrentVariable = &Entry;
                }
            if (!CurrentVariable || CurrentVariable->VarType != OriginalVariable.VarType || CurrentVariable->VarType.bIsUObjectWrapper != OriginalVariable.VarType.bIsUObjectWrapper ||
                CurrentVariable->PropertyFlags != OriginalVariable.PropertyFlags || CurrentVariable->RepNotifyFunc != OriginalVariable.RepNotifyFunc ||
                CurrentVariable->MetaDataArray.Num() != OriginalVariable.MetaDataArray.Num()) return false;
            for (int32 Index = 0; Index < OriginalVariable.MetaDataArray.Num(); ++Index)
                if (CurrentVariable->MetaDataArray[Index].DataKey != OriginalVariable.MetaDataArray[Index].DataKey ||
                    CurrentVariable->MetaDataArray[Index].DataValue != OriginalVariable.MetaDataArray[Index].DataValue) return false;
            FProperty* CurrentSkeleton = FindFProperty<FProperty>(BP->SkeletonGeneratedClass, VariableName);
            FProperty* CurrentGenerated = FindFProperty<FProperty>(BP->GeneratedClass, VariableName);
            FEdGraphPinType CurrentSkeletonType, CurrentGeneratedType;
            if (!CurrentSkeleton || !CurrentGenerated || CurrentSkeleton->GetOwnerStruct() != BP->SkeletonGeneratedClass || CurrentGenerated->GetOwnerStruct() != BP->GeneratedClass ||
                CurrentSkeleton->ArrayDim != 1 || CurrentGenerated->ArrayDim != 1 || !K2->ConvertPropertyToPinType(CurrentSkeleton, CurrentSkeletonType) ||
                !K2->ConvertPropertyToPinType(CurrentGenerated, CurrentGeneratedType) || CurrentSkeletonType != ExpectedType || CurrentGeneratedType != ExpectedType ||
                CurrentSkeletonType.bIsUObjectWrapper || CurrentGeneratedType.bIsUObjectWrapper ||
                (CurrentSkeleton->PropertyFlags & RelevantFlags) != (OriginalVariable.PropertyFlags & RelevantFlags) ||
                (CurrentGenerated->PropertyFlags & RelevantFlags) != (OriginalVariable.PropertyFlags & RelevantFlags) ||
                CurrentSkeleton->RepNotifyFunc != NAME_None || CurrentGenerated->RepNotifyFunc != NAME_None ||
                CurrentSkeleton->HasMetaData(TEXT("BlueprintGetter")) || CurrentSkeleton->HasMetaData(TEXT("BlueprintSetter")) ||
                CurrentGenerated->HasMetaData(TEXT("BlueprintGetter")) || CurrentGenerated->HasMetaData(TEXT("BlueprintSetter"))) return false;
            return FBlueprintEditorUtils::IsPropertyReadableInBlueprint(BP, CurrentSkeleton) == FBlueprintEditorUtils::EPropertyReadableState::Readable &&
                (Access != TEXT("set") || (FBlueprintEditorUtils::IsPropertyWritableInBlueprint(BP, CurrentSkeleton) == FBlueprintEditorUtils::EPropertyWritableState::Writable && K2->DoesGraphSupportImpureFunctions(Graph)));
        };
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddVariableNode", "Add Blueprint Variable Node"));
        Attempt(Result);
        BP->Modify();
        if (!Refresh(nullptr, true)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (!Refresh(nullptr, true)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        // FGraphNodeCreator requires Finalize before destruction; its internal callbacks
        // are not atomic. Validate only after that engine helper completes.
        UK2Node_Variable* Node = nullptr;
        TWeakObjectPtr<UK2Node_Variable> NodeIdentity;
        if (Access == TEXT("get")) { FGraphNodeCreator<UK2Node_VariableGet> Creator(*Graph); Node = Creator.CreateNode(false); NodeIdentity = Node; Node->VariableReference.SetSelfMember(VariableName, Guid); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize(); }
        else { FGraphNodeCreator<UK2Node_VariableSet> Creator(*Graph); Node = Creator.CreateNode(false); NodeIdentity = Node; Node->VariableReference.SetSelfMember(VariableName, Guid); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize(); }
        if (!NodeIdentity.IsValid()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        const FGuid CreatedGuid = Node->NodeGuid;
        auto NodeMatches = [&]() -> bool
        {
            if (!NodeIdentity.IsValid() || !Refresh(Node, false) || Node->GetClass() != Template->GetClass() || Node->GetOuter() != Graph ||
                !CreatedGuid.IsValid() || Node->NodeGuid != CreatedGuid || Node->NodePosX != X || Node->NodePosY != Y ||
                !Node->VariableReference.IsSelfContext() || Node->VariableReference.GetMemberGuid() != Guid || Node->VariableReference.GetMemberName() != VariableName) return false;
            int32 GuidMembers = 0, ValuePins = 0;
            TSet<FGuid> PinGuids;
            for (UEdGraphNode* Current : Graph->Nodes) if (Current->NodeGuid == CreatedGuid) ++GuidMembers;
            for (UEdGraphPin* Pin : Node->Pins)
            {
                if (!Pin || !Pin->PinId.IsValid() || PinGuids.Contains(Pin->PinId) || Pin->GetOwningNode() != Node) return false;
                PinGuids.Add(Pin->PinId);
                if (Pin->PinName == VariableName)
                {
                    ++ValuePins;
                    if (Pin->Direction != (Access == TEXT("get") ? EGPD_Output : EGPD_Input) || Pin->PinType != ExpectedType || Pin->PinType.bIsUObjectWrapper) return false;
                }
            }
            return GuidMembers == 1 && ValuePins == 1;
        };
        if (!NodeMatches()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (!NodeMatches()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        Result->SetStringField(TEXT("node_guid"), CreatedGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_add_node"))
    {
        FString Kind; int32 X, Y, Count;
        if (!Fields(Operation, {TEXT("op"), TEXT("expected_dirty"), TEXT("graph_path"), TEXT("graph_guid"), TEXT("node_kind"), TEXT("x"), TEXT("y"), TEXT("expected_node_count")}) ||
            !Operation->TryGetStringField(TEXT("node_kind"), Kind) || (Kind != TEXT("branch") && Kind != TEXT("sequence")) ||
            !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y) || !Integer(Operation, TEXT("expected_node_count"), Count)) return GraphEditFail(Error, TEXT("invalid_operation"));
        if (Count != Graph->Nodes.Num()) return GraphEditFail(Error, TEXT("graph_state_mismatch"));
        const UEdGraphNode* Template = Kind == TEXT("branch") ? Cast<UEdGraphNode>(GetDefault<UK2Node_IfThenElse>()) : Cast<UEdGraphNode>(GetDefault<UK2Node_ExecutionSequence>());
        if (!Template || !Template->IsCompatibleWithGraph(Graph)) return GraphEditFail(Error, TEXT("node_not_compatible"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "AddGraphNode", "Add Blueprint Node"));
        Attempt(Result);
        BP->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Graph->Modify();
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        UEdGraphNode* Node = nullptr;
        if (Kind == TEXT("branch")) { FGraphNodeCreator<UK2Node_IfThenElse> Creator(*Graph); Node = Creator.CreateNode(false); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize(); }
        else { FGraphNodeCreator<UK2Node_ExecutionSequence> Creator(*Graph); Node = Creator.CreateNode(false); Node->NodePosX = X; Node->NodePosY = Y; Creator.Finalize(); }
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (IsLoading() || IsAsyncLoading()) return GraphEditFail(Error, TEXT("node_state_changed_after_mutation"));
        Result->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString());
        return true;
    }
    if (Op == TEXT("graph_move_node"))
    {
        if (!Fields(Operation, {TEXT("op"),TEXT("expected_dirty"),TEXT("graph_path"),TEXT("graph_guid"),TEXT("node_guid"),TEXT("expected_x"),TEXT("expected_y"),TEXT("x"),TEXT("y")})) return GraphEditFail(Error, TEXT("invalid_operation"));
        FString Guid; int32 OldX, OldY, X, Y;
        if (!Operation->TryGetStringField(TEXT("node_guid"), Guid) || !Integer(Operation, TEXT("expected_x"), OldX)
            || !Integer(Operation, TEXT("expected_y"), OldY) || !Integer(Operation, TEXT("x"), X) || !Integer(Operation, TEXT("y"), Y)) return GraphEditFail(Error, TEXT("invalid_operation"));
        UEdGraphNode* Node = FindNode(Graph, Guid);
        if (!IsValid(Node)) return GraphEditFail(Error, TEXT("node_state_mismatch"));
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<UEdGraphNode> NodeIdentity(Node);
        auto ResolveCurrent = [&](int32 ExpectedX, int32 ExpectedY) -> UEdGraphNode*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                || (GEditor && GEditor->PlayWorld) || !GraphIdentity.IsValid() || !NodeIdentity.IsValid()) return nullptr;
            TArray<UEdGraph*> CurrentGraphs;
            BP->GetAllGraphs(CurrentGraphs);
            UEdGraph* CurrentGraph = nullptr;
            int32 GuidMatches = 0;
            for (UEdGraph* Candidate : CurrentGraphs)
            {
                if (!IsValid(Candidate)) continue;
                if (Candidate->GraphGuid == GraphGuid) ++GuidMatches;
                if (ObjectPath(Candidate) == GraphPath)
                {
                    if (CurrentGraph) return nullptr;
                    CurrentGraph = Candidate;
                }
            }
            if (!CurrentGraph || CurrentGraph != GraphIdentity.Get() || GuidMatches != 1
                || CurrentGraph->GraphGuid != GraphGuid || CurrentGraph->GetTypedOuter<UBlueprint>() != BP
                || !CurrentGraph->GetSchema() || CurrentGraph->GetSchema()->GetClass() != UEdGraphSchema_K2::StaticClass()) return nullptr;
            UEdGraphNode* Current = FindNode(CurrentGraph, Guid);
            if (!IsValid(Current) || Current != NodeIdentity.Get() || Current->GetGraph() != CurrentGraph
                || !CurrentGraph->Nodes.Contains(Current) || Current->NodePosX != ExpectedX || Current->NodePosY != ExpectedY) return nullptr;
            return Current;
        };
        if (!ResolveCurrent(OldX, OldY)) return GraphEditFail(Error, TEXT("node_state_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "EditGraphNode", "Edit Blueprint Node"));
        Attempt(Result);
        BP->Modify();
        if (!ResolveCurrent(OldX, OldY)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        GraphIdentity.Get()->Modify();
        if (!ResolveCurrent(OldX, OldY)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        NodeIdentity.Get()->Modify();
        UEdGraphNode* Current = ResolveCurrent(OldX, OldY);
        if (!Current) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        Current->NodePosX = X;
        Current->NodePosY = Y;
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (!ResolveCurrent(X, Y)) return GraphEditFail(Error, TEXT("node_position_changed_after_mutation"));
        return true;
    }
    if (Op == TEXT("graph_delete_node"))
    {
        if (!Fields(Operation, {TEXT("op"),TEXT("expected_dirty"),TEXT("graph_path"),TEXT("graph_guid"),TEXT("node_guid"),TEXT("expected_class"),TEXT("expected_x"),TEXT("expected_y")})) return GraphEditFail(Error, TEXT("invalid_operation"));
        FString Guid, Class; int32 OldX, OldY;
        if (!Operation->TryGetStringField(TEXT("node_guid"), Guid) || !Integer(Operation, TEXT("expected_x"), OldX) || !Integer(Operation, TEXT("expected_y"), OldY)) return GraphEditFail(Error, TEXT("invalid_operation"));
        UEdGraphNode* Node = FindNode(Graph, Guid);
        if (!IsValid(Node) || Node->NodePosX != OldX || Node->NodePosY != OldY) return GraphEditFail(Error, TEXT("node_state_mismatch"));
        if (!Operation->TryGetStringField(TEXT("expected_class"), Class) || Class != ObjectPath(Node->GetClass()) ||
            (Node->GetClass() != UK2Node_IfThenElse::StaticClass() && Node->GetClass() != UK2Node_ExecutionSequence::StaticClass()) || !Node->CanUserDeleteNode() || !Node->NodeComment.IsEmpty()) return GraphEditFail(Error, TEXT("node_not_deletable"));
        struct FDeletePinSnapshot
        {
            FGuid Id;
            FName Name;
            EEdGraphPinDirection Direction;
            FEdGraphPinType Type;
            FString DefaultValue, AutogeneratedDefaultValue;
        };
        TArray<FDeletePinSnapshot> Pins;
        TSet<FGuid> PinIds;
        for (UEdGraphPin* Pin : Node->Pins)
        {
            if (!Pin || Pin->WasTrashed() || Pin->GetOwningNodeUnchecked() != Node || !Pin->PinId.IsValid()
                || PinIds.Contains(Pin->PinId) || Pin->LinkedTo.Num() || Pin->DefaultValue != Pin->AutogeneratedDefaultValue
                || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty()) return GraphEditFail(Error, TEXT("node_has_state"));
            PinIds.Add(Pin->PinId);
            Pins.Add({Pin->PinId, Pin->PinName, Pin->Direction, Pin->PinType, Pin->DefaultValue, Pin->AutogeneratedDefaultValue});
        }
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<UEdGraphNode> NodeIdentity(Node);
        const FGuid NodeGuid = Node->NodeGuid;
        auto ResolveGraph = [&]() -> UEdGraph*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                || (GEditor && GEditor->PlayWorld) || !GraphIdentity.IsValid()) return nullptr;
            TArray<UEdGraph*> CurrentGraphs;
            BP->GetAllGraphs(CurrentGraphs);
            UEdGraph* Current = nullptr;
            int32 GuidMatches = 0;
            for (UEdGraph* Candidate : CurrentGraphs)
            {
                if (!IsValid(Candidate)) continue;
                if (Candidate->GraphGuid == GraphGuid) ++GuidMatches;
                if (ObjectPath(Candidate) == GraphPath)
                {
                    if (Current) return nullptr;
                    Current = Candidate;
                }
            }
            if (!Current || Current != GraphIdentity.Get() || GuidMatches != 1 || Current->GraphGuid != GraphGuid
                || Current->GetTypedOuter<UBlueprint>() != BP || !Current->GetSchema()
                || Current->GetSchema()->GetClass() != UEdGraphSchema_K2::StaticClass()) return nullptr;
            return Current;
        };
        auto ResolveCurrent = [&]() -> UEdGraphNode*
        {
            UEdGraph* CurrentGraph = ResolveGraph();
            if (!CurrentGraph || !NodeIdentity.IsValid()) return nullptr;
            UEdGraphNode* Current = FindNode(CurrentGraph, Guid);
            if (!IsValid(Current) || Current != NodeIdentity.Get() || Current->GetGraph() != CurrentGraph
                || !CurrentGraph->Nodes.Contains(Current) || Current->NodePosX != OldX || Current->NodePosY != OldY
                || ObjectPath(Current->GetClass()) != Class
                || (Current->GetClass() != UK2Node_IfThenElse::StaticClass() && Current->GetClass() != UK2Node_ExecutionSequence::StaticClass())
                || !Current->CanUserDeleteNode() || !Current->NodeComment.IsEmpty() || Current->Pins.Num() != Pins.Num()) return nullptr;
            for (int32 Index = 0; Index < Pins.Num(); ++Index)
            {
                const FDeletePinSnapshot& Snapshot = Pins[Index];
                const UEdGraphPin* Pin = Current->Pins[Index];
                if (!Pin || Pin->WasTrashed() || Pin->GetOwningNodeUnchecked() != Current || Pin->LinkedTo.Num()
                    || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty() || Pin->PinId != Snapshot.Id
                    || Pin->PinName != Snapshot.Name || Pin->Direction != Snapshot.Direction || Pin->PinType != Snapshot.Type
                    || Pin->DefaultValue != Snapshot.DefaultValue || Pin->AutogeneratedDefaultValue != Snapshot.AutogeneratedDefaultValue) return nullptr;
            }
            return Current;
        };
        auto DeletedAsExpected = [&]() -> bool
        {
            UEdGraph* CurrentGraph = ResolveGraph();
            if (!CurrentGraph) return false;
            for (UEdGraphNode* Current : CurrentGraph->Nodes)
                if (Current && (TWeakObjectPtr<UEdGraphNode>(Current) == NodeIdentity || Current->NodeGuid == NodeGuid)) return false;
            return true;
        };
        if (!ResolveCurrent()) return GraphEditFail(Error, TEXT("node_state_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "EditGraphNode", "Edit Blueprint Node"));
        Attempt(Result);
        BP->Modify();
        if (!ResolveCurrent()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        GraphIdentity.Get()->Modify();
        if (!ResolveCurrent()) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        NodeIdentity.Get()->Modify();
        UEdGraphNode* Current = ResolveCurrent();
        if (!Current) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        // DestroyNode has internal notifications. These postconditions disclose
        // conflicts after deletion; they cannot make engine deletion atomic.
        Current->DestroyNode();
        if (!DeletedAsExpected()) return GraphEditFail(Error, TEXT("delete_postcondition_failed_deletion_may_have_occurred"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (!DeletedAsExpected()) return GraphEditFail(Error, TEXT("delete_postcondition_failed_deletion_may_have_occurred"));
        return true;
    }
    if (Op == TEXT("graph_connect") || Op == TEXT("graph_disconnect"))
    {
        if (!Fields(Operation, {TEXT("op"),TEXT("expected_dirty"),TEXT("graph_path"),TEXT("graph_guid"),TEXT("a"),TEXT("b"),TEXT("expected_a_links"),TEXT("expected_b_links")})) return GraphEditFail(Error, TEXT("invalid_operation"));
        const TSharedPtr<FJsonObject>* AObj = nullptr; const TSharedPtr<FJsonObject>* BObj = nullptr;
        const TArray<TSharedPtr<FJsonValue>>* ALinks = nullptr; const TArray<TSharedPtr<FJsonValue>>* BLinks = nullptr;
        if (!Operation->TryGetObjectField(TEXT("a"), AObj) || !Operation->TryGetObjectField(TEXT("b"), BObj) || !Operation->TryGetArrayField(TEXT("expected_a_links"), ALinks) || !Operation->TryGetArrayField(TEXT("expected_b_links"), BLinks)) return GraphEditFail(Error, TEXT("invalid_operation"));
        UEdGraphPin* A = FindPin(Graph, *AObj); UEdGraphPin* B = FindPin(Graph, *BObj);
        auto HealthyLinks = [](UEdGraphPin* Pin) -> bool
        {
            if (!Pin || Pin->WasTrashed() || !IsValid(Pin->GetOwningNodeUnchecked()) || !Pin->GetOwningNodeUnchecked()->Pins.Contains(Pin)) return false;
            for (UEdGraphPin* Peer : Pin->LinkedTo)
                if (!Peer || Peer->WasTrashed() || !IsValid(Peer->GetOwningNodeUnchecked())
                    || !Peer->GetOwningNodeUnchecked()->Pins.Contains(Peer) || !Peer->LinkedTo.Contains(Pin)) return false;
            return true;
        };
        if (!HealthyLinks(A) || !HealthyLinks(B) || A == B || A->GetOwningNode() == B->GetOwningNode() || !LinksMatch(A, ALinks) || !LinksMatch(B, BLinks)) return GraphEditFail(Error, TEXT("pin_state_mismatch"));
        const bool Connect = Op == TEXT("graph_connect");
        if (Connect ? (A->LinkedTo.Contains(B) || B->LinkedTo.Contains(A) || Schema->CanCreateConnection(A, B).Response != CONNECT_RESPONSE_MAKE) : (!A->LinkedTo.Contains(B) || !B->LinkedTo.Contains(A))) return GraphEditFail(Error, TEXT("connection_not_permitted"));
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<UEdGraphNode> AIdentity(A->GetOwningNode()), BIdentity(B->GetOwningNode());
        const FEdGraphPinType AType = A->PinType, BType = B->PinType;
        auto NewLinks = [&](const TArray<TSharedPtr<FJsonValue>>& Old, UEdGraphPin* Peer)
        {
            TArray<TSharedPtr<FJsonValue>> Next;
            for (const auto& Item : Old)
            {
                const auto& Link = Item->AsObject();
                FGuid PeerPinId, PeerNodeId;
                FGuid::Parse(Link->GetStringField(TEXT("pin_id")), PeerPinId);
                FGuid::Parse(Link->GetStringField(TEXT("node_guid")), PeerNodeId);
                if (!Connect && PeerPinId == Peer->PinId && PeerNodeId == Peer->GetOwningNode()->NodeGuid) continue;
                Next.Add(Item);
            }
            if (Connect)
            {
                const TSharedRef<FJsonObject> Link = MakeShared<FJsonObject>();
                Link->SetStringField(TEXT("node_guid"), Peer->GetOwningNode()->NodeGuid.ToString());
                Link->SetStringField(TEXT("pin_id"), Peer->PinId.ToString());
                Link->SetStringField(TEXT("pin_name"), Peer->PinName.ToString());
                Link->SetStringField(TEXT("direction"), Peer->Direction == EGPD_Input ? TEXT("input") : TEXT("output"));
                Next.Add(MakeShared<FJsonValueObject>(Link));
            }
            return Next;
        };
        const auto NewALinks = NewLinks(*ALinks, B), NewBLinks = NewLinks(*BLinks, A);
        auto ResolvePair = [&](bool After) -> bool
        {
            A = nullptr; B = nullptr;
            if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                || (GEditor && GEditor->PlayWorld) || !GraphIdentity.IsValid() || !AIdentity.IsValid() || !BIdentity.IsValid()) return false;
            TArray<UEdGraph*> Graphs;
            BP->GetAllGraphs(Graphs);
            UEdGraph* Current = nullptr;
            int32 GuidMatches = 0;
            for (UEdGraph* Candidate : Graphs)
            {
                if (!IsValid(Candidate)) continue;
                if (Candidate->GraphGuid == GraphGuid) ++GuidMatches;
                if (ObjectPath(Candidate) == GraphPath) { if (Current) return false; Current = Candidate; }
            }
            if (!Current || Current != GraphIdentity.Get() || GuidMatches != 1 || Current->GraphGuid != GraphGuid
                || Current->GetTypedOuter<UBlueprint>() != BP || !Current->GetSchema()
                || Current->GetSchema()->GetClass() != UEdGraphSchema_K2::StaticClass()) return false;
            A = FindPin(Current, *AObj); B = FindPin(Current, *BObj);
            if (!HealthyLinks(A) || !HealthyLinks(B) || A == B || A->GetOwningNode() != AIdentity.Get() || B->GetOwningNode() != BIdentity.Get()
                || A->GetOwningNode()->GetGraph() != Current || B->GetOwningNode()->GetGraph() != Current
                || !Current->Nodes.Contains(AIdentity.Get()) || !Current->Nodes.Contains(BIdentity.Get())
                || A->PinType != AType || B->PinType != BType) return false;
            return LinksMatch(A, After ? &NewALinks : ALinks) && LinksMatch(B, After ? &NewBLinks : BLinks);
        };
        if (!ResolvePair(false)) return GraphEditFail(Error, TEXT("pin_state_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "EditGraphLink", "Edit Blueprint Link"));
        Attempt(Result);
        BP->Modify();
        if (!ResolvePair(false)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        GraphIdentity.Get()->Modify();
        if (!ResolvePair(false)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        AIdentity.Get()->Modify();
        if (!ResolvePair(false)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        BIdentity.Get()->Modify();
        if (!ResolvePair(false)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        const UEdGraphSchema* CurrentSchema = GraphIdentity.Get()->GetSchema();
        if (Connect ? (A->LinkedTo.Contains(B) || B->LinkedTo.Contains(A) || CurrentSchema->CanCreateConnection(A, B).Response != CONNECT_RESPONSE_MAKE)
            : (!A->LinkedTo.Contains(B) || !B->LinkedTo.Contains(A))) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        if (Connect) { if (!CurrentSchema->TryCreateConnection(A, B)) return GraphEditFail(Error, TEXT("connection_failed_after_mutation")); }
        else CurrentSchema->BreakSinglePinLink(A, B);
        // Schema notifications may already have changed links. Never reuse pins
        // across those notifications or claim that engine mutation is atomic.
        if (!ResolvePair(true)) return GraphEditFail(Error, TEXT("link_postcondition_failed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (!ResolvePair(true)) return GraphEditFail(Error, TEXT("link_postcondition_failed_after_mutation"));
        return true;
    }
    if (Op == TEXT("graph_set_pin"))
    {
        if (!Fields(Operation, {TEXT("op"),TEXT("expected_dirty"),TEXT("graph_path"),TEXT("graph_guid"),TEXT("pin"),TEXT("expected_default_value"),TEXT("value")})) return GraphEditFail(Error, TEXT("invalid_operation"));
        const TSharedPtr<FJsonObject>* Spec = nullptr; FString Old, Value;
        if (!Operation->TryGetObjectField(TEXT("pin"), Spec) || !Operation->TryGetStringField(TEXT("expected_default_value"), Old) || !Operation->TryGetStringField(TEXT("value"), Value) || Value.Len() > 1024) return GraphEditFail(Error, TEXT("invalid_operation"));
        UEdGraphPin* Pin = FindPin(Graph, *Spec);
        if (!Pin || Pin->Direction != EGPD_Input || Pin->bDefaultValueIsReadOnly || Pin->bDefaultValueIsIgnored || Pin->bOrphanedPin || Pin->LinkedTo.Num() || Pin->DefaultValue != Old || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty() || Pin->PinType.ContainerType != EPinContainerType::None || Pin->PinType.PinSubCategoryObject.IsValid()) return GraphEditFail(Error, TEXT("pin_state_mismatch"));
        const FName Category = Pin->PinType.PinCategory;
        if (Category != UEdGraphSchema_K2::PC_Boolean && Category != UEdGraphSchema_K2::PC_Int && Category != UEdGraphSchema_K2::PC_Float && Category != UEdGraphSchema_K2::PC_String && Category != UEdGraphSchema_K2::PC_Name) return GraphEditFail(Error, TEXT("unsupported_pin_type"));
        if (!Schema->IsPinDefaultValid(Pin, Value, nullptr, FText::GetEmpty()).IsEmpty()) return GraphEditFail(Error, TEXT("invalid_pin_default"));
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const TWeakObjectPtr<UEdGraphNode> NodeIdentity(Pin->GetOwningNode());
        // Every Modify and schema notification can synchronously change graph
        // membership or destroy pins. Resolve from BP; never reuse a pre-callback pin.
        auto ResolveCurrent = [&](const FString& ExpectedValue) -> UEdGraphPin*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                || (GEditor && GEditor->PlayWorld) || !GraphIdentity.IsValid() || !NodeIdentity.IsValid()) return nullptr;
            TArray<UEdGraph*> CurrentGraphs;
            BP->GetAllGraphs(CurrentGraphs);
            UEdGraph* CurrentGraph = nullptr;
            int32 GuidMatches = 0;
            for (UEdGraph* Candidate : CurrentGraphs)
            {
                if (!IsValid(Candidate)) continue;
                if (Candidate->GraphGuid == GraphGuid) ++GuidMatches;
                if (ObjectPath(Candidate) == GraphPath)
                {
                    if (CurrentGraph) return nullptr;
                    CurrentGraph = Candidate;
                }
            }
            if (!CurrentGraph || CurrentGraph != GraphIdentity.Get() || GuidMatches != 1
                || CurrentGraph->GraphGuid != GraphGuid || CurrentGraph->GetTypedOuter<UBlueprint>() != BP
                || !CurrentGraph->GetSchema() || CurrentGraph->GetSchema()->GetClass() != UEdGraphSchema_K2::StaticClass()) return nullptr;
            UEdGraphNode* CurrentNode = NodeIdentity.Get();
            if (CurrentNode->GetGraph() != CurrentGraph || !CurrentGraph->Nodes.Contains(CurrentNode)) return nullptr;
            UEdGraphPin* Current = FindPin(CurrentGraph, *Spec);
            if (!Current || Current->GetOwningNodeUnchecked() != CurrentNode || Current->WasTrashed()
                || Current->Direction != EGPD_Input || Current->bDefaultValueIsReadOnly || Current->bDefaultValueIsIgnored
                || Current->bOrphanedPin || Current->LinkedTo.Num() || Current->DefaultValue != ExpectedValue
                || Current->DefaultObject || !Current->DefaultTextValue.IsEmpty()
                || Current->PinType.ContainerType != EPinContainerType::None || Current->PinType.PinSubCategoryObject.IsValid()) return nullptr;
            const FName CurrentCategory = Current->PinType.PinCategory;
            if (CurrentCategory != UEdGraphSchema_K2::PC_Boolean && CurrentCategory != UEdGraphSchema_K2::PC_Int
                && CurrentCategory != UEdGraphSchema_K2::PC_Float && CurrentCategory != UEdGraphSchema_K2::PC_String
                && CurrentCategory != UEdGraphSchema_K2::PC_Name) return nullptr;
            if (!CurrentGraph->GetSchema()->IsPinDefaultValid(Current, Value, nullptr, FText::GetEmpty()).IsEmpty()) return nullptr;
            return Current;
        };
        if (!ResolveCurrent(Old)) return GraphEditFail(Error, TEXT("pin_state_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "SetGraphPin", "Set Blueprint Pin Default"));
        Attempt(Result);
        BP->Modify();
        if (!ResolveCurrent(Old)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        GraphIdentity.Get()->Modify();
        if (!ResolveCurrent(Old)) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        NodeIdentity.Get()->Modify();
        UEdGraphPin* Current = ResolveCurrent(Old);
        if (!Current) return GraphEditFail(Error, TEXT("precondition_changed_during_modify"));
        GraphIdentity.Get()->GetSchema()->TrySetDefaultValue(*Current, Value);
        if (!ResolveCurrent(Value)) return GraphEditFail(Error, TEXT("pin_default_changed_or_rejected_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
        if (!ResolveCurrent(Value)) return GraphEditFail(Error, TEXT("pin_default_changed_or_rejected_after_mutation"));
        return true;
    }
    return GraphEditFail(Error, TEXT("unsupported_operation"));
}

#if WITH_DEV_AUTOMATION_TESTS
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FCallTargetIdentityTest, "UE427EditorBridge.Graph.CallTargetIdentity", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FCallTargetIdentityTest::RunTest(const FString& Parameters)
{
    UObject* Generated = NewObject<UEdGraph>(GetTransientPackage());
    UObject* Skeleton = NewObject<UEdGraph>(GetTransientPackage());
    UObject* Other = NewObject<UEdGraph>(GetTransientPackage());
    TestTrue(TEXT("generated target accepted"), IsCheckedCallTarget(Generated, Generated, Skeleton));
    TestTrue(TEXT("skeleton target accepted"), IsCheckedCallTarget(Skeleton, Generated, Skeleton));
    TestFalse(TEXT("unrelated target rejected"), IsCheckedCallTarget(Other, Generated, Skeleton));
    TestFalse(TEXT("null target rejected"), IsCheckedCallTarget(nullptr, Generated, Skeleton));
    TestFalse(TEXT("null identity rejected"), IsCheckedCallTarget(nullptr, nullptr, nullptr));
    UEdGraph* TargetGraph = NewObject<UEdGraph>(GetTransientPackage());
    UEdGraph* SourceGraph = NewObject<UEdGraph>(GetTransientPackage());
    UEdGraph* OtherGraph = NewObject<UEdGraph>(GetTransientPackage());
    TargetGraph->GraphGuid = FGuid::NewGuid(); SourceGraph->GraphGuid = FGuid::NewGuid(); OtherGraph->GraphGuid = FGuid::NewGuid();
    const FGuid TargetGuid = TargetGraph->GraphGuid, SourceGuid = SourceGraph->GraphGuid;
    TArray<UEdGraph*> Graphs = {TargetGraph, SourceGraph, OtherGraph};
    TestTrue(TEXT("source and target keep their own GUIDs"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    OtherGraph->GraphGuid = SourceGuid;
    TestFalse(TEXT("duplicate source GUID rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    OtherGraph->GraphGuid = TargetGuid;
    TestFalse(TEXT("duplicate target GUID rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    OtherGraph->GraphGuid = FGuid::NewGuid();
    Graphs.Add(SourceGraph);
    TestFalse(TEXT("duplicate source membership rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    Graphs.Remove(SourceGraph);
    TestFalse(TEXT("missing source rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    Graphs.Add(SourceGraph);
    Graphs.Remove(TargetGraph);
    TestFalse(TEXT("missing target rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    Graphs.Add(TargetGraph);
    SourceGraph->GraphGuid = TargetGuid;
    TestFalse(TEXT("source GUID change rejected"), CallGraphIdentitiesMatch(Graphs, TargetGraph, SourceGraph, TargetGuid, SourceGuid));
    return true;
}
#endif
