using UnrealBuildTool;

public class ActorOps : ModuleRules
{
    public ActorOps(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        bEnableExceptions = true;
        PrivateIncludePaths.Add(System.IO.Path.Combine(ModuleDirectory, "Shared"));
        PrivateDependencyModuleNames.AddRange(new string[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "Json", "Projects"
        });
        PublicDefinitions.Add("UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=0");
    }
}
