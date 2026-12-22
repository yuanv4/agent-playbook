#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "HAL/FileManager.h"
#include "Misc/AutomationTest.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "UObject/Package.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

namespace
{
FString WorldFolderCanonicalPath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/")) && Path.Len() > 3) Path.LeftChopInline(1);
    return Path;
}

// This is a point-in-time check, not protection against an external path swap.
bool WorldFolderNoReparseAncestors(FString Path)
{
#if PLATFORM_WINDOWS
    Path = WorldFolderCanonicalPath(Path);
    while (!Path.IsEmpty())
    {
        const DWORD Attributes = GetFileAttributesW(*Path);
        if (Attributes == INVALID_FILE_ATTRIBUTES)
        {
            const DWORD Error = GetLastError();
            if (Error != ERROR_FILE_NOT_FOUND && Error != ERROR_PATH_NOT_FOUND) return false;
        }
        else if (Attributes & FILE_ATTRIBUTE_REPARSE_POINT) return false;
        if (Path.Len() == 3 && Path[1] == TEXT(':') && Path[2] == TEXT('/')) break;
        FString Parent = FPaths::GetPath(Path);
        if (Parent.Len() == 2 && Parent[1] == TEXT(':')) Parent += TEXT("/");
        if (Parent.IsEmpty() || Parent == Path) return false;
        Path = Parent;
    }
    return true;
#else
    return false;
#endif
}

