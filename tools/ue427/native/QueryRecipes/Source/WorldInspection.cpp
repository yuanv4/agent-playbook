#include "WorldInspection.h"
#include "Editor.h"
#include "Components/ActorComponent.h"
#include "Components/SceneComponent.h"
#include "Components/PrimitiveComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/Engine.h"
#include "Engine/Level.h"
#include "Engine/LevelStreaming.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

namespace
{
bool Ready(const UObject* Object)
{
    return IsValid(Object) && !Object->HasAnyFlags(RF_NeedLoad | RF_NeedPostLoad | RF_NeedPostLoadSubobjects);
}

TArray<TSharedPtr<FJsonValue>> NameValues(const TArray<FName>& Names)
{
    TArray<TSharedPtr<FJsonValue>> Values;
    for (const FName& Name : Names)
    {
        if (Name.IsNone()) Values.Add(MakeShared<FJsonValueNull>());
        else Values.Add(MakeShared<FJsonValueString>(Name.ToString()));
    }
    return Values;
}

TArray<TSharedPtr<FJsonValue>> VectorValues(const FVector& Vector)
{
    return { MakeShared<FJsonValueNumber>(Vector.X), MakeShared<FJsonValueNumber>(Vector.Y),
        MakeShared<FJsonValueNumber>(Vector.Z) };
}
}

