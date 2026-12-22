#include "DataTableEditing.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "DataTableEditorUtils.h"
#include "Editor.h"
#include "Editor/Transactor.h"
#include "UObject/StrongObjectPtr.h"
#include "Misc/ScopeExit.h"
#include "Kismet2/StructureEditorUtils.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include <cmath>

namespace
{
using J = TSharedRef<FJsonObject>;

bool ParseGuid(const FString& Text, FGuid& Out)
{
    return Text.Len() == 32 && FGuid::ParseExact(Text, EGuidFormats::Digits, Out) && Out.IsValid()
        && Out.ToString(EGuidFormats::Digits).ToLower() == Text;
}

bool Usable(const UObject* Object)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(
        RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad)
        && Object->GetOutermost() != GetTransientPackage();
}

struct FRequest
{
    FString RowStruct, RowName, PropertyName, Type;
    FGuid StructGuid, PropertyGuid;
    bool Dirty = false, IsBool = false;
    int32 Before = 0, After = 0;
};

bool ReadScalar(const TSharedPtr<FJsonValue>& Value, bool IsBool, int32& Out)
{
    if (!Value.IsValid()) return false;
    if (IsBool)
    {
        if (Value->Type != EJson::Boolean) return false;
        Out = Value->AsBool() ? 1 : 0;
        return true;
    }
    if (Value->Type != EJson::Number) return false;
    const double N = Value->AsNumber();
    if (!FMath::IsFinite(N) || N < MIN_int32 || N > MAX_int32 || FMath::FloorToDouble(N) != N || (N == 0 && std::signbit(N))) return false;
    Out = static_cast<int32>(N);
    return true;
}

bool Parse(const J& Op, FRequest& R)
{
    static const TCHAR* Keys[] = { TEXT("op"), TEXT("expected_dirty"), TEXT("row_struct"), TEXT("row_struct_guid"), TEXT("row_name"), TEXT("property_name"), TEXT("property_guid"), TEXT("expected_type"), TEXT("expected_value"), TEXT("value") };
    if (Op->Values.Num() != UE_ARRAY_COUNT(Keys)) return false;
    for (const TCHAR* Key : Keys) if (!Op->HasField(Key)) return false;
    FString Name, SG, PG;
    if (!Op->TryGetStringField(TEXT("op"), Name) || Name != TEXT("set_existing_row_scalar") ||
        !Op->TryGetBoolField(TEXT("expected_dirty"), R.Dirty) ||
        !Op->TryGetStringField(TEXT("row_struct"), R.RowStruct) || R.RowStruct.IsEmpty() ||
        !Op->TryGetStringField(TEXT("row_struct_guid"), SG) || !ParseGuid(SG, R.StructGuid) ||
        !Op->TryGetStringField(TEXT("row_name"), R.RowName) || R.RowName.IsEmpty() ||
        !Op->TryGetStringField(TEXT("property_name"), R.PropertyName) || R.PropertyName.IsEmpty() ||
        !Op->TryGetStringField(TEXT("property_guid"), PG) || !ParseGuid(PG, R.PropertyGuid) ||
        !Op->TryGetStringField(TEXT("expected_type"), R.Type)) return false;
    R.IsBool = R.Type == TEXT("BoolProperty");
    if (!R.IsBool && R.Type != TEXT("IntProperty")) return false;
    return ReadScalar(Op->TryGetField(TEXT("expected_value")), R.IsBool, R.Before) && ReadScalar(Op->TryGetField(TEXT("value")), R.IsBool, R.After);
}

void SetScalar(const J& Result, const TCHAR* Key, bool IsBool, int32 Value)
{
    if (IsBool) Result->SetBoolField(Key, Value != 0);
    else Result->SetNumberField(Key, Value);
}

struct FTarget
{
    TWeakObjectPtr<UDataTable> Table;
    TWeakObjectPtr<UUserDefinedStruct> Struct;
    TWeakObjectPtr<UPackage> Package;
    FString TablePath;
    FRequest Request;

