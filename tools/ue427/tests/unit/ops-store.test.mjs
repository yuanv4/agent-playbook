import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BUILD_ID } from '../../src/contract/wire.mjs';
import { inspectDump, sourceDigest } from '../../src/ops/native-module-builder.mjs';
import { buildCandidate } from '../../dev/build-ops-pack.mjs';
import { discoverOpsSources, OPS_DOMAINS, OPS_EXPORTS } from '../../src/ops/ops-builder.mjs';
import { OWNED_SHARED } from '../../src/bridge-manager.js';
import { opsProductRoot, engineRootHash16, safeSegment, parseManifestStrict, prepareOpsTransaction, sha256,
  transitionOpsTransaction, readOpsTransaction, planOpsCleanup, opsTrustPath } from '../../src/ops/ops-store.mjs';
import { effectPolicy } from '../../mcp/ue427/policy.mjs';
import { writeGrant } from '../../mcp/ue427/host-grant.mjs';
import { failure, outcome } from '../../mcp/ue427/result.mjs';
import { callTool } from '../../mcp/ue427/run.mjs';
import { fixture } from '../fixtures/mcp-fixture.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { isEpoch, OPS_ABI } from '../../src/ops/ops-contract.mjs';

async function context(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ops-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { userRoot: path.join(root, 'local'), engineRoot: path.join(root, 'engine'), engineBuildId: '4.27:/A~', bridgeBuildId: BUILD_ID };
}

test('production Ops closure ignores nested test and build debris while pinning used Shared code', async t => {
  const { userRoot } = await context(t);
  const c = { opsRoot: path.join(userRoot, 'OpsModules'), sharedRoot: path.join(userRoot, 'Shared') };
  await fs.cp(OWNED_SHARED, c.sharedRoot, { recursive: true });
  async function put(file) {
    const target = path.join(c.opsRoot, 'ActorOps', file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, 'IMPLEMENT_MODULE(FDefaultModuleImpl, Ignored)');
  }
  await put('Private/Entry.cpp');
  const before = await discoverOpsSources(c);
  for (const name of ['Tests/Parser.cpp', 'Private/tEsTs/Bad.cpp', 'OldTeStS.CPP', 'Private/Binaries/X.cpp',
    'INtermediate/Y.cpp', 'saved/Z.cpp', 'Private/a.dll', 'b.PDB', 'c.obj', 'd.Log']) await put(name);
  await fs.appendFile(path.join(c.sharedRoot, 'ReflectedValueWriter.cpp'), '// unrelated');
  assert.deepEqual(await discoverOpsSources(c), before);
  await fs.appendFile(path.join(c.sharedRoot, 'ComponentScalar.cpp'), '// changed');
  assert.notEqual((await discoverOpsSources(c)).sourceClosureSha256, before.sourceClosureSha256);
});

const actorEdit = { action: 'actor_batch', session: 's', asset: '/Game/Test',
  batch: { expectedDirty: false, operations: [{ opId: 'spawn', op: 'spawn_actor', classPath: '/Script/Engine.Actor' }] } };

