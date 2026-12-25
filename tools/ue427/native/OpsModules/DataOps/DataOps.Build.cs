using UnrealBuildTool;

public class DataOps : ModuleRules
{
    public DataOps(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        bEnableExceptions = true;
        PrivateIncludePaths.Add(System.IO.Path.Combine(ModuleDirectory, "Shared"));
        PrivateDependencyModuleNames.AddRange(new string[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "AssetRegistry", "Json"
        });
    }
}
