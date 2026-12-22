#pragma once

#include "CoreMinimal.h"
#include "UObject/UObjectIterator.h"

// UE4.27 registry class metadata is a short name; never choose an arbitrary duplicate.
inline UClass* UniqueLoadedClass(FName Name)
{
    UClass* Found = nullptr;
    for (TObjectIterator<UClass> It; It; ++It)
    {
        if (It->GetFName() != Name) continue;
        if (Found) return nullptr;
        Found = *It;
    }
    return Found;
}
