#pragma once
#include "CoreMinimal.h"
#include "Json.h"
struct lws;
struct lws_context;
class FRequestExecutor;
class FLoopbackTransport {
public:
    bool Start(FRequestExecutor& InExecutor);
    void Stop();
    void Tick();
    int32 GetPort() const { return Port; }
    FRequestExecutor* Executor = nullptr;
    TMap<lws*, TArray<FString>> Subscribers;
    TSet<lws*> Connections;
    void Publish(const TSharedRef<FJsonObject>& Snapshot);
private:
    lws_context* Context = nullptr;
    int32 Port = 0;
};
