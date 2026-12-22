#include "BlueprintBatchInternal.h"
#include "BlueprintGraphInventory.h"
#include "Misc/PackageName.h"
#include "BlueprintAssetResolver.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphToken.h"
#include "Engine/Blueprint.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/CompilerResultsLog.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Logging/TokenizedMessage.h"
#include "Editor.h"
#include "Editor/TransBuffer.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

bool ExecuteBlueprintBatch(const FString& AssetPath, const FEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    using namespace BlueprintBatchImplementation;
    const FString ObjectPath = AssetPath + TEXT(".") + FPackageName::GetShortName(AssetPath);
    FBatchResult Result;
    for (const FBatchOperation& Op : Batch.Operations) { FOperationResult Item; Item.OpId = Op.OpId; Result.Operations.Add(MoveTemp(Item)); }
    FBlueprintAssetResolution Resolved;
    if (!GEditor || !Cast<UTransBuffer>(GEditor->Trans) || GUndo || GIsTransacting || GEditor->IsTransactionActive()) Resolved.Error = TEXT("blueprint_batch_context_unavailable");
    else Resolved = ResolveBlueprintAsset(ObjectPath, EBlueprintAssetKind::BlueprintOrWidget);
    Out->SetStringField(TEXT("asset"), ObjectPath);
    Out->SetBoolField(TEXT("target_was_resident"), Resolved.bWasResident); Out->SetBoolField(TEXT("target_load_attempted"), Resolved.bLoadAttempted); Out->SetBoolField(TEXT("target_loaded_by_request"), Resolved.bTargetReturnedByLoad); Out->SetBoolField(TEXT("saved"), false); Out->SetBoolField(TEXT("dependency_load_side_effects_possible"), true);
    FBatchContext Context; Context.AssetPath = ObjectPath; Context.Original = Cast<UBlueprint>(Resolved.Object.Get());
    TWeakObjectPtr<UTransactor> Transactor; FGuid TransactionId; bool bTransactionClosed = false;
    FString EndBoundaryStatus = TEXT("not_checked"); TArray<TSharedPtr<FJsonValue>> EndObservations;
    UBlueprint* BP = Context.Blueprint();
    if (!BP) Error = Resolved.Error.IsEmpty() ? TEXT("blueprint_unavailable") : Resolved.Error;
    else if (!GEditor || !Cast<UTransBuffer>(GEditor->Trans) || GUndo || GIsTransacting || GEditor->IsTransactionActive()) Error = TEXT("blueprint_batch_context_unavailable");
    else if (BP->GetOutermost()->IsDirty() != Batch.bExpectedDirty) Error = TEXT("expected_dirty_mismatch");
    else
    {
        BP = nullptr;
        Transactor = GEditor->Trans; UTransBuffer* Buffer = CastChecked<UTransBuffer>(Transactor.Get()); const int32 StartDepth = Buffer->ActiveCount;
        const int32 BeginDepth = GEditor->BeginTransaction(TEXT(""), FText::FromString(TEXT("Blueprint edit batch")), nullptr);
        TransactionId = GUndo ? GUndo->GetContext().TransactionId : FGuid();
        const auto Owned = [&]() { return TransactionId.IsValid() && GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && !GIsTransacting && GUndo->GetContext().TransactionId == TransactionId; };
        const auto Active = [&]() { return Owned() && BeginDepth == StartDepth && Buffer->ActiveCount == StartDepth + 1 && GEditor->IsTransactionActive(); };
        Context.TransactionActive = Active;
        for (int32 I = 0; I < Batch.Operations.Num(); ++I)
        {
            const FBatchOperation& Op = Batch.Operations[I]; FOperationResult& Item = Result.Operations[I]; FString OperationError;
            bool Ok = false;
            if (!Active()) { Item.Status = TEXT("failed"); Item.Error = TEXT("blueprint_batch_transaction_changed"); Error = Item.Error; break; }
            UBlueprint* CurrentBP = Context.Blueprint();
            if (!CurrentBP || !CollectBlueprintGraphs(CurrentBP).bComplete) OperationError = TEXT("graph_inventory_incomplete");
            else if (Op.Data.IsType<FAddBatchVariable>()) Ok = AddVariable(Context, Op.Data.Get<FAddBatchVariable>(), Item, OperationError);
            else if (Op.Data.IsType<FAddBatchFunction>()) Ok = AddFunction(Context, Op.Data.Get<FAddBatchFunction>(), Item, OperationError);
            else if (Op.Data.IsType<FAddBatchGetter>()) Ok = AddGetter(Context, Op.Data.Get<FAddBatchGetter>(), Item, OperationError);
            else if (Op.Data.IsType<FAddBatchCall>()) Ok = AddCall(Context, Op.Data.Get<FAddBatchCall>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchConnect>()) Ok = Connect(Context, Op.Data.Get<FBatchConnect>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchDeleteNodes>()) Ok = DeleteNodes(Context, Op.Data.Get<FBatchDeleteNodes>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetAdd>()) Ok = WidgetAdd(Context, Op.Data.Get<FBatchWidgetAdd>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetDetach>()) Ok = WidgetDetach(Context, Op.Data.Get<FBatchWidgetDetach>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetSlotAdd>()) Ok = WidgetSlotAdd(Context, Op.Data.Get<FBatchWidgetSlotAdd>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetSlotClear>()) Ok = WidgetSlotClear(Context, Op.Data.Get<FBatchWidgetSlotClear>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetMove>()) Ok = WidgetMove(Context, Op.Data.Get<FBatchWidgetMove>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetPadding>()) Ok = WidgetPadding(Context, Op.Data.Get<FBatchWidgetPadding>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetSetVariable>()) Ok = WidgetSetVariable(Context, Op.Data.Get<FBatchWidgetSetVariable>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchWidgetAnimationPlaybackRange>()) Ok = WidgetAnimationPlaybackRange(Context, Op.Data.Get<FBatchWidgetAnimationPlaybackRange>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchComponentSet>()) Ok = ComponentSet(Context, Op.Data.Get<FBatchComponentSet>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchComponentAdd>()) Ok = ComponentAdd(Context, Op.Data.Get<FBatchComponentAdd>(), Item, OperationError);
            else if (Op.Data.IsType<FBatchUnLuaBind>()) Ok = UnLuaBind(Context, Op.Data.Get<FBatchUnLuaBind>(), Item, OperationError);
            Result.bPossiblyModified |= Item.bMutationAttempted;
            Result.bDependencyLoadAttempted |= Item.bDependencyLoadAttempted;
            if (!Active()) { Item.Status = TEXT("failed"); Item.Error = TEXT("blueprint_batch_transaction_changed"); Error = Item.Error; break; }
            if (!Ok) { Item.Status = TEXT("failed"); Item.Error = OperationError.IsEmpty() ? TEXT("operation_failed") : OperationError; Error = Item.Error; break; }
            Item.Status = TEXT("ok");
            if (!Item.IdentityKind.IsEmpty()) { FStableIdentity Identity; Identity.Kind = Item.IdentityKind; Identity.Guid = Item.Identity; Context.Completed.Add(Item.OpId, MoveTemp(Identity)); }
        }
        const bool bAllOpsOk = Result.Operations.Num() == Batch.Operations.Num() && !Result.Operations.ContainsByPredicate([](const FOperationResult& R) { return R.Status != TEXT("ok"); });
        TArray<int32> Projection; TArray<TSharedPtr<FJsonObject>> Baseline;
        if (Active() && bAllOpsOk)
        {
            BuildBlueprintEndProjection(Context, Batch.Operations, Result.Operations, Projection);
            Baseline.Reserve(Projection.Num());
            for (int32 OpIdx : Projection)
            {
                const FBatchOperation& Op = Batch.Operations[OpIdx];
                TSharedPtr<FJsonObject> Observed = ObserveBlueprintEndOperation(Context, Op, Result.Operations[OpIdx]);
                if (Observed.IsValid() && Op.Data.IsType<FBatchUnLuaBind>() && !Observed->GetStringField(TEXT("module")).Equals(
                    Op.Data.Get<FBatchUnLuaBind>().Module, ESearchCase::CaseSensitive)) Observed.Reset();
                Baseline.Add(MoveTemp(Observed));
            }
        }
        const bool Balanced = Active();
        Context.TransactionActive = nullptr;
        if (Owned() && BeginDepth == StartDepth && Buffer->ActiveCount > StartDepth) GEditor->EndTransaction();
        const bool Ended = Balanced && GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && Buffer->ActiveCount == StartDepth && !GUndo && !GEditor->IsTransactionActive();
        bTransactionClosed = Ended && (!Result.bPossiblyModified || (Buffer->CanUndo() && Buffer->GetUndoContext().TransactionId == TransactionId));
        if (!bTransactionClosed)
        {
            EndBoundaryStatus = TEXT("transaction_changed");
            if (Error.IsEmpty()) Error = TEXT("blueprint_batch_transaction_changed");
        }
        else if (bAllOpsOk)
        {
            EndBoundaryStatus = TEXT("stable");
            for (int32 I = 0; I < Projection.Num(); ++I)
            {
                const int32 OpIdx = Projection[I];
                TSharedPtr<FJsonObject> Actual = ObserveBlueprintEndOperation(Context, Batch.Operations[OpIdx], Result.Operations[OpIdx]);
                auto Entry = MakeShared<FJsonObject>();
                Entry->SetStringField(TEXT("op_id"), Batch.Operations[OpIdx].OpId);
                Entry->SetStringField(TEXT("status"), Baseline[I].IsValid() && Actual.IsValid() ? TEXT("observed") : TEXT("unobservable"));
                if (Baseline[I].IsValid()) Entry->SetObjectField(TEXT("baseline"), Baseline[I].ToSharedRef());
                if (Actual.IsValid()) Entry->SetObjectField(TEXT("actual"), Actual.ToSharedRef());
                if (!Baseline[I].IsValid() || !Actual.IsValid()) EndBoundaryStatus = TEXT("unobservable");
                else if (EndBoundaryStatus == TEXT("stable"))
                {
                    const bool bSame = Batch.Operations[OpIdx].Data.IsType<FBatchUnLuaBind>()
                        ? Baseline[I]->GetStringField(TEXT("module")).Equals(Actual->GetStringField(TEXT("module")), ESearchCase::CaseSensitive)
                        : FJsonValue::CompareEqual(FJsonValueObject(Baseline[I]), FJsonValueObject(Actual));
                    if (!bSame) EndBoundaryStatus = TEXT("changed");
                }
                EndObservations.Add(MakeShared<FJsonValueObject>(Entry));
            }
            if (EndBoundaryStatus != TEXT("stable") && Error.IsEmpty()) Error = TEXT("blueprint_batch_end_boundary_changed");
        }
    }
    TSharedRef<FJsonObject> Compile = MakeShared<FJsonObject>();
    if (Batch.bCompileAfter && bTransactionClosed && (EndBoundaryStatus == TEXT("stable") || EndBoundaryStatus == TEXT("not_checked")) && Result.bPossiblyModified && Context.Blueprint() && CollectBlueprintGraphs(Context.Blueprint()).bComplete)
    {
        Result.CompileStatus = TEXT("failed"); FCompilerResultsLog Log; BP = Context.Blueprint();
        FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::SkipSave, &Log); BP = nullptr;
        Result.CompileStatus = Context.Blueprint() && Log.NumErrors == 0 ? TEXT("ok") : TEXT("failed");
        Compile->SetNumberField(TEXT("errors"), Log.NumErrors); Compile->SetNumberField(TEXT("warnings"), Log.NumWarnings);
        TArray<TSharedPtr<FJsonValue>> Diagnostics; bool Truncated = false;
        for (int32 Pass = 0; Pass < 2; ++Pass) for (const TSharedRef<FTokenizedMessage>& Message : Log.Messages)
        {
            const bool bError = Message->GetSeverity() <= EMessageSeverity::Error;
            if ((Pass == 0 && !bError) || (Pass == 1 && (bError || Message->GetSeverity() > EMessageSeverity::Warning))) continue;
            if (Diagnostics.Num() >= 128) { Truncated = true; break; }
            const FString MessageText = Message->ToText().ToString(); if (MessageText.Len() > 4096) Truncated = true;
            auto Diagnostic = MakeShared<FJsonObject>(); Diagnostic->SetStringField(TEXT("severity"), bError ? TEXT("error") : TEXT("warning")); Diagnostic->SetStringField(TEXT("message"), MessageText.Left(4096));
            for (const TSharedRef<IMessageToken>& Token : Message->GetMessageTokens()) if (Token->GetType() == EMessageToken::EdGraph)
            {
                const TSharedRef<FEdGraphToken> GraphToken = StaticCastSharedRef<FEdGraphToken>(Token);
                const UEdGraphNode* Node = Cast<UEdGraphNode>(GraphToken->GetGraphObject());
                if (!Node) { const UEdGraphPin* Pin = GraphToken->GetPin(); if (Pin) Node = Pin->GetOwningNodeUnchecked(); }
                UBlueprint* Current = Context.Blueprint(); const UEdGraph* G = Node ? Node->GetGraph() : nullptr;
                if (Current && IsValid(Node) && IsValid(G) && G->GraphGuid.IsValid() && Node->NodeGuid.IsValid())
                {
                    const FBlueprintGraphInventory Inventory = CollectBlueprintGraphs(Current); const TArray<UEdGraph*>& Graphs = Inventory.Graphs; int32 MatchingGraphs = 0, MatchingNodes = 0;
                    for (const UEdGraph* Candidate : Graphs) if (IsValid(Candidate) && Candidate->GraphGuid == G->GraphGuid) ++MatchingGraphs;
                    for (const UEdGraphNode* Candidate : G->Nodes) if (IsValid(Candidate) && Candidate->NodeGuid == Node->NodeGuid) ++MatchingNodes;
                    if (Inventory.bComplete && MatchingGraphs == 1 && MatchingNodes == 1 && Graphs.Contains(const_cast<UEdGraph*>(G)) && G->Nodes.Contains(const_cast<UEdGraphNode*>(Node))) { Diagnostic->SetStringField(TEXT("graph_guid"), G->GraphGuid.ToString()); Diagnostic->SetStringField(TEXT("graph_name"), G->GetName()); Diagnostic->SetStringField(TEXT("node_guid"), Node->NodeGuid.ToString()); break; }
                }
            }
            Diagnostics.Add(MakeShared<FJsonValueObject>(Diagnostic));
        }
        Compile->SetArrayField(TEXT("diagnostics"), Diagnostics); Compile->SetBoolField(TEXT("truncated"), Truncated);
        if (Result.CompileStatus == TEXT("failed") && Error.IsEmpty()) Error = TEXT("compile_failed");
    }
    if (Batch.bCompileAfter && Result.bPossiblyModified && Result.CompileStatus == TEXT("not_attempted") && Error.IsEmpty()) Error = TEXT("compile_context_unavailable");
    Compile->SetStringField(TEXT("status"), Result.CompileStatus); Out->SetObjectField(TEXT("compile"), Compile);
    TArray<TSharedPtr<FJsonValue>> Items;
    for (const FOperationResult& Item : Result.Operations)
    {
        auto Json = MakeShared<FJsonObject>(); Json->SetStringField(TEXT("opId"), Item.OpId); Json->SetStringField(TEXT("status"), Item.Status); Json->SetBoolField(TEXT("mutation_attempted"), Item.bMutationAttempted); Json->SetBoolField(TEXT("dependency_load_attempted"), Item.bDependencyLoadAttempted);
        if (!Item.Error.IsEmpty()) Json->SetStringField(TEXT("error"), Item.Error);
        if (!Item.IdentityKind.IsEmpty()) { Json->SetStringField(TEXT("identity_kind"), Item.IdentityKind); Json->SetStringField(TEXT("identity"), Item.Identity); }
        Items.Add(MakeShared<FJsonValueObject>(Json));
    }
    const bool bPossiblyModified = Result.bPossiblyModified || Resolved.bLoadAttempted || Result.bDependencyLoadAttempted;
    Out->SetArrayField(TEXT("operation_results"), Items); Out->SetBoolField(TEXT("possibly_modified"), bPossiblyModified);
    Out->SetStringField(TEXT("possibly_modified_asset"), bPossiblyModified ? AssetPath : TEXT(""));
    UTransBuffer* FinalBuffer = GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() ? Cast<UTransBuffer>(Transactor.Get()) : nullptr;
    const bool bUndoAvailable = bTransactionClosed && Result.bPossiblyModified && FinalBuffer && FinalBuffer->ActiveCount == 0 && !GUndo && !GIsTransacting && !GEditor->IsTransactionActive() && FinalBuffer->CanUndo() && FinalBuffer->GetUndoContext().TransactionId == TransactionId;
    if (bTransactionClosed && Result.bPossiblyModified && !bUndoAvailable && Error.IsEmpty()) Error = TEXT("blueprint_batch_transaction_changed");
    Out->SetStringField(TEXT("undo"), bUndoAvailable ? TEXT("single_group_not_rollback") : TEXT("no_group_guaranteed"));
    TSharedRef<FJsonObject> EndBoundary = MakeShared<FJsonObject>();
    EndBoundary->SetStringField(TEXT("mode"), TEXT("end_boundary"));
    EndBoundary->SetStringField(TEXT("status"), EndBoundaryStatus);
    EndBoundary->SetArrayField(TEXT("observations"), EndObservations);
    Out->SetObjectField(TEXT("end_boundary"), EndBoundary);
    return Error.IsEmpty();
}
