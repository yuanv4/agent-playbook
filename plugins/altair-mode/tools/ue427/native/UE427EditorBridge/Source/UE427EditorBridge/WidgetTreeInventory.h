#pragma once
#include "CoreMinimal.h"

class UWidget;
class UWidgetTree;

struct FWidgetTreeEntry
{
    TWeakObjectPtr<UWidget> Widget;
    TWeakObjectPtr<UWidget> Parent;
    FName NamedSlot;
    int32 PanelIndex = INDEX_NONE;
};

struct FWidgetTreeInventory
{
    TArray<FWidgetTreeEntry> Entries;
    TArray<FWidgetTreeEntry> Edges;
    bool bUnsupportedNamedHost = false;
    bool bComplete = true;
    bool bInvalid = false;
    bool bCycle = false;
    bool bOwnershipConflict = false;
    bool bBudgetExhausted = false;
    int32 SharedEdges = 0;
};

struct FWidgetInventoryBudget { int32 Work = 0; int32 Limit = 4096; };
FWidgetTreeInventory CollectWidgetTree(UWidgetTree* Tree, FWidgetInventoryBudget* SharedBudget = nullptr);
