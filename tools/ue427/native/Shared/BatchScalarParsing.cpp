#include "BatchScalarParsing.h"

namespace BlueprintBatchParsing
{
bool Fields(const TSharedPtr<FJsonObject>& Obj, std::initializer_list<const TCHAR*> Required, std::initializer_list<const TCHAR*> Optional)
{
    if (!Obj.IsValid()) return false;
    TSet<FString> Allowed;
    for (const TCHAR* Name : Required) { if (!Obj->HasField(Name)) return false; Allowed.Add(Name); }
    for (const TCHAR* Name : Optional) Allowed.Add(Name);
    for (const auto& Field : Obj->Values) if (!Allowed.Contains(Field.Key)) return false;
    return true;
}

bool Text(const FString& Value, int32 Max)
{
    if (Value.IsEmpty() || Value.Len() > Max || Value.TrimStartAndEnd() != Value) return false;
    for (TCHAR C : Value) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false;
    return true;
}

bool Scalar(const TSharedPtr<FJsonObject>& Obj, FComponentScalar& Out)
{
    if (!Obj.IsValid() || !Obj->TryGetStringField(TEXT("type"), Out.Type)) return false;
    if (Out.Type == TEXT("enum")) return Fields(Obj, {TEXT("type"), TEXT("enumPath"), TEXT("value")}) && Obj->TryGetStringField(TEXT("enumPath"), Out.EnumPath) && Text(Out.EnumPath, 1024) && Out.EnumPath.StartsWith(TEXT("/")) && Obj->TryGetStringField(TEXT("value"), Out.Text) && Text(Out.Text, 256);
    if (!Fields(Obj, {TEXT("type"), TEXT("value")})) return false;
    if (Out.Type == TEXT("bool")) return Obj->TryGetBoolField(TEXT("value"), Out.Boolean);
    double Number = 0; if (Out.Type == TEXT("int")) { if (!Obj->TryGetNumberField(TEXT("value"), Number) || !FMath::IsFinite(Number) || Number < MIN_int32 || Number > MAX_int32 || FMath::FloorToDouble(Number) != Number) return false; Out.Integer = int32(Number); return true; }
    if (Out.Type == TEXT("float")) return Obj->TryGetNumberField(TEXT("value"), Out.Number) && FMath::IsFinite(Out.Number) && FMath::IsFinite(float(Out.Number));
    if (Out.Type == TEXT("name") || Out.Type == TEXT("string")) { if (!Obj->TryGetStringField(TEXT("value"), Out.Text) || Out.Text.Len() > 1024) return false; for (TCHAR C : Out.Text) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false; return true; }
    return false;
}
}
