import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { createUE427Service } from '../../src/core/index.js';
import { publicRequest } from '../../src/request.mjs';
import { parseReceipt, parseOfflineReceipt } from '../../src/protocol.mjs';
import { BUILD_ID, RECEIPT_SCHEMA, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { editorRequest } from '../../src/client.js';
import { planRead, executeRead } from '../../src/reading/reader.mjs';
import { isCompatibleBridge } from '../../src/bridge-compatibility.js';

// --- blueprint-search.test.mjs ---
{
const project = resolve('SearchFixture.uproject');
const args = { project, session: 'session-1', packagePath: '/Game', recursive: true, limit: 1 };
const requestId = '88888888-8888-4888-8888-888888888888';
const report = () => ({ schema: RECEIPT_SCHEMA, request_id: requestId, project, session: args.session, source: 'editor_memory', status: 'ok', build_id: BUILD_ID, capabilities: ['asset_index_search_v1'], scope: 'asset_registry_disk_index', package_path: '/Game', recursive: true, limit: 1, truncated: true, initial_scan_active: false, complete_for_scope: false, results: [{ object_path: '/Game/A.A', package_name: '/Game/A', asset_name: 'A', asset_class: 'Blueprint' }] });

test('search approval binds the exact request before the bridge sees it', async () => {
  const calls = [], approvals = [];
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: context => { approvals.push(context); return true; } }, editorRequest: async request => { calls.push(request); return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, session: args.session, capabilities: ['asset_index_search_v1'] } : report() }; } });
  await service.execute('ue427_search', args);
  assert.equal(approvals.length, 1); assert.equal(approvals[0].viewOnly, true); assert.match(approvals[0].reason, /disk index/);
  assert.equal(calls[0].operation, 'status'); assert.equal(calls[1].operation, 'search_assets'); assert.equal(calls[1], approvals[0].request);
});

test('search validates bounds and refuses unexpected fields', () => {
  for (const change of [{ limit: 101 }, { limit: 0 }, { packagePath: '/Game/../Other' }, { packagePath: '/Game/' }, { recursive: 'yes' }, { loadIfNeeded: true }]) assert.throws(() => publicRequest('ue427_search', { ...args, ...change }));
});

test('search receipt identifies scope, truncation and the requested directory', () => {
  const request = publicRequest('ue427_search', args); const expected = { request, requestId, project };
  assert.equal(parseReceipt(JSON.stringify(report()), expected).results[0].asset_name, 'A');
  for (const change of [{ complete_for_scope: true }, { package_path: '/Game/Other' }, { limit: 100 }, { results: [{ object_path: '/Game/A.A' }] }]) assert.throws(() => parseReceipt(JSON.stringify({ ...report(), ...change }), expected));
});
}

// --- blueprint-graph-discovery.test.mjs ---
{
const project = resolve('Fixture.uproject'), session = 's', asset = '/Game/BP';
const input = { action: 'graph', project, session, asset, graph: { name: 'EventGraph' }, query: 'Health', limit: 5 };
test('graph discovery approves loading and freezes the target before publication', async () => {
  let approval, calls = 0; const args = structuredClone(input);
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: value => { approval = value; args.graph.name = 'changed'; return false; } }, editorRequest: () => { calls++; } });
  await assert.rejects(service.execute('ue427_search', args)); assert.equal(calls, 0); assert.equal(approval.request.graph.name, 'EventGraph'); assert.match(approval.reason, /PostLoad/);
  assert.throws(() => publicRequest('ue427_search', { ...input, graph: { name: 'a', guid: '00112233445566778899aabbccddeeff' } }));
  assert.throws(() => publicRequest('ue427_search', { ...input, graph: { $ref: { opId: 'x', field: 'graph' } } }));
});
for (const submitRejected of [false, true]) test('loading discovery distinguishes lookup and submit rejection ' + submitRejected, async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-graph-recovery-')); t.after(() => rm(root, { recursive: true, force: true }));
  const targetProject = resolve(root, 'Fixture.uproject'), mailbox = await installTransport(t, targetProject); let submissions = 0;
  const server = createServer(async (req, res) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); const data = JSON.parse(Buffer.concat(chunks)); const body = req.url === '/request' ? data.request : data; if (req.url === '/request') submissions++; res.end(JSON.stringify({ schema: 'ue427.execution.v2', project: body.project, session: body.session, request_id: body.request_id, state: req.url === '/request' && !submitRejected ? 'accepted' : 'rejected', error: 'unauthorized' })); });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  const path = resolve(mailbox, 'endpoint.json'), endpoint = JSON.parse(await readFile(path, 'utf8')); endpoint.http_url = 'http://127.0.0.1:' + server.address().port; endpoint.ws_url = 'ws://127.0.0.1:' + server.address().port; await writeFile(path, JSON.stringify(endpoint));
  await assert.rejects(editorRequest(publicRequest('ue427_search', { ...input, project: targetProject, session: 'session-A' })), error => { assert.equal(error.recovery.outcome, submitRejected ? 'rejected' : 'unknown'); assert.equal(error.recovery.mayHaveModifiedAsset, !submitRejected); assert.equal(error.recovery.replayAllowed, false); return true; }); assert.equal(submissions, 1);
});

