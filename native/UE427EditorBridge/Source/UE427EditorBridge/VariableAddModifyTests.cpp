#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableAddModifyTest, "UE427EditorBridge.Blueprint.VariableAddModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableAddModifyTest::RunTest(const FString&)
{
    // Positive control, post-skeleton-compile name change, then type change.
    for (int32 Mode = 0; Mode < 3; ++Mode)
    {
        const FString Label = FString::Printf(TEXT("variable add case %d: "), Mode);
        UPackage* Package = CreatePackage(*(TEXT("/Temp/VariableAddModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_VariableAddModify"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        if (!TestEqual(Label + TEXT("fixture has no authored variables"), BP->NewVariables.Num(), 0)) return false;

        FEdGraphPinType IntType;
        IntType.PinCategory = UEdGraphSchema_K2::PC_Int;
        FEdGraphPinType BoolType;
        BoolType.PinCategory = UEdGraphSchema_K2::PC_Boolean;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("add_variable"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedValue"));
        Op->SetStringField(TEXT("type"), TEXT("int"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        bool Fired = false;
        bool AttemptVisibleAtNotification = false;
        FGuid CallbackGuid;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Mode == 0 || Object != BP || Fired || BP->bBeingCompiled || BP->NewVariables.Num() != 1) return;
            FBPVariableDescription& Variable = BP->NewVariables[0];
            if (Variable.VarName != FName(TEXT("RequestedValue")) || !Variable.VarGuid.IsValid() || !(Variable.VarType == IntType)) return;
            // UE4.27 AddMemberVariable inserts the description before calling
            // MarkBlueprintAsStructurallyModified. The property notification in
            // MarkBlueprintAsModified follows synchronous skeleton compilation.
            // Require the compiled int too, so no earlier notification mutates it.
            if (!BP->SkeletonGeneratedClass || !FindFProperty<FIntProperty>(BP->SkeletonGeneratedClass, TEXT("RequestedValue"))) return;
            FKismetNameValidator Validator(BP);
            if (Validator.IsValid(FString(TEXT("CallbackValue"))) != EValidatorResult::Ok) return;
            Fired = true;
            CallbackGuid = Variable.VarGuid;
            bool Attempt = false;
            AttemptVisibleAtNotification = Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt;
            // Only edit this description in place. No helper, array mutation,
            // recursive notification, compile, or modification-suppression reset.
            if (Mode == 1) Variable.VarName = TEXT("CallbackValue");
            else Variable.VarType = BoolType;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(Handle); };

        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        bool Attempt = false;
        TestTrue(Label + TEXT("attempt disclosed after call"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        if (!TestEqual(Label + TEXT("exactly one authored variable remains"), BP->NewVariables.Num(), 1)) continue;
        const FBPVariableDescription& Added = BP->NewVariables[0];
        TestTrue(Label + TEXT("added Guid is valid"), Added.VarGuid.IsValid());
        // UE4.27 FEdGraphPinType::operator== omits bIsUObjectWrapper.
        TestFalse(Label + TEXT("scalar type has no UObject wrapper"), bool(Added.VarType.bIsUObjectWrapper));
        if (Mode == 0)
        {
            TestTrue(Label + TEXT("normal int add accepted"), Accepted);
            TestEqual(Label + TEXT("normal add has no error"), Error, FString());
            TestFalse(Label + TEXT("positive control has no callback mutation"), Fired);
            TestEqual(Label + TEXT("literal requested name"), Added.VarName.ToString(), FString(TEXT("RequestedValue")));
            TestTrue(Label + TEXT("complete requested int type"), Added.VarType == IntType);
        }
        else
        {
            TestTrue(Label + TEXT("post-compile property callback fired"), Fired);
            TestTrue(Label + TEXT("attempt visible at property notification"), AttemptVisibleAtNotification);
            TestFalse(Label + TEXT("post-helper conflict rejected"), Accepted);
            TestEqual(Label + TEXT("precise post-helper conflict error"), Error, FString(TEXT("variable_add_postcondition_failed_after_mutation")));
            TestTrue(Label + TEXT("callback captured valid new Guid"), CallbackGuid.IsValid());
            TestTrue(Label + TEXT("unique new variable identity retained"), Added.VarGuid == CallbackGuid);
            TestEqual(Label + TEXT("callback name retained"), Added.VarName.ToString(), FString(Mode == 1 ? TEXT("CallbackValue") : TEXT("RequestedValue")));
            TestTrue(Label + TEXT("complete callback type retained"), Added.VarType == (Mode == 2 ? BoolType : IntType));
        }
    }
    struct FScalarCase { const TCHAR* WireType; FName Category; };
    const FScalarCase Scalars[] = {
        { TEXT("bool"), UEdGraphSchema_K2::PC_Boolean },
        { TEXT("int"), UEdGraphSchema_K2::PC_Int },
        { TEXT("int64"), UEdGraphSchema_K2::PC_Int64 },
        { TEXT("float"), UEdGraphSchema_K2::PC_Float },
        { TEXT("name"), UEdGraphSchema_K2::PC_Name },
        { TEXT("string"), UEdGraphSchema_K2::PC_String },
        { TEXT("text"), UEdGraphSchema_K2::PC_Text }
    };
    for (const FScalarCase& Scalar : Scalars)
    {
        const FString Label = FString(Scalar.WireType) + TEXT(" scalar add: ");
        UPackage* Package = CreatePackage(*(TEXT("/Temp/VariableAddScalar_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_VariableAddScalar"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        if (!TestEqual(Label + TEXT("fixture has no authored variables"), BP->NewVariables.Num(), 0)) return false;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("add_variable"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedValue"));
        Op->SetStringField(TEXT("type"), Scalar.WireType);
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        TestTrue(Label + TEXT("accepted"), ApplyBlueprintEdit(BP, Op, Result, Error));
        TestEqual(Label + TEXT("no error"), Error, FString());
        bool Attempt = false;
        TestTrue(Label + TEXT("attempt disclosed"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        if (!TestEqual(Label + TEXT("unique authored variable"), BP->NewVariables.Num(), 1)) continue;
        const FBPVariableDescription& Added = BP->NewVariables[0];
        FEdGraphPinType ExpectedType;
        ExpectedType.PinCategory = Scalar.Category;
        TestTrue(Label + TEXT("valid Guid"), Added.VarGuid.IsValid());
        TestEqual(Label + TEXT("requested name"), Added.VarName.ToString(), FString(TEXT("RequestedValue")));
        TestTrue(Label + TEXT("complete scalar type"), Added.VarType == ExpectedType);
        TestFalse(Label + TEXT("no UObject wrapper"), bool(Added.VarType.bIsUObjectWrapper));
        TestEqual(Label + TEXT("empty authored default"), Added.DefaultValue, FString());
    }

    // Keep the count unchanged while replacing an old identity after compilation.
    // The positive control proves additions to a nonempty Blueprint remain valid.
    for (int32 Mode = 0; Mode < 2; ++Mode)
    {
        const FString Label = FString::Printf(TEXT("existing variable case %d: "), Mode);
        UPackage* Package = CreatePackage(*(TEXT("/Temp/VariableAddExisting_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_VariableAddExisting"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        FEdGraphPinType IntType;
        IntType.PinCategory = UEdGraphSchema_K2::PC_Int;
        // Fixture setup completes before the delegate is registered.
        if (!TestTrue(Label + TEXT("fixture old variable added"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("ExistingValue"), IntType, TEXT("17"))) ||
            !TestEqual(Label + TEXT("fixture has exactly one variable"), BP->NewVariables.Num(), 1)) return false;
        const FGuid OriginalGuid = BP->NewVariables[0].VarGuid;
        const FGuid ReplacementGuid = FGuid::NewGuid();
        if (!TestTrue(Label + TEXT("old and replacement identities valid and distinct"),
            OriginalGuid.IsValid() && ReplacementGuid.IsValid() && OriginalGuid != ReplacementGuid)) return false;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("add_variable"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedValue"));
        Op->SetStringField(TEXT("type"), TEXT("int"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        bool Fired = false;
        bool AttemptVisibleAtNotification = false;
        FGuid AddedGuidAtNotification;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Mode == 0 || Object != BP || Fired || BP->bBeingCompiled || BP->NewVariables.Num() != 2) return;
            if (!BP->SkeletonGeneratedClass || !FindFProperty<FIntProperty>(BP->SkeletonGeneratedClass, TEXT("RequestedValue"))) return;
            FBPVariableDescription* Old = BP->NewVariables.FindByPredicate([&](const FBPVariableDescription& V) { return V.VarGuid == OriginalGuid; });
            const FBPVariableDescription* Added = BP->NewVariables.FindByPredicate([](const FBPVariableDescription& V) { return V.VarName == FName(TEXT("RequestedValue")); });
            if (!Old || !Added || Old == Added || !Added->VarGuid.IsValid() || Added->VarGuid == ReplacementGuid ||
                Old->VarName != FName(TEXT("ExistingValue")) || !(Added->VarType == IntType)) return;
            Fired = true;
            AddedGuidAtNotification = Added->VarGuid;
            bool Attempt = false;
            AttemptVisibleAtNotification = Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt;
            // No helper or array mutation: preserve both descriptions and count.
            Old->VarGuid = ReplacementGuid;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(Handle); };
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        bool Attempt = false;
        TestTrue(Label + TEXT("attempt disclosed"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        if (!TestEqual(Label + TEXT("exactly two variables retained"), BP->NewVariables.Num(), 2)) continue;
        const FBPVariableDescription* Old = BP->NewVariables.FindByPredicate([](const FBPVariableDescription& V) { return V.VarName == FName(TEXT("ExistingValue")); });
        const FBPVariableDescription* Added = BP->NewVariables.FindByPredicate([](const FBPVariableDescription& V) { return V.VarName == FName(TEXT("RequestedValue")); });
        if (!TestNotNull(Label + TEXT("old named member retained"), Old) || !TestNotNull(Label + TEXT("new named member retained"), Added)) continue;
        TestTrue(Label + TEXT("old full type retained"), Old->VarType == IntType);
        TestFalse(Label + TEXT("old type has no wrapper"), bool(Old->VarType.bIsUObjectWrapper));
        TestEqual(Label + TEXT("old default retained"), Old->DefaultValue, FString(TEXT("17")));
        TestTrue(Label + TEXT("new full type retained"), Added->VarType == IntType);
        TestFalse(Label + TEXT("new type has no wrapper"), bool(Added->VarType.bIsUObjectWrapper));
        TestEqual(Label + TEXT("new default remains empty"), Added->DefaultValue, FString());
        TestTrue(Label + TEXT("new Guid valid and distinct from old identities"),
            Added->VarGuid.IsValid() && Added->VarGuid != OriginalGuid && Added->VarGuid != ReplacementGuid);
        if (Mode == 0)
        {
            TestTrue(Label + TEXT("normal addition accepted"), Accepted);
            TestEqual(Label + TEXT("normal addition has no error"), Error, FString());
            TestFalse(Label + TEXT("positive control has no mutation callback"), Fired);
            TestTrue(Label + TEXT("original old Guid retained"), Old->VarGuid == OriginalGuid);
        }
        else
        {
            TestTrue(Label + TEXT("post-compile identity callback fired"), Fired);
            TestTrue(Label + TEXT("attempt visible in callback"), AttemptVisibleAtNotification);
            TestFalse(Label + TEXT("same-count identity replacement rejected"), Accepted);
            TestEqual(Label + TEXT("precise identity conflict error"), Error, FString(TEXT("variable_add_postcondition_failed_after_mutation")));
            TestTrue(Label + TEXT("callback replacement Guid retained"), Old->VarGuid == ReplacementGuid);
            TestTrue(Label + TEXT("new identity retained"), AddedGuidAtNotification.IsValid() && Added->VarGuid == AddedGuidAtNotification);
            TestFalse(Label + TEXT("original old Guid absent"), BP->NewVariables.ContainsByPredicate([&](const FBPVariableDescription& V) { return V.VarGuid == OriginalGuid; }));
        }
    }
    return true;
}
#endif
