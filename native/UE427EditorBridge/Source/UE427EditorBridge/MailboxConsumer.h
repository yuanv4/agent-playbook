#pragma once
#include "CoreMinimal.h"
class FRequestExecutor;
class FMailboxConsumer {
public:
    bool Start(const FString& Base, FRequestExecutor& InExecutor);
    void PollOnce();
private:
    FString BaseDir, LastRequest, LastLookup;
    FRequestExecutor* Executor = nullptr;
    void Consume(const FString& Directory, FString& Cursor, bool bLookup);
};
