#include "NiagaraInspection.h"
#include "BridgeUtils.h"
#include "ReflectedValueWriter.h"
#include "ReflectedFields.h"
#include "Modules/ModuleManager.h"
#include "Interfaces/IPluginManager.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "EdGraph/EdGraphPin.h"
#if WITH_DEV_AUTOMATION_TESTS
#include "Misc/AutomationTest.h"
#endif

namespace
{
FString NiagaraAssetKind(const FString& ClassName)
{
    if (ClassName == TEXT("NiagaraSystem")) return TEXT("niagara_system");
    if (ClassName == TEXT("NiagaraEmitter")) return TEXT("niagara_emitter");
    if (ClassName == TEXT("NiagaraScript")) return TEXT("niagara_script");
    return FString();
}
}

bool IsNiagaraAvailable()
{
    TSharedPtr<IPlugin> Plugin = IPluginManager::Get().FindPlugin(TEXT("Niagara"));
    return Plugin.IsValid() && Plugin->IsEnabled() && FindObject<UClass>(nullptr, TEXT("/Script/Niagara.NiagaraSystem")) != nullptr;
}

namespace NiagaraInspection
{
using J = TSharedRef<FJsonObject>;
using Values = TArray<TSharedPtr<FJsonValue>>;
FString Path(const UObject* O) { return O ? O->GetPathName() : FString(); }
struct Reader
{
    const TArray<FString>& Sections;
    const TArray<FString>& ObjectPaths;
    TSet<FString> Matched;
    TSet<const UObject*> Seen;
    Values Emitters, Scripts, Graphs, Renderers;
    FReflectedValueWriter Writer;
    const FReadFieldSets& FieldSets;
    Reader(const TArray<FString>& InSections, const TArray<FString>& InPaths, const FReadFieldSets& InFieldSets)
        : Sections(InSections), ObjectPaths(InPaths), Writer(ReflectedValuePolicy(EReflectedValueScope::Niagara)), FieldSets(InFieldSets) {}
    bool Wants(const TCHAR* Section) const { return Sections.Contains(Section); }
    bool Select(UObject* O)
    {
        if (!O) return false;
        bool bSelected = ObjectPaths.Num() == 0;
        for (const FString& Requested : ObjectPaths)
            if (Requested.Equals(Path(O), ESearchCase::IgnoreCase)) { Matched.Add(Requested); bSelected = true; }
        return bSelected;
    }
    void FieldsOf(UStruct* Type, const void* Data, const J& Out, const TCHAR* Set)
    {
        Values Missing;
        ReflectedFields::Collect(Type, Data, ReflectedFields::FieldSet(FieldSets,Set), Out, Writer, false, &Missing);
        Out->SetArrayField(TEXT("unavailable_fields"), Missing);
    }
    UObject* ObjectField(UStruct* Type, const void* Data, const TCHAR* Name)
    {
        FObjectPropertyBase* P = FindFProperty<FObjectPropertyBase>(Type, Name);
        return P ? P->GetObjectPropertyValue(P->ContainerPtrToValuePtr<void>(Data)) : nullptr;
    }
    bool Begin(UObject* O) { if (!O || Seen.Contains(O)) return false; Seen.Add(O); return true; }
    J Identity(UObject* O) { J R=MakeShared<FJsonObject>(); R->SetStringField(TEXT("path"),Path(O)); R->SetStringField(TEXT("class"),Path(O->GetClass())); return R; }
    void Graph(UObject* Source)
    {
        if (!Wants(TEXT("graphs")) || !Source) return;
        UEdGraph* G=Cast<UEdGraph>(ObjectField(Source->GetClass(),Source,TEXT("NodeGraph")));
        if (!G || !Begin(G)) return;
        J Out=Identity(G); Values NOut;
        for (UEdGraphNode* N : G->Nodes)
        {
            if (!N) continue;
            J NJ=Identity(N); NJ->SetStringField(TEXT("guid"),N->NodeGuid.ToString());
            FieldsOf(N->GetClass(),N,NJ,TEXT("node"));
            Values POut;
            for (UEdGraphPin* P : N->Pins)
            {
                if (!P) continue;
                J PJ=MakeShared<FJsonObject>(); PJ->SetStringField(TEXT("id"),P->PinId.ToString()); PJ->SetStringField(TEXT("name"),P->PinName.ToString());
                PJ->SetStringField(TEXT("direction"),P->Direction==EGPD_Output?TEXT("output"):TEXT("input"));
                PJ->SetStringField(TEXT("category"),P->PinType.PinCategory.ToString()); PJ->SetStringField(TEXT("subcategory"),P->PinType.PinSubCategory.ToString());
                PJ->SetStringField(TEXT("subcategory_object"),Path(P->PinType.PinSubCategoryObject.Get())); PJ->SetNumberField(TEXT("container"),static_cast<int32>(P->PinType.ContainerType));
                PJ->SetStringField(TEXT("default_value"),P->DefaultValue); PJ->SetStringField(TEXT("default_object"),Path(P->DefaultObject));
                Values LOut; for (UEdGraphPin* L : P->LinkedTo) { if (L) LOut.Add(MakeShared<FJsonValueString>(Path(L->GetOwningNode())+TEXT(":")+L->PinId.ToString())); else LOut.Add(Writer.Omit(TEXT("null_link"))); }
                PJ->SetArrayField(TEXT("links"),LOut); POut.Add(MakeShared<FJsonValueObject>(PJ));
            }
            NJ->SetArrayField(TEXT("pins"),POut); NOut.Add(MakeShared<FJsonValueObject>(NJ));
        }
        Out->SetArrayField(TEXT("nodes"),NOut); Graphs.Add(MakeShared<FJsonValueObject>(Out));
    }
    void Script(UObject* O, bool bSelectedEmitter = false)
    {
        if (!O || O->GetClass()->GetPathName()!=TEXT("/Script/Niagara.NiagaraScript")) return;
        const bool bSelected = Select(O) || bSelectedEmitter;
        if (!bSelected || (!Wants(TEXT("scripts")) && !Wants(TEXT("graphs"))) || !Begin(O)) return;
        J Out=Identity(O);
        if (Wants(TEXT("scripts"))) FieldsOf(O->GetClass(),O,Out,TEXT("script"));
        Values Versions;
        FArrayProperty* A=FindFProperty<FArrayProperty>(O->GetClass(),TEXT("VersionData"));
        FStructProperty* S=A?CastField<FStructProperty>(A->Inner):nullptr;
        if (S)
        {
            FScriptArrayHelper H(A,A->ContainerPtrToValuePtr<void>(O));
            for(int32 I=0;I<H.Num();++I)
            {
                void* D=H.GetRawPtr(I);
                if (Wants(TEXT("scripts"))) { J V=MakeShared<FJsonObject>(); FieldsOf(S->Struct,D,V,TEXT("script_version")); Versions.Add(MakeShared<FJsonValueObject>(V)); }
                if (Wants(TEXT("graphs"))) Graph(ObjectField(S->Struct,D,TEXT("Source")));
            }
        }
        UObject* Source=ObjectField(O->GetClass(),O,TEXT("Source"));
        if (Wants(TEXT("scripts")))
        {
            Out->SetBoolField(TEXT("version_data_available"),S!=nullptr); Out->SetArrayField(TEXT("versions"),Versions);
            Out->SetStringField(TEXT("legacy_source"),Path(Source));
            Out->SetBoolField(TEXT("legacy_graph_available"),Source && Cast<UEdGraph>(ObjectField(Source->GetClass(),Source,TEXT("NodeGraph")))!=nullptr);
            Scripts.Add(MakeShared<FJsonValueObject>(Out));
        }
        if (Wants(TEXT("graphs"))) Graph(Source);
    }
    void Emitter(UObject* O)
    {
        if (!O || O->GetClass()->GetPathName()!=TEXT("/Script/Niagara.NiagaraEmitter")) return;
        const bool bSelected = Select(O);
        if (!Begin(O)) return;
        if (bSelected && Wants(TEXT("emitters")))
        {
            J Out=Identity(O); FieldsOf(O->GetClass(),O,Out,TEXT("emitter"));
            Emitters.Add(MakeShared<FJsonValueObject>(Out));
        }
        const bool bDiscoverScripts = Wants(TEXT("scripts")) || Wants(TEXT("graphs")) || ObjectPaths.Num() > 0;
        if (bDiscoverScripts) for(const TCHAR* Name : {TEXT("SpawnScriptProps"),TEXT("UpdateScriptProps"),TEXT("EmitterSpawnScriptProps"),TEXT("EmitterUpdateScriptProps")})
            if(FStructProperty* S=FindFProperty<FStructProperty>(O->GetClass(),Name)) Script(ObjectField(S->Struct,S->ContainerPtrToValuePtr<void>(O),TEXT("Script")), bSelected);
        for(const TCHAR* Name : {TEXT("EventHandlerScriptProps"),TEXT("SimulationStages"),TEXT("RendererProperties")})
        {
            const bool bRenderer = FString(Name)==TEXT("RendererProperties");
            if (bRenderer ? !(bSelected && Wants(TEXT("renderers"))) : !bDiscoverScripts) continue;
            FArrayProperty* A=FindFProperty<FArrayProperty>(O->GetClass(),Name); if(!A) continue;
            FScriptArrayHelper H(A,A->ContainerPtrToValuePtr<void>(O));
            for(int32 I=0;I<H.Num();++I)
            {
                if(FStructProperty* S=CastField<FStructProperty>(A->Inner)) { if (!bRenderer) Script(ObjectField(S->Struct,H.GetRawPtr(I),TEXT("Script")), bSelected); }
                else if(FObjectPropertyBase* P=CastField<FObjectPropertyBase>(A->Inner))
                {
                    UObject* R=P->GetObjectPropertyValue(H.GetRawPtr(I)); if(!R)continue;
                    if(!bRenderer) Script(ObjectField(R->GetClass(),R,TEXT("Script")), bSelected);
                    else if(Begin(R)) { J RJ=Identity(R); FieldsOf(R->GetClass(),R,RJ,TEXT("renderer")); Renderers.Add(MakeShared<FJsonValueObject>(RJ)); }
                }
            }
        }
        if (bSelected && Wants(TEXT("graphs"))) Graph(ObjectField(O->GetClass(),O,TEXT("GraphSource")));
    }
    void System(UObject* O, const J& Out)
    {
        if (Wants(TEXT("system"))) FieldsOf(O->GetClass(),O,Out,TEXT("system"));
        if (Wants(TEXT("scripts")) || Wants(TEXT("graphs")) || ObjectPaths.Num())
        { Script(ObjectField(O->GetClass(),O,TEXT("SystemSpawnScript"))); Script(ObjectField(O->GetClass(),O,TEXT("SystemUpdateScript"))); }
        if (!Wants(TEXT("system")) && !Wants(TEXT("emitters")) && !Wants(TEXT("renderers")) && !Wants(TEXT("scripts")) && !Wants(TEXT("graphs")) && !ObjectPaths.Num()) return;
        Values Handles; FArrayProperty* A=FindFProperty<FArrayProperty>(O->GetClass(),TEXT("EmitterHandles")); FStructProperty* S=A?CastField<FStructProperty>(A->Inner):nullptr;
        if (Wants(TEXT("system"))) Out->SetBoolField(TEXT("emitter_handles_available"),S!=nullptr);
        if(S)
        {
            FScriptArrayHelper H(A,A->ContainerPtrToValuePtr<void>(O));
            for(int32 I=0;I<H.Num();++I)
            {
                void* D=H.GetRawPtr(I);
                if (Wants(TEXT("system"))) { J V=MakeShared<FJsonObject>(); FieldsOf(S->Struct,D,V,TEXT("emitter_handle")); Handles.Add(MakeShared<FJsonValueObject>(V)); }
                if (Wants(TEXT("emitters")) || Wants(TEXT("renderers")) || Wants(TEXT("scripts")) || Wants(TEXT("graphs")) || ObjectPaths.Num()) Emitter(ObjectField(S->Struct,D,TEXT("Instance")));
            }
        }
        if (Wants(TEXT("system"))) Out->SetArrayField(TEXT("emitter_handles"),Handles);
    }
};
}

