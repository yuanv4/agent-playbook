#pragma once
#include "OpsAbi.h"

extern "C" __declspec(dllexport) int UE427OpsDescribe(const char*, unsigned, void*, UE427OpsAbi::FEmit);
extern "C" __declspec(dllexport) int UE427OpsValidate(const char*, unsigned, void*, UE427OpsAbi::FEmit);
extern "C" __declspec(dllexport) int UE427OpsRun(const char*, unsigned, void*, UE427OpsAbi::FEmit);
