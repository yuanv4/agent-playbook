#pragma once
#include "BlueprintBatch.h"
#include "Dispatcher.h"
#include "Engine/Blueprint.h"
#include "UObject/UObjectGlobals.h"

namespace BlueprintBatchImplementation
{
struct FStableIdentity { FString Kind, Guid; };
struct FBatchContext
{
    FString AssetPath;
    TWeakObjectPtr<UBlueprint> Original;
    TMap<FString, FStableIdentity> Completed;
    TFunction<bool()> TransactionActive;
    UBlueprint* Blueprint() const
    {
        FString Reason; if ((TransactionActive && !TransactionActive()) || IsEditorBusy(Reason)) return nullptr;
        UBlueprint* BP = Original.Get();
        return IsValid(BP) && BP->GetPathName() == AssetPath && FindObject<UObject>(nullptr, *AssetPath) == BP ? BP : nullptr;
    }
};
UEdGraph* Graph(const FBatchContext&, const FBatchSelector&);
FBPVariableDescription* Variable(const FBatchContext&, const FBatchSelector&);
UEdGraphNode* Node(const FBatchContext&, UEdGraph*, const FBatchSelector&);
UEdGraphPin* Pin(const FBatchContext&, UEdGraph*, const FBatchPinSelector&);
void BuildBlueprintEndProjection(const FBatchContext&, const TArray<FBatchOperation>&, const TArray<FOperationResult>&, TArray<int32>&);
TSharedPtr<FJsonObject> ObserveBlueprintEndOperation(const FBatchContext&, const FBatchOperation&, const FOperationResult&);
bool GraphStable(const FBatchContext&, const FBatchSelector&, const TWeakObjectPtr<UEdGraph>&, const FGuid&, const FString&);
bool AddVariable(FBatchContext&, const FAddBatchVariable&, FOperationResult&, FString&);
bool AddFunction(FBatchContext&, const FAddBatchFunction&, FOperationResult&, FString&);
bool AddGetter(FBatchContext&, const FAddBatchGetter&, FOperationResult&, FString&);
bool AddCall(FBatchContext&, const FAddBatchCall&, FOperationResult&, FString&);
bool Connect(FBatchContext&, const FBatchConnect&, FOperationResult&, FString&);
bool DeleteNodes(FBatchContext&, const FBatchDeleteNodes&, FOperationResult&, FString&);
bool WidgetAdd(FBatchContext&, const FBatchWidgetAdd&, FOperationResult&, FString&);
bool WidgetDetach(FBatchContext&, const FBatchWidgetDetach&, FOperationResult&, FString&);
bool WidgetSlotAdd(FBatchContext&, const FBatchWidgetSlotAdd&, FOperationResult&, FString&);
bool WidgetSlotClear(FBatchContext&, const FBatchWidgetSlotClear&, FOperationResult&, FString&);
bool WidgetMove(FBatchContext&, const FBatchWidgetMove&, FOperationResult&, FString&);
bool WidgetPadding(FBatchContext&, const FBatchWidgetPadding&, FOperationResult&, FString&);
bool WidgetSetVariable(FBatchContext&, const FBatchWidgetSetVariable&, FOperationResult&, FString&);
bool WidgetAnimationPlaybackRange(FBatchContext&, const FBatchWidgetAnimationPlaybackRange&, FOperationResult&, FString&);
bool ComponentSet(FBatchContext&, const FBatchComponentSet&, FOperationResult&, FString&);
bool ComponentAdd(FBatchContext&, const FBatchComponentAdd&, FOperationResult&, FString&);
bool IsUnLuaModuleName(const FString&);
bool UnLuaBind(FBatchContext&, const FBatchUnLuaBind&, FOperationResult&, FString&);
TSharedPtr<FJsonObject> ObserveUnLuaBinding(UBlueprint*);
}
