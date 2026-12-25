#include "RuntimeInspect.h"
#include "BridgeUtils.h"
#include "EditorBusy.h"
#include "PlaySessionController.h"
#include "RuntimeLogBuffer.h"
#include "Editor.h"
#include "FileHelpers.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphNode.h"
#include "Engine/Blueprint.h"
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/FileManager.h"
#include "Layout/WidgetPath.h"
#include "Widgets/SViewport.h"
#include "Widgets/SWindow.h"
#include "ImageUtils.h"
#include "Logging/TokenizedMessage.h"
#include "Misc/App.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "UnrealClient.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectIterator.h"
#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include <windows.h>
#include "Windows/HideWindowsPlatformTypes.h"
#endif

namespace
{
bool IsStrictLocalScreenshotPath(const FString& RawPath)
{
    if (RawPath.IsEmpty() || RawPath.Len() > 512 || FPaths::IsRelative(RawPath) || !RawPath.EndsWith(TEXT(".png"), ESearchCase::IgnoreCase))
    {
        return false;
    }
#if PLATFORM_WINDOWS
    if (RawPath.Len() < 3 || !FChar::IsAlpha(RawPath[0]) || RawPath[1] != TEXT(':') || (RawPath[2] != TEXT('/') && RawPath[2] != TEXT('\\')))
    {
        return false;
    }
    if (RawPath.Find(TEXT(":"), ESearchCase::CaseSensitive, ESearchDir::FromStart, 2) != INDEX_NONE)
    {
        return false;
    }
#endif
    return true;
}

bool HasReparsePointWithin(const FString& TargetPath, const FString& ProjectRoot)
{
#if PLATFORM_WINDOWS
    FString Cursor = TargetPath;
    FPaths::NormalizeFilename(Cursor);
    FString StopRoot = ProjectRoot;
    FPaths::NormalizeDirectoryName(StopRoot);
    for (;;)
    {
        FString NativeCursor = Cursor;
        FPaths::MakePlatformFilename(NativeCursor);
        const DWORD Attributes = GetFileAttributesW(*NativeCursor);
        if (Attributes != INVALID_FILE_ATTRIBUTES && (Attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
        {
            return true;
        }
        if (Cursor.Equals(StopRoot, ESearchCase::IgnoreCase))
        {
            break;
        }
        const FString Parent = FPaths::GetPath(Cursor);
        if (Parent.IsEmpty() || Parent.Equals(Cursor, ESearchCase::IgnoreCase))
        {
            break;
        }
        Cursor = Parent;
    }
#endif
    return false;
}

FString BlueprintStatusToWireString(EBlueprintStatus Status)
{
    switch (Status)
    {
    case BS_Unknown: return TEXT("unknown");
    case BS_Dirty: return TEXT("dirty");
    case BS_Error: return TEXT("error");
    case BS_UpToDate: return TEXT("up_to_date");
    case BS_BeingCreated: return TEXT("being_created");
    case BS_UpToDateWithWarnings: return TEXT("up_to_date_with_warnings");
    default: return TEXT("unknown");
    }
}

FString SeverityToWireString(int32 ErrorType)
{
    if (ErrorType <= static_cast<int32>(EMessageSeverity::Error)) return TEXT("error");
    if (ErrorType <= static_cast<int32>(EMessageSeverity::Warning)) return TEXT("warning");
    return TEXT("note");
}

void CollectGraphDiagnostics(const TArray<UEdGraph*>& Graphs, TArray<TSharedPtr<FJsonValue>>& OutMessages, int32& TotalFound, int32 MaxMessages)
{
    for (UEdGraph* Graph : Graphs)
    {
        if (!Graph) continue;
        for (UEdGraphNode* Node : Graph->Nodes)
        {
            if (!Node || !Node->bHasCompilerMessage) continue;
            ++TotalFound;
            if (OutMessages.Num() >= MaxMessages) continue;
            auto Msg = MakeShared<FJsonObject>();
            Msg->SetStringField(TEXT("graph"), Graph->GetName());
            Msg->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString(EGuidFormats::DigitsWithHyphens));
            Msg->SetStringField(TEXT("node_title"), Node->GetNodeTitle(ENodeTitleType::ListView).ToString());
            Msg->SetStringField(TEXT("severity"), SeverityToWireString(Node->ErrorType));
            Msg->SetStringField(TEXT("message"), Node->ErrorMsg);
            OutMessages.Add(MakeShared<FJsonValueObject>(Msg));
        }
    }
}

bool ExecuteLogsAction(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("cursor"), TEXT("max_entries"), TEXT("max_bytes"), TEXT("min_verbosity"), TEXT("categories"), TEXT("contains") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_runtime_inspect_fields"); return false; }
    }

    FRuntimeLogQuery Query;
    if (Params->HasField(TEXT("cursor")))
    {
        double RawCursor = 0;
        if (!Params->TryGetNumberField(TEXT("cursor"), RawCursor) || !FMath::IsFinite(RawCursor) || RawCursor < 0 || FMath::FloorToDouble(RawCursor) != RawCursor || RawCursor > 9007199254740991.0)
        {
            Error = TEXT("invalid_log_cursor");
            return false;
        }
        Query.Cursor = static_cast<int64>(RawCursor);
    }

    if (Params->HasField(TEXT("max_entries")))
    {
        double RawMax = 0;
        if (!Params->TryGetNumberField(TEXT("max_entries"), RawMax) || !FMath::IsFinite(RawMax) || RawMax < 1 || RawMax > 500 || FMath::FloorToDouble(RawMax) != RawMax)
        {
            Error = TEXT("invalid_max_entries");
            return false;
        }
        Query.MaxEntries = static_cast<int32>(RawMax);
    }

    if (Params->HasField(TEXT("max_bytes")))
    {
        double RawBytes = 0;
        if (!Params->TryGetNumberField(TEXT("max_bytes"), RawBytes) || !FMath::IsFinite(RawBytes) || RawBytes < 256 || RawBytes > 262144 || FMath::FloorToDouble(RawBytes) != RawBytes)
        {
            Error = TEXT("invalid_max_bytes");
            return false;
        }
        Query.MaxBytes = static_cast<int32>(RawBytes);
    }

    if (Params->HasField(TEXT("min_verbosity")))
    {
        FString VerbosityText;
        if (!Params->TryGetStringField(TEXT("min_verbosity"), VerbosityText) || !FRuntimeLogBuffer::ParseVerbosity(VerbosityText, Query.MinVerbosity))
        {
            Error = TEXT("invalid_min_verbosity");
            return false;
        }
    }

    if (Params->HasField(TEXT("categories")))
    {
        const TArray<TSharedPtr<FJsonValue>>* Cats = nullptr;
        if (!Params->TryGetArrayField(TEXT("categories"), Cats) || !Cats || Cats->Num() > 32)
        {
            Error = TEXT("invalid_categories");
            return false;
        }
        for (const TSharedPtr<FJsonValue>& Val : *Cats)
        {
            FString Cat;
            if (!Val.IsValid() || !Val->TryGetString(Cat) || Cat.IsEmpty() || Cat.Len() > 128)
            {
                Error = TEXT("invalid_categories");
                return false;
            }
            Query.Categories.Add(Cat);
        }
    }

    if (Params->HasField(TEXT("contains")))
    {
        if (!Params->TryGetStringField(TEXT("contains"), Query.Contains) || Query.Contains.Len() > 256)
        {
            Error = TEXT("invalid_contains");
            return false;
        }
    }

    const FRuntimeLogQueryResult Result = GetRuntimeLogBuffer().QueryLogs(Query);

    Out->SetNumberField(TEXT("cursor_in"), static_cast<double>(Result.CursorIn));
    Out->SetNumberField(TEXT("next_cursor"), static_cast<double>(Result.NextCursor));
    Out->SetNumberField(TEXT("head_seq"), static_cast<double>(Result.HeadSeq));
    Out->SetNumberField(TEXT("earliest_seq"), static_cast<double>(Result.EarliestSeq));
    Out->SetBoolField(TEXT("cursor_gap"), Result.bCursorGap);
    Out->SetBoolField(TEXT("truncated"), Result.bTruncated);
    Out->SetStringField(TEXT("truncated_reason"), Result.TruncatedReason);
    Out->SetNumberField(TEXT("returned_bytes"), Result.ReturnedBytes);

    FJsonValues Entries;
    for (const FRuntimeLogEntry& Entry : Result.Entries)
    {
        auto Obj = MakeShared<FJsonObject>();
        Obj->SetNumberField(TEXT("seq"), static_cast<double>(Entry.Seq));
        Obj->SetStringField(TEXT("timestamp"), Entry.TimestampUtc);
        Obj->SetStringField(TEXT("category"), Entry.Category);
        Obj->SetStringField(TEXT("verbosity"), FRuntimeLogBuffer::VerbosityToWireString(Entry.Verbosity));
        Obj->SetStringField(TEXT("message"), Entry.Message);
        Entries.Add(MakeShared<FJsonValueObject>(Obj));
    }
    Out->SetArrayField(TEXT("entries"), Entries);
    return true;
}

bool ExecuteStateAction(const TSharedRef<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const TSet<FString> Allowed = { TEXT("action"), TEXT("package_prefix"), TEXT("max_blueprints"), TEXT("only_with_issues") };
    for (const auto& Field : Params->Values)
    {
        if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_runtime_inspect_fields"); return false; }
    }

    FString PackagePrefix = TEXT("/Game/");
    if (Params->HasField(TEXT("package_prefix")))
    {
        if (!Params->TryGetStringField(TEXT("package_prefix"), PackagePrefix) || PackagePrefix.IsEmpty() || PackagePrefix.Len() > 512 || !PackagePrefix.StartsWith(TEXT("/")))
        {
            Error = TEXT("invalid_package_prefix");
            return false;
        }
    }

    int32 MaxBlueprints = 50;
    if (Params->HasField(TEXT("max_blueprints")))
    {
        double RawMax = 0;
        if (!Params->TryGetNumberField(TEXT("max_blueprints"), RawMax) || !FMath::IsFinite(RawMax) || RawMax < 1 || RawMax > 200 || FMath::FloorToDouble(RawMax) != RawMax)
        {
            Error = TEXT("invalid_max_blueprints");
            return false;
        }
        MaxBlueprints = static_cast<int32>(RawMax);
    }

    bool bOnlyWithIssues = true;
    if (Params->HasField(TEXT("only_with_issues")))
    {
        if (!Params->TryGetBoolField(TEXT("only_with_issues"), bOnlyWithIssues))
        {
            Error = TEXT("invalid_only_with_issues");
            return false;
        }
    }

    FString BusyReason;
    const bool bBusy = IsEditorBusy(BusyReason);
    Out->SetBoolField(TEXT("editor_busy"), bBusy);
    Out->SetStringField(TEXT("busy_reason"), BusyReason);

    auto PieObj = MakeShared<FJsonObject>();
    const bool bPieActive = GEditor && GEditor->PlayWorld != nullptr;
    PieObj->SetBoolField(TEXT("active"), bPieActive);
    PieObj->SetBoolField(TEXT("simulating"), bPieActive && GEditor->bIsSimulatingInEditor);
    PieObj->SetBoolField(TEXT("paused"), bPieActive && GEditor->PlayWorld->IsPaused());
    PieObj->SetStringField(TEXT("world_name"), bPieActive ? GEditor->PlayWorld->GetName() : FString());
    const FBridgePieOwnership PieOwnership = GetPlaySessionController().GetPieOwnership();
    PieObj->SetBoolField(TEXT("owned_by_bridge"), PieOwnership.bOwnedByBridge);
    PieObj->SetStringField(TEXT("run_id"), PieOwnership.RunId);
    Out->SetObjectField(TEXT("pie"), PieObj);

    auto EditorWorldObj = MakeShared<FJsonObject>();
    UWorld* EditorWorld = GEditor ? GEditor->GetEditorWorldContext().World() : nullptr;
    EditorWorldObj->SetBoolField(TEXT("valid"), EditorWorld != nullptr);
    EditorWorldObj->SetStringField(TEXT("name"), EditorWorld ? EditorWorld->GetName() : FString());
    UPackage* WorldPkg = EditorWorld ? EditorWorld->GetOutermost() : nullptr;
    EditorWorldObj->SetStringField(TEXT("package"), WorldPkg ? WorldPkg->GetName() : FString());
    EditorWorldObj->SetBoolField(TEXT("dirty"), WorldPkg ? WorldPkg->IsDirty() : false);
    Out->SetObjectField(TEXT("editor_world"), EditorWorldObj);

    const FRuntimeLogBufferStats BufferStats = GetRuntimeLogBuffer().GetStats();
    auto LogBufObj = MakeShared<FJsonObject>();
    LogBufObj->SetNumberField(TEXT("earliest_seq"), static_cast<double>(BufferStats.EarliestSeq));
    LogBufObj->SetNumberField(TEXT("head_seq"), static_cast<double>(BufferStats.HeadSeq));
    LogBufObj->SetNumberField(TEXT("buffered_entries"), BufferStats.BufferedEntries);
    LogBufObj->SetNumberField(TEXT("buffered_bytes"), BufferStats.BufferedBytes);
    Out->SetObjectField(TEXT("log_buffer"), LogBufObj);

    struct FBPInfo
    {
        FString PackageName;
        UBlueprint* BP = nullptr;
    };
    TArray<FBPInfo> Candidates;
    for (TObjectIterator<UBlueprint> It; It; ++It)
    {
        UBlueprint* BP = *It;
        if (!BP || BP->IsPendingKill() || BP->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_BeginDestroyed | RF_FinishDestroyed)) continue;
        UPackage* Pkg = BP->GetOutermost();
        if (!Pkg || Pkg == GetTransientPackage()) continue;
        const FString PkgName = Pkg->GetName();
        if (!PkgName.StartsWith(PackagePrefix)) continue;
        Candidates.Add({ PkgName, BP });
    }
    Candidates.Sort([](const FBPInfo& A, const FBPInfo& B) { return A.PackageName < B.PackageName; });

