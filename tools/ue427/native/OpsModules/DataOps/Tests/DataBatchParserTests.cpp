#if WITH_DEV_AUTOMATION_TESTS
#include "../DataBatch.h"
#include "../DataOpsEntry.h"
#include "Containers/StringConv.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataBatchParserTest, "UE427EditorBridge.Data.BatchParser", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataBatchParserTest::RunTest(const FString&)
{
    const FString Good =
        TEXT(R"({"expectedDirty":false,"operations":[)")
        TEXT(R"({"opId":"scalar","op":"set_scalar","target":{"field":"Count","owner":"/Script/Test.Asset"},"expected":{"type":"int","value":1},"value":{"type":"int","value":2}},)")
        TEXT(R"({"opId":"struct","op":"set_struct","target":{"field":"Nested","owner":"/Script/Test.Asset"},"expected":{"type":"struct","structPath":"/Script/Test.Row","fields":{"Count":{"owner":"/Script/Test.Row","value":{"type":"int","value":1}}}},"value":{"type":"struct","structPath":"/Script/Test.Row","fields":{"Count":{"owner":"/Script/Test.Row","value":{"type":"int","value":2}}}}},)")
        TEXT(R"({"opId":"container","op":"set_container","target":{"field":"List","owner":"/Script/Test.Asset"},"expected":{"type":"scalar_array","elementType":"int","values":[{"type":"int","value":1}]},"value":{"type":"scalar_array","elementType":"int","values":[{"type":"int","value":2}]}},)")
        TEXT(R"({"opId":"reference","op":"set_reference","target":{"field":"Icon","owner":"/Script/Test.Asset"},"expected":{"type":"soft_ref","classPath":"/Script/Engine.Texture2D","objectPath":""},"value":{"type":"soft_ref","classPath":"/Script/Engine.Texture2D","objectPath":"/Game/T.T"}},)")
        TEXT(R"({"opId":"add","op":"add_row","target":{"row":"Copy","rowStruct":"/Script/Test.Row"},"sourceRow":"Source","expected":{"type":"row","structPath":"/Script/Test.Row","fields":{"Count":{"owner":"/Script/Test.Row","value":{"type":"int","value":1}}}}},)")
        TEXT(R"({"opId":"remove","op":"delete_row","target":{"row":"Old","rowStruct":"/Script/Test.Row"},"expected":{"type":"row","structPath":"/Script/Test.Row","fields":{"Count":{"owner":"/Script/Test.Row","value":{"type":"int","value":2}}}}})")
        TEXT(R"(]})");
    TSharedPtr<FJsonObject> Batch;
    if (!TestTrue(TEXT("fixture JSON"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Good), Batch) && Batch.IsValid())) return false;
    FDataEditBatch Parsed;
    FString Error;
    if (!TestTrue(TEXT("valid operations"), ParseDataBatch(Batch.ToSharedRef(), Parsed, Error) && Parsed.Operations.Num() == 6)) return false;
    TestTrue(TEXT("set_scalar"), Parsed.Operations[0].Kind == EDataValueKind::Scalar);
    TestTrue(TEXT("set_struct"), Parsed.Operations[1].Kind == EDataValueKind::Struct);
    TestTrue(TEXT("set_container"), Parsed.Operations[2].Kind == EDataValueKind::Container);
    TestTrue(TEXT("set_reference"), Parsed.Operations[3].Kind == EDataValueKind::Reference);
    TestTrue(TEXT("add_row"), Parsed.Operations[4].Kind == EDataValueKind::AddRow);
    TestTrue(TEXT("delete_row"), Parsed.Operations[5].Kind == EDataValueKind::DeleteRow);

    auto RejectChange = [&](const TCHAR* Label, const TCHAR* From, const TCHAR* To)
    {
        const FString Changed = Good.Replace(From, To, ESearchCase::CaseSensitive);
        TSharedPtr<FJsonObject> Invalid;
        if (!TestTrue(Label, FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Changed), Invalid) && Invalid.IsValid())) return;
        TestFalse(Label, ParseDataBatch(Invalid.ToSharedRef(), Parsed, Error));
        TestEqual(Label, Error, FString(TEXT("invalid_data_batch")));
    };
    RejectChange(TEXT("fractional int"), TEXT(R"("type":"int","value":2)"), TEXT(R"("type":"int","value":2.5)"));
    RejectChange(TEXT("invalid struct"), TEXT(R"("type":"struct","structPath":"/Script/Test.Row")"), TEXT(R"("type":"struct","structPath":"bad")"));
    RejectChange(TEXT("container mismatch"), TEXT(R"("elementType":"int")"), TEXT(R"("elementType":"bool")"));
    RejectChange(TEXT("invalid object path"), TEXT(R"(/Game/T.T)"), TEXT(R"(relative)"));
    RejectChange(TEXT("self copy"), TEXT(R"("sourceRow":"Source")"), TEXT(R"("sourceRow":"Copy")"));
    RejectChange(TEXT("invalid deletion target"), TEXT(R"("row":"Old")"), TEXT(R"("row":"None")"));
    RejectChange(TEXT("duplicate opId"), TEXT(R"("opId":"add")"), TEXT(R"("opId":"remove")"));

    auto Capture = [](void* Ctx, const char* Bytes, unsigned Count)
    {
        FUTF8ToTCHAR Text(Bytes, Count);
        *static_cast<FString*>(Ctx) += FString(Text.Length(), Text.Get());
    };
    FString Description;
    TestEqual(TEXT("describe"), UE427OpsDescribe(nullptr, 0, &Description, Capture), 0);
    TestEqual(TEXT("exact declaration"), Description,
        FString(TEXT(R"({"abiVersion":"ue427-ops-abi-v1","domain":"DataOps","operations":["data_batch","read_data_structure"],"capabilities":["data_batch_typed_containers_v10","data_structure_typed_containers_v8"]})")));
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
    Body->SetStringField(TEXT("operation"), TEXT("data_batch"));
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
    Batch->RemoveField(TEXT("expectedDirty"));
    TestEqual(TEXT("dirty precondition required"), Validate(), 1);
    TestEqual(TEXT("data batch error"), Error, FString(TEXT("invalid_data_batch")));
    Body->SetStringField(TEXT("operation"), TEXT("read_data_structure"));
    TestEqual(TEXT("batch in structure read"), Validate(), 1);
    TestEqual(TEXT("read whitelist"), Error, FString(TEXT("invalid_data_read_fields")));
    Body->RemoveField(TEXT("batch"));
    Body->SetStringField(TEXT("row"), TEXT(" Source"));
    TestEqual(TEXT("untrimmed row"), Validate(), 1);
    TestEqual(TEXT("row validation"), Error, FString(TEXT("invalid_data_row")));
    Body->SetStringField(TEXT("row"), TEXT("Source"));
    TestEqual(TEXT("valid row"), Validate(), 0);
    Body->SetStringField(TEXT("asset"), TEXT("/Engine/Test"));
    TestEqual(TEXT("foreign target"), Validate(), 1);
    TestEqual(TEXT("target validation"), Error, FString(TEXT("invalid_data_read_target")));
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    Body->SetNumberField(TEXT("row"), 3);
    TestEqual(TEXT("row must be a string"), Validate(), 1);
    TestEqual(TEXT("row type"), Error, FString(TEXT("invalid_data_row")));
    Body->RemoveField(TEXT("session"));
    TestEqual(TEXT("session required"), Validate(), 1);
    TestEqual(TEXT("session first"), Error, FString(TEXT("data_read_requires_session")));
    Body->SetStringField(TEXT("operation"), TEXT("status"));
    TestEqual(TEXT("foreign operation"), Validate(), 1);
    TestEqual(TEXT("unknown operation"), Error, FString(TEXT("legacy_read_operation_disabled")));
    return !HasAnyErrors();
}
#endif
