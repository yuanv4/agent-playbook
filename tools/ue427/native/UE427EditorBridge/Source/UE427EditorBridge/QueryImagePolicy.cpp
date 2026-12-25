#include "QueryImagePolicy.h"
#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include "Windows/HideWindowsPlatformTypes.h"
namespace
{
struct FPeImage
{
    const TArray<uint8>& Bytes;
    IMAGE_NT_HEADERS64 Header;
    TArray<IMAGE_SECTION_HEADER> Sections;
    template <typename T> bool At(uint32 Offset, T& Value) const
    {
        if (static_cast<uint64>(Offset) + sizeof(T) > static_cast<uint64>(Bytes.Num())) return false;
        FMemory::Memcpy(&Value, Bytes.GetData() + Offset, sizeof(T));
        return true;
    }
    bool Offset(uint32 Rva, uint32 Count, uint32& Out) const
    {
        if (Rva < Header.OptionalHeader.SizeOfHeaders && static_cast<uint64>(Rva) + Count <= static_cast<uint64>(Bytes.Num())) { Out = Rva; return true; }
        for (const auto& Section : Sections)
        {
            if (Rva < Section.VirtualAddress) continue;
            const uint64 Delta = static_cast<uint64>(Rva) - Section.VirtualAddress;
            if (Delta + Count > Section.SizeOfRawData) continue;
            const uint64 FileOffset = static_cast<uint64>(Section.PointerToRawData) + Delta;
            if (FileOffset + Count > static_cast<uint64>(Bytes.Num())) return false;
            Out = static_cast<uint32>(FileOffset); return true;
        }
        return false;
    }
    template <typename T> bool RvaAt(uint32 Rva, T& Value) const { uint32 FileOffset = 0; return Offset(Rva, sizeof(T), FileOffset) && At(FileOffset, Value); }
    bool Name(uint32 Rva, FString& Out) const
    {
        Out.Reset();
        for (uint32 Index = 0; Index < 512; Index++)
        {
            uint8 Character = 0;
            if (Rva > MAX_uint32 - Index || !RvaAt(Rva + Index, Character)) return false;
            if (!Character) return !Out.IsEmpty();
            if (Character < 32 || Character > 126) return false;
            Out.AppendChar(static_cast<TCHAR>(Character));
        }
        return false;
    }
    bool Parse()
    {
        IMAGE_DOS_HEADER Dos;
        if (!At(0, Dos) || Dos.e_magic != IMAGE_DOS_SIGNATURE || Dos.e_lfanew < 0 || !At(static_cast<uint32>(Dos.e_lfanew), Header) ||
            Header.Signature != IMAGE_NT_SIGNATURE || Header.FileHeader.Machine != IMAGE_FILE_MACHINE_AMD64 ||
            Header.OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC || Header.FileHeader.SizeOfOptionalHeader != sizeof(IMAGE_OPTIONAL_HEADER64) ||
            Header.FileHeader.NumberOfSections == 0 || Header.FileHeader.NumberOfSections > 96 || Header.OptionalHeader.NumberOfRvaAndSizes < IMAGE_NUMBEROF_DIRECTORY_ENTRIES) return false;
        const uint64 Table = static_cast<uint64>(Dos.e_lfanew) + sizeof(IMAGE_NT_HEADERS64);
        for (uint32 Index = 0; Index < Header.FileHeader.NumberOfSections; Index++)
        {
            IMAGE_SECTION_HEADER Section;
            const uint64 Position = Table + Index * sizeof(Section);
            if (Position > MAX_uint32 || !At(static_cast<uint32>(Position), Section)) return false;
            Sections.Add(Section);
        }
        return true;
    }
};
}
#endif
bool AuditQueryImage(const TArray<uint8>& Bytes, const TArray<FString>& ApprovedImports, FString& Error, const TCHAR* Entry)
{
    return AuditNativeImage(Bytes, ApprovedImports, { FString(Entry) }, false, Error);
}