    // Only use these pointers until the next external engine call.
    bool Locate(FProperty*& Property, uint8*& Row, int32& Value) const
    {
        UDataTable* T = Table.Get();
        UUserDefinedStruct* S = Struct.Get();
        if (!Usable(T) || !Usable(S) || T->GetClass() != UDataTable::StaticClass() ||
            S->GetClass() != UUserDefinedStruct::StaticClass() || T->GetOutermost() != Package.Get() ||
            T->GetPathName() != TablePath || FindObject<UObject>(nullptr, *TablePath) != T ||
            T->RowStruct != S || S->GetPathName() != Request.RowStruct || S->Guid != Request.StructGuid ||
            S->Status != UDSS_UpToDate || S->PrimaryStruct.IsValid() || S->IsChildOf(FTableRowBase::StaticStruct())) return false;
        const UUserDefinedStructEditorData* EditorData = Cast<UUserDefinedStructEditorData>(S->EditorData);
        if (!IsValid(EditorData) || EditorData->GetOuter() != S || EditorData->GetOwnerStruct() != S) return false;
        const FName PropertyName(*Request.PropertyName, FNAME_Find);
        if (PropertyName == NAME_None || PropertyName.ToString() != Request.PropertyName ||
            FStructureEditorUtils::GetGuidFromPropertyName(PropertyName) != Request.PropertyGuid) return false;
        int32 NameCount = 0, GuidCount = 0;
        for (const FStructVariableDescription& Desc : EditorData->VariablesDescriptions)
        {
            if (Desc.VarName == PropertyName) ++NameCount;
            if (Desc.VarGuid == Request.PropertyGuid) ++GuidCount;
        }
        if (NameCount != 1 || GuidCount != 1) return false;
        Property = FindFProperty<FProperty>(S, PropertyName);
        if (!Property || Property->GetOwnerStruct() != S || Property->GetName() != Request.PropertyName ||
            Property->ArrayDim != 1 || !Property->HasAnyPropertyFlags(CPF_Edit) ||
            Property->HasAnyPropertyFlags(CPF_EditConst | CPF_Transient | CPF_Deprecated) ||
            Property != FStructureEditorUtils::GetPropertyByGuid(S, Request.PropertyGuid)) return false;
        if (Request.IsBool ? Property->GetClass() != FBoolProperty::StaticClass() : Property->GetClass() != FIntProperty::StaticClass()) return false;
        const FName RowName(*Request.RowName, FNAME_Find);
        if (RowName == NAME_None || RowName.ToString() != Request.RowName) return false;
        uint8* const* Found = T->GetRowMap().Find(RowName);
        if (!Found || !*Found) return false;
        Row = *Found;
        Value = Request.IsBool ? (static_cast<FBoolProperty*>(Property)->GetPropertyValue_InContainer(Row) ? 1 : 0)
                               : static_cast<FIntProperty*>(Property)->GetPropertyValue_InContainer(Row);
        return true;
    }
    bool Check(int32 Expected) const
    {
        FProperty* Property = nullptr; uint8* Row = nullptr; int32 Value = 0;
        return Locate(Property, Row, Value) && Value == Expected;
    }
};
}

