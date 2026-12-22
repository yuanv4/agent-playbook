#include "LiveCodingBridge.h"
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "Editor.h"
#include "Modules/ModuleManager.h"

#if PLATFORM_WINDOWS && UE427_BRIDGE_HAS_LIVE_CODING_HEADERS
#include "ILiveCodingModule.h"
#endif

void DispatchLiveCoding(const TSharedRef<FJsonObject>& Params, FReceiptBuilder& Receipt)
{
    FString Action;
    if (!Params->TryGetStringField(TEXT("action"), Action) || (Action != TEXT("status") && Action != TEXT("compile")))
    {
        Receipt.Fail(TEXT("invalid_live_coding_action"));
        return;
    }

    const TSharedRef<FJsonObject> Out = Receipt.Get();
    Out->SetStringField(TEXT("action"), Action);
    const bool bPieActive = (GEditor && GEditor->PlayWorld != nullptr);
    Out->SetBoolField(TEXT("pie_active"), bPieActive);
    Out->SetBoolField(TEXT("hot_reload_fallback"), false);
    Out->SetBoolField(TEXT("compile_supported"), false);

#if PLATFORM_WINDOWS && UE427_BRIDGE_HAS_LIVE_CODING_HEADERS
    ILiveCodingModule* LiveCoding = FModuleManager::GetModulePtr<ILiveCodingModule>(LIVE_CODING_MODULE_NAME);
    const bool bAvailable = (LiveCoding != nullptr);
    const bool bEnabled = bAvailable && LiveCoding->IsEnabledForSession();
    const bool bStarted = bAvailable && LiveCoding->HasStarted();
    const bool bCompiling = bAvailable && LiveCoding->IsCompiling();

    Out->SetBoolField(TEXT("available"), bAvailable);
    Out->SetBoolField(TEXT("enabled_for_session"), bEnabled);
    Out->SetBoolField(TEXT("has_started"), bStarted);
    Out->SetBoolField(TEXT("compiling"), bCompiling);

    if (Action == TEXT("status"))
    {
        Receipt.SetStatus(TEXT("ok"));
        return;
    }

    if (bPieActive)
    {
        Receipt.Fail(TEXT("live_coding_disabled_during_pie"), TEXT("busy"));
        return;
    }
    if (!bAvailable || !bEnabled || !bStarted)
    {
        Receipt.Fail(TEXT("live_coding_unavailable"));
        return;
    }
    if (bCompiling)
    {
        Receipt.Fail(TEXT("live_coding_in_progress"), TEXT("busy"));
        return;
    }

    Out->SetBoolField(TEXT("invoked"), false);
    Out->SetStringField(TEXT("compile_result"), TEXT("unsupported"));
    Receipt.Fail(TEXT("live_coding_result_unavailable"));
#else
    Out->SetBoolField(TEXT("available"), false);
    Out->SetBoolField(TEXT("enabled_for_session"), false);
    Out->SetBoolField(TEXT("has_started"), false);
    Out->SetBoolField(TEXT("compiling"), false);
    if (Action == TEXT("status"))
    {
        Receipt.SetStatus(TEXT("ok"));
        return;
    }
    Receipt.Fail(TEXT("live_coding_unavailable"));
#endif
}
