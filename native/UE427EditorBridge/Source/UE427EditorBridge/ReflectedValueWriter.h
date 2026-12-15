#pragma once

#include "CoreMinimal.h"
#include "Json.h"
#include "ReflectedValueTraversal.h"
#include "PropertyReadTypes.h"

class FProperty;

// Per-view policy for the one canonical reflected-value serializer. Defaults match the
// historical Data/Defaults/Material behavior; Niagara overrides the few fields it needs.
struct FReflectedValuePolicy
{
    bool bSkipTransient = false;
    bool bExpandStaticArrays = true;
    bool bExpandMapsAndSets = true;
    bool bOmitWeakAndLazy = false;
    bool bEnumUnknownAsObject = false;
    bool bOmitRawParameterBytes = false;
    const TCHAR* NonFiniteReason = TEXT("nonfinite");
    const TCHAR* WeakLazyReason = TEXT("weak_or_lazy_reference");
    const TCHAR* StaticArrayReason = TEXT("unsupported_static_array");
    const TCHAR* TransientReason = TEXT("transient_deprecated_or_delegate");
};

// Which policy table row a reader uses. The table itself lives in ReflectedValueWriter.cpp.
enum class EReflectedValueScope : uint8
{
    Defaults = 0,
    Data = 1,
    Material = 2,
    Niagara = 3,
};

const FReflectedValuePolicy& ReflectedValuePolicy(EReflectedValueScope Scope);

struct FReflectedValueResult
{
    TSharedPtr<FJsonValue> Value;
    bool bPartial = false;
    bool bUnordered = false;
};

// The only implementation of reflected-property -> JSON conversion in the module.
// Every reader must use this writer instead of hand-rolling CastField<> serialization.
class FReflectedValueWriter
{
public:
    explicit FReflectedValueWriter(const FReflectedValuePolicy& InPolicy, FPropertyReadBudgetState* InBudget = nullptr);

    // bElement prevents a static array element from being expanded again.
    FReflectedValueResult Write(FProperty* Property, const void* Data, bool bElement = false);

    // Explicit omission marker. Marks the value partial so complete_for_scope can drop.
    TSharedPtr<FJsonValue> Omit(const TCHAR* Reason);

    bool IsPartial() const { return bPartial; }

private:
    TSharedPtr<FJsonValue> WriteRecursive(FProperty* Property, const void* Data, bool bElement = false);
    TSharedPtr<FJsonValue> WriteValue(FProperty* Property, const void* Data, bool bElement);
    TSharedPtr<FJsonValue> String(const FString& Value);
    bool VisitSlot();
    FPropertyReadBudgetState* Budget;
    FReflectedValuePolicy Policy;
    FReflectedValueTraversal Traversal;
    bool bPartial = false;
    bool bWritePartial = false;
    bool bUnordered = false;
};
