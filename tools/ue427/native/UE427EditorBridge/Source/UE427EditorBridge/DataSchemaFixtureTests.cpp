#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "EdGraphSchema_K2.h"
#include "DataTableEditorUtils.h"
#include "Kismet2/StructureEditorUtils.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"
#include "Misc/AutomationTest.h"
#include "HAL/PlatformProcess.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"

namespace
{
FString CanonicalPath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/"))) Path.LeftChopInline(1);
    return Path;
}

bool IsAbsoluteCanonicalProject(const FString& ProjectFile)
{
    return FPaths::IsRelative(ProjectFile) == false && FPaths::GetExtension(ProjectFile) == TEXT("uproject")
        && CanonicalPath(ProjectFile).Equals(ProjectFile, ESearchCase::IgnoreCase);
}

bool HasNoReparseAncestors(FString Path)
{
#if PLATFORM_WINDOWS
    Path = CanonicalPath(Path);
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

bool SaveNewPackage(UPackage* Package, UObject* Asset, const FString& Filename)
{
    if (!Package || !Asset || IFileManager::Get().FileExists(*Filename)) return false;
    return UPackage::SavePackage(Package, Asset, RF_Public | RF_Standalone, *Filename, GError, nullptr,
        false, true, SAVE_None, nullptr, FDateTime::MinValue(), false);
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataSchemaFixtureTest, "UE427EditorBridge.Data.SchemaFixture",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FDataSchemaFixtureTest::RunTest(const FString&)
{
    const FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_SCHEMA_FIXTURE_ARM"));
    const FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_SCHEMA_FIXTURE_TOKEN"));
    const FString ExpectedProject = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_SCHEMA_FIXTURE_PROJECT"));
    if (Arm.IsEmpty() && Token.IsEmpty() && ExpectedProject.IsEmpty())
    {
        AddInfo(TEXT("Fixture skipped: explicit DSH_SCHEMA_FIXTURE_ARM/TOKEN/PROJECT gate absent; no files written."));
        return true;
    }

    const FString ProjectFile = CanonicalPath(FPaths::GetProjectFilePath());
    const FString ProjectRoot = CanonicalPath(FPaths::ProjectDir());
    if (Arm != TEXT("1") || Token != TEXT("CREATE-DSH-SCHEMA-FIXTURE-v1")
        || ExpectedProject.IsEmpty() || !IsAbsoluteCanonicalProject(ExpectedProject)
        || !ProjectFile.Equals(ExpectedProject, ESearchCase::IgnoreCase)
        || FPaths::GetCleanFilename(ProjectFile) != TEXT("DSHSchemaProbe.uproject")
        || FPaths::GetCleanFilename(ProjectRoot) != TEXT("DSHSchemaProbe")
        || !ProjectRoot.StartsWith(TEXT("D:/"), ESearchCase::IgnoreCase)
        || !HasNoReparseAncestors(ProjectFile) || !HasNoReparseAncestors(ProjectRoot)
        || !HasNoReparseAncestors(FPaths::ProjectContentDir()))
    {
        AddError(TEXT("Fixture gate rejected: exact arm/token, absolute matching DSHSchemaProbe.uproject, and D:/ project root required."));
        return false;
    }

    const FString StructPackageName(TEXT("/Game/DSHSchemaProbe/UDS_SchemaFixture"));
    const FString TablePackageName(TEXT("/Game/DSHSchemaProbe/DT_SchemaFixture"));
    const FString StructFilename = CanonicalPath(FPackageName::LongPackageNameToFilename(StructPackageName, FPackageName::GetAssetPackageExtension()));
    const FString TableFilename = CanonicalPath(FPackageName::LongPackageNameToFilename(TablePackageName, FPackageName::GetAssetPackageExtension()));
    FString ContentRoot = CanonicalPath(FPaths::ProjectContentDir()) + TEXT("/");
    const FString OraclePath = CanonicalPath(FPaths::Combine(FPaths::ProjectContentDir(), TEXT("DSHSchemaProbe/SchemaFixture.oracle.json")));
    if (!StructFilename.StartsWith(ContentRoot, ESearchCase::IgnoreCase) || !TableFilename.StartsWith(ContentRoot, ESearchCase::IgnoreCase)
        || !OraclePath.StartsWith(ContentRoot, ESearchCase::IgnoreCase) || !HasNoReparseAncestors(StructFilename)
        || !HasNoReparseAncestors(TableFilename) || !HasNoReparseAncestors(OraclePath)
        || IFileManager::Get().FileExists(*StructFilename) || IFileManager::Get().FileExists(*TableFilename)
        || IFileManager::Get().FileExists(*OraclePath)
        || FindPackage(nullptr, *StructPackageName) || FindPackage(nullptr, *TablePackageName)
        || FindObject<UObject>(nullptr, TEXT("/Game/DSHSchemaProbe/UDS_SchemaFixture.UDS_SchemaFixture"))
        || FindObject<UObject>(nullptr, TEXT("/Game/DSHSchemaProbe/DT_SchemaFixture.DT_SchemaFixture")))
    {
        AddError(TEXT("Fixture targets must be absent and strictly inside project Content; refusing overwrite."));
        return false;
    }

    UPackage* StructPackage = CreatePackage(*StructPackageName);
    UUserDefinedStruct* RowStruct = FStructureEditorUtils::CreateUserDefinedStruct(StructPackage, TEXT("UDS_SchemaFixture"), RF_Public | RF_Standalone);
    const FEdGraphPinType IntType(UEdGraphSchema_K2::PC_Int, NAME_None, nullptr, EPinContainerType::None, false, FEdGraphTerminalType());
    if (!RowStruct)
    {
        AddError(TEXT("FStructureEditorUtils failed to create the fixture struct."));
        return false;
    }
    const TArray<FStructVariableDescription>& InitialFields = FStructureEditorUtils::GetVarDesc(RowStruct);
    if (InitialFields.Num() != 1 || InitialFields[0].Category != UEdGraphSchema_K2::PC_Boolean || !InitialFields[0].VarGuid.IsValid())
    {
        AddError(TEXT("Expected factory bool field."));
        return false;
    }
    if (!FStructureEditorUtils::AddVariable(RowStruct, IntType))
    {
        AddError(TEXT("Could not add integer field."));
        return false;
    }
    const TArray<FStructVariableDescription>& Fields = FStructureEditorUtils::GetVarDesc(RowStruct);
    if (Fields.Num() != 2 || !Fields[0].VarGuid.IsValid() || !Fields[1].VarGuid.IsValid())
    {
        AddError(TEXT("Expected exactly two GUID-identified fields."));
        return false;
    }
    const FName BoolFieldName = Fields[0].VarName;
    const FName IntFieldName = Fields[1].VarName;
    FStructureEditorUtils::CompileStructure(RowStruct);
    if (!RowStruct->Guid.IsValid() || !SaveNewPackage(StructPackage, RowStruct, StructFilename))
    {
        AddError(TEXT("Could not save newly created struct package."));
        return false;
    }

    UPackage* TablePackage = CreatePackage(*TablePackageName);
    UDataTable* Table = NewObject<UDataTable>(TablePackage, TEXT("DT_SchemaFixture"), RF_Public | RF_Standalone);
    Table->RowStruct = RowStruct;
    uint8* Row = static_cast<uint8*>(FMemory::Malloc(RowStruct->GetStructureSize(), RowStruct->GetMinAlignment()));
    RowStruct->InitializeStruct(Row);
    FProperty* BoolProperty = FindFProperty<FProperty>(RowStruct, BoolFieldName);
    FProperty* IntProperty = FindFProperty<FProperty>(RowStruct, IntFieldName);
    FBoolProperty* BoolField = CastField<FBoolProperty>(BoolProperty);
    FIntProperty* IntField = CastField<FIntProperty>(IntProperty);
    if (!BoolField || !IntField)
    {
        RowStruct->DestroyStruct(Row);
        FMemory::Free(Row);
        AddError(TEXT("Generated fixture field is not an integer property."));
        return false;
    }
    BoolField->SetPropertyValue_InContainer(Row, false);
    IntField->SetPropertyValue_InContainer(Row, 427);
    uint8* InsertedRow = FDataTableEditorUtils::AddRow(Table, TEXT("FixtureRow"));
    if (InsertedRow) RowStruct->CopyScriptStruct(InsertedRow, Row);
    if (!InsertedRow || Table->GetRowMap().Num() != 1 || !Table->GetRowMap().Contains(TEXT("FixtureRow")))
    {
        RowStruct->DestroyStruct(Row);
        FMemory::Free(Row);
        AddError(TEXT("DataTable row insertion failed."));
        return false;
    }
    RowStruct->DestroyStruct(Row);
    FMemory::Free(Row);
    if (!SaveNewPackage(TablePackage, Table, TableFilename))
    {
        AddError(TEXT("Could not save newly created DataTable package."));
        return false;
    }

    TSharedRef<FJsonObject> Oracle = MakeShared<FJsonObject>();
    Oracle->SetStringField(TEXT("schema"), TEXT("ue427-data-schema-fixture-v1"));
    Oracle->SetStringField(TEXT("project"), ProjectFile);
    Oracle->SetStringField(TEXT("struct_asset"), TEXT("/Game/DSHSchemaProbe/UDS_SchemaFixture.UDS_SchemaFixture"));
    Oracle->SetStringField(TEXT("struct_guid"), RowStruct->Guid.ToString(EGuidFormats::Digits).ToLower());
    TArray<TSharedPtr<FJsonValue>> FieldList;
    for (const FStructVariableDescription& Field : Fields)
    {
        TSharedRef<FJsonObject> FieldJson = MakeShared<FJsonObject>();
        FieldJson->SetStringField(TEXT("name"), Field.VarName.ToString());
        FieldJson->SetStringField(TEXT("guid"), Field.VarGuid.ToString(EGuidFormats::Digits).ToLower());
        FieldList.Add(MakeShared<FJsonValueObject>(FieldJson));
    }
    Oracle->SetArrayField(TEXT("fields"), FieldList);
    Oracle->SetStringField(TEXT("datatable_asset"), TEXT("/Game/DSHSchemaProbe/DT_SchemaFixture.DT_SchemaFixture"));
    TArray<TSharedPtr<FJsonValue>> Rows;
    TSharedRef<FJsonObject> RowJson = MakeShared<FJsonObject>();
    RowJson->SetStringField(TEXT("name"), TEXT("FixtureRow"));
    RowJson->SetBoolField(BoolFieldName.ToString(), false);
    RowJson->SetNumberField(IntFieldName.ToString(), 427);
    Rows.Add(MakeShared<FJsonValueObject>(RowJson));
    Oracle->SetArrayField(TEXT("rows"), Rows);
    FString OracleText;
    if (!FJsonSerializer::Serialize(Oracle, TJsonWriterFactory<>::Create(&OracleText)))
    {
        AddError(TEXT("Oracle JSON serialization failed."));
        return false;
    }
    if (!OraclePath.StartsWith(ContentRoot, ESearchCase::IgnoreCase) || IFileManager::Get().FileExists(*OraclePath)
        || !FFileHelper::SaveStringToFile(OracleText, *OraclePath, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
    {
        AddError(TEXT("Oracle path invalid, already exists, or could not be written."));
        return false;
    }
    AddInfo(TEXT("Created UDS/DataTable and oracle under project Content/DSHSchemaProbe."));
    return true;
}
#endif
