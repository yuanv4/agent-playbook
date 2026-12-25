#include "EditorBusy.h"
#include "Editor.h"
#include "Editor/TransBuffer.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#if UE427_BRIDGE_HAS_LIVE_CODING_HEADERS
#include "Modules/ModuleManager.h"
#include "ILiveCodingModule.h"
#endif

bool IsEditorBusy(FString& Reason)
{
    if (!IsInGameThread()) { Reason = TEXT("not_game_thread"); return true; }
    if (IsGarbageCollecting()) { Reason = TEXT("garbage_collection"); return true; }
    if (GIsSavingPackage) { Reason = TEXT("package_save"); return true; }
    if (IsLoading()) { Reason = TEXT("object_loading"); return true; }
    // Preserve the more specific synchronous loading reason when both apply.
    if (IsAsyncLoading()) { Reason = TEXT("async_loading"); return true; }
    if (GEditor && GEditor->PlayWorld) { Reason = TEXT("pie_active"); return true; }
    return false;
}

// Reload also requires a quiescent transaction system and known compilation state.
bool IsOpsReloadBusy(FString& Reason)
{
    if (IsEditorBusy(Reason)) return true;
    if (!GEditor || !GEditor->Trans || GUndo || GIsTransacting || GEditor->IsTransactionActive())
    {
        Reason = TEXT("transaction_context_unavailable");
        return true;
    }
#if UE427_BRIDGE_HAS_LIVE_CODING_HEADERS
    if (!FModuleManager::Get().IsModuleLoaded(TEXT("LiveCoding"))) return false;
    ILiveCodingModule* LiveCoding = FModuleManager::GetModulePtr<ILiveCodingModule>(LIVE_CODING_MODULE_NAME);
    if (LiveCoding)
    {
        if (!LiveCoding->IsCompiling()) return false;
        Reason = TEXT("live_coding_compiling");
        return true;
    }
#endif
    Reason = TEXT("live_coding_status_unavailable");
    return true;
}
