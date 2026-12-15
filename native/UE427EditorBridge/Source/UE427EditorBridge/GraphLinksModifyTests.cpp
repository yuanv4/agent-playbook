#if WITH_DEV_AUTOMATION_TESTS
#include "GraphEditing.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "EdGraph/EdGraph.h"
#include "EdGraph/EdGraphPin.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_IfThenElse.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FGraphLinksModifyTest, "UE427EditorBridge.Graph.LinksModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FGraphLinksModifyTest::RunTest(const FString&)
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/GraphLinksModify_") + FGuid::NewGuid().ToString()));
    UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(UObject::StaticClass(), Package, TEXT("BP_LinksModify"), BPTYPE_Normal,
        UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("GraphLinksModifyTest"));
    if (!TestNotNull(TEXT("fixture Blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
    UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(BP, TEXT("LinksModifyGraph"), UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
    FBlueprintEditorUtils::AddUbergraphPage(BP, Graph);
    auto PinSpec = [](UEdGraphPin* Pin)
    {
        const TSharedRef<FJsonObject> Spec = MakeShared<FJsonObject>();
        Spec->SetStringField(TEXT("node_guid"), Pin->GetOwningNode()->NodeGuid.ToString());
        Spec->SetStringField(TEXT("pin_name"), Pin->PinName.ToString());
        Spec->SetStringField(TEXT("direction"), Pin->Direction == EGPD_Input ? TEXT("input") : TEXT("output"));
        Spec->SetStringField(TEXT("id"), Pin->PinId.ToString());
        Spec->SetStringField(TEXT("category"), Pin->PinType.PinCategory.ToString());
        Spec->SetStringField(TEXT("subcategory"), Pin->PinType.PinSubCategory.ToString());
        Spec->SetStringField(TEXT("subcategory_object"), TEXT(""));
        Spec->SetNumberField(TEXT("container"), 0);
        Spec->SetBoolField(TEXT("is_reference"), Pin->PinType.bIsReference);
        Spec->SetBoolField(TEXT("is_const"), Pin->PinType.bIsConst);
        return Spec;
    };
    auto Links = [](UEdGraphPin* Pin)
    {
        TArray<TSharedPtr<FJsonValue>> Values;
        for (UEdGraphPin* Peer : Pin->LinkedTo)
        {
            const TSharedRef<FJsonObject> Link = MakeShared<FJsonObject>();
            Link->SetStringField(TEXT("node_guid"), Peer->GetOwningNode()->NodeGuid.ToString());
            Link->SetStringField(TEXT("pin_id"), Peer->PinId.ToString());
            Link->SetStringField(TEXT("pin_name"), Peer->PinName.ToString());
            Link->SetStringField(TEXT("direction"), Peer->Direction == EGPD_Input ? TEXT("input") : TEXT("output"));
            Values.Add(MakeShared<FJsonValueObject>(Link));
        }
        return Values;
    };
    for (int32 Disconnect = 0; Disconnect < 2; ++Disconnect)
    for (int32 Mode = 0; Mode < 11; ++Mode)
    for (int32 Boundary = -1; Boundary < 4; ++Boundary)
    {
        UK2Node_IfThenElse* Nodes[3];
        for (int32 Index = 0; Index < 3; ++Index)
        {
            Nodes[Index] = NewObject<UK2Node_IfThenElse>(Graph);
            Graph->AddNode(Nodes[Index], false, false);
            Nodes[Index]->CreateNewGuid(); Nodes[Index]->AllocateDefaultPins();
        }
        UEdGraphPin* A = Nodes[0]->GetThenPin();
        UEdGraphPin* B = Nodes[1]->FindPin(UEdGraphSchema_K2::PN_Execute);
        UEdGraphPin* C = Nodes[2]->GetThenPin();
        if (!TestNotNull(TEXT("real execute input"), B)) return false;
        TestEqual(TEXT("initial connection response MAKE"), int32(Graph->GetSchema()->CanCreateConnection(A, B).Response), int32(CONNECT_RESPONSE_MAKE));
        if (Disconnect) A->MakeLinkTo(B);
        if (Boundary < 0) C->MakeLinkTo(B);
        // bIsWeakPointer is compared by FEdGraphPinType but absent from wire FindPin.
        FEdGraphPinType ChangedType = Mode == 9 ? A->PinType : B->PinType;
        ChangedType.bIsWeakPointer = !ChangedType.bIsWeakPointer;
        UEdGraphPin* UnrelatedOut = Nodes[2]->GetElsePin();
        UEdGraphPin* UnrelatedIn = Nodes[0]->FindPin(UEdGraphSchema_K2::PN_Execute);
        if (!TestNotNull(TEXT("unrelated execute input"), UnrelatedIn)) return false;
        UnrelatedOut->MakeLinkTo(UnrelatedIn);
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), Disconnect ? TEXT("graph_disconnect") : TEXT("graph_connect"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        Op->SetStringField(TEXT("graph_path"), Graph->GetPathName());
        Op->SetStringField(TEXT("graph_guid"), Graph->GraphGuid.ToString());
        Op->SetObjectField(TEXT("a"), PinSpec(A)); Op->SetObjectField(TEXT("b"), PinSpec(B));
        Op->SetArrayField(TEXT("expected_a_links"), Links(A)); Op->SetArrayField(TEXT("expected_b_links"), Links(B));
        UObject* Targets[] = { BP, Graph, Nodes[0], Nodes[1] };
        UObject* Target = Boundary >= 0 ? Targets[Boundary] : nullptr;
        bool Fired = false;
        const FGuid ChangedId = FGuid::NewGuid();
        int32 PropertyNotifications = 0;
        int32 FiredAt = 0;
        int32 PropertiesAtBPModify = -1;
        const int32 ExpectedFiredAt = Mode == 7 ? 1 : (Disconnect ? 2 : 3);
        const int32 ExpectedTotal = Mode == 7 ? (Disconnect ? 1 : 2) : (Disconnect ? 2 : 3);
        const FDelegateHandle PropertyHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Object != BP || (Mode != 7 && Mode != 8) || Boundary < 0) return;
            ++PropertyNotifications;
            if (PropertyNotifications != ExpectedFiredAt) return;
            FiredAt = PropertyNotifications;
            Fired = true;
            C->MakeLinkTo(B);
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PropertyHandle); };
        if (Mode == 6 && Boundary >= 0) Op->SetArrayField(TEXT("expected_a_links"), Links(C));
        if (Mode == 6 && Boundary >= 0 && !Disconnect)
        {
            C->MakeLinkTo(B); // Request captured empty B links before this initial change.
        }
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Object == BP && Mode >= 7 && Boundary >= 0 && PropertiesAtBPModify < 0)
                PropertiesAtBPModify = PropertyNotifications;
            if (Object != Target || Fired || (Mode >= 6 && Mode <= 8)) return;
            Fired = true;
            if (Mode == 9 || Mode == 10) { (Mode == 9 ? A : B)->PinType = ChangedType; return; }
            if (Mode == 1) { Nodes[1]->RemovePin(B); return; }
            if (Mode == 2) { B->PinId = ChangedId; return; }
            if (Mode == 3) { B->PinType.bIsConst = !B->PinType.bIsConst; return; }
            if (Mode == 4) { BP->UbergraphPages.Remove(Graph); return; }
            if (Mode == 5)
            {
                Graph->Nodes.Remove(Nodes[1]);
                UK2Node_IfThenElse* Replacement = NewObject<UK2Node_IfThenElse>(Graph);
                Graph->AddNode(Replacement, false, false); Replacement->NodeGuid = Nodes[1]->NodeGuid;
                return;
            }
            C->MakeLinkTo(B);
            if (!Disconnect)
            {
                const ECanCreateConnectionResponse Response = Graph->GetSchema()->CanCreateConnection(A, B).Response;
                // Exec inputs allow multiple incoming edges. Schema MAKE does
                // not excuse overwriting the request's exact link-set snapshot.
                TestEqual(TEXT("additional exec input still permits MAKE"), int32(Response), int32(CONNECT_RESPONSE_MAKE));
            }
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(Handle); };
        for (UObject* Object : Targets) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(Object);
        FString Error;
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        const bool Accepted = ApplyGraphEdit(BP, Op, Result, Error);
        if (Boundary < 0)
        {
            TestTrue(TEXT("normal links edit succeeds"), Accepted);
            TestEqual(TEXT("unrelated output exact degree"), UnrelatedOut->LinkedTo.Num(), 1);
            TestEqual(TEXT("unrelated input exact degree"), UnrelatedIn->LinkedTo.Num(), 1);
            TestTrue(TEXT("unrelated output edge retained"), UnrelatedOut->LinkedTo.Contains(UnrelatedIn));
            TestTrue(TEXT("unrelated input edge retained"), UnrelatedIn->LinkedTo.Contains(UnrelatedOut));
            TestEqual(TEXT("normal A exact degree"), A->LinkedTo.Num(), Disconnect ? 0 : 1);
            TestEqual(TEXT("normal B exact degree with existing peer"), B->LinkedTo.Num(), Disconnect ? 1 : 2);
            TestEqual(TEXT("normal A to B"), A->LinkedTo.Contains(B), !bool(Disconnect));
            TestEqual(TEXT("normal B to A"), B->LinkedTo.Contains(A), !bool(Disconnect));
            TestEqual(TEXT("normal existing C exact degree"), C->LinkedTo.Num(), 1);
            TestTrue(TEXT("normal existing C to B retained"), C->LinkedTo.Contains(B));
            TestTrue(TEXT("normal existing B to C retained"), B->LinkedTo.Contains(C));
            continue;
        }
        if (Mode > 0)
        {
            TestFalse(TEXT("changed pair rejected"), Accepted);
            TestEqual(TEXT("pair attempt disclosure"), Result->GetBoolField(TEXT("mutation_attempted")), Mode != 6);
            if (Mode != 6) TestTrue(TEXT("pair callback fired"), Fired);
            TestTrue(TEXT("pair conflict reported"), !Error.IsEmpty());
            if (Mode == 1) TestFalse(TEXT("removed pin remains absent"), Nodes[1]->Pins.Contains(B));
            if (Mode == 2) TestEqual(TEXT("changed id preserved"), Nodes[1]->FindPin(UEdGraphSchema_K2::PN_Execute)->PinId, ChangedId);
            if (Mode == 3) TestTrue(TEXT("changed full type preserved"), Nodes[1]->FindPin(UEdGraphSchema_K2::PN_Execute)->PinType.bIsConst);
            if (Mode == 4) { TestFalse(TEXT("graph remains removed"), BP->UbergraphPages.Contains(Graph)); BP->UbergraphPages.Add(Graph); }
            if (Mode == 5) TestFalse(TEXT("original node remains removed"), Graph->Nodes.Contains(Nodes[1]));
            if (Mode == 9 || Mode == 10)
            {
                TestEqual(TEXT("hidden type conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
                TestTrue(TEXT("hidden full type exactly retained"), (Mode == 9 ? A : B)->PinType == ChangedType);
                TestEqual(TEXT("hidden type A degree unchanged"), A->LinkedTo.Num(), Disconnect ? 1 : 0);
                TestEqual(TEXT("hidden type B degree unchanged"), B->LinkedTo.Num(), Disconnect ? 1 : 0);
                TestEqual(TEXT("hidden type A to B unchanged"), A->LinkedTo.Contains(B), bool(Disconnect));
                TestEqual(TEXT("hidden type B to A unchanged"), B->LinkedTo.Contains(A), bool(Disconnect));
            }
            if (Mode == 7 || Mode == 8)
            {
                TestEqual(TEXT("post failure code"), Error, FString(TEXT("link_postcondition_failed_after_mutation")));
                TestEqual(TEXT("properties before BP Modify"), PropertiesAtBPModify, 0);
                TestEqual(TEXT("callback exact notification stage"), FiredAt, ExpectedFiredAt);
                TestEqual(TEXT("exact total property notifications"), PropertyNotifications, ExpectedTotal);
                TestTrue(TEXT("post callback C to B preserved"), C->LinkedTo.Contains(B));
                TestTrue(TEXT("post callback B to C preserved"), B->LinkedTo.Contains(C));
            }
            continue;
        }
        TestTrue(TEXT("links callback fired"), Fired);
        TestFalse(TEXT("changed link set rejected"), Accepted);
        TestTrue(TEXT("links attempt disclosed"), Result->GetBoolField(TEXT("mutation_attempted")));
        TestTrue(TEXT("links conflict error reported"), !Error.IsEmpty());
        TestEqual(TEXT("callback A exact degree"), A->LinkedTo.Num(), Disconnect ? 1 : 0);
        TestEqual(TEXT("callback B exact degree"), B->LinkedTo.Num(), Disconnect ? 2 : 1);
        TestEqual(TEXT("callback C exact degree"), C->LinkedTo.Num(), 1);
        TestEqual(TEXT("callback A to B retained"), A->LinkedTo.Contains(B), bool(Disconnect));
        TestEqual(TEXT("callback B to A retained"), B->LinkedTo.Contains(A), bool(Disconnect));
        TestTrue(TEXT("callback C to B retained"), C->LinkedTo.Contains(B));
        TestTrue(TEXT("callback B to C retained"), B->LinkedTo.Contains(C));
    }
    return true;
}
#endif
