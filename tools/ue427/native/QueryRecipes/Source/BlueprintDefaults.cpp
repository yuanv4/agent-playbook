#include "BlueprintDefaults.h"
#include "BridgeUtils.h"
#include "ReflectedValueWriter.h"
#include "ReflectedFields.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SimpleConstructionScript.h"
#include "Engine/SCS_Node.h"
#include "Engine/InheritableComponentHandler.h"
#include "Components/ActorComponent.h"
#include "Components/SceneComponent.h"
#include "UObject/UnrealType.h"
#include "Misc/ConfigCacheIni.h"

namespace BlueprintDefaults
{
using J = TSharedRef<FJsonObject>;
using A = TArray<TSharedPtr<FJsonValue>>;
FString Path(const UObject* O) { return O ? O->GetPathName() : FString(); }
// Read the existing reflected pointer; GetInheritableComponentHandler(false) calls PreloadAll.
UInheritableComponentHandler* Handler(UBlueprintGeneratedClass* C)
{
    FObjectPropertyBase* P=C?FindFProperty<FObjectPropertyBase>(C->GetClass(),TEXT("InheritableComponentHandler")):nullptr;
    return P?Cast<UInheritableComponentHandler>(P->GetObjectPropertyValue(P->ContainerPtrToValuePtr<void>(C))):nullptr;
}
UActorComponent* Effective(USCS_Node* N, UBlueprintGeneratedClass* Target, bool Enabled, bool& Cycle)
{
    TSet<UBlueprintGeneratedClass*> Seen;
    if(Enabled) for(UBlueprintGeneratedClass* C=Target; C && C->SimpleConstructionScript!=N->GetSCS(); C=Cast<UBlueprintGeneratedClass>(C->GetSuperClass()))
    {
        if(Seen.Contains(C)){Cycle=true;return nullptr;}
        Seen.Add(C);
        if(UInheritableComponentHandler* H=Handler(C)) { for(auto I=H->CreateRecordIterator();I;++I) {if(I->ComponentKey.Match(FComponentKey(N)) && I->ComponentTemplate) return I->ComponentTemplate;} }
    }
    return N->ComponentTemplate;
}
struct Reader
{
    FReflectedValueWriter Writer;
    bool ResolutionCycle=false; TSet<FString> Wanted,Matched;
    Reader() : Writer(ReflectedValuePolicy(EReflectedValueScope::Defaults)) {}
    J Properties(UObject* O,UObject* Parent)
    {
        J Out=MakeShared<FJsonObject>();A Values;Out->SetBoolField(TEXT("available"),O!=nullptr);Out->SetStringField(TEXT("path"),Path(O));Out->SetStringField(TEXT("baseline_path"),Path(Parent));
        if(O) for(FProperty* P : ReflectedFields::Select(O->GetClass(), TArray<FString>()))
        {
            if(!ReflectedFields::Eligible(P))continue; const FString Key=P->GetName().ToLower();if(Wanted.Num() && !Wanted.Contains(Key))continue;
            J V=ReflectedFields::Descriptor(P);V->RemoveField(TEXT("array_dim"));
            const FReflectedValueResult Current=Writer.Write(P,P->ContainerPtrToValuePtr<void>(O));V->SetField(TEXT("value"),Current.Value);V->SetBoolField(TEXT("value_budget_incomplete"),false);
            // Compare reflected serialized values, not Identical() which may invoke custom native struct equality.
            if(Parent && Parent->IsA(Cast<UClass>(P->GetOwnerStruct())))
            {
                const FReflectedValueResult Baseline=Writer.Write(P,P->ContainerPtrToValuePtr<void>(Parent));
                FString X,Y;auto WX=TJsonWriterFactory<>::Create(&X);auto WY=TJsonWriterFactory<>::Create(&Y);FJsonSerializer::Serialize(Current.Value,TEXT(""),WX);FJsonSerializer::Serialize(Baseline.Value,TEXT(""),WY);
                if(!Current.bPartial && !Baseline.bPartial && !Current.bUnordered && !Baseline.bUnordered && !X.Contains(TEXT("\"omitted\""))&&!Y.Contains(TEXT("\"omitted\""))&&!X.Contains(TEXT("__omitted"))&&!Y.Contains(TEXT("__omitted")))V->SetBoolField(TEXT("differs_from_parent"),X!=Y);else V->SetStringField(TEXT("comparison_unavailable"),TEXT("value_omitted_or_unordered_container"));
            }
            else V->SetStringField(TEXT("comparison_unavailable"),TEXT("no_compatible_parent_baseline"));
            Values.Add(MakeShared<FJsonValueObject>(V));Matched.Add(Key);
        }
        Out->SetArrayField(TEXT("properties"),Values);Out->SetBoolField(TEXT("budget_exhausted"),false);return Out;
    }
};
}

