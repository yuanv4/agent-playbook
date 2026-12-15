#pragma once
#include "CoreMinimal.h"
class UActorComponent;
class FProperty;
class FJsonObject;
class FJsonValue;
struct FComponentScalar
{
    FString Type, Text, EnumPath;
    int32 Integer = 0;
    double Number = 0;
    bool Boolean = false;
};
struct FComponentPropertyLocation
{
    FProperty* Leaf = nullptr;
    void* Address = nullptr;
    TArray<FProperty*> Chain;
};
bool LocateComponentProperty(UActorComponent* Component, const FString& Path, FComponentPropertyLocation& Out, FString& Error);
bool ReadComponentScalar(const FComponentPropertyLocation& Location, FComponentScalar& Out, FString& Error);
bool ValidateComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Value, FString& Error);
bool WriteComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Value, FString& Error);
bool EqualComponentScalar(const FComponentScalar& A, const FComponentScalar& B);
bool MatchesComponentScalar(const FComponentPropertyLocation& Location, const FComponentScalar& Expected);
TSharedRef<FJsonObject> ComponentScalarJson(const FComponentScalar& Value);
void CollectComponentScalars(UActorComponent* Component, int32& Work, TArray<TSharedPtr<FJsonValue>>& Values, bool& Truncated);
