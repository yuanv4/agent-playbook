#if WITH_DEV_AUTOMATION_TESTS
#include "../MaterialBatch.h"
#include "../MaterialOpsEntry.h"
#include "Containers/StringConv.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FMaterialBatchParserTest, "UE427EditorBridge.Material.BatchParser", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FMaterialBatchParserTest::RunTest(const FString&)
{
    const FString Good =
        TEXT(R"({"expectedDirty":false,"operations":[)")
        TEXT(R"({"opId":"Amount","expected":{"kind":"scalar","name":"Amount","association":"global","index":-1,"base":"/Game/M.M","effective":0,"sources":[{"guid":"11111111111111111111111111111111","default":0,"owner":"/Game/M.M"}],"levels":[{"path":"/Game/MI.MI","local":false}],"functions":[]},"value":0.5},)")
        TEXT(R"({"opId":"Tint","expected":{"kind":"vector","name":"Tint","association":"global","index":-1,"base":"/Game/M.M","effective":[0,0,0,1],"sources":[{"guid":"11111111111111111111111111111111","default":[0,0,0,1]}],"levels":[{"path":"/Game/MI.MI","local":false}]},"value":[1,0,0,1]},)")
        TEXT(R"({"opId":"Enabled","expected":{"kind":"static_switch","name":"Enabled","association":"global","index":-1,"base":"/Game/M.M","effective":false,"sources":[{"guid":"11111111111111111111111111111111","default":false}],"levels":[{"path":"/Game/MI.MI","local":false}],"resolved_guid":"11111111111111111111111111111111","effective_guid":"11111111111111111111111111111111","preserved_switches":[]},"value":true},)")
        TEXT(R"({"opId":"Icon","expected":{"kind":"texture","name":"Icon","association":"global","index":-1,"base":"/Game/M.M","effective":"/Game/T.T","sources":[{"guid":"11111111111111111111111111111111","default":"/Game/T.T","sampler":0}],"levels":[{"path":"/Game/MI.MI","local":false}]},"value":"/Game/U.U"})")
        TEXT(R"(]})");
    TSharedPtr<FJsonObject> Batch;
    if (!TestTrue(TEXT("fixture JSON"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Good), Batch) && Batch.IsValid())) return false;
    FMaterialEditBatch Parsed;
    FString Error;
    if (!TestTrue(TEXT("valid operations"), ParseMaterialBatch(Batch.ToSharedRef(), Parsed, Error) && Parsed.Operations.Num() == 4)) return false;
    TestEqual(TEXT("Amount"), Parsed.Operations[0].Kind, FString(TEXT("scalar")));
    TestEqual(TEXT("Tint"), Parsed.Operations[1].Kind, FString(TEXT("vector")));
    TestEqual(TEXT("Enabled"), Parsed.Operations[2].Kind, FString(TEXT("static_switch")));
    TestEqual(TEXT("Icon"), Parsed.Operations[3].Kind, FString(TEXT("texture")));

    auto RejectChange = [&](const TCHAR* Label, const TCHAR* From, const TCHAR* To)
    {
        const FString Changed = Good.Replace(From, To, ESearchCase::CaseSensitive);
        TSharedPtr<FJsonObject> Invalid;
        if (!TestTrue(Label, FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Changed), Invalid) && Invalid.IsValid())) return;
        TestFalse(Label, ParseMaterialBatch(Invalid.ToSharedRef(), Parsed, Error));
        TestEqual(Label, Error, FString(TEXT("invalid_material_batch")));
    };
    RejectChange(TEXT("scalar precision"), TEXT(R"("value":0.5)"), TEXT(R"("value":0.1)"));
    RejectChange(TEXT("short color"), TEXT(R"([1,0,0,1])"), TEXT(R"([1,0,0])"));
    RejectChange(TEXT("switch source mismatch"), TEXT(R"("resolved_guid":"11111111111111111111111111111111")"), TEXT(R"("resolved_guid":"22222222222222222222222222222222")"));
    RejectChange(TEXT("texture outside Game"), TEXT(R"(/Game/U.U)"), TEXT(R"(/Engine/U.U)"));
    RejectChange(TEXT("wrong global index"), TEXT(R"("index":-1)"), TEXT(R"("index":0)"));
    RejectChange(TEXT("duplicate opId"), TEXT(R"("opId":"Tint")"), TEXT(R"("opId":"Amount")"));

    auto Capture = [](void* Ctx, const char* Bytes, unsigned Count)
    {
        FUTF8ToTCHAR Text(Bytes, Count);
        *static_cast<FString*>(Ctx) += FString(Text.Length(), Text.Get());
    };
    FString Description;
    TestEqual(TEXT("describe"), UE427OpsDescribe(nullptr, 0, &Description, Capture), 0);
    TestEqual(TEXT("exact declaration"), Description,
        FString(TEXT(R"({"abiVersion":"ue427-ops-abi-v1","domain":"MaterialOps","operations":["material_batch","read_material_structure"],"capabilities":["material_batch_v5","material_structure_v4"]})")));
    TestEqual(TEXT("reject describe payload"), UE427OpsDescribe("x", 1, &Description, Capture), 1);
    TestEqual(TEXT("reject missing emitter"), UE427OpsDescribe(nullptr, 0, nullptr, nullptr), 1);
    Error.Reset();
    TestEqual(TEXT("empty input"), UE427OpsValidate(nullptr, 0, &Error, Capture), 1);
    TestEqual(TEXT("empty input code"), Error, FString(TEXT("invalid_request_json")));
    const auto Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), TEXT("id"));
    Body->SetStringField(TEXT("session"), TEXT("session"));
    Body->SetStringField(TEXT("project"), TEXT("C:/Example/Test.uproject"));
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    Body->SetStringField(TEXT("operation"), TEXT("material_batch"));
    Body->SetObjectField(TEXT("batch"), Batch);
    auto Validate = [&]()
    {
        FString Text;
        if (!FJsonSerializer::Serialize(Body, TJsonWriterFactory<>::Create(&Text))) return -1;
        Error.Reset();
        FTCHARToUTF8 Input(*Text);
        return UE427OpsValidate(Input.Get(), Input.Length(), &Error, Capture);
    };
    TestEqual(TEXT("valid batch"), Validate(), 0);
    TestTrue(TEXT("no output on success"), Error.IsEmpty());
    Batch->SetBoolField(TEXT("compileAfter"), true);
    TestEqual(TEXT("invalid material batch"), Validate(), 1);
    TestEqual(TEXT("material batch error"), Error, FString(TEXT("invalid_material_batch")));
    Body->SetStringField(TEXT("operation"), TEXT("read_material_structure"));
    TestEqual(TEXT("batch in structure read"), Validate(), 1);
    TestEqual(TEXT("read whitelist"), Error, FString(TEXT("invalid_material_fields")));
    Body->RemoveField(TEXT("batch"));
    Body->SetStringField(TEXT("name"), TEXT("Tint"));
    Body->SetStringField(TEXT("kind"), TEXT("vector"));
    Body->SetStringField(TEXT("association"), TEXT("layer"));
    Body->SetNumberField(TEXT("index"), 3);
    TestEqual(TEXT("last valid layer"), Validate(), 0);
    Body->SetNumberField(TEXT("index"), 4);
    TestEqual(TEXT("layer out of range"), Validate(), 1);
    TestEqual(TEXT("layer identity"), Error, FString(TEXT("invalid_material_identity")));
    Body->SetNumberField(TEXT("index"), 0);
    Body->SetStringField(TEXT("kind"), TEXT("static_switch"));
    TestEqual(TEXT("layer switch"), Validate(), 1);
    TestEqual(TEXT("switch identity"), Error, FString(TEXT("invalid_material_identity")));
    Body->SetStringField(TEXT("kind"), TEXT("other"));
    TestEqual(TEXT("invalid kind"), Validate(), 1);
    TestEqual(TEXT("kind validation"), Error, FString(TEXT("invalid_material_kind")));
    Body->SetStringField(TEXT("kind"), TEXT("scalar"));
    Body->SetStringField(TEXT("association"), TEXT("global"));
    Body->SetNumberField(TEXT("index"), -1);
    TestEqual(TEXT("global scalar"), Validate(), 0);
    Body->SetStringField(TEXT("name"), TEXT(" Tint"));
    TestEqual(TEXT("untrimmed name"), Validate(), 1);
    TestEqual(TEXT("name validation"), Error, FString(TEXT("invalid_material_name")));
    Body->RemoveField(TEXT("session"));
    TestEqual(TEXT("session required"), Validate(), 1);
    TestEqual(TEXT("session first"), Error, FString(TEXT("material_requires_session")));
    Body->SetStringField(TEXT("operation"), TEXT("status"));
    TestEqual(TEXT("foreign operation"), Validate(), 1);
    TestEqual(TEXT("unknown operation"), Error, FString(TEXT("legacy_read_operation_disabled")));
    return !HasAnyErrors();
}
#endif
