#if WITH_DEV_AUTOMATION_TESTS
#include "MailboxConsumer.h"
#include "RequestExecutor.h"
#include "ReceiptBuilder.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "Misc/AutomationTest.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FRequestExecutionTest, "UE427EditorBridge.RequestExecution.AuthAndRecovery", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FRequestExecutionTest::RunTest(const FString&) {
    const FString Base = FPaths::Combine(FPlatformProcess::UserTempDir(), TEXT("UE427Execution_") + FGuid::NewGuid().ToString(EGuidFormats::Digits));
    FRequestExecutor Executor; if (!TestTrue(TEXT("start"), Executor.Start(Base))) return false;
    FMailboxConsumer Mailbox; if (!TestTrue(TEXT("mailbox"), Mailbox.Start(Base, Executor))) return false;
    const FString Id = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    auto Body = MakeShared<FJsonObject>(); Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1")); Body->SetStringField(TEXT("project"), Executor.GetProject()); Body->SetStringField(TEXT("session"), Executor.GetSession()); Body->SetStringField(TEXT("request_id"), Id); Body->SetStringField(TEXT("operation"), TEXT("status"));
    auto Envelope = MakeShared<FJsonObject>(); Envelope->SetStringField(TEXT("schema"), TEXT("ue427.transport.v2")); Envelope->SetObjectField(TEXT("request"), Body);
    auto Query = MakeShared<FJsonObject>(); Query->SetStringField(TEXT("schema"), TEXT("ue427.lookup.v2")); Query->SetStringField(TEXT("project"), Executor.GetProject()); Query->SetStringField(TEXT("session"), Executor.GetSession()); Query->SetStringField(TEXT("request_id"), Id);
    TestEqual(TEXT("bad token rejected"), Executor.Submit(Envelope, TEXT("bad"))->GetStringField(TEXT("state")), FString(TEXT("rejected")));
    TestEqual(TEXT("accepted"), Executor.Submit(Envelope, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("accepted")));
    TestEqual(TEXT("duplicate accepted only once"), Executor.Submit(Envelope, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("accepted")));
    Body->SetStringField(TEXT("extra"), TEXT("different")); TestEqual(TEXT("different content conflicts"), Executor.Submit(Envelope, Executor.GetToken())->GetStringField(TEXT("error")), FString(TEXT("request_id_conflict"))); Body->RemoveField(TEXT("extra"));
    Executor.Tick(); TestEqual(TEXT("completed"), Executor.Lookup(Query, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("completed")));
    TestEqual(TEXT("auth before history"), Executor.Lookup(Query, TEXT("bad"))->GetStringField(TEXT("state")), FString(TEXT("rejected")));
    TestEqual(TEXT("completed duplicate reads durable result"), Executor.Submit(Envelope, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("completed")));
    const FString ReceiptPath = Base / TEXT("receipts") / (Id + TEXT(".json"));
    TestTrue(TEXT("damage persisted receipt"), FFileHelper::SaveStringToFile(TEXT("{}"), *ReceiptPath));
    TestEqual(TEXT("damaged receipt is unknown"), Executor.Lookup(Query, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("unknown")));
    const FString PendingId = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens); Body->SetStringField(TEXT("request_id"), PendingId);
    TestEqual(TEXT("pending accepted"), Executor.Submit(Envelope, Executor.GetToken())->GetStringField(TEXT("state")), FString(TEXT("accepted")));
    const FString OldSession = Executor.GetSession(); FRequestExecutor Restarted; TestTrue(TEXT("restart"), Restarted.Start(Base));
    Query->SetStringField(TEXT("request_id"), PendingId); Query->SetStringField(TEXT("session"), OldSession);
    TestEqual(TEXT("uncompleted old claim unknown"), Restarted.Lookup(Query, Restarted.GetToken())->GetStringField(TEXT("state")), FString(TEXT("unknown")));
    TestEqual(TEXT("old session submit rejected"), Restarted.Submit(Envelope, Restarted.GetToken())->GetStringField(TEXT("state")), FString(TEXT("rejected")));
    IFileManager::Get().DeleteDirectory(*Base, false, true); return true;
}
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FMailboxReceiptTest, "UE427EditorBridge.Mailbox.ReceiptPublication", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FMailboxReceiptTest::RunTest(const FString&) {
    const FString Base = FPaths::Combine(FPlatformProcess::UserTempDir(), TEXT("UE427Receipt_") + FGuid::NewGuid().ToString(EGuidFormats::Digits));
    FRequestExecutor Executor; if (!TestTrue(TEXT("start"), Executor.Start(Base))) return false;
    FMailboxConsumer Consumer; if (!TestTrue(TEXT("mailbox"), Consumer.Start(Base, Executor))) return false;
    const FString Id = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens), Request = Base / TEXT("requests") / (Id + TEXT(".json")), Path = Base / TEXT("receipts") / (Id + TEXT(".json"));
    TestTrue(TEXT("write request"), FFileHelper::SaveStringToFile(TEXT("request"), *Request));
    FReceiptBuilder Receipt(TEXT("session"), TEXT("project")); Receipt.Begin(Id, TEXT("ok"), TEXT("café"));
    TestTrue(TEXT("publish"), Receipt.Publish(Request, Path)); TestFalse(TEXT("consumed"), FPaths::FileExists(Request));
    TArray<uint8> Bytes; TestTrue(TEXT("read bytes"), FFileHelper::LoadFileToArray(Bytes, *Path));
    bool bUtf8 = false; for (int32 I = 0; I + 1 < Bytes.Num(); ++I) if (Bytes[I] == 0xc3 && Bytes[I + 1] == 0xa9) bUtf8 = true;
    TestTrue(TEXT("UTF-8"), bUtf8); TestFalse(TEXT("no BOM"), Bytes.Num() >= 3 && Bytes[0] == 0xef && Bytes[1] == 0xbb && Bytes[2] == 0xbf);
    FString Before, After; FFileHelper::LoadFileToString(Before, *Path); FFileHelper::SaveStringToFile(TEXT("duplicate"), *Request);
    TestFalse(TEXT("existing receipt not replaced"), Receipt.Publish(Request, Path)); TestTrue(TEXT("failed publication keeps request"), FPaths::FileExists(Request));
    FFileHelper::LoadFileToString(After, *Path); TestEqual(TEXT("unchanged"), After, Before); TestFalse(TEXT("temporary cleaned"), FPaths::FileExists(Path + TEXT(".tmp")));
    IFileManager::Get().DeleteDirectory(*Base, false, true); return true;
}
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FMailboxPollTest, "UE427EditorBridge.Mailbox.AuthAndMalformed", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FMailboxPollTest::RunTest(const FString&) {
    const FString Base = FPaths::Combine(FPlatformProcess::UserTempDir(), TEXT("UE427Mailbox_") + FGuid::NewGuid().ToString(EGuidFormats::Digits));
    FRequestExecutor Executor; if (!TestTrue(TEXT("start"), Executor.Start(Base))) return false;
    FMailboxConsumer Consumer; if (!TestTrue(TEXT("mailbox"), Consumer.Start(Base, Executor))) return false;
    const FString A = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens), B = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    const FString Requests = Base / TEXT("requests"), APath = Requests / (A + TEXT(".json")), BPath = Requests / (B + TEXT(".json")), Temp = Requests / TEXT("ignored.json.tmp");
    TestTrue(TEXT("write malformed"), FFileHelper::SaveStringToFile(TEXT("{"), *APath));
    TestTrue(TEXT("write unauthorized"), FFileHelper::SaveStringToFile(TEXT("{\"token\":\"wrong\"}"), *BPath));
    TestTrue(TEXT("write temporary"), FFileHelper::SaveStringToFile(TEXT("unfinished"), *Temp));
    Consumer.PollOnce(); TestEqual(TEXT("one consumed per poll"), int32(FPaths::FileExists(APath)) + int32(FPaths::FileExists(BPath)), 1);
    Consumer.PollOnce(); TestFalse(TEXT("malformed consumed"), FPaths::FileExists(APath)); TestFalse(TEXT("unauthorized consumed"), FPaths::FileExists(BPath));
    TestTrue(TEXT("temporary ignored"), FPaths::FileExists(Temp));
    for (const FString& Id : { A, B }) {
        TestFalse(TEXT("no claim for invalid input"), FPaths::FileExists(Base / TEXT("claims") / (Id + TEXT(".json"))));
        TestFalse(TEXT("no receipt for invalid input"), FPaths::FileExists(Base / TEXT("receipts") / (Id + TEXT(".json"))));
    }
    IFileManager::Get().DeleteDirectory(*Base, false, true); return true;
}
#endif
