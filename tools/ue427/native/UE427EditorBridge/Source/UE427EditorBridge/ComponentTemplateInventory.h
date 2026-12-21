#pragma once
#include "CoreMinimal.h"
class UBlueprint;
class UBlueprintGeneratedClass;
class USCS_Node;
class UActorComponent;
struct FComponentTemplateEntry
{
    TWeakObjectPtr<UBlueprintGeneratedClass> DeclarationClass;
    TWeakObjectPtr<USCS_Node> Node;
    TWeakObjectPtr<UActorComponent> Effective;
    FGuid ParentGuid;
    bool bInherited = false;
    bool bOverride = false;
};
struct FComponentTemplateInventory
{
    TArray<FComponentTemplateEntry> Entries;
    bool bComplete = true, bInvalid = false, bCycle = false, bBudgetExhausted = false;
};
FComponentTemplateInventory CollectComponentTemplates(UBlueprint* Blueprint);
