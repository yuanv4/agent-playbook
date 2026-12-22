#pragma once

#include "CoreMinimal.h"

class FReceiptBuilder;
struct FValidatedRequest;

// Executes one gate-accepted request into the receipt: status handshake, busy policy,
// per-view contract lookup, asset resolution, reader call and envelope completion.
// The mailbox consumer owns receiving/publishing; this dispatcher owns wire semantics.
bool IsEditorBusy(FString& Reason);
void DispatchRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt);
