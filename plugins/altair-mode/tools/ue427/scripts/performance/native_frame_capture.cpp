#include "CoreMinimal.h"
#include "ProfilingDebugging/CsvProfiler.h"

extern "C" __declspec(dllexport) int FrameCsvState() { return (FCsvProfiler::Get()->IsCapturing() ? 1 : 0) | (FCsvProfiler::Get()->IsWritingFile() ? 2 : 0); }
extern "C" __declspec(dllexport) void FrameCsvStart(const wchar_t* folder, const wchar_t* file) { FCsvProfiler::Get()->BeginCapture(-1, FString(folder), FString(file)); }
extern "C" __declspec(dllexport) void FrameCsvStop() { FCsvProfiler::Get()->EndCapture(); }
