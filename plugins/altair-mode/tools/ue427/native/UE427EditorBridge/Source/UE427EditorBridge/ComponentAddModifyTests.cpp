#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintEditing.h"
#include "Components/ActorComponent.h"
#include "Components/SceneComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "Engine/SCS_Node.h"
#include "Engine/SimpleConstructionScript.h"
#include "GameFramework/Actor.h"
#include "Kismet2/Kismet2NameValidators.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/UnrealType.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FComponentAddModifyTest, "UE427EditorBridge.Blueprint.ComponentAddModifyCallbackCAS", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FComponentAddModifyTest::RunTest(const FString&)
{
    struct FCase { const TCHAR* WireClass; UClass* Class; bool RenameInCallback; };
    const FCase Cases[] = {
        { TEXT("ActorComponent"), UActorComponent::StaticClass(), false },
        { TEXT("SceneComponent"), USceneComponent::StaticClass(), false },
        { TEXT("StaticMeshComponent"), UStaticMeshComponent::StaticClass(), false },
        { TEXT("SceneComponent"), USceneComponent::StaticClass(), true }
    };
    auto CountNode = [](const TArray<USCS_Node*>& Nodes, const USCS_Node* Wanted)
    {
        int32 Count = 0;
        for (const USCS_Node* Node : Nodes) if (Node == Wanted) ++Count;
        return Count;
    };
    for (const FCase& Case : Cases)
    {
        const FString Label = FString(Case.WireClass) + (Case.RenameInCallback ? TEXT(" callback: ") : TEXT(" normal: "));
        UPackage* Package = CreatePackage(*(TEXT("/Temp/ComponentAddModify_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(), Package, TEXT("BP_ComponentAddModify"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("ComponentAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Actor Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        USimpleConstructionScript* SCS = BP->SimpleConstructionScript;
        if (!TestNotNull(Label + TEXT("fixture SCS"), SCS)) return false;
        const TArray<USCS_Node*> OriginalNodes = SCS->GetAllNodes();
        if (!TestEqual(Label + TEXT("fresh Actor has default root only"), OriginalNodes.Num(), 1)) return false;
        USCS_Node* DefaultRoot = OriginalNodes[0];
        if (!TestNotNull(Label + TEXT("default root"), DefaultRoot)) return false;
        if (!TestEqual(Label + TEXT("default root name"), DefaultRoot->GetVariableName(), USceneComponent::GetDefaultSceneRootVariableName()) ||
            !TestEqual(Label + TEXT("default root unique in roots"), CountNode(SCS->GetRootNodes(), DefaultRoot), 1)) return false;

        const TArray<USCS_Node*> OriginalRoots = SCS->GetRootNodes();
        const bool OriginalDirty = Package->IsDirty();
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("add_component"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedComponent"));
        Op->SetStringField(TEXT("class"), Case.WireClass);
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        int32 Fired = 0;
        bool AttemptVisibleAtNotification = false;
        USCS_Node* CallbackNode = nullptr;
        UActorComponent* CallbackTemplate = nullptr;
        FGuid CallbackGuid;
        FName CallbackTemplateName;
        const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (!Case.RenameInCallback || Object != BP || Fired != 0 || BP->bBeingCompiled || BP->SimpleConstructionScript != SCS) return;
            USCS_Node* Added = nullptr;
            int32 Named = 0;
            for (USCS_Node* Node : SCS->GetAllNodes())
            {
                if (IsValid(Node) && Node->GetVariableName() == FName(TEXT("RequestedComponent"))) { Added = Node; ++Named; }
            }
            if (Named != 1 || !Added || OriginalNodes.Contains(Added) || Added->GetOuter() != SCS ||
                CountNode(SCS->GetAllNodes(), Added) != 1 || CountNode(SCS->GetRootNodes(), Added) != 1 ||
                Added->ComponentClass != Case.Class || !IsValid(Added->ComponentTemplate) ||
                Added->ComponentTemplate->GetClass() != Case.Class || !Added->VariableGuid.IsValid()) return;
            FKismetNameValidator Validator(BP);
            if (Validator.IsValid(FString(TEXT("CallbackComponent"))) != EValidatorResult::Ok ||
                SCS->GenerateNewComponentName(Case.Class, FName(TEXT("CallbackComponent"))) != FName(TEXT("CallbackComponent"))) return;
            ++Fired;
            CallbackNode = Added;
            CallbackTemplate = Added->ComponentTemplate;
            CallbackGuid = Added->VariableGuid;
            CallbackTemplateName = CallbackTemplate->GetFName();
            bool Attempt = false;
            AttemptVisibleAtNotification = Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt;
            // UE4.27 false only assigns InternalVariableName. Do not rename the
            // template, recurse into archetypes, call Modify, or compile here.
            Added->SetVariableName(FName(TEXT("CallbackComponent")), false);
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(Handle); };

        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        bool Attempt = false;
        if (Case.Class == UActorComponent::StaticClass())
        {
            // UActorComponent is abstract in this engine. Reject before CreateNode;
            // treating its NewObject ensure as an expected error would hide a bug.
            TestFalse(Label + TEXT("abstract component rejected before mutation"), Accepted);
            TestEqual(Label + TEXT("precise abstract class error"), Error, FString(TEXT("invalid_component_class")));
            TestTrue(Label + TEXT("explicitly no mutation attempt"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && !Attempt);
            const TArray<TSharedPtr<FJsonValue>>* RejectedEffects = nullptr;
            TestTrue(Label + TEXT("explicitly empty side effects"), Result->TryGetArrayField(TEXT("side_effects"), RejectedEffects) &&
                RejectedEffects && RejectedEffects->Num() == 0);
            TestEqual(Label + TEXT("dirty state unchanged"), Package->IsDirty(), OriginalDirty);
            TestTrue(Label + TEXT("same SCS after rejection"), BP->SimpleConstructionScript == SCS);
            TestTrue(Label + TEXT("AllNodes membership and order unchanged"), SCS->GetAllNodes() == OriginalNodes);
            TestTrue(Label + TEXT("RootNodes membership and order unchanged"), SCS->GetRootNodes() == OriginalRoots);
            TestEqual(Label + TEXT("no callback mutation"), Fired, 0);
            continue;
        }
        TestTrue(Label + TEXT("attempt disclosed"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        const TArray<TSharedPtr<FJsonValue>>* Effects = nullptr;
        const bool HasEffects = Result->TryGetArrayField(TEXT("side_effects"), Effects) && Effects && Effects->Num() > 0;
        TestTrue(Label + TEXT("side effects disclosed"), HasEffects);
        if (HasEffects)
        {
            FString Effect;
            TestTrue(Label + TEXT("structural effects explain no rollback or save"), (*Effects)[0]->TryGetString(Effect) &&
                Effect.Contains(TEXT("compile skeletons")) && Effect.Contains(TEXT("no automatic rollback or save")));
        }
        TestTrue(Label + TEXT("same SCS retained"), BP->SimpleConstructionScript == SCS);
        USCS_Node* Added = nullptr;
        int32 NewNodes = 0;
        for (USCS_Node* Node : SCS->GetAllNodes())
        {
            if (IsValid(Node) && !OriginalNodes.Contains(Node)) { Added = Node; ++NewNodes; }
        }
        if (!TestEqual(Label + TEXT("exactly one new node identity"), NewNodes, 1) || !TestNotNull(Label + TEXT("new node"), Added)) continue;
        TestEqual(Label + TEXT("new node unique in AllNodes"), CountNode(SCS->GetAllNodes(), Added), 1);
        TestEqual(Label + TEXT("new node unique in RootNodes"), CountNode(SCS->GetRootNodes(), Added), 1);
        TestTrue(Label + TEXT("new node owned by SCS"), Added->GetOuter() == SCS);
        TestTrue(Label + TEXT("exact requested node class"), Added->ComponentClass == Case.Class);
        TestTrue(Label + TEXT("valid new Guid"), Added->VariableGuid.IsValid());
        if (!TestNotNull(Label + TEXT("new template retained"), Added->ComponentTemplate)) continue;
        TestTrue(Label + TEXT("exact requested template class"), Added->ComponentTemplate->GetClass() == Case.Class);
        TestEqual(Label + TEXT("template keeps requested name"), Added->ComponentTemplate->GetFName(), FName(TEXT("RequestedComponent_GEN_VARIABLE")));
        // Concrete scene additions replace the default root; old-count-plus-one
        // would incorrectly reject these valid additions.
        TestEqual(Label + TEXT("default root AllNodes membership"), CountNode(SCS->GetAllNodes(), DefaultRoot), 0);
        TestEqual(Label + TEXT("default root RootNodes membership"), CountNode(SCS->GetRootNodes(), DefaultRoot), 0);
        TestEqual(Label + TEXT("literal resulting node count"), SCS->GetAllNodes().Num(), 1);
        TestEqual(Label + TEXT("literal resulting root count"), SCS->GetRootNodes().Num(), 1);
        if (!Case.RenameInCallback)
        {
            TestTrue(Label + TEXT("normal add accepted"), Accepted);
            TestEqual(Label + TEXT("normal add has no error"), Error, FString());
            TestEqual(Label + TEXT("normal control has no callback mutation"), Fired, 0);
            TestEqual(Label + TEXT("requested name retained"), Added->GetVariableName(), FName(TEXT("RequestedComponent")));
        }
        else
        {
            TestEqual(Label + TEXT("post-add property callback fired once"), Fired, 1);
            TestTrue(Label + TEXT("attempt visible in callback"), AttemptVisibleAtNotification);
            TestFalse(Label + TEXT("post-helper name conflict rejected"), Accepted);
            TestEqual(Label + TEXT("precise post-helper error"), Error, FString(TEXT("component_add_postcondition_failed_after_mutation")));
            TestEqual(Label + TEXT("callback name retained"), Added->GetVariableName(), FName(TEXT("CallbackComponent")));
            TestTrue(Label + TEXT("callback node identity retained"), Added == CallbackNode);
            TestTrue(Label + TEXT("callback template identity retained"), Added->ComponentTemplate == CallbackTemplate);
            TestTrue(Label + TEXT("callback Guid identity retained"), CallbackGuid.IsValid() && Added->VariableGuid == CallbackGuid);
            TestEqual(Label + TEXT("callback did not rename template"), Added->ComponentTemplate->GetFName(), CallbackTemplateName);
        }
    }
    // Two outer Modify boundaries, then a post-add GUID-only conflict.
    for (int32 Mode = 0; Mode < 3; ++Mode)
    {
        const FString Label = FString::Printf(TEXT("component identity case %d: "), Mode);
        UPackage* Package = CreatePackage(*(TEXT("/Temp/ComponentAddIdentity_") + FGuid::NewGuid().ToString()));
        UBlueprint* BP = FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(), Package, TEXT("BP_ComponentAddIdentity"),
            BPTYPE_Normal, UBlueprint::StaticClass(), UBlueprintGeneratedClass::StaticClass(), TEXT("ComponentAddModifyTest"));
        if (!TestNotNull(Label + TEXT("fixture Blueprint"), BP)) return false;
        BP->AddToRoot();
        ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };
        USimpleConstructionScript* SCS = BP->SimpleConstructionScript;
        if (!TestNotNull(Label + TEXT("fixture SCS"), SCS)) return false;
        const TArray<USCS_Node*> OriginalNodes = SCS->GetAllNodes();
        const TArray<USCS_Node*> OriginalRoots = SCS->GetRootNodes();
        if (!TestTrue(Label + TEXT("fixture normal Blueprint"), BP->BlueprintType == BPTYPE_Normal)) return false;
        const TSharedRef<FJsonObject> Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("add_component"));
        Op->SetStringField(TEXT("name"), TEXT("RequestedComponent"));
        Op->SetStringField(TEXT("class"), TEXT("SceneComponent"));
        Op->SetBoolField(TEXT("expected_dirty"), Package->IsDirty());
        const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
        int32 Fired = 0;
        bool AttemptInCallback = false;
        bool EffectsInCallback = false;
        USCS_Node* CallbackNode = nullptr;
        UActorComponent* CallbackTemplate = nullptr;
        FGuid OriginalGuid;
        const FGuid ReplacementGuid = FGuid::NewGuid();
        auto ObserveDisclosure = [&]()
        {
            bool Attempt = false;
            AttemptInCallback = Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt;
            const TArray<TSharedPtr<FJsonValue>>* Effects = nullptr;
            EffectsInCallback = Result->TryGetArrayField(TEXT("side_effects"), Effects) && Effects && Effects->Num() > 0;
        };
        UObject* ModifyTarget = Mode == 0 ? static_cast<UObject*>(BP) : static_cast<UObject*>(SCS);
        const FDelegateHandle ModifyHandle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
        {
            if (Mode == 2 || Object != ModifyTarget || Fired != 0 || BP->bBeingCompiled) return;
            ++Fired;
            ObserveDisclosure();
            // Both types are accepted initially; this changes the captured context.
            // No helper, compile, or recursive modification notification.
            BP->BlueprintType = BPTYPE_Const;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectModified.Remove(ModifyHandle); };
        const FDelegateHandle PostHandle = FCoreUObjectDelegates::OnObjectPropertyChanged.AddLambda([&](UObject* Object, FPropertyChangedEvent&)
        {
            if (Mode != 2 || Object != BP || Fired != 0 || BP->bBeingCompiled || BP->SimpleConstructionScript != SCS) return;
            USCS_Node* Added = nullptr;
            int32 Named = 0;
            for (USCS_Node* Node : SCS->GetAllNodes())
                if (IsValid(Node) && Node->GetVariableName() == FName(TEXT("RequestedComponent"))) { Added = Node; ++Named; }
            if (Named != 1 || !Added || OriginalNodes.Contains(Added) || Added->GetOuter() != SCS ||
                CountNode(SCS->GetAllNodes(), Added) != 1 || CountNode(SCS->GetRootNodes(), Added) != 1 ||
                Added->ComponentClass != USceneComponent::StaticClass() || !IsValid(Added->ComponentTemplate) ||
                Added->ComponentTemplate->GetClass() != USceneComponent::StaticClass() ||
                Added->ComponentTemplate->GetFName() != FName(TEXT("RequestedComponent_GEN_VARIABLE")) ||
                !Added->VariableGuid.IsValid() || !ReplacementGuid.IsValid() || Added->VariableGuid == ReplacementGuid) return;
            ++Fired;
            ObserveDisclosure();
            CallbackNode = Added;
            CallbackTemplate = Added->ComponentTemplate;
            OriginalGuid = Added->VariableGuid;
            // Change only the GUID. Names and object identities stay untouched.
            Added->VariableGuid = ReplacementGuid;
        });
        ON_SCOPE_EXIT { FCoreUObjectDelegates::OnObjectPropertyChanged.Remove(PostHandle); };
        // Arm only the selected outer boundary before Apply, never inside a callback.
        if (Mode != 2) FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(ModifyTarget);
        FString Error;
        const bool Accepted = ApplyBlueprintEdit(BP, Op, Result, Error);
        TestEqual(Label + TEXT("callback fired exactly once"), Fired, 1);
        TestTrue(Label + TEXT("attempt visible in callback"), AttemptInCallback);
        TestTrue(Label + TEXT("effects visible in callback"), EffectsInCallback);
        TestFalse(Label + TEXT("callback conflict rejected"), Accepted);
        bool Attempt = false;
        TestTrue(Label + TEXT("attempt retained after rejection"), Result->TryGetBoolField(TEXT("mutation_attempted"), Attempt) && Attempt);
        const TArray<TSharedPtr<FJsonValue>>* Effects = nullptr;
        TestTrue(Label + TEXT("effects retained after rejection"), Result->TryGetArrayField(TEXT("side_effects"), Effects) && Effects && Effects->Num() > 0);
        TestTrue(Label + TEXT("SCS identity retained"), BP->SimpleConstructionScript == SCS);
        if (Mode != 2)
        {
            TestEqual(Label + TEXT("precise outer Modify error"), Error, FString(TEXT("precondition_changed_during_modify")));
            TestTrue(Label + TEXT("callback Blueprint type retained"), BP->BlueprintType == BPTYPE_Const);
            TestTrue(Label + TEXT("AllNodes unchanged with no new node"), SCS->GetAllNodes() == OriginalNodes);
            TestTrue(Label + TEXT("RootNodes unchanged with no new node"), SCS->GetRootNodes() == OriginalRoots);
        }
        else
        {
            TestEqual(Label + TEXT("precise GUID postcondition error"), Error, FString(TEXT("component_add_postcondition_failed_after_mutation")));
            if (!TestNotNull(Label + TEXT("callback node captured"), CallbackNode)) continue;
            TestEqual(Label + TEXT("unique callback node in AllNodes"), CountNode(SCS->GetAllNodes(), CallbackNode), 1);
            TestEqual(Label + TEXT("unique callback node in RootNodes"), CountNode(SCS->GetRootNodes(), CallbackNode), 1);
            TestEqual(Label + TEXT("default root replaced in AllNodes"), SCS->GetAllNodes().Num(), 1);
            TestEqual(Label + TEXT("default root replaced in RootNodes"), SCS->GetRootNodes().Num(), 1);
            TestTrue(Label + TEXT("template identity retained"), CallbackNode->ComponentTemplate == CallbackTemplate);
            TestTrue(Label + TEXT("replacement GUID retained"), CallbackNode->VariableGuid == ReplacementGuid);
            TestTrue(Label + TEXT("original GUID changed"), OriginalGuid.IsValid() && CallbackNode->VariableGuid != OriginalGuid);
            TestEqual(Label + TEXT("variable name unchanged"), CallbackNode->GetVariableName(), FName(TEXT("RequestedComponent")));
            if (TestNotNull(Label + TEXT("template remains valid"), CallbackNode->ComponentTemplate))
                TestEqual(Label + TEXT("template name unchanged"), CallbackNode->ComponentTemplate->GetFName(), FName(TEXT("RequestedComponent_GEN_VARIABLE")));
        }
    }
    return true;
}
#endif
