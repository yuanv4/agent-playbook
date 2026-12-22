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
#include <limits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FIntDefaultEditingTest, "UE427EditorBridge.Edit.IntDefaultDualCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FIntDefaultEditingTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/BridgeIntDefault_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_IntDefault"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("BridgeIntDefaultTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    FEdGraphPinType IntType;
    IntType.PinCategory = UEdGraphSchema_K2::PC_Int;
    if (!TestTrue(TEXT("add fixture int"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("ProbeValue"), IntType, TEXT("17")))) return false;
    auto Compile = [&]() -> bool
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("compile"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        FString Error;
        return TestTrue(TEXT("explicit compile succeeds"), ApplyBlueprintEdit(BP, Op, MakeShared<FJsonObject>(), Error));
    };
    auto CDOValue = [&]() -> int32
    {
        FIntProperty* Property = FindFProperty<FIntProperty>(BP->GeneratedClass, TEXT("ProbeValue"));
        UObject* CDO = BP->GeneratedClass->GetDefaultObject(false);
        return Property && CDO ? Property->GetPropertyValue_InContainer(CDO) : 123456;
    };
    if (!Compile()) return false;
    TestEqual(TEXT("initial actual CDO"), CDOValue(), 17);
    TestEqual(TEXT("compile consumed pending"), BP->NewVariables[0].DefaultValue, FString());
    auto Request = [&](int32 Value) -> TSharedRef<FJsonObject>
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("stage_int_variable_default"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("guid"), BP->NewVariables[0].VarGuid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("ProbeValue"));
        Op->SetStringField(TEXT("expected_type"), TEXT("int"));
        Op->SetStringField(TEXT("expected_pending_default"), BP->NewVariables[0].DefaultValue);
        Op->SetStringField(TEXT("expected_generated_class"), BP->GeneratedClass->GetPathName());
        Op->SetNumberField(TEXT("expected_cdo_value"), CDOValue());
        Op->SetNumberField(TEXT("value"), Value);
        return Op;
    };
    auto Reject = [&](const TSharedRef<FJsonObject>& Op, const FString& ExpectedError)
    {
        const FString Before = BP->NewVariables[0].DefaultValue;
        const int32 BeforeCDO = CDOValue();
        const bool Dirty = Package->IsDirty();
        const int32 Variables = BP->NewVariables.Num(), Graphs = BP->FunctionGraphs.Num();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        TestFalse(TEXT("invalid/stale stage rejected"), ApplyBlueprintEdit(BP, Op, Result, Error));
        TestEqual(TEXT("rejection code"), Error, ExpectedError);
        TestFalse(TEXT("preflight did not mutate"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("pending preserved"), BP->NewVariables[0].DefaultValue, Before);
        TestEqual(TEXT("CDO preserved"), CDOValue(), BeforeCDO);
        TestEqual(TEXT("dirty preserved"), Package->IsDirty(), Dirty);
        TestEqual(TEXT("variable count preserved"), BP->NewVariables.Num(), Variables);
        TestEqual(TEXT("graph count preserved"), BP->FunctionGraphs.Num(), Graphs);
    };
    Package->SetDirtyFlag(true);
    const TSharedRef<FJsonObject> Stale = Request(42);
    for (int32 Value : { 18, MIN_int32, MAX_int32, 0, 137 })
    {
        const int32 Before = CDOValue();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        if (!TestTrue(TEXT("stage succeeds"), ApplyBlueprintEdit(BP, Request(Value), Result, Error))) return false;
        TestTrue(TEXT("requires explicit compile"), Result->GetBoolField(TEXT("requires_explicit_compile")));
        TestFalse(TEXT("stage did not compile"), Result->GetBoolField(TEXT("compiled")));
        TestEqual(TEXT("canonical pending"), BP->NewVariables[0].DefaultValue, FString::FromInt(Value));
        TestEqual(TEXT("stage preserves actual CDO"), CDOValue(), Before);
        if (!Compile()) return false;
        TestEqual(TEXT("explicit compile applies actual CDO"), CDOValue(), Value);
        TestEqual(TEXT("explicit compile consumes pending"), BP->NewVariables[0].DefaultValue, FString());
        if (Value == 18)
        {
            TestTrue(TEXT("dirty remains true across compile"), Package->IsDirty());
            Reject(Stale, TEXT("precondition_mismatch"));
        }
    }
    for (const TCHAR* Key : { TEXT("value"), TEXT("expected_cdo_value") })
    {
        for (double Invalid : { -2147483649.0, 2147483648.0, 1.5, std::numeric_limits<double>::infinity(), std::numeric_limits<double>::quiet_NaN() })
        {
            const TSharedRef<FJsonObject> Op = Request(42);
            Op->SetNumberField(Key, Invalid);
            Reject(Op, TEXT("invalid_operation"));
        }
        const TSharedRef<FJsonObject> StringOp = Request(42);
        StringOp->SetStringField(Key, TEXT("42")); Reject(StringOp, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> BoolOp = Request(42);
        BoolOp->SetBoolField(Key, true); Reject(BoolOp, TEXT("invalid_operation"));
    }
    for (const TCHAR* Key : { TEXT("expected_name"), TEXT("expected_generated_class"), TEXT("expected_pending_default") })
    {
        const TSharedRef<FJsonObject> Op = Request(42);
        Op->SetStringField(Key, TEXT("wrong")); Reject(Op, TEXT("precondition_mismatch"));
    }
    const TSharedRef<FJsonObject> WrongDirty = Request(42);
    WrongDirty->SetBoolField(TEXT("expected_dirty"), !Package->IsDirty()); Reject(WrongDirty, TEXT("expected_dirty_mismatch"));
    const TSharedRef<FJsonObject> WrongGuid = Request(42);
    WrongGuid->SetStringField(TEXT("guid"), FGuid::NewGuid().ToString()); Reject(WrongGuid, TEXT("precondition_mismatch"));
    const TSharedRef<FJsonObject> CDOStale = Request(42);
    FindFProperty<FIntProperty>(BP->GeneratedClass, TEXT("ProbeValue"))->SetPropertyValue_InContainer(BP->GeneratedClass->GetDefaultObject(false), 138);
    Reject(CDOStale, TEXT("precondition_mismatch"));
    const FEdGraphPinType OriginalType = BP->NewVariables[0].VarType;
    BP->NewVariables[0].VarType.bIsReference = true;
    Reject(Request(42), TEXT("precondition_mismatch"));
    BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.ContainerType = EPinContainerType::Array;
    Reject(Request(42), TEXT("precondition_mismatch"));
    BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.bIsUObjectWrapper = true;
    Reject(Request(42), TEXT("precondition_mismatch"));
    BP->NewVariables[0].VarType = OriginalType;
    BP->NewVariables[0].VarType.PinCategory = UEdGraphSchema_K2::PC_Int64;
    Reject(Request(42), TEXT("precondition_mismatch"));
    BP->NewVariables[0].VarType = OriginalType;
    const TSharedRef<FJsonObject> DuplicateRequest = Request(42);
    const FBPVariableDescription Duplicate = BP->NewVariables[0];
    BP->NewVariables.Add(Duplicate);
    Reject(DuplicateRequest, TEXT("precondition_mismatch"));
    BP->NewVariables.RemoveAt(1);
    UBlueprintGeneratedClass* Generated = CastChecked<UBlueprintGeneratedClass>(BP->GeneratedClass);
    const FGuid PropertyGuid = Generated->PropertyGuids.FindChecked(TEXT("ProbeValue"));
    Generated->PropertyGuids.Add(TEXT("ProbeValue"), FGuid::NewGuid());
    Reject(Request(42), TEXT("precondition_mismatch"));
    Generated->PropertyGuids.Add(TEXT("ProbeValue"), PropertyGuid);
    const TSharedRef<FJsonObject> MissingClass = Request(42);
    BP->GeneratedClass = nullptr;
    FString Error;
    const TSharedRef<FJsonObject> MissingResult = MakeShared<FJsonObject>();
    TestFalse(TEXT("missing class rejected without creating CDO"), ApplyBlueprintEdit(BP, MissingClass, MissingResult, Error));
    TestEqual(TEXT("missing class precondition"), Error, FString(TEXT("precondition_mismatch")));
    TestFalse(TEXT("missing class did not mutate"), MissingResult->GetBoolField(TEXT("mutation_attempted")));
    BP->GeneratedClass = Generated;
    const TSharedRef<FJsonObject> CallbackRequest = Request(42);
    const FString PendingBeforeCallback = BP->NewVariables[0].DefaultValue;
    bool bCallbackRan = false;
    const FDelegateHandle ModifiedHandle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
    {
        if (Object != BP || bCallbackRan) return;
        bCallbackRan = true;
        // Force array relocation and change the effective default during Modify.
        BP->NewVariables.Reserve(BP->NewVariables.Max() + 32);
        FindFProperty<FIntProperty>(BP->GeneratedClass, TEXT("ProbeValue"))->SetPropertyValue_InContainer(
            BP->GeneratedClass->GetDefaultObject(false), 139);
    });
    // Setup edited this same fixture earlier in this frame. Remove only its
    // dedup entry so this synchronous test exercises a fresh Modify broadcast.
    FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
    const TSharedRef<FJsonObject> CallbackResult = MakeShared<FJsonObject>();
    const bool bCallbackAccepted = ApplyBlueprintEdit(BP, CallbackRequest, CallbackResult, Error);
    FCoreUObjectDelegates::OnObjectModified.Remove(ModifiedHandle);
    TestTrue(TEXT("Modify callback actually executed"), bCallbackRan);
    TestFalse(TEXT("callback invalidated CAS rejects stage"), bCallbackAccepted);
    TestEqual(TEXT("callback conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
    TestTrue(TEXT("Modify attempt is disclosed"), CallbackResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("callback conflict leaves pending untouched"), BP->NewVariables[0].DefaultValue, PendingBeforeCallback);
    TestEqual(TEXT("callback CDO change not overwritten"), CDOValue(), 139);
    return true;
}
#endif
