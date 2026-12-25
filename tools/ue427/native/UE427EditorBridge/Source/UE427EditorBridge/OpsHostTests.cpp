#if WITH_DEV_AUTOMATION_TESTS
#include "OpsHost.h"
#include "RequestGate.h"
#include "NativeModule.h"
#include "Misc/AutomationTest.h"
#include <type_traits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpsDeclarationTest, "UE427EditorBridge.Ops.Declaration", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpsDeclarationTest::RunTest(const FString&)
{
    const TArray<FString> ActorCaps = { TEXT("actor_batch_v1") };
    FGateContext Context;
    Context.ProjectFile = TEXT("C:/Example/Test.uproject");
    Context.Session = TEXT("ops-test");
    const auto Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), TEXT("id"));
    Body->SetStringField(TEXT("project"), Context.ProjectFile);
    Body->SetStringField(TEXT("session"), Context.Session);
    auto CheckRoute = [&](const TCHAR* Op, const TCHAR* Domain)
    {
        TestEqual(Op, OpsDomainFor(Op), FString(Domain));
        // Do not unload a trusted pack if the test is running in a live session.
        if (HasActiveOps(Domain)) return;
        Body->SetStringField(TEXT("operation"), Op);
        const FGateResult Result = GateRequest(Body, TEXT("id"), Context);
        TestFalse(Op, Result.bAccepted);
        TestEqual(Op, Result.ErrorCode, FString(TEXT("ops_module_unavailable")));
    };
    CheckRoute(TEXT("actor_batch"), TEXT("ActorOps"));
    CheckRoute(TEXT("data_batch"), TEXT("DataOps"));
    CheckRoute(TEXT("read_data_structure"), TEXT("DataOps"));
    CheckRoute(TEXT("material_batch"), TEXT("MaterialOps"));
    CheckRoute(TEXT("read_material_structure"), TEXT("MaterialOps"));
    CheckRoute(TEXT("create_blueprint"), TEXT("BlueprintOps"));
    CheckRoute(TEXT("blueprint_batch"), TEXT("BlueprintOps"));
    CheckRoute(TEXT("read_blueprint_structure"), TEXT("BlueprintOps"));
    CheckRoute(TEXT("discover_blueprint_graph"), TEXT("BlueprintOps"));
    TestTrue(TEXT("Actor"), ValidateOpsModuleDeclaration(TEXT("ActorOps"), { TEXT("actor_batch") }, ActorCaps));
    TestTrue(TEXT("Data"), ValidateOpsModuleDeclaration(TEXT("DataOps"), { TEXT("data_batch"), TEXT("read_data_structure") },
        { TEXT("data_batch_typed_containers_v10"), TEXT("data_structure_typed_containers_v8") }));
    TestTrue(TEXT("Material"), ValidateOpsModuleDeclaration(TEXT("MaterialOps"), { TEXT("material_batch"), TEXT("read_material_structure") },
        { TEXT("material_batch_v5"), TEXT("material_structure_v4") }));
    TestTrue(TEXT("Blueprint"), ValidateOpsModuleDeclaration(TEXT("BlueprintOps"),
        { TEXT("create_blueprint"), TEXT("blueprint_batch"), TEXT("read_blueprint_structure"), TEXT("discover_blueprint_graph") },
        { TEXT("blueprint_create_v3"), TEXT("blueprint_batch_v4"), TEXT("blueprint_unlua_bind_v1"), TEXT("blueprint_delete_nodes_v1"),
          TEXT("widget_set_variable_v1"), TEXT("widget_animation_playback_range_v1"), TEXT("blueprint_structure_v3"), TEXT("blueprint_graph_discovery_v2") }));
    for (const TCHAR* Name : { TEXT("save_packages"), TEXT("native_action"), TEXT("exec_python"), TEXT("ops_reload"), TEXT("status"),
        TEXT("query"), TEXT("inspect_runtime"), TEXT("play_control"), TEXT("live_coding"), TEXT("search_assets"), TEXT("data_batch"), TEXT("ACTOR_BATCH") })
        TestFalse(TEXT("private or foreign operation"), ValidateOpsModuleDeclaration(TEXT("ActorOps"), { Name }, ActorCaps));
    TestFalse(TEXT("duplicate"), ValidateOpsModuleDeclaration(TEXT("DataOps"), { TEXT("data_batch"), TEXT("data_batch") },
        { TEXT("data_batch_typed_containers_v10"), TEXT("data_structure_typed_containers_v8") }));
    TestFalse(TEXT("foreign capability"), ValidateOpsModuleDeclaration(TEXT("ActorOps"), { TEXT("actor_batch") }, { TEXT("native_action_v1") }));
    return !HasAnyErrors();
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpsGateTest, "UE427EditorBridge.Ops.ReloadGate", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpsGateTest::RunTest(const FString&)
{
    FGateContext Context;
    Context.ProjectFile = TEXT("C:/Example/Test.uproject");
    Context.Session = TEXT("ops-test");
    auto Body = MakeShared<FJsonObject>();
    const FString Id = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), Id);
    Body->SetStringField(TEXT("project"), Context.ProjectFile);
    Body->SetStringField(TEXT("session"), Context.Session);
    Body->SetStringField(TEXT("operation"), TEXT("ops_reload"));
    Body->SetStringField(TEXT("transaction_id"), FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens));
    Body->SetStringField(TEXT("manifest_sha256"), FString::ChrN(64, 'a'));
    Body->SetStringField(TEXT("expected_runtime_manifest_sha256"), TEXT(""));
    TestTrue(TEXT("initial activation"), GateRequest(Body, Id, Context).bAccepted);
    Body->SetStringField(TEXT("approvedImports"), TEXT("forged"));
    TestFalse(TEXT("no authority on wire"), GateRequest(Body, Id, Context).bAccepted);
    Body->RemoveField(TEXT("approvedImports"));
    Body->SetStringField(TEXT("manifest_sha256"), FString::ChrN(64, 'A'));
    TestFalse(TEXT("noncanonical digest"), GateRequest(Body, Id, Context).bAccepted);
    Body->SetStringField(TEXT("manifest_sha256"), FString::ChrN(64, 'a'));
    Body->RemoveField(TEXT("session"));
    TestFalse(TEXT("no anonymous activation"), GateRequest(Body, Id, Context).bAccepted);
    return true;
}

