#include "BlueprintDiscovery.h"
#include "BlueprintAssetResolver.h"
#include "BlueprintStructure.h"
#include "BlueprintBatchInternal.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Engine/Blueprint.h"
#include "Misc/PackageName.h"
#include "UObject/UnrealType.h"

bool DiscoverBlueprintGraph(const FString& AssetPath, const FBatchSelector& GraphSelector, const FString& OwnerPath, const FString& Query, int32 Limit, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    using namespace BlueprintBatchImplementation;
    const FString ObjectPath = AssetPath + TEXT(".") + FPackageName::GetShortName(AssetPath);
    const FBlueprintAssetResolution Target = ResolveBlueprintAsset(ObjectPath, EBlueprintAssetKind::BlueprintOrWidget);
    Out->SetStringField(TEXT("asset"), ObjectPath); Out->SetBoolField(TEXT("target_was_resident"), Target.bWasResident); Out->SetBoolField(TEXT("target_load_attempted"), Target.bLoadAttempted); Out->SetBoolField(TEXT("target_loaded_by_request"), Target.bTargetReturnedByLoad); Out->SetBoolField(TEXT("dependency_load_side_effects_possible"), true); Out->SetBoolField(TEXT("saved"), false);
    FBatchContext Context; Context.AssetPath = ObjectPath; Context.Original = Cast<UBlueprint>(Target.Object.Get());
    UBlueprint* BP = Context.Blueprint(); if (!BP) { Error = Target.Error.IsEmpty() ? TEXT("blueprint_unavailable") : Target.Error; return false; }
    UEdGraph* Selected = Graph(Context, GraphSelector); if (!Selected || !Selected->GraphGuid.IsValid()) { Error = TEXT("graph_not_unique_or_missing"); return false; }
    FBatchSelector SelectedGuid; SelectedGuid.Kind = FBatchSelector::EKind::Guid; SelectedGuid.Value = Selected->GraphGuid.ToString();
    if (Graph(Context, SelectedGuid) != Selected) { Error = TEXT("graph_not_unique_or_missing"); return false; }
    TWeakObjectPtr<UEdGraph> G(Selected); const FGuid GraphGuid = Selected->GraphGuid; const FString GraphName = Selected->GetName(); Selected = nullptr; BP = nullptr;
    FBlueprintAssetResolution Owner; TWeakObjectPtr<UClass> Class;
    if (OwnerPath.IsEmpty()) { BP = Context.Blueprint(); if (BP) Class = BP->SkeletonGeneratedClass.Get(); }
    else { Owner = ResolveBlueprintAsset(OwnerPath, EBlueprintAssetKind::Class); Class = Cast<UClass>(Owner.Object.Get()); }
    Out->SetBoolField(TEXT("owner_load_attempted"), Owner.bLoadAttempted); Out->SetBoolField(TEXT("owner_loaded_by_request"), Owner.bTargetReturnedByLoad);
    BP = Context.Blueprint();
    if (!BP || !BP->SkeletonGeneratedClass || !Class.IsValid() || !GraphStable(Context, GraphSelector, G, GraphGuid, GraphName)) { Error = Owner.Error.IsEmpty() ? TEXT("discovery_context_changed") : Owner.Error; return false; }
    const TWeakObjectPtr<UClass> Skeleton(BP->SkeletonGeneratedClass.Get()); BP = nullptr;
    TArray<TSharedPtr<FJsonValue>> Items; bool Truncated = false, ScanTruncated = false, DetailTruncated = false; int32 Scanned = 0;
    auto Add = [&](const TSharedRef<FJsonObject>& Item) { if (Items.Num() >= Limit) { Truncated = true; return false; } Items.Add(MakeShared<FJsonValueObject>(Item)); return true; };
    auto Matches = [&](const FString& Name) { return Query.IsEmpty() || Name.Contains(Query, ESearchCase::IgnoreCase); };
    if (OwnerPath.IsEmpty())
    {
        BP = Context.Blueprint();
        for (const FBPVariableDescription& V : BP->NewVariables) if (Matches(V.VarName.ToString()))
        {
            FBatchSelector ByGuid; ByGuid.Kind = FBatchSelector::EKind::Guid; ByGuid.Value = V.VarGuid.ToString();
            if (!V.VarGuid.IsValid() || Variable(Context, ByGuid) != &V) { DetailTruncated = true; continue; }
            auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("kind"), TEXT("get_variable")); Item->SetStringField(TEXT("name"), V.VarName.ToString());
            auto Ref = MakeShared<FJsonObject>(); Ref->SetStringField(TEXT("guid"), V.VarGuid.ToString()); Item->SetObjectField(TEXT("variable"), Ref);
            if (!Add(Item)) break;
        }
    }
    TArray<TWeakObjectPtr<UFunction>> Candidates, PublishedFunctions;
    if (!Truncated && Class.IsValid()) for (TFieldIterator<UFunction> It(Class.Get(), EFieldIteratorFlags::IncludeSuper); It; ++It)
    {
        if (++Scanned > 4096) { ScanTruncated = true; break; }
        UFunction* Fn = *It; if (IsValid(Fn) && Fn->HasAnyFunctionFlags(FUNC_BlueprintCallable | FUNC_BlueprintPure) && Matches(Fn->GetName())) Candidates.Add(Fn);
    }
    for (const TWeakObjectPtr<UFunction>& Candidate : Candidates)
    {
        if (Truncated) break;
        BP = Context.Blueprint(); if (!BP || !Skeleton.IsValid() || BP->SkeletonGeneratedClass != Skeleton.Get() || !Class.IsValid() || !GraphStable(Context, GraphSelector, G, GraphGuid, GraphName) || !Candidate.IsValid()) { Error = TEXT("discovery_context_changed"); return false; }
        const auto* Schema = Cast<UEdGraphSchema_K2>(G->GetSchema());
        const uint32 Types = UEdGraphSchema_K2::FT_Imperative | UEdGraphSchema_K2::FT_Pure | UEdGraphSchema_K2::FT_Const | UEdGraphSchema_K2::FT_Protected;
        BP = nullptr;
        const bool Allowed = Schema && Schema->CanFunctionBeUsedInGraph(Skeleton.Get(), Candidate.Get(), G.Get(), Types, false);
        BP = Context.Blueprint(); if (!BP || !Skeleton.IsValid() || BP->SkeletonGeneratedClass != Skeleton.Get() || !Class.IsValid() || !GraphStable(Context, GraphSelector, G, GraphGuid, GraphName) || !Candidate.IsValid()) { Error = TEXT("discovery_context_changed"); return false; }
        if (!Allowed) continue;
        UFunction* Fn = Candidate.Get(); const FString Name = Fn->GetName(); UClass* Declaring = Fn->GetOuterUClass(); if (!IsValid(Declaring)) continue;
        if (Name.Len() > 256 || Declaring->GetPathName().Len() > 256) { DetailTruncated = true; continue; }
        auto Item = MakeShared<FJsonObject>(); Item->SetStringField(TEXT("kind"), TEXT("call_function")); Item->SetStringField(TEXT("name"), Name);
        auto Function = MakeShared<FJsonObject>(); UEdGraph* Local = nullptr;
        if (OwnerPath.IsEmpty() && Declaring == Skeleton.Get()) for (UEdGraph* FunctionGraph : BP->FunctionGraphs) if (IsValid(FunctionGraph) && FunctionGraph->GetFName() == Fn->GetFName()) { if (Local && Local != FunctionGraph) { Local = nullptr; break; } Local = FunctionGraph; }
        FBatchSelector LocalGuid; LocalGuid.Kind = FBatchSelector::EKind::Guid; if (Local) LocalGuid.Value = Local->GraphGuid.ToString();
        if (Local && Local->GraphGuid.IsValid() && Graph(Context, LocalGuid) == Local) { auto Selector = MakeShared<FJsonObject>(); Selector->SetStringField(TEXT("guid"), Local->GraphGuid.ToString()); Function->SetObjectField(TEXT("local"), Selector); }
        else { if (Declaring == Skeleton.Get()) { DetailTruncated = true; continue; } auto External = MakeShared<FJsonObject>(); External->SetStringField(TEXT("owner"), Declaring->GetPathName()); External->SetStringField(TEXT("name"), Name); Function->SetObjectField(TEXT("external"), External); }
        Item->SetObjectField(TEXT("function"), Function); TArray<TSharedPtr<FJsonValue>> Parameters; bool ParamsTruncated = false;
        for (TFieldIterator<FProperty> Param(Fn); Param && Param->HasAnyPropertyFlags(CPF_Parm); ++Param)
        {
            if (Parameters.Num() >= 64) { ParamsTruncated = true; break; }
            auto P = MakeShared<FJsonObject>(); P->SetStringField(TEXT("name"), Param->GetName()); P->SetBoolField(TEXT("out"), Param->HasAnyPropertyFlags(CPF_OutParm)); P->SetBoolField(TEXT("return"), Param->HasAnyPropertyFlags(CPF_ReturnParm)); P->SetBoolField(TEXT("reference"), Param->HasAnyPropertyFlags(CPF_ReferenceParm));
            FEdGraphPinType Type; if (Schema->ConvertPropertyToPinType(*Param, Type)) { P->SetStringField(TEXT("type_status"), TEXT("known")); P->SetObjectField(TEXT("type"), SerializeBlueprintPinType(Type)); } else { P->SetStringField(TEXT("type_status"), TEXT("unsupported")); DetailTruncated = true; }
            Parameters.Add(MakeShared<FJsonValueObject>(P));
        }
        Item->SetArrayField(TEXT("parameters"), Parameters); Item->SetBoolField(TEXT("parameters_truncated"), ParamsTruncated); DetailTruncated |= ParamsTruncated; if (!Add(Item)) break; PublishedFunctions.Add(Candidate);
    }
    BP = Context.Blueprint();
    if (!BP || !Skeleton.IsValid() || BP->SkeletonGeneratedClass != Skeleton.Get() || !Class.IsValid() || !GraphStable(Context, GraphSelector, G, GraphGuid, GraphName)) { Error = TEXT("discovery_context_changed"); return false; }
    int32 FunctionIndex = 0;
    for (const TSharedPtr<FJsonValue>& Entry : Items) {
        const TSharedPtr<FJsonObject> Item = Entry->AsObject(); const FString Name = Item->GetStringField(TEXT("name"));
        if (Item->GetStringField(TEXT("kind")) == TEXT("get_variable")) {
            FBatchSelector Id; Id.Kind = FBatchSelector::EKind::Guid; Id.Value = Item->GetObjectField(TEXT("variable"))->GetStringField(TEXT("guid"));
            const FBPVariableDescription* V = Variable(Context, Id); if (!V || V->VarName.ToString() != Name) { Error = TEXT("discovery_context_changed"); return false; }
        } else {
            const TWeakObjectPtr<UFunction>& Fn = PublishedFunctions[FunctionIndex++];
            if (!Fn.IsValid() || Fn->GetName() != Name || !IsValid(Fn->GetOuterUClass()) || Fn->GetOuterUClass()->FindFunctionByName(FName(*Name)) != Fn.Get()) { Error = TEXT("discovery_context_changed"); return false; }
            const TSharedPtr<FJsonObject> Function = Item->GetObjectField(TEXT("function"));
            if (Function->HasField(TEXT("local"))) {
                FBatchSelector Id; Id.Kind = FBatchSelector::EKind::Guid; Id.Value = Function->GetObjectField(TEXT("local"))->GetStringField(TEXT("guid"));
                UEdGraph* Local = Graph(Context, Id); if (!Local || Local->GetName() != Name || !BP->FunctionGraphs.Contains(Local)) { Error = TEXT("discovery_context_changed"); return false; }
            } else if (!IsValid(Fn->GetOuterUClass()) || Fn->GetOuterUClass()->GetPathName() != Function->GetObjectField(TEXT("external"))->GetStringField(TEXT("owner"))) { Error = TEXT("discovery_context_changed"); return false; }
        }
    }
    Truncated |= ScanTruncated || DetailTruncated;
    Out->SetStringField(TEXT("asset"), ObjectPath); Out->SetStringField(TEXT("scope"), TEXT("selected_graph_and_owner")); Out->SetStringField(TEXT("graph_name"), GraphName); Out->SetStringField(TEXT("graph_guid"), GraphGuid.ToString()); Out->SetStringField(TEXT("owner"), OwnerPath.IsEmpty() ? TEXT("self") : OwnerPath); Out->SetStringField(TEXT("query"), Query); Out->SetNumberField(TEXT("limit"), Limit);
    Out->SetBoolField(TEXT("target_was_resident"), Target.bWasResident); Out->SetBoolField(TEXT("target_load_attempted"), Target.bLoadAttempted); Out->SetBoolField(TEXT("target_loaded_by_request"), Target.bTargetReturnedByLoad); Out->SetBoolField(TEXT("owner_load_attempted"), Owner.bLoadAttempted); Out->SetBoolField(TEXT("owner_loaded_by_request"), Owner.bTargetReturnedByLoad); Out->SetBoolField(TEXT("truncated"), Truncated); Out->SetBoolField(TEXT("complete_for_scope"), !Truncated); Out->SetArrayField(TEXT("results"), Items);
    return true;
}
