#include "CoreMinimal.h"
#include "Stats/StatsFile.h"
#include "Misc/AutomationTest.h"

extern "C" __declspec(dllexport) int IsStatsCaptureActive()
{
    return FCommandStatsFile::Get().IsStatFileActive() ? 1 : 0;
}

extern "C" __declspec(dllexport) int IsAutomationTestActive()
{
    return FAutomationTestFramework::Get().GetCurrentTest() != nullptr ? 1 : 0;
}