bool ApplyDataTableEdit(UDataTable* Table, const J& Operation, const J& Result, FString& Error)
{
    Error.Reset();
    const J Out = MakeShared<FJsonObject>();
    Result->SetObjectField(TEXT("operation_result"), Out);
    Out->SetBoolField(TEXT("mutation_attempted"), false);
    Out->SetBoolField(TEXT("transaction_started"), false);
    Out->SetBoolField(TEXT("transaction_ended"), false);
    Out->SetBoolField(TEXT("scalar_write_attempted"), false);
    Out->SetBoolField(TEXT("saved"), false);
    Out->SetBoolField(TEXT("atomic"), false);
    Out->SetBoolField(TEXT("row_aba_detection"), false);
    Out->SetBoolField(TEXT("notifications_started"), false);
    Out->SetBoolField(TEXT("notifications_completed"), false);
    FRequest Request;
    if (!Parse(Operation, Request)) { Error = TEXT("invalid_operation"); return false; }
    Result->SetStringField(TEXT("op"), TEXT("set_existing_row_scalar"));
    if (!Usable(Table) || Table->GetClass() != UDataTable::StaticClass()) { Error = TEXT("precondition_mismatch"); return false; }
    Result->SetStringField(TEXT("asset"), Table->GetPathName());
    FTarget Target { Table, Cast<UUserDefinedStruct>(Table->RowStruct), Table->GetOutermost(), Table->GetPathName(), Request };
    if (Table->GetOutermost()->IsDirty() != Request.Dirty || !Target.Check(Request.Before)) { Error = TEXT("precondition_mismatch"); return false; }
    Out->SetBoolField(TEXT("transactional_before"), Table->HasAnyFlags(RF_Transactional));
    Out->SetBoolField(TEXT("transactional_set"), false);
    Out->SetBoolField(TEXT("modify_attempted"), false);
    Out->SetBoolField(TEXT("modify_saved_transaction"), false);
    SetScalar(Out, TEXT("value_before"), Request.IsBool, Request.Before);
    if (Request.Before == Request.After)
    {
        Out->SetBoolField(TEXT("changed"), false);
        SetScalar(Out, TEXT("value_after"), Request.IsBool, Request.Before);
        return true;
    }
    if (!GEditor || !GEditor->Trans || GIsTransacting || GUndo || GEditor->IsTransactionActive())
    {
        Error = TEXT("transaction_unavailable");
        return false;
    }
    TStrongObjectPtr<UTransactor> Transactor(GEditor->Trans);
    if (!IsValid(Transactor.Get()) || Transactor->IsActive()) { Error = TEXT("transaction_unavailable"); return false; }
    {
    // Like DataTableEditor, make ordinary loaded tables transactional before Modify.
    if (!Table->HasAnyFlags(RF_Transactional))
    {
        Out->SetBoolField(TEXT("mutation_attempted"), true);
        Table->SetFlags(RF_Transactional);
        Out->SetBoolField(TEXT("transactional_set"), true);
    }
    // Begin and End broadcast; always pair a successful Begin on the captured object.
    Out->SetBoolField(TEXT("mutation_attempted"), true);
    const int32 BeginIndex = Transactor->Begin(TEXT("UE427EditorBridge"), FText::FromString(TEXT("Edit Data Table Scalar")));
    if (BeginIndex == INDEX_NONE) { Error = TEXT("transaction_unavailable"); return false; }
    Out->SetBoolField(TEXT("transaction_started"), true);
    auto* const TransactionUndo = GUndo;
    ON_SCOPE_EXIT {
        if (IsValid(Transactor.Get()) && Transactor->IsActive() && TransactionUndo && GUndo == TransactionUndo && !GIsTransacting)
        {
            const int32 EndDepth = Transactor->End();
            Out->SetBoolField(TEXT("transaction_ended"), EndDepth == 1 && !Transactor->IsActive());
        }
    };
    if (BeginIndex != 0) { Error = TEXT("transaction_unavailable"); return false; }
    // Begin broadcasts; its listeners may change or replace the target.
    if (!Target.Package.IsValid() || Target.Package->IsDirty() != Request.Dirty || !Target.Check(Request.Before) ||
        !Target.Table.Get()->HasAnyFlags(RF_Transactional) || !GEditor || GEditor->Trans != Transactor.Get() || !GUndo || !GEditor->IsTransactionActive())
    {
        Error = TEXT("precondition_changed_during_transaction_begin");
        return false;
    }
    Out->SetBoolField(TEXT("modify_attempted"), true);
    const bool ModifySaved = Target.Table.Get()->Modify();
    Out->SetBoolField(TEXT("modify_saved_transaction"), ModifySaved);
    if (!ModifySaved) { Error = TEXT("transaction_save_failed"); return false; }
    if (!Target.Check(Request.Before) || !GEditor || GEditor->Trans != Transactor.Get() || GUndo != TransactionUndo ||
        GIsTransacting || !Transactor->IsActive() || !Target.Table.Get()->HasAnyFlags(RF_Transactional))
    { Error = TEXT("precondition_changed_during_modify"); return false; }
    Out->SetBoolField(TEXT("notifications_started"), true);
    FDataTableEditorUtils::BroadcastPreChange(Target.Table.Get(), FDataTableEditorUtils::EDataTableChangeInfo::RowData);
    auto FinishNotifications = [&]()
    {
        UDataTable* Original = Target.Table.Get();
        if (!Usable(Original) || Original->GetPathName() != Target.TablePath || FindObject<UObject>(nullptr, *Target.TablePath) != Original) return;
        FDataTableEditorUtils::BroadcastPostChange(Original, FDataTableEditorUtils::EDataTableChangeInfo::RowData);
        Out->SetBoolField(TEXT("notifications_completed"), true);
    };
    FProperty* Property = nullptr; uint8* Row = nullptr; int32 Current = 0;
    if (!Target.Locate(Property, Row, Current) || Current != Request.Before || !GEditor || GEditor->Trans != Transactor.Get() ||
        GUndo != TransactionUndo || GIsTransacting || !Transactor->IsActive() || !Target.Table.Get()->HasAnyFlags(RF_Transactional))
    {
        Error = TEXT("precondition_changed_during_pre");
        FinishNotifications();
        return false;
    }
    Out->SetBoolField(TEXT("scalar_write_attempted"), true);
    if (Request.IsBool) static_cast<FBoolProperty*>(Property)->SetPropertyValue_InContainer(Row, Request.After != 0);
    else static_cast<FIntProperty*>(Property)->SetPropertyValue_InContainer(Row, Request.After);
    Target.Table.Get()->HandleDataTableChanged(FName(*Request.RowName, FNAME_Find));
    if (!Target.Check(Request.After)) { Error = TEXT("postcondition_mismatch"); FinishNotifications(); return false; }
    Target.Table.Get()->MarkPackageDirty();
    if (!Target.Check(Request.After)) { Error = TEXT("postcondition_mismatch"); FinishNotifications(); return false; }
    FinishNotifications();
    if (!Out->GetBoolField(TEXT("notifications_completed")) || !Target.Check(Request.After)) { Error = TEXT("postcondition_mismatch"); return false; }
    } // End may broadcast and invoke external callbacks too.
    if (!Out->GetBoolField(TEXT("transaction_ended")) || !Target.Check(Request.After) || !Target.Package.IsValid() || !Target.Package->IsDirty() ||
        !GEditor || GEditor->Trans != Transactor.Get() || GIsTransacting || GUndo || GEditor->IsTransactionActive() ||
        !Target.Table.Get()->HasAnyFlags(RF_Transactional))
    {
        Error = TEXT("postcondition_mismatch");
        return false;
    }
    Out->SetBoolField(TEXT("changed"), true);
    SetScalar(Out, TEXT("value_after"), Request.IsBool, Request.After);
    return true;
}
