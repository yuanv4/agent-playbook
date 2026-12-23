#include "RuntimeLogBuffer.h"
#include "Containers/StringConv.h"
#include "Misc/DateTime.h"
#include "Misc/OutputDeviceRedirector.h"
#include "Misc/ScopeLock.h"

namespace
{
ELogVerbosity::Type NormalizeVerbosity(ELogVerbosity::Type Verbosity)
{
    return static_cast<ELogVerbosity::Type>(Verbosity & ELogVerbosity::VerbosityMask);
}

int32 EstimateEntryBytes(const FRuntimeLogEntry& Entry)
{
    const FTCHARToUTF8 CatUtf8(*Entry.Category);
    const FTCHARToUTF8 MsgUtf8(*Entry.Message);
    // Conservative estimate including JSON keys and framing overhead.
    return 96 + CatUtf8.Length() + MsgUtf8.Length();
}
}

FRuntimeLogBuffer& GetRuntimeLogBuffer()
{
    static FRuntimeLogBuffer Instance;
    return Instance;
}

FRuntimeLogBuffer::FRuntimeLogBuffer()
{
    Ring.SetNum(MaxCapacity);
}

FRuntimeLogBuffer::~FRuntimeLogBuffer()
{
    StopCapture();
}

void FRuntimeLogBuffer::StartCapture()
{
    {
        FScopeLock Lock(&Mutex);
        if (bCapturing) return;
        bCapturing = true;
    }
    if (GLog)
    {
        GLog->AddOutputDevice(this);
    }
}

void FRuntimeLogBuffer::StopCapture()
{
    bool bWasCapturing = false;
    {
        FScopeLock Lock(&Mutex);
        bWasCapturing = bCapturing;
        bCapturing = false;
    }
    if (bWasCapturing && GLog)
    {
        GLog->RemoveOutputDevice(this);
    }
}

void FRuntimeLogBuffer::Serialize(const TCHAR* V, ELogVerbosity::Type Verbosity, const FName& Category)
{
    if (!V) return;
    const ELogVerbosity::Type Masked = NormalizeVerbosity(Verbosity);
    if (Masked == ELogVerbosity::NoLogging) return;

    FString Message(V);
    if (Message.Len() > MaxSingleMessageChars)
    {
        Message = Message.Left(MaxSingleMessageChars - 3) + TEXT("...");
    }

    FRuntimeLogEntry Entry;
    Entry.TimestampUtc = FDateTime::UtcNow().ToIso8601();
    Entry.Category = Category.ToString();
    Entry.Verbosity = Masked;
    Entry.Message = MoveTemp(Message);
    Entry.ApproxBytes = EstimateEntryBytes(Entry);

    FScopeLock Lock(&Mutex);
    if (!bCapturing) return;

    Entry.Seq = NextSeq++;

    if (Count == MaxCapacity)
    {
        TotalBytes -= Ring[HeadIndex].ApproxBytes;
        HeadIndex = (HeadIndex + 1) % MaxCapacity;
        --Count;
    }

    const int32 InsertIndex = (HeadIndex + Count) % MaxCapacity;
    Ring[InsertIndex] = MoveTemp(Entry);
    TotalBytes += Ring[InsertIndex].ApproxBytes;
    ++Count;

    while (Count > 1 && TotalBytes > MaxTotalBytes)
    {
        TotalBytes -= Ring[HeadIndex].ApproxBytes;
        Ring[HeadIndex] = FRuntimeLogEntry();
        HeadIndex = (HeadIndex + 1) % MaxCapacity;
        --Count;
    }
}

