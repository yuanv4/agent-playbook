#include "DataInspection.h"
#include "BridgeUtils.h"
#include "ReflectedValueWriter.h"
#include "ReflectedFields.h"
#include "Engine/DataAsset.h"
#include "Engine/DataTable.h"
#include "UObject/UnrealType.h"
#include "UObject/Package.h"

namespace DataInspection
{
using J = TSharedRef<FJsonObject>;
using A = TArray<TSharedPtr<FJsonValue>>;

FJsonValues Strings(const TArray<FString>& Names)
{
    FJsonValues Result;
    for (const FString& Name : Names) AddString(Result, Name);
    return Result;
}
}

bool InspectDataAsset(const FResolvedAsset& Resolved, const TArray<FString>& PropertyNames,
    const TArray<FString>& RowNames, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error)
{
    using namespace DataInspection;
    bPartial = false;
    UObject* Asset = Resolved.Asset;
    if (!Asset) { Error = TEXT("asset_not_loaded"); return false; }
    FReflectedValueWriter Writer(ReflectedValuePolicy(EReflectedValueScope::Data));
    UDataTable* Table=Cast<UDataTable>(Asset);
    if (Table && Table->GetClass()!=UDataTable::StaticClass()) { Error=TEXT("unsupported_data_table_subclass"); return false; }
    if (!Table && !Asset->IsA<UDataAsset>()) { Error=TEXT("unsupported_data_asset_type"); return false; }
    if (!Table && RowNames.Num()) { Error=TEXT("row_names_require_data_table"); return false; }
    const UStruct* Type=Table ? static_cast<const UStruct*>(Table->GetRowStruct()) : static_cast<const UStruct*>(Asset->GetClass());
    if (!Type) { Error=TEXT("data_table_row_struct_missing"); return false; }
    Report->SetStringField(TEXT("asset"),Asset->GetPathName());
    Report->SetStringField(TEXT("asset_class"),Asset->GetClass()->GetPathName());
    Report->SetBoolField(TEXT("dirty"),Asset->GetOutermost()->IsDirty());
    Report->SetStringField(TEXT("asset_kind"),Table ? TEXT("data_table") : TEXT("data_asset"));
    J Data=MakeShared<FJsonObject>(); A Schema; TArray<FProperty*> Selected; TSet<FName> Matched;
    for (FProperty* P : ReflectedFields::Select(Type, PropertyNames, true))
    {
        Matched.Add(P->GetFName()); Selected.Add(P);
        J Field=ReflectedFields::Descriptor(P); Field->RemoveField(TEXT("declaration_owner"));
        Schema.Add(MakeShared<FJsonValueObject>(Field));
    }
    Data->SetArrayField(TEXT("schema"),Schema); Data->SetBoolField(TEXT("schema_complete"),true);
    if (Table)
    {
        Data->SetObjectField(TEXT("schema_identity"), ReflectedFields::SchemaIdentity(Type, Selected));
    }
    if (PropertyNames.Num()) { Report->SetArrayField(TEXT("requested_property_names"),Strings(PropertyNames)); A Missing,Unexamined; for (const FString& Name:PropertyNames) { FName Key(*Name,FNAME_Find); if (!Name.Equals(Key.ToString(),ESearchCase::IgnoreCase) || !Matched.Contains(Key)) Missing.Add(MakeShared<FJsonValueString>(Name)); } Report->SetArrayField(TEXT("unmatched_property_names"),Missing); Report->SetArrayField(TEXT("unexamined_property_names"),Unexamined); }
    const auto ReadProperties=[&](const void* Container) { A Properties; for (FProperty* P:Selected) { J V=MakeShared<FJsonObject>(); V->SetStringField(TEXT("name"),P->GetName()); V->SetField(TEXT("value"),Writer.Write(P,P->ContainerPtrToValuePtr<void>(Container)).Value); Properties.Add(MakeShared<FJsonValueObject>(V)); } return Properties; };
    if (!Table) Data->SetArrayField(TEXT("properties"),ReadProperties(Asset));
    else
    {
        Data->SetStringField(TEXT("row_struct"),Type->GetPathName()); A Rows,Missing,Unexamined;
        const TMap<FName,uint8*>& Map=Table->GetRowMap();
        const auto AddRow=[&](FName Name, uint8* Pointer) { if (!Pointer) { Error=TEXT("data_table_null_row"); return false; } FString Label=Name.ToString(); J Row=MakeShared<FJsonObject>(); Row->SetStringField(TEXT("name"),Label); Row->SetArrayField(TEXT("properties"),ReadProperties(Pointer)); Rows.Add(MakeShared<FJsonValueObject>(Row)); return true; };
        if (RowNames.Num()) { Report->SetArrayField(TEXT("requested_row_names"),Strings(RowNames)); for (const FString& Name:RowNames) { FName Key(*Name,FNAME_Find); uint8* const* Found=Name.Equals(Key.ToString(),ESearchCase::IgnoreCase) ? Map.Find(Key) : nullptr; if (!Found) Missing.Add(MakeShared<FJsonValueString>(Name)); else if (!AddRow(Key,*Found)) return false; if (!Error.IsEmpty()) return false; } Report->SetArrayField(TEXT("unmatched_row_names"),Missing); Report->SetArrayField(TEXT("unexamined_row_names"),Unexamined); }
        else { for (const auto& Pair:Map) if (!AddRow(Pair.Key,Pair.Value)) return false; }
        Data->SetBoolField(TEXT("rows_truncated"),false);
        Data->SetNumberField(TEXT("row_count"),Map.Num()); Data->SetArrayField(TEXT("rows"),Rows);
    }
    Data->SetBoolField(TEXT("budget_exhausted"),false);
    Report->SetObjectField(TEXT("data"),Data);
    bPartial = Writer.IsPartial();
    return true;
}
