#include "MaterialOpsEntry.h"
#include "MaterialBatch.h"
#include "Containers/StringConv.h"
#include "Misc/PackageName.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include <initializer_list>
#include <type_traits>

IMPLEMENT_MODULE(FDefaultModuleImpl, MaterialOps)

static_assert(std::is_same<decltype(&UE427OpsDescribe), UE427OpsAbi::FDescribe>::value, "Describe ABI");
static_assert(std::is_same<decltype(&UE427OpsValidate), UE427OpsAbi::FValidate>::value, "Validate ABI");
static_assert(std::is_same<decltype(&UE427OpsRun), UE427OpsAbi::FRun>::value, "Run ABI");

namespace
{
using ECode = UE427OpsAbi::EReturnCode;
constexpr char Description[] = R"({"abiVersion":"ue427-ops-abi-v1","domain":"MaterialOps","operations":["material_batch","read_material_structure"],"capabilities":["material_batch_v5","material_structure_v4"]})";
static_assert(sizeof(Description) - 1 <= UE427OpsAbi::DescribeMaxBytes, "MaterialOps description budget");

struct FMaterialOpsRequest
{
    FString Operation, Asset;
    FMaterialEditBatch MaterialBatch;
    FString Name, Kind, Association;
    int32 Index = INDEX_NONE;
};

// Validate and Run parse the same frozen span. Validation never touches editor state.
bool ParseRequest(const char* InputUtf8, unsigned InputBytes, FMaterialOpsRequest& Request, FString& Error)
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
    if (Request.Operation.Equals(TEXT("read_material_structure")) || Request.Operation.Equals(TEXT("material_batch")))
    {
        if (Session.IsEmpty()) return Reject(TEXT("material_requires_session"));
        const bool Read = Request.Operation.Equals(TEXT("read_material_structure"));
        if (Read ? !OnlyFields({ TEXT("name"), TEXT("kind"), TEXT("association"), TEXT("index") }) : !OnlyFields({ TEXT("batch") }))
            return Reject(TEXT("invalid_material_fields"));
        if (!ValidTarget()) return Reject(TEXT("invalid_material_target"));
        if (Read)
        {
            if (!Body->HasTypedField<EJson::String>(TEXT("name")) || !Body->TryGetStringField(TEXT("name"), Request.Name) || Request.Name.IsEmpty() ||
                Request.Name.Len() > 128 || Request.Name.TrimStartAndEnd() != Request.Name) return Reject(TEXT("invalid_material_name"));
            for (TCHAR C : Request.Name) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return Reject(TEXT("invalid_material_name"));
            if (!Body->TryGetStringField(TEXT("kind"), Request.Kind) ||
                (Request.Kind != TEXT("scalar") && Request.Kind != TEXT("vector") &&
                 Request.Kind != TEXT("static_switch") && Request.Kind != TEXT("texture"))) return Reject(TEXT("invalid_material_kind"));
            double Index = 0;
            if (!Body->TryGetStringField(TEXT("association"), Request.Association) || !Body->HasTypedField<EJson::Number>(TEXT("index")) || !Body->TryGetNumberField(TEXT("index"), Index) ||
                !(Request.Association == TEXT("global") ? Index == -1 :
                    Request.Association == TEXT("layer") && Request.Kind != TEXT("static_switch") &&
                    Index >= 0 && Index < 4 && Index == FMath::FloorToDouble(Index))) return Reject(TEXT("invalid_material_identity"));
            Request.Index = static_cast<int32>(Index);
        }
        else
        {
            const TSharedPtr<FJsonObject>* Batch = nullptr;
            FString ParseError;
            if (!Body->TryGetObjectField(TEXT("batch"), Batch) || !Batch || !Batch->IsValid() ||
                !ParseMaterialBatch(Batch->ToSharedRef(), Request.MaterialBatch, ParseError)) return Reject(TEXT("invalid_material_batch"));
        }
        return true;
    }
    return Reject(TEXT("legacy_read_operation_disabled"));
}

bool RunRequest(const FMaterialOpsRequest& Request, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    bool bOk = false;
    if (Request.Operation.Equals(TEXT("read_material_structure")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("material_structure_v4")) });
        bOk = ReadMaterialStructure(Request.Asset, Request.Name, Request.Kind, Request.Association, Request.Index, Out, Error);
        if (!bOk && Error.IsEmpty()) Error = TEXT("invalid_material_name");
    }
    else if (Request.Operation.Equals(TEXT("material_batch")))
    {
        Out->SetArrayField(TEXT("capabilities"), { MakeShared<FJsonValueString>(TEXT("material_batch_v5")) });
        bOk = ExecuteMaterialBatch(Request.Asset, Request.MaterialBatch, Out, Error);
        if (!bOk && Error.IsEmpty()) Error = TEXT("invalid_material_batch");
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
        FString Error;
        FMaterialOpsRequest Request;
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
        FMaterialOpsRequest Request;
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
