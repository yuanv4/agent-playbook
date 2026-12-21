#include "Engine/Engine.h"

bool RunAction(const TSharedRef<FJsonObject>& Input, const TSharedRef<FJsonObject>& Result)
{
    FString Target;
    const TSharedPtr<FJsonObject>* Params = nullptr;
    double Expected, Value;
    if (!GEngine || !Input->TryGetStringField(TEXT("target"), Target) || Target != TEXT("engine.max_fps") ||
        !Input->TryGetObjectField(TEXT("params"), Params) || !Params || !Params->IsValid() ||
        !(*Params)->TryGetNumberField(TEXT("expected"), Expected) || GEngine->GetMaxFPS() != Expected ||
        !(*Params)->TryGetNumberField(TEXT("value"), Value) || Value < 0 || Value > 300) return false;
    GEngine->SetMaxFPS(static_cast<float>(Value));
    Result->SetNumberField(TEXT("max_fps"), GEngine->GetMaxFPS());
    return GEngine->GetMaxFPS() == static_cast<float>(Value);
}
