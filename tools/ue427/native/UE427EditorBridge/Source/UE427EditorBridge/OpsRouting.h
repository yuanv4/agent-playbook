#pragma once

// Kept independent of UE so the Win64 DLL harness exercises the same rules.
namespace OpsRouting
{
template<typename TRoute, typename TCounter>
TCounter Generation(const TRoute* Previous, const TRoute& Next, TCounter& LastGeneration)
{
    return Previous && Previous->DllSha256 == Next.DllSha256 ? Previous->Generation : ++LastGeneration;
}

// Check the complete UTF-8 span before conversion, including any embedded NUL.
inline bool IsValidationCode(const unsigned char* Bytes, unsigned Count)
{
    if (!Bytes || Count == 0 || Count > 80) return false;
    for (unsigned I = 0; I < Count; ++I)
    {
        const unsigned char C = Bytes[I];
        if (!((C >= 'a' && C <= 'z') || (C >= '0' && C <= '9') || C == '_')) return false;
    }
    return true;
}
}
