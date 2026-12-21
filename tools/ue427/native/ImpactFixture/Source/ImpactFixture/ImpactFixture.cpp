#include "CoreMinimal.h"
#include "Modules/ModuleManager.h"

class FImpactFixtureModule : public IModuleInterface
{
public:
    virtual void StartupModule() override
    {
        UE_LOG(LogTemp, Display, TEXT("ImpactFixture module loaded v1"));
    }
};

IMPLEMENT_MODULE(FImpactFixtureModule, ImpactFixture)
