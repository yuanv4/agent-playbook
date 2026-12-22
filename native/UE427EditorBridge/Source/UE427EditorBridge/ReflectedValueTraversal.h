#pragma once

#include "CoreMinimal.h"

class FProperty;

// Track only the active value path: repeated values in sibling branches are not cycles.
struct FReflectedValueTraversal
{
    struct FEntry { const FProperty* Property; const void* Address; bool Element; };
    TArray<FEntry> Active;

    struct FScope
    {
        FReflectedValueTraversal& Traversal;
        bool Entered = false;
        FScope(FReflectedValueTraversal& InTraversal, const FProperty* Property, const void* Address, bool Element)
            : Traversal(InTraversal)
        {
            for (const FEntry& Entry : Traversal.Active)
                if (Entry.Property == Property && Entry.Address == Address && Entry.Element == Element) return;
            Traversal.Active.Add({Property, Address, Element});
            Entered = true;
        }
        ~FScope() { if (Entered) Traversal.Active.Pop(false); }
        FScope(const FScope&) = delete;
        FScope& operator=(const FScope&) = delete;
    };
};
