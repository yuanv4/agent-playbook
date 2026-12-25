#if WITH_DEV_AUTOMATION_TESTS
#include "../BlueprintBatchInternal.h"
#include "../BlueprintStructure.h"
#include "WidgetBlueprint.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Blueprint/WidgetTree.h"
#include "Animation/WidgetAnimation.h"
#include "Components/CanvasPanel.h"
#include "Components/Image.h"
#include "Components/Button.h"
#include "Components/TextBlock.h"
#include "MovieScene.h"
#include "Tracks/MovieSceneFloatTrack.h"
#include "Sections/MovieSceneFloatSection.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_VariableGet.h"
#include "K2Node_VariableSet.h"
#include "K2Node_ComponentBoundEvent.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"

namespace
{
bool ParseBatchJson(const FString& Json, FEditBatch& OutBatch)
{
    TSharedPtr<FJsonObject> Root;
    const auto Reader = TJsonReaderFactory<>::Create(Json);
    if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return false;
    FString Error;
    return ParseBlueprintBatch(Root.ToSharedRef(), OutBatch, Error);
}

UWidgetBlueprint* CreateTempWidgetBlueprint(const FString& Prefix, FString& OutPackageName, UPackage*& OutPackage)
{
    const FString AssetName = Prefix + TEXT("_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    OutPackageName = TEXT("/Temp/") + AssetName;
    OutPackage = CreatePackage(*OutPackageName);
    return Cast<UWidgetBlueprint>(FKismetEditorUtilities::CreateBlueprint(
        UUserWidget::StaticClass(), OutPackage, *AssetName, BPTYPE_Normal,
        UWidgetBlueprint::StaticClass(), UWidgetBlueprintGeneratedClass::StaticClass(), TEXT("WidgetVarAnimTest")));
}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetVariableAndAnimParserTest, "UE427EditorBridge.Stage2.WidgetVariableAndAnimInput",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetVariableAndAnimParserTest::RunTest(const FString&)
{
    const FString Good = TEXT(R"({"expectedDirty":false,"operations":[{"opId":"v1","op":"widget_set_variable","widget":{"name":"Img"},"expected":true,"value":false},{"opId":"v2","op":"widget_set_variable","widget":{"name":"Img"},"expected":false,"value":true},{"opId":"vdet","op":"widget_set_variable","widget":{"path":"/Game/UI/WBP.WBP:WidgetTree.Img"},"expected":true,"value":false},{"opId":"det","op":"widget_detach","widget":{"path":"/Game/UI/WBP.WBP:WidgetTree.Img"}},{"opId":"ar","op":"widget_animation_playback_range","animation":{"name":"animClose"},"expected":{"lower":{"type":"inclusive","frame":-254},"upper":{"type":"exclusive","frame":120001}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":120001}}}]})");
    FEditBatch Batch;
    if (!TestTrue(TEXT("valid batch parses"), ParseBatchJson(Good, Batch))) return false;
    TArray<FOperationResult> Results; Results.SetNum(Batch.Operations.Num());
    TArray<int32> Projection;
    BlueprintBatchImplementation::BuildBlueprintEndProjection({}, Batch.Operations, Results, Projection);
    TestEqual(TEXT("dedup and detach-drop leave v2, det, ar"), Projection.Num(), 3);
    if (Projection.Num() == 3)
    {
        TestEqual(TEXT("v2 kept"), Projection[0], 1);
        TestEqual(TEXT("det dropped vdet"), Projection[1], 3);
        TestEqual(TEXT("ar kept"), Projection[2], 4);
    }

    FEditBatch Rejected;
    TestFalse(TEXT("widget_set_variable requires compileAfter"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"compileAfter":false,"operations":[{"opId":"v","op":"widget_set_variable","widget":{"name":"Img"},"expected":true,"value":false}]})"), Rejected));
    TestFalse(TEXT("widget_set_variable rejects noop"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"v","op":"widget_set_variable","widget":{"name":"Img"},"expected":true,"value":true}]})"), Rejected));
    TestFalse(TEXT("widget_set_variable rejects non-bool"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"v","op":"widget_set_variable","widget":{"name":"Img"},"expected":1,"value":0}]})"), Rejected));
    TestFalse(TEXT("anim range requires compileAfter"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"compileAfter":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":20}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects open value"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}},"value":{"lower":{"type":"open"},"upper":{"type":"exclusive","frame":20}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects empty range"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}},"value":{"lower":{"type":"inclusive","frame":10},"upper":{"type":"exclusive","frame":10}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects inverted range"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}},"value":{"lower":{"type":"exclusive","frame":10},"upper":{"type":"inclusive","frame":10}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects degenerate value"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"open"},"upper":{"type":"open"}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"inclusive","frame":0}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects inclusive upper value"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"open"},"upper":{"type":"open"}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"inclusive","frame":10}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects exclusive lower value"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"open"},"upper":{"type":"open"}},"value":{"lower":{"type":"exclusive","frame":0},"upper":{"type":"exclusive","frame":10}}}]})"), Rejected));
    TestFalse(TEXT("anim range rejects noop"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}}}]})"), Rejected));
    // Reusing Rejected after a compileAfter:false failure proves ParseBlueprintBatch resets Out.
    TestFalse(TEXT("widget_set_variable leaves no stale compileAfter"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"compileAfter":false,"operations":[{"opId":"v","op":"widget_set_variable","widget":{"name":"Img"},"expected":true,"value":false}]})"), Rejected));
    TestTrue(TEXT("anim range allows open expected and resets Out"), ParseBatchJson(TEXT(R"({"expectedDirty":false,"operations":[{"opId":"a","op":"widget_animation_playback_range","animation":{"name":"Anim"},"expected":{"lower":{"type":"open"},"upper":{"type":"open"}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":10}}}]})"), Rejected));
    TestTrue(TEXT("Out.bCompileAfter reset to true"), Rejected.bCompileAfter);
    TestEqual(TEXT("Out.Operations reset to 1"), Rejected.Operations.Num(), 1);
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetSetVariableTest, "UE427EditorBridge.Blueprint.WidgetSetVariable",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetSetVariableTest::RunTest(const FString&)
{
    FString PackageName;
    UPackage* Package = nullptr;
    UWidgetBlueprint* BP = CreateTempWidgetBlueprint(TEXT("WBP_SetVar"), PackageName, Package);
    if (!TestNotNull(TEXT("fixture widget blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };

    UWidgetTree* Tree = BP->WidgetTree;
    UCanvasPanel* Root = Tree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), TEXT("RootCanvas"));
    UImage* Img = Tree->ConstructWidget<UImage>(UImage::StaticClass(), TEXT("TargetImg"));
    UButton* Btn = Tree->ConstructWidget<UButton>(UButton::StaticClass(), TEXT("RefBtn"));
    UTextBlock* Txt = Tree->ConstructWidget<UTextBlock>(UTextBlock::StaticClass(), TEXT("RefTxt"));
    Tree->RootWidget = Root;
    Root->AddChild(Img);
    Root->AddChild(Btn);
    Root->AddChild(Txt);
    Img->bIsVariable = 1;
    Btn->bIsVariable = 1;
    Txt->bIsVariable = 1;

    UWidgetAnimation* Anim = NewObject<UWidgetAnimation>(BP, TEXT("FadeAnim"), RF_Transactional);
    Anim->MovieScene = NewObject<UMovieScene>(Anim, TEXT("MovieScene"), RF_Transactional);
    const FGuid BindingGuid = Anim->MovieScene->AddPossessable(TEXT("TargetImg"), UImage::StaticClass());
    FWidgetAnimationBinding Binding;
    Binding.AnimationGuid = BindingGuid;
    Binding.WidgetName = TEXT("TargetImg");
    Anim->AnimationBindings.Add(Binding);
    BP->Animations.Add(Anim);

    UButton* BoundBtn = Tree->ConstructWidget<UButton>(UButton::StaticClass(), TEXT("TargetBound"));
    Root->AddChild(BoundBtn);
    BoundBtn->bIsVariable = 1;

    UImage* BindSrcImg = Tree->ConstructWidget<UImage>(UImage::StaticClass(), TEXT("BindSrcImg"));
    Root->AddChild(BindSrcImg);
    BindSrcImg->bIsVariable = 1;

    FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::SkipSave);
    if (!TestNotNull(TEXT("generated class"), BP->GeneratedClass.Get())) return false;
    TestNotNull(TEXT("Img starts as property"), FindFProperty<FProperty>(BP->GeneratedClass, TEXT("TargetImg")));

    UEdGraph* EventGraph = BP->UbergraphPages.Num() > 0 ? BP->UbergraphPages[0] : nullptr;
    if (!TestNotNull(TEXT("event graph"), EventGraph)) return false;
    UK2Node_VariableGet* GetBtn = NewObject<UK2Node_VariableGet>(EventGraph);
    EventGraph->AddNode(GetBtn, false, false);
    GetBtn->VariableReference.SetSelfMember(TEXT("RefBtn"));
    GetBtn->AllocateDefaultPins();
    UK2Node_VariableSet* SetTxt = NewObject<UK2Node_VariableSet>(EventGraph);
    EventGraph->AddNode(SetTxt, false, false);
    SetTxt->VariableReference.SetSelfMember(TEXT("RefTxt"));
    SetTxt->AllocateDefaultPins();
    FObjectProperty* BoundProp = FindFProperty<FObjectProperty>(BP->GeneratedClass, TEXT("TargetBound"));
    FMulticastDelegateProperty* OnClickedProp = FindFProperty<FMulticastDelegateProperty>(UButton::StaticClass(), TEXT("OnClicked"));
    if (!TestNotNull(TEXT("bound button prop"), BoundProp) || !TestNotNull(TEXT("OnClicked delegate"), OnClickedProp)) return false;
    UK2Node_ComponentBoundEvent* BoundEvent = NewObject<UK2Node_ComponentBoundEvent>(EventGraph);
    EventGraph->AddNode(BoundEvent, false, false);
    BoundEvent->InitializeComponentBoundEventParams(BoundProp, OnClickedProp);
    BoundEvent->AllocateDefaultPins();
    FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::SkipSave);

    // CAS mismatch rejected before mutation.
    {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"sv","op":"widget_set_variable","widget":{"name":"TargetImg"},"expected":false,"value":true}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"));
        if (!TestTrue(TEXT("parse mismatch batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        TestFalse(TEXT("CAS mismatch fails"), ExecuteBlueprintBatch(PackageName, Batch, Out, Error));
        TestEqual(TEXT("CAS mismatch code"), Error, FString(TEXT("widget_variable_expected_mismatch")));
        TestFalse(TEXT("no mutation on mismatch"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
    }

    // Referenced widgets cannot be cleared.
    for (const TCHAR* Name : { TEXT("RefBtn"), TEXT("RefTxt"), TEXT("TargetBound") })
    {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"sv","op":"widget_set_variable","widget":{"name":"%s"},"expected":true,"value":false}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"), Name);
        if (!TestTrue(TEXT("parse ref batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        TestFalse(FString::Printf(TEXT("reject clearing referenced %s"), Name), ExecuteBlueprintBatch(PackageName, Batch, Out, Error));
        TestEqual(TEXT("referenced error"), Error, FString(TEXT("widget_variable_referenced")));
        TestFalse(TEXT("no mutation on referenced"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
    }

    // Widget referenced via FDelegateEditorBinding::SourceProperty cannot be cleared.
    {
        FDelegateEditorBinding DelegateBinding;
        DelegateBinding.ObjectName = TEXT("TargetBound");
        DelegateBinding.PropertyName = TEXT("ToolTipText");
        DelegateBinding.SourceProperty = TEXT("BindSrcImg");
        BP->Bindings.Add(DelegateBinding);
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"sv","op":"widget_set_variable","widget":{"name":"BindSrcImg"},"expected":true,"value":false}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"));
        if (!TestTrue(TEXT("parse binding ref batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        TestFalse(TEXT("reject clearing binding-referenced BindSrcImg"), ExecuteBlueprintBatch(PackageName, Batch, Out, Error));
        TestEqual(TEXT("binding referenced error"), Error, FString(TEXT("widget_variable_referenced")));
        TestFalse(TEXT("no mutation on binding referenced"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
        BP->Bindings.Pop();
    }

    // Clearing Img (only bound by WidgetAnimation) succeeds and removes generated property.
    {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"sv","op":"widget_set_variable","widget":{"name":"TargetImg"},"expected":true,"value":false}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"));
        if (!TestTrue(TEXT("parse clear batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("clear succeeds"), ExecuteBlueprintBatch(PackageName, Batch, Out, Error))) return false;
        TestFalse(TEXT("Img cleared"), bool(Img->bIsVariable));
        TestEqual(TEXT("end boundary stable"), Out->GetObjectField(TEXT("end_boundary"))->GetStringField(TEXT("status")), FString(TEXT("stable")));
        TestEqual(TEXT("compile ok"), Out->GetObjectField(TEXT("compile"))->GetStringField(TEXT("status")), FString(TEXT("ok")));
        TestNull(TEXT("property removed from generated class"), FindFProperty<FProperty>(BP->GeneratedClass, TEXT("TargetImg")));
    }

    // Restoring Img true restores generated property.
    {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"sv","op":"widget_set_variable","widget":{"name":"TargetImg"},"expected":false,"value":true}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"));
        if (!TestTrue(TEXT("parse restore batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("restore succeeds"), ExecuteBlueprintBatch(PackageName, Batch, Out, Error))) return false;
        TestTrue(TEXT("Img restored"), bool(Img->bIsVariable));
        TestNotNull(TEXT("property restored on generated class"), FindFProperty<FProperty>(BP->GeneratedClass, TEXT("TargetImg")));
    }

    // widget_add followed by widget_set_variable via $ref in the same batch.
    {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"addImg","op":"widget_add","name":"AddedImg","class":"/Script/UMG.Image","parent":{"name":"RootCanvas"},"index":0},{"opId":"clearImg","op":"widget_set_variable","widget":{"$ref":{"opId":"addImg","field":"widget"}},"expected":true,"value":false}]})"), Package->IsDirty() ? TEXT("true") : TEXT("false"));
        if (!TestTrue(TEXT("parse $ref batch"), ParseBatchJson(Json, Batch))) return false;
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("$ref batch succeeds"), ExecuteBlueprintBatch(PackageName, Batch, Out, Error))) return false;
        UWidget* Added = Tree->FindWidget(TEXT("AddedImg"));
        if (!TestNotNull(TEXT("added widget exists"), Added)) return false;
        TestFalse(TEXT("added widget bIsVariable cleared"), bool(Added->bIsVariable));
        TestEqual(TEXT("$ref end boundary stable"), Out->GetObjectField(TEXT("end_boundary"))->GetStringField(TEXT("status")), FString(TEXT("stable")));
        TestEqual(TEXT("$ref compile ok"), Out->GetObjectField(TEXT("compile"))->GetStringField(TEXT("status")), FString(TEXT("ok")));
        TestNull(TEXT("added widget property omitted from generated class"), FindFProperty<FProperty>(BP->GeneratedClass, TEXT("AddedImg")));
    }
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetAnimationPlaybackRangeTest, "UE427EditorBridge.Blueprint.WidgetAnimationPlaybackRange",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetAnimationPlaybackRangeTest::RunTest(const FString&)
{
    FString PackageName;
    UPackage* Package = nullptr;
    UWidgetBlueprint* BP = CreateTempWidgetBlueprint(TEXT("WBP_AnimRange"), PackageName, Package);
    if (!TestNotNull(TEXT("fixture widget blueprint"), BP)) return false;
    BP->AddToRoot();
    ON_SCOPE_EXIT { BP->RemoveFromRoot(); Package->SetDirtyFlag(false); };

    UCanvasPanel* Root = BP->WidgetTree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), TEXT("RootCanvas"));
    BP->WidgetTree->RootWidget = Root;
    UWidgetAnimation* Anim = NewObject<UWidgetAnimation>(BP, TEXT("animClose"), RF_Transactional);
    UMovieScene* Scene = NewObject<UMovieScene>(Anim, TEXT("MovieScene"), RF_Transactional);
    Anim->MovieScene = Scene;
    Scene->SetTickResolutionDirectly(FFrameRate(60000, 1));
    Scene->SetDisplayRate(FFrameRate(20, 1));
    Scene->SetPlaybackRange(TRange<FFrameNumber>(
        TRangeBound<FFrameNumber>::Inclusive(FFrameNumber(-254)),
        TRangeBound<FFrameNumber>::Exclusive(FFrameNumber(120001))), false);
    const FGuid BindingGuid = Scene->AddPossessable(TEXT("RootCanvas"), UCanvasPanel::StaticClass());
    UMovieSceneFloatTrack* FloatTrack = Scene->AddTrack<UMovieSceneFloatTrack>(BindingGuid);
    FloatTrack->SetPropertyNameAndPath(TEXT("RenderOpacity"), TEXT("RenderOpacity"));
    UMovieSceneFloatSection* FloatSection = NewObject<UMovieSceneFloatSection>(FloatTrack);
    FloatTrack->AddSection(*FloatSection);
    const_cast<FMovieSceneFloatChannel&>(FloatSection->GetChannel()).AddLinearKey(FFrameNumber(0), 1.0f);
    BP->Animations.Add(Anim);
    FKismetEditorUtilities::CompileBlueprint(BP, EBlueprintCompileOptions::SkipSave);

    // ReadBlueprintStructure exposes widget_animations metadata.
    {
        TSharedRef<FJsonObject> ReadOut = MakeShared<FJsonObject>(); FString Error;
        if (!TestTrue(TEXT("ReadBlueprintStructure succeeds"), ReadBlueprintStructure(PackageName, ReadOut, Error))) return false;
        const TSharedPtr<FJsonObject> AnimsObj = ReadOut->GetObjectField(TEXT("widget_animations"));
        TestTrue(TEXT("animations complete"), AnimsObj->GetBoolField(TEXT("complete_for_scope")));
        const auto& List = AnimsObj->GetArrayField(TEXT("animations"));
        if (!TestEqual(TEXT("one animation"), List.Num(), 1)) return false;
        const TSharedPtr<FJsonObject> Item = List[0]->AsObject();
        TestEqual(TEXT("tick numerator"), int32(Item->GetObjectField(TEXT("tick_resolution"))->GetNumberField(TEXT("numerator"))), 60000);
        TestEqual(TEXT("display numerator"), int32(Item->GetObjectField(TEXT("display_rate"))->GetNumberField(TEXT("numerator"))), 20);
        TestFalse(TEXT("unlocked"), Item->GetBoolField(TEXT("playback_range_locked")));
        TestFalse(TEXT("writable"), Item->GetBoolField(TEXT("read_only")));
        TestEqual(TEXT("lower frame"), int32(Item->GetObjectField(TEXT("playback_range"))->GetObjectField(TEXT("lower"))->GetNumberField(TEXT("frame"))), -254);
        TestEqual(TEXT("upper frame"), int32(Item->GetObjectField(TEXT("playback_range"))->GetObjectField(TEXT("upper"))->GetNumberField(TEXT("frame"))), 120001);
        TestEqual(TEXT("min keyframe"), int32(Item->GetObjectField(TEXT("keyframe_range"))->GetNumberField(TEXT("min_frame"))), 0);
        TestEqual(TEXT("max keyframe"), int32(Item->GetObjectField(TEXT("keyframe_range"))->GetNumberField(TEXT("max_frame"))), 0);
    }

    auto RunRange = [&](int32 ExpectedLower, FString& OutError, TSharedRef<FJsonObject>& OutReceipt) {
        FEditBatch Batch;
        const FString Json = FString::Printf(TEXT(R"({"expectedDirty":%s,"operations":[{"opId":"ar","op":"widget_animation_playback_range","animation":{"name":"animClose"},"expected":{"lower":{"type":"inclusive","frame":%d},"upper":{"type":"exclusive","frame":120001}},"value":{"lower":{"type":"inclusive","frame":0},"upper":{"type":"exclusive","frame":120001}}}]})"),
            Package->IsDirty() ? TEXT("true") : TEXT("false"), ExpectedLower);
        if (!TestTrue(TEXT("parse anim range batch"), ParseBatchJson(Json, Batch))) return false;
        return ExecuteBlueprintBatch(PackageName, Batch, OutReceipt, OutError);
    };

    // CAS mismatch rejected before mutation.
    {
        FString Error; TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        TestFalse(TEXT("CAS mismatch fails"), RunRange(-100, Error, Out));
        TestEqual(TEXT("CAS mismatch error"), Error, FString(TEXT("widget_animation_playback_range_expected_mismatch")));
        TestFalse(TEXT("no mutation on mismatch"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
    }

    // Locked playback range rejected before mutation.
    {
        Scene->SetPlaybackRangeLocked(true);
        FString Error; TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        TestFalse(TEXT("locked fails"), RunRange(-254, Error, Out));
        TestEqual(TEXT("locked error"), Error, FString(TEXT("widget_animation_playback_range_locked")));
        TestFalse(TEXT("no mutation when locked"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
        Scene->SetPlaybackRangeLocked(false);
    }

    // Read-only MovieScene rejected before mutation.
    {
        Scene->SetReadOnly(true);
        FString Error; TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        TestFalse(TEXT("read only fails"), RunRange(-254, Error, Out));
        TestEqual(TEXT("read only error"), Error, FString(TEXT("widget_animation_read_only")));
        TestFalse(TEXT("no mutation when read only"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
        Scene->SetReadOnly(false);
    }

    // Invalid tick resolution (0/1) rejected before mutation.
    {
        Scene->SetTickResolutionDirectly(FFrameRate(0, 1));
        FString Error; TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        TestFalse(TEXT("invalid tick resolution fails"), RunRange(-254, Error, Out));
        TestEqual(TEXT("invalid tick resolution error"), Error, FString(TEXT("widget_animation_invalid_tick_resolution")));
        TestFalse(TEXT("no mutation on invalid tick resolution"), Out->GetArrayField(TEXT("operation_results"))[0]->AsObject()->GetBoolField(TEXT("mutation_attempted")));
        Scene->SetTickResolutionDirectly(FFrameRate(60000, 1));
    }

    // Valid edit updates authored and compiled generated class MovieScene range.
    {
        FString Error; TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        if (!TestTrue(TEXT("valid edit succeeds"), RunRange(-254, Error, Out))) return false;
        TestEqual(TEXT("end boundary stable"), Out->GetObjectField(TEXT("end_boundary"))->GetStringField(TEXT("status")), FString(TEXT("stable")));
        TestEqual(TEXT("compile ok"), Out->GetObjectField(TEXT("compile"))->GetStringField(TEXT("status")), FString(TEXT("ok")));
        const TRange<FFrameNumber> Expected(TRangeBound<FFrameNumber>::Inclusive(FFrameNumber(0)), TRangeBound<FFrameNumber>::Exclusive(FFrameNumber(120001)));
        TestTrue(TEXT("authored range updated"), Scene->GetPlaybackRange() == Expected);
        UWidgetBlueprintGeneratedClass* GenClass = Cast<UWidgetBlueprintGeneratedClass>(BP->GeneratedClass);
        if (!TestTrue(TEXT("generated animation exists"), GenClass && GenClass->Animations.Num() == 1 && GenClass->Animations[0]->GetMovieScene())) return false;
        TestTrue(TEXT("generated class range updated"), GenClass->Animations[0]->GetMovieScene()->GetPlaybackRange() == Expected);
    }
    return true;
}
#endif
