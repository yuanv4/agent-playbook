#include "DataScalarContainerValue.h"
#include "DataScalarValue.h"
#include "ComponentScalar.h"
#include "UObject/UnrealType.h"

namespace DataScalarContainerValue
{
using J = TSharedPtr<FJsonObject>;
FString ElementType(FProperty* Property)
{
    if (!Property || Property->ArrayDim != 1 || Property->HasAnyPropertyFlags(CPF_InstancedReference | CPF_ContainsInstancedReference)) return FString();
    if (Property->GetClass() == FBoolProperty::StaticClass()) return TEXT("bool");
    if (Property->GetClass() == FIntProperty::StaticClass()) return TEXT("int");
    if (Property->GetClass() == FFloatProperty::StaticClass()) return TEXT("float");
    if (Property->GetClass() == FNameProperty::StaticClass()) return TEXT("name");
    if (Property->GetClass() == FStrProperty::StaticClass()) return TEXT("string");
    return FString();
}
bool Known(const FString& Type) { return Type == TEXT("bool") || Type == TEXT("int") || Type == TEXT("float") || Type == TEXT("name") || Type == TEXT("string"); }
bool Scalar(const J& Item, const FString& Type, FComponentScalar& Out)
{
    return Item.IsValid() && ParseDataScalarValue(Item, Out) && Out.Type == Type;
}
J Object(const TSharedPtr<FJsonValue>& Value) { return Value.IsValid() && Value->Type == EJson::Object ? Value->AsObject() : nullptr; }
bool WriteElement(FProperty* Property, void* Address, const J& Item, const FString& Type)
{
    FComponentScalar ScalarValue; if (!Scalar(Item, Type, ScalarValue)) return false; FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = Address; FString Error; return WriteComponentScalar(Location, ScalarValue, Error);
}
J SnapshotElement(FProperty* Property, const void* Address, const FString& Type)
{
    FComponentPropertyLocation Location; Location.Leaf = Property; Location.Address = const_cast<void*>(Address); FComponentScalar ScalarValue; FString Error; if (!ReadComponentScalar(Location, ScalarValue, Error) || ScalarValue.Type != Type) return nullptr; J Value = DataScalarJson(ScalarValue); FComponentScalar Parsed; return Scalar(Value, Type, Parsed) ? Value : nullptr;
}
bool Metadata(FProperty* Property, const J& Value, FString& Type, FString& Element, FString& Key, FString& Mapped)
{
    if (!Property || Property->ArrayDim != 1 || !ParseDataScalarContainerValue(Value) || !Value->TryGetStringField(TEXT("type"), Type)) return false;
    if (Type == TEXT("scalar_array")) { const auto* Array = CastField<FArrayProperty>(Property); return Array && Value->TryGetStringField(TEXT("elementType"), Element) && ElementType(Array->Inner) == Element; }
    if (Type == TEXT("scalar_set")) { const auto* Set = CastField<FSetProperty>(Property); return Set && Value->TryGetStringField(TEXT("elementType"), Element) && ElementType(Set->ElementProp) == Element && Set->ElementProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash); }
    const auto* Map = CastField<FMapProperty>(Property); return Type == TEXT("scalar_map") && Map && Value->TryGetStringField(TEXT("keyType"), Key) && Value->TryGetStringField(TEXT("valueType"), Mapped) && ElementType(Map->KeyProp) == Key && ElementType(Map->ValueProp) == Mapped && Map->KeyProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash);
}
bool Fill(FProperty* Property, void* Address, const J& Value)
{
    FString Type, Element, Key, Mapped; if (!Address || !Metadata(Property, Value, Type, Element, Key, Mapped)) return false; const auto& Items = Value->GetArrayField(TEXT("values"));
    if (auto* Array = CastField<FArrayProperty>(Property)) { FScriptArrayHelper Helper(Array, Address); Helper.EmptyValues(); if (Items.Num()) Helper.AddValues(Items.Num()); for (int32 I = 0; I < Items.Num(); ++I) if (!WriteElement(Array->Inner, Helper.GetRawPtr(I), Object(Items[I]), Element)) return false; return true; }
    if (auto* Set = CastField<FSetProperty>(Property)) { FScriptSetHelper Helper(Set, Address); Helper.EmptyElements(); for (const auto& Item : Items) { FDefaultConstructedPropertyElement Temporary(Set->ElementProp); if (!WriteElement(Set->ElementProp, Temporary.GetObjAddress(), Object(Item), Element) || Helper.FindElementIndex(Temporary.GetObjAddress()) != INDEX_NONE) return false; Helper.AddElement(Temporary.GetObjAddress()); } return true; }
    auto* Map = CastField<FMapProperty>(Property); if (!Map) return false; FScriptMapHelper Helper(Map, Address); Helper.EmptyValues(); for (const auto& Item : Items) { const J Pair = Object(Item); FDefaultConstructedPropertyElement KeyValue(Map->KeyProp), MappedValue(Map->ValueProp); if (!Pair.IsValid() || !WriteElement(Map->KeyProp, KeyValue.GetObjAddress(), Pair->GetObjectField(TEXT("key")), Key) || Helper.FindMapIndexWithKey(KeyValue.GetObjAddress()) != INDEX_NONE || !WriteElement(Map->ValueProp, MappedValue.GetObjAddress(), Pair->GetObjectField(TEXT("value")), Mapped)) return false; Helper.AddPair(KeyValue.GetObjAddress(), MappedValue.GetObjAddress()); } return true;
}
}
bool IsDataScalarContainerProperty(FProperty* Property)
{
    using namespace DataScalarContainerValue; if (!Property || Property->ArrayDim != 1) return false; if (auto* Array = CastField<FArrayProperty>(Property)) return !ElementType(Array->Inner).IsEmpty(); if (auto* Set = CastField<FSetProperty>(Property)) return !ElementType(Set->ElementProp).IsEmpty() && Set->ElementProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash); if (auto* Map = CastField<FMapProperty>(Property)) return !ElementType(Map->KeyProp).IsEmpty() && !ElementType(Map->ValueProp).IsEmpty() && Map->KeyProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash); return false;
}
bool DataScalarContainerObservedSafe(FProperty* Property, const void* Address, int32& Work)
{
    if (!Address || !IsDataScalarContainerProperty(Property)) return false; int32 Count = 0; if (auto* Array = CastField<FArrayProperty>(Property)) { FScriptArrayHelper Helper(Array, Address); Count = Helper.Num(); } else if (auto* Set = CastField<FSetProperty>(Property)) { FScriptSetHelper Helper(Set, Address); if (Helper.GetMaxIndex() > 1024) return false; Count = Helper.Num(); } else if (auto* Map = CastField<FMapProperty>(Property)) { FScriptMapHelper Helper(Map, Address); if (Helper.GetMaxIndex() > 1024) return false; Count = Helper.Num(); } else return false; if (Count > 64) return false; Work += Count * 2; return Work <= 128;
}
bool ParseDataScalarContainerValue(const TSharedPtr<FJsonObject>& Value)
{
    using namespace DataScalarContainerValue; if (!Value.IsValid()) return false; FString Type, Element, Key, Mapped; const TArray<TSharedPtr<FJsonValue>>* Items = nullptr; if (!Value->TryGetStringField(TEXT("type"), Type) || !Value->TryGetArrayField(TEXT("values"), Items) || !Items || Items->Num() > 64) return false;
    if (Type == TEXT("scalar_array") || Type == TEXT("scalar_set")) { if (Value->Values.Num() != 3 || !Value->TryGetStringField(TEXT("elementType"), Element) || !Known(Element)) return false; for (const auto& Item : *Items) { FComponentScalar Parsed; if (!Scalar(Object(Item), Element, Parsed)) return false; } return true; }
    if (Type != TEXT("scalar_map") || Value->Values.Num() != 4 || !Value->TryGetStringField(TEXT("keyType"), Key) || !Known(Key) || !Value->TryGetStringField(TEXT("valueType"), Mapped) || !Known(Mapped)) return false;
    for (const auto& Item : *Items) { const J Pair = Object(Item); FComponentScalar A, B; if (!Pair.IsValid() || Pair->Values.Num() != 2 || !Scalar(Object(Pair->TryGetField(TEXT("key"))), Key, A) || !Scalar(Object(Pair->TryGetField(TEXT("value"))), Mapped, B)) return false; } return true;
}
bool DataScalarContainerValueMatches(FProperty* Property, const void* Address, const TSharedPtr<FJsonObject>& Value)
{
    int32 Work = 0; if (!DataScalarContainerObservedSafe(Property, Address, Work)) return false; FDefaultConstructedPropertyElement Temporary(Property); return DataScalarContainerValue::Fill(Property, Temporary.GetObjAddress(), Value) && Property->Identical(Address, Temporary.GetObjAddress(), PPF_None);
}
bool DataScalarContainerValueValidate(FProperty* Property, const TSharedPtr<FJsonObject>& Value)
{
    if (!IsDataScalarContainerProperty(Property)) return false; FDefaultConstructedPropertyElement Temporary(Property); return DataScalarContainerValue::Fill(Property, Temporary.GetObjAddress(), Value);
}
bool WriteDataScalarContainerValue(FProperty* Property, void* Address, const TSharedPtr<FJsonObject>& Value)
{
    int32 Work = 0; if (!DataScalarContainerObservedSafe(Property, Address, Work)) return false; FDefaultConstructedPropertyElement Temporary(Property); if (!DataScalarContainerValue::Fill(Property, Temporary.GetObjAddress(), Value)) return false; Property->CopyCompleteValue(Address, Temporary.GetObjAddress()); return true;
}
TSharedPtr<FJsonObject> SnapshotDataScalarContainerValue(FProperty* Property, const void* Address, bool* Limited)
{
    using namespace DataScalarContainerValue; if (Limited) *Limited = false; if (!Property || !Address || Property->ArrayDim != 1) return nullptr; FString Type, Element, Key, Mapped; TArray<TSharedPtr<FJsonValue>> Items;
    if (auto* Array = CastField<FArrayProperty>(Property)) { Type = TEXT("scalar_array"); Element = ElementType(Array->Inner); if (Element.IsEmpty()) return nullptr; FScriptArrayHelper Helper(Array, Address); if (Helper.Num() > 64) { if (Limited) *Limited = true; return nullptr; } for (int32 I = 0; I < Helper.Num(); ++I) { J Item = SnapshotElement(Array->Inner, Helper.GetRawPtr(I), Element); if (!Item.IsValid()) return nullptr; Items.Add(MakeShared<FJsonValueObject>(Item)); } }
    else if (auto* Set = CastField<FSetProperty>(Property)) { Type = TEXT("scalar_set"); Element = ElementType(Set->ElementProp); if (Element.IsEmpty() || !Set->ElementProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash)) return nullptr; FScriptSetHelper Helper(Set, Address); if (Helper.Num() > 64 || Helper.GetMaxIndex() > 1024) { if (Limited) *Limited = true; return nullptr; } for (int32 I = 0; I < Helper.GetMaxIndex(); ++I) if (Helper.IsValidIndex(I)) { J Item = SnapshotElement(Set->ElementProp, Helper.GetElementPtr(I), Element); if (!Item.IsValid()) return nullptr; Items.Add(MakeShared<FJsonValueObject>(Item)); } }
    else if (auto* Map = CastField<FMapProperty>(Property)) { Type = TEXT("scalar_map"); Key = ElementType(Map->KeyProp); Mapped = ElementType(Map->ValueProp); if (Key.IsEmpty() || Mapped.IsEmpty() || !Map->KeyProp->HasAnyPropertyFlags(CPF_HasGetValueTypeHash)) return nullptr; FScriptMapHelper Helper(Map, Address); if (Helper.Num() > 64 || Helper.GetMaxIndex() > 1024) { if (Limited) *Limited = true; return nullptr; } for (int32 I = 0; I < Helper.GetMaxIndex(); ++I) if (Helper.IsValidIndex(I)) { J K = SnapshotElement(Map->KeyProp, Helper.GetKeyPtr(I), Key), V = SnapshotElement(Map->ValueProp, Helper.GetValuePtr(I), Mapped); if (!K.IsValid() || !V.IsValid()) return nullptr; auto Pair = MakeShared<FJsonObject>(); Pair->SetObjectField(TEXT("key"), K.ToSharedRef()); Pair->SetObjectField(TEXT("value"), V.ToSharedRef()); Items.Add(MakeShared<FJsonValueObject>(Pair)); } }
    else return nullptr;
    auto Result = MakeShared<FJsonObject>(); Result->SetStringField(TEXT("type"), Type); Result->SetArrayField(TEXT("values"), Items); if (Type == TEXT("scalar_map")) { Result->SetStringField(TEXT("keyType"), Key); Result->SetStringField(TEXT("valueType"), Mapped); } else Result->SetStringField(TEXT("elementType"), Element); if (!ParseDataScalarContainerValue(Result)) return nullptr; return Result;
}