FRuntimeLogQueryResult FRuntimeLogBuffer::QueryLogs(const FRuntimeLogQuery& Query) const
{
    FRuntimeLogQueryResult Result;
    Result.CursorIn = FMath::Max<int64>(0, Query.Cursor);

    FScopeLock Lock(&Mutex);
    Result.HeadSeq = NextSeq - 1;
    Result.EarliestSeq = Count > 0 ? Ring[HeadIndex].Seq : 0;
    Result.bCursorGap = Result.CursorIn > 0 && Result.EarliestSeq > 0 && Result.EarliestSeq > Result.CursorIn + 1;

    if (Count == 0 || Result.HeadSeq <= Result.CursorIn)
    {
        Result.NextCursor = FMath::Max(Result.CursorIn, Result.HeadSeq);
        return Result;
    }

    const int32 MaxEntries = FMath::Clamp(Query.MaxEntries, 1, 500);
    const int32 MaxBytes = FMath::Clamp(Query.MaxBytes, 256, 262144);
    int64 LastScannedSeq = Result.CursorIn;

    for (int32 Offset = 0; Offset < Count; ++Offset)
    {
        const FRuntimeLogEntry& Entry = Ring[(HeadIndex + Offset) % MaxCapacity];
        if (Entry.Seq <= Result.CursorIn) continue;

        if (Entry.Verbosity > Query.MinVerbosity)
        {
            LastScannedSeq = Entry.Seq;
            continue;
        }

        if (Query.Categories.Num() > 0)
        {
            bool bCatMatch = false;
            for (const FString& Cat : Query.Categories)
            {
                if (Entry.Category.Equals(Cat, ESearchCase::IgnoreCase))
                {
                    bCatMatch = true;
                    break;
                }
            }
            if (!bCatMatch)
            {
                LastScannedSeq = Entry.Seq;
                continue;
            }
        }

        if (!Query.Contains.IsEmpty() && !Entry.Message.Contains(Query.Contains, ESearchCase::IgnoreCase))
        {
            LastScannedSeq = Entry.Seq;
            continue;
        }

        if (Result.Entries.Num() >= MaxEntries)
        {
            Result.bTruncated = true;
            Result.TruncatedReason = TEXT("max_entries");
            break;
        }

        if (Result.Entries.Num() > 0 && Result.ReturnedBytes + Entry.ApproxBytes > MaxBytes)
        {
            Result.bTruncated = true;
            Result.TruncatedReason = TEXT("max_bytes");
            break;
        }

        FRuntimeLogEntry OutEntry = Entry;
        if (Result.Entries.Num() == 0 && OutEntry.ApproxBytes > MaxBytes)
        {
            const int32 BudgetChars = FMath::Max(16, MaxBytes - 128);
            if (OutEntry.Message.Len() > BudgetChars)
            {
                OutEntry.Message = OutEntry.Message.Left(BudgetChars - 3) + TEXT("...");
                OutEntry.ApproxBytes = EstimateEntryBytes(OutEntry);
            }
            Result.Entries.Add(MoveTemp(OutEntry));
            Result.ReturnedBytes += Result.Entries.Last().ApproxBytes;
            LastScannedSeq = Entry.Seq;
            if (Offset + 1 < Count)
            {
                Result.bTruncated = true;
                Result.TruncatedReason = TEXT("max_bytes");
            }
            break;
        }

        Result.ReturnedBytes += OutEntry.ApproxBytes;
        Result.Entries.Add(MoveTemp(OutEntry));
        LastScannedSeq = Entry.Seq;
    }

    Result.NextCursor = Result.bTruncated ? LastScannedSeq : Result.HeadSeq;
    return Result;
}

FRuntimeLogBufferStats FRuntimeLogBuffer::GetStats() const
{
    FScopeLock Lock(&Mutex);
    FRuntimeLogBufferStats Stats;
    Stats.HeadSeq = NextSeq - 1;
    Stats.EarliestSeq = Count > 0 ? Ring[HeadIndex].Seq : 0;
    Stats.BufferedEntries = Count;
    Stats.BufferedBytes = TotalBytes;
    return Stats;
}

FString FRuntimeLogBuffer::VerbosityToWireString(ELogVerbosity::Type Verbosity)
{
    switch (NormalizeVerbosity(Verbosity))
    {
    case ELogVerbosity::Fatal: return TEXT("fatal");
    case ELogVerbosity::Error: return TEXT("error");
    case ELogVerbosity::Warning: return TEXT("warning");
    case ELogVerbosity::Display: return TEXT("display");
    case ELogVerbosity::Log: return TEXT("log");
    case ELogVerbosity::Verbose: return TEXT("verbose");
    case ELogVerbosity::VeryVerbose: return TEXT("very_verbose");
    default: return TEXT("log");
    }
}

bool FRuntimeLogBuffer::ParseVerbosity(const FString& Text, ELogVerbosity::Type& OutVerbosity)
{
    if (Text == TEXT("fatal")) { OutVerbosity = ELogVerbosity::Fatal; return true; }
    if (Text == TEXT("error")) { OutVerbosity = ELogVerbosity::Error; return true; }
    if (Text == TEXT("warning")) { OutVerbosity = ELogVerbosity::Warning; return true; }
    if (Text == TEXT("display")) { OutVerbosity = ELogVerbosity::Display; return true; }
    if (Text == TEXT("log")) { OutVerbosity = ELogVerbosity::Log; return true; }
    if (Text == TEXT("verbose")) { OutVerbosity = ELogVerbosity::Verbose; return true; }
    if (Text == TEXT("very_verbose") || Text == TEXT("all")) { OutVerbosity = ELogVerbosity::VeryVerbose; return true; }
    return false;
}
