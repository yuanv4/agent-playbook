#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "BridgeUtils.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Engine/Blueprint.h"
#include "Misc/AutomationTest.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FCallNodePreconditionTest, "UE427EditorBridge.Graph.CallNodePreconditions", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FCallNodePreconditionTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint, TEXT("CallPreconditionGraph"));
    Graph->Schema = UEdGraphSchema_K2::StaticClass();
    Graph->bEditable = true;
    Graph->GraphGuid = FGuid::NewGuid();
    Blueprint->FunctionGraphs.Add(Graph);
    TSharedRef<FJsonObject> Operation = MakeShared<FJsonObject>();
    Operation->SetStringField(TEXT("op"), TEXT("graph_add_call_node"));
    Operation->SetBoolField(TEXT("expected_dirty"), Blueprint->GetOutermost()->IsDirty());
    Operation->SetStringField(TEXT("graph_path"), ObjectPath(Graph));
    Operation->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
    Operation->SetNumberField(TEXT("expected_node_count"), 0);
    Operation->SetNumberField(TEXT("x"), 0);
    Operation->SetNumberField(TEXT("y"), 0);
    Operation->SetStringField(TEXT("function_name"), TEXT("Example"));
    Operation->SetStringField(TEXT("expected_function_path"), TEXT("/NoSuchFunction"));
    Operation->SetStringField(TEXT("expected_flags_hex"), TEXT("00000000"));
    Operation->SetArrayField(TEXT("expected_parameters"), TArray<TSharedPtr<FJsonValue>>());
    Operation->SetStringField(TEXT("function_graph_path"), ObjectPath(Graph));
    Operation->SetStringField(TEXT("function_graph_guid"), Graph->GraphGuid.ToString());
    FString Error;
    TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
    TestFalse(TEXT("call node creation is disabled"), ApplyGraphEdit(Blueprint, Operation, Result, Error));
    TestEqual(TEXT("call node creation returns disabled error"), Error, FString(TEXT("graph_node_creation_disabled_pending_reentrancy_validation")));
    TestFalse(TEXT("rejection does not mutate"), Result->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("no node created"), Graph->Nodes.Num(), 0);
    TArray<TSharedPtr<FJsonValue>> Unexpected;
    Unexpected.Add(MakeShared<FJsonValueString>(TEXT("unexpected")));
    Operation->SetArrayField(TEXT("expected_parameters"), Unexpected);
    Result = MakeShared<FJsonObject>();
    TestFalse(TEXT("call node creation with nonempty parameters is disabled"), ApplyGraphEdit(Blueprint, Operation, Result, Error));
    TestEqual(TEXT("nonempty parameters still produce disabled error"), Error, FString(TEXT("graph_node_creation_disabled_pending_reentrancy_validation")));
    TestFalse(TEXT("disabled operation does not mutate"), Result->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("no node created with nonempty parameters"), Graph->Nodes.Num(), 0);
    return true;
}
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetClickPreconditionTest, "UE427EditorBridge.Graph.WidgetClickPreconditions", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FWidgetClickPreconditionTest::RunTest(const FString& Parameters)
{
    UBlueprint* Blueprint = NewObject<UBlueprint>(GetTransientPackage());
    UEdGraph* Graph = NewObject<UEdGraph>(Blueprint);
    Graph->Schema = UEdGraphSchema_K2::StaticClass(); Graph->GraphGuid = FGuid::NewGuid();
    Blueprint->UbergraphPages.Add(Graph);
    TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
    Op->SetStringField(TEXT("op"), TEXT("graph_add_widget_click"));
    Op->SetBoolField(TEXT("expected_dirty"), Blueprint->GetOutermost()->IsDirty());
    Op->SetStringField(TEXT("graph_path"), ObjectPath(Graph)); Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
    Op->SetNumberField(TEXT("expected_node_count"), 0); Op->SetStringField(TEXT("widget_path"), TEXT("/Missing"));
    Op->SetStringField(TEXT("widget_name"), TEXT("Missing")); Op->SetNumberField(TEXT("x"), 0); Op->SetNumberField(TEXT("y"), 0);
    FString Error; TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
    TestFalse(TEXT("non-widget blueprint rejected"), ApplyGraphEdit(Blueprint, Op, Result, Error));
    TestFalse(TEXT("rejected before mutation"), Result->GetBoolField(TEXT("mutation_attempted")));
    TestEqual(TEXT("no event added"), Graph->Nodes.Num(), 0);
    Op->SetStringField(TEXT("delegate"), TEXT("OnPressed")); Result = MakeShared<FJsonObject>();
    TestFalse(TEXT("arbitrary delegate field rejected"), ApplyGraphEdit(Blueprint, Op, Result, Error));
    TestEqual(TEXT("exact operation contract"), Error, FString(TEXT("invalid_operation")));
    TestFalse(TEXT("invalid contract does not mutate"), Result->GetBoolField(TEXT("mutation_attempted")));
    return true;
}
#endif
