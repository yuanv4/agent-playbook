#include "DataOpsEntry.h"
#include "DataBatch.h"
#include "DataStructure.h"
#include "Containers/StringConv.h"
#include "Misc/PackageName.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include <initializer_list>
#include <type_traits>

IMPLEMENT_MODULE(FDefaultModuleImpl, DataOps)

static_assert(std::is_same<decltype(&UE427OpsDescribe), UE427OpsAbi::FDescribe>::value, "Describe ABI");
static_assert(std::is_same<decltype(&UE427OpsValidate), UE427OpsAbi::FValidate>::value, "Validate ABI");
static_assert(std::is_same<decltype(&UE427OpsRun), UE427OpsAbi::FRun>::value, "Run ABI");

namespace
{
using ECode = UE427OpsAbi::EReturnCode;
constexpr char DataOpsDescription[] = R"({"abiVersion":"ue427-ops-abi-v1","domain":"DataOps","operations":["data_batch","read_data_structure"],"capabilities":["data_batch_typed_containers_v10","data_structure_typed_containers_v8"]})";
static_assert(sizeof(DataOpsDescription) - 1 <= UE427OpsAbi::DescribeMaxBytes, "DataOps description budget");

struct FDataOpsRequest
{
    FString Operation, Asset;
    FDataEditBatch DataBatch;
    FString Row;
};

// Validate and Run parse the same frozen span. Validation never touches editor state.
bool ParseRequest(const char* InputUtf8, unsigned InputBytes, FDataOpsRequest& Request, FString& Error)
{
    Error = TEXT("invalid_request_json");
    if (!InputUtf8 || !InputBytes || InputBytes >= MAX_int32) return false;
    FUTF8ToTCHAR Decoded(InputUtf8, static_cast<int32>(InputBytes));
    const FString Text(Decoded.Length(), Decoded.Get());
    FTCHARToUTF8 Encoded(*Text);
    TSharedPtr<FJsonObject> Body;
    if (static_cast<unsigned>(Encoded.Length()) != InputBytes || FMemory::Memcmp(Encoded.Get(), InputUtf8, InputBytes) ||
        !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Body) || !Body.IsValid()) return false;

    FString Schema, Id, Project, Session;
    Error = TEXT("schema_or_project_mismatch");
    if (!Body->TryGetStringField(TEXT("schema"), Schema) || !Schema.Equals(TEXT("ue427-editor-request-v1")) ||
        !Body->TryGetStringField(TEXT("request_id"), Id) || Id.IsEmpty() ||
        !Body->TryGetStringField(TEXT("project"), Project) || Project.IsEmpty() ||
        !Body->TryGetStringField(TEXT("operation"), Request.Operation)) return false;
    if (Body->HasTypedField<EJson::String>(TEXT("session"))) Body->TryGetStringField(TEXT("session"), Session);
    Body->TryGetStringField(TEXT("asset"), Request.Asset);
    Error.Reset();
    auto Reject = [&](const TCHAR* Code) { Error = Code; return false; };
    auto OnlyFields = [&Body](std::initializer_list<const TCHAR*> Extra)
    {
        TSet<FString> Allowed = { TEXT("schema"), TEXT("request_id"), TEXT("operation"), TEXT("project"), TEXT("session"), TEXT("asset") };
        for (const TCHAR* Key : Extra) Allowed.Add(Key);
        for (const auto& Field : Body->Values) if (!Allowed.Contains(Field.Key)) return false;
        return true;
    };
    auto ValidTarget = [&Request]()
    {
        return Request.Asset.Len() <= 512 && Request.Asset.StartsWith(TEXT("/Game/")) &&
            FPackageName::IsValidLongPackageName(Request.Asset, false);
    };
    if (Request.Operation.Equals(TEXT("read_data_structure")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("data_read_requires_session"));
        if (!OnlyFields({ TEXT("row") })) return Reject(TEXT("invalid_data_read_fields"));
        if (!ValidTarget()) return Reject(TEXT("invalid_data_read_target"));
        if (Body->HasField(TEXT("row")))
        {
            if (!Body->HasTypedField<EJson::String>(TEXT("row")) || !Body->TryGetStringField(TEXT("row"), Request.Row) || Request.Row.IsEmpty() ||
                Request.Row.Len() > 256 || Request.Row.TrimStartAndEnd() != Request.Row) return Reject(TEXT("invalid_data_row"));
            for (TCHAR C : Request.Row) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return Reject(TEXT("invalid_data_row"));
        }
        return true;
    }
    if (Request.Operation.Equals(TEXT("data_batch")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("batch_requires_session"));
        if (!OnlyFields({ TEXT("batch") })) return Reject(TEXT("invalid_batch_fields"));
        const TSharedPtr<FJsonObject>* Batch = nullptr;
        FString ParseError;
        if (!ValidTarget() || !Body->TryGetObjectField(TEXT("batch"), Batch) || !Batch || !Batch->IsValid() ||
            !ParseDataBatch(Batch->ToSharedRef(), Request.DataBatch, ParseError)) return Reject(TEXT("invalid_data_batch"));
        return true;
    }
    return Reject(TEXT("legacy_read_operation_disabled"));
}

bool RunRequest(const FDataOpsRequest& Request, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    bool bOk = false;
    if (Request.Operation.Equals(TEXT("read_data_structure")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("data_structure_typed_containers_v8")) });
        bOk = ReadDataStructure(Request.Asset, Request.Row, Out, Error);
    }
    else if (Request.Operation.Equals(TEXT("data_batch")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("data_batch_typed_containers_v10")) });
        bOk = ExecuteDataBatch(Request.Asset, Request.DataBatch, Out, Error);
        if (!bOk && Error.IsEmpty()) Error = TEXT("invalid_data_batch");
    }
    return bOk;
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
        Emit(Ctx, DataOpsDescription, sizeof(DataOpsDescription) - 1);
        return static_cast<int>(ECode::Ok);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsValidate(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Error;
        FDataOpsRequest Request;
        if (ParseRequest(InputUtf8, InputBytes, Request, Error)) return static_cast<int>(ECode::Ok);
        return EmitText(Error, UE427OpsAbi::ValidateMaxBytes, Ctx, Emit, ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}

extern "C" __declspec(dllexport) int UE427OpsRun(const char* InputUtf8, unsigned InputBytes, void* Ctx, UE427OpsAbi::FEmit Emit)
{
    if (!Emit) return static_cast<int>(ECode::Error);
    try
    {
        FString Error, Text;
        FDataOpsRequest Request;
        const auto Out = MakeShared<FJsonObject>();
        const bool bParsed = ParseRequest(InputUtf8, InputBytes, Request, Error);
        const bool bOk = bParsed && RunRequest(Request, Out, Error);
        if (!bParsed)
        {
            Out->SetBoolField(TEXT("possibly_modified"), false);
            Out->SetBoolField(TEXT("saved"), false);
        }
        Out->SetStringField(TEXT("operation"), Request.Operation);
        Out->SetStringField(TEXT("status"), bOk ? TEXT("ok") : TEXT("error"));
        if (!bOk && !Error.IsEmpty()) Out->SetStringField(TEXT("error"), Error);
        if (!FJsonSerializer::Serialize(Out, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text)))
            return static_cast<int>(ECode::Error);
        return EmitText(Text, UE427OpsAbi::RunMaxBytes, Ctx, Emit, bOk ? ECode::Ok : ECode::Error);
    }
    catch (...) { return static_cast<int>(ECode::Exception); }
}
