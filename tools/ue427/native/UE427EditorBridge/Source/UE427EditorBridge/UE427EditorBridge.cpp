#include "CoreMinimal.h"
#include "BridgeUtils.h"
#include "LoopbackTransport.h"
#include "MailboxConsumer.h"
#include "RequestExecutor.h"
#include "QueryHost.h"
#include "ActionHost.h"
#include "OpsHost.h"
#include "PlaySessionController.h"
#include "RuntimeLogBuffer.h"
#include "ViewContract.h"
#include "Containers/StringConv.h"
#include "Containers/Ticker.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Misc/SecureHash.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonSerializer.h"

class FUE427EditorBridgeModule final : public IModuleInterface {
    FDelegateHandle TickHandle;
    FPlatformProcess::FSemaphore* ConsumerLock = nullptr;
    bool bOwnsConsumer = false, bTicking = false, bPublished = false;
    FString EndpointPath;
    FRequestExecutor Executor;
    FMailboxConsumer Consumer;
    FLoopbackTransport Transport;
    bool Tick(float) {
        if (!IsInGameThread() || !bOwnsConsumer || bTicking) return true;
        TGuardValue<bool> Guard(bTicking, true); GetPlaySessionController().Tick(); Transport.Tick(); Consumer.PollOnce(); Executor.Tick(); return true;
    }
    bool PublishEndpoint(const FString& Base) {
        auto Endpoint = MakeShared<FJsonObject>(); Endpoint->SetStringField(TEXT("schema"), TEXT("ue427.endpoint.v2"));
        Endpoint->SetStringField(TEXT("project"), Executor.GetProject()); Endpoint->SetStringField(TEXT("session"), Executor.GetSession());
        Endpoint->SetNumberField(TEXT("pid"), FPlatformProcess::GetCurrentProcessId());
        Endpoint->SetStringField(TEXT("http_url"), FString::Printf(TEXT("http://127.0.0.1:%d"), Transport.GetPort()));
        Endpoint->SetStringField(TEXT("ws_url"), FString::Printf(TEXT("ws://127.0.0.1:%d"), Transport.GetPort())); Endpoint->SetStringField(TEXT("token"), Executor.GetToken());
        FString Text; if (!FJsonSerializer::Serialize(Endpoint, TJsonWriterFactory<>::Create(&Text))) return false;
        EndpointPath = Base / TEXT("endpoint.json"); const FString Temp = EndpointPath + TEXT(".") + Executor.GetSession() + TEXT(".tmp");
        if (!FFileHelper::SaveStringToFile(Text, *Temp, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) return false;
        if (!IFileManager::Get().Move(*EndpointPath, *Temp, true, true, false, true)) { IFileManager::Get().Delete(*Temp, false, true); return false; }
        return true;
    }
    void RemoveOwnEndpoint() {
        FString Text; TSharedPtr<FJsonObject> Endpoint; FString Session; double Pid = 0;
        if (bPublished && FFileHelper::LoadFileToString(Text, *EndpointPath) && FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Endpoint) && Endpoint.IsValid() && Endpoint->TryGetStringField(TEXT("session"), Session) && Session == Executor.GetSession() && Endpoint->TryGetNumberField(TEXT("pid"), Pid) && Pid == FPlatformProcess::GetCurrentProcessId()) IFileManager::Get().Delete(*EndpointPath, false, true);
        bPublished = false;
    }
public:
#if WITH_DEV_AUTOMATION_TESTS
    FString GetPersistenceProbeSession() const { return bOwnsConsumer ? Executor.GetSession() : FString(); }
#endif
    virtual void StartupModule() override {
        if (IsRunningCommandlet()) { UE_LOG(LogTemp, Display, TEXT("UE427EditorBridge skipped for commandlet process")); return; }
        const FString ProjectIdentity = NormalizePath(FPaths::GetProjectFilePath()).ToLower(); FTCHARToUTF8 ProjectIdentityUtf8(*ProjectIdentity);
        const FString LockName = TEXT("PiUE427EditorBridge-") + FMD5::HashBytes(reinterpret_cast<const uint8*>(ProjectIdentityUtf8.Get()), ProjectIdentityUtf8.Length());
        ConsumerLock = FPlatformProcess::NewInterprocessSynchObject(*LockName, true, 1); bOwnsConsumer = ConsumerLock && ConsumerLock->TryLock(0);
        if (!bOwnsConsumer) { if (ConsumerLock) { FPlatformProcess::DeleteInterprocessSynchObject(ConsumerLock); ConsumerLock = nullptr; } UE_LOG(LogTemp, Error, TEXT("UE427EditorBridge refused second Editor consumer for %s"), *ProjectIdentity); return; }
        const FString Base = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("UE427EditorBridge"));
        if (!Executor.Start(Base) || !Consumer.Start(Base, Executor) || !Transport.Start(Executor) || !PublishEndpoint(Base)) {
            Transport.Stop(); ConsumerLock->Unlock(); FPlatformProcess::DeleteInterprocessSynchObject(ConsumerLock); ConsumerLock = nullptr; bOwnsConsumer = false; UE_LOG(LogTemp, Error, TEXT("UE427EditorBridge could not initialize transport")); return;
        }
        StartQueryTrust(Executor.GetSession());
        StartActionTrust(Executor.GetSession());
        StartOpsHost(Executor.GetSession());
        GetRuntimeLogBuffer().StartCapture();
        GetPlaySessionController().Start();
        bPublished = true; TickHandle = FTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateRaw(this, &FUE427EditorBridgeModule::Tick), 0.01f);
        UE_LOG(LogTemp, Display, TEXT("UE427EditorBridge loaded version=%s module=%s session=%s project=%s"), BridgeIdentity::PluginVersion(), BridgeIdentity::ModuleName(), *Executor.GetSession(), *FPaths::ConvertRelativePathToFull(FPaths::ProjectDir()));
    }
    virtual void ShutdownModule() override {
        StopOpsHost();
        StopActionTrust();
        StopQueryTrust();
        if (TickHandle.IsValid()) FTicker::GetCoreTicker().RemoveTicker(TickHandle);
        GetPlaySessionController().Stop();
        GetRuntimeLogBuffer().StopCapture();
        RemoveOwnEndpoint(); Transport.Stop();
        if (ConsumerLock) { if (bOwnsConsumer) ConsumerLock->Unlock(); FPlatformProcess::DeleteInterprocessSynchObject(ConsumerLock); }
    }
};
#if WITH_DEV_AUTOMATION_TESTS
FString GetPersistenceProbeBridgeSession() {
    const FUE427EditorBridgeModule* Module = FModuleManager::GetModulePtr<FUE427EditorBridgeModule>(TEXT("UE427EditorBridge"));
    return Module ? Module->GetPersistenceProbeSession() : FString();
}
#endif
IMPLEMENT_MODULE(FUE427EditorBridgeModule, UE427EditorBridge)
