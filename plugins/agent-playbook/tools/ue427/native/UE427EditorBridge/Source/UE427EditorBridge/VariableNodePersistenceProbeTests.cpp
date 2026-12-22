#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Json.h"
#include "K2Node_VariableGet.h"
#include "K2Node_VariableSet.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/World.h"
#include "Engine/BlueprintGeneratedClass.h"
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

namespace VariableNodePersistenceProbe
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

// Only the two already-validated additions have load-order-insensitive pins.
// Clone the raw diagnostic so baseline arrays and raw evidence remain untouched.
bool AddedPinSignature(const FString& Raw, const FString& GetGuid, const FString& SetGuid, FString& Signature)
{
    TSharedPtr<FJsonObject> Root;
    if (GetGuid == SetGuid || !FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Raw), Root) || !Root.IsValid()) return false;
    int32 Matched = 0;
    TSet<FString> SeenNodes;
    for (const TSharedPtr<FJsonValue>& GraphValue : Root->GetArrayField(TEXT("graphs")))
    {
        for (const TSharedPtr<FJsonValue>& NodeValue : GraphValue->AsObject()->GetArrayField(TEXT("nodes")))
        {
            const TSharedPtr<FJsonObject> Node = NodeValue->AsObject();
            const FString Guid = Node->GetObjectField(TEXT("node"))->GetStringField(TEXT("guid"));
            if (Guid != GetGuid && Guid != SetGuid) continue;
            if (SeenNodes.Contains(Guid)) return false;
            SeenNodes.Add(Guid); ++Matched;
            TArray<TSharedPtr<FJsonValue>> Pins = Node->GetArrayField(TEXT("pins"));
            TSet<FString> Names;
            for (const TSharedPtr<FJsonValue>& Pin : Pins)
            {
                const FString Name = Pin->AsObject()->GetStringField(TEXT("name"));
                if (Name.IsEmpty() || Names.Contains(Name)) return false;
                Names.Add(Name);
            }
            Pins.Sort([](const TSharedPtr<FJsonValue>& A, const TSharedPtr<FJsonValue>& B)
            { return A->AsObject()->GetStringField(TEXT("name")) < B->AsObject()->GetStringField(TEXT("name")); });
            Node->SetArrayField(TEXT("pins"), Pins);
        }
    }
    if (Matched != 2) return false;
    FString Semantic;
    if (!FJsonSerializer::Serialize(Root.ToSharedRef(), TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Semantic))) return false;
    FTCHARToUTF8 Bytes(*Semantic);
    uint8 Digest[20];
    FSHA1::HashBuffer(Bytes.Get(), Bytes.Length(), Digest);
    Signature = BytesToHex(Digest, UE_ARRAY_COUNT(Digest)).ToLower();
    return true;
}

