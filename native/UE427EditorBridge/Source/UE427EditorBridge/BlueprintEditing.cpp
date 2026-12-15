#include "BlueprintEditing.h"

#include "Blueprint/WidgetTree.h"
#include "WidgetBlueprint.h"
#include "Components/Button.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/SpinBox.h"
#include "Components/TextBlock.h"
#include "Components/ActorComponent.h"
#include <cfloat>
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SCS_Node.h"
#include "Engine/SimpleConstructionScript.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/CompilerResultsLog.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "ScopedTransaction.h"
#include "Misc/DefaultValueHelper.h"
#include "Logging/TokenizedMessage.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"
#include <cmath>

namespace
{
bool Fail(FString& Error, const TCHAR* Code)
{
    Error = Code;
    return false;
}

bool NameAvailable(UBlueprint* BP, const FString& Name)
{
    if (Name.IsEmpty() || Name.Len() > 100 || Name != Name.TrimStartAndEnd()) return false;
    FKismetNameValidator Validator(BP);
    return Validator.IsValid(Name) == EValidatorResult::Ok &&
        FBlueprintEditorUtils::IsGraphNameUnique(BP, FName(*Name));
}

bool PinCategory(const FString& Type, FName& Category)
{
    if (Type == TEXT("bool")) Category = UEdGraphSchema_K2::PC_Boolean;
    else if (Type == TEXT("int")) Category = UEdGraphSchema_K2::PC_Int;
    else if (Type == TEXT("int64")) Category = UEdGraphSchema_K2::PC_Int64;
    else if (Type == TEXT("float")) Category = UEdGraphSchema_K2::PC_Float;
    else if (Type == TEXT("name")) Category = UEdGraphSchema_K2::PC_Name;
    else if (Type == TEXT("string")) Category = UEdGraphSchema_K2::PC_String;
    else if (Type == TEXT("text")) Category = UEdGraphSchema_K2::PC_Text;
    else return false;
    return true;
}

void MutationAttempt(const TSharedRef<FJsonObject>& Result, const TCHAR* Effects)
{
    Result->SetBoolField(TEXT("mutation_attempted"), true);
    TArray<TSharedPtr<FJsonValue>> EffectsArray;
    EffectsArray.Add(MakeShared<FJsonValueString>(Effects));
    Result->SetArrayField(TEXT("side_effects"), EffectsArray);
}
}

