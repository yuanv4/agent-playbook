#pragma once
#include "CoreMinimal.h"
#include "BridgeUtils.h"
#include "Containers/StringConv.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonReader.h"
#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include <bcrypt.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

namespace NativeModule
{
extern bool Executing;
inline bool HashText(const FString& Text)
{
    if (Text.Len() != 64) return false;
    for (TCHAR C : Text) if (!((C >= '0' && C <= '9') || (C >= 'a' && C <= 'f'))) return false;
    return true;
}
struct FOutput
{
    TArray<uint8> Bytes;
    int32 Limit = 0;
    bool bExceeded = false;
};
inline void CopyOutput(void* Context, const char* Data, unsigned Count)
{
    FOutput& Out = *static_cast<FOutput*>(Context);
    if (Out.bExceeded) return;
    if (!Data || Count > static_cast<unsigned>(Out.Limit - Out.Bytes.Num())) { Out.bExceeded = true; return; }
    Out.Bytes.Append(reinterpret_cast<const uint8*>(Data), static_cast<int32>(Count));
}
inline bool Matches(const TSharedPtr<FJsonObject>& Object, const TCHAR* Key, const FString& Expected)
{
    FString Value;
    return Object->HasTypedField<EJson::String>(Key) && Object->TryGetStringField(Key, Value) && Value.Equals(Expected, ESearchCase::CaseSensitive);
}

inline bool DecodeJson(const TArray<uint8>& Bytes, TSharedPtr<FJsonObject>& Out)
{
    if (Bytes.Num() == 0) return false;
    FUTF8ToTCHAR Utf8(reinterpret_cast<const ANSICHAR*>(Bytes.GetData()), Bytes.Num());
    return FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Utf8.Length(), Utf8.Get())), Out) && Out.IsValid();
}
#if PLATFORM_WINDOWS
inline bool HashBytesSha256(TArray<uint8>& Bytes, FString& Hash)
{
    BCRYPT_ALG_HANDLE Algorithm = nullptr;
    if (BCryptOpenAlgorithmProvider(&Algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) < 0) return false;
    uint8 Digest[32];
    DWORD ObjectBytes = 0, PropertyBytes = 0;
    NTSTATUS Status = BCryptGetProperty(Algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&ObjectBytes), sizeof(ObjectBytes), &PropertyBytes, 0);
    TArray<uint8> HashObject;
    if (Status >= 0) HashObject.SetNumUninitialized(ObjectBytes);
    BCRYPT_HASH_HANDLE Hasher = nullptr;
    if (Status >= 0) Status = BCryptCreateHash(Algorithm, &Hasher, HashObject.GetData(), HashObject.Num(), nullptr, 0, 0);
    if (Status >= 0) Status = BCryptHashData(Hasher, Bytes.GetData(), Bytes.Num(), 0);
    if (Status >= 0) Status = BCryptFinishHash(Hasher, Digest, sizeof(Digest), 0);
    if (Hasher) BCryptDestroyHash(Hasher);
    BCryptCloseAlgorithmProvider(Algorithm, 0);
    if (Status < 0) return false;
    Hash = BytesToHex(Digest, UE_ARRAY_COUNT(Digest)).ToLower();
    return true;
}
inline FString DeriveEngineRoot()
{
    FString Root = NormalizePath(FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::EngineDir(), TEXT(".."))));
    FPaths::NormalizeDirectoryName(Root);
    return Root;
}
inline FString EngineRootHash16(const FString& EngineRoot)
{
    FString Root = NormalizePath(EngineRoot);
    FPaths::NormalizeDirectoryName(Root);
    FTCHARToUTF8 Utf8(*Root.ToLower());
    TArray<uint8> Bytes;
    Bytes.Append(reinterpret_cast<const uint8*>(Utf8.Get()), Utf8.Length());
    FString Hash;
    return HashBytesSha256(Bytes, Hash) ? Hash.Left(16) : FString();
}
inline FString SafeSegment(const FString& Value)
{
    FTCHARToUTF8 TextBytes(*Value);
    FString Result;
    for (int32 Index = 0; Index < TextBytes.Length(); ++Index)
    {
        const uint8 Byte = static_cast<uint8>(TextBytes.Get()[Index]);
        if ((Byte >= 'a' && Byte <= 'z') || (Byte >= 'A' && Byte <= 'Z') || (Byte >= '0' && Byte <= '9') ||
            Byte == '-' || Byte == '_' || (Byte == '.' && Index > 0 && Index + 1 < TextBytes.Length() && TextBytes.Get()[Index - 1] != '.'))
            Result.AppendChar(Byte);
        else Result += FString::Printf(TEXT("~%02X"), static_cast<uint32>(Byte));
    }
    const int32 Dot = Result.Find(TEXT("."));
    const FString Stem = (Dot == INDEX_NONE ? Result : Result.Left(Dot)).ToUpper();
    if (Stem == TEXT("CON") || Stem == TEXT("PRN") || Stem == TEXT("AUX") || Stem == TEXT("NUL") ||
        (Stem.Len() == 4 && (Stem.StartsWith(TEXT("COM")) || Stem.StartsWith(TEXT("LPT"))) && Stem[3] >= '1' && Stem[3] <= '9'))
        Result = TEXT("~") + Result;
    return Result;
}
struct FLockedImage
{
    HANDLE File = INVALID_HANDLE_VALUE;
    HMODULE Module = nullptr;
    TArray<HANDLE> Directories;
    FLockedImage() = default;
    FLockedImage(const FLockedImage&) = delete;
    FLockedImage& operator=(const FLockedImage&) = delete;
    FLockedImage(FLockedImage&& Other) { *this = MoveTemp(Other); }
    FLockedImage& operator=(FLockedImage&& Other)
    {
        if (this == &Other) return *this;
        Release();
        File = Other.File;
        Module = Other.Module;
        Directories = MoveTemp(Other.Directories);
        Other.File = INVALID_HANDLE_VALUE;
        Other.Module = nullptr;
        Other.Directories.Reset();
        return *this;
    }
    HMODULE DetachModule()
    {
        HMODULE Result = Module;
        Module = nullptr;
        return Result;
    }
    ~FLockedImage() { Release(); }
private:
    void Release()
    {
        if (Module) FreeLibrary(Module);
        if (File != INVALID_HANDLE_VALUE) CloseHandle(File);
        for (HANDLE Directory : Directories) CloseHandle(Directory);
    }
public:
    bool Read(const FString& Path, int32 MaxBytes, TArray<uint8>& Bytes, FString& Hash)
    {
        if (FPaths::IsRelative(Path) || Path.Contains(TEXT("..")) || Path.StartsWith(TEXT("\\\\"))) return false;
        FString Parent = FPaths::GetPath(NormalizePath(Path));
        while (Parent.Len() > 3)
        {
            HANDLE Directory = CreateFileW(*Parent, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (Directory == INVALID_HANDLE_VALUE) return false;
            Directories.Add(Directory);
            BY_HANDLE_FILE_INFORMATION Information;
            if (!GetFileInformationByHandle(Directory, &Information) || (Information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
            const FString Next = FPaths::GetPath(Parent);
            if (Next == Parent) return false;
            Parent = Next;
        }
        File = CreateFileW(*Path, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (File == INVALID_HANDLE_VALUE) return false;
        BY_HANDLE_FILE_INFORMATION FileInfo;
        if (!GetFileInformationByHandle(File, &FileInfo) ||
            (FileInfo.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) return false;
        WCHAR FinalPath[32768];
        DWORD Length = GetFinalPathNameByHandleW(File, FinalPath, UE_ARRAY_COUNT(FinalPath), FILE_NAME_NORMALIZED);
        if (!Length || Length >= UE_ARRAY_COUNT(FinalPath)) return false;
        FString Canonical(FinalPath);
        Canonical.RemoveFromStart(TEXT("\\\\?\\"));
        if (!NormalizePath(Canonical).Equals(NormalizePath(Path), ESearchCase::IgnoreCase)) return false;
        LARGE_INTEGER Size;
        if (!GetFileSizeEx(File, &Size) || Size.QuadPart < 1 || Size.QuadPart > MaxBytes) return false;
        Bytes.SetNumUninitialized(static_cast<int32>(Size.QuadPart));
        DWORD ReadCount = 0;
        if (!ReadFile(File, Bytes.GetData(), Bytes.Num(), &ReadCount, nullptr) || ReadCount != static_cast<DWORD>(Bytes.Num())) return false;
        return HashBytesSha256(Bytes, Hash);
    }
};
#endif

}
