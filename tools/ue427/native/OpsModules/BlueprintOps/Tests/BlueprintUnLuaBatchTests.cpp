#if WITH_DEV_AUTOMATION_TESTS
#include "../BlueprintBatchInternal.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintUnLuaEmptyLiteralTest, "UE427EditorBridge.Blueprint.UnLuaEmptyLiteral",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintUnLuaEmptyLiteralTest::RunTest(const FString&)
{
    using namespace BlueprintBatchImplementation;
    if (!FindObject<UClass>(nullptr, TEXT("/Script/UnLua.UnLuaInterface")))
    {
        AddInfo(TEXT("UnLua fixture skipped because the project has no loaded UnLua interface."));
        return true;
    }

    UPackage* Package = CreatePackage(*(TEXT("/Temp/UnLuaEmptyLiteral_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_UnLuaEmptyLiteral"),
        BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("UnLuaEmptyLiteralTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };

    // The toolbar adds the interface before it writes a module name.
    if (!TestTrue(TEXT("fixture creates the interface with its default empty literal"),
        FBlueprintEditorUtils::ImplementNewInterface(BP, TEXT("UnLuaInterface")))) return false;
    if (!TestTrue(TEXT("fixture has one interface graph"),
        BP->ImplementedInterfaces.Num() == 1 && BP->ImplementedInterfaces[0].Graphs.Num() == 1)) return false;
    const UEdGraph* OriginalGraph = BP->ImplementedInterfaces[0].Graphs[0];

    FBatchContext Context;
    Context.AssetPath = BP->GetPathName();
    Context.Original = BP;
    const FBatchUnLuaBind Edit{FString(), TEXT("Game.Entry")};
    FOperationResult Result;
    FString Error;
    const bool Bound = UnLuaBind(Context, Edit, Result, Error);
    if (!TestTrue(TEXT("empty expectation fills the existing interface: ") + Error, Bound)) return false;
    TestTrue(TEXT("binding mutates the existing graph"), Result.bMutationAttempted && BP->ImplementedInterfaces.Num() == 1
        && BP->ImplementedInterfaces[0].Graphs.Num() == 1 && BP->ImplementedInterfaces[0].Graphs[0] == OriginalGraph);
    const TSharedPtr<FJsonObject> Observed = ObserveUnLuaBinding(BP);
    if (!TestTrue(TEXT("binding is observable"), Observed.IsValid())) return false;
    TestEqual(TEXT("requested module is stored"), Observed->GetStringField(TEXT("module")), Edit.Module);

    FOperationResult Stale;
    TestFalse(TEXT("empty expectation cannot replace a populated binding"), UnLuaBind(Context, Edit, Stale, Error));
    TestEqual(TEXT("stale expectation reports mismatch"), Error, FString(TEXT("unlua_expected_module_mismatch")));
    TestFalse(TEXT("stale expectation attempts no mutation"), Stale.bMutationAttempted);
    return true;
}
#endif
