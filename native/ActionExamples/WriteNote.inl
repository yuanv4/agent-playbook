#include "Misc/FileHelper.h"

// One new file in the project's Saved directory. Never overwrite an existing note.
bool RunAction(const TSharedRef<FJsonObject>& Input, const TSharedRef<FJsonObject>& Result)
{
    FString Target, Text;
    const TSharedPtr<FJsonObject>* Params = nullptr;
    if (!Input->TryGetStringField(TEXT("target"), Target) || Target != TEXT("Saved/ActionNote.txt") ||
        !Input->TryGetObjectField(TEXT("params"), Params) || !Params || !Params->IsValid() ||
        !(*Params)->TryGetStringField(TEXT("text"), Text)) return false;
    const FString Path = FPaths::ProjectSavedDir() / TEXT("ActionNote.txt");
    Result->SetStringField(TEXT("target"), Target);
    return FFileHelper::SaveStringToFile(Text, *Path, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM,
        &IFileManager::Get(), FILEWRITE_NoReplaceExisting);
}
