#include "ActorOpsEntry.h"
#include "ActorBatch.h"
#include "Containers/StringConv.h"
#include "Misc/PackageName.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include <type_traits>

IMPLEMENT_MODULE(FDefaultModuleImpl, ActorOps)

static_assert(std::is_same<decltype(&UE427OpsDescribe), UE427OpsAbi::FDescribe>::value, "Describe ABI");
static_assert(std::is_same<decltype(&UE427OpsValidate), UE427OpsAbi::FValidate>::value, "Validate ABI");
static_assert(std::is_same<decltype(&UE427OpsRun), UE427OpsAbi::FRun>::value, "Run ABI");

namespace
{
using ECode = UE427OpsAbi::EReturnCode;
constexpr char Description[] = R"({"abiVersion":"ue427-ops-abi-v1","domain":"ActorOps","operations":["actor_batch"],"capabilities":["actor_batch_v1"]})";
static_assert(sizeof(Description) - 1 <= UE427OpsAbi::DescribeMaxBytes, "ActorOps description budget");

// The host authenticates the envelope and freezes it before binding. Both ABI
// calls parse that same span, with no editor or UObject access during validation.
bool ParseRequest(const char* InputUtf8, unsigned InputBytes, FString& Asset, FActorEditBatch& Batch, FString& Error)
{
    Error = TEXT("invalid_request_json");
    if (!InputUtf8 || !InputBytes || InputBytes >= MAX_int32) return false;
    FUTF8ToTCHAR Decoded(InputUtf8, static_cast<int32>(InputBytes));
    const FString Text(Decoded.Length(), Decoded.Get());
    FTCHARToUTF8 Encoded(*Text);
    TSharedPtr<FJsonObject> Body;
    if (static_cast<unsigned>(Encoded.Length()) != InputBytes || FMemory::Memcmp(Encoded.Get(), InputUtf8, InputBytes) ||
        !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Body) || !Body.IsValid()) return false;

    FString Schema, Operation, Id, Project, Session;
    Error = TEXT("schema_or_project_mismatch");
    if (!Body->TryGetStringField(TEXT("schema"), Schema) || !Schema.Equals(TEXT("ue427-editor-request-v1")) ||
        !Body->TryGetStringField(TEXT("request_id"), Id) || Id.IsEmpty() ||
        !Body->TryGetStringField(TEXT("project"), Project) || Project.IsEmpty() ||
        !Body->TryGetStringField(TEXT("operation"), Operation) || !Operation.Equals(TEXT("actor_batch"))) return false;
    Error = TEXT("batch_requires_session");
    if (!Body->HasTypedField<EJson::String>(TEXT("session")) ||
        !Body->TryGetStringField(TEXT("session"), Session) || Session.IsEmpty()) return false;
    Error = TEXT("invalid_batch_fields");
    const TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"),
        TEXT("session"), TEXT("asset"), TEXT("batch") };
    for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return false;

    Error = TEXT("invalid_actor_batch");
    const TSharedPtr<FJsonObject>* Input = nullptr;
    if (!Body->TryGetStringField(TEXT("asset"), Asset) || Asset.Len() > 512 ||
        !(Asset.StartsWith(TEXT("/Game/")) || Asset.StartsWith(TEXT("/Temp/"))) ||
        !FPackageName::IsValidLongPackageName(Asset, true) ||
        !Body->TryGetObjectField(TEXT("batch"), Input) || !Input || !Input->IsValid()) return false;
    return ParseActorBatch(Input->ToSharedRef(), Batch, Error);
}

int EmitText(const FString& Text, unsigned Limit, void* Ctx, UE427OpsAbi::FEmit Emit, ECode Code)
{
    FTCHARToUTF8 Utf8(*Text);
    const unsigned Length = static_cast<unsigned>(Utf8.Length());
    if (Length > Limit) return static_cast<int>(ECode::BudgetExceeded);
    Emit(Ctx, Utf8.Get(), Length);
    return static_cast<int>(Code);
}
}

extern "C" __declspec(dllexport) int UE427OpsDescribe(const char*, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit || InputBytes) return static_cast<int>(ECode::Error);
    try
    {
        Emit(Ctx, Description, sizeof(Description) - 1);
        return static_cast<int>(ECode::Ok);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsValidate(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Asset, Error;
        FActorEditBatch Batch;
        if (ParseRequest(InputUtf8, InputBytes, Asset, Batch, Error)) return static_cast<int>(ECode::Ok);
        return EmitText(Error, UE427OpsAbi::ValidateMaxBytes, Ctx, Emit, ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsRun(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Asset, Error, Text;
        FActorEditBatch Batch;
        const auto Out = MakeShared<FJsonObject>();
        const bool bParsed = ParseRequest(InputUtf8, InputBytes, Asset, Batch, Error);
        const bool bOk = bParsed && ExecuteActorBatch(Asset, Batch, Out, Error);
        if (!bParsed)
        {
            Out->SetBoolField(TEXT("possibly_modified"), false);
            Out->SetBoolField(TEXT("may_have_modified"), false);
            Out->SetBoolField(TEXT("saved"), false);
        }
        Out->SetStringField(TEXT("operation"), TEXT("actor_batch"));
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("actor_batch_v1")) });
        Out->SetStringField(TEXT("status"), bOk ? TEXT("ok") : TEXT("error"));
        if (!bOk) Out->SetStringField(TEXT("error"), Error.IsEmpty() ? FString(TEXT("invalid_actor_batch")) : Error);
        if (!FJsonSerializer::Serialize(Out, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text)))
            return static_cast<int>(ECode::Error);
        return EmitText(Text, UE427OpsAbi::RunMaxBytes, Ctx, Emit, bOk ? ECode::Ok : ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}
