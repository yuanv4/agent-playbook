#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Json.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/World.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "GameFramework/Actor.h"
#include "Engine/SimpleConstructionScript.h"
#include "Engine/SCS_Node.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "UObject/MetaData.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#include "Kismet2/BlueprintEditorUtils.h"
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
#include "Misc/SecureHash.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"
#include "UObject/UObjectIterator.h"
#include "UObject/UnrealType.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

extern FString GetPersistenceProbeBridgeSession();

namespace ComponentPersistenceProbe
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

bool Publish(const FString& Path, const TSharedRef<FJsonObject>& Json, int32 MaxBytes = 4096)
{
    if (!SafeAncestors(Path) || IFileManager::Get().FileExists(*Path)) return false;
    FString Text;
    if (!FJsonSerializer::Serialize(Json, TJsonWriterFactory<>::Create(&Text)) || FTCHARToUTF8(*Text).Length() > MaxBytes) return false;
    const FString Temporary = Path + TEXT(".") + FGuid::NewGuid().ToString() + TEXT(".tmp");
    if (!FFileHelper::SaveStringToFile(Text, *Temporary, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) return false;
    return IFileManager::Get().Move(*Path, *Temporary, false, false, false, true);
}

struct FProbe
{
    FString Run, Phase, Project, Directory, PackageName, ObjectPath, Filename, Session;
    UBlueprint* Blueprint = nullptr;
    FString BaselineSignature;
    TArray<TSharedPtr<FJsonValue>> BaselineGraphs;
    TArray<FString> ComponentGuids;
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
    // This records the actual engine-created graphs, not an assumed empty baseline.
    bool Graphs(FString& Signature, TArray<TSharedPtr<FJsonValue>>& Summary, const TCHAR* DiagnosticFile = nullptr) const
    {
        TArray<UEdGraph*> Graphs;
        Blueprint->GetAllGraphs(Graphs);
        TArray<TSharedPtr<FJsonValue>> Details;
        auto Strings = [](const TArray<UEdGraph*>& Items)
        {
            TArray<TSharedPtr<FJsonValue>> Values;
            for (UEdGraph* G : Items) Values.Add(MakeShared<FJsonValueString>(G ? G->GetPathName() : TEXT("null")));
            return Values;
        };
        for (UEdGraph* Graph : Graphs)
        {
            if (!IsValid(Graph) || !Graph->GraphGuid.IsValid() || Graph->GetTypedOuter<UBlueprint>() != Blueprint) return false;
            const TSharedRef<FJsonObject> Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("name"), Graph->GetName());
            Item->SetStringField(TEXT("path"), Graph->GetPathName());
            Item->SetStringField(TEXT("guid"), Graph->GraphGuid.ToString(EGuidFormats::Digits).ToLower());
            TArray<TSharedPtr<FJsonValue>> Nodes, NodeDetails;
            for (UEdGraphNode* Node : Graph->Nodes)
            {
                if (!IsValid(Node) || Node->GetOuter() != Graph || !Node->NodeGuid.IsValid()) return false;
                const TSharedRef<FJsonObject> N = MakeShared<FJsonObject>();
                N->SetStringField(TEXT("class"), Node->GetClass()->GetPathName());
                N->SetStringField(TEXT("guid"), Node->NodeGuid.ToString(EGuidFormats::Digits).ToLower());
                Nodes.Add(MakeShared<FJsonValueObject>(N));
                const TSharedRef<FJsonObject> D = MakeShared<FJsonObject>();
                D->SetObjectField(TEXT("node"), N);
                D->SetNumberField(TEXT("x"), Node->NodePosX);
                D->SetNumberField(TEXT("y"), Node->NodePosY);
                D->SetNumberField(TEXT("enabled_state"), static_cast<int32>(Node->GetDesiredEnabledState()));
                D->SetStringField(TEXT("comment"), Node->NodeComment);
                TArray<TSharedPtr<FJsonValue>> Pins;
                for (UEdGraphPin* Pin : Node->Pins)
                {
                    if (!Pin) return false;
                    const TSharedRef<FJsonObject> P = MakeShared<FJsonObject>();
                    P->SetStringField(TEXT("id"), Pin->PinId.ToString(EGuidFormats::Digits).ToLower());
                    P->SetStringField(TEXT("name"), Pin->PinName.ToString());
                    P->SetNumberField(TEXT("direction"), Pin->Direction);
                    P->SetStringField(TEXT("category"), Pin->PinType.PinCategory.ToString());
                    P->SetStringField(TEXT("subcategory"), Pin->PinType.PinSubCategory.ToString());
                    P->SetStringField(TEXT("object"), GetPathNameSafe(Pin->PinType.PinSubCategoryObject.Get()));
                    P->SetNumberField(TEXT("container"), static_cast<int32>(Pin->PinType.ContainerType));
                    P->SetBoolField(TEXT("reference"), Pin->PinType.bIsReference);
                    P->SetBoolField(TEXT("const"), Pin->PinType.bIsConst);
                    P->SetStringField(TEXT("default"), Pin->DefaultValue);
                    P->SetStringField(TEXT("default_object"), GetPathNameSafe(Pin->DefaultObject));
                    P->SetStringField(TEXT("default_text"), Pin->DefaultTextValue.ToString());
                    TArray<TSharedPtr<FJsonValue>> Links;
                    for (UEdGraphPin* Link : Pin->LinkedTo)
                    {
                        if (!Link || !Link->GetOwningNode()) return false;
                        Links.Add(MakeShared<FJsonValueString>(Link->GetOwningNode()->NodeGuid.ToString(EGuidFormats::Digits).ToLower() + TEXT(":") + Link->PinId.ToString(EGuidFormats::Digits).ToLower()));
                    }
                    P->SetArrayField(TEXT("links"), Links);
                    Pins.Add(MakeShared<FJsonValueObject>(P));
                }
                D->SetArrayField(TEXT("pins"), Pins);
                NodeDetails.Add(MakeShared<FJsonValueObject>(D));
            }
            Item->SetArrayField(TEXT("nodes"), Nodes);
            Summary.Add(MakeShared<FJsonValueObject>(Item));
            const TSharedRef<FJsonObject> Detail = MakeShared<FJsonObject>();
            Detail->SetObjectField(TEXT("graph"), Item);
            Detail->SetStringField(TEXT("schema"), GetPathNameSafe(Graph->Schema));
            Detail->SetStringField(TEXT("class"), Graph->GetClass()->GetPathName());
            Detail->SetArrayField(TEXT("nodes"), NodeDetails);
            Details.Add(MakeShared<FJsonValueObject>(Detail));
        }
        const TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
        Root->SetArrayField(TEXT("graphs"), Details);
        Root->SetArrayField(TEXT("ubergraphs"), Strings(Blueprint->UbergraphPages));
        Root->SetArrayField(TEXT("functions"), Strings(Blueprint->FunctionGraphs));
        Root->SetArrayField(TEXT("macros"), Strings(Blueprint->MacroGraphs));
        Root->SetArrayField(TEXT("delegates"), Strings(Blueprint->DelegateSignatureGraphs));
        // Freeze package metadata on authored objects; generated-class compiler metadata is not authored input.
        TArray<TSharedPtr<FJsonValue>> Metadata;
        TArray<UObject*> AuthoredObjects;
        AuthoredObjects.Add(Blueprint);
        for (UEdGraph* Graph : Graphs)
        {
            AuthoredObjects.Add(Graph);
            for (UEdGraphNode* Node : Graph->Nodes) AuthoredObjects.Add(Node);
        }
        for (UObject* Object : AuthoredObjects)
        {
            TMap<FName, FString>* Map = UMetaData::GetMapForObject(Object);
            if (!Map) continue;
            TArray<FName> Keys; Map->GetKeys(Keys);
            Keys.Sort([](const FName& A, const FName& B) { return A.ToString() < B.ToString(); });
            for (const FName& Key : Keys)
                Metadata.Add(MakeShared<FJsonValueString>(Object->GetPathName() + TEXT(":") + Key.ToString() + TEXT("=") + Map->FindChecked(Key)));
        }
        Root->SetArrayField(TEXT("authored_metadata"), Metadata);
        FString Canonical;
        if (!FJsonSerializer::Serialize(Root, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Canonical))) return false;
        FTCHARToUTF8 Bytes(*Canonical);
        uint8 Digest[20];
        FSHA1::HashBuffer(Bytes.Get(), Bytes.Length(), Digest);
        Signature = BytesToHex(Digest, UE_ARRAY_COUNT(Digest)).ToLower();
        if (DiagnosticFile)
        {
            // Preserve the exact hash input, including ordering; do not normalize evidence.
            const TSharedRef<FJsonObject> Diagnostic = Message(TEXT("ue427-component-persistence-graph-diagnostic-v1"));
            Diagnostic->SetStringField(TEXT("session"), Session);
            Diagnostic->SetStringField(TEXT("phase"), Phase);
            Diagnostic->SetStringField(TEXT("signature"), Signature);
            Diagnostic->SetStringField(TEXT("canonical"), Canonical);
            // Full graph evidence is not a 4 KiB control message.
            if (!Publish(File(DiagnosticFile), Diagnostic, 1024 * 1024))
            {
                UE_LOG(LogTemp, Error, TEXT("Component graph diagnostic publication failed: %s canonical_utf8_bytes=%d diagnostic_limit=1048576"),
                    *File(DiagnosticFile), Bytes.Length());
                return false;
            }
        }
        return true;
    }
    // This is a fixed development fixture, not a general safe-save facility.
    // Compare persistent reflected defaults against the exact native class CDO.
    // Transient/deprecated fields are excluded; persistent Actor defaults remain constrained.
    bool NativeDefaults(UObject* Object, UClass* NativeClass, FString& Error, bool bDefaultRootPlaceholder = false) const
    {
        UObject* Defaults = NativeClass->GetDefaultObject(false);
        if (!Object || !Defaults) { Error = TEXT("native_defaults_unavailable"); return false; }
        for (TFieldIterator<FProperty> It(NativeClass); It; ++It)
        {
            FProperty* Property = *It;
            if (Property->HasAnyPropertyFlags(CPF_Transient | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient | CPF_Deprecated)) continue;
            // The engine's sole inactive default-root placeholder enables visualization.
            if (bDefaultRootPlaceholder && Property->GetFName() == TEXT("bVisualizeComponent"))
            {
                FBoolProperty* Flag = CastField<FBoolProperty>(Property);
                if (!Flag || !Flag->GetPropertyValue_InContainer(Object)) { Error = TEXT("invalid_placeholder_visualization"); return false; }
                continue;
            }
            for (int32 ArrayIndex = 0; ArrayIndex < Property->ArrayDim; ++ArrayIndex)
            {
                if (!Property->Identical_InContainer(Object, Defaults, ArrayIndex, PPF_DeepComparison))
                { Error = TEXT("non_default_property:") + NativeClass->GetName() + TEXT(".") + Property->GetName(); return false; }
            }
        }
        return true;
    }
    bool StandaloneExportRoots(FString& Error) const
    {
        UPackage* FixturePackage = Blueprint->GetOutermost();
        UMetaData* FixtureMetadata = FixturePackage->GetMetaData();
        if (!IsValid(FixtureMetadata) || FixtureMetadata->GetOuter() != FixturePackage
            || FixtureMetadata->GetClass() != UMetaData::StaticClass())
        { Error = TEXT("invalid_fixture_metadata"); return false; }
        // SavePackage scans nested package objects too. Only these exact roots are allowed.
        for (TObjectIterator<UObject> It; It; ++It)
        {
            if (It->GetOutermost() == FixturePackage && It->HasAnyFlags(RF_Standalone)
                && *It != Blueprint && *It != FixtureMetadata)
            { Error = TEXT("unexpected_standalone_export_root:") + It->GetPathName(); return false; }
        }
        return true;
    }
    bool Components(FString& Error)
    {
        if (!IsValid(Blueprint) || Blueprint->GetClass() != UBlueprint::StaticClass() || Blueprint->GetPathName() != ObjectPath
            || Blueprint->GetOutermost()->GetName() != PackageName || Blueprint->ParentClass != AActor::StaticClass()
            || Blueprint->BlueprintType != BPTYPE_Normal || Blueprint->bBeingCompiled || Blueprint->Status != BS_UpToDate
            || !IsValid(Blueprint->GeneratedClass) || Blueprint->GeneratedClass->GetClass() != UBlueprintGeneratedClass::StaticClass()
            || Blueprint->GeneratedClass->ClassGeneratedBy != Blueprint || Blueprint->GeneratedClass->GetSuperClass() != AActor::StaticClass()
            || Blueprint->GeneratedClass->GetPathName() != ObjectPath + TEXT("_C")
            || Blueprint->NewVariables.Num() || Blueprint->ImplementedInterfaces.Num() || Blueprint->Timelines.Num()
            || Blueprint->ComponentTemplates.Num() || Blueprint->ComponentClassOverrides.Num() || Blueprint->InheritableComponentHandler
            || !Blueprint->BlueprintDisplayName.IsEmpty() || !Blueprint->BlueprintDescription.IsEmpty()
            || !Blueprint->BlueprintNamespace.IsEmpty() || !Blueprint->BlueprintCategory.IsEmpty() || Blueprint->HideCategories.Num()
            || Blueprint->Breakpoints.Num() || Blueprint->WatchedPins.Num())
        { Error = TEXT("blueprint_identity_or_unexpected_authored_content"); return false; }
        FString Current;
        TArray<TSharedPtr<FJsonValue>> Summary;
        if (!Graphs(Current, Summary, Phase == TEXT("verify") ? TEXT("graph-verify.json") : TEXT("graph-save.json")) || Current != BaselineSignature)
        { Error = TEXT("baseline_graph_changed"); return false; }
        USimpleConstructionScript* SCS = Blueprint->SimpleConstructionScript;
        UBlueprintGeneratedClass* Class = CastChecked<UBlueprintGeneratedClass>(Blueprint->GeneratedClass);
        if (!IsValid(SCS) || SCS->GetClass() != USimpleConstructionScript::StaticClass() || SCS->GetOuter() != Class
            || SCS->GetBlueprint() != Blueprint || Class->SimpleConstructionScript != SCS)
        { Error = TEXT("invalid_scs_owner"); return false; }
        const TMap<FName, FString>* SCSMetadata = UMetaData::GetMapForObject(SCS);
        if (SCSMetadata && SCSMetadata->Num()) { Error = TEXT("unexpected_scs_metadata"); return false; }
        // Read the stored array directly: GetAllNodes() can rebuild an empty cache.
        FArrayProperty* AllProperty = FindFProperty<FArrayProperty>(USimpleConstructionScript::StaticClass(), TEXT("AllNodes"));
        FObjectPropertyBase* Inner = AllProperty ? CastField<FObjectPropertyBase>(AllProperty->Inner) : nullptr;
        if (!Inner) { Error = TEXT("all_nodes_property_unavailable"); return false; }
        FScriptArrayHelper All(AllProperty, AllProperty->ContainerPtrToValuePtr<void>(SCS));
        const TArray<USCS_Node*>& Roots = SCS->GetRootNodes();
        if (All.Num() != 2 || Roots.Num() != 1 || !IsValid(Roots[0]) || Roots[0]->ChildNodes.Num() != 1)
        { Error = TEXT("unexpected_scs_membership"); return false; }
        USCS_Node* Nodes[] = { Roots[0], Roots[0]->ChildNodes[0] };
        UClass* Classes[] = { USceneComponent::StaticClass(), UStaticMeshComponent::StaticClass() };
        const FName Names[] = { TEXT("ProbeScene"), TEXT("ProbeMesh") };
        TArray<FString> Guids;
        for (int32 Index = 0; Index != 2; ++Index)
        {
            USCS_Node* Node = Nodes[Index];
            UActorComponent* Template = IsValid(Node) ? Node->ComponentTemplate : nullptr;
            if (!IsValid(Node) || Node->GetClass() != USCS_Node::StaticClass() || Node->GetOuter() != SCS
                || Node->GetVariableName() != Names[Index] || !Node->VariableGuid.IsValid()
                || Inner->GetObjectPropertyValue(All.GetRawPtr(Index)) != Node
                || Node->ComponentClass != Classes[Index] || !IsValid(Template) || Template->GetClass() != Classes[Index]
                || Template->GetOuter() != Class || Template->GetFName() != FName(*(Names[Index].ToString() + USimpleConstructionScript::ComponentTemplateNameSuffix))
                || !Node->AttachToName.IsNone() || !Node->ParentComponentOrVariableName.IsNone()
                || !Node->ParentComponentOwnerClassName.IsNone() || Node->bIsParentComponentNative || Node->MetaDataArray.Num()
                || Node->CategoryName.ToString() != TEXT("Default") || (Index == 1 && Node->ChildNodes.Num()))
            { Error = TEXT("invalid_fixed_component"); return false; }
            const TMap<FName, FString>* NodeMetadata = UMetaData::GetMapForObject(Node);
            const TMap<FName, FString>* TemplateMetadata = UMetaData::GetMapForObject(Template);
            if ((NodeMetadata && NodeMetadata->Num()) || (TemplateMetadata && TemplateMetadata->Num()))
            { Error = TEXT("unexpected_component_metadata"); return false; }
            if (!NativeDefaults(Template, Classes[Index], Error)) return false;
            Guids.Add(Node->VariableGuid.ToString(EGuidFormats::Digits).ToLower());
        }
        if (Guids[0] == Guids[1] || (ComponentGuids.Num() && ComponentGuids != Guids))
        { Error = TEXT("component_guid_mismatch"); return false; }
        USCS_Node* Placeholder = SCS->GetDefaultSceneRootNode();
        if (Placeholder && (!IsValid(Placeholder) || Placeholder == Nodes[0] || Placeholder == Nodes[1]
            || Placeholder->GetClass() != USCS_Node::StaticClass() || Placeholder->GetOuter() != SCS
            || Placeholder->GetVariableName() != USceneComponent::GetDefaultSceneRootVariableName()
            || Placeholder->ComponentClass != USceneComponent::StaticClass() || Placeholder->ChildNodes.Num()
            || !Placeholder->VariableGuid.IsValid() || Placeholder->MetaDataArray.Num()
            || !Placeholder->AttachToName.IsNone() || !Placeholder->ParentComponentOrVariableName.IsNone()
            || !Placeholder->ParentComponentOwnerClassName.IsNone() || Placeholder->bIsParentComponentNative
            || !IsValid(Placeholder->ComponentTemplate) || Placeholder->ComponentTemplate->GetClass() != USceneComponent::StaticClass()
            || Placeholder->ComponentTemplate->GetOuter() != Class
            || Placeholder->ComponentTemplate->GetFName() != FName(*(USceneComponent::GetDefaultSceneRootVariableName().ToString() + USimpleConstructionScript::ComponentTemplateNameSuffix))))
        { Error = TEXT("invalid_default_root_placeholder"); return false; }
        if (Placeholder)
        {
            const TMap<FName, FString>* NodeMetadata = UMetaData::GetMapForObject(Placeholder);
            const TMap<FName, FString>* TemplateMetadata = UMetaData::GetMapForObject(Placeholder->ComponentTemplate);
            if (Placeholder->VariableGuid == Nodes[0]->VariableGuid || Placeholder->VariableGuid == Nodes[1]->VariableGuid
                || (NodeMetadata && NodeMetadata->Num()) || (TemplateMetadata && TemplateMetadata->Num()))
            { Error = TEXT("unexpected_placeholder_metadata_or_guid"); return false; }
            if (!NativeDefaults(Placeholder->ComponentTemplate, USceneComponent::StaticClass(), Error, true)) return false;
        }
        UObject* CDO = Class->GetDefaultObject(false);
        if (!NativeDefaults(CDO, AActor::StaticClass(), Error)) return false;
        AActor* ActorCDO = CastChecked<AActor>(CDO);
        if (ActorCDO->GetRootComponent()) { Error = TEXT("unexpected_cdo_root"); return false; }
        // Census both reachable and unreachable authored nodes/templates. Compiler-generated
        // class/CDO internals are not a general object-graph proof; only this fixed fixture is allowed.
        if (!StandaloneExportRoots(Error)) return false;
        for (TObjectIterator<UObject> It; It; ++It)
        {
            if (It->IsIn(SCS) && It->IsA<USCS_Node>() && *It != Nodes[0] && *It != Nodes[1] && *It != Placeholder)
            { Error = TEXT("unexpected_scs_node"); return false; }
            if (It->GetOuter() == Class && It->IsA<UActorComponent>() && *It != Nodes[0]->ComponentTemplate
                && *It != Nodes[1]->ComponentTemplate && (!Placeholder || *It != Placeholder->ComponentTemplate))
            { Error = TEXT("unexpected_component_template"); return false; }
            if (It->GetOuter() == Blueprint->GetOutermost() && It->IsAsset() && *It != Blueprint
                && *It != Class && *It != Blueprint->SkeletonGeneratedClass)
            { Error = TEXT("unexpected_top_level_asset"); return false; }
        }
        ComponentGuids = Guids;
        return true;
    }
    bool Tick(float)
    {
        if (!IsInGameThread()) return true;
        if (Phase == TEXT("setup") && !bSaveConsumed && IFileManager::Get().FileExists(*File(TEXT("save.request.json"))))
        {
            bSaveConsumed = true; // Every observed request has one terminal outcome. Never replay.
            FString Error;
            bool bAttempted = false, bSuccess = false;
            TSharedPtr<FJsonObject> Request;
            if (!Identity() || !ReadControl(File(TEXT("save.request.json")), TEXT("ue427-component-persistence-save-v1"), { TEXT("run_id"), TEXT("session") }, Request)
                || !TextEquals(Request, TEXT("run_id"), Run) || !TextEquals(Request, TEXT("session"), Session)) Error = TEXT("invalid_save_request");
            else if (IFileManager::Get().FileExists(*File(TEXT("save.processing.json"))) || IFileManager::Get().FileExists(*File(TEXT("save-result.json")))) Error = TEXT("save_already_claimed");
            else if (IsGarbageCollecting() || GIsSavingPackage || IsLoading() || (GEditor && GEditor->PlayWorld)) Error = TEXT("editor_busy");
            else if (!Components(Error)) {}
            else if (IFileManager::Get().FileExists(*Filename)) Error = TEXT("target_already_exists");
            else if (!IFileManager::Get().Move(*File(TEXT("save.processing.json")), *File(TEXT("save.request.json")), false, false, false, true)) Error = TEXT("claim_failed");
            else if (!IFileManager::Get().MakeDirectory(*FPaths::GetPath(Filename), true) || !SafeAncestors(Filename)) Error = TEXT("target_directory_invalid");
            else if (IFileManager::Get().FileExists(*Filename) || !Identity()) Error = TEXT("target_changed_before_save");
            else
            {
                bAttempted = true;
                bSuccess = UPackage::SavePackage(Blueprint->GetOutermost(), Blueprint, RF_Standalone, *Filename,
                    GError, nullptr, false, true, SAVE_None, nullptr, FDateTime::MinValue(), false);
                if (!bSuccess) Error = TEXT("save_failed");
            }
            const TSharedRef<FJsonObject> Result = Message(TEXT("ue427-component-persistence-saved-v1"));
            Result->SetStringField(TEXT("session"), Session);
            Result->SetBoolField(TEXT("completed"), true);
            Result->SetBoolField(TEXT("attempted"), bAttempted);
            Result->SetBoolField(TEXT("success"), bSuccess);
            Result->SetBoolField(TEXT("may_have_modified"), bAttempted);
            Result->SetStringField(TEXT("error"), Error);
            Result->SetBoolField(TEXT("native_verified"), bSuccess);
            Result->SetStringField(TEXT("baseline_graph_signature"), BaselineSignature);
            TArray<TSharedPtr<FJsonValue>> GuidValues;
            for (const FString& Guid : ComponentGuids) GuidValues.Add(MakeShared<FJsonValueString>(Guid));
            Result->SetArrayField(TEXT("component_guids"), GuidValues);
            const bool bPublished = Publish(File(TEXT("save-result.json")), Result);
            bReadyForExit = bSuccess && bPublished;
            if (!bReadyForExit) UE_LOG(LogTemp, Error, TEXT("Persistence probe save stopped: %s published=%d"), *Error, bPublished);
        }
        if (bReadyForExit && IFileManager::Get().FileExists(*File(TEXT("exit.request.json"))))
        {
            TSharedPtr<FJsonObject> Exit;
            if (!Identity() || !ReadControl(File(TEXT("exit.request.json")), TEXT("ue427-component-persistence-exit-v1"), { TEXT("run_id"), TEXT("session"), TEXT("phase") }, Exit)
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
    const bool bRun = FParse::Value(FCommandLine::Get(), TEXT("DSHComponentPersistenceProbe="), Run);
    const bool bPhase = FParse::Value(FCommandLine::Get(), TEXT("DSHComponentPersistencePhase="), Phase);
    const bool bAnyProbeArgument = FCString::Strifind(FCommandLine::Get(), TEXT("DSHComponentPersistenceProbe"))
        || FCString::Strifind(FCommandLine::Get(), TEXT("DSHComponentPersistencePhase"));
    if (!bRun && !bPhase && !bAnyProbeArgument)
    { Test.AddInfo(TEXT("Persistence fixture unarmed/skipped; no fixture objects or files created.")); return true; }
    FGuid Id;
    if (!bRun || !bPhase || !FGuid::ParseExact(Run, EGuidFormats::Digits, Id) || !Id.IsValid()
        || Id.ToString().ToLower() != Run || Phase != ExpectedPhase || ActiveProbe.IsValid())
    { Test.AddError(TEXT("Invalid persistence probe gate or duplicate stage")); return false; }
    TSharedPtr<FProbe> Probe = MakeShared<FProbe>();
    Probe->Run = Run; Probe->Phase = Phase;
    Probe->Project = FullPath(FPaths::GetProjectFilePath());
    Probe->Directory = FullPath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("DSHComponentPersistence"), Run));
    Probe->PackageName = TEXT("/Game/BridgeComponentPersistence_") + Run + TEXT("/BP_Probe");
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
    if (!Probe->Identity() || FPaths::GetCleanFilename(Probe->Project) != TEXT("ComponentBridgeProbe.uproject")
        || FPaths::GetCleanFilename(ProjectRoot) != TEXT("component-persistence-") + Run
        || !Probe->Filename.StartsWith(ContentRoot, ESearchCase::IgnoreCase)
        || !SafeAncestors(FPaths::ProjectContentDir()) || !SafeAncestors(FPaths::ProjectSavedDir())
        || !ReadControl(Probe->File(TEXT("manifest.json")), TEXT("ue427-component-persistence-project-v1"), { TEXT("run_id"), TEXT("project") }, Manifest)
        || !TextEquals(Manifest, TEXT("run_id"), Run) || !Manifest->TryGetStringField(TEXT("project"), ManifestProject)
        || !ManifestProject.Equals(Probe->Project, ESearchCase::IgnoreCase))
    { Test.AddError(TEXT("Persistence project/manifest/path/session mismatch")); return false; }
    if (FindPackage(nullptr, *Probe->PackageName) || FindObject<UObject>(nullptr, *Probe->ObjectPath))
    { Test.AddError(TEXT("Persistence target already resident before stage")); return false; }
    FString Error;
    if (Phase == TEXT("setup"))
    {
        if (IFileManager::Get().FileExists(*Probe->Filename) || IFileManager::Get().FileExists(*Probe->File(TEXT("save.processing.json")))
            || IFileManager::Get().FileExists(*Probe->File(TEXT("save-result.json"))))
        { Test.AddError(TEXT("Persistence setup target/evidence already exists")); return false; }
        UPackage* Package = CreatePackage(*Probe->PackageName);
        Probe->Blueprint = FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(), Package, TEXT("BP_Probe"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("ComponentPersistenceProbe"));
        if (!Probe->Blueprint || !Probe->Blueprint->SimpleConstructionScript) { Test.AddError(TEXT("CreateActorBlueprint failed")); return false; }
        Probe->Blueprint->AddToRoot();
        FKismetEditorUtilities::CompileBlueprint(Probe->Blueprint);
        if (!Probe->Graphs(Probe->BaselineSignature, Probe->BaselineGraphs, TEXT("graph-setup.json")) || IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Cannot capture actual graph baseline")); return false; }
    }
    else
    {
        TSharedPtr<FJsonObject> Saved, Setup;
        bool Completed = false, Attempted = false, Success = false, Modified = false, Verified = false;
        bool SetupCompleted = false, SetupVerified = true;
        double SetupPid = 0;
        const TArray<TSharedPtr<FJsonValue>>* SetupGraphs = nullptr;
        FString SavedSession, SavedError, SetupWorld;
        if (!ReadControl(Probe->File(TEXT("save-result.json")), TEXT("ue427-component-persistence-saved-v1"),
            { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("attempted"), TEXT("success"), TEXT("may_have_modified"), TEXT("error"), TEXT("native_verified"), TEXT("baseline_graph_signature"), TEXT("component_guids") }, Saved)
            || !TextEquals(Saved, TEXT("run_id"), Run)
            || !Saved->TryGetBoolField(TEXT("completed"), Completed) || !Completed || !Saved->TryGetBoolField(TEXT("attempted"), Attempted) || !Attempted
            || !Saved->TryGetBoolField(TEXT("success"), Success) || !Success || !Saved->TryGetBoolField(TEXT("may_have_modified"), Modified) || !Modified
            || !Saved->TryGetBoolField(TEXT("native_verified"), Verified) || !Verified
            || !Saved->TryGetStringField(TEXT("session"), SavedSession) || SavedSession.IsEmpty() || SavedSession == Probe->Session
            || !Saved->TryGetStringField(TEXT("error"), SavedError) || !SavedError.IsEmpty()
            || !Saved->TryGetStringField(TEXT("baseline_graph_signature"), Probe->BaselineSignature) || Probe->BaselineSignature.IsEmpty()
            || !ReadControl(Probe->File(TEXT("setup-ready.json")), TEXT("ue427-component-persistence-setup-v1"),
                { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("package"), TEXT("pid"), TEXT("editor_world_package"), TEXT("baseline_graphs"), TEXT("baseline_graph_signature"), TEXT("native_verified") }, Setup)
            || !TextEquals(Setup, TEXT("run_id"), Run) || !TextEquals(Setup, TEXT("session"), SavedSession)
            || !TextEquals(Setup, TEXT("package"), Probe->PackageName) || !TextEquals(Setup, TEXT("baseline_graph_signature"), Probe->BaselineSignature)
            || !Setup->TryGetBoolField(TEXT("completed"), SetupCompleted) || !SetupCompleted
            || !Setup->TryGetBoolField(TEXT("native_verified"), SetupVerified) || SetupVerified
            || !Setup->TryGetNumberField(TEXT("pid"), SetupPid) || SetupPid <= 0 || SetupPid > MAX_uint32 || SetupPid != static_cast<uint32>(SetupPid)
            || !Setup->TryGetStringField(TEXT("editor_world_package"), SetupWorld) || SetupWorld.IsEmpty()
            || !Setup->TryGetArrayField(TEXT("baseline_graphs"), SetupGraphs)
            || !IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Missing or invalid prior successful component save evidence")); return false; }
        const TArray<TSharedPtr<FJsonValue>>* SavedGuids = nullptr;
        if (!Saved->TryGetArrayField(TEXT("component_guids"), SavedGuids) || SavedGuids->Num() != 2)
        { Test.AddError(TEXT("Missing fixed component GUID evidence")); return false; }
        for (const TSharedPtr<FJsonValue>& Value : *SavedGuids)
        {
            FString Text; FGuid Guid;
            if (!Value.IsValid() || !Value->TryGetString(Text) || !FGuid::ParseExact(Text, EGuidFormats::Digits, Guid)
                || !Guid.IsValid() || Guid.ToString(EGuidFormats::Digits).ToLower() != Text)
            { Test.AddError(TEXT("Invalid fixed component GUID evidence")); return false; }
            Probe->ComponentGuids.Add(Text);
        }
        UPackage* Package = LoadPackage(nullptr, *Probe->PackageName, LOAD_None);
        Probe->Blueprint = Package ? FindObject<UBlueprint>(Package, TEXT("BP_Probe")) : nullptr;
        if (!Probe->Blueprint) { Test.AddError(TEXT("Fresh LoadPackage failed")); return false; }
        Probe->Blueprint->AddToRoot();
        if (!Probe->Components(Error)) { Test.AddError(TEXT("Fresh loaded components mismatch: ") + Error); return false; }
        FString Current;
        if (!Probe->Graphs(Current, Probe->BaselineGraphs)) { Test.AddError(TEXT("Fresh graph capture failed")); return false; }
        FString ExpectedSummary, ActualSummary;
        const TSharedRef<FJsonObject> ExpectedGraphs = MakeShared<FJsonObject>();
        const TSharedRef<FJsonObject> ActualGraphs = MakeShared<FJsonObject>();
        ExpectedGraphs->SetArrayField(TEXT("graphs"), *SetupGraphs);
        ActualGraphs->SetArrayField(TEXT("graphs"), Probe->BaselineGraphs);
        if (!FJsonSerializer::Serialize(ExpectedGraphs, TJsonWriterFactory<>::Create(&ExpectedSummary))
            || !FJsonSerializer::Serialize(ActualGraphs, TJsonWriterFactory<>::Create(&ActualSummary)) || ExpectedSummary != ActualSummary)
        { Test.AddError(TEXT("Fresh baseline graph summary mismatch")); return false; }
        Probe->bReadyForExit = true;
    }
    const TSharedRef<FJsonObject> Ready = Probe->Message(Phase == TEXT("setup") ? TEXT("ue427-component-persistence-setup-v1") : TEXT("ue427-component-persistence-verify-v1"));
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
    Ready->SetStringField(TEXT("session"), Probe->Session);
    Ready->SetArrayField(TEXT("baseline_graphs"), Probe->BaselineGraphs);
    Ready->SetStringField(TEXT("baseline_graph_signature"), Probe->BaselineSignature);
    Ready->SetBoolField(TEXT("native_verified"), Phase == TEXT("verify"));
    if (!Publish(Probe->File(Phase == TEXT("setup") ? TEXT("setup-ready.json") : TEXT("verify-ready.json")), Ready))
    { Test.AddError(TEXT("Ready publication failed")); return false; }
    ActiveProbe = Probe;
    FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateLambda([Probe](float Delta) { return Probe->Tick(Delta); }), 0.1f);
    return true;
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FComponentPersistenceSetupTest, "UE427EditorBridge.ComponentPersistence.Setup", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FComponentPersistenceSetupTest::RunTest(const FString&) { return ComponentPersistenceProbe::RunProbe(*this, TEXT("setup")); }
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FComponentPersistenceVerifyTest, "UE427EditorBridge.ComponentPersistence.Verify", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FComponentPersistenceVerifyTest::RunTest(const FString&) { return ComponentPersistenceProbe::RunProbe(*this, TEXT("verify")); }

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FComponentPersistenceNativeDefaultsTest, "UE427EditorBridge.ComponentPersistence.NativeDefaults", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FComponentPersistenceNativeDefaultsTest::RunTest(const FString&)
{
    // Ordinary automation reaches the real save validator without opt-in, a package,
    // an Actor instance, or a save. ArrayDim > 1 is not covered by this fixture.
    ComponentPersistenceProbe::FProbe Probe;
    USceneComponent* Scene = NewObject<USceneComponent>(GetTransientPackage(), NAME_None,
        RF_Transient | RF_ArchetypeObject | RF_Transactional);
    if (!TestNotNull(TEXT("transient scene template"), Scene)) return false;
    FString Error;
    TestTrue(TEXT("fresh scene matches native defaults"), Probe.NativeDefaults(Scene, USceneComponent::StaticClass(), Error));
    TestTrue(TEXT("fresh scene has no mismatch"), Error.IsEmpty());

    Scene->SetRelativeLocation_Direct(FVector(17.0f, 0.0f, 0.0f));
    Error.Reset();
    TestFalse(TEXT("changed scene default is rejected"), Probe.NativeDefaults(Scene, USceneComponent::StaticClass(), Error));
    TestEqual(TEXT("precise changed property"), Error, FString(TEXT("non_default_property:SceneComponent.RelativeLocation")));

    Scene->SetRelativeLocation_Direct(FVector::ZeroVector);
    Error.Reset();
    TestTrue(TEXT("restored scene matches native defaults"), Probe.NativeDefaults(Scene, USceneComponent::StaticClass(), Error));
    TestTrue(TEXT("restored scene has no mismatch"), Error.IsEmpty());
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FComponentPersistenceExportRootsTest, "UE427EditorBridge.ComponentPersistence.StandaloneExportRoots", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FComponentPersistenceExportRootsTest::RunTest(const FString&)
{
    // Exercise the same export-root gate as Components, without compiling or saving.
    const FString PackageName = TEXT("/Temp/ComponentExportRoots_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    UPackage* Package = CreatePackage(*PackageName);
    Package->SetFlags(RF_Transient);
    ComponentPersistenceProbe::FProbe Probe;
    Probe.Blueprint = NewObject<UBlueprint>(Package, TEXT("AllowedBlueprint"), RF_Transient | RF_Standalone);
    UMetaData* Metadata = Package->GetMetaData();
    FString Error;
    TestTrue(TEXT("exact blueprint and metadata roots accepted"), Probe.StandaloneExportRoots(Error));
    TestTrue(TEXT("valid roots have no mismatch"), Error.IsEmpty());

    UBlueprint* ExtraBlueprint = NewObject<UBlueprint>(Package, TEXT("ExtraBlueprint"), RF_Transient | RF_Standalone);
    Error.Reset();
    TestFalse(TEXT("same-class extra blueprint rejected"), Probe.StandaloneExportRoots(Error));
    TestEqual(TEXT("extra blueprint identity reported"), Error,
        FString(TEXT("unexpected_standalone_export_root:")) + ExtraBlueprint->GetPathName());
    ExtraBlueprint->ClearFlags(RF_Standalone);
    Error.Reset();
    TestTrue(TEXT("blueprint root restoration accepted"), Probe.StandaloneExportRoots(Error));
    TestTrue(TEXT("blueprint restoration has no mismatch"), Error.IsEmpty());

    UMetaData* ExtraMetadata = NewObject<UMetaData>(Package, TEXT("ExtraMetadata"), RF_Transient | RF_Standalone);
    Error.Reset();
    TestFalse(TEXT("same-class extra metadata rejected"), Probe.StandaloneExportRoots(Error));
    TestEqual(TEXT("extra metadata identity reported"), Error,
        FString(TEXT("unexpected_standalone_export_root:")) + ExtraMetadata->GetPathName());
    ExtraMetadata->ClearFlags(RF_Standalone);
    Error.Reset();
    TestTrue(TEXT("metadata root restoration accepted"), Probe.StandaloneExportRoots(Error));
    TestTrue(TEXT("metadata restoration has no mismatch"), Error.IsEmpty());

    ExtraBlueprint->ClearFlags(RF_Standalone);
    ExtraMetadata->ClearFlags(RF_Standalone);
    Probe.Blueprint->ClearFlags(RF_Standalone);
    Metadata->ClearFlags(RF_Standalone);
    Package->ClearFlags(RF_Standalone);
    return true;
}
#endif