test('graph discovery receipt binds graph, owner, query and results', () => {
  const request = publicRequest('ue427_search', input), id = 'r';
  const report = { schema: 'ue427-editor-receipt-v1', request_id: id, project, session, status: 'ok', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.discover_blueprint_graph], asset: asset + '.BP', scope: 'selected_graph_and_owner', dependency_load_side_effects_possible: true, saved: false, graph_name: 'EventGraph', graph_guid: '00112233445566778899aabbccddeeff', owner: 'self', query: 'Health', limit: 5, target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, owner_load_attempted: false, owner_loaded_by_request: false, truncated: false, complete_for_scope: true, results: [{ kind: 'get_variable', name: 'Health', variable: { guid: '10112233445566778899aabbccddeeff' } }] };
  const parse = value => parseReceipt(JSON.stringify(value), { request, requestId: id }); assert.equal(parse(report).results[0].name, 'Health');
  const knownType = { category: 'struct', subcategory: '', object: '/Script/CoreUObject.Vector', container: 'none', isReference: false, isConst: false, isWeakPointer: false, isUObjectWrapper: false };
  const call = { kind: 'call_function', name: 'Move', function: { external: { owner: '/Script/Engine.Actor', name: 'Move' } }, parameters: [{ name: 'Position', out: false, return: false, reference: false, type_status: 'known', type: knownType }], parameters_truncated: false };
  assert.deepEqual(parse({ ...report, results: [call] }).results[0].parameters[0].type, knownType);
  const unknown = { ...call, parameters: [{ name: 'X', out: false, return: false, reference: false, type_status: 'unsupported' }] };
  assert.throws(() => parse({ ...report, results: [unknown] }));
  assert.equal(parse({ ...report, results: [unknown], truncated: true, complete_for_scope: false }).results[0].parameters[0].type_status, 'unsupported');
  for (const change of [{ graph_name: 'Other' }, { owner: '/Script/Other.Class' }, { query: 'Other' }, { capabilities: [] }, { results: [{ ...report.results[0], variable: { guid: 'bad' } }] }]) assert.throws(() => parse({ ...report, ...change }));
});
}

