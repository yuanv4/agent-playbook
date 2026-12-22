#pragma once
#include "CoreMinimal.h"
#include "EdGraph/EdGraph.h"
#include "Engine/Blueprint.h"

struct FBlueprintGraphInventory
{
    TArray<UEdGraph*> Graphs;
    bool bComplete = true;
    bool bCycle = false;
    bool bBudgetExhausted = false;
    int32 Invalid = 0;
};

FBlueprintGraphInventory CollectBlueprintGraphs(const UBlueprint* Blueprint, int32 Budget = 8192);
