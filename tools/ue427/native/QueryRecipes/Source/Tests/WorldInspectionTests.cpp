#if WITH_DEV_AUTOMATION_TESTS
#include "WorldInspection.h"
#include "Dispatcher.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "ViewContract.h"
#include "Editor.h"
#include "Engine/World.h"
#include "Engine/Level.h"
#include "Engine/LevelStreamingDynamic.h"
#include "UObject/UnrealType.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "Components/ActorComponent.h"
#include "Components/InputComponent.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "GameFramework/Actor.h"
#include "UObject/Package.h"
#include "UObject/UObjectIterator.h"
#include <limits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldInspectionTest, "UE427EditorBridge.World.CurrentEditorSnapshot", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWorldInspectionTest::RunTest(const FString& Parameters)
{
    UWorld* World = nullptr;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
        if (Context.WorldType == EWorldType::Editor && Context.World()) World = Context.World();
    if (!TestNotNull(TEXT("existing Editor World"), World)) return false;
    const FString PackageName = World->GetOutermost()->GetName();
    const bool bDirty = World->GetOutermost()->IsDirty();
    const int32 LevelCount = World->GetLevels().Num();
    FValidatedRequest Request;
    Request.Operation = TEXT("inspect"); Request.View = TEXT("world"); Request.Asset = PackageName;
    FReceiptBuilder Receipt(TEXT("test-session"), TEXT("test-project"));
    Receipt.Begin(TEXT("world-test"), TEXT("pending"));
    DispatchRequest(Request, Receipt);
    const TSharedRef<FJsonObject>& Out = Receipt.Get();
    if (!TestEqual(TEXT("dispatch succeeds"), Out->GetStringField(TEXT("status")), FString(TEXT("ok")))) return false;
    TestEqual(TEXT("asset identity"), Out->GetStringField(TEXT("asset")), PackageName);
    TestEqual(TEXT("report identity"), Out->GetStringField(TEXT("report_version")), FString(TEXT("ue427-world-report-v1")));
    const TSharedPtr<FJsonObject> Result = Out->GetObjectField(TEXT("world"));
    TestEqual(TEXT("world identity"), Result->GetStringField(TEXT("object_path")), World->GetPathName());
    TestEqual(TEXT("attached level count"), Result->GetArrayField(TEXT("levels")).Num(), LevelCount);
    TestEqual(TEXT("dirty unchanged"), World->GetOutermost()->IsDirty(), bDirty);
    TestEqual(TEXT("level list unchanged"), World->GetLevels().Num(), LevelCount);
    TestFalse(TEXT("no loading labels"), Out->HasField(TEXT("loaded_by_request")));
    bool bReceiptComponents = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptComponents |= Capability->AsString() == TEXT("editor_world_components_v1");
    TestTrue(TEXT("world announces component extension"), bReceiptComponents);
    bool bStatusComponents = false;
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusComponents |= FString(Capability) == TEXT("editor_world_components_v1");
    TestTrue(TEXT("status announces component extension"), bStatusComponents);
    bool bReceiptMesh = false, bStatusMesh = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptMesh |= Capability->AsString() == TEXT("editor_world_static_mesh_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusMesh |= FString(Capability) == TEXT("editor_world_static_mesh_v1");
    TestTrue(TEXT("receipt announces static mesh extension"), bReceiptMesh);
    TestTrue(TEXT("status announces static mesh extension"), bStatusMesh);
    bool bReceiptMaterials = false, bStatusMaterials = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptMaterials |= Capability->AsString() == TEXT("editor_world_static_materials_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusMaterials |= FString(Capability) == TEXT("editor_world_static_materials_v1");
    TestFalse(TEXT("receipt excludes static materials"), bReceiptMaterials);
    TestFalse(TEXT("status excludes static materials"), bStatusMaterials);
    bool bReceiptHidden = false, bStatusHidden = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptHidden |= Capability->AsString() == TEXT("editor_world_actor_hidden_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusHidden |= FString(Capability) == TEXT("editor_world_actor_hidden_v1");
    TestTrue(TEXT("receipt announces actor hidden extension"), bReceiptHidden);
    TestTrue(TEXT("status announces actor hidden extension"), bStatusHidden);
    bool bReceiptTags = false, bStatusTags = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptTags |= Capability->AsString() == TEXT("editor_world_object_tags_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusTags |= FString(Capability) == TEXT("editor_world_object_tags_v1");
    TestTrue(TEXT("receipt announces object tags"), bReceiptTags);
    TestTrue(TEXT("status announces object tags"), bStatusTags);
    bool bReceiptOwner = false, bStatusOwner = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptOwner |= Capability->AsString() == TEXT("editor_world_actor_owner_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusOwner |= FString(Capability) == TEXT("editor_world_actor_owner_v1");
    TestTrue(TEXT("receipt announces actor owner"), bReceiptOwner);
    TestTrue(TEXT("status announces actor owner"), bStatusOwner);
    bool bReceiptFolder = false, bStatusFolder = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptFolder |= Capability->AsString() == TEXT("world_actor_folder_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusFolder |= FString(Capability) == TEXT("world_actor_folder_v1");
    TestTrue(TEXT("receipt announces actor folder"), bReceiptFolder);
    TestTrue(TEXT("status announces actor folder"), bStatusFolder);
    bool bReceiptLayers = false, bStatusLayers = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptLayers |= Capability->AsString() == TEXT("world_actor_layers_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusLayers |= FString(Capability) == TEXT("world_actor_layers_v1");
    TestTrue(TEXT("receipt announces actor layers"), bReceiptLayers);
    TestTrue(TEXT("status announces actor layers"), bStatusLayers);
    bool bReceiptCollision = false, bStatusCollision = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptCollision |= Capability->AsString() == TEXT("world_actor_collision_flag_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusCollision |= FString(Capability) == TEXT("world_actor_collision_flag_v1");
    TestTrue(TEXT("receipt announces actor collision flag"), bReceiptCollision);
    TestTrue(TEXT("status announces actor collision flag"), bStatusCollision);
    bool bReceiptEditorOnly = false, bStatusEditorOnly = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptEditorOnly |= Capability->AsString() == TEXT("world_actor_editor_only_flag_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusEditorOnly |= FString(Capability) == TEXT("world_actor_editor_only_flag_v1");
    TestTrue(TEXT("receipt announces actor editor-only flag"), bReceiptEditorOnly);
    TestTrue(TEXT("status announces actor editor-only flag"), bStatusEditorOnly);
    bool bReceiptRelative = false, bStatusRelative = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptRelative |= Capability->AsString() == TEXT("editor_world_relative_transform_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusRelative |= FString(Capability) == TEXT("editor_world_relative_transform_v1");
    TestTrue(TEXT("receipt announces relative transform"), bReceiptRelative);
    TestTrue(TEXT("status announces relative transform"), bStatusRelative);
    bool bReceiptState = false, bStatusState = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptState |= Capability->AsString() == TEXT("editor_world_component_state_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusState |= FString(Capability) == TEXT("editor_world_component_state_v1");
    TestTrue(TEXT("receipt announces component state"), bReceiptState);
    TestTrue(TEXT("status announces component state"), bStatusState);
    bool bReceiptVisibility = false, bStatusVisibility = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptVisibility |= Capability->AsString() == TEXT("editor_world_scene_visibility_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusVisibility |= FString(Capability) == TEXT("editor_world_scene_visibility_v1");
    TestTrue(TEXT("receipt announces scene visibility"), bReceiptVisibility);
    TestTrue(TEXT("status announces scene visibility"), bStatusVisibility);
    bool bReceiptShadow = false, bStatusShadow = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptShadow |= Capability->AsString() == TEXT("world_primitive_shadow_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusShadow |= FString(Capability) == TEXT("world_primitive_shadow_v1");
    TestTrue(TEXT("receipt announces primitive shadow"), bReceiptShadow);
    TestTrue(TEXT("status announces primitive shadow"), bStatusShadow);
    bool bReceiptRenderPass = false, bStatusRenderPass = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptRenderPass |= Capability->AsString() == TEXT("world_primitive_render_pass_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusRenderPass |= FString(Capability) == TEXT("world_primitive_render_pass_v1");
    TestTrue(TEXT("receipt announces primitive render pass"), bReceiptRenderPass);
    TestTrue(TEXT("status announces primitive render pass"), bStatusRenderPass);
    bool bReceiptCustomDepth = false, bStatusCustomDepth = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptCustomDepth |= Capability->AsString() == TEXT("world_primitive_custom_depth_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusCustomDepth |= FString(Capability) == TEXT("world_primitive_custom_depth_v1");
    TestTrue(TEXT("receipt announces primitive custom depth"), bReceiptCustomDepth);
    TestTrue(TEXT("status announces primitive custom depth"), bStatusCustomDepth);
    bool bReceiptOwnerVisibility = false, bStatusOwnerVisibility = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptOwnerVisibility |= Capability->AsString() == TEXT("world_primitive_owner_visibility_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusOwnerVisibility |= FString(Capability) == TEXT("world_primitive_owner_visibility_v1");
    TestTrue(TEXT("receipt announces primitive owner visibility"), bReceiptOwnerVisibility);
    TestTrue(TEXT("status announces primitive owner visibility"), bStatusOwnerVisibility);
    bool bReceiptDrawDistance = false, bStatusDrawDistance = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptDrawDistance |= Capability->AsString() == TEXT("world_primitive_draw_distance_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusDrawDistance |= FString(Capability) == TEXT("world_primitive_draw_distance_v1");
    TestTrue(TEXT("receipt announces primitive draw distance"), bReceiptDrawDistance);
    TestTrue(TEXT("status announces primitive draw distance"), bStatusDrawDistance);
    bool bReceiptDecals = false, bStatusDecals = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptDecals |= Capability->AsString() == TEXT("world_primitive_decals_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusDecals |= FString(Capability) == TEXT("world_primitive_decals_v1");
    TestTrue(TEXT("receipt announces primitive decals"), bReceiptDecals);
    TestTrue(TEXT("status announces primitive decals"), bStatusDecals);
    bool bReceiptPrimitiveCollision = false, bStatusPrimitiveCollision = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptPrimitiveCollision |= Capability->AsString() == TEXT("world_primitive_collision_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusPrimitiveCollision |= FString(Capability) == TEXT("world_primitive_collision_v1");
    TestTrue(TEXT("receipt announces primitive collision"), bReceiptPrimitiveCollision);
    TestTrue(TEXT("status announces primitive collision"), bStatusPrimitiveCollision);
    bool bReceiptObjectType = false, bStatusObjectType = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptObjectType |= Capability->AsString() == TEXT("world_primitive_object_type_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusObjectType |= FString(Capability) == TEXT("world_primitive_object_type_v1");
    TestTrue(TEXT("receipt announces primitive object type"), bReceiptObjectType);
    TestTrue(TEXT("status announces primitive object type"), bStatusObjectType);
    bool bReceiptResponses = false, bStatusResponses = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptResponses |= Capability->AsString() == TEXT("world_primitive_responses_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusResponses |= FString(Capability) == TEXT("world_primitive_responses_v1");
    TestTrue(TEXT("receipt announces primitive responses"), bReceiptResponses);
    TestTrue(TEXT("status announces primitive responses"), bStatusResponses);
    bool bReceiptNotifyCollision = false, bStatusNotifyCollision = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptNotifyCollision |= Capability->AsString() == TEXT("world_primitive_notify_collision_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusNotifyCollision |= FString(Capability) == TEXT("world_primitive_notify_collision_v1");
    TestTrue(TEXT("receipt announces primitive notify collision"), bReceiptNotifyCollision);
    TestTrue(TEXT("status announces primitive notify collision"), bStatusNotifyCollision);
    bool bReceiptBodyPhysics = false, bStatusBodyPhysics = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptBodyPhysics |= Capability->AsString() == TEXT("world_primitive_body_physics_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusBodyPhysics |= FString(Capability) == TEXT("world_primitive_body_physics_v1");
    TestTrue(TEXT("receipt announces primitive body physics"), bReceiptBodyPhysics);
    TestTrue(TEXT("status announces primitive body physics"), bStatusBodyPhysics);
    bool bReceiptStreaming = false, bStatusStreaming = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptStreaming |= Capability->AsString() == TEXT("editor_world_streaming_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusStreaming |= FString(Capability) == TEXT("editor_world_streaming_v1");
    TestTrue(TEXT("receipt announces streaming"), bReceiptStreaming);
    TestTrue(TEXT("status announces streaming"), bStatusStreaming);
    bool bReceiptStreamingState = false, bStatusStreamingState = false;
    for (const TSharedPtr<FJsonValue>& Capability : Out->GetArrayField(TEXT("capabilities")))
        bReceiptStreamingState |= Capability->AsString() == TEXT("editor_world_streaming_state_v1");
    for (const TCHAR* Capability : StatusCapabilities())
        bStatusStreamingState |= FString(Capability) == TEXT("editor_world_streaming_state_v1");
    TestTrue(TEXT("receipt announces streaming state"), bReceiptStreamingState);
    TestTrue(TEXT("status announces streaming state"), bStatusStreamingState);
    TestEqual(TEXT("streaming count"), Result->GetArrayField(TEXT("streaming_levels")).Num(), World->GetStreamingLevels().Num());
    TSharedRef<FJsonObject> Rejected = MakeShared<FJsonObject>();
    FString Error;
    TestFalse(TEXT("different world rejected"), InspectEditorWorld(TEXT("/Game/DefinitelyNotCurrentWorld"), Rejected, Error));
    TestEqual(TEXT("explicit wrong world error"), Error, FString(TEXT("world_not_current")));
    TestFalse(TEXT("no partial rejected payload"), Rejected->HasField(TEXT("world")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldStreamingInspectionTest, "UE427EditorBridge.World.StreamingSnapshot", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWorldStreamingInspectionTest::RunTest(const FString& Parameters)
{
    UWorld* World = nullptr;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
        if (Context.WorldType == EWorldType::Editor && Context.World()) World = Context.World();
    if (!TestNotNull(TEXT("existing Editor World"), World)) return false;
    UPackage* Package = World->GetOutermost();
    const bool bDirty = Package->IsDirty();
    TArray<ULevelStreaming*>& Streaming = const_cast<TArray<ULevelStreaming*>&>(World->GetStreamingLevels());
    const TArray<ULevelStreaming*> Original = Streaming;
    ON_SCOPE_EXIT { Streaming = Original; Package->SetDirtyFlag(bDirty); };
    ULevelStreamingDynamic* First = NewObject<ULevelStreamingDynamic>(World, NAME_None, RF_Transient);
    ULevelStreamingDynamic* Second = NewObject<ULevelStreamingDynamic>(World, NAME_None, RF_Transient);
    ULevel* ExternalLevel = NewObject<ULevel>(GetTransientPackage(), NAME_None, RF_Transient);
    FObjectProperty* LoadedProperty = FindFProperty<FObjectProperty>(ULevelStreaming::StaticClass(), TEXT("LoadedLevel"));
    if (!TestNotNull(TEXT("loaded level property"), LoadedProperty)) return false;
    First->SetWorldAsset(TSoftObjectPtr<UWorld>(FSoftObjectPath(TEXT("/Game/NotLoaded.NotLoaded"))));
    First->SetShouldBeVisible(true);
    First->SetShouldBeVisibleInEditor(false);
    const FTransform Configured(FQuat(0, 0, 0, 2), FVector(12, -3, 9), FVector(-2, 0, 4));
    First->LevelTransform = Configured;
    LoadedProperty->SetObjectPropertyValue_InContainer(First, ExternalLevel);
    Streaming = { nullptr, First, Second, nullptr };
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    FString Error;
    const bool bFixtureDirty = Package->IsDirty();
    if (!TestTrue(TEXT("streaming snapshot succeeds"), InspectEditorWorld(Package->GetName(), Out, Error))) return false;
    const auto& Values = Out->GetObjectField(TEXT("world"))->GetArrayField(TEXT("streaming_levels"));
    if (!TestEqual(TEXT("slots preserved"), Values.Num(), 4)) return false;
    TestTrue(TEXT("first null slot"), Values[0]->IsNull());
    TestTrue(TEXT("last null slot"), Values[3]->IsNull());
    const auto Entry = Values[1]->AsObject();
    TestEqual(TEXT("initial streaming state"), Entry->GetStringField(TEXT("current_state")), FString(TEXT("Removed")));
    TestTrue(TEXT("visibility flag reported"), Entry->GetBoolField(TEXT("should_be_visible_flag")));
    TestFalse(TEXT("editor visibility independent"), Entry->GetBoolField(TEXT("should_be_visible_in_editor")));
    const auto TransformValue = Entry->GetObjectField(TEXT("level_transform"));
    const double Translation[] = { 12, -3, 9 }, Rotation[] = { 0, 0, 0, 2 }, Scale[] = { -2, 0, 4 };
    for (const auto& Tuple : { TPair<const TCHAR*, const double*>(TEXT("translation"), Translation), TPair<const TCHAR*, const double*>(TEXT("rotation"), Rotation), TPair<const TCHAR*, const double*>(TEXT("scale"), Scale) })
    {
        const auto& Numbers = TransformValue->GetArrayField(Tuple.Key);
        const int32 Count = FString(Tuple.Key) == TEXT("rotation") ? 4 : 3;
        if (TestEqual(TEXT("transform tuple length"), Numbers.Num(), Count))
            for (int32 I = 0; I < Count; ++I) TestEqual(TEXT("raw transform component"), Numbers[I]->AsNumber(), Tuple.Value[I]);
    }
    TestTrue(TEXT("configuration unchanged"), First->LevelTransform.Equals(Configured, 0));
    TestTrue(TEXT("visibility flags unchanged"), First->GetShouldBeVisibleFlag() && !First->GetShouldBeVisibleInEditor());
    TestEqual(TEXT("array index"), Entry->GetIntegerField(TEXT("index")), 1);
    TestEqual(TEXT("stream identity"), Entry->GetStringField(TEXT("object_path")), First->GetPathName());
    TestEqual(TEXT("stream class"), Entry->GetStringField(TEXT("class_path")), First->GetClass()->GetPathName());
    TestEqual(TEXT("unresolved soft path"), Entry->GetStringField(TEXT("world_asset_path")), FString(TEXT("/Game/NotLoaded.NotLoaded")));
    TestEqual(TEXT("external loaded level"), Entry->GetStringField(TEXT("loaded_level_path")), ExternalLevel->GetPathName());
    TestEqual(TEXT("empty soft path"), Values[2]->AsObject()->GetStringField(TEXT("world_asset_path")), FString());
    TestTrue(TEXT("unloaded level null"), Values[2]->AsObject()->Values.FindChecked(TEXT("loaded_level_path"))->IsNull());
    TestEqual(TEXT("second index"), Values[2]->AsObject()->GetIntegerField(TEXT("index")), 2);
    TestTrue(TEXT("slots unchanged"), Streaming == TArray<ULevelStreaming*>({ nullptr, First, Second, nullptr }));
    TestTrue(TEXT("loaded pointer unchanged"), First->GetLoadedLevel() == ExternalLevel);
    TestEqual(TEXT("dirty unchanged"), Package->IsDirty(), bFixtureDirty);
    for (UObject* Object : { static_cast<UObject*>(First), static_cast<UObject*>(ExternalLevel) })
    for (EObjectFlags Flag : { RF_NeedLoad, RF_NeedPostLoad, RF_NeedPostLoadSubobjects })
    {
        Object->SetFlags(Flag);
        TSharedRef<FJsonObject> Flagged = MakeShared<FJsonObject>();
        const bool bAccepted = InspectEditorWorld(Package->GetName(), Flagged, Error);
        const bool bPreserved = Object->HasAnyFlags(Flag);
        Object->ClearFlags(Flag);
        TestFalse(TEXT("unfinished streaming participant rejected"), bAccepted);
        TestEqual(TEXT("unfinished streaming error"), Error, FString(TEXT("invalid_world_state")));
        TestFalse(TEXT("unfinished streaming publishes no world"), Flagged->HasField(TEXT("world")));
        TestTrue(TEXT("unfinished streaming flag preserved"), bPreserved);
    }
    ExternalLevel->MarkPendingKill();
    TSharedRef<FJsonObject> BadLoaded = MakeShared<FJsonObject>();
    TestFalse(TEXT("invalid loaded pointer rejected"), InspectEditorWorld(Package->GetName(), BadLoaded, Error));
    TestEqual(TEXT("invalid loaded error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("invalid loaded no partial world"), BadLoaded->HasField(TEXT("world")));
    LoadedProperty->SetObjectPropertyValue_InContainer(First, nullptr);
    Second->MarkPendingKill();
    TSharedRef<FJsonObject> BadStreaming = MakeShared<FJsonObject>();
    TestFalse(TEXT("invalid streaming pointer rejected"), InspectEditorWorld(Package->GetName(), BadStreaming, Error));
    TestEqual(TEXT("invalid streaming error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("invalid streaming no partial world"), BadStreaming->HasField(TEXT("world")));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldComponentInspectionTest, "UE427EditorBridge.World.OwnedComponentSnapshot", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWorldComponentInspectionTest::RunTest(const FString& Parameters)
{
    UWorld* World = nullptr;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
        if (Context.WorldType == EWorldType::Editor && Context.World()) World = Context.World();
    if (!TestNotNull(TEXT("existing Editor World"), World)) return false;
    UPackage* WorldPackage = World->GetOutermost();
    const bool bOriginalDirty = WorldPackage->IsDirty();
    FActorSpawnParameters Spawn;
    Spawn.ObjectFlags = RF_Transient;
    AActor* Owner = World->SpawnActor<AActor>(Spawn);
    AActor* ParentOwner = World->SpawnActor<AActor>(Spawn);
    ON_SCOPE_EXIT
    {
        if (Owner) World->DestroyActor(Owner);
        if (ParentOwner) World->DestroyActor(ParentOwner);
        WorldPackage->SetDirtyFlag(bOriginalDirty);
    };
    if (!TestNotNull(TEXT("fixture owner"), Owner) || !TestNotNull(TEXT("fixture parent owner"), ParentOwner)) return false;

    Owner->SetFolderPath(FName(TEXT("Snapshot/子Folder_0")));
    ParentOwner->SetFolderPath(NAME_None);
    const FName FolderBefore = Owner->GetFolderPath();
    ParentOwner->SetOwner(Owner);
    Owner->SetActorEnableCollision(false);
    ParentOwner->SetActorEnableCollision(true);
    Owner->bIsEditorOnlyActor = true;
    ParentOwner->bIsEditorOnlyActor = false;
    Owner->SetActorHiddenInGame(true);
    Owner->bHiddenEd = true;
    ParentOwner->bHiddenEdLayer = true;
    if (!TestTrue(TEXT("game flag fixture"), Owner->IsHidden()) ||
        !TestTrue(TEXT("startup flag fixture"), Owner->IsHiddenEdAtStartup()) ||
        !TestFalse(TEXT("startup does not imply current editor hidden"), Owner->IsHiddenEd()) ||
        !TestTrue(TEXT("layer hides parent in editor"), ParentOwner->IsHiddenEd())) return false;

    // UActorComponent is abstract in UE4.27. Keep this fixture concrete and
    // non-scene so construction cannot turn a schema test into an engine ensure.
    if (!TestFalse(TEXT("logic fixture class is concrete"), UInputComponent::StaticClass()->HasAnyClassFlags(CLASS_Abstract))
        || !TestFalse(TEXT("logic fixture class is non-scene"), UInputComponent::StaticClass()->IsChildOf(USceneComponent::StaticClass()))
        || !TestFalse(TEXT("scene fixture class is concrete"), USceneComponent::StaticClass()->HasAnyClassFlags(CLASS_Abstract))) return false;
    UActorComponent* Logic = NewObject<UInputComponent>(Owner, TEXT("SnapshotLogic"), RF_Transient);
    USceneComponent* Root = NewObject<USceneComponent>(Owner, TEXT("SnapshotRoot"), RF_Transient);
    USceneComponent* Child = NewObject<USceneComponent>(Owner, TEXT("SnapshotChild"), RF_Transient);
    USceneComponent* Parent = NewObject<USceneComponent>(ParentOwner, TEXT("SnapshotParent"), RF_Transient);
    USceneComponent* Registered = NewObject<USceneComponent>(Owner, TEXT("SnapshotRegistered"), RF_Transient);
    UStaticMeshComponent* MeshComponent = NewObject<UStaticMeshComponent>(Owner, TEXT("SnapshotMesh"), RF_Transient);
    UStaticMeshComponent* EmptyMeshComponent = NewObject<UStaticMeshComponent>(Owner, TEXT("SnapshotEmptyMesh"), RF_Transient);
    UStaticMesh* Mesh = NewObject<UStaticMesh>(GetTransientPackage(), NAME_None, RF_Transient);
    MeshComponent->SetStaticMesh(Mesh);
    MeshComponent->CastShadow = false;
    MeshComponent->bCastDynamicShadow = true;
    MeshComponent->bCastStaticShadow = false;
    EmptyMeshComponent->CastShadow = true;
    EmptyMeshComponent->bCastDynamicShadow = false;
    EmptyMeshComponent->bCastStaticShadow = true;
    MeshComponent->bRenderInMainPass = false;
    MeshComponent->bRenderInDepthPass = true;
    MeshComponent->bRenderCustomDepth = false;
    EmptyMeshComponent->bRenderInMainPass = true;
    EmptyMeshComponent->bRenderInDepthPass = false;
    EmptyMeshComponent->bRenderCustomDepth = true;
    MeshComponent->CustomDepthStencilValue = MIN_int32;
    MeshComponent->CustomDepthStencilWriteMask = static_cast<ERendererStencilMask>(255);
    EmptyMeshComponent->CustomDepthStencilValue = MAX_int32;
    EmptyMeshComponent->CustomDepthStencilWriteMask = static_cast<ERendererStencilMask>(0);
    MeshComponent->bOwnerNoSee = true;
    MeshComponent->bOnlyOwnerSee = true;
    EmptyMeshComponent->bOwnerNoSee = false;
    EmptyMeshComponent->bOnlyOwnerSee = false;
    MeshComponent->BodyInstance.SetCollisionEnabled(ECollisionEnabled::QueryAndPhysics, false);
    EmptyMeshComponent->BodyInstance.SetCollisionEnabled(ECollisionEnabled::PhysicsOnly, false);
    MeshComponent->BodyInstance.SetObjectType(ECC_Pawn);
    EmptyMeshComponent->BodyInstance.SetObjectType(ECC_WorldStatic);
    FCollisionResponseContainer ResponseFixture;
    for (int32 Channel = 0; Channel < 32; ++Channel) ResponseFixture.EnumArray[Channel] = static_cast<uint8>(Channel == 31 ? 255 : Channel);
    MeshComponent->BodyInstance.SetResponseToChannels(ResponseFixture);
    TArray<uint8> ResponsesBefore;
    for (int32 Channel = 0; Channel < 32; ++Channel)
        ResponsesBefore.Add(static_cast<uint8>(MeshComponent->BodyInstance.GetResponseToChannel(static_cast<ECollisionChannel>(Channel))));
    MeshComponent->BodyInstance.bSimulatePhysics = true;
    MeshComponent->BodyInstance.bEnableGravity = false;
    MeshComponent->BodyInstance.bUseCCD = true;
    EmptyMeshComponent->BodyInstance.bSimulatePhysics = false;
    EmptyMeshComponent->BodyInstance.bEnableGravity = true;
    EmptyMeshComponent->BodyInstance.bUseCCD = false;
    MeshComponent->BodyInstance.bNotifyRigidBodyCollision = true;
    EmptyMeshComponent->BodyInstance.bNotifyRigidBodyCollision = false;
    MeshComponent->bReceivesDecals = true;
    EmptyMeshComponent->bReceivesDecals = false;
    MeshComponent->MinDrawDistance = -17.5f;
    MeshComponent->LDMaxDrawDistance = 0.0f;
    MeshComponent->CachedMaxDrawDistance = 123.25f;
    MeshComponent->bNeverDistanceCull = true;
    MeshComponent->bAllowCullDistanceVolume = true;
    EmptyMeshComponent->MinDrawDistance = 1.0f;
    EmptyMeshComponent->LDMaxDrawDistance = -2.0f;
    EmptyMeshComponent->CachedMaxDrawDistance = 3.0f;
    EmptyMeshComponent->bNeverDistanceCull = false;
    EmptyMeshComponent->bAllowCullDistanceVolume = false;
    Owner->AddOwnedComponent(MeshComponent);
    Owner->AddOwnedComponent(EmptyMeshComponent);
    Owner->AddOwnedComponent(Registered);
    Registered->RegisterComponent();
    if (!TestTrue(TEXT("registered fixture prepared"), Registered->IsRegistered())) return false;
    const FTransform RegisteredBefore = Registered->GetComponentTransform();
    TestTrue(TEXT("FName None spelling is NAME_None"), FName(TEXT("None")).IsNone());
    Owner->Tags = { FName(TEXT("Alpha")), NAME_None, FName(TEXT("None")), FName(TEXT("Alpha")), FName(TEXT("Other_0")) };
    Logic->ComponentTags = { NAME_None, FName(TEXT("Component")), FName(TEXT("Component")) };
    const TArray<FName> ExpectedLayers = { FName(TEXT("LayerAlpha")), NAME_None, FName(TEXT("None")), FName(TEXT("子Layer_0")), FName(TEXT("LayerAlpha")) };
    Owner->Layers = ExpectedLayers;
    ParentOwner->Layers.Empty();
    Owner->AddOwnedComponent(Logic);
    Owner->AddOwnedComponent(Root);
    Owner->AddOwnedComponent(Child);
    ParentOwner->AddOwnedComponent(Parent);
    Owner->SetRootComponent(Root);
    ParentOwner->SetRootComponent(Parent);
    Root->SetupAttachment(Parent, TEXT("SnapshotSocket"));
    Child->SetupAttachment(Root);
    // Deliberately inconsistent with relative transforms and attachment. Only
    // fixture setup writes this cache; inspection must not reconcile it.
    const FTransform Cached(FQuat(FVector::UpVector, 0.7f), FVector(123, -456, 789), FVector(2, 3, -4));
    Root->SetComponentToWorld(Cached);
    Child->SetComponentToWorld(Cached);
    const FTransform ParentBefore = Parent->GetComponentTransform();
    const FTransform RelativeBefore = Root->GetRelativeTransform();
    const int32 ActorCountBefore = World->PersistentLevel->Actors.Num();
    const int32 LevelCountBefore = World->GetLevels().Num();
    const TSet<UActorComponent*> OwnedBefore = Owner->GetComponents();
    const TSet<UActorComponent*> ParentOwnedBefore = ParentOwner->GetComponents();
    // UE4.27 bComponentToWorldUpdated is private and has no public getter.
    // Do not use reflection or layout tricks to inspect it. Parent is never
    // registered or explicitly updated; compare its observable cache instead.
    TMap<FString, bool> PackagesBefore;
    for (TObjectIterator<UPackage> It; It; ++It) PackagesBefore.Add(It->GetPathName(), It->IsDirty());

    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    FString Error;
    if (!TestTrue(TEXT("component snapshot succeeds"), InspectEditorWorld(WorldPackage->GetName(), Out, Error))) return false;
    TSharedRef<FJsonObject> Again = MakeShared<FJsonObject>();
    if (!TestTrue(TEXT("second component snapshot succeeds"), InspectEditorWorld(WorldPackage->GetName(), Again, Error))) return false;
    FString FirstJson;
    FString SecondJson;
    const TSharedRef<TJsonWriter<>> FirstWriter = TJsonWriterFactory<>::Create(&FirstJson);
    const TSharedRef<TJsonWriter<>> SecondWriter = TJsonWriterFactory<>::Create(&SecondJson);
    TestTrue(TEXT("serialize first snapshot"), FJsonSerializer::Serialize(Out, FirstWriter));
    TestTrue(TEXT("serialize second snapshot"), FJsonSerializer::Serialize(Again, SecondWriter));
    TestEqual(TEXT("consecutive snapshots deterministic without edits"), SecondJson, FirstJson);
    TSharedPtr<FJsonObject> ActorValue;
    TSharedPtr<FJsonObject> ParentActorValue;
    for (const TSharedPtr<FJsonValue>& Level : Out->GetObjectField(TEXT("world"))->GetArrayField(TEXT("levels")))
        for (const TSharedPtr<FJsonValue>& Actor : Level->AsObject()->GetArrayField(TEXT("actors")))
        {
            if (Actor->AsObject()->GetStringField(TEXT("object_path")) == Owner->GetPathName()) ActorValue = Actor->AsObject();
            if (Actor->AsObject()->GetStringField(TEXT("object_path")) == ParentOwner->GetPathName()) ParentActorValue = Actor->AsObject();
        }
    if (!TestTrue(TEXT("fixture actors reported"), ActorValue.IsValid() && ParentActorValue.IsValid())) return false;
    TestEqual(TEXT("folder path reports FName display string"), ActorValue->GetStringField(TEXT("folder_path")), FolderBefore.ToString());
    TestEqual(TEXT("NAME_None folder reports empty"), ParentActorValue->GetStringField(TEXT("folder_path")), FString());
    TestTrue(TEXT("folder paths unchanged"), Owner->GetFolderPath() == FolderBefore && ParentOwner->GetFolderPath().IsNone());
    TestTrue(TEXT("actor without owner reports null despite attachment"), ActorValue->Values.FindChecked(TEXT("owner_actor_path"))->IsNull());
    TestEqual(TEXT("actor owner is independent of attachment"), ParentActorValue->GetStringField(TEXT("owner_actor_path")), Owner->GetPathName());
    TestTrue(TEXT("actor owner unchanged"), ParentOwner->GetOwner() == Owner && Owner->GetOwner() == nullptr);
    TestTrue(TEXT("collision flag present on both actors"), ActorValue->HasTypedField<EJson::Boolean>(TEXT("actor_enable_collision")) && ParentActorValue->HasTypedField<EJson::Boolean>(TEXT("actor_enable_collision")));
    TestFalse(TEXT("disabled actor collision flag reported"), ActorValue->GetBoolField(TEXT("actor_enable_collision")));
    TestTrue(TEXT("enabled actor collision flag reported"), ParentActorValue->GetBoolField(TEXT("actor_enable_collision")));
    TestTrue(TEXT("collision flags unchanged by inspection"), !Owner->GetActorEnableCollision() && ParentOwner->GetActorEnableCollision());
    TestTrue(TEXT("editor-only flag present on both actors"), ActorValue->HasTypedField<EJson::Boolean>(TEXT("is_editor_only_actor")) && ParentActorValue->HasTypedField<EJson::Boolean>(TEXT("is_editor_only_actor")));
    TestTrue(TEXT("true editor-only flag reported"), ActorValue->GetBoolField(TEXT("is_editor_only_actor")));
    TestFalse(TEXT("false editor-only flag reported"), ParentActorValue->GetBoolField(TEXT("is_editor_only_actor")));
    TestTrue(TEXT("editor-only flags unchanged by inspection"), Owner->bIsEditorOnlyActor && !ParentOwner->bIsEditorOnlyActor);
    TestTrue(TEXT("game hidden reported"), ActorValue->GetBoolField(TEXT("hidden_in_game")));
    TestTrue(TEXT("startup hidden reported"), ActorValue->GetBoolField(TEXT("hidden_in_editor_at_startup")));
    TestFalse(TEXT("current editor hidden independent of startup"), ActorValue->GetBoolField(TEXT("hidden_in_editor")));
    TestFalse(TEXT("parent game visible"), ParentActorValue->GetBoolField(TEXT("hidden_in_game")));
    TestFalse(TEXT("parent startup visible"), ParentActorValue->GetBoolField(TEXT("hidden_in_editor_at_startup")));
    TestTrue(TEXT("parent layer hidden"), ParentActorValue->GetBoolField(TEXT("hidden_in_editor")));
    TestTrue(TEXT("hidden flags unchanged by inspection"), Owner->IsHidden() && Owner->IsHiddenEdAtStartup() && !Owner->IsHiddenEd() && ParentOwner->IsHiddenEd());
    const TArray<TSharedPtr<FJsonValue>>& Components = ActorValue->GetArrayField(TEXT("components"));
    TestEqual(TEXT("all owned components reported"), Components.Num(), 6);
    TSharedPtr<FJsonObject> LogicValue;
    TSharedPtr<FJsonObject> RootValue;
    TSharedPtr<FJsonObject> ChildValue;
    TSharedPtr<FJsonObject> RegisteredValue;
    TSharedPtr<FJsonObject> MeshValue;
    TSharedPtr<FJsonObject> EmptyMeshValue;
    FString PreviousPath;
    for (const TSharedPtr<FJsonValue>& Value : Components)
    {
        const TSharedPtr<FJsonObject> Component = Value->AsObject();
        const FString Path = Component->GetStringField(TEXT("object_path"));
        TestTrue(TEXT("components sorted by path"), PreviousPath.IsEmpty() || PreviousPath.Compare(Path, ESearchCase::CaseSensitive) < 0);
        PreviousPath = Path;
        if (Path == Logic->GetPathName()) LogicValue = Component;
        if (Path == Root->GetPathName()) RootValue = Component;
        if (Path == Child->GetPathName()) ChildValue = Component;
        if (Path == Registered->GetPathName()) RegisteredValue = Component;
        if (Path == MeshComponent->GetPathName()) MeshValue = Component;
        if (Path == EmptyMeshComponent->GetPathName()) EmptyMeshValue = Component;
    }
    if (!TestTrue(TEXT("all fixture component identities present"), LogicValue.IsValid() && RootValue.IsValid() && ChildValue.IsValid() && RegisteredValue.IsValid())) return false;
    if (!TestTrue(TEXT("mesh fixture components reported"), MeshValue.IsValid() && EmptyMeshValue.IsValid())) return false;
    const auto CheckTags = [this](const TSharedPtr<FJsonObject>& Object, const TCHAR* Key, const TArray<FName>& Expected)
    {
        const auto& Actual = Object->GetArrayField(Key);
        if (!TestEqual(Key, Actual.Num(), Expected.Num())) return;
        for (int32 Index = 0; Index < Expected.Num(); ++Index)
        {
            if (Expected[Index].IsNone()) TestTrue(TEXT("NAME_None encoded null"), Actual[Index]->IsNull());
            else TestEqual(TEXT("tag name"), Actual[Index]->AsString(), Expected[Index].ToString());
        }
    };
    CheckTags(ActorValue, TEXT("tags"), { FName(TEXT("Alpha")), NAME_None, FName(TEXT("None")), FName(TEXT("Alpha")), FName(TEXT("Other_0")) });
    CheckTags(LogicValue, TEXT("component_tags"), { NAME_None, FName(TEXT("Component")), FName(TEXT("Component")) });
    CheckTags(RootValue, TEXT("component_tags"), {});
    CheckTags(ParentActorValue, TEXT("tags"), {});
    CheckTags(ActorValue, TEXT("layers"), ExpectedLayers);
    CheckTags(ParentActorValue, TEXT("layers"), {});
    TestTrue(TEXT("actor layers unchanged"), Owner->Layers == ExpectedLayers && ParentOwner->Layers.Num() == 0);
    TestTrue(TEXT("actor tags unchanged"), Owner->Tags == TArray<FName>({ FName(TEXT("Alpha")), NAME_None, FName(TEXT("None")), FName(TEXT("Alpha")), FName(TEXT("Other_0")) }));
    TestTrue(TEXT("component tags unchanged"), Logic->ComponentTags == TArray<FName>({ NAME_None, FName(TEXT("Component")), FName(TEXT("Component")) }));
    TestTrue(TEXT("non-scene has null shadow"), LogicValue->Values.FindChecked(TEXT("primitive_shadow"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null shadow"), RootValue->Values.FindChecked(TEXT("primitive_shadow"))->IsNull());
    const auto Shadow = MeshValue->GetObjectField(TEXT("primitive_shadow"));
    const auto OtherShadow = EmptyMeshValue->GetObjectField(TEXT("primitive_shadow"));
    TestEqual(TEXT("shadow fields exact"), Shadow->Values.Num(), 3);
    TestFalse(TEXT("raw cast shadow false"), Shadow->GetBoolField(TEXT("cast_shadow")));
    TestTrue(TEXT("dynamic shadow independent of cast shadow"), Shadow->GetBoolField(TEXT("cast_dynamic_shadow")));
    TestFalse(TEXT("raw static shadow false"), Shadow->GetBoolField(TEXT("cast_static_shadow")));
    TestTrue(TEXT("raw cast shadow true"), OtherShadow->GetBoolField(TEXT("cast_shadow")));
    TestFalse(TEXT("raw dynamic shadow false"), OtherShadow->GetBoolField(TEXT("cast_dynamic_shadow")));
    TestTrue(TEXT("raw static shadow true"), OtherShadow->GetBoolField(TEXT("cast_static_shadow")));
    TestTrue(TEXT("shadow fields unchanged"), !MeshComponent->CastShadow && MeshComponent->bCastDynamicShadow && !MeshComponent->bCastStaticShadow && EmptyMeshComponent->CastShadow && !EmptyMeshComponent->bCastDynamicShadow && EmptyMeshComponent->bCastStaticShadow);
    TestTrue(TEXT("non-scene has null render pass"), LogicValue->Values.FindChecked(TEXT("primitive_render_pass"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null render pass"), RootValue->Values.FindChecked(TEXT("primitive_render_pass"))->IsNull());
    const auto RenderPass = MeshValue->GetObjectField(TEXT("primitive_render_pass"));
    const auto OtherRenderPass = EmptyMeshValue->GetObjectField(TEXT("primitive_render_pass"));
    TestEqual(TEXT("render pass fields exact"), RenderPass->Values.Num(), 3);
    TestEqual(TEXT("other render pass fields exact"), OtherRenderPass->Values.Num(), 3);
    TestFalse(TEXT("raw main pass false"), RenderPass->GetBoolField(TEXT("render_in_main_pass")));
    TestTrue(TEXT("raw depth pass independent of main pass"), RenderPass->GetBoolField(TEXT("render_in_depth_pass")));
    TestFalse(TEXT("raw custom depth false"), RenderPass->GetBoolField(TEXT("render_custom_depth")));
    TestTrue(TEXT("raw main pass true"), OtherRenderPass->GetBoolField(TEXT("render_in_main_pass")));
    TestFalse(TEXT("raw depth pass false"), OtherRenderPass->GetBoolField(TEXT("render_in_depth_pass")));
    TestTrue(TEXT("raw custom depth true"), OtherRenderPass->GetBoolField(TEXT("render_custom_depth")));
    TestTrue(TEXT("render pass fields unchanged"), !MeshComponent->bRenderInMainPass && MeshComponent->bRenderInDepthPass && !MeshComponent->bRenderCustomDepth && EmptyMeshComponent->bRenderInMainPass && !EmptyMeshComponent->bRenderInDepthPass && EmptyMeshComponent->bRenderCustomDepth);
    TestTrue(TEXT("non-scene has null custom depth"), LogicValue->Values.FindChecked(TEXT("primitive_custom_depth"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null custom depth"), RootValue->Values.FindChecked(TEXT("primitive_custom_depth"))->IsNull());
    const auto CustomDepth = MeshValue->GetObjectField(TEXT("primitive_custom_depth"));
    const auto OtherCustomDepth = EmptyMeshValue->GetObjectField(TEXT("primitive_custom_depth"));
    TestEqual(TEXT("custom depth fields exact"), CustomDepth->Values.Num(), 2);
    TestEqual(TEXT("other custom depth fields exact"), OtherCustomDepth->Values.Num(), 2);
    TestEqual(TEXT("minimum raw stencil value"), CustomDepth->GetIntegerField(TEXT("stencil_value")), MIN_int32);
    TestEqual(TEXT("unknown raw stencil mask"), CustomDepth->GetIntegerField(TEXT("stencil_write_mask")), 255);
    TestEqual(TEXT("maximum raw stencil value"), OtherCustomDepth->GetIntegerField(TEXT("stencil_value")), MAX_int32);
    TestEqual(TEXT("zero raw stencil mask"), OtherCustomDepth->GetIntegerField(TEXT("stencil_write_mask")), 0);
    TestTrue(TEXT("custom depth fields unchanged"), MeshComponent->CustomDepthStencilValue == MIN_int32 && static_cast<uint8>(MeshComponent->CustomDepthStencilWriteMask) == 255 && EmptyMeshComponent->CustomDepthStencilValue == MAX_int32 && static_cast<uint8>(EmptyMeshComponent->CustomDepthStencilWriteMask) == 0);
    TestTrue(TEXT("non-scene has null owner visibility"), LogicValue->Values.FindChecked(TEXT("primitive_owner_visibility"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null owner visibility"), RootValue->Values.FindChecked(TEXT("primitive_owner_visibility"))->IsNull());
    const auto OwnerVisibility = MeshValue->GetObjectField(TEXT("primitive_owner_visibility"));
    const auto OtherOwnerVisibility = EmptyMeshValue->GetObjectField(TEXT("primitive_owner_visibility"));
    TestEqual(TEXT("owner visibility fields exact"), OwnerVisibility->Values.Num(), 2);
    TestEqual(TEXT("other owner visibility fields exact"), OtherOwnerVisibility->Values.Num(), 2);
    TestTrue(TEXT("raw owner no see true"), OwnerVisibility->GetBoolField(TEXT("owner_no_see")));
    TestTrue(TEXT("raw only owner see simultaneously true"), OwnerVisibility->GetBoolField(TEXT("only_owner_see")));
    TestFalse(TEXT("raw owner no see false"), OtherOwnerVisibility->GetBoolField(TEXT("owner_no_see")));
    TestFalse(TEXT("raw only owner see false"), OtherOwnerVisibility->GetBoolField(TEXT("only_owner_see")));
    TestTrue(TEXT("owner visibility flags unchanged"), MeshComponent->bOwnerNoSee && MeshComponent->bOnlyOwnerSee && !EmptyMeshComponent->bOwnerNoSee && !EmptyMeshComponent->bOnlyOwnerSee);
    TestTrue(TEXT("non-scene has null primitive collision"), LogicValue->Values.FindChecked(TEXT("primitive_collision_enabled"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null primitive collision"), RootValue->Values.FindChecked(TEXT("primitive_collision_enabled"))->IsNull());
    TestEqual(TEXT("disabled actor retains configured collision"), MeshValue->GetStringField(TEXT("primitive_collision_enabled")), FString(TEXT("query_and_physics")));
    TestEqual(TEXT("physics only retained"), EmptyMeshValue->GetStringField(TEXT("primitive_collision_enabled")), FString(TEXT("physics_only")));
    TestTrue(TEXT("collision configuration unchanged"), MeshComponent->BodyInstance.GetCollisionEnabled(false) == ECollisionEnabled::QueryAndPhysics && EmptyMeshComponent->BodyInstance.GetCollisionEnabled(false) == ECollisionEnabled::PhysicsOnly);
    TestTrue(TEXT("non-scene has null object type"), LogicValue->Values.FindChecked(TEXT("primitive_collision_object_type"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null object type"), RootValue->Values.FindChecked(TEXT("primitive_collision_object_type"))->IsNull());
    TestEqual(TEXT("pawn object type retained"), MeshValue->GetIntegerField(TEXT("primitive_collision_object_type")), static_cast<int32>(ECC_Pawn));
    TestEqual(TEXT("world static object type retained"), EmptyMeshValue->GetIntegerField(TEXT("primitive_collision_object_type")), static_cast<int32>(ECC_WorldStatic));
    TestEqual(TEXT("inspection does not change object type"), static_cast<uint8>(MeshComponent->BodyInstance.GetObjectType()), static_cast<uint8>(ECC_Pawn));
    TestTrue(TEXT("non-scene has null responses"), LogicValue->Values.FindChecked(TEXT("primitive_collision_responses"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null responses"), RootValue->Values.FindChecked(TEXT("primitive_collision_responses"))->IsNull());
    const auto& Responses = MeshValue->GetArrayField(TEXT("primitive_collision_responses"));
    const auto& OtherResponses = EmptyMeshValue->GetArrayField(TEXT("primitive_collision_responses"));
    if (TestEqual(TEXT("32 response slots"), Responses.Num(), 32) && TestEqual(TEXT("other 32 response slots"), OtherResponses.Num(), 32))
    {
        for (int32 Channel = 0; Channel < 32; ++Channel)
        {
            TestEqual(TEXT("raw response retained in channel order"), static_cast<int32>(Responses[Channel]->AsNumber()), static_cast<int32>(ResponsesBefore[Channel]));
            TestEqual(TEXT("fixture response retained"), static_cast<int32>(ResponsesBefore[Channel]), Channel == 31 ? 255 : Channel);
            TestEqual(TEXT("other response retained"), static_cast<int32>(OtherResponses[Channel]->AsNumber()), static_cast<int32>(static_cast<uint8>(EmptyMeshComponent->BodyInstance.GetResponseToChannel(static_cast<ECollisionChannel>(Channel)))));
            TestEqual(TEXT("inspection does not change response"), static_cast<uint8>(MeshComponent->BodyInstance.GetResponseToChannel(static_cast<ECollisionChannel>(Channel))), ResponsesBefore[Channel]);
        }
    }
    TestTrue(TEXT("non-scene has null body physics"), LogicValue->Values.FindChecked(TEXT("primitive_body_physics"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null body physics"), RootValue->Values.FindChecked(TEXT("primitive_body_physics"))->IsNull());
    const auto BodyPhysics = MeshValue->GetObjectField(TEXT("primitive_body_physics"));
    const auto OtherBodyPhysics = EmptyMeshValue->GetObjectField(TEXT("primitive_body_physics"));
    TestEqual(TEXT("body physics fields exact"), BodyPhysics->Values.Num(), 3);
    TestEqual(TEXT("other body physics fields exact"), OtherBodyPhysics->Values.Num(), 3);
    TestTrue(TEXT("raw simulate physics true"), BodyPhysics->GetBoolField(TEXT("simulate_physics")));
    TestFalse(TEXT("raw gravity false"), BodyPhysics->GetBoolField(TEXT("enable_gravity")));
    TestTrue(TEXT("raw CCD true"), BodyPhysics->GetBoolField(TEXT("use_ccd")));
    TestFalse(TEXT("raw simulate physics false"), OtherBodyPhysics->GetBoolField(TEXT("simulate_physics")));
    TestTrue(TEXT("raw gravity true independent of simulation"), OtherBodyPhysics->GetBoolField(TEXT("enable_gravity")));
    TestFalse(TEXT("raw CCD false"), OtherBodyPhysics->GetBoolField(TEXT("use_ccd")));
    TestTrue(TEXT("body physics flags unchanged"), MeshComponent->BodyInstance.bSimulatePhysics && !MeshComponent->BodyInstance.bEnableGravity && MeshComponent->BodyInstance.bUseCCD && !EmptyMeshComponent->BodyInstance.bSimulatePhysics && EmptyMeshComponent->BodyInstance.bEnableGravity && !EmptyMeshComponent->BodyInstance.bUseCCD);
    TestTrue(TEXT("non-scene has null notify collision"), LogicValue->Values.FindChecked(TEXT("primitive_notify_rigid_body_collision"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null notify collision"), RootValue->Values.FindChecked(TEXT("primitive_notify_rigid_body_collision"))->IsNull());
    TestTrue(TEXT("primitive notify collision is boolean"), MeshValue->HasTypedField<EJson::Boolean>(TEXT("primitive_notify_rigid_body_collision")) && EmptyMeshValue->HasTypedField<EJson::Boolean>(TEXT("primitive_notify_rigid_body_collision")));
    TestTrue(TEXT("raw notify collision true"), MeshValue->GetBoolField(TEXT("primitive_notify_rigid_body_collision")));
    TestFalse(TEXT("raw notify collision false"), EmptyMeshValue->GetBoolField(TEXT("primitive_notify_rigid_body_collision")));
    TestTrue(TEXT("notify collision flags unchanged"), MeshComponent->BodyInstance.bNotifyRigidBodyCollision && !EmptyMeshComponent->BodyInstance.bNotifyRigidBodyCollision);
    TestTrue(TEXT("non-scene has null receives decals"), LogicValue->Values.FindChecked(TEXT("primitive_receives_decals"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null receives decals"), RootValue->Values.FindChecked(TEXT("primitive_receives_decals"))->IsNull());
    TestTrue(TEXT("primitive receives decals is boolean"), MeshValue->HasTypedField<EJson::Boolean>(TEXT("primitive_receives_decals")) && EmptyMeshValue->HasTypedField<EJson::Boolean>(TEXT("primitive_receives_decals")));
    TestTrue(TEXT("raw receives decals true"), MeshValue->GetBoolField(TEXT("primitive_receives_decals")));
    TestFalse(TEXT("raw receives decals false"), EmptyMeshValue->GetBoolField(TEXT("primitive_receives_decals")));
    TestTrue(TEXT("receives decals flags unchanged"), MeshComponent->bReceivesDecals && !EmptyMeshComponent->bReceivesDecals);
    TestTrue(TEXT("non-scene has null draw distance"), LogicValue->Values.FindChecked(TEXT("primitive_draw_distance"))->IsNull());
    TestTrue(TEXT("non-primitive scene has null draw distance"), RootValue->Values.FindChecked(TEXT("primitive_draw_distance"))->IsNull());
    const auto Distance = MeshValue->GetObjectField(TEXT("primitive_draw_distance"));
    const auto OtherDistance = EmptyMeshValue->GetObjectField(TEXT("primitive_draw_distance"));
    TestEqual(TEXT("draw distance fields exact"), Distance->Values.Num(), 5);
    TestEqual(TEXT("raw minimum distance"), Distance->GetNumberField(TEXT("min_draw_distance")), -17.5);
    TestEqual(TEXT("raw desired distance"), Distance->GetNumberField(TEXT("desired_max_draw_distance")), 0.0);
    TestEqual(TEXT("raw cached distance"), Distance->GetNumberField(TEXT("cached_max_draw_distance")), 123.25);
    TestTrue(TEXT("never distance cull raw true"), Distance->GetBoolField(TEXT("never_distance_cull")));
    TestTrue(TEXT("allow volume raw true"), Distance->GetBoolField(TEXT("allow_cull_distance_volume")));
    TestEqual(TEXT("negative desired distance retained"), OtherDistance->GetNumberField(TEXT("desired_max_draw_distance")), -2.0);
    TestFalse(TEXT("never distance cull raw false"), OtherDistance->GetBoolField(TEXT("never_distance_cull")));
    TestFalse(TEXT("allow volume raw false"), OtherDistance->GetBoolField(TEXT("allow_cull_distance_volume")));
    TestTrue(TEXT("draw distances unchanged"), MeshComponent->MinDrawDistance == -17.5f && MeshComponent->LDMaxDrawDistance == 0.0f && MeshComponent->CachedMaxDrawDistance == 123.25f && MeshComponent->bNeverDistanceCull && MeshComponent->bAllowCullDistanceVolume);
    for (float* Field : { &MeshComponent->MinDrawDistance, &MeshComponent->LDMaxDrawDistance, &MeshComponent->CachedMaxDrawDistance })
    {
        const float Before = *Field;
        for (float Invalid : { std::numeric_limits<float>::infinity(), -std::numeric_limits<float>::infinity(), std::numeric_limits<float>::quiet_NaN() })
        {
            *Field = Invalid;
            TSharedRef<FJsonObject> Rejected = MakeShared<FJsonObject>();
            FString InvalidError;
            TestFalse(TEXT("non-finite draw distance rejected"), InspectEditorWorld(WorldPackage->GetName(), Rejected, InvalidError));
            TestEqual(TEXT("non-finite draw distance error"), InvalidError, FString(TEXT("invalid_world_state")));
            TestFalse(TEXT("no partial world on non-finite draw distance"), Rejected->HasField(TEXT("world")));
        }
        *Field = Before;
    }
    TestTrue(TEXT("non mesh component distinguished"), RootValue->Values.FindChecked(TEXT("static_mesh"))->IsNull());
    TestTrue(TEXT("empty mesh explicitly null"), EmptyMeshValue->GetObjectField(TEXT("static_mesh"))->Values.FindChecked(TEXT("asset_path"))->IsNull());
    TestEqual(TEXT("resident mesh path reported"), MeshValue->GetObjectField(TEXT("static_mesh"))->GetStringField(TEXT("asset_path")), Mesh->GetPathName());
    TestTrue(TEXT("mesh reference unchanged"), MeshComponent->GetStaticMesh() == Mesh && EmptyMeshComponent->GetStaticMesh() == nullptr);
    TestFalse(TEXT("mesh materials omitted"), MeshValue->GetObjectField(TEXT("static_mesh"))->HasField(TEXT("materials")));
    TestFalse(TEXT("empty mesh materials omitted"), EmptyMeshValue->GetObjectField(TEXT("static_mesh"))->HasField(TEXT("materials")));
    TestTrue(TEXT("registered scene reported"), RegisteredValue->GetBoolField(TEXT("registered")));
    TestTrue(TEXT("non-scene component has null scene"), LogicValue->Values.FindChecked(TEXT("scene"))->IsNull());
    TestFalse(TEXT("unregistered scene reported"), RootValue->GetBoolField(TEXT("registered")));
    const TSharedPtr<FJsonObject> Scene = RootValue->GetObjectField(TEXT("scene"));
    TestEqual(TEXT("cross actor parent path"), Scene->GetStringField(TEXT("attach_parent_path")), Parent->GetPathName());
    TestEqual(TEXT("stored socket name"), Scene->GetStringField(TEXT("attach_socket_name")), FString(TEXT("SnapshotSocket")));
    TestEqual(TEXT("no socket encoded empty"), ChildValue->GetObjectField(TEXT("scene"))->GetStringField(TEXT("attach_socket_name")), FString());
    const TSharedPtr<FJsonObject> Transform = Scene->GetObjectField(TEXT("cached_world_transform"));
    const FQuat Rotation = Cached.GetRotation();
    const double ExpectedTranslation[] = { 123, -456, 789 };
    const double ExpectedScale[] = { 2, 3, -4 };
    const double ExpectedRotation[] = { Rotation.X, Rotation.Y, Rotation.Z, Rotation.W };
    const auto CheckTuple = [this](const TSharedPtr<FJsonObject>& Object, const TCHAR* Key, const double* Expected, int32 Count)
    {
        const TArray<TSharedPtr<FJsonValue>>& Values = Object->GetArrayField(Key);
        TestEqual(Key, Values.Num(), Count);
        if (Values.Num() == Count)
            for (int32 Index = 0; Index < Count; ++Index) TestEqual(Key, Values[Index]->AsNumber(), Expected[Index]);
    };
    CheckTuple(Transform, TEXT("translation"), ExpectedTranslation, 3);
    CheckTuple(Transform, TEXT("scale"), ExpectedScale, 3);
    CheckTuple(Transform, TEXT("rotation"), ExpectedRotation, 4);
    CheckTuple(ActorValue, TEXT("translation"), ExpectedTranslation, 3);
    TestTrue(TEXT("root cache unchanged"), Root->GetComponentTransform().Equals(Cached, 0));
    TestTrue(TEXT("child cache unchanged"), Child->GetComponentTransform().Equals(Cached, 0));
    TestTrue(TEXT("parent cache unchanged"), Parent->GetComponentTransform().Equals(ParentBefore, 0));
    TestTrue(TEXT("relative transform unchanged"), Root->GetRelativeTransform().Equals(RelativeBefore, 0));
    TestFalse(TEXT("logic remains unregistered"), Logic->IsRegistered());
    TestFalse(TEXT("root remains unregistered"), Root->IsRegistered());
    TestFalse(TEXT("child remains unregistered"), Child->IsRegistered());
    TestFalse(TEXT("parent remains unregistered"), Parent->IsRegistered());
    TestTrue(TEXT("root attachment unchanged"), Root->GetAttachParent() == Parent);
    TestTrue(TEXT("child attachment unchanged"), Child->GetAttachParent() == Root);
    TestEqual(TEXT("socket unchanged"), Root->GetAttachSocketName(), FName(TEXT("SnapshotSocket")));
    TestTrue(TEXT("registered component remains registered"), Registered->IsRegistered());
    TestTrue(TEXT("registered component cache unchanged"), Registered->GetComponentTransform().Equals(RegisteredBefore, 0));
    TestTrue(TEXT("registered component remains unattached"), Registered->GetAttachParent() == nullptr);
    TestEqual(TEXT("owner component pointer set size unchanged"), Owner->GetComponents().Num(), OwnedBefore.Num());
    for (UActorComponent* Component : OwnedBefore)
        TestTrue(TEXT("owner component pointer retained"), Owner->GetComponents().Contains(Component));
    TestEqual(TEXT("parent owner component pointer set size unchanged"), ParentOwner->GetComponents().Num(), ParentOwnedBefore.Num());
    for (UActorComponent* Component : ParentOwnedBefore)
        TestTrue(TEXT("parent owner component pointer retained"), ParentOwner->GetComponents().Contains(Component));
    TestEqual(TEXT("actor count unchanged"), World->PersistentLevel->Actors.Num(), ActorCountBefore);
    TestEqual(TEXT("level count unchanged"), World->GetLevels().Num(), LevelCountBefore);
    TMap<FString, bool> PackagesAfter;
    for (TObjectIterator<UPackage> It; It; ++It) PackagesAfter.Add(It->GetPathName(), It->IsDirty());
    TestEqual(TEXT("loaded package count unchanged"), PackagesAfter.Num(), PackagesBefore.Num());
    for (const auto& Pair : PackagesBefore)
    {
        const bool* Dirty = PackagesAfter.Find(Pair.Key);
        TestTrue(TEXT("loaded package remains present"), Dirty != nullptr);
        if (Dirty) TestEqual(TEXT("package dirty state unchanged"), *Dirty, Pair.Value);
    }

    const ECollisionEnabled::Type Modes[] = { ECollisionEnabled::NoCollision, ECollisionEnabled::QueryOnly, ECollisionEnabled::PhysicsOnly, ECollisionEnabled::QueryAndPhysics };
    const TCHAR* Names[] = { TEXT("no_collision"), TEXT("query_only"), TEXT("physics_only"), TEXT("query_and_physics") };
    for (int32 ModeIndex = 0; ModeIndex < UE_ARRAY_COUNT(Modes); ++ModeIndex)
    {
        MeshComponent->BodyInstance.SetCollisionEnabled(Modes[ModeIndex], false);
        TSharedRef<FJsonObject> ModeOut = MakeShared<FJsonObject>();
        if (TestTrue(TEXT("collision mode snapshot succeeds"), InspectEditorWorld(WorldPackage->GetName(), ModeOut, Error)))
        {
            bool bFound = false;
            for (const TSharedPtr<FJsonValue>& Level : ModeOut->GetObjectField(TEXT("world"))->GetArrayField(TEXT("levels")))
                for (const TSharedPtr<FJsonValue>& Actor : Level->AsObject()->GetArrayField(TEXT("actors")))
                    if (Actor->AsObject()->GetStringField(TEXT("object_path")) == Owner->GetPathName())
                        for (const TSharedPtr<FJsonValue>& Value : Actor->AsObject()->GetArrayField(TEXT("components")))
                            if (Value->AsObject()->GetStringField(TEXT("object_path")) == MeshComponent->GetPathName())
                            {
                                bFound = true;
                                TestEqual(TEXT("raw mode under disabled actor"), Value->AsObject()->GetStringField(TEXT("primitive_collision_enabled")), FString(Names[ModeIndex]));
                            }
            TestTrue(TEXT("collision fixture found"), bFound);
        }
        TestTrue(TEXT("collision mode unchanged"), MeshComponent->BodyInstance.GetCollisionEnabled(false) == Modes[ModeIndex]);
    }
    MeshComponent->BodyInstance.SetCollisionEnabled(static_cast<ECollisionEnabled::Type>(255), false);
    TSharedRef<FJsonObject> InvalidCollision = MakeShared<FJsonObject>();
    TestFalse(TEXT("unknown collision mode rejects snapshot"), InspectEditorWorld(WorldPackage->GetName(), InvalidCollision, Error));
    TestEqual(TEXT("unknown collision mode error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("unknown collision mode emits no partial world"), InvalidCollision->HasField(TEXT("world")));
    MeshComponent->BodyInstance.SetCollisionEnabled(ECollisionEnabled::QueryAndPhysics, false);

    const int32 OwnerIndex = World->PersistentLevel->Actors.IndexOfByKey(Owner);
    if (TestTrue(TEXT("owner is present in level"), OwnerIndex != INDEX_NONE))
    {
        World->PersistentLevel->Actors[OwnerIndex] = nullptr;
        TSharedRef<FJsonObject> ExternalOut = MakeShared<FJsonObject>();
        const bool bExternalOk = InspectEditorWorld(WorldPackage->GetName(), ExternalOut, Error);
        World->PersistentLevel->Actors[OwnerIndex] = Owner;
        if (TestTrue(TEXT("external owner snapshot succeeds"), bExternalOk))
        {
            bool bFound = false;
            for (const TSharedPtr<FJsonValue>& Level : ExternalOut->GetObjectField(TEXT("world"))->GetArrayField(TEXT("levels")))
                for (const TSharedPtr<FJsonValue>& Actor : Level->AsObject()->GetArrayField(TEXT("actors")))
                    if (Actor->AsObject()->GetStringField(TEXT("object_path")) == ParentOwner->GetPathName())
                    {
                        bFound = true;
                        TestEqual(TEXT("owner outside snapshot retained"), Actor->AsObject()->GetStringField(TEXT("owner_actor_path")), Owner->GetPathName());
                    }
            TestTrue(TEXT("owned actor remains in snapshot"), bFound);
        }
    }
    for (UObject* Object : { static_cast<UObject*>(World), static_cast<UObject*>(World->PersistentLevel),
        static_cast<UObject*>(Owner), static_cast<UObject*>(Logic), static_cast<UObject*>(Root),
        static_cast<UObject*>(Mesh) })
    for (EObjectFlags Flag : { RF_NeedLoad, RF_NeedPostLoad, RF_NeedPostLoadSubobjects })
    {
        Object->SetFlags(Flag);
        TSharedRef<FJsonObject> FlaggedOut = MakeShared<FJsonObject>();
        const bool bAccepted = InspectEditorWorld(WorldPackage->GetName(), FlaggedOut, Error);
        const bool bFlagPreserved = Object->HasAnyFlags(Flag);
        Object->ClearFlags(Flag);
        TestFalse(TEXT("unfinished participant rejects snapshot"), bAccepted);
        TestEqual(TEXT("unfinished participant error"), Error, FString(TEXT("invalid_world_state")));
        TestFalse(TEXT("unfinished participant emits no world"), FlaggedOut->HasField(TEXT("world")));
        TestTrue(TEXT("inspection does not finish loading"), bFlagPreserved);
    }
    Logic->MarkPendingKill();
    TSharedRef<FJsonObject> InvalidComponentOut = MakeShared<FJsonObject>();
    const bool bInvalidComponentAccepted = InspectEditorWorld(WorldPackage->GetName(), InvalidComponentOut, Error);
    Logic->ClearPendingKill();
    TestFalse(TEXT("pending kill owned component rejects snapshot"), bInvalidComponentAccepted);
    TestEqual(TEXT("pending kill component error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("pending kill component emits no world"), InvalidComponentOut->HasField(TEXT("world")));
    ParentOwner->SetOwner(nullptr);
    Owner->MarkPendingKill();
    TSharedRef<FJsonObject> InvalidActorOut = MakeShared<FJsonObject>();
    const bool bInvalidActorAccepted = InspectEditorWorld(WorldPackage->GetName(), InvalidActorOut, Error);
    Owner->ClearPendingKill();
    ParentOwner->SetOwner(Owner);
    TestFalse(TEXT("pending kill actor slot rejects snapshot"), bInvalidActorAccepted);
    TestEqual(TEXT("pending kill actor error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("pending kill actor emits no world"), InvalidActorOut->HasField(TEXT("world")));
    if (OwnerIndex != INDEX_NONE)
    {
        TSharedRef<FJsonObject> InvalidOwnerOut = MakeShared<FJsonObject>();
        bool bInvalidOwnerRejected = false;
        {
            World->PersistentLevel->Actors[OwnerIndex] = nullptr;
            Owner->MarkPendingKill();
            ON_SCOPE_EXIT
            {
                Owner->ClearPendingKill();
                World->PersistentLevel->Actors[OwnerIndex] = Owner;
            };
            bInvalidOwnerRejected = !InspectEditorWorld(WorldPackage->GetName(), InvalidOwnerOut, Error);
        }
        TestTrue(TEXT("invalid owner rejects snapshot"), bInvalidOwnerRejected);
        TestEqual(TEXT("invalid owner error"), Error, FString(TEXT("invalid_world_state")));
        TestFalse(TEXT("invalid owner emits no partial world"), InvalidOwnerOut->HasField(TEXT("world")));
    }
    Owner->RemoveOwnedComponent(Root);
    TSharedRef<FJsonObject> Rejected = MakeShared<FJsonObject>();
    const bool bRejected = !InspectEditorWorld(WorldPackage->GetName(), Rejected, Error);
    Owner->AddOwnedComponent(Root);
    TestTrue(TEXT("root absent from owned set rejects transient snapshot"), bRejected);
    TestEqual(TEXT("transient inconsistency error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("no partial component snapshot"), Rejected->HasField(TEXT("world")));
    TestTrue(TEXT("rejected read preserves root cache"), Root->GetComponentTransform().Equals(Cached, 0));
    TestTrue(TEXT("rejected read preserves attachment"), Root->GetAttachParent() == Parent);
    TestFalse(TEXT("rejected read does not register"), Root->IsRegistered());
    return true;
}
#endif
