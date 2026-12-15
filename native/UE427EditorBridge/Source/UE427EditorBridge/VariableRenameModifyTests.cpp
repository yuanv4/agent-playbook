#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "KismetCompiler.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableRenameModifyTest, "UE427EditorBridge.Blueprint.VariableRenameModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableRenameModifyTest::RunTest(const FString&)
{
    for (int32 Mode = 0; Mode < 11; ++Mode)
    {
        UPackage* Package = CreatePackage(*(TEXT("/Temp/VariableRenameModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_VariableRenameModify"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableRenameModifyTest"));
        if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        FEdGraphPinType Type; Type.PinCategory = UEdGraphSchema_K2::PC_Int;
        if (!TestTrue(TEXT("fixture own int added"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("OriginalValue"), Type, TEXT("17")))) return false;
        FCompilerResultsLog Log;
        FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::None, &Log);
        if (!TestEqual(TEXT("fixture compiles"), Log.NumErrors, 0)) return false;
        const int32 Index = FBlueprintEditorUtils::FindNewVariableIndex(BP, TEXT("OriginalValue"));
        if (!TestTrue(TEXT("fixture own int found"), Index != INDEX_NONE)) return false;
        const FGuid Guid = BP->NewVariables[Index].VarGuid;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("rename_variable"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("guid"), Guid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("OriginalValue"));
        Op->SetStringField(TEXT("expected_type"), TEXT("int"));
        Op->SetStringField(TEXT("expected_default"), BP->NewVariables[Index].DefaultValue);
        Op->SetStringField(TEXT("new_name"), TEXT("RequestedValue"));
        if (Mode == 8) Op->SetStringField(TEXT("expected_default"), TEXT("stale"));
        if (Mode == 9) Op->SetBoolField(TEXT("expected_dirty"), !Package->IsDirty());
        const FGuid ChangedGuid = FGuid::NewGuid();
        bool Fired = false;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Mode == 0 || Mode >= 8 || Object != BP || Fired) return;
            Fired = true;
            if (Mode == 2) { BP->NewVariables.Reserve(BP->NewVariables.Max() + 32); return; }
            if (Mode == 6)
            {
                FBPVariableDescription Rival; Rival.VarName = TEXT("RequestedValue"); Rival.VarGuid = ChangedGuid; Rival.VarType = Type;
                BP->NewVariables.Add(Rival); return;
            }
            for (FBPVariableDescription& Variable : BP->NewVariables)
                if (Variable.VarGuid == Guid)
                {
                    if (Mode == 1) Variable.DefaultValue = TEXT("731");
                    if (Mode == 3) Variable.VarName = TEXT("CallbackValue");
                    if (Mode == 4) Variable.VarGuid = ChangedGuid;
                    if (Mode == 5) Variable.VarType.bIsWeakPointer = true;
                    if (Mode == 7) Variable.VarType.bIsUObjectWrapper = true;
                }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Mode != 10 || Object != BP || Fired) return;
            Fired = true;
            // The engine helper still holds a description reference: change in place only.
            for (FBPVariableDescription& Variable : BP->NewVariables)
                if (Variable.VarGuid == Guid) Variable.VarName = TEXT("CallbackValue");
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        // Enable the outer tool notification only; never clear suppression inside a callback.
        FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        const FBPVariableDescription* Found = BP->NewVariables.FindByPredicate([&](const FBPVariableDescription& Variable) { return Variable.VarGuid == (Mode == 4 ? ChangedGuid : Guid); });
        if (!TestNotNull(TEXT("original GUID remains"), Found)) return false;
        if (Mode == 8 || Mode == 9)
        {
            TestFalse(TEXT("initial conflict rejected"), Accepted);
            TestFalse(TEXT("initial conflict no attempt"), Result->GetBoolField(TEXT("mutation_attempted")));
            TestEqual(TEXT("initial name untouched"), Found->VarName.ToString(), FString(TEXT("OriginalValue")));
            continue;
        }
        if (Mode == 0 || Mode == 2)
        {
            if (Mode == 2) TestTrue(TEXT("reserve-only callback fired"), Fired);
            TestTrue(TEXT("normal rename accepted"), Accepted);
            TestEqual(TEXT("normal literal name"), Found->VarName.ToString(), FString(TEXT("RequestedValue")));
            TestTrue(TEXT("normal attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        }
        else
        {
            TestTrue(TEXT("default callback fired"), Fired);
            TestFalse(TEXT("default conflict rejected"), Accepted);
            TestTrue(TEXT("default conflict attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
            TestTrue(TEXT("default conflict error reported"), !Error.IsEmpty());
            TestEqual(TEXT("precise conflict error"), Error, FString(Mode == 10 ? TEXT("rename_postcondition_failed_after_mutation") : TEXT("precondition_changed_during_modify")));
            if (Mode == 1) TestEqual(TEXT("callback pending preserved"), Found->DefaultValue, FString(TEXT("731")));
            if (Mode == 4) TestTrue(TEXT("callback guid preserved"), Found->VarGuid == ChangedGuid);
            if (Mode == 5) TestTrue(TEXT("callback hidden type preserved"), bool(Found->VarType.bIsWeakPointer));
            if (Mode == 7) TestTrue(TEXT("callback wrapper preserved"), bool(Found->VarType.bIsUObjectWrapper));
            if (Mode == 6) TestTrue(TEXT("callback competing name retained"), BP->NewVariables.ContainsByPredicate([&](const FBPVariableDescription& V) { return V.VarGuid == ChangedGuid && V.VarName == FName(TEXT("RequestedValue")); }));
            TestEqual(TEXT("callback or original name preserved"), Found->VarName.ToString(), FString((Mode == 3 || Mode == 10) ? TEXT("CallbackValue") : TEXT("OriginalValue")));
        }
    }
    return true;
}
#endif
