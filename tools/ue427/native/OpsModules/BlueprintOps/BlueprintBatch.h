#pragma once
#include "CoreMinimal.h"
#include "Json.h"
#include "Misc/TVariant.h"
#include "ComponentScalar.h"
#include "Layout/Margin.h"

struct FBatchSelector { enum class EKind { Name, Guid, Path, Ref } Kind = EKind::Name; FString Value, Field; };
struct FBatchPinSelector { FBatchSelector Node; FString Name, Direction; };
struct FBatchTerminalType { FString Category, Subcategory, ObjectPath; bool bConst = false, bWeak = false; };
struct FBatchVariableType { FBatchTerminalType Key, Value; FString Container, MemberParent, MemberName, MemberGuid; bool bReference = false, bWrapper = false, bHasValue = false, bHasMember = false; };
struct FAddBatchVariable { FString Name; FBatchVariableType Type; };
struct FAddBatchFunction { FString Name; };
struct FAddBatchGetter { FBatchSelector Graph, Variable; int32 X = 0, Y = 0; };
struct FAddBatchCall { FBatchSelector Graph, LocalFunction; FString Owner, FunctionName; bool bExternal = false; int32 X = 0, Y = 0; };
struct FBatchConnect { FBatchSelector Graph; FBatchPinSelector A, B; };
struct FBatchDeleteNodes { FBatchSelector Graph; int32 ExpectedNodeCount = 0; TArray<FGuid> NodeGuids; };
struct FBatchWidgetAdd { FString Name, ClassPath; FBatchSelector Parent; bool bHasParent = false; int32 Index = 0; };
struct FBatchWidgetDetach { FBatchSelector Widget, ExpectedParent; bool bHasParent = false; };
struct FBatchWidgetSlotAdd { FBatchSelector Host, ExpectedContent; FString Slot, Name, ClassPath; bool bHasExpectedContent = false; };
struct FBatchWidgetSlotClear { FBatchSelector Host, ExpectedContent; FString Slot; };
struct FBatchWidgetMove { FBatchSelector Widget, ExpectedParent, Parent; int32 Index = 0; };
struct FBatchWidgetPadding { FBatchSelector Widget, ExpectedParent; FMargin Expected, Value; };
struct FBatchFrameBound { enum class EKind { Open, Inclusive, Exclusive } Kind = EKind::Inclusive; int32 Frame = 0; };
struct FBatchFrameRange { FBatchFrameBound Lower, Upper; };
struct FBatchWidgetSetVariable { FBatchSelector Widget; bool bExpected = false, bValue = false; };
struct FBatchWidgetAnimationPlaybackRange { FBatchSelector Animation; FBatchFrameRange Expected, Value; };
struct FBatchComponentSet { FBatchSelector Component; FString Property; FComponentScalar Expected, Value; };
struct FBatchComponentAdd { FString Name, ClassPath; FBatchSelector Parent; bool bHasParent = false; };
struct FBatchUnLuaBind { FString ExpectedModule, Module; };
using FBatchOperationData = TVariant<FAddBatchVariable, FAddBatchFunction, FAddBatchGetter, FAddBatchCall, FBatchConnect, FBatchDeleteNodes, FBatchWidgetAdd, FBatchWidgetDetach, FBatchWidgetSlotAdd, FBatchWidgetSlotClear, FBatchWidgetMove, FBatchComponentSet, FBatchComponentAdd, FBatchWidgetPadding, FBatchUnLuaBind, FBatchWidgetSetVariable, FBatchWidgetAnimationPlaybackRange>;
struct FBatchOperation { FString OpId; FBatchOperationData Data; };
struct FEditBatch { bool bExpectedDirty = false, bCompileAfter = true; TArray<FBatchOperation> Operations; };
struct FOperationResult { FString OpId, Status = TEXT("not_executed"), Error, IdentityKind, Identity; bool bMutationAttempted = false, bDependencyLoadAttempted = false; };
struct FBatchResult { TArray<FOperationResult> Operations; bool bPossiblyModified = false, bDependencyLoadAttempted = false; FString CompileStatus = TEXT("not_attempted"); };

bool ParseBlueprintBatch(const TSharedRef<FJsonObject>& Input, FEditBatch& Out, FString& Error);
bool ParseBlueprintGraphSelector(const TSharedRef<FJsonObject>& Input, FBatchSelector& Out);
bool ExecuteBlueprintBatch(const FString& AssetPath, const FEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error);
