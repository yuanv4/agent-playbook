#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBoolDefaultEditingTest, "UE427EditorBridge.Edit.BoolDefaultDualCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBoolDefaultEditingTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/BridgeBoolDefault_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_BoolDefault"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("BridgeBoolDefaultTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    FEdGraphPinType BoolType;
    BoolType.PinCategory = UEdGraphSchema_K2::PC_Boolean;
    if (!TestTrue(TEXT("add fixture bool"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("ProbeEnabled"), BoolType, TEXT("False")))) return false;
    auto Compile = [&]() -> bool
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("compile"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        FString Error;
        return TestTrue(TEXT("explicit compile succeeds"), ApplyBlueprintEdit(BP, Op, MakeShared<FJsonObject>(), Error));
    };
    auto CDOValue = [&]() -> bool
    {
        FBoolProperty* Property = FindFProperty<FBoolProperty>(BP->GeneratedClass, TEXT("ProbeEnabled"));
        UObject* CDO = BP->GeneratedClass->GetDefaultObject(false);
        TestNotNull(TEXT("actual bool property"), Property);
        TestNotNull(TEXT("existing CDO"), CDO);
        return Property && CDO ? Property->GetPropertyValue_InContainer(CDO) : false;
    };
    auto SetCDO = [&](bool Value)
    {
        FindFProperty<FBoolProperty>(BP->GeneratedClass, TEXT("ProbeEnabled"))->SetPropertyValue_InContainer(
            BP->GeneratedClass->GetDefaultObject(false), Value);
    };
    if (!Compile()) return false;
    TestFalse(TEXT("initial actual CDO"), CDOValue());
    auto Request = [&](bool Value) -> TSharedRef<FJsonObject>
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("stage_bool_variable_default"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("guid"), BP->NewVariables[0].VarGuid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("ProbeEnabled"));
        Op->SetStringField(TEXT("expected_type"), TEXT("bool"));
        Op->SetStringField(TEXT("expected_pending_default"), BP->NewVariables[0].DefaultValue);
        Op->SetStringField(TEXT("expected_generated_class"), BP->GeneratedClass->GetPathName());
        Op->SetBoolField(TEXT("expected_cdo_value"), CDOValue());
        Op->SetBoolField(TEXT("value"), Value);
        return Op;
    };
    auto Reject = [&](const TSharedRef<FJsonObject>& Op, const FString& ExpectedError)
    {
        const FString Pending = BP->NewVariables[0].DefaultValue;
        const bool BeforeCDO = CDOValue(), Dirty = Package->IsDirty();
        const int32 Variables = BP->NewVariables.Num(), Graphs = BP->FunctionGraphs.Num();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        TestFalse(TEXT("invalid/stale stage rejected"), ApplyBlueprintEdit(BP, Op, Result, Error));
        TestEqual(TEXT("rejection code"), Error, ExpectedError);
        TestFalse(TEXT("preflight did not mutate"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("pending preserved"), BP->NewVariables[0].DefaultValue, Pending);
        TestEqual(TEXT("CDO preserved"), CDOValue(), BeforeCDO);
        TestEqual(TEXT("dirty preserved"), Package->IsDirty(), Dirty);
        TestEqual(TEXT("variable count preserved"), BP->NewVariables.Num(), Variables);
        TestEqual(TEXT("graph count preserved"), BP->FunctionGraphs.Num(), Graphs);
    };
    Package->SetDirtyFlag(true);
    for (bool Value : { true, false })
    {
        const bool Before = CDOValue();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        if (!TestTrue(TEXT("stage succeeds"), ApplyBlueprintEdit(BP, Request(Value), Result, Error))) return false;
        TestEqual(TEXT("canonical pending"), BP->NewVariables[0].DefaultValue, FString(Value ? TEXT("True") : TEXT("False")));
        TestEqual(TEXT("stage preserves actual CDO"), CDOValue(), Before);
        TestTrue(TEXT("requires compile"), Result->GetBoolField(TEXT("requires_explicit_compile")));
        TestFalse(TEXT("not compiled"), Result->GetBoolField(TEXT("compiled")));
        TestFalse(TEXT("not saved"), Result->GetBoolField(TEXT("saved")));
        TestTrue(TEXT("changed"), Result->GetBoolField(TEXT("changed")));
        TestTrue(TEXT("boolean receipt before"), Result->HasTypedField<EJson::Boolean>(TEXT("cdo_before")));
        TestTrue(TEXT("boolean receipt after"), Result->HasTypedField<EJson::Boolean>(TEXT("cdo_after")));
        TestEqual(TEXT("receipt actual old CDO"), Result->GetBoolField(TEXT("cdo_after")), Before);
        const bool Dirty = Package->IsDirty();
        const TSharedRef<FJsonObject> Noop = MakeShared<FJsonObject>();
        TestTrue(TEXT("same pending is no-op"), ApplyBlueprintEdit(BP, Request(Value), Noop, Error));
        TestFalse(TEXT("no-op unchanged"), Noop->GetBoolField(TEXT("changed")));
        TestFalse(TEXT("no-op no mutation attempt"), Noop->GetBoolField(TEXT("mutation_attempted")));
        TestTrue(TEXT("no-op still needs compile"), Noop->GetBoolField(TEXT("requires_explicit_compile")));
        TestEqual(TEXT("no-op dirty unchanged"), Package->IsDirty(), Dirty);
        TestEqual(TEXT("no-op CDO unchanged"), CDOValue(), Before);
        if (!Compile()) return false;
        TestEqual(TEXT("compile applies actual CDO"), CDOValue(), Value);
        TestEqual(TEXT("compile consumes pending"), BP->NewVariables[0].DefaultValue, FString());
    }
    FString Error;
    const TSharedRef<FJsonObject> EqualCDO = MakeShared<FJsonObject>();
    TestTrue(TEXT("empty pending stages even when CDO equal"), ApplyBlueprintEdit(BP, Request(false), EqualCDO, Error));
    TestTrue(TEXT("empty pending not no-op"), EqualCDO->GetBoolField(TEXT("changed")));
    TestEqual(TEXT("false canonical"), BP->NewVariables[0].DefaultValue, FString(TEXT("False")));
    if (!Compile()) return false;
    for (const TCHAR* Key : { TEXT("value"), TEXT("expected_cdo_value") })
    {
        for (double Number : { 0.0, 1.0, -1.0, 0.5 })
        {
            const TSharedRef<FJsonObject> Op = Request(true);
            Op->SetNumberField(Key, Number); Reject(Op, TEXT("invalid_operation"));
        }
        for (const TCHAR* Text : { TEXT("True"), TEXT("False"), TEXT("true"), TEXT("0") })
        {
            const TSharedRef<FJsonObject> Op = Request(true);
            Op->SetStringField(Key, Text); Reject(Op, TEXT("invalid_operation"));
        }
        const TSharedRef<FJsonObject> Null = Request(true);
        Null->SetField(Key, MakeShared<FJsonValueNull>()); Reject(Null, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Array = Request(true);
        Array->SetArrayField(Key, TArray<TSharedPtr<FJsonValue>>()); Reject(Array, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Missing = Request(true);
        Missing->RemoveField(Key); Reject(Missing, TEXT("invalid_operation"));
    }
    const TSharedRef<FJsonObject> Extra = Request(true);
    Extra->SetBoolField(TEXT("extra"), true); Reject(Extra, TEXT("invalid_operation"));
    const TSharedRef<FJsonObject> WrongType = Request(true);
    WrongType->SetStringField(TEXT("expected_type"), TEXT("int")); Reject(WrongType, TEXT("invalid_operation"));
    const TSharedRef<FJsonObject> ZeroGuid = Request(true);
    ZeroGuid->SetStringField(TEXT("guid"), FGuid().ToString()); Reject(ZeroGuid, TEXT("invalid_operation"));
    for (const TCHAR* Key : { TEXT("expected_name"), TEXT("expected_generated_class"), TEXT("expected_pending_default") })
    {
        const TSharedRef<FJsonObject> Op = Request(true);
        Op->SetStringField(Key, TEXT("wrong")); Reject(Op, TEXT("precondition_mismatch"));
    }
    const TSharedRef<FJsonObject> WrongDirty = Request(true);
    WrongDirty->SetBoolField(TEXT("expected_dirty"), !Package->IsDirty()); Reject(WrongDirty, TEXT("expected_dirty_mismatch"));
    const TSharedRef<FJsonObject> WrongGuid = Request(true);
    WrongGuid->SetStringField(TEXT("guid"), FGuid::NewGuid().ToString()); Reject(WrongGuid, TEXT("precondition_mismatch"));
    const TSharedRef<FJsonObject> CDOStale = Request(true);
    SetCDO(true); Reject(CDOStale, TEXT("precondition_mismatch")); SetCDO(false);
    const TSharedRef<FJsonObject> PendingStale = Request(true);
    BP->NewVariables[0].DefaultValue = TEXT("False"); Reject(PendingStale, TEXT("precondition_mismatch"));
    BP->NewVariables[0].DefaultValue.Empty();
    const FEdGraphPinType OriginalType = BP->NewVariables[0].VarType;
    BP->NewVariables[0].VarType.bIsReference = true;
    Reject(Request(true), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.ContainerType = EPinContainerType::Array;
    Reject(Request(true), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.bIsUObjectWrapper = true;
    Reject(Request(true), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.PinCategory = UEdGraphSchema_K2::PC_Int;
    Reject(Request(true), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = OriginalType;
    const TSharedRef<FJsonObject> DuplicateRequest = Request(true);
    const FBPVariableDescription Duplicate = BP->NewVariables[0];
    BP->NewVariables.Add(Duplicate); Reject(DuplicateRequest, TEXT("precondition_mismatch")); BP->NewVariables.RemoveAt(1);
    UBlueprintGeneratedClass* Generated = CastChecked<UBlueprintGeneratedClass>(BP->GeneratedClass);
    const FGuid PropertyGuid = Generated->PropertyGuids.FindChecked(TEXT("ProbeEnabled"));
    Generated->PropertyGuids.Add(TEXT("ProbeEnabled"), FGuid::NewGuid());
    Reject(Request(true), TEXT("precondition_mismatch"));
    Generated->PropertyGuids.Remove(TEXT("ProbeEnabled"));
    Reject(Request(true), TEXT("precondition_mismatch"));
    Generated->PropertyGuids.Add(TEXT("ProbeEnabled"), PropertyGuid);
    FBoolProperty* Property = FindFProperty<FBoolProperty>(Generated, TEXT("ProbeEnabled"));
    Property->ArrayDim = 2; Reject(Request(true), TEXT("precondition_mismatch")); Property->ArrayDim = 1;
    const TSharedRef<FJsonObject> MissingClass = Request(true);
    BP->GeneratedClass = nullptr;
    const TSharedRef<FJsonObject> MissingResult = MakeShared<FJsonObject>();
    TestFalse(TEXT("missing class rejected"), ApplyBlueprintEdit(BP, MissingClass, MissingResult, Error));
    TestEqual(TEXT("missing class code"), Error, FString(TEXT("precondition_mismatch")));
    TestFalse(TEXT("missing class no mutation"), MissingResult->GetBoolField(TEXT("mutation_attempted")));
    BP->GeneratedClass = Generated;
    const TSharedRef<FJsonObject> CallbackRequest = Request(true);
    const FString PendingBeforeCallback = BP->NewVariables[0].DefaultValue;
    bool bCallbackRan = false;
    const FDelegateHandle ModifiedHandle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
    {
        if (Object != BP || bCallbackRan) return;
        bCallbackRan = true;
        BP->NewVariables.Reserve(BP->NewVariables.Max() + 32);
        SetCDO(true);
    });
    FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
    const TSharedRef<FJsonObject> CallbackResult = MakeShared<FJsonObject>();
    const bool bCallbackAccepted = ApplyBlueprintEdit(BP, CallbackRequest, CallbackResult, Error);
    FCoreUObjectDelegates::OnObjectModified.Remove(ModifiedHandle);
    TestTrue(TEXT("Modify callback executed"), bCallbackRan);
    TestFalse(TEXT("Modify conflict rejected"), bCallbackAccepted);
    TestEqual(TEXT("Modify conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
    TestTrue(TEXT("Modify attempt disclosed"), CallbackResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("Modify conflict preserves pending"), BP->NewVariables[0].DefaultValue, PendingBeforeCallback);
    TestTrue(TEXT("callback CDO not overwritten"), CDOValue());
    SetCDO(false);
    bool bPostCallbackRan = false;
    const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
    {
        if (Object != BP || bPostCallbackRan) return;
        bPostCallbackRan = true;
        BP->NewVariables.Reserve(BP->NewVariables.Max() + 32);
        BP->NewVariables[0].DefaultValue = TEXT("False");
    });
    const TSharedRef<FJsonObject> PostResult = MakeShared<FJsonObject>();
    const bool bPostAccepted = ApplyBlueprintEdit(BP, Request(true), PostResult, Error);
    FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle);
    TestTrue(TEXT("post-edit callback executed"), bPostCallbackRan);
    TestFalse(TEXT("postcondition conflict rejected"), bPostAccepted);
    TestEqual(TEXT("postcondition conflict code"), Error, FString(TEXT("postcondition_mismatch")));
    TestTrue(TEXT("postcondition mutation disclosed"), PostResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("post callback pending not overwritten"), BP->NewVariables[0].DefaultValue, FString(TEXT("False")));
    TestFalse(TEXT("post conflict CDO unchanged"), CDOValue());
    return true;
}
#endif