bool WorldFolderTargetAbsent(const FString& PackageName, const FString& Filename)
{
    const FString Base = FPaths::ChangeExtension(Filename, TEXT(""));
    FString Existing;
    return !FPackageName::DoesPackageExist(PackageName, nullptr, &Existing)
        && !IFileManager::Get().FileExists(*Filename)
        && !IFileManager::Get().FileExists(*(Base + TEXT(".uasset")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".uexp")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".ubulk")))
        && !FindPackage(nullptr, *PackageName);
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldFolderFixtureTest, "UE427EditorBridge.World.FolderFixture",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FWorldFolderFixtureTest::RunTest(const FString&)
{
    const FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_FOLDER_FIXTURE_ARM"));
    const FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_FOLDER_FIXTURE_TOKEN"));
    const FString ExpectedProject = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_FOLDER_FIXTURE_PROJECT"));
    if (Arm.IsEmpty() && Token.IsEmpty() && ExpectedProject.IsEmpty())
    {
        AddInfo(TEXT("World folder fixture skipped: explicit environment gate absent; no files written."));
        return true;
    }

    bool TokenValid = Token.Len() == 32;
    for (TCHAR C : Token)
        if (!((C >= TEXT('0') && C <= TEXT('9')) || (C >= TEXT('a') && C <= TEXT('f')))) TokenValid = false;
    const FString Root = TEXT("D:/DSHBuilds/DSHWorldFolder-") + Token;
    const FString Project = Root / TEXT("DSHWorldFolder.uproject");
    const FString Marker = Root / TEXT("DSHWorldFolder.fixture-marker");
    const FString MarkerExpected = TEXT("DSH-WORLD-FOLDER-FIXTURE-ISOLATED-PROJECT-v1\n") + Token + TEXT("\n") + Project;
    const FString Content = WorldFolderCanonicalPath(FPaths::ProjectContentDir());
    FString MarkerActual;
    if (Arm != TEXT("1") || !TokenValid || ExpectedProject != Project
        || !WorldFolderCanonicalPath(FPaths::GetProjectFilePath()).Equals(Project, ESearchCase::IgnoreCase)
        || !WorldFolderCanonicalPath(FPaths::ProjectDir()).Equals(Root, ESearchCase::IgnoreCase)
        || !Content.Equals(Root / TEXT("Content"), ESearchCase::IgnoreCase)
        || !IFileManager::Get().FileExists(*Project) || !IFileManager::Get().DirectoryExists(*Content)
        || !WorldFolderNoReparseAncestors(Project) || !WorldFolderNoReparseAncestors(Marker)
        || !WorldFolderNoReparseAncestors(Content)
        || !FFileHelper::LoadFileToString(MarkerActual, *Marker) || MarkerActual != MarkerExpected)
    {
        AddError(TEXT("World folder fixture gate rejected: explicit arm, token, isolated project, and matching marker required."));
        return false;
    }

    if (!IsInGameThread())
    {
        AddError(TEXT("World folder fixture requires the game thread; no fixture objects were created."));
        return false;
    }

    // The launcher must have exclusively created a fresh project and must exclude all other writers.
    // The marker binds that assertion; it cannot independently prove freshness or prevent races.
    const FString PackageName(TEXT("/Game/DSHWorldFolder/WorldFolderFixture"));
    const FString Filename = WorldFolderCanonicalPath(FPackageName::LongPackageNameToFilename(PackageName, FPackageName::GetMapPackageExtension()));
    const FString Directory = WorldFolderCanonicalPath(FPaths::GetPath(Filename));
    if (!Filename.StartsWith(Content + TEXT("/"), ESearchCase::IgnoreCase)
        || !WorldFolderNoReparseAncestors(Filename)
        || IFileManager::Get().DirectoryExists(*Directory)
        || !WorldFolderTargetAbsent(PackageName, Filename))
    {
        AddError(TEXT("World folder fixture target exists, is unsafe, or is outside isolated Content."));
        return false;
    }
#if PLATFORM_WINDOWS
    // A single-component exclusive creation rejects a pre-existing directory or racing creator.
    if (!CreateDirectoryW(*Directory, nullptr) || !WorldFolderNoReparseAncestors(Directory))
#else
    if (true)
#endif
    {
        AddError(TEXT("Could not exclusively create safe fixture directory; artifacts are retained."));
        return false;
    }

    UPackage* Package = CreatePackage(*PackageName);
    UWorld* World = Package ? UWorld::CreateWorld(EWorldType::Editor, false, FName(TEXT("WorldFolderFixture")), Package, true) : nullptr;
    if (!World || !World->PersistentLevel)
    {
        AddError(TEXT("Could not create fixture world; artifacts are retained."));
        return false;
    }
    FActorSpawnParameters Spawn;
    Spawn.NameMode = FActorSpawnParameters::ESpawnActorNameMode::Required_ReturnNull;
    Spawn.Name = TEXT("DSHFixtureRoot");
    AActor* RootActor = World->SpawnActor<AActor>(Spawn);
    Spawn.Name = TEXT("DSHFixtureNested");
    AActor* NestedActor = World->SpawnActor<AActor>(Spawn);
    Spawn.Name = TEXT("DSHFixtureOwnerAnchor");
    AActor* OwnerAnchor = World->SpawnActor<AActor>(Spawn);
    Spawn.Name = TEXT("DSHFixtureAttachParentActor");
    AActor* AttachParentActor = World->SpawnActor<AActor>(Spawn);
    Spawn.Name = TEXT("DSHFixtureAttachChildActor");
    AActor* AttachChildActor = World->SpawnActor<AActor>(Spawn);
    if (!RootActor || !NestedActor || !OwnerAnchor || !AttachParentActor || !AttachChildActor)
    {
        AddError(TEXT("Could not spawn named fixture actors; artifacts are retained."));
        return false;
    }
    UStaticMeshComponent* RootMesh = NewObject<UStaticMeshComponent>(RootActor, TEXT("DSHFixtureMesh"), RF_Transactional);
    USceneComponent* RootScene = NewObject<USceneComponent>(RootActor, TEXT("DSHFixtureScene"), RF_Transactional);
    UStaticMeshComponent* NestedMesh = NewObject<UStaticMeshComponent>(NestedActor, TEXT("DSHFixtureMesh"), RF_Transactional);
    USceneComponent* ParentScene = NewObject<USceneComponent>(AttachParentActor, TEXT("DSHFixtureParentScene"), RF_Transactional);
    USceneComponent* ChildScene = NewObject<USceneComponent>(AttachChildActor, TEXT("DSHFixtureChildScene"), RF_Transactional);
    if (!RootMesh || !RootScene || !NestedMesh || !ParentScene || !ChildScene)
    {
        AddError(TEXT("Could not create fixture components; artifacts are retained."));
        return false;
    }
    RootActor->AddInstanceComponent(RootMesh);
    RootActor->AddInstanceComponent(RootScene);
    NestedActor->AddInstanceComponent(NestedMesh);
    RootActor->SetRootComponent(RootScene);
    RootMesh->SetupAttachment(RootScene);
    NestedActor->SetRootComponent(NestedMesh);
    AttachParentActor->AddInstanceComponent(ParentScene);
    AttachChildActor->AddInstanceComponent(ChildScene);
    AttachParentActor->SetRootComponent(ParentScene);
    AttachChildActor->SetRootComponent(ChildScene);
    AttachParentActor->SetOwner(OwnerAnchor);
    AttachChildActor->SetOwner(AttachParentActor);
    // This is a stored attachment name, not proof that ParentScene has a real socket.
    ChildScene->SetupAttachment(ParentScene, FName(TEXT("SnapshotSocket")));
    if (AttachParentActor->GetOwner() != OwnerAnchor || AttachChildActor->GetOwner() != AttachParentActor
        || OwnerAnchor->GetOwner() != nullptr || ChildScene->GetAttachParent() != ParentScene
        || ChildScene->GetAttachSocketName() != FName(TEXT("SnapshotSocket")))
    {
        AddError(TEXT("Fixture ownership or attachment differs from expected values; artifacts are retained."));
        return false;
    }
    RootMesh->bReceivesDecals = true;
    NestedMesh->bReceivesDecals = false;
    RootMesh->CastShadow = true;
    RootMesh->bCastDynamicShadow = false;
    RootMesh->bCastStaticShadow = true;
    NestedMesh->CastShadow = false;
    NestedMesh->bCastDynamicShadow = true;
    NestedMesh->bCastStaticShadow = false;
    RootMesh->bRenderInMainPass = true;
    RootMesh->bRenderInDepthPass = false;
    RootMesh->bRenderCustomDepth = true;
    NestedMesh->bRenderInMainPass = false;
    NestedMesh->bRenderInDepthPass = true;
    NestedMesh->bRenderCustomDepth = false;
    RootMesh->CustomDepthStencilValue = 37;
    RootMesh->CustomDepthStencilWriteMask = ERendererStencilMask::ERSM_1;
    NestedMesh->CustomDepthStencilValue = 211;
    NestedMesh->CustomDepthStencilWriteMask = ERendererStencilMask::ERSM_128;
    RootMesh->bOwnerNoSee = true;
    RootMesh->bOnlyOwnerSee = false;
    NestedMesh->bOwnerNoSee = false;
    NestedMesh->bOnlyOwnerSee = true;
    RootMesh->MinDrawDistance = 125.0f;
    RootMesh->LDMaxDrawDistance = 2500.0f;
    RootMesh->bNeverDistanceCull = true;
    RootMesh->bAllowCullDistanceVolume = false;
    NestedMesh->MinDrawDistance = 375.0f;
    NestedMesh->LDMaxDrawDistance = 4500.0f;
    NestedMesh->bNeverDistanceCull = false;
    NestedMesh->bAllowCullDistanceVolume = true;
    RootMesh->BodyInstance.SetCollisionEnabled(ECollisionEnabled::QueryOnly);
    NestedMesh->BodyInstance.SetCollisionEnabled(ECollisionEnabled::QueryAndPhysics);
    RootMesh->BodyInstance.SetObjectType(ECC_WorldDynamic);
    NestedMesh->BodyInstance.SetObjectType(ECC_Pawn);
    RootActor->SetActorEnableCollision(true);
    NestedActor->SetActorEnableCollision(false);
    for (UStaticMeshComponent* Mesh : { RootMesh, NestedMesh })
    {
        Mesh->BodyInstance.SetResponseToAllChannels(ECR_Block);
        Mesh->BodyInstance.SetResponseToChannel(ECC_WorldStatic, ECR_Ignore);
        Mesh->BodyInstance.SetResponseToChannel(ECC_Pawn, ECR_Overlap);
        for (int32 Channel = 0; Channel < 32; ++Channel)
        {
            const ECollisionResponse Expected = Channel == ECC_WorldStatic ? ECR_Ignore
                : Channel == ECC_Pawn ? ECR_Overlap : ECR_Block;
            if (Mesh->BodyInstance.GetResponseToChannel(static_cast<ECollisionChannel>(Channel)) != Expected)
            {
                AddError(TEXT("Fixture primitive collision responses differ from expected values; artifacts are retained."));
                return false;
            }
        }
    }
    RootMesh->BodyInstance.bNotifyRigidBodyCollision = true;
    NestedMesh->BodyInstance.bNotifyRigidBodyCollision = false;
    if (!RootMesh->BodyInstance.bNotifyRigidBodyCollision
        || NestedMesh->BodyInstance.bNotifyRigidBodyCollision
        || RootMesh->BodyInstance.GetCollisionEnabled(false) != ECollisionEnabled::QueryOnly
        || NestedMesh->BodyInstance.GetCollisionEnabled(false) != ECollisionEnabled::QueryAndPhysics
        || RootMesh->BodyInstance.GetObjectType() != ECC_WorldDynamic
        || NestedMesh->BodyInstance.GetObjectType() != ECC_Pawn
        || NestedActor->GetActorEnableCollision())
    {
        AddError(TEXT("Fixture raw primitive collision configuration or actor collision flag differs from expected values; artifacts are retained."));
        return false;
    }
    // Raw authored body flags; without a mesh asset this fixture does not prove live simulation.
    RootMesh->BodyInstance.bSimulatePhysics = true;
    RootMesh->BodyInstance.bEnableGravity = false;
    RootMesh->BodyInstance.bUseCCD = true;
    NestedMesh->BodyInstance.bSimulatePhysics = false;
    NestedMesh->BodyInstance.bEnableGravity = true;
    NestedMesh->BodyInstance.bUseCCD = false;
    RootActor->bIsEditorOnlyActor = false;
    NestedActor->bIsEditorOnlyActor = true;
    RootActor->SetFolderPath(NAME_None);
    NestedActor->SetFolderPath(FName(TEXT("DSHFixture/Nested")));
    RootActor->Layers.Empty();
    NestedActor->Layers = { FName(TEXT("LayerAlpha")), NAME_None, FName(TEXT("\u5b50Layer_0")), FName(TEXT("LayerAlpha")) };
    if (RootActor->GetFName() != FName(TEXT("DSHFixtureRoot"))
        || NestedActor->GetFName() != FName(TEXT("DSHFixtureNested"))
        || !RootActor->GetFolderPath().IsNone()
        || NestedActor->GetFolderPath() != FName(TEXT("DSHFixture/Nested")))
    {
        AddError(TEXT("Fixture actor names or folders differ from expected values; artifacts are retained."));
        return false;
    }
    Package->MarkPackageDirty();

    // SavePackage is not an atomic create-if-absent: no external concurrent writers or path
    // replacement may occur for this entire run. A failed save can leave partial artifacts.
    FString Existing;
    const FString Base = FPaths::ChangeExtension(Filename, TEXT(""));
    if (!WorldFolderNoReparseAncestors(Filename)
        || FPackageName::DoesPackageExist(PackageName, nullptr, &Existing)
        || IFileManager::Get().FileExists(*Filename)
        || IFileManager::Get().FileExists(*(Base + TEXT(".uasset")))
        || IFileManager::Get().FileExists(*(Base + TEXT(".uexp")))
        || IFileManager::Get().FileExists(*(Base + TEXT(".ubulk")))
        || !UPackage::SavePackage(Package, World, RF_NoFlags, *Filename, GError, nullptr,
            false, true, SAVE_None, nullptr, FDateTime::MinValue(), false))
    {
        AddError(TEXT("World folder fixture save failed or target appeared; artifacts are retained."));
        return false;
    }
    AddInfo(TEXT("Created /Game/DSHWorldFolder/WorldFolderFixture with folder and ownership attachment actors."));
    return true;
}
#endif
