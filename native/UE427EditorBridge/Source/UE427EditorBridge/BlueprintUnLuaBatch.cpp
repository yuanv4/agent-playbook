#include "BlueprintBatchInternal.h"
#include "BlueprintGraphInventory.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_FunctionEntry.h"
#include "K2Node_FunctionResult.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"

namespace BlueprintBatchImplementation
{
bool IsUnLuaModuleName(const FString& Name)
{
    if (Name.IsEmpty() || Name.Len() > 256) return false;
    bool bSegmentStart = true;
    for (const TCHAR C : Name)
    {
        if (C == '.' && !bSegmentStart) { bSegmentStart = true; continue; }
        const bool bLetter = C == '_' || (C >= 'A' && C <= 'Z') || (C >= 'a' && C <= 'z');
        if (!bLetter && (bSegmentStart || C < '0' || C > '9')) return false;
        bSegmentStart = false;
    }
    return !bSegmentStart;
}

namespace
{
const FName InterfaceName(TEXT("UnLuaInterface"));
const FName FunctionName(TEXT("GetModuleName"));

UFunction* FindUnLuaSignature()
{
    UPackage* Package = FindObjectFast<UPackage>(nullptr, FName(TEXT("/Script/UnLua")));
    UClass* Interface = Package ? FindObjectFast<UClass>(Package, InterfaceName) : nullptr;
    if (!IsValid(Interface) || !Interface->HasAllClassFlags(CLASS_Interface | CLASS_Native)) return nullptr;
    TFieldIterator<UFunction> Functions(Interface, EFieldIteratorFlags::ExcludeSuper);
    if (!Functions) return nullptr;
    UFunction* Signature = *Functions;
    ++Functions;
    if (Functions || Signature->GetOuter() != Interface || Signature->GetFName() != FunctionName
        || !Signature->HasAllFunctionFlags(FUNC_Const | FUNC_Event | FUNC_BlueprintEvent)
        || !UEdGraphSchema_K2::CanKismetOverrideFunction(Signature) || UEdGraphSchema_K2::FunctionCanBePlacedAsEvent(Signature)
        || Signature->NumParms != 1) return nullptr;
    const FStrProperty* Return = CastField<FStrProperty>(Signature->GetReturnProperty());
    return Return && Return->ArrayDim == 1 && Return->GetFName() == UEdGraphSchema_K2::PN_ReturnValue ? Signature : nullptr;
}

bool HasInheritedBinding(const UBlueprint* BP, const UClass* Interface)
{
    for (const UClass* Class = BP->ParentClass; Class; Class = Class->GetSuperClass())
    {
        if (Class->ImplementsInterface(Interface) || Class->FindFunctionByName(FunctionName)) return true;
        const UBlueprint* Parent = UBlueprint::GetBlueprintFromClass(Class);
        if (Parent && Parent->ImplementedInterfaces.ContainsByPredicate([Interface](const FBPInterfaceDescription& Desc)
            { return Desc.Interface && Desc.Interface->IsChildOf(Interface); })) return true;
    }
    return false;
}

UEdGraphPin* LiteralPin(UEdGraphNode* Node, FName Name, EEdGraphPinDirection Direction, FName Category)
{
    UEdGraphPin* Pin = Node->FindPin(Name, Direction);
    if (!Pin || !Pin->PinId.IsValid() || Pin->GetOwningNodeUnchecked() != Node || Pin->WasTrashed() || Pin->bOrphanedPin
        || Pin->ParentPin || Pin->SubPins.Num() || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty()
        || Pin->PinType.PinCategory != Category || Pin->PinType.PinSubCategory != NAME_None
        || Pin->PinType.PinSubCategoryObject.IsValid() || Pin->PinType.ContainerType != EPinContainerType::None
        || Pin->PinType.bIsReference || Pin->PinType.bIsConst || Pin->PinType.bIsWeakPointer || Pin->PinType.bIsUObjectWrapper) return nullptr;
    return Pin;
}

enum class EBinding { Unsupported, Unbound, Literal };

EBinding ReadBinding(UBlueprint* BP, UFunction* Signature, UEdGraphPin*& Out)
{
    Out = nullptr;
    if (!BP || !BP->HasAnyFlags(RF_Transactional) || !IsValid(BP->GeneratedClass) || !IsValid(BP->ParentClass) || BP->bBeingCompiled
        || (BP->BlueprintType != BPTYPE_Normal && BP->BlueprintType != BPTYPE_Const)) return EBinding::Unsupported;
    const UClass* Interface = CastChecked<UClass>(Signature->GetOuter());
    if (HasInheritedBinding(BP, Interface)) return EBinding::Unsupported;

    const FBPInterfaceDescription* Direct = nullptr;
    for (const FBPInterfaceDescription& Desc : BP->ImplementedInterfaces)
    {
        if (!IsValid(Desc.Interface)) return EBinding::Unsupported;
        if (Desc.Interface == Interface)
        {
            if (Direct) return EBinding::Unsupported;
            Direct = &Desc;
        }
        else if (Desc.Interface->IsChildOf(Interface)) return EBinding::Unsupported;
    }

    const FBlueprintGraphInventory Inventory = CollectBlueprintGraphs(BP);
    if (!Inventory.bComplete) return EBinding::Unsupported;
    UEdGraph* Graph = Direct && Direct->Graphs.Num() == 1 ? Direct->Graphs[0] : nullptr;
    for (const UEdGraph* Other : Inventory.Graphs)
        if (Other != Graph && Other->GetFName() == FunctionName) return EBinding::Unsupported;
    if (!Direct)
    {
        if (BP->GeneratedClass->ImplementsInterface(Interface) || BP->GeneratedClass->FindFunctionByName(FunctionName)
            || FindObjectFast<UObject>(BP, FunctionName)) return EBinding::Unsupported;
        return EBinding::Unbound;
    }
    if (!IsValid(Graph) || !Graph->HasAnyFlags(RF_Transactional) || Graph->GetOuter() != BP || Graph->GetFName() != FunctionName
        || Graph->GetSchema() != GetDefault<UEdGraphSchema_K2>() || Graph->SubGraphs.Num() || Graph->Nodes.Num() != 2
        || BP->FunctionGraphs.Contains(Graph) || BP->MacroGraphs.Contains(Graph) || BP->UbergraphPages.Contains(Graph)
        || BP->DelegateSignatureGraphs.Contains(Graph)) return EBinding::Unsupported;
    for (const FBPInterfaceDescription& Desc : BP->ImplementedInterfaces)
        if (&Desc != Direct && Desc.Graphs.Contains(Graph)) return EBinding::Unsupported;

    UK2Node_FunctionEntry* Entry = nullptr;
    UK2Node_FunctionResult* Result = nullptr;
    for (UEdGraphNode* Node : Graph->Nodes)
    {
        if (!IsValid(Node) || Node->GetOuter() != Graph || Node->GetDesiredEnabledState() != ENodeEnabledState::Enabled)
            return EBinding::Unsupported;
        if (Node->GetClass() == UK2Node_FunctionEntry::StaticClass()) Entry = CastChecked<UK2Node_FunctionEntry>(Node);
        if (Node->GetClass() == UK2Node_FunctionResult::StaticClass()) Result = CastChecked<UK2Node_FunctionResult>(Node);
    }
    const auto MatchesSignature = [Interface](const FMemberReference& Ref)
    {
        return !Ref.IsSelfContext() && Ref.GetMemberParentClass() == Interface && Ref.GetMemberName() == FunctionName;
    };
    if (!Entry || !Result || !Result->HasAnyFlags(RF_Transactional)
        || Entry->Pins.Num() != 1 || Result->Pins.Num() != 2 || Entry->LocalVariables.Num()
        || Entry->UserDefinedPins.Num() || Result->UserDefinedPins.Num()
        || !MatchesSignature(Entry->FunctionReference) || !MatchesSignature(Result->FunctionReference)) return EBinding::Unsupported;

    const UEdGraphPin* Then = LiteralPin(Entry, UEdGraphSchema_K2::PN_Then, EGPD_Output, UEdGraphSchema_K2::PC_Exec);
    const UEdGraphPin* Execute = LiteralPin(Result, UEdGraphSchema_K2::PN_Execute, EGPD_Input, UEdGraphSchema_K2::PC_Exec);
    UEdGraphPin* Value = LiteralPin(Result, UEdGraphSchema_K2::PN_ReturnValue, EGPD_Input, UEdGraphSchema_K2::PC_String);
    if (!Then || !Execute || !Value || Then->LinkedTo.Num() != 1 || Then->LinkedTo[0] != Execute
        || Execute->LinkedTo.Num() != 1 || Execute->LinkedTo[0] != Then || Value->LinkedTo.Num()
        || Value->bDefaultValueIsReadOnly || Value->bDefaultValueIsIgnored) return EBinding::Unsupported;
    Out = Value;
    return EBinding::Literal;
}
}

bool UnLuaBind(FBatchContext& Context, const FBatchUnLuaBind& Edit, FOperationResult& Result, FString& Error)
{
    UFunction* Signature = FindUnLuaSignature();
    if (!Signature) { Error = TEXT("unlua_interface_unavailable"); return false; }
    UBlueprint* BP = Context.Blueprint();
    UEdGraphPin* Pin = nullptr;
    const EBinding State = ReadBinding(BP, Signature, Pin);
    if (State == EBinding::Unsupported) { Error = TEXT("unlua_binding_unsupported"); return false; }
    const bool bUnbound = State == EBinding::Unbound;
    if (Edit.ExpectedModule.IsEmpty() != bUnbound
        || (!bUnbound && !Pin->DefaultValue.Equals(Edit.ExpectedModule, ESearchCase::CaseSensitive)))
    { Error = TEXT("unlua_expected_module_mismatch"); return false; }

    // UE4.27 resolves the toolbar helper's interface parameter by short name.
    if (bUnbound && FindObject<UClass>(ANY_PACKAGE, *InterfaceName.ToString()) != Signature->GetOuter())
    { Error = TEXT("unlua_interface_unavailable"); return false; }

    TWeakObjectPtr<UEdGraphNode> ReturnNode = Pin ? Pin->GetOwningNode() : nullptr;
    TWeakObjectPtr<UEdGraph> Graph = ReturnNode.IsValid() ? ReturnNode->GetGraph() : nullptr;
    FGuid PinId = Pin ? Pin->PinId : FGuid();
    const auto ResolveLiteral = [&](const FString& Expected) -> UEdGraphPin*
    {
        UEdGraphPin* Current = nullptr;
        if (FindUnLuaSignature() != Signature || ReadBinding(Context.Blueprint(), Signature, Current) != EBinding::Literal
            || !Current->DefaultValue.Equals(Expected, ESearchCase::CaseSensitive)) return nullptr;
        if (PinId.IsValid() && (Current->PinId != PinId || Current->GetOwningNode() != ReturnNode.Get()
            || Current->GetOwningNode()->GetGraph() != Graph.Get())) return nullptr;
        return Current;
    };
    Result.bMutationAttempted = true;
    BP->Modify();
    Error = TEXT("unlua_binding_changed_during_edit");
    if (bUnbound)
    {
        if (FindUnLuaSignature() != Signature || ReadBinding(Context.Blueprint(), Signature, Pin) != EBinding::Unbound
            || FindObject<UClass>(ANY_PACKAGE, *InterfaceName.ToString()) != Signature->GetOuter()
            || !FBlueprintEditorUtils::ImplementNewInterface(BP, InterfaceName)) return false;
    }

    Pin = ResolveLiteral(Edit.ExpectedModule);
    if (!Pin) return false;
    ReturnNode = Pin->GetOwningNode();
    Graph = ReturnNode->GetGraph();
    PinId = Pin->PinId;
    Graph->Modify();
    Pin = ResolveLiteral(Edit.ExpectedModule);
    if (!Pin) return false;
    ReturnNode->Modify();
    Pin = ResolveLiteral(Edit.ExpectedModule);
    if (!Pin) return false;
    GetDefault<UEdGraphSchema_K2>()->TrySetDefaultValue(*Pin, Edit.Module);
    if (!ResolveLiteral(Edit.Module)) return false;
    Error.Reset();
    return true;
}

TSharedPtr<FJsonObject> ObserveUnLuaBinding(UBlueprint* BP)
{
    UFunction* Signature = FindUnLuaSignature();
    UEdGraphPin* Pin = nullptr;
    if (!Signature || ReadBinding(BP, Signature, Pin) != EBinding::Literal
        || !IsUnLuaModuleName(Pin->DefaultValue)) return nullptr;
    auto Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("kind"), TEXT("unlua_binding"));
    Out->SetStringField(TEXT("module"), Pin->DefaultValue);
    return Out;
}
}