#if PLATFORM_WINDOWS
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FOpsOwnershipTest, "UE427EditorBridge.Ops.PathsAndOwnership", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FOpsOwnershipTest::RunTest(const FString&)
{
    using namespace NativeModule;
    static_assert(!std::is_copy_constructible<FLockedImage>::value && !std::is_copy_assignable<FLockedImage>::value, "Unique module ownership");
    FString Engine = NormalizePath(FPaths::EngineDir());
    FPaths::NormalizeDirectoryName(Engine);
    TestEqual(TEXT("engine parent"), DeriveEngineRoot(), FPaths::GetPath(Engine));
    TestEqual(TEXT("UTF-8 path key"), EngineRootHash16(TEXT("C:/UE_4.27")), FString(TEXT("a7c8b01ef79fc3aa")));
    TestEqual(TEXT("safe build"), SafeSegment(TEXT("4.27:/A~")), FString(TEXT("4.27~3A~2FA~7E")));
    FLockedImage First;
    First.File = CreateEventW(nullptr, true, false, nullptr);
    First.Directories.Add(CreateEventW(nullptr, true, false, nullptr));
    const HMODULE Module = GetModuleHandleW(nullptr);
    First.Module = Module;
    FLockedImage Second(MoveTemp(First));
    FLockedImage Last;
    Last = MoveTemp(Second);
    TestTrue(TEXT("moved from"), !First.Module && !Second.Module && First.File == INVALID_HANDLE_VALUE &&
        Second.File == INVALID_HANDLE_VALUE && !First.Directories.Num() && !Second.Directories.Num());
    TestTrue(TEXT("single transfer"), Last.DetachModule() == Module && Last.DetachModule() == nullptr && Last.Directories.Num() == 1);
    return true;
}
#endif
#endif
