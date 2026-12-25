#include "MaterialStatic.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstanceConstant.h"
#include "Materials/MaterialExpressionStaticSwitchParameter.h"
#include "StaticParameterSet.h"
#include "Materials/MaterialExpressionMaterialFunctionCall.h"
#include "Materials/MaterialExpressionMaterialAttributeLayers.h"
#include "Editor.h"
#include "Editor/Transactor.h"
#include "Editor/TransBuffer.h"
#include "UObject/Package.h"

namespace MaterialStatic
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool Usable(UObject* Object)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOuter() == Object->GetOutermost() && Object->GetOutermost() != GetTransientPackage();
}
}
TSharedPtr<FJsonObject> MaterialStaticJson(const FMaterialStaticObservation& Observation)
{
    auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("kind"), TEXT("static_switch")); Json->SetStringField(TEXT("name"), Observation.Info.Name.ToString()); Json->SetStringField(TEXT("association"), TEXT("global")); Json->SetNumberField(TEXT("index"), INDEX_NONE); Json->SetStringField(TEXT("base"), Observation.BasePath); Json->SetStringField(TEXT("resolved_guid"), Observation.ResolvedGuid.ToString(EGuidFormats::Digits).ToLower()); Json->SetStringField(TEXT("effective_guid"), Observation.EffectiveGuid.ToString(EGuidFormats::Digits).ToLower()); Json->SetBoolField(TEXT("effective"), Observation.Effective);
    TArray<TSharedPtr<FJsonValue>> Sources, Levels;
    for (const FMaterialStaticSource& Source : Observation.Sources) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("guid"), Source.Guid.ToString(EGuidFormats::Digits).ToLower()); Item->SetBoolField(TEXT("default"), Source.Default); Sources.Add(MakeShared<FJsonValueObject>(Item)); }
    for (const FMaterialStaticLevel& Level : Observation.Levels) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("path"), Level.Path); Item->SetBoolField(TEXT("local"), Level.bLocal); if (Level.bLocal) { Item->SetBoolField(TEXT("value"), Level.Local); Item->SetStringField(TEXT("guid"), Level.LocalGuid.ToString(EGuidFormats::Digits).ToLower()); } Levels.Add(MakeShared<FJsonValueObject>(Item)); }
    Json->SetArrayField(TEXT("sources"), Sources); Json->SetArrayField(TEXT("levels"), Levels);
    TArray<TSharedPtr<FJsonValue>> Preserved; for (const FMaterialStaticOther& Entry : Observation.Preserved) { auto Item=MakeShared<FJsonObject>(); Item->SetStringField(TEXT("name"),Entry.Info.Name.ToString()); Item->SetNumberField(TEXT("association"),Entry.Info.Association); Item->SetNumberField(TEXT("index"),Entry.Info.Index); Item->SetStringField(TEXT("guid"),Entry.Guid.ToString(EGuidFormats::Digits).ToLower()); Item->SetBoolField(TEXT("override"),Entry.bOverride); Item->SetBoolField(TEXT("value"),Entry.Value); Preserved.Add(MakeShared<FJsonValueObject>(Item)); } Json->SetArrayField(TEXT("preserved_switches"),Preserved);
    FString Text; TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Text); if (!FJsonSerializer::Serialize(Json, Writer) || FTCHARToUTF8(*Text).Length() > 2048) return nullptr;
    return Json;
}
bool ObserveMaterialStatic(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialStaticObservation& Out, FString& Error)
{
    Out = FMaterialStaticObservation(); Error.Reset();
    if (!MaterialStatic::Usable(Instance) || Instance->GetClass() != UMaterialInstanceConstant::StaticClass() || Info.Name == NAME_None || Info.Association != GlobalParameter || Info.Index != INDEX_NONE) return MaterialStatic::Fail(Error, TEXT("material_static_switch_unsupported"));
    Out.Info = Info; TSet<const UObject*> Seen; UMaterialInterface* Current = Instance; UMaterial* Base = nullptr;
    for (int32 Depth = 0; Depth < 16; ++Depth) {
        if (!MaterialStatic::Usable(Current) || Seen.Contains(Current)) return MaterialStatic::Fail(Error, TEXT("material_parent_incomplete"));
        Seen.Add(Current);
        if (UMaterial* Material = Cast<UMaterial>(Current)) { if (Material->GetClass() != UMaterial::StaticClass()) return MaterialStatic::Fail(Error, TEXT("material_parent_unsupported")); Base = Material; break; }
        UMaterialInstanceConstant* Level = Cast<UMaterialInstanceConstant>(Current);
        if (!Level || Level->GetClass() != UMaterialInstanceConstant::StaticClass()) return MaterialStatic::Fail(Error, TEXT("material_parent_unsupported"));
        const FStaticParameterSet& Set = Level->GetStaticParameters(); if (Set.MaterialLayersParameters.Num() || Set.StaticSwitchParameters.Num()>64 || (Depth==0 && (Set.StaticComponentMaskParameters.Num() || Set.TerrainLayerWeightParameters.Num()))) return MaterialStatic::Fail(Error, TEXT("material_static_state_unsupported"));
        if (Depth==0) { for (int32 I=0; I<Set.StaticSwitchParameters.Num(); ++I) { const FStaticSwitchParameter& Other=Set.StaticSwitchParameters[I]; if (!Other.bOverride || Other.ParameterInfo.Name==NAME_None) return MaterialStatic::Fail(Error,TEXT("material_static_state_unsupported")); for (int32 J=0; J<I; ++J) if (Set.StaticSwitchParameters[J].ParameterInfo==Other.ParameterInfo) return MaterialStatic::Fail(Error,TEXT("material_static_state_unsupported")); if (!(Other.ParameterInfo==Info)) Out.Preserved.Add({Other.ParameterInfo,Other.ExpressionGUID,Other.bOverride,Other.Value}); } }
        FMaterialStaticLevel Snapshot; Snapshot.Path = Level->GetPathName(); int32 Matches = 0;
        for (const FStaticSwitchParameter& Item : Level->GetStaticParameters().StaticSwitchParameters) if (Item.ParameterInfo == Info) { ++Matches; Snapshot.bLocal = true; Snapshot.Local = Item.Value; Snapshot.LocalGuid = Item.ExpressionGUID; }
        if (Snapshot.Path.Len() > 512 || Matches > 1) return MaterialStatic::Fail(Error, TEXT("material_local_ambiguous"));
        Out.Levels.Add(MoveTemp(Snapshot)); Current = Level->Parent;
    }
    if (!Base || Base->Expressions.Num() > 128) return MaterialStatic::Fail(Error, TEXT("material_parent_incomplete"));
    Out.BasePath = Base->GetPathName(); if (Out.BasePath.Len() > 512) return MaterialStatic::Fail(Error, TEXT("material_sources_incomplete"));
    for (UMaterialExpression* Expression : Base->Expressions) {
        if (!IsValid(Expression) || Expression->GetOuter() != Base || Expression->GetClass()->GetOutermost() != UMaterialExpression::StaticClass()->GetOutermost() || Expression->IsA<UMaterialExpressionMaterialFunctionCall>() || Expression->IsA<UMaterialExpressionMaterialAttributeLayers>()) return MaterialStatic::Fail(Error, TEXT("material_sources_incomplete"));
        UMaterialExpressionStaticSwitchParameter* Static = Cast<UMaterialExpressionStaticSwitchParameter>(Expression);
        if (!Static || Static->ParameterName != Info.Name) continue;
        if (Static->GetClass() != UMaterialExpressionStaticSwitchParameter::StaticClass() || !Static->ExpressionGUID.IsValid()) return MaterialStatic::Fail(Error, TEXT("material_sources_ambiguous"));
        for (const FMaterialStaticSource& Source : Out.Sources) if (Source.Guid == Static->ExpressionGUID) return MaterialStatic::Fail(Error, TEXT("material_sources_ambiguous"));
        Out.Sources.Add({ Static->ExpressionGUID, Static->DefaultValue != 0 });
    }
    if (!Out.Sources.Num() || Out.Sources.Num()>64) return MaterialStatic::Fail(Error, TEXT("material_sources_incomplete"));
    Out.Sources.Sort([](const FMaterialStaticSource& A, const FMaterialStaticSource& B) { return A.Guid.ToString(EGuidFormats::Digits) < B.Guid.ToString(EGuidFormats::Digits); });
    TArray<FMaterialParameterInfo> Infos; TArray<FGuid> Guids; Instance->GetAllStaticSwitchParameterInfo(Infos, Guids);
    if (Infos.Num() > 256 || Infos.Num() != Guids.Num()) return MaterialStatic::Fail(Error, TEXT("material_sources_incomplete"));
    int32 Matches = 0; FGuid CachedGuid;
    for (int32 Index = 0; Index < Infos.Num(); ++Index) if (Infos[Index] == Info) { ++Matches; CachedGuid = Guids[Index]; }
    if (Matches != 1 || !Out.Sources.ContainsByPredicate([&](const FMaterialStaticSource& Source) { return Source.Guid == CachedGuid; }) || !Instance->GetStaticSwitchParameterValue(Info, Out.Effective, Out.EffectiveGuid)) return MaterialStatic::Fail(Error, TEXT("material_parameter_unreadable"));
    Out.ResolvedGuid=CachedGuid;
    if (!MaterialStaticJson(Out).IsValid()) return MaterialStatic::Fail(Error, TEXT("material_observation_budget"));
    return true;
}
bool ApplyMaterialStatic(UMaterialInstanceConstant* Instance, const FMaterialStaticObservation& Expected, bool Value, const FGuid& TransactionId, FMaterialStaticEffects& Effects, FString& Error)
{
    Effects = FMaterialStaticEffects(); Error.Reset();
    if (!GEditor || !GEditor->Trans || !TransactionId.IsValid()) return MaterialStatic::Fail(Error, TEXT("material_context_unavailable"));
    TWeakObjectPtr<UMaterialInstanceConstant> Target(Instance); TWeakObjectPtr<UPackage> Package(Instance ? Instance->GetOutermost() : nullptr); TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); const FString Path = Instance ? Instance->GetPathName() : FString();
    const auto Active = [&]() { return IsInGameThread() && !IsGarbageCollecting() && !GIsSavingPackage && !IsLoading() && !IsAsyncLoading() && GEditor && !GEditor->PlayWorld && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GEditor->IsTransactionActive() && Cast<UTransBuffer>(Transactor.Get()) && Cast<UTransBuffer>(Transactor.Get())->ActiveCount == 1 && GUndo->GetContext().TransactionId == TransactionId; };
    const auto Check = [&](const FMaterialStaticObservation& Wanted) { FMaterialStaticObservation Actual; FString Ignored; return Active() && Target.IsValid() && Package.IsValid() && Target->GetOuter() == Package.Get() && Target->GetPathName() == Path && FindObject<UObject>(nullptr,*Path) == Target.Get() && ObserveMaterialStatic(Target.Get(), Expected.Info, Actual, Ignored) && Actual == Wanted; };
    if (!Check(Expected)) return MaterialStatic::Fail(Error, TEXT("material_expected_mismatch"));
    FMaterialStaticObservation Desired = Expected; Desired.Levels[0].bLocal = true; Desired.Levels[0].Local = Value; if (!Expected.Levels[0].bLocal) Desired.Levels[0].LocalGuid=Expected.ResolvedGuid; Desired.Effective = Value; Desired.EffectiveGuid=Desired.Levels[0].LocalGuid;
    if (!MaterialStaticJson(Desired).IsValid()) return MaterialStatic::Fail(Error, TEXT("material_observation_budget"));
    Effects.bModify = true; if (!Target->Modify() || !Check(Expected)) return MaterialStatic::Fail(Error, TEXT("material_context_changed"));
    Effects.bPre = true; Target->PreEditChange(nullptr);
    if (!Check(Expected)) { if (Target.IsValid()) { Target->PostEditChange(); Effects.bPost = true; } return MaterialStatic::Fail(Error, TEXT("material_context_changed")); }
    FStaticParameterSet Set=Target->GetStaticParameters(); FStaticSwitchParameter* Found=Set.StaticSwitchParameters.FindByPredicate([&](const FStaticSwitchParameter& P){ return P.ParameterInfo==Expected.Info; }); if (Found) Found->Value=Value; else Set.StaticSwitchParameters.Add(FStaticSwitchParameter(Expected.Info,Value,true,Expected.ResolvedGuid));
    Effects.bWrite = true; Target->UpdateStaticPermutation(Set);
    if (!Active() || !Target.IsValid()) return MaterialStatic::Fail(Error, TEXT("material_context_changed"));
    Target->PostEditChange(); Effects.bPost = true;
    FMaterialStaticObservation Actual; FString Ignored;
    if (!Active() || !Target.IsValid() || !Package.IsValid() || Target->GetOuter() != Package.Get() || Target->GetPathName() != Path || FindObject<UObject>(nullptr,*Path) != Target.Get() || !ObserveMaterialStatic(Target.Get(), Expected.Info, Actual, Ignored) || !(Actual == Desired)) return MaterialStatic::Fail(Error, TEXT("material_postcondition_mismatch"));
    return true;
}
