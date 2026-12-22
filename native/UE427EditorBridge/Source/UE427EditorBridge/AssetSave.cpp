#include "AssetSave.h"
#include "Dispatcher.h"
#include "ReceiptBuilder.h"
#include "Editor.h"
#include "FileHelpers.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

void DispatchSavePackages(const TArray<FString>& Packages, FReceiptBuilder& Receipt)
{
    FString BusyReason;
    if (IsEditorBusy(BusyReason))
    {
        Receipt.Fail(BusyReason == TEXT("pie_active") ? TEXT("save_disabled_during_pie") : BusyReason, TEXT("busy"));
        return;
    }

    const TSharedRef<FJsonObject> Out = Receipt.Get();
    TArray<TSharedPtr<FJsonValue>> SavedArr;
    TArray<TSharedPtr<FJsonValue>> SkippedArr;
    TArray<TSharedPtr<FJsonValue>> FailedArr;
    TArray<UPackage*> ToSave;
    TArray<FString> ToSaveNames;

    for (const FString& PkgName : Packages)
    {
        UPackage* Pkg = FindPackage(nullptr, *PkgName);
        if (!Pkg)
        {
            auto Entry = MakeShared<FJsonObject>();
            Entry->SetStringField(TEXT("package"), PkgName);
            Entry->SetStringField(TEXT("reason"), TEXT("package_not_loaded"));
            FailedArr.Add(MakeShared<FJsonValueObject>(Entry));
            continue;
        }
        if (!Pkg->IsDirty())
        {
            SkippedArr.Add(MakeShared<FJsonValueString>(PkgName));
            continue;
        }
        ToSave.Add(Pkg);
        ToSaveNames.Add(PkgName);
    }

    if (ToSave.Num() > 0)
    {
        const FEditorFileUtils::EPromptReturnCode Code = FEditorFileUtils::PromptForCheckoutAndSave(
            ToSave, /*bCheckDirty=*/false, /*bPromptToSave=*/false, /*OutFailedPackages=*/nullptr, /*bAlreadyCheckedOut=*/false, /*bCanBeDeclined=*/false);
        for (int32 i = 0; i < ToSave.Num(); ++i)
        {
            if (Code == FEditorFileUtils::PR_Success && !ToSave[i]->IsDirty())
            {
                SavedArr.Add(MakeShared<FJsonValueString>(ToSaveNames[i]));
            }
            else
            {
                auto Entry = MakeShared<FJsonObject>();
                Entry->SetStringField(TEXT("package"), ToSaveNames[i]);
                Entry->SetStringField(TEXT("reason"), TEXT("save_failed"));
                FailedArr.Add(MakeShared<FJsonValueObject>(Entry));
            }
        }
    }

    Out->SetArrayField(TEXT("saved"), SavedArr);
    Out->SetArrayField(TEXT("skipped"), SkippedArr);
    Out->SetArrayField(TEXT("failed"), FailedArr);
    if (FailedArr.Num() > 0)
    {
        Receipt.Fail(TEXT("save_packages_partial_or_failed"));
        return;
    }
    Receipt.SetStatus(TEXT("ok"));
}
