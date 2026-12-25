#include "DataBatch.h"
#include "DataStructValue.h"
#include "DataContainerValue.h"
#include "DataReferenceValue.h"
#include "DataScalarValue.h"
#include "DataRowValue.h"
#include "DataAssetResolver.h"
#include "DataTableEditorUtils.h"
#include "Editor.h"
#include "Editor/Transactor.h"
#include "Editor/TransBuffer.h"
#include "Engine/DataAsset.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "Kismet2/StructureEditorUtils.h"
#include "ScopedTransaction.h"
#include "Misc/PackageName.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"

namespace DataScalarExecution
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool Usable(const UObject* Object)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOutermost() != GetTransientPackage();
}
struct FTarget
{
    TWeakObjectPtr<UObject> Asset;
    TWeakObjectPtr<UPackage> Package;
    TWeakObjectPtr<UScriptStruct> RowStruct;
    TWeakObjectPtr<UClass> Class;
    const FProperty* OriginalField = nullptr;
    FString Path;
    FDataFieldSelector Selector;
    bool Stable() const
    {
        UObject* Object = Asset.Get();
        return Usable(Object) && Class.IsValid() && Object->GetClass() == Class.Get() && Package.IsValid() && Object->GetOuter() == Package.Get() && Object->GetOutermost() == Package.Get() && Object->GetPathName() == Path && FindObject<UObject>(nullptr, *Path) == Object;
    }
    bool Locate(FComponentPropertyLocation& Out) const
    {
        Out = FComponentPropertyLocation();
        if (!Stable()) return false;
        UObject* Object = Asset.Get(); UStruct* Type = nullptr; void* Container = nullptr;
        if (Selector.bTableRow) {
            UDataTable* Table = Cast<UDataTable>(Object); UScriptStruct* Struct = RowStruct.Get();
            if (!Table || Table->GetClass() != UDataTable::StaticClass() || !IsValid(Struct) || Table->RowStruct != Struct || Struct->GetPathName() != Selector.RowStruct) return false;
            if (UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct)) {
                FGuid StructGuid, FieldGuid;
                const FName Name(*Selector.Field, FNAME_Find);
                if (User->GetClass() != UUserDefinedStruct::StaticClass() || User->Status != UDSS_UpToDate || User->PrimaryStruct.IsValid() || !FGuid::ParseExact(Selector.RowStructGuid, EGuidFormats::Digits, StructGuid) || StructGuid != User->Guid || !FGuid::ParseExact(Selector.FieldGuid, EGuidFormats::Digits, FieldGuid) || FStructureEditorUtils::GetGuidFromPropertyName(Name) != FieldGuid) return false;
                const UUserDefinedStructEditorData* EditorData = Cast<UUserDefinedStructEditorData>(User->EditorData);
                if (!IsValid(EditorData) || EditorData->GetOuter() != User || EditorData->GetOwnerStruct() != User) return false;
                int32 NameCount = 0, GuidCount = 0;
                for (const FStructVariableDescription& Description : EditorData->VariablesDescriptions) { if (Description.VarName == Name) ++NameCount; if (Description.VarGuid == FieldGuid) ++GuidCount; }
                if (NameCount != 1 || GuidCount != 1 || FStructureEditorUtils::GetPropertyByGuid(User, FieldGuid) != FindFProperty<FProperty>(User, Name)) return false;
            } else if (!Selector.RowStructGuid.IsEmpty() || !Selector.FieldGuid.IsEmpty()) return false;
            const FName Row(*Selector.Row, FNAME_Find); if (Row == NAME_None || Row.ToString() != Selector.Row) return false;
            uint8* const* Found = Table->GetRowMap().Find(Row); if (!Found || !*Found) return false;
            Type = Struct; Container = *Found;
        } else {
            if (!Object->IsA<UDataAsset>()) return false;
            Type = Object->GetClass(); Container = Object;
        }
        const FName FieldName(*Selector.Field, FNAME_Find); if (FieldName == NAME_None || FieldName.ToString() != Selector.Field) return false;
        FProperty* Property = FindFProperty<FProperty>(Type, FieldName);
        if (!Property || (OriginalField && Property != OriginalField) || Property->GetName() != Selector.Field || !Property->GetOwnerStruct() || Property->GetOwnerStruct()->GetPathName() != Selector.Owner || Property->ArrayDim != 1 || !Property->HasAnyPropertyFlags(CPF_Edit) || Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnTemplate | CPF_Transient | CPF_Deprecated | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient | CPF_InstancedReference | CPF_ContainsInstancedReference)) return false;
        Out.Leaf = Property; Out.Address = Property->ContainerPtrToValuePtr<void>(Container); Out.Chain.Add(Property);
        return Out.Address != nullptr;
    }
    bool Read(FComponentScalar& Actual) const
    {
        FComponentPropertyLocation Location; FString Ignored;
        return Locate(Location) && ReadComponentScalar(Location, Actual, Ignored);
    }
    bool Check(const FComponentScalar& Expected) const
    {
        FComponentPropertyLocation Location; return Locate(Location) && MatchesComponentScalar(Location, Expected);
    }
};
}
bool ApplyDataSet(UObject* Asset, const FDataSet& Set, FDataSetEffects& Effects, FString& Error, const FGuid& OwnerId, int32 OwnerDepth)
{
    Effects = FDataSetEffects(); Error.Reset();
    if (Set.Kind == EDataValueKind::AddRow || Set.Kind == EDataValueKind::DeleteRow) return ApplyDataRow(Asset, Set, Effects, Error, OwnerId, OwnerDepth);
    if (!DataScalarExecution::Usable(Asset) || !GEditor || !GEditor->Trans || !GUndo || GIsTransacting || !GEditor->IsTransactionActive()) return DataScalarExecution::Fail(Error, TEXT("data_context_unavailable"));
    TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); const FGuid TransactionId = OwnerId.IsValid() ? OwnerId : GUndo->GetContext().TransactionId;
    const auto Active = [&]() { return GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GEditor->IsTransactionActive() && GUndo->GetContext().TransactionId == TransactionId && (OwnerDepth == INDEX_NONE || (Cast<UTransBuffer>(Transactor.Get()) && CastChecked<UTransBuffer>(Transactor.Get())->ActiveCount == OwnerDepth)); };
    UDataTable* Table = Cast<UDataTable>(Asset);
    DataScalarExecution::FTarget Target { Asset, Asset->GetOutermost(), Table ? Table->RowStruct : nullptr, Asset->GetClass(), nullptr, Asset->GetPathName(), Set.Target };
    FComponentPropertyLocation Location; FString Local;
    const auto Check = [&](bool Desired) { FComponentPropertyLocation Current; if (!Target.Locate(Current)) return false; return Set.Kind == EDataValueKind::Struct ? DataStructValueMatches(Current.Leaf, Current.Address, Desired ? Set.ValueComposite : Set.ExpectedComposite, Local) : Set.Kind == EDataValueKind::Container ? DataContainerValueMatches(Current.Leaf, Current.Address, Desired ? Set.ValueComposite : Set.ExpectedComposite) : Set.Kind == EDataValueKind::Reference ? DataReferenceValueMatches(Current.Leaf, Current.Address, Desired ? Set.ValueComposite : Set.ExpectedComposite) : Target.Check(Desired ? Set.Value : Set.Expected); };
    const auto Validate = [&]() { FComponentPropertyLocation Current; if (!Target.Locate(Current)) return false; return Set.Kind == EDataValueKind::Struct ? DataStructValueValidate(Current.Leaf, Set.ValueComposite, Local) : Set.Kind == EDataValueKind::Container ? DataContainerValueValidate(Current.Leaf, Set.ValueComposite) : Set.Kind == EDataValueKind::Reference ? DataReferenceValueValidate(Current.Leaf, Set.ValueComposite) : ValidateComponentScalar(Current, Set.Value, Local); };
    const auto Observe = [&](bool After) { FComponentPropertyLocation Current; if (!Target.Locate(Current)) return false; if (Set.Kind != EDataValueKind::Scalar) { FString Verification; auto Value = Set.Kind == EDataValueKind::Struct ? SnapshotDataStructValue(Current.Leaf, Current.Address, Local) : Set.Kind == EDataValueKind::Container ? SnapshotDataContainerValue(Current.Leaf, Current.Address) : SnapshotDataReferenceValue(Current.Leaf, Current.Address, Verification); if (After) { Effects.CompositeAfter = Value; Effects.ReferenceVerificationAfter = Verification; } else { Effects.CompositeBefore = Value; Effects.ReferenceVerificationBefore = Verification; } return Value.IsValid(); } return Target.Read(After ? Effects.After : Effects.Before); };
    const auto Write = [&]() { return Set.Kind == EDataValueKind::Struct ? WriteDataStructValue(Location.Leaf, Location.Address, Set.ValueComposite, Local) : Set.Kind == EDataValueKind::Container ? WriteDataContainerValue(Location.Leaf, Location.Address, Set.ValueComposite) : Set.Kind == EDataValueKind::Reference ? WriteDataReferenceValue(Location.Leaf, Location.Address, Set.ValueComposite) : WriteComponentScalar(Location, Set.Value, Local); };
    if (!Target.Locate(Location) || !Check(false)) return DataScalarExecution::Fail(Error, TEXT("data_precondition_mismatch"));
    Target.OriginalField = Location.Leaf; FString DependencyPath; UClass* DependencyBase = nullptr; const bool NeedsDependency = Set.Kind == EDataValueKind::Reference && DataReferenceNeedsLoad(Location.Leaf, Set.ValueComposite, DependencyPath, DependencyBase);
    Effects.bObservedBefore = Observe(false);
    if (!Effects.bObservedBefore || !Check(false)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
    if (!NeedsDependency && !Validate()) { Effects.bObservedAfter = Observe(true); return DataScalarExecution::Fail(Error, TEXT("data_precondition_mismatch")); }
    bool EditableChecked = false;
    if (NeedsDependency) {
        if (!Set.Target.bTableRow) { Effects.bMutationAttempted = true; if (!Asset->CanEditChange(Location.Leaf)) return DataScalarExecution::Fail(Error, TEXT("data_property_not_editable")); if (!Active() || !Check(false)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); EditableChecked = true; }
        FString CurrentPath; UClass* CurrentBase = nullptr; if (!Target.Locate(Location)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
        if (DataReferenceNeedsLoad(Location.Leaf, Set.ValueComposite, CurrentPath, CurrentBase)) {
            if (CurrentPath != DependencyPath) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
            Effects.bDependencyResolutionAttempted = true; Effects.DependencyPath = CurrentPath; const FDataAssetResolution Dependency = ResolveDataAssetTarget(CurrentPath, CurrentBase); Effects.bDependencyLoadAttempted = Dependency.bLoadAttempted; Effects.bDependencyTargetReturned = Dependency.bTargetReturnedByLoad;
            if (!Dependency.Object) { Error = Dependency.Error.IsEmpty() ? TEXT("data_dependency_unavailable") : Dependency.Error; return false; }
        }
        if (!Active() || !Check(false) || !Validate()) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
    }
    if (!Set.Target.bTableRow && !EditableChecked) {
        Effects.bMutationAttempted = true;
        if (!Asset->CanEditChange(Location.Leaf)) return DataScalarExecution::Fail(Error, TEXT("data_property_not_editable"));
        if (!Active() || !Check(false)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
    }
    if (Check(true)) { if (!Validate()) return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); Effects.bObservedAfter = Observe(true); if (!Effects.bObservedAfter || !Check(true)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); return true; }
    Effects.bMutationAttempted = true; Effects.bModifyAttempted = true; Asset->SetFlags(RF_Transactional);
    if (!Target.Stable() || !Target.Asset->Modify()) return DataScalarExecution::Fail(Error, TEXT("data_modify_failed"));
    if (!Active() || !Check(false)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
    if (Set.Target.bTableRow) {
        Effects.bPreNotification = true; FDataTableEditorUtils::BroadcastPreChange(CastChecked<UDataTable>(Target.Asset.Get()), FDataTableEditorUtils::EDataTableChangeInfo::RowData);
        auto Finish = [&]() { if (Target.Stable()) { FDataTableEditorUtils::BroadcastPostChange(CastChecked<UDataTable>(Target.Asset.Get()), FDataTableEditorUtils::EDataTableChangeInfo::RowData); Effects.bPostNotification = true; } };
        if (!Active() || !Check(false) || !Target.Locate(Location)) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); }
        Effects.bWriteAttempted = true;
        if (!Write()) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_write_failed")); }
        UDataTable* Current = Cast<UDataTable>(Target.Asset.Get());
        if (Current) Current->HandleDataTableChanged(FName(*Set.Target.Row, FNAME_Find));
        if (!Check(true)) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_postcondition_mismatch")); }
        Current = Cast<UDataTable>(Target.Asset.Get()); if (Current) Current->MarkPackageDirty();
        Finish();
        if (!Effects.bPostNotification || !Active() || !Check(true)) return DataScalarExecution::Fail(Error, TEXT("data_postcondition_mismatch"));
    } else {
        if (!Target.Locate(Location)) return DataScalarExecution::Fail(Error, TEXT("data_context_changed"));
        Effects.bPreNotification = true; Target.Asset->PreEditChange(Location.Leaf);
        auto Finish = [&]() { FComponentPropertyLocation Current; if (Target.Locate(Current)) { FPropertyChangedEvent Event(Current.Leaf, EPropertyChangeType::Unspecified); Target.Asset->PostEditChangeProperty(Event); Effects.bPostNotification = true; } };
        if (!Active() || !Check(false) || !Target.Locate(Location)) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); }
        const bool Editable = Target.Asset->CanEditChange(Location.Leaf);
        if (!Active() || !Check(false)) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); }
        if (!Editable) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_property_not_editable")); }
        if (!Target.Locate(Location)) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_context_changed")); }
        Effects.bWriteAttempted = true;
        if (!Write()) { Finish(); return DataScalarExecution::Fail(Error, TEXT("data_write_failed")); }
        FPropertyChangedEvent Event(Location.Leaf, EPropertyChangeType::ValueSet); Target.Asset->PostEditChangeProperty(Event); Effects.bPostNotification = true;
        if (!Active() || !Check(true)) return DataScalarExecution::Fail(Error, TEXT("data_postcondition_mismatch"));
    }
    Effects.bObservedAfter = Observe(true);
    if (!Effects.bObservedAfter || !Check(true) || !Validate()) return DataScalarExecution::Fail(Error, TEXT("data_postcondition_mismatch"));
    return true;
}

