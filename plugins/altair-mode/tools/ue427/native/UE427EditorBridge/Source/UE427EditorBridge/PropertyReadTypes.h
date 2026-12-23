#pragma once
#include "CoreMinimal.h"
#include "Json.h"

enum class EPropertyTargetKind : uint8 { Object, CDO, Row };
struct FPropertyReadTarget
{
    EPropertyTargetKind Kind = EPropertyTargetKind::Object;
    FString ObjectPath, ExpectedClass, RowName;
    TSharedPtr<FJsonObject> Requested;
};
struct FPropertyReadBudget
{
    int32 MaxDepth = 8;
    int32 MaxElements = 2048;
    int32 MaxBytes = 262144;
};
using FReadFieldSets = TMap<FString, TArray<FString>>;

struct FPropertyReadBudgetState
{
    explicit FPropertyReadBudgetState(const FPropertyReadBudget& InLimits) : Limits(InLimits) {}
    FPropertyReadBudget Limits;
    int32 Elements = 0, Bytes = 0, Depth = 0;
    bool bExhausted = false;
    bool Charge(int32 ByteCount = 0, int32 ElementCount = 0)
    {
        if (bExhausted || ByteCount < 0 || ElementCount < 0 ||
            ByteCount > Limits.MaxBytes - Bytes || ElementCount > Limits.MaxElements - Elements)
        { bExhausted = true; return false; }
        Bytes += ByteCount; Elements += ElementCount; return true;
    }
    bool String(const FString& Text)
    {
        // Six bytes per UTF-16 unit bounds JSON escaping and UTF-8 encoding.
        if (Text.Len() > (Limits.MaxBytes - Bytes - 2) / 6) { bExhausted = true; return false; }
        return Charge(Text.Len() * 6 + 2);
    }
};
