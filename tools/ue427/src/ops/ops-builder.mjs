import fs from 'node:fs/promises';
import path from 'node:path';
import { localPath, readBytes } from '../../mcp/ue427/files.mjs';
import { OPS_ABI, normalizeImports } from './ops-contract.mjs';
import { identity, publishOpsCandidate, sha256, verifyOpsCandidate } from './ops-store.mjs';
import { buildNativeModule } from './native-module-builder.mjs';
import { isProductionSourceEntry } from './production-source.mjs';
import { fail } from '../errors.mjs';

const domain = (operations, capabilities) => Object.freeze({ operations: Object.freeze(operations), capabilities: Object.freeze(capabilities) });
export const OPS_DOMAINS = Object.freeze({
  ActorOps: domain(['actor_batch'], ['actor_batch_v1']),
  DataOps: domain(['data_batch', 'read_data_structure'], ['data_batch_typed_containers_v10', 'data_structure_typed_containers_v8']),
  MaterialOps: domain(['material_batch', 'read_material_structure'], ['material_batch_v5', 'material_structure_v4']),
  BlueprintOps: domain(['create_blueprint', 'blueprint_batch', 'read_blueprint_structure', 'discover_blueprint_graph'],
    ['blueprint_create_v3', 'blueprint_batch_v4', 'blueprint_unlua_bind_v1', 'blueprint_delete_nodes_v1',
      'widget_set_variable_v1', 'widget_animation_playback_range_v1', 'blueprint_structure_v3', 'blueprint_graph_discovery_v2']),
});
export const OPS_EXPORTS = Object.freeze(['UE427OpsDescribe', 'UE427OpsValidate', 'UE427OpsRun']);
const sharedByDomain = {
  ActorOps: ['ComponentScalar.cpp', 'ComponentScalar.h', 'OpsAbi.h'],
  DataOps: ['BatchScalarParsing.cpp', 'BatchScalarParsing.h', 'BridgeUtils.h', 'ComponentScalar.cpp', 'ComponentScalar.h',
    'OpsAbi.h', 'PropertyReadTypes.h', 'ReflectedFields.cpp', 'ReflectedFields.h', 'ReflectedValueTraversal.h',
    'ReflectedValueWriter.cpp', 'ReflectedValueWriter.h'],
  MaterialOps: ['OpsAbi.h'],
  BlueprintOps: ['BatchScalarParsing.cpp', 'BatchScalarParsing.h', 'ComponentScalar.cpp', 'ComponentScalar.h',
    'EditorBusy.cpp', 'EditorBusy.h', 'OpsAbi.h'],
};

function defaultRules(name) {
  return `using UnrealBuildTool;
public class ${name} : ModuleRules {
    public ${name}(ReadOnlyTargetRules Target) : base(Target) {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PrivateIncludePaths.Add(System.IO.Path.Combine(ModuleDirectory, "Shared"));
        PrivateDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "UnrealEd", "AssetRegistry", "Slate", "SlateCore",
            "UMG", "UMGEditor", "BlueprintGraph", "MovieScene", "MovieSceneTracks", "Json", "Projects" });
        PublicDefinitions.Add("UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=0");
    }
}
`;
}

