#include "DataStructure.h"
#include "ComponentScalar.h"
#include "BatchScalarParsing.h"
#include "DataStructValue.h"
#include "DataContainerValue.h"
#include "DataReferenceValue.h"
#include "DataAssetResolver.h"
#include "DataRowValue.h"
#include "DataScalarValue.h"
#include "Serialization/JsonSerializer.h"
#include "Engine/DataAsset.h"
#include "Engine/DataTable.h"
#include "Misc/PackageName.h"
#include "ReflectedFields.h"
#include "ReflectedValueWriter.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"

bool ReadDataStructure(const FString& AssetPath, const FString& Row, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const FString ObjectPath = AssetPath + TEXT(".") + FPackageName::GetShortName(AssetPath);
    const FDataAssetResolution Resolution = ResolveDataAssetTarget(ObjectPath); UObject* Asset = Resolution.Object;
    Out->SetStringField(TEXT("asset"), ObjectPath); Out->SetBoolField(TEXT("target_was_resident"), Resolution.bWasResident); Out->SetBoolField(TEXT("target_load_attempted"), Resolution.bLoadAttempted); Out->SetBoolField(TEXT("target_loaded_by_request"), Resolution.bTargetReturnedByLoad); Out->SetBoolField(TEXT("dependency_load_attempted"), false); Out->SetBoolField(TEXT("possibly_modified"), Resolution.bLoadAttempted); Out->SetBoolField(TEXT("load_may_modify_other_assets"), Resolution.bLoadAttempted); Out->SetStringField(TEXT("possibly_modified_asset"), Resolution.bLoadAttempted ? AssetPath : TEXT(""));
    if (!Asset) { Error = Resolution.Error.IsEmpty() ? TEXT("data_asset_unavailable") : Resolution.Error; return false; }
    if (!IsValid(Asset) || Asset->IsUnreachable() || Asset->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) || Asset->GetOuter() != Asset->GetOutermost() || Asset->GetOutermost() == GetTransientPackage() || Asset->GetPathName() != ObjectPath) { Error = TEXT("data_asset_not_resident_or_instance"); return false; }
    UDataTable* Table = Cast<UDataTable>(Asset);
    if ((Table && Table->GetClass() != UDataTable::StaticClass()) || (!Table && !Asset->IsA<UDataAsset>())) { Error = TEXT("unsupported_data_asset_type"); return false; }
    if (!Table && !Row.IsEmpty()) { Error = TEXT("row_requires_data_table"); return false; }
    UStruct* Type = Table ? static_cast<UStruct*>(Table->RowStruct) : static_cast<UStruct*>(Asset->GetClass());
    if (!IsValid(Type)) { Error = TEXT("data_row_struct_unavailable"); return false; }
    const void* Container = Table ? nullptr : Asset;
    FPropertyReadBudget Limits; FPropertyReadBudgetState Budget(Limits);
    TArray<TSharedPtr<FJsonValue>> RowNames; bool bRowsTruncated = false;
    if (Table) {
        for (const auto& Pair : Table->GetRowMap()) { if (RowNames.Num() == 128 || !Budget.Charge(16, 1) || !Budget.String(Pair.Key.ToString())) { bRowsTruncated = true; break; } RowNames.Add(MakeShared<FJsonValueString>(Pair.Key.ToString())); }
        if (!Row.IsEmpty()) { FName Key(*Row, FNAME_Find); uint8* const* Found = Key != NAME_None && Key.ToString() == Row ? Table->GetRowMap().Find(Key) : nullptr; if (!Found || !*Found) { Error = TEXT("data_row_not_found"); return false; } Container = *Found; }
        Out->SetStringField(TEXT("row_struct"), Type->GetPathName()); Out->SetArrayField(TEXT("row_names"), RowNames); Out->SetNumberField(TEXT("row_count"), Table->GetRowMap().Num());
    }
    FReflectedValueWriter Writer(ReflectedValuePolicy(EReflectedValueScope::Data), &Budget);
    TArray<FProperty*> Properties; TArray<TSharedPtr<FJsonValue>> Fields, Values; bool bFieldsTruncated = false;
    for (TFieldIterator<FProperty> It(Type, EFieldIteratorFlags::IncludeSuper); It; ++It) {
        FProperty* Property = *It; if (!ReflectedFields::Eligible(Property)) continue;
        if (Properties.Num() == 128 || !Budget.Charge(64, 1) || !Budget.String(Property->GetName()) || !Budget.String(Property->GetOwnerStruct() ? Property->GetOwnerStruct()->GetPathName() : FString())) { bFieldsTruncated = true; break; }
        Properties.Add(Property); Fields.Add(MakeShared<FJsonValueObject>(ReflectedFields::Descriptor(Property)));
        if (Container) {
            auto Value = MakeShared<FJsonObject>(); Value->SetStringField(TEXT("name"), Property->GetName()); const void* Address = Property->ContainerPtrToValuePtr<void>(Container);
            FReflectedValueResult Reflected = Writer.Write(Property, Address); Value->SetField(TEXT("value"), Reflected.Value);
            if (CastField<FStructProperty>(Property)) {
                if (Budget.bExhausted || Reflected.bPartial) Value->SetStringField(TEXT("struct_value_status"), TEXT("incomplete"));
                else { FString SnapshotError; auto Typed = SnapshotDataStructValue(Property, Address, SnapshotError); FString Encoded;
                    if (!Typed.IsValid()) Value->SetStringField(TEXT("struct_value_status"), SnapshotError == TEXT("data_snapshot_incomplete") ? TEXT("incomplete") : TEXT("unsupported"));
                    else if (!FJsonSerializer::Serialize(Typed.ToSharedRef(), TJsonWriterFactory<>::Create(&Encoded)) || !Budget.String(Encoded)) Value->SetStringField(TEXT("struct_value_status"), TEXT("incomplete"));
                    else { Value->SetStringField(TEXT("struct_value_status"), TEXT("complete")); Value->SetObjectField(TEXT("struct_value"), Typed.ToSharedRef()); }
                }
            }
            if (CastField<FArrayProperty>(Property) || CastField<FSetProperty>(Property) || CastField<FMapProperty>(Property)) {
                if (Budget.bExhausted || Reflected.bPartial) Value->SetStringField(TEXT("container_value_status"), TEXT("incomplete"));
                else { bool Limited = false; auto Typed = SnapshotDataContainerValue(Property, Address, &Limited); FString Encoded;
                    if (!Typed.IsValid() || !DataContainerValueMatches(Property, Address, Typed)) Value->SetStringField(TEXT("container_value_status"), Limited ? TEXT("incomplete") : TEXT("unsupported"));
                    else if (!FJsonSerializer::Serialize(Typed.ToSharedRef(), TJsonWriterFactory<>::Create(&Encoded)) || !Budget.String(Encoded)) Value->SetStringField(TEXT("container_value_status"), TEXT("incomplete"));
                    else { Value->SetStringField(TEXT("container_value_status"), TEXT("complete")); Value->SetObjectField(TEXT("container_value"), Typed.ToSharedRef()); }
                }
            }
            if (CastField<FObjectPropertyBase>(Property)) {
                if (Budget.bExhausted || Reflected.bPartial) Value->SetStringField(TEXT("reference_value_status"), TEXT("incomplete"));
                else { FString Verification, Encoded; auto Typed = SnapshotDataReferenceValue(Property, Address, Verification);
                    if (!Typed.IsValid()) Value->SetStringField(TEXT("reference_value_status"), TEXT("unsupported"));
                    else if (!FJsonSerializer::Serialize(Typed.ToSharedRef(), TJsonWriterFactory<>::Create(&Encoded)) || !Budget.String(Encoded)) Value->SetStringField(TEXT("reference_value_status"), TEXT("incomplete"));
                    else { Value->SetStringField(TEXT("reference_value_status"), TEXT("complete")); Value->SetStringField(TEXT("reference_verification"), Verification); Value->SetObjectField(TEXT("reference_value"), Typed.ToSharedRef()); }
                }
            }
            FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = const_cast<void*>(Address); Location.Chain.Add(Property); FComponentScalar Scalar; FString Ignored;
            if (!Budget.bExhausted && Property->ArrayDim == 1 && ReadComponentScalar(Location, Scalar, Ignored)) {
                auto Typed = DataScalarJson(Scalar); FComponentScalar Parsed;
                if (BlueprintBatchParsing::Scalar(Typed, Parsed) && Budget.Charge(32, 1) && Budget.String(Scalar.Text) && Budget.String(Scalar.EnumPath)) Value->SetObjectField(TEXT("scalar"), Typed);
            }
            Values.Add(MakeShared<FJsonValueObject>(Value));
        }
    }
    Out->SetStringField(TEXT("asset_kind"), Table ? TEXT("data_table") : TEXT("data_asset")); Out->SetStringField(TEXT("asset_class"), Asset->GetClass()->GetPathName()); Out->SetBoolField(TEXT("dirty"), Asset->GetOutermost()->IsDirty());
    Out->SetArrayField(TEXT("fields"), Fields); Out->SetArrayField(TEXT("values"), Values); Out->SetStringField(TEXT("selected_row"), Row); Out->SetBoolField(TEXT("fields_truncated"), bFieldsTruncated); Out->SetBoolField(TEXT("rows_truncated"), bRowsTruncated); Out->SetBoolField(TEXT("values_partial"), Writer.IsPartial());
    if (Table) Out->SetObjectField(TEXT("schema_identity"), ReflectedFields::SchemaIdentity(Type, Properties, &Budget));
    if (Table && Container) {
        if (Budget.bExhausted || Writer.IsPartial()) Out->SetStringField(TEXT("row_value_status"), TEXT("incomplete"));
        else { bool Limited = false; auto Typed = SnapshotDataRowValue(Table->RowStruct, Container, &Limited); FString Encoded; if (!Typed.IsValid() || !DataRowValueMatches(Table->RowStruct, Container, Typed)) Out->SetStringField(TEXT("row_value_status"), Limited ? TEXT("incomplete") : TEXT("unsupported")); else if (!FJsonSerializer::Serialize(Typed.ToSharedRef(), TJsonWriterFactory<>::Create(&Encoded)) || !Budget.String(Encoded)) Out->SetStringField(TEXT("row_value_status"), TEXT("incomplete")); else { Out->SetStringField(TEXT("row_value_status"), TEXT("complete")); Out->SetObjectField(TEXT("row_value"), Typed.ToSharedRef()); } }
    }
    const bool bComplete = !bFieldsTruncated && !bRowsTruncated && !Budget.bExhausted && !Writer.IsPartial();
    if (!bComplete) for (const auto& Item : Values) { auto Field = Item.IsValid() ? Item->AsObject() : nullptr; if (Field.IsValid() && Field->HasField(TEXT("struct_value_status"))) { Field->RemoveField(TEXT("struct_value")); Field->SetStringField(TEXT("struct_value_status"), TEXT("incomplete")); } if (Field.IsValid() && Field->HasField(TEXT("container_value_status"))) { Field->RemoveField(TEXT("container_value")); Field->SetStringField(TEXT("container_value_status"), TEXT("incomplete")); } if (Field.IsValid() && Field->HasField(TEXT("reference_value_status"))) { Field->RemoveField(TEXT("reference_value")); Field->RemoveField(TEXT("reference_verification")); Field->SetStringField(TEXT("reference_value_status"), TEXT("incomplete")); } }
    if (!bComplete && Out->HasField(TEXT("row_value_status"))) { Out->RemoveField(TEXT("row_value")); Out->SetStringField(TEXT("row_value_status"), TEXT("incomplete")); }
    Out->SetBoolField(TEXT("budget_exhausted"), Budget.bExhausted);
    Out->SetBoolField(TEXT("complete_for_scope"), bComplete); Error.Reset(); return true;
}
