#include "ActorBatch.h"
#include "Editor.h"
#include "Editor/TransBuffer.h"
#include "Components/ActorComponent.h"
#include "Components/SceneComponent.h"
#include "Engine/Engine.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "Misc/PackageName.h"
#include "UObject/EnumProperty.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"
#include "UObject/UObjectGlobals.h"

namespace ActorBatchImpl
{
bool Fail(FString& Error, const TCHAR* Code) { Error = Code; return false; }

bool Ready(const UObject* Object)
{
    return IsValid(Object) && !Object->HasAnyFlags(RF_NeedLoad | RF_NeedPostLoad | RF_NeedPostLoadSubobjects);
}

bool ValidText(const FString& Value, int32 MaxLen, bool bRequireTrimmed = true, bool bAllowEmpty = false)
{
    if (!bAllowEmpty && Value.IsEmpty()) return false;
    if (Value.Len() > MaxLen) return false;
    if (bRequireTrimmed && Value.TrimStartAndEnd() != Value) return false;
    for (int32 I = 0; I < Value.Len(); ++I)
    {
        const TCHAR C = Value[I];
        if (C < 0x20 || (C >= 0x7F && C <= 0x9F)) return false;
    }
    return true;
}

bool ValidIdentifier(const FString& Value)
{
    if (Value.IsEmpty() || Value.Len() > 100) return false;
    for (int32 I = 0; I < Value.Len(); ++I)
    {
        const TCHAR C = Value[I];
        const bool Ok = (C >= 'A' && C <= 'Z') || (C >= 'a' && C <= 'z') || C == '_' || (I > 0 && C >= '0' && C <= '9');
        if (!Ok) return false;
    }
    return true;
}

bool ExactKeys(const TSharedRef<FJsonObject>& Obj, const TSet<FString>& Required, const TSet<FString>& Optional = {})
{
    for (const FString& Key : Required) if (!Obj->HasField(Key)) return false;
    for (const auto& Pair : Obj->Values) if (!Required.Contains(Pair.Key) && !Optional.Contains(Pair.Key)) return false;
    return true;
}

bool ParseActorSelector(const TSharedPtr<FJsonObject>& Obj, FActorSelector& Out)
{
    if (!Obj.IsValid() || Obj->Values.Num() != 1) return false;
    if (Obj->HasField(TEXT("objectPath")))
    {
        FString Val;
        if (!Obj->TryGetStringField(TEXT("objectPath"), Val) || !ValidText(Val, 1024) || !Val.StartsWith(TEXT("/")) || !Val.Contains(TEXT(":"))) return false;
        Out.Kind = FActorSelector::EKind::ObjectPath;
        Out.Value = Val;
        return true;
    }
    if (Obj->HasField(TEXT("label")))
    {
        FString Val;
        if (!Obj->TryGetStringField(TEXT("label"), Val) || !ValidText(Val, 256)) return false;
        Out.Kind = FActorSelector::EKind::Label;
        Out.Value = Val;
        return true;
    }
    return false;
}

bool ParseVec3(const TSharedRef<FJsonObject>& Obj, const TCHAR* Field, float& X, float& Y, float& Z)
{
    const TArray<TSharedPtr<FJsonValue>>* Arr = nullptr;
    if (!Obj->TryGetArrayField(Field, Arr) || !Arr || Arr->Num() != 3) return false;
    double D[3] = { 0, 0, 0 };
    for (int32 I = 0; I < 3; ++I)
    {
        if (!(*Arr)[I].IsValid() || (*Arr)[I]->Type != EJson::Number || !(*Arr)[I]->TryGetNumber(D[I])) return false;
        const float F = float(D[I]);
        if (!FMath::IsFinite(D[I]) || !FMath::IsFinite(F) || double(F) != D[I]) return false;
    }
    X = float(D[0]); Y = float(D[1]); Z = float(D[2]);
    return true;
}

bool ParseTransform(const TSharedPtr<FJsonObject>& Obj, FActorTransformValue& Out)
{
    if (!Obj.IsValid() || !ExactKeys(Obj.ToSharedRef(), { TEXT("location"), TEXT("rotation"), TEXT("scale") })) return false;
    float LX, LY, LZ, RP = 0.0f, RY = 0.0f, RR = 0.0f, SX = 0.0f, SY = 0.0f, SZ = 0.0f;
    if (!ParseVec3(Obj.ToSharedRef(), TEXT("location"), LX, LY, LZ) ||
        !ParseVec3(Obj.ToSharedRef(), TEXT("rotation"), RP, RY, RR) ||
        !ParseVec3(Obj.ToSharedRef(), TEXT("scale"), SX, SY, SZ)) return false;
    Out.Location = FVector(LX, LY, LZ);
    Out.Rotation = FRotator(RP, RY, RR);
    Out.Scale = FVector(SX, SY, SZ);
    return true;
}

bool ParseScalar(const TSharedPtr<FJsonObject>& Obj, FComponentScalar& Out)
{
    Out = FComponentScalar();
    if (!Obj.IsValid()) return false;
    FString Type;
    if (!Obj->TryGetStringField(TEXT("type"), Type)) return false;
    Out.Type = Type;
    if (Type == TEXT("enum"))
    {
        if (!ExactKeys(Obj.ToSharedRef(), { TEXT("type"), TEXT("enumPath"), TEXT("value") })) return false;
        if (!Obj->TryGetStringField(TEXT("enumPath"), Out.EnumPath) || !ValidText(Out.EnumPath, 1024) || !Out.EnumPath.StartsWith(TEXT("/"))) return false;
        if (!Obj->TryGetStringField(TEXT("value"), Out.Text) || !ValidText(Out.Text, 256)) return false;
        return true;
    }
    if (!ExactKeys(Obj.ToSharedRef(), { TEXT("type"), TEXT("value") })) return false;
    const TSharedPtr<FJsonValue>* Val = Obj->Values.Find(TEXT("value"));
    if (!Val || !Val->IsValid()) return false;
    if (Type == TEXT("bool")) return (*Val)->Type == EJson::Boolean && (*Val)->TryGetBool(Out.Boolean);
    if (Type == TEXT("int"))
    {
        double D = 0;
        if ((*Val)->Type != EJson::Number || !(*Val)->TryGetNumber(D) || !FMath::IsFinite(D) || FMath::FloorToDouble(D) != D || D < -2147483648.0 || D > 2147483647.0) return false;
        Out.Integer = int32(D);
        return true;
    }
    if (Type == TEXT("float"))
    {
        double D = 0;
        if ((*Val)->Type != EJson::Number || !(*Val)->TryGetNumber(D) || !FMath::IsFinite(D) || !FMath::IsFinite(float(D)) || double(float(D)) != D) return false;
        Out.Number = double(float(D));
        return true;
    }
    if (Type == TEXT("name") || Type == TEXT("string"))
    {
        return (*Val)->Type == EJson::String && (*Val)->TryGetString(Out.Text) && ValidText(Out.Text, 1024, false, true);
    }
    return false;
}

bool AllowedStruct(UScriptStruct* Struct)
{
    return Struct == TBaseStructure<FVector>::Get() || Struct == TBaseStructure<FRotator>::Get() || Struct == TBaseStructure<FTransform>::Get() || Struct == TBaseStructure<FLinearColor>::Get();
}

bool LocateInstanceProperty(UObject* Target, const FString& Path, FComponentPropertyLocation& Out, FString& Error)
{
    Out = FComponentPropertyLocation();
    if (!IsValid(Target) || Path.IsEmpty() || Path.Len() > 256) return Fail(Error, TEXT("actor_property_invalid"));
    TArray<FString> Parts;
    Path.ParseIntoArray(Parts, TEXT("."), false);
    if (Parts.Num() < 1 || Parts.Num() > 4) return Fail(Error, TEXT("actor_property_invalid"));
    UStruct* Owner = Target->GetClass();
    void* Container = Target;
    for (int32 I = 0; I < Parts.Num(); ++I)
    {
        if (Parts[I].IsEmpty() || Parts[I].Len() > 100) return Fail(Error, TEXT("actor_property_invalid"));
        FProperty* Property = FindFProperty<FProperty>(Owner, *Parts[I]);
        if (!Property || Property->ArrayDim != 1 || Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnInstance | CPF_Transient | CPF_Deprecated) || !Property->HasAnyPropertyFlags(CPF_Edit))
            return Fail(Error, TEXT("actor_property_not_editable"));
        void* Address = Property->ContainerPtrToValuePtr<void>(Container);
        if (!Address) return Fail(Error, TEXT("actor_property_invalid"));
        Out.Chain.Add(Property);
        if (I + 1 == Parts.Num())
        {
            Out.Leaf = Property;
            Out.Address = Address;
            return true;
        }
        FStructProperty* Struct = CastField<FStructProperty>(Property);
        if (!Struct || !AllowedStruct(Struct->Struct)) return Fail(Error, TEXT("actor_property_unsupported"));
        Owner = Struct->Struct;
        Container = Address;
    }
    return Fail(Error, TEXT("actor_property_invalid"));
}