    int32 TotalMatching = 0;
    bool bTruncated = false;
    FJsonValues Diagnostics;
    for (const FBPInfo& Item : Candidates)
    {
        UBlueprint* BP = Item.BP;
        TArray<TSharedPtr<FJsonValue>> NodeMessages;
        int32 TotalNodeMessages = 0;
        constexpr int32 MaxMessagesPerBP = 32;
        CollectGraphDiagnostics(BP->UbergraphPages, NodeMessages, TotalNodeMessages, MaxMessagesPerBP);
        CollectGraphDiagnostics(BP->FunctionGraphs, NodeMessages, TotalNodeMessages, MaxMessagesPerBP);
        CollectGraphDiagnostics(BP->MacroGraphs, NodeMessages, TotalNodeMessages, MaxMessagesPerBP);

        const bool bHasIssues = BP->Status == BS_Error || BP->Status == BS_UpToDateWithWarnings || BP->Status == BS_Dirty || TotalNodeMessages > 0;
        if (bOnlyWithIssues && !bHasIssues) continue;

        ++TotalMatching;
        if (Diagnostics.Num() >= MaxBlueprints)
        {
            bTruncated = true;
            continue;
        }

        auto Entry = MakeShared<FJsonObject>();
        Entry->SetStringField(TEXT("asset"), Item.PackageName);
        Entry->SetStringField(TEXT("name"), BP->GetName());
        Entry->SetStringField(TEXT("status"), BlueprintStatusToWireString(BP->Status));
        Entry->SetBoolField(TEXT("dirty"), BP->GetOutermost()->IsDirty());
        Entry->SetBoolField(TEXT("being_compiled"), BP->bBeingCompiled);
        Entry->SetNumberField(TEXT("total_node_messages"), TotalNodeMessages);
        Entry->SetBoolField(TEXT("node_messages_truncated"), TotalNodeMessages > NodeMessages.Num());
        Entry->SetArrayField(TEXT("node_messages"), NodeMessages);
        Diagnostics.Add(MakeShared<FJsonValueObject>(Entry));
    }

