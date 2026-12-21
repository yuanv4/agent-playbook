import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { mount, tool } from '../fixtures/support.mjs';
import { inventoryAssets } from '../../tools/ue427/src/asset-inventory.mjs';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { createRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt, parseOfflineReceipt } from '../../tools/ue427/src/protocol.mjs';
import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import { readArguments, recipes } from '../../tools/ue427/src/reading/registry.mjs';
import { createQueryArtifactResolver } from '../../tools/ue427/src/reading/query-artifacts.mjs';
import { queryEcho, QUERY_POLICY } from '../../tools/ue427/src/reading/query-contract.mjs';
import { validateQuerySpec } from '../../tools/ue427/src/query/index.mjs';
import { BUILD_ID, BASE_CAPABILITIES, contractFor } from '../../tools/ue427/src/contract/wire.mjs';

const project = path.resolve('QueryFixture.uproject');
const target = '/Game/Textures/T_Fixture';
const receiptPath = path.resolve('query-receipt.json');
const artifact = { path: path.resolve('query-fixture.dll'), sha256: 'a'.repeat(64), engine: '4.27.2|fixture-engine', bridge: BUILD_ID, toolchain: 'clang|fixture|x64', policy: QUERY_POLICY };
const policy = { authorize: () => true, assertWritable: () => { throw new Error('unexpected write'); } };
function propertyResult(request) {
  const p = request.parameters;
  const c = contractFor('read', 'properties');
  return { schema: 'ue427-editor-receipt-v1', request_id: 'query-test', status: 'ok', project, session: 's', build_id: BUILD_ID,
    asset: `${target}.T_Fixture`, asset_class: '/Script/Engine.Texture2D', source: 'editor_memory', dirty: false,
    load_if_needed: false, was_loaded: true, loaded_by_request: false, view: 'properties', report_version: c.reportVersion, scope: c.scope,
    capabilities: c.receiptCapabilities, complete_for_scope: true, limitations: ['Synthetic fixture.'],
    read: { target: { kind: 'object', object_path: `${target}.T_Fixture`, class_path: '/Script/Engine.Texture2D' }, requested_target: p.target,
      discover: p.discover, requested_fields: p.propertyNames ?? [], budget: p.readBudget, schema_complete: true, budget_exhausted: false,
      fields: (p.propertyNames ?? ['SRGB']).map(name => ({ name, type: 'BoolProperty', declaration_owner: '/Script/Engine.Texture', array_dim: 1, partial: false, unordered: false, state: p.discover ? 'available' : 'present', ...(p.discover ? {} : { value: false }) })) } };
}
function envelope(request, result = propertyResult(request)) {
  return { schema: 'ue427-editor-receipt-v1', request_id: 'query-test', status: 'ok', operation: 'query', view: 'query', project, session: 's', build_id: BUILD_ID,
    asset: `${target}.T_Fixture`, capabilities: ['cpp_query_v1'], report_version: 'ue427-cpp-query-report-v1', scope: 'approved-resident-cpp-query', complete_for_scope: result.complete_for_scope ?? true, limitations: ['Synthetic query fixture.'], query: queryEcho(request.query), result };
}
function serviceFixture(cppResult = { width: 512 }) {
  const calls = []; let text;
  const service = createUE427Service({ policy, prepareQuery: async plan => { calls.push(['resolve', plan]); return artifact; },
    manageBridge: async () => ({ outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }),
    editorRequest: async request => {
      calls.push(['request', request]);
      if (request.operation === 'status') return { report: { status: 'ready', project, session: 's', build_id: BUILD_ID, capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1'] }, receiptPath };
      assert.equal(request.operation, 'query');
      text = JSON.stringify(envelope(request, request.parameters.operation === 'cpp' ? cppResult : undefined));
      return { report: parseReceipt(text, { request, requestId: 'query-test' }), receiptPath };
    }, readReceipt: async () => { calls.push(['offline']); return text; } });
  return { service, calls, get text() { return text; } };
}

test('all enabled acquisitions resolve an executable C++ recipe and never plan a disabled domain', () => {
  for (const id of ['properties', 'blueprint', 'blueprint.graphs', 'blueprint.functions', 'blueprint.variables', 'blueprint.defaults', 'data.asset', 'data.rows', 'material.graph', 'material.overrides', 'niagara.structure', 'widget.tree', 'widget.animations', 'world.actors']) {
    const plan = planRead({ project, target, content: id, ...(id === 'properties' ? { fields: ['SRGB'] } : {}) });
    assert.equal(plan.queryPlan.recipeId, id);
    assert.match(plan.queryPlan.queryHash, /^[a-f0-9]{64}$/);
    assert.equal(recipes[id].executor, 'cpp_module');
  }
  for (const id of ['registry', 'registry.discovery', 'registry.subpaths', 'static_mesh']) {
    assert.equal(recipes[id].executor, 'historical_only');
    assert.throws(() => planRead({ project, target, content: id }));
  }
});

test('service executes one generic query and re-expands its validated source without acquisition', async () => {
  const fixture = serviceFixture();
  const result = await fixture.service.execute('ue427_read', { project, target, fields: ['SRGB'] });
  assert.ok(result.facts, JSON.stringify(result));
  assert.equal(result.facts.properties.fields[0].value, false);
  assert.equal(result.source.operation, 'query');
  assert.equal(result.source.view, 'query');
  assert.equal(result.source.selection.parameters.operation, 'read');
  assert.equal(result.source.selection.query.artifact.sha256, artifact.sha256);
  const count = fixture.calls.filter(c => c[0] === 'request').length;
  const historical = await fixture.service.execute('ue427_read', { source: result.source });
  assert.equal(historical.facts.properties.fields[0].value, false);
  assert.equal(historical.freshness, 'historical');
  assert.equal(fixture.calls.filter(c => c[0] === 'request').length, count);
  assert.deepEqual(JSON.parse(JSON.stringify(historical.source)), JSON.parse(JSON.stringify(result.source)));
});

for (const version of ['0.12.0', '0.12.1', '0.12.2']) test(version + ' receipts remain readable offline but cannot authorize a live query', async () => {
  const fixture = serviceFixture();
  const result = await fixture.service.execute('ue427_read', { project, target, fields: ['SRGB'] });
  const build = 'UE427EditorBridge-' + version + '-cpp-query-v1';
  const source = structuredClone(result.source);
  source.build = source.selection.query.artifact.bridge = build;
  const historical = JSON.parse(fixture.text);
  historical.build_id = historical.result.build_id = build;
  const offline = createUE427Service({ policy, readReceipt: async () => JSON.stringify(historical) });
  const replay = await offline.execute('ue427_read', { source });
  assert.equal(replay.facts.properties.fields[0].value, false);
  assert.equal(replay.freshness, 'historical');
  assert.throws(() => createRequest({ operation: 'query', view: 'query', project, asset: target, ...source.selection }), /runtime identity/);
  source.selection.query.artifact.bridge = BUILD_ID;
  assert.throws(() => planRead({ source }), /runtime identity/);
});

test('a new approved C++ expression uses the same service and returns copied facts', async () => {
  const fixture = serviceFixture();
  const query = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());' };
  const result = await fixture.service.execute('ue427_read', { project, target, query });
  assert.equal(result.content, 'cpp.query');
  assert.ok(result.facts, JSON.stringify(result));
  assert.deepEqual(result.facts['cpp.query'], { width: 512 });
  assert.equal(result.source.selection.query.recipeId, 'cpp.query');
  assert.deepEqual(JSON.parse(JSON.stringify(result.source.selection.parameters.querySpec)), query);
  const historical = await fixture.service.execute('ue427_read', { source: result.source });
  assert.deepEqual(historical.facts['cpp.query'], { width: 512 });
  const alteredSource = JSON.parse(JSON.stringify(result.source));
  alteredSource.selection.parameters.querySpec.source = 'emit("width", target.GetSizeY());';
  assert.throws(() => readArguments({ source: alteredSource }), /query identity/);
});

test('offline cpp query projection excludes the unselected result from observation', async () => {
  const output = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, 'z'.repeat(200)]));
  const fixture = serviceFixture(output);
  const query = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: Object.entries(output).map(([key, value]) => `emit("${key}", "${value}");`).join('\n') };
  const live = await fixture.service.execute('ue427_read', { project, target, query, maxOutputBytes: 65536 });
  assert.ok(live.source, JSON.stringify(live));
  const result = await fixture.service.execute('ue427_read', { source: live.source, projection: { pointer: '/f0' }, maxOutputBytes: 16384 });
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  assert.equal(result.facts['cpp.query'].value, 'z'.repeat(200));
  assert.equal(Object.hasOwn(result.observation, 'result'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 16384);
});

