using UnrealBuildTool;

public class UE427EditorBridge : ModuleRules
{
    public UE427EditorBridge(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        string SharedDir = System.IO.Path.Combine(ModuleDirectory, "Shared");
        if (System.IO.Directory.Exists(SharedDir))
        {
            PrivateIncludePaths.Add(SharedDir);
        }
        else
        {
            throw new BuildException("UE427EditorBridge requires materialized Shared/ sources inside Source/UE427EditorBridge/Shared/ (use bridge-manager or dev/stage-bridge-source.mjs).");
        }
        if (Target.Platform == UnrealTargetPlatform.Win64) PublicSystemLibraries.Add("bcrypt.lib");
        // Keep Slate/SlateCore, UMG/UMGEditor, MovieScene/MovieSceneTracks and BlueprintGraph
        // for cold-start GetModuleHandleW checks of BlueprintOps imports on blank projects
        // and the six WITH_DEV_AUTOMATION_TESTS persistence probes.
        PrivateDependencyModuleNames.AddRange(new string[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "AssetRegistry", "Slate", "SlateCore", "UMG", "UMGEditor", "MovieScene", "MovieSceneTracks", "BlueprintGraph", "Json", "Projects", "RHI", "AutomationController", "libWebSockets", "OpenSSL", "zlib"
        });
        string PythonPublicDir = System.IO.Path.Combine(EngineDirectory, "Plugins", "Experimental", "PythonScriptPlugin", "Source", "PythonScriptPlugin", "Public");
        string PythonIncDir = System.IO.Path.Combine(EngineDirectory, "Plugins", "Experimental", "PythonScriptPlugin", "Intermediate", "Build", Target.Platform.ToString(), "UE4Editor", "Inc", "PythonScriptPlugin");
        if (System.IO.Directory.Exists(PythonPublicDir) && System.IO.File.Exists(System.IO.Path.Combine(PythonIncDir, "PythonScriptTypes.generated.h")))
        {
            PrivateIncludePaths.Add(PythonPublicDir);
            PrivateIncludePaths.Add(PythonIncDir);
            PublicDefinitions.Add("UE427_BRIDGE_HAS_PYTHON_HEADERS=1");
        }
        else
        {
            PublicDefinitions.Add("UE427_BRIDGE_HAS_PYTHON_HEADERS=0");
        }
        string LiveCodingPublicDir = System.IO.Path.Combine(EngineDirectory, "Source", "Developer", "Windows", "LiveCoding", "Public");
        if (Target.Platform == UnrealTargetPlatform.Win64 && System.IO.File.Exists(System.IO.Path.Combine(LiveCodingPublicDir, "ILiveCodingModule.h")))
        {
            PrivateIncludePaths.Add(LiveCodingPublicDir);
            PublicDefinitions.Add("UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=1");
        }
        else
        {
            PublicDefinitions.Add("UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=0");
        }
    }
}
