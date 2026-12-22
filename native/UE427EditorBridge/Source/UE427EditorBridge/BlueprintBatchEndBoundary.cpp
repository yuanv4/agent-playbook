#include "BlueprintBatchInternal.h"
#include "BlueprintGraphInventory.h"
#include "ComponentTemplateInventory.h"
#include "ComponentScalar.h"
#include "WidgetTreeInventory.h"
#include "WidgetSlotPadding.h"
#include "WidgetBlueprint.h"
#include "Animation/WidgetAnimation.h"
#include "MovieScene.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Widget.h"
#include "Components/PanelWidget.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SCS_Node.h"
#include "K2Node_CallFunction.h"
#include "K2Node_VariableGet.h"

namespace BlueprintBatchImplementation
{
namespace
{
bool ValidWireText(const FString& Value, int32 MaxLen = 1024)
{
    if (Value.Len() > MaxLen) return false;
    for (int32 I = 0; I < Value.Len(); ++I)
    {
        const TCHAR Ch = Value[I];
        if (Ch < 0x20 || (Ch >= 0x7F && Ch <= 0x9F)) return false;
    }
    return true;
}

bool ValidComponentScalarForWire(const FComponentScalar& Value)
{
    if (Value.Type == TEXT("bool") || Value.Type == TEXT("int")) return true;
    if (Value.Type == TEXT("float")) return FMath::IsFinite(Value.Number) && FMath::IsFinite(float(Value.Number));
    if (Value.Type == TEXT("name") || Value.Type == TEXT("string")) return ValidWireText(Value.Text, 1024);
    if (Value.Type == TEXT("enum"))
    {
        return !Value.EnumPath.IsEmpty() && Value.EnumPath.StartsWith(TEXT("/")) && Value.EnumPath.TrimStartAndEnd() == Value.EnumPath && ValidWireText(Value.EnumPath, 1024)
            && !Value.Text.IsEmpty() && Value.Text.TrimStartAndEnd() == Value.Text && ValidWireText(Value.Text, 256);
    }
    return false;
}

FString NormalizeGuidKey(const FString& Raw)
{
    FGuid Parsed;
    return FGuid::Parse(Raw, Parsed) ? Parsed.ToString() : Raw.ToUpper();
}

FString SelectorKey(const FBatchSelector& Selector, const FString& Kind, const FBatchContext& Context)
{
    if (Selector.Kind == FBatchSelector::EKind::Ref)
    {
        const FStableIdentity* Found = Context.Completed.Find(Selector.Value);
        if (Found && Found->Kind == Kind)
        {
            return TEXT("id:") + (Kind == TEXT("widget") ? Found->Guid : NormalizeGuidKey(Found->Guid));
        }
        return TEXT("ref:") + Selector.Value;
    }
    if (Selector.Kind == FBatchSelector::EKind::Guid) return TEXT("id:") + NormalizeGuidKey(Selector.Value);
    if (Selector.Kind == FBatchSelector::EKind::Path) return TEXT("id:") + Selector.Value;
    return TEXT("name:") + Selector.Value;
}

FString PinKey(const FBatchPinSelector& PinSel, const FBatchContext& Context)
{
    return SelectorKey(PinSel.Node, TEXT("node"), Context) + TEXT(":") + PinSel.Name + TEXT(":") + PinSel.Direction;
}

FString ContainerName(EPinContainerType Type)
{
    switch (Type)
    {
    case EPinContainerType::Array: return TEXT("array");
    case EPinContainerType::Set: return TEXT("set");
    case EPinContainerType::Map: return TEXT("map");
    default: return TEXT("none");
    }
}

UWidget* SelectWidgetFromInventory(const FBatchContext& Context, UWidgetTree* Tree, const FWidgetTreeInventory& Inventory, const FBatchSelector& Selector)
{
    FString Value = Selector.Value;
    bool bPath = Selector.Kind == FBatchSelector::EKind::Path;
    if (Selector.Kind == FBatchSelector::EKind::Ref)
    {
        const FStableIdentity* Identity = Context.Completed.Find(Value);
        if (!Identity || Identity->Kind != TEXT("widget")) return nullptr;
        Value = Identity->Guid;
        bPath = true;
    }
    if (Selector.Kind == FBatchSelector::EKind::Guid || !Inventory.bComplete) return nullptr;
    UWidget* Found = nullptr;
    for (const FWidgetTreeEntry& Entry : Inventory.Entries)
    {
        UWidget* Widget = Entry.Widget.Get();
        if (!IsValid(Widget) || Widget->GetOuter() != Tree) return nullptr;
        if ((bPath ? Widget->GetPathName() : Widget->GetName()) == Value)
        {
            if (Found) return nullptr;
            Found = Widget;
        }
    }
    return Found;
}

bool FindComponentByGuid(UBlueprint* Blueprint, const FGuid& Guid, FComponentTemplateEntry& Out)
{
    const FComponentTemplateInventory Inventory = CollectComponentTemplates(Blueprint);
    if (!Inventory.bComplete) return false;
    bool Found = false;
    for (const FComponentTemplateEntry& Entry : Inventory.Entries)
    {
        if (Entry.Node.IsValid() && Entry.Node->VariableGuid == Guid)
        {
            if (Found) return false;
            Found = true;
            Out = Entry;
        }
    }
    return Found;
}

bool ResolveComponentGuid(const FBatchContext& Context, const FBatchSelector& Selector, FGuid& Out)
{
    FString Value = Selector.Value;
    if (Selector.Kind == FBatchSelector::EKind::Ref)
    {
        const FStableIdentity* Identity = Context.Completed.Find(Value);
        if (!Identity || Identity->Kind != TEXT("component")) return false;
        Value = Identity->Guid;
    }
    else if (Selector.Kind != FBatchSelector::EKind::Guid) return false;
    return FGuid::Parse(Value, Out) && Out.IsValid();
}

TSharedPtr<FJsonObject> ObserveWidgetBySelector(const FBatchContext& Context, const FBatchSelector& Selector)
{
    UWidgetBlueprint* BP = Cast<UWidgetBlueprint>(Context.Blueprint());
    UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return nullptr;
    const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
    if (!Inventory.bComplete) return nullptr;
    UWidget* Widget = SelectWidgetFromInventory(Context, Tree, Inventory, Selector);
    if (!Widget)
    {
        auto Absent = MakeShared<FJsonObject>();
        Absent->SetStringField(TEXT("kind"), TEXT("widget_absent"));
        return Absent;
    }
    FString ParentPath;
    int32 Index = -1;
    const bool bIsRoot = Tree->RootWidget == Widget;
    if (!bIsRoot)
    {
        for (const FWidgetTreeEntry& Edge : Inventory.Edges)
        {
            if (Edge.Widget.Get() == Widget)
            {
                ParentPath = Edge.Parent.IsValid() ? Edge.Parent->GetPathName() : FString();
                Index = Edge.PanelIndex;
                break;
            }
        }
    }
    auto Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("kind"), TEXT("widget"));
    Out->SetStringField(TEXT("path"), Widget->GetPathName());
    Out->SetStringField(TEXT("class_path"), Widget->GetClass() ? Widget->GetClass()->GetPathName() : FString());
    Out->SetStringField(TEXT("parent_path"), ParentPath);
    Out->SetNumberField(TEXT("index"), Index);
    Out->SetBoolField(TEXT("is_root"), bIsRoot);
    return Out;
}

TSharedPtr<FJsonObject> ObserveWidgetSlot(const FBatchContext& Context, const FBatchSelector& HostSelector, const FString& SlotName)
{
    UWidgetBlueprint* BP = Cast<UWidgetBlueprint>(Context.Blueprint());
    UWidgetTree* Tree = BP ? BP->WidgetTree : nullptr;
    if (!IsValid(Tree)) return nullptr;
    const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
    if (!Inventory.bComplete) return nullptr;
    UUserWidget* Host = Cast<UUserWidget>(SelectWidgetFromInventory(Context, Tree, Inventory, HostSelector));
    if (!Host) return nullptr;
    UWidget* Content = Host->GetContentForSlot(FName(*SlotName));
    auto Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("kind"), TEXT("widget_slot"));
    Out->SetStringField(TEXT("host_path"), Host->GetPathName());
    Out->SetStringField(TEXT("slot"), SlotName);
    Out->SetStringField(TEXT("content_path"), IsValid(Content) ? Content->GetPathName() : FString());
    return Out;
}
}