// Capture exactly the source tree that will be materialized. No paths or code from the caller.
export async function discoverOpsSources(c) {
  const modules = [];
  for (const [name, declaration] of Object.entries(OPS_DOMAINS)) {
    if (c.domain && name !== c.domain) continue;
    if (!Object.hasOwn(sharedByDomain, name)) throw new TypeError('Missing Shared source list for ' + name);
    const dir = path.join(c.opsRoot, name);
    try { await localPath(dir); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    const files = new Map();
    async function visit(folder, prefix = '') {
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (!isProductionSourceEntry(entry.name)) continue;
        const file = await localPath(path.join(folder, entry.name), dir);
        const key = prefix + entry.name;
        if (/^shared$/i.test(key)) throw new TypeError('Shared must be supplied by the host');
        if (entry.isDirectory()) await visit(file, key + '/');
        else files.set(key, await readBytes(file, 8 * 1024 * 1024));
      }
    }
    await visit(dir);
    if (![...files.keys()].some(k => k.endsWith('.cpp'))) fail('ops_source_missing', name + ' contains no source');
    if (![...files.values()].some(bytes => /\bIMPLEMENT_MODULE\s*\(/.test(bytes.toString('utf8')))) {
      const registration = '#include "CoreMinimal.h"\n#include "Modules/ModuleManager.h"\nIMPLEMENT_MODULE(FDefaultModuleImpl, ' + name + ')\n';
      if (files.has('OpsRegistration.cpp')) throw new TypeError('Reserved Ops registration filename');
      files.set('OpsRegistration.cpp', Buffer.from(registration));
    }
    if (!files.has(name + '.Build.cs')) files.set(name + '.Build.cs', Buffer.from(defaultRules(name)));
    for (const file of sharedByDomain[name]) {
      files.set('Shared/' + file, await readBytes(await localPath(path.join(c.sharedRoot, file)), 8 * 1024 * 1024));
    }
    const sourceClosureSha256 = sha256(JSON.stringify([...files.keys()].sort().map(file => [file, sha256(files.get(file))])));
    modules.push({ domain: name, ...declaration, sourceClosureSha256, files });
  }
  const sourceClosureSha256 = sha256(JSON.stringify(modules.map(({ files, ...facts }) => facts)));
  return { modules, sourceClosureSha256 };
}

async function generateOpsModule({ hostParent, module }) {
  const moduleName = module.domain;
  const root = await fs.mkdtemp(path.join(hostParent, 'ops-'));
  const plugin = path.join(root, 'Plugins', moduleName);
  const pluginPath = path.join(plugin, moduleName + '.uplugin');
  const sourceDir = path.join(plugin, 'Source', moduleName);
  for (const [name, bytes] of module.files) {
    const file = path.join(sourceDir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes, { flag: 'wx' });
  }
  await fs.writeFile(pluginPath, JSON.stringify({ FileVersion: 3, Version: 1, VersionName: '1',
    Modules: [{ Name: moduleName, Type: 'Editor', LoadingPhase: 'None' }] }), { flag: 'wx' });
  return { root, pluginPath, sourceDir, moduleName };
}

export async function buildOpsPack(c, sources, signal) {
  const modules = [], images = new Map();
  for (const module of sources.modules) {
    signal?.throwIfAborted();
    const dll = await (c.buildOpsModule ?? buildNativeModule)({
      engineRoot: c.engineRoot, outputDir: path.join(c.cacheRoot, 'ops-builds'), kind: 'ops', plan: { module },
      generate: generateOpsModule, identity: identity(c), requiredExports: OPS_EXPORTS,
    });
    if (dll.sourceSha256 !== module.sourceClosureSha256 || dll.engineBuildId !== c.engineBuildId ||
        dll.machine !== 'x64' || dll.delayImports !== false || !OPS_EXPORTS.every(name => dll.requiredExports?.includes(name)))
      fail('ops_build_mismatch', 'Compiled module differs from the official Ops closure');
    const image = await readBytes(await localPath(dll.path), 128 * 1024 * 1024);
    if (sha256(image) !== dll.sha256) fail('ops_build_mismatch', 'DLL changed after inspection');
    images.set(module.domain, image);
    const { files, ...declaration } = module;
    modules.push({ ...declaration, abiVersion: OPS_ABI, dllSha256: dll.sha256, toolchain: dll.toolchain, delayImports: false,
      imports: normalizeImports({ [module.domain]: dll.imports })[module.domain] });
  }
  signal?.throwIfAborted();
  if (!modules.length) return null;
  if ((await discoverOpsSources(c)).sourceClosureSha256 !== sources.sourceClosureSha256) fail('source_changed', 'Bundled Ops sources changed');
  const manifest = { schema: 'ue427-ops-pack-v1', ...identity(c), sourceClosureSha256: sources.sourceClosureSha256, modules };
  const expected = await publishOpsCandidate(c, manifest, images);
  return verifyOpsCandidate(c, sources, { expected });
}
