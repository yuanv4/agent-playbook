#if WITH_DEV_AUTOMATION_TESTS
#include "WorldInspection.h"
#include "Editor.h"
#include "Engine/World.h"
#include "Engine/Level.h"
#include "Components/SceneComponent.h"
#include "Components/InputComponent.h"
#include "GameFramework/Actor.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectIterator.h"
#include <limits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldFlagsTest, "UE427EditorBridge.World.SceneFlags", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWorldFlagsTest::RunTest(const FString&)
{
    UWorld* World = nullptr;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
        if (Context.WorldType == EWorldType::Editor && Context.World()) World = Context.World();
    if (!TestNotNull(TEXT("Editor world"), World)) return false;
    UPackage* Package = World->GetOutermost();
    const bool OriginalDirty = Package->IsDirty();
    if (!TestNotNull(TEXT("persistent level"), World->PersistentLevel)) return false;
    UPackage* LevelPackage = World->PersistentLevel->GetOutermost();
    const bool LevelOriginalDirty = LevelPackage->IsDirty();
    FActorSpawnParameters Spawn;
    Spawn.ObjectFlags = RF_Transient;
    Spawn.OverrideLevel = World->PersistentLevel;
    AActor* Actor = World->SpawnActor<AActor>(Spawn);
    ON_SCOPE_EXIT
    {
        if (Actor) World->DestroyActor(Actor);
        LevelPackage->SetDirtyFlag(LevelOriginalDirty);
        Package->SetDirtyFlag(OriginalDirty);
    };
    if (!TestNotNull(TEXT("fixture actor"), Actor)) return false;
    USceneComponent* Scene = NewObject<USceneComponent>(Actor, TEXT("FlagsScene"), RF_Transient);
    UInputComponent* Logic = NewObject<UInputComponent>(Actor, TEXT("FlagsLogic"), RF_Transient);
    Actor->AddOwnedComponent(Scene);
    Actor->AddOwnedComponent(Logic);
    Actor->SetRootComponent(Scene);
    USceneComponent* Attached = NewObject<USceneComponent>(Actor, TEXT("FlagsAttached"), RF_Transient);
    Actor->AddOwnedComponent(Attached);
    Attached->SetupAttachment(Scene);
    Attached->SetAbsolute(true, false, true);
    Attached->SetMobility(EComponentMobility::Movable);
    Attached->RegisterComponent();
    if (!TestTrue(TEXT("attached fixture registered"), Attached->IsRegistered())) return false;
    const EComponentMobility::Type Mobilities[] = { EComponentMobility::Static, EComponentMobility::Stationary, EComponentMobility::Movable };
    const TCHAR* Labels[] = { TEXT("static"), TEXT("stationary"), TEXT("movable") };
    for (int32 Mobility = 0; Mobility < 3; ++Mobility)
    for (int32 Bits = 0; Bits < 8; ++Bits)
    {
        Scene->SetVisibleFlag((Bits & 1) != 0);
        Scene->bHiddenInGame = (Bits & 2) != 0;
        Attached->SetVisibleFlag((Bits & 4) != 0);
        Attached->bHiddenInGame = (Bits & 1) != 0;
        Actor->SetActorHiddenInGame((Bits & 4) == 0);
        // Setup can update caches. Snapshot only after setup; production must not.
        Scene->SetMobility(Mobilities[Mobility]);
        Scene->SetAbsolute((Bits & 1) != 0, (Bits & 2) != 0, (Bits & 4) != 0);
        Scene->SetRelativeLocation_Direct(FVector(12, -3, 0.5f));
        Scene->SetRelativeRotation_Direct(FRotator(725, -270, 33));
        Scene->SetRelativeScale3D_Direct(FVector(-2, 0, 4));
        const FTransform DeliberateCache(FQuat::Identity, FVector(321, -12, 54), FVector(2, 3, 4));
        Scene->SetComponentToWorld(DeliberateCache);
        const FTransform AttachedCacheBefore = Attached->GetComponentTransform();
        const FTransform AttachedRelativeBefore = Attached->GetRelativeTransform();
        const FTransform RelativeBefore = Scene->GetRelativeTransform();
        const bool RegisteredBefore = Scene->IsRegistered();
        const USceneComponent* ParentBefore = Scene->GetAttachParent();
        TMap<FString, bool> Before;
        for (TObjectIterator<UPackage> It; It; ++It) Before.Add(It->GetPathName(), It->IsDirty());
        const TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        FString Error;
        if (!TestTrue(TEXT("scene flags snapshot succeeds"), InspectEditorWorld(Package->GetName(), Out, Error))) return false;
        bool FoundScene = false, FoundLogic = false, FoundAttached = false;
        for (const auto& Level : Out->GetObjectField(TEXT("world"))->GetArrayField(TEXT("levels")))
        for (const auto& ActorValue : Level->AsObject()->GetArrayField(TEXT("actors")))
        {
            if (ActorValue->AsObject()->GetStringField(TEXT("object_path")) != Actor->GetPathName()) continue;
            for (const auto& Component : ActorValue->AsObject()->GetArrayField(TEXT("components")))
            {
                const TSharedPtr<FJsonObject> Value = Component->AsObject();
                if (Value->GetStringField(TEXT("object_path")) == Logic->GetPathName())
                {
                    FoundLogic = true;
                    TestTrue(TEXT("non-scene remains null"), Value->Values.FindChecked(TEXT("scene"))->IsNull());
                }
                if (Value->GetStringField(TEXT("object_path")) == Attached->GetPathName())
                {
                    FoundAttached = true;
                    const TSharedPtr<FJsonObject> Flags = Value->GetObjectField(TEXT("scene"));
                    TestEqual(TEXT("attached raw visible"), Flags->GetBoolField(TEXT("visible_flag")), (Bits & 4) != 0);
                    TestEqual(TEXT("attached raw game hidden"), Flags->GetBoolField(TEXT("hidden_in_game")), (Bits & 1) != 0);
                    TestTrue(TEXT("attached reported registered"), Value->GetBoolField(TEXT("registered")));
                    TestEqual(TEXT("attached parent path"), Flags->GetStringField(TEXT("attach_parent_path")), Scene->GetPathName());
                    TestTrue(TEXT("attached absolute location"), Flags->GetBoolField(TEXT("absolute_location")));
                    TestFalse(TEXT("attached relative rotation"), Flags->GetBoolField(TEXT("absolute_rotation")));
                    TestTrue(TEXT("attached absolute scale"), Flags->GetBoolField(TEXT("absolute_scale")));
                    TestEqual(TEXT("attached mobility"), Flags->GetStringField(TEXT("mobility")), FString(TEXT("movable")));
                }
                if (Value->GetStringField(TEXT("object_path")) != Scene->GetPathName()) continue;
                FoundScene = true;
                const TSharedPtr<FJsonObject> Flags = Value->GetObjectField(TEXT("scene"));
                TestEqual(TEXT("raw visible"), Flags->GetBoolField(TEXT("visible_flag")), (Bits & 1) != 0);
                TestEqual(TEXT("raw game hidden"), Flags->GetBoolField(TEXT("hidden_in_game")), (Bits & 2) != 0);
                TestEqual(TEXT("absolute location"), Flags->GetBoolField(TEXT("absolute_location")), (Bits & 1) != 0);
                TestEqual(TEXT("absolute rotation"), Flags->GetBoolField(TEXT("absolute_rotation")), (Bits & 2) != 0);
                TestEqual(TEXT("absolute scale"), Flags->GetBoolField(TEXT("absolute_scale")), (Bits & 4) != 0);
                TestEqual(TEXT("mobility label"), Flags->GetStringField(TEXT("mobility")), FString(Labels[Mobility]));
                const TSharedPtr<FJsonObject> Relative = Flags->GetObjectField(TEXT("relative_transform"));
                const auto Check = [this, &Relative](const TCHAR* Key, double X, double Y, double Z)
                {
                    const auto& Values = Relative->GetArrayField(Key);
                    if (!TestEqual(Key, Values.Num(), 3)) return;
                    TestEqual(Key, Values[0]->AsNumber(), X);
                    TestEqual(Key, Values[1]->AsNumber(), Y);
                    TestEqual(Key, Values[2]->AsNumber(), Z);
                };
                Check(TEXT("location"), 12, -3, 0.5);
                Check(TEXT("rotation"), 725, -270, 33);
                Check(TEXT("scale"), -2, 0, 4);
            }
        }
        TestEqual(TEXT("visible unchanged"), Scene->GetVisibleFlag(), (Bits & 1) != 0);
        TestEqual(TEXT("hidden unchanged"), bool(Scene->bHiddenInGame), (Bits & 2) != 0);
        TestEqual(TEXT("attached visible unchanged"), Attached->GetVisibleFlag(), (Bits & 4) != 0);
        TestEqual(TEXT("attached hidden unchanged"), bool(Attached->bHiddenInGame), (Bits & 1) != 0);
        TestTrue(TEXT("attached fixture reported"), FoundAttached);
        TestTrue(TEXT("attached remains registered"), Attached->IsRegistered());
        TestTrue(TEXT("attached parent unchanged"), Attached->GetAttachParent() == Scene);
        TestTrue(TEXT("attached cache unchanged"), Attached->GetComponentTransform().Equals(AttachedCacheBefore, 0));
        TestTrue(TEXT("attached relative unchanged"), Attached->GetRelativeTransform().Equals(AttachedRelativeBefore, 0));
        TestTrue(TEXT("fixture scene reported"), FoundScene);
        TestTrue(TEXT("fixture non-scene reported"), FoundLogic);
        TestTrue(TEXT("cache unchanged"), Scene->GetComponentTransform().Equals(DeliberateCache, 0));
        TestTrue(TEXT("relative unchanged"), Scene->GetRelativeTransform().Equals(RelativeBefore, 0));
        TestEqual(TEXT("registration unchanged"), Scene->IsRegistered(), RegisteredBefore);
        TestTrue(TEXT("parent unchanged"), Scene->GetAttachParent() == ParentBefore);
        TestEqual(TEXT("location bit unchanged"), Scene->IsUsingAbsoluteLocation(), (Bits & 1) != 0);
        TestEqual(TEXT("rotation bit unchanged"), Scene->IsUsingAbsoluteRotation(), (Bits & 2) != 0);
        TestEqual(TEXT("scale bit unchanged"), Scene->IsUsingAbsoluteScale(), (Bits & 4) != 0);
        TestEqual(TEXT("mobility unchanged"), int32(Scene->Mobility), int32(Mobilities[Mobility]));
        TMap<FString, bool> After;
        for (TObjectIterator<UPackage> It; It; ++It) After.Add(It->GetPathName(), It->IsDirty());
        TestEqual(TEXT("resident package count unchanged"), After.Num(), Before.Num());
        for (const auto& Pair : Before)
        {
            const bool* Dirty = After.Find(Pair.Key);
            TestTrue(TEXT("package still resident"), Dirty != nullptr);
            if (Dirty) TestEqual(TEXT("dirty unchanged"), *Dirty, Pair.Value);
        }
    }
    const EComponentCreationMethod Methods[] = { EComponentCreationMethod::Native, EComponentCreationMethod::SimpleConstructionScript,
        EComponentCreationMethod::UserConstructionScript, EComponentCreationMethod::Instance };
    const TCHAR* MethodLabels[] = { TEXT("native"), TEXT("simple_construction_script"), TEXT("user_construction_script"), TEXT("instance") };
    for (int32 Method = 0; Method < 4; ++Method)
    for (int32 Bits = 0; Bits < 8; ++Bits)
    {
        Logic->CreationMethod = Methods[Method];
        Logic->bAutoActivate = (Bits & 1) != 0;
        Logic->bIsEditorOnly = (Bits & 4) != 0;
        Logic->UActorComponent::SetActive((Bits & 2) != 0);
        const TSharedRef<FJsonObject> StateOut = MakeShared<FJsonObject>();
        FString StateError;
        if (!TestTrue(TEXT("component state snapshot succeeds"), InspectEditorWorld(Package->GetName(), StateOut, StateError))) return false;
        bool Found = false;
        for (const auto& Level : StateOut->GetObjectField(TEXT("world"))->GetArrayField(TEXT("levels")))
        for (const auto& ActorValue : Level->AsObject()->GetArrayField(TEXT("actors")))
        {
            if (ActorValue->AsObject()->GetStringField(TEXT("object_path")) != Actor->GetPathName()) continue;
            for (const auto& Component : ActorValue->AsObject()->GetArrayField(TEXT("components")))
            {
                const TSharedPtr<FJsonObject> Value = Component->AsObject();
                if (Value->GetStringField(TEXT("object_path")) != Logic->GetPathName()) continue;
                Found = true;
                TestEqual(TEXT("creation method"), Value->GetStringField(TEXT("creation_method")), FString(MethodLabels[Method]));
                TestEqual(TEXT("auto activate"), Value->GetBoolField(TEXT("auto_activate")), (Bits & 1) != 0);
                TestEqual(TEXT("is active"), Value->GetBoolField(TEXT("is_active")), (Bits & 2) != 0);
                TestEqual(TEXT("editor only"), Value->GetBoolField(TEXT("is_editor_only")), (Bits & 4) != 0);
            }
        }
        TestTrue(TEXT("logic state reported"), Found);
        TestEqual(TEXT("creation unchanged"), int32(Logic->CreationMethod), int32(Methods[Method]));
        TestEqual(TEXT("activation unchanged"), Logic->UActorComponent::IsActive(), (Bits & 2) != 0);
        TestEqual(TEXT("auto activation unchanged"), bool(Logic->bAutoActivate), (Bits & 1) != 0);
        TestEqual(TEXT("editor only unchanged"), bool(Logic->bIsEditorOnly), (Bits & 4) != 0);
    }
    Logic->CreationMethod = static_cast<EComponentCreationMethod>(255);
    const TSharedRef<FJsonObject> InvalidCreation = MakeShared<FJsonObject>();
    FString CreationError;
    TestFalse(TEXT("unknown creation method rejected"), InspectEditorWorld(Package->GetName(), InvalidCreation, CreationError));
    TestEqual(TEXT("unknown creation method error"), CreationError, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("unknown creation method publishes no world"), InvalidCreation->HasField(TEXT("world")));
    Logic->CreationMethod = EComponentCreationMethod::Native;
    for (int32 Field = 0; Field < 3; ++Field)
    for (float Invalid : { std::numeric_limits<float>::infinity(), -std::numeric_limits<float>::infinity(), std::numeric_limits<float>::quiet_NaN() })
    {
        float* Component = Field == 0 ? &Scene->GetRelativeLocation_DirectMutable().X :
            Field == 1 ? &Scene->GetRelativeRotation_DirectMutable().Pitch : &Scene->GetRelativeScale3D_DirectMutable().X;
        const float Saved = *Component;
        *Component = Invalid;
        const TSharedRef<FJsonObject> InvalidOut = MakeShared<FJsonObject>();
        FString InvalidError;
        const bool bAccepted = InspectEditorWorld(Package->GetName(), InvalidOut, InvalidError);
        *Component = Saved;
        TestFalse(TEXT("nonfinite relative field rejected"), bAccepted);
        TestEqual(TEXT("nonfinite relative error"), InvalidError, FString(TEXT("invalid_world_state")));
        TestFalse(TEXT("nonfinite relative emits no world"), InvalidOut->HasField(TEXT("world")));
    }
    // Corrupt only the test fixture; avoid passing an invalid enum to a setter.
    Scene->Mobility = static_cast<EComponentMobility::Type>(255);
    const TSharedRef<FJsonObject> Rejected = MakeShared<FJsonObject>();
    FString Error;
    TestFalse(TEXT("unknown mobility rejected"), InspectEditorWorld(Package->GetName(), Rejected, Error));
    TestEqual(TEXT("unknown mobility error"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("no partial world published"), Rejected->HasField(TEXT("world")));
    Scene->Mobility = EComponentMobility::Movable;
    return true;
}
#endif