bool ValidComponentScalarForWire(const FComponentScalar& Value)
{
    if (Value.Type == TEXT("bool") || Value.Type == TEXT("int")) return true;
    if (Value.Type == TEXT("float")) return FMath::IsFinite(Value.Number) && FMath::IsFinite(float(Value.Number));
    if (Value.Type == TEXT("name") || Value.Type == TEXT("string")) return ValidText(Value.Text, 1024, false, true);
    if (Value.Type == TEXT("enum")) return ValidText(Value.EnumPath, 1024) && Value.EnumPath.StartsWith(TEXT("/")) && ValidText(Value.Text, 256);
    return false;
}

UWorld* ResolveCurrentEditorWorld(const FString& WorldPackagePath, FString& Error)
{
    if (!IsInGameThread() || IsAsyncLoading()) { Error = TEXT("invalid_world_state"); return nullptr; }
    if (!GEditor || !Ready(GEditor)) { Error = TEXT("world_unavailable"); return nullptr; }
    UWorld* Found = nullptr;
    int32 EditorCount = 0;
    for (const FWorldContext& Context : GEditor->GetWorldContexts())
    {
        UWorld* ContextWorld = Context.World();
        if (ContextWorld && !Ready(ContextWorld)) { Error = TEXT("invalid_world_state"); return nullptr; }
        if (Context.WorldType == EWorldType::PIE || (ContextWorld && ContextWorld->WorldType == EWorldType::PIE))
        {
            Error = TEXT("actor_batch_pie_active");
            return nullptr;
        }
        if (Context.WorldType == EWorldType::Editor && ContextWorld && ContextWorld->WorldType == EWorldType::Editor)
        {
            Found = ContextWorld;
            ++EditorCount;
        }
    }
    if (EditorCount == 0) { Error = TEXT("world_unavailable"); return nullptr; }
    if (EditorCount != 1) { Error = TEXT("world_ambiguous"); return nullptr; }
    if (!Ready(Found->GetOutermost())) { Error = TEXT("invalid_world_state"); return nullptr; }
    if (!Found->GetOutermost()->GetName().Equals(WorldPackagePath, ESearchCase::CaseSensitive))
    {
        Error = TEXT("world_not_current");
        return nullptr;
    }
    for (const ULevel* Level : Found->GetLevels())
    {
        if (!Ready(Level) || !Ready(Level->GetOutermost()) || Level->OwningWorld != Found)
        {
            Error = TEXT("invalid_world_state");
            return nullptr;
        }
    }
    return Found;
}

AActor* ResolveActor(UWorld* World, const FActorSelector& Selector, FString& Error)
{
    if (!World) { Error = TEXT("world_unavailable"); return nullptr; }
    AActor* Found = nullptr;
    for (ULevel* Level : World->GetLevels())
    {
        if (!Ready(Level) || Level->OwningWorld != World) { Error = TEXT("invalid_world_state"); return nullptr; }
        for (AActor* Actor : Level->Actors)
        {
            if (!Actor || Actor->IsPendingKill() || Actor->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject)) continue;
            if (!Ready(Actor) || Actor->GetLevel() != Level || Actor->GetWorld() != World) continue;
            const bool Match = Selector.Kind == FActorSelector::EKind::ObjectPath
                ? Actor->GetPathName().Equals(Selector.Value, ESearchCase::CaseSensitive)
                : Actor->GetActorLabel().Equals(Selector.Value, ESearchCase::CaseSensitive);
            if (Match)
            {
                if (Found) { Error = TEXT("actor_selector_ambiguous"); return nullptr; }
                Found = Actor;
            }
        }
    }
    if (!Found) Error = TEXT("actor_not_found");
    return Found;
}

UActorComponent* ResolveActorComponent(AActor* Actor, const FString& Selector, FString& Error)
{
    if (!IsValid(Actor)) { Error = TEXT("actor_not_found"); return nullptr; }
    UActorComponent* Found = nullptr;
    const bool bPath = Selector.StartsWith(TEXT("/")) && Selector.Contains(TEXT(":"));
    for (UActorComponent* Comp : Actor->GetComponents())
    {
        if (!Comp || Comp->IsPendingKill() || Comp->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject)) continue;
        if (!Ready(Comp) || Comp->GetOwner() != Actor) continue;
        const bool Match = bPath ? Comp->GetPathName().Equals(Selector, ESearchCase::CaseSensitive) : Comp->GetName().Equals(Selector, ESearchCase::CaseSensitive);
        if (Match)
        {
            if (Found) { Error = TEXT("actor_component_ambiguous"); return nullptr; }
            Found = Comp;
        }
    }
    if (!Found) Error = TEXT("actor_component_not_found");
    return Found;
}

