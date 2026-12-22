#include "BlueprintBatchInternal.h"

namespace BlueprintBatchParsing
{
bool Fields(const TSharedPtr<FJsonObject>& Obj, std::initializer_list<const TCHAR*> Required, std::initializer_list<const TCHAR*> Optional = {})
{
    if (!Obj.IsValid()) return false;
    TSet<FString> Allowed;
    for (const TCHAR* Name : Required) { if (!Obj->HasField(Name)) return false; Allowed.Add(Name); }
    for (const TCHAR* Name : Optional) Allowed.Add(Name);
    for (const auto& Field : Obj->Values) if (!Allowed.Contains(Field.Key)) return false;
    return true;
}
bool Text(const FString& Value, int32 Max = 256)
{
    if (Value.IsEmpty() || Value.Len() > Max || Value.TrimStartAndEnd() != Value) return false;
    for (TCHAR C : Value) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false;
    return true;
}
bool Identifier(const FString& Value)
{
    if (!Text(Value, 100)) return false;
    for (int32 I = 0; I < Value.Len(); ++I) { const TCHAR C = Value[I]; if (!(C == '_' || (C >= 'A' && C <= 'Z') || (C >= 'a' && C <= 'z') || (I && C >= '0' && C <= '9'))) return false; }
    return true;
}
bool Object(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Name, TSharedPtr<FJsonObject>& Out)
{
    const TSharedPtr<FJsonObject>* Ptr = nullptr;
    if (!Parent->TryGetObjectField(Name, Ptr) || !Ptr || !Ptr->IsValid()) return false;
    Out = *Ptr; return true;
}
bool OptionalString(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Key, FString& Out)
{
    if (!Obj->HasField(Key)) return true;
    return Obj->TryGetStringField(Key, Out) && Out.Len() <= 1024;
}
bool OptionalBool(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Key, bool& Out)
{
    return !Obj->HasField(Key) || Obj->TryGetBoolField(Key, Out);
}
bool Integer(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Key, int32& Out)
{
    double N = 0; if (!Obj->TryGetNumberField(Key, N) || N < -1000000 || N > 1000000 || FMath::FloorToDouble(N) != N) return false;
    Out = static_cast<int32>(N); return true;
}
bool Selector(const TSharedPtr<FJsonObject>& Obj, const FString& Expected, const TMap<FString, FString>& Previous, FBatchSelector& Out)
{
    if (!Obj.IsValid() || Obj->Values.Num() != 1) return false;
    FString Value;
    if (Obj->TryGetStringField(TEXT("name"), Value) && Text(Value)) { Out.Kind = FBatchSelector::EKind::Name; Out.Value = Value; return true; }
    if ((Expected == TEXT("widget") || Expected == TEXT("widget_animation")) && Obj->TryGetStringField(TEXT("path"), Value) && Text(Value, 1024) && Value.StartsWith(TEXT("/Game/")) && Value.Contains(TEXT(":"))) { Out.Kind = FBatchSelector::EKind::Path; Out.Value = Value; return true; }
    if (Expected == TEXT("widget_animation")) return false;
    FGuid Guid;
    if (Expected != TEXT("widget") && Obj->TryGetStringField(TEXT("guid"), Value) && FGuid::Parse(Value, Guid) && Guid.IsValid()) { Out.Kind = FBatchSelector::EKind::Guid; Out.Value = Guid.ToString(); return true; }
    TSharedPtr<FJsonObject> Ref;
    if (!Object(Obj, TEXT("$ref"), Ref) || !Fields(Ref, {TEXT("opId"), TEXT("field")}) || !Ref->TryGetStringField(TEXT("opId"), Value) || !Identifier(Value) || !Ref->TryGetStringField(TEXT("field"), Out.Field) || Out.Field != Expected) return false;
    const FString* Published = Previous.Find(Value);
    if (!Published || *Published != Expected) return false;
    Out.Kind = FBatchSelector::EKind::Ref; Out.Value = Value; return true;
}
bool Terminal(const TSharedPtr<FJsonObject>& Obj, FBatchTerminalType& Out)
{
    if (!Fields(Obj, {TEXT("category")}, {TEXT("subcategory"), TEXT("object"), TEXT("isConst"), TEXT("isWeakPointer"), TEXT("isUObjectWrapper")}) || !Obj->TryGetStringField(TEXT("category"), Out.Category) || !Text(Out.Category) || !OptionalString(Obj, TEXT("subcategory"), Out.Subcategory) || !OptionalString(Obj, TEXT("object"), Out.ObjectPath) || (!Out.ObjectPath.IsEmpty() && !Out.ObjectPath.StartsWith(TEXT("/"))) || !OptionalBool(Obj, TEXT("isConst"), Out.bConst) || !OptionalBool(Obj, TEXT("isWeakPointer"), Out.bWeak)) return false;
    bool Wrapper = false; if (!OptionalBool(Obj, TEXT("isUObjectWrapper"), Wrapper) || Wrapper || Out.bConst || Out.bWeak) return false;
    if (!Out.Subcategory.IsEmpty() && (Out.Subcategory != TEXT("self") || (Out.Category != TEXT("object") && Out.Category != TEXT("softobject")) || !Out.ObjectPath.IsEmpty())) return false;
    if (!Out.ObjectPath.IsEmpty() && (Out.Category == TEXT("bool") || Out.Category == TEXT("int") || Out.Category == TEXT("int64") || Out.Category == TEXT("float") || Out.Category == TEXT("name") || Out.Category == TEXT("string") || Out.Category == TEXT("text"))) return false;
    return true;
}
bool VariableType(const TSharedPtr<FJsonObject>& Obj, FBatchVariableType& Out)
{
    if (!Fields(Obj, {TEXT("category"), TEXT("container")}, {TEXT("subcategory"), TEXT("object"), TEXT("valueType"), TEXT("isConst"), TEXT("isWeakPointer"), TEXT("isReference"), TEXT("isUObjectWrapper"), TEXT("member")})) return false;
    auto Key = MakeShared<FJsonObject>();
    for (const TCHAR* Name : {TEXT("category"), TEXT("subcategory"), TEXT("object"), TEXT("isConst"), TEXT("isWeakPointer")}) if (const TSharedPtr<FJsonValue>* V = Obj->Values.Find(Name)) Key->SetField(Name, *V);
    if (!Terminal(Key, Out.Key) || !Obj->TryGetStringField(TEXT("container"), Out.Container) || (Out.Container != TEXT("none") && Out.Container != TEXT("array") && Out.Container != TEXT("set") && Out.Container != TEXT("map")) || !OptionalBool(Obj, TEXT("isReference"), Out.bReference) || !OptionalBool(Obj, TEXT("isUObjectWrapper"), Out.bWrapper)) return false;
    if (Out.bReference || Out.bWrapper || Obj->HasField(TEXT("member")) || ((Out.Container == TEXT("set") || Out.Container == TEXT("map")) && Out.Key.Category == TEXT("bool"))) return false;
    TSharedPtr<FJsonObject> Value;
    if (Out.Container == TEXT("map")) { if (!Object(Obj, TEXT("valueType"), Value) || !Terminal(Value, Out.Value)) return false; Out.bHasValue = true; }
    else if (Obj->HasField(TEXT("valueType"))) return false;
    return true;
}
bool Margin(const TSharedPtr<FJsonObject>& Obj, FMargin& Out)
{
    if (!Fields(Obj, {TEXT("left"), TEXT("top"), TEXT("right"), TEXT("bottom")})) return false;
    double Values[4]; const TCHAR* Keys[] = {TEXT("left"), TEXT("top"), TEXT("right"), TEXT("bottom")};
    for (int32 I = 0; I < 4; ++I) if (!Obj->TryGetNumberField(Keys[I], Values[I]) || !FMath::IsFinite(Values[I]) || !FMath::IsFinite(float(Values[I]))) return false;
    Out = FMargin(float(Values[0]), float(Values[1]), float(Values[2]), float(Values[3])); return true;
}
bool FrameBound(const TSharedPtr<FJsonObject>& Obj, FBatchFrameBound& Out, bool bAllowOpen)
{
    if (!Obj.IsValid() || !Obj->HasTypedField<EJson::String>(TEXT("type"))) return false;
    FString Type; Obj->TryGetStringField(TEXT("type"), Type);
    if (Type == TEXT("open"))
    {
        if (!bAllowOpen || !Fields(Obj, {TEXT("type")})) return false;
        Out.Kind = FBatchFrameBound::EKind::Open; Out.Frame = 0; return true;
    }
    if (Type == TEXT("inclusive")) Out.Kind = FBatchFrameBound::EKind::Inclusive;
    else if (Type == TEXT("exclusive")) Out.Kind = FBatchFrameBound::EKind::Exclusive;
    else return false;
    double Frame = 0;
    if (!Fields(Obj, {TEXT("type"), TEXT("frame")}) || !Obj->HasTypedField<EJson::Number>(TEXT("frame"))
        || !Obj->TryGetNumberField(TEXT("frame"), Frame) || !FMath::IsFinite(Frame)
        || Frame < double(MIN_int32) || Frame > double(MAX_int32) || FMath::FloorToDouble(Frame) != Frame) return false;
    Out.Frame = static_cast<int32>(Frame);
    return true;
}
bool FrameRange(const TSharedPtr<FJsonObject>& Obj, FBatchFrameRange& Out, bool bAllowOpen)
{
    TSharedPtr<FJsonObject> Lower, Upper;
    if (!Fields(Obj, {TEXT("lower"), TEXT("upper")}) || !Object(Obj, TEXT("lower"), Lower) || !Object(Obj, TEXT("upper"), Upper)
        || !FrameBound(Lower, Out.Lower, bAllowOpen) || !FrameBound(Upper, Out.Upper, bAllowOpen)) return false;
    if (!bAllowOpen)
    {
        if (Out.Lower.Kind != FBatchFrameBound::EKind::Inclusive || Out.Upper.Kind != FBatchFrameBound::EKind::Exclusive || Out.Lower.Frame >= Out.Upper.Frame) return false;
    }
    return true;
}
bool SameFrameBound(const FBatchFrameBound& A, const FBatchFrameBound& B)
{
    return A.Kind == B.Kind && (A.Kind == FBatchFrameBound::EKind::Open || A.Frame == B.Frame);
}
bool SameFrameRange(const FBatchFrameRange& A, const FBatchFrameRange& B)
{
    return SameFrameBound(A.Lower, B.Lower) && SameFrameBound(A.Upper, B.Upper);
}
bool Scalar(const TSharedPtr<FJsonObject>& Obj, FComponentScalar& Out)
{
    if (!Obj.IsValid() || !Obj->TryGetStringField(TEXT("type"), Out.Type)) return false;
    if (Out.Type == TEXT("enum")) return Fields(Obj, {TEXT("type"), TEXT("enumPath"), TEXT("value")}) && Obj->TryGetStringField(TEXT("enumPath"), Out.EnumPath) && Text(Out.EnumPath, 1024) && Out.EnumPath.StartsWith(TEXT("/")) && Obj->TryGetStringField(TEXT("value"), Out.Text) && Text(Out.Text, 256);
    if (!Fields(Obj, {TEXT("type"), TEXT("value")})) return false;
    if (Out.Type == TEXT("bool")) return Obj->TryGetBoolField(TEXT("value"), Out.Boolean);
    double Number = 0; if (Out.Type == TEXT("int")) { if (!Obj->TryGetNumberField(TEXT("value"), Number) || !FMath::IsFinite(Number) || Number < MIN_int32 || Number > MAX_int32 || FMath::FloorToDouble(Number) != Number) return false; Out.Integer = int32(Number); return true; }
    if (Out.Type == TEXT("float")) return Obj->TryGetNumberField(TEXT("value"), Out.Number) && FMath::IsFinite(Out.Number) && FMath::IsFinite(float(Out.Number));
    if (Out.Type == TEXT("name") || Out.Type == TEXT("string")) { if (!Obj->TryGetStringField(TEXT("value"), Out.Text) || Out.Text.Len() > 1024) return false; for (TCHAR C : Out.Text) if (C < 0x20 || (C >= 0x7f && C <= 0x9f)) return false; return true; }
    return false;
}
bool Pin(const TSharedPtr<FJsonObject>& Obj, const TMap<FString, FString>& Previous, FBatchPinSelector& Out)
{
    TSharedPtr<FJsonObject> Node;
    return Fields(Obj, {TEXT("node"), TEXT("name"), TEXT("direction")}) && Object(Obj, TEXT("node"), Node) && Selector(Node, TEXT("node"), Previous, Out.Node) && Obj->TryGetStringField(TEXT("name"), Out.Name) && Text(Out.Name) && Obj->TryGetStringField(TEXT("direction"), Out.Direction) && (Out.Direction == TEXT("input") || Out.Direction == TEXT("output"));
}
}

