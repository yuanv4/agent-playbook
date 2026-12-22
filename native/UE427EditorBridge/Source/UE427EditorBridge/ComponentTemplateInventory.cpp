#include "ComponentTemplateInventory.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SimpleConstructionScript.h"
#include "Engine/SCS_Node.h"
#include "Engine/InheritableComponentHandler.h"
#include "Components/ActorComponent.h"
#include "Misc/ConfigCacheIni.h"

FComponentTemplateInventory CollectComponentTemplates(UBlueprint* Blueprint)
{
    FComponentTemplateInventory Result;
    auto Invalid = [&]() { Result.bComplete = false; Result.bInvalid = true; };
    auto Exhausted = [&]() { Result.bComplete = false; Result.bBudgetExhausted = true; };
    if (!IsValid(Blueprint)) { Invalid(); return Result; }
    UBlueprintGeneratedClass* Target = Cast<UBlueprintGeneratedClass>(Blueprint->GeneratedClass);
    if (!Target) { if (Blueprint->SimpleConstructionScript) Invalid(); return Result; }
    TArray<UBlueprintGeneratedClass*> Classes; TSet<UClass*> ClassSet;
    for (UBlueprintGeneratedClass* C = Target; C; C = Cast<UBlueprintGeneratedClass>(C->GetSuperClass()))
    {
        if (ClassSet.Contains(C)) { Result.bComplete = false; Result.bCycle = true; return Result; }
        if (Classes.Num() >= 64) { Exhausted(); return Result; }
        ClassSet.Add(C); Classes.Add(C);
    }
    static const FBoolConfigValueHelper EnableInheritableComponents(TEXT("Kismet"), TEXT("bEnableInheritableComponents"), GEngineIni);
    int32 Work = 0;
    for (int32 ClassIndex = 0; ClassIndex < Classes.Num(); ++ClassIndex)
    {
        UBlueprintGeneratedClass* Owner = Classes[ClassIndex]; USimpleConstructionScript* SCS = Owner->SimpleConstructionScript; if (!SCS) continue;
        struct FPending { USCS_Node* Node; USCS_Node* Parent; };
        TArray<FPending> Pending;
        for (USCS_Node* Root : SCS->GetRootNodes()) { if (++Work > 2048) { Exhausted(); return Result; } Pending.Add({Root, nullptr}); }
        TMap<USCS_Node*, USCS_Node*> Parents; TSet<FGuid> Guids;
        while (Pending.Num())
        {
            if (++Work > 2048 || Result.Entries.Num() >= 1024) { Exhausted(); return Result; }
            const FPending Current = Pending.Pop(false); USCS_Node* Node = Current.Node;
            if (!IsValid(Node) || Node->GetSCS() != SCS || !Node->VariableGuid.IsValid() || !IsValid(Node->ComponentTemplate)) { Invalid(); continue; }
            if (Parents.Contains(Node)) { Result.bComplete = false; Result.bCycle = true; continue; }
            if (Guids.Contains(Node->VariableGuid)) { Invalid(); continue; }
            Parents.Add(Node, Current.Parent); Guids.Add(Node->VariableGuid);
            const FComponentKey Key(Node); if (!Key.IsValid()) { Invalid(); continue; }
            UActorComponent* Effective = nullptr;
            if (EnableInheritableComponents && ClassIndex > 0) for (int32 I = 0; I < ClassIndex && !Effective; ++I)
            {
                UInheritableComponentHandler* Handler = Classes[I]->GetInheritableComponentHandler(false);
                if (Handler) Effective = Handler->GetOverridenComponentTemplate(Key);
            }
            if (!Effective) Effective = Node->ComponentTemplate;
            if (!IsValid(Effective)) { Invalid(); continue; }
            FComponentTemplateEntry Entry; Entry.DeclarationClass = Owner; Entry.Node = Node; Entry.Effective = Effective; Entry.bInherited = ClassIndex > 0; Entry.bOverride = Effective != Node->ComponentTemplate; if (Current.Parent) Entry.ParentGuid = Current.Parent->VariableGuid; Result.Entries.Add(Entry);
            for (USCS_Node* Child : Node->ChildNodes) { if (++Work > 2048) { Exhausted(); return Result; } Pending.Add({Child, Node}); }
        }
    }
    return Result;
}