test('receipt query identity, original selection and nested caller expectations cannot be replaced', async () => {
  const fixture = serviceFixture();
  const result = await fixture.service.execute('ue427_read', { project, target, fields: ['SRGB'] });
  const source = result.source;
  const request = createRequest({ operation: 'query', view: 'query', project, asset: target, session: 's', ...source.selection });
  for (const mutate of [v => { v.query.queryHash = 'b'.repeat(64); }, v => { v.query.policy = 'forged'; }, v => { v.result.read.requested_fields = ['Different']; }, v => { v.result.session = 'different'; }, v => { v.result.build_id = 'old'; }]) {
    const changed = JSON.parse(fixture.text); mutate(changed);
    assert.throws(() => parseOfflineReceipt(JSON.stringify(changed), { request, requestId: source.requestId, build: source.build }));
  }
  assert.throws(() => readArguments({ source, content: 'material.graph' }));
  assert.throws(() => readArguments({ source, session: 'another' }));
});

test('missing artifact is an infrastructure diagnostic with no communication or implicit build', async () => {
  let calls = 0;
  const unexpected = () => { calls++; throw new Error('unexpected acquisition'); };
  const service = createUE427Service({ policy, editorRequest: unexpected, manageBridge: unexpected });
  const result = await service.execute('ue427_read', { project, target, fields: ['SRGB'] });
  assert.equal(result.error.code, 'query_artifact_unavailable');
  assert.equal(result.error.diagnostic.phase, 'load');
  assert.equal(result.recovery.automaticRetry, false);
  assert.equal(calls, 0);
});

