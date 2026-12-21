#include "PropertyInspection.h"
#include "RequestGate.h"
#include "AssetResolver.h"
#include "ReflectedFields.h"
#include "ReflectedValueWriter.h"
#include "Engine/Blueprint.h"
#include "Engine/DataTable.h"
#include "Engine/StaticMesh.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UObject/UObjectGlobals.h"

namespace
{
bool SafeResident(const UObject* Object)
{
    return IsValid(Object) && !Object->HasAnyFlags(RF_NeedLoad | RF_NeedPostLoad | RF_NeedPostLoadSubobjects | RF_BeginDestroyed | RF_FinishDestroyed);
}
bool Allowed(UObject* Object, FString& Error)
{
    if (!SafeResident(Object) || !SafeResident(Object->GetClass())) { Error = TEXT("target_not_ready"); return false; }
    UClass* RepresentedClass = Cast<UClass>(Object);
    if (Object->IsA<UStaticMesh>() || (RepresentedClass && RepresentedClass->IsChildOf(UStaticMesh::StaticClass()))) { Error = TEXT("static_mesh_inspection_disabled_pending_synchronization"); return false; }
    for (UClass* Class = Object->GetClass(); Class; Class = Class->GetSuperClass())
        if (Class->GetOutermost()->GetName() == TEXT("/Script/AssetRegistry"))
        { Error = TEXT("registry_inspection_disabled_pending_synchronization"); return false; }
    for (UClass* Class = RepresentedClass; Class; Class = Class->GetSuperClass())
        if (Class->GetOutermost()->GetName() == TEXT("/Script/AssetRegistry"))
        { Error = TEXT("registry_inspection_disabled_pending_synchronization"); return false; }
    if (Object->GetOutermost()->GetName() == TEXT("/Script/AssetRegistry"))
    { Error = TEXT("registry_inspection_disabled_pending_synchronization"); return false; }
    return true;
}
}

