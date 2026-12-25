using UnrealBuildTool;

public class BlueprintOps : ModuleRules
{
    public BlueprintOps(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        bEnableExceptions = true;
        PrivateIncludePaths.Add(System.IO.Path.Combine(ModuleDirectory, "Shared"));
        PrivateDependencyModuleNames.AddRange(new string[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "AssetRegistry", "Slate", "SlateCore",
            "UMG", "UMGEditor", "MovieScene", "MovieSceneTracks", "BlueprintGraph", "Json"
        });
        PublicDefinitions.Add("UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=0");
    }
}
