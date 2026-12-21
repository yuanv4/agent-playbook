#if WITH_DEV_AUTOMATION_TESTS
#include "DataTableEditing.h"
#include "DataTableEditorUtils.h"
#include "EdGraphSchema_K2.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "Kismet2/StructureEditorUtils.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"
#include "Misc/AutomationTest.h"
#include "HAL/PlatformProcess.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

// Private ApplyDataTableEdit persistence probe only: RF_Transactional is deliberately
// set on this fixture. It does not exercise or establish public editing admission.
namespace DataTablePersistenceProbe
{
const TCHAR* StructPackage = TEXT("/Game/DSHDataTablePersistenceProbe/UDS_PersistenceProbe");
const TCHAR* TablePackage = TEXT("/Game/DSHDataTablePersistenceProbe/DT_PersistenceProbe");
const TCHAR* StructObject = TEXT("/Game/DSHDataTablePersistenceProbe/UDS_PersistenceProbe.UDS_PersistenceProbe");
const TCHAR* TableObject = TEXT("/Game/DSHDataTablePersistenceProbe/DT_PersistenceProbe.DT_PersistenceProbe");

FString Canonical(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/"))) Path.LeftChopInline(1);
    return Path;
}

bool NoReparseAncestors(FString Path)
{
#if PLATFORM_WINDOWS
    Path = Canonical(Path);
    while (!Path.IsEmpty())
    {
        DWORD Attributes = GetFileAttributesW(*Path);
        if (Attributes != INVALID_FILE_ATTRIBUTES && (Attributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
        FString Parent = FPaths::GetPath(Path);
        if (Parent == Path) break;
        Path = Parent;
    }
    return true;
#else
    return false;
#endif
}

struct FPathsForProbe
{
    FString Project, StructFile, TableFile, Oracle;
};

bool Gate(const TCHAR* Mode, FPathsForProbe& P, FString& Error)
{
    FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_ARM"));
    FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_TOKEN"));
    FString Project = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_PROJECT"));
    FString Target = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_TARGET"));
    FString ExpectedToken = FString::Printf(TEXT("%s-DSH-DATATABLE-PERSISTENCE-v1"), Mode);
    P.Project = Canonical(FPaths::GetProjectFilePath());
    FString Root = Canonical(FPaths::ProjectDir());
    if (Arm != TEXT("1") || Token != ExpectedToken || Project.IsEmpty() || FPaths::IsRelative(Project)
        || !Canonical(Project).Equals(Project, ESearchCase::IgnoreCase) || !P.Project.Equals(Project, ESearchCase::IgnoreCase)
        || FPaths::GetCleanFilename(P.Project) != TEXT("DSHDataTablePersistenceProbe.uproject")
        || FPaths::GetCleanFilename(Root) != TEXT("DSHDataTablePersistenceProbe")
        || !Root.StartsWith(TEXT("D:/"), ESearchCase::IgnoreCase) || Target != TableObject
        || !NoReparseAncestors(P.Project) || !NoReparseAncestors(Root) || !NoReparseAncestors(FPaths::ProjectContentDir()))
    {
        Error = TEXT("Gate rejected: exact mode arm/token/project/target and isolated D:/DSHDataTablePersistenceProbe project required.");
        return false;
    }
    P.StructFile = Canonical(FPackageName::LongPackageNameToFilename(StructPackage, FPackageName::GetAssetPackageExtension()));
    P.TableFile = Canonical(FPackageName::LongPackageNameToFilename(TablePackage, FPackageName::GetAssetPackageExtension()));
    P.Oracle = Canonical(FPaths::Combine(FPaths::ProjectContentDir(), TEXT("DSHDataTablePersistenceProbe/Persistence.oracle.json")));
    const FString Content = Canonical(FPaths::ProjectContentDir()) + TEXT("/");
    if (!P.StructFile.StartsWith(Content, ESearchCase::IgnoreCase) || !P.TableFile.StartsWith(Content, ESearchCase::IgnoreCase)
        || !P.Oracle.StartsWith(Content, ESearchCase::IgnoreCase) || !NoReparseAncestors(P.StructFile)
        || !NoReparseAncestors(P.TableFile) || !NoReparseAncestors(P.Oracle))
    {
        Error = TEXT("Fixture targets must be inside Content without reparse ancestors.");
        return false;
    }
    return true;
}

bool PackageFilesAbsent(const FString& Filename)
{
    const FString Base = FPaths::ChangeExtension(Filename, TEXT(""));
    return !IFileManager::Get().FileExists(*Filename)
        && !IFileManager::Get().FileExists(*(Base + TEXT(".uexp")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".ubulk")))
        && !IFileManager::Get().FileExists(*(Base + TEXT(".uptnl")));
}

bool SaveNew(UPackage* Package, UObject* Object, const FString& Filename)
{
    if (!Package || !Object || !PackageFilesAbsent(Filename) || !NoReparseAncestors(Filename)) return false;
    return UPackage::SavePackage(Package, Object, RF_Public | RF_Standalone, *Filename, GError, nullptr,
        false, true, SAVE_None, nullptr, FDateTime::MinValue(), false);
}

bool GateAbsent()
{
    return FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_ARM")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_TOKEN")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_PROJECT")).IsEmpty()
        && FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_DT_PERSISTENCE_TARGET")).IsEmpty();
}

FString GuidText(const FGuid& Guid) { return Guid.ToString(EGuidFormats::Digits).ToLower(); }

bool CheckRows(UDataTable* Table, FBoolProperty* B, FIntProperty* I)
{
    if (!Table || !B || !I || Table->GetRowMap().Num() != 2) return false;
    const uint8* Edited = Table->FindRowUnchecked(TEXT("Edited"));
    const uint8* Control = Table->FindRowUnchecked(TEXT("Control"));
    return Edited && Control && B->GetPropertyValue_InContainer(Edited) && I->GetPropertyValue_InContainer(Edited) == 11
        && !B->GetPropertyValue_InContainer(Control) && I->GetPropertyValue_InContainer(Control) == 99;
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataTablePersistenceCreate, "UE427EditorBridge.Data.PersistenceProbe.Create",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataTablePersistenceCreate::RunTest(const FString&)
{
    using namespace DataTablePersistenceProbe;
    if (GateAbsent()) { AddInfo(TEXT("Create phase skipped: explicit gate absent.")); return true; }
    FPathsForProbe P; FString Error;
    if (!Gate(TEXT("CREATE"), P, Error)) { AddError(Error); return false; }
    AddInfo(FString::Printf(TEXT("PersistenceProbe CREATE phase PID=%u"), FPlatformProcess::GetCurrentProcessId()));
    if (!PackageFilesAbsent(P.StructFile) || !PackageFilesAbsent(P.TableFile)
        || IFileManager::Get().FileExists(*P.Oracle) || FindPackage(nullptr, StructPackage) || FindPackage(nullptr, TablePackage)
        || FindObject<UObject>(nullptr, StructObject) || FindObject<UObject>(nullptr, TableObject))
    { AddError(TEXT("Targets already exist or are loaded; refusing overwrite.")); return false; }

    UPackage* SP = CreatePackage(StructPackage);
    UUserDefinedStruct* S = FStructureEditorUtils::CreateUserDefinedStruct(SP, TEXT("UDS_PersistenceProbe"), RF_Public | RF_Standalone);
    if (!S) { AddError(TEXT("Struct creation failed.")); return false; }
    const auto& Initial = FStructureEditorUtils::GetVarDesc(S);
    if (Initial.Num() != 1 || Initial[0].Category != UEdGraphSchema_K2::PC_Boolean || !Initial[0].VarGuid.IsValid())
    { AddError(TEXT("Unexpected initial struct field.")); return false; }
    const FEdGraphPinType IntType(UEdGraphSchema_K2::PC_Int, NAME_None, nullptr, EPinContainerType::None, false, FEdGraphTerminalType());
    if (!FStructureEditorUtils::AddVariable(S, IntType)) { AddError(TEXT("Adding integer field failed.")); return false; }
    FStructureEditorUtils::CompileStructure(S);
    const auto& Fields = FStructureEditorUtils::GetVarDesc(S);
    if (Fields.Num() != 2 || !S->Guid.IsValid() || !Fields[0].VarGuid.IsValid() || !Fields[1].VarGuid.IsValid()
        || Fields[0].Category != UEdGraphSchema_K2::PC_Boolean || Fields[1].Category != UEdGraphSchema_K2::PC_Int)
    { AddError(TEXT("Unexpected compiled schema.")); return false; }
    const FName BoolName = Fields[0].VarName, IntName = Fields[1].VarName;
    const FGuid BoolGuid = Fields[0].VarGuid, IntGuid = Fields[1].VarGuid, StructGuid = S->Guid;
    FBoolProperty* B = FindFProperty<FBoolProperty>(S, BoolName);
    FIntProperty* I = FindFProperty<FIntProperty>(S, IntName);
    if (!B || !I) { AddError(TEXT("Compiled properties missing.")); return false; }
    if (!SaveNew(SP, S, P.StructFile)) { AddError(TEXT("Struct save failed; do not retry in this project.")); return false; }

    UPackage* TP = CreatePackage(TablePackage);
    UDataTable* T = NewObject<UDataTable>(TP, TEXT("DT_PersistenceProbe"), RF_Public | RF_Standalone | RF_Transactional);
    if (!T) { AddError(TEXT("Table creation failed.")); return false; }
    T->RowStruct = S;
    uint8* Edited = FDataTableEditorUtils::AddRow(T, TEXT("Edited"));
    uint8* Control = FDataTableEditorUtils::AddRow(T, TEXT("Control"));
    if (!Edited || !Control || T->GetRowMap().Num() != 2) { AddError(TEXT("Row creation failed.")); return false; }
    B->SetPropertyValue_InContainer(Edited, false); I->SetPropertyValue_InContainer(Edited, 7);
    B->SetPropertyValue_InContainer(Control, false); I->SetPropertyValue_InContainer(Control, 99);
    auto MakeOp = [&](bool IsBool)
    {
        auto Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("set_existing_row_scalar"));
        Op->SetBoolField(TEXT("expected_dirty"), TP->IsDirty());
        Op->SetStringField(TEXT("row_struct"), S->GetPathName());
        Op->SetStringField(TEXT("row_struct_guid"), GuidText(StructGuid));
        Op->SetStringField(TEXT("row_name"), TEXT("Edited"));
        Op->SetStringField(TEXT("property_name"), (IsBool ? BoolName : IntName).ToString());
        Op->SetStringField(TEXT("property_guid"), GuidText(IsBool ? BoolGuid : IntGuid));
        Op->SetStringField(TEXT("expected_type"), IsBool ? TEXT("BoolProperty") : TEXT("IntProperty"));
        if (IsBool) { Op->SetBoolField(TEXT("expected_value"), false); Op->SetBoolField(TEXT("value"), true); }
        else { Op->SetNumberField(TEXT("expected_value"), 7); Op->SetNumberField(TEXT("value"), 11); }
        return Op;
    };
    if (!ApplyDataTableEdit(T, MakeOp(false), MakeShared<FJsonObject>(), Error))
    { AddError(FString::Printf(TEXT("Integer edit failed (%s); not saving table."), *Error)); return false; }
    if (!ApplyDataTableEdit(T, MakeOp(true), MakeShared<FJsonObject>(), Error))
    { AddError(FString::Printf(TEXT("Boolean edit failed (%s); not saving table."), *Error)); return false; }
    const auto& FinalFields = FStructureEditorUtils::GetVarDesc(S);
    if (T->RowStruct != S || S->Guid != StructGuid || FinalFields.Num() != 2
        || FinalFields[0].VarName != BoolName || FinalFields[0].VarGuid != BoolGuid
        || FinalFields[1].VarName != IntName || FinalFields[1].VarGuid != IntGuid
        || !CheckRows(T, FindFProperty<FBoolProperty>(S, BoolName), FindFProperty<FIntProperty>(S, IntName)))
    { AddError(TEXT("Post-edit fixture state mismatch; not saving table.")); return false; }
    if (!SaveNew(TP, T, P.TableFile)) { AddError(TEXT("Table save failed; do not retry in this project.")); return false; }

    auto Oracle = MakeShared<FJsonObject>();
    Oracle->SetStringField(TEXT("project"), P.Project);
    Oracle->SetNumberField(TEXT("creator_pid"), FPlatformProcess::GetCurrentProcessId());
    Oracle->SetStringField(TEXT("struct_guid"), GuidText(StructGuid));
    Oracle->SetStringField(TEXT("bool_name"), BoolName.ToString()); Oracle->SetStringField(TEXT("bool_guid"), GuidText(BoolGuid));
    Oracle->SetStringField(TEXT("int_name"), IntName.ToString()); Oracle->SetStringField(TEXT("int_guid"), GuidText(IntGuid));
    FString Text;
    if (!FJsonSerializer::Serialize(Oracle, TJsonWriterFactory<>::Create(&Text)) || !NoReparseAncestors(P.Oracle)
        || IFileManager::Get().FileExists(*P.Oracle)
        || !FFileHelper::SaveStringToFile(Text, *P.Oracle, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM, &IFileManager::Get(), FILEWRITE_NoReplaceExisting))
    { AddError(TEXT("Oracle write failed; do not retry in this project.")); return false; }
    AddInfo(TEXT("Created private-path fixture; verify in a separate fresh process."));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataTablePersistenceVerify, "UE427EditorBridge.Data.PersistenceProbe.Verify",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataTablePersistenceVerify::RunTest(const FString&)
{
    using namespace DataTablePersistenceProbe;
    if (GateAbsent()) { AddInfo(TEXT("Verify phase skipped: explicit gate absent.")); return true; }
    FPathsForProbe P; FString Error;
    if (!Gate(TEXT("VERIFY"), P, Error)) { AddError(Error); return false; }
    AddInfo(FString::Printf(TEXT("PersistenceProbe VERIFY phase PID=%u"), FPlatformProcess::GetCurrentProcessId()));
    if (FindPackage(nullptr, StructPackage) || FindPackage(nullptr, TablePackage)
        || !IFileManager::Get().FileExists(*P.StructFile) || !IFileManager::Get().FileExists(*P.TableFile))
    { AddError(TEXT("Verification requires unloaded fixture packages from a fresh process.")); return false; }
    FString Text; TSharedPtr<FJsonObject> Oracle;
    if (!FFileHelper::LoadFileToString(Text, *P.Oracle) || !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Oracle) || !Oracle.IsValid())
    { AddError(TEXT("Missing or invalid oracle.")); return false; }
    FString Project, SG, BN, BG, IntNameText, IG;
    double CreatorPid = 0;
    if (!Oracle->TryGetNumberField(TEXT("creator_pid"), CreatorPid) || CreatorPid <= 0
        || CreatorPid == FPlatformProcess::GetCurrentProcessId()
        || !Oracle->TryGetStringField(TEXT("project"), Project) || Project != P.Project
        || !Oracle->TryGetStringField(TEXT("struct_guid"), SG) || !Oracle->TryGetStringField(TEXT("bool_name"), BN)
        || !Oracle->TryGetStringField(TEXT("bool_guid"), BG) || !Oracle->TryGetStringField(TEXT("int_name"), IntNameText)
        || !Oracle->TryGetStringField(TEXT("int_guid"), IG))
    { AddError(TEXT("Oracle fields invalid or project mismatch.")); return false; }
    UDataTable* T = LoadObject<UDataTable>(nullptr, TableObject);
    UUserDefinedStruct* S = T ? Cast<UUserDefinedStruct>(T->RowStruct) : nullptr;
    if (!T || T->GetClass() != UDataTable::StaticClass() || T->GetOutermost()->IsDirty()
        || !S || S->GetOutermost()->IsDirty() || !S->Guid.IsValid() || S->GetPathName() != StructObject || GuidText(S->Guid) != SG)
    { AddError(TEXT("Loaded table or schema GUID mismatch.")); return false; }
    const auto& Fields = FStructureEditorUtils::GetVarDesc(S);
    if (Fields.Num() != 2 || !Fields[0].VarGuid.IsValid() || !Fields[1].VarGuid.IsValid()
        || Fields[0].VarGuid == Fields[1].VarGuid || Fields[0].VarName.ToString() != BN || GuidText(Fields[0].VarGuid) != BG
        || Fields[1].VarName.ToString() != IntNameText || GuidText(Fields[1].VarGuid) != IG
        || Fields[0].Category != UEdGraphSchema_K2::PC_Boolean || Fields[1].Category != UEdGraphSchema_K2::PC_Int)
    { AddError(TEXT("Persisted field schema mismatch.")); return false; }
    if (!CheckRows(T, FindFProperty<FBoolProperty>(S, FName(*BN)), FindFProperty<FIntProperty>(S, FName(*IntNameText))))
    { AddError(TEXT("Persisted row values or control row mismatch.")); return false; }
    AddInfo(TEXT("Fresh-process private-path persistence verified; no public edit claim."));
    return true;
}
#endif
