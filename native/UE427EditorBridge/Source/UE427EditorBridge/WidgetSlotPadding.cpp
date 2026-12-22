#include "WidgetSlotPadding.h"
#include "Components/PanelSlot.h"
#include "UObject/UnrealType.h"
FStructProperty* WidgetPaddingProperty(UPanelSlot* Slot)
{
    if (!IsValid(Slot)) return nullptr;
    FStructProperty* Property = FindFProperty<FStructProperty>(Slot->GetClass(), TEXT("Padding"));
    return Property && Property->Struct == FMargin::StaticStruct() && Property->ArrayDim == 1 && Property->HasAnyPropertyFlags(CPF_Edit) && !Property->HasAnyPropertyFlags(CPF_EditConst | CPF_DisableEditOnTemplate | CPF_Transient | CPF_Deprecated) ? Property : nullptr;
}
bool ReadWidgetPadding(UPanelSlot* Slot, FMargin& Out)
{
    FStructProperty* Property = WidgetPaddingProperty(Slot); if (!Property) return false;
    const FMargin* Value = Property->ContainerPtrToValuePtr<FMargin>(Slot); if (!Value || !FMath::IsFinite(Value->Left) || !FMath::IsFinite(Value->Top) || !FMath::IsFinite(Value->Right) || !FMath::IsFinite(Value->Bottom)) return false;
    Out = *Value; return true;
}