// --- blueprint-load-capability.test.mjs ---
{
test('older load receipt capabilities are rejected before publication', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ue427-old-capability-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'Fixture.uproject'), session = 'session-A', asset = '/Game/BP';
  const calls = [];
  const service = createUE427Service({
    policy: { assertWritable: () => true, authorize: () => true },
    editorRequest: async request => {
      calls.push(request.operation);
      if (request.operation !== 'status') throw new Error('unexpected request publication');
      return { report: { status: 'ready', build_id: BUILD_ID, session, capabilities: ['blueprint_create_v2', 'blueprint_batch_v2', 'blueprint_graph_discovery_v1'] } };
    },
  });
  const cases = [
    ['ue427_edit', { action: 'create_blueprint', project, session, asset, parentClass: '/Script/Engine.Actor' }],
    ['ue427_edit', { action: 'create_blueprint', kind: 'widget_blueprint', project, session, asset, parentClass: '/Script/UMG.UserWidget' }],
    ['ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, operations: [{ opId: 'v', op: 'add_variable', name: 'Value', type: { category: 'int', container: 'none' } }] } }],
    ['ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, operations: [{ opId: 'slot', op: 'widget_slot_add', host: { name: 'Host' }, slot: 'Body', name: 'Content', class: '/Script/UMG.Button' }] } }],
    ['ue427_search', { action: 'graph', project, session, asset, graph: { name: 'EventGraph' }, query: '', limit: 5 }],
  ];
  for (const [tool, args] of cases) {
    await assert.rejects(service.execute(tool, args), /ue427_bridge\b.*request not published/);
    assert.deepEqual(await readdir(root), []);
  }
  assert.deepEqual(calls, ['status', 'status', 'status', 'status', 'status']);
  await assert.rejects(service.execute('ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, compileAfter: false, operations: [{ opId: 'slot', op: 'widget_slot_add', host: { name: 'Host' }, slot: 'Body', name: 'Content', class: '/Script/UMG.Button' }] } }), /invalid edit operation/);
  assert.deepEqual(calls, ['status', 'status', 'status', 'status', 'status']);
});
}

// --- blueprint-structure-read.test.mjs ---
{
const project = resolve('Fixture.uproject'), asset = '/Game/BP', session = 's', id = 'r';
const args = { project, target: asset, session, content: 'blueprint.structure' };
const receipt = { schema: 'ue427-editor-receipt-v1', request_id: id, project, session, source: 'editor_memory', status: 'ok', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.read_blueprint_structure], asset: '/Game/BP.BP', scope: 'authored_blueprint_structure', asset_kind: 'blueprint', component_templates: { scope: 'reachable_scs_roots', property_scope: 'edit_flag_supported_scalars', nodes: [], complete_for_scope: true, invalid: false, cycle: false, budget_exhausted: false }, dirty: false, target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_side_effects_possible: true, saved: false, truncated: false, complete_for_scope: true, omissions: { invalid_graphs: 0, graph_cycle: false, graph_budget: false, invalid_nodes: 0, invalid_pins: 0, invalid_links: 0 }, variables: [], graphs: [] };
test('fixed Blueprint structure reads preserve loading facts', async () => {
  const plan = planRead(args); assert.equal(plan.native, true); assert.equal(plan.request.operation, 'read_blueprint_structure');
  assert.equal(isCompatibleBridge({ status: 'ready', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.read_blueprint_structure] }, plan.request.operation), true);
  assert.equal(isCompatibleBridge({ status: 'ready', build_id: BUILD_ID, capabilities: [] }, plan.request.operation), false);
  const parsed = parseReceipt(JSON.stringify(receipt), { request: plan.request, requestId: id }); assert.equal(parsed.scope, receipt.scope);
  let calls = 0; const value = await executeRead(plan, { acquire: async request => { calls++; assert.equal(request, plan.request); return { report: parsed, receiptPath: 'receipt.json' }; }, prepareQuery: () => { throw Error('unexpected query artifact'); } });
  assert.equal(calls, 1); assert.equal(value.facts['blueprint.structure'].complete_for_scope, true);
  for (const modified of [{ session: 'wrong' }, { asset: '/Game/Other.Other' }, { target_loaded_by_request: true }, { complete_for_scope: false }, { capabilities: [] }, { graphs: [null] }]) assert.throws(() => parseReceipt(JSON.stringify({ ...receipt, ...modified }), { request: plan.request, requestId: id }));
});
test('one oversized Blueprint observation supports graph, node and pin windows without live reacquisition', async () => {
  const nodes = Array.from({ length: 120 }, (_, i) => ({
    name: `节点_${i}`, guid: (i + 1).toString(16).padStart(32, '0'), class: '/Script/BlueprintGraph.K2Node_CallFunction', x: i * 150, y: 0,
    pins: Array.from({ length: 4 }, (_, j) => ({ name: `Then_${j}`, guid: (i * 4 + j + 1).toString(16).padStart(32, '0'),
      direction: 'output', category: 'exec', orphaned: false, links: [] })),
  }));
  const report = { ...receipt, graphs: [{ name: 'EventGraph', guid: '1'.repeat(32), function: false, nodes }] };
  const text = JSON.stringify(report);
  assert.ok(Buffer.byteLength(text) > 65536);
  const receiptPath = resolve('structure.json');
  const argsSmall = { ...args, maxOutputBytes: 4096 };
  const first = await executeRead(planRead(argsSmall), { acquire: async () => ({ report, receiptPath }) });
  assert.equal(first.output.complete, false);
  assert.equal(first.facts[args.content].dirty, false);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 4096);
  const source = JSON.parse(JSON.stringify(first.source));
  const forbidden = () => assert.fail('Offline projection cannot access Editor, load, authorize or compile');
  let reads = 0;
  const service = createUE427Service({ editorRequest: forbidden, manageBridge: forbidden, prepareQuery: forbidden,
    policy: { authorize: forbidden, assertWritable: forbidden }, readReceipt: async file => { assert.equal(file, receiptPath); reads++; return text; } });
  const read = input => service.execute('ue427_read', { source, maxOutputBytes: 4096, ...input });
  const graph = first.graphIndex[0];
  assert.equal(graph.count, 120);
  const page = await read({ projection: { pointer: graph.pointer, offset: 5, limit: 2 } });
  assert.equal(page.status, 'ok', JSON.stringify(page.error));
  assert.equal(page.freshness, 'historical');
  assert.deepEqual(page.facts[args.content].value, nodes.slice(5, 7));
  const next = await read({ projection: page.nextProjection });
  assert.deepEqual(next.facts[args.content].value, nodes.slice(7, 9));
  const pins = await read({ projection: { pointer: `${graph.pointer}/7/pins`, offset: 2, limit: 1 } });
  assert.deepEqual(pins.facts[args.content].value, [nodes[7].pins[2]]);
  assert.equal(reads, 3);
  for (const invalid of [{ build: 'unknown' }, { asset: '/Game/BP.Wrong' }, { view: 'full' }, { selection: { propertyNames: ['x'] } }]) {
    await assert.rejects(read({ source: { ...source, ...invalid } }));
  }
  assert.equal(reads, 3);
  for (const mismatch of [{ session: 'stale' }, { requestId: 'wrong' }, { asset: '/Game/Other.Other' }]) {
    const failure = await read({ source: { ...source, ...mismatch } });
    assert.equal(failure.status, 'failed');
    assert.equal(failure.facts, undefined);
  }
});

