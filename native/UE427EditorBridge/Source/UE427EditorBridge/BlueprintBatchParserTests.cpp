#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintBatchInternal.h"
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

    const FString UnLua = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"bind","op":"unlua_bind","expectedModule":"","module":"Flight._Entry9"},{"opId":"rebind","op":"unlua_bind","expectedModule":"Flight._Entry9","module":"Flight._entry9"}]})");
    FEditBatch Binding;
    if (!TestTrue(TEXT("bind and case-sensitive rebind parse"), Parse(UnLua, Binding))) return false;
    TestEqual(TEXT("requested module is preserved"), Binding.Operations[1].Data.Get<FBatchUnLuaBind>().Module, FString(TEXT("Flight._entry9")));
    TArray<FOperationResult> Results; Results.SetNum(2);
    TArray<int32> Projection;
    BlueprintBatchImplementation::BuildBlueprintEndProjection({}, Binding.Operations, Results, Projection);
    TestTrue(TEXT("only the latest asset binding is observed"), Projection.Num() == 1 && Projection[0] == 1);
    for (const TCHAR* Invalid : { TEXT(""), TEXT(".Flight"), TEXT("Flight."), TEXT("Flight..Entry"), TEXT("Flight.9Entry"), TEXT("Flight/Entry"), TEXT("Flight-Entry"), TEXT("Flight._Entry9") })
    {
        FEditBatch Rejected;
        TestFalse(FString::Printf(TEXT("invalid or unchanged module %s"), Invalid), Parse(UnLua.Replace(TEXT("Flight._entry9"), Invalid, ESearchCase::CaseSensitive), Rejected));
    }
    FEditBatch NonString;
    TestFalse(TEXT("module must be a JSON string"), Parse(UnLua.Replace(TEXT("\"Flight._entry9\""), TEXT("true"), ESearchCase::CaseSensitive), NonString));
    FEditBatch MaxLength, ExcessLength;
    TestTrue(TEXT("256 character module allowed"), Parse(UnLua.Replace(TEXT("Flight._entry9"), *FString::ChrN(256, TEXT('a')), ESearchCase::CaseSensitive), MaxLength));
    TestFalse(TEXT("257 character module rejected"), Parse(UnLua.Replace(TEXT("Flight._entry9"), *FString::ChrN(257, TEXT('a')), ESearchCase::CaseSensitive), ExcessLength));
    return true;
}
#endif
