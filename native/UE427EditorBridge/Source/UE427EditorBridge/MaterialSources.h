#pragma once
#include "CoreMinimal.h"
#include "Materials/MaterialLayersFunctions.h"
class UMaterial; class UMaterialInstanceConstant; class UMaterialExpression;
struct FMaterialLayerIdentity
{
 FString StackName, FunctionPath; TArray<FString> StackState; FGuid StackGuid, ResolvedGuid, LayerGuid, FunctionState; bool bVisible=false; int32 LinkState=0;
 bool operator==(const FMaterialLayerIdentity& Other) const { return StackName==Other.StackName && FunctionPath==Other.FunctionPath && StackState==Other.StackState && StackGuid==Other.StackGuid && ResolvedGuid==Other.ResolvedGuid && LayerGuid==Other.LayerGuid && FunctionState==Other.FunctionState && bVisible==Other.bVisible && LinkState==Other.LinkState; }
};
bool MaterialExpressionSources(UMaterialInstanceConstant* Instance, UMaterial* Base, const FMaterialParameterInfo& Info, TArray<UMaterialExpression*>& Out, FMaterialLayerIdentity& Layer, FString& Error, TArray<FString>* Functions=nullptr);
