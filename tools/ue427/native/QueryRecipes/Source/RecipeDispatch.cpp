#include "RecipeDispatch.h"
#include "BridgeUtils.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "ViewContract.h"
#include "AssetResolver.h"
#include "DataInspection.h"
#include "PropertyInspection.h"
#include "ReflectedFields.h"
#include "Engine/DataTable.h"
#include "MaterialInspection.h"
#include "NiagaraInspection.h"
#include "BlueprintReport.h"
#include "BlueprintDefaults.h"
#include "WorldInspection.h"
#include "Engine/Blueprint.h"
#include "Editor.h"
#include "Misc/PackageName.h"
#include "UObject/GarbageCollection.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

namespace
{
FString ObjectPathForPackage(const FString& Asset)
{
    return Asset + TEXT(".") + FPackageName::GetShortName(Asset);
}

void DispatchNiagara(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetEnvelope(Contract, Request.View);
    ReflectedFields::EchoFieldSets(Request.FieldSets, Receipt.Get());
    if (!IsNiagaraAvailable())
    {
        Receipt.Fail(TEXT("niagara_unavailable"), TEXT("unsupported"));
        return;
    }
    FResolvedAsset Resolved = ResolveAsset(ObjectPathForPackage(Request.Asset), Request.bLoadIfNeeded);
    WriteResidency(Receipt.Get(), Resolved);
    if (!Resolved.ErrorCode.IsEmpty())
    {
        Receipt.Fail(Resolved.ErrorCode, TEXT("unsupported"));
        return;
    }
    bool bPartial = false;
    FString Error;
    if (InspectNiagaraAsset(Resolved, Request.NiagaraSections, Request.NiagaraObjectPaths, Request.FieldSets, Receipt.Get(), bPartial, Error))
    {
        Receipt.CompleteEnvelope(Contract, !bPartial);
        Receipt.SetStatus(TEXT("ok"));
    }
    else
    {
        Receipt.Fail(Error, TEXT("unsupported"));
    }
}

void DispatchMaterial(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetEnvelope(Contract, Request.View);
    ReflectedFields::EchoFieldSets(Request.FieldSets, Receipt.Get());
    FResolvedAsset Resolved = ResolveAsset(ObjectPathForPackage(Request.Asset), Request.bLoadIfNeeded);
    WriteResidency(Receipt.Get(), Resolved);
    if (!Resolved.ErrorCode.IsEmpty())
    {
        Receipt.Fail(Resolved.ErrorCode, TEXT("unsupported"));
        return;
    }
    bool bPartial = false;
    FString Error;
    if (InspectMaterialAsset(Resolved, Request.FieldSets, Receipt.Get(), bPartial, Error))
    {
        Receipt.CompleteEnvelope(Contract, !bPartial);
        Receipt.SetStatus(TEXT("ok"));
    }
    else
    {
        Receipt.Fail(Error, TEXT("unsupported"));
    }
}

void DispatchProperties(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetEnvelope(Contract, Request.View);
    if (Request.bLoadIfNeeded) { Receipt.Fail(TEXT("property_read_never_loads_assets")); return; }
    const FResolvedAsset Resolved = ResolveAsset(ObjectPathForPackage(Request.Asset), false);
    WriteResidency(Receipt.Get(), Resolved);
    if (!Resolved.ErrorCode.IsEmpty()) { Receipt.Fail(Resolved.ErrorCode, TEXT("unsupported")); return; }
    bool bComplete = false;
    FString Error;
    if (!InspectProperties(Request, Resolved, Receipt.Get(), bComplete, Error))
    { Receipt.Fail(Error, Error == TEXT("blueprint_compiling") || Error == TEXT("target_not_ready") ? TEXT("busy") : TEXT("unsupported")); return; }
    Receipt.CompleteEnvelope(Contract, bComplete);
    Receipt.SetStatus(TEXT("ok"));
}

void DispatchData(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    Receipt.SetEnvelope(Contract, Request.View);
    FResolvedAsset Resolved = ResolveAsset(ObjectPathForPackage(Request.Asset), Request.bLoadIfNeeded);
    WriteResidency(Receipt.Get(), Resolved);
    if (!Resolved.ErrorCode.IsEmpty())
    {
        Receipt.Fail(Resolved.ErrorCode, TEXT("unsupported"));
        return;
    }
    bool bPartial = false;
    FString Error;
    if (InspectDataAsset(Resolved, Request.PropertyNames, Request.RowNames, Receipt.Get(), bPartial, Error))
    {
        Receipt.CompleteEnvelope(Contract, true);
        Receipt.SetStatus(TEXT("ok"));
    }
    else
    {
        Receipt.Fail(Error, TEXT("unsupported"));
    }
}

void DispatchBlueprint(const FValidatedRequest& Request, const FViewContract& Contract, FReceiptBuilder& Receipt)
{
    const FString ObjectPathName = ObjectPathForPackage(Request.Asset);
    FResolvedAsset Resolved;
    Resolved.bLoadIfNeeded = Request.bLoadIfNeeded;
    UBlueprint* BP = FindObject<UBlueprint>(nullptr, *ObjectPathName);
    Resolved.bWasLoaded = BP != nullptr;
    Resolved.Asset = BP;
    if (!BP) Resolved.ErrorCode = Request.bLoadIfNeeded
        ? TEXT("asset_loading_disabled_pending_registry_synchronization") : TEXT("asset_not_loaded");
    WriteResidency(Receipt.Get(), Resolved);
    if (!Resolved.ErrorCode.IsEmpty())
    {
        Receipt.Fail(Resolved.ErrorCode);
        return;
    }
    if (BP->bBeingCompiled)
    {
        Receipt.Fail(TEXT("blueprint_compiling"), TEXT("busy"));
        return;
    }
    const TSharedRef<FJsonObject> Out = Receipt.Get();
    Out->SetStringField(TEXT("asset"), ObjectPath(BP));
    Out->SetStringField(TEXT("asset_class"), ObjectPath(BP->GetClass()));
    Out->SetNumberField(TEXT("blueprint_type"), static_cast<int32>(BP->BlueprintType));
    Out->SetStringField(TEXT("parent_class"), ObjectPath(BP->ParentClass));
    Out->SetBoolField(TEXT("dirty"), BP->GetOutermost()->IsDirty());
    Receipt.SetEnvelope(Contract, Request.View);
    FString Error;
    bool bPartial = false;
    const bool bOk = Request.View == TEXT("defaults")
        ? InspectBlueprintDefaults(BP, Receipt.Get(), Request.PropertyNames, Error)
        : BuildBlueprintReport(BP, Receipt.Get(), Request.View, Request.MemberNames, bPartial, Error);
    if (bOk)
    {
        Receipt.CompleteEnvelope(Contract, true);
        Receipt.SetStatus(TEXT("ok"));
    }
    else
    {
        Receipt.Fail(Error, TEXT("unsupported"));
    }
}
}