bool ApplyBlueprintEdit(UBlueprint* BP, const TSharedRef<FJsonObject>& Operation,
    const TSharedRef<FJsonObject>& Result, FString& Error)
{
    Error.Reset();
    Result->SetBoolField(TEXT("mutation_attempted"), false);
    Result->SetArrayField(TEXT("side_effects"), TArray<TSharedPtr<FJsonValue>>());
    if (!IsInGameThread() || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading() || (GEditor && GEditor->PlayWorld))
        return Fail(Error, TEXT("editor_busy"));
    if (!IsValid(BP) || BP->bBeingCompiled) return Fail(Error, TEXT("blueprint_unavailable"));
    bool bExpectedDirty = false;
    if (!Operation->TryGetBoolField(TEXT("expected_dirty"), bExpectedDirty)) return Fail(Error, TEXT("invalid_operation"));
    if (BP->GetOutermost()->IsDirty() != bExpectedDirty) return Fail(Error, TEXT("expected_dirty_mismatch"));

    FString Op;
    if (!Operation->TryGetStringField(TEXT("op"), Op)) return Fail(Error, TEXT("invalid_operation"));
    Result->SetStringField(TEXT("op"), Op);
    if (Op == TEXT("compile"))
    {
        if (Operation->Values.Num() != 2) return Fail(Error, TEXT("invalid_operation"));
        MutationAttempt(Result, TEXT("compile may reinstance objects and affect other assets; no rollback or save"));
        FCompilerResultsLog Log;
        FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::None, &Log);
        Result->SetNumberField(TEXT("errors"), Log.NumErrors);
        Result->SetNumberField(TEXT("warnings"), Log.NumWarnings);
        TArray<TSharedPtr<FJsonValue>> Diagnostics;
        for (const TSharedRef<FTokenizedMessage>& Message : Log.Messages)
        {
            TSharedRef<FJsonObject> Item = MakeShared<FJsonObject>();
            Item->SetNumberField(TEXT("severity"), static_cast<int32>(Message->GetSeverity()));
            Item->SetStringField(TEXT("message"), Message->ToText().ToString());
            Diagnostics.Add(MakeShared<FJsonValueObject>(Item));
        }
        Result->SetArrayField(TEXT("diagnostics"), Diagnostics);
        Result->SetNumberField(TEXT("compile_status"), static_cast<int32>(BP->Status));
        return Log.NumErrors == 0 ? true : Fail(Error, TEXT("compile_failed"));
    }

    if (Op == TEXT("stage_int_variable_default"))
    {
        FString GuidString, Name, Type, Pending, ClassPath;
        FGuid Guid;
        auto ReadInt32 = [&](const TCHAR* Key, int32& Out) -> bool
        {
            double Number;
            if (!Operation->HasTypedField<EJson::Number>(Key) || !Operation->TryGetNumberField(Key, Number)
                || !std::isfinite(Number) || Number < -2147483648.0 || Number > 2147483647.0 || std::trunc(Number) != Number) return false;
            Out = static_cast<int32>(Number);
            return true;
        };
        int32 ExpectedValue = 0, Value = 0;
        if (Operation->Values.Num() != 9 || !Operation->TryGetStringField(TEXT("guid"), GuidString)
            || !FGuid::Parse(GuidString, Guid) || !Guid.IsValid()
            || !Operation->TryGetStringField(TEXT("expected_name"), Name) || Name.IsEmpty() || Name.Len() > 100
            || !Operation->TryGetStringField(TEXT("expected_type"), Type) || Type != TEXT("int")
            || !Operation->TryGetStringField(TEXT("expected_pending_default"), Pending) || Pending.Len() > 4096
            || !Operation->TryGetStringField(TEXT("expected_generated_class"), ClassPath) || ClassPath.IsEmpty() || ClassPath.Len() > 1024
            || !ReadInt32(TEXT("expected_cdo_value"), ExpectedValue) || !ReadInt32(TEXT("value"), Value))
            return Fail(Error, TEXT("invalid_operation"));
        FEdGraphPinType ScalarInt;
        ScalarInt.PinCategory = UEdGraphSchema_K2::PC_Int;
        // Called again after notification: never retain a NewVariables element,
        // generated property or CDO pointer across editor callbacks.
        auto MatchState = [&](const FString& ExpectedPending) -> FBPVariableDescription*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsLoading() || IsAsyncLoading()) return nullptr;
            FBPVariableDescription* Found = nullptr;
            int32 Matches = 0;
            for (FBPVariableDescription& Var : BP->NewVariables)
                if (Var.VarGuid == Guid) { Found = &Var; ++Matches; }
            if (Matches != 1 || !Found || Found->VarName.ToString() != Name || Found->VarType != ScalarInt
                || Found->VarType.bIsUObjectWrapper || Found->DefaultValue != ExpectedPending) return nullptr;
            UBlueprintGeneratedClass* Class = Cast<UBlueprintGeneratedClass>(BP->GeneratedClass);
            if (!IsValid(Class) || Class->ClassGeneratedBy != BP || Class->GetPathName() != ClassPath) return nullptr;
            UObject* CDO = Class->GetDefaultObject(false);
            FIntProperty* Property = FindFProperty<FIntProperty>(Class, Found->VarName);
            if (!IsValid(CDO) || CDO->GetClass() != Class || !Property || Property->GetOwnerClass() != Class
                || Property->ArrayDim != 1 || (!Class->PropertyGuids.Contains(Found->VarName) || Class->PropertyGuids.FindChecked(Found->VarName) != Guid)
                || Property->GetPropertyValue_InContainer(CDO) != ExpectedValue) return nullptr;
            return Found;
        };
        FBPVariableDescription* Found = MatchState(Pending);
        if (!Found) return Fail(Error, TEXT("precondition_mismatch"));
        const FString Canonical = FString::FromInt(Value);
        Result->SetStringField(TEXT("pending_before"), Pending);
        Result->SetNumberField(TEXT("cdo_before"), ExpectedValue);
        Result->SetBoolField(TEXT("requires_explicit_compile"), true);
        Result->SetBoolField(TEXT("compiled"), false);
        Result->SetBoolField(TEXT("saved"), false);
        Result->SetBoolField(TEXT("changed"), Canonical != Pending);
        if (Canonical != Pending)
        {
            FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "StageIntDefault", "Stage Blueprint Integer Default"));
            MutationAttempt(Result, TEXT("stages pending default; modification notification invalidates caches, updates property lists and may invoke editor extensions; no explicit compile or save; no automatic rollback"));
            BP->Modify();
            // Modify broadcasts OnObjectModified. Revalidate both snapshots and
            // reacquire the array element before writing after that callback.
            Found = MatchState(Pending);
            if (!Found) return Fail(Error, TEXT("precondition_changed_during_modify"));
            Found->DefaultValue = Canonical;
            FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
            if (!MatchState(Canonical)) return Fail(Error, TEXT("postcondition_mismatch"));
        }
        Result->SetStringField(TEXT("pending_after"), Canonical);
        Result->SetNumberField(TEXT("cdo_after"), ExpectedValue);
        return true;
    }

    if (Op == TEXT("stage_bool_variable_default"))
    {
        FString GuidString, Name, Type, Pending, ClassPath;
        FGuid Guid;
        bool ExpectedValue = false, Value = false;
        if (Operation->Values.Num() != 9 || !Operation->TryGetStringField(TEXT("guid"), GuidString)
            || !FGuid::Parse(GuidString, Guid) || !Guid.IsValid()
            || !Operation->HasTypedField<EJson::Boolean>(TEXT("expected_dirty"))
            || !Operation->TryGetStringField(TEXT("expected_name"), Name) || Name.IsEmpty() || Name.Len() > 100
            || !Operation->TryGetStringField(TEXT("expected_type"), Type) || Type != TEXT("bool")
            || !Operation->TryGetStringField(TEXT("expected_pending_default"), Pending) || Pending.Len() > 4096
            || !Operation->TryGetStringField(TEXT("expected_generated_class"), ClassPath) || ClassPath.IsEmpty() || ClassPath.Len() > 1024
            || !Operation->HasTypedField<EJson::Boolean>(TEXT("expected_cdo_value"))
            || !Operation->TryGetBoolField(TEXT("expected_cdo_value"), ExpectedValue)
            || !Operation->HasTypedField<EJson::Boolean>(TEXT("value"))
            || !Operation->TryGetBoolField(TEXT("value"), Value))
            return Fail(Error, TEXT("invalid_operation"));
        FEdGraphPinType ScalarBool;
        ScalarBool.PinCategory = UEdGraphSchema_K2::PC_Boolean;
        // Reacquire the authored variable, property and CDO after every notification.
        auto MatchState = [&](const FString& ExpectedPending) -> FBPVariableDescription*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsLoading() || IsAsyncLoading()) return nullptr;
            FBPVariableDescription* Found = nullptr;
            int32 Matches = 0;
            for (FBPVariableDescription& Var : BP->NewVariables)
                if (Var.VarGuid == Guid) { Found = &Var; ++Matches; }
            if (Matches != 1 || !Found || Found->VarName.ToString() != Name || Found->VarType != ScalarBool
                || Found->VarType.bIsUObjectWrapper || Found->DefaultValue != ExpectedPending) return nullptr;
            UBlueprintGeneratedClass* Class = Cast<UBlueprintGeneratedClass>(BP->GeneratedClass);
            if (!IsValid(Class) || Class->ClassGeneratedBy != BP || Class->GetPathName() != ClassPath) return nullptr;
            UObject* CDO = Class->GetDefaultObject(false);
            FBoolProperty* Property = FindFProperty<FBoolProperty>(Class, Found->VarName);
            if (!IsValid(CDO) || CDO->GetClass() != Class || !Property || Property->GetOwnerClass() != Class
                || Property->ArrayDim != 1 || (!Class->PropertyGuids.Contains(Found->VarName) || Class->PropertyGuids.FindChecked(Found->VarName) != Guid)
                || Property->GetPropertyValue_InContainer(CDO) != ExpectedValue) return nullptr;
            return Found;
        };
        FBPVariableDescription* Found = MatchState(Pending);
        if (!Found) return Fail(Error, TEXT("precondition_mismatch"));
        const FString Canonical = Value ? TEXT("True") : TEXT("False");
        Result->SetStringField(TEXT("pending_before"), Pending);
        Result->SetBoolField(TEXT("cdo_before"), ExpectedValue);
        Result->SetBoolField(TEXT("requires_explicit_compile"), true);
        Result->SetBoolField(TEXT("compiled"), false);
        Result->SetBoolField(TEXT("saved"), false);
        Result->SetBoolField(TEXT("changed"), Canonical != Pending);
        if (Canonical != Pending)
        {
            FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "StageBoolDefault", "Stage Blueprint Boolean Default"));
            MutationAttempt(Result, TEXT("stages pending default; modification notification invalidates caches, updates property lists and may invoke editor extensions; no explicit compile or save; no automatic rollback"));
            BP->Modify();
            Found = MatchState(Pending);
            if (!Found) return Fail(Error, TEXT("precondition_changed_during_modify"));
            Found->DefaultValue = Canonical;
            FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
            if (!MatchState(Canonical)) return Fail(Error, TEXT("postcondition_mismatch"));
        }
        Result->SetStringField(TEXT("pending_after"), Canonical);
        Result->SetBoolField(TEXT("cdo_after"), ExpectedValue);
        return true;
    }

    if (Op == TEXT("stage_float_variable_default"))
    {
        FString GuidString, Name, Type, Pending, ClassPath;
        FGuid Guid;
        double ExpectedValue = 0, Value = 0;
        if (Operation->Values.Num() != 9 || !Operation->TryGetStringField(TEXT("guid"), GuidString)
            || !FGuid::Parse(GuidString, Guid) || !Guid.IsValid()
            || !Operation->HasTypedField<EJson::Boolean>(TEXT("expected_dirty"))
            || !Operation->TryGetStringField(TEXT("expected_name"), Name) || Name.IsEmpty() || Name.Len() > 100
            || !Operation->TryGetStringField(TEXT("expected_type"), Type) || Type != TEXT("float")
            || !Operation->TryGetStringField(TEXT("expected_pending_default"), Pending) || Pending.Len() > 4096
            || !Operation->TryGetStringField(TEXT("expected_generated_class"), ClassPath) || ClassPath.IsEmpty() || ClassPath.Len() > 1024
            || !Operation->HasTypedField<EJson::Number>(TEXT("expected_cdo_value"))
            || !Operation->TryGetNumberField(TEXT("expected_cdo_value"), ExpectedValue)
            || !Operation->HasTypedField<EJson::Number>(TEXT("value"))
            || !Operation->TryGetNumberField(TEXT("value"), Value)
            || !std::isfinite(ExpectedValue) || !std::isfinite(Value)
            || std::abs(ExpectedValue) > static_cast<double>(FLT_MAX) || std::abs(Value) > static_cast<double>(FLT_MAX))
            return Fail(Error, TEXT("invalid_operation"));
        const float ExpectedFloat = static_cast<float>(ExpectedValue);
        const float Target = static_cast<float>(Value);
        if (!std::isfinite(ExpectedFloat) || static_cast<double>(ExpectedFloat) != ExpectedValue
            || !std::isfinite(Target) || (Value != 0.0 && Target == 0.0f))
            return Fail(Error, TEXT("invalid_operation"));
        const FString Canonical = Target == 0.0f ? TEXT("0.0") : FString::Printf(TEXT("%.9g"), static_cast<double>(Target));
        float Parsed = 0.0f;
        if (!FDefaultValueHelper::ParseFloat(Canonical, Parsed) || !std::isfinite(Parsed)
            || static_cast<double>(Parsed) != static_cast<double>(Target))
            return Fail(Error, TEXT("invalid_operation"));
        FEdGraphPinType ScalarFloat;
        ScalarFloat.PinCategory = UEdGraphSchema_K2::PC_Float;
        auto MatchState = [&](const FString& ExpectedPending) -> FBPVariableDescription*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsLoading() || IsAsyncLoading()) return nullptr;
            FBPVariableDescription* Found = nullptr;
            int32 Matches = 0;
            for (FBPVariableDescription& Var : BP->NewVariables)
                if (Var.VarGuid == Guid) { Found = &Var; ++Matches; }
            if (Matches != 1 || !Found || Found->VarName.ToString() != Name || Found->VarType != ScalarFloat
                || Found->VarType.bIsUObjectWrapper || Found->DefaultValue != ExpectedPending) return nullptr;
            UBlueprintGeneratedClass* Class = Cast<UBlueprintGeneratedClass>(BP->GeneratedClass);
            if (!IsValid(Class) || Class->ClassGeneratedBy != BP || Class->GetPathName() != ClassPath) return nullptr;
            UObject* CDO = Class->GetDefaultObject(false);
            FFloatProperty* Property = FindFProperty<FFloatProperty>(Class, Found->VarName);
            if (!IsValid(CDO) || CDO->GetClass() != Class || !Property || Property->GetOwnerClass() != Class
                || Property->ArrayDim != 1 || (!Class->PropertyGuids.Contains(Found->VarName) || Class->PropertyGuids.FindChecked(Found->VarName) != Guid)) return nullptr;
            const double Actual = static_cast<double>(Property->GetPropertyValue_InContainer(CDO));
            if (!std::isfinite(Actual) || Actual != ExpectedValue) return nullptr;
            return Found;
        };
        FBPVariableDescription* Found = MatchState(Pending);
        if (!Found) return Fail(Error, TEXT("precondition_mismatch"));
        Result->SetStringField(TEXT("pending_before"), Pending);
        Result->SetNumberField(TEXT("cdo_before"), ExpectedValue);
        Result->SetNumberField(TEXT("target_value"), static_cast<double>(Target));
        Result->SetBoolField(TEXT("requires_explicit_compile"), true);
        Result->SetBoolField(TEXT("compiled"), false);
        Result->SetBoolField(TEXT("saved"), false);
        Result->SetBoolField(TEXT("changed"), Canonical != Pending);
        if (Canonical != Pending)
        {
            FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "StageFloatDefault", "Stage Blueprint Float Default"));
            MutationAttempt(Result, TEXT("stages pending default; modification notification invalidates caches, updates property lists and may invoke editor extensions; no explicit compile or save; no automatic rollback"));
            BP->Modify();
            Found = MatchState(Pending);
            if (!Found) return Fail(Error, TEXT("precondition_changed_during_modify"));
            Found->DefaultValue = Canonical;
            FBlueprintEditorUtils::MarkBlueprintAsModified(BP);
            if (!MatchState(Canonical)) return Fail(Error, TEXT("postcondition_mismatch"));
        }
        Result->SetStringField(TEXT("pending_after"), Canonical);
        Result->SetNumberField(TEXT("cdo_after"), ExpectedValue);
        return true;
    }

    if (Op == TEXT("widget_add"))
    {
        FString ParentPath, ParentClass, Name, ClassName, Text;
        bool bIsVariable = false;
        const TArray<TSharedPtr<FJsonValue>>* ExpectedChildren = nullptr;
        double X, Y, Width, Height, SpinValue;
        if (Operation->Values.Num() != 14 ||
            !Operation->TryGetStringField(TEXT("parent_path"), ParentPath) ||
            !Operation->TryGetStringField(TEXT("expected_parent_class"), ParentClass) ||
            !Operation->TryGetArrayField(TEXT("expected_children"), ExpectedChildren) || !ExpectedChildren ||
            !Operation->TryGetStringField(TEXT("name"), Name) ||
            !Operation->TryGetStringField(TEXT("widget_class"), ClassName) ||
            !Operation->TryGetBoolField(TEXT("is_variable"), bIsVariable) ||
            !Operation->TryGetStringField(TEXT("text"), Text) ||
            !Operation->TryGetNumberField(TEXT("spin_value"), SpinValue) || !FMath::IsFinite(SpinValue) || FMath::Abs(SpinValue) > FLT_MAX ||
            !Operation->TryGetNumberField(TEXT("x"), X) || !Operation->TryGetNumberField(TEXT("y"), Y) ||
            !Operation->TryGetNumberField(TEXT("width"), Width) || !Operation->TryGetNumberField(TEXT("height"), Height) ||
            !FMath::IsFinite(X) || !FMath::IsFinite(Y) || !FMath::IsFinite(Width) || !FMath::IsFinite(Height) ||
            FMath::Abs(X) > FLT_MAX || FMath::Abs(Y) > FLT_MAX || Width > FLT_MAX || Height > FLT_MAX ||
            static_cast<float>(Width) <= 0 || static_cast<float>(Height) <= 0)
            return Fail(Error, TEXT("invalid_operation"));
        UClass* WidgetClass = nullptr;
        if (ClassName == TEXT("TextBlock")) WidgetClass = UTextBlock::StaticClass();
        else if (ClassName == TEXT("SpinBox")) WidgetClass = USpinBox::StaticClass();
        else if (ClassName == TEXT("Button")) WidgetClass = UButton::StaticClass();
        if (!WidgetClass || (ClassName != TEXT("TextBlock") && !Text.IsEmpty()) || (ClassName != TEXT("SpinBox") && SpinValue != 0))
            return Fail(Error, TEXT("invalid_widget_class_or_text"));
        UWidgetBlueprint* WBP = Cast<UWidgetBlueprint>(BP);
        if (!WBP || !IsValid(WBP->WidgetTree) || !IsValid(WBP->WidgetTree->RootWidget))
            return Fail(Error, TEXT("widget_tree_unavailable"));
        UWidgetTree* Tree = WBP->WidgetTree;
        TArray<UWidget*> Widgets;
        Tree->GetAllWidgets(Widgets);
        UCanvasPanel* Parent = nullptr;
        for (UWidget* Widget : Widgets)
            if (IsValid(Widget) && Widget->GetPathName() == ParentPath)
                Parent = Cast<UCanvasPanel>(Widget);
        if (!Parent || Parent->GetClass() != UCanvasPanel::StaticClass() || Parent->GetClass()->GetPathName() != ParentClass ||
            Parent->GetChildrenCount() != ExpectedChildren->Num())
            return Fail(Error, TEXT("precondition_mismatch"));
        TArray<TWeakObjectPtr<UWidget>> OriginalChildren;
        TArray<TWeakObjectPtr<UPanelSlot>> OriginalSlots;
        TArray<FString> OriginalChildPaths;
        for (int32 Index = 0; Index < ExpectedChildren->Num(); ++Index)
        {
            FString Expected;
            UWidget* Child = Parent->GetChildAt(Index);
            if (!(*ExpectedChildren)[Index].IsValid() || !(*ExpectedChildren)[Index]->TryGetString(Expected) ||
                !IsValid(Child) || Child->GetPathName() != Expected || !IsValid(Child->Slot) ||
                Parent->GetSlots()[Index] != Child->Slot || Child->Slot->Parent != Parent ||
                Child->Slot->Content != Child || Child->Slot->GetOuter() != Parent)
                return Fail(Error, TEXT("precondition_mismatch"));
            OriginalChildren.Add(Child);
            OriginalSlots.Add(Child->Slot);
            OriginalChildPaths.Add(Expected);
        }
        if (!NameAvailable(BP, Name) || FindObject<UObject>(Tree, *Name))
            return Fail(Error, TEXT("invalid_name_or_conflict"));

        const TWeakObjectPtr<UWidgetBlueprint> ExpectedWBP(WBP);
        const TWeakObjectPtr<UWidgetTree> ExpectedTree(Tree);
        const TWeakObjectPtr<UWidget> ExpectedRoot(Tree->RootWidget);
        const TWeakObjectPtr<UCanvasPanel> ExpectedParent(Parent);
        enum class EWidgetAddStage { NotCreated, Unattached, Attached };
        EWidgetAddStage Stage = EWidgetAddStage::NotCreated;
        TWeakObjectPtr<UWidget> ExpectedWidget;
        TWeakObjectPtr<UCanvasPanelSlot> ExpectedSlot;
        UWidget* Widget = nullptr;
        UCanvasPanelSlot* Slot = nullptr;
        bool bPropertiesWritten = false;
        bool bLayoutWritten = false;
        auto MatchState = [&]() -> bool
        {
            // Reacquire identities after each outer notification. GetAllWidgets assumes
            // normal UE topology; this does not make callbacks inside engine calls atomic.
            WBP = ExpectedWBP.Get();
            Tree = ExpectedTree.Get();
            Parent = ExpectedParent.Get();
            UWidget* Root = ExpectedRoot.Get();
            Widget = ExpectedWidget.Get();
            Slot = ExpectedSlot.Get();
            if (!WBP || WBP->bBeingCompiled || !Tree || !Root || !Parent ||
                IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading() || (GEditor && GEditor->PlayWorld) ||
                WBP->WidgetTree != Tree || Tree->GetOuter() != WBP || Tree->RootWidget != Root ||
                Root->GetOuter() != Tree || Parent->GetOuter() != Tree ||
                Parent->GetClass() != UCanvasPanel::StaticClass() || Parent->GetPathName() != ParentPath)
                return false;
            TArray<UWidget*> CurrentWidgets;
            Tree->GetAllWidgets(CurrentWidgets);
            if (!CurrentWidgets.Contains(Parent) ||
                Parent->GetChildrenCount() != OriginalChildren.Num() + (Stage == EWidgetAddStage::Attached ? 1 : 0))
                return false;
            for (int32 Index = 0; Index < OriginalChildren.Num(); ++Index)
            {
                UWidget* Child = OriginalChildren[Index].Get();
                UPanelSlot* ChildSlot = OriginalSlots[Index].Get();
                if (!Child || !ChildSlot || Parent->GetChildAt(Index) != Child ||
                    Child->GetPathName() != OriginalChildPaths[Index] || Child->Slot != ChildSlot ||
                    Parent->GetSlots()[Index] != ChildSlot || ChildSlot->Parent != Parent ||
                    ChildSlot->Content != Child || ChildSlot->GetOuter() != Parent)
                    return false;
            }
            if (Stage == EWidgetAddStage::NotCreated)
                return NameAvailable(WBP, Name) && !FindObject<UObject>(Tree, *Name);
            if (!Widget || Widget->GetName() != Name || Widget->GetClass() != WidgetClass || Widget->GetOuter() != Tree)
                return false;
            // Reject authored name conflicts without rejecting this widget's own
            // generated property after the structural notification.
            const FName RequestedName(*Name);
            for (const FBPVariableDescription& Variable : WBP->NewVariables)
                if (Variable.VarName == RequestedName) return false;
            TArray<UEdGraph*> CurrentGraphs;
            WBP->GetAllGraphs(CurrentGraphs);
            for (UEdGraph* Graph : CurrentGraphs)
                if (IsValid(Graph) && Graph->GetFName() == RequestedName) return false;
            if (FindObject<UObject>(WBP, *Name)) return false;
            if (Stage == EWidgetAddStage::Unattached)
            {
                if (Widget->Slot || CurrentWidgets.Contains(Widget)) return false;
            }
            else if (!Slot || Slot->GetClass() != UCanvasPanelSlot::StaticClass() || Slot->GetOuter() != Parent ||
                Widget->Slot != Slot || Slot->Parent != Parent || Slot->Content != Widget ||
                Parent->GetSlots()[OriginalChildren.Num()] != Slot ||
                Parent->GetChildAt(OriginalChildren.Num()) != Widget || !CurrentWidgets.Contains(Widget))
                return false;
            if (bPropertiesWritten)
            {
                if (Widget->bIsVariable != bIsVariable) return false;
                if (UTextBlock* TextWidget = Cast<UTextBlock>(Widget))
                    if (TextWidget->Text.ToString() != Text) return false;
                if (USpinBox* SpinWidget = Cast<USpinBox>(Widget))
                    if (SpinWidget->Value != static_cast<float>(SpinValue)) return false;
            }
            if (bLayoutWritten)
            {
                // Read authored offsets, not Slate's evaluated position/size.
                const FMargin Offsets = Slot->GetLayout().Offsets;
                if (Offsets.Left != static_cast<float>(X) || Offsets.Top != static_cast<float>(Y) ||
                    Offsets.Right != static_cast<float>(Width) || Offsets.Bottom != static_cast<float>(Height)) return false;
            }
            return true;
        };
        if (!MatchState()) return Fail(Error, TEXT("precondition_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "WidgetAdd", "Add Widget"));
        MutationAttempt(Result, TEXT("structural widget edit may compile skeletons and affect child blueprints; no automatic rollback or save"));
        WBP->Modify();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_modify"));
        Tree->SetFlags(RF_Transactional);
        Tree->Modify();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_modify"));
        Parent->SetFlags(RF_Transactional);
        Parent->Modify();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_modify"));
        ExpectedWidget = Tree->ConstructWidget<UWidget>(WidgetClass, FName(*Name));
        Stage = EWidgetAddStage::Unattached;
        if (!MatchState()) return Fail(Error, TEXT("widget_create_failed"));
        Widget->SetFlags(RF_Transactional);
        Widget->Modify();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_modify"));
        Widget->OnCreationFromPalette();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_widget_add"));
        Widget->bIsVariable = bIsVariable;
        if (UTextBlock* TextWidget = Cast<UTextBlock>(Widget)) TextWidget->SetText(FText::FromString(Text));
        else if (USpinBox* SpinWidget = Cast<USpinBox>(Widget)) SpinWidget->SetValue(static_cast<float>(SpinValue));
        bPropertiesWritten = true;
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_widget_add"));
        ExpectedSlot = Parent->AddChildToCanvas(Widget);
        Stage = EWidgetAddStage::Attached;
        if (!MatchState()) return Fail(Error, TEXT("widget_add_failed"));
        Slot->SetFlags(RF_Transactional);
        Slot->Modify();
        if (!MatchState()) return Fail(Error, TEXT("precondition_changed_during_modify"));
        Slot->SetPosition(FVector2D(static_cast<float>(X), static_cast<float>(Y)));
        Slot->SetSize(FVector2D(static_cast<float>(Width), static_cast<float>(Height)));
        bLayoutWritten = true;
        if (!MatchState()) return Fail(Error, TEXT("postcondition_mismatch"));
        FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(WBP);
        if (!MatchState()) return Fail(Error, TEXT("postcondition_mismatch"));
        Result->SetStringField(TEXT("widget_path"), Widget->GetPathName());
        return true;
    }

    const bool bRenameVariable = Op == TEXT("rename_variable");
    const bool bRemoveVariable = Op == TEXT("remove_variable");
    const bool bChangeType = Op == TEXT("change_variable_type");
    const bool bRenameGraph = Op == TEXT("rename_graph");
    const bool bRemoveGraph = Op == TEXT("remove_graph");
    // Destructive helpers remove graph contents or reference nodes not covered by the local CAS.
    if (bRemoveVariable || bRemoveGraph || bChangeType) return Fail(Error, TEXT("destructive_precondition_unavailable"));
    if (bRenameVariable || bRenameGraph)
    {
        FString GuidString, ExpectedName;
        FGuid Guid;
        if (!Operation->TryGetStringField(TEXT("guid"), GuidString) || !FGuid::Parse(GuidString, Guid) || !Guid.IsValid() ||
            !Operation->TryGetStringField(TEXT("expected_name"), ExpectedName) || ExpectedName.IsEmpty() || ExpectedName.Len() > 100)
            return Fail(Error, TEXT("invalid_operation"));
        const bool bVarEdit = bRenameVariable;
        const int32 ExpectedFields = bVarEdit ? 7 : 5;
        if (Operation->Values.Num() != ExpectedFields) return Fail(Error, TEXT("invalid_operation"));
        FString NewName;
        if ((bRenameVariable || bRenameGraph) &&
            (!Operation->TryGetStringField(TEXT("new_name"), NewName) || !NameAvailable(BP, NewName)))
            return Fail(Error, TEXT("invalid_name_or_conflict"));
        if (bVarEdit)
        {
            FString ExpectedType, ExpectedDefault;
            FEdGraphPinType OldType;
            if (!Operation->TryGetStringField(TEXT("expected_type"), ExpectedType) || ExpectedType == TEXT("text") || !PinCategory(ExpectedType, OldType.PinCategory) ||
                !Operation->TryGetStringField(TEXT("expected_default"), ExpectedDefault)) return Fail(Error, TEXT("invalid_operation"));
            auto MatchesState = [&](bool After) -> bool
            {
                if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                    || (GEditor && GEditor->PlayWorld)) return false;
                const FString& Name = After ? NewName : ExpectedName;
                int32 GuidCount = 0, NameCount = 0, OldNameCount = 0;
                const FBPVariableDescription* Found = nullptr;
                for (const FBPVariableDescription& Variable : BP->NewVariables)
                {
                    if (Variable.VarGuid == Guid) { ++GuidCount; Found = &Variable; }
                    if (Variable.VarName == FName(*Name)) ++NameCount;
                    if (Variable.VarName == FName(*ExpectedName)) ++OldNameCount;
                }
                return GuidCount == 1 && NameCount == 1 && Found && Found->VarName.ToString() == Name
                    && Found->VarType == OldType && !Found->VarType.bIsUObjectWrapper
                    && (After ? OldNameCount == 0 : (Found->DefaultValue == ExpectedDefault && NameAvailable(BP, NewName)));
            };
            if (!MatchesState(false)) return Fail(Error, TEXT("precondition_mismatch"));
            const FName OldName(*ExpectedName), TargetName(*NewName);
            FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "VariableEdit", "Edit Blueprint Variable"));
            MutationAttempt(Result, TEXT("variable edit can change defaults, affect child blueprints and compile skeletons; no rollback or save"));
            BP->Modify();
            if (!MatchesState(false)) return Fail(Error, TEXT("precondition_changed_during_modify"));
            FBlueprintEditorUtils::RenameMemberVariable(BP, OldName, TargetName);
            if (!MatchesState(true)) return Fail(Error, TEXT("rename_postcondition_failed_after_mutation"));
            return true;
        }
        UEdGraph* Found = nullptr;
        int32 Matches = 0;
        for (UEdGraph* Graph : BP->FunctionGraphs)
            if (Graph && Graph->GraphGuid == Guid) { Found = Graph; ++Matches; }
        for (UEdGraph* Graph : BP->MacroGraphs)
            if (Graph && Graph->GraphGuid == Guid) { Found = Graph; ++Matches; }
        if (Matches != 1 || !Found || Found->GetName() != ExpectedName || FBlueprintEditorUtils::IsGraphReadOnly(Found))
            return Fail(Error, TEXT("precondition_mismatch"));
        const TWeakObjectPtr<UEdGraph> Identity(Found);
        const bool WasFunction = BP->FunctionGraphs.Contains(Found);
        auto Resolve = [&](const FString& Name, bool Before) -> UEdGraph*
        {
            if (!IsValid(BP) || BP->bBeingCompiled || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading()
                || (GEditor && GEditor->PlayWorld) || !Identity.IsValid()) return nullptr;
            UEdGraph* Current = nullptr;
            int32 Count = 0;
            for (UEdGraph* Graph : BP->FunctionGraphs)
                if (IsValid(Graph) && Graph->GraphGuid == Guid) { Current = Graph; ++Count; }
            for (UEdGraph* Graph : BP->MacroGraphs)
                if (IsValid(Graph) && Graph->GraphGuid == Guid) { Current = Graph; ++Count; }
            if (Count != 1 || Current != Identity.Get() || Current->GetTypedOuter<UBlueprint>() != BP
                || Current->GetName() != Name || FBlueprintEditorUtils::IsGraphReadOnly(Current)
                || BP->FunctionGraphs.Contains(Current) != WasFunction || BP->MacroGraphs.Contains(Current) == WasFunction
                || (Before && !NameAvailable(BP, NewName))) return nullptr;
            return Current;
        };
        if (!Resolve(ExpectedName, true)) return Fail(Error, TEXT("precondition_mismatch"));
        FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "GraphEdit", "Edit Blueprint Graph"));
        MutationAttempt(Result, TEXT("graph edit may affect references and other blueprints and compile skeletons; no rollback or save"));
        BP->Modify();
        Found = Resolve(ExpectedName, true);
        if (!Found) return Fail(Error, TEXT("precondition_changed_during_modify"));
        Found->Modify();
        Found = Resolve(ExpectedName, true);
        if (!Found) return Fail(Error, TEXT("precondition_changed_during_modify"));
        FBlueprintEditorUtils::RenameGraph(Found, NewName);
        if (!Resolve(NewName, false)) return Fail(Error, TEXT("rename_postcondition_failed_after_mutation"));
        return true;
    }

    const bool bVariable = Op == TEXT("add_variable");
    const bool bFunction = Op == TEXT("add_function_graph");
    const bool bMacro = Op == TEXT("add_macro_graph");
    const bool bComponent = Op == TEXT("add_component");
    if (!bVariable && !bFunction && !bMacro && !bComponent) return Fail(Error, TEXT("unsupported_operation"));
    FString Name;
    if (!Operation->TryGetStringField(TEXT("name"), Name) || !NameAvailable(BP, Name))
        return Fail(Error, TEXT("invalid_name_or_conflict"));
    if (Operation->Values.Num() != ((bVariable || bComponent) ? 4 : 3))
        return Fail(Error, TEXT("invalid_operation"));
    if (!BP->ParentClass || (BP->BlueprintType != BPTYPE_Normal && BP->BlueprintType != BPTYPE_Const &&
        !(bMacro && BP->BlueprintType == BPTYPE_MacroLibrary) &&
        !(bFunction && BP->BlueprintType == BPTYPE_FunctionLibrary)))
        return Fail(Error, TEXT("unsupported_blueprint_type"));

    FEdGraphPinType PinType;
    UClass* ComponentClass = nullptr;
    if (bVariable)
    {
        FString Type;
        if (!Operation->TryGetStringField(TEXT("type"), Type) || !PinCategory(Type, PinType.PinCategory) ||
            !FBlueprintEditorUtils::IsPinTypeValid(PinType)) return Fail(Error, TEXT("invalid_variable_type"));
    }
    if (bComponent)
    {
        FString Class;
        if (!Operation->TryGetStringField(TEXT("class"), Class)) return Fail(Error, TEXT("invalid_component_class"));
        if (Class == TEXT("ActorComponent")) ComponentClass = UActorComponent::StaticClass();
        else if (Class == TEXT("SceneComponent")) ComponentClass = USceneComponent::StaticClass();
        else if (Class == TEXT("StaticMeshComponent")) ComponentClass = UStaticMeshComponent::StaticClass();
        if (!ComponentClass || ComponentClass->HasAnyClassFlags(CLASS_Abstract) || !BP->SimpleConstructionScript || !FBlueprintEditorUtils::DoesSupportComponents(BP) ||
            !Cast<UBlueprintGeneratedClass>(BP->GeneratedClass)) return Fail(Error, TEXT("invalid_component_class"));
        if (BP->SimpleConstructionScript->GenerateNewComponentName(ComponentClass, FName(*Name)) != FName(*Name))
            return Fail(Error, TEXT("component_name_conflict"));
    }

    TSet<FGuid> OriginalVariableGuids;
    if (bVariable)
    {
        for (const FBPVariableDescription& Variable : BP->NewVariables)
        {
            if (!Variable.VarGuid.IsValid() || OriginalVariableGuids.Contains(Variable.VarGuid))
                return Fail(Error, TEXT("invalid_existing_variable_identity"));
            OriginalVariableGuids.Add(Variable.VarGuid);
        }
    }
    auto VariableMembersMatch = [&](int32 ExpectedCount) -> bool
    {
        if (BP->NewVariables.Num() != ExpectedCount) return false;
        for (const FGuid& Guid : OriginalVariableGuids)
        {
            int32 Matches = 0;
            for (const FBPVariableDescription& Variable : BP->NewVariables)
                if (Variable.VarGuid == Guid) ++Matches;
            if (Matches != 1) return false;
        }
        return true;
    };
    const TWeakObjectPtr<UBlueprint> BlueprintIdentity(BP);
    const TWeakObjectPtr<UClass> ParentIdentity(BP->ParentClass.Get());
    const EBlueprintType OriginalType = BP->BlueprintType;
    auto AdditionContextMatches = [&]() -> bool
    {
        return BlueprintIdentity.IsValid() && BlueprintIdentity.Get() == BP && ParentIdentity.IsValid()
            && BP->ParentClass == ParentIdentity.Get() && BP->BlueprintType == OriginalType
            && !BP->bBeingCompiled && !IsGarbageCollecting() && !GIsSavingPackage && !IsLoading() && !IsAsyncLoading()
            && !(GEditor && GEditor->PlayWorld);
    };
    const TWeakObjectPtr<USimpleConstructionScript> ComponentSCS(bComponent ? BP->SimpleConstructionScript : nullptr);
    const TWeakObjectPtr<UClass> ComponentGeneratedClass(bComponent ? BP->GeneratedClass.Get() : nullptr);
    auto ComponentContextMatches = [&]() -> bool
    {
        return AdditionContextMatches() && ComponentSCS.IsValid() && ComponentGeneratedClass.IsValid()
            && BP->SimpleConstructionScript == ComponentSCS.Get() && BP->GeneratedClass == ComponentGeneratedClass.Get()
            && ComponentSCS->GetBlueprint() == BP && FBlueprintEditorUtils::DoesSupportComponents(BP);
    };
    FScopedTransaction Transaction(NSLOCTEXT("UE427EditorBridge", "BlueprintEdit", "Edit Blueprint"));
    MutationAttempt(Result, TEXT("structural edit may compile skeletons, alter child blueprints and reinstance objects; no automatic rollback or save"));
    BP->Modify();
    if ((bVariable || bFunction || bMacro) && (!AdditionContextMatches() || !NameAvailable(BP, Name) ||
        (bVariable && !VariableMembersMatch(OriginalVariableGuids.Num()))))
        return Fail(Error, TEXT("precondition_changed_during_modify"));
    if (bVariable)
    {
        if (!FBlueprintEditorUtils::AddMemberVariable(BP, FName(*Name), PinType))
            return Fail(Error, TEXT("variable_add_failed"));
        if (!AdditionContextMatches() || !VariableMembersMatch(OriginalVariableGuids.Num() + 1))
            return Fail(Error, TEXT("variable_add_postcondition_failed_after_mutation"));
        const FBPVariableDescription* Added = nullptr;
        for (const FBPVariableDescription& Variable : BP->NewVariables)
        {
            if (Variable.VarName != FName(*Name)) continue;
            if (Added) return Fail(Error, TEXT("variable_add_postcondition_failed_after_mutation"));
            Added = &Variable;
        }
        if (!Added || !Added->VarGuid.IsValid() || OriginalVariableGuids.Contains(Added->VarGuid) ||
            !(Added->VarType == PinType) || Added->VarType.bIsUObjectWrapper != PinType.bIsUObjectWrapper ||
            !Added->DefaultValue.IsEmpty())
            return Fail(Error, TEXT("variable_add_postcondition_failed_after_mutation"));
    }
    else if (bFunction || bMacro)
    {
        UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, FName(*Name), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
        if (!IsValid(Graph)) return Fail(Error, TEXT("graph_create_failed"));
        const TWeakObjectPtr<UEdGraph> GraphIdentity(Graph);
        const FGuid CreatedGuid = Graph->GraphGuid;
        auto GraphMatches = [&]() -> bool
        {
            if (!AdditionContextMatches() || !GraphIdentity.IsValid()) return false;
            UEdGraph* Current = GraphIdentity.Get();
            return Current->GetOuter() == BP && Current->GetClass() == UEdGraph::StaticClass()
                && Current->Schema == UEdGraphSchema_K2::StaticClass() && Current->GetName() == Name
                && CreatedGuid.IsValid() && Current->GraphGuid == CreatedGuid;
        };
        if (!GraphMatches()) return Fail(Error, TEXT("graph_create_postcondition_failed_after_mutation"));
        Graph->SetFlags(RF_Transactional);
        if (bFunction) FBlueprintEditorUtils::AddFunctionGraph<UClass>(BP, Graph, true, nullptr);
        else FBlueprintEditorUtils::AddMacroGraph(BP, Graph, true, nullptr);
        if (!GraphMatches()) return Fail(Error, TEXT("graph_add_postcondition_failed_after_mutation"));
        int32 Members = 0, WrongMembers = 0, Guids = 0, Names = 0;
        for (UEdGraph* Member : BP->FunctionGraphs)
        {
            if (Member == GraphIdentity.Get()) { if (bFunction) ++Members; else ++WrongMembers; }
        }
        for (UEdGraph* Member : BP->MacroGraphs)
        {
            if (Member == GraphIdentity.Get()) { if (bMacro) ++Members; else ++WrongMembers; }
        }
        TArray<UEdGraph*> AllGraphs;
        BP->GetAllGraphs(AllGraphs);
        for (UEdGraph* Member : AllGraphs)
        {
            if (!IsValid(Member)) continue;
            if (Member->GraphGuid == CreatedGuid) ++Guids;
            if (Member->GetFName() == FName(*Name)) ++Names;
        }
        if (Members != 1 || WrongMembers != 0 || Guids != 1 || Names != 1)
            return Fail(Error, TEXT("graph_add_postcondition_failed_after_mutation"));
        Result->SetStringField(TEXT("graph_guid"), CreatedGuid.ToString());
    }
    else
    {
        if (!ComponentContextMatches() || !NameAvailable(BP, Name))
            return Fail(Error, TEXT("precondition_changed_during_modify"));
        USimpleConstructionScript* SCS = ComponentSCS.Get();
        SCS->Modify();
        if (!ComponentContextMatches() || !NameAvailable(BP, Name) ||
            SCS->GenerateNewComponentName(ComponentClass, FName(*Name)) != FName(*Name))
            return Fail(Error, TEXT("precondition_changed_during_modify"));
        USCS_Node* Node = SCS->CreateNode(ComponentClass, FName(*Name));
        if (!ComponentContextMatches() || !IsValid(Node) || !IsValid(Node->ComponentTemplate))
            return Fail(Error, TEXT("component_create_failed_or_name_changed"));
        const TWeakObjectPtr<USCS_Node> NodeIdentity(Node);
        const TWeakObjectPtr<UActorComponent> TemplateIdentity(Node->ComponentTemplate);
        const FGuid NodeGuid = Node->VariableGuid;
        auto ComponentMatches = [&]() -> bool
        {
            return ComponentContextMatches() && NodeIdentity.IsValid() && TemplateIdentity.IsValid()
                && Node->GetClass() == USCS_Node::StaticClass() && Node->GetOuter() == SCS
                && Node->GetVariableName() == FName(*Name) && NodeGuid.IsValid() && Node->VariableGuid == NodeGuid
                && Node->ComponentClass == ComponentClass && Node->ComponentTemplate == TemplateIdentity.Get()
                && TemplateIdentity->GetClass() == ComponentClass && TemplateIdentity->GetOuter() == ComponentGeneratedClass.Get()
                && TemplateIdentity->GetFName() == FName(*(Name + USimpleConstructionScript::ComponentTemplateNameSuffix))
                && Node->AttachToName.IsNone() && Node->ParentComponentOrVariableName.IsNone()
                && Node->ParentComponentOwnerClassName.IsNone() && !Node->bIsParentComponentNative;
        };
        auto MembershipMatches = [&]() -> bool
        {
            if (!ComponentMatches()) return false;
            int32 Members = 0, Roots = 0, Names = 0, Guids = 0, Templates = 0, ChildReferences = 0;
            for (USCS_Node* Member : SCS->GetAllNodes())
            {
                if (!IsValid(Member)) return false;
                if (Member == Node) ++Members;
                if (Member->GetVariableName() == FName(*Name)) ++Names;
                if (Member->VariableGuid == NodeGuid) ++Guids;
                if (Member->ComponentTemplate == TemplateIdentity.Get()) ++Templates;
                for (USCS_Node* Child : Member->GetChildNodes()) if (Child == Node) ++ChildReferences;
            }
            for (USCS_Node* Root : SCS->GetRootNodes()) if (Root == Node) ++Roots;
            return Members == 1 && Roots == 1 && Names == 1 && Guids == 1 && Templates == 1 && ChildReferences == 0;
        };
        if (!ComponentMatches()) return Fail(Error, TEXT("component_create_failed_or_name_changed"));
        Node->SetFlags(RF_Transactional);
        SCS->AddNode(Node);
        if (!MembershipMatches()) return Fail(Error, TEXT("component_add_postcondition_failed_after_mutation"));
        FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
        if (!MembershipMatches()) return Fail(Error, TEXT("component_add_postcondition_failed_after_mutation"));
    }
    return true;
}