bool ReadTransform(USceneComponent* Root, bool bWorldSpace, FActorTransformValue& Out)
{
    if (!IsValid(Root)) return false;
    if (bWorldSpace)
    {
        Out.Location = Root->GetComponentLocation();
        Out.Rotation = Root->GetComponentRotation();
        Out.Scale = Root->GetComponentScale();
    }
    else
    {
        Out.Location = Root->GetRelativeLocation();
        Out.Rotation = Root->GetRelativeRotation();
        Out.Scale = Root->GetRelativeScale3D();
    }
    return !Out.Location.ContainsNaN() && !Out.Rotation.ContainsNaN() && !Out.Scale.ContainsNaN();
}

bool SameTransform(const FActorTransformValue& A, const FActorTransformValue& B)
{
    return A.Location.X == B.Location.X && A.Location.Y == B.Location.Y && A.Location.Z == B.Location.Z
        && A.Rotation.Pitch == B.Rotation.Pitch && A.Rotation.Yaw == B.Rotation.Yaw && A.Rotation.Roll == B.Rotation.Roll
        && A.Scale.X == B.Scale.X && A.Scale.Y == B.Scale.Y && A.Scale.Z == B.Scale.Z;
}

TSharedRef<FJsonObject> TransformJson(const FActorTransformValue& T)
{
    auto Out = MakeShared<FJsonObject>();
    Out->SetArrayField(TEXT("location"), { MakeShared<FJsonValueNumber>(T.Location.X), MakeShared<FJsonValueNumber>(T.Location.Y), MakeShared<FJsonValueNumber>(T.Location.Z) });
    Out->SetArrayField(TEXT("rotation"), { MakeShared<FJsonValueNumber>(T.Rotation.Pitch), MakeShared<FJsonValueNumber>(T.Rotation.Yaw), MakeShared<FJsonValueNumber>(T.Rotation.Roll) });
    Out->SetArrayField(TEXT("scale"), { MakeShared<FJsonValueNumber>(T.Scale.X), MakeShared<FJsonValueNumber>(T.Scale.Y), MakeShared<FJsonValueNumber>(T.Scale.Z) });
    return Out;
}

void BuildEditChain(const FComponentPropertyLocation& Location, FEditPropertyChain& Chain)
{
    for (FProperty* Property : Location.Chain) Chain.AddTail(Property);
    Chain.SetActivePropertyNode(Location.Leaf);
    Chain.SetActiveMemberPropertyNode(Location.Chain[0]);
}

bool ActorInWorld(UWorld* World, AActor* Actor)
{
    if (!IsValid(World) || !IsValid(Actor) || Actor->IsPendingKill() || !Ready(Actor)) return false;
    ULevel* Level = Actor->GetLevel();
    return IsValid(Level) && Level->OwningWorld == World && World->GetLevels().Contains(Level) && Level->Actors.Contains(Actor);
}

TSharedPtr<FJsonObject> ObserveEndOp(UWorld* World, const FActorBatchOperation& Op, const FString& ResolvedActorPath)
{
    if (!IsValid(World) || ResolvedActorPath.IsEmpty()) return nullptr;
    FActorSelector ByPath; ByPath.Kind = FActorSelector::EKind::ObjectPath; ByPath.Value = ResolvedActorPath;
    FString Ignored;
    AActor* Actor = ResolveActor(World, ByPath, Ignored);
    if (Op.Data.IsType<FActorDeleteOp>())
    {
        if (Actor || Ignored != TEXT("actor_not_found")) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("delete"));
        Out->SetStringField(TEXT("actor_path"), ResolvedActorPath);
        Out->SetBoolField(TEXT("exists"), false);
        return Out;
    }
    if (!Actor) return nullptr;

    if (Op.Data.IsType<FActorSetTransformOp>())
    {
        const auto& D = Op.Data.Get<FActorSetTransformOp>();
        USceneComponent* Root = Actor->GetRootComponent();
        FActorTransformValue Cur;
        if (!IsValid(Root) || Root->GetOwner() != Actor || !ReadTransform(Root, D.bWorldSpace, Cur)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("transform"));
        Out->SetStringField(TEXT("actor_path"), Actor->GetPathName());
        Out->SetStringField(TEXT("space"), D.bWorldSpace ? TEXT("world") : TEXT("relative"));
        Out->SetObjectField(TEXT("transform"), TransformJson(Cur));
        return Out;
    }
    if (Op.Data.IsType<FActorSetPropertyOp>())
    {
        const auto& D = Op.Data.Get<FActorSetPropertyOp>();
        UObject* Target = Actor;
        if (!D.Component.IsEmpty())
        {
            Target = ResolveActorComponent(Actor, D.Component, Ignored);
            if (!Target) return nullptr;
        }
        FComponentPropertyLocation Loc;
        FComponentScalar Cur;
        if (!LocateInstanceProperty(Target, D.Property, Loc, Ignored) || !ReadComponentScalar(Loc, Cur, Ignored) || !ValidComponentScalarForWire(Cur)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("property"));
        Out->SetStringField(TEXT("actor_path"), Actor->GetPathName());
        Out->SetStringField(TEXT("target_path"), Target->GetPathName());
        Out->SetStringField(TEXT("property"), D.Property);
        Out->SetObjectField(TEXT("value"), ComponentScalarJson(Cur));
        return Out;
    }
    if (Op.Data.IsType<FActorSetAttachmentOp>())
    {
        USceneComponent* Root = Actor->GetRootComponent();
        if (!IsValid(Root) || Root->GetOwner() != Actor) return nullptr;
        AActor* Parent = Actor->GetAttachParentActor();
        const FName Socket = Actor->GetAttachParentSocketName();
        const FString SocketStr = Socket.IsNone() ? FString() : Socket.ToString();
        if (!ValidText(SocketStr, 256, true, true)) return nullptr;
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("attachment"));
        Out->SetStringField(TEXT("actor_path"), Actor->GetPathName());
        Out->SetStringField(TEXT("parent_path"), IsValid(Parent) ? Parent->GetPathName() : FString());
        Out->SetStringField(TEXT("socket"), SocketStr);
        return Out;
    }
    if (Op.Data.IsType<FActorSpawnOp>())
    {
        auto Out = MakeShared<FJsonObject>();
        Out->SetStringField(TEXT("kind"), TEXT("spawn"));
        Out->SetStringField(TEXT("actor_path"), ResolvedActorPath);
        Out->SetBoolField(TEXT("exists"), Actor != nullptr && !Actor->IsPendingKill());
        return Out;
    }
    return nullptr;
}
}

