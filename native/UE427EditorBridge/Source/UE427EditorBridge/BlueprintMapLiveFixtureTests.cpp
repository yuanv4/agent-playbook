#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "HAL/FileManager.h"
#include "GameFramework/Actor.h"
#include "K2Node_AddDelegate.h"
#include "K2Node_CallFunction.h"
#include "K2Node_VariableGet.h"
#include "Kismet/KismetSystemLibrary.h"
#include "UObject/UnrealType.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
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
FString MapFixtureCanonicalPath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    FPaths::CollapseRelativeDirectories(Path);
    while (Path.EndsWith(TEXT("/"))) Path.LeftChopInline(1);
    return Path;
}

bool MapFixtureNoReparseAncestors(FString Path)
{
#if PLATFORM_WINDOWS
    Path = MapFixtureCanonicalPath(Path);
    while (!Path.IsEmpty())
    {
        const DWORD Attributes = GetFileAttributesW(*Path);
        if (Attributes == INVALID_FILE_ATTRIBUTES)
        {
            const DWORD Error = GetLastError();
            if (Error != ERROR_FILE_NOT_FOUND && Error != ERROR_PATH_NOT_FOUND) return false;
        }
        else if (Attributes & FILE_ATTRIBUTE_REPARSE_POINT) return false;
        const FString Parent = FPaths::GetPath(Path);
        if (Parent == Path) break;
        Path = Parent;
    }
    return true;
#else
    return false;
#endif
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FBlueprintMapLiveFixtureTest, "UE427EditorBridge.Blueprint.MapLiveFixture",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FBlueprintMapLiveFixtureTest::RunTest(const FString&)
{
    const FString Arm = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_MAP_FIXTURE_ARM"));
    const FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_MAP_FIXTURE_TOKEN"));
    const FString ExpectedProject = FPlatformMisc::GetEnvironmentVariable(TEXT("DSH_MAP_FIXTURE_PROJECT"));
    if (Arm.IsEmpty() && Token.IsEmpty() && ExpectedProject.IsEmpty())
    {
        AddInfo(TEXT("Map fixture skipped: explicit environment gate absent; no files written."));
        return true;
    }

    const FString ProjectFile = MapFixtureCanonicalPath(FPaths::GetProjectFilePath());
    const FString ProjectRoot = MapFixtureCanonicalPath(FPaths::ProjectDir());
    bool TokenValid = Token.Len() == 32;
    for (TCHAR C : Token)
    {
        if (!((C >= TEXT('0') && C <= TEXT('9')) || (C >= TEXT('a') && C <= TEXT('f')))) TokenValid = false;
    }
    const FString ExpectedRoot = TEXT("D:/DSHBuilds/DSHMapProbe-") + Token;
    const FString BoundProject = ExpectedRoot / TEXT("DSHMapProbe.uproject");
    const FString Marker = ExpectedRoot / TEXT("DSHMapProbe.fixture-marker");
    const FString ExpectedMarker = TEXT("DSH-MAP-FIXTURE-ISOLATED-PROJECT-v1\n") + Token + TEXT("\n") + BoundProject;
    FString MarkerText;
    if (Arm != TEXT("1") || !TokenValid
        || ExpectedProject != BoundProject
        || !ProjectFile.Equals(BoundProject, ESearchCase::IgnoreCase)
        || !ProjectRoot.Equals(ExpectedRoot, ESearchCase::IgnoreCase)
        || !IFileManager::Get().FileExists(*ProjectFile)
        || !MapFixtureNoReparseAncestors(ProjectFile) || !MapFixtureNoReparseAncestors(Marker)
        || !MapFixtureNoReparseAncestors(FPaths::ProjectContentDir())
        || !FFileHelper::LoadFileToString(MarkerText, *Marker)
        || MarkerText != ExpectedMarker)
    {
        AddError(TEXT("Map fixture gate rejected: unique token, isolated project, and matching marker required."));
        return false;
    }

    const FString PackageName(TEXT("/Game/DSHMapProbe/BP_MapLiveFixture"));
    const FString ObjectPath(TEXT("/Game/DSHMapProbe/BP_MapLiveFixture.BP_MapLiveFixture"));
    const FString Filename = MapFixtureCanonicalPath(FPackageName::LongPackageNameToFilename(PackageName, FPackageName::GetAssetPackageExtension()));
    const FString ContentRoot = MapFixtureCanonicalPath(FPaths::ProjectContentDir()) + TEXT("/");
    const FString TargetDirectory = MapFixtureCanonicalPath(FPaths::GetPath(Filename));
    FString ExistingPackageFilename;
    const FString BaseFilename = FPaths::ChangeExtension(Filename, TEXT(""));
    if (!Filename.StartsWith(ContentRoot, ESearchCase::IgnoreCase) || !MapFixtureNoReparseAncestors(Filename)
        || IFileManager::Get().DirectoryExists(*TargetDirectory)
        || FPackageName::DoesPackageExist(PackageName, nullptr, &ExistingPackageFilename)
        || IFileManager::Get().FileExists(*Filename)
        || IFileManager::Get().FileExists(*(BaseFilename + TEXT(".uexp")))
        || IFileManager::Get().FileExists(*(BaseFilename + TEXT(".ubulk")))
        || FindPackage(nullptr, *PackageName) || FindObject<UObject>(nullptr, *ObjectPath))
    {
        AddError(TEXT("Map fixture target already exists or is outside isolated Content; refusing overwrite."));
        return false;
    }

    if (!IFileManager::Get().DirectoryExists(*FPaths::ProjectContentDir())
        || !IFileManager::Get().MakeDirectory(*TargetDirectory, false)
        || !MapFixtureNoReparseAncestors(TargetDirectory))
    {
        AddError(TEXT("Could not create a new safe fixture directory under Content."));
        return false;
    }

    UPackage* Package = CreatePackage(*PackageName);
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(), Package, TEXT("BP_MapLiveFixture"),
        BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("MapLiveFixture"));
    if (!BP) { AddError(TEXT("Blueprint creation failed.")); return false; }
    UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("MapFixtureGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    if (!Graph) { AddError(TEXT("Graph creation failed.")); return false; }
    FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);

    FEdGraphPinType MapType;
    MapType.PinCategory = UEdGraphSchema_K2::PC_String;
    MapType.ContainerType = EPinContainerType::Map;
    MapType.PinValueType.TerminalCategory = UEdGraphSchema_K2::PC_Int;
    FEdGraphPinType ScalarType;
    ScalarType.PinCategory = UEdGraphSchema_K2::PC_Int;
    if (!FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("FixtureMap"), MapType)
        || !FBlueprintEditorUtils::AddMemberVariable(BP, TEXT("FixtureScalar"), ScalarType))
    {
        AddError(TEXT("Fixture variable creation failed.")); return false;
    }
    FKismetEditorUtilities::CompileBlueprint(BP);
    if (!BP->IsUpToDate()) { AddError(TEXT("Initial fixture compilation failed.")); return false; }

    // Reflection is the independent oracle, captured before the delegate node exists.
    FMulticastDelegateProperty* DestroyedProperty = FindFProperty<FMulticastDelegateProperty>(AActor::StaticClass(), GET_MEMBER_NAME_CHECKED(AActor, OnDestroyed));
    UFunction* Signature = DestroyedProperty ? DestroyedProperty->SignatureFunction : nullptr;
    UObject* SignatureParent = Signature ? static_cast<UObject*>(Signature->GetOwnerClass()) : nullptr;
    if (Signature && !SignatureParent) SignatureParent = Signature->GetOutermost();
    if (!Signature || !SignatureParent || Signature->GetFName().IsNone())
    {
        AddError(TEXT("Native OnDestroyed signature oracle missing.")); return false;
    }
    const FString OracleName = Signature->GetName();
    const FString OracleParent = SignatureParent->GetPathName();
    FGuid OracleGuid;
    if (UClass* OwnerClass = Signature->GetOwnerClass())
        UBlueprint::GetGuidFromClassByFieldName<UFunction>(OwnerClass, Signature->GetFName(), OracleGuid);

    const FName Names[] = { TEXT("FixtureMap"), TEXT("FixtureScalar") };
    UK2Node_VariableGet* VariableNodes[2] = { nullptr, nullptr };
    for (int32 Index = 0; Index < 2; ++Index)
    {
        FGraphNodeCreator<UK2Node_VariableGet> Creator(*Graph);
        UK2Node_VariableGet* Node = Creator.CreateNode(false);
        Node->VariableReference.SetSelfMember(Names[Index]);
        Node->NodePosX = Index * 300;
        Node->NodeComment = Index == 0 ? FString(TEXT("Fixture comment\n\"quoted\" 中文 ")) + FString::ChrN(4096, TEXT('x')) : FString();
        Creator.Finalize();
        VariableNodes[Index] = Node;
    }
    FGraphNodeCreator<UK2Node_AddDelegate> DelegateCreator(*Graph);
    UK2Node_AddDelegate* DelegateNode = DelegateCreator.CreateNode(false);
    DelegateNode->SetFromProperty(DestroyedProperty, false, AActor::StaticClass());
    DelegateNode->NodePosX = 600;
    DelegateCreator.Finalize();
    UFunction* PrintText = UKismetSystemLibrary::StaticClass()->FindFunctionByName(GET_FUNCTION_NAME_CHECKED(UKismetSystemLibrary, PrintText));
    if (!PrintText) { AddError(TEXT("PrintText function missing.")); return false; }
    FGraphNodeCreator<UK2Node_CallFunction> CallCreator(*Graph);
    UK2Node_CallFunction* CallNode = CallCreator.CreateNode(false);
    CallNode->SetFromFunction(PrintText);
    CallNode->NodePosX = 900;
    CallCreator.Finalize();
    UEdGraphPin* TextPin = CallNode->FindPin(TEXT("InText"), EGPD_Input);
    if (!TextPin || TextPin->PinType.PinCategory != UEdGraphSchema_K2::PC_Text)
    {
        AddError(TEXT("PrintText text input missing.")); return false;
    }
    Graph->GetSchema()->TrySetDefaultText(*TextPin, NSLOCTEXT("DSHMapFixture", "PrintTextFixture", "Fixture \"quoted\" \\ path\nline \\n literal"));
    if (TextPin->DefaultTextValue.IsEmpty()) { AddError(TEXT("PrintText default was not set.")); return false; }
    FKismetEditorUtilities::CompileBlueprint(BP);
    if (!BP->IsUpToDate()) { AddError(TEXT("Fixture compilation failed.")); return false; }
    VariableNodes[0]->SetEnabledState(ENodeEnabledState::Enabled, true);
    VariableNodes[1]->SetEnabledState(ENodeEnabledState::Enabled, false);
    if (!VariableNodes[0]->HasUserSetTheEnabledState() || VariableNodes[1]->HasUserSetTheEnabledState())
    {
        AddError(TEXT("Fixture node user enabled states were not set.")); return false;
    }
    const UEdGraphPin* DelegatePin = DelegateNode->GetDelegatePin();
    if (!DelegatePin || DelegatePin->Direction != EGPD_Input || DelegatePin->PinType.PinCategory != UEdGraphSchema_K2::PC_Delegate)
    {
        AddError(TEXT("OnDestroyed delegate pin missing.")); return false;
    }
    const FSimpleMemberReference& ActualMember = DelegatePin->PinType.PinSubCategoryMemberReference;
    if (!ActualMember.MemberParent || ActualMember.MemberParent->GetPathName() != OracleParent
        || ActualMember.MemberName.ToString() != OracleName || ActualMember.MemberGuid != OracleGuid)
    {
        AddError(TEXT("Generated delegate pin does not match native reflection oracle.")); return false;
    }
    // This fixture creates exactly these four ordinary graph nodes; it does not model null slots.
    if (Graph->Nodes.Num() != 4 || !Graph->Nodes.Contains(VariableNodes[0])
        || !Graph->Nodes.Contains(VariableNodes[1]) || !Graph->Nodes.Contains(DelegateNode)
        || !Graph->Nodes.Contains(CallNode))
    {
        AddError(TEXT("Fixture graph must have exactly four non-null node slots.")); return false;
    }
    bool HasMap = false;
    bool HasScalar = false;
    for (const UEdGraphNode* Node : Graph->Nodes)
    {
        for (const UEdGraphPin* Pin : Node->Pins)
        {
            if (!Pin) continue;
            if (Pin->PinName == Names[0] && Pin->PinType.ContainerType == EPinContainerType::Map
                && Pin->PinType.PinCategory == UEdGraphSchema_K2::PC_String
                && Pin->PinType.PinValueType.TerminalCategory == UEdGraphSchema_K2::PC_Int) HasMap = true;
            if (Pin->PinName == Names[1] && Pin->PinType.ContainerType == EPinContainerType::None
                && Pin->PinType.PinCategory == UEdGraphSchema_K2::PC_Int) HasScalar = true;
        }
    }
    if (!HasMap || !HasScalar) { AddError(TEXT("Expected map and scalar getter pins were not generated.")); return false; }
    // Establish the known, ordinary getter fixture before saving; the fresh-process probe
    // independently checks the persisted report against these facts for every pin.
    for (int32 Index = 0; Index < 2; ++Index)
    {
        const UK2Node_VariableGet* Node = VariableNodes[Index];
        if (!Node || Node->Pins.Num() != 2)
        {
            AddError(TEXT("Fixture getter must have exactly two pin slots.")); return false;
        }
        bool HasValue = false;
        bool HasSelf = false;
        for (const UEdGraphPin* Pin : Node->Pins)
        {
            if (!Pin || Pin->WasTrashed() || Pin->GetOwningNodeUnchecked() != Node
                || !Pin->DefaultTextValue.IsEmpty() || Pin->DefaultObject || Pin->LinkedTo.Num() != 0)
            {
                AddError(TEXT("Fixture getter pin raw facts differ from the expected ordinary state.")); return false;
            }
            if (Pin->PinName == Names[Index] && !HasValue) HasValue = true;
            else if (Pin->PinName == UEdGraphSchema_K2::PN_Self && !HasSelf) HasSelf = true;
            else { AddError(TEXT("Unexpected or duplicate fixture getter pin.")); return false; }
        }
        if (!HasValue || !HasSelf) { AddError(TEXT("Fixture getter pin names missing.")); return false; }
    }
    // SavePackage is not atomic; this gate assumes no external concurrent project writers.
    if (!MapFixtureNoReparseAncestors(Filename) || IFileManager::Get().FileExists(*Filename)
        || FPackageName::DoesPackageExist(PackageName, nullptr, &ExistingPackageFilename)
        || !UPackage::SavePackage(Package, BP, RF_Public | RF_Standalone, *Filename, GError, nullptr,
            false, true, SAVE_None, nullptr, FDateTime::MinValue(), false))
    {
        AddError(TEXT("Fixture save failed or target appeared; refusing overwrite.")); return false;
    }
    const FString OracleFile = ExpectedRoot / TEXT("DSHMapProbe.delegate-oracle");
    const FString OracleText = TEXT("DSH-MAP-DELEGATE-ORACLE-v1\n") + Token + TEXT("\n") + BoundProject
        + TEXT("\n") + OracleParent + TEXT("\n") + OracleName + TEXT("\n")
        + (OracleGuid.IsValid() ? OracleGuid.ToString() : TEXT("null"));
    if (!MapFixtureNoReparseAncestors(OracleFile) || IFileManager::Get().FileExists(*OracleFile)
        || !FFileHelper::SaveStringToFile(OracleText, *OracleFile, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM,
            &IFileManager::Get(), FILEWRITE_NoReplaceExisting))
    {
        AddError(TEXT("Could not exclusively write native delegate oracle marker.")); return false;
    }
    AddInfo(TEXT("Created /Game/DSHMapProbe/BP_MapLiveFixture for a subsequent isolated Editor startup."));
    return true;
}
#endif
