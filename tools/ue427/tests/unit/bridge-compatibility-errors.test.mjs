import test from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLED_BUILD_ID, isCompatibleBridge } from '../../src/bridge-compatibility.js';
import { BUILD_ID, OPERATION_CAPABILITIES, PREVIOUS_READ_BUILD_ID, HISTORICAL_BUILD_ID } from '../../src/contract/wire.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBridgeManager } from '../../src/bridge-manager.js';

// --- bridge-compatibility.test.mjs ---
{
const base = ['inspect','read_editor_memory','member_name_filter','animations','inherited_contracts','graph_node_identity_v1','load_if_needed_v1'];
const ready = {status:'ready',build_id:BUNDLED_BUILD_ID,capabilities:base};

test('current native status allows handshake and query but requires each operation capability', () => {
  const native = { status: 'ready', build_id: BUILD_ID, capabilities: ['runtime_identity_v1', 'cpp_query_v1'] };
  assert.equal(isCompatibleBridge(native), true);
  assert.equal(isCompatibleBridge(native, 'query', 'query'), true);
  assert.equal(isCompatibleBridge({ ...native, capabilities: native.capabilities.filter(capability => capability !== 'cpp_query_v1') }, 'query', 'query'), false);
  assert.equal(isCompatibleBridge(native, 'read', 'properties'), false);
  assert.equal(isCompatibleBridge(native, 'inspect', 'static_mesh'), false);
});
test('compatibility fails closed for malformed or stale handshakes', () => {
  for (const report of [null, {}, {...ready,status:'error'}, {...ready,build_id:'old'}, {...ready,capabilities:'inspect'}]) assert.equal(isCompatibleBridge(report), false);
  assert.equal(isCompatibleBridge(ready), true);
  for (const name of ['edit_blueprint', 'edit_data_table', 'unknown']) assert.equal(isCompatibleBridge(ready, name), false);
  assert.equal(isCompatibleBridge({ ...ready, build_id: 'UE427EditorBridge-0.12.4-cpp-query-v1' }), false);
});
test('historical build is rejected while the guarded build without dangerous capabilities is accepted', () => {
  assert.equal(HISTORICAL_BUILD_ID, 'UE427EditorBridge-0.10.0-world-lifecycle-guard-v1');
  assert.equal(BUNDLED_BUILD_ID, BUILD_ID);
  assert.equal(isCompatibleBridge({ ...ready, build_id: PREVIOUS_READ_BUILD_ID }), false);
  assert.equal(isCompatibleBridge({ ...ready, build_id: 'UE427EditorBridge-0.10.0-registry-sync-guard-v1' }), false);
  assert.equal(isCompatibleBridge({ ...ready, build_id: HISTORICAL_BUILD_ID }), false);
  assert.equal(isCompatibleBridge({ ...ready, build_id: BUNDLED_BUILD_ID }), true);
});
for (const [operation,view,capability] of [['inspect','defaults','blueprint_defaults_v1'],['inspect','data','data_assets_v1'],['inspect','material','material_inspect_v1'],['inspect_niagara','full','niagara_inspect_v1']]) test(`compatibility checks ${capability} only for the requested read`, () => {
  assert.equal(isCompatibleBridge(ready,operation,view), false);
  assert.equal(isCompatibleBridge({...ready,capabilities:[...base,capability,...operation === 'inspect_niagara' ? ['niagara_selective_v1'] : []]},operation,view), true);
  assert.equal(isCompatibleBridge(ready,'status'), true);
});
test('a bridge advertising any disabled dangerous capability is incompatible for every operation', () => {
  const operations = [
    ['status', 'full'], ['inspect', 'full'], ['inspect', 'world'], ['inspect', 'static_mesh'],
    ['inspect_niagara', 'full'], ['blueprint_batch', 'full'], ['data_batch', 'full'],
    ['discover_registry', 'full'], ['cached_registry_subpaths', 'full'],
  ];
  const capabilities = [...base, 'editor_world_v1', 'niagara_inspect_v1', 'niagara_selective_v1', OPERATION_CAPABILITIES.blueprint_batch, OPERATION_CAPABILITIES.data_batch];
  for (const disabled of ['editor_world_static_materials_v1', 'static_mesh_inspect_v1', 'asset_registry_v1', 'asset_registry_tags_v1', 'asset_registry_package_flags_v1', 'asset_registry_package_edges_v1', 'asset_registry_disk_size_v1', 'asset_registry_discovery_v1', 'asset_registry_discovery_tags_v1', 'asset_registry_discovery_class_filter_v1', 'asset_registry_cached_subpaths_v1']) {
    const report = {...ready, capabilities: [...capabilities, disabled]};
    assert.equal(isCompatibleBridge(report), false);
    for (const [operation, view] of operations) assert.equal(isCompatibleBridge(report, operation, view), false, `${disabled}: ${operation}/${view}`);
  }
  const report = {...ready, capabilities};
  for (const [operation, view] of operations.filter(([operation, view]) => view !== 'static_mesh' && !['discover_registry', 'cached_registry_subpaths'].includes(operation))) assert.equal(isCompatibleBridge(report, operation, view), true, `${operation}/${view}`);
  for (const operation of ['discover_registry', 'cached_registry_subpaths']) assert.equal(isCompatibleBridge(report, operation), false);
  assert.equal(isCompatibleBridge(report, 'inspect', 'static_mesh'), false);
});
}

