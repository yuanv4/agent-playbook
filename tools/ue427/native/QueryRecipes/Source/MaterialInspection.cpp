#include "MaterialInspection.h"
#include "BridgeUtils.h"
#include "ReflectedValueWriter.h"
#include "ReflectedFields.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstance.h"
#include "Materials/MaterialExpression.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"

namespace MaterialInspection
{
using J = TSharedRef<FJsonObject>;
using A = TArray<TSharedPtr<FJsonValue>>;

struct FReader
{
    FReflectedValueWriter Writer;
    TArray<TPair<const UStruct*, const void*>> ActiveInputs;
    FReader() : Writer(ReflectedValuePolicy(EReflectedValueScope::Material)) {}
    TSharedPtr<FJsonValue> Text(const FString& S) { return MakeShared<FJsonValueString>(S); }
    void Named(const UStruct* Type, const void* Container, const TCHAR* Name, const J& Out)
    {
        ReflectedFields::Collect(Type, Container, {FString(Name)}, Out, Writer, true);
    }
    bool IsInput(const UStruct* Type) const
    {
        TSet<const UStruct*> Seen;
        for (const UStruct* T=Type; T && !Seen.Contains(T); Seen.Add(T), T=T->GetSuperStruct()) if (T->GetFName()==TEXT("ExpressionInput") || T->GetFName()==TEXT("MaterialInput") || T->GetFName()==TEXT("MaterialAttributesInput")) return true;
        return false;
    }
    void Inputs(const UStruct* Type, const void* Container, A& Out)
    {
        for (const auto& Entry : ActiveInputs) if (Entry.Key == Type && Entry.Value == Container) { Out.Add(Writer.Omit(TEXT("cyclic_input_container"))); return; }
        ActiveInputs.Emplace(Type, Container);
        for (TFieldIterator<FProperty> I(Type); I; ++I)
        {
            FProperty* P=*I; FStructProperty* S=CastField<FStructProperty>(P);
            FArrayProperty* Array=CastField<FArrayProperty>(P);
            if (!S && Array) S=CastField<FStructProperty>(Array->Inner);
            if (!S || !S->Struct) continue;
            if (!IsInput(S->Struct))
            {
                const FName StructName=S->Struct->GetFName();
                if (StructName==TEXT("CustomInput") || StructName==TEXT("FunctionExpressionInput"))
                {
                    const void* Nested=P->ContainerPtrToValuePtr<void>(Container);
                    const int32 Count=Array ? FScriptArrayHelper(Array,Nested).Num() : P->ArrayDim;
                    for (int32 Index=0; Index<Count; ++Index)
                    {
                        const void* Element=Array ? FScriptArrayHelper(Array,Nested).GetRawPtr(Index) : static_cast<const uint8*>(Nested)+Index*P->ElementSize;
                        J Item=MakeShared<FJsonObject>(); Item->SetField(TEXT("name"),Text(P->GetName())); Item->SetNumberField(TEXT("index"),Index);
                        Named(S->Struct,Element,StructName==TEXT("CustomInput") ? TEXT("InputName") : TEXT("ExpressionInputId"),Item);
                        A NestedInputs; Inputs(S->Struct,Element,NestedInputs); Item->SetArrayField(TEXT("inputs"),NestedInputs); Out.Add(MakeShared<FJsonValueObject>(Item));
                    }
                }
                continue;
            }
            const void* Data=P->ContainerPtrToValuePtr<void>(Container);
            int32 Count=Array ? FScriptArrayHelper(Array,Data).Num() : P->ArrayDim;
            for (int32 Index=0; Index<Count; ++Index)
            {
                const void* Element=Array ? FScriptArrayHelper(Array,Data).GetRawPtr(Index) : static_cast<const uint8*>(Data)+Index*P->ElementSize;
                J Item=MakeShared<FJsonObject>(); Item->SetField(TEXT("name"),Text(P->GetName()));
                if (Array || P->ArrayDim>1) Item->SetNumberField(TEXT("index"),Index);
                Item->SetField(TEXT("link"),Writer.Write(S,Element,true).Value); Out.Add(MakeShared<FJsonValueObject>(Item));
            }
        }
        ActiveInputs.Pop(false);
    }
};
}

