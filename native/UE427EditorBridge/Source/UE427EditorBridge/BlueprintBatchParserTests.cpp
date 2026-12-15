#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintBatch.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintBatchParserTest, "UE427EditorBridge.Stage2.BatchInput", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBlueprintBatchParserTest::RunTest(const FString&)
{
    auto Parse = [&](const FString& Json, FEditBatch& Batch) {
        TSharedPtr<FJsonObject> Root; const auto Reader = TJsonReaderFactory<>::Create(Json);
        if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return false;
        FString Error; return ParseBlueprintBatch(Root.ToSharedRef(), Batch, Error);
    };
    const FString Good = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"v","op":"add_variable","name":"Health","type":{"category":"int","container":"none"}},{"opId":"g","op":"add_getter","graph":{"name":"EventGraph"},"variable":{"$ref":{"opId":"v","field":"variable"}},"x":0,"y":0}]})");
    FEditBatch Batch; if (!TestTrue(TEXT("valid ordered identity reference"), Parse(Good, Batch))) return false;
    TestEqual(TEXT("two operations"), Batch.Operations.Num(), 2); TestTrue(TEXT("default compile"), Batch.bCompileAfter);
    TestTrue(TEXT("first operation is variable"), Batch.Operations[0].Data.IsType<FAddBatchVariable>());
    FEditBatch WrongField; TestFalse(TEXT("reference field cannot be invented"), Parse(Good.Replace(TEXT("\"field\":\"variable\""), TEXT("\"field\":\"node\"")), WrongField));
    FEditBatch WrongOp; TestFalse(TEXT("reference cannot point forward or to itself"), Parse(Good.Replace(TEXT("\"opId\":\"v\",\"field\""), TEXT("\"opId\":\"g\",\"field\"")), WrongOp));
    FEditBatch Extra; TestFalse(TEXT("unrecognized fields rejected"), Parse(Good.Replace(TEXT("\"expectedDirty\":false"), TEXT("\"extra\":true,\"expectedDirty\":false")), Extra));
    const FString SlotBatch = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_slot_add","host":{"name":"Host"},"slot":"Body","name":"Content","class":"/Script/UMG.Button"},{"opId":"b","op":"widget_slot_clear","host":{"name":"Host"},"slot":"Body","expectedContent":{"$ref":{"opId":"a","field":"widget"}}}]})");
    FEditBatch ValidSlot; TestTrue(TEXT("named slot operations parse"), Parse(SlotBatch, ValidSlot));
    FEditBatch NoCompile; TestFalse(TEXT("named slot requires compile"), Parse(SlotBatch.Replace(TEXT("\"expectedDirty\":false"), TEXT("\"expectedDirty\":false,\"compileAfter\":false")), NoCompile));
    const FString ComponentBatch = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"component","op":"component_set","component":{"guid":"0123456789abcdef0123456789abcdef"},"property":"RelativeLocation.X","expected":{"type":"float","value":0},"value":{"type":"float","value":3.5}}]})");
    FEditBatch Component; TestTrue(TEXT("component scalar parses"), Parse(ComponentBatch, Component));
    FEditBatch ComponentWrong; TestFalse(TEXT("component value type must match"), Parse(ComponentBatch.Replace(TEXT("\"type\":\"float\",\"value\":3.5"), TEXT("\"type\":\"int\",\"value\":3")), ComponentWrong));
    return true;
}
#endif