test('all nine Ops requests require their active module while kernel services remain available', async t => {
  const { dir, ready, invoke, calls } = fixture(t, { ipc: true });
  const plugin = path.join(dir, 'Engine/Plugins/UE427EditorBridge');
  const dll = path.join(plugin, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll');
  ready.runtime_identity = { plugin_root: plugin, module_path: dll, module_manager_path: dll, unavailable: [] };
  const domainCaps = Object.values(OPS_DOMAINS).flatMap(d => d.capabilities);
  ready.capabilities = [...ready.capabilities.filter(c => !domainCaps.includes(c)), 'runtime_identity_v1'];
  ready.ops_pack = { epoch: randomUUID().replaceAll('-', ''), abiVersion: OPS_ABI, bridgeBuildId: BUILD_ID,
    engineRoot: dir, engineBuildId: 'fixture', activeManifestSha256: '', modules: {}, diagnostics: {},
    builtinDomains: [] };
  const status = (await invoke('ue427_bridge', { action: 'status' })).result.report;
  const verified = (await invoke('ue427_bridge', { action: 'verify' })).result;
  assert.equal(status.status, 'ready');
  assert.equal(verified.status, 'live_verified');
  assert.deepEqual(status.ops_pack, verified.opsPack);
  assert.ok(isEpoch(verified.opsPack.epoch));
  assert.ok(verified.capabilities.includes('ops_pack_v1'));
  assert.ok(!verified.capabilities.some(c => domainCaps.includes(c)));
  calls.length = 0;
  const asset = actorEdit.asset;
  const batch = op => ({ expectedDirty: false, operations: [{ opId: 'one', ...op }] });
  const material = { name: 'Amount', kind: 'scalar', association: 'global', index: -1 };
  const expected = { ...material, base: '/Game/Base.Base', effective: 2, functions: [], levels: [{ path: '/Game/Inst.Inst', local: false }],
    sources: [{ guid: '1234567890abcdef1234567890abcdef', owner: '/Game/Base.Base', default: 2 }] };
  const requests = [
    ['ue427_edit', actorEdit, 'actor_batch'],
    ['ue427_edit', { action: 'data_batch', asset, batch: batch({ op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' },
      expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } }) }, 'data_batch'],
    ['ue427_edit', { action: 'material_batch', asset, batch: batch({ expected, value: 7 }) }, 'material_batch'],
    ['ue427_edit', { action: 'create_blueprint', asset, parentClass: '/Script/Engine.Actor' }, 'create_blueprint'],
    ['ue427_edit', { action: 'batch', asset, batch: batch({ op: 'add_function', name: 'Test' }) }, 'blueprint_batch'],
    ['ue427_load', { content: 'graph', target: asset, graph: { name: 'Graph' } }, 'discover_blueprint_graph'],
    ['ue427_load', { content: 'data.structure', target: asset }, 'read_data_structure'],
    ['ue427_load', { content: 'material.structure', target: asset, ...material }, 'read_material_structure'],
    ['ue427_load', { content: 'blueprint.structure', target: asset }, 'read_blueprint_structure'],
  ];
  for (const [tool, args] of requests) {
    const missing = await invoke(tool, { session: 's', ...args }, 'unavailable');
    if (args.content === 'blueprint.structure') {
      assert.equal(missing.result.error.code, 'ops_module_unavailable');
      assert.equal(missing.result.recovery.automaticRetry, false);
    } else {
      assert.equal(missing.error.code, 'ops_module_unavailable');
      assert.equal(missing.error.rejectedBeforeExecution, true);
      assert.equal(missing.error.recovery.publication, 'not_published');
    }
    assert.deepEqual(calls.splice(0), ['status']);
  }
  for (const [tool, args, operation] of [
    ['ue427_inspect_runtime', { action: 'logs', cursor: 0 }, 'inspect_runtime'],
    ['ue427_play', { action: 'pie_start' }, 'play_control'],
    ['ue427_screenshot', { output_path: path.join(dir, 'view.png') }, 'inspect_runtime'],
    ['ue427_search', { action: 'assets', packagePath: '/Game' }, 'search_assets'],
    ['ue427_python', { code: 'pass' }, 'exec_python'],
  ]) {
    await invoke(tool, { session: 's', ...args });
    assert.deepEqual(calls.splice(0), ['status', operation]);
  }
  ready.capabilities.push(...domainCaps);
  ready.ops_pack.activeManifestSha256 = 'a'.repeat(64);
  for (const [domain, declaration] of Object.entries(OPS_DOMAINS)) {
    ready.ops_pack.modules[domain] = { ...declaration, generation: 1, dllSha256: sha256(domain) };
  }
  for (const [tool, args, operation] of requests) {
    await invoke(tool, { session: 's', ...args });
    assert.deepEqual(calls.splice(0), ['status', operation]);
  }
});