void BuildBlueprintEndProjection(const FBatchContext& Context, const TArray<FBatchOperation>& Operations, const TArray<FOperationResult>& Results, TArray<int32>& OutIndices)
{
    OutIndices.Reset();
    TArray<FString> Keys;
    auto PushKey = [&](int32 OpIndex, const FString& Key, const FString& ExtraDropKey = FString(), const FString& ExtraDropKey2 = FString())
    {
        for (int32 J = Keys.Num() - 1; J >= 0; --J)
        {
            if (Keys[J] == Key || (!ExtraDropKey.IsEmpty() && Keys[J] == ExtraDropKey) || (!ExtraDropKey2.IsEmpty() && Keys[J] == ExtraDropKey2))
            {
                Keys.RemoveAt(J);
                OutIndices.RemoveAt(J);
            }
        }
        Keys.Add(Key);
        OutIndices.Add(OpIndex);
    };

    for (int32 I = 0; I < Operations.Num(); ++I)
    {
        const FBatchOperation& Op = Operations[I];
        const FOperationResult& Res = Results[I];
        if (Op.Data.IsType<FAddBatchVariable>())
        {
            PushKey(I, TEXT("variable|id:") + NormalizeGuidKey(Res.Identity));
        }
        else if (Op.Data.IsType<FAddBatchFunction>())
        {
            PushKey(I, TEXT("graph|id:") + NormalizeGuidKey(Res.Identity));
        }
        else if (Op.Data.IsType<FAddBatchGetter>())
        {
            const auto& D = Op.Data.Get<FAddBatchGetter>();
            PushKey(I, TEXT("node|") + SelectorKey(D.Graph, TEXT("graph"), Context) + TEXT("|id:") + NormalizeGuidKey(Res.Identity));
        }
        else if (Op.Data.IsType<FAddBatchCall>())
        {
            const auto& D = Op.Data.Get<FAddBatchCall>();
            PushKey(I, TEXT("node|") + SelectorKey(D.Graph, TEXT("graph"), Context) + TEXT("|id:") + NormalizeGuidKey(Res.Identity));
        }
        else if (Op.Data.IsType<FBatchDeleteNodes>())
        {
            PushKey(I, TEXT("delete_nodes|") + Op.OpId);
        }
        else if (Op.Data.IsType<FBatchConnect>())
        {
            const auto& D = Op.Data.Get<FBatchConnect>();
            PushKey(I, TEXT("connect|") + SelectorKey(D.Graph, TEXT("graph"), Context) + TEXT("|") + PinKey(D.A, Context) + TEXT("|") + PinKey(D.B, Context));
        }
        else if (Op.Data.IsType<FBatchWidgetAdd>())
        {
            PushKey(I, TEXT("widget|id:") + Res.Identity);
        }
        else if (Op.Data.IsType<FBatchWidgetDetach>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetDetach>();
            const FString WKey = SelectorKey(D.Widget, TEXT("widget"), Context);
            PushKey(I, TEXT("widget|") + WKey, TEXT("widget_padding|") + WKey, TEXT("widget_variable|") + WKey);
        }
        else if (Op.Data.IsType<FBatchWidgetMove>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetMove>();
            PushKey(I, TEXT("widget|") + SelectorKey(D.Widget, TEXT("widget"), Context));
        }
        else if (Op.Data.IsType<FBatchWidgetSlotAdd>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetSlotAdd>();
            PushKey(I, TEXT("widget_slot|") + SelectorKey(D.Host, TEXT("widget"), Context) + TEXT("|") + D.Slot);
        }
        else if (Op.Data.IsType<FBatchWidgetSlotClear>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetSlotClear>();
            PushKey(I, TEXT("widget_slot|") + SelectorKey(D.Host, TEXT("widget"), Context) + TEXT("|") + D.Slot);
        }
        else if (Op.Data.IsType<FBatchWidgetPadding>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetPadding>();
            PushKey(I, TEXT("widget_padding|") + SelectorKey(D.Widget, TEXT("widget"), Context));
        }
        else if (Op.Data.IsType<FBatchWidgetSetVariable>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetSetVariable>();
            PushKey(I, TEXT("widget_variable|") + SelectorKey(D.Widget, TEXT("widget"), Context));
        }
        else if (Op.Data.IsType<FBatchWidgetAnimationPlaybackRange>())
        {
            const auto& D = Op.Data.Get<FBatchWidgetAnimationPlaybackRange>();
            PushKey(I, TEXT("widget_animation_playback_range|") + SelectorKey(D.Animation, TEXT("widget_animation"), Context));
        }
        else if (Op.Data.IsType<FBatchComponentAdd>())
        {
            PushKey(I, TEXT("component|id:") + NormalizeGuidKey(Res.Identity));
        }
        else if (Op.Data.IsType<FBatchComponentSet>())
        {
            const auto& D = Op.Data.Get<FBatchComponentSet>();
            PushKey(I, TEXT("component_set|") + SelectorKey(D.Component, TEXT("component"), Context) + TEXT("|") + D.Property);
        }
        else if (Op.Data.IsType<FBatchUnLuaBind>())
        {
            PushKey(I, TEXT("unlua_binding"));
        }
    }
}

