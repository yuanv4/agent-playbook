#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "AssetResolver.h"
#include "PropertyReadTypes.h"

// No Niagara link dependency: disabled Niagara must not prevent Blueprint inspection.
bool ParseNiagaraSelectors(const TSharedRef<FJsonObject>& Request, TArray<FString>& Sections, TArray<FString>& ObjectPaths, FString& Error);
bool IsNiagaraAvailable();

bool InspectNiagaraAsset(const FResolvedAsset& Resolved, const TArray<FString>& Sections,
    const TArray<FString>& ObjectPaths, const FReadFieldSets& FieldSets, const TSharedRef<FJsonObject>& Report, bool& bPartial, FString& Error);