test('native incompleteness survives every Blueprint projection without losing its continuation', async () => {
  const graphs = ['1', '2'].map(name => ({ name, guid: name.repeat(32), function: false, nodes: [] }));
  const report = { ...receipt, graphs, complete_for_scope: false, truncated: true };
  const acquire = async () => ({ report, receiptPath: resolve('partial.json') });
  const partial = await executeRead(planRead(args), { acquire });
  const read = projection => executeRead(planRead({ source: partial.source, projection }), { readReceipt: async () => JSON.stringify(report) });
  const first = await read({ pointer: '/graphs', offset: 0, limit: 1 });
  assert.equal(first.nextProjection.offset, 1);
  const last = await read(first.nextProjection);
  assert.deepEqual(last.facts[args.content].value, graphs.slice(1));
  for (const result of [partial, first, last, await read({ pointer: '/graphs' })]) {
    assert.equal(result.coverage.completeForScope, false);
    assert.equal(result.output.complete, false);
    assert.equal(result.output.omissions[0].reason, 'native_structure_limit');
  }
});

test('a Blueprint window can use the last byte of its budget before optional recovery text', async () => {
  const nodes = Array.from({ length: 12 }, (_, i) => ({ name: 'N'.repeat(220) + i, class: 'Node',
    guid: (i + 1).toString(16).padStart(32, '0'), x: i, y: 0, pins: [] }));
  const report = { ...receipt, graphs: [{ name: 'Graph', guid: 'a'.repeat(32), function: false, nodes }] };
  const projection = { pointer: '/graphs/0/nodes', offset: 0, limit: 11 };
  const read = maxOutputBytes => executeRead(planRead({ ...args, projection, maxOutputBytes }), {
    acquire: async () => ({ report, receiptPath: resolve('window.json') }),
  });
  const { recovery, ...page } = await read(9000);
  const exact = Buffer.byteLength(JSON.stringify(page));
  assert.ok(exact > 4096 && exact < 9000);
  for (const maxBytes of [exact - 1, exact, exact + 1]) {
    const result = await read(maxBytes);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= maxBytes);
    assert.equal(result.status, 'ok');
    assert.equal(result.nextProjection?.offset, maxBytes < exact ? undefined : 11);
    assert.equal(result.output.complete, maxBytes >= exact);
  }
});