bool InspectNiagaraAsset(const FResolvedAsset& Resolved, const TArray<FString>& Sections,
    const TArray<FString>& ObjectPaths, const FReadFieldSets& FieldSets, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error)
{
    using namespace NiagaraInspection;
    bPartial = false;
    UObject* O=Resolved.Asset;
    if(!O) { Error=TEXT("asset_not_loaded"); return false; }
    const FString AssetKind=NiagaraAssetKind(O->GetClass()->GetName());
    if(AssetKind.IsEmpty() || O->GetClass()->GetOutermost()->GetName()!=TEXT("/Script/Niagara")) { Error=TEXT("unsupported_niagara_asset_class"); return false; }
    Report->SetStringField(TEXT("asset"),Path(O)); Report->SetStringField(TEXT("asset_class"),Path(O->GetClass())); Report->SetStringField(TEXT("asset_kind"),AssetKind); Report->SetBoolField(TEXT("dirty"),O->GetOutermost()->IsDirty());
    ReflectedFields::EchoFieldSets(FieldSets, Report);
    Reader R(Sections, ObjectPaths, FieldSets); J Detail=R.Identity(O);
    if(AssetKind==TEXT("niagara_system")) R.System(O,Detail); else if(AssetKind==TEXT("niagara_emitter")) R.Emitter(O); else R.Script(O);
    if (R.Wants(TEXT("emitters"))) Detail->SetArrayField(TEXT("emitters"),R.Emitters);
    if (R.Wants(TEXT("scripts"))) Detail->SetArrayField(TEXT("scripts"),R.Scripts);
    if (R.Wants(TEXT("graphs"))) Detail->SetArrayField(TEXT("graphs"),R.Graphs);
    if (R.Wants(TEXT("renderers"))) Detail->SetArrayField(TEXT("renderers"),R.Renderers);
    Values RequestedSections, RequestedPaths, Unmatched;
    for (const FString& Section : Sections) RequestedSections.Add(MakeShared<FJsonValueString>(Section));
    for (const FString& Requested : ObjectPaths) { RequestedPaths.Add(MakeShared<FJsonValueString>(Requested)); if (!R.Matched.Contains(Requested)) Unmatched.Add(MakeShared<FJsonValueString>(Requested)); }
    Report->SetArrayField(TEXT("requested_sections"), RequestedSections); Report->SetArrayField(TEXT("requested_object_paths"), RequestedPaths); Report->SetArrayField(TEXT("unmatched_object_paths"), Unmatched);
    Detail->SetBoolField(TEXT("partial"), R.Writer.IsPartial());
    Report->SetObjectField(TEXT("niagara"),Detail);
    bPartial = R.Writer.IsPartial() || Unmatched.Num() > 0;
    return true;
}

