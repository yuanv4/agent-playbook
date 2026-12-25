#pragma once

#define UE427_OPS_ABI_VERSION TEXT("ue427-ops-abi-v1")

// The host resolves these C exports by name. Input and emitted UTF-8 spans are
// borrowed only for the synchronous call. No UE objects cross the ABI.
namespace UE427OpsAbi
{
constexpr const char* DescribeExport = "UE427OpsDescribe";
constexpr const char* ValidateExport = "UE427OpsValidate";
constexpr const char* RunExport = "UE427OpsRun";

constexpr unsigned DescribeMaxBytes = 64 * 1024;
constexpr unsigned ValidateMaxBytes = 4 * 1024;
constexpr unsigned RunMaxBytes = 7 * 1024 * 1024;

enum class EReturnCode : int { Ok = 0, Error = 1, BudgetExceeded = 2, Exception = 3 };

extern "C"
{
    typedef void (*FEmit)(void* Context, const char* Utf8, unsigned Bytes);
    // Describe takes an empty input span. All three entry points use the same call shape.
    typedef int (*FDescribe)(const char* InputUtf8, unsigned InputBytes, void* Context, FEmit Emit);
    typedef int (*FValidate)(const char* InputUtf8, unsigned InputBytes, void* Context, FEmit Emit);
    typedef int (*FRun)(const char* InputUtf8, unsigned InputBytes, void* Context, FEmit Emit);
}
}