bool InspectProperties(const FValidatedRequest& Request, const FResolvedAsset& Resolved,
    const TSharedRef<FJsonObject>& Report, bool& bComplete, FString& Error)
{
    bComplete = false;
    UObject* Root = Resolved.Asset;
    if (!Allowed(Root, Error)) return false;
    if (Root->GetOutermost()->GetName() != Request.Asset) { Error = TEXT("target_package_mismatch"); return false; }
    UBlueprint* Blueprint = Cast<UBlueprint>(Root);
    if (Blueprint && Blueprint->bBeingCompiled) { Error = TEXT("blueprint_compiling"); return false; }
    UObject* Object = Root;
    const UStruct* Type = nullptr;
    const void* Storage = nullptr;
    UDataTable* Table = nullptr;
    FString Kind = TEXT("object");
    if (Request.Target.Kind == EPropertyTargetKind::CDO)
    {
        Kind = TEXT("cdo");
        if (!Blueprint || !SafeResident(Blueprint->GeneratedClass)) { Error = TEXT("generated_class_unavailable"); return false; }
        Object = Blueprint->GeneratedClass->GetDefaultObject(false);
        if (!Object) { Error = TEXT("cdo_unavailable"); return false; }
    }
    else if (Request.Target.Kind == EPropertyTargetKind::Row)
    {
        Kind = TEXT("row"); Table = Cast<UDataTable>(Root);
        if (!Table || Table->GetClass() != UDataTable::StaticClass()) { Error = TEXT("unsupported_data_table_subclass"); return false; }
        Type = Table->GetRowStruct();
        if (!SafeResident(Table->GetRowStruct())) { Error = TEXT("data_table_row_struct_missing"); return false; }
        // FNAME_Find never interns caller text. The round trip also rejects unknown
        // numbered names and preserves exact row spelling without scanning the table.
        const FName RowKey(*Request.Target.RowName, FNAME_Find);
        uint8* const* Row = RowKey.ToString().Equals(Request.Target.RowName, ESearchCase::CaseSensitive)
            ? Table->GetRowMap().Find(RowKey) : nullptr;
        if (!Row) { Error = TEXT("row_not_found"); return false; }
        Storage = *Row;
        if (!Storage) { Error = TEXT("data_table_null_row"); return false; }
    }
    else if (!Request.Target.ObjectPath.IsEmpty())
    {
        if (FPackageName::ObjectPathToPackageName(Request.Target.ObjectPath) != Request.Asset) { Error = TEXT("target_package_mismatch"); return false; }
        Object = FindObject<UObject>(nullptr, *Request.Target.ObjectPath);
        if (!Object || Object->GetPathName() != Request.Target.ObjectPath) { Error = TEXT("target_not_resident"); return false; }
    }
    if (!Allowed(Object, Error)) return false;
    if (Object->GetOutermost() != Root->GetOutermost()) { Error = TEXT("target_package_mismatch"); return false; }
    if (!Request.Target.ExpectedClass.IsEmpty() && Object->GetClass()->GetPathName() != Request.Target.ExpectedClass)
    { Error = TEXT("target_class_mismatch"); return false; }
    if (!Type) { Type = Object->GetClass(); Storage = Object; }

    TSharedRef<FJsonObject> Read = MakeShared<FJsonObject>();
    TSharedRef<FJsonObject> Target = MakeShared<FJsonObject>();
    Target->SetStringField(TEXT("kind"), Kind);
    Target->SetStringField(TEXT("object_path"), Object->GetPathName());
    Target->SetStringField(TEXT("class_path"), Object->GetClass()->GetPathName());
    TSharedRef<FJsonObject> Budget = MakeShared<FJsonObject>();
    Budget->SetNumberField(TEXT("max_depth"), Request.ReadBudget.MaxDepth);
    Budget->SetNumberField(TEXT("max_elements"), Request.ReadBudget.MaxElements);
    Budget->SetNumberField(TEXT("max_bytes"), Request.ReadBudget.MaxBytes);
    Read->SetObjectField(TEXT("budget"), Budget);
    if (Request.Target.Requested.IsValid()) Read->SetObjectField(TEXT("requested_target"), Request.Target.Requested);
    Read->SetObjectField(TEXT("target"), Target);
    Read->SetBoolField(TEXT("discover"), Request.bDiscover);
    TArray<TSharedPtr<FJsonValue>> Requested, Fields;
    for (const FString& Name : Request.PropertyNames) Requested.Add(MakeShared<FJsonValueString>(Name));
    Read->SetArrayField(TEXT("requested_fields"), Requested);
    FPropertyReadBudgetState State(Request.ReadBudget);
    FReflectedValueWriter Writer(ReflectedValuePolicy(EReflectedValueScope::Data), &State);
    TArray<FProperty*> Selected;
    bool bSchemaComplete = true;
    const auto AddField = [&](FProperty* Property, const FString& Name)
    {
        if (!Property)
        {
            TSharedRef<FJsonObject> Missing = MakeShared<FJsonObject>();
            Missing->SetStringField(TEXT("name"), Name); Missing->SetStringField(TEXT("state"), State.bExhausted ? TEXT("unexamined") : TEXT("missing"));
            if (State.bExhausted) bSchemaComplete = false;
            Fields.Add(MakeShared<FJsonValueObject>(Missing)); return;
        }
        const int64 DescriptorBytes = 512LL + 6LL * (Property->GetName().Len() + Property->GetClass()->GetName().Len() + Property->GetOwnerStruct()->GetPathName().Len());
        if (DescriptorBytes > MAX_int32 || !State.Charge(static_cast<int32>(DescriptorBytes), 1))
        {
            bSchemaComplete = false;
            TSharedRef<FJsonObject> Unexamined = MakeShared<FJsonObject>();
            Unexamined->SetStringField(TEXT("name"), Name); Unexamined->SetStringField(TEXT("state"), TEXT("unexamined"));
            Fields.Add(MakeShared<FJsonValueObject>(Unexamined)); return;
        }
        Selected.Add(Property);
        TSharedRef<FJsonObject> Field = ReflectedFields::Descriptor(Property);
        Field->SetBoolField(TEXT("partial"), false); Field->SetBoolField(TEXT("unordered"), false);
        if (Request.bDiscover) Field->SetStringField(TEXT("state"), TEXT("available"));
        else
        {
            const FReflectedValueResult Result = Writer.Write(Property, Property->ContainerPtrToValuePtr<void>(Storage));
            Field->SetField(TEXT("value"), Result.Value);
            Field->SetBoolField(TEXT("partial"), Result.bPartial); Field->SetBoolField(TEXT("unordered"), Result.bUnordered);
            FString Reason;
            if (Result.Value->Type == EJson::Object && Result.Value->AsObject()->TryGetStringField(TEXT("omitted"), Reason))
            { Field->SetStringField(TEXT("state"), TEXT("omitted")); Field->SetStringField(TEXT("reason"), Reason); }
            else Field->SetStringField(TEXT("state"), TEXT("present"));
        }
        Fields.Add(MakeShared<FJsonValueObject>(Field));
    };
    if (Request.PropertyNames.Num())
        for (const FString& Name : Request.PropertyNames) AddField(ReflectedFields::FindExact(Type, Name, &State), Name);
    else
        for (TFieldIterator<FProperty> It(Type); It; ++It)
        {
            if (State.bExhausted || Fields.Num() >= 128) { State.bExhausted = true; bSchemaComplete = false; break; }
            AddField(*It, (*It)->GetName());
        }
    if (Table)
    {
        Target->SetStringField(TEXT("row_name"), Request.Target.RowName);
        Target->SetStringField(TEXT("row_struct"), Type->GetPathName());
        Target->SetObjectField(TEXT("schema_identity"), ReflectedFields::SchemaIdentity(Type, Selected, &State));
    }
    Read->SetArrayField(TEXT("fields"), Fields);
    Read->SetBoolField(TEXT("schema_complete"), bSchemaComplete);
    Read->SetBoolField(TEXT("budget_exhausted"), State.bExhausted);
    Report->SetStringField(TEXT("asset"), Root->GetPathName());
    Report->SetStringField(TEXT("asset_class"), Root->GetClass()->GetPathName());
    Report->SetObjectField(TEXT("read"), Read);
    bComplete = bSchemaComplete && !State.bExhausted && !Writer.IsPartial();
    return true;
}