bool ParseActorBatch(const TSharedRef<FJsonObject>& Input, FActorEditBatch& Out, FString& Error)
{
    using namespace ActorBatchImpl;
    Out = FActorEditBatch();
    Error = TEXT("invalid_actor_batch");
    if (!ExactKeys(Input, { TEXT("expectedDirty"), TEXT("operations") })) return false;
    if (!Input->TryGetBoolField(TEXT("expectedDirty"), Out.bExpectedDirty)) return false;
    const TArray<TSharedPtr<FJsonValue>>* Ops = nullptr;
    if (!Input->TryGetArrayField(TEXT("operations"), Ops) || !Ops || Ops->Num() < 1 || Ops->Num() > 64) return false;
    TSet<FString> SeenIds;
    for (const TSharedPtr<FJsonValue>& EntryVal : *Ops)
    {
        if (!EntryVal.IsValid() || EntryVal->Type != EJson::Object) return false;
        const TSharedRef<FJsonObject> Obj = EntryVal->AsObject().ToSharedRef();
        FString OpId, OpName;
        if (!Obj->TryGetStringField(TEXT("opId"), OpId) || !ValidIdentifier(OpId) || SeenIds.Contains(OpId)) return false;
        if (!Obj->TryGetStringField(TEXT("op"), OpName)) return false;
        SeenIds.Add(OpId);

        FActorBatchOperation Op;
        Op.OpId = OpId;
        if (OpName == TEXT("set_transform"))
        {
            if (!ExactKeys(Obj, { TEXT("opId"), TEXT("op"), TEXT("actor"), TEXT("space"), TEXT("expected"), TEXT("value") })) return false;
            FActorSetTransformOp Data;
            const TSharedPtr<FJsonObject>* ActorObj = nullptr;
            const TSharedPtr<FJsonObject>* ExpObj = nullptr;
            const TSharedPtr<FJsonObject>* ValObj = nullptr;
            FString Space;
            if (!Obj->TryGetObjectField(TEXT("actor"), ActorObj) || !ParseActorSelector(*ActorObj, Data.Actor)) return false;
            if (!Obj->TryGetStringField(TEXT("space"), Space) || (Space != TEXT("relative") && Space != TEXT("world"))) return false;
            Data.bWorldSpace = Space == TEXT("world");
            if (!Obj->TryGetObjectField(TEXT("expected"), ExpObj) || !ParseTransform(*ExpObj, Data.Expected)) return false;
            if (!Obj->TryGetObjectField(TEXT("value"), ValObj) || !ParseTransform(*ValObj, Data.Value)) return false;
            Op.Data.Set<FActorSetTransformOp>(Data);
        }
        else if (OpName == TEXT("set_property"))
        {
            if (!ExactKeys(Obj, { TEXT("opId"), TEXT("op"), TEXT("actor"), TEXT("property"), TEXT("expected"), TEXT("value") }, { TEXT("component") })) return false;
            FActorSetPropertyOp Data;
            const TSharedPtr<FJsonObject>* ActorObj = nullptr;
            const TSharedPtr<FJsonObject>* ExpObj = nullptr;
            const TSharedPtr<FJsonObject>* ValObj = nullptr;
            if (!Obj->TryGetObjectField(TEXT("actor"), ActorObj) || !ParseActorSelector(*ActorObj, Data.Actor)) return false;
            if (Obj->HasField(TEXT("component")) && (!Obj->TryGetStringField(TEXT("component"), Data.Component) || !ValidText(Data.Component, 1024))) return false;
            if (!Obj->TryGetStringField(TEXT("property"), Data.Property) || !ValidText(Data.Property, 256)) return false;
            if (!Obj->TryGetObjectField(TEXT("expected"), ExpObj) || !ParseScalar(*ExpObj, Data.Expected)) return false;
            if (!Obj->TryGetObjectField(TEXT("value"), ValObj) || !ParseScalar(*ValObj, Data.Value)) return false;
            if (Data.Expected.Type != Data.Value.Type || Data.Expected.EnumPath != Data.Value.EnumPath) return false;
            Op.Data.Set<FActorSetPropertyOp>(Data);
        }
        else if (OpName == TEXT("set_attachment"))
        {
            if (!ExactKeys(Obj, { TEXT("opId"), TEXT("op"), TEXT("actor") }, { TEXT("expectedParent"), TEXT("parent"), TEXT("expectedSocket"), TEXT("socket"), TEXT("keepWorldTransform") })) return false;
            FActorSetAttachmentOp Data;
            const TSharedPtr<FJsonObject>* ActorObj = nullptr;
            if (!Obj->TryGetObjectField(TEXT("actor"), ActorObj) || !ParseActorSelector(*ActorObj, Data.Actor)) return false;
            if (Obj->HasField(TEXT("expectedParent")))
            {
                const TSharedPtr<FJsonValue>* Field = Obj->Values.Find(TEXT("expectedParent"));
                if (!Field || !Field->IsValid()) return false;
                if ((*Field)->Type != EJson::Null)
                {
                    if ((*Field)->Type != EJson::Object || !ParseActorSelector((*Field)->AsObject(), Data.ExpectedParent)) return false;
                    Data.bHasExpectedParent = true;
                }
            }
            if (Obj->HasField(TEXT("parent")))
            {
                const TSharedPtr<FJsonValue>* Field = Obj->Values.Find(TEXT("parent"));
                if (!Field || !Field->IsValid()) return false;
                if ((*Field)->Type != EJson::Null)
                {
                    if ((*Field)->Type != EJson::Object || !ParseActorSelector((*Field)->AsObject(), Data.Parent)) return false;
                    Data.bHasParent = true;
                }
            }
            if (Obj->HasField(TEXT("expectedSocket")))
            {
                if (!Obj->TryGetStringField(TEXT("expectedSocket"), Data.ExpectedSocket) || !ValidText(Data.ExpectedSocket, 256, true, true)) return false;
                if (!Data.bHasExpectedParent && !Data.ExpectedSocket.IsEmpty()) return false;
            }
            if (Obj->HasField(TEXT("socket")))
            {
                if (!Obj->TryGetStringField(TEXT("socket"), Data.Socket) || !ValidText(Data.Socket, 256, true, true)) return false;
                if (!Data.bHasParent && !Data.Socket.IsEmpty()) return false;
            }
            if (Obj->HasField(TEXT("keepWorldTransform")) && !Obj->TryGetBoolField(TEXT("keepWorldTransform"), Data.bKeepWorldTransform)) return false;
            Op.Data.Set<FActorSetAttachmentOp>(Data);
        }
        else if (OpName == TEXT("spawn_actor"))
        {
            const TSet<FString> Allowed = { TEXT("opId"), TEXT("op"), TEXT("classPath"), TEXT("label"), TEXT("transform"), TEXT("folder") };
            for (const auto& F : Obj->Values) if (!Allowed.Contains(F.Key)) return false;
            FActorSpawnOp Data;
            if (!Obj->TryGetStringField(TEXT("classPath"), Data.ClassPath) || Data.ClassPath.Len() < 2 || Data.ClassPath.Len() > 1024 || !Data.ClassPath.StartsWith(TEXT("/"))) return false;
            if (Obj->HasField(TEXT("label"))) { if (!Obj->TryGetStringField(TEXT("label"), Data.Label) || Data.Label.IsEmpty() || Data.Label.Len() > 256) return false; Data.bHasLabel = true; }
            if (Obj->HasField(TEXT("transform"))) { const TSharedPtr<FJsonObject>* TObj = nullptr; if (!Obj->TryGetObjectField(TEXT("transform"), TObj) || !TObj || !TObj->IsValid() || !ParseTransform(TObj->ToSharedRef(), Data.Transform)) return false; Data.bHasTransform = true; }
            if (Obj->HasField(TEXT("folder"))) { if (!Obj->TryGetStringField(TEXT("folder"), Data.Folder) || Data.Folder.IsEmpty() || Data.Folder.Len() > 256) return false; Data.bHasFolder = true; }
            Op.Data.Set<FActorSpawnOp>(Data);
        }
        else if (OpName == TEXT("delete_actor"))
        {
            const TSet<FString> Allowed = { TEXT("opId"), TEXT("op"), TEXT("actor"), TEXT("expectedClass") };
            for (const auto& F : Obj->Values) if (!Allowed.Contains(F.Key)) return false;
            FActorDeleteOp Data;
            const TSharedPtr<FJsonObject>* ActorObj = nullptr;
            if (!Obj->TryGetObjectField(TEXT("actor"), ActorObj) || !ActorObj || !ActorObj->IsValid() || !ParseActorSelector(*ActorObj, Data.Actor)) return false;
            if (Obj->HasField(TEXT("expectedClass"))) { if (!Obj->TryGetStringField(TEXT("expectedClass"), Data.ExpectedClass) || Data.ExpectedClass.Len() < 2 || Data.ExpectedClass.Len() > 1024 || !Data.ExpectedClass.StartsWith(TEXT("/"))) return false; Data.bHasExpectedClass = true; }
            Op.Data.Set<FActorDeleteOp>(Data);
        }
        else return false;
        Out.Operations.Add(MoveTemp(Op));
    }
    Error.Reset();
    return true;
}