#if WITH_DEV_AUTOMATION_TESTS
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FNiagaraSelectorTest, "UE427EditorBridge.Niagara.Selectors", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FNiagaraSelectionTest, "UE427EditorBridge.Niagara.SelectionTraversal", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FNiagaraSelectorTest::RunTest(const FString& Parameters)
{
    TSharedRef<FJsonObject> Request = MakeShared<FJsonObject>(); TArray<FString> Sections, Paths; FString Error;
    TestTrue(TEXT("omitted selectors accepted"), ParseNiagaraSelectors(Request, Sections, Paths, Error));
    TestTrue(TEXT("default excludes scripts and graphs"), Sections.Num() == 3 && !Sections.Contains(TEXT("scripts")) && !Sections.Contains(TEXT("graphs")));
    Request->SetArrayField(TEXT("sections"), {MakeShared<FJsonValueString>(TEXT("graphs"))});
    TestTrue(TEXT("graph only accepted"), ParseNiagaraSelectors(Request, Sections, Paths, Error));
    TestTrue(TEXT("only requested section retained"), Sections.Num() == 1 && Sections[0] == TEXT("graphs"));
    Request->SetArrayField(TEXT("object_paths"), {MakeShared<FJsonValueString>(TEXT("/Game/X.X:E")), MakeShared<FJsonValueString>(TEXT("/game/x.x:e"))});
    TestFalse(TEXT("case insensitive duplicate paths rejected"), ParseNiagaraSelectors(Request, Sections, Paths, Error));
    Request->RemoveField(TEXT("object_paths")); Request->SetArrayField(TEXT("sections"), {});
    TestFalse(TEXT("empty sections rejected"), ParseNiagaraSelectors(Request, Sections, Paths, Error));
    return true;
}

