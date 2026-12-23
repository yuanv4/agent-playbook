#include "DataScalarValue.h"
#include "BatchScalarParsing.h"
#include <cmath>

bool ParseDataScalarValue(const TSharedPtr<FJsonObject>& Value, FComponentScalar& Out)
{
    if (!BlueprintBatchParsing::Scalar(Value, Out)) return false;
    if (Out.Type == TEXT("float")) { if (double(float(Out.Number)) != Out.Number) return false; if (Out.Number == 0) Out.Number = 0.0; return true; }
    const auto Number = Value->TryGetField(TEXT("value")); return !Number.IsValid() || Number->Type != EJson::Number || Number->AsNumber() != 0 || !std::signbit(Number->AsNumber());
}
TSharedRef<FJsonObject> DataScalarJson(const FComponentScalar& Value)
{
    FComponentScalar Canonical = Value; if (Canonical.Type == TEXT("float") && Canonical.Number == 0) Canonical.Number = 0.0; return ComponentScalarJson(Canonical);
}
