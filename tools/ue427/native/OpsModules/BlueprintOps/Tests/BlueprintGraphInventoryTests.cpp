#if WITH_DEV_AUTOMATION_TESTS
#include "../BlueprintGraphInventory.h"
#include "../BlueprintStructure.h"
#include "../BlueprintDiscovery.h"
#include "../BlueprintBatchInternal.h"
#include "K2Node_CallFunction.h"
#include "EdGraphSchema_K2.h"
#include "UObject/Package.h"
#include "Misc/AutomationTest.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintGraphInventoryTest, "UE427EditorBridge.Stage2.GraphInventory", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FBlueprintGraphInventoryTest::RunTest(const FString&)
{
    UBlueprint* BP = NewObject<UBlueprint>();
    UEdGraph* A = NewObject<UEdGraph>(BP); UEdGraph* B = NewObject<UEdGraph>(BP);
    BP->FunctionGraphs.Add(A); A->SubGraphs.Add(B); BP->MacroGraphs.Add(B);
    FBlueprintGraphInventory Shared = CollectBlueprintGraphs(BP);
    TestTrue(TEXT("shared reference is complete"), Shared.bComplete); TestEqual(TEXT("shared graph is deduplicated"), Shared.Graphs.Num(), 2);
    B->SubGraphs.Add(A); FBlueprintGraphInventory Cycle = CollectBlueprintGraphs(BP);
    TestFalse(TEXT("cycle is incomplete"), Cycle.bComplete); TestTrue(TEXT("cycle is identified"), Cycle.bCycle); B->SubGraphs.Empty();
    BP->UbergraphPages.Add(nullptr); FBlueprintGraphInventory Invalid = CollectBlueprintGraphs(BP);
    TestFalse(TEXT("null root is incomplete"), Invalid.bComplete); TestEqual(TEXT("null root counted"), Invalid.Invalid, 1); BP->UbergraphPages.Empty();
    FBlueprintGraphInventory Limited = CollectBlueprintGraphs(BP, 1);
    TestFalse(TEXT("work budget makes traversal incomplete"), Limited.bComplete); TestTrue(TEXT("budget exhaustion is identified"), Limited.bBudgetExhausted);
    const FString Name = TEXT("Stage2BadLink_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    const FString Path = TEXT("/Game/") + Name; UPackage* Package = CreatePackage(*Path);
    UBlueprint* ReadBP = NewObject<UBlueprint>(Package, *Name); UEdGraph* Graph = NewObject<UEdGraph>(ReadBP); ReadBP->UbergraphPages.Add(Graph);
    UK2Node_CallFunction* Node = NewObject<UK2Node_CallFunction>(Graph); Graph->Nodes.Add(Node);
    UEdGraphPin* Pin = Node->CreatePin(EGPD_Output, UEdGraphSchema_K2::PC_Boolean, TEXT("Output"));
    UEdGraphPin* Orphan = Node->CreatePin(EGPD_Input, UEdGraphSchema_K2::PC_Boolean, TEXT("Orphan"));
    Pin->LinkedTo.Add(Orphan); Orphan->SetOwningNode(nullptr);
    auto Out = MakeShared<FJsonObject>(); FString Error;
    TestTrue(TEXT("read with unowned link returns"), ReadBlueprintStructure(Path, Out, Error));
    const TSharedPtr<FJsonObject>* Omissions = nullptr;
    if (TestTrue(TEXT("omissions present"), Out->TryGetObjectField(TEXT("omissions"), Omissions) && Omissions && Omissions->IsValid())) {
        TestEqual(TEXT("unowned link counted"), static_cast<int32>((*Omissions)->GetNumberField(TEXT("invalid_links"))), 1);
        TestFalse(TEXT("read reports incomplete"), Out->GetBoolField(TEXT("complete_for_scope")));
    }
    Orphan->SetOwningNode(Node); Pin->LinkedTo.Empty();
    Graph->GraphGuid = FGuid::NewGuid(); FBatchSelector Selector; Selector.Value = Graph->GetName();
    BlueprintBatchImplementation::FBatchContext Context; Context.AssetPath = Path + TEXT(".") + Name; Context.Original = ReadBP;
    TestTrue(TEXT("valid graph selector resolves"), BlueprintBatchImplementation::Graph(Context, Selector) == Graph);
    Graph->SubGraphs.Add(Graph);
    TestTrue(TEXT("cycle prevents graph selection"), BlueprintBatchImplementation::Graph(Context, Selector) == nullptr);
    auto Discovery = MakeShared<FJsonObject>(); Error.Empty();
    TestFalse(TEXT("cycle prevents discovery"), DiscoverBlueprintGraph(Path, Selector, TEXT(""), TEXT(""), 10, Discovery, Error));
    TestEqual(TEXT("cycle rejected at graph boundary"), Error, FString(TEXT("graph_not_unique_or_missing")));
    FEditBatch Batch; Batch.bExpectedDirty = Package->IsDirty(); FBatchOperation Op; Op.OpId = TEXT("v"); FAddBatchVariable Variable; Variable.Name = TEXT("MustNotExist"); Variable.Type.Key.Category = TEXT("int"); Variable.Type.Container = TEXT("none"); Op.Data.Set<FAddBatchVariable>(MoveTemp(Variable)); Batch.Operations.Add(MoveTemp(Op));
    auto Edited = MakeShared<FJsonObject>(); Error.Empty();
    TestFalse(TEXT("cycle prevents edit"), ExecuteBlueprintBatch(Path, Batch, Edited, Error));
    TestEqual(TEXT("edit rejects incomplete inventory"), Error, FString(TEXT("graph_inventory_incomplete")));
    TestEqual(TEXT("bad graph was not compiled"), Edited->GetObjectField(TEXT("compile"))->GetStringField(TEXT("status")), FString(TEXT("not_attempted")));
    Graph->SubGraphs.Empty();
    return true;
}
#endif
