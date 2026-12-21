#if WITH_DEV_AUTOMATION_TESTS
#include "WorldInspection.h"
#include "Editor.h"
#include "Engine/World.h"
#include "EdGraph/EdGraph.h"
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
FString AsyncPath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/")) && Path.Len() > 3) Path.LeftChopInline(1);
    return Path;
}
bool AsyncNoReparse(FString Path)
{
#if PLATFORM_WINDOWS
    Path = AsyncPath(Path);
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
struct FAsyncFixtureGate
{
    FString Phase, Filename, Directory;
    const FString Package = TEXT("/Game/DSHWorldAsync/Fixture");
    bool Check()
    {
        const FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_ARM"));
        const FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_TOKEN"));
        const FString ExpectedProject = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_PROJECT"));
        Phase = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_PHASE"));
        bool Valid = Token.Len() == 32;
        for (TCHAR C : Token) if (!((C >= TEXT('0') && C <= TEXT('9')) || (C >= TEXT('a') && C <= TEXT('f')))) Valid = false;
        const FString Root = TEXT("D:/DSHBuilds/DSHWorldAsync-") + Token;
        const FString Project = Root / TEXT("DSHWorldAsync.uproject");
        const FString Marker = Root / TEXT("DSHWorldAsync.fixture-marker");
        const FString Content = AsyncPath(FPaths::ProjectContentDir());
        FString Actual;
        Filename = AsyncPath(FPackageName::LongPackageNameToFilename(Package, FPackageName::GetAssetPackageExtension()));
        Directory = AsyncPath(FPaths::GetPath(Filename));
        return Arm == TEXT("1") && Valid && (Phase == TEXT("create") || Phase == TEXT("verify"))
            && ExpectedProject == Project && AsyncPath(FPaths::GetProjectFilePath()).Equals(Project, ESearchCase::IgnoreCase)
            && AsyncPath(FPaths::ProjectDir()).Equals(Root, ESearchCase::IgnoreCase)
            && Content.Equals(Root / TEXT("Content"), ESearchCase::IgnoreCase)
            && Filename.Equals(Content / TEXT("DSHWorldAsync/Fixture.uasset"), ESearchCase::IgnoreCase)
            && IFileManager::Get().FileExists(*Project) && IFileManager::Get().DirectoryExists(*Content)
            && AsyncNoReparse(Project) && AsyncNoReparse(Marker) && AsyncNoReparse(Filename)
            && FFileHelper::LoadFileToString(Actual, *Marker)
            && Actual == TEXT("DSH-WORLD-ASYNC-FIXTURE-v1\n") + Token + TEXT("\n") + Project;
    }
};
struct FScopedAsyncSuspension
{
    FScopedAsyncSuspension() { SuspendAsyncLoading(); }
    ~FScopedAsyncSuspension() { ResumeAsyncLoading(); }
};
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWorldAsyncFixtureTest, "UE427EditorBridge.World.AsyncLoadingFixture", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWorldAsyncFixtureTest::RunTest(const FString&)
{
    FAsyncFixtureGate Gate;
    if (FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_ARM")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_TOKEN")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_PROJECT")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_WORLD_ASYNC_PHASE")).IsEmpty())
    {
        AddInfo(TEXT("World async fixture skipped; gate absent."));
        return true;
    }
    if (!Gate.Check()) { AddError(TEXT("World async fixture gate rejected.")); return false; }
    if (Gate.Phase == TEXT("create"))
    {
        FString Existing;
        const FString Base = FPaths::ChangeExtension(Gate.Filename, TEXT(""));
        if (IFileManager::Get().DirectoryExists(*Gate.Directory) || FindPackage(nullptr, *Gate.Package)
            || FPackageName::DoesPackageExist(Gate.Package, nullptr, &Existing)
            || IFileManager::Get().FileExists(*Gate.Filename) || IFileManager::Get().FileExists(*(Base + TEXT(".umap")))
            || IFileManager::Get().FileExists(*(Base + TEXT(".uexp"))) || IFileManager::Get().FileExists(*(Base + TEXT(".ubulk"))))
        { AddError(TEXT("Fixture target already exists.")); return false; }
#if PLATFORM_WINDOWS
        if (!CreateDirectoryW(*Gate.Directory, nullptr) || !AsyncNoReparse(Gate.Filename))
#else
        if (true)
#endif
        { AddError(TEXT("Could not exclusively create fixture directory.")); return false; }
        UPackage* Package = CreatePackage(*Gate.Package);
        UObject* Object = Package ? NewObject<UEdGraph>(Package, TEXT("Fixture"), RF_Public | RF_Standalone) : nullptr;
        if (!Object || !AsyncNoReparse(Gate.Filename) || FPackageName::DoesPackageExist(Gate.Package, nullptr, &Existing)
            || IFileManager::Get().FileExists(*Gate.Filename) || IFileManager::Get().FileExists(*(Base + TEXT(".umap")))
            || IFileManager::Get().FileExists(*(Base + TEXT(".uexp"))) || IFileManager::Get().FileExists(*(Base + TEXT(".ubulk")))
            || !UPackage::SavePackage(Package, Object, RF_Public | RF_Standalone, *Gate.Filename, GError, nullptr, false, true, SAVE_None, nullptr, FDateTime::MinValue(), false))
        { AddError(TEXT("Fixture package save failed or target appeared.")); return false; }
        AddInfo(TEXT("DSH world async fixture package created v1"));
        return true;
    }
    if (!IsInGameThread() || !GEditor || IsAsyncLoading() || IsAsyncLoadingSuspended() || FindPackage(nullptr, *Gate.Package)
        || !IFileManager::Get().FileExists(*Gate.Filename))
    { AddError(TEXT("Fresh process or idle loader precondition failed.")); return false; }
    UWorld* World = nullptr;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
        if (Context.WorldType == EWorldType::Editor && Context.World()) World = Context.World();
    if (!World) { AddError(TEXT("Editor World unavailable.")); return false; }
    const FString WorldPackage = World->GetOutermost()->GetName();
    bool Called = false;
    UPackage* Loaded = nullptr;
    EAsyncLoadingResult::Type Result = EAsyncLoadingResult::Failed;
    int32 Request = INDEX_NONE;
    bool Active = false, Accepted = true, HasWorld = true;
    FString Error;
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    {
        FScopedAsyncSuspension Suspension;
        Request = LoadPackageAsync(Gate.Package, FLoadPackageAsyncDelegate::CreateLambda(
            [&](const FName&, UPackage* P, EAsyncLoadingResult::Type R) { Called = true; Loaded = P; Result = R; }));
        Active = IsAsyncLoading();
        Accepted = InspectEditorWorld(WorldPackage, Out, Error);
        HasWorld = Out->HasField(TEXT("world"));
    }
    if (Request != INDEX_NONE) FlushAsyncLoading(Request);
    TestTrue(TEXT("real loader active immediately after queue"), Active);
    TestFalse(TEXT("world read rejected while loader active"), Accepted);
    TestEqual(TEXT("world rejection code"), Error, FString(TEXT("invalid_world_state")));
    TestFalse(TEXT("rejection contains no world"), HasWorld);
    TestTrue(TEXT("valid request"), Request != INDEX_NONE);
    TestTrue(TEXT("completion callback succeeded"), Called && Loaded && Result == EAsyncLoadingResult::Succeeded && Loaded->GetName() == Gate.Package);
    TSharedRef<FJsonObject> Normal = MakeShared<FJsonObject>();
    FString NormalError;
    TestFalse(TEXT("loader idle after flush"), IsAsyncLoading());
    TestTrue(TEXT("normal world read after resume"), InspectEditorWorld(WorldPackage, Normal, NormalError));
    TestTrue(TEXT("normal read includes world"), Normal->HasField(TEXT("world")));
    AddInfo(TEXT("DSH world async fixture verification executed v1"));
    return !HasAnyErrors();
}
#endif
