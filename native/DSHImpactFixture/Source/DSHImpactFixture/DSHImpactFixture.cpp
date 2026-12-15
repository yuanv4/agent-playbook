#include "CoreMinimal.h"
#include "Modules/ModuleManager.h"

class FDSHImpactFixtureModule : public IModuleInterface
{
public:
    virtual void StartupModule() override
    {
        UE_LOG(LogTemp, Display, TEXT("DSHImpactFixture module loaded v1"));
    }
};

IMPLEMENT_MODULE(FDSHImpactFixtureModule, DSHImpactFixture)
