#pragma once

#include "CoreMinimal.h"
#include "Json.h"
#include "Misc/Paths.h"
#include "UObject/Object.h"

// Small wire types and helpers shared by the native bridge modules. Keep this file free
// of per-view policy so no reader can reintroduce its own JSON conventions.
using FJsonObjectRef = TSharedRef<FJsonObject>;
using FJsonValues = TArray<TSharedPtr<FJsonValue>>;

namespace BridgeLimits
{
// Part of the frozen mailbox protocol: request byte cap and name-filter limits.
constexpr int32 MaxRequestBytes = 64 * 1024;
constexpr int32 MaxNames = 128;
constexpr int32 MaxNameLength = 128;
}

inline FString NormalizePath(FString Path)
{
    Path = FPaths::ConvertRelativePathToFull(Path);
    FPaths::NormalizeFilename(Path);
    return Path;
}

inline FString ObjectPath(const UObject* Object) { return Object ? Object->GetPathName() : FString(); }

inline void AddString(FJsonValues& Array, const FString& Value)
{
    Array.Add(MakeShared<FJsonValueString>(Value));
}

inline void WriteCapabilities(const TSharedRef<FJsonObject>& Out, const TArray<const TCHAR*>& Capabilities)
{
    FJsonValues Values;
    for (const TCHAR* Capability : Capabilities) AddString(Values, Capability);
    Out->SetArrayField(TEXT("capabilities"), Values);
}