bool ExecuteActorBatch(const FString& WorldPackagePath, const FActorEditBatch& Batch, const TSharedRef<FJsonObject>& Out, FString& Error)
{
    using namespace ActorBatchImpl;
    Error.Reset();

    struct FOpState
    {
        FString OpId;
        FString Status = TEXT("not_executed");
        FString Error;
        FString ActorPath;
        FString TargetPath;
        bool bMutationAttempted = false;
        bool bWriteAttempted = false;
    };
    TArray<FOpState> Items;
    Items.SetNum(Batch.Operations.Num());
    for (int32 I = 0; I < Batch.Operations.Num(); ++I) Items[I].OpId = Batch.Operations[I].OpId;

    bool bPossiblyModified = false;
    bool bWriteAttempted = false;
    bool bTransactionClosed = false;
    FString EndBoundaryStatus = TEXT("not_checked");
    TArray<TSharedPtr<FJsonValue>> EndObservations;
    FString WorldObjectPath = WorldPackagePath + TEXT(".") + FPackageName::GetShortName(WorldPackagePath);

    UWorld* World = nullptr;
    if (!GEditor || !Cast<UTransBuffer>(GEditor->Trans) || GUndo || GIsTransacting || GEditor->IsTransactionActive())
    {
        Error = TEXT("actor_batch_context_unavailable");
    }
    else
    {
        World = ResolveCurrentEditorWorld(WorldPackagePath, Error);
    }

    if (World && Error.IsEmpty())
    {
        WorldObjectPath = World->GetPathName();
        if (World->GetOutermost()->IsDirty() != Batch.bExpectedDirty)
        {
            Error = TEXT("actor_batch_dirty_mismatch");
        }
    }

    if (World && Error.IsEmpty())
    {
        UTransBuffer* Buffer = Cast<UTransBuffer>(GEditor->Trans);
        const TWeakObjectPtr<UTransBuffer> Transactor(Buffer);
        const TWeakObjectPtr<UWorld> WorldId(World);
        const TWeakObjectPtr<UPackage> WorldPackage(World->GetOutermost());
        const int32 StartDepth = Buffer->ActiveCount;
        const int32 BeginDepth = GEditor->BeginTransaction(TEXT("UE427EditorBridge"), FText::FromString(TEXT("UE427 Actor Batch")), nullptr);
        const FGuid TransactionId = GUndo ? GUndo->GetContext().TransactionId : FGuid();

        auto Owned = [&]() {
            return GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && GUndo && TransactionId.IsValid() && GUndo->GetContext().TransactionId == TransactionId;
        };
        auto Active = [&]() {
            return Owned() && BeginDepth == StartDepth && Buffer->ActiveCount == StartDepth + 1;
        };
        auto WorldStable = [&]() {
            FString Ignored;
            return Active() && WorldId.IsValid() && WorldPackage.IsValid() && WorldId->GetOutermost() == WorldPackage.Get() && ResolveCurrentEditorWorld(WorldPackagePath, Ignored) == WorldId.Get();
        };

        if (!Active())
        {
            Error = TEXT("actor_batch_transaction_unavailable");
        }
        else
        {
            for (int32 I = 0; I < Batch.Operations.Num(); ++I)
            {
                const FActorBatchOperation& Op = Batch.Operations[I];
                FOpState& Item = Items[I];
                FString OpError;
                bool bOk = false;

                if (!WorldStable())
                {
                    OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                }
                else if (Op.Data.IsType<FActorSetTransformOp>())
                {
                    const auto& D = Op.Data.Get<FActorSetTransformOp>();
                    AActor* Actor = ResolveActor(WorldId.Get(), D.Actor, OpError);
                    if (Actor)
                    {
                        Item.ActorPath = Actor->GetPathName();
                        Item.TargetPath = Item.ActorPath;
                        USceneComponent* Root = Actor->GetRootComponent();
                        FActorTransformValue Cur;
                        if (!IsValid(Root) || Root->GetOwner() != Actor || !ReadTransform(Root, D.bWorldSpace, Cur))
                        {
                            OpError = TEXT("actor_root_component_unavailable");
                        }
                        else if (!SameTransform(Cur, D.Expected))
                        {
                            OpError = TEXT("actor_transform_expected_mismatch");
                        }
                        else
                        {
                            const TWeakObjectPtr<AActor> ActorId(Actor);
                            const TWeakObjectPtr<USceneComponent> RootId(Root);
                            Item.bMutationAttempted = true;
                            bPossiblyModified = true;
                            ActorId->SetFlags(RF_Transactional);
                            ActorId->Modify();
                            if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid() || ActorId->GetRootComponent() != RootId.Get())
                            {
                                OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                            }
                            else
                            {
                                RootId->SetFlags(RF_Transactional);
                                RootId->Modify();
                                if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid() || ActorId->GetRootComponent() != RootId.Get())
                                {
                                    OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                }
                                else
                                {
                                    FActorTransformValue PreWriteCur;
                                    if (!ReadTransform(RootId.Get(), D.bWorldSpace, PreWriteCur) || !SameTransform(PreWriteCur, D.Expected))
                                    {
                                        OpError = TEXT("actor_context_changed");
                                    }
                                    else
                                    {
                                        Item.bWriteAttempted = true;
                                        bWriteAttempted = true;
                                        if (D.bWorldSpace) RootId->SetWorldLocationAndRotation(D.Value.Location, D.Value.Rotation);
                                        else RootId->SetRelativeLocationAndRotation(D.Value.Location, D.Value.Rotation);
                                        if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid() || ActorId->GetRootComponent() != RootId.Get())
                                        {
                                            OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                        }
                                        else
                                        {
                                            if (D.bWorldSpace) RootId->SetWorldScale3D(D.Value.Scale);
                                            else RootId->SetRelativeScale3D(D.Value.Scale);
                                            if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid() || ActorId->GetRootComponent() != RootId.Get())
                                            {
                                                OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                            }
                                            else
                                            {
                                                ActorId->PostEditMove(true);
                                                if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid() || ActorId->GetRootComponent() != RootId.Get())
                                                {
                                                    OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                                }
                                                else
                                                {
                                                    FActorTransformValue After;
                                                    if (!ReadTransform(RootId.Get(), D.bWorldSpace, After))
                                                    {
                                                        OpError = TEXT("actor_transform_postcondition_failed");
                                                    }
                                                    else
                                                    {
                                                        bOk = true;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                else if (Op.Data.IsType<FActorSetPropertyOp>())
                {
                    const auto& D = Op.Data.Get<FActorSetPropertyOp>();
                    AActor* Actor = ResolveActor(WorldId.Get(), D.Actor, OpError);
                    if (Actor)
                    {
                        Item.ActorPath = Actor->GetPathName();
                        UObject* Target = Actor;
                        if (!D.Component.IsEmpty()) Target = ResolveActorComponent(Actor, D.Component, OpError);
                        if (Target)
                        {
                            Item.TargetPath = Target->GetPathName();
                            FComponentPropertyLocation Loc;
                            if (!LocateInstanceProperty(Target, D.Property, Loc, OpError))
                            {
                            }
                            else if (!ValidateComponentScalar(Loc, D.Value, OpError))
                            {
                            }
                            else if (!MatchesComponentScalar(Loc, D.Expected))
                            {
                                OpError = TEXT("actor_property_expected_mismatch");
                            }
                            else
                            {
                                const TWeakObjectPtr<AActor> ActorId(Actor);
                                const TWeakObjectPtr<UObject> TargetId(Target);
                                Item.bMutationAttempted = true;
                                bPossiblyModified = true;
                                if (!TargetId->CanEditChange(Loc.Leaf))
                                {
                                    OpError = TEXT("actor_property_not_editable");
                                }
                                else if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !TargetId.IsValid())
                                {
                                    OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                }
                                else
                                {
                                    TargetId->SetFlags(RF_Transactional);
                                    TargetId->Modify();
                                    if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !TargetId.IsValid() || !LocateInstanceProperty(TargetId.Get(), D.Property, Loc, OpError))
                                    {
                                        OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                    }
                                    else
                                    {
                                        FEditPropertyChain Chain;
                                        BuildEditChain(Loc, Chain);
                                        TargetId->PreEditChange(Chain);
                                        const bool bTargetOwned = D.Component.IsEmpty() ? (TargetId.Get() == ActorId.Get()) : (Cast<UActorComponent>(TargetId.Get()) && Cast<UActorComponent>(TargetId.Get())->GetOwner() == ActorId.Get());
                                        if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !TargetId.IsValid() || !bTargetOwned || !LocateInstanceProperty(TargetId.Get(), D.Property, Loc, OpError) || !ValidateComponentScalar(Loc, D.Value, OpError) || !MatchesComponentScalar(Loc, D.Expected))
                                        {
                                            OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                        }
                                        else
                                        {
                                            Item.bWriteAttempted = true;
                                            bWriteAttempted = true;
                                            if (!WriteComponentScalar(Loc, D.Value, OpError))
                                            {
                                            }
                                            else
                                            {
                                                FEditPropertyChain PostChain;
                                                BuildEditChain(Loc, PostChain);
                                                FPropertyChangedEvent Event(Loc.Leaf, EPropertyChangeType::ValueSet);
                                                FPropertyChangedChainEvent ChainEvent(PostChain, Event);
                                                TargetId->PostEditChangeChainProperty(ChainEvent);
                                                if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !TargetId.IsValid() || !LocateInstanceProperty(TargetId.Get(), D.Property, Loc, OpError))
                                                {
                                                    OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                                }
                                                else
                                                {
                                                    FComponentScalar After;
                                                    if (!ReadComponentScalar(Loc, After, OpError) || !ValidComponentScalarForWire(After))
                                                    {
                                                        OpError = TEXT("actor_property_postcondition_failed");
                                                    }
                                                    else
                                                    {
                                                        bOk = true;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                else if (Op.Data.IsType<FActorSetAttachmentOp>())
                {
                    const auto& D = Op.Data.Get<FActorSetAttachmentOp>();
                    AActor* Actor = ResolveActor(WorldId.Get(), D.Actor, OpError);
                    if (Actor)
                    {
                        Item.ActorPath = Actor->GetPathName();
                        Item.TargetPath = Item.ActorPath;
                        USceneComponent* Root = Actor->GetRootComponent();
                        AActor* ExpParent = D.bHasExpectedParent ? ResolveActor(WorldId.Get(), D.ExpectedParent, OpError) : nullptr;
                        AActor* NewParent = (OpError.IsEmpty() && D.bHasParent) ? ResolveActor(WorldId.Get(), D.Parent, OpError) : nullptr;
                        if (OpError.IsEmpty())
                        {
                            if (!IsValid(Root) || Root->GetOwner() != Actor)
                            {
                                OpError = TEXT("actor_root_component_unavailable");
                            }
                            else if (D.bHasParent && (NewParent == Actor || !IsValid(NewParent->GetRootComponent()) || NewParent->GetRootComponent()->GetOwner() != NewParent))
                            {
                                OpError = NewParent == Actor ? TEXT("actor_attachment_cycle") : TEXT("actor_parent_root_unavailable");
                            }
                            else if (D.bHasParent && NewParent->GetRootComponent()->IsAttachedTo(Root))
                            {
                                OpError = TEXT("actor_attachment_cycle");
                            }
                            else
                            {
                                AActor* CurParent = Actor->GetAttachParentActor();
                                const FName CurSocket = Actor->GetAttachParentSocketName();
                                const FString CurSocketStr = CurSocket.IsNone() ? FString() : CurSocket.ToString();
                                if (CurParent != ExpParent || CurSocketStr != D.ExpectedSocket)
                                {
                                    OpError = TEXT("actor_attachment_mismatch");
                                }
                                else
                                {
                                    const TWeakObjectPtr<AActor> ActorId(Actor);
                                    const TWeakObjectPtr<USceneComponent> RootId(Root);
                                    const TWeakObjectPtr<AActor> ParentId(NewParent);
                                    const TWeakObjectPtr<USceneComponent> ParentRootId(NewParent ? NewParent->GetRootComponent() : nullptr);
                                    Item.bMutationAttempted = true;
                                    bPossiblyModified = true;
                                    ActorId->SetFlags(RF_Transactional);
                                    ActorId->Modify();
                                    if (WorldStable() && ActorInWorld(WorldId.Get(), ActorId.Get()) && RootId.IsValid() && ActorId->GetRootComponent() == RootId.Get())
                                    {
                                        RootId->SetFlags(RF_Transactional);
                                        RootId->Modify();
                                    }
                                    if (ParentId.IsValid() && ParentRootId.IsValid() && WorldStable() && ActorInWorld(WorldId.Get(), ParentId.Get()))
                                    {
                                        ParentId->SetFlags(RF_Transactional);
                                        ParentId->Modify();
                                        if (WorldStable() && ActorInWorld(WorldId.Get(), ParentId.Get()) && ParentRootId.IsValid() && ParentId->GetRootComponent() == ParentRootId.Get())
                                        {
                                            ParentRootId->SetFlags(RF_Transactional);
                                            ParentRootId->Modify();
                                        }
                                    }
                                    const TWeakObjectPtr<AActor> ExpParentId(ExpParent);
                                    const bool bPreAttachStillValid = WorldStable() && ActorInWorld(WorldId.Get(), ActorId.Get()) && RootId.IsValid() && ActorId->GetRootComponent() == RootId.Get()
                                        && (!D.bHasExpectedParent || (ExpParentId.IsValid() && ActorInWorld(WorldId.Get(), ExpParentId.Get())))
                                        && ActorId->GetAttachParentActor() == (D.bHasExpectedParent ? ExpParentId.Get() : nullptr)
                                        && (ActorId->GetAttachParentSocketName().IsNone() ? FString() : ActorId->GetAttachParentSocketName().ToString()) == D.ExpectedSocket
                                        && (!D.bHasParent || (ParentId.IsValid() && ActorInWorld(WorldId.Get(), ParentId.Get()) && ParentRootId.IsValid() && ParentId->GetRootComponent() == ParentRootId.Get() && ParentId.Get() != ActorId.Get() && !ParentRootId->IsAttachedTo(RootId.Get())));
                                    if (!bPreAttachStillValid)
                                    {
                                        OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                    }
                                    else
                                    {
                                        Item.bWriteAttempted = true;
                                        bWriteAttempted = true;
                                        const FName SocketName = D.Socket.IsEmpty() ? NAME_None : FName(*D.Socket);
                                        if (D.bHasParent)
                                        {
                                            const FAttachmentTransformRules Rules = D.bKeepWorldTransform ? FAttachmentTransformRules::KeepWorldTransform : FAttachmentTransformRules::KeepRelativeTransform;
                                            ActorId->AttachToActor(ParentId.Get(), Rules, SocketName);
                                        }
                                        else
                                        {
                                            const FDetachmentTransformRules Rules = D.bKeepWorldTransform ? FDetachmentTransformRules::KeepWorldTransform : FDetachmentTransformRules::KeepRelativeTransform;
                                            ActorId->DetachFromActor(Rules);
                                        }
                                        if (OpError.IsEmpty())
                                        {
                                            if (!WorldStable() || !ActorInWorld(WorldId.Get(), ActorId.Get()) || !RootId.IsValid())
                                            {
                                                OpError = Active() ? TEXT("actor_context_changed") : TEXT("actor_batch_transaction_changed");
                                            }
                                            else
                                            {
                                                AActor* AfterParent = ActorId->GetAttachParentActor();
                                                const FName AfterSocket = ActorId->GetAttachParentSocketName();
                                                const FString AfterSocketStr = AfterSocket.IsNone() ? FString() : AfterSocket.ToString();
                                                if (AfterParent != (D.bHasParent ? ParentId.Get() : nullptr) || AfterSocketStr != D.Socket)
                                                {
                                                    OpError = TEXT("actor_attachment_postcondition_failed");
                                                }
                                                else
                                                {
                                                    bOk = true;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                else if (Op.Data.IsType<FActorSpawnOp>())
                {
                    const auto& D = Op.Data.Get<FActorSpawnOp>();
                    UClass* ActorClass = FindObject<UClass>(nullptr, *D.ClassPath);
                    if (!ActorClass || !ActorClass->IsChildOf(AActor::StaticClass()) || ActorClass->HasAnyClassFlags(CLASS_Abstract))
                    {
                        OpError = TEXT("spawn_actor_class_not_loaded_or_invalid");
                    }
                    else
                    {
                        Item.bMutationAttempted = true;
                        bPossiblyModified = true;
                        Item.bWriteAttempted = true;
                        bWriteAttempted = true;
                        FActorSpawnParameters SpawnParams;
                        SpawnParams.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;
                        const FTransform SpawnXform = D.bHasTransform
                            ? FTransform(D.Transform.Rotation, D.Transform.Location, D.Transform.Scale)
                            : FTransform::Identity;
                        AActor* Spawned = WorldId->SpawnActor<AActor>(ActorClass, SpawnXform, SpawnParams);
                        if (!Spawned || !ActorInWorld(WorldId.Get(), Spawned))
                        {
                            OpError = TEXT("spawn_actor_failed");
                        }
                        else
                        {
                            if (D.bHasLabel) Spawned->SetActorLabel(D.Label);
                            if (D.bHasFolder) Spawned->SetFolderPath(FName(*D.Folder));
                            Item.ActorPath = Spawned->GetPathName();
                            bOk = true;
                        }
                    }
                }
                else if (Op.Data.IsType<FActorDeleteOp>())
                {
                    const auto& D = Op.Data.Get<FActorDeleteOp>();
                    AActor* Actor = ResolveActor(WorldId.Get(), D.Actor, OpError);
                    if (Actor)
                    {
                        if (D.bHasExpectedClass && Actor->GetClass()->GetPathName() != D.ExpectedClass)
                        {
                            OpError = TEXT("delete_actor_class_mismatch");
                        }
                        else
                        {
                            Item.ActorPath = Actor->GetPathName();
                            Item.bMutationAttempted = true;
                            bPossiblyModified = true;
                            Item.bWriteAttempted = true;
                            bWriteAttempted = true;
                            if (WorldId->EditorDestroyActor(Actor, true))
                            {
                                bOk = true;
                            }
                            else
                            {
                                OpError = TEXT("delete_actor_failed");
                            }
                        }
                    }
                }

                if (bOk)
                {
                    Item.Status = TEXT("ok");
                }
                else
                {
                    Item.Status = TEXT("failed");
                    Item.Error = OpError.IsEmpty() ? TEXT("actor_operation_failed") : OpError;
                    Error = Item.Error;
                    break;
                }
            }
        }

        const bool bAllOpsOk = Error.IsEmpty() && Items.Num() == Batch.Operations.Num() && Items.Last().Status == TEXT("ok");
        TArray<int32> Projection;
        TArray<TSharedPtr<FJsonObject>> Baseline;
        if (bAllOpsOk && Active())
        {
            TArray<FString> Keys;
            auto PushKey = [&](int32 Idx, const FString& Key) {
                for (int32 J = Keys.Num() - 1; J >= 0; --J)
                {
                    if (Keys[J] == Key) { Keys.RemoveAt(J); Projection.RemoveAt(J); }
                }
                Keys.Add(Key);
                Projection.Add(Idx);
            };
            for (int32 I = 0; I < Batch.Operations.Num(); ++I)
            {
                const FActorBatchOperation& Op = Batch.Operations[I];
                if (Op.Data.IsType<FActorSetTransformOp>())
                {
                    const auto& D = Op.Data.Get<FActorSetTransformOp>();
                    PushKey(I, FString(TEXT("transform|")) + Items[I].ActorPath + TEXT("|") + (D.bWorldSpace ? TEXT("world") : TEXT("relative")));
                }
                else if (Op.Data.IsType<FActorSetPropertyOp>())
                {
                    const auto& D = Op.Data.Get<FActorSetPropertyOp>();
                    PushKey(I, FString(TEXT("property|")) + Items[I].TargetPath + TEXT("|") + D.Property);
                }
                else if (Op.Data.IsType<FActorSetAttachmentOp>())
                {
                    PushKey(I, FString(TEXT("attachment|")) + Items[I].ActorPath);
                }
                else if (Op.Data.IsType<FActorSpawnOp>() || Op.Data.IsType<FActorDeleteOp>())
                {
                    PushKey(I, FString(TEXT("lifecycle|")) + Items[I].ActorPath);
                }
            }
            Baseline.Reserve(Projection.Num());
            for (int32 OpIdx : Projection) Baseline.Add(ObserveEndOp(WorldId.Get(), Batch.Operations[OpIdx], Items[OpIdx].ActorPath));
        }

        const bool bBalanced = Active();
        if (Owned() && BeginDepth == StartDepth && Buffer->ActiveCount > StartDepth) GEditor->EndTransaction();
        const bool bEnded = bBalanced && GEditor && Transactor.IsValid() && GEditor->Trans == Transactor.Get() && Buffer->ActiveCount == StartDepth && !GUndo && !GEditor->IsTransactionActive();
        bTransactionClosed = bEnded && (!bWriteAttempted || (Buffer->CanUndo() && Buffer->GetUndoContext().TransactionId == TransactionId));
        if (!bTransactionClosed)
        {
            EndBoundaryStatus = TEXT("transaction_changed");
            if (Error.IsEmpty()) Error = TEXT("actor_batch_transaction_changed");
        }
        else if (bAllOpsOk)
        {
            EndBoundaryStatus = TEXT("stable");
            for (int32 I = 0; I < Projection.Num(); ++I)
            {
                const int32 OpIdx = Projection[I];
                FString Ignored;
                UWorld* CurrentWorld = ResolveCurrentEditorWorld(WorldPackagePath, Ignored);
                TSharedPtr<FJsonObject> Actual = CurrentWorld ? ObserveEndOp(CurrentWorld, Batch.Operations[OpIdx], Items[OpIdx].ActorPath) : nullptr;
                auto Entry = MakeShared<FJsonObject>();
                Entry->SetStringField(TEXT("op_id"), Batch.Operations[OpIdx].OpId);
                Entry->SetStringField(TEXT("status"), Baseline[I].IsValid() && Actual.IsValid() ? TEXT("observed") : TEXT("unobservable"));
                if (Baseline[I].IsValid()) Entry->SetObjectField(TEXT("baseline"), Baseline[I].ToSharedRef());
                if (Actual.IsValid()) Entry->SetObjectField(TEXT("actual"), Actual.ToSharedRef());
                if (!Baseline[I].IsValid() || !Actual.IsValid()) EndBoundaryStatus = TEXT("unobservable");
                else if (!FJsonValue::CompareEqual(FJsonValueObject(Baseline[I]), FJsonValueObject(Actual)) && EndBoundaryStatus == TEXT("stable")) EndBoundaryStatus = TEXT("changed");
                EndObservations.Add(MakeShared<FJsonValueObject>(Entry));
            }
            if (EndBoundaryStatus != TEXT("stable") && Error.IsEmpty()) Error = TEXT("actor_batch_end_boundary_changed");
        }
    }

    Out->SetStringField(TEXT("asset"), WorldObjectPath);
    Out->SetBoolField(TEXT("target_was_resident"), World != nullptr);
    Out->SetBoolField(TEXT("target_load_attempted"), false);
    Out->SetBoolField(TEXT("target_loaded_by_request"), false);
    Out->SetBoolField(TEXT("saved"), false);
    Out->SetBoolField(TEXT("possibly_modified"), bPossiblyModified);
    Out->SetBoolField(TEXT("may_have_modified"), bPossiblyModified);
    Out->SetStringField(TEXT("possibly_modified_asset"), bPossiblyModified ? WorldPackagePath : TEXT(""));
    Out->SetStringField(TEXT("undo"), bWriteAttempted && bTransactionClosed ? TEXT("single_group_not_rollback") : TEXT("no_group_guaranteed"));
    TArray<TSharedPtr<FJsonValue>> OpResults;
    for (const FOpState& Item : Items)
    {
        auto Entry = MakeShared<FJsonObject>();
        Entry->SetStringField(TEXT("op_id"), Item.OpId);
        Entry->SetStringField(TEXT("status"), Item.Status);
        if (!Item.Error.IsEmpty()) Entry->SetStringField(TEXT("error"), Item.Error);
        if (!Item.ActorPath.IsEmpty()) Entry->SetStringField(TEXT("actor_path"), Item.ActorPath);
        if (!Item.TargetPath.IsEmpty()) Entry->SetStringField(TEXT("target_path"), Item.TargetPath);
        Entry->SetBoolField(TEXT("mutation_attempted"), Item.bMutationAttempted);
        Entry->SetBoolField(TEXT("write_attempted"), Item.bWriteAttempted);
        OpResults.Add(MakeShared<FJsonValueObject>(Entry));
    }
    Out->SetArrayField(TEXT("operation_results"), OpResults);
    auto EndBoundary = MakeShared<FJsonObject>();
    EndBoundary->SetStringField(TEXT("mode"), TEXT("end_boundary"));
    EndBoundary->SetStringField(TEXT("status"), EndBoundaryStatus);
    EndBoundary->SetArrayField(TEXT("observations"), EndObservations);
    Out->SetObjectField(TEXT("end_boundary"), EndBoundary);
    return Error.IsEmpty();
}
