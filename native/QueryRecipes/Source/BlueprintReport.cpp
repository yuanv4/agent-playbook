#include "BlueprintReport.h"
#include "WidgetAnimationReport.h"
#include "BridgeUtils.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "GameFramework/Actor.h"
#include "WidgetBlueprint.h"
#include "Blueprint/WidgetTree.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Animation/WidgetAnimation.h"
#include "MovieScene.h"
#include "Components/Widget.h"
#include "Components/PanelWidget.h"
#include "Components/TextBlock.h"
#include "Components/SpinBox.h"
#include "Components/CanvasPanelSlot.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#include "Internationalization/Text.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_CallFunction.h"
#include "K2Node_ComponentBoundEvent.h"
#include "K2Node_MacroInstance.h"
#include "K2Node_Variable.h"
#if WITH_DEV_AUTOMATION_TESTS
#include "K2Node_VariableGet.h"
#endif
#include "Kismet/KismetSystemLibrary.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"
#if WITH_DEV_AUTOMATION_TESTS
#include "Misc/AutomationTest.h"
#include "Internationalization/StringTableCore.h"
#include "Internationalization/StringTableRegistry.h"
#include "Widgets/Text/STextBlock.h"
#include "Components/CanvasPanel.h"
#include <limits>
#endif

namespace
{
FString CompleteCPPType(FProperty* Property)
{
    FString Extended;
    return Property->GetCPPType(&Extended) + Extended;
}

bool AddFunctions(UBlueprint* BP, const FJsonObjectRef& Report, FString& Error)
{
    FJsonValues Functions;
    if (BP->GeneratedClass)
    {
        for (TFieldIterator<UFunction> It(BP->GeneratedClass, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        {
            UFunction* Function = *It;
            FJsonObjectRef Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("name"), Function->GetName());
            Item->SetStringField(TEXT("path"), ObjectPath(Function));
            Item->SetStringField(TEXT("flags_hex"), FString::Printf(TEXT("%08x"), static_cast<uint32>(Function->FunctionFlags)));
            FJsonValues Parameters;
            for (TFieldIterator<FProperty> Property(Function, EFieldIteratorFlags::ExcludeSuper); Property; ++Property)
            {
                if (!Property->HasAnyPropertyFlags(CPF_Parm)) continue;
                FJsonObjectRef P = MakeShared<FJsonObject>();
                P->SetStringField(TEXT("name"), Property->GetName());
                P->SetStringField(TEXT("cpp_type"), CompleteCPPType(*Property));
                P->SetStringField(TEXT("flags_hex"), FString::Printf(TEXT("%016llx"), static_cast<uint64>(Property->GetPropertyFlags())));
                P->SetNumberField(TEXT("array_dim"), Property->ArrayDim);
                P->SetBoolField(TEXT("is_return"), Property->HasAnyPropertyFlags(CPF_ReturnParm));
                P->SetBoolField(TEXT("is_out"), Property->HasAnyPropertyFlags(CPF_OutParm));
                P->SetBoolField(TEXT("is_ref"), Property->HasAnyPropertyFlags(CPF_ReferenceParm));
                Parameters.Add(MakeShared<FJsonValueObject>(P));
            }
            Item->SetArrayField(TEXT("parameters"), Parameters);
            Functions.Add(MakeShared<FJsonValueObject>(Item));
        }
    }
    Report->SetArrayField(TEXT("generated_functions"), Functions);
    Report->SetStringField(TEXT("generated_class"), ObjectPath(BP->GeneratedClass));
    return true;
}

TSharedPtr<FJsonObject> FunctionContract(UFunction* Function, UClass* InspectedClass, FString& Error)
{
    FJsonObjectRef Item = MakeShared<FJsonObject>();
    Item->SetStringField(TEXT("name"), Function->GetName());
    Item->SetStringField(TEXT("declaration_class"), ObjectPath(Function->GetOuterUClass()));
    Item->SetBoolField(TEXT("inherited"), Function->GetOuterUClass() != InspectedClass);
    Item->SetStringField(TEXT("flags_hex"), FString::Printf(TEXT("%08x"), static_cast<uint32>(Function->FunctionFlags)));
    FJsonValues Parameters;
    for (TFieldIterator<FProperty> Property(Function, EFieldIteratorFlags::ExcludeSuper); Property; ++Property)
    {
        if (!Property->HasAnyPropertyFlags(CPF_Parm)) continue;
        FJsonObjectRef P = MakeShared<FJsonObject>();
        P->SetStringField(TEXT("name"), Property->GetName());
        P->SetStringField(TEXT("cpp_type"), CompleteCPPType(*Property));
        P->SetStringField(TEXT("flags_hex"), FString::Printf(TEXT("%016llx"), static_cast<uint64>(Property->GetPropertyFlags())));
        P->SetBoolField(TEXT("is_return"), Property->HasAnyPropertyFlags(CPF_ReturnParm));
        P->SetBoolField(TEXT("is_out"), Property->HasAnyPropertyFlags(CPF_OutParm));
        P->SetBoolField(TEXT("is_ref"), Property->HasAnyPropertyFlags(CPF_ReferenceParm));
        Parameters.Add(MakeShared<FJsonValueObject>(P));
    }
    Item->SetArrayField(TEXT("parameters"), Parameters);
    return Item;
}

bool AddInheritedContracts(UBlueprint* BP, const FJsonObjectRef& Report, const TArray<FString>& RequestedNameStrings, FString& Error)
{
    TArray<FName> RequestedNames;
    for (const FString& Name : RequestedNameStrings) RequestedNames.Add(FName(*Name, FNAME_Find));
    FJsonValues Members;
    TSet<FName> MatchedNames;
    UClass* Class = BP->GeneratedClass;
    const auto IsRequested = [&RequestedNames, &RequestedNameStrings](FName Name) {
        if (RequestedNames.Num() == 0) return true;
        for (int32 Index = 0; Index < RequestedNames.Num(); ++Index)
            if (RequestedNames[Index] == Name && RequestedNameStrings[Index].Equals(Name.ToString(), ESearchCase::IgnoreCase)) return true;
        return false;
    };
    TSet<FName> SeenFunctions;
    for (UClass* Owner = Class; Owner; Owner = Owner->GetSuperClass())
    {
        for (TFieldIterator<UFunction> It(Owner, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        {
            UFunction* Function = *It;
            if (!Function || SeenFunctions.Contains(Function->GetFName())) continue;
            SeenFunctions.Add(Function->GetFName());
            if (!IsRequested(Function->GetFName())) continue;
            TSharedPtr<FJsonObject> Contract = FunctionContract(Function, Class, Error);
            if (!Contract.IsValid()) return false;
            Members.Add(MakeShared<FJsonValueObject>(Contract.ToSharedRef()));
            MatchedNames.Add(Function->GetFName());
        }
    }
    TSet<FName> SeenProperties;
    for (UClass* Owner = Class; Owner; Owner = Owner->GetSuperClass())
    {
        for (TFieldIterator<FProperty> It(Owner, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        {
            FProperty* Property = *It;
            if (!Property || SeenProperties.Contains(Property->GetFName())) continue;
            SeenProperties.Add(Property->GetFName());
            FMulticastDelegateProperty* Delegate = CastField<FMulticastDelegateProperty>(Property);
            if (!Delegate || !IsRequested(Property->GetFName())) continue;
            FJsonObjectRef Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("name"), Property->GetName());
            Item->SetStringField(TEXT("declaration_class"), ObjectPath(Owner));
            Item->SetBoolField(TEXT("inherited"), Owner != Class);
            Item->SetStringField(TEXT("property_type"), CompleteCPPType(Property));
            Item->SetStringField(TEXT("flags_hex"), FString::Printf(TEXT("%016llx"), static_cast<uint64>(Property->GetPropertyFlags())));
            if (Delegate->SignatureFunction)
            {
                TSharedPtr<FJsonObject> Signature = FunctionContract(Delegate->SignatureFunction, Class, Error);
                if (!Signature.IsValid()) return false;
                Item->SetObjectField(TEXT("signature"), Signature);
            }
            Members.Add(MakeShared<FJsonValueObject>(Item));
            MatchedNames.Add(Property->GetFName());
        }
    }
    FJsonValues Requested, Unmatched;
    for (int32 Index = 0; Index < RequestedNames.Num(); ++Index)
    {
        AddString(Requested, RequestedNameStrings[Index]);
        if (!RequestedNameStrings[Index].Equals(RequestedNames[Index].ToString(), ESearchCase::IgnoreCase) || !MatchedNames.Contains(RequestedNames[Index])) AddString(Unmatched, RequestedNameStrings[Index]);
    }
    Report->SetArrayField(TEXT("contract_members"), Members);
    if (RequestedNames.Num())
    {
        Report->SetArrayField(TEXT("requested_member_names"), Requested);
        Report->SetArrayField(TEXT("unmatched_member_names"), Unmatched);
    }
    return true;
}

bool AddAnimations(UWidgetBlueprint* WBP, const FJsonObjectRef& Report, FString& Error)
{
    FJsonValues Items;
    UClass* InspectedClass = WBP ? WBP->GeneratedClass : nullptr;
    for (UClass* Owner = InspectedClass; Owner; Owner = Owner->GetSuperClass())
    {
        UWidgetBlueprintGeneratedClass* Generated = Cast<UWidgetBlueprintGeneratedClass>(Owner);
        if (!Generated) break;
        for (UWidgetAnimation* Animation : Generated->Animations)
        {
            if (!Animation) continue;
            FJsonObjectRef Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("object_name"), Animation->GetName());
            Item->SetStringField(TEXT("object_path"), ObjectPath(Animation));
            Item->SetStringField(TEXT("object_class"), ObjectPath(Animation->GetClass()));
            UMovieScene* MovieScene = Animation->GetMovieScene();
            Item->SetStringField(TEXT("movie_scene_name"), MovieScene ? MovieScene->GetName() : FString());
            Item->SetStringField(TEXT("movie_scene_path"), ObjectPath(MovieScene));
            Item->SetStringField(TEXT("declaration_class"), ObjectPath(Owner));
            Item->SetBoolField(TEXT("inherited"), Owner != InspectedClass);
            FObjectPropertyBase* GeneratedProperty = MovieScene ? FindFProperty<FObjectPropertyBase>(InspectedClass, MovieScene->GetFName()) : nullptr;
            const bool bAnimationProperty = GeneratedProperty && GeneratedProperty->PropertyClass && GeneratedProperty->PropertyClass->IsChildOf(UWidgetAnimation::StaticClass());
            Item->SetStringField(TEXT("generated_property_name"), GeneratedProperty ? GeneratedProperty->GetName() : FString());
            Item->SetStringField(TEXT("generated_property_type"), GeneratedProperty ? CompleteCPPType(GeneratedProperty) : FString());
            Item->SetBoolField(TEXT("generated_property_found"), GeneratedProperty != nullptr);
            Item->SetBoolField(TEXT("generated_property_is_animation"), bAnimationProperty);
            Items.Add(MakeShared<FJsonValueObject>(Item));
        }
    }
    AddWidgetAnimationStructure(WBP, Report);
    Report->SetArrayField(TEXT("animations"), Items);
    Report->SetNumberField(TEXT("animation_count"), Items.Num());
    return true;
}

void AddFunctionIdentity(UK2Node_CallFunction* Node, UBlueprint* BP, const FJsonObjectRef& JsonNode)
{
    const FMemberReference& Reference = Node->FunctionReference;
    const FName MemberName = Reference.GetMemberName();
    UClass* LookupClass = Reference.GetMemberParentClass(BP ? BP->GeneratedClass : nullptr);
    const bool bSupported = LookupClass && !MemberName.IsNone() && Reference.GetMemberScopeName().IsEmpty();
    UFunction* Declaration = nullptr;
    if (bSupported)
    {
        for (UClass* Owner = LookupClass; Owner && !Declaration; Owner = Owner->GetSuperClass())
        {
            for (TFieldIterator<UFunction> It(Owner, EFieldIteratorFlags::ExcludeSuper); It; ++It)
                if ((*It)->GetFName() == MemberName) { Declaration = *It; break; }
        }
    }
    FJsonObjectRef Identity = MakeShared<FJsonObject>();
    FJsonObjectRef Original = MakeShared<FJsonObject>();
    Original->SetStringField(TEXT("member_name"), MemberName.ToString());
    const FGuid Guid = Reference.GetMemberGuid();
    if (Guid.IsValid()) Original->SetStringField(TEXT("member_guid"), Guid.ToString());
    else Original->SetField(TEXT("member_guid"), MakeShared<FJsonValueNull>());
    Original->SetBoolField(TEXT("self_context"), Reference.IsSelfContext());
    Original->SetStringField(TEXT("parent_class_path"), ObjectPath(Reference.GetMemberParentClass()));
    Original->SetStringField(TEXT("parent_package_path"), ObjectPath(Reference.GetMemberParentPackage()));
    Original->SetStringField(TEXT("member_scope"), Reference.GetMemberScopeName());
    Identity->SetObjectField(TEXT("reference"), Original);
    FJsonObjectRef Resolution = MakeShared<FJsonObject>();
    Resolution->SetStringField(TEXT("state"), Declaration ? TEXT("resolved") : TEXT("unresolved"));
    Resolution->SetStringField(TEXT("method"), TEXT("loaded_class_name_lookup"));
    Resolution->SetStringField(TEXT("semantics"), TEXT("loaded declaration name match only; not compiler resolution"));
    Resolution->SetStringField(TEXT("reason"), Declaration ? TEXT("") : !LookupClass ? (Reference.GetMemberParentPackage() ? TEXT("unsupported_package_reference") : TEXT("class_unavailable")) : MemberName.IsNone() ? TEXT("empty_member_name") : !Reference.GetMemberScopeName().IsEmpty() ? TEXT("unsupported_member_scope") : TEXT("declaration_not_found"));
    Identity->SetObjectField(TEXT("resolution"), Resolution);
    if (Declaration)
    {
        FJsonObjectRef Decl = MakeShared<FJsonObject>();
        Decl->SetStringField(TEXT("name"), Declaration->GetName());
        Decl->SetStringField(TEXT("path"), ObjectPath(Declaration));
        Decl->SetStringField(TEXT("owner_class_path"), ObjectPath(Declaration->GetOuterUClass()));
        Identity->SetObjectField(TEXT("declaration"), Decl);
    }
    else Identity->SetField(TEXT("declaration"), MakeShared<FJsonValueNull>());
    JsonNode->SetObjectField(TEXT("function_identity"), Identity);
}

void AddVariableIdentity(UK2Node_Variable* Node, UBlueprint* BP, const FJsonObjectRef& JsonNode)
{
    const FMemberReference& Reference = Node->VariableReference;
    const FName Name = Reference.GetMemberName();
    const FGuid Guid = Reference.GetMemberGuid();
    FJsonObjectRef Identity = MakeShared<FJsonObject>();
    FJsonObjectRef Original = MakeShared<FJsonObject>();
    Original->SetStringField(TEXT("member_name"), Name.ToString());
    if (Guid.IsValid()) Original->SetStringField(TEXT("member_guid"), Guid.ToString());
    else Original->SetField(TEXT("member_guid"), MakeShared<FJsonValueNull>());
    Original->SetBoolField(TEXT("self_context"), Reference.IsSelfContext());
    Original->SetStringField(TEXT("parent_class_path"), ObjectPath(Reference.GetMemberParentClass()));
    Original->SetStringField(TEXT("parent_package_path"), ObjectPath(Reference.GetMemberParentPackage()));
    Original->SetStringField(TEXT("member_scope"), Reference.GetMemberScopeName());
    Identity->SetObjectField(TEXT("reference"), Original);

    int32 Matches = 0;
    const FBPVariableDescription* Match = nullptr;
    const bool bSupported = BP && Reference.IsSelfContext() && Reference.GetMemberScopeName().IsEmpty() && !Name.IsNone() && Guid.IsValid();
    if (bSupported)
    {
        for (const FBPVariableDescription& Variable : BP->NewVariables)
            if (Variable.VarName == Name && Variable.VarGuid == Guid) { Match = &Variable; ++Matches; }
    }
    FJsonObjectRef Resolution = MakeShared<FJsonObject>();
    Resolution->SetStringField(TEXT("state"), Matches == 1 ? TEXT("resolved") : Matches > 1 ? TEXT("ambiguous") : TEXT("unresolved"));
    Resolution->SetStringField(TEXT("method"), TEXT("authored_self_guid_name_match"));
    Resolution->SetStringField(TEXT("semantics"), TEXT("current authored declaration match only; not compiler resolution or placement eligibility"));
    Resolution->SetStringField(TEXT("reason"), Matches == 1 ? TEXT("") : Matches > 1 ? TEXT("multiple_declarations") : !BP ? TEXT("blueprint_unavailable") : !Reference.IsSelfContext() ? TEXT("unsupported_non_self_reference") : !Reference.GetMemberScopeName().IsEmpty() ? TEXT("unsupported_member_scope") : Name.IsNone() ? TEXT("empty_member_name") : !Guid.IsValid() ? TEXT("missing_member_guid") : TEXT("declaration_not_matched"));
    Identity->SetObjectField(TEXT("resolution"), Resolution);
    if (Matches == 1)
    {
        FJsonObjectRef Declaration = MakeShared<FJsonObject>();
        Declaration->SetStringField(TEXT("name"), Match->VarName.ToString());
        Declaration->SetStringField(TEXT("guid"), Match->VarGuid.ToString());
        Declaration->SetStringField(TEXT("owner_blueprint_path"), ObjectPath(BP));
        Identity->SetObjectField(TEXT("declaration"), Declaration);
    }
    else Identity->SetField(TEXT("declaration"), MakeShared<FJsonValueNull>());
    JsonNode->SetObjectField(TEXT("variable_identity"), Identity);
}

void AddMacroIdentity(UK2Node_MacroInstance* Node, const FJsonObjectRef& JsonNode)
{
    FJsonObjectRef Identity = MakeShared<FJsonObject>();
    Identity->SetStringField(TEXT("source_blueprint_path"), ObjectPath(Node->GetSourceBlueprint()));
    FJsonObjectRef Resolution = MakeShared<FJsonObject>();
    Resolution->SetStringField(TEXT("method"), TEXT("copied_graph_reference"));
    FGraphReference ReferenceCopy;
    FStructProperty* Property = FindFProperty<FStructProperty>(Node->GetClass(), TEXT("MacroGraphReference"));
    if (!Property) Resolution->SetStringField(TEXT("reason"), TEXT("reference_field_missing"));
    else if (Property->Struct != FGraphReference::StaticStruct()) Resolution->SetStringField(TEXT("reason"), TEXT("reference_field_type_mismatch"));
    else
    {
        ReferenceCopy = *Property->ContainerPtrToValuePtr<const FGraphReference>(Node);
        UEdGraph* MacroGraph = ReferenceCopy.GetGraph();
        UBlueprint* Source = ReferenceCopy.GetBlueprint();
        if (MacroGraph && Source)
        {
            Resolution->SetStringField(TEXT("state"), TEXT("resolved"));
            Resolution->SetStringField(TEXT("reason"), TEXT(""));
            FJsonObjectRef Graph = MakeShared<FJsonObject>();
            Graph->SetStringField(TEXT("name"), MacroGraph->GetName());
            Graph->SetStringField(TEXT("path"), ObjectPath(MacroGraph));
            Graph->SetStringField(TEXT("guid"), MacroGraph->GraphGuid.ToString());
            Identity->SetObjectField(TEXT("graph"), Graph);
        }
        else Resolution->SetStringField(TEXT("reason"), TEXT("graph_not_found"));
    }
    if (!Resolution->HasField(TEXT("state"))) Resolution->SetStringField(TEXT("state"), TEXT("unresolved"));
    if (!Identity->HasField(TEXT("graph"))) Identity->SetField(TEXT("graph"), MakeShared<FJsonValueNull>());
    Identity->SetObjectField(TEXT("resolution"), Resolution);
    JsonNode->SetObjectField(TEXT("macro_identity"), Identity);
}

void AddAuthoredVariables(UBlueprint* BP, const FJsonObjectRef& Report)
{
    FJsonValues Variables;
    for (const FBPVariableDescription& Variable : BP->NewVariables)
    {
        FJsonObjectRef V = MakeShared<FJsonObject>();
        V->SetStringField(TEXT("guid"), Variable.VarGuid.ToString());
        V->SetStringField(TEXT("name"), Variable.VarName.ToString());
        const FEdGraphPinType& T = Variable.VarType;
        struct FSupportedType { const TCHAR* Wire; FName Category; };
        const FSupportedType Types[] = {
            {TEXT("bool"), UEdGraphSchema_K2::PC_Boolean}, {TEXT("int"), UEdGraphSchema_K2::PC_Int},
            {TEXT("int64"), UEdGraphSchema_K2::PC_Int64}, {TEXT("float"), UEdGraphSchema_K2::PC_Float},
            {TEXT("name"), UEdGraphSchema_K2::PC_Name}, {TEXT("string"), UEdGraphSchema_K2::PC_String}
        };
        const TCHAR* WireType = nullptr;
        for (const FSupportedType& Entry : Types)
        {
            FEdGraphPinType Expected;
            Expected.PinCategory = Entry.Category;
            if (!T.bIsUObjectWrapper && T == Expected) { WireType = Entry.Wire; break; }
        }
        if (WireType)
        {
            V->SetStringField(TEXT("type"), WireType);
            V->SetStringField(TEXT("default"), Variable.DefaultValue);
        }
        else
        {
            V->SetField(TEXT("type"), MakeShared<FJsonValueNull>());
            V->SetField(TEXT("default"), MakeShared<FJsonValueNull>());
        }
        Variables.Add(MakeShared<FJsonValueObject>(V));
    }
    Report->SetArrayField(TEXT("authored_variables"), Variables);
}

const TCHAR* DesiredEnabledStateName(ENodeEnabledState State)
{
    switch (State)
    {
    case ENodeEnabledState::Enabled: return TEXT("enabled");
    case ENodeEnabledState::Disabled: return TEXT("disabled");
    case ENodeEnabledState::DevelopmentOnly: return TEXT("development_only");
    default: return nullptr;
    }
}

bool AddGraphs(UBlueprint* BP, const FJsonObjectRef& Report, FString& Error)
{
    FJsonValues FunctionGraphs;
    for (UEdGraph* Graph : BP->FunctionGraphs)
    {
        if (!Graph) continue;
        FJsonObjectRef Item = MakeShared<FJsonObject>();
        Item->SetStringField(TEXT("name"), Graph->GetName());
        Item->SetStringField(TEXT("path"), ObjectPath(Graph));
        Item->SetStringField(TEXT("guid"), Graph->GraphGuid.ToString());
        FunctionGraphs.Add(MakeShared<FJsonValueObject>(Item));
    }
    Report->SetArrayField(TEXT("authored_function_graphs"), FunctionGraphs);
    TArray<UEdGraph*> AllGraphs;
    BP->GetAllGraphs(AllGraphs);
    FJsonValues Graphs;
    int64 Nodes = 0, Pins = 0;
    for (UEdGraph* Graph : AllGraphs)
    {
        if (!Graph) continue;
        FJsonObjectRef G = MakeShared<FJsonObject>();
        G->SetStringField(TEXT("name"), Graph->GetName());
        G->SetStringField(TEXT("path"), ObjectPath(Graph));
        G->SetStringField(TEXT("guid"), Graph->GraphGuid.ToString());
        G->SetStringField(TEXT("schema"), ObjectPath(Graph->GetSchema()));
        G->SetNumberField(TEXT("node_slot_count"), Graph->Nodes.Num());
        int32 NullNodeCount = 0;
        FJsonValues GraphNodes;
        for (UEdGraphNode* Node : Graph->Nodes)
        {
            if (!Node) { ++NullNodeCount; continue; }
            const TCHAR* EnabledState = DesiredEnabledStateName(Node->GetDesiredEnabledState());
            if (!EnabledState) { Error = TEXT("invalid_graph_node_enabled_state"); return false; }
            ++Nodes;
            FJsonObjectRef N = MakeShared<FJsonObject>();
            N->SetStringField(TEXT("desired_enabled_state"), EnabledState);
            N->SetBoolField(TEXT("user_set_enabled_state"), Node->HasUserSetTheEnabledState());
            N->SetStringField(TEXT("name"), Node->GetName());
            N->SetStringField(TEXT("path"), ObjectPath(Node));
            N->SetStringField(TEXT("class"), ObjectPath(Node->GetClass()));
            N->SetStringField(TEXT("guid"), Node->NodeGuid.ToString());
            N->SetStringField(TEXT("node_comment"), Node->NodeComment);
            N->SetNumberField(TEXT("position_x"), Node->NodePosX);
            N->SetNumberField(TEXT("position_y"), Node->NodePosY);
            if (UK2Node_ComponentBoundEvent* Event = Cast<UK2Node_ComponentBoundEvent>(Node))
            {
                FJsonObjectRef Identity = MakeShared<FJsonObject>();
                Identity->SetStringField(TEXT("component_property_name"), Event->ComponentPropertyName.ToString());
                Identity->SetStringField(TEXT("delegate_property_name"), Event->DelegatePropertyName.ToString());
                Identity->SetStringField(TEXT("delegate_owner_class"), ObjectPath(Event->DelegateOwnerClass));
                Identity->SetStringField(TEXT("custom_function_name"), Event->CustomFunctionName.ToString());
                N->SetObjectField(TEXT("component_bound_event"), Identity);
            }
            if (UK2Node_CallFunction* FunctionNode = Cast<UK2Node_CallFunction>(Node)) AddFunctionIdentity(FunctionNode, BP, N);
            if (UK2Node_MacroInstance* MacroNode = Cast<UK2Node_MacroInstance>(Node)) AddMacroIdentity(MacroNode, N);
            if (UK2Node_Variable* VariableNode = Cast<UK2Node_Variable>(Node)) AddVariableIdentity(VariableNode, BP, N);
            N->SetNumberField(TEXT("pin_slot_count"), Node->Pins.Num());
            int32 NullPinCount = 0;
            FJsonValues NodePins;
            for (UEdGraphPin* Pin : Node->Pins)
            {
                if (!Pin) { ++NullPinCount; continue; }
                ++Pins;
                FJsonObjectRef P = MakeShared<FJsonObject>();
                P->SetBoolField(TEXT("is_trashed"), Pin->WasTrashed());
                P->SetBoolField(TEXT("owner_is_node"), Pin->GetOwningNodeUnchecked() == Node);
                P->SetBoolField(TEXT("default_text_is_empty"), Pin->DefaultTextValue.IsEmpty());
                P->SetBoolField(TEXT("default_object_is_null"), Pin->DefaultObject == nullptr);
                P->SetNumberField(TEXT("raw_link_count"), Pin->LinkedTo.Num());
                P->SetStringField(TEXT("name"), Pin->PinName.ToString());
                P->SetStringField(TEXT("id"), Pin->PinId.ToString());
                P->SetStringField(TEXT("direction"), Pin->Direction == EGPD_Output ? TEXT("output") : TEXT("input"));
                P->SetStringField(TEXT("category"), Pin->PinType.PinCategory.ToString());
                P->SetStringField(TEXT("subcategory"), Pin->PinType.PinSubCategory.ToString());
                P->SetStringField(TEXT("subcategory_object"), ObjectPath(Pin->PinType.PinSubCategoryObject.Get()));
                const FSimpleMemberReference& Member = Pin->PinType.PinSubCategoryMemberReference;
                if (Member.MemberParent && !IsValid(Member.MemberParent)) { Error = TEXT("invalid_pin_member_reference_parent"); return false; }
                FJsonObjectRef MemberSnapshot = MakeShared<FJsonObject>();
                if (Member.MemberParent) MemberSnapshot->SetStringField(TEXT("parent_path"), Member.MemberParent->GetPathName());
                else MemberSnapshot->SetField(TEXT("parent_path"), MakeShared<FJsonValueNull>());
                if (Member.MemberName != NAME_None) MemberSnapshot->SetStringField(TEXT("name"), Member.MemberName.ToString());
                else MemberSnapshot->SetField(TEXT("name"), MakeShared<FJsonValueNull>());
                if (Member.MemberGuid.IsValid()) MemberSnapshot->SetStringField(TEXT("guid"), Member.MemberGuid.ToString());
                else MemberSnapshot->SetField(TEXT("guid"), MakeShared<FJsonValueNull>());
                P->SetObjectField(TEXT("subcategory_member_reference"), MemberSnapshot);
                P->SetNumberField(TEXT("container"), static_cast<int32>(Pin->PinType.ContainerType));
                if (Pin->PinType.ContainerType == EPinContainerType::Map)
                {
                    const FEdGraphTerminalType& Terminal = Pin->PinType.PinValueType;
                    FJsonObjectRef ValueType = MakeShared<FJsonObject>();
                    ValueType->SetStringField(TEXT("category"), Terminal.TerminalCategory.ToString());
                    ValueType->SetStringField(TEXT("subcategory"), Terminal.TerminalSubCategory.ToString());
                    FJsonObjectRef Object = MakeShared<FJsonObject>();
                    UObject* Resolved = Terminal.TerminalSubCategoryObject.Get();
                    Object->SetStringField(TEXT("state"), Terminal.TerminalSubCategoryObject.IsExplicitlyNull() ? TEXT("null") : Resolved ? TEXT("valid") : TEXT("invalid"));
                    if (Resolved) Object->SetStringField(TEXT("path"), Resolved->GetPathName());
                    else Object->SetField(TEXT("path"), MakeShared<FJsonValueNull>());
                    ValueType->SetObjectField(TEXT("subcategory_object"), Object);
                    ValueType->SetBoolField(TEXT("is_const"), Terminal.bTerminalIsConst);
                    ValueType->SetBoolField(TEXT("is_weak_pointer"), Terminal.bTerminalIsWeakPointer);
                    ValueType->SetBoolField(TEXT("is_uobject_wrapper"), Terminal.bTerminalIsUObjectWrapper);
                    P->SetObjectField(TEXT("map_value_type"), ValueType);
                }
                else P->SetField(TEXT("map_value_type"), MakeShared<FJsonValueNull>());
                P->SetBoolField(TEXT("is_reference"), Pin->PinType.bIsReference);
                P->SetBoolField(TEXT("is_const"), Pin->PinType.bIsConst);
                P->SetBoolField(TEXT("is_weak_pointer"), Pin->PinType.bIsWeakPointer);
                P->SetBoolField(TEXT("is_uobject_wrapper"), Pin->PinType.bIsUObjectWrapper);
                P->SetBoolField(TEXT("is_orphaned"), Pin->bOrphanedPin);
                P->SetBoolField(TEXT("hidden"), Pin->bHidden);
                P->SetBoolField(TEXT("not_connectable"), Pin->bNotConnectable);
                P->SetBoolField(TEXT("default_value_is_read_only"), Pin->bDefaultValueIsReadOnly);
                P->SetBoolField(TEXT("default_value_is_ignored"), Pin->bDefaultValueIsIgnored);
                P->SetStringField(TEXT("default_value"), Pin->DefaultValue);
                P->SetStringField(TEXT("autogenerated_default_value"), Pin->AutogeneratedDefaultValue);
                FJsonObjectRef DefaultText = MakeShared<FJsonObject>();
                DefaultText->SetStringField(TEXT("display"), Pin->DefaultTextValue.ToString());
                FString ExportText;
                FTextStringHelper::WriteToBuffer(ExportText, Pin->DefaultTextValue);
                DefaultText->SetStringField(TEXT("export_text"), ExportText);
                P->SetObjectField(TEXT("default_text"), DefaultText);
                P->SetStringField(TEXT("default_object"), ObjectPath(Pin->DefaultObject));
                FJsonValues LinkItems, LinkIdentities;
                for (UEdGraphPin* Link : Pin->LinkedTo)
                {
                    UEdGraphNode* LinkNode = Link ? Link->GetOwningNodeUnchecked() : nullptr;
                    if (!IsValid(LinkNode)) { Error = TEXT("invalid_graph_link"); return false; }
                    AddString(LinkItems, ObjectPath(LinkNode) + TEXT(":") + Link->PinName.ToString());
                    FJsonObjectRef Identity = MakeShared<FJsonObject>();
                    Identity->SetStringField(TEXT("node_guid"), LinkNode->NodeGuid.ToString());
                    Identity->SetStringField(TEXT("pin_id"), Link->PinId.ToString());
                    Identity->SetStringField(TEXT("pin_name"), Link->PinName.ToString());
                    Identity->SetStringField(TEXT("direction"), Link->Direction == EGPD_Output ? TEXT("output") : TEXT("input"));
                    LinkIdentities.Add(MakeShared<FJsonValueObject>(Identity));
                }
                P->SetArrayField(TEXT("links"), LinkItems);
                P->SetArrayField(TEXT("link_identities"), LinkIdentities);
                NodePins.Add(MakeShared<FJsonValueObject>(P));
            }
            N->SetNumberField(TEXT("null_pin_count"), NullPinCount);
            N->SetArrayField(TEXT("pins"), NodePins);
            GraphNodes.Add(MakeShared<FJsonValueObject>(N));
        }
        G->SetNumberField(TEXT("null_node_count"), NullNodeCount);
        G->SetArrayField(TEXT("nodes"), GraphNodes);
        Graphs.Add(MakeShared<FJsonValueObject>(G));
    }
    Report->SetArrayField(TEXT("graphs"), Graphs);
    Report->SetNumberField(TEXT("graph_count"), Graphs.Num());
    Report->SetNumberField(TEXT("node_count"), Nodes);
    Report->SetNumberField(TEXT("pin_count"), Pins);
    return true;
}

bool AddWidgets(UWidgetBlueprint* WBP, const FJsonObjectRef& Report, FString& Error)
{
    Report->SetBoolField(TEXT("umg_applicable"), WBP != nullptr);
    if (!WBP) { Report->SetBoolField(TEXT("tree_available"), false); Report->SetArrayField(TEXT("widgets"), {}); return true; }
    Report->SetBoolField(TEXT("tree_available"), WBP->WidgetTree != nullptr);
    FJsonValues Widgets;
    if (WBP->WidgetTree && WBP->WidgetTree->RootWidget)
    {
        TSet<UWidget*> SeenWidgets;
        TArray<TPair<UWidget*, FString>> Stack;
        Stack.Add(TPair<UWidget*, FString>(WBP->WidgetTree->RootWidget, FString()));
        while (Stack.Num())
        {
            const TPair<UWidget*, FString> Pair = Stack.Pop(false);
            UWidget* Widget = Pair.Key;
            if (!Widget || SeenWidgets.Contains(Widget)) continue;
            SeenWidgets.Add(Widget);
            FJsonObjectRef Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("name"), Widget->GetName());
            Item->SetStringField(TEXT("path"), ObjectPath(Widget));
            Item->SetStringField(TEXT("class"), ObjectPath(Widget->GetClass()));
            Item->SetBoolField(TEXT("is_variable"), Widget->bIsVariable);
            Item->SetStringField(TEXT("panel_parent"), Pair.Value);
            const TCHAR* StoredVisibility = nullptr;
            switch (Widget->Visibility)
            {
                case ESlateVisibility::Visible: StoredVisibility = TEXT("visible"); break;
                case ESlateVisibility::Collapsed: StoredVisibility = TEXT("collapsed"); break;
                case ESlateVisibility::Hidden: StoredVisibility = TEXT("hidden"); break;
                case ESlateVisibility::HitTestInvisible: StoredVisibility = TEXT("hit_test_invisible"); break;
                case ESlateVisibility::SelfHitTestInvisible: StoredVisibility = TEXT("self_hit_test_invisible"); break;
                default: Error = TEXT("invalid_stored_visibility"); return false;
            }
            Item->SetStringField(TEXT("stored_visibility"), StoredVisibility);
            Item->SetStringField(TEXT("stored_visibility_source"), TEXT("asset_widget_tree"));
            Item->SetBoolField(TEXT("stored_is_enabled"), Widget->bIsEnabled != 0);
            Item->SetStringField(TEXT("stored_is_enabled_source"), TEXT("asset_widget_tree"));
            if (const UTextBlock* TextBlock = Cast<UTextBlock>(Widget))
            {
                Item->SetStringField(TEXT("value_source"), TEXT("asset_widget_tree"));
                if (TextBlock->Text.IsFromStringTable()) Item->SetStringField(TEXT("cached_display_text_omitted"), TEXT("string_table_reference"));
                else Item->SetStringField(TEXT("cached_display_text"), FTextInspector::GetDisplayString(TextBlock->Text));
            }
            if (const USpinBox* Spin = Cast<USpinBox>(Widget))
            {
                Item->SetStringField(TEXT("value_source"), TEXT("asset_widget_tree"));
                if (FMath::IsFinite(Spin->Value)) Item->SetNumberField(TEXT("stored_value"), static_cast<double>(Spin->Value));
                else Item->SetStringField(TEXT("stored_value_omitted"), TEXT("non_finite_number"));
            }
            UPanelSlot* Slot = Widget->Slot;
            Item->SetBoolField(TEXT("slot_present"), Slot != nullptr);
            if (Slot)
            {
                Item->SetStringField(TEXT("slot_class"), ObjectPath(Slot->GetClass()));
                if (UCanvasPanelSlot* Canvas = Cast<UCanvasPanelSlot>(Slot))
                {
                    Item->SetBoolField(TEXT("slot_values_supported"), true);
                    const FMargin M = Canvas->LayoutData.Offsets;
                    FJsonObjectRef Offsets = MakeShared<FJsonObject>();
                    Offsets->SetNumberField(TEXT("left"), M.Left); Offsets->SetNumberField(TEXT("top"), M.Top);
                    Offsets->SetNumberField(TEXT("right"), M.Right); Offsets->SetNumberField(TEXT("bottom"), M.Bottom);
                    Item->SetObjectField(TEXT("offsets"), Offsets);
                    FJsonObjectRef Anchors = MakeShared<FJsonObject>();
                    Anchors->SetNumberField(TEXT("min_x"), Canvas->LayoutData.Anchors.Minimum.X);
                    Anchors->SetNumberField(TEXT("min_y"), Canvas->LayoutData.Anchors.Minimum.Y);
                    Anchors->SetNumberField(TEXT("max_x"), Canvas->LayoutData.Anchors.Maximum.X);
                    Anchors->SetNumberField(TEXT("max_y"), Canvas->LayoutData.Anchors.Maximum.Y);
                    Item->SetObjectField(TEXT("anchors"), Anchors);
                    Item->SetNumberField(TEXT("z_order"), Canvas->ZOrder);
                    Item->SetBoolField(TEXT("auto_size"), Canvas->bAutoSize);
                }
                else Item->SetBoolField(TEXT("slot_values_supported"), false);
            }
            if (UPanelWidget* Panel = Cast<UPanelWidget>(Widget))
            {
                FJsonValues Children;
                for (int32 Index = 0; Index < Panel->GetChildrenCount(); ++Index)
                {
                    UWidget* Child = Panel->GetChildAt(Index);
                    if (!Child) continue;
                    AddString(Children, Child->GetName());
                }
                Item->SetArrayField(TEXT("children"), Children);
                for (int32 Index = Panel->GetChildrenCount() - 1; Index >= 0; --Index)
                    if (UWidget* Child = Panel->GetChildAt(Index)) Stack.Add(TPair<UWidget*, FString>(Child, Widget->GetName()));
            }
            Widgets.Add(MakeShared<FJsonValueObject>(Item));
        }
    }
    Report->SetArrayField(TEXT("widgets"), Widgets);
    Report->SetStringField(TEXT("root_widget"), WBP->WidgetTree && WBP->WidgetTree->RootWidget ? WBP->WidgetTree->RootWidget->GetName() : FString());
    return true;
}

#if WITH_DEV_AUTOMATION_TESTS
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintGraphNodeSlotsReportTest, "UE427EditorBridge.Blueprint.GraphNodeSlots", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintGraphNodeSlotsReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    UEdGraph* Empty = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    Blueprint->FunctionGraphs.Add(Empty);
    UEdGraphNode* First = NewObject<UEdGraphNode>(Graph);
    UEdGraphNode* Second = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(nullptr);
    Graph->Nodes.Add(First);
    Graph->Nodes.Add(nullptr);
    Graph->Nodes.Add(Second);
    Graph->Nodes.Add(First);
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    const bool bReported = AddGraphs(Blueprint, Report, Error);
    Graph->Nodes.RemoveAt(4);
    Graph->Nodes.RemoveAt(2);
    Graph->Nodes.RemoveAt(0);
    TestTrue(TEXT("graph report succeeds"), bReported);
    if (!bReported) { AddError(Error); return false; }
    const auto& Graphs = Report->GetArrayField(TEXT("graphs"));
    const auto Snapshot = Graphs[0]->AsObject();
    const auto& Nodes = Snapshot->GetArrayField(TEXT("nodes"));
    TestEqual(TEXT("raw slots"), Snapshot->GetIntegerField(TEXT("node_slot_count")), 5);
    TestEqual(TEXT("null slots"), Snapshot->GetIntegerField(TEXT("null_node_count")), 2);
    TestEqual(TEXT("non-null occurrences"), Nodes.Num(), 3);
    if (Nodes.Num() == 3)
    {
        TestEqual(TEXT("first node"), Nodes[0]->AsObject()->GetStringField(TEXT("path")), First->GetPathName());
        TestEqual(TEXT("second node"), Nodes[1]->AsObject()->GetStringField(TEXT("path")), Second->GetPathName());
        TestEqual(TEXT("duplicate retained"), Nodes[2]->AsObject()->GetStringField(TEXT("path")), First->GetPathName());
    }
    TestEqual(TEXT("empty graph slots"), Graphs[1]->AsObject()->GetIntegerField(TEXT("node_slot_count")), 0);
    TestEqual(TEXT("empty graph nulls"), Graphs[1]->AsObject()->GetIntegerField(TEXT("null_node_count")), 0);
    TestEqual(TEXT("aggregate nodes"), Report->GetIntegerField(TEXT("node_count")), 3);
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintPinRawFactsReportTest, "UE427EditorBridge.Blueprint.PinRawFacts", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintPinRawFactsReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    UEdGraphNode* Other = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    Graph->Nodes.Add(Other);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("Input"));
    UEdGraphPin* Peer = Other->CreatePin(EGPD_Output, NAME_None, TEXT("Peer"));
    Pin->DefaultTextValue = FText::FromString(TEXT("text"));
    Pin->DefaultObject = Blueprint;
    Pin->LinkedTo.Add(Peer);
    Node->Pins.Add(nullptr);
    Node->Pins.Add(Peer);
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    const bool bReported = AddGraphs(Blueprint, Report, Error);
    Node->Pins.RemoveAt(Node->Pins.Num() - 2, 2);
    TestTrue(TEXT("graph report succeeds"), bReported);
    if (!bReported) { AddError(Error); Pin->LinkedTo.Reset(); return false; }
    const auto JsonNode = Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"))[0]->AsObject();
    const auto& Pins = JsonNode->GetArrayField(TEXT("pins"));
    TestEqual(TEXT("all slots counted"), JsonNode->GetIntegerField(TEXT("pin_slot_count")), 3);
    TestEqual(TEXT("null slots counted"), JsonNode->GetIntegerField(TEXT("null_pin_count")), 1);
    TestEqual(TEXT("non-null pins emitted"), Pins.Num(), 2);
    const auto JsonPin = Pins[0]->AsObject();
    const auto JsonPeer = Pins[1]->AsObject();
    TestFalse(TEXT("live pin is not trashed"), JsonPin->GetBoolField(TEXT("is_trashed")));
    TestTrue(TEXT("own pin owner matches"), JsonPin->GetBoolField(TEXT("owner_is_node")));
    TestFalse(TEXT("text is nonempty"), JsonPin->GetBoolField(TEXT("default_text_is_empty")));
    TestFalse(TEXT("object is non-null"), JsonPin->GetBoolField(TEXT("default_object_is_null")));
    TestEqual(TEXT("link slots counted"), JsonPin->GetIntegerField(TEXT("raw_link_count")), 1);
    TestFalse(TEXT("other node owns peer"), JsonPeer->GetBoolField(TEXT("owner_is_node")));
    TestTrue(TEXT("peer empty text"), JsonPeer->GetBoolField(TEXT("default_text_is_empty")));
    TestTrue(TEXT("peer null object"), JsonPeer->GetBoolField(TEXT("default_object_is_null")));
    TestEqual(TEXT("peer has no links"), JsonPeer->GetIntegerField(TEXT("raw_link_count")), 0);
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    Pin->LinkedTo.Reset();
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintUserEnabledReportTest, "UE427EditorBridge.Blueprint.UserEnabledState", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintUserEnabledReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Automatic = NewObject<UEdGraphNode>(Graph);
    UEdGraphNode* User = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Automatic);
    Graph->Nodes.Add(User);
    Automatic->SetEnabledState(ENodeEnabledState::Disabled, false);
    User->SetEnabledState(ENodeEnabledState::Disabled, true);
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    if (!AddGraphs(Blueprint, Report, Error)) { AddError(Error); return false; }
    const auto& Nodes = Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"));
    TestFalse(TEXT("automatic raw flag"), Nodes[0]->AsObject()->GetBoolField(TEXT("user_set_enabled_state")));
    TestTrue(TEXT("user raw flag"), Nodes[1]->AsObject()->GetBoolField(TEXT("user_set_enabled_state")));
    TestEqual(TEXT("same desired state"), Nodes[0]->AsObject()->GetStringField(TEXT("desired_enabled_state")), Nodes[1]->AsObject()->GetStringField(TEXT("desired_enabled_state")));
    TestFalse(TEXT("automatic unchanged"), Automatic->HasUserSetTheEnabledState());
    TestTrue(TEXT("user unchanged"), User->HasUserSetTheEnabledState());
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintNodeCommentReportTest, "UE427EditorBridge.Blueprint.NodeComment", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintNodeCommentReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* EmptyNode = NewObject<UEdGraphNode>(Graph);
    UEdGraphNode* TextNode = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(EmptyNode);
    Graph->Nodes.Add(TextNode);
    const FString Expected = FString::ChrN(4096, TEXT('x')) + TEXT("\n中文 \"quoted\" ");
    TextNode->NodeComment = Expected;
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    if (!AddGraphs(Blueprint, Report, Error)) { AddError(Error); return false; }
    const auto& Nodes = Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"));
    TestEqual(TEXT("empty comment retained"), Nodes[0]->AsObject()->GetStringField(TEXT("node_comment")), FString());
    TestEqual(TEXT("raw long comment retained"), Nodes[1]->AsObject()->GetStringField(TEXT("node_comment")), Expected);
    TestEqual(TEXT("node unchanged"), TextNode->NodeComment, Expected);
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintPinMemberReferenceReportTest, "UE427EditorBridge.Blueprint.PinMemberReference", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintPinMemberReferenceReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("Fixture"));
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    auto ReadMember = [&]() -> TSharedPtr<FJsonObject> {
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        FString Error;
        if (!AddGraphs(Blueprint, Report, Error)) { AddError(Error); return nullptr; }
        return Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"))[0]->AsObject()->GetArrayField(TEXT("pins"))[0]->AsObject()->GetObjectField(TEXT("subcategory_member_reference"));
    };
    auto Snapshot = ReadMember();
    if (!Snapshot.IsValid()) return false;
    TestTrue(TEXT("null parent"), Snapshot->HasTypedField<EJson::Null>(TEXT("parent_path")));
    TestTrue(TEXT("none name"), Snapshot->HasTypedField<EJson::Null>(TEXT("name")));
    TestTrue(TEXT("invalid guid"), Snapshot->HasTypedField<EJson::Null>(TEXT("guid")));
    FSimpleMemberReference& Member = Pin->PinType.PinSubCategoryMemberReference;
    UObject* Parent = NewObject<UEdGraph>(GetTransientPackage());
    Member.MemberParent = Parent;
    Member.MemberName = TEXT("UnresolvedMember");
    Member.MemberGuid = FGuid(1, 2, 3, 4);
    Snapshot = ReadMember();
    if (!Snapshot.IsValid()) return false;
    TestEqual(TEXT("non-class parent path"), Snapshot->GetStringField(TEXT("parent_path")), Parent->GetPathName());
    TestEqual(TEXT("unresolved name retained"), Snapshot->GetStringField(TEXT("name")), FString(TEXT("UnresolvedMember")));
    TestEqual(TEXT("guid retained"), Snapshot->GetStringField(TEXT("guid")), Member.MemberGuid.ToString());
    TestTrue(TEXT("reference unchanged"), Member.MemberParent == Parent && Member.MemberName == FName(TEXT("UnresolvedMember")) && Member.MemberGuid == FGuid(1, 2, 3, 4));
    Parent->MarkPendingKill();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    TestFalse(TEXT("invalid non-null parent fails closed"), AddGraphs(Blueprint, Report, Error));
    TestEqual(TEXT("invalid parent error"), Error, FString(TEXT("invalid_pin_member_reference_parent")));
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintMapValueReportTest, "UE427EditorBridge.Blueprint.MapValueType", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintMapValueReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("Fixture"));
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    auto ReadPin = [&]() -> TSharedPtr<FJsonObject> {
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        FString Error;
        if (!AddGraphs(Blueprint, Report, Error)) { AddError(Error); return nullptr; }
        return Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"))[0]->AsObject()->GetArrayField(TEXT("pins"))[0]->AsObject();
    };
    for (EPinContainerType Container : { EPinContainerType::None, EPinContainerType::Array, EPinContainerType::Set })
    {
        Pin->PinType.ContainerType = Container;
        TestTrue(TEXT("non-map has null value type"), ReadPin()->HasTypedField<EJson::Null>(TEXT("map_value_type")));
    }
    for (EPinContainerType Container : { EPinContainerType::None, EPinContainerType::Array, EPinContainerType::Set, EPinContainerType::Map })
    {
        Pin->PinType.ContainerType = Container;
        for (int32 Bits = 0; Bits < 4; ++Bits)
        {
            Pin->PinType.bIsWeakPointer = (Bits & 1) != 0;
            Pin->PinType.bIsUObjectWrapper = (Bits & 2) != 0;
            Pin->PinType.PinValueType.bTerminalIsWeakPointer = (Bits & 1) == 0;
            Pin->PinType.PinValueType.bTerminalIsUObjectWrapper = (Bits & 2) == 0;
            const auto Item = ReadPin();
            TestEqual(TEXT("top-level weak"), Item->GetBoolField(TEXT("is_weak_pointer")), (Bits & 1) != 0);
            TestEqual(TEXT("top-level wrapper"), Item->GetBoolField(TEXT("is_uobject_wrapper")), (Bits & 2) != 0);
            if (Container == EPinContainerType::Map)
            {
                const auto MapValue = Item->GetObjectField(TEXT("map_value_type"));
                TestEqual(TEXT("independent terminal weak"), MapValue->GetBoolField(TEXT("is_weak_pointer")), (Bits & 1) == 0);
                TestEqual(TEXT("independent terminal wrapper"), MapValue->GetBoolField(TEXT("is_uobject_wrapper")), (Bits & 2) == 0);
            }
            TestEqual(TEXT("weak unchanged"), !!Pin->PinType.bIsWeakPointer, (Bits & 1) != 0);
            TestEqual(TEXT("wrapper unchanged"), !!Pin->PinType.bIsUObjectWrapper, (Bits & 2) != 0);
        }
    }
    Pin->PinType.ContainerType = EPinContainerType::Map;
    FEdGraphTerminalType& Terminal = Pin->PinType.PinValueType;
    Terminal.TerminalCategory = TEXT("object");
    Terminal.TerminalSubCategory = TEXT("fixture");
    Terminal.bTerminalIsConst = true;
    Terminal.bTerminalIsWeakPointer = true;
    Terminal.bTerminalIsUObjectWrapper = true;
    auto Value = ReadPin()->GetObjectField(TEXT("map_value_type"));
    TestEqual(TEXT("category"), Value->GetStringField(TEXT("category")), FString(TEXT("object")));
    TestEqual(TEXT("subcategory"), Value->GetStringField(TEXT("subcategory")), FString(TEXT("fixture")));
    TestTrue(TEXT("const"), Value->GetBoolField(TEXT("is_const")));
    TestTrue(TEXT("weak"), Value->GetBoolField(TEXT("is_weak_pointer")));
    TestTrue(TEXT("wrapper"), Value->GetBoolField(TEXT("is_uobject_wrapper")));
    auto Object = Value->GetObjectField(TEXT("subcategory_object"));
    TestEqual(TEXT("explicit null state"), Object->GetStringField(TEXT("state")), FString(TEXT("null")));
    TestTrue(TEXT("null path"), Object->HasTypedField<EJson::Null>(TEXT("path")));
    UObject* Target = NewObject<UEdGraph>(GetTransientPackage());
    Terminal.TerminalSubCategoryObject = Target;
    Object = ReadPin()->GetObjectField(TEXT("map_value_type"))->GetObjectField(TEXT("subcategory_object"));
    TestEqual(TEXT("valid state"), Object->GetStringField(TEXT("state")), FString(TEXT("valid")));
    TestEqual(TEXT("valid path"), Object->GetStringField(TEXT("path")), Target->GetPathName());
    Target->MarkPendingKill();
    Object = ReadPin()->GetObjectField(TEXT("map_value_type"))->GetObjectField(TEXT("subcategory_object"));
    TestEqual(TEXT("invalid state"), Object->GetStringField(TEXT("state")), FString(TEXT("invalid")));
    TestTrue(TEXT("invalid path null"), Object->HasTypedField<EJson::Null>(TEXT("path")));
    TestFalse(TEXT("invalid remains non-null weak pointer"), Terminal.TerminalSubCategoryObject.IsExplicitlyNull());
    TestTrue(TEXT("terminal flags unchanged"), Terminal.bTerminalIsConst && Terminal.bTerminalIsWeakPointer && Terminal.bTerminalIsUObjectWrapper);
    Terminal.bTerminalIsConst = false;
    Terminal.bTerminalIsWeakPointer = false;
    Terminal.bTerminalIsUObjectWrapper = false;
    Value = ReadPin()->GetObjectField(TEXT("map_value_type"));
    TestFalse(TEXT("const false"), Value->GetBoolField(TEXT("is_const")));
    TestFalse(TEXT("weak false"), Value->GetBoolField(TEXT("is_weak_pointer")));
    TestFalse(TEXT("wrapper false"), Value->GetBoolField(TEXT("is_uobject_wrapper")));
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintPinTextSnapshotTest, "UE427EditorBridge.Blueprint.PinTextSnapshot", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintPinTextSnapshotTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("TextFixture"));
    const FText Cases[] = { FText::GetEmpty(), FText::FromString(TEXT("Hello \"world\"")), NSLOCTEXT("BridgeTest", "PinKey", "Localized source") };
    for (const FText& Text : Cases)
    {
        Pin->AutogeneratedDefaultValue = TEXT("baseline");
        Pin->DefaultValue = TEXT("different authored value");
        Pin->DefaultTextValue = Text;
        const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
        FString ExpectedExport;
        FTextStringHelper::WriteToBuffer(ExpectedExport, Text);
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        FString Error;
        TestTrue(TEXT("graph report succeeds"), AddGraphs(Blueprint, Report, Error));
        const auto JsonPin = Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"))[0]->AsObject()->GetArrayField(TEXT("pins"))[0]->AsObject();
        TestEqual(TEXT("raw baseline"), JsonPin->GetStringField(TEXT("autogenerated_default_value")), FString(TEXT("baseline")));
        TestEqual(TEXT("authored value remains independent"), JsonPin->GetStringField(TEXT("default_value")), FString(TEXT("different authored value")));
        const auto Snapshot = JsonPin->GetObjectField(TEXT("default_text"));
        TestEqual(TEXT("display"), Snapshot->GetStringField(TEXT("display")), Text.ToString());
        TestEqual(TEXT("export"), Snapshot->GetStringField(TEXT("export_text")), ExpectedExport);
        TestEqual(TEXT("text unchanged"), Pin->DefaultTextValue.ToString(), Text.ToString());
        TestEqual(TEXT("baseline unchanged"), Pin->AutogeneratedDefaultValue, FString(TEXT("baseline")));
        TestEqual(TEXT("authored unchanged"), Pin->DefaultValue, FString(TEXT("different authored value")));
        TestEqual(TEXT("dirty unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    }
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintGraphStateReportTest, "UE427EditorBridge.Blueprint.GraphState", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintGraphStateReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("Fixture"));
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    struct FCase { ENodeEnabledState State; const TCHAR* Expected; bool bOrphaned; bool bHidden; bool bNotConnectable; bool bReadOnly; bool bIgnored; };
    const FCase Cases[] = {{ENodeEnabledState::Enabled, TEXT("enabled"), false, false, false, false, false}, {ENodeEnabledState::Disabled, TEXT("disabled"), true, true, false, true, false}, {ENodeEnabledState::DevelopmentOnly, TEXT("development_only"), false, false, true, false, true}, {ENodeEnabledState::Enabled, TEXT("enabled"), false, true, true, true, true}};
    for (const FCase& Case : Cases)
    {
        Node->SetEnabledState(Case.State);
        Pin->bOrphanedPin = Case.bOrphaned;
        Pin->bHidden = Case.bHidden;
        Pin->bNotConnectable = Case.bNotConnectable;
        Pin->bDefaultValueIsReadOnly = Case.bReadOnly;
        Pin->bDefaultValueIsIgnored = Case.bIgnored;
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        FString Error;
        TestTrue(TEXT("graph report succeeds"), AddGraphs(Blueprint, Report, Error));
        const auto JsonNode = Report->GetArrayField(TEXT("graphs"))[0]->AsObject()->GetArrayField(TEXT("nodes"))[0]->AsObject();
        TestEqual(TEXT("desired state"), JsonNode->GetStringField(TEXT("desired_enabled_state")), FString(Case.Expected));
        TestEqual(TEXT("orphaned flag"), JsonNode->GetArrayField(TEXT("pins"))[0]->AsObject()->GetBoolField(TEXT("is_orphaned")), Case.bOrphaned);
        const auto JsonPin = JsonNode->GetArrayField(TEXT("pins"))[0]->AsObject();
        TestTrue(TEXT("hidden flag is boolean"), JsonPin->HasTypedField<EJson::Boolean>(TEXT("hidden")));
        TestTrue(TEXT("not_connectable flag is boolean"), JsonPin->HasTypedField<EJson::Boolean>(TEXT("not_connectable")));
        TestEqual(TEXT("hidden flag"), JsonPin->GetBoolField(TEXT("hidden")), Case.bHidden);
        TestEqual(TEXT("not_connectable flag"), JsonPin->GetBoolField(TEXT("not_connectable")), Case.bNotConnectable);
        TestTrue(TEXT("read-only default flag is boolean"), JsonPin->HasTypedField<EJson::Boolean>(TEXT("default_value_is_read_only")));
        TestTrue(TEXT("ignored default flag is boolean"), JsonPin->HasTypedField<EJson::Boolean>(TEXT("default_value_is_ignored")));
        TestEqual(TEXT("read-only default flag"), JsonPin->GetBoolField(TEXT("default_value_is_read_only")), Case.bReadOnly);
        TestEqual(TEXT("ignored default flag"), JsonPin->GetBoolField(TEXT("default_value_is_ignored")), Case.bIgnored);
        TestTrue(TEXT("node unchanged"), Node->GetDesiredEnabledState() == Case.State && Pin->bOrphanedPin == Case.bOrphaned && Pin->bHidden == Case.bHidden && Pin->bNotConnectable == Case.bNotConnectable && Pin->bDefaultValueIsReadOnly == Case.bReadOnly && Pin->bDefaultValueIsIgnored == Case.bIgnored);
    }
    Node->SetEnabledState(static_cast<ENodeEnabledState>(255));
    FJsonObjectRef InvalidReport = MakeShared<FJsonObject>();
    FString Error;
    TestFalse(TEXT("unknown state rejects report"), AddGraphs(Blueprint, InvalidReport, Error));
    TestEqual(TEXT("unknown state error"), Error, FString(TEXT("invalid_graph_node_enabled_state")));
    TestEqual(TEXT("dirty state unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintInvalidLinkReportTest, "UE427EditorBridge.Blueprint.InvalidLinkOwner", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintInvalidLinkReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Blueprint->FunctionGraphs.Add(Graph);
    UEdGraphNode* Node = NewObject<UEdGraphNode>(Graph);
    UEdGraphNode* PeerNode = NewObject<UEdGraphNode>(Graph);
    Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Input, NAME_None, TEXT("Input"));
    UEdGraphPin* Peer = PeerNode->CreatePin(EGPD_Output, NAME_None, TEXT("Peer"));
    Peer->SetOwningNode(nullptr);
    Pin->LinkedTo.Add(Peer);
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    TestFalse(TEXT("unowned live peer rejects report"), AddGraphs(Blueprint, Report, Error));
    TestEqual(TEXT("invalid link error"), Error, FString(TEXT("invalid_graph_link")));
    Pin->LinkedTo.Reset();
    Peer->SetOwningNode(PeerNode);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetStoredEnabledReportTest, "UE427EditorBridge.Widgets.StoredEnabled", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FWidgetStoredEnabledReportTest::RunTest(const FString& Parameters)
{
    UWidgetBlueprint* Blueprint = NewObject<UWidgetBlueprint>(GetTransientPackage());
    Blueprint->WidgetTree = NewObject<UWidgetTree>(Blueprint);
    UCanvasPanel* Root = NewObject<UCanvasPanel>(Blueprint->WidgetTree);
    UTextBlock* Child = NewObject<UTextBlock>(Blueprint->WidgetTree);
    Blueprint->WidgetTree->RootWidget = Root;
    Root->AddChild(Child);
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    auto Check = [&](bool RootExpected, bool ChildExpected)
    {
        FJsonObjectRef Report = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("enabled report succeeds"), AddWidgets(Blueprint, Report, Error))) return;
        const auto& Items = Report->GetArrayField(TEXT("widgets"));
        if (!TestEqual(TEXT("root and child reported"), Items.Num(), 2)) return;
        TestEqual(TEXT("root stored bit"), Items[0]->AsObject()->GetBoolField(TEXT("stored_is_enabled")), RootExpected);
        TestEqual(TEXT("child stored bit"), Items[1]->AsObject()->GetBoolField(TEXT("stored_is_enabled")), ChildExpected);
        for (const auto& Item : Items) TestEqual(TEXT("enabled provenance"), Item->AsObject()->GetStringField(TEXT("stored_is_enabled_source")), FString(TEXT("asset_widget_tree")));
        TestEqual(TEXT("root bit unchanged"), Root->bIsEnabled != 0, RootExpected);
        TestEqual(TEXT("child bit unchanged"), Child->bIsEnabled != 0, ChildExpected);
        TestEqual(TEXT("dirty unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    };
    Root->bIsEnabled = false; Child->bIsEnabled = true;
    Check(false, true);
    TestFalse(TEXT("root Slate absent"), Root->GetCachedWidget().IsValid());
    TestFalse(TEXT("child Slate absent"), Child->GetCachedWidget().IsValid());
    Root->bIsEnabled = true; Child->bIsEnabled = false;
    Check(true, false);
    TestFalse(TEXT("root Slate still absent"), Root->GetCachedWidget().IsValid());
    TestFalse(TEXT("child Slate still absent"), Child->GetCachedWidget().IsValid());
    int32 BindingCalls = 0;
    TSharedPtr<SWidget> Slate = Child->TakeWidget();
    struct FSlateCleanup
    {
        UTextBlock* Widget;
        TSharedPtr<SWidget>& SlateRef;
        ~FSlateCleanup() { if (SlateRef.IsValid()) SlateRef->SetEnabled(TAttribute<bool>(true)); Widget->ReleaseSlateResources(true); SlateRef.Reset(); }
    } Cleanup{ Child, Slate };
    for (bool Stored : { true, false })
    {
        Child->bIsEnabled = Stored;
        Slate->SetEnabled(TAttribute<bool>(!Stored));
        TestEqual(TEXT("getter sees divergent Slate"), Child->GetIsEnabled(), !Stored);
        Check(true, Stored);
        TestEqual(TEXT("Slate remains divergent"), Slate->IsEnabled(), !Stored);
        TestTrue(TEXT("cached Slate identity"), Child->GetCachedWidget() == Slate);
    }
    Child->bIsEnabled = true;
    Slate->SetEnabled(TAttribute<bool>::Create(TAttribute<bool>::FGetter::CreateLambda([&BindingCalls]() { ++BindingCalls; return false; })));
    BindingCalls = 0;
    Check(true, true);
    TestEqual(TEXT("inspection did not evaluate binding"), BindingCalls, 0);
    TestFalse(TEXT("getter positive control"), Child->GetIsEnabled());
    TestTrue(TEXT("getter evaluated binding"), BindingCalls > 0);
    TestTrue(TEXT("cached Slate remains identical"), Child->GetCachedWidget() == Slate);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetStoredVisibilityReportTest, "UE427EditorBridge.Widgets.StoredVisibility", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FWidgetStoredVisibilityReportTest::RunTest(const FString& Parameters)
{
    UWidgetBlueprint* Blueprint = NewObject<UWidgetBlueprint>(GetTransientPackage());
    Blueprint->WidgetTree = NewObject<UWidgetTree>(Blueprint);
    UCanvasPanel* Root = NewObject<UCanvasPanel>(Blueprint->WidgetTree);
    UTextBlock* Child = NewObject<UTextBlock>(Blueprint->WidgetTree);
    Blueprint->WidgetTree->RootWidget = Root;
    Root->AddChild(Child);
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    const ESlateVisibility Values[] = { ESlateVisibility::Visible, ESlateVisibility::Collapsed, ESlateVisibility::Hidden, ESlateVisibility::HitTestInvisible, ESlateVisibility::SelfHitTestInvisible };
    const TCHAR* Names[] = { TEXT("visible"), TEXT("collapsed"), TEXT("hidden"), TEXT("hit_test_invisible"), TEXT("self_hit_test_invisible") };
    for (int32 Index = 0; Index < UE_ARRAY_COUNT(Values); ++Index)
    {
        Root->Visibility = Values[Index];
        Child->Visibility = Values[4 - Index];
        FJsonObjectRef Report = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("stored visibility report"), AddWidgets(Blueprint, Report, Error))) return false;
        const auto& Items = Report->GetArrayField(TEXT("widgets"));
        if (!TestEqual(TEXT("root and child reported"), Items.Num(), 2)) return false;
        TestEqual(TEXT("root stored visibility"), Items[0]->AsObject()->GetStringField(TEXT("stored_visibility")), FString(Names[Index]));
        TestEqual(TEXT("child stored visibility"), Items[1]->AsObject()->GetStringField(TEXT("stored_visibility")), FString(Names[4 - Index]));
        for (const auto& Item : Items) TestEqual(TEXT("visibility provenance"), Item->AsObject()->GetStringField(TEXT("stored_visibility_source")), FString(TEXT("asset_widget_tree")));
        TestFalse(TEXT("root Slate not constructed"), Root->GetCachedWidget().IsValid());
        TestFalse(TEXT("child Slate not constructed"), Child->GetCachedWidget().IsValid());
        TestTrue(TEXT("root storage unchanged"), Root->Visibility == Values[Index]);
        TestTrue(TEXT("child storage unchanged"), Child->Visibility == Values[4 - Index]);
        TestEqual(TEXT("dirty unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    }
    Child->Visibility = static_cast<ESlateVisibility>(255);
    FJsonObjectRef InvalidReport = MakeShared<FJsonObject>(); FString Error;
    TestFalse(TEXT("invalid child fails report"), AddWidgets(Blueprint, InvalidReport, Error));
    TestEqual(TEXT("invalid error"), Error, FString(TEXT("invalid_stored_visibility")));
    TestFalse(TEXT("no partial widget list"), InvalidReport->HasField(TEXT("widgets")));
    Child->Visibility = ESlateVisibility::Visible;
    Root->Visibility = ESlateVisibility::Visible;
    const TSharedRef<SWidget> Slate = Child->TakeWidget();
    Slate->SetVisibility(EVisibility::Collapsed);
    Child->Visibility = ESlateVisibility::Hidden;
    TestTrue(TEXT("getter sees divergent Slate"), Child->GetVisibility() == ESlateVisibility::Collapsed);
    FJsonObjectRef Report = MakeShared<FJsonObject>(); Error.Reset();
    if (!TestTrue(TEXT("divergent report"), AddWidgets(Blueprint, Report, Error))) return false;
    TestEqual(TEXT("report reads stored value"), Report->GetArrayField(TEXT("widgets"))[1]->AsObject()->GetStringField(TEXT("stored_visibility")), FString(TEXT("hidden")));
    TestTrue(TEXT("Slate remains collapsed"), Child->GetVisibility() == ESlateVisibility::Collapsed);
    int32 BindingCalls = 0;
    Slate->SetVisibility(TAttribute<EVisibility>::Create(TAttribute<EVisibility>::FGetter::CreateLambda([&BindingCalls]() { ++BindingCalls; return EVisibility::Collapsed; })));
    BindingCalls = 0;
    Report = MakeShared<FJsonObject>();
    TestTrue(TEXT("bound report"), AddWidgets(Blueprint, Report, Error));
    TestEqual(TEXT("binding not evaluated"), BindingCalls, 0);
    TestEqual(TEXT("bound storage reported"), Report->GetArrayField(TEXT("widgets"))[1]->AsObject()->GetStringField(TEXT("stored_visibility")), FString(TEXT("hidden")));
    TestTrue(TEXT("getter positive control"), Child->GetVisibility() == ESlateVisibility::Collapsed);
    TestTrue(TEXT("getter evaluates binding"), BindingCalls > 0);
    TestTrue(TEXT("cached Slate unchanged"), Child->GetCachedWidget() == Slate);
    TestEqual(TEXT("dirty still unchanged"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    Child->ReleaseSlateResources(true);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FTextBlockCachedDisplayReportTest, "UE427EditorBridge.Widgets.CachedText", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FTextBlockCachedDisplayReportTest::RunTest(const FString& Parameters)
{
    UWidgetBlueprint* Blueprint = NewObject<UWidgetBlueprint>(GetTransientPackage());
    Blueprint->WidgetTree = NewObject<UWidgetTree>(Blueprint);
    UTextBlock* TextBlock = NewObject<UTextBlock>(Blueprint->WidgetTree);
    Blueprint->WidgetTree->RootWidget = TextBlock;
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    auto Snapshot = [&]()
    {
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        FString Error;
        TestTrue(TEXT("text widget report succeeds"), AddWidgets(Blueprint, Report, Error));
        return Report->GetArrayField(TEXT("widgets"))[0]->AsObject();
    };
    for (const FString& Literal : { FString(), FString(TEXT("Widget persistence probe")), FString(TEXT("\u6587\u672c \u03a9")) })
    {
        TextBlock->Text = FText::FromString(Literal);
        const TSharedPtr<FJsonObject> Item = Snapshot();
        TestEqual(TEXT("exact cached display string"), Item->GetStringField(TEXT("cached_display_text")), Literal);
        TestEqual(TEXT("asset tree provenance"), Item->GetStringField(TEXT("value_source")), FString(TEXT("asset_widget_tree")));
        TestFalse(TEXT("literal is not omitted"), Item->HasField(TEXT("cached_display_text_omitted")));
        TestFalse(TEXT("no legacy omission"), Item->HasField(TEXT("text_omitted")));
        TestFalse(TEXT("inspection creates no Slate widget"), TextBlock->GetCachedWidget().IsValid());
    }
    TextBlock->Text = FText::FromString(TEXT("Slate value"));
    const TSharedRef<SWidget> Slate = TextBlock->TakeWidget();
    TextBlock->Text = FText::FromString(TEXT("Stored value"));
    TestEqual(TEXT("fixture getter reads divergent Slate"), TextBlock->GetText().ToString(), FString(TEXT("Slate value")));
    TestEqual(TEXT("report reads storage"), Snapshot()->GetStringField(TEXT("cached_display_text")), FString(TEXT("Stored value")));
    TestEqual(TEXT("inspection does not synchronize Slate"), TextBlock->GetText().ToString(), FString(TEXT("Slate value")));
    int32 BindingCalls = 0;
    const TSharedRef<STextBlock> SlateText = StaticCastSharedRef<STextBlock>(Slate);
    SlateText->SetText(TAttribute<FText>::Create(TAttribute<FText>::FGetter::CreateLambda([&BindingCalls]()
    {
        ++BindingCalls;
        return FText::FromString(TEXT("Bound value"));
    })));
    BindingCalls = 0;
    TestEqual(TEXT("bound Slate does not affect stored report"), Snapshot()->GetStringField(TEXT("cached_display_text")), FString(TEXT("Stored value")));
    TestEqual(TEXT("inspection does not execute Slate binding"), BindingCalls, 0);
    TestEqual(TEXT("binding positive control"), TextBlock->GetText().ToString(), FString(TEXT("Bound value")));
    TestTrue(TEXT("getter executes binding"), BindingCalls > 0);
    TestTrue(TEXT("cached Slate identity unchanged"), TextBlock->GetCachedWidget() == Slate);
    TextBlock->ReleaseSlateResources(true);

    const FName TableId(*(TEXT("BridgeCachedText_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    const FStringTableRef Table = FStringTable::NewStringTable();
    Table->SetSourceString(TEXT("Key"), TEXT("Resident table text"));
    FStringTableRegistry::Get().RegisterStringTable(TableId, Table);
    TextBlock->Text = FText::FromStringTable(TableId, TEXT("Key"), EStringTableLoadingPolicy::Find);
    TestEqual(TEXT("resident table omission"), Snapshot()->GetStringField(TEXT("cached_display_text_omitted")), FString(TEXT("string_table_reference")));
    FStringTableRegistry::Get().UnregisterStringTable(TableId);
    const TSharedPtr<FJsonObject> Missing = Snapshot();
    TestEqual(TEXT("missing table omission"), Missing->GetStringField(TEXT("cached_display_text_omitted")), FString(TEXT("string_table_reference")));
    TestFalse(TEXT("table display string not reported"), Missing->HasField(TEXT("cached_display_text")));
    Blueprint->WidgetTree->RootWidget = NewObject<USpinBox>(Blueprint->WidgetTree);
    const TSharedPtr<FJsonObject> Spin = Snapshot();
    TestFalse(TEXT("non-text widget has no cached text"), Spin->HasField(TEXT("cached_display_text")));
    TestFalse(TEXT("non-text widget has no text omission"), Spin->HasField(TEXT("cached_display_text_omitted")));
    TestEqual(TEXT("inspection preserves package dirty state"), Blueprint->GetOutermost()->IsDirty(), WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FSpinBoxStoredValueReportTest, "UE427EditorBridge.Widgets.StoredSpinValue", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FSpinBoxStoredValueReportTest::RunTest(const FString& Parameters)
{
    UWidgetBlueprint* Blueprint = NewObject<UWidgetBlueprint>(GetTransientPackage());
    Blueprint->WidgetTree = NewObject<UWidgetTree>(Blueprint);
    USpinBox* Spin = NewObject<USpinBox>(Blueprint->WidgetTree);
    Blueprint->WidgetTree->RootWidget = Spin;
    Spin->Value = 25.0f;
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    TestTrue(TEXT("widget report succeeds"), AddWidgets(Blueprint, Report, Error));
    const TArray<TSharedPtr<FJsonValue>>& Items = Report->GetArrayField(TEXT("widgets"));
    TestEqual(TEXT("one spin box"), Items.Num(), 1);
    if (Items.Num() == 1)
    {
        const TSharedPtr<FJsonObject> Item = Items[0]->AsObject();
        double Value = 0;
        TestTrue(TEXT("stored value is reported"), Item->TryGetNumberField(TEXT("stored_value"), Value));
        TestEqual(TEXT("stored value is 25"), Value, 25.0);
        TestEqual(TEXT("source is asset widget tree"), Item->GetStringField(TEXT("value_source")), FString(TEXT("asset_widget_tree")));
    }
    TestEqual(TEXT("stored value is unchanged"), Spin->Value, 25.0f);
    TestFalse(TEXT("report does not create Slate"), Spin->GetCachedWidget().IsValid());
    for (const float Stored : { 0.0f, -12.5f })
    {
        Spin->Value = Stored;
        Report = MakeShared<FJsonObject>();
        TestTrue(TEXT("boundary report succeeds"), AddWidgets(Blueprint, Report, Error));
        const TSharedPtr<FJsonObject> Item = Report->GetArrayField(TEXT("widgets"))[0]->AsObject();
        TestEqual(TEXT("boundary stored value"), Item->GetNumberField(TEXT("stored_value")), static_cast<double>(Stored));
        TestFalse(TEXT("finite value has no omission"), Item->HasField(TEXT("stored_value_omitted")));
    }
    for (const float Stored : { std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(), -std::numeric_limits<float>::infinity() })
    {
        Spin->Value = Stored;
        Report = MakeShared<FJsonObject>();
        TestTrue(TEXT("nonfinite report succeeds"), AddWidgets(Blueprint, Report, Error));
        const TSharedPtr<FJsonObject> Item = Report->GetArrayField(TEXT("widgets"))[0]->AsObject();
        TestFalse(TEXT("nonfinite value is not a JSON number"), Item->HasField(TEXT("stored_value")));
        TestEqual(TEXT("explicit omission"), Item->GetStringField(TEXT("stored_value_omitted")), FString(TEXT("non_finite_number")));
    }
    Spin->Value = 91.0f;
    const TSharedRef<SWidget> Slate = Spin->TakeWidget();
    Spin->SetValue(91.0f);
    Spin->Value = 25.0f;
    TestEqual(TEXT("fixture getter differs from stored value"), Spin->GetValue(), 91.0f);
    Report = MakeShared<FJsonObject>();
    TestTrue(TEXT("existing Slate report succeeds"), AddWidgets(Blueprint, Report, Error));
    const TArray<TSharedPtr<FJsonValue>>& SlateItems = Report->GetArrayField(TEXT("widgets"));
    TestEqual(TEXT("existing Slate still reports one widget"), SlateItems.Num(), 1);
    if (SlateItems.Num() == 1)
    {
        TestEqual(TEXT("report reads storage rather than Slate getter"), SlateItems[0]->AsObject()->GetNumberField(TEXT("stored_value")), 25.0);
    }
    TestTrue(TEXT("cached Slate identity is unchanged"), Spin->GetCachedWidget() == Slate);
    TestEqual(TEXT("report does not synchronize Slate"), Spin->GetValue(), 91.0f);
    Spin->ReleaseSlateResources(true);
    TestTrue(TEXT("dirty state is unchanged"), Blueprint->GetOutermost()->IsDirty() == WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FFunctionGraphSourceReportTest, "UE427EditorBridge.Identity.FunctionGraphSource", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FFunctionGraphSourceReportTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* FunctionGraph = NewObject<UEdGraph>(Blueprint, TEXT("SourceFunctionGraph"));
    FunctionGraph->GraphGuid = FGuid::NewGuid();
    Blueprint->FunctionGraphs.Add(FunctionGraph);
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    const bool WasDirty = Blueprint->GetOutermost()->IsDirty();
    TestTrue(TEXT("graph report succeeds"), AddGraphs(Blueprint, Report, Error));
    const TArray<TSharedPtr<FJsonValue>>& Items = Report->GetArrayField(TEXT("authored_function_graphs"));
    TestEqual(TEXT("one authored function graph"), Items.Num(), 1);
    if (Items.Num() == 1)
    {
        const TSharedPtr<FJsonObject> Item = Items[0]->AsObject();
        TestEqual(TEXT("source graph name"), Item->GetStringField(TEXT("name")), FunctionGraph->GetName());
        TestEqual(TEXT("source graph path"), Item->GetStringField(TEXT("path")), ObjectPath(FunctionGraph));
        TestEqual(TEXT("source graph GUID"), Item->GetStringField(TEXT("guid")), FunctionGraph->GraphGuid.ToString());
    }
    TestTrue(TEXT("report leaves dirty state unchanged"), Blueprint->GetOutermost()->IsDirty() == WasDirty);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableIdentityInvariantTest, "UE427EditorBridge.Identity.VariableInvariant", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FVariableIdentityInvariantTest::RunTest(const FString& Parameters)
{
    UPackage* Package = GetTransientPackage();
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UK2Node_VariableGet* Node = NewObject<UK2Node_VariableGet>(Package);
    FBPVariableDescription Variable;
    Variable.VarName = TEXT("IdentityVariable");
    Variable.VarGuid = FGuid::NewGuid();
    Blueprint->NewVariables.Add(Variable);
    Node->VariableReference.SetSelfMember(Variable.VarName, Variable.VarGuid);
    const bool WasDirty = Package->IsDirty();
    FJsonObjectRef JsonNode = MakeShared<FJsonObject>();
    AddVariableIdentity(Node, Blueprint, JsonNode);
    auto Identity = JsonNode->GetObjectField(TEXT("variable_identity"));
    TestEqual(TEXT("self GUID and name match"), Identity->GetObjectField(TEXT("resolution"))->GetStringField(TEXT("state")), FString(TEXT("resolved")));
    TestEqual(TEXT("matching declaration GUID"), Identity->GetObjectField(TEXT("declaration"))->GetStringField(TEXT("guid")), Variable.VarGuid.ToString());
    TestTrue(TEXT("reference and dirty state unchanged"), Node->VariableReference.GetMemberGuid() == Variable.VarGuid && Node->VariableReference.GetMemberName() == Variable.VarName && Package->IsDirty() == WasDirty);
    FGuid MissingGuid;
    Node->VariableReference.SetSelfMember(Variable.VarName, MissingGuid);
    TestFalse(TEXT("fixture has no member GUID"), Node->VariableReference.GetMemberGuid().IsValid());
    JsonNode = MakeShared<FJsonObject>();
    AddVariableIdentity(Node, Blueprint, JsonNode);
    Identity = JsonNode->GetObjectField(TEXT("variable_identity"));
    TestEqual(TEXT("no name-only fallback"), Identity->GetObjectField(TEXT("resolution"))->GetStringField(TEXT("reason")), FString(TEXT("missing_member_guid")));
    Blueprint->NewVariables.Add(Variable);
    Node->VariableReference.SetSelfMember(Variable.VarName, Variable.VarGuid);
    JsonNode = MakeShared<FJsonObject>();
    AddVariableIdentity(Node, Blueprint, JsonNode);
    TestEqual(TEXT("duplicate matches ambiguous"), JsonNode->GetObjectField(TEXT("variable_identity"))->GetObjectField(TEXT("resolution"))->GetStringField(TEXT("state")), FString(TEXT("ambiguous")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphNodeIdentityInvariantTest, "UE427EditorBridge.Identity.Invariant", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FGraphNodeIdentityInvariantTest::RunTest(const FString& Parameters)
{
    UPackage* Package = GetTransientPackage();
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UK2Node_CallFunction* Node = NewObject<UK2Node_CallFunction>(Package);
    Node->FunctionReference.SetExternalMember(GET_FUNCTION_NAME_CHECKED(UKismetSystemLibrary, PrintString), UKismetSystemLibrary::StaticClass());
    const FMemberReference& Before = Node->FunctionReference;
    const FName BeforeName = Before.GetMemberName();
    const FGuid BeforeGuid = Before.GetMemberGuid();
    UClass* BeforeParent = Before.GetMemberParentClass();
    UPackage* BeforeOwner = Before.GetMemberParentPackage();
    const bool BeforeSelf = Before.IsSelfContext();
    const FString BeforeScope = Before.GetMemberScopeName();
    const bool WasDirty = Package->IsDirty();
    FJsonObjectRef JsonNode = MakeShared<FJsonObject>();
    AddFunctionIdentity(Node, Blueprint, JsonNode);
    const FMemberReference& After = Node->FunctionReference;
    TestTrue(TEXT("original member reference fields unchanged"), BeforeName == After.GetMemberName() && BeforeGuid == After.GetMemberGuid() && BeforeParent == After.GetMemberParentClass() && BeforeOwner == After.GetMemberParentPackage() && BeforeSelf == After.IsSelfContext() && BeforeScope == After.GetMemberScopeName());
    TestTrue(TEXT("package dirty state unchanged"), Package->IsDirty() == WasDirty);
    TestTrue(TEXT("identity emitted"), JsonNode->HasField(TEXT("function_identity")));
    const TSharedPtr<FJsonObject> Identity = JsonNode->GetObjectField(TEXT("function_identity"));
    const TSharedPtr<FJsonObject> Resolution = Identity->GetObjectField(TEXT("resolution"));
    TestEqual(TEXT("external declaration resolves"), Resolution->GetStringField(TEXT("state")), FString(TEXT("resolved")));
    TestEqual(TEXT("resolved declaration is UObject::GetName"), Identity->GetObjectField(TEXT("declaration"))->GetStringField(TEXT("name")), FString(TEXT("PrintString")));
    return true;
}
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FFunctionsViewReportInvariantTest, "UE427EditorBridge.Identity.FunctionsViewInvariant", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FFunctionsViewReportInvariantTest::RunTest(const FString& Parameters)
{
    UPackage* Package = GetTransientPackage();
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint, TEXT("FunctionsViewGraph"));
    UK2Node_CallFunction* Node = NewObject<UK2Node_CallFunction>(Graph);
    Node->FunctionReference.SetExternalMember(GET_FUNCTION_NAME_CHECKED(UKismetSystemLibrary, PrintString), UKismetSystemLibrary::StaticClass());
    Graph->Nodes.Add(Node);
    FJsonObjectRef Report = MakeShared<FJsonObject>();
    FString Error;
    bool bPartial = false;
    TestTrue(TEXT("functions view BuildBlueprintReport succeeds"), BuildBlueprintReport(Blueprint, Report, TEXT("functions"), {}, bPartial, Error));
    TestFalse(TEXT("functions view omits graphs"), Report->HasField(TEXT("graphs")));
    TestFalse(TEXT("functions view omits authored function graphs"), Report->HasField(TEXT("authored_function_graphs")));
    TestFalse(TEXT("functions view omits graph identity traversal output"), Report->HasField(TEXT("graph_count")));
    TestTrue(TEXT("functions view still reports functions"), Report->HasField(TEXT("generated_functions")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphNodeIdentityFixtureCoverageTest, "UE427EditorBridge.Identity.FixtureCoverage", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FGraphNodeIdentityFixtureCoverageTest::RunTest(const FString& Parameters)
{
    UPackage* Package = GetTransientPackage();
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UBlueprint* ParentBlueprint = NewObject<UBlueprint>(Package);
    UBlueprintGeneratedClass* Parent = NewObject<UBlueprintGeneratedClass>(Package, TEXT("IdentityFixtureParent"));
    UBlueprintGeneratedClass* Child = NewObject<UBlueprintGeneratedClass>(Package, TEXT("IdentityFixtureChild"));
    TestNotNull(TEXT("transient fixture package exists"), Package);
    TestNotNull(TEXT("child blueprint exists"), Blueprint);
    TestNotNull(TEXT("parent blueprint exists"), ParentBlueprint);
    TestNotNull(TEXT("parent generated class exists"), Parent);
    TestNotNull(TEXT("child generated class exists"), Child);
    if (!Package || !Blueprint || !ParentBlueprint || !Parent || !Child) return false;
    ParentBlueprint->GeneratedClass = Parent;
    Parent->ClassGeneratedBy = ParentBlueprint;
    Parent->SetSuperStruct(UObject::StaticClass());
    Blueprint->GeneratedClass = Child;
    Child->ClassGeneratedBy = Blueprint;
    Child->SetSuperStruct(Parent);
    const auto AddFunction = [](UClass* Owner, const TCHAR* Name)
    {
        UFunction* Function = NewObject<UFunction>(Owner, Name);
        Function->Next = Owner->Children;
        Owner->Children = Function;
        Owner->AddFunctionToFunctionMap(Function, Function->GetFName());
        return Function;
    };
    UFunction* Inherited = AddFunction(Parent, TEXT("InheritedFixture"));
    UFunction* ParentShadow = AddFunction(Parent, TEXT("OwnerCollisionFixture"));
    UFunction* ChildShadow = AddFunction(Child, TEXT("OwnerCollisionFixture"));
    const auto IsReflectionVisible = [](UClass* Owner, UFunction* Function)
    {
        for (TFieldIterator<UFunction> It(Owner, EFieldIteratorFlags::ExcludeSuper); It; ++It)
        {
            if (*It == Function) return true;
        }
        return false;
    };
    TestTrue(TEXT("inherited fixture visible to reflection"), IsReflectionVisible(Parent, Inherited));
    TestTrue(TEXT("parent shadow fixture visible to reflection"), IsReflectionVisible(Parent, ParentShadow));
    TestTrue(TEXT("child shadow fixture visible to reflection"), IsReflectionVisible(Child, ChildShadow));
    const auto Check = [this, Package, Blueprint](const TCHAR* Label, const FMemberReference& Reference, const TCHAR* ExpectedState, const TCHAR* ExpectedReason, UFunction* ExpectedDeclaration)
    {
        UK2Node_CallFunction* Node = NewObject<UK2Node_CallFunction>(Package);
        Node->FunctionReference = Reference;
        const FMemberReference Before = Node->FunctionReference;
        const bool WasDirty = Package->IsDirty();
        FJsonObjectRef JsonNode = MakeShared<FJsonObject>();
        AddFunctionIdentity(Node, Blueprint, JsonNode);
        const FMemberReference& After = Node->FunctionReference;
        TestTrue(FString::Printf(TEXT("%s: all original reference fields unchanged"), Label), Before.GetMemberName() == After.GetMemberName() && Before.GetMemberGuid() == After.GetMemberGuid() && Before.GetMemberParentClass() == After.GetMemberParentClass() && Before.GetMemberParentPackage() == After.GetMemberParentPackage() && Before.IsSelfContext() == After.IsSelfContext() && Before.GetMemberScopeName() == After.GetMemberScopeName());
        TestTrue(FString::Printf(TEXT("%s: package dirty state unchanged"), Label), Package->IsDirty() == WasDirty);
        const TSharedPtr<FJsonObject>* IdentityField = nullptr;
        const bool bHasIdentity = JsonNode->TryGetObjectField(TEXT("function_identity"), IdentityField) && IdentityField && IdentityField->IsValid();
        TestTrue(FString::Printf(TEXT("%s: identity JSON exists"), Label), bHasIdentity);
        if (!bHasIdentity) return;
        const TSharedPtr<FJsonObject>* ResolutionField = nullptr;
        const bool bHasResolution = (*IdentityField)->TryGetObjectField(TEXT("resolution"), ResolutionField) && ResolutionField && ResolutionField->IsValid();
        TestTrue(FString::Printf(TEXT("%s: resolution JSON exists"), Label), bHasResolution);
        if (!bHasResolution) return;
        const TSharedPtr<FJsonObject>& Resolution = *ResolutionField;
        TestEqual(FString::Printf(TEXT("%s: resolution state"), Label), Resolution->GetStringField(TEXT("state")), FString(ExpectedState));
        if (ExpectedReason) TestEqual(FString::Printf(TEXT("%s: reason"), Label), Resolution->GetStringField(TEXT("reason")), FString(ExpectedReason));
        if (ExpectedDeclaration)
        {
            const TSharedPtr<FJsonObject>* DeclarationField = nullptr;
            const bool bHasDeclaration = (*IdentityField)->TryGetObjectField(TEXT("declaration"), DeclarationField) && DeclarationField && DeclarationField->IsValid();
            TestTrue(FString::Printf(TEXT("%s: declaration JSON exists"), Label), bHasDeclaration);
            if (bHasDeclaration) TestEqual(FString::Printf(TEXT("%s: declaration owner"), Label), (*DeclarationField)->GetStringField(TEXT("owner_class_path")), ObjectPath(ExpectedDeclaration->GetOuterUClass()));
        }
    };
    FMemberReference Reference;
    Reference.SetSelfMember(Inherited->GetFName());
    Check(TEXT("self reference"), Reference, TEXT("resolved"), nullptr, Inherited);
    Reference.SetExternalMember(ParentShadow->GetFName(), Parent);
    Check(TEXT("same-name different owner"), Reference, TEXT("resolved"), nullptr, ParentShadow);
    Reference.SetSelfMember(FName(TEXT("MissingFixture")));
    Check(TEXT("invalid reference"), Reference, TEXT("unresolved"), TEXT("declaration_not_found"), nullptr);
    Reference.SetExternalMember(NAME_None, Parent);
    Check(TEXT("empty reference"), Reference, TEXT("unresolved"), TEXT("empty_member_name"), nullptr);
    Reference.SetLocalMember(FName(TEXT("LocalFixture")), TEXT("FunctionScope"), FGuid());
    Check(TEXT("local scope"), Reference, TEXT("unresolved"), TEXT("unsupported_member_scope"), nullptr);
    Reference.SetGlobalField(FName(TEXT("PackageFixture")), Package);
    Check(TEXT("package reference"), Reference, TEXT("unresolved"), TEXT("unsupported_package_reference"), nullptr);
    UBlueprint* NoClassBlueprint = NewObject<UBlueprint>(Package);
    UK2Node_CallFunction* NoClassNode = NewObject<UK2Node_CallFunction>(Package);
    NoClassNode->FunctionReference.SetSelfMember(FName(TEXT("NoClassFixture")));
    FJsonObjectRef NoClassJson = MakeShared<FJsonObject>();
    const FMemberReference NoClassBefore = NoClassNode->FunctionReference;
    const bool WasDirty = Package->IsDirty();
    AddFunctionIdentity(NoClassNode, NoClassBlueprint, NoClassJson);
    const TSharedPtr<FJsonObject> NoClassIdentity = NoClassJson->GetObjectField(TEXT("function_identity"));
    TestEqual(TEXT("no generated class unresolved reason"), NoClassIdentity->GetObjectField(TEXT("resolution"))->GetStringField(TEXT("reason")), FString(TEXT("class_unavailable")));
    TestTrue(TEXT("no generated class reference unchanged"), NoClassBefore.GetMemberName() == NoClassNode->FunctionReference.GetMemberName() && NoClassBefore.GetMemberGuid() == NoClassNode->FunctionReference.GetMemberGuid() && NoClassBefore.IsSelfContext() == NoClassNode->FunctionReference.IsSelfContext());
    TestTrue(TEXT("no generated class dirty unchanged"), Package->IsDirty() == WasDirty);
    TestTrue(TEXT("fixture makes owner distinction meaningful"), ChildShadow && ParentShadow && ChildShadow->GetOuterUClass() != ParentShadow->GetOuterUClass());
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphNodeMacroIdentityInvariantTest, "UE427EditorBridge.Identity.MacroInvariant", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FGraphNodeMacroIdentityInvariantTest::RunTest(const FString& Parameters)
{
    UPackage* Package = GetTransientPackage();
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint, TEXT("TransientMacro"));
    Graph->GraphGuid = FGuid::NewGuid();
    UK2Node_MacroInstance* Node = NewObject<UK2Node_MacroInstance>(Package);
    FStructProperty* Property = FindFProperty<FStructProperty>(Node->GetClass(), TEXT("MacroGraphReference"));
    TestNotNull(TEXT("macro reference reflection field exists"), Property);
    if (!Property) return false;
    FGraphReference* Reference = Property->ContainerPtrToValuePtr<FGraphReference>(Node);
    FGraphReference ValidReference;
    ValidReference.SetGraph(Graph);
    *Reference = ValidReference;
    FObjectPropertyBase* CachedGraphProperty = FindFProperty<FObjectPropertyBase>(FGraphReference::StaticStruct(), TEXT("MacroGraph"));
    TestNotNull(TEXT("cached graph reflection field exists"), CachedGraphProperty);
    if (!CachedGraphProperty) return false;
    const auto CheckUnchanged = [this, Package, Node, Property, Graph](const TCHAR* Label, bool bExpectResolved, const FString& ExpectedMethod)
    {
        const FGraphReference* Before = Property->ContainerPtrToValuePtr<FGraphReference>(Node);
        uint8 Snapshot[sizeof(FGraphReference)];
        FMemory::Memcpy(Snapshot, Before, sizeof(FGraphReference));
        const bool WasDirty = Package->IsDirty();
        FJsonObjectRef JsonNode = MakeShared<FJsonObject>();
        AddMacroIdentity(Node, JsonNode);
        const FGraphReference* After = Property->ContainerPtrToValuePtr<FGraphReference>(Node);
        TestTrue(FString::Printf(TEXT("%s: original reference bytes unchanged"), Label), FMemory::Memcmp(Snapshot, After, sizeof(FGraphReference)) == 0);
        TestTrue(FString::Printf(TEXT("%s: package dirty state unchanged"), Label), Package->IsDirty() == WasDirty);
        const TSharedPtr<FJsonObject> Identity = JsonNode->GetObjectField(TEXT("macro_identity"));
        const TSharedPtr<FJsonObject> Resolution = Identity->GetObjectField(TEXT("resolution"));
        TestEqual(FString::Printf(TEXT("%s: resolution state"), Label), Resolution->GetStringField(TEXT("state")), FString(bExpectResolved ? TEXT("resolved") : TEXT("unresolved")));
        TestEqual(FString::Printf(TEXT("%s: resolution method"), Label), Resolution->GetStringField(TEXT("method")), ExpectedMethod);
        if (bExpectResolved) TestEqual(FString::Printf(TEXT("%s: target graph path"), Label), Identity->GetObjectField(TEXT("graph"))->GetStringField(TEXT("path")), ObjectPath(Graph));
        return true;
    };
    CheckUnchanged(TEXT("cached valid macro"), true, TEXT("copied_graph_reference"));
    CachedGraphProperty->SetObjectPropertyValue_InContainer(Reference, nullptr);
    CheckUnchanged(TEXT("GUID-only macro lookup"), true, TEXT("copied_graph_reference"));
    FGraphReference BrokenReference;
    *Reference = BrokenReference;
    CheckUnchanged(TEXT("broken macro reference"), false, TEXT("copied_graph_reference"));
    return true;
}
#endif
}

bool BuildBlueprintReport(UBlueprint* BP, const TSharedRef<FJsonObject>& Report, const FString& View,
    const TArray<FString>& MemberNames, bool& bPartial, FString& Error)
{
    bPartial = false;
    const bool bFunctionsOnly = View == TEXT("functions");
    if (!bFunctionsOnly) AddAuthoredVariables(BP, Report);
    return AddFunctions(BP, Report, Error) && AddInheritedContracts(BP, Report, MemberNames, Error) &&
        (bFunctionsOnly || AddGraphs(BP, Report, Error) && AddWidgets(Cast<UWidgetBlueprint>(BP), Report, Error) && AddAnimations(Cast<UWidgetBlueprint>(BP), Report, Error));
}
