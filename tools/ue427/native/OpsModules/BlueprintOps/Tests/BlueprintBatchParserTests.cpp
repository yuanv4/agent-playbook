#if WITH_DEV_AUTOMATION_TESTS
#include "../BlueprintBatchInternal.h"
#include "../BlueprintOpsEntry.h"
#include "Containers/StringConv.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphNode_Comment.h"
#include "EdGraphSchema_K2.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "K2Node_IfThenElse.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonSerializer.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintOpsRequestTest, "UE427EditorBridge.Blueprint.OpsRequests", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBlueprintOpsRequestTest::RunTest(const FString&)
{
    auto Capture = [](void* Ctx, const char* Bytes, unsigned Count)
    {
        FUTF8ToTCHAR Text(Bytes, Count);
        *static_cast<FString*>(Ctx) += FString(Text.Length(), Text.Get());
    };
    FString Description;
    TestEqual(TEXT("describe"), UE427OpsDescribe(nullptr, 0, &Description, Capture), 0);
    TestEqual(TEXT("exact declaration"), Description,
        FString(TEXT(R"({"abiVersion":"ue427-ops-abi-v1","domain":"BlueprintOps","operations":["create_blueprint","blueprint_batch","read_blueprint_structure","discover_blueprint_graph"],"capabilities":["blueprint_create_v3","blueprint_batch_v4","blueprint_unlua_bind_v1","blueprint_delete_nodes_v1","widget_set_variable_v1","widget_animation_playback_range_v1","blueprint_structure_v3","blueprint_graph_discovery_v2"]})")));
    TestEqual(TEXT("reject describe payload"), UE427OpsDescribe("x", 1, &Description, Capture), 1);
    TestEqual(TEXT("reject missing emitter"), UE427OpsDescribe(nullptr, 0, nullptr, nullptr), 1);
    FString Error;
    TestEqual(TEXT("empty input"), UE427OpsValidate(nullptr, 0, &Error, Capture), 1);
    TestEqual(TEXT("empty input code"), Error, FString(TEXT("invalid_request_json")));
    const auto Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), TEXT("id"));
    Body->SetStringField(TEXT("session"), TEXT("session"));
    Body->SetStringField(TEXT("project"), TEXT("C:/Example/Test.uproject"));
    Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    auto Validate = [&]()
    {
        FString Text;
        if (!FJsonSerializer::Serialize(Body, TJsonWriterFactory<>::Create(&Text))) return -1;
        Error.Reset();
        FTCHARToUTF8 Input(*Text);
        return UE427OpsValidate(Input.Get(), Input.Length(), &Error, Capture);
    };

    Body->SetStringField(TEXT("operation"), TEXT("read_blueprint_structure"));
    TestEqual(TEXT("structure read"), Validate(), 0);
    Body->SetStringField(TEXT("parent_class"), TEXT("/Script/UMG.UserWidget"));
    TestEqual(TEXT("creation field on read"), Validate(), 1);
    TestEqual(TEXT("read whitelist"), Error, FString(TEXT("invalid_structure_read_fields")));
    Body->SetStringField(TEXT("operation"), TEXT("create_blueprint"));
    TestEqual(TEXT("widget parent requires explicit kind"), Validate(), 1);
    TestEqual(TEXT("kind mismatch"), Error, FString(TEXT("invalid_blueprint_create")));
    Body->SetStringField(TEXT("blueprint_kind"), TEXT("widget_blueprint"));
    TestEqual(TEXT("widget creation"), Validate(), 0);
    Body->RemoveField(TEXT("parent_class"));
    Body->RemoveField(TEXT("blueprint_kind"));

    Body->SetStringField(TEXT("operation"), TEXT("discover_blueprint_graph"));
    const auto Graph = MakeShared<FJsonObject>();
    Graph->SetStringField(TEXT("name"), TEXT("EventGraph"));
    Body->SetObjectField(TEXT("graph"), Graph);
    Body->SetStringField(TEXT("query"), TEXT("Door"));
    Body->SetNumberField(TEXT("limit"), 100);
    TestEqual(TEXT("graph discovery"), Validate(), 0);
    Body->SetStringField(TEXT("owner"), TEXT("relative"));
    TestEqual(TEXT("invalid owner"), Validate(), 1);
    TestEqual(TEXT("owner error"), Error, FString(TEXT("invalid_graph_discovery_owner")));
    Body->SetNumberField(TEXT("limit"), 101);
    TestEqual(TEXT("invalid limit"), Validate(), 1);
    TestEqual(TEXT("limit precedes owner"), Error, FString(TEXT("invalid_graph_discovery")));
    for (const TCHAR* Key : { TEXT("graph"), TEXT("owner"), TEXT("query"), TEXT("limit") }) Body->RemoveField(Key);
    Body->SetStringField(TEXT("operation"), TEXT("blueprint_batch"));
    Body->SetObjectField(TEXT("batch"), MakeShared<FJsonObject>());
    TestEqual(TEXT("empty edit batch"), Validate(), 1);
    TestEqual(TEXT("batch error"), Error, FString(TEXT("invalid_edit_batch")));
    TSharedPtr<FJsonObject> Batch;
    const FString Good = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"f","op":"add_function","name":"Test"}]})");
    if (!TestTrue(TEXT("fixture JSON"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Good), Batch) && Batch.IsValid())) return false;
    Body->SetObjectField(TEXT("batch"), Batch);
    TestEqual(TEXT("valid batch"), Validate(), 0);
    TestTrue(TEXT("no output on success"), Error.IsEmpty());
    Body->RemoveField(TEXT("session"));
    TestEqual(TEXT("session required"), Validate(), 1);
    TestEqual(TEXT("session first"), Error, FString(TEXT("batch_requires_session")));
    Body->SetStringField(TEXT("operation"), TEXT("status"));
    TestEqual(TEXT("foreign operation"), Validate(), 1);
    TestEqual(TEXT("unknown operation"), Error, FString(TEXT("legacy_read_operation_disabled")));
    return !HasAnyErrors();
}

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

    const FString Delete = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"clear","op":"delete_nodes","graph":{"name":"EventGraph"},"expectedNodeCount":2,"nodeGuids":["0123456789abcdef0123456789abcdef","11111111111111111111111111111111"]}]})");
    FEditBatch Deletion, Duplicate, NoDeleteCompile;
    if (!TestTrue(TEXT("deletion parses"), Parse(Delete, Deletion))) return false;
    TestEqual(TEXT("both targets parsed"), Deletion.Operations[0].Data.Get<FBatchDeleteNodes>().NodeGuids.Num(), 2);
    TestFalse(TEXT("normalized duplicates rejected"), Parse(Delete.Replace(TEXT("11111111111111111111111111111111"), TEXT("01234567-89AB-CDEF-0123-456789ABCDEF")), Duplicate));
    TestFalse(TEXT("deletion requires compile"), Parse(Delete.Replace(TEXT("\"expectedDirty\":false"), TEXT("\"expectedDirty\":false,\"compileAfter\":false")), NoDeleteCompile));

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

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintBatchDeleteNodesTest, "UE427EditorBridge.Blueprint.DeleteNodes",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBlueprintBatchDeleteNodesTest::RunTest(const FString&)
{
    using namespace BlueprintBatchImplementation;
    UPackage* Package = CreatePackage(*(TEXT("/Temp/DeleteNodes_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_DeleteNodes"),
        BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("DeleteNodesTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    FBatchContext Context; Context.AssetPath = BP->GetPathName(); Context.Original = BP;
    FOperationResult Created; FString Error;
    if (!TestTrue(TEXT("create function"), AddFunction(Context, { TEXT("GetModuleName") }, Created, Error))) return false;
    FBatchDeleteNodes Edit; Edit.Graph.Value = TEXT("GetModuleName");
    UEdGraph* FunctionGraph = Graph(Context, Edit.Graph);
    if (!TestTrue(TEXT("function has entry"), FunctionGraph && FunctionGraph->Nodes.Num() > 0)) return false;
    const TArray<UEdGraphNode*> OriginalNodes = FunctionGraph->Nodes;
    Edit.ExpectedNodeCount = OriginalNodes.Num(); Edit.NodeGuids.Add(OriginalNodes[0]->NodeGuid);
    FOperationResult Result;
    TestFalse(TEXT("reject function graph"), DeleteNodes(Context, Edit, Result, Error));
    TestEqual(TEXT("event graph required"), Error, FString(TEXT("delete_nodes_requires_event_graph")));

    UEdGraph* Events = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("DeleteEvents"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    FBlueprintEditorUtils::AddUbergraphPage(BP, Events);
    Edit.Graph.Value = Events->GetName(); Edit.NodeGuids.Reset();
    UK2Node_IfThenElse* A = NewObject<UK2Node_IfThenElse>(Events);
    UK2Node_IfThenElse* B = NewObject<UK2Node_IfThenElse>(Events);
    UEdGraphNode_Comment* Comment = NewObject<UEdGraphNode_Comment>(Events);
    UEdGraphNode* Nodes[] = { A, B, Comment };
    for (UEdGraphNode* N : Nodes)
    {
        Events->AddNode(N, false, false); N->CreateNewGuid(); N->AllocateDefaultPins();
        Edit.NodeGuids.Add(N->NodeGuid);
    }
    A->GetThenPin()->MakeLinkTo(B->FindPinChecked(UEdGraphSchema_K2::PN_Execute));
    Edit.ExpectedNodeCount = 4;
    TestFalse(TEXT("reject stale count"), DeleteNodes(Context, Edit, Result, Error));
    Edit.ExpectedNodeCount = 3; Edit.NodeGuids.Last() = OriginalNodes[0]->NodeGuid;
    TestFalse(TEXT("reject foreign node before removing anything"), DeleteNodes(Context, Edit, Result, Error));
    TestFalse(TEXT("no mutation attempted"), Result.bMutationAttempted);
    TestEqual(TEXT("graph unchanged"), Events->Nodes.Num(), 3);
    Edit.NodeGuids.Last() = Comment->NodeGuid;
    if (!TestTrue(TEXT("delete linked nodes and comment"), DeleteNodes(Context, Edit, Result, Error))) return false;
    TestEqual(TEXT("event graph empty"), Events->Nodes.Num(), 0);
    TestTrue(TEXT("function preserved"), BP->FunctionGraphs.Contains(FunctionGraph) && FunctionGraph->Nodes == OriginalNodes);
    FBatchOperation Op; Op.Data.Set<FBatchDeleteNodes>(MoveTemp(Edit));
    TestTrue(TEXT("deletion observable"), ObserveBlueprintEndOperation(Context, Op, Result).IsValid());
    return true;
}
#endif