    auto CompileDiagObj = MakeShared<FJsonObject>();
    CompileDiagObj->SetStringField(TEXT("package_prefix"), PackagePrefix);
    CompileDiagObj->SetBoolField(TEXT("only_with_issues"), bOnlyWithIssues);
    CompileDiagObj->SetNumberField(TEXT("total_loaded_matching"), TotalMatching);
    CompileDiagObj->SetNumberField(TEXT("returned_blueprints"), Diagnostics.Num());
    CompileDiagObj->SetBoolField(TEXT("truncated"), bTruncated);
    CompileDiagObj->SetArrayField(TEXT("blueprints"), Diagnostics);
    Out->SetObjectField(TEXT("compile_diagnostics"), CompileDiagObj);

    TArray<UPackage*> DirtyContentPackages;
    TArray<UPackage*> DirtyMapPackages;
    FEditorFileUtils::GetDirtyContentPackages(DirtyContentPackages);
    FEditorFileUtils::GetDirtyWorldPackages(DirtyMapPackages);
    const int32 MaxDirty = 200;
    TArray<TSharedPtr<FJsonValue>> DirtyContentJson;
    TArray<TSharedPtr<FJsonValue>> DirtyMapsJson;
    int32 TotalDirty = 0;
    bool bDirtyTruncated = false;
    for (UPackage* Pkg : DirtyContentPackages)
    {
        if (!Pkg) continue;
        ++TotalDirty;
        if (DirtyContentJson.Num() + DirtyMapsJson.Num() < MaxDirty)
            DirtyContentJson.Add(MakeShared<FJsonValueString>(Pkg->GetName()));
        else
            bDirtyTruncated = true;
    }
    for (UPackage* Pkg : DirtyMapPackages)
    {
        if (!Pkg) continue;
        ++TotalDirty;
        if (DirtyContentJson.Num() + DirtyMapsJson.Num() < MaxDirty)
            DirtyMapsJson.Add(MakeShared<FJsonValueString>(Pkg->GetName()));
        else
            bDirtyTruncated = true;
    }
    auto DirtyObj = MakeShared<FJsonObject>();
    DirtyObj->SetArrayField(TEXT("content"), DirtyContentJson);
    DirtyObj->SetArrayField(TEXT("maps"), DirtyMapsJson);
    DirtyObj->SetNumberField(TEXT("total"), TotalDirty);
    DirtyObj->SetBoolField(TEXT("truncated"), bDirtyTruncated);
    Out->SetObjectField(TEXT("dirty_packages"), DirtyObj);

