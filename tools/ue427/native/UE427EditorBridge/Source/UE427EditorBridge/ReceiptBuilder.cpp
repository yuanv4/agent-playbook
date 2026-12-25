#include "ReceiptBuilder.h"
#include "BridgeUtils.h"
#include "Containers/StringConv.h"
#include "HAL/FileManager.h"
#include "Misc/FileHelper.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
enum class EJsonWriteResult
{
    Published,
    Failed
};

EJsonWriteResult WriteUniqueJson(const FString& Path, const TSharedRef<FJsonObject>& Object)
{
    FString Text;
    auto Writer = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
    if (!FJsonSerializer::Serialize(Object, *Writer)) return EJsonWriteResult::Failed;
    FTCHARToUTF8 Utf8(*Text);
    const FString TempPath = Path + TEXT(".tmp");
    if (!FFileHelper::SaveStringToFile(Text, *TempPath, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)) return EJsonWriteResult::Failed;
    const bool bMoved = IFileManager::Get().Move(*Path, *TempPath, false, true, false, true);
    const int64 PublishedSize = bMoved ? IFileManager::Get().FileSize(*Path) : INDEX_NONE;
    if (!bMoved || PublishedSize != static_cast<int64>(Utf8.Length()))
    {
        if (bMoved) IFileManager::Get().Delete(*Path, false, true);
        IFileManager::Get().Delete(*TempPath, false, true);
        return EJsonWriteResult::Failed;
    }
    return EJsonWriteResult::Published;
}
}

FReceiptBuilder::FReceiptBuilder(const FString& InSession, const FString& InProjectFile)
    : Session(InSession)
    , ProjectFile(InProjectFile)
    , Receipt(MakeShared<FJsonObject>())
{
}

TSharedRef<FJsonObject> FReceiptBuilder::NewReceipt(const FString& RequestId, const FString& Status, const FString& Error) const
{
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    Out->SetStringField(TEXT("schema"), TEXT("ue427-editor-receipt-v1"));
    Out->SetStringField(TEXT("request_id"), RequestId);
    Out->SetStringField(TEXT("session"), Session);
    Out->SetStringField(TEXT("project"), NormalizePath(ProjectFile));
    Out->SetStringField(TEXT("source"), TEXT("editor_memory"));
    Out->SetStringField(TEXT("status"), Status);
    if (!Error.IsEmpty()) Out->SetStringField(TEXT("error"), Error);
    return Out;
}

void FReceiptBuilder::Begin(const FString& RequestId, const FString& Status, const FString& Error)
{
    Receipt = NewReceipt(RequestId, Status, Error);
}

void FReceiptBuilder::SetEnvelope(const FViewContract& Contract, const FString& View)
{
    Receipt->SetStringField(TEXT("view"), View);
    Receipt->SetStringField(TEXT("report_version"), Contract.ReportVersion ? Contract.ReportVersion : TEXT(""));
    Receipt->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    FJsonValues Capabilities;
    for (const TCHAR* Capability : Contract.Capabilities) AddString(Capabilities, Capability);
    Receipt->SetArrayField(TEXT("capabilities"), Capabilities);
}

void FReceiptBuilder::CompleteEnvelope(const FViewContract& Contract, bool bComplete)
{
    if (Contract.Scope) Receipt->SetStringField(TEXT("scope"), Contract.Scope);
    if (Contract.Limitations.Num() > 0)
    {
        FJsonValues Limitations;
        for (const TCHAR* Limitation : Contract.Limitations) AddString(Limitations, Limitation);
        Receipt->SetArrayField(TEXT("limitations"), Limitations);
    }
    Receipt->SetBoolField(TEXT("complete_for_scope"), Contract.bCompleteAlwaysTrue ? true : bComplete);
}

void FReceiptBuilder::SetStatus(const FString& Status)
{
    Receipt->SetStringField(TEXT("status"), Status);
}

void FReceiptBuilder::Fail(const FString& Code, const FString& Status)
{
    Receipt->SetStringField(TEXT("status"), Status);
    if (!Code.IsEmpty()) Receipt->SetStringField(TEXT("error"), Code);
}

bool FReceiptBuilder::Publish(const FString& RequestPath, const FString& ReceiptPath, bool bRetainRequest) const
{
    if (WriteUniqueJson(ReceiptPath, Receipt) != EJsonWriteResult::Published) return false;
    return bRetainRequest || IFileManager::Get().Delete(*RequestPath, false, true);
}
