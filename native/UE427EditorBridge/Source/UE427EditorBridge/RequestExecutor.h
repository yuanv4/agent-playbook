#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "RequestGate.h"

enum class EExecutionState { Accepted, Running, Completed, Rejected, Unknown, NotFound };

class FRequestExecutor
{
public:
    bool Start(const FString& Base);
    TSharedRef<FJsonObject> Submit(const TSharedRef<FJsonObject>& Envelope, const FString& Credential);
    TSharedRef<FJsonObject> Lookup(const TSharedRef<FJsonObject>& Query, const FString& Credential);
    void Tick();
    void SetObserver(TFunction<void(const TSharedRef<FJsonObject>&)> InObserver) { Observer = MoveTemp(InObserver); }
    bool Authenticate(const FString& Credential) const;
    const FString& GetSession() const { return Session; }
    const FString& GetProject() const { return Project; }
    const FString& GetToken() const { return Token; }
private:
    struct FRecord { FString Session, Digest; EExecutionState State = EExecutionState::Accepted; FValidatedRequest Request; TSharedPtr<FJsonObject> Receipt; };
    TSharedRef<FJsonObject> Snapshot(const FString& Id, const FString& RequestSession, EExecutionState State, const FString& Error = FString(), const TSharedPtr<FJsonObject>& Receipt = nullptr) const;
    FString BaseDir, Session, Project, Token;
    TMap<FString, FRecord> Records;
    TArray<FString> Queue;
    bool bExecuting = false;
    TFunction<void(const TSharedRef<FJsonObject>&)> Observer;
};