bool ParseBlueprintGraphSelector(const TSharedRef<FJsonObject>& Input, FBatchSelector& Out)
{
    const TMap<FString, FString> NoPrevious;
    return BlueprintBatchParsing::Selector(Input, TEXT("graph"), NoPrevious, Out);
}

bool ParseBlueprintBatch(const TSharedRef<FJsonObject>& Input, FEditBatch& Out, FString& Error)
{
    using namespace BlueprintBatchParsing;
    Error = TEXT("invalid_edit_batch");
    Out = FEditBatch();
    TSharedPtr<FJsonObject> Root = Input;
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    if (!Fields(Root, {TEXT("expectedDirty"), TEXT("operations")}, {TEXT("compileAfter")}) || !Root->TryGetBoolField(TEXT("expectedDirty"), Out.bExpectedDirty) || !OptionalBool(Root, TEXT("compileAfter"), Out.bCompileAfter) || !Root->TryGetArrayField(TEXT("operations"), Values) || !Values || Values->Num() < 1 || Values->Num() > 64) return false;
    TMap<FString, FString> Previous;
    for (const auto& Value : *Values)
    {
        const TSharedPtr<FJsonObject>* ObjectPtr = nullptr; if (!Value.IsValid() || !Value->TryGetObject(ObjectPtr) || !ObjectPtr || !ObjectPtr->IsValid()) return false;
        const TSharedPtr<FJsonObject> Obj = *ObjectPtr; FString Op; FBatchOperation Item;
        if (!Obj->TryGetStringField(TEXT("opId"), Item.OpId) || !Identifier(Item.OpId) || Previous.Contains(Item.OpId) || !Obj->TryGetStringField(TEXT("op"), Op)) return false;
        FString Published;
        if (Op == TEXT("add_variable")) {
            FAddBatchVariable Data; TSharedPtr<FJsonObject> Type;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("name"), TEXT("type")}) || !Obj->TryGetStringField(TEXT("name"), Data.Name) || !Text(Data.Name, 100) || !Object(Obj, TEXT("type"), Type) || !VariableType(Type, Data.Type)) return false;
            Item.Data.Set<FAddBatchVariable>(MoveTemp(Data)); Published = TEXT("variable");
        } else if (Op == TEXT("add_function")) {
            FAddBatchFunction Data;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("name")}) || !Obj->TryGetStringField(TEXT("name"), Data.Name) || !Text(Data.Name, 100)) return false;
            Item.Data.Set<FAddBatchFunction>(MoveTemp(Data)); Published = TEXT("graph");
        } else if (Op == TEXT("add_getter")) {
            FAddBatchGetter Data; TSharedPtr<FJsonObject> Graph, Variable;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("graph"), TEXT("variable"), TEXT("x"), TEXT("y")}) || !Object(Obj, TEXT("graph"), Graph) || !Selector(Graph, TEXT("graph"), Previous, Data.Graph) || !Object(Obj, TEXT("variable"), Variable) || !Selector(Variable, TEXT("variable"), Previous, Data.Variable) || !Integer(Obj, TEXT("x"), Data.X) || !Integer(Obj, TEXT("y"), Data.Y)) return false;
            Item.Data.Set<FAddBatchGetter>(MoveTemp(Data)); Published = TEXT("node");
        } else if (Op == TEXT("add_call")) {
            FAddBatchCall Data; TSharedPtr<FJsonObject> Graph, Function, Selected;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("graph"), TEXT("function"), TEXT("x"), TEXT("y")}) || !Object(Obj, TEXT("graph"), Graph) || !Selector(Graph, TEXT("graph"), Previous, Data.Graph) || !Object(Obj, TEXT("function"), Function) || !Integer(Obj, TEXT("x"), Data.X) || !Integer(Obj, TEXT("y"), Data.Y)) return false;
            if (Fields(Function, {TEXT("local")})) { if (!Object(Function, TEXT("local"), Selected) || !Selector(Selected, TEXT("graph"), Previous, Data.LocalFunction)) return false; }
            else if (Fields(Function, {TEXT("external")})) { if (!Object(Function, TEXT("external"), Selected) || !Fields(Selected, {TEXT("owner"), TEXT("name")}) || !Selected->TryGetStringField(TEXT("owner"), Data.Owner) || !Text(Data.Owner) || !Data.Owner.StartsWith(TEXT("/")) || !Selected->TryGetStringField(TEXT("name"), Data.FunctionName) || !Text(Data.FunctionName)) return false; Data.bExternal = true; }
            else return false;
            Item.Data.Set<FAddBatchCall>(MoveTemp(Data)); Published = TEXT("node");
        } else if (Op == TEXT("connect")) {
            FBatchConnect Data; TSharedPtr<FJsonObject> Graph, A, B;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("graph"), TEXT("a"), TEXT("b")}) || !Object(Obj, TEXT("graph"), Graph) || !Selector(Graph, TEXT("graph"), Previous, Data.Graph) || !Object(Obj, TEXT("a"), A) || !Pin(A, Previous, Data.A) || !Object(Obj, TEXT("b"), B) || !Pin(B, Previous, Data.B)) return false;
            Item.Data.Set<FBatchConnect>(MoveTemp(Data));
        } else if (Op == TEXT("delete_nodes")) {
            FBatchDeleteNodes Data; TSharedPtr<FJsonObject> Graph;
            const TArray<TSharedPtr<FJsonValue>>* Guids = nullptr;
            if (!Out.bCompileAfter || !Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("graph"), TEXT("expectedNodeCount"), TEXT("nodeGuids")})
                || !Object(Obj, TEXT("graph"), Graph) || !ParseBlueprintGraphSelector(Graph.ToSharedRef(), Data.Graph)
                || !Obj->HasTypedField<EJson::Number>(TEXT("expectedNodeCount")) || !Integer(Obj, TEXT("expectedNodeCount"), Data.ExpectedNodeCount)
                || Data.ExpectedNodeCount < 1 || Data.ExpectedNodeCount > 256 || !Obj->TryGetArrayField(TEXT("nodeGuids"), Guids)
                || !Guids || Guids->Num() < 1 || Guids->Num() > Data.ExpectedNodeCount) return false;
            for (const auto& Id : *Guids)
            {
                FGuid Guid;
                if (!Id.IsValid() || Id->Type != EJson::String || !FGuid::Parse(Id->AsString(), Guid) || !Guid.IsValid()
                    || (Id->AsString().Len() != 32 && Id->AsString().Len() != 36) || Data.NodeGuids.Contains(Guid)) return false;
                Data.NodeGuids.Add(Guid);
            }
            Item.Data.Set<FBatchDeleteNodes>(MoveTemp(Data));
        } else if (Op == TEXT("widget_add")) {
            FBatchWidgetAdd Data; TSharedPtr<FJsonObject> Parent;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("name"), TEXT("class")}, {TEXT("parent"), TEXT("index")}) || !Obj->TryGetStringField(TEXT("name"), Data.Name) || !Text(Data.Name, 100) || !Obj->TryGetStringField(TEXT("class"), Data.ClassPath) || !Text(Data.ClassPath, 1024) || !Data.ClassPath.StartsWith(TEXT("/"))) return false;
            if (Obj->HasField(TEXT("parent")) || Obj->HasField(TEXT("index"))) { if (!Object(Obj, TEXT("parent"), Parent) || !Selector(Parent, TEXT("widget"), Previous, Data.Parent) || !Integer(Obj, TEXT("index"), Data.Index) || Data.Index < 0 || Data.Index > 1024) return false; Data.bHasParent = true; }
            Item.Data.Set<FBatchWidgetAdd>(MoveTemp(Data)); Published = TEXT("widget");
        } else if (Op == TEXT("widget_detach")) {
            FBatchWidgetDetach Data; TSharedPtr<FJsonObject> Widget, Parent;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("widget")}, {TEXT("expectedParent")}) || !Object(Obj, TEXT("widget"), Widget) || !Selector(Widget, TEXT("widget"), Previous, Data.Widget)) return false;
            if (Obj->HasField(TEXT("expectedParent"))) { if (!Object(Obj, TEXT("expectedParent"), Parent) || !Selector(Parent, TEXT("widget"), Previous, Data.ExpectedParent)) return false; Data.bHasParent = true; }
            Item.Data.Set<FBatchWidgetDetach>(MoveTemp(Data));
        } else if (Op == TEXT("component_set")) {
            FBatchComponentSet Data; TSharedPtr<FJsonObject> Component, Expected, ValueObject;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("component"), TEXT("property"), TEXT("expected"), TEXT("value")}) || !Object(Obj, TEXT("component"), Component) || !Selector(Component, TEXT("component"), Previous, Data.Component) || Data.Component.Kind == FBatchSelector::EKind::Name || !Obj->TryGetStringField(TEXT("property"), Data.Property) || !Text(Data.Property) || !Object(Obj, TEXT("expected"), Expected) || !Scalar(Expected, Data.Expected) || !Object(Obj, TEXT("value"), ValueObject) || !Scalar(ValueObject, Data.Value) || Data.Expected.Type != Data.Value.Type || Data.Expected.EnumPath != Data.Value.EnumPath) return false;
            Item.Data.Set<FBatchComponentSet>(MoveTemp(Data));
        } else if (Op == TEXT("component_add")) {
            FBatchComponentAdd Data; TSharedPtr<FJsonObject> Parent;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("name"), TEXT("class")}, {TEXT("parent")}) || !Obj->TryGetStringField(TEXT("name"), Data.Name) || !Text(Data.Name, 100) || !Obj->TryGetStringField(TEXT("class"), Data.ClassPath) || !Text(Data.ClassPath, 1024) || !Data.ClassPath.StartsWith(TEXT("/"))) return false;
            if (Obj->HasField(TEXT("parent"))) { if (!Object(Obj, TEXT("parent"), Parent) || !Selector(Parent, TEXT("component"), Previous, Data.Parent) || Data.Parent.Kind == FBatchSelector::EKind::Name) return false; Data.bHasParent = true; }
            Item.Data.Set<FBatchComponentAdd>(MoveTemp(Data)); Published = TEXT("component");
        } else if (Op == TEXT("widget_slot_padding")) {
            FBatchWidgetPadding Data; TSharedPtr<FJsonObject> Widget, Parent, Expected, ValueObject;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("widget"), TEXT("expectedParent"), TEXT("expected"), TEXT("value")}) || !Object(Obj, TEXT("widget"), Widget) || !Selector(Widget, TEXT("widget"), Previous, Data.Widget) || !Object(Obj, TEXT("expectedParent"), Parent) || !Selector(Parent, TEXT("widget"), Previous, Data.ExpectedParent) || !Object(Obj, TEXT("expected"), Expected) || !Margin(Expected, Data.Expected) || !Object(Obj, TEXT("value"), ValueObject) || !Margin(ValueObject, Data.Value)) return false;
            Item.Data.Set<FBatchWidgetPadding>(MoveTemp(Data));
        } else if (Op == TEXT("widget_move")) {
            FBatchWidgetMove Data; TSharedPtr<FJsonObject> Widget, Expected, Parent; double Index = 0;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("widget"), TEXT("expectedParent"), TEXT("parent"), TEXT("index")}) || !Object(Obj, TEXT("widget"), Widget) || !Selector(Widget, TEXT("widget"), Previous, Data.Widget) || !Object(Obj, TEXT("expectedParent"), Expected) || !Selector(Expected, TEXT("widget"), Previous, Data.ExpectedParent) || !Object(Obj, TEXT("parent"), Parent) || !Selector(Parent, TEXT("widget"), Previous, Data.Parent) || !Obj->TryGetNumberField(TEXT("index"), Index) || !FMath::IsFinite(Index) || Index < 0 || Index > 1024 || FMath::FloorToDouble(Index) != Index) return false;
            Data.Index = int32(Index); Item.Data.Set<FBatchWidgetMove>(MoveTemp(Data));
        } else if (Op == TEXT("widget_slot_add")) {
            FBatchWidgetSlotAdd Data; TSharedPtr<FJsonObject> Host, Expected;
            if (!Out.bCompileAfter || !Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("host"), TEXT("slot"), TEXT("name"), TEXT("class")}, {TEXT("expectedContent")}) || !Object(Obj, TEXT("host"), Host) || !Selector(Host, TEXT("widget"), Previous, Data.Host) || !Obj->TryGetStringField(TEXT("slot"), Data.Slot) || !Text(Data.Slot) || !Obj->TryGetStringField(TEXT("name"), Data.Name) || !Text(Data.Name, 100) || !Obj->TryGetStringField(TEXT("class"), Data.ClassPath) || !Text(Data.ClassPath, 1024) || !Data.ClassPath.StartsWith(TEXT("/"))) return false;
            if (Obj->HasField(TEXT("expectedContent"))) { if (!Object(Obj, TEXT("expectedContent"), Expected) || !Selector(Expected, TEXT("widget"), Previous, Data.ExpectedContent)) return false; Data.bHasExpectedContent = true; }
            Item.Data.Set<FBatchWidgetSlotAdd>(MoveTemp(Data)); Published = TEXT("widget");
        } else if (Op == TEXT("widget_slot_clear")) {
            FBatchWidgetSlotClear Data; TSharedPtr<FJsonObject> Host, Expected;
            if (!Out.bCompileAfter || !Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("host"), TEXT("slot"), TEXT("expectedContent")}) || !Object(Obj, TEXT("host"), Host) || !Selector(Host, TEXT("widget"), Previous, Data.Host) || !Obj->TryGetStringField(TEXT("slot"), Data.Slot) || !Text(Data.Slot) || !Object(Obj, TEXT("expectedContent"), Expected) || !Selector(Expected, TEXT("widget"), Previous, Data.ExpectedContent)) return false;
            Item.Data.Set<FBatchWidgetSlotClear>(MoveTemp(Data));
        } else if (Op == TEXT("widget_set_variable")) {
            FBatchWidgetSetVariable Data; TSharedPtr<FJsonObject> Widget;
            if (!Out.bCompileAfter || !Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("widget"), TEXT("expected"), TEXT("value")})
                || !Object(Obj, TEXT("widget"), Widget) || !Selector(Widget, TEXT("widget"), Previous, Data.Widget)
                || !Obj->HasTypedField<EJson::Boolean>(TEXT("expected")) || !Obj->HasTypedField<EJson::Boolean>(TEXT("value"))
                || !Obj->TryGetBoolField(TEXT("expected"), Data.bExpected) || !Obj->TryGetBoolField(TEXT("value"), Data.bValue)
                || Data.bExpected == Data.bValue) return false;
            Item.Data.Set<FBatchWidgetSetVariable>(MoveTemp(Data));
        } else if (Op == TEXT("widget_animation_playback_range")) {
            FBatchWidgetAnimationPlaybackRange Data; TSharedPtr<FJsonObject> Animation, Expected, ValueObject;
            if (!Out.bCompileAfter || !Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("animation"), TEXT("expected"), TEXT("value")})
                || !Object(Obj, TEXT("animation"), Animation) || !Selector(Animation, TEXT("widget_animation"), Previous, Data.Animation)
                || !Object(Obj, TEXT("expected"), Expected) || !FrameRange(Expected, Data.Expected, true)
                || !Object(Obj, TEXT("value"), ValueObject) || !FrameRange(ValueObject, Data.Value, false)
                || SameFrameRange(Data.Expected, Data.Value)) return false;
            Item.Data.Set<FBatchWidgetAnimationPlaybackRange>(MoveTemp(Data));
        } else if (Op == TEXT("unlua_bind")) {
            FBatchUnLuaBind Data;
            if (!Fields(Obj, {TEXT("opId"), TEXT("op"), TEXT("expectedModule"), TEXT("module")})
                || !Obj->HasTypedField<EJson::String>(TEXT("expectedModule")) || !Obj->HasTypedField<EJson::String>(TEXT("module"))
                || !Obj->TryGetStringField(TEXT("expectedModule"), Data.ExpectedModule)
                || !Obj->TryGetStringField(TEXT("module"), Data.Module)
                || !BlueprintBatchImplementation::IsUnLuaModuleName(Data.Module)
                || (!Data.ExpectedModule.IsEmpty() && !BlueprintBatchImplementation::IsUnLuaModuleName(Data.ExpectedModule))
                || Data.ExpectedModule.Equals(Data.Module, ESearchCase::CaseSensitive)) return false;
            Item.Data.Set<FBatchUnLuaBind>(MoveTemp(Data));
        } else return false;
        Previous.Add(Item.OpId, Published); Out.Operations.Add(MoveTemp(Item));
    }
    Error.Empty(); return true;
}
