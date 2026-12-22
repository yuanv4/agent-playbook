#include "RuntimeIdentity.h"
#include "Interfaces/IPluginManager.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "ViewContract.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

void WriteRuntimeIdentity(const TSharedRef<FJsonObject>& Out)
{
    const TSharedRef<FJsonObject> Identity = MakeShared<FJsonObject>();
    TArray<TSharedPtr<FJsonValue>> Unavailable;
    auto Missing = [&](const TCHAR* Field, const TCHAR* Reason)
    {
        Identity->SetField(Field, MakeShared<FJsonValueNull>());
        Unavailable.Add(MakeShared<FJsonValueString>(Reason));
    };
    auto RecordPath = [&](const TCHAR* Field, const FString& Path)
    {
        FString Full = FPaths::ConvertRelativePathToFull(Path);
        FPaths::NormalizeFilename(Full);
        Identity->SetStringField(Field, Full);
    };
#if PLATFORM_WINDOWS
    HMODULE Module = nullptr;
    WCHAR Buffer[32768];
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
        reinterpret_cast<LPCWSTR>(&WriteRuntimeIdentity), &Module) || !Module)
    {
        Missing(TEXT("module_path"), TEXT("platform_loader_unavailable"));
    }
    else
    {
        const DWORD Length = GetModuleFileNameW(Module, Buffer, UE_ARRAY_COUNT(Buffer));
        if (!Length || Length >= UE_ARRAY_COUNT(Buffer))
        {
            Missing(TEXT("module_path"), TEXT("module_filename_unavailable"));
        }
        else
        {
            FString LoadedPath(Length, Buffer);
            FPaths::NormalizeFilename(LoadedPath);
            if (FPaths::IsRelative(LoadedPath)) Missing(TEXT("module_path"), TEXT("module_path_not_absolute"));
            else if (!FPaths::GetExtension(LoadedPath).Equals(TEXT("dll"), ESearchCase::IgnoreCase)) Missing(TEXT("module_path"), TEXT("module_image_not_dll"));
            else Identity->SetStringField(TEXT("module_path"), LoadedPath);
        }
    }
#else
    Missing(TEXT("module_path"), TEXT("platform_not_windows"));
#endif
    FModuleStatus ModuleStatus;
    if (FModuleManager::Get().QueryModule(FName(BridgeIdentity::ModuleName()), ModuleStatus) && ModuleStatus.bIsLoaded && !ModuleStatus.FilePath.IsEmpty())
        RecordPath(TEXT("module_manager_path"), ModuleStatus.FilePath);
    else Missing(TEXT("module_manager_path"), TEXT("module_record_unavailable"));

    const auto Plugin = IPluginManager::Get().FindPlugin(BridgeIdentity::ModuleName());
    if (Plugin.IsValid() && !Plugin->GetBaseDir().IsEmpty()) RecordPath(TEXT("plugin_root"), Plugin->GetBaseDir());
    else Missing(TEXT("plugin_root"), TEXT("plugin_record_unavailable"));

    Identity->SetArrayField(TEXT("unavailable"), Unavailable);
    Out->SetObjectField(TEXT("runtime_identity"), Identity);
}
