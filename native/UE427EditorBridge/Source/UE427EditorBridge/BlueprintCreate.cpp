#include "BlueprintCreate.h"
#include "BlueprintAssetResolver.h"
#include "AssetRegistryModule.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "WidgetBlueprint.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "GameFramework/Actor.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/PackageName.h"
#include "ScopedTransaction.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

bool CreateBlueprintAsset(const FString& AssetPath, const FString& ParentClassPath, const FString& Kind, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    const bool bWidget = Kind == TEXT("widget_blueprint");
    if ((Kind != TEXT("blueprint") && !bWidget) || (bWidget && ParentClassPath != TEXT("/Script/UMG.UserWidget")) || (!bWidget && ParentClassPath == TEXT("/Script/UMG.UserWidget"))) { Error = TEXT("invalid_blueprint_create"); return false; }
    Out->SetStringField(TEXT("asset_kind"), Kind);
    Out->SetBoolField(TEXT("mutation_attempted"), false);
    Out->SetBoolField(TEXT("saved"), false);
    Out->SetStringField(TEXT("asset_creation_undo"), TEXT("removal_not_guaranteed"));
    if (!IsInGameThread() || AssetPath.Len() > 512 || !AssetPath.StartsWith(TEXT("/Game/")) || !FPackageName::IsValidLongPackageName(AssetPath) || ParentClassPath.Len() > 1024 || !ParentClassPath.StartsWith(TEXT("/")))
    { Error = TEXT("invalid_blueprint_create"); return false; }
    const FBlueprintAssetResolution ResolvedParent = ResolveBlueprintAsset(ParentClassPath, EBlueprintAssetKind::Class);
    Out->SetBoolField(TEXT("parent_was_resident"), ResolvedParent.bWasResident);
    Out->SetBoolField(TEXT("parent_load_attempted"), ResolvedParent.bLoadAttempted);
    Out->SetBoolField(TEXT("parent_loaded_by_request"), ResolvedParent.bTargetReturnedByLoad);
    UClass* Parent = Cast<UClass>(ResolvedParent.Object.Get());
    if (!IsValid(Parent)) { Error = ResolvedParent.Error; return false; }
    if ((bWidget ? Parent != UUserWidget::StaticClass() : (Parent != UObject::StaticClass() && !Parent->IsChildOf(AActor::StaticClass()))) || !FKismetEditorUtilities::CanCreateBlueprintOfClass(Parent))
    { Error = TEXT("unsupported_blueprint_parent"); return false; }
    const TWeakObjectPtr<UClass> ParentIdentity(Parent);
    Parent = nullptr;
    FString ExistingFilename;
    if (FPackageName::DoesPackageExist(AssetPath, nullptr, &ExistingFilename) || FindPackage(nullptr, *AssetPath))
    { Error = TEXT("asset_path_occupied"); return false; }
    const FString Name = FPackageName::GetShortName(AssetPath);
    const FString ObjectPath = AssetPath + TEXT(".") + Name;
    Out->SetBoolField(TEXT("mutation_attempted"), true);
    Out->SetStringField(TEXT("possibly_modified_asset"), AssetPath);
    UPackage* Package = CreatePackage(*AssetPath);
    const TWeakObjectPtr<UPackage> PackageIdentity(Package);
    if (!PackageIdentity.IsValid() || !ParentIdentity.IsValid() || FindObject<UObject>(PackageIdentity.Get(), *Name) || FPackageName::DoesPackageExist(AssetPath, nullptr, &ExistingFilename))
    { Error = TEXT("creation_precondition_changed"); return false; }
    TWeakObjectPtr<UBlueprint> Blueprint;
    {
        FScopedTransaction Transaction(FText::FromString(TEXT("Create Blueprint")));
        Blueprint = FKismetEditorUtilities::CreateBlueprint(ParentIdentity.Get(), PackageIdentity.Get(), FName(*Name), BPTYPE_Normal, bWidget ? UWidgetBlueprint::StaticClass() : UBlueprint::StaticClass(), bWidget ? UWidgetBlueprintGeneratedClass::StaticClass() : UBlueprintGeneratedClass::StaticClass(), TEXT("UE427EditorBridge"));
    }
    UBlueprint* Current = Blueprint.Get();
    if (!IsValid(Current) || !PackageIdentity.IsValid() || !ParentIdentity.IsValid() || Current->GetClass() != (bWidget ? UWidgetBlueprint::StaticClass() : UBlueprint::StaticClass()) || !Current->GeneratedClass || Current->GeneratedClass->GetClass() != (bWidget ? UWidgetBlueprintGeneratedClass::StaticClass() : UBlueprintGeneratedClass::StaticClass()) || (bWidget && (!CastChecked<UWidgetBlueprint>(Current)->WidgetTree || CastChecked<UWidgetBlueprint>(Current)->WidgetTree->RootWidget)) || Current->GetOutermost() != PackageIdentity.Get() || Current->GetPathName() != ObjectPath || Current->ParentClass != ParentIdentity.Get() || FindObject<UObject>(nullptr, *ObjectPath) != Current)
    { Error = TEXT("creation_postcondition_failed"); return false; }
    FAssetRegistryModule::AssetCreated(Current);
    Current = nullptr;
    if (!Blueprint.IsValid() || !PackageIdentity.IsValid() || !ParentIdentity.IsValid() || Blueprint->GetPathName() != ObjectPath || Blueprint->GetOutermost() != PackageIdentity.Get() || Blueprint->ParentClass != ParentIdentity.Get() || Blueprint->GetClass() != (bWidget ? UWidgetBlueprint::StaticClass() : UBlueprint::StaticClass()) || !Blueprint->GeneratedClass || Blueprint->GeneratedClass->GetClass() != (bWidget ? UWidgetBlueprintGeneratedClass::StaticClass() : UBlueprintGeneratedClass::StaticClass()) || (bWidget && (!CastChecked<UWidgetBlueprint>(Blueprint.Get())->WidgetTree || CastChecked<UWidgetBlueprint>(Blueprint.Get())->WidgetTree->RootWidget)) || FindObject<UObject>(nullptr, *ObjectPath) != Blueprint.Get())
    { Error = TEXT("creation_registry_callback_changed_asset"); return false; }
    PackageIdentity->MarkPackageDirty();
    if (!Blueprint.IsValid() || !PackageIdentity.IsValid() || !ParentIdentity.IsValid() || !PackageIdentity->IsDirty() || Blueprint->GetPathName() != ObjectPath || Blueprint->ParentClass != ParentIdentity.Get() || Blueprint->GetClass() != (bWidget ? UWidgetBlueprint::StaticClass() : UBlueprint::StaticClass()) || !Blueprint->GeneratedClass || Blueprint->GeneratedClass->GetClass() != (bWidget ? UWidgetBlueprintGeneratedClass::StaticClass() : UBlueprintGeneratedClass::StaticClass()) || (bWidget && (!CastChecked<UWidgetBlueprint>(Blueprint.Get())->WidgetTree || CastChecked<UWidgetBlueprint>(Blueprint.Get())->WidgetTree->RootWidget)) || FindObject<UObject>(nullptr, *ObjectPath) != Blueprint.Get())
    { Error = TEXT("creation_dirty_callback_changed_asset"); return false; }
    Out->SetStringField(TEXT("asset"), ObjectPath);
    return true;
}
