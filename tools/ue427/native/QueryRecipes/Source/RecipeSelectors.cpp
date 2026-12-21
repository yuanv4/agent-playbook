#include "RecipeSelectors.h"
#include "Misc/PackageName.h"
bool ParseNiagaraSelectors(const TSharedRef<FJsonObject>& Request, TArray<FString>& Sections, TArray<FString>& ObjectPaths, FString& Error)
{
    Sections.Reset(); ObjectPaths.Reset();
    for (const TCHAR* Field : {TEXT("sections"), TEXT("object_paths")})
    {
        const TSharedPtr<FJsonValue>* Input = Request->Values.Find(Field);
        if (!Input) continue;
        const bool bSections = FString(Field) == TEXT("sections");
        TArray<FString>& Out = bSections ? Sections : ObjectPaths;
        const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
        if (!Input->IsValid() || (*Input)->Type != EJson::Array || !(*Input)->TryGetArray(Values) || !Values || !Values->Num())
        { Error = bSections ? TEXT("invalid_sections") : TEXT("invalid_object_paths"); return false; }
        for (const TSharedPtr<FJsonValue>& Value : *Values)
        {
            FString Text;
            bool bValid = Value.IsValid() && Value->Type == EJson::String && Value->TryGetString(Text) && !Text.IsEmpty() && Text.TrimStartAndEnd() == Text;
            for (TCHAR Ch : Text) if (Ch < 32 || (Ch >= 127 && Ch <= 159)) bValid = false;
            if (bSections) bValid = bValid && (Text == TEXT("system") || Text == TEXT("emitters") || Text == TEXT("renderers") || Text == TEXT("scripts") || Text == TEXT("graphs"));
            else bValid = bValid && Text.StartsWith(TEXT("/")) && Text.Contains(TEXT(".")) && !Text.Contains(TEXT("\\"));
            for (const FString& Existing : Out) if (Existing.Equals(Text, ESearchCase::IgnoreCase)) bValid = false;
            if (!bValid) { Error = bSections ? TEXT("invalid_sections") : TEXT("invalid_object_paths"); return false; }
            Out.Add(Text);
        }
    }
    if (!Request->HasField(TEXT("sections"))) Sections = {TEXT("system"), TEXT("emitters"), TEXT("renderers")};
    return true;
}

bool IsRegistryDiscoveryPath(const FString& Path)
{
    if (Path.Len() < 2 || Path.Len() > 1024 || !Path.StartsWith(TEXT("/")) || Path.EndsWith(TEXT("/")) || Path.Contains(TEXT("//"))) return false;
    for (TCHAR C : Path)
        if (FChar::IsWhitespace(C) || C < 32 || (C >= 127 && C <= 159)
            || FString(TEXT("\\.:*?\"<>|,;'[]{}()&!~@#%^=+")).Contains(FString::Chr(C))) return false;
    TArray<FString> Roots;
    FPackageName::QueryRootContentPaths(Roots, true, false, true);
    for (const FString& Root : Roots)
        if (!Root.Equals(TEXT("/Script"), ESearchCase::IgnoreCase) && !Root.Equals(TEXT("/Temp"), ESearchCase::IgnoreCase)
            && (Path.Equals(Root, ESearchCase::IgnoreCase) || Path.StartsWith(Root + TEXT("/"), ESearchCase::IgnoreCase))) return true;
    return false;
}

bool IsRegistryDiscoveryClass(const FString& AssetClass)
{
    if (AssetClass.IsEmpty() || AssetClass.Len() > 128) return false;
    for (int32 Index = 0; Index < AssetClass.Len(); ++Index)
    {
        const TCHAR C = AssetClass[Index];
        if (!((C >= TEXT('A') && C <= TEXT('Z')) || (C >= TEXT('a') && C <= TEXT('z')) || C == TEXT('_') || (Index > 0 && C >= TEXT('0') && C <= TEXT('9')))) return false;
    }
    return true;
}