bool ExecuteDataBatchOnResident(UObject* Asset, const FDataEditBatch& Batch, FDataBatchResult& Result, FString& Error)
{
    Result = FDataBatchResult(); Error.Reset();
    for (const FDataSet& Operation : Batch.Operations) { FDataOperationResult Item; Item.OpId = Operation.OpId; Result.Operations.Add(MoveTemp(Item)); }
    if (Batch.Operations.Num() < 1 || Batch.Operations.Num() > 64 || !DataScalarExecution::Usable(Asset) || !GEditor || !Cast<UTransBuffer>(GEditor->Trans) || GUndo || GIsTransacting || GEditor->IsTransactionActive()) return DataScalarExecution::Fail(Error, TEXT("data_batch_context_unavailable"));
    TWeakObjectPtr<UObject> Target(Asset); TWeakObjectPtr<UPackage> Package(Asset->GetOutermost()); const FString Path = Asset->GetPathName();
    if (!Package.IsValid() || Asset->GetOuter() != Package.Get() || Package->IsDirty() != Batch.bExpectedDirty) return DataScalarExecution::Fail(Error, TEXT("data_batch_dirty_mismatch"));
    TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); UTransBuffer* Buffer = CastChecked<UTransBuffer>(Transactor.Get()); const int32 StartDepth = Buffer->ActiveCount;
    const int32 BeginDepth = GEditor->BeginTransaction(TEXT(""), FText::FromString(TEXT("Data edit batch")), nullptr);
    const FGuid TransactionId = GUndo ? GUndo->GetContext().TransactionId : FGuid();
    const auto Owned = [&]() { return TransactionId.IsValid() && GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GUndo->GetContext().TransactionId == TransactionId; };
    const auto Active = [&]() { return Owned() && BeginDepth == StartDepth && Buffer->ActiveCount == StartDepth + 1 && GEditor->IsTransactionActive(); };
    const auto Execute = [&]() {
        for (int32 Index = 0; Index < Batch.Operations.Num(); ++Index) {
            FDataOperationResult& Item = Result.Operations[Index];
            if (!Active()) { Item.Status = TEXT("failed"); Item.Error = TEXT("data_batch_transaction_changed"); Error = Item.Error; return false; }
            if (!Target.IsValid() || !Package.IsValid() || Target->GetOuter() != Package.Get() || Target->GetPathName() != Path || FindObject<UObject>(nullptr, *Path) != Target.Get()) { Item.Status = TEXT("failed"); Item.Error = TEXT("data_batch_target_changed"); Error = Item.Error; return false; }
            if (!ApplyDataSet(Target.Get(), Batch.Operations[Index], Item.Effects, Item.Error, TransactionId, StartDepth + 1)) { Item.Status = TEXT("failed"); Result.bPossiblyModified |= Item.Effects.bDependencyLoadAttempted || Item.Effects.bMutationAttempted || Item.Effects.bWriteAttempted || Item.Effects.bPreNotification || Item.Effects.bPostNotification; Error = Item.Error; return false; }
            if (!Active()) { Item.Status = TEXT("failed"); Item.Error = TEXT("data_batch_transaction_changed"); Error = Item.Error; Result.bPossiblyModified |= Item.Effects.bDependencyLoadAttempted || Item.Effects.bMutationAttempted || Item.Effects.bWriteAttempted || Item.Effects.bPreNotification || Item.Effects.bPostNotification; return false; }
            Item.Status = TEXT("ok"); Result.bPossiblyModified |= Item.Effects.bDependencyLoadAttempted || Item.Effects.bMutationAttempted || Item.Effects.bWriteAttempted || Item.Effects.bPreNotification || Item.Effects.bPostNotification;
        }
        return true;
    };
    TWeakObjectPtr<UClass> OriginalClass(Asset->GetClass()); UDataTable* OriginalTable = Cast<UDataTable>(Asset); TWeakObjectPtr<UScriptStruct> OriginalRowStruct(OriginalTable ? OriginalTable->RowStruct : nullptr);
    bool Ok = Execute(); const bool Balanced = Active();
    TArray<int32> Projection; TArray<TSharedPtr<FJsonObject>> Before; TArray<const FProperty*> Fields;
    if (Ok && Balanced) {
        for (int32 I = 0; I < Batch.Operations.Num(); ++I) {
            const FDataSet& Op = Batch.Operations[I]; const bool RowOp = Op.Kind == EDataValueKind::AddRow || Op.Kind == EDataValueKind::DeleteRow;
            bool Covered = false;
            for (int32 J = Projection.Num() - 1; J >= 0; --J) {
                const FDataSet& Prior = Batch.Operations[Projection[J]]; const bool SameRow = Op.Target.bTableRow && Prior.Target.bTableRow && Op.Target.Row == Prior.Target.Row;
                if (RowOp && SameRow) Projection.RemoveAt(J);
                else if (!RowOp && SameRow && Prior.Kind == EDataValueKind::AddRow) Covered = true;
                else if (!RowOp && Op.Target.bTableRow == Prior.Target.bTableRow && (!Op.Target.bTableRow || SameRow) && Op.Target.Field == Prior.Target.Field && Op.Target.Owner == Prior.Target.Owner) Projection.RemoveAt(J);
            }
            if (!Covered) Projection.Add(I);
        }
    }
    const auto ObserveEnd = [&](int32 Index, const FProperty*& Field) -> TSharedPtr<FJsonObject> {
        const FDataSet& Op = Batch.Operations[Index];
        if (!Target.IsValid() || !Package.IsValid() || !OriginalClass.IsValid() || Target->GetClass() != OriginalClass.Get() || Target->GetOuter() != Package.Get() || Target->GetPathName() != Path || FindObject<UObject>(nullptr, *Path) != Target.Get()) return nullptr;
        if (Op.Kind == EDataValueKind::AddRow || Op.Kind == EDataValueKind::DeleteRow) {
            UDataTable* Table = Cast<UDataTable>(Target.Get()); UScriptStruct* Struct = OriginalRowStruct.Get();
            if (!Table || Table->GetClass() != UDataTable::StaticClass() || !Struct || Table->RowStruct != Struct || Struct->GetPathName() != Op.Target.RowStruct) return nullptr;
            UUserDefinedStruct* User = Cast<UUserDefinedStruct>(Struct); if (User ? User->Guid.ToString(EGuidFormats::Digits).ToLower() != Op.Target.RowStructGuid : !Op.Target.RowStructGuid.IsEmpty()) return nullptr;
            FName Row(*Op.Target.Row, FNAME_Find); uint8* Data = Row != NAME_None && Row.ToString() == Op.Target.Row ? Table->FindRowUnchecked(Row) : nullptr;
            if (!Data) { auto Absent = MakeShared<FJsonObject>(); Absent->SetStringField(TEXT("type"), TEXT("row_absent")); return Absent; }
            return SnapshotDataRowValue(Struct, Data);
        }
        DataScalarExecution::FTarget Current { Target.Get(), Package.Get(), OriginalRowStruct.Get(), OriginalClass.Get(), Field, Path, Op.Target }; FComponentPropertyLocation Location;
        if (!Current.Locate(Location)) return nullptr; Field = Location.Leaf; FString Local, Verification;
        if (Op.Kind == EDataValueKind::Struct) return SnapshotDataStructValue(Location.Leaf, Location.Address, Local);
        if (Op.Kind == EDataValueKind::Container) return SnapshotDataContainerValue(Location.Leaf, Location.Address);
        if (Op.Kind == EDataValueKind::Reference) return SnapshotDataReferenceValue(Location.Leaf, Location.Address, Verification);
        FComponentScalar Value, Parsed; if (!Current.Read(Value)) return nullptr; auto Json = DataScalarJson(Value); return ParseDataScalarValue(Json, Parsed) ? TSharedPtr<FJsonObject>(Json) : nullptr;
    };
    bool BeforeComplete = true;
    for (int32 Index : Projection) { const FProperty* Field = nullptr; auto Value = ObserveEnd(Index, Field); BeforeComplete &= Value.IsValid(); Before.Add(Value); Fields.Add(Field); }
    if (Owned() && BeginDepth == StartDepth && Buffer->ActiveCount > StartDepth) GEditor->EndTransaction(); else Result.bTransactionLost = true;
    if (!Balanced || !GEditor || !Transactor.IsValid() || GEditor->Trans != Transactor.Get() || Buffer->ActiveCount != StartDepth || GUndo || GEditor->IsTransactionActive()) Result.bTransactionLost = true;
    bool Wrote = false; for (const FDataOperationResult& Item : Result.Operations) Wrote |= Item.Effects.bWriteAttempted;
    if (!Result.bTransactionLost && Wrote && (!Buffer->CanUndo() || Buffer->GetUndoContext().TransactionId != TransactionId)) Result.bTransactionLost = true;
    if (Result.bTransactionLost) Result.EndBoundary = TEXT("transaction_changed");
    else if (Ok) {
        Result.EndBoundary = BeforeComplete ? TEXT("stable") : TEXT("unobservable");
        for (int32 I = 0; I < Projection.Num(); ++I) {
            auto Value = ObserveEnd(Projection[I], Fields[I]); auto Entry = MakeShared<FJsonObject>(); Entry->SetStringField(TEXT("op_id"), Batch.Operations[Projection[I]].OpId);
            Entry->SetStringField(TEXT("status"), Value.IsValid() && Before[I].IsValid() ? TEXT("observed") : TEXT("unobservable"));
            if (Before[I].IsValid()) Entry->SetObjectField(TEXT("baseline"), Before[I].ToSharedRef());
            if (Value.IsValid()) Entry->SetObjectField(TEXT("actual"), Value.ToSharedRef());
            if (!Value.IsValid() || !Before[I].IsValid()) Result.EndBoundary = TEXT("unobservable");
            else if (!FJsonValue::CompareEqual(FJsonValueObject(Before[I]), FJsonValueObject(Value)) && Result.EndBoundary == TEXT("stable")) Result.EndBoundary = TEXT("changed");
            Result.EndObservations.Add(MakeShared<FJsonValueObject>(Entry));
        }
        if (Result.EndBoundary != TEXT("stable")) { Ok = false; Error = TEXT("data_batch_end_boundary_changed"); }
    }
    if (Result.bTransactionLost && Ok) { Ok = false; Error = TEXT("data_batch_transaction_changed"); }
    return Ok;
}

