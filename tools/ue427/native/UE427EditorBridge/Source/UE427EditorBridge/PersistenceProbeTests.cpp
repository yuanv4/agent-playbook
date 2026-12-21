#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Json.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/World.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraphSchema_K2.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Containers/Ticker.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "Misc/AutomationTest.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"
#include "UObject/UObjectIterator.h"
#include "UObject/UnrealType.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

extern FString GetPersistenceProbeBridgeSession();

namespace
{
FString FullPath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    return Path;
}

bool SafeAncestors(FString Path)
{
#if PLATFORM_WINDOWS
    Path = FullPath(Path);
    while (!Path.IsEmpty())
    {
        const DWORD Attributes = GetFileAttributesW(*Path);
        if (Attributes != INVALID_FILE_ATTRIBUTES && (Attributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
        const FString Parent = FPaths::GetPath(Path);
        if (Parent == Path) break;
        Path = Parent;
    }
    return true;
#else
    return false;
#endif
}

bool ReadControl(const FString& Path, const TCHAR* Schema, const TArray<FString>& Keys, TSharedPtr<FJsonObject>& Out)
{
    const int64 Size = IFileManager::Get().FileSize(*Path);
    FString Text;
    if (Size <= 0 || Size > 4096 || !SafeAncestors(Path) || !FFileHelper::LoadFileToString(Text, *Path)
        || !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Out) || !Out.IsValid()
        || Out->Values.Num() != Keys.Num() + 1) return false;
    FString ActualSchema;
    if (!Out->TryGetStringField(TEXT("schema"), ActualSchema) || ActualSchema != Schema) return false;
    for (const FString& Key : Keys) if (!Out->HasField(Key)) return false;
    return true;
}

bool TextEquals(const TSharedPtr<FJsonObject>& Json, const TCHAR* Key, const FString& Expected)
{
    FString Value;
    return Json->TryGetStringField(Key, Value) && Value == Expected;
}

bool Publish(const FString& Path, const TSharedRef<FJsonObject>& Json)
{
    if (!SafeAncestors(Path) || IFileManager::Get().FileExists(*Path)) return false;
    FString Text;
    if (!FJsonSerializer::Serialize(Json, TJsonWriterFactory<>::Create(&Text)) || FTCHARToUTF8(*Text).Length() > 4096) return false;
    const FString Temporary = Path + TEXT(".") + FGuid::NewGuid().ToString() + TEXT(".tmp");
    if (!FFileHelper::SaveStringToFile(Text, *Temporary, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) return false;
    return IFileManager::Get().Move(*Path, *Temporary, false, false, false, true);
}

struct FProbe
{
    FString Run, Phase, Project, Directory, PackageName, ObjectPath, Filename, Session, Scenario;
    bool IsBoolScenario() const { return Scenario == TEXT("bool-default-persistence"); }
    bool IsFloatScenario() const { return Scenario == TEXT("float-default-persistence"); }
    const TCHAR* VariableType() const { return IsFloatScenario() ? TEXT("float") : IsBoolScenario() ? TEXT("bool") : TEXT("int"); }
    bool AllowedScenario() const
    {
        return IsFloatScenario() || IsBoolScenario() || Scenario == TEXT("roundtrip-delete") || Scenario == TEXT("connected-persistence")
            || Scenario == TEXT("graph-rename-persistence") || Scenario == TEXT("variable-rename-persistence")
            || Scenario == TEXT("macro-add-persistence");
    }
    UBlueprint* Blueprint = nullptr;
    TArray<FBPVariableDescription> InitialVariables;
    bool bSaveConsumed = false;
    bool bReadyForExit = false;

    // The process-scoped holder intentionally keeps the fixture alive until exit.
    // Do not touch UObjects from static destruction after engine shutdown.
    FString File(const TCHAR* Name) const { return FPaths::Combine(Directory, Name); }
    TSharedRef<FJsonObject> Message(const TCHAR* Schema) const
    {
        TSharedRef<FJsonObject> Json = MakeShared<FJsonObject>();
        Json->SetStringField(TEXT("schema"), Schema);
        Json->SetStringField(TEXT("run_id"), Run);
        return Json;
    }
    bool Identity() const
    {
        return Session.Len() > 0 && Session == GetPersistenceProbeBridgeSession()
            && FullPath(FPaths::GetProjectFilePath()).Equals(Project, ESearchCase::IgnoreCase)
            && SafeAncestors(Project) && SafeAncestors(Filename) && SafeAncestors(Directory);
    }
    bool Variable(FString& Guid, FString& Error) const
    {
        if (!IsValid(Blueprint) || Blueprint->GetPathName() != ObjectPath || Blueprint->GetOutermost()->GetName() != PackageName
            || Blueprint->ParentClass != UObject::StaticClass() || Blueprint->BlueprintType != BPTYPE_Normal
            || Blueprint->bBeingCompiled || Blueprint->Status != BS_UpToDate || !IsValid(Blueprint->GeneratedClass))
        { Error = TEXT("blueprint_identity_or_compile_state"); return false; }
        if (Blueprint->NewVariables.Num() != InitialVariables.Num() + 1)
        { Error = TEXT("unexpected_variable_count"); return false; }
        // This fixed UObject Blueprint starts without authored variables. Refuse
        // a future engine baseline change rather than accepting unknown edits.
        if (InitialVariables.Num() != 0) { Error = TEXT("unexpected_baseline_variables"); return false; }
        const FBPVariableDescription& Var = Blueprint->NewVariables[0];
        if (!AllowedScenario()) { Error = TEXT("invalid_scenario"); return false; }
        if (IsFloatScenario())
        {
            FEdGraphPinType ScalarFloat;
            ScalarFloat.PinCategory = UEdGraphSchema_K2::PC_Float;
            const UBlueprintGeneratedClass* Generated = Cast<UBlueprintGeneratedClass>(Blueprint->GeneratedClass);
            const FFloatProperty* Property = FindFProperty<FFloatProperty>(Blueprint->GeneratedClass, Var.VarName);
            const UObject* CDO = Blueprint->GeneratedClass->GetDefaultObject(false);
            const FGuid* PropertyGuid = Generated ? Generated->PropertyGuids.Find(Var.VarName) : nullptr;
            if (Var.VarName != TEXT("PersistenceProbeValue") || Var.VarType != ScalarFloat || Var.VarType.bIsUObjectWrapper
                || !Var.VarGuid.IsValid() || !Generated || Generated->ClassGeneratedBy != Blueprint
                || !PropertyGuid || *PropertyGuid != Var.VarGuid
                || !Property || Property->GetOwnerStruct() != Generated || Property->ArrayDim != 1
                || !IsValid(CDO) || CDO->GetClass() != Generated)
            { Error = TEXT("unexpected_float_definition"); return false; }
            const float Value = Property->GetPropertyValue_InContainer(CDO);
            uint32 Bits = 0;
            static_assert(sizeof(Value) == sizeof(Bits), "Float probe requires binary32");
            FMemory::Memcpy(&Bits, &Value, sizeof(Bits));
            // Fixed persistence oracle only. Public staging uses numeric CAS, not bits.
            if (!FMath::IsFinite(Value) || Value != 0.1f || Bits != 0x3dcccccdu)
            { Error = TEXT("unexpected_cdo_float_value_expected_0_1f"); return false; }
        }
        else if (IsBoolScenario())
        {
            FEdGraphPinType ScalarBool;
            ScalarBool.PinCategory = UEdGraphSchema_K2::PC_Boolean;
            const UBlueprintGeneratedClass* Generated = Cast<UBlueprintGeneratedClass>(Blueprint->GeneratedClass);
            const FBoolProperty* Property = FindFProperty<FBoolProperty>(Blueprint->GeneratedClass, Var.VarName);
            const UObject* CDO = Blueprint->GeneratedClass->GetDefaultObject(false);
            const FGuid* PropertyGuid = Generated ? Generated->PropertyGuids.Find(Var.VarName) : nullptr;
            if (Var.VarName != TEXT("PersistenceProbeValue") || Var.VarType != ScalarBool || Var.VarType.bIsUObjectWrapper
                || !Var.VarGuid.IsValid() || !Generated || Generated->ClassGeneratedBy != Blueprint
                || !PropertyGuid || *PropertyGuid != Var.VarGuid
                || !Property || Property->GetOwnerStruct() != Generated || Property->ArrayDim != 1
                || !IsValid(CDO) || CDO->GetClass() != Generated || !Property->GetPropertyValue_InContainer(CDO))
            { Error = TEXT("unexpected_bool_definition_or_cdo_expected_true"); return false; }
        }
        else
        {
            if (Var.VarName != TEXT("PersistenceProbeValue") || Var.VarType.PinCategory != UEdGraphSchema_K2::PC_Int
                || Var.VarType.ContainerType != EPinContainerType::None || !Var.VarGuid.IsValid()
                || !FindFProperty<FIntProperty>(Blueprint->GeneratedClass, Var.VarName))
            { Error = TEXT("unexpected_variable_definition"); return false; }
            const FIntProperty* Property = FindFProperty<FIntProperty>(Blueprint->GeneratedClass, Var.VarName);
            const UObject* CDO = Blueprint->GeneratedClass->GetDefaultObject(false);
            if (!Property || Property->GetOwnerStruct() != Blueprint->GeneratedClass || Property->ArrayDim != 1
                || !IsValid(CDO) || CDO->GetClass() != Blueprint->GeneratedClass
                || Property->GetPropertyValue_InContainer(CDO) != 137)
            { Error = TEXT("unexpected_cdo_int_value_expected_137"); return false; }
        }
        Guid = Var.VarGuid.ToString(EGuidFormats::Digits).ToLower();
        for (TObjectIterator<UObject> It; It; ++It)
            if (It->GetOuter() == Blueprint->GetOutermost() && It->IsAsset() && *It != Blueprint
                && *It != Blueprint->GeneratedClass && *It != Blueprint->SkeletonGeneratedClass)
            { Error = TEXT("unexpected_top_level_asset"); return false; }
        return true;
    }
    bool Tick(float)
    {
        if (!IsInGameThread()) return true;
        if (Phase == TEXT("setup") && !bSaveConsumed && IFileManager::Get().FileExists(*File(TEXT("save.request.json"))))
        {
            bSaveConsumed = true; // Every observed request has one terminal outcome. Never replay.
            FString Error, Guid;
            bool bAttempted = false, bSuccess = false;
            TSharedPtr<FJsonObject> Request;
            if (!Identity() || !ReadControl(File(TEXT("save.request.json")), TEXT("ue427-persistence-save-v1"), { TEXT("run_id"), TEXT("session") }, Request)
                || !TextEquals(Request, TEXT("run_id"), Run) || !TextEquals(Request, TEXT("session"), Session)) Error = TEXT("invalid_save_request");
            else if (IFileManager::Get().FileExists(*File(TEXT("save.processing.json"))) || IFileManager::Get().FileExists(*File(TEXT("save-result.json")))) Error = TEXT("save_already_claimed");
            else if (IsGarbageCollecting() || GIsSavingPackage || IsLoading() || (GEditor && GEditor->PlayWorld)) Error = TEXT("editor_busy");
            else if (!Variable(Guid, Error)) {}
            else if (IFileManager::Get().FileExists(*Filename)) Error = TEXT("target_already_exists");
            else if (!IFileManager::Get().Move(*File(TEXT("save.processing.json")), *File(TEXT("save.request.json")), false, false, false, true)) Error = TEXT("claim_failed");
            else if (!IFileManager::Get().MakeDirectory(*FPaths::GetPath(Filename), true) || !SafeAncestors(Filename)) Error = TEXT("target_directory_invalid");
            else
            {
                bAttempted = true;
                bSuccess = UPackage::SavePackage(Blueprint->GetOutermost(), Blueprint, RF_NoFlags, *Filename,
                    GError, nullptr, false, true, SAVE_None, nullptr, FDateTime::MinValue(), false);
                if (!bSuccess) Error = TEXT("save_failed");
            }
            const TSharedRef<FJsonObject> Result = Message(TEXT("ue427-persistence-saved-v1"));
            Result->SetStringField(TEXT("session"), Session);
            Result->SetBoolField(TEXT("completed"), true);
            Result->SetBoolField(TEXT("attempted"), bAttempted);
            Result->SetBoolField(TEXT("success"), bSuccess);
            Result->SetBoolField(TEXT("may_have_modified"), bAttempted);
            Result->SetStringField(TEXT("error"), Error);
            Result->SetStringField(TEXT("variable_guid"), Guid);
            Result->SetStringField(TEXT("variable_type"), Guid.IsEmpty() ? FString() : FString(VariableType()));
            const bool bPublished = Publish(File(TEXT("save-result.json")), Result);
            bReadyForExit = bSuccess && bPublished;
            if (!bReadyForExit) UE_LOG(LogTemp, Error, TEXT("Persistence probe save stopped: %s published=%d"), *Error, bPublished);
        }
        if (bReadyForExit && IFileManager::Get().FileExists(*File(TEXT("exit.request.json"))))
        {
            TSharedPtr<FJsonObject> Exit;
            if (!Identity() || !ReadControl(File(TEXT("exit.request.json")), TEXT("ue427-persistence-exit-v1"), { TEXT("run_id"), TEXT("session"), TEXT("phase") }, Exit)
                || !TextEquals(Exit, TEXT("run_id"), Run) || !TextEquals(Exit, TEXT("session"), Session) || !TextEquals(Exit, TEXT("phase"), Phase))
            { UE_LOG(LogTemp, Error, TEXT("Persistence probe invalid exit request; stopped")); return false; }
            FPlatformMisc::RequestExit(false);
            return false;
        }
        return true;
    }
};
TSharedPtr<FProbe> ActiveProbe;

bool RunProbe(FAutomationTestBase& Test, const FString& ExpectedPhase)
{
    FString Run, Phase;
    const bool bRun = FParse::Value(FCommandLine::Get(), TEXT("DSHPersistenceProbe="), Run);
    const bool bPhase = FParse::Value(FCommandLine::Get(), TEXT("DSHPersistencePhase="), Phase);
    const bool bAnyProbeArgument = FCString::Strifind(FCommandLine::Get(), TEXT("DSHPersistenceProbe"))
        || FCString::Strifind(FCommandLine::Get(), TEXT("DSHPersistencePhase"));
    if (!bRun && !bPhase && !bAnyProbeArgument)
    { Test.AddInfo(TEXT("Persistence fixture unarmed/skipped; no fixture objects or files created.")); return true; }
    FGuid Id;
    if (!bRun || !bPhase || !FGuid::ParseExact(Run, EGuidFormats::Digits, Id) || !Id.IsValid()
        || Id.ToString().ToLower() != Run || Phase != ExpectedPhase || ActiveProbe.IsValid())
    { Test.AddError(TEXT("Invalid persistence probe gate or duplicate stage")); return false; }
    TSharedPtr<FProbe> Probe = MakeShared<FProbe>();
    Probe->Run = Run; Probe->Phase = Phase;
    Probe->Project = FullPath(FPaths::GetProjectFilePath());
    Probe->Directory = FullPath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("DSHPersistence"), Run));
    Probe->PackageName = TEXT("/Game/BridgePersistence_") + Run + TEXT("/BP_Probe");
    Probe->ObjectPath = Probe->PackageName + TEXT(".BP_Probe");
    Probe->Filename = FullPath(FPackageName::LongPackageNameToFilename(Probe->PackageName, FPackageName::GetAssetPackageExtension()));
    Probe->Session = GetPersistenceProbeBridgeSession();
    TSharedPtr<FJsonObject> Manifest;
    FString ManifestProject;
    FString ProjectRoot = FullPath(FPaths::ProjectDir());
    ProjectRoot.RemoveFromEnd(TEXT("/"));
    FString ContentRoot = FullPath(FPaths::ProjectContentDir());
    ContentRoot.RemoveFromEnd(TEXT("/"));
    ContentRoot += TEXT("/");
    if (!Probe->Identity() || FPaths::GetCleanFilename(Probe->Project) != TEXT("BridgeProbe.uproject")
        || FPaths::GetCleanFilename(ProjectRoot) != TEXT("persistence-") + Run
        || !Probe->Filename.StartsWith(ContentRoot, ESearchCase::IgnoreCase)
        || !SafeAncestors(FPaths::ProjectContentDir()) || !SafeAncestors(FPaths::ProjectSavedDir())
        || !ReadControl(Probe->File(TEXT("manifest.json")), TEXT("ue427-persistence-project-v1"), { TEXT("run_id"), TEXT("project"), TEXT("scenario") }, Manifest)
        || !TextEquals(Manifest, TEXT("run_id"), Run) || !Manifest->TryGetStringField(TEXT("project"), ManifestProject)
        || !ManifestProject.Equals(Probe->Project, ESearchCase::IgnoreCase)
        || !Manifest->TryGetStringField(TEXT("scenario"), Probe->Scenario) || !Probe->AllowedScenario())
    { Test.AddError(TEXT("Persistence project/manifest/path/session mismatch")); return false; }
    if (FindPackage(nullptr, *Probe->PackageName) || FindObject<UObject>(nullptr, *Probe->ObjectPath))
    { Test.AddError(TEXT("Persistence target already resident before stage")); return false; }
    FString Guid, Error;
    if (Phase == TEXT("setup"))
    {
        if (IFileManager::Get().FileExists(*Probe->Filename) || IFileManager::Get().FileExists(*Probe->File(TEXT("save.processing.json")))
            || IFileManager::Get().FileExists(*Probe->File(TEXT("save-result.json"))))
        { Test.AddError(TEXT("Persistence setup target/evidence already exists")); return false; }
        UPackage* Package = CreatePackage(*Probe->PackageName);
        Probe->Blueprint = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_Probe"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("PersistenceProbe"));
        if (!Probe->Blueprint) { Test.AddError(TEXT("CreateBlueprint failed")); return false; }
        Probe->Blueprint->AddToRoot();
        Probe->InitialVariables = Probe->Blueprint->NewVariables;
        if (Probe->InitialVariables.Num() || IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Unexpected setup baseline")); return false; }
    }
    else
    {
        TSharedPtr<FJsonObject> Saved;
        bool Completed = false, Attempted = false, Success = false, Modified = false;
        FString SavedGuid, SavedSession, SavedError;
        if (!ReadControl(Probe->File(TEXT("save-result.json")), TEXT("ue427-persistence-saved-v1"),
            { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("attempted"), TEXT("success"), TEXT("may_have_modified"), TEXT("error"), TEXT("variable_guid"), TEXT("variable_type") }, Saved)
            || !TextEquals(Saved, TEXT("run_id"), Run) || !TextEquals(Saved, TEXT("variable_type"), Probe->VariableType())
            || !Saved->TryGetBoolField(TEXT("completed"), Completed) || !Completed || !Saved->TryGetBoolField(TEXT("attempted"), Attempted) || !Attempted
            || !Saved->TryGetBoolField(TEXT("success"), Success) || !Success || !Saved->TryGetBoolField(TEXT("may_have_modified"), Modified) || !Modified
            || !Saved->TryGetStringField(TEXT("session"), SavedSession) || SavedSession.IsEmpty() || SavedSession == Probe->Session
            || !Saved->TryGetStringField(TEXT("error"), SavedError) || !SavedError.IsEmpty() || !Saved->TryGetStringField(TEXT("variable_guid"), SavedGuid)
            || !IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Missing or invalid prior successful save evidence")); return false; }
        UPackage* Package = LoadPackage(nullptr, *Probe->PackageName, LOAD_None);
        Probe->Blueprint = Package ? FindObject<UBlueprint>(Package, TEXT("BP_Probe")) : nullptr;
        if (!Probe->Blueprint) { Test.AddError(TEXT("Fresh LoadPackage failed")); return false; }
        Probe->Blueprint->AddToRoot();
        if (!Probe->Variable(Guid, Error) || Guid != SavedGuid)
        { Test.AddError(TEXT("Fresh loaded variable mismatch: ") + Error); return false; }
        Probe->bReadyForExit = true;
    }
    const TSharedRef<FJsonObject> Ready = Probe->Message(Phase == TEXT("setup") ? TEXT("ue427-persistence-setup-v1") : TEXT("ue427-persistence-verify-v1"));
    const UWorld* EditorWorld = nullptr;
    int32 EditorWorldCount = 0;
    if (IsValid(GEditor))
        for (const FWorldContext& Context : GEditor->GetWorldContexts())
            if (Context.WorldType == EWorldType::Editor && IsValid(Context.World()) && Context.World()->WorldType == EWorldType::Editor)
            { EditorWorld = Context.World(); ++EditorWorldCount; }
    if (EditorWorldCount != 1 || !EditorWorld || EditorWorld->GetOutermost()->GetName().IsEmpty())
    { Test.AddError(TEXT("Ready requires exactly one existing EditorWorld")); return false; }
    Ready->SetStringField(TEXT("editor_world_package"), EditorWorld->GetOutermost()->GetName());
    Ready->SetBoolField(TEXT("completed"), true);
    Ready->SetStringField(TEXT("package"), Probe->PackageName);
    Ready->SetNumberField(TEXT("pid"), FPlatformProcess::GetCurrentProcessId());
    if (Phase == TEXT("verify"))
    { Ready->SetStringField(TEXT("variable_guid"), Guid); Ready->SetStringField(TEXT("variable_type"), Probe->VariableType()); }
    if (!Publish(Probe->File(Phase == TEXT("setup") ? TEXT("setup-ready.json") : TEXT("verify-ready.json")), Ready))
    { Test.AddError(TEXT("Ready publication failed")); return false; }
    ActiveProbe = Probe;
    FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateLambda([Probe](float Delta) { return Probe->Tick(Delta); }), 0.1f);
    return true;
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPersistenceSetupTest, "UE427EditorBridge.Persistence.Setup", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPersistenceSetupTest::RunTest(const FString&) { return RunProbe(*this, TEXT("setup")); }
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPersistenceVerifyTest, "UE427EditorBridge.Persistence.Verify", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FPersistenceVerifyTest::RunTest(const FString&) { return RunProbe(*this, TEXT("verify")); }
#endif
