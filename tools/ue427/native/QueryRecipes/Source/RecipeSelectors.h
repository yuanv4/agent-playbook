#pragma once
#include "CoreMinimal.h"
#include "Json.h"
bool ParseNiagaraSelectors(const TSharedRef<FJsonObject>&, TArray<FString>&, TArray<FString>&, FString&);
bool IsRegistryDiscoveryPath(const FString&);
bool IsRegistryDiscoveryClass(const FString&);
