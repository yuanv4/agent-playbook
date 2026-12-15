#include "DataBatch.h"
#include "DataRowValue.h"
#include "DataTableEditorUtils.h"
#include "Editor.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "UObject/Package.h"
#include "Editor/Transactor.h"
#include "Editor/TransBuffer.h"

namespace DataRowExecution
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
TSharedRef<FJsonObject> Absent() { auto Value = MakeShared<FJsonObject>(); Value->SetStringField(TEXT("type"), TEXT("row_absent")); return Value; }
bool Key(const FString& Text, FName& Name) { Name = FName(*Text, FNAME_Find); return Name != NAME_None && Name.ToString() == Text; }
bool AbsentRow(UDataTable* Table, const FString& Text) { if (Text.IsEmpty() || Text.Equals(TEXT("None"), ESearchCase::IgnoreCase)) return false; FName Name(*Text, FNAME_Find); return Name == NAME_None || !Table->GetRowMap().Contains(Name); }
}
bool ApplyDataRow(UObject* Asset, const FDataSet& Set, FDataSetEffects& Effects, FString& Error, const FGuid& OwnerId, int32 OwnerDepth)
{
    using namespace DataRowExecution; Effects = FDataSetEffects(); Error.Reset(); const bool Adding = Set.Kind == EDataValueKind::AddRow; UDataTable* Table = Cast<UDataTable>(Asset);
    if (!IsValid(Table) || Table->GetClass() != UDataTable::StaticClass() || Table->IsUnreachable() || Table->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) || Table->GetOuter() != Table->GetOutermost() || Table->GetOutermost() == GetTransientPackage() || !GEditor || !GEditor->Trans || !GUndo || GIsTransacting || !GEditor->IsTransactionActive() || !Set.Target.bTableRow || !ParseDataRowValue(Set.ExpectedComposite)) return DataRowExecution::Fail(Error, TEXT("data_row_context_unavailable"));
    UScriptStruct* Struct = Table->RowStruct; UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct); if (!IsValid(Struct) || Struct->GetPathName() != Set.Target.RowStruct || (User ? Set.Target.RowStructGuid != User->Guid.ToString(EGuidFormats::Digits).ToLower() : !Set.Target.RowStructGuid.IsEmpty()) || (Adding && (User || !Struct->IsChildOf(FTableRowBase::StaticStruct()))) || (Adding && Set.SourceRow.Equals(Set.Target.Row, ESearchCase::IgnoreCase))) return DataRowExecution::Fail(Error, TEXT("data_row_schema_unsupported"));
    TWeakObjectPtr<UDataTable> Target(Table); TWeakObjectPtr<UPackage> Package(Table->GetOutermost()); TWeakObjectPtr<UScriptStruct> RowStruct(Struct); TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); const FGuid TransactionId = OwnerId.IsValid() ? OwnerId : GUndo->GetContext().TransactionId; const FString Path = Table->GetPathName(); const FString SourceText = Adding ? Set.SourceRow : Set.Target.Row; FName SourceName;
    if (!Key(SourceText, SourceName) || (Adding && !AbsentRow(Table, Set.Target.Row))) return DataRowExecution::Fail(Error, TEXT("data_row_precondition_mismatch"));
    uint8* InitialRow = Table->FindRowUnchecked(SourceName); TArray<FProperty*> InitialLayout; if (!InitialRow || !DataRowLayoutIdentity(Struct, InitialLayout) || !DataRowValueMatches(Struct, InitialRow, Set.ExpectedComposite) || (Adding && !DataRowValueValidForCopy(Struct, InitialRow, Set.ExpectedComposite))) return DataRowExecution::Fail(Error, TEXT("data_row_precondition_mismatch"));
    const auto Active = [&]() { return GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GEditor->IsTransactionActive() && GUndo->GetContext().TransactionId == TransactionId && (OwnerDepth == INDEX_NONE || (Cast<UTransBuffer>(Transactor.Get()) && CastChecked<UTransBuffer>(Transactor.Get())->ActiveCount == OwnerDepth)); };
    const auto StableTable = [&]() { return Target.IsValid() && Package.IsValid() && RowStruct.IsValid() && Target->GetClass() == UDataTable::StaticClass() && Target->GetOuter() == Package.Get() && Target->GetPathName() == Path && FindObject<UObject>(nullptr, *Path) == Target.Get() && Target->RowStruct == RowStruct.Get() && (User ? User->Guid.ToString(EGuidFormats::Digits).ToLower() == Set.Target.RowStructGuid : Set.Target.RowStructGuid.IsEmpty()); };
    const auto Layout = [&]() { TArray<FProperty*> Current; return StableTable() && DataRowLayoutIdentity(RowStruct.Get(), Current) && Current == InitialLayout; };
    const auto SourceValid = [&]() { if (!Layout()) return false; FName CurrentName; if (!Key(SourceText, CurrentName) || CurrentName != SourceName) return false; uint8* Current = Target->FindRowUnchecked(CurrentName); return Current && Current == InitialRow && DataRowValueMatches(RowStruct.Get(), Current, Set.ExpectedComposite) && (!Adding || DataRowValueValidForCopy(RowStruct.Get(), Current, Set.ExpectedComposite)); };
    const auto DestinationAbsent = [&]() { return StableTable() && AbsentRow(Target.Get(), Set.Target.Row); };
    Effects.CompositeBefore = Adding ? TSharedPtr<FJsonObject>(Absent()) : SnapshotDataRowValue(Struct, InitialRow); Effects.bObservedBefore = Effects.CompositeBefore.IsValid(); if (!Effects.bObservedBefore || !SourceValid() || (Adding && !DestinationAbsent())) return DataRowExecution::Fail(Error, TEXT("data_row_context_changed"));
    Effects.bMutationAttempted = true; Effects.bModifyAttempted = true; Table->SetFlags(RF_Transactional); if (!Target->Modify()) return DataRowExecution::Fail(Error, TEXT("data_modify_failed")); if (!Active() || !SourceValid() || (Adding && !DestinationAbsent())) return DataRowExecution::Fail(Error, TEXT("data_row_context_changed"));
    Effects.bPreNotification = true; FDataTableEditorUtils::BroadcastPreChange(Target.Get(), FDataTableEditorUtils::EDataTableChangeInfo::RowList);
    const auto Finish = [&]() { if (StableTable()) { FDataTableEditorUtils::BroadcastPostChange(Target.Get(), FDataTableEditorUtils::EDataTableChangeInfo::RowList); Effects.bPostNotification = true; } };
    if (!Active() || !SourceValid() || (Adding && !DestinationAbsent())) { Finish(); return DataRowExecution::Fail(Error, TEXT("data_row_context_changed")); }
    if (Adding) {
        const FName NewName(*Set.Target.Row); if (NewName == NAME_None || NewName.ToString() != Set.Target.Row || Target->GetRowMap().Contains(NewName)) { Finish(); return DataRowExecution::Fail(Error, TEXT("data_row_name_conflict")); }
        FTableRowBase* Source = Target->FindRow<FTableRowBase>(SourceName, TEXT("data row clone"), false); if (!Source || static_cast<void*>(Source) != static_cast<void*>(InitialRow)) { Finish(); return DataRowExecution::Fail(Error, TEXT("data_row_context_changed")); }
        Effects.bWriteAttempted = true; Target->AddRow(NewName, *Source);
        uint8* Added = StableTable() ? Target->FindRowUnchecked(NewName) : nullptr; if (!Added || !DataRowValueMatches(RowStruct.Get(), Added, Set.ExpectedComposite) || !SourceValid()) { Finish(); return DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch")); }
        Target->MarkPackageDirty(); Finish(); if (!Effects.bPostNotification || !Active() || !SourceValid() || !Layout()) return DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch")); Added = Target->FindRowUnchecked(NewName); if (!Added || !DataRowValueMatches(RowStruct.Get(), Added, Set.ExpectedComposite)) return DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch")); Effects.CompositeAfter = SnapshotDataRowValue(RowStruct.Get(), Added);
    } else {
        Effects.bWriteAttempted = true; Target->RemoveRow(SourceName); if (!StableTable() || Target->FindRowUnchecked(SourceName)) { Finish(); return DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch")); }
        Target->MarkPackageDirty(); Finish(); if (!Effects.bPostNotification || !Active() || !Layout() || Target->FindRowUnchecked(SourceName)) return DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch")); Effects.CompositeAfter = Absent();
    }
    Effects.bObservedAfter = Effects.CompositeAfter.IsValid(); return Effects.bObservedAfter || DataRowExecution::Fail(Error, TEXT("data_row_postcondition_mismatch"));
}
