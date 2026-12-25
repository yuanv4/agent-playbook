#include "OpsAbi.h"
#include <string>
#include <string_view>
#include <type_traits>

using namespace UE427OpsAbi;
using View = std::string_view;

static void Write(void* Ctx, FEmit Emit, View Text)
{
    Emit(Ctx, Text.data(), static_cast<unsigned>(Text.size()));
}

extern "C" __declspec(dllexport) int UE427OpsDescribe(const char* Input, unsigned Bytes, void* Ctx, FEmit Emit)
{
    if (Input || Bytes || !Ctx || !Emit) return 1;
    constexpr View Json = R"({"abiVersion":"ue427-ops-abi-v1","domain":"ActorOps","operations":["actor_batch"],"capabilities":["actor_batch_v1"]})";
    Write(Ctx, Emit, Json);
    Write(Ctx, Emit, std::string(DescribeMaxBytes - Json.size(), ' '));
#ifdef VERSION_Bad
    // A valid prefix and a dishonest success code must never hide an overrun.
    Write(Ctx, Emit, " ");
#endif
    return 0;
}

extern "C" __declspec(dllexport) int UE427OpsValidate(const char* Input, unsigned Bytes, void* Ctx, FEmit Emit)
{
    const View Value(Input, Bytes);
    if (Value == "{}") return 0;
    if (Value == "limit" || Value == "over")
    {
        Write(Ctx, Emit, std::string(ValidateMaxBytes, 'a'));
        if (Value == "over") Write(Ctx, Emit, "x");
    }
    else Write(Ctx, Emit, "invalid_actor_batch");
    return 1;
}

extern "C" __declspec(dllexport) int UE427OpsRun(const char* Input, unsigned Bytes, void* Ctx, FEmit Emit)
{
    const View Value(Input, Bytes);
    if (Value == "over") return static_cast<int>(EReturnCode::BudgetExceeded);
    if (Value != "{}" && Value != "limit" && Value != "overflow") return 1;
#ifdef VERSION_A
    constexpr View Json = R"({"status":"ok","version":"A"})";
#else
    constexpr View Json = R"({"status":"ok","version":"B"})";
#endif
    Write(Ctx, Emit, Json);
    if (Value != "{}") Write(Ctx, Emit, std::string(RunMaxBytes - Json.size(), ' '));
    if (Value == "overflow") Write(Ctx, Emit, "x");
    return 0;
}

static_assert(std::is_same_v<decltype(&UE427OpsDescribe), FDescribe>);
static_assert(std::is_same_v<decltype(&UE427OpsValidate), FValidate>);
static_assert(std::is_same_v<decltype(&UE427OpsRun), FRun>);
