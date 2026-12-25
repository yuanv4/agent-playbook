using UnrealBuildTool;

public class MaterialOps : ModuleRules
{
    public MaterialOps(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        bEnableExceptions = true;
        PrivateIncludePaths.Add(System.IO.Path.Combine(ModuleDirectory, "Shared"));
        PrivateDependencyModuleNames.AddRange(new string[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "AssetRegistry", "Json"
        });
    }
}