bool ExecuteDataBatch(const FString& AssetPath, const FDataEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const FString ObjectPath = AssetPath + TEXT(".") + FPackageName::GetShortName(AssetPath);
    FDataAssetResolution Resolution;
    if (!GEditor || !GEditor->Trans || GUndo || GIsTransacting || GEditor->IsTransactionActive()) Resolution.Error = TEXT("data_batch_context_unavailable"); else Resolution = ResolveDataAssetTarget(ObjectPath);
    UObject* Asset = Resolution.Object; FDataBatchResult Result;
    bool Ok = false;
    if (!Asset) {
        Error = Resolution.Error.IsEmpty() ? TEXT("data_asset_unavailable") : Resolution.Error;
        for (const FDataSet& Operation : Batch.Operations) { FDataOperationResult Item; Item.OpId = Operation.OpId; Result.Operations.Add(MoveTemp(Item)); }
    } else Ok = ExecuteDataBatchOnResident(Asset, Batch, Result, Error);
    Out->SetStringField(TEXT("asset"), ObjectPath);
    Out->SetBoolField(TEXT("target_was_resident"), Resolution.bWasResident);
    Out->SetBoolField(TEXT("target_load_attempted"), Resolution.bLoadAttempted);
    Out->SetBoolField(TEXT("target_loaded_by_request"), Resolution.bTargetReturnedByLoad);
    Result.bPossiblyModified |= Resolution.bLoadAttempted;
    bool DependencyLoadAttempted = false; for (const FDataOperationResult& Item : Result.Operations) DependencyLoadAttempted |= Item.Effects.bDependencyLoadAttempted;
    Out->SetBoolField(TEXT("load_may_modify_other_assets"), Resolution.bLoadAttempted || DependencyLoadAttempted);
    Out->SetBoolField(TEXT("dependency_load_attempted"), DependencyLoadAttempted);
    Out->SetBoolField(TEXT("row_aba_detection"), false);
    Out->SetBoolField(TEXT("saved"), false);
    Out->SetBoolField(TEXT("possibly_modified"), Result.bPossiblyModified);
    Out->SetBoolField(TEXT("callbacks_may_modify_other_state"), Result.bPossiblyModified);
    Out->SetStringField(TEXT("possibly_modified_asset"), Result.bPossiblyModified ? AssetPath : TEXT(""));
    bool bWriteAttempted = false; for (const FDataOperationResult& Item : Result.Operations) bWriteAttempted |= Item.Effects.bWriteAttempted;
    Out->SetStringField(TEXT("undo"), bWriteAttempted && !Result.bTransactionLost ? TEXT("single_group_not_rollback") : TEXT("no_group_guaranteed"));
    TArray<TSharedPtr<FJsonValue>> Items;
    for (const FDataOperationResult& Item : Result.Operations) {
        auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("op_id"), Item.OpId); Json->SetStringField(TEXT("status"), Item.Status);
        if (!Item.Error.IsEmpty()) Json->SetStringField(TEXT("error"), Item.Error);
        if (Item.Effects.bObservedBefore) Json->SetObjectField(TEXT("value_before"), Item.Effects.CompositeBefore.IsValid() ? Item.Effects.CompositeBefore.ToSharedRef() : DataScalarJson(Item.Effects.Before));
        if (Item.Effects.bObservedAfter) Json->SetObjectField(TEXT("value_after"), Item.Effects.CompositeAfter.IsValid() ? Item.Effects.CompositeAfter.ToSharedRef() : DataScalarJson(Item.Effects.After));
        if (Item.Effects.bDependencyResolutionAttempted) { Json->SetStringField(TEXT("dependency_path"), Item.Effects.DependencyPath); Json->SetBoolField(TEXT("dependency_load_attempted"), Item.Effects.bDependencyLoadAttempted); Json->SetBoolField(TEXT("dependency_target_returned"), Item.Effects.bDependencyTargetReturned); }
        if (!Item.Effects.ReferenceVerificationBefore.IsEmpty()) Json->SetStringField(TEXT("reference_verification_before"), Item.Effects.ReferenceVerificationBefore);
        if (!Item.Effects.ReferenceVerificationAfter.IsEmpty()) Json->SetStringField(TEXT("reference_verification_after"), Item.Effects.ReferenceVerificationAfter);
        Json->SetBoolField(TEXT("mutation_attempted"), Item.Effects.bMutationAttempted); Json->SetBoolField(TEXT("modify_attempted"), Item.Effects.bModifyAttempted); Json->SetBoolField(TEXT("write_attempted"), Item.Effects.bWriteAttempted); Json->SetBoolField(TEXT("pre_notification"), Item.Effects.bPreNotification); Json->SetBoolField(TEXT("post_notification"), Item.Effects.bPostNotification);
        Items.Add(MakeShared<FJsonValueObject>(Json));
    }
    Out->SetArrayField(TEXT("operation_results"), Items);
    auto Boundary = MakeShared<FJsonObject>(); Boundary->SetStringField(TEXT("mode"), TEXT("end_boundary")); Boundary->SetStringField(TEXT("status"), Result.EndBoundary); Boundary->SetArrayField(TEXT("observations"), Result.EndObservations); Out->SetObjectField(TEXT("end_boundary"), Boundary);
    return Ok;
}
