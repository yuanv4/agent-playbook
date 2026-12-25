#include "RequestExecutor.h"
#include "BridgeUtils.h"
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "Misc/ScopeLock.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include <bcrypt.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

namespace {
TSharedPtr<FJsonValue> Sorted(const TSharedPtr<FJsonValue>& Value) {
    if (Value->Type == EJson::Object) {
        const auto Object = Value->AsObject(); TArray<FString> Keys; Object->Values.GetKeys(Keys); Keys.Sort();
        auto Result = MakeShared<FJsonObject>(); for (const auto& Key : Keys) Result->SetField(Key, Sorted(Object->Values[Key]));
        return MakeShared<FJsonValueObject>(Result);
    }
    if (Value->Type == EJson::Array) {
        TArray<TSharedPtr<FJsonValue>> Array; for (const auto& Item : Value->AsArray()) Array.Add(Sorted(Item));
        return MakeShared<FJsonValueArray>(Array);
    }
    return Value;
}
bool Hash(const TSharedRef<FJsonObject>& Object, FString& Out) {
#if PLATFORM_WINDOWS
    FString Text; auto SortedObject = Sorted(MakeShared<FJsonValueObject>(Object))->AsObject();
    if (!FJsonSerializer::Serialize(SortedObject.ToSharedRef(), TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text))) return false;
    FTCHARToUTF8 Bytes(*Text); BCRYPT_ALG_HANDLE Algorithm = nullptr; BCRYPT_HASH_HANDLE Hasher = nullptr;
    if (BCryptOpenAlgorithmProvider(&Algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) < 0) return false;
    DWORD ObjectBytes = 0, Returned = 0; uint8 Digest[32];
    NTSTATUS Status = BCryptGetProperty(Algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&ObjectBytes), sizeof(ObjectBytes), &Returned, 0);
    TArray<uint8> Buffer; if (Status >= 0) Buffer.SetNumUninitialized(ObjectBytes);
    if (Status >= 0) Status = BCryptCreateHash(Algorithm, &Hasher, Buffer.GetData(), Buffer.Num(), nullptr, 0, 0);
    if (Status >= 0) Status = BCryptHashData(Hasher, reinterpret_cast<PUCHAR>(const_cast<ANSICHAR*>(Bytes.Get())), Bytes.Length(), 0);
    if (Status >= 0) Status = BCryptFinishHash(Hasher, Digest, sizeof(Digest), 0);
    if (Hasher) BCryptDestroyHash(Hasher); BCryptCloseAlgorithmProvider(Algorithm, 0);
    if (Status < 0) return false; Out = BytesToHex(Digest, sizeof(Digest)).ToLower(); return true;
#else
    return false;
#endif
}
bool ReadObject(const FString& Path, TSharedPtr<FJsonObject>& Out) {
    const int64 Size = IFileManager::Get().FileSize(*Path); FString Text;
    return Size > 0 && Size <= 8 * 1024 * 1024 && FFileHelper::LoadFileToString(Text, *Path) && FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Out) && Out.IsValid();
}
bool WriteClaim(const FString& Path, const TSharedRef<FJsonObject>& Object) {
    FString Text; if (!FJsonSerializer::Serialize(Object, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text))) return false;
    const FString Temp = Path + TEXT(".") + FGuid::NewGuid().ToString(EGuidFormats::Digits) + TEXT(".tmp");
    if (!FFileHelper::SaveStringToFile(Text, *Temp, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) { IFileManager::Get().Delete(*Temp, false, true); return false; }
    const bool Moved = IFileManager::Get().Move(*Path, *Temp, false, true, false, true);
    if (!Moved) IFileManager::Get().Delete(*Temp, false, true); return Moved;
}
bool ValidId(const FString& Id) { FGuid Guid; return FGuid::Parse(Id, Guid) && Id == Guid.ToString(EGuidFormats::DigitsWithHyphens); }
}

