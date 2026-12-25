#if WITH_DEV_AUTOMATION_TESTS
#include "ComponentScalar.h"
#include "Misc/AutomationTest.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FScalarCaseTest, "UE427EditorBridge.Data.StringCase", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FScalarCaseTest::RunTest(const FString&)
{
    FComponentScalar Before, After;
    Before.Type = After.Type = TEXT("string");
    Before.Text = TEXT("hello");
    After.Text = TEXT("Hello");
    TestFalse(TEXT("Case-only string changes invalidate the expected value"), EqualComponentScalar(Before, After));
    Before.Type = After.Type = TEXT("name");
    TestTrue(TEXT("Names ignore case"), EqualComponentScalar(Before, After));
    return true;
}
#endif
