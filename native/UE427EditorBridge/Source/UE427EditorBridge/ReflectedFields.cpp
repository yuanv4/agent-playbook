#include "ReflectedFields.h"
#include "ReflectedValueWriter.h"
#include "UObject/UnrealType.h"
#include "Engine/UserDefinedStruct.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"

namespace ReflectedFields
{
FProperty* FindExact(const UStruct* Type, const FString& Name, FPropertyReadBudgetState* Budget)
{
    if (Type) for (TFieldIterator<FProperty> It(Type); It; ++It)
    {
        if (Budget && !Budget->Charge(0, 1)) return nullptr;
        if ((*It)->GetName().Equals(Name, ESearchCase::CaseSensitive)) return *It;
    }
    return nullptr;
}
TArray<FProperty*> Select(const UStruct* Type, const TArray<FString>& Names, bool bIgnoreCase)
{
    TArray<FProperty*> Result;
    if (Type) for (TFieldIterator<FProperty> It(Type); It; ++It)
    {
        bool bSelected = Names.Num() == 0;
        for (const FString& Name : Names)
            if ((*It)->GetName().Equals(Name, bIgnoreCase ? ESearchCase::IgnoreCase : ESearchCase::CaseSensitive)) bSelected = true;
        if (bSelected) Result.Add(*It);
    }
    return Result;
}
TSharedRef<FJsonObject> Descriptor(FProperty* Property)
{
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("name"), Property->GetName());
    Out->SetStringField(TEXT("type"), Property->GetClass()->GetName());
    Out->SetStringField(TEXT("declaration_owner"), Property->GetOwnerStruct() ? Property->GetOwnerStruct()->GetPathName() : FString());
    Out->SetNumberField(TEXT("array_dim"), Property->ArrayDim);
    return Out;
}
bool Eligible(FProperty* Property)
{
    return !Property->HasAnyPropertyFlags(CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient)
        && !CastField<FDelegateProperty>(Property) && !CastField<FMulticastDelegateProperty>(Property);
}
void Collect(const UStruct* Type, const void* Data, const TArray<FString>& Names,
    const TSharedRef<FJsonObject>& Out, FReflectedValueWriter& Writer, bool bOmitMissing,
    TArray<TSharedPtr<FJsonValue>>* Missing)
{
    for (const FString& Name : Names)
    {
        FProperty* Property = FindExact(Type, Name);
        if (Property) Out->SetField(Name, Writer.Write(Property, Property->ContainerPtrToValuePtr<void>(Data)).Value);
        else
        {
            if (Missing) Missing->Add(MakeShared<FJsonValueString>(Name));
            if (bOmitMissing) Out->SetField(Name, Writer.Omit(TEXT("field_unavailable")));
        }
    }
}
const TArray<FString>& FieldSet(const FReadFieldSets& Sets, const TCHAR* Key)
{
    static const TArray<FString> Empty;
    const TArray<FString>* Found = Sets.Find(Key);
    return Found ? *Found : Empty;
}
void EchoFieldSets(const FReadFieldSets& Sets, const TSharedRef<FJsonObject>& Report)
{
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    for (const auto& Set : Sets)
    {
        TArray<TSharedPtr<FJsonValue>> Names;
        for (const FString& Name : Set.Value) Names.Add(MakeShared<FJsonValueString>(Name));
        Out->SetArrayField(Set.Key, Names);
    }
    Report->SetObjectField(TEXT("requested_field_sets"), Out);
}
TSharedRef<FJsonObject> SchemaIdentity(const UStruct* Type, const TArray<FProperty*>& Selected, FPropertyReadBudgetState* Budget)
{
    using J = TSharedRef<FJsonObject>;
    using A = TArray<TSharedPtr<FJsonValue>>;
    const UUserDefinedStruct* UserStruct = Cast<UUserDefinedStruct>(Type);
    J Identity = MakeShared<FJsonObject>();
    Identity->SetBoolField(TEXT("is_user_defined_struct"), UserStruct != nullptr);
    bool bIdentityValid = false;
    const auto Step = [&]() { return !Budget || Budget->Charge(32, 1); };
    const auto Incomplete = [&]()
    {
        Identity->SetBoolField(TEXT("identity_valid"), false);
        Identity->SetBoolField(TEXT("identity_complete"), false);
        return Identity;
    };
    if (UserStruct)
    {
        Identity->SetStringField(TEXT("struct_guid"), UserStruct->Guid.ToString(EGuidFormats::Digits).ToLower());
        const UUserDefinedStructEditorData* EditorData = Cast<UUserDefinedStructEditorData>(UserStruct->EditorData);
        TMap<FName, const FStructVariableDescription*> DescriptionsByName;
        TMap<FName, int32> NameCounts;
        TMap<FGuid, int32> GuidCounts;
        bool bDescriptionsValid = EditorData && EditorData->GetOuter() == UserStruct && EditorData->GetOwnerStruct() == UserStruct;
        if (EditorData)
        {
            for (const FStructVariableDescription& Description : EditorData->VariablesDescriptions)
            {
                if (!Step()) return Incomplete();
                ++NameCounts.FindOrAdd(Description.VarName);
                if (!DescriptionsByName.Contains(Description.VarName)) DescriptionsByName.Add(Description.VarName, &Description);
                if (Description.VarGuid.IsValid()) ++GuidCounts.FindOrAdd(Description.VarGuid);
            }
            for (const FStructVariableDescription& Description : EditorData->VariablesDescriptions)
            {
                if (!Step()) return Incomplete();
                if (!Description.VarGuid.IsValid() || NameCounts.FindRef(Description.VarName) != 1 || GuidCounts.FindRef(Description.VarGuid) != 1 || !UserStruct->FindPropertyByName(Description.VarName)) bDescriptionsValid = false;
            }
        }
        TMap<FName, bool> FieldIdentityValid;
        bool bFieldsValid = EditorData != nullptr;
        for (TFieldIterator<FProperty> It(Type); It; ++It)
        {
            if (!Step()) return Incomplete();
            const FName PropertyName = (*It)->GetFName();
            const FStructVariableDescription* const* Found = DescriptionsByName.Find(PropertyName);
            const bool bFieldValid = EditorData && EditorData->GetOuter() == UserStruct && EditorData->GetOwnerStruct() == UserStruct && UserStruct->Status == UDSS_UpToDate && Found && (*Found)->VarGuid.IsValid() && NameCounts.FindRef(PropertyName) == 1 && GuidCounts.FindRef((*Found)->VarGuid) == 1;
            FieldIdentityValid.Add(PropertyName, bFieldValid);
            bFieldsValid &= bFieldValid;
        }
        A IdentityFields;
        for (FProperty* Property : Selected)
        {
            if (!Step()) return Incomplete();
            if (Budget && !Budget->String(Property->GetName())) return Incomplete();
            const FStructVariableDescription* const* Found = DescriptionsByName.Find(Property->GetFName());
            J Field = MakeShared<FJsonObject>();
            Field->SetStringField(TEXT("name"), Property->GetName());
            if (Found) Field->SetStringField(TEXT("guid"), (*Found)->VarGuid.ToString(EGuidFormats::Digits).ToLower());
            Field->SetBoolField(TEXT("identity_valid"), FieldIdentityValid.FindRef(Property->GetFName()) && UserStruct->Guid.IsValid() && UserStruct->Status == UDSS_UpToDate && bFieldsValid && bDescriptionsValid);
            IdentityFields.Add(MakeShared<FJsonValueObject>(Field));
        }
        Identity->SetArrayField(TEXT("fields"), IdentityFields);
        bIdentityValid = UserStruct->Guid.IsValid() && UserStruct->Status == UDSS_UpToDate && bFieldsValid && bDescriptionsValid;
    }
    Identity->SetBoolField(TEXT("identity_valid"), bIdentityValid);
    return Identity;
}
}
