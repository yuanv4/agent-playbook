#pragma once

#include "CoreMinimal.h"
#include "Json.h"
#include "ViewContract.h"

// Builds the receipt for exactly one request and publishes it to the mailbox.
class FReceiptBuilder
{
public:
    FReceiptBuilder(const FString& InSession, const FString& InProjectFile);

    // Base receipt: schema/request_id/session/project/source/status (+ optional error).
    TSharedRef<FJsonObject> NewReceipt(const FString& RequestId, const FString& Status, const FString& Error = FString()) const;
    void Begin(const FString& RequestId, const FString& Status, const FString& Error = FString());

    // Envelope identity half: report_version/build_id/capabilities/view. Written before
    // the reader runs so even a failed read keeps the frozen identity keys.
    void SetEnvelope(const FViewContract& Contract, const FString& View);

    // Envelope completion half: scope/limitations/complete_for_scope. Only written once
    // the reader succeeded, matching the historical receipts.
    void CompleteEnvelope(const FViewContract& Contract, bool bComplete);

    void SetStatus(const FString& Status);
    void Fail(const FString& Code, const FString& Status = TEXT("error"));

    const TSharedRef<FJsonObject>& Get() const { return Receipt; }

    // Writes the receipt with the atomic tmp+move+size check, then consumes the request.
    bool Publish(const FString& RequestPath, const FString& ReceiptPath, bool bRetainRequest = false) const;

private:
    FString Session;
    FString ProjectFile;
    TSharedRef<FJsonObject> Receipt;
};