bool FNiagaraSelectionTest::RunTest(const FString& Parameters)
{
    using namespace NiagaraInspection;
    UClass* SystemClass = FindObject<UClass>(nullptr, TEXT("/Script/Niagara.NiagaraSystem"));
    UClass* EmitterClass = FindObject<UClass>(nullptr, TEXT("/Script/Niagara.NiagaraEmitter"));
    UClass* ScriptClass = FindObject<UClass>(nullptr, TEXT("/Script/Niagara.NiagaraScript"));
    if (!SystemClass || !EmitterClass || !ScriptClass)
    {
        AddError(TEXT("Niagara fixture classes unavailable; selection test cannot run"));
        return false;
    }
    const FArrayProperty* Handles = FindFProperty<FArrayProperty>(SystemClass, TEXT("EmitterHandles"));
    const FStructProperty* HandleStruct = Handles ? CastField<FStructProperty>(Handles->Inner) : nullptr;
    FObjectPropertyBase* Instance = HandleStruct ? FindFProperty<FObjectPropertyBase>(HandleStruct->Struct, TEXT("Instance")) : nullptr;
    FStructProperty* SpawnProps = FindFProperty<FStructProperty>(EmitterClass, TEXT("SpawnScriptProps"));
    FObjectPropertyBase* ScriptField = SpawnProps ? FindFProperty<FObjectPropertyBase>(SpawnProps->Struct, TEXT("Script")) : nullptr;
    if (!Handles || !HandleStruct || !Instance || !SpawnProps || !ScriptField)
    {
        AddError(TEXT("Niagara fixture reflected properties unavailable; selection test cannot run"));
        return false;
    }
    UObject* System = NewObject<UObject>(GetTransientPackage(), SystemClass);
    UObject* Emitter = NewObject<UObject>(System, EmitterClass, TEXT("FixtureEmitter"));
    UObject* ChildScript = NewObject<UObject>(Emitter, ScriptClass, TEXT("FixtureChildScript"));
    UObject* UnrelatedScript = NewObject<UObject>(GetTransientPackage(), ScriptClass, TEXT("FixtureUnrelatedScript"));
    if (!System || !Emitter || !ChildScript || !UnrelatedScript)
    {
        AddError(TEXT("Could not instantiate transient Niagara fixture objects"));
        return false;
    }
    FScriptArrayHelper HandleArray(Handles, Handles->ContainerPtrToValuePtr<void>(System));
    const int32 HandleIndex = HandleArray.AddValue();
    Instance->SetObjectPropertyValue(Instance->ContainerPtrToValuePtr<void>(HandleArray.GetRawPtr(HandleIndex)), Emitter);
    void* Props = SpawnProps->ContainerPtrToValuePtr<void>(Emitter);
    ScriptField->SetObjectPropertyValue(ScriptField->ContainerPtrToValuePtr<void>(Props), ChildScript);

    // New emitters create default scripts in PostInitProperties; keep this fixture deterministic.
    for (const TCHAR* Name : {TEXT("UpdateScriptProps"), TEXT("EmitterSpawnScriptProps"), TEXT("EmitterUpdateScriptProps")})
    {
        FStructProperty* OtherProps = FindFProperty<FStructProperty>(EmitterClass, Name);
        FObjectPropertyBase* OtherScript = OtherProps ? FindFProperty<FObjectPropertyBase>(OtherProps->Struct, TEXT("Script")) : nullptr;
        if (!OtherScript) { AddError(TEXT("Default emitter script fixture field unavailable")); return false; }
        OtherScript->SetObjectPropertyValue(OtherScript->ContainerPtrToValuePtr<void>(OtherProps->ContainerPtrToValuePtr<void>(Emitter)), nullptr);
    }
    FObjectPropertyBase* SystemScript = FindFProperty<FObjectPropertyBase>(SystemClass, TEXT("SystemSpawnScript"));
    if (!SystemScript) { AddError(TEXT("System script fixture field unavailable")); return false; }
    SystemScript->SetObjectPropertyValue(SystemScript->ContainerPtrToValuePtr<void>(System), UnrelatedScript);

    TArray<FString> EmittersOnly = {TEXT("emitters")};
    TArray<FString> ScriptsOnly = {TEXT("scripts")};
    const TArray<FString> SelectedEmitterPath = {Path(Emitter)};
    const TArray<FString> SelectedScriptPath = {Path(ChildScript)};
    const FReadFieldSets FieldSets;
    Reader EmitterSelection(EmittersOnly, SelectedEmitterPath, FieldSets);
    EmitterSelection.System(System, MakeShared<FJsonObject>());
    TestEqual(TEXT("selected emitter is emitted"), EmitterSelection.Emitters.Num(), 1);
    TestTrue(TEXT("selected emitter path matched"), EmitterSelection.Matched.Contains(Path(Emitter)));

    Reader DescendantSelection(ScriptsOnly, SelectedEmitterPath, FieldSets);
    DescendantSelection.System(System, MakeShared<FJsonObject>());
    TestEqual(TEXT("selected emitter includes child script"), DescendantSelection.Scripts.Num(), 1);
    TestTrue(TEXT("child script path emitted"), DescendantSelection.Scripts.Num() == 1 && DescendantSelection.Scripts[0].Get()->AsObject()->GetStringField(TEXT("path")) == Path(ChildScript));
    TestFalse(TEXT("unrelated script excluded"), DescendantSelection.Matched.Contains(Path(UnrelatedScript)));

    TArray<FString> EmittersAndScripts = {TEXT("emitters"), TEXT("scripts")};
    Reader ScriptOnlySelection(EmittersAndScripts, SelectedScriptPath, FieldSets);
    ScriptOnlySelection.System(System, MakeShared<FJsonObject>());
    TestEqual(TEXT("script-only selection emits exact descendant"), ScriptOnlySelection.Scripts.Num(), 1);
    TestTrue(TEXT("script-only result is selected child"), ScriptOnlySelection.Scripts.Num() == 1 && ScriptOnlySelection.Scripts[0]->AsObject()->GetStringField(TEXT("path")) == Path(ChildScript));
    TestTrue(TEXT("script-only selection does not emit parent emitter"), ScriptOnlySelection.Emitters.Num() == 0);
    TestFalse(TEXT("script-only selection excludes unrelated script"), ScriptOnlySelection.Matched.Contains(Path(UnrelatedScript)));
    return true;
}
#endif