test('registered widget read returns a lossless missing-manifest diagnostic', async () => {
  const unexpected = () => { throw new Error('unexpected acquisition or approval'); };
  const mounted = mount(unexpected, { editorRequest: unexpected, manageBridge: unexpected }, 'danger-full-access');
  const result = await tool(mounted, 'ue427_read').execute({ project, target: '/Game/GameSeaplane/UI/WBP_SP_HUD', content: 'widget.tree', maxOutputBytes: 12000 }, { agent: { session: {} } });
  assert.equal(result.error.code, 'query_artifact_unavailable');
  assert.equal(result.error.diagnostic.phase, 'load');
  assert.equal(result.error.diagnostic.recipeId, 'widget.tree');
  assert.equal(result.recovery.automaticRetry, false);
  assert.deepEqual(result.recovery.preparation, {
    recipeId: 'widget.tree', queryHash: result.error.diagnostic.queryHash,
    repositoryPreview: 'npm run prepare:query -- --recipe widget.tree',
    requiresBuildApproval: true, requiresSeparateTrust: true,
  });
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
});

test('artifact resolver requires one exact manifest entry and never trusts query-provided paths', async () => {
  const plan = planRead({ project, target, fields: ['SRGB'] }).queryPlan;
  const entry = { recipeId: plan.recipeId, queryHash: plan.queryHash, ...artifact };
  const read = entries => createQueryArtifactResolver({ manifestPath: path.resolve('approved-manifest.json'), readText: async () => JSON.stringify({ schema: 'ue427-query-artifacts-v1', entries }) });
  assert.deepEqual({ ...await read([entry])(plan) }, artifact);
  await assert.rejects(read([])(plan), { code: 'query_artifact_unavailable' });
  await assert.rejects(read([entry, entry])(plan), { code: 'query_artifact_ambiguous' });
  assert.throws(() => readArguments({ project, target, query: { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("x", target.GetSizeX());', artifact } }));
});

test('filesystem inventory attaches query evidence with the original full source expectations', async () => {
  const fixture = serviceFixture();
  const result = await fixture.service.execute('ue427_read', { project, target, fields: ['SRGB'] });
  const source = result.source;
  const descriptor = { receiptPath, asset: source.asset, session: source.session, build: source.build, requestId: source.requestId, view: 'properties', source };
  const args = { project, roots: [{ directory: path.resolve('fixtureContent'), mountPath: '/Game/Textures' }], receipts: [descriptor] };
  const host = { listDirectory: async () => ({ entries: [{ name: 'T_Fixture.uasset', type: 'file' }], skipped: {} }), readReceipt: async () => fixture.text };
  const inventory = await inventoryAssets(args, host);
  assert.equal(inventory.entries[0].readByView[0].view, 'properties');
  assert.equal(inventory.entries[0].current, 'unknown');
  const bad = structuredClone(args); bad.receipts[0].source.selection.query.queryHash = 'c'.repeat(64);
  const rejected = await inventoryAssets(bad, host);
  assert.equal(rejected.entries[0].readByView.length, 0);
  assert.equal(rejected.unmatchedReceipts[0].reason, 'invalid_receipt');
});

test('custom runtime expectations are checked before any mailbox publication', async () => {
  let communicated = 0;
  const service = createUE427Service({ policy, prepareQuery: async () => artifact, editorRequest: async () => { communicated++; throw new Error('unexpected'); }, manageBridge: async () => { communicated++; throw new Error('unexpected'); } });
  const query = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());', expectedRuntime: { engine: 'different-engine' } };
  const result = await service.execute('ue427_read', { project, target, query });
  assert.equal(result.error.code, 'query_runtime_mismatch');
  assert.equal(communicated, 0);
  assert.throws(() => readArguments({ project, target, query: { ...query, expectedRuntime: { unknown: 'ignored' } } }));
  assert.throws(() => readArguments({ project, target, session: 'a', query: { ...query, expectedRuntime: { session: 'b' } } }));
});

test('HTTP test endpoint carries the generic query and preserves immutable original parameters', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-query-wire-'));
  assert.ok(root.startsWith(path.join(tmpdir(), 'ue427-query-wire-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queryProject = path.join(root, 'Fixture.uproject');
  await installTransport(t, queryProject, 's');
  const plan = planRead({ project: queryProject, target, fields: ['SRGB'] });
  const fields = ['SRGB'];
  const parameters = { ...Object.fromEntries(Object.entries(plan.request).filter(([key]) => !['project', 'asset', 'session'].includes(key))), propertyNames: fields };
  const request = createRequest({ operation: 'query', view: 'query', project: queryProject, asset: target, session: 's', query: { version: 'ue427-cpp-query-v1', recipeId: plan.queryPlan.recipeId, queryHash: plan.queryPlan.queryHash, artifact }, parameters });
  fields[0] = 'ChangedAfterSnapshot';
  const controller = new AbortController();
  const pending = editorRequest(request, { signal: controller.signal });
  const handled = pending.catch(error => error);
  const mailbox = path.join(root, 'Saved', 'UE427EditorBridge');
  try {
    let wire;
    const deadline = Date.now() + 5000;
    while (!wire && Date.now() < deadline) {
      const files = await readdir(path.join(mailbox, 'requests')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      const file = files.find(name => name.endsWith('.json'));
      if (file) wire = JSON.parse(await readFile(path.join(mailbox, 'requests', file), 'utf8')).request;
      if (!wire) await new Promise(done => setTimeout(done, 5));
    }
    assert.ok(wire, 'query request published in the isolated mailbox');
    assert.equal(wire.operation, 'query'); assert.equal(wire.view, 'query');
    assert.equal(wire.load_if_needed, false);
    assert.equal(wire.parameters.operation, 'read');
    assert.deepEqual(wire.parameters.property_names, ['SRGB']);
    assert.deepEqual(wire.parameters.read_budget, { max_depth: 8, max_elements: 2048, max_bytes: 262144 });
    assert.equal(wire.parameters.propertyNames, undefined);
    const nativeGate = await readFile(new URL('../../tools/ue427/native/UE427EditorBridge/Source/UE427EditorBridge/RequestGate.cpp', import.meta.url), 'utf8');
    const declared = nativeGate.match(/QueryAllowedFields\s*=\s*\{([^}]+)\}/);
    assert.ok(declared, 'native query wire field declaration is available for cross-language parity');
    const allowed = [...declared[1].matchAll(/TEXT\("([^"]+)"\)/g)].map(match => match[1]);
    assert.deepEqual(Object.keys(wire).sort(), allowed.sort());
    const result = propertyResult(request); result.project = wire.project; result.request_id = wire.request_id;
    const response = envelope(request, result); response.project = wire.project; response.request_id = wire.request_id;
    const destination = path.join(mailbox, 'receipts', `${wire.request_id}.json`);
    assert.ok(destination.startsWith(root + path.sep));
    await writeFile(destination + '.tmp', JSON.stringify(response));
    await rename(destination + '.tmp', destination);
    const acquired = await pending;
    assert.equal(acquired.report.result.read.fields[0].value, false);
    assert.equal(acquired.report.query.queryHash, plan.queryPlan.queryHash);
  } finally { controller.abort(); await handled; }
});

test('large validated query publishes and receives a strictly validated fixture receipt', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-large-query-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queryProject = path.join(root, 'Fixture.uproject');
  await installTransport(t, queryProject, 's');
  const querySpec = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: `emit("large", "${'z'.repeat(40000)}");` };
  const ir = validateQuerySpec(querySpec);
  const request = createRequest({ operation: 'query', view: 'query', project: queryProject, asset: target, session: 's', query: { version: querySpec.version, recipeId: 'cpp.query', queryHash: ir.queryHash, artifact }, parameters: { operation: 'cpp', view: 'query', querySpec } });
  const controller = new AbortController();
  const pending = editorRequest(request, { signal: controller.signal });
  const handled = pending.catch(error => error);
  const mailbox = path.join(root, 'Saved', 'UE427EditorBridge');
  try {
    let wire;
    const deadline = Date.now() + 5000;
    while (!wire && Date.now() < deadline) {
      const files = await readdir(path.join(mailbox, 'requests')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      const file = files.find(name => name.endsWith('.json'));
      if (file) wire = JSON.parse(await readFile(path.join(mailbox, 'requests', file), 'utf8')).request;
      if (!wire) await new Promise(done => setTimeout(done, 5));
    }
    assert.ok(wire, 'large query published');
    assert.equal(wire.parameters.querySpec.source, querySpec.source);
    const response = envelope(request, { large: 'ok' });
    response.project = wire.project; response.request_id = wire.request_id;
    const destination = path.join(mailbox, 'receipts', `${wire.request_id}.json`);
    await writeFile(destination + '.tmp', JSON.stringify(response));
    await rename(destination + '.tmp', destination);
    const acquired = await pending;
    assert.deepEqual(acquired.report.result, { large: 'ok' });
  } finally { controller.abort(); await handled; }
});

test('oversized UTF-8 and escaped complete query requests fail before mailbox creation', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-query-limit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [index, literal] of ['界'.repeat(23000), '\\\\'.repeat(20000)].entries()) {
    const queryProject = path.join(root, String(index), 'Fixture.uproject');
    const querySpec = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: `emit("large", "${literal}");` };
    const ir = validateQuerySpec(querySpec);
    const request = createRequest({ operation: 'query', view: 'query', project: queryProject, asset: target, query: { version: querySpec.version, recipeId: 'cpp.query', queryHash: ir.queryHash, artifact }, parameters: { operation: 'cpp', view: 'query', querySpec } });
    await assert.rejects(editorRequest(request), error => error.code === 'invalid_args' && /65536/.test(error.message) && /UTF-8/.test(error.message) && /metadata/.test(error.message));
    await assert.rejects(readdir(path.join(root, String(index), 'Saved')), { code: 'ENOENT' });
  }
});

test('registered query validation returns a structured source diagnostic without requiring communication', async () => {
  const unexpected = () => { throw new Error('unexpected I/O'); };
  const mounted = mount(unexpected, { editorRequest: unexpected, manageBridge: unexpected });
  const readTool = tool(mounted, 'ue427_read');
  const args = { project, target, query: { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("bad", target.UpdateResource());' } };
  const result = await readTool.execute(args, {});
  assert.equal(result.status, 'failed');
  assert.equal(result.diagnostic.stage, 'policy');
  assert.equal(result.diagnostic.code, 'unapproved_member');
  assert.equal(typeof result.diagnostic.offset, 'number');
  assert.equal(result.recovery.automaticRetry, false);
});
