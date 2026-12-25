#pragma once
#include "CoreMinimal.h"
#include "Layout/Margin.h"
class UPanelSlot;
class FStructProperty;
FStructProperty* WidgetPaddingProperty(UPanelSlot* Slot);
bool ReadWidgetPadding(UPanelSlot* Slot, FMargin& Out);