test('queued ActorOps generation rejection survives the actual client and MCP recovery projection', async t => {
  const { project, invoke, ready } = fixture(t, { ipc: true });
  const sent = [];
  await installTransport(t, project, 's', body => {
    sent.push(body);
    if (body.operation === 'status') return { ...ready, ops_pack: { modules: { ActorOps: { generation: 1 } }, builtinDomains: [] } };
    return { status: 'error', error: 'ops_generation_changed_while_queued', build_id: BUILD_ID, possibly_modified: false };
  });
  const { error } = await invoke('ue427_edit', actorEdit, 'failed', { editorRequest: undefined });
  assert.deepEqual(sent.map(r => r.operation), ['status', 'actor_batch']);
  assert.equal(error.code, 'ops_generation_changed_while_queued');
  assert.equal(error.requestId, sent[1].request_id);
  assert.equal(error.rejectedBeforeExecution, true);
  assert.equal(error.recovery.outcome, 'rejected');
  assert.equal(error.recovery.publication, 'published');
  assert.equal(error.recovery.mayHaveModifiedAsset, false);
  assert.equal(error.recovery.replayAllowed, false);
  assert.match(error.recovery.nextAction, /generation.*Do not replay/);
});

test('development Ops build isolates compiler output and provenance from engine and trust', async t => {
  const c = await context(t);
  const cache = path.join(path.dirname(c.engineRoot), 'cache');
  const args = ['--engine-root', c.engineRoot, '--cache-root', cache, '--approval-base', c.userRoot];
  const binaries = path.join(c.engineRoot, 'Engine/Binaries/Win64');
  await fs.mkdir(binaries, { recursive: true });
  await fs.writeFile(path.join(binaries, 'UE4Editor.modules'), JSON.stringify({ BuildId: c.engineBuildId }));
  const before = await fs.readdir(c.engineRoot, { recursive: true });
  const builds = [];
  const imageFor = name => Buffer.from('inspected fixture ' + name);
  const compile = async ({ outputDir, plan, generate, requiredExports }) => {
    assert.equal(outputDir, path.join(cache, 'ops-builds'));
    await fs.mkdir(outputDir, { recursive: true });
    const { root, sourceDir, moduleName } = await generate({ hostParent: outputDir, ...plan });
    builds.push(moduleName);
    const image = imageFor(moduleName);
    assert.deepEqual(requiredExports, OPS_EXPORTS);
    const file = path.join(root, 'fixture.dll');
    await fs.writeFile(file, image);
    return { machine: 'x64', requiredExports, delayImports: false, engineBuildId: c.engineBuildId, path: file,
      sourceSha256: await sourceDigest(sourceDir), sha256: sha256(image), imports: ['KERNEL32.dll'],
      toolchain: 'Visual Studio 2019 14.29 / Windows 10.0 SDK' };
  };
  for (const invalid of [['--domain', '../ActorOps'], ['--domain', 'UnknownOps'], ['--domain', ''], ['--cache-root', 'relative'],
    ['--cache-root', path.join(c.engineRoot, 'tmp')], ['--approval-base', path.join(c.engineRoot, 'local')]])
    await assert.rejects(buildCandidate([...args, ...invalid], compile));
  assert.deepEqual(builds, []);
  const result = await buildCandidate(args, compile);
  const domains = ['ActorOps', 'DataOps', 'MaterialOps', 'BlueprintOps'];
  assert.deepEqual(builds.splice(0), domains);
  assert.deepEqual(result.modules.map(m => m.domain), domains);
  const all = await buildCandidate([...args, '--domain', 'all'], compile);
  assert.deepEqual(builds.splice(0), domains);
  assert.equal(all.candidateManifestSha256, result.candidateManifestSha256);
  const single = await buildCandidate([...args, '--domain', 'DataOps'], compile);
  assert.deepEqual(builds, ['DataOps']);
  assert.deepEqual(single.modules.map(m => m.domain), ['DataOps']);
  assert.notEqual(single.sourceClosureSha256, result.sourceClosureSha256);
  assert.equal(result.deployed, false);
  assert.equal(result.candidateManifestSha256, sha256(await fs.readFile(result.manifestPath)));
  assert.ok(result.provenancePath.startsWith(path.join(c.userRoot, 'UE427EditorBridge/OpsProvenance')));
  assert.equal(JSON.parse(await fs.readFile(result.provenancePath)).candidateManifestSha256, result.candidateManifestSha256);
  assert.deepEqual(await fs.readdir(path.join(c.userRoot, 'UE427EditorBridge')), ['OpsProvenance']);
  assert.deepEqual(await fs.readdir(c.engineRoot, { recursive: true }), before);
  for (const module of result.modules) {
    const image = imageFor(module.domain);
    assert.equal(module.sizeBytes, image.length);
    assert.equal(module.dllSha256, sha256(image));
    assert.deepEqual(module.imports, ['kernel32.dll']);
    assert.deepEqual(module.requiredExports, OPS_EXPORTS);
    assert.equal(module.delayImports, false);
  }
});

