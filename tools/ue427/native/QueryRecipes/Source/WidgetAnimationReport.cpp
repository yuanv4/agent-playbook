#include "WidgetAnimationReport.h"
#include "BridgeUtils.h"
#include "WidgetBlueprint.h"
#include "Blueprint/WidgetTree.h"
#include "Blueprint/WidgetBlueprintGeneratedClass.h"
#include "Animation/WidgetAnimation.h"
#include "Animation/MovieScene2DTransformSection.h"
#include "Components/Widget.h"
#include "Components/PanelSlot.h"
#include "MovieScene.h"
#include "MovieSceneBinding.h"
#include "MovieSceneTrack.h"
#include "Sections/MovieSceneFloatSection.h"
#include "Tracks/MovieScenePropertyTrack.h"

namespace
{
void Number(const FJsonObjectRef& Object, const TCHAR* Name, double Value)
{
    if (FMath::IsFinite(Value))
        Object->SetNumberField(Name, Value);
    else
    {
        FJsonObjectRef Omitted = MakeShared<FJsonObject>();
        Omitted->SetStringField(TEXT("omitted"), TEXT("non_finite"));
        Object->SetObjectField(Name, Omitted);
    }
}
FJsonObjectRef EnumValue(const UEnum* Enum, int64 Raw)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetNumberField(TEXT("raw"), Raw);
    const FString Name = Enum ? Enum->GetNameStringByValue(Raw) : FString();
    Result->SetStringField(TEXT("name"), Name.IsEmpty() ? TEXT("unknown") : Name);
    return Result;
}
FJsonObjectRef Rate(FFrameRate Value)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetNumberField(TEXT("numerator"), Value.Numerator);
    Result->SetNumberField(TEXT("denominator"), Value.Denominator);
    return Result;
}
void Seconds(const FJsonObjectRef& Object, int32 Frame, FFrameRate Tick)
{
    if (Tick.Numerator > 0 && Tick.Denominator > 0)
        Number(Object, TEXT("seconds"), double(Frame) * Tick.Denominator / Tick.Numerator);
    else
        Object->SetStringField(TEXT("seconds_status"), TEXT("invalid_tick_resolution"));
}
FJsonObjectRef Bound(const TRangeBound<FFrameNumber>& Value, FFrameRate Tick)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetStringField(TEXT("type"), Value.IsOpen() ? TEXT("open") : Value.IsInclusive() ? TEXT("inclusive") : TEXT("exclusive"));
    if (!Value.IsOpen())
    {
        const int32 Frame = Value.GetValue().Value;
        Result->SetNumberField(TEXT("frame"), Frame);
        Seconds(Result, Frame, Tick);
    }
    return Result;
}
FJsonObjectRef Range(TRange<FFrameNumber> Value, FFrameRate Tick)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetObjectField(TEXT("lower"), Bound(Value.GetLowerBound(), Tick));
    Result->SetObjectField(TEXT("upper"), Bound(Value.GetUpperBound(), Tick));
    return Result;
}
FJsonObjectRef Channel(const FMovieSceneFloatChannel& Value, const TCHAR* Name, bool Enabled, FFrameRate Tick)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetStringField(TEXT("name"), Name);
    Result->SetBoolField(TEXT("enabled"), Enabled);
    const TOptional<float> Default = Value.GetDefault();
    Result->SetBoolField(TEXT("has_default"), Default.IsSet());
    if (Default.IsSet())
        Number(Result, TEXT("default"), Default.GetValue());
    Result->SetObjectField(TEXT("pre_infinity_extrapolation"), EnumValue(StaticEnum<ERichCurveExtrapolation>(), Value.PreInfinityExtrap));
    Result->SetObjectField(TEXT("post_infinity_extrapolation"), EnumValue(StaticEnum<ERichCurveExtrapolation>(), Value.PostInfinityExtrap));
    const auto Times = Value.GetTimes();
    const auto Values = Value.GetValues();
    FJsonValues Keys;
    Result->SetBoolField(TEXT("key_arrays_complete"), Times.Num() == Values.Num());
    for (int32 Index = 0; Index < FMath::Min(Times.Num(), Values.Num()); ++Index)
    {
        const FMovieSceneFloatValue& V = Values[Index];
        FJsonObjectRef Key = MakeShared<FJsonObject>();
        Key->SetNumberField(TEXT("frame"), Times[Index].Value);
        Seconds(Key, Times[Index].Value, Tick);
        Number(Key, TEXT("value"), V.Value);
        Key->SetObjectField(TEXT("interp_mode"), EnumValue(StaticEnum<ERichCurveInterpMode>(), V.InterpMode));
        Key->SetObjectField(TEXT("tangent_mode"), EnumValue(StaticEnum<ERichCurveTangentMode>(), V.TangentMode));
        Key->SetObjectField(TEXT("tangent_weight_mode"), EnumValue(StaticEnum<ERichCurveTangentWeightMode>(), V.Tangent.TangentWeightMode));
        Number(Key, TEXT("arrive_tangent"), V.Tangent.ArriveTangent);
        Number(Key, TEXT("leave_tangent"), V.Tangent.LeaveTangent);
        Number(Key, TEXT("arrive_tangent_weight"), V.Tangent.ArriveTangentWeight);
        Number(Key, TEXT("leave_tangent_weight"), V.Tangent.LeaveTangentWeight);
        Keys.Add(MakeShared<FJsonValueObject>(Key));
    }
    Result->SetArrayField(TEXT("keys"), Keys);
    return Result;
}
FJsonObjectRef Section(UMovieSceneSection* Value, FFrameRate Tick)
{
    FJsonObjectRef Result = MakeShared<FJsonObject>();
    Result->SetStringField(TEXT("path"), ObjectPath(Value));
    Result->SetStringField(TEXT("class"), ObjectPath(Value->GetClass()));
    Result->SetObjectField(TEXT("range"), Range(Value->GetRange(), Tick));
    Result->SetBoolField(TEXT("active"), Value->IsActive());
    Result->SetNumberField(TEXT("row"), Value->GetRowIndex());
    const FOptionalMovieSceneBlendType Blend = Value->GetBlendType();
    if (Blend.IsValid())
        Result->SetObjectField(TEXT("blend"), EnumValue(StaticEnum<EMovieSceneBlendType>(), static_cast<int64>(Blend.Get())));
    else
        Result->SetField(TEXT("blend"), MakeShared<FJsonValueNull>());
    FJsonValues Channels;
    if (const UMovieSceneFloatSection* Float = Cast<UMovieSceneFloatSection>(Value))
    {
        Result->SetStringField(TEXT("support"), TEXT("float"));
        Channels.Add(MakeShared<FJsonValueObject>(Channel(Float->GetChannel(), TEXT("value"), true, Tick)));
    }
    else if (const UMovieScene2DTransformSection* Transform = Cast<UMovieScene2DTransformSection>(Value))
    {
        Result->SetStringField(TEXT("support"), TEXT("2d_transform"));
        const FMovieSceneFloatChannel* Fields[] = {&Transform->Translation[0], &Transform->Translation[1], &Transform->Rotation,
                                                   &Transform->Scale[0],       &Transform->Scale[1],       &Transform->Shear[0],
                                                   &Transform->Shear[1]};
        const TCHAR* Names[] = {TEXT("Translation.X"), TEXT("Translation.Y"), TEXT("Angle"),  TEXT("Scale.X"),
                                TEXT("Scale.Y"),       TEXT("Shear.X"),       TEXT("Shear.Y")};
        const uint32 Mask = static_cast<uint32>(Transform->GetMask().GetChannels());
        Result->SetNumberField(TEXT("mask_raw"), Mask);
        for (int32 I = 0; I < 7; ++I)
            Channels.Add(MakeShared<FJsonValueObject>(Channel(*Fields[I], Names[I], (Mask & (1u << I)) != 0, Tick)));
    }
    else
        Result->SetStringField(TEXT("support"), TEXT("unsupported"));
    Result->SetArrayField(TEXT("channels"), Channels);
    return Result;
}
FJsonValues Tracks(const TArray<UMovieSceneTrack*>& Values, FFrameRate Tick)
{
    FJsonValues Items;
    for (UMovieSceneTrack* Track : Values)
        if (Track)
        {
            FJsonObjectRef Item = MakeShared<FJsonObject>();
            Item->SetStringField(TEXT("path"), ObjectPath(Track));
            Item->SetStringField(TEXT("class"), ObjectPath(Track->GetClass()));
            if (const UMovieScenePropertyTrack* Property = Cast<UMovieScenePropertyTrack>(Track))
            {
                Item->SetStringField(TEXT("property_name"), Property->GetPropertyName().ToString());
                Item->SetStringField(TEXT("property_path"), Property->GetPropertyPath().ToString());
            }
            FJsonValues Sections;
            for (UMovieSceneSection* S : Track->GetAllSections())
                if (S)
                    Sections.Add(MakeShared<FJsonValueObject>(Section(S, Tick)));
            Item->SetArrayField(TEXT("sections"), Sections);
            Items.Add(MakeShared<FJsonValueObject>(Item));
        }
    return Items;
}
FJsonObjectRef Animation(UWidgetAnimation* Value, UObject* Owner, UWidgetTree* Tree, const TCHAR* Source)
{
    FJsonObjectRef Item = MakeShared<FJsonObject>();
    Item->SetStringField(TEXT("source"), Source);
    Item->SetStringField(TEXT("owner"), ObjectPath(Owner));
    Item->SetStringField(TEXT("widget_tree_path"), ObjectPath(Tree));
    Item->SetStringField(TEXT("path"), ObjectPath(Value));
    Item->SetStringField(TEXT("name"), Value->GetName());
    FJsonValues WidgetBindings;
    TArray<UWidget*> Widgets;
    if (Tree)
        Tree->GetAllWidgets(Widgets);
    for (const FWidgetAnimationBinding& Binding : Value->GetBindings())
    {
        FJsonObjectRef B = MakeShared<FJsonObject>();
        B->SetStringField(TEXT("guid"), Binding.AnimationGuid.ToString());
        B->SetStringField(TEXT("widget_name"), Binding.WidgetName.ToString());
        B->SetStringField(TEXT("slot_widget_name"), Binding.SlotWidgetName.ToString());
        B->SetBoolField(TEXT("is_root_widget"), Binding.bIsRootWidget);
        TArray<UWidget*> Matches;
        for (UWidget* Widget : Widgets)
            if (Widget && Widget->GetFName() == Binding.WidgetName)
                Matches.Add(Widget);
        const TCHAR* State = Binding.bIsRootWidget             ? TEXT("root_user_widget")
                             : !Tree                           ? TEXT("tree_unavailable")
                             : Matches.Num() > 1               ? TEXT("ambiguous")
                             : Matches.Num() == 0              ? TEXT("missing_widget")
                             : Binding.SlotWidgetName.IsNone() ? TEXT("resolved_widget")
                             : Matches[0]->Slot                ? TEXT("resolved_slot")
                                                               : TEXT("missing_slot");
        B->SetStringField(TEXT("status"), State);
        if (!Binding.bIsRootWidget && Matches.Num() == 1)
        {
            B->SetStringField(TEXT("widget_path"), ObjectPath(Matches[0]));
            if (!Binding.SlotWidgetName.IsNone() && Matches[0]->Slot)
                B->SetStringField(TEXT("slot_path"), ObjectPath(Matches[0]->Slot));
        }
        WidgetBindings.Add(MakeShared<FJsonValueObject>(B));
    }
    Item->SetArrayField(TEXT("animation_bindings"), WidgetBindings);
    UMovieScene* Scene = Value->GetMovieScene();
    Item->SetStringField(TEXT("movie_scene_path"), ObjectPath(Scene));
    Item->SetBoolField(TEXT("movie_scene_available"), Scene != nullptr);
    FJsonValues Bindings, Master;
    if (Scene)
    {
        const FFrameRate Tick = Scene->GetTickResolution();
        Item->SetObjectField(TEXT("tick_resolution"), Rate(Tick));
        Item->SetObjectField(TEXT("display_rate"), Rate(Scene->GetDisplayRate()));
        Item->SetObjectField(TEXT("playback_range"), Range(Scene->GetPlaybackRange(), Tick));
        for (const FMovieSceneBinding& Binding : Scene->GetBindings())
        {
            FJsonObjectRef B = MakeShared<FJsonObject>();
            B->SetStringField(TEXT("guid"), Binding.GetObjectGuid().ToString());
            B->SetStringField(TEXT("name"), Binding.GetName());
            int32 MatchingBindings = 0;
            for (const FWidgetAnimationBinding& WidgetBinding : Value->GetBindings())
                if (WidgetBinding.AnimationGuid == Binding.GetObjectGuid())
                    ++MatchingBindings;
            B->SetNumberField(TEXT("animation_binding_count"), MatchingBindings);
            B->SetStringField(TEXT("animation_binding_status"), MatchingBindings == 0   ? TEXT("unmatched")
                                                                : MatchingBindings == 1 ? TEXT("matched")
                                                                                        : TEXT("ambiguous"));
            B->SetArrayField(TEXT("tracks"), Tracks(Binding.GetTracks(), Tick));
            Bindings.Add(MakeShared<FJsonValueObject>(B));
        }
        Master = Tracks(Scene->GetMasterTracks(), Tick);
    }
    Item->SetArrayField(TEXT("movie_scene_bindings"), Bindings);
    Item->SetArrayField(TEXT("master_tracks"), Master);
    return Item;
}
} // namespace
void AddWidgetAnimationStructure(UWidgetBlueprint* Blueprint, const TSharedRef<FJsonObject>& Report)
{
    if (!Blueprint)
        return;
    FJsonObjectRef Structure = MakeShared<FJsonObject>();
    Structure->SetNumberField(TEXT("version"), 1);
    Structure->SetStringField(TEXT("source"), TEXT("resident_editor_objects"));
    FJsonValues Scope, Limitations;
    AddString(Scope, TEXT("float_sections"));
    AddString(Scope, TEXT("umg_2d_transform_sections"));
    AddString(Limitations, TEXT("Stored structure only; no runtime evaluation, curve reconstruction or authored/generated consistency is "
                                "implied. Unsupported section channels are not inspected."));
    AddString(Limitations,
              TEXT("Binding matches cover only widgets reachable from the resident tree root, not detached objects or runtime resolution. "
                   "Root denotes the runtime user widget; slot names only request the matched widget's existing slot."));
    Structure->SetArrayField(TEXT("supported_scope"), Scope);
    Structure->SetArrayField(TEXT("limitations"), Limitations);
    FJsonValues Authored, Generated;
    for (UWidgetAnimation* Value : Blueprint->Animations)
        if (Value)
            Authored.Add(MakeShared<FJsonValueObject>(Animation(Value, Blueprint, Blueprint->WidgetTree, TEXT("authored"))));
    for (UClass* Owner = Blueprint->GeneratedClass; Owner; Owner = Owner->GetSuperClass())
    {
        UWidgetBlueprintGeneratedClass* Class = Cast<UWidgetBlueprintGeneratedClass>(Owner);
        if (!Class)
            break;
        for (UWidgetAnimation* Value : Class->Animations)
            if (Value)
            {
                FJsonObjectRef Item = Animation(Value, Class, Class->GetWidgetTreeArchetype(), TEXT("generated"));
                Item->SetBoolField(TEXT("inherited"), Owner != Blueprint->GeneratedClass);
                Generated.Add(MakeShared<FJsonValueObject>(Item));
            }
    }
    Structure->SetArrayField(TEXT("authored"), Authored);
    Structure->SetArrayField(TEXT("generated"), Generated);
    Report->SetObjectField(TEXT("widget_animation_structure"), Structure);
}
