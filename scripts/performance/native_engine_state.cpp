#include "CoreMinimal.h"
#include "Engine/Engine.h"

extern "C" __declspec(dllexport) int FrameEngineSmooth() { return GEngine ? (GEngine->bSmoothFrameRate ? 1 : 0) : -1; }
extern "C" __declspec(dllexport) int FrameEngineForceDisableSmooth() { return GEngine ? (GEngine->bForceDisableFrameRateSmoothing ? 1 : 0) : -1; }
extern "C" __declspec(dllexport) int FrameEngineFixed() { return GEngine ? (GEngine->bUseFixedFrameRate ? 1 : 0) : -1; }
extern "C" __declspec(dllexport) float FrameEngineUpper() { return GEngine && GEngine->SmoothedFrameRateRange.HasUpperBound() ? GEngine->SmoothedFrameRateRange.GetUpperBoundValue() : -1; }
extern "C" __declspec(dllexport) float FrameEngineLower() { return GEngine && GEngine->SmoothedFrameRateRange.HasLowerBound() ? GEngine->SmoothedFrameRateRange.GetLowerBoundValue() : -1; }