test('Ops document keys, numeric bounds and Windows paths are canonical', async t => {
  const c = await context(t);
  for (const input of ['{"a":1,"a":2}', '{"a":[{"name":1,"n\\u0061me":0}]}', '{"imports":1e400}', '{"x":NaN}', 'null'])
    assert.throws(() => parseManifestStrict(input));
  assert.deepEqual(parseManifestStrict('{"a":[{"x":"\\\"a\\\":"},{"x":2}]}'), { a: [{ x: '"a":' }, { x: 2 }] });
  assert.equal(safeSegment(c.engineBuildId), '4.27~3A~2FA~7E');
  assert.equal(safeSegment('..'), '~2E~2E');
  assert.equal(safeSegment('CON.txt'), '~CON.txt');
  assert.equal(engineRootHash16('C:\\UE_4.27\\'), 'a7c8b01ef79fc3aa');
  assert.ok(opsTrustPath(c).startsWith(c.userRoot));
  assert.ok(opsProductRoot(c).startsWith(c.engineRoot));
});

test('Ops dry-run preserves even orphaned DLLs and keeps pending transactions', async t => {
  const c = await context(t);
  const modules = path.join(opsProductRoot(c), 'modules');
  await fs.mkdir(modules, { recursive: true });
  const dll = 'ActorOps_' + 'a'.repeat(64) + '.dll';
  await fs.writeFile(path.join(modules, dll), 'mapped');
  assert.deepEqual(await planOpsCleanup(c), [{ file: dll, candidate: true, reasons: ['possibly_resident'] }]);
  assert.equal(await fs.readFile(path.join(modules, dll), 'utf8'), 'mapped');
});

test('Ops transactions enforce persistent transitions, stale writers and no outgoing unknown edge', async t => {
  const c = await context(t);
  for (const route of [['failed'], ['staged', 'failed'], ['staged', 'committed'], ['staged', 'activating', 'unknown'],
    ['staged', 'activating', 'failed'], ['staged', 'activating', 'active', 'committed'],
    ['staged', 'activating', 'active', 'activated_not_committed', 'committed']]) {
    let tx = await prepareOpsTransaction(c, { transactionId: randomUUID(), expectedDiskManifestSha256: '', candidateManifestSha256: 'a'.repeat(64) });
    const stale = tx;
    assert.equal(tx.state, 'prepared');
    for (const state of route) {
      if (state === 'activating') await assert.rejects(transitionOpsTransaction(c, tx, state));
      tx = await transitionOpsTransaction(c, tx, state, state === 'activating' ? { requestId: randomUUID() } :
        state === 'active' ? { activatedEpoch: 'a'.repeat(32), activatedGenerations: { ActorOps: 1 } } : {});
      assert.deepEqual(await readOpsTransaction(c, tx.transactionId), tx);
    }
    await assert.rejects(transitionOpsTransaction(c, stale, 'staged'));
    await assert.rejects(transitionOpsTransaction(c, tx, 'activating', { requestId: randomUUID() }));
  }
});

