#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "PropertyReadTypes.h"
class FProperty;
class UStruct;
class FReflectedValueWriter;

namespace ReflectedFields
{
// Compare stored spelling. Never construct/intern an FName from caller input.
FProperty* FindExact(const UStruct* Type, const FString& Name, FPropertyReadBudgetState* Budget = nullptr);
TArray<FProperty*> Select(const UStruct* Type, const TArray<FString>& Names, bool bIgnoreCase = false);
TSharedRef<FJsonObject> Descriptor(FProperty* Property);
bool Eligible(FProperty* Property);
void Collect(const UStruct* Type, const void* Data, const TArray<FString>& Names,
    const TSharedRef<FJsonObject>& Out, FReflectedValueWriter& Writer,
    bool bOmitMissing, TArray<TSharedPtr<FJsonValue>>* Missing = nullptr);
const TArray<FString>& FieldSet(const FReadFieldSets& Sets, const TCHAR* Key);
void EchoFieldSets(const FReadFieldSets& Sets, const TSharedRef<FJsonObject>& Report);
TSharedRef<FJsonObject> SchemaIdentity(const UStruct* Type, const TArray<FProperty*>& Selected, FPropertyReadBudgetState* Budget = nullptr);
}