    return true;
}
}

bool IsRuntimeInspectBusy(FString& Reason)
{
    if (!IsInGameThread()) { Reason = TEXT("not_game_thread"); return true; }
    if (IsGarbageCollecting()) { Reason = TEXT("garbage_collection"); return true; }
    return false;
}

bool ExecuteRuntimeInspect(const TSharedPtr<FJsonObject>& Params, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    Out->SetBoolField(TEXT("compiled_by_request"), false);
    Out->SetBoolField(TEXT("loaded_by_request"), false);
    Out->SetBoolField(TEXT("pie_started_by_request"), false);

    if (!Params.IsValid())
    {
        Error = TEXT("invalid_runtime_inspect_request");
        return false;
    }

    FString Action;
    if (!Params->TryGetStringField(TEXT("action"), Action) || Action.IsEmpty())
    {
        Error = TEXT("invalid_runtime_inspect_action");
        return false;
    }
    Out->SetStringField(TEXT("action"), Action);

    if (Action == TEXT("logs"))
    {
        return ExecuteLogsAction(Params.ToSharedRef(), Out, Error);
    }
    if (Action == TEXT("state"))
    {
        return ExecuteStateAction(Params.ToSharedRef(), Out, Error);
    }
    if (Action == TEXT("screenshot"))
    {
        const TSet<FString> Allowed = { TEXT("action"), TEXT("output_path"), TEXT("target"), TEXT("overwrite") };
        for (const auto& Field : Params->Values)
        {
            if (!Allowed.Contains(Field.Key)) { Error = TEXT("invalid_runtime_inspect_fields"); return false; }
        }
        FString OutputPath;
        if (!Params->TryGetStringField(TEXT("output_path"), OutputPath) || !IsStrictLocalScreenshotPath(OutputPath))
        {
            Error = TEXT("invalid_screenshot_output_path");
            return false;
        }
        FString Target = TEXT("auto");
        if (Params->HasField(TEXT("target")))
        {
            if (!Params->TryGetStringField(TEXT("target"), Target) || (Target != TEXT("auto") && Target != TEXT("editor") && Target != TEXT("pie")))
            {
                Error = TEXT("invalid_screenshot_target");
                return false;
            }
        }
        bool bOverwrite = false;
        if (Params->HasField(TEXT("overwrite")) && !Params->TryGetBoolField(TEXT("overwrite"), bOverwrite))
        {
            Error = TEXT("invalid_screenshot_overwrite");
            return false;
        }

        FString ProjectRoot = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir());
        FPaths::NormalizeDirectoryName(ProjectRoot);
        FPaths::CollapseRelativeDirectories(ProjectRoot);
        FString NormalizedOut = FPaths::ConvertRelativePathToFull(OutputPath);
        FPaths::NormalizeFilename(NormalizedOut);
        FPaths::CollapseRelativeDirectories(NormalizedOut);
        const FString ProjectPrefix = ProjectRoot.EndsWith(TEXT("/")) ? ProjectRoot : (ProjectRoot + TEXT("/"));
        if (!NormalizedOut.StartsWith(ProjectPrefix, ESearchCase::IgnoreCase) || HasReparsePointWithin(NormalizedOut, ProjectRoot))
        {
            Error = TEXT("invalid_screenshot_output_path");
            return false;
        }
        if (!bOverwrite && IFileManager::Get().FileExists(*NormalizedOut))
        {
            Error = TEXT("screenshot_file_exists");
            return false;
        }
        if (GUsingNullRHI || !FApp::CanEverRender())
        {
            Error = TEXT("screenshot_unavailable_null_rhi");
            return false;
        }
        if (!GEditor)
        {
            Error = TEXT("editor_unavailable");
            return false;
        }

        FViewport* Viewport = nullptr;
        UGameViewportClient* PieGVC = nullptr;
        FString CapturedTarget;
        const bool bPieActive = GEditor->PlayWorld != nullptr;
        if (Target == TEXT("pie") || (Target == TEXT("auto") && bPieActive))
        {
            PieGVC = bPieActive ? GEditor->PlayWorld->GetGameViewport() : nullptr;
            Viewport = PieGVC ? PieGVC->Viewport : nullptr;
            CapturedTarget = TEXT("pie");
            if (!Viewport)
            {
                Error = TEXT("pie_viewport_unavailable");
                return false;
            }
        }
        else
        {
            Viewport = GEditor->GetActiveViewport();
            CapturedTarget = TEXT("editor");
            if (!Viewport)
            {
                Error = TEXT("editor_viewport_unavailable");
                return false;
            }
        }

        FIntPoint Size = Viewport->GetSizeXY();
        TArray<FColor> Pixels;
        bool bCapturedViaSlate = false;

        // In PIE, UMG/Slate widgets are rendered onto SViewport's child overlay by Slate,
        // not into FViewport's 3D scene buffer. Capture the composited SViewport widget first.
        if (GIsClient && !IsRunningCommandlet() && PieGVC && FSlateApplication::IsInitialized())
        {
            TSharedPtr<SViewport> ViewportWidget = PieGVC->GetGameViewportWidget();
            if (ViewportWidget.IsValid())
            {
                FWidgetPath WidgetPath;
                TSharedPtr<SWindow> WidgetWindow = FSlateApplication::Get().FindWidgetWindow(ViewportWidget.ToSharedRef(), WidgetPath);
                const FVector2D WindowViewportSize = WidgetWindow.IsValid() ? WidgetWindow->GetViewportSize() : FVector2D::ZeroVector;
                if (WidgetWindow.IsValid() && WidgetPath.IsValid() && WidgetWindow->IsVisible() &&
                    WidgetWindow->GetNativeWindow().IsValid() && !WidgetWindow->IsWindowMinimized() &&
                    WindowViewportSize.X > 0.0f && WindowViewportSize.Y > 0.0f)
                {
                    const FArrangedWidget Arranged = WidgetPath.FindArrangedWidget(ViewportWidget.ToSharedRef()).Get(FArrangedWidget::GetNullWidget());
                    const FVector2D DrawSize = Arranged.Geometry.GetDrawSize();
                    if (DrawSize.X >= 1.0f && DrawSize.Y >= 1.0f)
                    {
                        FIntVector SlateSize(0, 0, 0);
                        TArray<FColor> SlatePixels;
                        if (FSlateApplication::Get().TakeScreenshot(ViewportWidget.ToSharedRef(), SlatePixels, SlateSize) &&
                            SlateSize.X > 0 && SlateSize.Y > 0 && SlatePixels.Num() >= SlateSize.X * SlateSize.Y)
                        {
                            Size = FIntPoint(SlateSize.X, SlateSize.Y);
                            Pixels = MoveTemp(SlatePixels);
                            if (Pixels.Num() > Size.X * Size.Y)
                            {
                                Pixels.SetNum(Size.X * Size.Y);
                            }
                            bCapturedViaSlate = true;
                        }
                    }
                }
            }
        }

        if (!bCapturedViaSlate)
        {
            if (Size.X <= 0 || Size.Y <= 0)
            {
                Error = TEXT("viewport_size_invalid");
                return false;
            }
            if (!Viewport->ReadPixels(Pixels) || Pixels.Num() != Size.X * Size.Y)
            {
                Error = TEXT("screenshot_read_pixels_failed");
                return false;
            }
        }
        for (FColor& Pixel : Pixels)
        {
            Pixel.A = 255;
        }

        TArray<uint8> PngBytes;
        FImageUtils::CompressImageArray(Size.X, Size.Y, Pixels, PngBytes);
        if (PngBytes.Num() < 24 || PngBytes[0] != 0x89 || PngBytes[1] != 0x50 || PngBytes[2] != 0x4E || PngBytes[3] != 0x47)
        {
            Error = TEXT("screenshot_png_encode_failed");
            return false;
        }

        const FString ParentDir = FPaths::GetPath(NormalizedOut);
        if (HasReparsePointWithin(NormalizedOut, ProjectRoot))
        {
            Error = TEXT("invalid_screenshot_output_path");
            return false;
        }
        if (!ParentDir.IsEmpty() && !IFileManager::Get().MakeDirectory(*ParentDir, true))
        {
            Error = TEXT("screenshot_directory_failed");
            return false;
        }

        const FString TempPath = NormalizedOut + TEXT(".") + FGuid::NewGuid().ToString(EGuidFormats::Digits) + TEXT(".tmp");
        if (!FFileHelper::SaveArrayToFile(PngBytes, *TempPath))
        {
            IFileManager::Get().Delete(*TempPath, false, true);
            Error = TEXT("screenshot_write_failed");
            return false;
        }
        if (HasReparsePointWithin(NormalizedOut, ProjectRoot))
        {
            IFileManager::Get().Delete(*TempPath, false, true);
            Error = TEXT("invalid_screenshot_output_path");
            return false;
        }
        if (!IFileManager::Get().Move(*NormalizedOut, *TempPath, bOverwrite, true, false, true))
        {
            IFileManager::Get().Delete(*TempPath, false, true);
            Error = TEXT("screenshot_write_failed");
            return false;
        }

        const int64 FinalSize = IFileManager::Get().FileSize(*NormalizedOut);
        if (FinalSize != PngBytes.Num())
        {
            Error = TEXT("screenshot_verify_size_failed");
            return false;
        }

        Out->SetBoolField(TEXT("wrote_file"), true);
        Out->SetStringField(TEXT("output_path"), NormalizedOut);
        Out->SetStringField(TEXT("captured_target"), CapturedTarget);
        Out->SetStringField(TEXT("capture_source"), bCapturedViaSlate ? TEXT("slate_viewport") : TEXT("scene_viewport"));
        Out->SetNumberField(TEXT("width"), Size.X);
        Out->SetNumberField(TEXT("height"), Size.Y);
        Out->SetNumberField(TEXT("bytes"), PngBytes.Num());
        Out->SetStringField(TEXT("format"), TEXT("png"));
        return true;
    }

    Error = TEXT("unsupported_runtime_inspect_action");
    return false;
}
