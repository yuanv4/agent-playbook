#include "MailboxConsumer.h"
#include "BridgeUtils.h"
#include "RequestExecutor.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Serialization/JsonSerializer.h"

bool FMailboxConsumer::Start(const FString& Base, FRequestExecutor& InExecutor) {
    BaseDir = Base; Executor = &InExecutor;
    return IFileManager::Get().MakeDirectory(*(Base / TEXT("requests")), true) && IFileManager::Get().MakeDirectory(*(Base / TEXT("lookups")), true) && IFileManager::Get().MakeDirectory(*(Base / TEXT("lookup-results")), true) && IFileManager::Get().MakeDirectory(*(Base / TEXT("submission-results")), true);
}
void FMailboxConsumer::PollOnce() {
    if (!IsInGameThread() || !Executor) return;
    Consume(TEXT("requests"), LastRequest, false); Consume(TEXT("lookups"), LastLookup, true);
}
void FMailboxConsumer::Consume(const FString& Directory, FString& Cursor, bool bLookup) {
    FString First, Next; const FString Folder = BaseDir / Directory;
    IFileManager::Get().IterateDirectory(*Folder, [&](const TCHAR* Filename, bool bDirectory) {
        if (!bDirectory && FPaths::GetExtension(Filename).Equals(TEXT("json"), ESearchCase::IgnoreCase)) {
            FString Name(Filename); if (First.IsEmpty() || Name < First) First = Name; if (Name > Cursor && (Next.IsEmpty() || Name < Next)) Next = Name;
        } return true;
    });
    const FString Path = Next.IsEmpty() ? First : Next; if (Path.IsEmpty()) return; Cursor = Path;
    const FString Id = FPaths::GetBaseFilename(Path); FGuid Guid;
    const int64 Size = IFileManager::Get().FileSize(*Path); FString Text; TSharedPtr<FJsonObject> Object;
    const bool Valid = FGuid::Parse(Id, Guid) && Id == Guid.ToString(EGuidFormats::DigitsWithHyphens) && Size > 0 && Size <= BridgeLimits::MaxRequestBytes + 1024 && FFileHelper::LoadFileToString(Text, *Path) && FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object) && Object.IsValid();
    if (!IFileManager::Get().Delete(*Path, false, true)) return;
    if (!Valid) return; FString Token; if (!Object->TryGetStringField(TEXT("token"), Token) || !Executor->Authenticate(Token)) return;
    Object->RemoveField(TEXT("token"));
    FString ResultId = Id;
    TSharedPtr<FJsonObject> Snapshot;
    if (!bLookup) {
        const TSharedPtr<FJsonObject>* Request = nullptr; FString RequestId, SubmissionId; FGuid SubmissionGuid;
        if (!Object->TryGetStringField(TEXT("submission_id"), SubmissionId) || !FGuid::Parse(SubmissionId, SubmissionGuid) || SubmissionId != SubmissionGuid.ToString(EGuidFormats::DigitsWithHyphens) || !Object->TryGetObjectField(TEXT("request"), Request) || !Request || !Request->IsValid() || !(*Request)->TryGetStringField(TEXT("request_id"), RequestId) || RequestId != Id) return;
        ResultId = SubmissionId; Object->RemoveField(TEXT("submission_id"));
        Snapshot = Executor->Submit(Object.ToSharedRef(), Token);
    } else Snapshot = Executor->Lookup(Object.ToSharedRef(), Token);
    FString Result;
    if (!FJsonSerializer::Serialize(Snapshot.ToSharedRef(), TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Result))) return;
    FTCHARToUTF8 Utf8(*Result); if (Utf8.Length() > 8 * 1024 * 1024 + 4096) return;
    const FString Target = BaseDir / (bLookup ? TEXT("lookup-results") : TEXT("submission-results")) / (ResultId + TEXT(".json")); const FString Temp = Target + TEXT(".tmp");
    if (FFileHelper::SaveStringToFile(Result, *Temp, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) {
        if (!IFileManager::Get().Move(*Target, *Temp, false, true, false, true)) IFileManager::Get().Delete(*Temp, false, true);
    }
}