TSharedPtr<FJsonObject> ObserveBlueprintEndOperation(const FBatchContext& Context, const FBatchOperation& Op, const FOperationResult& Result)
{
    UBlueprint* BP = Context.Blueprint();
    if (!BP) return nullptr;

    if (Op.Data.IsType<FBatchUnLuaBind>()) return ObserveUnLuaBinding(BP);

    if (Op.Data.IsType<FBatchDeleteNodes>())
    {
        const auto& D = Op.Data.Get<FBatchDeleteNodes>();
        UEdGraph* G = Graph(Context, D.Graph);
        if (!G || G->GetOuter() != BP || !BP->UbergraphPages.Contains(G) || !G->GraphGuid.IsValid()) return nullptr;
        for (UEdGraphNode* N : G->Nodes)
            if (!IsValid(N) || N->GetOuter() != G || D.NodeGuids.Contains(N->NodeGuid)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("nodes_absent"));
        Out->SetStringField(TEXT("graph_guid"), G->GraphGuid.ToString());
        Out->SetStringField(TEXT("graph_name"), G->GetName());
        Out->SetNumberField(TEXT("remaining_count"), G->Nodes.Num());
        TArray<TSharedPtr<FJsonValue>> Guids;
        for (const FGuid& Id : D.NodeGuids) Guids.Add(MakeShared<FJsonValueString>(Id.ToString()));
        Out->SetArrayField(TEXT("node_guids"), Guids);
        return Out;
    }

    if (Op.Data.IsType<FAddBatchVariable>())
    {
        FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Result.Identity;
        FBPVariableDescription* V = Variable(Context, ByGuid);
        if (!V || !V->VarGuid.IsValid()) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("variable"));
        Out->SetStringField(TEXT("guid"), V->VarGuid.ToString());
        Out->SetStringField(TEXT("name"), V->VarName.ToString());
        Out->SetStringField(TEXT("category"), V->VarType.PinCategory.ToString());
        Out->SetStringField(TEXT("subcategory"), V->VarType.PinSubCategory.ToString());
        Out->SetStringField(TEXT("object_path"), V->VarType.PinSubCategoryObject.IsValid() ? V->VarType.PinSubCategoryObject->GetPathName() : FString());
        Out->SetStringField(TEXT("container"), ContainerName(V->VarType.ContainerType));
        Out->SetStringField(TEXT("value_category"), V->VarType.PinValueType.TerminalCategory.ToString());
        Out->SetStringField(TEXT("value_subcategory"), V->VarType.PinValueType.TerminalSubCategory.ToString());
        Out->SetStringField(TEXT("value_object_path"), V->VarType.PinValueType.TerminalSubCategoryObject.IsValid() ? V->VarType.PinValueType.TerminalSubCategoryObject->GetPathName() : FString());
        Out->SetBoolField(TEXT("is_const"), V->VarType.bIsConst);
        Out->SetBoolField(TEXT("is_weak_pointer"), V->VarType.bIsWeakPointer);
        Out->SetBoolField(TEXT("is_reference"), V->VarType.bIsReference);
        Out->SetBoolField(TEXT("is_uobject_wrapper"), V->VarType.bIsUObjectWrapper);
        return Out;
    }
    if (Op.Data.IsType<FAddBatchFunction>())
    {
        FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Result.Identity;
        UEdGraph* G = Graph(Context, ByGuid);
        if (!G || !G->GraphGuid.IsValid() || !BP->FunctionGraphs.Contains(G)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("graph"));
        Out->SetStringField(TEXT("guid"), G->GraphGuid.ToString());
        Out->SetStringField(TEXT("name"), G->GetName());
        Out->SetStringField(TEXT("graph_kind"), TEXT("function"));
        return Out;
    }
    if (Op.Data.IsType<FAddBatchGetter>())
    {
        const auto& D = Op.Data.Get<FAddBatchGetter>();
        UEdGraph* G = Graph(Context, D.Graph);
        if (!G || !G->GraphGuid.IsValid()) return nullptr;
        FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Result.Identity;
        UK2Node_VariableGet* Getter = Cast<UK2Node_VariableGet>(Node(Context, G, ByGuid));
        if (!Getter || !Getter->NodeGuid.IsValid()) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("getter"));
        Out->SetStringField(TEXT("graph_guid"), G->GraphGuid.ToString());
        Out->SetStringField(TEXT("node_guid"), Getter->NodeGuid.ToString());
        Out->SetNumberField(TEXT("pos_x"), Getter->NodePosX);
        Out->SetNumberField(TEXT("pos_y"), Getter->NodePosY);
        Out->SetStringField(TEXT("variable_name"), Getter->VariableReference.GetMemberName().ToString());
        Out->SetStringField(TEXT("variable_guid"), Getter->VariableReference.GetMemberGuid().IsValid() ? Getter->VariableReference.GetMemberGuid().ToString() : FString());
        Out->SetBoolField(TEXT("is_self_context"), Getter->VariableReference.IsSelfContext());
        return Out;
    }
    if (Op.Data.IsType<FAddBatchCall>())
    {
        const auto& D = Op.Data.Get<FAddBatchCall>();
        UEdGraph* G = Graph(Context, D.Graph);
        if (!G || !G->GraphGuid.IsValid()) return nullptr;
        FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = Result.Identity;
        UK2Node_CallFunction* Call = Cast<UK2Node_CallFunction>(Node(Context, G, ByGuid));
        if (!Call || !Call->NodeGuid.IsValid()) return nullptr;
        UFunction* TargetFn = Call->GetTargetFunction();
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("call"));
        Out->SetStringField(TEXT("graph_guid"), G->GraphGuid.ToString());
        Out->SetStringField(TEXT("node_guid"), Call->NodeGuid.ToString());
        Out->SetNumberField(TEXT("pos_x"), Call->NodePosX);
        Out->SetNumberField(TEXT("pos_y"), Call->NodePosY);
        Out->SetStringField(TEXT("function_name"), Call->FunctionReference.GetMemberName().ToString());
        Out->SetStringField(TEXT("member_guid"), Call->FunctionReference.GetMemberGuid().IsValid() ? Call->FunctionReference.GetMemberGuid().ToString() : FString());
        Out->SetStringField(TEXT("target_function_path"), IsValid(TargetFn) ? TargetFn->GetPathName() : FString());
        return Out;
    }
    if (Op.Data.IsType<FBatchConnect>())
    {
        const auto& D = Op.Data.Get<FBatchConnect>();
        UEdGraph* G = Graph(Context, D.Graph);
        if (!G || !G->GraphGuid.IsValid()) return nullptr;
        UEdGraphPin* A = Pin(Context, G, D.A);
        UEdGraphPin* B = Pin(Context, G, D.B);
        if (!A || !B || !A->GetOwningNodeUnchecked() || !B->GetOwningNodeUnchecked() || !A->GetOwningNodeUnchecked()->NodeGuid.IsValid() || !B->GetOwningNodeUnchecked()->NodeGuid.IsValid()) return nullptr;
        const bool bLinked = A->LinkedTo.Contains(B) && B->LinkedTo.Contains(A);
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("connect"));
        Out->SetStringField(TEXT("graph_guid"), G->GraphGuid.ToString());
        Out->SetStringField(TEXT("a_node_guid"), A->GetOwningNodeUnchecked()->NodeGuid.ToString());
        Out->SetStringField(TEXT("a_pin"), A->PinName.ToString());
        Out->SetStringField(TEXT("a_dir"), A->Direction == EGPD_Input ? TEXT("input") : TEXT("output"));
        Out->SetStringField(TEXT("b_node_guid"), B->GetOwningNodeUnchecked()->NodeGuid.ToString());
        Out->SetStringField(TEXT("b_pin"), B->PinName.ToString());
        Out->SetStringField(TEXT("b_dir"), B->Direction == EGPD_Input ? TEXT("input") : TEXT("output"));
        Out->SetBoolField(TEXT("linked"), bLinked);
        return Out;
    }
    if (Op.Data.IsType<FBatchWidgetAdd>())
    {
        FBatchSelector ByPath; ByPath.Kind = FBatchSelector::EKind::Path; ByPath.Value = Result.Identity;
        return ObserveWidgetBySelector(Context, ByPath);
    }
    if (Op.Data.IsType<FBatchWidgetDetach>())
    {
        return ObserveWidgetBySelector(Context, Op.Data.Get<FBatchWidgetDetach>().Widget);
    }
    if (Op.Data.IsType<FBatchWidgetMove>())
    {
        return ObserveWidgetBySelector(Context, Op.Data.Get<FBatchWidgetMove>().Widget);
    }
    if (Op.Data.IsType<FBatchWidgetSlotAdd>())
    {
        const auto& D = Op.Data.Get<FBatchWidgetSlotAdd>();
        return ObserveWidgetSlot(Context, D.Host, D.Slot);
    }
    if (Op.Data.IsType<FBatchWidgetSlotClear>())
    {
        const auto& D = Op.Data.Get<FBatchWidgetSlotClear>();
        return ObserveWidgetSlot(Context, D.Host, D.Slot);
    }
    if (Op.Data.IsType<FBatchWidgetPadding>())
    {
        const auto& D = Op.Data.Get<FBatchWidgetPadding>();
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        UWidgetTree* Tree = WBP ? WBP->WidgetTree : nullptr;
        if (!IsValid(Tree)) return nullptr;
        const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
        if (!Inventory.bComplete) return nullptr;
        UWidget* Widget = SelectWidgetFromInventory(Context, Tree, Inventory, D.Widget);
        if (!Widget || !IsValid(Widget->Slot)) return nullptr;
        FMargin Margin;
        if (!ReadWidgetPadding(Widget->Slot, Margin)) return nullptr;
        if (!FMath::IsFinite(Margin.Left) || !FMath::IsFinite(Margin.Top) || !FMath::IsFinite(Margin.Right) || !FMath::IsFinite(Margin.Bottom)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("widget_padding"));
        Out->SetStringField(TEXT("path"), Widget->GetPathName());
        Out->SetNumberField(TEXT("left"), Margin.Left);
        Out->SetNumberField(TEXT("top"), Margin.Top);
        Out->SetNumberField(TEXT("right"), Margin.Right);
        Out->SetNumberField(TEXT("bottom"), Margin.Bottom);
        return Out;
    }
    if (Op.Data.IsType<FBatchWidgetSetVariable>())
    {
        const auto& D = Op.Data.Get<FBatchWidgetSetVariable>();
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        UWidgetTree* Tree = WBP ? WBP->WidgetTree : nullptr;
        if (!IsValid(Tree)) return nullptr;
        const FWidgetTreeInventory Inventory = CollectWidgetTree(Tree);
        if (!Inventory.bComplete) return nullptr;
        UWidget* Widget = SelectWidgetFromInventory(Context, Tree, Inventory, D.Widget);
        if (!Widget) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("widget_variable"));
        Out->SetStringField(TEXT("path"), Widget->GetPathName());
        Out->SetBoolField(TEXT("is_variable"), bool(Widget->bIsVariable));
        return Out;
    }
    if (Op.Data.IsType<FBatchWidgetAnimationPlaybackRange>())
    {
        const auto& D = Op.Data.Get<FBatchWidgetAnimationPlaybackRange>();
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        if (!WBP || (D.Animation.Kind != FBatchSelector::EKind::Name && D.Animation.Kind != FBatchSelector::EKind::Path)) return nullptr;
        const bool bPath = D.Animation.Kind == FBatchSelector::EKind::Path;
        UWidgetAnimation* Found = nullptr;
        for (UWidgetAnimation* Anim : WBP->Animations)
        {
            if (!IsValid(Anim) || Anim->GetOuter() != WBP) return nullptr;
            if ((bPath ? Anim->GetPathName() : Anim->GetName()) == D.Animation.Value)
            {
                if (Found) return nullptr;
                Found = Anim;
            }
        }
        UMovieScene* Scene = Found ? Found->GetMovieScene() : nullptr;
        if (!Found || !IsValid(Scene) || Scene->GetOuter() != Found) return nullptr;
        auto BoundJson = [](const TRangeBound<FFrameNumber>& Bound) {
            auto Obj = MakeShared<FJsonObject>();
            Obj->SetStringField(TEXT("type"), Bound.IsOpen() ? TEXT("open") : Bound.IsInclusive() ? TEXT("inclusive") : TEXT("exclusive"));
            if (!Bound.IsOpen()) Obj->SetNumberField(TEXT("frame"), Bound.GetValue().Value);
            return Obj;
        };
        const TRange<FFrameNumber> Range = Scene->GetPlaybackRange();
        auto RangeObj = MakeShared<FJsonObject>();
        RangeObj->SetObjectField(TEXT("lower"), BoundJson(Range.GetLowerBound()));
        RangeObj->SetObjectField(TEXT("upper"), BoundJson(Range.GetUpperBound()));
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("widget_animation_playback_range"));
        Out->SetStringField(TEXT("path"), Found->GetPathName());
        Out->SetObjectField(TEXT("playback_range"), RangeObj);
        return Out;
    }
    if (Op.Data.IsType<FBatchComponentAdd>())
    {
        FGuid Guid;
        FComponentTemplateEntry Entry;
        if (!FGuid::Parse(Result.Identity, Guid) || !Guid.IsValid() || !FindComponentByGuid(BP, Guid, Entry) || !Entry.Node.IsValid() || !Entry.Effective.IsValid()) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("component"));
        Out->SetStringField(TEXT("guid"), Entry.Node->VariableGuid.ToString());
        Out->SetStringField(TEXT("name"), Entry.Node->GetVariableName().ToString());
        Out->SetStringField(TEXT("class_path"), Entry.Effective->GetClass() ? Entry.Effective->GetClass()->GetPathName() : FString());
        Out->SetStringField(TEXT("parent_guid"), Entry.ParentGuid.IsValid() ? Entry.ParentGuid.ToString() : FString());
        Out->SetStringField(TEXT("parent_name"), Entry.Node->ParentComponentOrVariableName.IsNone() ? FString() : Entry.Node->ParentComponentOrVariableName.ToString());
        Out->SetStringField(TEXT("parent_owner_class"), Entry.Node->ParentComponentOwnerClassName.IsNone() ? FString() : Entry.Node->ParentComponentOwnerClassName.ToString());
        Out->SetBoolField(TEXT("inherited"), Entry.bInherited);
        return Out;
    }
    if (Op.Data.IsType<FBatchComponentSet>())
    {
        const auto& D = Op.Data.Get<FBatchComponentSet>();
        FGuid Guid;
        FComponentTemplateEntry Entry;
        if (!ResolveComponentGuid(Context, D.Component, Guid) || !FindComponentByGuid(BP, Guid, Entry) || !Entry.Node.IsValid() || !Entry.Effective.IsValid()) return nullptr;
        FComponentPropertyLocation Location;
        FComponentScalar Scalar;
        FString IgnoredError;
        if (!LocateComponentProperty(Entry.Effective.Get(), D.Property, Location, IgnoredError) || !ReadComponentScalar(Location, Scalar, IgnoredError) || !ValidComponentScalarForWire(Scalar)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("component_set"));
        Out->SetStringField(TEXT("guid"), Entry.Node->VariableGuid.ToString());
        Out->SetStringField(TEXT("property"), D.Property);
        Out->SetObjectField(TEXT("value"), ComponentScalarJson(Scalar));
        return Out;
    }
    return nullptr;
}
}