bool AuditNativeImage(const TArray<uint8>& Bytes, const TArray<FString>& ApprovedImports,
    const TArray<FString>& RequiredExports, bool bRequireExactImports, FString& Error, uint32* OutSizeOfImage)
{
#if PLATFORM_WINDOWS
    FPeImage Image { Bytes, {}, {} };
    if (!Image.Parse() || !Image.Header.OptionalHeader.SizeOfImage) { Error = TEXT("query_pe_invalid"); return false; }
    const auto& Delay = Image.Header.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT];
    if (Delay.VirtualAddress || Delay.Size) { Error = TEXT("query_delay_imports_forbidden"); return false; }
    const auto& Imports = Image.Header.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
    TSet<FString> AllowedNames, ActualNames;
    for (const FString& Name : ApprovedImports) AllowedNames.Add(Name.ToLower());
    bool bTerminated = !Imports.VirtualAddress && !Imports.Size;
    for (uint32 Index = 0; !bTerminated && Index < 4096; Index++)
    {
        const uint64 Position = static_cast<uint64>(Imports.VirtualAddress) + Index * sizeof(IMAGE_IMPORT_DESCRIPTOR);
        IMAGE_IMPORT_DESCRIPTOR Import;
        if ((Index + 1) * sizeof(Import) > Imports.Size || Position > MAX_uint32 || !Image.RvaAt(static_cast<uint32>(Position), Import)) break;
        if (!Import.Name && !Import.FirstThunk && !Import.OriginalFirstThunk) { bTerminated = true; break; }
        FString Name;
        if (!Image.Name(Import.Name, Name) || Name.Contains(TEXT("/")) || Name.Contains(TEXT("\\")) || Name.Contains(TEXT(":"))) break;
        Name = Name.ToLower();
        if (Name.Len() <= 4 || !Name.EndsWith(TEXT(".dll"))) break;
        for (const TCHAR C : Name)
        {
            if (!(FChar::IsAlnum(C) || C == '_' || C == '-' || C == '.'))
            { Error = TEXT("query_import_table_invalid"); return false; }
        }
        ActualNames.Add(Name);
        if (!AllowedNames.Contains(Name) || !GetModuleHandleW(*Name)) { Error = TEXT("query_import_not_approved_or_resident"); return false; }
    }
    if (!bTerminated) { Error = TEXT("query_import_table_invalid"); return false; }
    if (bRequireExactImports && ActualNames.Num() != AllowedNames.Num())
    { Error = TEXT("native_import_set_mismatch"); return false; }
    TArray<FString> Missing = RequiredExports;
    const auto& Exports = Image.Header.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT];
    IMAGE_EXPORT_DIRECTORY Directory;
    if (!Exports.VirtualAddress || !Image.RvaAt(Exports.VirtualAddress, Directory) || Directory.NumberOfNames > 65536 || Directory.NumberOfFunctions > 65536)
    { Error = TEXT("query_export_table_invalid"); return false; }
    for (uint32 Index = 0; Index < Directory.NumberOfNames; Index++)
    {
        uint32 NameRva = 0;
        uint16 Ordinal = 0;
        uint32 FunctionRva = 0;
        const uint64 NamePosition = static_cast<uint64>(Directory.AddressOfNames) + Index * sizeof(NameRva);
        const uint64 OrdinalPosition = static_cast<uint64>(Directory.AddressOfNameOrdinals) + Index * sizeof(Ordinal);
        if (NamePosition > MAX_uint32 || OrdinalPosition > MAX_uint32 || !Image.RvaAt(static_cast<uint32>(NamePosition), NameRva) || !Image.RvaAt(static_cast<uint32>(OrdinalPosition), Ordinal)) break;
        FString Name;
        if (!Image.Name(NameRva, Name)) break;
        const int32 Match = Missing.IndexOfByPredicate([&Name](const FString& Entry)
        {
            return Name.Equals(Entry, ESearchCase::CaseSensitive);
        });
        if (Match == INDEX_NONE) continue;
        const uint64 FunctionPosition = static_cast<uint64>(Directory.AddressOfFunctions) + Ordinal * sizeof(FunctionRva);
        if (Ordinal >= Directory.NumberOfFunctions || FunctionPosition > MAX_uint32 || !Image.RvaAt(static_cast<uint32>(FunctionPosition), FunctionRva) || !FunctionRva) break;
        if (FunctionRva >= Exports.VirtualAddress && static_cast<uint64>(FunctionRva) < static_cast<uint64>(Exports.VirtualAddress) + Exports.Size)
        { Error = TEXT("query_forwarded_entry_forbidden"); return false; }
        uint32 Offset = 0;
        if (!Image.Offset(FunctionRva, 1, Offset)) break;
        Missing.RemoveAtSwap(Match);
        if (Missing.Num() == 0)
        {
            if (OutSizeOfImage) *OutSizeOfImage = Image.Header.OptionalHeader.SizeOfImage;
            return true;
        }
    }
    Error = TEXT("query_entry_missing_or_invalid");
    return false;
#else
    Error = TEXT("query_platform_unsupported"); return false;
#endif
}
