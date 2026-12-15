#if WITH_DEV_AUTOMATION_TESTS
#include "ImpactGraphFixtureAsset.h"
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
FString ImpactCanonical(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/")) && Path.Len() > 3) Path.LeftChopInline(1);
    return Path;
}

bool ImpactNoReparse(FString Path)
{
#if PLATFORM_WINDOWS
    Path = ImpactCanonical(Path);
    while (!Path.IsEmpty())
    {
        const DWORD Attr = GetFileAttributesW(*Path);
        if (Attr == INVALID_FILE_ATTRIBUTES)
        {
            const DWORD Error = GetLastError();
            if (Error != ERROR_FILE_NOT_FOUND && Error != ERROR_PATH_NOT_FOUND) return false;
        }
        else if (Attr & FILE_ATTRIBUTE_REPARSE_POINT) return false;
        if (Path.Len() == 3 && Path[1] == TEXT(':') && Path[2] == TEXT('/')) return true;
        FString Parent = FPaths::GetPath(Path);
        if (Parent.Len() == 2 && Parent[1] == TEXT(':')) Parent += TEXT("/");
        if (Parent.IsEmpty() || Parent == Path) return false;
        Path = Parent;
    }
#endif
    return false;
}

bool ImpactAbsent(const FString& Package, const FString& Filename)
{
    const FString Base = FPaths::ChangeExtension(Filename, TEXT(""));
    FString Existing;
    return !FPackageName::DoesPackageExist(Package, nullptr, &Existing)
        && !FindPackage(nullptr, *Package)
        && !IFileManager::Get().FileExists(*Filename)
        && !IFileManager::Get().FileExists(*(Base + TEXT(".umap")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".uexp")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".ubulk")));
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FImpactGraphFixtureTest, "UE427EditorBridge.ImpactGraph.Fixture",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FImpactGraphFixtureTest::RunTest(const FString&)
{
    const FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_IMPACT_FIXTURE_ARM"));
    const FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_IMPACT_FIXTURE_TOKEN"));
    const FString ExpectedProject = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_IMPACT_FIXTURE_PROJECT"));
    if (Arm.IsEmpty() && Token.IsEmpty() && ExpectedProject.IsEmpty())
    {
        AddInfo(TEXT("Impact fixture skipped: gate absent; no files written."));
        return true;
    }
    bool ValidToken = Token.Len() == 32;
    for (TCHAR C : Token)
        if (!((C >= TEXT('0') && C <= TEXT('9')) || (C >= TEXT('a') && C <= TEXT('f')))) ValidToken = false;
    const FString Root = TEXT("D:/DSHBuilds/DSHImpact-") + Token;
    const FString Project = Root / TEXT("DSHImpact.uproject");
    const FString Marker = Root / TEXT("DSHImpact.fixture-marker");
    const FString Content = Root / TEXT("Content");
    const FString MarkerExpected = TEXT("DSH-IMPACT-FIXTURE-ISOLATED-PROJECT-v1\n") + Token + TEXT("\n") + Project;
    FString MarkerActual;
    if (Arm != TEXT("1") || !ValidToken || ExpectedProject != Project
        || !ImpactCanonical(FPaths::GetProjectFilePath()).Equals(Project, ESearchCase::IgnoreCase)
        || !ImpactCanonical(FPaths::ProjectDir()).Equals(Root, ESearchCase::IgnoreCase)
        || !ImpactCanonical(FPaths::ProjectContentDir()).Equals(Content, ESearchCase::IgnoreCase)
        || !IFileManager::Get().FileExists(*Project) || !IFileManager::Get().DirectoryExists(*Content)
        || !ImpactNoReparse(Project) || !ImpactNoReparse(Marker) || !ImpactNoReparse(Content)
        || !FFileHelper::LoadFileToString(MarkerActual, *Marker) || MarkerActual != MarkerExpected)
    {
        AddError(TEXT("Impact fixture gate rejected: unique project, token, and marker required."));
        return false;
    }
    // SavePackage is not atomic. The launcher must exclude other project writers and path swaps.
    const FString Directory = Content / TEXT("DSHImpactFixture");
    const FString Names[] = { TEXT("C"), TEXT("B"), TEXT("A") };
    FString Packages[3], Files[3];
    if (!ImpactNoReparse(Directory) || IFileManager::Get().DirectoryExists(*Directory))
    {
        AddError(TEXT("Impact fixture directory already exists or is unsafe."));
        return false;
    }
    for (int32 I = 0; I < 3; ++I)
    {
        Packages[I] = TEXT("/Game/DSHImpactFixture/") + Names[I];
        Files[I] = ImpactCanonical(FPackageName::LongPackageNameToFilename(Packages[I], FPackageName::GetAssetPackageExtension()));
        if (!Files[I].StartsWith(Directory + TEXT("/"), ESearchCase::IgnoreCase)
            || !ImpactNoReparse(Files[I]) || !ImpactAbsent(Packages[I], Files[I]))
        {
            AddError(TEXT("Impact fixture target exists or is unsafe."));
            return false;
        }
    }
    if (!IFileManager::Get().MakeDirectory(*Directory, false) || !ImpactNoReparse(Directory))
    {
        AddError(TEXT("Cannot create exclusive fixture directory."));
        return false;
    }
    UImpactGraphFixtureAsset* Assets[3] = { nullptr, nullptr, nullptr };
    for (int32 I = 0; I < 3; ++I)
    {
        if (!ImpactNoReparse(Files[I]) || !ImpactAbsent(Packages[I], Files[I]))
        {
            AddError(TEXT("Impact fixture target changed before save."));
            return false;
        }
        UPackage* Package = CreatePackage(*Packages[I]);
        Assets[I] = NewObject<UImpactGraphFixtureAsset>(Package, *Names[I], RF_Public | RF_Standalone);
        if (!Package || !Assets[I]) { AddError(TEXT("Cannot create fixture object.")); return false; }
        if (I == 1) Assets[I]->SoftReference = TSoftObjectPtr<UImpactGraphFixtureAsset>(FSoftObjectPath(Packages[0] + TEXT(".C")));
        if (I == 2) Assets[I]->HardReference = Assets[1];
        if (!UPackage::SavePackage(Package, Assets[I], RF_Public | RF_Standalone, *Files[I], GError, nullptr,
            false, true, SAVE_None, nullptr, FDateTime::MinValue(), false))
        {
            AddError(TEXT("Impact fixture SavePackage failed."));
            return false;
        }
    }
    AddInfo(TEXT("Created ImpactGraph A hard B soft C fixture packages."));
    return true;
}
#endif
