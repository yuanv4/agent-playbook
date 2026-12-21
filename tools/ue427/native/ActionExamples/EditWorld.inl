#include "Editor.h"
#include "Engine/World.h"
#include "GameFramework/WorldSettings.h"
#include "ScopedTransaction.h"

bool RunAction(const TSharedRef<FJsonObject>& Input, const TSharedRef<FJsonObject>& Result)
{
    UWorld* World = GEditor ? GEditor->GetEditorWorldContext().World() : nullptr;
    AWorldSettings* Settings = World ? World->GetWorldSettings() : nullptr;
    FString Target;
    const TSharedPtr<FJsonObject>* Params = nullptr;
    bool Expected, Value;
    if (!Settings || !Input->TryGetStringField(TEXT("target"), Target) || Target != World->GetPathName() ||
        !Input->TryGetObjectField(TEXT("params"), Params) || !Params || !Params->IsValid() ||
        !(*Params)->TryGetBoolField(TEXT("expected"), Expected) || !(*Params)->TryGetBoolField(TEXT("value"), Value) ||
        Settings->bEnableWorldBoundsChecks != Expected) return false;
    if (Expected != Value)
    {
        FScopedTransaction Transaction(NSLOCTEXT("ActionExample", "Bounds", "Change world bounds checks"));
        Settings->Modify();
        Settings->bEnableWorldBoundsChecks = Value;
        Settings->PostEditChange();
    }
    Result->SetBoolField(TEXT("enabled"), Settings->bEnableWorldBoundsChecks);
    return Settings->bEnableWorldBoundsChecks == Value;
}