test('WidgetTree receipts preserve edges and explicit incompleteness', () => {
  const request = planRead(args).request, parse = value => parseReceipt(JSON.stringify(value), { request, requestId: id });
  const tree = { scope: 'reachable_from_root', root: '/root', widgets: [{ name: 'Root', path: '/root', class: '/Script/UMG.CanvasPanel', is_variable: false }, { name: 'Child', path: '/child', class: '/Script/UMG.Button', is_variable: true }], edges: [{ parent: '/root', child: '/child', kind: 'panel', index: 0, slot_class: '/Script/UMG.CanvasPanelSlot' }], complete_for_scope: true, invalid: false, cycle: false, ownership_conflict: false, budget_exhausted: false, unsupported_named_host: false, shared_edges: 0 };
  const anims = { scope: 'authored_widget_animations', animations: [{ name: 'AnimFade', path: '/Game/BP.BP:AnimFade', movie_scene_available: true, movie_scene_path: '/Game/BP.BP:AnimFade.MovieScene', tick_resolution: { numerator: 60000, denominator: 1 }, display_rate: { numerator: 20, denominator: 1 }, playback_range_locked: false, read_only: false, playback_range: { lower: { type: 'inclusive', frame: -254 }, upper: { type: 'exclusive', frame: 120001 } }, keyframe_range: { min_frame: 0, max_frame: 60000 } }], complete_for_scope: true, invalid: false, budget_exhausted: false };
  const value = { ...receipt, asset_kind: 'widget_blueprint', component_templates: undefined, widget_tree: tree, widget_animations: anims };
  assert.equal(parse(value).widget_tree.edges[0].child, '/child');
  assert.equal(parse(value).widget_animations.animations[0].playback_range.lower.frame, -254);
  assert.throws(() => parse({ ...value, widget_animations: undefined }), /missing WidgetAnimation inventory/);
  const offline = (build, widget_animations) => parseOfflineReceipt(JSON.stringify({ ...value, build_id: build, widget_animations }),
    { request: { operation: 'read_blueprint_structure', asset, project, session }, requestId: id, build });
  assert.equal(offline('UE427EditorBridge-0.12.3-cpp-query-v1').asset_kind, 'widget_blueprint');
  for (const build of ['UE427EditorBridge-0.12.4-cpp-query-v1', 'UE427EditorBridge-0.13.0-cpp-query-v1', 'UE427EditorBridge-0.14.0-ops-v1']) {
    assert.deepEqual(offline(build, anims).widget_animations, anims);
    assert.throws(() => offline(build), /missing WidgetAnimation inventory/);
  }
  assert.throws(() => parse({ ...receipt, widget_animations: anims }));
  assert.throws(() => parse({ ...value, widget_animations: { ...anims, animations: [{ ...anims.animations[0], keyframe_range: { min_frame: 10, max_frame: 5 } }] } }));
  assert.throws(() => parse({ ...value, widget_animations: { ...anims, animations: [{ name: 'Empty', path: '/Game/BP.BP:Empty', movie_scene_available: false, playback_range_locked: false }] } }));
  const animPartial = { ...value, complete_for_scope: false, widget_animations: { ...anims, complete_for_scope: false, invalid: true } };
  assert.equal(parse(animPartial).complete_for_scope, false);
  assert.throws(() => parse({ ...animPartial, complete_for_scope: true }));
  assert.throws(() => parse({ ...value, widget_tree: { ...tree, edges: [{ ...tree.edges[0], child: '/missing' }] } }));
  const partial = { ...value, complete_for_scope: false, widget_tree: { ...tree, complete_for_scope: false, budget_exhausted: true } };
  assert.equal(parse(partial).complete_for_scope, false);
  assert.throws(() => parse({ ...partial, complete_for_scope: true }));
});

