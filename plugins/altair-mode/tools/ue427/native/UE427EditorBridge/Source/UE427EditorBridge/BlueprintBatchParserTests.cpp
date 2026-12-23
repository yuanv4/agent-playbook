#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintBatchInternal.h"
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
