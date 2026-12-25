import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BUILD_ID, ACTION_SLOT, ACTION_VERSION } from '../src/contract/wire.mjs';
import { localPath, readBytes, utf8 } from '../mcp/ue427/files.mjs';
import { buildNativeModule } from '../src/ops/native-module-builder.mjs';

// Trusted C++ from a local file. No source or compilation through MCP.
export async function generateActionModule({ hostParent, source, identity }) {
  const root = await mkdtemp(join(hostParent, 'a-'));
  const moduleName = 'UE427Action_' + identity.codeSha256.slice(0, 20);
  const plugin = join(root, 'Plugins', moduleName);
  const pluginPath = join(plugin, moduleName + '.uplugin');
  const sourceDir = join(plugin, 'Source', moduleName);
  await mkdir(sourceDir, { recursive: true });
  await writeFile(pluginPath, JSON.stringify({ FileVersion: 3, Version: 1, VersionName: '1',
    Modules: [{ Name: moduleName, Type: 'Editor', LoadingPhase: 'None' }] }));
  await writeFile(join(sourceDir, moduleName + '.Build.cs'), `using UnrealBuildTool;
public class ${moduleName} : ModuleRules {
    public ${moduleName}(ReadOnlyTargetRules Target) : base(Target) {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PrivateDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "UnrealEd", "Json", "UMG", "BlueprintGraph", "Projects" });
    }
}
`);
  await writeFile(join(sourceDir, 'Action.inl'), source);
  await writeFile(join(sourceDir, moduleName + '.cpp'), `#include "CoreMinimal.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonSerializer.h"
#include "Action.inl"

IMPLEMENT_MODULE(FDefaultModuleImpl, ${moduleName})

extern "C" __declspec(dllexport) int UE427ActionRun(const char* Data, unsigned Size, void* Context, void (*Emit)(void*, const char*, unsigned))
{
    FUTF8ToTCHAR Text(Data, Size);
    TSharedPtr<FJsonObject> Input;
    FString Slot;
    if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Text.Length(), Text.Get())), Input) ||
        !Input.IsValid() || !Input->TryGetStringField(TEXT("slot"), Slot) || Slot != TEXT("${identity.slot}")) return 1;
    const auto Result = MakeShared<FJsonObject>();
    const bool Success = RunAction(Input.ToSharedRef(), Result);
    Result->SetStringField(TEXT("status"), Success ? TEXT("ok") : TEXT("error"));
    FString Json;
    if (!FJsonSerializer::Serialize(Result, TJsonWriterFactory<>::Create(&Json))) return 1;
    FTCHARToUTF8 Utf8(*Json);
    Emit(Context, Utf8.Get(), Utf8.Length());
    return Success ? 0 : 1;
}
`);
  return { root, pluginPath, sourceDir, moduleName };
}

export async function prepareAction({ slot, file, engineRoot, build = false }) {
  if (typeof slot !== 'string' || !ACTION_SLOT.test(slot) || !file) throw new TypeError('Use --slot edit.name, write.name or control.name and --file <local C++ file>');
  const source = utf8(await readBytes(await localPath(resolve(file)), 1024 * 1024));
  if (!source.trim()) throw new TypeError('Empty action source');
  const identity = { version: ACTION_VERSION, slot, bridge: BUILD_ID, codeSha256: createHash('sha256').update(source).digest('hex') };
  if (!build) return { ...identity, status: 'planned', approved: false, deployed: false };
  return buildNativeModule({ engineRoot, plan: { source }, identity, generate: generateActionModule,
    entry: 'UE427ActionRun', outputDir: fileURLToPath(new URL('../dist/actions/', import.meta.url)), kind: 'action' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { slot: { type: 'string' }, file: { type: 'string' },
    'engine-root': { type: 'string' }, build: { type: 'boolean' } } });
  prepareAction({ ...values, engineRoot: values['engine-root'] })
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