test('widget_animations collection pointer projects cleanly from oversized blueprint.structure', async () => {
  const nodes = Array.from({ length: 120 }, (_, i) => ({
    name: `N_${i}`, guid: (i + 1).toString(16).padStart(32, '0'), class: '/Script/BlueprintGraph.K2Node_CallFunction', x: i * 150, y: 0,
    pins: Array.from({ length: 4 }, (_, j) => ({ name: `P_${j}`, guid: (i * 4 + j + 1).toString(16).padStart(32, '0'), direction: 'output', category: 'exec', orphaned: false, links: [] })),
  }));
  const tree = { scope: 'reachable_from_root', root: '/root', widgets: [{ name: 'Root', path: '/root', class: '/Script/UMG.CanvasPanel', is_variable: false }], edges: [], complete_for_scope: true, invalid: false, cycle: false, ownership_conflict: false, budget_exhausted: false, unsupported_named_host: false, shared_edges: 0 };
  const anims = { scope: 'authored_widget_animations', animations: [{ name: 'AnimFade', path: '/Game/BP.BP:AnimFade', movie_scene_available: true, movie_scene_path: '/Game/BP.BP:AnimFade.MovieScene', tick_resolution: { numerator: 60000, denominator: 1 }, display_rate: { numerator: 20, denominator: 1 }, playback_range_locked: false, read_only: false, playback_range: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'exclusive', frame: 9000 } } }], complete_for_scope: true, invalid: false, budget_exhausted: false };
  const report = { ...receipt, asset_kind: 'widget_blueprint', component_templates: undefined, widget_tree: tree, widget_animations: anims, graphs: [{ name: 'EventGraph', guid: '1'.repeat(32), function: false, nodes }] };
  const first = await executeRead(planRead({ ...args, maxOutputBytes: 4096 }), { acquire: async () => ({ report, receiptPath: resolve('anim-structure.json') }) });
  assert.equal(first.recovery.collections['/widget_animations/animations'], 1);
  const page = await executeRead(planRead({ source: first.source, projection: { pointer: '/widget_animations/animations', offset: 0, limit: 1 } }), { readReceipt: async () => JSON.stringify(report) });
  assert.deepEqual(page.facts[args.content].value, anims.animations);
});

test('failed structure load retains truthful attempt facts', async () => {
  const request = planRead(args).request;
  const failed = { ...receipt, status: 'error', error: 'type_object_mismatch_after_load', target_was_resident: false, target_load_attempted: true, target_loaded_by_request: false };
  assert.equal(parseReceipt(JSON.stringify(failed), { request, requestId: id }).target_load_attempted, true);
  assert.throws(() => parseReceipt(JSON.stringify({ ...failed, target_load_attempted: false, target_loaded_by_request: true }), { request, requestId: id }));
  const result = await executeRead(planRead(args), { acquire: () => { throw Object.assign(new Error('load failed'), { report: failed }); } });
  assert.equal(result.error.report.target_load_attempted, true); assert.equal(result.recovery.automaticRetry, false);
});

test('loading structure read is denied before even a status request', async () => {
  let calls = 0, context;
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: value => { context = value; return false; } }, editorRequest: () => { calls++; } });
  const result = await service.execute('ue427_read', args);
  assert.equal(result.status, 'failed'); assert.equal(calls, 0); assert.equal(context.operation, 'read_blueprint_structure'); assert.equal(context.viewOnly, false); assert.match(context.reason, /PostLoad/);
});

