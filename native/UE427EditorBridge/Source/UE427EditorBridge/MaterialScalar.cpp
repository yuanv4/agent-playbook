#include "MaterialScalar.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstanceConstant.h"
#include "Materials/MaterialExpressionScalarParameter.h"
#include "Materials/MaterialExpressionMaterialFunctionCall.h"
#include "Materials/MaterialExpressionMaterialAttributeLayers.h"
#include "Editor.h"
#include "Editor/Transactor.h"
#include "Editor/TransBuffer.h"
#include "UObject/Package.h"

namespace MaterialScalar
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool Usable(UObject* Object)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOuter() == Object->GetOutermost() && Object->GetOutermost() != GetTransientPackage();
}
}
TSharedPtr<FJsonObject> MaterialScalarJson(const FMaterialScalarObservation& Observation)
{
    auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("kind"), TEXT("scalar")); Json->SetStringField(TEXT("name"), Observation.Info.Name.ToString()); Json->SetStringField(TEXT("association"), Observation.Info.Association==GlobalParameter ? TEXT("global") : TEXT("layer")); Json->SetNumberField(TEXT("index"), Observation.Info.Index); Json->SetStringField(TEXT("base"), Observation.BasePath); Json->SetNumberField(TEXT("effective"), Observation.Effective == 0.f ? 0.0 : Observation.Effective);
    TArray<TSharedPtr<FJsonValue>> Sources, Levels;
    for (const FMaterialScalarSource& Source : Observation.Sources) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("guid"), Source.Guid.ToString(EGuidFormats::Digits).ToLower()); Item->SetStringField(TEXT("owner"),Source.Owner); Item->SetNumberField(TEXT("default"), Source.Default == 0.f ? 0.0 : Source.Default); Sources.Add(MakeShared<FJsonValueObject>(Item)); }
    for (const FMaterialScalarLevel& Level : Observation.Levels) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("path"), Level.Path); Item->SetBoolField(TEXT("local"), Level.bLocal); if (Level.bLocal) { Item->SetNumberField(TEXT("value"), Level.Local == 0.f ? 0.0 : Level.Local); Item->SetStringField(TEXT("guid"), Level.LocalGuid.ToString(EGuidFormats::Digits).ToLower()); } Levels.Add(MakeShared<FJsonValueObject>(Item)); }
    TArray<TSharedPtr<FJsonValue>> Functions; for (const FString& F:Observation.Functions) Functions.Add(MakeShared<FJsonValueString>(F)); Json->SetArrayField(TEXT("functions"),Functions);
    Json->SetArrayField(TEXT("sources"), Sources); Json->SetArrayField(TEXT("levels"), Levels); if (Observation.Info.Association==LayerParameter) { auto Layer=MakeShared<FJsonObject>(); Layer->SetStringField(TEXT("stack_name"),Observation.Layer.StackName); Layer->SetStringField(TEXT("stack_guid"),Observation.Layer.StackGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("resolved_guid"),Observation.Layer.ResolvedGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("layer_guid"),Observation.Layer.LayerGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("function"),Observation.Layer.FunctionPath); Layer->SetStringField(TEXT("function_state"),Observation.Layer.FunctionState.ToString(EGuidFormats::Digits).ToLower()); Layer->SetBoolField(TEXT("visible"),Observation.Layer.bVisible); Layer->SetNumberField(TEXT("link_state"),Observation.Layer.LinkState); TArray<TSharedPtr<FJsonValue>> Stack; for (const FString& Entry:Observation.Layer.StackState) Stack.Add(MakeShared<FJsonValueString>(Entry)); Layer->SetArrayField(TEXT("stack"),Stack); Json->SetObjectField(TEXT("layer"),Layer); }
    FString Text; TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Text); if (!FJsonSerializer::Serialize(Json, Writer) || FTCHARToUTF8(*Text).Length() > 2048) return nullptr;
    return Json;
}
bool ObserveMaterialScalar(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialScalarObservation& Out, FString& Error)
{
    Out = FMaterialScalarObservation(); Error.Reset();
    if (!MaterialScalar::Usable(Instance) || Instance->GetClass() != UMaterialInstanceConstant::StaticClass() || Info.Name == NAME_None || !((Info.Association == GlobalParameter && Info.Index == INDEX_NONE) || (Info.Association == LayerParameter && Info.Index >= 0 && Info.Index < 4))) return MaterialScalar::Fail(Error, TEXT("material_scalar_unsupported"));
    Out.Info = Info; TSet<const UObject*> Seen; UMaterialInterface* Current = Instance; UMaterial* Base = nullptr;
    for (int32 Depth = 0; Depth < 16; ++Depth) {
        if (!MaterialScalar::Usable(Current) || Seen.Contains(Current)) return MaterialScalar::Fail(Error, TEXT("material_parent_incomplete"));
        Seen.Add(Current);
        if (UMaterial* Material = Cast<UMaterial>(Current)) { if (Material->GetClass() != UMaterial::StaticClass()) return MaterialScalar::Fail(Error, TEXT("material_parent_unsupported")); Base = Material; break; }
        UMaterialInstanceConstant* Level = Cast<UMaterialInstanceConstant>(Current);
        if (!Level || Level->GetClass() != UMaterialInstanceConstant::StaticClass() || Level->ScalarParameterValues.Num() > 256) return MaterialScalar::Fail(Error, TEXT("material_parent_unsupported"));
        FMaterialScalarLevel Snapshot; Snapshot.Path = Level->GetPathName(); int32 Matches = 0;
        for (const FScalarParameterValue& Item : Level->ScalarParameterValues) if (Item.ParameterInfo == Info) { ++Matches; Snapshot.bLocal = true; Snapshot.Local = Item.ParameterValue; Snapshot.LocalGuid = Item.ExpressionGUID; }
        if (Snapshot.Path.Len() > 512 || Matches > 1 || (Snapshot.bLocal && !FMath::IsFinite(Snapshot.Local))) return MaterialScalar::Fail(Error, TEXT("material_local_ambiguous"));
        Out.Levels.Add(MoveTemp(Snapshot)); Current = Level->Parent;
    }
    if (!Base || Base->Expressions.Num() > 128) return MaterialScalar::Fail(Error, TEXT("material_parent_incomplete"));
    Out.BasePath = Base->GetPathName(); if (Out.BasePath.Len() > 512) return MaterialScalar::Fail(Error, TEXT("material_sources_incomplete"));
    TArray<UMaterialExpression*> Expressions; if (!MaterialExpressionSources(Instance,Base,Info,Expressions,Out.Layer,Error,Info.Association==GlobalParameter ? &Out.Functions : nullptr)) return false;
    for (UMaterialExpression* Expression : Expressions) {
        UMaterialExpressionScalarParameter* Scalar = Cast<UMaterialExpressionScalarParameter>(Expression);
        if (!Scalar || Scalar->ParameterName != Info.Name) continue;
        if (Scalar->GetClass() != UMaterialExpressionScalarParameter::StaticClass() || !Scalar->ExpressionGUID.IsValid() || !FMath::IsFinite(Scalar->DefaultValue) || Scalar->bUseCustomPrimitiveData) return MaterialScalar::Fail(Error, TEXT("material_sources_ambiguous"));
        for (const FMaterialScalarSource& Source : Out.Sources) if (Source.Guid == Scalar->ExpressionGUID) return MaterialScalar::Fail(Error, TEXT("material_sources_ambiguous"));
        Out.Sources.Add({ Scalar->ExpressionGUID, Scalar->GetOuter()->GetPathName(), Scalar->DefaultValue });
    }
    if (!Out.Sources.Num() || Out.Sources.Num()>64) return MaterialScalar::Fail(Error, TEXT("material_sources_incomplete"));
    Out.Sources.Sort([](const FMaterialScalarSource& A, const FMaterialScalarSource& B) { return A.Guid.ToString(EGuidFormats::Digits) < B.Guid.ToString(EGuidFormats::Digits); });
    TArray<FMaterialParameterInfo> Infos; TArray<FGuid> Guids; Instance->GetAllScalarParameterInfo(Infos, Guids);
    if (Infos.Num() > 256 || Infos.Num() != Guids.Num()) return MaterialScalar::Fail(Error, TEXT("material_sources_incomplete"));
    int32 Matches = 0; FGuid CachedGuid;
    for (int32 Index = 0; Index < Infos.Num(); ++Index) if (Infos[Index] == Info) { ++Matches; CachedGuid = Guids[Index]; }
    if (Matches != 1 || !Out.Sources.ContainsByPredicate([&](const FMaterialScalarSource& Source) { return Source.Guid == CachedGuid; }) || !Instance->GetScalarParameterValue(Info, Out.Effective) || !FMath::IsFinite(Out.Effective)) return MaterialScalar::Fail(Error, TEXT("material_parameter_unreadable"));
    if (!MaterialScalarJson(Out).IsValid()) return MaterialScalar::Fail(Error, TEXT("material_observation_budget"));
    return true;
}
bool ApplyMaterialScalar(UMaterialInstanceConstant* Instance, const FMaterialScalarObservation& Expected, float Value, const FGuid& TransactionId, FMaterialScalarEffects& Effects, FString& Error)
{
    Effects = FMaterialScalarEffects(); Error.Reset();
    if (!FMath::IsFinite(Value) || !GEditor || !GEditor->Trans || !TransactionId.IsValid()) return MaterialScalar::Fail(Error, TEXT("material_context_unavailable"));
    TWeakObjectPtr<UMaterialInstanceConstant> Target(Instance); TWeakObjectPtr<UPackage> Package(Instance ? Instance->GetOutermost() : nullptr); TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); const FString Path = Instance ? Instance->GetPathName() : FString();
    const auto Active = [&]() { return IsInGameThread() && !IsGarbageCollecting() && !GIsSavingPackage && !IsLoading() && !IsAsyncLoading() && GEditor && !GEditor->PlayWorld && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GEditor->IsTransactionActive() && Cast<UTransBuffer>(Transactor.Get()) && Cast<UTransBuffer>(Transactor.Get())->ActiveCount == 1 && GUndo->GetContext().TransactionId == TransactionId; };
    const auto Check = [&](const FMaterialScalarObservation& Wanted) { FMaterialScalarObservation Actual; FString Ignored; return Active() && Target.IsValid() && Package.IsValid() && Target->GetOuter() == Package.Get() && Target->GetPathName() == Path && FindObject<UObject>(nullptr,*Path) == Target.Get() && ObserveMaterialScalar(Target.Get(), Expected.Info, Actual, Ignored) && Actual == Wanted; };
    if (!Check(Expected)) return MaterialScalar::Fail(Error, TEXT("material_expected_mismatch"));
    FMaterialScalarObservation Desired = Expected; Desired.Levels[0].bLocal = true; Desired.Levels[0].Local = Value; if (!Expected.Levels[0].bLocal) Desired.Levels[0].LocalGuid.Invalidate(); Desired.Effective = Value;
    if (!MaterialScalarJson(Desired).IsValid()) return MaterialScalar::Fail(Error, TEXT("material_observation_budget"));
    Effects.bModify = true; if (!Target->Modify() || !Check(Expected)) return MaterialScalar::Fail(Error, TEXT("material_context_changed"));
    Effects.bPre = true; Target->PreEditChange(nullptr);
    if (!Check(Expected)) { if (Target.IsValid()) { Target->PostEditChange(); Effects.bPost = true; } return MaterialScalar::Fail(Error, TEXT("material_context_changed")); }
    Effects.bWrite = true; Target->SetScalarParameterValueEditorOnly(Expected.Info, Value);
    if (!Active() || !Target.IsValid()) return MaterialScalar::Fail(Error, TEXT("material_context_changed"));
    Target->PostEditChange(); Effects.bPost = true;
    FMaterialScalarObservation Actual; FString Ignored;
    if (!Active() || !Target.IsValid() || !Package.IsValid() || Target->GetOuter() != Package.Get() || Target->GetPathName() != Path || FindObject<UObject>(nullptr,*Path) != Target.Get() || !ObserveMaterialScalar(Target.Get(), Expected.Info, Actual, Ignored) || !(Actual == Desired)) return MaterialScalar::Fail(Error, TEXT("material_postcondition_mismatch"));
    return true;
}
