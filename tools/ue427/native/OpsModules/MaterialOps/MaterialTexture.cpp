#include "MaterialTexture.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstanceConstant.h"
#include "Materials/MaterialExpressionTextureSampleParameter2D.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialExpressionMaterialFunctionCall.h"
#include "Materials/MaterialExpressionMaterialAttributeLayers.h"
#include "Editor.h"
#include "Editor/Transactor.h"
#include "Editor/TransBuffer.h"
#include "UObject/Package.h"

namespace MaterialTexture
{
bool TextureUsable(UTexture* T) { return IsValid(T) && T->GetClass()==UTexture2D::StaticClass() && !T->IsUnreachable() && !T->HasAnyFlags(RF_ClassDefaultObject|RF_ArchetypeObject|RF_Transient|RF_BeginDestroyed|RF_FinishDestroyed|RF_NeedLoad|RF_NeedPostLoad) && T->GetOuter()==T->GetOutermost() && T->GetOutermost()!=GetTransientPackage(); }
FString Path(UTexture* T) { return TextureUsable(T) ? T->GetPathName() : FString(); }
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }
bool Usable(UObject* Object)
{
    return IsValid(Object) && !Object->IsUnreachable() && !Object->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject | RF_Transient | RF_BeginDestroyed | RF_FinishDestroyed | RF_NeedLoad | RF_NeedPostLoad) && Object->GetOuter() == Object->GetOutermost() && Object->GetOutermost() != GetTransientPackage();
}
}
TSharedPtr<FJsonObject> MaterialTextureJson(const FMaterialTextureObservation& Observation)
{
    auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("kind"), TEXT("texture")); Json->SetStringField(TEXT("name"), Observation.Info.Name.ToString()); Json->SetStringField(TEXT("association"), Observation.Info.Association==GlobalParameter ? TEXT("global") : TEXT("layer")); Json->SetNumberField(TEXT("index"), Observation.Info.Index); Json->SetStringField(TEXT("base"), Observation.BasePath); Json->SetStringField(TEXT("effective"), Observation.Effective);
    TArray<TSharedPtr<FJsonValue>> Sources, Levels;
    for (const FMaterialTextureSource& Source : Observation.Sources) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("guid"), Source.Guid.ToString(EGuidFormats::Digits).ToLower()); Item->SetStringField(TEXT("default"), Source.Default); Item->SetNumberField(TEXT("sampler"),Source.Sampler); Sources.Add(MakeShared<FJsonValueObject>(Item)); }
    for (const FMaterialTextureLevel& Level : Observation.Levels) { auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("path"), Level.Path); Item->SetBoolField(TEXT("local"), Level.bLocal); if (Level.bLocal) { Item->SetStringField(TEXT("value"), Level.Local); Item->SetStringField(TEXT("guid"), Level.LocalGuid.ToString(EGuidFormats::Digits).ToLower()); } Levels.Add(MakeShared<FJsonValueObject>(Item)); }
    Json->SetArrayField(TEXT("sources"), Sources); Json->SetArrayField(TEXT("levels"), Levels); if (Observation.Info.Association==LayerParameter) { auto Layer=MakeShared<FJsonObject>(); Layer->SetStringField(TEXT("stack_name"),Observation.Layer.StackName); Layer->SetStringField(TEXT("stack_guid"),Observation.Layer.StackGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("resolved_guid"),Observation.Layer.ResolvedGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("layer_guid"),Observation.Layer.LayerGuid.ToString(EGuidFormats::Digits).ToLower()); Layer->SetStringField(TEXT("function"),Observation.Layer.FunctionPath); Layer->SetStringField(TEXT("function_state"),Observation.Layer.FunctionState.ToString(EGuidFormats::Digits).ToLower()); Layer->SetBoolField(TEXT("visible"),Observation.Layer.bVisible); Layer->SetNumberField(TEXT("link_state"),Observation.Layer.LinkState); TArray<TSharedPtr<FJsonValue>> Stack; for (const FString& Entry:Observation.Layer.StackState) Stack.Add(MakeShared<FJsonValueString>(Entry)); Layer->SetArrayField(TEXT("stack"),Stack); Json->SetObjectField(TEXT("layer"),Layer); }
    FString Text; TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Text); if (!FJsonSerializer::Serialize(Json, Writer) || FTCHARToUTF8(*Text).Length() > 2048) return nullptr;
    return Json;
}
bool ObserveMaterialTexture(UMaterialInstanceConstant* Instance, const FMaterialParameterInfo& Info, FMaterialTextureObservation& Out, FString& Error)
{
    Out = FMaterialTextureObservation(); Error.Reset();
    if (!MaterialTexture::Usable(Instance) || Instance->GetClass() != UMaterialInstanceConstant::StaticClass() || Info.Name == NAME_None || !((Info.Association == GlobalParameter && Info.Index == INDEX_NONE) || (Info.Association == LayerParameter && Info.Index >= 0 && Info.Index < 4))) return MaterialTexture::Fail(Error, TEXT("material_texture_unsupported"));
    Out.Info = Info; TSet<const UObject*> Seen; UMaterialInterface* Current = Instance; UMaterial* Base = nullptr;
    for (int32 Depth = 0; Depth < 16; ++Depth) {
        if (!MaterialTexture::Usable(Current) || Seen.Contains(Current)) return MaterialTexture::Fail(Error, TEXT("material_parent_incomplete"));
        Seen.Add(Current);
        if (UMaterial* Material = Cast<UMaterial>(Current)) { if (Material->GetClass() != UMaterial::StaticClass()) return MaterialTexture::Fail(Error, TEXT("material_parent_unsupported")); Base = Material; break; }
        UMaterialInstanceConstant* Level = Cast<UMaterialInstanceConstant>(Current);
        if (!Level || Level->GetClass() != UMaterialInstanceConstant::StaticClass() || Level->TextureParameterValues.Num() > 256) return MaterialTexture::Fail(Error, TEXT("material_parent_unsupported"));
        FMaterialTextureLevel Snapshot; Snapshot.Path = Level->GetPathName(); int32 Matches = 0;
        for (const FTextureParameterValue& Item : Level->TextureParameterValues) if (Item.ParameterInfo == Info) { ++Matches; Snapshot.bLocal = true; Snapshot.Local = MaterialTexture::Path(Item.ParameterValue); Snapshot.LocalGuid = Item.ExpressionGUID; }
        if (Snapshot.Path.Len() > 512 || Matches > 1 || (Snapshot.bLocal && Snapshot.Local.IsEmpty())) return MaterialTexture::Fail(Error, TEXT("material_local_ambiguous"));
        Out.Levels.Add(MoveTemp(Snapshot)); Current = Level->Parent;
    }
    if (!Base || Base->Expressions.Num() > 128) return MaterialTexture::Fail(Error, TEXT("material_parent_incomplete"));
    Out.BasePath = Base->GetPathName(); if (Out.BasePath.Len() > 512) return MaterialTexture::Fail(Error, TEXT("material_sources_incomplete"));
    TArray<UMaterialExpression*> Expressions; if (!MaterialExpressionSources(Instance,Base,Info,Expressions,Out.Layer,Error)) return false;
    for (UMaterialExpression* Expression : Expressions) {
        UMaterialExpressionTextureSampleParameter2D* Texture = Cast<UMaterialExpressionTextureSampleParameter2D>(Expression);
        if (!Texture || Texture->ParameterName != Info.Name) continue;
        if (Texture->GetClass() != UMaterialExpressionTextureSampleParameter2D::StaticClass() || !Texture->ExpressionGUID.IsValid() || !MaterialTexture::TextureUsable(Texture->Texture)) return MaterialTexture::Fail(Error, TEXT("material_sources_ambiguous"));
        for (const FMaterialTextureSource& Source : Out.Sources) if (Source.Guid == Texture->ExpressionGUID) return MaterialTexture::Fail(Error, TEXT("material_sources_ambiguous"));
        Out.Sources.Add({ Texture->ExpressionGUID, MaterialTexture::Path(Texture->Texture), (int32)Texture->SamplerType });
    }
    if (!Out.Sources.Num() || Out.Sources.Num()>64) return MaterialTexture::Fail(Error, TEXT("material_sources_incomplete"));
    Out.Sources.Sort([](const FMaterialTextureSource& A, const FMaterialTextureSource& B) { return A.Guid.ToString(EGuidFormats::Digits) < B.Guid.ToString(EGuidFormats::Digits); });
    TArray<FMaterialParameterInfo> Infos; TArray<FGuid> Guids; Instance->GetAllTextureParameterInfo(Infos, Guids);
    if (Infos.Num() > 256 || Infos.Num() != Guids.Num()) return MaterialTexture::Fail(Error, TEXT("material_sources_incomplete"));
    int32 Matches = 0; FGuid CachedGuid;
    for (int32 Index = 0; Index < Infos.Num(); ++Index) if (Infos[Index] == Info) { ++Matches; CachedGuid = Guids[Index]; }
    UTexture* Effective=nullptr;
    if (Matches != 1 || !Out.Sources.ContainsByPredicate([&](const FMaterialTextureSource& Source) { return Source.Guid == CachedGuid; }) || !Instance->GetTextureParameterValue(Info, Effective) || !MaterialTexture::TextureUsable(Effective)) return MaterialTexture::Fail(Error, TEXT("material_parameter_unreadable"));
    Out.Effective=MaterialTexture::Path(Effective);
    if (!MaterialTextureJson(Out).IsValid()) return MaterialTexture::Fail(Error, TEXT("material_observation_budget"));
    return true;
}
bool ApplyMaterialTexture(UMaterialInstanceConstant* Instance, const FMaterialTextureObservation& Expected, UTexture2D* Value, const FGuid& TransactionId, FMaterialTextureEffects& Effects, FString& Error)
{
    Effects = FMaterialTextureEffects(); Error.Reset();
    if (!MaterialTexture::TextureUsable(Value) || !GEditor || !GEditor->Trans || !TransactionId.IsValid()) return MaterialTexture::Fail(Error, TEXT("material_context_unavailable"));
    TWeakObjectPtr<UMaterialInstanceConstant> Target(Instance); TWeakObjectPtr<UPackage> Package(Instance ? Instance->GetOutermost() : nullptr); TWeakObjectPtr<UTransactor> Transactor(GEditor->Trans); const FString Path = Instance ? Instance->GetPathName() : FString();
    const auto Active = [&]() { return IsInGameThread() && !IsGarbageCollecting() && !GIsSavingPackage && !IsLoading() && !IsAsyncLoading() && GEditor && !GEditor->PlayWorld && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GEditor->IsTransactionActive() && Cast<UTransBuffer>(Transactor.Get()) && Cast<UTransBuffer>(Transactor.Get())->ActiveCount == 1 && GUndo->GetContext().TransactionId == TransactionId; };
    const auto Check = [&](const FMaterialTextureObservation& Wanted) { FMaterialTextureObservation Actual; FString Ignored; return Active() && Target.IsValid() && Package.IsValid() && Target->GetOuter() == Package.Get() && Target->GetPathName() == Path && FindObject<UObject>(nullptr,*Path) == Target.Get() && ObserveMaterialTexture(Target.Get(), Expected.Info, Actual, Ignored) && Actual == Wanted; };
    TWeakObjectPtr<UTexture2D> DesiredTexture(Value); const FString DesiredPath=Value->GetPathName();
    const auto Compatible=[&]() { if (!DesiredTexture.IsValid() || !MaterialTexture::TextureUsable(DesiredTexture.Get()) || DesiredTexture->GetPathName()!=DesiredPath || FindObject<UObject>(nullptr,*DesiredPath)!=DesiredTexture.Get()) return false; UMaterial* Base=FindObject<UMaterial>(nullptr,*Expected.BasePath); TArray<UMaterialExpression*> Expressions; FMaterialLayerIdentity Layer; FString Ignored; if (!Base || !Target.IsValid() || !MaterialExpressionSources(Target.Get(),Base,Expected.Info,Expressions,Layer,Ignored) || !(Layer==Expected.Layer)) return false; for (UMaterialExpression* E:Expressions) { auto* P=Cast<UMaterialExpressionTextureSampleParameter2D>(E); if (P && P->ParameterName==Expected.Info.Name) { FString Message; if (P->GetClass()!=UMaterialExpressionTextureSampleParameter2D::StaticClass() || !P->TextureIsValid(DesiredTexture.Get(),Message)) return false; } } return true; };
    if (!Check(Expected)) return MaterialTexture::Fail(Error, TEXT("material_expected_mismatch"));
    if (!Compatible() || !Check(Expected)) return MaterialTexture::Fail(Error,TEXT("material_texture_incompatible"));
    FMaterialTextureObservation Desired = Expected; Desired.Levels[0].bLocal = true; Desired.Levels[0].Local = MaterialTexture::Path(Value); if (!Expected.Levels[0].bLocal) Desired.Levels[0].LocalGuid.Invalidate(); Desired.Effective = MaterialTexture::Path(Value);
    if (!MaterialTextureJson(Desired).IsValid()) return MaterialTexture::Fail(Error, TEXT("material_observation_budget"));
    Effects.bModify = true; if (!Target->Modify() || !Check(Expected)) return MaterialTexture::Fail(Error, TEXT("material_context_changed"));
    Effects.bPre = true; Target->PreEditChange(nullptr);
    if (!Check(Expected)) { if (Target.IsValid()) { Target->PostEditChange(); Effects.bPost = true; } return MaterialTexture::Fail(Error, TEXT("material_context_changed")); }
    if (!Compatible() || !Check(Expected)) { if (Target.IsValid()) { Target->PostEditChange(); Effects.bPost=true; } return MaterialTexture::Fail(Error,TEXT("material_context_changed")); }
    Effects.bWrite = true; Target->SetTextureParameterValueEditorOnly(Expected.Info, DesiredTexture.Get());
    if (!Active() || !Target.IsValid()) return MaterialTexture::Fail(Error, TEXT("material_context_changed"));
    Target->PostEditChange(); Effects.bPost = true;
    FMaterialTextureObservation Actual; FString Ignored;
    if (!Active() || !Target.IsValid() || !Package.IsValid() || Target->GetOuter() != Package.Get() || Target->GetPathName() != Path || FindObject<UObject>(nullptr,*Path) != Target.Get() || !ObserveMaterialTexture(Target.Get(), Expected.Info, Actual, Ignored) || !(Actual == Desired)) return MaterialTexture::Fail(Error, TEXT("material_postcondition_mismatch"));
    return true;
}
