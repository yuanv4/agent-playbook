#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/DefaultValueHelper.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UObject/UObjectGlobals.h"
#include <cmath>
#include <limits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FFloatDefaultEditingTest, "UE427EditorBridge.Edit.FloatDefaultDualCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FFloatDefaultEditingTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/BridgeFloatDefault_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_FloatDefault"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("BridgeFloatDefaultTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    FEdGraphPinType FloatType;
    FloatType.PinCategory = UEdGraphSchema_K2::PC_Float;
    if (!TestTrue(TEXT("add float"), FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("ProbeFloat"), FloatType, TEXT("0.0")))) return false;
    auto Compile = [&]() -> bool
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("compile"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        FString Error;
        return TestTrue(TEXT("explicit compile"), ApplyBlueprintEdit(BP, Op, MakeShared<FJsonObject>(), Error));
    };
    if (!Compile()) return false;
    auto CDOValue = [&]() -> double
    {
        return static_cast<double>(FindFProperty<FFloatProperty>(BP->GeneratedClass, TEXT("ProbeFloat"))->GetPropertyValue_InContainer(BP->GeneratedClass->GetDefaultObject(false)));
    };
    auto SetCDO = [&](float Value)
    {
        FindFProperty<FFloatProperty>(BP->GeneratedClass, TEXT("ProbeFloat"))->SetPropertyValue_InContainer(BP->GeneratedClass->GetDefaultObject(false), Value);
    };
    auto Request = [&](double Value) -> TSharedRef<FJsonObject>
    {
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("stage_float_variable_default"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("guid"), BP->NewVariables[0].VarGuid.ToString());
        Op->SetStringField(TEXT("expected_name"), TEXT("ProbeFloat"));
        Op->SetStringField(TEXT("expected_type"), TEXT("float"));
        Op->SetStringField(TEXT("expected_pending_default"), BP->NewVariables[0].DefaultValue);
        Op->SetStringField(TEXT("expected_generated_class"), BP->GeneratedClass->GetPathName());
        Op->SetNumberField(TEXT("expected_cdo_value"), CDOValue());
        Op->SetNumberField(TEXT("value"), Value);
        return Op;
    };
    auto Reject = [&](const TSharedRef<FJsonObject>& Op, const FString& Code)
    {
        const FString Pending = BP->NewVariables[0].DefaultValue;
        const double Before = CDOValue();
        const bool Dirty = Package->IsDirty();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        TestFalse(TEXT("reject"), ApplyBlueprintEdit(BP, Op, Result, Error));
        TestEqual(TEXT("code"), Error, Code);
        TestFalse(TEXT("preflight no mutation"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("pending preserved"), BP->NewVariables[0].DefaultValue, Pending);
        TestEqual(TEXT("CDO preserved"), CDOValue(), Before);
        TestEqual(TEXT("dirty preserved"), Package->IsDirty(), Dirty);
    };
    // Literal binary32-promoted oracles, not results computed using the implementation.
    struct FCase { double Input; double Target; const TCHAR* Pending; };
    const FCase Cases[] = {
        {0.1, 0.10000000149011612, TEXT("0.100000001")},
        {0.10000000894069672, 0.10000000894069672, TEXT("0.100000009")},
        {-2.5, -2.5, TEXT("-2.5")},
        {1e-20, 9.9999996826552254e-21, TEXT("9.99999968e-21")},
        {1.4012984643248171e-45, 1.4012984643248171e-45, TEXT("1.40129846e-45")},
        {3.4028234663852886e38, 3.4028234663852886e38, TEXT("3.40282347e+38")},
        {-3.4028234663852886e38, -3.4028234663852886e38, TEXT("-3.40282347e+38")},
        {-0.0, 0.0, TEXT("0.0")}, {0.0, 0.0, TEXT("0.0")}
    };
    for (const FCase& Case : Cases)
    {
        const double Before = CDOValue();
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        FString Error;
        if (!TestTrue(TEXT("stage numerical case"), ApplyBlueprintEdit(BP, Request(Case.Input), Result, Error))) return false;
        TestEqual(TEXT("canonical text"), BP->NewVariables[0].DefaultValue, FString(Case.Pending));
        TestEqual(TEXT("rounded target"), Result->GetNumberField(TEXT("target_value")), Case.Target);
        TestEqual(TEXT("stage retains actual CDO"), CDOValue(), Before);
        TestEqual(TEXT("receipt old CDO"), Result->GetNumberField(TEXT("cdo_after")), Before);
        TestTrue(TEXT("explicit compile required"), Result->GetBoolField(TEXT("requires_explicit_compile")));
        TestFalse(TEXT("not compiled"), Result->GetBoolField(TEXT("compiled")));
        TestFalse(TEXT("not saved"), Result->GetBoolField(TEXT("saved")));
        float Parsed = 0;
        TestTrue(TEXT("actual ParseFloat"), FDefaultValueHelper::ParseFloat(BP->NewVariables[0].DefaultValue, Parsed));
        TestTrue(TEXT("parser exact promoted target incl nonzero subnormal"), static_cast<double>(Parsed) == Case.Target && (Case.Target == 0.0 || static_cast<double>(Parsed) != 0.0));
        const TSharedRef<FJsonObject> Noop = MakeShared<FJsonObject>();
        TestTrue(TEXT("repeat stage"), ApplyBlueprintEdit(BP, Request(Case.Input), Noop, Error));
        TestFalse(TEXT("same pending no-op"), Noop->GetBoolField(TEXT("changed")));
        TestFalse(TEXT("no-op no mutation"), Noop->GetBoolField(TEXT("mutation_attempted")));
        if (!Compile()) return false;
        TestTrue(TEXT("compile actual CDO exact incl nonzero subnormal"), CDOValue() == Case.Target && (Case.Target == 0.0 || CDOValue() != 0.0));
        TestEqual(TEXT("compile consumed pending"), BP->NewVariables[0].DefaultValue, FString());
        if (Case.Input == 0.1)
        {
            const float Actual = FindFProperty<FFloatProperty>(BP->GeneratedClass, TEXT("ProbeFloat"))->GetPropertyValue_InContainer(BP->GeneratedClass->GetDefaultObject(false));
            uint32 Bits = 0; FMemory::Memcpy(&Bits, &Actual, sizeof(Bits));
            TestEqual(TEXT("0.1 binary32 independent oracle"), Bits, static_cast<uint32>(0x3dcccccd));
            const TSharedRef<FJsonObject> RoundedExpected = Request(1.0);
            RoundedExpected->SetNumberField(TEXT("expected_cdo_value"), 0.1); Reject(RoundedExpected, TEXT("invalid_operation"));
        }
    }
    // Both signs of zero compare numerically; negative-zero CDO is not rejected.
    SetCDO(-0.0f);
    const TSharedRef<FJsonObject> Zero = Request(-0.0);
    Zero->SetNumberField(TEXT("expected_cdo_value"), 0.0);
    FString Error;
    TestTrue(TEXT("negative-zero CDO accepts positive-zero snapshot"), ApplyBlueprintEdit(BP, Zero, MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("zero canonical"), BP->NewVariables[0].DefaultValue, FString(TEXT("0.0")));
    if (!Compile()) return false;
    for (const TCHAR* Key : { TEXT("value"), TEXT("expected_cdo_value") })
    {
        // Above FLT_MAX but rounds to FLT_MAX: rejection must precede the cast.
        for (double Invalid : {3.4028234663852890e38, -3.4028234663852890e38, 1e300, 1e-300,
            std::numeric_limits<double>::infinity(), -std::numeric_limits<double>::infinity(), std::numeric_limits<double>::quiet_NaN()})
        {
            const TSharedRef<FJsonObject> Op = Request(1.0);
            Op->SetNumberField(Key, Invalid); Reject(Op, TEXT("invalid_operation"));
        }
        const TSharedRef<FJsonObject> String = Request(1.0); String->SetStringField(Key, TEXT("0.1")); Reject(String, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Bool = Request(1.0); Bool->SetBoolField(Key, true); Reject(Bool, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Null = Request(1.0); Null->SetField(Key, MakeShared<FJsonValueNull>()); Reject(Null, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Array = Request(1.0); Array->SetArrayField(Key, TArray<TSharedPtr<FJsonValue>>()); Reject(Array, TEXT("invalid_operation"));
        const TSharedRef<FJsonObject> Missing = Request(1.0); Missing->RemoveField(Key); Reject(Missing, TEXT("invalid_operation"));
    }
    const TSharedRef<FJsonObject> Extra = Request(1.0); Extra->SetBoolField(TEXT("extra"), false); Reject(Extra, TEXT("invalid_operation"));
    for (const TCHAR* Key : { TEXT("expected_name"), TEXT("expected_generated_class"), TEXT("expected_pending_default") })
    {
        const TSharedRef<FJsonObject> Op = Request(1.0); Op->SetStringField(Key, TEXT("stale")); Reject(Op, TEXT("precondition_mismatch"));
    }
    const TSharedRef<FJsonObject> Guid = Request(1.0); Guid->SetStringField(TEXT("guid"), FGuid::NewGuid().ToString()); Reject(Guid, TEXT("precondition_mismatch"));
    const TSharedRef<FJsonObject> Dirty = Request(1.0); Dirty->SetBoolField(TEXT("expected_dirty"), !Package->IsDirty()); Reject(Dirty, TEXT("expected_dirty_mismatch"));
    const TSharedRef<FJsonObject> Type = Request(1.0); Type->SetStringField(TEXT("expected_type"), TEXT("double")); Reject(Type, TEXT("invalid_operation"));
    const TSharedRef<FJsonObject> Stale = Request(1.0);
    SetCDO(0.10000000894069672f); Reject(Stale, TEXT("precondition_mismatch"));
    const TSharedRef<FJsonObject> Adjacent = Request(1.0);
    Adjacent->SetNumberField(TEXT("expected_cdo_value"), 0.10000000149011612); Reject(Adjacent, TEXT("precondition_mismatch"));
    SetCDO(0.0f);
    const FEdGraphPinType Original = BP->NewVariables[0].VarType;
    BP->NewVariables[0].VarType.ContainerType = EPinContainerType::Array; Reject(Request(1.0), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = Original;
    BP->NewVariables[0].VarType.PinCategory = UEdGraphSchema_K2::PC_Boolean; Reject(Request(1.0), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = Original;
    BP->NewVariables[0].VarType.bIsReference = true; Reject(Request(1.0), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = Original;
    BP->NewVariables[0].VarType.bIsUObjectWrapper = true; Reject(Request(1.0), TEXT("precondition_mismatch")); BP->NewVariables[0].VarType = Original;
    const TSharedRef<FJsonObject> PendingStale = Request(1.0);
    BP->NewVariables[0].DefaultValue = TEXT("0.0"); Reject(PendingStale, TEXT("precondition_mismatch")); BP->NewVariables[0].DefaultValue.Empty();
    for (float InvalidCDO : { std::numeric_limits<float>::infinity(), std::numeric_limits<float>::quiet_NaN() })
    {
        const TSharedRef<FJsonObject> Op = Request(1.0);
        SetCDO(InvalidCDO);
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        TestFalse(TEXT("nonfinite actual CDO rejects finite snapshot"), ApplyBlueprintEdit(BP, Op, Result, Error));
        TestEqual(TEXT("nonfinite actual CDO code"), Error, FString(TEXT("precondition_mismatch")));
        TestFalse(TEXT("nonfinite actual no mutation"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestEqual(TEXT("nonfinite actual pending untouched"), BP->NewVariables[0].DefaultValue, FString());
        SetCDO(0.0f);
    }
    bool bModified = false;
    const TSharedRef<FJsonObject> Callback = Request(1.0);
    const FDelegateHandle ModifiedHandle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
    {
        if (Object != BP || bModified) return;
        bModified = true;
        BP->NewVariables.Reserve(BP->NewVariables.Max() + 32);
        SetCDO(2.0f);
    });
    FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(BP);
    const TSharedRef<FJsonObject> ModifiedResult = MakeShared<FJsonObject>();
    const bool bAccepted = ApplyBlueprintEdit(BP, Callback, ModifiedResult, Error);
    FCoreUObjectDelegates::OnObjectModified.Remove(ModifiedHandle);
    TestTrue(TEXT("Modify callback ran"), bModified);
    TestFalse(TEXT("Modify conflict rejected"), bAccepted);
    TestEqual(TEXT("Modify conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
    TestTrue(TEXT("Modify attempt disclosed"), ModifiedResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("callback CDO retained"), CDOValue(), 2.0);
    TestEqual(TEXT("no pending write after Modify conflict"), BP->NewVariables[0].DefaultValue, FString());
    bool bPost = false;
    const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
    {
        if (Object != BP || bPost) return;
        bPost = true;
        BP->NewVariables.Reserve(BP->NewVariables.Max() + 32);
        BP->NewVariables[0].DefaultValue = TEXT("3.0");
    });
    const TSharedRef<FJsonObject> PostResult = MakeShared<FJsonObject>();
    const bool bPostAccepted = ApplyBlueprintEdit(BP, Request(1.0), PostResult, Error);
    FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle);
    TestTrue(TEXT("post callback ran"), bPost);
    TestFalse(TEXT("post conflict rejected"), bPostAccepted);
    TestEqual(TEXT("post conflict code"), Error, FString(TEXT("postcondition_mismatch")));
    TestTrue(TEXT("post attempt disclosed"), PostResult->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("post pending retained"), BP->NewVariables[0].DefaultValue, FString(TEXT("3.0")));
    TestEqual(TEXT("post CDO unchanged"), CDOValue(), 2.0);
    return true;
}
#endif
