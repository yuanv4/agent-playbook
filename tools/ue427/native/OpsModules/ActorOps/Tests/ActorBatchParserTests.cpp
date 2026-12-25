#if WITH_DEV_AUTOMATION_TESTS
#include "../ActorBatch.h"
#include "../ActorOpsEntry.h"
#include "Containers/StringConv.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FActorBatchParserTest, "UE427EditorBridge.Actor.BatchParser", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FActorBatchParserTest::RunTest(const FString&)
{
    const FString Good =
        TEXT(R"({"expectedDirty":false,"operations":[)")
        TEXT(R"({"opId":"move","op":"set_transform","actor":{"label":"Door"},"space":"world","expected":{"location":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1]},"value":{"location":[10,0,0],"rotation":[0,0,0],"scale":[1,1,1]}},)")
        TEXT(R"({"opId":"set","op":"set_property","actor":{"label":"Door"},"property":"Count","expected":{"type":"int","value":0},"value":{"type":"int","value":1}},)")
        TEXT(R"({"opId":"attach","op":"set_attachment","actor":{"label":"Door"},"expectedParent":null,"parent":{"label":"Frame"}},)")
        TEXT(R"({"opId":"spawn","op":"spawn_actor","classPath":"/Script/Engine.Actor","label":"Spare"},)")
        TEXT(R"({"opId":"remove","op":"delete_actor","actor":{"objectPath":"/Game/Map.Map:PersistentLevel.OldDoor"}})")
        TEXT(R"(]})");
    TSharedPtr<FJsonObject> Batch;
    if (!TestTrue(TEXT("fixture JSON"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Good), Batch) && Batch.IsValid())) return false;
    FActorEditBatch Parsed;
    FString Error;
    if (!TestTrue(TEXT("valid operations"), ParseActorBatch(Batch.ToSharedRef(), Parsed, Error) && Parsed.Operations.Num() == 5)) return false;
    TestTrue(TEXT("set_transform"), Parsed.Operations[0].Data.IsType<FActorSetTransformOp>());
    TestTrue(TEXT("set_property"), Parsed.Operations[1].Data.IsType<FActorSetPropertyOp>());
    TestTrue(TEXT("set_attachment"), Parsed.Operations[2].Data.IsType<FActorSetAttachmentOp>());
    TestTrue(TEXT("spawn_actor"), Parsed.Operations[3].Data.IsType<FActorSpawnOp>());
    TestTrue(TEXT("delete_actor"), Parsed.Operations[4].Data.IsType<FActorDeleteOp>());

    auto RejectChange = [&](const TCHAR* Label, const TCHAR* From, const TCHAR* To)
    {
        const FString Changed = Good.Replace(From, To, ESearchCase::CaseSensitive);
        TSharedPtr<FJsonObject> Invalid;
        if (!TestTrue(Label, FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Changed), Invalid) && Invalid.IsValid())) return;
        TestFalse(Label, ParseActorBatch(Invalid.ToSharedRef(), Parsed, Error));
        TestEqual(Label, Error, FString(TEXT("invalid_actor_batch")));
    };
    RejectChange(TEXT("missing space"), TEXT(R"("space":"world",)"), TEXT(R"()"));
    RejectChange(TEXT("wrong vector length"), TEXT(R"([10,0,0])"), TEXT(R"([10,0])"));
    RejectChange(TEXT("integer overflow"), TEXT(R"("value":1)"), TEXT(R"("value":2147483648)"));
    RejectChange(TEXT("duplicate opId"), TEXT(R"("opId":"spawn")"), TEXT(R"("opId":"move")"));
    RejectChange(TEXT("relative class"), TEXT(R"(/Script/Engine.Actor)"), TEXT(R"(Engine.Actor)"));
    RejectChange(TEXT("missing subobject"), TEXT(R"(/Game/Map.Map:PersistentLevel.OldDoor)"), TEXT(R"(/Game/Map.Map)"));
    RejectChange(TEXT("unexpected field"), TEXT(R"("label":"Spare")"), TEXT(R"("label":"Spare","extra":true)"));

    auto Capture = [](void* Ctx, const char* Bytes, unsigned Count)
    {
        FUTF8ToTCHAR Text(Bytes, Count);
        *static_cast<FString*>(Ctx) += FString(Text.Length(), Text.Get());
    };
    FString Description;
    TestEqual(TEXT("describe"), UE427OpsDescribe(nullptr, 0, &Description, Capture), 0);
    TestEqual(TEXT("exact declaration"), Description,
        FString(TEXT(R"({"abiVersion":"ue427-ops-abi-v1","domain":"ActorOps","operations":["actor_batch"],"capabilities":["actor_batch_v1"]})")));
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
    Body->SetStringField(TEXT("operation"), TEXT("actor_batch"));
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
    Body->SetStringField(TEXT("asset"), TEXT("/Temp/Untitled_1"));
    TestEqual(TEXT("temporary world"), Validate(), 0);
    Body->SetStringField(TEXT("asset"), TEXT("/Engine/Test"));
    TestEqual(TEXT("wrong root"), Validate(), 1);
    TestEqual(TEXT("asset error"), Error, FString(TEXT("invalid_actor_batch")));
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    Batch->RemoveField(TEXT("operations"));
    TestEqual(TEXT("missing operations"), Validate(), 1);
    TestEqual(TEXT("actor batch error"), Error, FString(TEXT("invalid_actor_batch")));
    Body->SetBoolField(TEXT("save"), true);
    TestEqual(TEXT("no implicit save"), Validate(), 1);
    TestEqual(TEXT("fields checked first"), Error, FString(TEXT("invalid_batch_fields")));
    Body->RemoveField(TEXT("session"));
    TestEqual(TEXT("session required"), Validate(), 1);
    TestEqual(TEXT("session first"), Error, FString(TEXT("batch_requires_session")));
    return !HasAnyErrors();
}
#endif