bool FRequestExecutor::Start(const FString& Base) {
#if PLATFORM_WINDOWS
    uint8 Bytes[32]; if (BCryptGenRandom(nullptr, Bytes, sizeof(Bytes), BCRYPT_USE_SYSTEM_PREFERRED_RNG) < 0) return false;
    Token = BytesToHex(Bytes, sizeof(Bytes)).ToLower();
#else
    return false;
#endif
    BaseDir = Base; Project = NormalizePath(FPaths::GetProjectFilePath()); Session = FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphens);
    return IFileManager::Get().MakeDirectory(*(BaseDir / TEXT("claims")), true) && IFileManager::Get().MakeDirectory(*(BaseDir / TEXT("receipts")), true);
}
bool FRequestExecutor::Authenticate(const FString& Credential) const {
    if (Credential.Len() != Token.Len() || Token.IsEmpty()) return false;
    uint32 Difference = 0; for (int32 I = 0; I < Token.Len(); ++I) Difference |= Credential[I] ^ Token[I]; return Difference == 0;
}
TSharedRef<FJsonObject> FRequestExecutor::Snapshot(const FString& Id, const FString& RequestSession, EExecutionState State, const FString& Error, const TSharedPtr<FJsonObject>& Receipt) const {
    auto Out = MakeShared<FJsonObject>(); Out->SetStringField(TEXT("schema"), TEXT("ue427.execution.v2")); Out->SetStringField(TEXT("project"), Project);
    Out->SetStringField(TEXT("session"), RequestSession); Out->SetStringField(TEXT("request_id"), Id); const TCHAR* StateName = TEXT("unknown");
    switch (State) { case EExecutionState::Accepted: StateName = TEXT("accepted"); break; case EExecutionState::Running: StateName = TEXT("running"); break; case EExecutionState::Completed: StateName = TEXT("completed"); break; case EExecutionState::Rejected: StateName = TEXT("rejected"); break; case EExecutionState::Unknown: StateName = TEXT("unknown"); break; case EExecutionState::NotFound: StateName = TEXT("not_found"); break; }
    Out->SetStringField(TEXT("state"), StateName);
    if (!Error.IsEmpty()) Out->SetStringField(TEXT("error"), Error); if (Receipt.IsValid()) Out->SetObjectField(TEXT("receipt"), Receipt); return Out;
}
TSharedRef<FJsonObject> FRequestExecutor::Lookup(const TSharedRef<FJsonObject>& Query, const FString& Credential) {
    FString Id, RequestedSession, RequestedProject, Schema;
    if (!Authenticate(Credential)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("unauthorized"));
    Query->TryGetStringField(TEXT("request_id"), Id); Query->TryGetStringField(TEXT("session"), RequestedSession);
    if (!Query->TryGetStringField(TEXT("schema"), Schema) || Schema != TEXT("ue427.lookup.v2") || !ValidId(Id) || RequestedSession.IsEmpty() || !Query->TryGetStringField(TEXT("project"), RequestedProject) || !NormalizePath(RequestedProject).Equals(Project, ESearchCase::IgnoreCase)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("invalid_lookup"));
    if (const FRecord* Record = Records.Find(Id)) {
        if (Record->Session != RequestedSession) return Snapshot(Id, RequestedSession, EExecutionState::NotFound);
        return Snapshot(Id, RequestedSession, Record->State, FString(), Record->Receipt);
    }
    const FString ClaimPath = BaseDir / TEXT("claims") / (Id + TEXT(".json"));
    const FString ReceiptPath = BaseDir / TEXT("receipts") / (Id + TEXT(".json"));
    const FString LegacyClaim = BaseDir / TEXT("requests") / (Id + TEXT(".json.processing"));
    TSharedPtr<FJsonObject> Claim; if (!FPaths::FileExists(ClaimPath)) return Snapshot(Id, RequestedSession, (FPaths::FileExists(ReceiptPath) || FPaths::FileExists(LegacyClaim)) ? EExecutionState::Unknown : EExecutionState::NotFound);
    FString ClaimSession, ClaimProject;
    if (!ReadObject(ClaimPath, Claim) || !Claim->TryGetStringField(TEXT("session"), ClaimSession) || !Claim->TryGetStringField(TEXT("project"), ClaimProject)) return Snapshot(Id, RequestedSession, EExecutionState::Unknown);
    if (ClaimSession != RequestedSession || !NormalizePath(ClaimProject).Equals(Project, ESearchCase::IgnoreCase)) return Snapshot(Id, RequestedSession, EExecutionState::NotFound);
    TSharedPtr<FJsonObject> Receipt; FString ReceiptId, ReceiptSession, ReceiptSchema, ReceiptProject;
    if (ReadObject(ReceiptPath, Receipt) && Receipt->TryGetStringField(TEXT("schema"), ReceiptSchema) && ReceiptSchema == TEXT("ue427-editor-receipt-v1") && Receipt->TryGetStringField(TEXT("project"), ReceiptProject) && NormalizePath(ReceiptProject).Equals(Project, ESearchCase::IgnoreCase) && Receipt->TryGetStringField(TEXT("request_id"), ReceiptId) && ReceiptId == Id && Receipt->TryGetStringField(TEXT("session"), ReceiptSession) && ReceiptSession == RequestedSession) return Snapshot(Id, RequestedSession, EExecutionState::Completed, FString(), Receipt);
    return Snapshot(Id, RequestedSession, EExecutionState::Unknown);
}
TSharedRef<FJsonObject> FRequestExecutor::Submit(const TSharedRef<FJsonObject>& Envelope, const FString& Credential) {
    FString Schema, Id, RequestedSession, RequestedProject; const TSharedPtr<FJsonObject>* Body = nullptr;
    if (!IsInGameThread()) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("not_game_thread"));
    if (!Authenticate(Credential)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("unauthorized"));
    if (!Envelope->TryGetStringField(TEXT("schema"), Schema) || Schema != TEXT("ue427.transport.v2") || !Envelope->TryGetObjectField(TEXT("request"), Body) || !Body || !Body->IsValid()) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("invalid_envelope"));
    (*Body)->TryGetStringField(TEXT("request_id"), Id); (*Body)->TryGetStringField(TEXT("session"), RequestedSession);
    if (!ValidId(Id) || RequestedSession != Session || !(*Body)->TryGetStringField(TEXT("project"), RequestedProject) || !NormalizePath(RequestedProject).Equals(Project, ESearchCase::IgnoreCase)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("identity_mismatch"));
    FString Digest; if (!Hash(Body->ToSharedRef(), Digest)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("digest_failed"));
    if (const FRecord* Record = Records.Find(Id)) return Record->Digest == Digest ? Snapshot(Id, RequestedSession, Record->State, FString(), Record->Receipt) : Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("request_id_conflict"));
    const FString ClaimPath = BaseDir / TEXT("claims") / (Id + TEXT(".json"));
    const FString ReceiptPath = BaseDir / TEXT("receipts") / (Id + TEXT(".json"));
    if (FPaths::FileExists(BaseDir / TEXT("requests") / (Id + TEXT(".json.processing")))) return Snapshot(Id, RequestedSession, EExecutionState::Unknown);
    if (FPaths::FileExists(ClaimPath) || FPaths::FileExists(ReceiptPath)) {
        TSharedPtr<FJsonObject> Claim; FString OldDigest, OldSession;
        if (!ReadObject(ClaimPath, Claim) || !Claim->TryGetStringField(TEXT("digest"), OldDigest) || !Claim->TryGetStringField(TEXT("session"), OldSession)) return Snapshot(Id, RequestedSession, EExecutionState::Unknown);
        if (Digest != OldDigest || OldSession != RequestedSession) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("request_id_conflict"));
        auto Query = MakeShared<FJsonObject>(); Query->SetStringField(TEXT("schema"), TEXT("ue427.lookup.v2")); Query->SetStringField(TEXT("project"), Project); Query->SetStringField(TEXT("session"), RequestedSession); Query->SetStringField(TEXT("request_id"), Id);
        return Lookup(Query, Credential);
    }
    FGateContext Context; Context.ProjectFile = Project; Context.Session = Session;
    const FGateResult Gate = GateRequest(Body->ToSharedRef(), Id, Context);
    if (!Gate.bAccepted) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, Gate.ErrorCode);
    if (Queue.Num() >= 128) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("queue_full"));
    auto Claim = MakeShared<FJsonObject>(); Claim->SetStringField(TEXT("project"), Project); Claim->SetStringField(TEXT("session"), Session); Claim->SetStringField(TEXT("request_id"), Id); Claim->SetStringField(TEXT("digest"), Digest);
    if (!WriteClaim(ClaimPath, Claim)) return Snapshot(Id, RequestedSession, EExecutionState::Rejected, TEXT("claim_write_failed"));
    FRecord Record; Record.Session = Session; Record.Digest = Digest; Record.State = EExecutionState::Accepted; Record.Request = Gate.Request; Records.Add(Id, MoveTemp(Record)); Queue.Add(Id);
    auto Accepted = Snapshot(Id, RequestedSession, EExecutionState::Accepted); if (Observer) Observer(Accepted); return Accepted;
}
void FRequestExecutor::Tick() {
    if (!IsInGameThread() || bExecuting || Queue.Num() == 0) return;
#if WITH_DEV_AUTOMATION_TESTS
    if (FParse::Param(FCommandLine::Get(), TEXT("UE427TestPauseAfterClaim"))) return;
#endif
    TGuardValue<bool> Guard(bExecuting, true); const FString Id = Queue[0]; Queue.RemoveAt(0); FRecord* Record = Records.Find(Id); if (!Record) return;
    Record->State = EExecutionState::Running; const FValidatedRequest Request = Record->Request;
    if (Observer) Observer(Snapshot(Id, Session, EExecutionState::Running));
    FReceiptBuilder Receipt(Session, Project); Receipt.Begin(Id, TEXT("error")); DispatchRequest(Request, Receipt);
    Record = Records.Find(Id); if (!Record) return;
    auto Fits = [](const TSharedRef<FJsonObject>& Object, int32 MaxBytes)
    {
        FString Serialized;
        if (!FJsonSerializer::Serialize(Object, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Serialized))) return false;
        FTCHARToUTF8 Utf8(*Serialized);
        return Utf8.Length() <= MaxBytes;
    };
    auto InBudget = [&]()
    {
        return Fits(Receipt.Get(), 8 * 1024 * 1024) &&
            Fits(Snapshot(Id, Session, EExecutionState::Completed, FString(), Receipt.Get()), 8 * 1024 * 1024 + 4096);
    };
    bool bPublish = InBudget();
    if (!bPublish)
    {
        Receipt.Begin(Id, TEXT("error"), TEXT("receipt_budget_exceeded"));
        Receipt.Get()->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
        Receipt.Get()->SetBoolField(TEXT("possibly_modified"), true);
        bPublish = InBudget();
    }
    const FString ReceiptPath = BaseDir / TEXT("receipts") / (Id + TEXT(".json"));
    if (bPublish && Receipt.Publish(FString(), ReceiptPath, true)) { Record->Receipt = Receipt.Get(); Record->State = EExecutionState::Completed; }
    else Record->State = EExecutionState::Unknown;
    auto Completed = Snapshot(Id, Session, Record->State, FString(), Record->Receipt);
    Records.Remove(Id);
    if (Observer) Observer(Completed);
}