test('structure omissions make completeness false', () => {
  const request = planRead(args).request;
  const incomplete = { ...receipt, complete_for_scope: false, omissions: { ...receipt.omissions, invalid_links: 1 } };
  assert.equal(parseReceipt(JSON.stringify(incomplete), { request, requestId: id }).complete_for_scope, false);
  assert.throws(() => parseReceipt(JSON.stringify({ ...incomplete, complete_for_scope: true }), { request, requestId: id }));
});

test('older Blueprint receipts can be projected offline but cannot authorize a live read', async () => {
  const calls = [];
  for (const build of ['UE427EditorBridge-0.12.1-cpp-query-v1', 'UE427EditorBridge-0.12.2-cpp-query-v1', 'UE427EditorBridge-0.12.3-cpp-query-v1', 'UE427EditorBridge-0.12.4-cpp-query-v1', 'UE427EditorBridge-0.13.0-cpp-query-v1']) {
    const old = { ...receipt, build_id: build };
    const service = createUE427Service({
      policy: { assertWritable: () => false, authorize: () => true },
      manageBridge: assert.fail,
      editorRequest: async request => {
        calls.push(request.operation);
        return { report: { status: 'ready', session, build_id: build, capabilities: old.capabilities } };
      },
      readReceipt: async () => JSON.stringify(old),
    });
    assert.equal((await service.execute('ue427_read', args)).error.code, 'runtime_identity_unverified');
    const source = { build, project, session, asset: old.asset, requestId: id, receiptPath: resolve('receipt.json'),
      operation: 'read_blueprint_structure', view: 'structure', selection: {} };
    const page = await service.execute('ue427_read', { source, projection: { pointer: '/graphs' } });
    assert.equal(page.status, 'ok');
    assert.equal(page.source.build, build);
    const changed = await service.execute('ue427_read', { source: { ...source, build: BUILD_ID } });
    assert.equal(changed.status, 'failed');
    assert.deepEqual(calls.splice(0), ['status']);
  }
});

test('fixed reads check live module identity without a disk maintenance check', async () => {
  const root = 'C:/Fixture/Plugins/UE427EditorBridge', module = root + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  const live = { status: 'ready', build_id: BUILD_ID, session, capabilities: ['runtime_identity_v1', OPERATION_CAPABILITIES.read_blueprint_structure], runtime_identity: { plugin_root: root, module_path: module, module_manager_path: module, unavailable: [] } };
  const calls = []; let approvals = 0, maintenance = 0;
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: () => { approvals++; return true; } }, manageBridge: () => { maintenance++; throw Error('unexpected disk check'); }, editorRequest: async request => { calls.push(request.operation); return request.operation === 'status' ? { report: live } : { report: receipt, receiptPath: 'receipt.json' }; } });
  const result = await service.execute('ue427_read', args); assert.equal(result.status, 'ok'); assert.deepEqual(calls, ['status', 'read_blueprint_structure']); assert.equal(approvals, 1); assert.equal(maintenance, 0);
  live.capabilities = ['runtime_identity_v1', 'blueprint_structure_v1']; calls.length = 0;
  const old = await service.execute('ue427_read', args); assert.equal(old.error.code, 'runtime_identity_unverified'); assert.match(old.error.message, /ue427_bridge\b.*not published/); assert.deepEqual(calls, ['status']);
  live.capabilities = ['runtime_identity_v1', OPERATION_CAPABILITIES.read_blueprint_structure];
  live.runtime_identity.module_manager_path = root + '/other.dll'; calls.length = 0;
  const rejected = await service.execute('ue427_read', args); assert.equal(rejected.error.code, 'runtime_identity_unverified'); assert.deepEqual(calls, ['status']); assert.equal(maintenance, 0);
});

test('fixed reads do not silently accept old source or selectors', () => {
  assert.throws(() => planRead({ ...args, selector: { graphPath: '/x' } }));
  assert.throws(() => planRead({ ...args, projection: { include: ['graphs'] } }));
});
}
