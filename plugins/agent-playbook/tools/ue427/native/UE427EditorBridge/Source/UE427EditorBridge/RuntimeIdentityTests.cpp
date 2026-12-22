#if WITH_DEV_AUTOMATION_TESTS
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "RequestGate.h"
#include "Misc/AutomationTest.h"
#include "Misc/Paths.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

namespace
{
FString TestModuleImage()
{
#if PLATFORM_WINDOWS
    HMODULE Module = nullptr;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
        reinterpret_cast<LPCWSTR>(&TestModuleImage), &Module) || !Module) return FString();
    WCHAR Buffer[32768];
    const DWORD Length = GetModuleFileNameW(Module, Buffer, UE_ARRAY_COUNT(Buffer));
    if (!Length || Length >= UE_ARRAY_COUNT(Buffer)) return FString();
    FString Result(Length, Buffer);
    FPaths::NormalizeFilename(Result);
    return Result;
#else
    return FString();
#endif
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FRuntimeIdentityStatusTest, "UE427EditorBridge.RuntimeIdentity.StatusImage", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FRuntimeIdentityStatusTest::RunTest(const FString&)
{
    FValidatedRequest Request;
    Request.RequestId = TEXT("runtime-identity-test");
    Request.Operation = TEXT("status");
    FString Project = FPaths::ConvertRelativePathToFull(TEXT("IdentityTest.uproject"));
    FPaths::NormalizeFilename(Project);
    FReceiptBuilder Receipt(TEXT("identity-test-session"), Project);
    Receipt.Begin(Request.RequestId, TEXT("pending"));
    DispatchRequest(Request, Receipt);
    const TSharedRef<FJsonObject> Report = Receipt.Get();
    TestEqual(TEXT("status ready"), Report->GetStringField(TEXT("status")), FString(TEXT("ready")));
    TestEqual(TEXT("same receipt session"), Report->GetStringField(TEXT("session")), FString(TEXT("identity-test-session")));
    TestEqual(TEXT("same receipt project"), Report->GetStringField(TEXT("project")), Project);
    if (!TestTrue(TEXT("runtime identity is reported"), Report->HasTypedField<EJson::Object>(TEXT("runtime_identity")))) return false;
    const TSharedPtr<FJsonObject> Identity = Report->GetObjectField(TEXT("runtime_identity"));
#if PLATFORM_WINDOWS
    const FString Expected = TestModuleImage();
    if (!TestFalse(TEXT("test executes in a known module image"), Expected.IsEmpty())) return false;
    FString Actual;
    if (!TestTrue(TEXT("loaded image path is available"), Identity->TryGetStringField(TEXT("module_path"), Actual))) return false;
    TestTrue(TEXT("status identifies the image containing this test"), Actual.Equals(Expected, ESearchCase::IgnoreCase));
    TestTrue(TEXT("loaded image is a DLL"), FPaths::GetExtension(Actual).Equals(TEXT("dll"), ESearchCase::IgnoreCase));
#else
    TestTrue(TEXT("non-Windows path remains null"), Identity->HasTypedField<EJson::Null>(TEXT("module_path")));
#endif
    return !HasAnyErrors();
}
#endif