// --- bridge-manager-errors.test.mjs ---
{
/**
 * Compact bridge-manager fixture for the rejection vocabulary. The fixture
 * style matches tests/mcp-bridge-manager.test.mjs but only builds what each code
 * path needs.
 */
async function fixture(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-manager-errors-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const engineRoot = path.join(root, 'EngineInstall');
  const sourceRoot = path.join(root, 'native');
  const project = path.join(root, 'Project', 'Test.uproject');
  const cacheRoot = path.join(root, 'cache');
  async function put(p, value) { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, typeof value === 'string' ? value : JSON.stringify(value)); }
  await put(project, { EngineAssociation: '4.27' });
  await put(path.join(engineRoot, 'Engine/Build/Build.version'), { MajorVersion: 4, MinorVersion: 27, PatchVersion: 2 });
  await put(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine-build' });
  for (const name of ['Engine/Binaries/Win64/UE4Editor.exe', 'Engine/Binaries/Win64/UE4Editor-Core.dll', 'Engine/Build/BatchFiles/RunUAT.bat']) await put(path.join(engineRoot, name), 'fixture-not-executable');
  await put(path.join(sourceRoot, 'UE427EditorBridge.uplugin'), { Version: 4, VersionName: '0.4.0', EnabledByDefault: true });
  await put(path.join(sourceRoot, 'Source/Test.cpp'), 'native-source');
  const ops = {
    sourceRoot,
    registryEngine: async () => engineRoot,
    editors: async () => [],
    build: async ({ sourceRoot: source, output, logPath }) => {
      await fs.cp(source, output, { recursive: true });
      const descriptor = JSON.parse(await fs.readFile(path.join(source, 'UE427EditorBridge.uplugin')));
      delete descriptor.EnabledByDefault;
      await fs.writeFile(path.join(output, 'UE427EditorBridge.uplugin'), JSON.stringify({ ...descriptor, Installed: true }));
      await put(path.join(output, 'Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine-build', Modules: { UE427EditorBridge: 'UE4Editor-UE427EditorBridge.dll' } });
      await put(path.join(output, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'fixture-dll');
      await put(logPath, 'mock build');
    },
    rename: (from, to) => fs.rename(from, to),
    unlinkDeployLock: (p) => fs.unlink(p),
    ...overrides,
  };
  const manage = createBridgeManager(ops);
  return { root, project, sourceRoot, engineRoot, cacheRoot, manage, ops, put, args: { project, cacheRoot } };
}
const approve = async () => true;

const CASES = [
  { code: 'invalid_args', run: (f) => f.manage({ ...f.args, action: 'explode' }, { approve }) },
  { code: 'engine_not_found', fixture: { registryEngine: async () => null }, run: (f) => f.manage(f.args) },
  {
    code: 'unsupported_engine',
    setup: (f) => f.put(path.join(f.engineRoot, 'Engine/Build/Build.version'), { MajorVersion: 5, MinorVersion: 3 }),
    run: (f) => f.manage(f.args),
  },
  {
    code: 'invalid_engine',
    setup: (f) => fs.rm(path.join(f.engineRoot, 'Engine/Binaries/Win64/UE4Editor.exe')),
    run: (f) => f.manage(f.args),
  },
  { code: 'unsafe_cache', run: (f) => f.manage({ ...f.args, cacheRoot: path.join(f.engineRoot, 'cache') }) },
  {
    code: 'engine_target_refused',
    setup: async (f) => { f.insideProject = path.join(f.engineRoot, 'Project', 'Inside.uproject'); await f.put(f.insideProject, { EngineAssociation: '4.27' }); },
    run: (f) => f.manage({ project: f.insideProject, cacheRoot: f.cacheRoot }),
  },
  {
    code: 'invalid_project',
    setup: (f) => f.put(f.project, { EngineAssociation: '4.27', AdditionalPluginDirectories: [''] }),
    run: (f) => f.manage(f.args),
  },
  { code: 'process_probe_failed', fixture: { editors: async () => null }, run: (f) => f.manage(f.args) },
  {
    code: 'source_changed',
    // editors() runs after the source hash and before the prepare snapshot copy.
    run: (f) => createBridgeManager({ ...f.ops, editors: async () => { f.put(path.join(f.sourceRoot, 'Source/Test.cpp'), 'mutated after hashing'); return []; } })({ ...f.args, action: 'prepare' }, { approve }),
  },
  {
    code: 'cache_changed',
    run: async (f) => {
      const prepared = await f.manage({ ...f.args, action: 'prepare' }, { approve });
      assert.equal(prepared.outcome, 'prepared', prepared.error);
      return f.manage({ ...f.args, action: 'deploy' }, { approve: async (reason) => {
        if (reason.startsWith('Deploy')) await f.put(path.join(prepared.cachePath, 'package/Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'tampered after approval');
        return true;
      } });
    },
  },
  {
    code: 'cache_busy',
    run: async (f, t) => {
      const checked = await f.manage(f.args);
      await f.put(path.join(f.cacheRoot, checked.fingerprint + '.lock'), 'held by another process');
      const base = Date.now();
      let calls = 0;
      const clock = t.mock.method(Date, 'now', () => (++calls === 1 ? base : base + 31000));
      try { return await f.manage({ ...f.args, action: 'prepare' }, { approve }); }
      finally { clock.mock.restore(); }
    },
  },
];
for (const entry of CASES) test(`manager rejects with ${entry.code}`, async (t) => {
  const f = await fixture(t, entry.fixture);
  if (entry.setup) await entry.setup(f);
  const result = await entry.run(f, t);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, entry.code, result.error);
  assert.equal(typeof result.error, 'string');
  assert.ok(result.nextAction);
});

test('rollback_failed reports the recovery path when install and rollback both fail', async (t) => {
  const f = await fixture(t);
  const plugin = path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge');
  await f.put(path.join(plugin, 'old.txt'), 'old plugin');
  const manage = createBridgeManager({ ...f.ops, rename: async (from, to) => {
    const base = path.basename(from);
    if (base === 'stage') throw new Error('injected install failure');
    if (base === 'plugin' && path.basename(to) === 'UE427EditorBridge') throw new Error('injected rollback failure');
    return fs.rename(from, to);
  } });
  const result = await manage({ ...f.args, action: 'deploy' }, { approve });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'rollback_failed');
  assert.match(result.error, /rollback also failed/);
  assert.match(result.error, /injected rollback failure/);
  assert.match(result.error, /Recover from/);
});
}
