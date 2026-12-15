#pragma once

#include "CoreMinimal.h"
#include "Misc/OutputDevice.h"

struct FRuntimeLogEntry
{
    int64 Seq = 0;
    FString TimestampUtc;
    FString Category;
    ELogVerbosity::Type Verbosity = ELogVerbosity::Log;
    FString Message;
    int32 ApproxBytes = 0;
};

struct FRuntimeLogQuery
{
    int64 Cursor = 0;
    int32 MaxEntries = 100;
    int32 MaxBytes = 65536;
    ELogVerbosity::Type MinVerbosity = ELogVerbosity::Log;
    TArray<FString> Categories;
    FString Contains;
};

struct FRuntimeLogQueryResult
{
    int64 CursorIn = 0;
    int64 NextCursor = 0;
    int64 HeadSeq = 0;
    int64 EarliestSeq = 0;
    bool bCursorGap = false;
    bool bTruncated = false;
    FString TruncatedReason = TEXT("none");
    int32 ReturnedBytes = 0;
    TArray<FRuntimeLogEntry> Entries;
};

struct FRuntimeLogBufferStats
{
    int64 EarliestSeq = 0;
    int64 HeadSeq = 0;
    int32 BufferedEntries = 0;
    int32 BufferedBytes = 0;
};

class FRuntimeLogBuffer final : public FOutputDevice
{
public:
    static constexpr int32 MaxCapacity = 4096;
    static constexpr int32 MaxTotalBytes = 4 * 1024 * 1024;
    static constexpr int32 MaxSingleMessageChars = 2048;

    FRuntimeLogBuffer();
    virtual ~FRuntimeLogBuffer() override;

    void StartCapture();
    void StopCapture();

    virtual bool CanBeUsedOnAnyThread() const override { return true; }
    virtual bool CanBeUsedOnMultipleThreads() const override { return true; }
    virtual void Serialize(const TCHAR* V, ELogVerbosity::Type Verbosity, const FName& Category) override;

    FRuntimeLogQueryResult QueryLogs(const FRuntimeLogQuery& Query) const;
    FRuntimeLogBufferStats GetStats() const;

    static FString VerbosityToWireString(ELogVerbosity::Type Verbosity);
    static bool ParseVerbosity(const FString& Text, ELogVerbosity::Type& OutVerbosity);

private:
    mutable FCriticalSection Mutex;
    bool bCapturing = false;
    TArray<FRuntimeLogEntry> Ring;
    int32 HeadIndex = 0;
    int32 Count = 0;
    int32 TotalBytes = 0;
    int64 NextSeq = 1;
};

FRuntimeLogBuffer& GetRuntimeLogBuffer();