struct FProbe
{
    FString Run, Phase, Project, Directory, PackageName, ObjectPath, Filename, Session;
    UBlueprint* Blueprint = nullptr;
    FString BaselineSignature, FinalSignature, VariableGuid, GetGuid, SetGuid;
    TArray<TSharedPtr<FJsonValue>> BaselineGraphs;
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
    bool Graphs(FString& Signature, TArray<TSharedPtr<FJsonValue>>& Summary, const UEdGraphNode* ExcludedGet = nullptr, const UEdGraphNode* ExcludedSet = nullptr, FString* OutCanonical = nullptr) const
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
                if (Node == ExcludedGet || Node == ExcludedSet) continue;
                const TSharedRef<FJsonObject> N = MakeShared<FJsonObject>();
                N->SetStringField(TEXT("class"), Node->GetClass()->GetPathName());
                N->SetStringField(TEXT("guid"), Node->NodeGuid.ToString(EGuidFormats::Digits).ToLower());
                Nodes.Add(MakeShared<FJsonValueObject>(N));
                const TSharedRef<FJsonObject> D = MakeShared<FJsonObject>();
                D->SetObjectField(TEXT("node"), N);
                D->SetStringField(TEXT("path"), Node->GetPathName());
                D->SetNumberField(TEXT("x"), Node->NodePosX);
                D->SetNumberField(TEXT("y"), Node->NodePosY);
                if (const UK2Node_Variable* Variable = Cast<UK2Node_Variable>(Node))
                {
                    const FMemberReference& Ref = Variable->VariableReference;
                    D->SetStringField(TEXT("variable_name"), Ref.GetMemberName().ToString());
                    D->SetStringField(TEXT("variable_guid"), Ref.GetMemberGuid().ToString(EGuidFormats::Digits).ToLower());
                    D->SetBoolField(TEXT("self"), Ref.IsSelfContext());
                    D->SetStringField(TEXT("scope"), Ref.GetMemberScopeName());
                    D->SetStringField(TEXT("parent_class"), GetPathNameSafe(Ref.GetMemberParentClass()));
                    D->SetStringField(TEXT("parent_package"), GetPathNameSafe(Ref.GetMemberParentPackage()));
                }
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
                    P->SetStringField(TEXT("member_parent"), GetPathNameSafe(Pin->PinType.PinSubCategoryMemberReference.MemberParent));
                    P->SetStringField(TEXT("member_name"), Pin->PinType.PinSubCategoryMemberReference.MemberName.ToString());
                    P->SetStringField(TEXT("member_guid"), Pin->PinType.PinSubCategoryMemberReference.MemberGuid.ToString());
                    P->SetNumberField(TEXT("container"), static_cast<int32>(Pin->PinType.ContainerType));
                    P->SetBoolField(TEXT("reference"), Pin->PinType.bIsReference);
                    P->SetBoolField(TEXT("const"), Pin->PinType.bIsConst);
                    P->SetBoolField(TEXT("weak"), Pin->PinType.bIsWeakPointer);
                    P->SetBoolField(TEXT("wrapper"), Pin->PinType.bIsUObjectWrapper);
                    P->SetStringField(TEXT("value_category"), Pin->PinType.PinValueType.TerminalCategory.ToString());
                    P->SetStringField(TEXT("value_subcategory"), Pin->PinType.PinValueType.TerminalSubCategory.ToString());
                    P->SetStringField(TEXT("value_object"), GetPathNameSafe(Pin->PinType.PinValueType.TerminalSubCategoryObject.Get()));
                    P->SetBoolField(TEXT("value_const"), Pin->PinType.PinValueType.bTerminalIsConst);
                    P->SetBoolField(TEXT("value_weak"), Pin->PinType.PinValueType.bTerminalIsWeakPointer);
                    P->SetBoolField(TEXT("hidden"), Pin->bHidden);
                    P->SetBoolField(TEXT("orphaned"), Pin->bOrphanedPin);
                    P->SetStringField(TEXT("parent_pin"), Pin->ParentPin ? Pin->ParentPin->PinId.ToString(EGuidFormats::Digits).ToLower() : TEXT(""));
                    TArray<TSharedPtr<FJsonValue>> SubPins;
                    for (UEdGraphPin* Sub : Pin->SubPins)
                    {
                        if (!Sub) return false;
                        SubPins.Add(MakeShared<FJsonValueString>(Sub->PinId.ToString(EGuidFormats::Digits).ToLower()));
                    }
                    P->SetArrayField(TEXT("sub_pins"), SubPins);
                    P->SetStringField(TEXT("autogenerated_default"), Pin->AutogeneratedDefaultValue);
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
            Detail->SetArrayField(TEXT("nodes"), NodeDetails);
            Details.Add(MakeShared<FJsonValueObject>(Detail));
        }
        const TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
        Root->SetArrayField(TEXT("graphs"), Details);
        Root->SetArrayField(TEXT("ubergraphs"), Strings(Blueprint->UbergraphPages));
        Root->SetArrayField(TEXT("functions"), Strings(Blueprint->FunctionGraphs));
        Root->SetArrayField(TEXT("macros"), Strings(Blueprint->MacroGraphs));
        Root->SetArrayField(TEXT("delegates"), Strings(Blueprint->DelegateSignatureGraphs));
        FString Canonical;
        if (!FJsonSerializer::Serialize(Root, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Canonical))) return false;
        FTCHARToUTF8 Bytes(*Canonical);
        uint8 Digest[20];
        FSHA1::HashBuffer(Bytes.Get(), Bytes.Length(), Digest);
        Signature = BytesToHex(Digest, UE_ARRAY_COUNT(Digest)).ToLower();
        if (OutCanonical) *OutCanonical = Canonical;
        return true;
    }
    bool Variables(FString& Error)
    {
        if (!IsValid(Blueprint) || Blueprint->GetClass() != UBlueprint::StaticClass() || Blueprint->GetPathName() != ObjectPath
            || Blueprint->GetOutermost()->GetName() != PackageName || Blueprint->ParentClass != UObject::StaticClass()
            || Blueprint->BlueprintType != BPTYPE_Normal || Blueprint->bBeingCompiled || Blueprint->Status != BS_UpToDate
            || !IsValid(Blueprint->GeneratedClass) || Blueprint->GeneratedClass->GetClass() != UBlueprintGeneratedClass::StaticClass()
            || Blueprint->GeneratedClass->ClassGeneratedBy != Blueprint || Blueprint->GeneratedClass->GetPathName() != ObjectPath + TEXT("_C")
            || Blueprint->NewVariables.Num() != 1 || Blueprint->ImplementedInterfaces.Num())
        { Error = TEXT("blueprint_identity_or_authored_content"); return false; }
        const FBPVariableDescription& Declaration = Blueprint->NewVariables[0];
        FEdGraphPinType IntType; IntType.PinCategory = UEdGraphSchema_K2::PC_Int;
        FIntProperty* Property = FindFProperty<FIntProperty>(Blueprint->GeneratedClass, TEXT("ProbeValue"));
        UObject* CDO = Blueprint->GeneratedClass->GetDefaultObject(false);
        if (Declaration.VarName != TEXT("ProbeValue") || !Declaration.VarGuid.IsValid()
            || Declaration.VarGuid.ToString(EGuidFormats::Digits).ToLower() != VariableGuid
            || Declaration.VarType != IntType || Declaration.VarType.bIsUObjectWrapper || !Declaration.DefaultValue.IsEmpty()
            || !Property || Property->GetOwnerClass() != Blueprint->GeneratedClass || !CDO
            || Property->GetPropertyValue_InContainer(CDO) != 0)
        { Error = TEXT("ProbeValue_declaration_guid_type_default_or_CDO"); return false; }
        UK2Node_VariableGet* Get = nullptr;
        UK2Node_VariableSet* Set = nullptr;
        TSet<FGuid> NodeGuids;
        TArray<UEdGraph*> AllGraphs;
        Blueprint->GetAllGraphs(AllGraphs);
        for (UEdGraph* Graph : AllGraphs)
        {
            if (!Graph) { Error = TEXT("null_graph"); return false; }
            for (UEdGraphNode* Node : Graph->Nodes)
            {
                if (!Node || !Node->NodeGuid.IsValid() || NodeGuids.Contains(Node->NodeGuid))
                { Error = TEXT("invalid_or_duplicate_node_guid"); return false; }
                NodeGuids.Add(Node->NodeGuid);
                if (!Node->IsA<UK2Node_Variable>()) continue;
                if (Graph->GetFName() != TEXT("EventGraph") || !Blueprint->UbergraphPages.Contains(Graph)
                    || Graph->Schema != UEdGraphSchema_K2::StaticClass())
                { Error = TEXT("variable_graph_identity"); return false; }
                if (Node->GetClass() == UK2Node_VariableGet::StaticClass() && !Get) Get = CastChecked<UK2Node_VariableGet>(Node);
                else if (Node->GetClass() == UK2Node_VariableSet::StaticClass() && !Set) Set = CastChecked<UK2Node_VariableSet>(Node);
                else { Error = TEXT("extra_or_wrong_variable_node_class"); return false; }
            }
        }
        if (!Get || !Set) { Error = TEXT("missing_get_or_set"); return false; }
        TSet<FGuid> PinGuids;
        for (UK2Node_Variable* Node : { static_cast<UK2Node_Variable*>(Get), static_cast<UK2Node_Variable*>(Set) })
        {
            const bool bGet = Node == Get;
            const FMemberReference& Ref = Node->VariableReference;
            // No ResolveMember call: it can repair the raw evidence under test.
            if (Ref.GetMemberName() != TEXT("ProbeValue") || Ref.GetMemberGuid() != Declaration.VarGuid
                || !Ref.IsSelfContext() || !Ref.GetMemberScopeName().IsEmpty()
                || Ref.GetMemberParentClass() || Ref.GetMemberParentPackage())
            {
                Error = FString::Printf(TEXT("%s_raw_reference name=%s guid=%s self=%d scope=%s parent_class=%s parent_package=%s"),
                    bGet ? TEXT("get") : TEXT("set"), *Ref.GetMemberName().ToString(), *Ref.GetMemberGuid().ToString(), Ref.IsSelfContext(),
                    *Ref.GetMemberScopeName(), *GetPathNameSafe(Ref.GetMemberParentClass()), *GetPathNameSafe(Ref.GetMemberParentPackage()));
                return false;
            }
            // UE4.27 K2Node_VariableGet::AllocateDefaultPins and VariableSet::AllocateDefaultPins:
            // get has value/self; set has execute/then/value/self/Output_Get. Match by name because
            // VariableSet::ReallocatePinsDuringReconstruction puts Output_Get before self.
            if (Node->NodePosX != (bGet ? 400 : 700) || Node->NodePosY != 200 || Node->Pins.Num() != (bGet ? 2 : 5))
            { Error = FString::Printf(TEXT("%s_position_or_pin_count x=%d y=%d pins=%d"), bGet ? TEXT("get") : TEXT("set"), Node->NodePosX, Node->NodePosY, Node->Pins.Num()); return false; }
            TSet<FName> Names;
            for (UEdGraphPin* Pin : Node->Pins)
            {
                if (!Pin || !Pin->PinId.IsValid() || PinGuids.Contains(Pin->PinId) || Pin->GetOwningNode() != Node || Names.Contains(Pin->PinName))
                { Error = TEXT("invalid_duplicate_pin_identity"); return false; }
                PinGuids.Add(Pin->PinId); Names.Add(Pin->PinName);
                const bool bSelf = Pin->PinName == UEdGraphSchema_K2::PN_Self;
                const bool bValue = Pin->PinName == TEXT("ProbeValue");
                const bool bOutput = !bGet && Pin->PinName == TEXT("Output_Get");
                const bool bExecute = !bGet && Pin->PinName == UEdGraphSchema_K2::PN_Execute;
                const bool bThen = !bGet && Pin->PinName == UEdGraphSchema_K2::PN_Then;
                FEdGraphPinType Expected;
                Expected.PinCategory = bSelf ? UEdGraphSchema_K2::PC_Object : ((bValue || bOutput) ? UEdGraphSchema_K2::PC_Int : UEdGraphSchema_K2::PC_Exec);
                // K2Node_Variable.cpp 138-160: authoritative GeneratedClass, never SKEL.
                if (bSelf) Expected.PinSubCategoryObject = Blueprint->GeneratedClass.Get();
                const EEdGraphPinDirection Direction = (bThen || bOutput || (bGet && bValue)) ? EGPD_Output : EGPD_Input;
                // K2Node_Variable.cpp 100-101 + EdGraphSchema_K2.cpp 4839-4857 apply 0 to ALL int pins, including outputs.
                const FString Default = (bValue || bOutput) ? TEXT("0") : TEXT("");
                if (!(bSelf || bValue || bOutput || bExecute || bThen) || Pin->Direction != Direction || Pin->PinType != Expected
                    || Pin->PinType.bIsUObjectWrapper || Pin->LinkedTo.Num() || Pin->DefaultValue != Default || Pin->AutogeneratedDefaultValue != Default
                    || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty() || Pin->bHidden != bSelf
                    || Pin->ParentPin || Pin->SubPins.Num() || Pin->bOrphanedPin)
                {
                    Error = FString::Printf(TEXT("%s_pin %s direction=%d category=%s subcategory=%s object=%s default='%s' auto='%s' links=%d hidden=%d type_matches=%d"),
                        bGet ? TEXT("get") : TEXT("set"), *Pin->PinName.ToString(), Pin->Direction, *Pin->PinType.PinCategory.ToString(),
                        *Pin->PinType.PinSubCategory.ToString(), *GetPathNameSafe(Pin->PinType.PinSubCategoryObject.Get()),
                        *Pin->DefaultValue, *Pin->AutogeneratedDefaultValue, Pin->LinkedTo.Num(), Pin->bHidden, Pin->PinType == Expected);
                    UE_LOG(LogTemp, Error, TEXT("Variable pin details: member=%s parent=%s guid=%s container=%d ref=%d const=%d weak=%d wrapper=%d default_object=%s text='%s' parent_pin=%d subpins=%d orphan=%d"),
                        *Pin->PinType.PinSubCategoryMemberReference.MemberName.ToString(), *GetPathNameSafe(Pin->PinType.PinSubCategoryMemberReference.MemberParent),
                        *Pin->PinType.PinSubCategoryMemberReference.MemberGuid.ToString(), static_cast<int32>(Pin->PinType.ContainerType),
                        Pin->PinType.bIsReference, Pin->PinType.bIsConst, Pin->PinType.bIsWeakPointer, Pin->PinType.bIsUObjectWrapper,
                        *GetPathNameSafe(Pin->DefaultObject), *Pin->DefaultTextValue.ToString(), Pin->ParentPin != nullptr, Pin->SubPins.Num(), Pin->bOrphanedPin);
                    return false;
                }
            }
        }
        FString Current, Final, Canonical;
        TArray<TSharedPtr<FJsonValue>> Summary, CompleteSummary;
        if (!Graphs(Current, Summary, Get, Set) || Current != BaselineSignature || !Graphs(Final, CompleteSummary, nullptr, nullptr, &Canonical))
        { Error = TEXT("baseline_graph_changed"); return false; }
        // Diagnostic only: exact UTF-8 bytes hashed above. Never read as control input.
        // Keep the control Publish/ReadControl limit at 4096 bytes.
        const FString Diagnostic = File(Phase == TEXT("verify") ? TEXT("graph-verify.json") : TEXT("graph-save.json"));
        if (!SafeAncestors(Diagnostic) || IFileManager::Get().FileExists(*Diagnostic)
            || FTCHARToUTF8(*Canonical).Length() > 1024 * 1024
            || !FFileHelper::SaveStringToFile(Canonical, *Diagnostic, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
        { Error = TEXT("canonical_graph_diagnostic_publication_failed"); return false; }
        const FString CurrentGet = Get->NodeGuid.ToString(EGuidFormats::Digits).ToLower();
        const FString CurrentSet = Set->NodeGuid.ToString(EGuidFormats::Digits).ToLower();
        // final_graph_signature is semantic only for these validated additions' pin order.
        // The independently captured baseline signature and raw diagnostics retain every array order.
        const FString RawSignature = Final;
        if (!AddedPinSignature(Canonical, CurrentGet, CurrentSet, Final))
        { Error = TEXT("added_pin_semantic_signature_failed"); return false; }
        UE_LOG(LogTemp, Display, TEXT("Variable persistence %s raw_graph_signature=%s final_graph_signature=%s"), *Phase, *RawSignature, *Final);
        if (Phase == TEXT("verify") && (Final != FinalSignature || CurrentGet != GetGuid || CurrentSet != SetGuid))
        {
            Error = FString::Printf(TEXT("saved_node_guid_or_complete_signature_changed: signature expected=%s actual=%s get expected=%s actual=%s set expected=%s actual=%s"),
                *FinalSignature, *Final, *GetGuid, *CurrentGet, *SetGuid, *CurrentSet);
            return false;
        }
        FinalSignature = Final; GetGuid = CurrentGet; SetGuid = CurrentSet;
        UPackage* Package = Blueprint->GetOutermost();
        UMetaData* Metadata = Package->GetMetaData();
        if (!Metadata || Metadata->GetClass() != UMetaData::StaticClass() || Metadata->GetOuter() != Package)
        { Error = TEXT("invalid_package_metadata"); return false; }
        for (TObjectIterator<UObject> It; It; ++It)
        {
            if (It->GetOutermost() == Package && It->HasAnyFlags(RF_Standalone) && *It != Blueprint && *It != Metadata)
            { Error = TEXT("unexpected_standalone_export_root:") + It->GetPathName(); return false; }
            if (It->GetOuter() == Package && It->IsAsset() && *It != Blueprint
                && *It != Blueprint->GeneratedClass && *It != Blueprint->SkeletonGeneratedClass)
            { Error = TEXT("unexpected_top_level_asset:") + It->GetPathName(); return false; }
        }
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
            if (!Identity() || !ReadControl(File(TEXT("save.request.json")), TEXT("ue427-variable-node-persistence-save-v1"), { TEXT("run_id"), TEXT("session") }, Request)
                || !TextEquals(Request, TEXT("run_id"), Run) || !TextEquals(Request, TEXT("session"), Session)) Error = TEXT("invalid_save_request");
            else if (IFileManager::Get().FileExists(*File(TEXT("save.processing.json"))) || IFileManager::Get().FileExists(*File(TEXT("save-result.json")))) Error = TEXT("save_already_claimed");
            else if (IsGarbageCollecting() || GIsSavingPackage || IsLoading() || (GEditor && GEditor->PlayWorld)) Error = TEXT("editor_busy");
            else if (!Variables(Error)) {}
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
            const TSharedRef<FJsonObject> Result = Message(TEXT("ue427-variable-node-persistence-saved-v1"));
            Result->SetStringField(TEXT("session"), Session);
            Result->SetBoolField(TEXT("completed"), true);
            Result->SetBoolField(TEXT("attempted"), bAttempted);
            Result->SetBoolField(TEXT("success"), bSuccess);
            Result->SetBoolField(TEXT("may_have_modified"), bAttempted);
            Result->SetStringField(TEXT("error"), Error);
            Result->SetBoolField(TEXT("native_verified"), bSuccess);
            Result->SetStringField(TEXT("baseline_graph_signature"), BaselineSignature);
            Result->SetStringField(TEXT("final_graph_signature"), FinalSignature);
            Result->SetStringField(TEXT("variable_guid"), VariableGuid);
            Result->SetStringField(TEXT("get_node_guid"), GetGuid);
            Result->SetStringField(TEXT("set_node_guid"), SetGuid);
            const bool bPublished = Publish(File(TEXT("save-result.json")), Result);
            bReadyForExit = bSuccess && bPublished;
            if (!bReadyForExit) UE_LOG(LogTemp, Error, TEXT("Persistence probe save stopped: %s published=%d"), *Error, bPublished);
        }
        if (bReadyForExit && IFileManager::Get().FileExists(*File(TEXT("exit.request.json"))))
        {
            TSharedPtr<FJsonObject> Exit;
            if (!Identity() || !ReadControl(File(TEXT("exit.request.json")), TEXT("ue427-variable-node-persistence-exit-v1"), { TEXT("run_id"), TEXT("session"), TEXT("phase") }, Exit)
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
    const bool bRun = FParse::Value(FCommandLine::Get(), TEXT("DSHVariableNodePersistenceProbe="), Run);
    const bool bPhase = FParse::Value(FCommandLine::Get(), TEXT("DSHVariableNodePersistencePhase="), Phase);
    const bool bAnyProbeArgument = FCString::Strifind(FCommandLine::Get(), TEXT("DSHVariableNodePersistenceProbe"))
        || FCString::Strifind(FCommandLine::Get(), TEXT("DSHVariableNodePersistencePhase"));
    if (!bRun && !bPhase && !bAnyProbeArgument)
    { Test.AddInfo(TEXT("Persistence fixture unarmed/skipped; no fixture objects or files created.")); return true; }
    FGuid Id;
    if (!bRun || !bPhase || !FGuid::ParseExact(Run, EGuidFormats::Digits, Id) || !Id.IsValid()
        || Id.ToString().ToLower() != Run || Phase != ExpectedPhase || ActiveProbe.IsValid())
    { Test.AddError(TEXT("Invalid persistence probe gate or duplicate stage")); return false; }
    TSharedPtr<FProbe> Probe = MakeShared<FProbe>();
    Probe->Run = Run; Probe->Phase = Phase;
    Probe->Project = FullPath(FPaths::GetProjectFilePath());
    Probe->Directory = FullPath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("DSHVariableNodePersistence"), Run));
    Probe->PackageName = TEXT("/Game/BridgeVariableNodePersistence_") + Run + TEXT("/BP_Probe");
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
    if (!Probe->Identity() || FPaths::GetCleanFilename(Probe->Project) != TEXT("VariableNodeBridgeProbe.uproject")
        || FPaths::GetCleanFilename(ProjectRoot) != TEXT("variable-node-persistence-") + Run
        || !Probe->Filename.StartsWith(ContentRoot, ESearchCase::IgnoreCase)
        || !SafeAncestors(FPaths::ProjectContentDir()) || !SafeAncestors(FPaths::ProjectSavedDir())
        || !ReadControl(Probe->File(TEXT("manifest.json")), TEXT("ue427-variable-node-persistence-project-v1"), { TEXT("run_id"), TEXT("project") }, Manifest)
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
        Probe->Blueprint = Cast<UBlueprint>(FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_Probe"), BPTYPE_Normal,
            UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("VariableNodePersistenceProbe")));
        if (!Probe->Blueprint) { Test.AddError(TEXT("CreateBlueprint failed")); return false; }
        Probe->Blueprint->AddToRoot();
        FEdGraphPinType Type; Type.PinCategory = UEdGraphSchema_K2::PC_Int;
        if (Probe->Blueprint->NewVariables.Num() || !FBlueprintEditorUtils::AddMemberVariable(Probe->Blueprint, TEXT("ProbeValue"), Type, TEXT("0")))
        { Test.AddError(TEXT("Add fixed ProbeValue failed")); return false; }
        FKismetEditorUtilities::CompileBlueprint(Probe->Blueprint);
        // KismetCompiler.cpp CreateClassVariables: Full compile transfers the pending default
        // into the real CDO and clears FBPVariableDescription::DefaultValue (lines 776-784).
        FIntProperty* Property = FindFProperty<FIntProperty>(Probe->Blueprint->GeneratedClass, TEXT("ProbeValue"));
        UObject* CDO = Probe->Blueprint->GeneratedClass ? Probe->Blueprint->GeneratedClass->GetDefaultObject(false) : nullptr;
        if (Probe->Blueprint->Status != BS_UpToDate || Probe->Blueprint->NewVariables.Num() != 1 || !Property || !CDO
            || Property->GetPropertyValue_InContainer(CDO) != 0 || !Probe->Blueprint->NewVariables[0].DefaultValue.IsEmpty()
            || !Probe->Blueprint->NewVariables[0].VarGuid.IsValid() || Probe->Blueprint->NewVariables[0].VarName != TEXT("ProbeValue")
            || Probe->Blueprint->NewVariables[0].VarType != Type || Probe->Blueprint->NewVariables[0].VarType.bIsUObjectWrapper)
        {
            Test.AddError(FString::Printf(TEXT("Compiled ProbeValue baseline invalid: status=%d variables=%d property=%s CDO=%s value=%s generated=%s"),
                static_cast<int32>(Probe->Blueprint->Status), Probe->Blueprint->NewVariables.Num(), Property ? *Property->GetName() : TEXT("null"),
                *GetPathNameSafe(CDO), Property && CDO ? *FString::FromInt(Property->GetPropertyValue_InContainer(CDO)) : TEXT("unavailable"),
                *GetPathNameSafe(Probe->Blueprint->GeneratedClass)));
            if (Probe->Blueprint->NewVariables.Num() == 1)
            {
                const FBPVariableDescription& Variable = Probe->Blueprint->NewVariables[0];
                Test.AddError(FString::Printf(TEXT("ProbeValue declaration: name=%s guid=%s pending_default='%s' type_matches=%d category=%s subcategory=%s object=%s wrapper=%d"),
                    *Variable.VarName.ToString(), *Variable.VarGuid.ToString(), *Variable.DefaultValue, Variable.VarType == Type,
                    *Variable.VarType.PinCategory.ToString(), *Variable.VarType.PinSubCategory.ToString(),
                    *GetPathNameSafe(Variable.VarType.PinSubCategoryObject.Get()), Variable.VarType.bIsUObjectWrapper));
            }
            return false;
        }
        Probe->VariableGuid = Probe->Blueprint->NewVariables[0].VarGuid.ToString(EGuidFormats::Digits).ToLower();
        if (!Probe->Graphs(Probe->BaselineSignature, Probe->BaselineGraphs) || IFileManager::Get().FileExists(*Probe->Filename))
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
        if (!ReadControl(Probe->File(TEXT("save-result.json")), TEXT("ue427-variable-node-persistence-saved-v1"),
            { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("attempted"), TEXT("success"), TEXT("may_have_modified"), TEXT("error"), TEXT("native_verified"), TEXT("baseline_graph_signature"), TEXT("final_graph_signature"), TEXT("variable_guid"), TEXT("get_node_guid"), TEXT("set_node_guid") }, Saved)
            || !TextEquals(Saved, TEXT("run_id"), Run)
            || !Saved->TryGetBoolField(TEXT("completed"), Completed) || !Completed || !Saved->TryGetBoolField(TEXT("attempted"), Attempted) || !Attempted
            || !Saved->TryGetBoolField(TEXT("success"), Success) || !Success || !Saved->TryGetBoolField(TEXT("may_have_modified"), Modified) || !Modified
            || !Saved->TryGetBoolField(TEXT("native_verified"), Verified) || !Verified
            || !Saved->TryGetStringField(TEXT("session"), SavedSession) || SavedSession.IsEmpty() || SavedSession == Probe->Session
            || !Saved->TryGetStringField(TEXT("error"), SavedError) || !SavedError.IsEmpty()
            || !Saved->TryGetStringField(TEXT("baseline_graph_signature"), Probe->BaselineSignature) || Probe->BaselineSignature.IsEmpty()
            || !Saved->TryGetStringField(TEXT("final_graph_signature"), Probe->FinalSignature) || Probe->FinalSignature.Len() != 40
            || !Saved->TryGetStringField(TEXT("variable_guid"), Probe->VariableGuid) || Probe->VariableGuid.Len() != 32
            || !Saved->TryGetStringField(TEXT("get_node_guid"), Probe->GetGuid) || Probe->GetGuid.Len() != 32
            || !Saved->TryGetStringField(TEXT("set_node_guid"), Probe->SetGuid) || Probe->SetGuid.Len() != 32
            || !ReadControl(Probe->File(TEXT("setup-ready.json")), TEXT("ue427-variable-node-persistence-setup-v1"),
                { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("package"), TEXT("pid"), TEXT("editor_world_package"), TEXT("baseline_graphs"), TEXT("baseline_graph_signature"), TEXT("native_verified"), TEXT("final_graph_signature"), TEXT("variable_guid"), TEXT("get_node_guid"), TEXT("set_node_guid") }, Setup)
            || !TextEquals(Setup, TEXT("final_graph_signature"), TEXT("")) || !TextEquals(Setup, TEXT("get_node_guid"), TEXT("")) || !TextEquals(Setup, TEXT("set_node_guid"), TEXT(""))
            || !TextEquals(Setup, TEXT("variable_guid"), Probe->VariableGuid)
            || !TextEquals(Setup, TEXT("run_id"), Run) || !TextEquals(Setup, TEXT("session"), SavedSession)
            || !TextEquals(Setup, TEXT("package"), Probe->PackageName) || !TextEquals(Setup, TEXT("baseline_graph_signature"), Probe->BaselineSignature)
            || !Setup->TryGetBoolField(TEXT("completed"), SetupCompleted) || !SetupCompleted
            || !Setup->TryGetBoolField(TEXT("native_verified"), SetupVerified) || SetupVerified
            || !Setup->TryGetNumberField(TEXT("pid"), SetupPid) || SetupPid <= 0 || SetupPid > MAX_uint32 || SetupPid != static_cast<uint32>(SetupPid)
            || !Setup->TryGetStringField(TEXT("editor_world_package"), SetupWorld) || SetupWorld.IsEmpty()
            || !Setup->TryGetArrayField(TEXT("baseline_graphs"), SetupGraphs)
            || !IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Missing or invalid prior successful variable save evidence")); return false; }
        UPackage* Package = LoadPackage(nullptr, *Probe->PackageName, LOAD_None);
        Probe->Blueprint = Package ? FindObject<UBlueprint>(Package, TEXT("BP_Probe")) : nullptr;
        if (!Probe->Blueprint) { Test.AddError(TEXT("Fresh LoadPackage failed")); return false; }
        Probe->Blueprint->AddToRoot();
        if (!Probe->Variables(Error)) { Test.AddError(TEXT("Fresh loaded variables mismatch: ") + Error); return false; }
        FString Current;
        UK2Node_VariableGet* Get = nullptr;
        UK2Node_VariableSet* Set = nullptr;
        for (UEdGraph* Graph : Probe->Blueprint->UbergraphPages)
            for (UEdGraphNode* Node : Graph->Nodes)
            {
                if (Node->GetClass() == UK2Node_VariableGet::StaticClass()) Get = CastChecked<UK2Node_VariableGet>(Node);
                if (Node->GetClass() == UK2Node_VariableSet::StaticClass()) Set = CastChecked<UK2Node_VariableSet>(Node);
            }
        if (!Probe->Graphs(Current, Probe->BaselineGraphs, Get, Set)) { Test.AddError(TEXT("Fresh graph capture failed")); return false; }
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
    const TSharedRef<FJsonObject> Ready = Probe->Message(Phase == TEXT("setup") ? TEXT("ue427-variable-node-persistence-setup-v1") : TEXT("ue427-variable-node-persistence-verify-v1"));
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
    Ready->SetStringField(TEXT("final_graph_signature"), Probe->FinalSignature);
    Ready->SetStringField(TEXT("variable_guid"), Probe->VariableGuid);
    Ready->SetStringField(TEXT("get_node_guid"), Probe->GetGuid);
    Ready->SetStringField(TEXT("set_node_guid"), Probe->SetGuid);
    if (!Publish(Probe->File(Phase == TEXT("setup") ? TEXT("setup-ready.json") : TEXT("verify-ready.json")), Ready))
    { Test.AddError(TEXT("Ready publication failed")); return false; }
    ActiveProbe = Probe;
    FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateLambda([Probe](float Delta) { return Probe->Tick(Delta); }), 0.1f);
    return true;
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableNodePinSignatureTest, "UE427EditorBridge.VariableNodePersistence.PinSignature", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableNodePinSignatureTest::RunTest(const FString&)
{
    // Literal complete pin records: normalization may move objects but must not discard fields.
    const FString Self = TEXT("{\"name\":\"self\",\"id\":\"self-id\",\"direction\":0,\"category\":\"object\",\"subcategory\":\"None\",\"object\":\"BP_C\",\"member_name\":\"None\",\"member_guid\":\"zero\",\"member_parent\":\"None\",\"container\":0,\"reference\":false,\"const\":false,\"weak\":false,\"wrapper\":false,\"value_category\":\"None\",\"value_subcategory\":\"None\",\"value_object\":\"None\",\"value_const\":false,\"value_weak\":false,\"hidden\":true,\"orphaned\":false,\"parent_pin\":\"\",\"sub_pins\":[],\"autogenerated_default\":\"\",\"default\":\"\",\"default_object\":\"None\",\"default_text\":\"\",\"links\":[]}");
    const FString Value = Self.Replace(TEXT("self-id"), TEXT("value-id")).Replace(TEXT("\"self\""), TEXT("\"Output_Get\""))
        .Replace(TEXT("\"category\":\"object\""), TEXT("\"category\":\"int\""))
        .Replace(TEXT("\"default\":\"\""), TEXT("\"default\":\"0\""));
    auto Document = [&](const FString& SetPins, bool ReverseBaseline, bool ReverseBaselinePins)
    {
        const FString A = TEXT("{\"node\":{\"guid\":\"baseline-a\"},\"pins\":[") + (ReverseBaselinePins ? Value + TEXT(",") + Self : Self + TEXT(",") + Value) + TEXT("]}");
        const FString B = TEXT("{\"node\":{\"guid\":\"baseline-b\"},\"pins\":[]}");
        return TEXT("{\"graphs\":[{\"nodes\":[") + (ReverseBaseline ? B + TEXT(",") + A : A + TEXT(",") + B)
            + TEXT(",{\"node\":{\"guid\":\"get\"},\"pins\":[") + Value
            + TEXT("]},{\"node\":{\"guid\":\"set\"},\"pins\":[") + SetPins + TEXT("]}]}]}");
    };
    const FString Raw = Document(Self + TEXT(",") + Value, false, false);
    FString Expected, Actual;
    TestTrue(TEXT("literal original signature"), VariableNodePersistenceProbe::AddedPinSignature(Raw, TEXT("get"), TEXT("set"), Expected));
    TestTrue(TEXT("whole pin objects swapped"), VariableNodePersistenceProbe::AddedPinSignature(Document(Value + TEXT(",") + Self, false, false), TEXT("get"), TEXT("set"), Actual));
    TestEqual(TEXT("only added pin order is equivalent"), Actual, Expected);
    const TArray<FString> Mutations = {
        Document(Self + TEXT(",") + Value.Replace(TEXT("value-id"), TEXT("different-id")), false, false),
        Document(Self + TEXT(",") + Value.Replace(TEXT("\"category\":\"int\""), TEXT("\"category\":\"float\"")), false, false),
        Document(Self + TEXT(",") + Value.Replace(TEXT("\"default\":\"0\""), TEXT("\"default\":\"1\"")), false, false),
        Document(Self + TEXT(",") + Value, true, false),
        Document(Self + TEXT(",") + Value, false, true)
    };
    const TCHAR* Labels[] = { TEXT("PinId mutation"), TEXT("type mutation"), TEXT("default mutation"), TEXT("baseline node order"), TEXT("non-target pin order") };
    for (int32 Index = 0; Index < Mutations.Num(); ++Index)
    {
        TestTrue(Labels[Index], VariableNodePersistenceProbe::AddedPinSignature(Mutations[Index], TEXT("get"), TEXT("set"), Actual));
        TestNotEqual(Labels[Index], Actual, Expected);
    }
    TestFalse(TEXT("duplicate pin names rejected"), VariableNodePersistenceProbe::AddedPinSignature(Document(Self + TEXT(",") + Self, false, false), TEXT("get"), TEXT("set"), Actual));
    TestFalse(TEXT("empty pin name rejected"), VariableNodePersistenceProbe::AddedPinSignature(Raw.Replace(TEXT("\"name\":\"self\""), TEXT("\"name\":\"\"")), TEXT("get"), TEXT("set"), Actual));
    TestFalse(TEXT("missing target rejected"), VariableNodePersistenceProbe::AddedPinSignature(Raw, TEXT("missing"), TEXT("set"), Actual));
    TestFalse(TEXT("duplicate target rejected"), VariableNodePersistenceProbe::AddedPinSignature(Raw.Replace(TEXT("baseline-b"), TEXT("get")), TEXT("get"), TEXT("set"), Actual));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableNodePersistenceSetupTest, "UE427EditorBridge.VariableNodePersistence.Setup", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableNodePersistenceSetupTest::RunTest(const FString&) { return VariableNodePersistenceProbe::RunProbe(*this, TEXT("setup")); }
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FVariableNodePersistenceVerifyTest, "UE427EditorBridge.VariableNodePersistence.Verify", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FVariableNodePersistenceVerifyTest::RunTest(const FString&) { return VariableNodePersistenceProbe::RunProbe(*this, TEXT("verify")); }
#endif
