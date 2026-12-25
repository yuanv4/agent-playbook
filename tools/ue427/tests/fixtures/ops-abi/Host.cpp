#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "OpsAbi.h"
#include "OpsRouting.h"
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <string_view>

using namespace UE427OpsAbi;
static_assert(sizeof(void*) == 8);
#define REQUIRE(Expr) do { if (!(Expr)) { std::fprintf(stderr, "Ops ABI failure at %d: %s\n", __LINE__, #Expr); std::exit(1); } } while (0)

struct Output
{
    unsigned Limit;
    std::string Data;
    bool Exceeded = false;
    int Code = -1;
    explicit Output(unsigned Max) : Limit(Max) {}
};

static void Copy(void* Ctx, const char* Bytes, unsigned Count)
{
    auto& Out = *static_cast<Output*>(Ctx);
    if (Out.Exceeded || !Bytes || Count > Out.Limit - Out.Data.size()) Out.Exceeded = true;
    else Out.Data.append(Bytes, Count);
}

static Output Call(FRun Fn, unsigned Limit, std::string_view Input = {})
{
    Output Out(Limit);
    Out.Code = Fn(Input.data(), static_cast<unsigned>(Input.size()), &Out, Copy);
    return Out;
}

struct Image
{
    HMODULE Handle = nullptr;
    FDescribe Describe = nullptr;
    FValidate Validate = nullptr;
    FRun Run = nullptr;
    bool Quarantined = true;
};
struct Route
{
    std::wstring DllSha256;
    unsigned Generation = 0;
    Image* Resident = nullptr;
};

// The fixture paths uniquely identify immutable images within this process.
static std::map<std::wstring, Image> Residents;
static Route Active;
static unsigned Loads, LastGeneration;

static bool Activate(const wchar_t* Path)
{
    auto [It, Fresh] = Residents.try_emplace(Path);
    Image& Candidate = It->second;
    if (Fresh)
    {
        ++Loads;
        HMODULE Handle = LoadLibraryExW(Path, nullptr, LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        REQUIRE(Handle);
        Candidate.Handle = Handle;
        Candidate.Describe = reinterpret_cast<FDescribe>(GetProcAddress(Handle, DescribeExport));
        Candidate.Validate = reinterpret_cast<FValidate>(GetProcAddress(Handle, ValidateExport));
        Candidate.Run = reinterpret_cast<FRun>(GetProcAddress(Handle, RunExport));
        REQUIRE(Candidate.Describe && Candidate.Validate && Candidate.Run);
    }
    else if (Candidate.Quarantined) return false;
    const Output Out = Call(Candidate.Describe, DescribeMaxBytes);
    REQUIRE(Out.Code == 0 && Out.Data.size() == DescribeMaxBytes);
    REQUIRE(Out.Data.substr(0, Out.Data.find_last_not_of(' ') + 1) ==
        R"({"abiVersion":"ue427-ops-abi-v1","domain":"ActorOps","operations":["actor_batch"],"capabilities":["actor_batch_v1"]})");
    if (Out.Exceeded) return false;
    Candidate.Quarantined = false;
    Route Next{Path, 0, &Candidate};
    Next.Generation = OpsRouting::Generation(Active.Resident ? &Active : nullptr, Next, LastGeneration);
    Active = Next;
    return true;
}

static bool ValidCode(const std::string& Value)
{
    return OpsRouting::IsValidationCode(reinterpret_cast<const unsigned char*>(Value.data()), static_cast<unsigned>(Value.size()));
}

static void CheckRoute(char Version, unsigned Generation)
{
    REQUIRE(Active.Generation == Generation);
    const Image& Dll = *Active.Resident;
    const char Span[] = "{}trailing"; // Only the two input bytes belong to the request.
    const std::string_view Input(Span, 2);
    const auto Accepted = Call(Dll.Validate, ValidateMaxBytes, Input);
    REQUIRE(!Accepted.Exceeded && Accepted.Code == 0 && Accepted.Data.empty());
    const auto Rejected = Call(Dll.Validate, ValidateMaxBytes, "bad");
    REQUIRE(Rejected.Code == 1 && Rejected.Data == "invalid_actor_batch" && ValidCode(Rejected.Data));
    const auto Reply = Call(Dll.Run, RunMaxBytes, Input);
    REQUIRE(Reply.Code == 0 && !Reply.Exceeded && Reply.Data == std::string(R"({"status":"ok","version":")") + Version + R"("})");
}

int wmain(int argc, wchar_t** argv)
{
    REQUIRE(argc == 4);
    REQUIRE(Activate(argv[1]));
    CheckRoute('A', 1);
    const Route Queued = Active;
    REQUIRE(Activate(argv[1]) && Active.Generation == 1 && Loads == 1);
    REQUIRE(Activate(argv[2]));
    CheckRoute('B', 2);
    REQUIRE(Queued.Resident->Handle != Active.Resident->Handle);
    const Route Before = Active;
    REQUIRE(!Activate(argv[3]) && !Activate(argv[3]));
    REQUIRE(Residents.at(argv[3]).Quarantined && Active.Resident == Before.Resident && Loads == 3);
    CheckRoute('B', 2);
    REQUIRE(Activate(argv[1]) && Loads == 3);
    CheckRoute('A', 3);
    REQUIRE(Queued.Resident->Handle == Active.Resident->Handle && Queued.Resident->Run == Active.Resident->Run);
    REQUIRE(Queued.Generation != Active.Generation);
    REQUIRE(ValidCode("a0_") && ValidCode(std::string(80, 'z')));
    REQUIRE(!ValidCode("") && !ValidCode(std::string(81, 'z')) && !ValidCode("Bad") &&
        !ValidCode("bad\n") && !ValidCode(std::string("a\0b", 3)) && !ValidCode("\xff"));
    const Image& Dll = *Active.Resident;
    const auto Exact = Call(Dll.Validate, ValidateMaxBytes, "limit");
    REQUIRE(!Exact.Exceeded && Exact.Data.size() == ValidateMaxBytes && !ValidCode(Exact.Data));
    REQUIRE(Call(Dll.Validate, ValidateMaxBytes, "over").Exceeded);
    const auto Full = Call(Dll.Run, RunMaxBytes, "limit");
    REQUIRE(Full.Code == 0 && !Full.Exceeded && Full.Data.size() == RunMaxBytes);
    REQUIRE(Call(Dll.Run, RunMaxBytes, "overflow").Exceeded);
    const auto Over = Call(Dll.Run, RunMaxBytes, "over");
    REQUIRE(Over.Code == 2 && Over.Data.empty());
    std::puts("PASS Win64 Ops ABI: Describe/Validate/Run, A(1) -> B(2) -> A(3), resident reuse, quarantine, byte limits");
    return 0;
}
