#if WITH_DEV_AUTOMATION_TESTS
#include "BlueprintReport.h"
#include "WidgetBlueprint.h"
#include "Blueprint/WidgetTree.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Blueprint/UserWidget.h"
#include "Animation/WidgetAnimation.h"
#include "Animation/MovieScene2DTransformSection.h"
#include "Animation/MovieScene2DTransformTrack.h"
#include "Components/CanvasPanel.h"
#include "Components/TextBlock.h"
#include "Components/PanelSlot.h"
#include "MovieScene.h"
#include "Tracks/MovieSceneFloatTrack.h"
#include "Sections/MovieSceneFloatSection.h"
#include "Sections/MovieSceneBoolSection.h"
#include "Misc/AutomationTest.h"
#include <limits>

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FWidgetAnimationStructureTest, "UE427EditorBridge.Widgets.AnimationStructure",
                                 EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FWidgetAnimationStructureTest::RunTest(const FString& Parameters)
{
    UWidgetBlueprint* BP = NewObject<UWidgetBlueprint>(GetTransientPackage());
    BP->WidgetTree = NewObject<UWidgetTree>(BP);
    UCanvasPanel* Root = NewObject<UCanvasPanel>(BP->WidgetTree, TEXT("Root"));
    UTextBlock* Child = NewObject<UTextBlock>(BP->WidgetTree, TEXT("Child"));
    BP->WidgetTree->RootWidget = Root;
    Root->AddChild(Child);
    UWidgetAnimation* Anim = NewObject<UWidgetAnimation>(BP, TEXT("Authored"));
    Anim->MovieScene = NewObject<UMovieScene>(Anim);
    BP->Animations.Add(Anim);
    UMovieScene* Scene = Anim->MovieScene;
    Scene->SetTickResolutionDirectly(FFrameRate(30000, 1001));
    Scene->SetPlaybackRange(TRange<FFrameNumber>(TRangeBound<FFrameNumber>::Inclusive(FFrameNumber(-30)),
                                                 TRangeBound<FFrameNumber>::Exclusive(FFrameNumber(60))),
                            false);
    const FGuid Guid = Scene->AddPossessable(TEXT("Child"), UTextBlock::StaticClass());
    Scene->AddPossessable(TEXT("Unmatched"), UTextBlock::StaticClass());
    const FGuid MatchedGuid = Scene->AddPossessable(TEXT("Matched"), UTextBlock::StaticClass());
    auto AddBinding = [&](FName WidgetName, FName SlotName, bool IsRoot) {
        FWidgetAnimationBinding B;
        B.WidgetName = WidgetName;
        B.SlotWidgetName = SlotName;
        B.bIsRootWidget = IsRoot;
        B.AnimationGuid = Guid;
        Anim->AnimationBindings.Add(B);
    };
    AddBinding(TEXT("Child"), NAME_None, false);
    AddBinding(TEXT("Child"), TEXT("Slot"), false);
    AddBinding(TEXT("Root"), TEXT("Slot"), false);
    AddBinding(TEXT("Absent"), NAME_None, false);
    AddBinding(NAME_None, NAME_None, true);
    FWidgetAnimationBinding Matched;
    Matched.WidgetName = TEXT("Child");
    Matched.AnimationGuid = MatchedGuid;
    Anim->AnimationBindings.Add(Matched);
    UMovieSceneFloatTrack* FloatTrack = Scene->AddTrack<UMovieSceneFloatTrack>(Guid);
    FloatTrack->SetPropertyNameAndPath(TEXT("RenderOpacity"), TEXT("RenderOpacity"));
    UMovieSceneFloatSection* Float = NewObject<UMovieSceneFloatSection>(FloatTrack);
    FloatTrack->AddSection(*Float);
    Float->SetRange(TRange<FFrameNumber>(TRangeBound<FFrameNumber>::Open(), TRangeBound<FFrameNumber>::Inclusive(FFrameNumber(60))));
    FMovieSceneFloatChannel& Curve = const_cast<FMovieSceneFloatChannel&>(Float->GetChannel());
    Curve.SetDefault(0.f);
    Curve.AddConstantKey(FFrameNumber(-30), 0.f);
    Curve.AddLinearKey(FFrameNumber(0), 1.f);
    FMovieSceneTangentData Tangent;
    Tangent.ArriveTangent = 2.f;
    Tangent.LeaveTangentWeight = 3.f;
    Tangent.TangentWeightMode = RCTWM_WeightedLeave;
    Curve.AddCubicKey(FFrameNumber(30), 2.f, RCTM_User, Tangent);
    UMovieSceneBoolSection* Unknown = NewObject<UMovieSceneBoolSection>(FloatTrack);
    FloatTrack->AddSection(*Unknown);
    UMovieScene2DTransformTrack* TransformTrack = Scene->AddTrack<UMovieScene2DTransformTrack>(Guid);
    UMovieScene2DTransformSection* Transform = NewObject<UMovieScene2DTransformSection>(TransformTrack);
    TransformTrack->AddSection(*Transform);
    Transform->SetMask(FMovieScene2DTransformMask(EMovieScene2DTransformChannel::TranslationX));
    Transform->Translation[0].SetDefault(0.f);
    Transform->Scale[0].SetDefault(2.f);
    Transform->Scale[1].SetDefault(3.f);
    Transform->Rotation.SetDefault(std::numeric_limits<float>::infinity());
    Transform->Shear[0].AddLinearKey(FFrameNumber(1), std::numeric_limits<float>::quiet_NaN());
    Transform->Shear[1].AddLinearKey(FFrameNumber(1), 1.f);
    Transform->Shear[1].GetData().GetValues()[0].InterpMode = static_cast<ERichCurveInterpMode>(254);
    UWidgetBlueprintGeneratedClass* Generated =
        NewObject<UWidgetBlueprintGeneratedClass>(GetTransientPackage(), TEXT("AnimationFixtureClass"));
    Generated->SetWidgetTreeArchetype(NewObject<UWidgetTree>(Generated));
    Generated->Animations.Add(NewObject<UWidgetAnimation>(Generated, TEXT("Generated")));
    UWidgetBlueprintGeneratedClass* Parent =
        NewObject<UWidgetBlueprintGeneratedClass>(GetTransientPackage(), TEXT("AnimationFixtureParent"));
    Parent->SetSuperStruct(UUserWidget::StaticClass());
    Parent->SetWidgetTreeArchetype(NewObject<UWidgetTree>(Parent));
    Parent->Animations.Add(NewObject<UWidgetAnimation>(Parent, TEXT("Inherited")));
    Generated->SetSuperStruct(Parent);
    BP->GeneratedClass = Generated;
    TestTrue(TEXT("fixture generated class assigned"), BP->GeneratedClass == Generated);
    TestTrue(TEXT("fixture generated class casts"), Cast<UWidgetBlueprintGeneratedClass>(BP->GeneratedClass) == Generated);
    TestEqual(TEXT("fixture generated animations retained"), Generated->Animations.Num(), 1);
    TestEqual(TEXT("fixture parent animations retained"), Parent->Animations.Num(), 1);
    const bool Dirty = BP->GetOutermost()->IsDirty();
    for (int32 Pass = 0; Pass < 2; ++Pass)
    {
        FJsonObjectRef Report = MakeShared<FJsonObject>();
        bool Partial = false;
        FString Error;
        if (!TestTrue(TEXT("public report"), BuildBlueprintReport(BP, Report, TEXT("full"), {}, Partial, Error)))
            return false;
        TestTrue(TEXT("generated class remains assigned"), BP->GeneratedClass == Generated);
        TestEqual(TEXT("generated animations after report"), Generated->Animations.Num(), 1);
        const TSharedPtr<FJsonObject> Structure = Report->GetObjectField(TEXT("widget_animation_structure"));
        const auto& Authored = Structure->GetArrayField(TEXT("authored"));
        const auto& Compiled = Structure->GetArrayField(TEXT("generated"));
        if (!TestEqual(TEXT("authored count"), Authored.Num(), 1) || !TestEqual(TEXT("generated count"), Compiled.Num(), 2))
            return false;
        const auto A = Authored[0]->AsObject();
        TestEqual(TEXT("authored source"), A->GetStringField(TEXT("source")), FString(TEXT("authored")));
        TestEqual(TEXT("generated source"), Compiled[0]->AsObject()->GetStringField(TEXT("source")), FString(TEXT("generated")));
        TestFalse(TEXT("local generated"), Compiled[0]->AsObject()->GetBoolField(TEXT("inherited")));
        TestTrue(TEXT("parent generated"), Compiled[1]->AsObject()->GetBoolField(TEXT("inherited")));
        TestEqual(TEXT("parent owner"), Compiled[1]->AsObject()->GetStringField(TEXT("owner")), Parent->GetPathName());
        TestEqual(TEXT("parent tree"), Compiled[1]->AsObject()->GetStringField(TEXT("widget_tree_path")),
                  Parent->GetWidgetTreeArchetype()->GetPathName());
        const auto& Bindings = A->GetArrayField(TEXT("animation_bindings"));
        const TCHAR* States[] = {TEXT("resolved_widget"), TEXT("resolved_slot"), TEXT("missing_slot"), TEXT("missing_widget"),
                                 TEXT("root_user_widget")};
        if (!TestEqual(TEXT("binding count"), Bindings.Num(), 6))
            return false;
        for (int32 I = 0; I < 5; ++I)
            TestEqual(TEXT("binding status"), Bindings[I]->AsObject()->GetStringField(TEXT("status")), FString(States[I]));
        TestEqual(TEXT("widget path"), Bindings[0]->AsObject()->GetStringField(TEXT("widget_path")), Child->GetPathName());
        TestEqual(TEXT("slot path"), Bindings[1]->AsObject()->GetStringField(TEXT("slot_path")), Child->Slot->GetPathName());
        TestEqual(TEXT("tick numerator"), int32(A->GetObjectField(TEXT("tick_resolution"))->GetNumberField(TEXT("numerator"))), 30000);
        const auto Lower = A->GetObjectField(TEXT("playback_range"))->GetObjectField(TEXT("lower"));
        TestEqual(TEXT("negative frame"), int32(Lower->GetNumberField(TEXT("frame"))), -30);
        TestTrue(TEXT("tick seconds"), FMath::IsNearlyEqual(Lower->GetNumberField(TEXT("seconds")), -1.001, 0.000001));
        const auto& Tracks = A->GetArrayField(TEXT("movie_scene_bindings"))[0]->AsObject()->GetArrayField(TEXT("tracks"));
        const auto& Sections = Tracks[0]->AsObject()->GetArrayField(TEXT("sections"));
        TestEqual(TEXT("open bound"),
                  Sections[0]->AsObject()->GetObjectField(TEXT("range"))->GetObjectField(TEXT("lower"))->GetStringField(TEXT("type")),
                  FString(TEXT("open")));
        const auto Channel = Sections[0]->AsObject()->GetArrayField(TEXT("channels"))[0]->AsObject();
        TestTrue(TEXT("zero default present"), Channel->GetBoolField(TEXT("has_default")));
        TestEqual(TEXT("zero default"), Channel->GetNumberField(TEXT("default")), 0.0);
        const auto& Keys = Channel->GetArrayField(TEXT("keys"));
        if (TestEqual(TEXT("three keys"), Keys.Num(), 3))
        {
            TestEqual(TEXT("constant interpolation"),
                      int32(Keys[0]->AsObject()->GetObjectField(TEXT("interp_mode"))->GetNumberField(TEXT("raw"))), int32(RCIM_Constant));
            TestEqual(TEXT("linear interpolation"),
                      int32(Keys[1]->AsObject()->GetObjectField(TEXT("interp_mode"))->GetNumberField(TEXT("raw"))), int32(RCIM_Linear));
            TestEqual(TEXT("cubic interpolation"),
                      int32(Keys[2]->AsObject()->GetObjectField(TEXT("interp_mode"))->GetNumberField(TEXT("raw"))), int32(RCIM_Cubic));
            TestEqual(TEXT("tangent mode"), int32(Keys[2]->AsObject()->GetObjectField(TEXT("tangent_mode"))->GetNumberField(TEXT("raw"))),
                      int32(RCTM_User));
            TestEqual(TEXT("arrive tangent"), Keys[2]->AsObject()->GetNumberField(TEXT("arrive_tangent")), 2.0);
            TestEqual(TEXT("leave weight"), Keys[2]->AsObject()->GetNumberField(TEXT("leave_tangent_weight")), 3.0);
        }
        TestEqual(TEXT("opacity property"), Tracks[0]->AsObject()->GetStringField(TEXT("property_name")), FString(TEXT("RenderOpacity")));
        TestEqual(TEXT("duplicate guid association"),
                  A->GetArrayField(TEXT("movie_scene_bindings"))[0]->AsObject()->GetStringField(TEXT("animation_binding_status")),
                  FString(TEXT("ambiguous")));
        TestEqual(TEXT("matched association"),
                  A->GetArrayField(TEXT("movie_scene_bindings"))[2]->AsObject()->GetStringField(TEXT("animation_binding_status")),
                  FString(TEXT("matched")));
        TestEqual(TEXT("unmatched association"),
                  A->GetArrayField(TEXT("movie_scene_bindings"))[1]->AsObject()->GetStringField(TEXT("animation_binding_status")),
                  FString(TEXT("unmatched")));
        TestEqual(TEXT("unknown section"), Sections[1]->AsObject()->GetStringField(TEXT("support")), FString(TEXT("unsupported")));
        const auto& Channels = Tracks[1]->AsObject()->GetArrayField(TEXT("sections"))[0]->AsObject()->GetArrayField(TEXT("channels"));
        if (TestEqual(TEXT("seven transform channels"), Channels.Num(), 7))
        {
            TestTrue(TEXT("mask enabled"), Channels[0]->AsObject()->GetBoolField(TEXT("enabled")));
            TestFalse(TEXT("mask disabled retained"), Channels[1]->AsObject()->GetBoolField(TEXT("enabled")));
            TestFalse(TEXT("absent default"), Channels[1]->AsObject()->GetBoolField(TEXT("has_default")));
            const TCHAR* ChannelNames[] = {TEXT("Translation.X"), TEXT("Translation.Y"), TEXT("Angle"),  TEXT("Scale.X"),
                                           TEXT("Scale.Y"),       TEXT("Shear.X"),       TEXT("Shear.Y")};
            for (int32 I = 0; I < 7; ++I)
                TestEqual(TEXT("channel name"), Channels[I]->AsObject()->GetStringField(TEXT("name")), FString(ChannelNames[I]));
            TestEqual(TEXT("scale x"), Channels[3]->AsObject()->GetNumberField(TEXT("default")), 2.0);
            TestEqual(TEXT("scale y"), Channels[4]->AsObject()->GetNumberField(TEXT("default")), 3.0);
            TestEqual(TEXT("nonfinite default"), Channels[2]->AsObject()->GetObjectField(TEXT("default"))->GetStringField(TEXT("omitted")),
                      FString(TEXT("non_finite")));
            TestEqual(TEXT("nonfinite key"),
                      Channels[5]
                          ->AsObject()
                          ->GetArrayField(TEXT("keys"))[0]
                          ->AsObject()
                          ->GetObjectField(TEXT("value"))
                          ->GetStringField(TEXT("omitted")),
                      FString(TEXT("non_finite")));
            const auto UnknownEnum =
                Channels[6]->AsObject()->GetArrayField(TEXT("keys"))[0]->AsObject()->GetObjectField(TEXT("interp_mode"));
            TestEqual(TEXT("unknown enum raw"), int32(UnknownEnum->GetNumberField(TEXT("raw"))), 254);
            TestEqual(TEXT("unknown enum name"), UnknownEnum->GetStringField(TEXT("name")), FString(TEXT("unknown")));
        }
        TestEqual(TEXT("dirty unchanged"), BP->GetOutermost()->IsDirty(), Dirty);
    }
    return true;
}
#endif