bool InspectBlueprintDefaults(UBlueprint* BP,const TSharedRef<FJsonObject>& Report,const TArray<FString>& Names,FString& Error)
{
    using namespace BlueprintDefaults;Reader R;for(const FString& N:Names)R.Wanted.Add(N.ToLower());J Out=MakeShared<FJsonObject>();
    UClass* C=BP->GeneratedClass;UBlueprintGeneratedClass* BGC=Cast<UBlueprintGeneratedClass>(C);UClass* Parent=C?C->GetSuperClass():nullptr;UObject* CDO=C?C->GetDefaultObject(false):nullptr;UObject* ParentCDO=Parent?Parent->GetDefaultObject(false):nullptr;
    Out->SetStringField(TEXT("generated_class"),Path(C));Out->SetNumberField(TEXT("blueprint_status"),static_cast<int32>(BP->Status));Out->SetStringField(TEXT("freshness"),BP->Status==BS_UpToDate||BP->Status==BS_UpToDateWithWarnings?TEXT("status_up_to_date_not_independently_recompiled"):TEXT("generated_snapshot_may_differ_from_authored_blueprint"));
    Out->SetObjectField(TEXT("cdo"),R.Properties(CDO,ParentCDO)); A Chain,Components,Records;TSet<UClass*> SeenClasses;bool ClassCycle=false;bool Enabled=false;GConfig->GetBool(TEXT("Kismet"),TEXT("bEnableInheritableComponents"),Enabled,GEngineIni);Out->SetBoolField(TEXT("inheritable_components_enabled"),Enabled);
    for(UClass* K=C;K;K=K->GetSuperClass())
    {
        if(SeenClasses.Contains(K)){ClassCycle=true;break;} SeenClasses.Add(K);
        Chain.Add(MakeShared<FJsonValueString>(Path(K)));UBlueprintGeneratedClass* BK=Cast<UBlueprintGeneratedClass>(K);if(!BK)continue;
        if(UInheritableComponentHandler* H=Handler(BK))for(auto I=H->CreateRecordIterator();I;++I){J V=MakeShared<FJsonObject>();V->SetStringField(TEXT("record_owner_class"),Path(BK));V->SetStringField(TEXT("component_declaration_class"),Path(I->ComponentKey.GetComponentOwner()));V->SetStringField(TEXT("variable_name"),I->ComponentKey.GetSCSVariableName().ToString());V->SetStringField(TEXT("guid"),I->ComponentKey.GetAssociatedGuid().ToString());V->SetStringField(TEXT("template"),Path(I->ComponentTemplate));Records.Add(MakeShared<FJsonValueObject>(V));}
        // Traverse stored root/child arrays; GetAllNodes() may lazily rebuild its cache.
        if(!BK->SimpleConstructionScript)continue;TArray<USCS_Node*> Queue;for(USCS_Node* Root:BK->SimpleConstructionScript->GetRootNodes()){Queue.Add(Root);}TMap<USCS_Node*,USCS_Node*> Parents;TSet<USCS_Node*> Seen;
        for(int32 I=0;I<Queue.Num();++I){USCS_Node* N=Queue[I];if(!N||Seen.Contains(N))continue;Seen.Add(N);for(USCS_Node* Child:N->ChildNodes){Queue.Add(Child);Parents.Add(Child,N);}J V=MakeShared<FJsonObject>();V->SetStringField(TEXT("kind"),TEXT("scs_template"));V->SetStringField(TEXT("node"),Path(N));V->SetStringField(TEXT("variable_name"),N->GetVariableName().ToString());V->SetStringField(TEXT("guid"),N->VariableGuid.ToString());V->SetStringField(TEXT("declaration_owner"),Path(BK));V->SetBoolField(TEXT("inherited"),BK!=BGC);V->SetStringField(TEXT("parent_node"),Path(Parents.FindRef(N)));V->SetStringField(TEXT("external_parent_name"),N->ParentComponentOrVariableName.ToString());V->SetStringField(TEXT("external_parent_owner"),N->ParentComponentOwnerClassName.ToString());V->SetBoolField(TEXT("external_parent_native"),N->bIsParentComponentNative);V->SetStringField(TEXT("attach_socket"),N->AttachToName.ToString());bool ResolutionCycle=false;UActorComponent* T=Effective(N,BGC,Enabled,ResolutionCycle);UActorComponent* Base=BK!=BGC?Effective(N,Cast<UBlueprintGeneratedClass>(Parent),Enabled,ResolutionCycle):nullptr;R.ResolutionCycle|=ResolutionCycle;V->SetBoolField(TEXT("resolution_limit_reached"),false);V->SetBoolField(TEXT("resolution_cycle_detected"),ResolutionCycle);V->SetStringField(TEXT("declaration_template"),Path(N->ComponentTemplate));V->SetObjectField(TEXT("effective_template"),R.Properties(T,Base));V->SetBoolField(TEXT("effective_template_is_override"),T && T!=N->ComponentTemplate);Components.Add(MakeShared<FJsonValueObject>(V));}
    }
    if(CDO){TArray<UObject*> Subobjects;CDO->GetDefaultSubobjects(Subobjects);for(UObject* S:Subobjects){UActorComponent* AC=Cast<UActorComponent>(S);if(!AC||S->GetOuter()!=CDO)continue;UObject* Base=ParentCDO?FindObjectFast<UObject>(ParentCDO,S->GetFName()):nullptr;if(Base && Base->GetClass()!=S->GetClass())Base=nullptr;J V=MakeShared<FJsonObject>();V->SetStringField(TEXT("kind"),TEXT("cdo_default_subobject"));V->SetStringField(TEXT("name"),S->GetName());V->SetStringField(TEXT("creation_method"),FString::FromInt(static_cast<int32>(AC->CreationMethod)));if(USceneComponent* Scene=Cast<USceneComponent>(AC))V->SetStringField(TEXT("attach_parent"),Path(Scene->GetAttachParent()));V->SetObjectField(TEXT("effective_template"),R.Properties(S,Base));Components.Add(MakeShared<FJsonValueObject>(V));}}
    Out->SetBoolField(TEXT("scs_available"),BGC!=nullptr);Out->SetBoolField(TEXT("scs_queue_limit_reached"),false);Out->SetArrayField(TEXT("class_chain"),Chain);Out->SetArrayField(TEXT("components"),Components);Out->SetArrayField(TEXT("override_records"),Records);Out->SetBoolField(TEXT("component_limit_reached"),false);Out->SetBoolField(TEXT("record_limit_reached"),false);Out->SetBoolField(TEXT("class_limit_reached"),false);Out->SetBoolField(TEXT("property_budget_exhausted"),false);
    Out->SetBoolField(TEXT("class_cycle_detected"),ClassCycle);
    if(Names.Num()){A Requested,Unmatched,Unexamined;const bool Incomplete=R.ResolutionCycle||ClassCycle;for(const FString& N:Names){Requested.Add(MakeShared<FJsonValueString>(N));if(!R.Matched.Contains(N.ToLower()))(Incomplete?Unexamined:Unmatched).Add(MakeShared<FJsonValueString>(N));}Report->SetArrayField(TEXT("requested_property_names"),Requested);Report->SetArrayField(TEXT("unmatched_property_names"),Unmatched);Report->SetArrayField(TEXT("unexamined_property_names"),Unexamined);}
    Report->SetObjectField(TEXT("defaults"),Out);
    return true;
}
