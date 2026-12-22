#if WITH_DEV_AUTOMATION_TESTS
#include "AssetResolver.h"
#include "Engine/Blueprint.h"
#include "Misc/AutomationTest.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetResolverSafetyTest, "UE427EditorBridge.AssetResolver.LoadingGuard", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FAssetResolverSafetyTest::RunTest(const FString& Parameters)
{
    UPackage* Package = CreatePackage(*(TEXT("/Game/BridgeResolver_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UObject* Resident = NewObject<UBlueprint>(Package, TEXT("Resident"), RF_Transient);
    if (!TestNotNull(TEXT("resident fixture"), Resident)) return false;
    for (bool bLoad : { false, true })
    {
        const FResolvedAsset Result = ResolveAsset(Resident->GetPathName(), bLoad);
        TestTrue(TEXT("resident object preserved"), Result.Asset == Resident);
        TestTrue(TEXT("resident has no error"), Result.ErrorCode.IsEmpty());
        TestTrue(TEXT("resident marked loaded"), Result.bWasLoaded);
        TestFalse(TEXT("resident not loaded by request"), Result.bLoadedByRequest);
        TestEqual(TEXT("resident load flag preserved"), Result.bLoadIfNeeded, bLoad);
    }
    const FString Missing = Package->GetName() + TEXT(".Missing");
    const FResolvedAsset NoLoad = ResolveAsset(Missing, false);
    TestTrue(TEXT("missing without load has no object"), NoLoad.Asset == nullptr);
    TestEqual(TEXT("missing without load error"), NoLoad.ErrorCode, FString(TEXT("asset_not_loaded")));
    TestFalse(TEXT("missing without load marked unloaded"), NoLoad.bWasLoaded);
    TestFalse(TEXT("missing without load not loaded by request"), NoLoad.bLoadedByRequest);
    TestFalse(TEXT("missing without load flag"), NoLoad.bLoadIfNeeded);
    const FResolvedAsset Load = ResolveAsset(Missing, true);
    TestTrue(TEXT("guarded load has no object"), Load.Asset == nullptr);
    TestEqual(TEXT("guarded load error"), Load.ErrorCode, FString(TEXT("asset_loading_disabled_pending_registry_synchronization")));
    TestFalse(TEXT("guarded load marked unloaded"), Load.bWasLoaded);
    TestFalse(TEXT("guarded load not loaded by request"), Load.bLoadedByRequest);
    TestTrue(TEXT("guarded load flag"), Load.bLoadIfNeeded);
    return true;
}
#endif
