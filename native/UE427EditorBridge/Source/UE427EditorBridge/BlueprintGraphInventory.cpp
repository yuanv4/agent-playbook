#include "BlueprintGraphInventory.h"

FBlueprintGraphInventory CollectBlueprintGraphs(const UBlueprint* Blueprint, int32 Budget)
{
    FBlueprintGraphInventory Result;
    if (!IsValid(Blueprint)) { Result.bComplete = false; ++Result.Invalid; return Result; }
    struct FFrame { UEdGraph* Graph; int32 Next; };
    TMap<UEdGraph*, uint8> State;
    TArray<FFrame> Stack;
    auto Spend = [&]() { if (Budget <= 0) { Result.bComplete = false; Result.bBudgetExhausted = true; return false; } --Budget; return true; };
    auto Enter = [&](UEdGraph* Graph) {
        if (!IsValid(Graph)) { Result.bComplete = false; ++Result.Invalid; return; }
        const uint8* Previous = State.Find(Graph);
        if (Previous) { if (*Previous == 1) { Result.bCycle = true; Result.bComplete = false; } return; }
        State.Add(Graph, 1); Result.Graphs.Add(Graph); Stack.Add({Graph, 0});
    };
    auto VisitRoots = [&](const TArray<UEdGraph*>& Roots) {
        for (UEdGraph* Root : Roots) {
            if (!Spend()) return;
            Enter(Root);
            while (Stack.Num() && !Result.bBudgetExhausted) {
                FFrame& Frame = Stack.Last();
                if (Frame.Next == Frame.Graph->SubGraphs.Num()) { State[Frame.Graph] = 2; Stack.Pop(); continue; }
                UEdGraph* Child = Frame.Graph->SubGraphs[Frame.Next++];
                if (!Spend()) return;
                Enter(Child);
            }
        }
    };
    VisitRoots(Blueprint->FunctionGraphs);
    if (!Result.bBudgetExhausted) VisitRoots(Blueprint->MacroGraphs);
    if (!Result.bBudgetExhausted) VisitRoots(Blueprint->UbergraphPages);
    if (!Result.bBudgetExhausted) VisitRoots(Blueprint->DelegateSignatureGraphs);
    if (!Result.bBudgetExhausted) for (const FBPInterfaceDescription& Interface : Blueprint->ImplementedInterfaces) { if (!Spend()) break; VisitRoots(Interface.Graphs); if (Result.bBudgetExhausted) break; }
    return Result;
}