bool InspectEditorWorld(const FString& PackageName, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    Error.Reset();
    if (!IsInGameThread() || IsAsyncLoading())
    {
        Error = TEXT("invalid_world_state");
        return false;
    }
    if (!GEditor)
    {
        Error = TEXT("world_unavailable");
        return false;
    }

    if (!Ready(GEditor))
    {
        Error = TEXT("invalid_world_state");
        return false;
    }

    const UWorld* World = nullptr;
    int32 EditorWorldCount = 0;
    // This const accessor never creates a context or loads a world.
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
    {
        const UWorld* ContextWorld = Context.World();
        if (ContextWorld && !Ready(ContextWorld))
        {
            Error = TEXT("invalid_world_state");
            return false;
        }
        if (Context.WorldType == EWorldType::PIE
            || (ContextWorld && ContextWorld->WorldType == EWorldType::PIE))
        {
            Error = TEXT("world_unavailable");
            return false;
        }
        if (Context.WorldType == EWorldType::Editor && ContextWorld
            && ContextWorld->WorldType == EWorldType::Editor)
        {
            World = ContextWorld;
            ++EditorWorldCount;
        }
    }
    if (EditorWorldCount == 0)
    {
        Error = TEXT("world_unavailable");
        return false;
    }
    if (EditorWorldCount != 1)
    {
        Error = TEXT("world_ambiguous");
        return false;
    }
    if (!Ready(World->GetOutermost()))
    {
        Error = TEXT("invalid_world_state");
        return false;
    }
    if (!World->GetOutermost()->GetName().Equals(PackageName, ESearchCase::CaseSensitive))
    {
        Error = TEXT("world_not_current");
        return false;
    }

    TArray<const ULevel*> Levels;
    // GetLevels is the attached level list, not all loaded streaming-level assets.
    for (const ULevel* Level : World->GetLevels())
    {
        if (!Ready(Level) || !Ready(Level->GetOutermost()) || Level->OwningWorld != World)
        {
            Error = TEXT("invalid_world_state");
            return false;
        }
        Levels.Add(Level);
    }
    Levels.StableSort([](const ULevel& A, const ULevel& B)
    {
        return A.GetPathName().Compare(B.GetPathName(), ESearchCase::CaseSensitive) < 0;
    });

    TArray<TSharedPtr<FJsonValue>> LevelValues;
    for (const ULevel* Level : Levels)
    {
        TArray<const AActor*> Actors;
        for (const AActor* Actor : Level->Actors)
        {
            if (!Actor) continue;
            if (!Ready(Actor) || !Ready(Actor->GetClass()))
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            if (Actor->HasAnyFlags(RF_ClassDefaultObject)) continue;
            if (Actor->GetLevel() != Level)
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            Actors.Add(Actor);
        }
        Actors.StableSort([](const AActor& A, const AActor& B)
        {
            return A.GetPathName().Compare(B.GetPathName(), ESearchCase::CaseSensitive) < 0;
        });

        TArray<TSharedPtr<FJsonValue>> ActorValues;
        for (const AActor* Actor : Actors)
        {
            const AActor* OwnerActor = Actor->GetOwner();
            if (OwnerActor && !Ready(OwnerActor))
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            const USceneComponent* Root = Actor->GetRootComponent();
            if (Root && !Ready(Root))
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            TArray<UActorComponent*> Components;
            for (UActorComponent* Component : Actor->GetComponents())
            {
                if (!Component) continue;
                if (!Ready(Component) || !Ready(Component->GetClass()))
                {
                    Error = TEXT("invalid_world_state");
                    return false;
                }
                if (!Component->HasAnyFlags(RF_ClassDefaultObject)) Components.Add(Component);
            }
            // Ownership can be temporarily inconsistent during editor changes. Reject
            // this snapshot, not the asset, and never rebuild the owned set here.
            if (Root && !Components.Contains(Root))
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            Components.StableSort([](const UActorComponent& A, const UActorComponent& B)
            {
                return A.GetPathName().Compare(B.GetPathName(), ESearchCase::CaseSensitive) < 0;
            });
            TArray<TSharedPtr<FJsonValue>> ComponentValues;
            for (const UActorComponent* Component : Components)
            {
                if (Component->GetOwner() != Actor)
                {
                    Error = TEXT("invalid_world_state");
                    return false;
                }
                const TCHAR* CreationMethod = nullptr;
                switch (Component->CreationMethod)
                {
                case EComponentCreationMethod::Native: CreationMethod = TEXT("native"); break;
                case EComponentCreationMethod::SimpleConstructionScript: CreationMethod = TEXT("simple_construction_script"); break;
                case EComponentCreationMethod::UserConstructionScript: CreationMethod = TEXT("user_construction_script"); break;
                case EComponentCreationMethod::Instance: CreationMethod = TEXT("instance"); break;
                default: Error = TEXT("invalid_world_state"); return false;
                }
                TSharedRef<FJsonObject> ComponentValue = MakeShared<FJsonObject>();
                ComponentValue->SetStringField(TEXT("creation_method"), CreationMethod);
                ComponentValue->SetBoolField(TEXT("auto_activate"), Component->bAutoActivate);
                ComponentValue->SetBoolField(TEXT("is_active"), Component->UActorComponent::IsActive());
                ComponentValue->SetBoolField(TEXT("is_editor_only"), Component->bIsEditorOnly);
                ComponentValue->SetStringField(TEXT("object_path"), Component->GetPathName());
                ComponentValue->SetStringField(TEXT("class_path"), Component->GetClass()->GetPathName());
                ComponentValue->SetBoolField(TEXT("registered"), Component->IsRegistered());
                ComponentValue->SetArrayField(TEXT("component_tags"), NameValues(Component->ComponentTags));
                if (const USceneComponent* Scene = Cast<USceneComponent>(Component))
                {
                    const TCHAR* Mobility = nullptr;
                    switch (Scene->Mobility)
                    {
                    case EComponentMobility::Static: Mobility = TEXT("static"); break;
                    case EComponentMobility::Stationary: Mobility = TEXT("stationary"); break;
                    case EComponentMobility::Movable: Mobility = TEXT("movable"); break;
                    default: Error = TEXT("invalid_world_state"); return false;
                    }
                    const USceneComponent* Parent = Scene->GetAttachParent();
                    const FTransform Cached = Scene->GetComponentTransform();
                    const FVector RelativeLocation = Scene->USceneComponent::GetRelativeLocation();
                    const FRotator RelativeRotation = Scene->USceneComponent::GetRelativeRotation();
                    const FVector RelativeScale = Scene->USceneComponent::GetRelativeScale3D();
                    if ((Parent && !Ready(Parent)) || Cached.ContainsNaN() || RelativeLocation.ContainsNaN()
                        || RelativeRotation.ContainsNaN() || RelativeScale.ContainsNaN())
                    {
                        Error = TEXT("invalid_world_state");
                        return false;
                    }
                    const FQuat Rotation = Cached.GetRotation();
                    TSharedRef<FJsonObject> TransformValue = MakeShared<FJsonObject>();
                    TransformValue->SetArrayField(TEXT("translation"), VectorValues(Cached.GetTranslation()));
                    TransformValue->SetArrayField(TEXT("rotation"), {
                        MakeShared<FJsonValueNumber>(Rotation.X), MakeShared<FJsonValueNumber>(Rotation.Y),
                        MakeShared<FJsonValueNumber>(Rotation.Z), MakeShared<FJsonValueNumber>(Rotation.W) });
                    TransformValue->SetArrayField(TEXT("scale"), VectorValues(Cached.GetScale3D()));
                    TSharedRef<FJsonObject> SceneValue = MakeShared<FJsonObject>();
                    SceneValue->SetStringField(TEXT("attach_parent_path"), Parent ? Parent->GetPathName() : FString());
                    const FName Socket = Scene->GetAttachSocketName();
                    SceneValue->SetStringField(TEXT("attach_socket_name"), Socket.IsNone() ? FString() : Socket.ToString());
                    SceneValue->SetObjectField(TEXT("cached_world_transform"), TransformValue);
                    TSharedRef<FJsonObject> RelativeValue = MakeShared<FJsonObject>();
                    RelativeValue->SetArrayField(TEXT("location"), VectorValues(RelativeLocation));
                    RelativeValue->SetArrayField(TEXT("rotation"), {
                        MakeShared<FJsonValueNumber>(RelativeRotation.Pitch), MakeShared<FJsonValueNumber>(RelativeRotation.Yaw),
                        MakeShared<FJsonValueNumber>(RelativeRotation.Roll) });
                    RelativeValue->SetArrayField(TEXT("scale"), VectorValues(RelativeScale));
                    SceneValue->SetObjectField(TEXT("relative_transform"), RelativeValue);
                    SceneValue->SetBoolField(TEXT("absolute_location"), Scene->IsUsingAbsoluteLocation());
                    SceneValue->SetBoolField(TEXT("absolute_rotation"), Scene->IsUsingAbsoluteRotation());
                    SceneValue->SetBoolField(TEXT("absolute_scale"), Scene->IsUsingAbsoluteScale());
                    SceneValue->SetStringField(TEXT("mobility"), Mobility);
                    SceneValue->SetBoolField(TEXT("visible_flag"), Scene->GetVisibleFlag());
                    SceneValue->SetBoolField(TEXT("hidden_in_game"), Scene->bHiddenInGame);
                    ComponentValue->SetObjectField(TEXT("scene"), SceneValue);
                }
                else
                {
                    ComponentValue->SetField(TEXT("scene"), MakeShared<FJsonValueNull>());
                }
                if (const UPrimitiveComponent* Primitive = Cast<UPrimitiveComponent>(Component))
                {
                    if (!FMath::IsFinite(Primitive->MinDrawDistance) || !FMath::IsFinite(Primitive->LDMaxDrawDistance)
                        || !FMath::IsFinite(Primitive->CachedMaxDrawDistance))
                    {
                        Error = TEXT("invalid_world_state");
                        return false;
                    }
                    const TCHAR* CollisionEnabled = nullptr;
                    switch (Primitive->BodyInstance.GetCollisionEnabled(false))
                    {
                    case ECollisionEnabled::NoCollision: CollisionEnabled = TEXT("no_collision"); break;
                    case ECollisionEnabled::QueryOnly: CollisionEnabled = TEXT("query_only"); break;
                    case ECollisionEnabled::PhysicsOnly: CollisionEnabled = TEXT("physics_only"); break;
                    case ECollisionEnabled::QueryAndPhysics: CollisionEnabled = TEXT("query_and_physics"); break;
                    default: Error = TEXT("invalid_world_state"); return false;
                    }
                    TSharedRef<FJsonObject> BodyPhysics = MakeShared<FJsonObject>();
                    BodyPhysics->SetBoolField(TEXT("simulate_physics"), Primitive->BodyInstance.bSimulatePhysics);
                    BodyPhysics->SetBoolField(TEXT("enable_gravity"), Primitive->BodyInstance.bEnableGravity);
                    BodyPhysics->SetBoolField(TEXT("use_ccd"), Primitive->BodyInstance.bUseCCD);
                    ComponentValue->SetObjectField(TEXT("primitive_body_physics"), BodyPhysics);
                    ComponentValue->SetBoolField(TEXT("primitive_notify_rigid_body_collision"), Primitive->BodyInstance.bNotifyRigidBodyCollision);
                    ComponentValue->SetStringField(TEXT("primitive_collision_enabled"), CollisionEnabled);
                    ComponentValue->SetNumberField(TEXT("primitive_collision_object_type"), static_cast<uint8>(Primitive->BodyInstance.GetObjectType()));
                    TArray<TSharedPtr<FJsonValue>> Responses;
                    for (int32 Channel = 0; Channel < 32; ++Channel)
                    {
                        Responses.Add(MakeShared<FJsonValueNumber>(static_cast<uint8>(Primitive->BodyInstance.GetResponseToChannel(static_cast<ECollisionChannel>(Channel)))));
                    }
                    ComponentValue->SetArrayField(TEXT("primitive_collision_responses"), Responses);
                    TSharedRef<FJsonObject> DrawDistance = MakeShared<FJsonObject>();
                    DrawDistance->SetNumberField(TEXT("min_draw_distance"), Primitive->MinDrawDistance);
                    DrawDistance->SetNumberField(TEXT("desired_max_draw_distance"), Primitive->LDMaxDrawDistance);
                    DrawDistance->SetNumberField(TEXT("cached_max_draw_distance"), Primitive->CachedMaxDrawDistance);
                    DrawDistance->SetBoolField(TEXT("never_distance_cull"), Primitive->bNeverDistanceCull);
                    DrawDistance->SetBoolField(TEXT("allow_cull_distance_volume"), Primitive->bAllowCullDistanceVolume);
                    ComponentValue->SetObjectField(TEXT("primitive_draw_distance"), DrawDistance);
                    TSharedRef<FJsonObject> Shadow = MakeShared<FJsonObject>();
                    Shadow->SetBoolField(TEXT("cast_shadow"), Primitive->CastShadow);
                    Shadow->SetBoolField(TEXT("cast_dynamic_shadow"), Primitive->bCastDynamicShadow);
                    Shadow->SetBoolField(TEXT("cast_static_shadow"), Primitive->bCastStaticShadow);
                    ComponentValue->SetObjectField(TEXT("primitive_shadow"), Shadow);
                    TSharedRef<FJsonObject> RenderPass = MakeShared<FJsonObject>();
                    RenderPass->SetBoolField(TEXT("render_in_main_pass"), Primitive->bRenderInMainPass);
                    RenderPass->SetBoolField(TEXT("render_in_depth_pass"), Primitive->bRenderInDepthPass);
                    RenderPass->SetBoolField(TEXT("render_custom_depth"), Primitive->bRenderCustomDepth);
                    ComponentValue->SetObjectField(TEXT("primitive_render_pass"), RenderPass);
                    TSharedRef<FJsonObject> CustomDepth = MakeShared<FJsonObject>();
                    CustomDepth->SetNumberField(TEXT("stencil_value"), Primitive->CustomDepthStencilValue);
                    CustomDepth->SetNumberField(TEXT("stencil_write_mask"), static_cast<uint8>(Primitive->CustomDepthStencilWriteMask));
                    ComponentValue->SetObjectField(TEXT("primitive_custom_depth"), CustomDepth);
                    TSharedRef<FJsonObject> OwnerVisibility = MakeShared<FJsonObject>();
                    OwnerVisibility->SetBoolField(TEXT("owner_no_see"), Primitive->bOwnerNoSee);
                    OwnerVisibility->SetBoolField(TEXT("only_owner_see"), Primitive->bOnlyOwnerSee);
                    ComponentValue->SetObjectField(TEXT("primitive_owner_visibility"), OwnerVisibility);
                    ComponentValue->SetBoolField(TEXT("primitive_receives_decals"), Primitive->bReceivesDecals);
                }
                else
                {
                    ComponentValue->SetField(TEXT("primitive_body_physics"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_notify_rigid_body_collision"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_collision_enabled"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_collision_object_type"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_collision_responses"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_draw_distance"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_shadow"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_render_pass"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_custom_depth"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_owner_visibility"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetField(TEXT("primitive_receives_decals"), MakeShared<FJsonValueNull>());
                }
                if (const UStaticMeshComponent* StaticMeshComponent = Cast<UStaticMeshComponent>(Component))
                {
                    const UStaticMesh* Mesh = StaticMeshComponent->GetStaticMesh();
                    if (Mesh && !Ready(Mesh))
                    {
                        Error = TEXT("invalid_world_state");
                        return false;
                    }
                    TSharedRef<FJsonObject> StaticMeshValue = MakeShared<FJsonObject>();
                    if (Mesh) StaticMeshValue->SetStringField(TEXT("asset_path"), Mesh->GetPathName());
                    else StaticMeshValue->SetField(TEXT("asset_path"), MakeShared<FJsonValueNull>());
                    ComponentValue->SetObjectField(TEXT("static_mesh"), StaticMeshValue);
                }
                else
                {
                    ComponentValue->SetField(TEXT("static_mesh"), MakeShared<FJsonValueNull>());
                }
                ComponentValues.Add(MakeShared<FJsonValueObject>(ComponentValue));
            }
            // UE4.27 returns cached ComponentToWorld, or Identity without a root.
            // Copy directly: do not refresh components or convert through a rotator.
            const FTransform Transform = Actor->GetActorTransform();
            if (Transform.ContainsNaN())
            {
                Error = TEXT("invalid_world_state");
                return false;
            }
            const FQuat Rotation = Transform.GetRotation();
            TSharedRef<FJsonObject> ActorValue = MakeShared<FJsonObject>();
            ActorValue->SetStringField(TEXT("object_path"), Actor->GetPathName());
            ActorValue->SetStringField(TEXT("class_path"), Actor->GetClass()->GetPathName());
            const FName FolderPath = Actor->GetFolderPath();
            ActorValue->SetStringField(TEXT("folder_path"), FolderPath.IsNone() ? FString() : FolderPath.ToString());
            if (OwnerActor) ActorValue->SetStringField(TEXT("owner_actor_path"), OwnerActor->GetPathName());
            else ActorValue->SetField(TEXT("owner_actor_path"), MakeShared<FJsonValueNull>());
            ActorValue->SetArrayField(TEXT("tags"), NameValues(Actor->Tags));
            ActorValue->SetArrayField(TEXT("layers"), NameValues(Actor->Layers));
            ActorValue->SetStringField(TEXT("root_component_path"), Root ? Root->GetPathName() : FString());
            ActorValue->SetBoolField(TEXT("actor_enable_collision"), Actor->AActor::GetActorEnableCollision());
            ActorValue->SetBoolField(TEXT("is_editor_only_actor"), Actor->bIsEditorOnlyActor);
            ActorValue->SetBoolField(TEXT("hidden_in_game"), Actor->IsHidden());
            ActorValue->SetBoolField(TEXT("hidden_in_editor_at_startup"), Actor->IsHiddenEdAtStartup());
            ActorValue->SetBoolField(TEXT("hidden_in_editor"), Actor->IsHiddenEd());
            ActorValue->SetArrayField(TEXT("translation"), VectorValues(Transform.GetTranslation()));
            ActorValue->SetArrayField(TEXT("rotation"), {
                MakeShared<FJsonValueNumber>(Rotation.X), MakeShared<FJsonValueNumber>(Rotation.Y),
                MakeShared<FJsonValueNumber>(Rotation.Z), MakeShared<FJsonValueNumber>(Rotation.W) });
            ActorValue->SetArrayField(TEXT("scale"), VectorValues(Transform.GetScale3D()));
            ActorValue->SetArrayField(TEXT("components"), ComponentValues);
            ActorValues.Add(MakeShared<FJsonValueObject>(ActorValue));
        }

        TSharedRef<FJsonObject> LevelValue = MakeShared<FJsonObject>();
        LevelValue->SetStringField(TEXT("object_path"), Level->GetPathName());
        LevelValue->SetStringField(TEXT("package_name"), Level->GetOutermost()->GetName());
        LevelValue->SetArrayField(TEXT("actors"), ActorValues);
        LevelValues.Add(MakeShared<FJsonValueObject>(LevelValue));
    }

    TArray<TSharedPtr<FJsonValue>> StreamingValues;
    const TArray<ULevelStreaming*>& StreamingLevels = World->GetStreamingLevels();
    for (int32 Index = 0; Index < StreamingLevels.Num(); ++Index)
    {
        const ULevelStreaming* Streaming = StreamingLevels[Index];
        if (!Streaming)
        {
            StreamingValues.Add(MakeShared<FJsonValueNull>());
            continue;
        }
        if (!Ready(Streaming) || !Ready(Streaming->GetClass()))
        {
            Error = TEXT("invalid_world_state");
            return false;
        }
        const ULevel* Loaded = Streaming->GetLoadedLevel();
        if (Loaded && !Ready(Loaded))
        {
            Error = TEXT("invalid_world_state");
            return false;
        }
        const TCHAR* State = nullptr;
        switch (Streaming->ULevelStreaming::GetCurrentState())
        {
        case ULevelStreaming::ECurrentState::Removed: State = TEXT("Removed"); break;
        case ULevelStreaming::ECurrentState::Unloaded: State = TEXT("Unloaded"); break;
        case ULevelStreaming::ECurrentState::FailedToLoad: State = TEXT("FailedToLoad"); break;
        case ULevelStreaming::ECurrentState::Loading: State = TEXT("Loading"); break;
        case ULevelStreaming::ECurrentState::LoadedNotVisible: State = TEXT("LoadedNotVisible"); break;
        case ULevelStreaming::ECurrentState::MakingVisible: State = TEXT("MakingVisible"); break;
        case ULevelStreaming::ECurrentState::LoadedVisible: State = TEXT("LoadedVisible"); break;
        case ULevelStreaming::ECurrentState::MakingInvisible: State = TEXT("MakingInvisible"); break;
        default: Error = TEXT("invalid_world_state"); return false;
        }
        const FTransform& Transform = Streaming->LevelTransform;
        if (Transform.ContainsNaN())
        {
            Error = TEXT("invalid_world_state");
            return false;
        }
        const FQuat Rotation = Transform.GetRotation();
        TSharedRef<FJsonObject> TransformValue = MakeShared<FJsonObject>();
        TransformValue->SetArrayField(TEXT("translation"), VectorValues(Transform.GetTranslation()));
        TransformValue->SetArrayField(TEXT("rotation"), {
            MakeShared<FJsonValueNumber>(Rotation.X), MakeShared<FJsonValueNumber>(Rotation.Y),
            MakeShared<FJsonValueNumber>(Rotation.Z), MakeShared<FJsonValueNumber>(Rotation.W) });
        TransformValue->SetArrayField(TEXT("scale"), VectorValues(Transform.GetScale3D()));
        TSharedRef<FJsonObject> Entry = MakeShared<FJsonObject>();
        Entry->SetStringField(TEXT("current_state"), State);
        Entry->SetBoolField(TEXT("should_be_visible_flag"), Streaming->ULevelStreaming::GetShouldBeVisibleFlag());
        Entry->SetBoolField(TEXT("should_be_visible_in_editor"), Streaming->ULevelStreaming::GetShouldBeVisibleInEditor());
        Entry->SetObjectField(TEXT("level_transform"), TransformValue);
        Entry->SetNumberField(TEXT("index"), Index);
        Entry->SetStringField(TEXT("object_path"), Streaming->GetPathName());
        Entry->SetStringField(TEXT("class_path"), Streaming->GetClass()->GetPathName());
        Entry->SetStringField(TEXT("world_asset_path"), Streaming->GetWorldAsset().ToSoftObjectPath().ToString());
        if (Loaded) Entry->SetStringField(TEXT("loaded_level_path"), Loaded->GetPathName());
        else Entry->SetField(TEXT("loaded_level_path"), MakeShared<FJsonValueNull>());
        StreamingValues.Add(MakeShared<FJsonValueObject>(Entry));
    }

    TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
    Result->SetArrayField(TEXT("streaming_levels"), StreamingValues);
    Result->SetStringField(TEXT("object_path"), World->GetPathName());
    Result->SetStringField(TEXT("package_name"), World->GetOutermost()->GetName());
    Result->SetArrayField(TEXT("levels"), LevelValues);
    Out->SetObjectField(TEXT("world"), Result);
    return true;
}
