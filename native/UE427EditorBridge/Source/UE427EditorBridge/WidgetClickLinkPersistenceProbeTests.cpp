#if WITH_DEV_AUTOMATION_TESTS
#include "CoreMinimal.h"
#include "Json.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/World.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Blueprint/WidgetTree.h"
#include "WidgetBlueprint.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "K2Node_ComponentBoundEvent.h"
#include "K2Node_ExecutionSequence.h"
#include "Engine/ComponentDelegateBinding.h"
#include "UObject/MetaData.h"
#include "Components/Button.h"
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

namespace WidgetClickLinkPersistenceProbe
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

bool IsProjectModule()
{
#if PLATFORM_WINDOWS
    HMODULE Module = nullptr;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
        reinterpret_cast<LPCWSTR>(&IsProjectModule), &Module) || !Module) return false;
    WCHAR Buffer[32768];
    const DWORD Length = GetModuleFileNameW(Module, Buffer, UE_ARRAY_COUNT(Buffer));
    if (!Length || Length >= UE_ARRAY_COUNT(Buffer)) return false;
    const FString Actual = FullPath(FString(Length, Buffer));
    const FString Expected = FullPath(FPaths::Combine(FPaths::ProjectDir(), TEXT("Plugins/UE427EditorBridge/Binaries/Win64/UE4Editor-UE427EditorBridge.dll")));
    return Actual.Equals(Expected, ESearchCase::IgnoreCase) && SafeAncestors(Actual) && SafeAncestors(Expected)
        && GetFileAttributesW(*Actual) != INVALID_FILE_ATTRIBUTES;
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
    FString Run, Phase, Project, Directory, PackageName, ObjectPath, Filename, Session;
    UWidgetBlueprint* Blueprint = nullptr;
    FString BaselineSignature, FinalSignature, EventGuid, EventFunction;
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
        return IsProjectModule() && Session.Len() > 0 && Session == GetPersistenceProbeBridgeSession()
            && FullPath(FPaths::GetProjectFilePath()).Equals(Project, ESearchCase::IgnoreCase)
            && SafeAncestors(Project) && SafeAncestors(Filename) && SafeAncestors(Directory);
    }
    // This records the actual engine-created graphs, not an assumed empty baseline.
    bool Graphs(FString& Signature, TArray<TSharedPtr<FJsonValue>>& Summary, const UEdGraphNode* Excluded = nullptr, const UEdGraphNode* Excluded2 = nullptr) const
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
                if (Node == Excluded || Node == Excluded2) continue;
                const TSharedRef<FJsonObject> N = MakeShared<FJsonObject>();
                N->SetStringField(TEXT("class"), Node->GetClass()->GetPathName());
                N->SetStringField(TEXT("guid"), Node->NodeGuid.ToString(EGuidFormats::Digits).ToLower());
                Nodes.Add(MakeShared<FJsonValueObject>(N));
                const TSharedRef<FJsonObject> D = MakeShared<FJsonObject>();
                D->SetObjectField(TEXT("node"), N);
                D->SetNumberField(TEXT("x"), Node->NodePosX);
                D->SetNumberField(TEXT("y"), Node->NodePosY);
                if (const UK2Node_ComponentBoundEvent* Bound = Cast<UK2Node_ComponentBoundEvent>(Node))
                {
                    D->SetStringField(TEXT("component"), Bound->ComponentPropertyName.ToString());
                    D->SetStringField(TEXT("delegate"), Bound->DelegatePropertyName.ToString());
                    D->SetStringField(TEXT("owner"), GetPathNameSafe(Bound->DelegateOwnerClass));
                    D->SetStringField(TEXT("function"), Bound->CustomFunctionName.ToString());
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
        return true;
    }
    bool Widgets(FString& Error)
    {
        if (!IsValid(Blueprint) || Blueprint->GetClass() != UWidgetBlueprint::StaticClass() || Blueprint->GetPathName() != ObjectPath
            || Blueprint->GetOutermost()->GetName() != PackageName || Blueprint->ParentClass != UUserWidget::StaticClass()
            || Blueprint->BlueprintType != BPTYPE_Normal || Blueprint->bBeingCompiled || Blueprint->Status != BS_UpToDate
            || !IsValid(Blueprint->GeneratedClass) || Blueprint->GeneratedClass->GetClass() != UWidgetBlueprintGeneratedClass::StaticClass()
            || Blueprint->GeneratedClass->ClassGeneratedBy != Blueprint || Blueprint->GeneratedClass->GetPathName() != ObjectPath + TEXT("_C")
            || Blueprint->NewVariables.Num() || Blueprint->Animations.Num() || Blueprint->Bindings.Num() || Blueprint->ImplementedInterfaces.Num())
        { Error = TEXT("blueprint_identity_or_unexpected_authored_content"); return false; }
        UK2Node_ComponentBoundEvent* Event = nullptr;
        UK2Node_ExecutionSequence* Sequence = nullptr;
        TSet<FGuid> NodeGuids;
        TArray<UEdGraph*> AllGraphs;
        Blueprint->GetAllGraphs(AllGraphs);
        for (UEdGraph* Graph : AllGraphs)
            for (UEdGraphNode* Node : Graph->Nodes)
            {
                if (!Node || !Node->NodeGuid.IsValid() || NodeGuids.Contains(Node->NodeGuid))
                { Error = TEXT("invalid_or_duplicate_node_guid"); return false; }
                NodeGuids.Add(Node->NodeGuid);
                if (Node->IsA<UK2Node_ComponentBoundEvent>())
                {
                    if (Event || Node->GetClass() != UK2Node_ComponentBoundEvent::StaticClass()
                        || Graph->GetFName() != TEXT("EventGraph") || !Blueprint->UbergraphPages.Contains(Graph))
                    { Error = TEXT("unexpected_bound_event"); return false; }
                    Event = CastChecked<UK2Node_ComponentBoundEvent>(Node);
                }
                if (Node->IsA<UK2Node_ExecutionSequence>())
                {
                    if (Sequence || Node->GetClass() != UK2Node_ExecutionSequence::StaticClass()
                        || Graph->GetFName() != TEXT("EventGraph") || !Blueprint->UbergraphPages.Contains(Graph))
                    { Error = TEXT("unexpected_sequence"); return false; }
                    Sequence = CastChecked<UK2Node_ExecutionSequence>(Node);
                }
            }
        FMulticastDelegateProperty* Delegate = FindFProperty<FMulticastDelegateProperty>(UButton::StaticClass(), TEXT("OnClicked"));
        if (!Event || !Delegate || Event->ComponentPropertyName != TEXT("ProbeButton")
            || Event->DelegatePropertyName != TEXT("OnClicked") || Event->DelegateOwnerClass != UButton::StaticClass()
            || Event->CustomFunctionName.IsNone() || Event->bOverrideFunction || !Event->bInternalEvent
            || Event->EventReference.ResolveMember<UFunction>(Blueprint->GeneratedClass) != Delegate->SignatureFunction
            || Event->NodePosX != 400 || Event->NodePosY != 200 || Event->Pins.Num() != 2)
        { Error = TEXT("invalid_fixed_click_event"); return false; }
        const FString ExpectedFunction = FString::Printf(TEXT("BndEvt__%s_ProbeButton_%s_%s"), *Blueprint->GetName(),
            *Event->GetName(), *Delegate->SignatureFunction->GetName());
        if (Event->CustomFunctionName.ToString() != ExpectedFunction)
        { Error = TEXT("unexpected_event_function"); return false; }
        for (int32 Index = 0; Index < 2; ++Index)
        {
            UEdGraphPin* Pin = Event->Pins[Index];
            if (!Pin || !Pin->PinId.IsValid() || Pin->GetOwningNode() != Event || Pin->Direction != EGPD_Output
                || Pin->PinName != (Index == 0 ? UK2Node_Event::DelegateOutputName : UEdGraphSchema_K2::PN_Then)
                || Pin->PinType.PinCategory != (Index == 0 ? UEdGraphSchema_K2::PC_Delegate : UEdGraphSchema_K2::PC_Exec)
                || !Pin->PinType.PinSubCategory.IsNone() || Pin->PinType.PinSubCategoryObject.IsValid()
                || Pin->PinType.ContainerType != EPinContainerType::None || Pin->PinType.bIsReference || Pin->PinType.bIsConst
                || (Index == 0 && Pin->LinkedTo.Num()) || !Pin->DefaultValue.IsEmpty() || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty())
            { Error = TEXT("unexpected_event_pin"); return false; }
        }
        if (!Sequence || Sequence->NodePosX != 700 || Sequence->NodePosY != 200 || Sequence->Pins.Num() != 3)
        { Error = TEXT("invalid_sequence"); return false; }
        for (int32 Index = 0; Index < Sequence->Pins.Num(); ++Index)
        {
            UEdGraphPin* Pin = Sequence->Pins[Index];
            const FName ExpectedName = Index == 0 ? UEdGraphSchema_K2::PN_Execute : FName(*FString::Printf(TEXT("then_%d"), Index - 1));
            if (!Pin || !Pin->PinId.IsValid() || Pin->GetOwningNode() != Sequence || Pin->PinName != ExpectedName
                || Pin->Direction != (Index == 0 ? EGPD_Input : EGPD_Output) || Pin->PinType.PinCategory != UEdGraphSchema_K2::PC_Exec
                || !Pin->PinType.PinSubCategory.IsNone() || Pin->PinType.PinSubCategoryObject.IsValid()
                || Pin->PinType.ContainerType != EPinContainerType::None || Pin->PinType.bIsReference || Pin->PinType.bIsConst
                || !Pin->DefaultValue.IsEmpty() || Pin->DefaultObject || !Pin->DefaultTextValue.IsEmpty()
                || (Index > 0 && Pin->LinkedTo.Num()))
            { Error = TEXT("invalid_sequence_pin"); return false; }
        }
        if (Event->Pins[1]->LinkedTo.Num() != 1 || Event->Pins[1]->LinkedTo[0] != Sequence->Pins[0]
            || Sequence->Pins[0]->LinkedTo.Num() != 1 || Sequence->Pins[0]->LinkedTo[0] != Event->Pins[1])
        { Error = TEXT("invalid_bidirectional_link"); return false; }
        UFunction* PinSignature = FMemberReference::ResolveSimpleMemberReference<UFunction>(Event->Pins[0]->PinType.PinSubCategoryMemberReference);
        if (!PinSignature || PinSignature->GetFName() != Event->CustomFunctionName
            || PinSignature->GetOuter() != Blueprint->GeneratedClass
            || !Event->Pins[1]->PinType.PinSubCategoryMemberReference.MemberName.IsNone()
            || Event->Pins[1]->PinType.PinSubCategoryMemberReference.MemberParent
            || Event->Pins[1]->PinType.PinSubCategoryMemberReference.MemberGuid.IsValid())
        {
            UClass* SignatureClass = PinSignature ? PinSignature->GetOwnerClass() : nullptr;
            UE_LOG(LogTemp, Error, TEXT("WidgetClick delegate signature mismatch: resolved=%s outer=%s authoritative=%s generated=%s skeleton=%s expected_function=%s function_flags=0x%08x schema=%s override=%d internal=%d"),
                *GetPathNameSafe(PinSignature), *GetPathNameSafe(PinSignature ? PinSignature->GetOuter() : nullptr),
                *GetPathNameSafe(SignatureClass ? SignatureClass->GetAuthoritativeClass() : nullptr),
                *GetPathNameSafe(Blueprint->GeneratedClass), *GetPathNameSafe(Blueprint->SkeletonGeneratedClass),
                *Event->CustomFunctionName.ToString(), PinSignature ? static_cast<uint32>(PinSignature->FunctionFlags) : 0u,
                *GetPathNameSafe(Event->GetGraph()->Schema), Event->bOverrideFunction, Event->bInternalEvent);
            for (int32 Index = 0; Index < 2; ++Index)
            {
                const FEdGraphPinType& Type = Event->Pins[Index]->PinType;
                UE_LOG(LogTemp, Error, TEXT("WidgetClick pin[%d]: member_name=%s parent=%s guid=%s category=%s subcategory=%s object=%s container=%d reference=%d const=%d weak=%d wrapper=%d"),
                    Index, *Type.PinSubCategoryMemberReference.MemberName.ToString(),
                    *GetPathNameSafe(Type.PinSubCategoryMemberReference.MemberParent), *Type.PinSubCategoryMemberReference.MemberGuid.ToString(),
                    *Type.PinCategory.ToString(), *Type.PinSubCategory.ToString(), *GetPathNameSafe(Type.PinSubCategoryObject.Get()),
                    static_cast<int32>(Type.ContainerType), Type.bIsReference, Type.bIsConst, Type.bIsWeakPointer, Type.bIsUObjectWrapper);
            }
            Error = TEXT("unexpected_delegate_pin_signature"); return false;
        }
        if (Event->Pins[0]->PinId == Event->Pins[1]->PinId)
        { Error = TEXT("duplicate_event_pin_guid"); return false; }
        UBlueprintGeneratedClass* Class = CastChecked<UBlueprintGeneratedClass>(Blueprint->GeneratedClass);
        UComponentDelegateBinding* Binding = Class->DynamicBindingObjects.Num() == 1
            ? Cast<UComponentDelegateBinding>(Class->DynamicBindingObjects[0]) : nullptr;
        UFunction* Function = Class->FindFunctionByName(Event->CustomFunctionName);
        if (!Binding || Binding->GetClass() != UComponentDelegateBinding::StaticClass() || Binding->GetOuter() != Class
            || Binding->ComponentDelegateBindings.Num() != 1 || !Function || Function->GetOuter() != Class || Function->NumParms != 0)
        { Error = TEXT("invalid_compiled_click_binding"); return false; }
        const FBlueprintComponentDelegateBinding& Entry = Binding->ComponentDelegateBindings[0];
        if (Entry.ComponentPropertyName != TEXT("ProbeButton") || Entry.DelegatePropertyName != TEXT("OnClicked")
            || Entry.FunctionNameToBind != Event->CustomFunctionName)
        { Error = TEXT("compiled_binding_identity_mismatch"); return false; }
        FString Current, Final;
        TArray<TSharedPtr<FJsonValue>> Summary, CompleteSummary;
        if (!Graphs(Current, Summary, Event, Sequence) || Current != BaselineSignature || !Graphs(Final, CompleteSummary))
        { Error = TEXT("baseline_graph_changed"); return false; }
        const FString Guid = Event->NodeGuid.ToString(EGuidFormats::Digits).ToLower();
        if (Phase == TEXT("verify") && (Final != FinalSignature || Guid != EventGuid || ExpectedFunction != EventFunction))
        { Error = TEXT("saved_event_identity_changed"); return false; }
        FinalSignature = Final; EventGuid = Guid; EventFunction = ExpectedFunction;
        UWidgetTree* Tree = Blueprint->WidgetTree;
        UCanvasPanel* Root = Tree ? Cast<UCanvasPanel>(Tree->RootWidget) : nullptr;
        if (!Tree || Tree->GetClass() != UWidgetTree::StaticClass() || Tree->GetOuter() != Blueprint || !Root
            || Root->GetClass() != UCanvasPanel::StaticClass() || Root->GetFName() != TEXT("CanvasRoot")
            || Root->GetOuter() != Tree || Root->bIsVariable || Root->Slot || Root->GetParent() || Root->GetChildrenCount() != 1)
        { Error = TEXT("invalid_canvas_root"); return false; }
        TArray<UWidget*> All;
        Tree->GetAllWidgets(All);
        if (All.Num() != 2) { Error = TEXT("unexpected_widget_count"); return false; }
        const FName Names[] = { TEXT("ProbeButton") };
        UClass* Classes[] = { UButton::StaticClass() };
        TArray<UObject*> AllowedSlots;
        for (int32 Index = 0; Index != 1; ++Index)
        {
            UWidget* Widget = Root->GetChildAt(Index);
            UCanvasPanelSlot* Slot = Widget ? Cast<UCanvasPanelSlot>(Widget->Slot) : nullptr;
            if (!Widget || Widget->GetClass() != Classes[Index] || Widget->GetFName() != Names[Index]
                || Widget->GetOuter() != Tree || !Widget->bIsVariable || !All.Contains(Widget)
                || Widget->GetParent() != Root || !Slot || Slot->GetClass() != UCanvasPanelSlot::StaticClass()
                || Slot->GetOuter() != Root || Slot->Parent != Root || Slot->Content != Widget
                || Slot->GetPosition() != FVector2D(12.5f, 24.f) || Slot->GetSize() != FVector2D(160.f, 32.f)
                || Slot->GetAnchors().Minimum != FVector2D::ZeroVector || Slot->GetAnchors().Maximum != FVector2D::ZeroVector
                || Slot->GetAlignment() != FVector2D::ZeroVector || Slot->GetAutoSize() || Slot->GetZOrder() != 0)
            { Error = TEXT("invalid_widget_or_bidirectional_canvas_slot"); return false; }
            AllowedSlots.Add(Slot);
        }
        if (CastChecked<UButton>(Root->GetChildAt(0))->GetChildrenCount() != 0)
        { Error = TEXT("unexpected_button_content"); return false; }
        UPackage* Package = Blueprint->GetOutermost();
        UMetaData* Metadata = Package->GetMetaData();
        if (!Metadata || Metadata->GetClass() != UMetaData::StaticClass() || Metadata->GetOuter() != Package)
        { Error = TEXT("invalid_package_metadata"); return false; }
        // Census unreachable widgets and every additional standalone export root.
        for (TObjectIterator<UObject> It; It; ++It)
        {
            if (It->GetOutermost() == Package && It->HasAnyFlags(RF_Standalone) && *It != Blueprint && *It != Metadata)
            { Error = TEXT("unexpected_standalone_export_root"); return false; }
            if (It->IsIn(Tree) && ((It->IsA<UWidget>() && !All.Contains(Cast<UWidget>(*It)))
                || (It->IsA<UPanelSlot>() && !AllowedSlots.Contains(*It))))
            { Error = TEXT("unexpected_unreachable_widget_or_slot"); return false; }
            if (It->GetOuter() == Blueprint->GetOutermost() && It->IsAsset() && *It != Blueprint
                && *It != Blueprint->GeneratedClass && *It != Blueprint->SkeletonGeneratedClass)
            { Error = TEXT("unexpected_top_level_asset"); return false; }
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
            if (!Identity() || !ReadControl(File(TEXT("save.request.json")), TEXT("ue427-widget-click-link-persistence-save-v1"), { TEXT("run_id"), TEXT("session") }, Request)
                || !TextEquals(Request, TEXT("run_id"), Run) || !TextEquals(Request, TEXT("session"), Session)) Error = TEXT("invalid_save_request");
            else if (IFileManager::Get().FileExists(*File(TEXT("save.processing.json"))) || IFileManager::Get().FileExists(*File(TEXT("save-result.json")))) Error = TEXT("save_already_claimed");
            else if (IsGarbageCollecting() || GIsSavingPackage || IsLoading() || (GEditor && GEditor->PlayWorld)) Error = TEXT("editor_busy");
            else if (!Widgets(Error)) {}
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
            const TSharedRef<FJsonObject> Result = Message(TEXT("ue427-widget-click-link-persistence-saved-v1"));
            Result->SetStringField(TEXT("session"), Session);
            Result->SetBoolField(TEXT("completed"), true);
            Result->SetBoolField(TEXT("attempted"), bAttempted);
            Result->SetBoolField(TEXT("success"), bSuccess);
            Result->SetBoolField(TEXT("may_have_modified"), bAttempted);
            Result->SetStringField(TEXT("error"), Error);
            Result->SetBoolField(TEXT("native_verified"), bSuccess);
            Result->SetStringField(TEXT("baseline_graph_signature"), BaselineSignature);
            Result->SetStringField(TEXT("final_graph_signature"), FinalSignature);
            Result->SetStringField(TEXT("event_guid"), EventGuid);
            Result->SetStringField(TEXT("event_function"), EventFunction);
            const bool bPublished = Publish(File(TEXT("save-result.json")), Result);
            bReadyForExit = bSuccess && bPublished;
            if (!bReadyForExit) UE_LOG(LogTemp, Error, TEXT("Persistence probe save stopped: %s published=%d"), *Error, bPublished);
        }
        if (bReadyForExit && IFileManager::Get().FileExists(*File(TEXT("exit.request.json"))))
        {
            TSharedPtr<FJsonObject> Exit;
            if (!Identity() || !ReadControl(File(TEXT("exit.request.json")), TEXT("ue427-widget-click-link-persistence-exit-v1"), { TEXT("run_id"), TEXT("session"), TEXT("phase") }, Exit)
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
    const bool bRun = FParse::Value(FCommandLine::Get(), TEXT("DSHWidgetClickLinkPersistenceProbe="), Run);
    const bool bPhase = FParse::Value(FCommandLine::Get(), TEXT("DSHWidgetClickLinkPersistencePhase="), Phase);
    const bool bAnyProbeArgument = FCString::Strifind(FCommandLine::Get(), TEXT("DSHWidgetClickLinkPersistenceProbe"))
        || FCString::Strifind(FCommandLine::Get(), TEXT("DSHWidgetClickLinkPersistencePhase"));
    if (!bRun && !bPhase && !bAnyProbeArgument)
    { Test.AddInfo(TEXT("Persistence fixture unarmed/skipped; no fixture objects or files created.")); return true; }
    FGuid Id;
    if (!bRun || !bPhase || !FGuid::ParseExact(Run, EGuidFormats::Digits, Id) || !Id.IsValid()
        || Id.ToString().ToLower() != Run || Phase != ExpectedPhase || ActiveProbe.IsValid())
    { Test.AddError(TEXT("Invalid persistence probe gate or duplicate stage")); return false; }
    TSharedPtr<FProbe> Probe = MakeShared<FProbe>();
    Probe->Run = Run; Probe->Phase = Phase;
    Probe->Project = FullPath(FPaths::GetProjectFilePath());
    Probe->Directory = FullPath(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("DSHWidgetClickLinkPersistence"), Run));
    Probe->PackageName = TEXT("/Game/BridgeWidgetClickLinkPersistence_") + Run + TEXT("/WBP_Probe");
    Probe->ObjectPath = Probe->PackageName + TEXT(".WBP_Probe");
    Probe->Filename = FullPath(FPackageName::LongPackageNameToFilename(Probe->PackageName, FPackageName::GetAssetPackageExtension()));
    Probe->Session = GetPersistenceProbeBridgeSession();
    TSharedPtr<FJsonObject> Manifest;
    FString ManifestProject;
    FString ProjectRoot = FullPath(FPaths::ProjectDir());
    ProjectRoot.RemoveFromEnd(TEXT("/"));
    FString ContentRoot = FullPath(FPaths::ProjectContentDir());
    ContentRoot.RemoveFromEnd(TEXT("/"));
    ContentRoot += TEXT("/");
    if (!Probe->Identity() || FPaths::GetCleanFilename(Probe->Project) != TEXT("WidgetClickLinkBridgeProbe.uproject")
        || FPaths::GetCleanFilename(ProjectRoot) != TEXT("widget-click-link-persistence-") + Run
        || !Probe->Filename.StartsWith(ContentRoot, ESearchCase::IgnoreCase)
        || !SafeAncestors(FPaths::ProjectContentDir()) || !SafeAncestors(FPaths::ProjectSavedDir())
        || !ReadControl(Probe->File(TEXT("manifest.json")), TEXT("ue427-widget-click-link-persistence-project-v1"), { TEXT("run_id"), TEXT("project") }, Manifest)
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
        Probe->Blueprint = Cast<UWidgetBlueprint>(FKismetEditorUtilities::CreateBlueprint(UUserWidget::StaticClass(), Package, TEXT("WBP_Probe"), BPTYPE_Normal,
            UWidgetBlueprint::StaticClass(), UWidgetBlueprintGeneratedClass::StaticClass(), TEXT("WidgetClickLinkPersistenceProbe")));
        if (!Probe->Blueprint || !Probe->Blueprint->WidgetTree) { Test.AddError(TEXT("CreateWidgetBlueprint failed")); return false; }
        Probe->Blueprint->AddToRoot();
        UWidgetTree* Tree = Probe->Blueprint->WidgetTree;
        if (Tree->RootWidget || Probe->Blueprint->NewVariables.Num())
        { Test.AddError(TEXT("Unexpected setup baseline")); return false; }
        UCanvasPanel* Root = Tree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), TEXT("CanvasRoot"));
        if (!Root) { Test.AddError(TEXT("CreateCanvasRoot failed")); return false; }
        Root->bIsVariable = false;
        Tree->RootWidget = Root;
        FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(Probe->Blueprint);
        FKismetEditorUtilities::CompileBlueprint(Probe->Blueprint);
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
        if (!ReadControl(Probe->File(TEXT("save-result.json")), TEXT("ue427-widget-click-link-persistence-saved-v1"),
            { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("attempted"), TEXT("success"), TEXT("may_have_modified"), TEXT("error"), TEXT("native_verified"), TEXT("baseline_graph_signature"), TEXT("final_graph_signature"), TEXT("event_guid"), TEXT("event_function") }, Saved)
            || !TextEquals(Saved, TEXT("run_id"), Run)
            || !Saved->TryGetBoolField(TEXT("completed"), Completed) || !Completed || !Saved->TryGetBoolField(TEXT("attempted"), Attempted) || !Attempted
            || !Saved->TryGetBoolField(TEXT("success"), Success) || !Success || !Saved->TryGetBoolField(TEXT("may_have_modified"), Modified) || !Modified
            || !Saved->TryGetBoolField(TEXT("native_verified"), Verified) || !Verified
            || !Saved->TryGetStringField(TEXT("session"), SavedSession) || SavedSession.IsEmpty() || SavedSession == Probe->Session
            || !Saved->TryGetStringField(TEXT("error"), SavedError) || !SavedError.IsEmpty()
            || !Saved->TryGetStringField(TEXT("baseline_graph_signature"), Probe->BaselineSignature) || Probe->BaselineSignature.IsEmpty()
            || !Saved->TryGetStringField(TEXT("final_graph_signature"), Probe->FinalSignature) || Probe->FinalSignature.Len() != 40
            || !Saved->TryGetStringField(TEXT("event_guid"), Probe->EventGuid) || Probe->EventGuid.Len() != 32
            || !Saved->TryGetStringField(TEXT("event_function"), Probe->EventFunction) || Probe->EventFunction.IsEmpty()
            || !ReadControl(Probe->File(TEXT("setup-ready.json")), TEXT("ue427-widget-click-link-persistence-setup-v1"),
                { TEXT("run_id"), TEXT("session"), TEXT("completed"), TEXT("package"), TEXT("pid"), TEXT("editor_world_package"), TEXT("baseline_graphs"), TEXT("baseline_graph_signature"), TEXT("native_verified"), TEXT("final_graph_signature"), TEXT("event_guid"), TEXT("event_function") }, Setup)
            || !TextEquals(Setup, TEXT("final_graph_signature"), TEXT("")) || !TextEquals(Setup, TEXT("event_guid"), TEXT("")) || !TextEquals(Setup, TEXT("event_function"), TEXT(""))
            || !TextEquals(Setup, TEXT("run_id"), Run) || !TextEquals(Setup, TEXT("session"), SavedSession)
            || !TextEquals(Setup, TEXT("package"), Probe->PackageName) || !TextEquals(Setup, TEXT("baseline_graph_signature"), Probe->BaselineSignature)
            || !Setup->TryGetBoolField(TEXT("completed"), SetupCompleted) || !SetupCompleted
            || !Setup->TryGetBoolField(TEXT("native_verified"), SetupVerified) || SetupVerified
            || !Setup->TryGetNumberField(TEXT("pid"), SetupPid) || SetupPid <= 0 || SetupPid > MAX_uint32 || SetupPid != static_cast<uint32>(SetupPid)
            || !Setup->TryGetStringField(TEXT("editor_world_package"), SetupWorld) || SetupWorld.IsEmpty()
            || !Setup->TryGetArrayField(TEXT("baseline_graphs"), SetupGraphs)
            || !IFileManager::Get().FileExists(*Probe->Filename))
        { Test.AddError(TEXT("Missing or invalid prior successful widget save evidence")); return false; }
        UPackage* Package = LoadPackage(nullptr, *Probe->PackageName, LOAD_None);
        Probe->Blueprint = Package ? FindObject<UWidgetBlueprint>(Package, TEXT("WBP_Probe")) : nullptr;
        if (!Probe->Blueprint) { Test.AddError(TEXT("Fresh LoadPackage failed")); return false; }
        Probe->Blueprint->AddToRoot();
        if (!Probe->Widgets(Error)) { Test.AddError(TEXT("Fresh loaded widgets mismatch: ") + Error); return false; }
        FString Current;
        UK2Node_ComponentBoundEvent* Event = nullptr;
        UK2Node_ExecutionSequence* Sequence = nullptr;
        for (UEdGraph* Graph : Probe->Blueprint->UbergraphPages)
            for (UEdGraphNode* Node : Graph->Nodes)
            {
                if (Node->IsA<UK2Node_ComponentBoundEvent>()) Event = CastChecked<UK2Node_ComponentBoundEvent>(Node);
                if (Node->IsA<UK2Node_ExecutionSequence>()) Sequence = CastChecked<UK2Node_ExecutionSequence>(Node);
            }
        if (!Probe->Graphs(Current, Probe->BaselineGraphs, Event, Sequence)) { Test.AddError(TEXT("Fresh graph capture failed")); return false; }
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
    const TSharedRef<FJsonObject> Ready = Probe->Message(Phase == TEXT("setup") ? TEXT("ue427-widget-click-link-persistence-setup-v1") : TEXT("ue427-widget-click-link-persistence-verify-v1"));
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
    Ready->SetStringField(TEXT("event_guid"), Probe->EventGuid);
    Ready->SetStringField(TEXT("event_function"), Probe->EventFunction);
    if (!Publish(Probe->File(Phase == TEXT("setup") ? TEXT("setup-ready.json") : TEXT("verify-ready.json")), Ready))
    { Test.AddError(TEXT("Ready publication failed")); return false; }
    ActiveProbe = Probe;
    FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateLambda([Probe](float Delta) { return Probe->Tick(Delta); }), 0.1f);
    return true;
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetClickLinkPersistenceSetupTest, "UE427EditorBridge.WidgetClickLinkPersistence.Setup", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetClickLinkPersistenceSetupTest::RunTest(const FString&) { return WidgetClickLinkPersistenceProbe::RunProbe(*this, TEXT("setup")); }
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetClickLinkPersistenceVerifyTest, "UE427EditorBridge.WidgetClickLinkPersistence.Verify", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetClickLinkPersistenceVerifyTest::RunTest(const FString&) { return WidgetClickLinkPersistenceProbe::RunProbe(*this, TEXT("verify")); }
#endif
