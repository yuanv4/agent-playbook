#include "DataBatch.h"
#include "DataScalarValue.h"
#include "DataStructValue.h"
#include "DataContainerValue.h"
#include "DataReferenceValue.h"
#include "DataRowValue.h"
namespace DataBatchParsing
{
bool Fields(const TSharedPtr<FJsonObject>& Object, std::initializer_list<const TCHAR*> Required, std::initializer_list<const TCHAR*> Optional = {})
{
    if (!Object.IsValid()) return false;
    TSet<FString> Allowed;
    for (const TCHAR* Name : Required) { if (!Object->HasField(Name)) return false; Allowed.Add(Name); }
    for (const TCHAR* Name : Optional) Allowed.Add(Name);
    for (const auto& Pair : Object->Values) if (!Allowed.Contains(Pair.Key)) return false;
    return true;
}
bool Text(const FString& Value, int32 Limit)
{
    if (Value.IsEmpty() || Value.Len() > Limit || Value.TrimStartAndEnd() != Value) return false;
    for (TCHAR C : Value) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false;
    return true;
}
bool Identifier(const FString& Value)
{
    if (!Text(Value, 100)) return false;
    for (int32 Index = 0; Index < Value.Len(); ++Index) {
        const TCHAR C = Value[Index];
        if (!(C == '_' || (C >= 'A' && C <= 'Z') || (C >= 'a' && C <= 'z') || (Index && C >= '0' && C <= '9'))) return false;
    }
    return true;
}
bool Guid(const FString& Value)
{
    FGuid Parsed;
    return Value.Len() == 32 && FGuid::ParseExact(Value, EGuidFormats::Digits, Parsed) && Parsed.IsValid() && Parsed.ToString(EGuidFormats::Digits).ToLower() == Value;
}
bool Object(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key, TSharedPtr<FJsonObject>& Out)
{
    const TSharedPtr<FJsonObject>* Found = nullptr;
    if (!Parent->TryGetObjectField(Key, Found) || !Found || !Found->IsValid()) return false;
    Out = *Found; return true;
}
bool Scalar(const TSharedPtr<FJsonObject>& Value, FComponentScalar& Out)
{
    return ParseDataScalarValue(Value, Out);
}
}
bool ParseDataBatch(const TSharedRef<FJsonObject>& Input, FDataEditBatch& Out, FString& Error)
{
    using namespace DataBatchParsing;
    Error = TEXT("invalid_data_batch");
    FDataEditBatch Parsed;
    const TSharedPtr<FJsonObject> Root = Input;
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    if (!Fields(Root, {TEXT("expectedDirty"), TEXT("operations")}) || !Root->TryGetBoolField(TEXT("expectedDirty"), Parsed.bExpectedDirty) || !Root->TryGetArrayField(TEXT("operations"), Values) || !Values || Values->Num() < 1 || Values->Num() > 64) return false;
    TSet<FString> Ids;
    for (const TSharedPtr<FJsonValue>& Entry : *Values) {
        const TSharedPtr<FJsonObject>* EntryPointer = nullptr;
        if (!Entry.IsValid() || !Entry->TryGetObject(EntryPointer) || !EntryPointer || !EntryPointer->IsValid()) return false;
        const TSharedPtr<FJsonObject>& Item = *EntryPointer;
        FDataSet Set; FString Op; TSharedPtr<FJsonObject> Target, Expected, Value;
        if (!Item->TryGetStringField(TEXT("opId"), Set.OpId) || !Identifier(Set.OpId) || Ids.Contains(Set.OpId) || !Item->TryGetStringField(TEXT("op"), Op) || !Object(Item, TEXT("target"), Target) || !Object(Item, TEXT("expected"), Expected)) return false;
        if (Op == TEXT("add_row") || Op == TEXT("delete_row")) {
            const bool Adding = Op == TEXT("add_row"); if (Adding ? !Fields(Item, {TEXT("opId"), TEXT("op"), TEXT("target"), TEXT("sourceRow"), TEXT("expected")}) : !Fields(Item, {TEXT("opId"), TEXT("op"), TEXT("target"), TEXT("expected")})) return false;
            FDataFieldSelector& Row = Set.Target; Row.bTableRow = true; if (!Fields(Target, {TEXT("row"), TEXT("rowStruct")}, {TEXT("rowStructGuid")}) || !Target->TryGetStringField(TEXT("row"), Row.Row) || !Text(Row.Row, 256) || Row.Row.Equals(TEXT("None"), ESearchCase::IgnoreCase) || !Target->TryGetStringField(TEXT("rowStruct"), Row.RowStruct) || !Text(Row.RowStruct, 1024) || !Row.RowStruct.StartsWith(TEXT("/")) || !ParseDataRowValue(Expected)) return false;
            FString ExpectedPath, ExpectedGuid; if (!Expected->TryGetStringField(TEXT("structPath"), ExpectedPath) || ExpectedPath != Row.RowStruct || Target->HasField(TEXT("rowStructGuid")) != Expected->HasField(TEXT("structGuid"))) return false; if (Target->HasField(TEXT("rowStructGuid")) && (!Target->TryGetStringField(TEXT("rowStructGuid"), Row.RowStructGuid) || !Guid(Row.RowStructGuid) || !Expected->TryGetStringField(TEXT("structGuid"), ExpectedGuid) || ExpectedGuid != Row.RowStructGuid)) return false;
            if (Adding && (!Item->TryGetStringField(TEXT("sourceRow"), Set.SourceRow) || !Text(Set.SourceRow, 256) || Set.SourceRow.Equals(TEXT("None"), ESearchCase::IgnoreCase) || Set.SourceRow.Equals(Row.Row, ESearchCase::IgnoreCase))) return false; Set.Kind = Adding ? EDataValueKind::AddRow : EDataValueKind::DeleteRow; Set.ExpectedComposite = Expected; Ids.Add(Set.OpId); Parsed.Operations.Add(MoveTemp(Set)); continue;
        }
        if (!Fields(Item, {TEXT("opId"), TEXT("op"), TEXT("target"), TEXT("expected"), TEXT("value")}) || (Op != TEXT("set_scalar") && Op != TEXT("set_struct") && Op != TEXT("set_container") && Op != TEXT("set_reference")) || !Object(Item, TEXT("value"), Value)) return false;
        FDataFieldSelector& Select = Set.Target;
        if (!Fields(Target, {TEXT("field"), TEXT("owner")}, {TEXT("row"), TEXT("rowStruct"), TEXT("rowStructGuid"), TEXT("fieldGuid")}) || !Target->TryGetStringField(TEXT("field"), Select.Field) || !Text(Select.Field, 256) || !Target->TryGetStringField(TEXT("owner"), Select.Owner) || !Text(Select.Owner, 1024) || !Select.Owner.StartsWith(TEXT("/"))) return false;
        Select.bTableRow = Target->HasField(TEXT("row"));
        if (Select.bTableRow) {
            if (!Target->TryGetStringField(TEXT("row"), Select.Row) || !Text(Select.Row, 256) || !Target->TryGetStringField(TEXT("rowStruct"), Select.RowStruct) || !Text(Select.RowStruct, 1024) || !Select.RowStruct.StartsWith(TEXT("/"))) return false;
            if (Target->HasField(TEXT("rowStructGuid")) != Target->HasField(TEXT("fieldGuid"))) return false;
            if (Target->HasField(TEXT("rowStructGuid")) && (!Target->TryGetStringField(TEXT("rowStructGuid"), Select.RowStructGuid) || !Guid(Select.RowStructGuid) || !Target->TryGetStringField(TEXT("fieldGuid"), Select.FieldGuid) || !Guid(Select.FieldGuid))) return false;
        } else if (Target->HasField(TEXT("rowStruct")) || Target->HasField(TEXT("rowStructGuid")) || Target->HasField(TEXT("fieldGuid"))) return false;
        if (Op == TEXT("set_struct")) {
            FString ExpectedType, ValueType; int32 Work = 0;
            if (!Expected->TryGetStringField(TEXT("type"), ExpectedType) || ExpectedType != TEXT("struct") || !Value->TryGetStringField(TEXT("type"), ValueType) || ValueType != TEXT("struct") || !ParseDataStructValue(Expected, 0, Work) || !ParseDataStructValue(Value, 0, Work)) return false;
            Set.Kind = EDataValueKind::Struct; Set.ExpectedComposite = Expected; Set.ValueComposite = Value;
        } else if (Op == TEXT("set_container")) {
            FString ExpectedType, ValueType;
            if (!ParseDataContainerValue(Expected) || !ParseDataContainerValue(Value) || !Expected->TryGetStringField(TEXT("type"), ExpectedType) || !Value->TryGetStringField(TEXT("type"), ValueType) || ExpectedType != ValueType) return false;
            for (const TCHAR* Key : {TEXT("structPath"), TEXT("structGuid"), TEXT("elementType"), TEXT("keyType"), TEXT("valueType")}) { FString A, B; const bool HasA = Expected->TryGetStringField(Key, A), HasB = Value->TryGetStringField(Key, B); if (HasA != HasB || (HasA && A != B)) return false; }
            Set.Kind = EDataValueKind::Container; Set.ExpectedComposite = Expected; Set.ValueComposite = Value;
        } else if (Op == TEXT("set_reference")) {
            FString ExpectedType, ValueType, ExpectedClass, ValueClass;
            if (!ParseDataReferenceValue(Expected) || !ParseDataReferenceValue(Value) || !Expected->TryGetStringField(TEXT("type"), ExpectedType) || !Value->TryGetStringField(TEXT("type"), ValueType) || ExpectedType != ValueType || !Expected->TryGetStringField(TEXT("classPath"), ExpectedClass) || !Value->TryGetStringField(TEXT("classPath"), ValueClass) || ExpectedClass != ValueClass) return false;
            Set.Kind = EDataValueKind::Reference; Set.ExpectedComposite = Expected; Set.ValueComposite = Value;
        } else if (!Scalar(Expected, Set.Expected) || !Scalar(Value, Set.Value) || Set.Expected.Type != Set.Value.Type || Set.Expected.EnumPath != Set.Value.EnumPath) return false;
        Ids.Add(Set.OpId); Parsed.Operations.Add(MoveTemp(Set));
    }
    Out = MoveTemp(Parsed); Error.Reset(); return true;
}