test('multi-export dumpbin audit requires all three case-sensitive direct names and complete imports', () => {
  const dump = ['8664 machine (x64)', 'DLL', '0 [ 0] RVA [size] of Delay Import Directory',
    'Image has the following dependencies:', 'UE4Editor-Core.dll', 'KERNEL32.dll',
    'Section contains the following exports for example.dll', ...OPS_EXPORTS.map((name, i) => '  ' + i + ' 1 00003000 ' + name)].join('\n');
  const info = inspectDump(dump, OPS_EXPORTS);
  assert.equal(info.delayImports, false);
  assert.deepEqual(info.imports, ['UE4Editor-Core.dll', 'KERNEL32.dll']);
  for (const name of OPS_EXPORTS) for (const bad of ['', name.toLowerCase(), name + ' = other.Fn'])
    assert.throws(() => inspectDump(dump.replace(name, bad), OPS_EXPORTS));
});

test('Ops substep cannot inherit local deployment authority or change pins', async () => {
  const args = { action: 'deploy', project: 'p', session: randomUUID(), candidateManifestSha256: 'a'.repeat(64) };
  const request = { project: args.project, session: args.session, manifestSha256: args.candidateManifestSha256 };
  const req = { opId: 'bridge.ops_reload', request };
  for (const opId of ['bridge.deploy', 'bridge.prepare']) assert.equal(await (await effectPolicy(opId, args)).authorize(req), false);
  const policy = await effectPolicy('bridge.deploy', { ...args, reloadOps: true });
  assert.equal(await policy.authorize(req), true);
  for (const field of Object.keys(request)) assert.equal(await policy.authorize({ ...req, request: { ...request, [field]: 'other' } }), false);
  await assert.rejects(writeGrant('', {}, undefined, 'unrecognized'), TypeError);
});

test('Ops parameters are deploy-only, mutually exclusive, and require IPC for live activation', async () => {
  const reload = { reloadOps: true, session: randomUUID(), candidateManifestSha256: 'b'.repeat(64) };
  const tx = { recoverTransactionId: randomUUID() };
  for (const args of [{ reloadOps: false }, { session: 'A' }, tx, { candidateManifestSha256: reload.candidateManifestSha256 }, { approvedImports: {} }])
    assert.equal((await callTool('ue427_bridge_maintain', { action: 'prepare', ...args }, { ipc: true })).category, 'invalid');
  for (const args of [{ reloadOps: true }, { ...reload, enableProject: true }, { ...reload, reopenEditor: true }, { ...reload, ...tx },
    { ...tx, enableProject: true }, { ...tx, reopenEditor: true }, { recoverTransactionId: 'bad' }])
    assert.equal((await callTool('ue427_bridge_maintain', { action: 'deploy', ...args }, { ipc: true })).category, 'invalid');
  for (const args of [reload, tx]) assert.equal((await callTool('ue427_bridge_maintain', { action: 'deploy', ...args }, { ipc: false })).category, 'denied');
});

test('standalone Ops state and thrown transaction evidence remain visible', () => {
  for (const wrap of [x => x, report => ({ report })]) {
    assert.equal(outcome(wrap({ state: 'unknown' })).category, 'unknown');
    assert.deepEqual(outcome(wrap({ state: 'activated_not_committed' })), { category: 'failed', code: 'activated_not_committed' });
  }
  const facts = { transactionId: randomUUID(), diskCommitted: false, runtimeActivated: true, candidateManifestSha256: 'a'.repeat(64), lockOwner: { pid: 7 } };
  const { error } = failure(Object.assign(new Error('failed'), facts));
  for (const [key, value] of Object.entries(facts)) assert.deepEqual(error[key], value);
});
