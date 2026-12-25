#if WITH_DEV_AUTOMATION_TESTS
#include "PropertyInspection.h"
#include "PropertyReadFixture.h"
#include "ReflectedFields.h"
#include "ReflectedValueWriter.h"
#include "RecipeRequest.h"
#include "AssetResolver.h"
#include "Engine/Texture2D.h"
#include "Engine/StaticMesh.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/DataTable.h"
#include "Misc/AutomationTest.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UObject/UObjectIterator.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPropertyRequestTest, "UE427EditorBridge.Properties.RequestValidation", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPropertyRequestTest::RunTest(const FString& Parameters)
{
    FGateContext Context; Context.ProjectFile = TEXT("C:/Example/Test.uproject"); Context.Session = TEXT("session");
    TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("schema"), TEXT("ue427-editor-request-v1"));
    Body->SetStringField(TEXT("request_id"), TEXT("id")); Body->SetStringField(TEXT("project"), Context.ProjectFile);
    Body->SetStringField(TEXT("session"), Context.Session); Body->SetStringField(TEXT("operation"), TEXT("read"));
    Body->SetStringField(TEXT("view"), TEXT("properties")); Body->SetStringField(TEXT("asset"), TEXT("/Game/Test"));
    Body->SetBoolField(TEXT("load_if_needed"), false);
    TSharedRef<FJsonObject> Target = MakeShared<FJsonObject>(); Target->SetStringField(TEXT("kind"), TEXT("object"));
    Body->SetObjectField(TEXT("target"), Target);
    Body->SetArrayField(TEXT("property_names"), {MakeShared<FJsonValueString>(TEXT("SRGB"))});
    const FGateResult Valid = GateRecipeParameters(Body, TEXT("id"), Context);
    TestTrue(TEXT("read accepted"), Valid.bAccepted);
    TestTrue(TEXT("finite defaults"), Valid.Request.ReadBudget.MaxDepth == 8 && Valid.Request.ReadBudget.MaxElements == 2048 && Valid.Request.ReadBudget.MaxBytes == 262144);
    Target->SetStringField(TEXT("object_path"), TEXT("/Game/Other.Other"));
    TestFalse(TEXT("cross package object rejected"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    Target->RemoveField(TEXT("object_path"));
    Body->SetBoolField(TEXT("load_if_needed"), true);
    TestFalse(TEXT("loading rejected"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    Body->SetBoolField(TEXT("load_if_needed"), false); Body->RemoveField(TEXT("property_names"));
    TestFalse(TEXT("empty read rejected"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    Body->SetBoolField(TEXT("discover"), true);
    TestTrue(TEXT("discovery without fields accepted"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    TSharedRef<FJsonObject> Budget = MakeShared<FJsonObject>(); Budget->SetNumberField(TEXT("max_elements"), 65537);
    Body->SetObjectField(TEXT("read_budget"), Budget);
    TestFalse(TEXT("budget cap rejected"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    Budget->SetNumberField(TEXT("max_elements"), 1.5);
    TestFalse(TEXT("fractional budget rejected"), GateRecipeParameters(Body, TEXT("id"), Context).bAccepted);
    Body->RemoveField(TEXT("read_budget")); Body->SetStringField(TEXT("session"), TEXT("other"));
    TestEqual(TEXT("session gate retained"), GateRecipeParameters(Body, TEXT("id"), Context).ErrorCode, FString(TEXT("wrong_editor_session")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPropertyResidentTest, "UE427EditorBridge.Properties.ResidentTargets", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPropertyResidentTest::RunTest(const FString& Parameters)
{
    const FString PackageName = TEXT("/Game/BridgeProperties_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    UPackage* Package = CreatePackage(*PackageName);
    UTexture2D* Texture = NewObject<UTexture2D>(Package, *FPackageName::GetShortName(PackageName));
    Texture->SRGB = false;
    FRecipeRequest Request; Request.Operation = TEXT("read"); Request.View = TEXT("properties"); Request.Asset = PackageName;
    Request.Target.Requested = MakeShared<FJsonObject>(); Request.Target.Requested->SetStringField(TEXT("kind"), TEXT("object"));
    Request.PropertyNames = {TEXT("SRGB"), TEXT("__not_a_resident_field_914793"), TEXT("sRGB")};
    FResolvedAsset Resolved; Resolved.Asset = Texture;
    TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>(); bool bComplete = false; FString Error;
    if (!TestTrue(TEXT("unlisted texture field read"), InspectProperties(Request, Resolved, Report, bComplete, Error))) return false;
    const auto& Fields = Report->GetObjectField(TEXT("read"))->GetArrayField(TEXT("fields"));
    TestTrue(TEXT("Bool bitfield read through property API"), Fields.Num() == 3 && !Fields[0]->AsObject()->GetBoolField(TEXT("value")));
    TestEqual(TEXT("missing explicit"), Fields[1]->AsObject()->GetStringField(TEXT("state")), FString(TEXT("missing")));
    TestEqual(TEXT("exact case required"), Fields[2]->AsObject()->GetStringField(TEXT("state")), FString(TEXT("missing")));
    TestTrue(TEXT("unknown name not interned"), FName(TEXT("__not_a_resident_field_914793"), FNAME_Find).IsNone());
    Request.bDiscover = true; Request.PropertyNames = {TEXT("SRGB")}; Report = MakeShared<FJsonObject>();
    TestTrue(TEXT("discover succeeds"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    const auto Descriptor = Report->GetObjectField(TEXT("read"))->GetArrayField(TEXT("fields"))[0]->AsObject();
    TestTrue(TEXT("discover descriptor has no value"), Descriptor->GetStringField(TEXT("state")) == TEXT("available") && !Descriptor->HasField(TEXT("value")));
    Request.Target.ExpectedClass = TEXT("/Script/Engine.Material");
    TestFalse(TEXT("expected class mismatch"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    Request.Target.ExpectedClass.Reset(); Request.Target.ObjectPath = TEXT("/Game/Other.Other");
    TestFalse(TEXT("package boundary checked again at read"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    Request.Target.ObjectPath.Reset(); Request.bDiscover = false;
    UStaticMesh* Mesh = NewObject<UStaticMesh>(Package);
    Resolved.Asset = Mesh;
    TestFalse(TEXT("mesh reflection denied"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    TestEqual(TEXT("mesh disabled reason"), Error, FString(TEXT("static_mesh_inspection_disabled_pending_synchronization")));
    UBlueprint* Blueprint = NewObject<UBlueprint>(Package);
    UBlueprintGeneratedClass* Class = NewObject<UBlueprintGeneratedClass>(Package);
    Blueprint->GeneratedClass = Class; Resolved.Asset = Blueprint; Request.Target.Kind = EPropertyTargetKind::CDO;
    TestFalse(TEXT("missing CDO is not created"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    TestNull(TEXT("CDO remains missing"), Class->GetDefaultObject(false));
    UDataTable* Table = NewObject<UDataTable>(Package); Table->RowStruct = FTableRowBase::StaticStruct();
    FTableRowBase Row; Table->AddRow(TEXT("Fixture"), Row); Resolved.Asset = Table;
    Request.Target.Kind = EPropertyTargetKind::Row; Request.Target.RowName = TEXT("Fixture"); Request.bDiscover = true; Request.PropertyNames.Reset();
    Report = MakeShared<FJsonObject>();
    TestTrue(TEXT("ordinary resident row accepted"), InspectProperties(Request, Resolved, Report, bComplete, Error));
    const auto RowTarget = Report->GetObjectField(TEXT("read"))->GetObjectField(TEXT("target"));
    TestTrue(TEXT("row identity explicit"), RowTarget->HasField(TEXT("row_struct")) && RowTarget->HasTypedField<EJson::Object>(TEXT("schema_identity")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPropertyBudgetTest, "UE427EditorBridge.Properties.TraversalBudgets", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPropertyBudgetTest::RunTest(const FString& Parameters)
{
    TUniquePtr<FIntProperty> Integer(new FIntProperty(FFieldVariant(), FName(TEXT("Integers")), RF_NoFlags));
    Integer->ArrayDim = 10000; TArray<int32> Values; Values.Init(7, 10000);
    FPropertyReadBudget Limits; Limits.MaxElements = 10;
    FPropertyReadBudgetState State(Limits);
    FReflectedValueWriter Bounded(ReflectedValuePolicy(EReflectedValueScope::Data), &State);
    const auto Result = Bounded.Write(Integer.Get(), Values.GetData());
    TestTrue(TEXT("long array bounded during traversal"), State.bExhausted && State.Elements <= 10 && Result.bPartial && Result.Value->AsArray().Num() <= 10);
    FReflectedValueWriter Legacy(ReflectedValuePolicy(EReflectedValueScope::Data));
    TestTrue(TEXT("legacy writer remains unbounded"), Legacy.Write(Integer.Get(), Values.GetData()).Value->AsArray().Num() == 10000);
    Limits.MaxDepth = 1; Limits.MaxElements = 100;
    FPropertyReadBudgetState Shallow(Limits);
    FReflectedValueWriter Depth(ReflectedValuePolicy(EReflectedValueScope::Data), &Shallow);
    TestTrue(TEXT("nested depth omitted"), Depth.Write(Integer.Get(), Values.GetData()).bPartial && Shallow.bExhausted);
    TUniquePtr<FStrProperty> String(new FStrProperty(FFieldVariant(), FName(TEXT("LargeString")), RF_NoFlags));
    FString Text; Text.Init(TEXT('x'), 100000);
    Limits.MaxBytes = 1024; FPropertyReadBudgetState Bytes(Limits);
    FReflectedValueWriter ByteWriter(ReflectedValuePolicy(EReflectedValueScope::Data), &Bytes);
    const auto StringResult = ByteWriter.Write(String.Get(), &Text);
    TestTrue(TEXT("large string omitted before JSON allocation"), Bytes.bExhausted && Bytes.Bytes <= 1024 && StringResult.Value->AsObject()->GetStringField(TEXT("omitted")) == TEXT("read_budget_exhausted"));
    Limits.MaxElements = 1;
    FPropertyReadBudgetState Lookup(Limits);
    TestNull(TEXT("unknown field lookup stops at its traversal budget"), ReflectedFields::FindExact(UTexture2D::StaticClass(), TEXT("__not_a_field_914794"), &Lookup));
    TestTrue(TEXT("lookup budget is explicit"), Lookup.bExhausted && Lookup.Elements == 1);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPropertySparseBudgetTest, "UE427EditorBridge.Properties.SparseSlotBudgets", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPropertySparseBudgetTest::RunTest(const FString& Parameters)
{
    UPropertyReadFixture* Fixture = NewObject<UPropertyReadFixture>(GetTransientPackage());
    FMapProperty* MapProperty = FindFProperty<FMapProperty>(UPropertyReadFixture::StaticClass(), TEXT("MapValues"));
    FSetProperty* SetProperty = FindFProperty<FSetProperty>(UPropertyReadFixture::StaticClass(), TEXT("SetValues"));
    if (!Fixture || !MapProperty || !SetProperty) { AddError(TEXT("Reflected map and set fixtures required")); return false; }
    for (int32 Index = 0; Index < 1000; ++Index)
    { Fixture->MapValues.Add(Index, Index); Fixture->SetValues.Add(Index); }
    for (int32 Index = 0; Index < 999; ++Index)
    { Fixture->MapValues.Remove(Index); Fixture->SetValues.Remove(Index); }
    void* Map = MapProperty->ContainerPtrToValuePtr<void>(Fixture);
    void* Set = SetProperty->ContainerPtrToValuePtr<void>(Fixture);
    FScriptMapHelper MapHelper(MapProperty, Map); FScriptSetHelper SetHelper(SetProperty, Set);
    TestTrue(TEXT("fixtures retain sparse capacity"), MapHelper.GetMaxIndex() >= 1000 && SetHelper.GetMaxIndex() >= 1000);
    FPropertyReadBudget Limits; Limits.MaxElements = 10;
    FPropertyReadBudgetState MapBudget(Limits), SetBudget(Limits);
    FReflectedValueWriter MapWriter(ReflectedValuePolicy(EReflectedValueScope::Data), &MapBudget);
    FReflectedValueWriter SetWriter(ReflectedValuePolicy(EReflectedValueScope::Data), &SetBudget);
    const auto MapResult = MapWriter.Write(MapProperty, Map, true);
    const auto SetResult = SetWriter.Write(SetProperty, Set, true);
    TestTrue(TEXT("map empty-slot scans exhaust budget"), MapBudget.bExhausted && MapBudget.Elements == 10 && MapResult.bPartial && MapResult.bUnordered && MapResult.Value->AsArray().Num() == 1);
    TestTrue(TEXT("set empty-slot scans exhaust budget"), SetBudget.bExhausted && SetBudget.Elements == 10 && SetResult.bPartial && SetResult.bUnordered && SetResult.Value->AsArray().Num() == 1);
    return true;
}
#endif