bool InspectMaterialAsset(const FResolvedAsset& Resolved, const FReadFieldSets& FieldSets, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error)
{
    using namespace MaterialInspection;
    bPartial = false;
    UObject* Asset=Resolved.Asset;
    if (!Asset) { Error=TEXT("asset_not_loaded"); return false; }
    UMaterial* Material=Cast<UMaterial>(Asset);
    UMaterialInstance* Instance=Cast<UMaterialInstance>(Asset);
    if (!Material && !Instance) { Error=TEXT("unsupported_material_type"); return false; }
    Report->SetStringField(TEXT("asset"),Asset->GetPathName());
    Report->SetStringField(TEXT("asset_class"),Asset->GetClass()->GetPathName());
    Report->SetBoolField(TEXT("dirty"),Asset->GetOutermost()->IsDirty());
    Report->SetStringField(TEXT("asset_kind"),Material ? TEXT("material") : TEXT("material_instance"));
    ReflectedFields::EchoFieldSets(FieldSets, Report);
    FReader R; J Result=MakeShared<FJsonObject>();
    if (Material)
    {
        J Properties=MakeShared<FJsonObject>();
        ReflectedFields::Collect(Material->GetClass(),Material,ReflectedFields::FieldSet(FieldSets,TEXT("material")),Properties,R.Writer,true);
        Result->SetObjectField(TEXT("properties"),Properties);
        A Inputs, Expressions; R.Inputs(Material->GetClass(),Material,Inputs);
#if WITH_EDITORONLY_DATA
        const int32 Count=Material->Expressions.Num();
        for (int32 Index=0; Index<Count; ++Index)
        {
            UMaterialExpression* Expression=Material->Expressions[Index];
            if (!Expression) { Expressions.Add(MakeShared<FJsonValueNull>()); continue; }
            J Node=MakeShared<FJsonObject>(); Node->SetField(TEXT("path"),R.Text(Expression->GetPathName())); Node->SetField(TEXT("class"),R.Text(Expression->GetClass()->GetPathName()));
            Node->SetStringField(TEXT("guid"),Expression->MaterialExpressionGuid.ToString());
            J Parameters=MakeShared<FJsonObject>();
            ReflectedFields::Collect(Expression->GetClass(),Expression,ReflectedFields::FieldSet(FieldSets,TEXT("expression")),Parameters,R.Writer,false);
            Node->SetObjectField(TEXT("parameters"),Parameters); A NodeInputs; R.Inputs(Expression->GetClass(),Expression,NodeInputs); Node->SetArrayField(TEXT("inputs"),NodeInputs);
            Expressions.Add(MakeShared<FJsonValueObject>(Node));
        }
#else
        Expressions.Add(R.Writer.Omit(TEXT("editor_only_data_unavailable")));
#endif
        Result->SetArrayField(TEXT("expressions"),Expressions); Result->SetArrayField(TEXT("inputs"),Inputs);
    }
    else
    {
        const FString ParentPath=Instance->Parent ? Instance->Parent->GetPathName() : FString();
        Result->SetStringField(TEXT("parent"),ParentPath);
        J Overrides=MakeShared<FJsonObject>();
        TArray<FString> InstanceFields = ReflectedFields::FieldSet(FieldSets,TEXT("instance"));
        const bool bBaseSelected = InstanceFields.Remove(TEXT("BasePropertyOverrides")) > 0;
        ReflectedFields::Collect(Instance->GetClass(),Instance,InstanceFields,Overrides,R.Writer,true);
        const FStaticParameterSet& Static=Instance->GetStaticParameters();
        J StaticValues=MakeShared<FJsonObject>();
        ReflectedFields::Collect(FStaticParameterSet::StaticStruct(),&Static,ReflectedFields::FieldSet(FieldSets,TEXT("static_parameters")),StaticValues,R.Writer,true);
        Overrides->SetObjectField(TEXT("static_parameters"),StaticValues); Result->SetObjectField(TEXT("local_overrides"),Overrides);
        if (bBaseSelected)
        {
            FProperty* Base=ReflectedFields::FindExact(Instance->GetClass(),TEXT("BasePropertyOverrides"));
            TSharedPtr<FJsonValue> BaseValue=Base ? R.Writer.Write(Base,Base->ContainerPtrToValuePtr<void>(Instance)).Value : R.Writer.Omit(TEXT("field_unavailable"));
            const TSharedPtr<FJsonObject>* BaseObject=nullptr;
            if (BaseValue->TryGetObject(BaseObject) && BaseObject && BaseObject->IsValid()) Result->SetObjectField(TEXT("base_property_overrides"),*BaseObject);
            else { J Unavailable=MakeShared<FJsonObject>(); Unavailable->SetField(TEXT("__omitted"),BaseValue); Result->SetObjectField(TEXT("base_property_overrides"),Unavailable); }
        }
    }
    Result->SetBoolField(TEXT("partial"),R.Writer.IsPartial()); Report->SetObjectField(TEXT("material"),Result);
    bPartial = R.Writer.IsPartial();
    return true;
}
