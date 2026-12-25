#if WITH_DEV_AUTOMATION_TESTS
#include "../BlueprintBatchInternal.h"
#include "EdGraph/EdGraph.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "K2Node_CallFunction.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FCallTargetIdentityTest, "UE427EditorBridge.Graph.CallTargetIdentity",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FCallTargetIdentityTest::RunTest(const FString&)
{
    using namespace BlueprintBatchImplementation;
    UPackage* Package = CreatePackage(*(TEXT("/Temp/CallTarget_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_CallTarget"),
        BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("CallTargetIdentityTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };

    FBatchContext Context;
    Context.AssetPath = BP->GetPathName();
    Context.Original = BP;
    FOperationResult Caller, Callee;
    FString Error;
    if (!TestTrue(TEXT("create caller"), AddFunction(Context, { TEXT("BridgeCaller") }, Caller, Error))
        || !TestTrue(TEXT("create callee"), AddFunction(Context, { TEXT("BridgeCallee") }, Callee, Error))) return false;
    FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::SkipSave);
    FAddBatchCall Call;
    Call.Graph.Kind = Call.LocalFunction.Kind = FBatchSelector::EKind::Guid;
    Call.Graph.Value = Caller.Identity;
    Call.LocalFunction.Value = Callee.Identity;
    UEdGraph* Target = Graph(Context, Call.Graph);
    UEdGraph* Source = Graph(Context, Call.LocalFunction);
    if (!TestTrue(TEXT("distinct function graphs"), Target && Source && Target != Source)) return false;
    const FGuid SourceGuid = Source->GraphGuid;
    const FGuid TargetGuid = Target->GraphGuid;
    const auto RejectBeforeMutation = [&](const TCHAR* Label, const TCHAR* Code)
    {
        FOperationResult Result;
        FString Failure;
        TestFalse(Label, AddCall(Context, Call, Result, Failure));
        TestEqual(Label, Failure, FString(Code));
        TestFalse(TEXT("no mutation on identity conflict"), Result.bMutationAttempted);
    };

    UEdGraph* Other = NewObject<UEdGraph>(Target, Source->GetFName());
    BP->FunctionGraphs.Add(Other);
    Other->GraphGuid = SourceGuid;
    RejectBeforeMutation(TEXT("duplicate callee GUID"), TEXT("function_not_callable_in_graph"));
    Other->GraphGuid = TargetGuid;
    RejectBeforeMutation(TEXT("duplicate caller GUID"), TEXT("selector_not_unique_or_missing"));
    Other->GraphGuid = FGuid::NewGuid();
    Call.LocalFunction.Kind = FBatchSelector::EKind::Name;
    Call.LocalFunction.Value = Source->GetName();
    RejectBeforeMutation(TEXT("ambiguous member name"), TEXT("function_not_callable_in_graph"));
    Call.LocalFunction.Kind = FBatchSelector::EKind::Guid;
    Call.LocalFunction.Value = Callee.Identity;
    BP->FunctionGraphs.Remove(Other);

    Source->GraphGuid = FGuid::NewGuid();
    RejectBeforeMutation(TEXT("stale callee GUID"), TEXT("function_not_callable_in_graph"));
    Source->GraphGuid = SourceGuid;
    BP->FunctionGraphs.Remove(Source);
    RejectBeforeMutation(TEXT("missing callee"), TEXT("function_not_callable_in_graph"));
    // A replacement with the same name and GUID must not satisfy the saved graph identity.
    Other->GraphGuid = SourceGuid;
    BP->FunctionGraphs.Add(Other);
    TestFalse(TEXT("replacement member"), GraphStable(Context, Call.LocalFunction,
        TWeakObjectPtr<UEdGraph>(Source), SourceGuid, Source->GetName()));
    BP->FunctionGraphs.Remove(Other);
    Target->SubGraphs.Add(Source);
    RejectBeforeMutation(TEXT("reachable graph is not a function member"), TEXT("function_not_callable_in_graph"));
    Target->SubGraphs.Remove(Source);
    BP->FunctionGraphs.Add(Source);
    // The batch inventory deduplicates references to the same object across graph lists.
    Target->SubGraphs.Add(Source);
    TestTrue(TEXT("shared member still resolves uniquely"), Graph(Context, Call.LocalFunction) == Source);
    Target->SubGraphs.Remove(Source);
    BP->FunctionGraphs.Remove(Target);
    RejectBeforeMutation(TEXT("missing caller"), TEXT("selector_not_unique_or_missing"));
    BP->FunctionGraphs.Add(Target);

    FOperationResult Created;
    if (!TestTrue(TEXT("call the unique local function"), AddCall(Context, Call, Created, Error))) return false;
    FBatchSelector ByGuid;
    ByGuid.Kind = FBatchSelector::EKind::Guid;
    ByGuid.Value = Created.Identity;
    UK2Node_CallFunction* Placed = Cast<UK2Node_CallFunction>(Node(Context, Target, ByGuid));
    if (!TestNotNull(TEXT("call node"), Placed) || !BP->GeneratedClass || !BP->SkeletonGeneratedClass) return false;
    UFunction* Generated = BP->GeneratedClass->FindFunctionByName(Source->GetFName(), EIncludeSuperFlag::ExcludeSuper);
    UFunction* Skeleton = BP->SkeletonGeneratedClass->FindFunctionByName(Source->GetFName(), EIncludeSuperFlag::ExcludeSuper);
    UFunction* Resolved = Placed->GetTargetFunction();
    TestTrue(TEXT("target is the generated or skeleton member"), Generated && Skeleton && Resolved && (Resolved == Generated || Resolved == Skeleton));
    TestTrue(TEXT("call binds the original function GUID"), Placed->FunctionReference.GetMemberGuid() == SourceGuid);
    return true;
}
#endif
