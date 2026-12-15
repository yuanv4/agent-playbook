import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { apply } from '../src/adapters/dsh.js';
import { createUE427Service, renderToolResult, toolDefinitions, planRead } from '../src/core/index.js';
import { readArguments, readCatalog, recipes } from '../src/reading/registry.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID, BASE_CAPABILITIES, contractFor } from '../src/contract/wire.mjs';
import { full, defaults, dataAsset, dataTable, material, niagaraSystem } from './fixtures/receipts.mjs';
import { prepareQuery, queryEnvelope, validatedQueryEnvelope } from './fixtures/query-envelope.mjs';
import { indexWidgetTree } from '../src/reading/recipes/offline/widget-tree-index.mjs';

const project = path.resolve('Fixture.uproject');
const target = '/Game/Textures/T_Test';
const receiptPath = path.resolve('fixture-read.json');
const budget = { max_depth: 8, max_elements: 2048, max_bytes: 262144 };
const allow = { authorize: () => true, assertWritable: () => true };
function propertyReport(request, overrides = {}) {
  const c = contractFor('read', 'properties');
  return { schema: 'ue427-editor-receipt-v1', status: 'ok', request_id: 'property-test', project: request.project, session: 's', build_id: BUILD_ID,
    source: 'editor_memory', asset: `${request.asset}.${request.asset.split('/').at(-1)}`, asset_class: '/Script/Engine.Texture2D', dirty: false,
    load_if_needed: false, was_loaded: true, loaded_by_request: false, view: 'properties', report_version: c.reportVersion, scope: c.scope, capabilities: c.receiptCapabilities,
    complete_for_scope: true, limitations: ['Stored resident properties only.'], read: {
      target: { kind: 'object', object_path: `${request.asset}.${request.asset.split('/').at(-1)}`, class_path: '/Script/Engine.Texture2D' }, requested_target: request.target,
      discover: request.discover, requested_fields: request.propertyNames ?? [], budget: request.readBudget,
      schema_complete: true, budget_exhausted: false, fields: (request.propertyNames ?? ['SRGB', 'LODBias']).map((name, i) => ({ name, type: i === 0 ? 'BoolProperty' : i === 1 ? 'FloatProperty' : 'IntProperty', declaration_owner: '/Script/Engine.Texture', array_dim: 1, partial: false, unordered: false, state: request.discover ? 'available' : 'present', ...(request.discover ? {} : { value: i === 0 ? false : i === 1 ? 0 : '9007199254740993' }) })),
    }, ...overrides };
}
function fixture({ report, fail, readText } = {}) {
  const calls = [];
  const service = createUE427Service({ prepareQuery, policy: { authorize(c) { calls.push(['authorize', c]); return true; }, assertWritable() { throw new Error('write'); } },
    async manageBridge(input) { calls.push(['manager', input]); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    async editorRequest(request) {
      calls.push(['editor', request]);
      if (request.operation === 'status') return { report: { status: 'ready', session: report?.session ?? 's', build_id: BUILD_ID, capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1', 'blueprint_defaults_v1', 'data_assets_v1', 'material_inspect_v1', 'niagara_inspect_v1', 'niagara_selective_v1', 'editor_world_v1'] }, receiptPath, elapsedMs: 1 };
      if (fail) throw fail;
      assert.equal(request.operation, 'query');
      const logical = { ...request, ...request.parameters };
      return { report: validatedQueryEnvelope(request, typeof report === 'function' ? report(logical) : report ? { ...report, ...(logical.fieldSets ? { requested_field_sets: logical.fieldSets } : {}) } : propertyReport(logical)), receiptPath, elapsedMs: 1 };
    },
    async readReceipt(file, options) { calls.push(['receipt', file, options]); return typeof readText === 'function' ? readText(file, options) : readText; },
  });
  return { calls, service };
}
function reference(report, selection = {}) { return { receiptPath, project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id, operation: report.view === 'properties' ? 'read' : report.report_version === 'ue427-niagara-report-v2' ? 'inspect_niagara' : 'inspect', view: report.view, selection }; }
function mounted(dependencies, reportText) {
  const definitions = [], approvals = [];
  const ctx = { effect: fn => fn(), tools: { register: d => definitions.push(d) }, approval: { request: async v => { approvals.push(v); return 'allowed-once'; } },
    workingDirectory: { ensure: async () => process.cwd() }, fs: { resolve: async file => file, streamText: async function* () { yield reportText; } } };
  apply(ctx, undefined, dependencies);
  return { definition: definitions.find(d => d.name === 'ue427_read'), definitions, approvals };
}

test('registers converged 7 logical tools and omits legacy tool names', () => {
  const names = toolDefinitions.map(d => d.name);
  for (const old of ['ue427_editor_inspect', 'ue427_niagara_inspect', 'ue427_widget_query', 'ue427_receipt_query', 'ue427_registry_cached_subpaths', 'ue427_registry_discover', 'ue427_editor_status', 'ue427_editor_edit', 'ue427_bridge_manage', 'ue427_asset_inventory']) assert.ok(!names.includes(old));
  assert.deepEqual(names, ['ue427_search', 'ue427_read', 'ue427_inspect_runtime', 'ue427_edit', 'ue427_play', 'ue427_python', 'ue427_bridge', 'ue427_build']);
  const readDef = toolDefinitions.find(d => d.name === 'ue427_read');
  assert.ok(!('view' in readDef.parameters.properties));
  assert.ok(!('propertyNames' in readDef.parameters.properties));
});

test('registered catalog works without agent, mailbox, filesystem or policy and describes exact schemas', async () => {
  const forbidden = () => { throw new Error('unexpected I/O'); };
  const { definition, approvals } = mounted({ editorRequest: forbidden, manageBridge: forbidden });
  const overview = await definition.execute({ action: 'discover' }, {});
  assert.ok(Buffer.byteLength(JSON.stringify(overview)) <= 16384);
  assert.equal(overview.output.complete, false);
  const result = await definition.execute({ action: 'discover', maxOutputBytes: 65536 }, {});
  assert.equal(result.freshness, 'offline_catalog');
  assert.equal(result.contents.find(c => c.id === 'registry').availability, 'disabled_live_historical_only');
  for (const content of result.contents) { assert.equal(content.parameters.additionalProperties, false); assert.ok(content.examples.length); }
  assert.equal(result.contents.find(c => c.id === 'widget.tree').parameters.properties.selector.properties.widgetPath.type, 'string');
  assert.equal(approvals.length, 0);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 65536);
  const bounded = await definition.execute({ action: 'discover', maxOutputBytes: 4096 }, {});
  assert.equal(bounded.output.complete, false);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 4096);
  const narrow = await definition.execute({ action: 'discover', content: 'widget.tree', maxOutputBytes: 65536 }, {});
  assert.deepEqual(narrow.contents.map(c => c.id), ['widget.tree']);
});

test('properties compile the generic wire and expose typed false, zero and exact integer strings', async () => {
  const { service, calls } = fixture();
  const args = { project, target, fields: ['SRGB', 'LODBias', 'Filter'] };
  assert.ok(!Object.values(recipes).some(r => r.fields?.includes('Filter')));
  const result = await service.execute('ue427_read', args);
  assert.equal(result.facts.properties.fields[0].value, false);
  assert.equal(result.facts.properties.fields[1].value, 0);
  assert.equal(result.facts.properties.fields[2].value, '9007199254740993');
  assert.equal(result.facts.properties.fields[0].declaration_owner, '/Script/Engine.Texture');
  const request = calls.filter(c => c[0] === 'editor').at(-1)[1];
  assert.equal(request.operation, 'query'); assert.equal(request.view, 'query');
  assert.equal(request.parameters.operation, 'read'); assert.equal(request.parameters.view, 'properties');
  assert.deepEqual({ ...request.parameters.target }, { kind: 'object' }); assert.deepEqual({ ...request.parameters.readBudget }, budget);
  assert.deepEqual(calls.map(c => c[0] === 'manager' ? c[1].action : c[0] === 'editor' ? c[1].operation : c[0]), ['authorize', 'check', 'status', 'query']);
  assert.equal(result.observation.dirty, false);
  assert.equal(JSON.parse(renderToolResult('ue427_read', args, result)[0].text).facts.properties.fields[0].value, false);
});

test('registered adapter executes resident property discovery and direct read with the same policy path', async () => {
  const requests = [];
  const { definition, approvals } = mounted({
    prepareQuery,
    manageBridge: async input => { assert.equal(input.action, 'check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1 }; },
    editorRequest: async request => { requests.push(request); return { report: request.operation === 'status' ? { status: 'ready', session: 's', build_id: BUILD_ID, capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1'] } : validatedQueryEnvelope(request, propertyReport({ ...request, ...request.parameters })), receiptPath, elapsedMs: 1 }; },
  });
  const exec = { agent: { session: {} } };
  const discovered = await definition.execute({ project, target, action: 'discover' }, exec);
  assert.equal(discovered.facts.properties.fields[0].state, 'available');
  assert.ok(!Object.hasOwn(discovered.facts.properties.fields[0], 'value'));
  const read = await definition.execute({ project, target, fields: ['SRGB'] }, exec);
  assert.equal(read.facts.properties.fields[0].value, false);
  assert.equal(approvals.length, 2);
  assert.deepEqual(requests.map(r => r.operation), ['status', 'query', 'status', 'query']);
});

test('property discovery continues from its source without repeating the action or inventing values', async () => {
  const live = fixture();
  const first = await live.service.execute('ue427_read', { project, target, action: 'discover', projection: { pointer: '/fields', offset: 0, limit: 1 } });
  assert.equal(first.facts.properties.value[0].name, 'SRGB');
  const request = live.calls.filter(c => c[0] === 'editor').at(-1)[1];
  const report = propertyReport({ ...request, ...request.parameters });
  const offline = fixture({ readText: JSON.stringify(queryEnvelope(request, report)) });
  const next = await offline.service.execute('ue427_read', { source: first.source, projection: first.nextProjection });
  assert.equal(next.action, 'discover');
  assert.equal(next.facts.properties.value[0].name, 'LODBias');
  assert.equal(next.facts.properties.value[0].state, 'available');
  assert.ok(!Object.hasOwn(next.facts.properties.value[0], 'value'));
  assert.deepEqual(offline.calls.map(c => c[0]), ['receipt']);
  const source = reference(report, { target: request.parameters.target, discover: true, readBudget: request.parameters.readBudget });
  const direct = await fixture({ readText: JSON.stringify(report) }).service.execute('ue427_read', { source });
  assert.equal(direct.action, 'discover');
  assert.deepEqual(direct.facts.properties.fields, report.read.fields);
  assert.throws(() => readArguments({ source, action: 'read' }), /requires fields/);
});

test('invalid, contradictory and disabled selections fail before any policy or I/O', async () => {
  const { service, calls } = fixture();
  for (const args of [
    { project, target }, { project, target, fields: ['x'], view: 'full' }, { project, target, propertyNames: ['x'] },
    { project, target, content: 'unknown' }, { project, target, content: 'registry' }, { project, target, content: 'static_mesh' },
    { project, target, fields: ['x'], subject: { kind: 'row' } }, { project, target, fields: ['x'], subject: { kind: 'cdo', objectPath: '/Game/T.T' } },
    { project, target, fields: ['x'], rows: ['row'] }, { project, target, content: 'blueprint', selector: { widgetPath: 'x' } },
    { project, target, content: 'blueprint.graphs', selector: { pinId: 'x' } }, { project, target, fields: ['x'], budget: { maxDepth: 100 } },
    { project, target, fields: ['x'], cursor: { content: 'properties', offset: 0, requestId: 'x' } },
  ]) await assert.rejects(service.execute('ue427_read', args));
  assert.deepEqual(calls, []);
});

test('subject and acquisition budget are distinct from model output budget', () => {
  const request = planRead({ project, target, fields: ['X'], subject: { kind: 'row', rowName: 'A' }, budget: { maxDepth: 3, maxElements: 8, maxBytes: 1024 }, maxOutputBytes: 4096 }).request;
  assert.deepEqual(request.target, { kind: 'row', row_name: 'A' });
  assert.deepEqual(request.readBudget, { max_depth: 3, max_elements: 8, max_bytes: 1024 });
  assert.equal(request.maxOutputBytes, undefined);
});

test('unchanged source expands offline without repeated project/target and rejects independent identity mismatches', async () => {
  const live = fixture();
  const acquired = await live.service.execute('ue427_read', { project, target, fields: ['SRGB', 'LODBias', 'Filter'] });
  const request = live.calls.filter(c => c[0] === 'editor').at(-1)[1];
  const report = queryEnvelope(request, propertyReport({ ...request, ...request.parameters }));
  const offline = fixture({ readText: JSON.stringify(report) });
  const result = await offline.service.execute('ue427_read', { source: acquired.source });
  assert.equal(result.freshness, 'historical');
  assert.equal(result.facts.properties.fields[0].value, false);
  assert.deepEqual(offline.calls.map(c => c[0]), ['receipt']);
  for (const extra of [{ project: path.resolve('Other.uproject') }, { target: '/Game/Other' }, { session: 'wrong' }]) await assert.rejects(offline.service.execute('ue427_read', { source: acquired.source, ...extra }));
  await assert.rejects(offline.service.execute('ue427_read', { source: { ...acquired.source, build: 'unknown' } }), TypeError);
  for (const key of ['project', 'asset', 'session', 'requestId']) {
    const bad = { ...acquired.source, [key]: key === 'project' ? path.resolve('Other.uproject') : key === 'asset' ? '/Game/Other.Other' : 'wrong' };
    const failure = await offline.service.execute('ue427_read', { source: bad });
    assert.equal(failure.status, 'failed'); assert.equal(failure.recovery.automaticRetry, false);
  }
});

test('registered source reads need no initiating agent and preserve historical Widget query semantics', async () => {
  const report = { ...structuredClone(full), load_if_needed: false, build_id: HISTORICAL_BUILD_ID, umg_applicable: true, tree_available: true,
    widgets: [{ path: '/Tree.Label', name: 'Label', panel_parent: '', children: [], class: '/Script/UMG.TextBlock' }] };
  const forbidden = () => { throw new Error('live access'); };
  const { definition, approvals } = mounted({ editorRequest: forbidden, manageBridge: forbidden }, JSON.stringify(report));
  const result = await definition.execute({ source: reference(report), content: 'widget.tree', selector: { widgetPath: '/Tree.Label' } }, {});
  assert.equal(result.freshness, 'historical');
  assert.ok(result.facts, JSON.stringify(result));
  assert.equal(result.facts['widget.tree'].selection.status, 'found');
  assert.equal(result.facts['widget.tree'].widgets[0].class, '/Script/UMG.TextBlock');
  assert.equal(approvals.length, 0);
  assert.match(result.limitations.join(' '), /unauthenticated historical/);
});

test('domain facts retain complete relationship payloads and provider metadata', async () => {
  for (let [content, report, key, extra] of [
    ['blueprint.defaults', defaults, 'defaults', { fields: ['Tags'] }], ['data.rows', dataTable, 'data', { rows: ['Example'], fields: ['Speed'] }],
    ['material.graph', material, 'material', {}], ['niagara.structure', niagaraSystem, 'niagara', { selector: { sections: ['system', 'emitters', 'renderers'] } }],
    ['blueprint', full, undefined, {}],
  ]) {
    report = { ...structuredClone(report), load_if_needed: false };
    const f = fixture({ report });
    const result = await f.service.execute('ue427_read', { project: report.project, target: report.asset.split('.')[0], content, ...extra });
    assert.ok(result.facts, JSON.stringify(result));
    if (key) assert.deepEqual(result.facts[content], report[key]);
    else for (const [name, value] of Object.entries(report)) assert.deepEqual(result.facts[content][name], value);
    assert.equal(result.coverage.scope, report.scope); assert.deepEqual(result.observation.unmatched_property_names, report.unmatched_property_names);
    if (content.startsWith('material') || content.startsWith('niagara')) assert.ok(f.calls.filter(c => c[0] === 'editor').at(-1)[1].parameters.fieldSets);
  }
});

test('offline multirow projection preserves requested order and missing, unexamined and not-selected states', async () => {
  const report = { ...structuredClone(dataTable), load_if_needed: false,
    requested_row_names: ['Example', 'Missing', 'Unexamined'], unmatched_row_names: ['Missing'], unexamined_row_names: ['Unexamined'] };
  const source = reference(report, { propertyNames: ['Speed'], rowNames: report.requested_row_names });
  const { service, calls } = fixture({ readText: JSON.stringify(report) });
  const result = await service.execute('ue427_read', { source, content: 'data.rows', rows: ['Unexamined', 'Example', 'Missing', 'NotSelected'], fields: ['Speed'] });
  assert.ok(result.facts, JSON.stringify(result));
  assert.deepEqual(result.facts['data.rows'].rows.map(r => r.name), ['Unexamined', 'Example', 'Missing', 'NotSelected']);
  assert.deepEqual(result.facts['data.rows'].rows.map(r => r.state), ['unexamined', undefined, 'missing', 'not_selected']);
  assert.deepEqual(calls.map(c => c[0]), ['receipt']);
});

test('live and historical windows use the same requested order for fields and missing rows', async () => {
  const asset = structuredClone(dataAsset);
  asset.requested_property_names = ['Scale', 'speed'];
  asset.data.schema.push({ name: 'Scale', type: 'FloatProperty', array_dim: 1 });
  asset.data.properties.push({ name: 'Scale', value: 2 });
  const table = structuredClone(dataTable);
  table.requested_row_names = ['Missing', 'example', 'Second'];
  table.unmatched_row_names = ['Missing'];
  table.data.row_count = 2;
  table.data.rows.push({ name: 'Second', properties: [{ name: 'Speed', value: 3 }] });
  const blueprint = structuredClone(defaults);
  blueprint.requested_property_names = ['bHidden', 'tags'];
  for (const [report, content, pointer, expected] of [
    [asset, 'data.asset', '/properties', [asset.data.properties[1], asset.data.properties[0]]],
    [table, 'data.rows', '/rows', [{ name: 'Missing', state: 'missing', reason: 'provider_unmatched' }, ...table.data.rows]],
    [blueprint, 'blueprint.defaults', '/cdo/properties', [{ name: 'bHidden', state: 'unavailable', reason: 'not_recorded_by_provider' }, ...blueprint.defaults.cdo.properties]],
  ]) {
    report.load_if_needed = false;
    const selection = { content, fields: report.requested_property_names, rows: report.requested_row_names };
    const live = fixture({ report });
    let page = await live.service.execute('ue427_read', { project: report.project, target: report.asset.split('.')[0], ...selection, projection: { pointer, offset: 0, limit: 1 } });
    const request = live.calls.filter(c => c[0] === 'editor').at(-1)[1];
    const offline = fixture({ readText: JSON.stringify(queryEnvelope(request, report)) });
    const values = [...page.facts[content].value];
    while (page.nextProjection) {
      page = await offline.service.execute('ue427_read', { source: page.source, projection: page.nextProjection });
      values.push(...page.facts[content].value);
    }
    assert.deepEqual(values, expected);
    assert.deepEqual(offline.calls.map(c => c[0]), Array(expected.length - 1).fill('receipt'));
  }
});

test('World relationship selection uses actual object_path identities and preserves owned component facts', async () => {
  const world = { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: '/Game/Map.Map:PersistentLevel', package_name: '/Game/Map', actors: [{ object_path: '/Game/Map.Map:Actor', class_path: '/Script/Engine.Actor', root_component_path: '', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], owner_path: '/Game/Map.Map:Owner', attach_parent_path: '', components: [{ object_path: '/Game/Map.Map:Actor.Root', class_path: '/Script/Engine.ActorComponent', registered: true, scene: null, attach_parent_path: '', unordered: true, relative_transform: { x: 0 }, partial: false }] }] }] };
  const c = contractFor('inspect', 'world');
  const f = fixture({ report: { schema: full.schema, request_id: full.request_id, status: 'ok', project: full.project, session: full.session, build_id: BUILD_ID, asset: '/Game/Map', view: 'world', world, complete_for_scope: true, report_version: c.reportVersion, scope: c.scope, capabilities: [...c.receiptCapabilities, 'editor_world_components_v1'], limitations: ['No world updates.'] } });
  const result = await f.service.execute('ue427_read', { project: full.project, target: '/Game/Map', content: 'world.actors', selector: { actorPath: '/Game/Map.Map:Actor', componentPath: '/Game/Map.Map:Actor.Root' } });
  assert.ok(result.facts, JSON.stringify(result));
  assert.equal(result.facts['world.actors'].selection.status, 'found');
  assert.equal(result.facts['world.actors'].levels[0].actors[0].owner_path, '/Game/Map.Map:Owner');
  assert.equal(result.facts['world.actors'].levels[0].actors[0].components[0].unordered, true);
});

test('animation selection retains authored channels and legacy movie scene identities', async () => {
  const report = { ...full, load_if_needed: false, widget_animation_structure: { version: 1, limitations: ['no evaluation'], authored: [{ path: '/Game/UI.WBP:Fade', tracks: [{ channels: [{ values: [0, 1], interpolation: 'linear' }] }] }], generated: [] } };
  const f = fixture({ report });
  const result = await f.service.execute('ue427_read', { project: full.project, target: '/Game/BP_Test', content: 'widget.animations', selector: { animationPath: '/Game/UI.WBP:Fade' } });
  assert.deepEqual(result.facts['widget.animations'].widget_animation_structure.authored, report.widget_animation_structure.authored);
  assert.equal(result.facts['widget.animations'].selection.status, 'found');
});

test('UTF-8 bounded pages keep records reachable through the same receipt and never reacquire', async () => {
  const fields = Array.from({ length: 20 }, (_, i) => `Field${i}`);
  const request = planRead({ project, target, fields }).request;
  const report = propertyReport(request);
  report.read.fields = report.read.fields.map(f => ({ ...f, type: 'StrProperty', value: '文字'.repeat(150) }));
  const f = fixture({ readText: JSON.stringify(report) });
  const source = reference(report, { target: request.target, discover: false, propertyNames: fields, readBudget: request.readBudget });
  const first = await f.service.execute('ue427_read', { source, maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 4096);
  assert.ok(first.nextCursor); assert.equal(first.output.complete, false);
  const second = await f.service.execute('ue427_read', { source, cursor: first.nextCursor, maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(second)) <= 4096);
  assert.ok(second.output.page.offset > 0);
  assert.deepEqual(f.calls.map(c => c[0]), ['receipt', 'receipt']);
  const other = { ...source, requestId: 'other' };
  await assert.rejects(f.service.execute('ue427_read', { source: other, cursor: first.nextCursor }));
});

test('source errors, unsupported fields, unloaded assets and maintenance produce structured recovery without retry', async () => {
  for (const code of ['asset_not_loaded', 'unsupported_property_type', 'field_unavailable', 'identity_mismatch']) {
    const f = fixture({ fail: Object.assign(new Error(code), { code, requestId: 'failed', receiptPath }) });
    const result = await f.service.execute('ue427_read', { project, target, fields: ['NewField'] });
    assert.equal(result.status, 'failed'); assert.equal(result.error.code, code); assert.equal(result.recovery.automaticRetry, false);
    assert.equal(f.calls.filter(c => c[0] === 'editor' && c[1].operation === 'query').length, 1);
  }
  const f = fixture({ readText: 'not json' });
  const request = planRead({ project, target, fields: ['SRGB'] }).request;
  const result = await f.service.execute('ue427_read', { source: reference(propertyReport(request), { target: request.target, discover: false, propertyNames: ['SRGB'], readBudget: budget }) });
  assert.equal(result.status, 'failed'); assert.equal(result.freshness, 'historical');
});

test('cancellation is propagated before filesystem or mailbox access', async () => {
  const f = fixture(); const controller = new AbortController(); controller.abort();
  await assert.rejects(f.service.execute('ue427_read', { project, target, fields: ['SRGB'] }, { signal: controller.signal }));
  assert.deepEqual(f.calls, []);
});

test('analysis catalog schemas and examples route strict offline algorithms through the reader', async () => {
  const catalog = readCatalog();
  for (const entry of catalog.contents) for (const example of entry.examples) assert.doesNotThrow(() => readArguments(example), `${entry.id} example`);
  const report = { ...structuredClone(full), build_id: HISTORICAL_BUILD_ID };
  const source = reference(report);
  const f = fixture({ readText: JSON.stringify(report) });
  const result = await f.service.execute('ue427_read', { content: 'analysis.widget.tree', source });
  assert.ok(result.facts, JSON.stringify(result));
  const expected = indexWidgetTree({ project: source.project, asset: source.asset, session: source.session, build: source.build, receipt: JSON.stringify(report), maxInputBytes: 64 * 1024 * 1024, maxWidgets: 5000, maxEdges: 20000 });
  assert.deepEqual(result.facts['analysis.widget.tree'], expected);
  assert.equal(result.freshness, 'historical');
  assert.deepEqual(f.calls.map(c => c[0]), ['receipt']);
  for (const args of [
    { content: 'analysis.widget.tree', project, target },
    { content: 'analysis.widget.tree', source, selector: { maxWidgets: -1 } },
    { content: 'analysis.widget.tree', source, relatedSources: [source] },
    { content: 'analysis.widget.tree-diff', source },
    { content: 'analysis.data.table-fields', source: { ...source, view: 'data' } },
  ]) await assert.rejects(f.service.execute('ue427_read', args));
  assert.equal(f.calls.length, 1);
});

test('Blueprint source contents preserve authored variable records and exact graph pin facts', async () => {
  const report = structuredClone(full);
  report.authored_variables = [{ name: 'Health', guid: 'variable-guid', default_value: '0', flags_hex: '0x00000001' }];
  report.authored_function_graphs = [{ path: '/Game/BP_Test.BP_Test:Function', metadata: { authored: true } }];
  report.graphs[0].path = '/Game/BP_Test.BP_Test:EventGraph';
  report.graphs[0].nodes[0].pins[0].id = '00112233445566778899aabbccddeeff';
  report.graphs[0].nodes[0].pins[0].custom_fact = false;
  const source = reference(report);
  const f = fixture({ readText: JSON.stringify(report) });
  const variables = await f.service.execute('ue427_read', { source, content: 'blueprint.variables' });
  assert.deepEqual(variables.facts['blueprint.variables'].authored_variables, report.authored_variables);
  assert.equal(variables.facts['blueprint.variables'].graphs.state, 'not_selected');
  const functions = await f.service.execute('ue427_read', { source, content: 'blueprint.functions' });
  assert.deepEqual(functions.facts['blueprint.functions'].authored_function_graphs, report.authored_function_graphs);
  const graph = await f.service.execute('ue427_read', { source, content: 'blueprint.graphs', selector: { graphPath: report.graphs[0].path, nodePath: report.graphs[0].nodes[0].path, pinId: '00112233-44556677-8899AABB-CCDDEEFF' } });
  assert.ok(graph.facts, JSON.stringify(graph));
  assert.equal(graph.facts['blueprint.graphs'].selection.status, 'found');
  assert.equal(graph.facts['blueprint.graphs'].graphs[0].nodes[0].pins[0].custom_fact, false);
  assert.equal(graph.facts['blueprint.graphs'].widgets.state, 'not_selected');
});

test('related Material sources retain nested field sets and use the shared offline analysis path', async () => {
  const request = planRead({ project, target: material.asset.split('.')[0], content: 'material.graph' }).request;
  const report = { ...structuredClone(material), requested_field_sets: request.fieldSets };
  const source = reference(report, { fieldSets: request.fieldSets });
  const other = { ...report, asset: '/Game/Materials/M_Other.M_Other', request_id: 'other-material' };
  const related = { ...reference(other, { fieldSets: request.fieldSets }), receiptPath: path.resolve('fixture-parent.json') };
  assert.doesNotThrow(() => readArguments({ content: 'analysis.material.parents', source, relatedSources: [related] }));
  const f = fixture({ readText: file => JSON.stringify(file === source.receiptPath ? report : other) });
  const result = await f.service.execute('ue427_read', { content: 'analysis.material.parents', source, relatedSources: [related] });
  assert.ok(result.facts, JSON.stringify(result));
  assert.deepEqual(JSON.parse(JSON.stringify(result.relatedSources[0].selection.fieldSets)), request.fieldSets);
  assert.deepEqual(f.calls.map(c => c[0]), ['receipt', 'receipt']);
});

test('historical Registry and StaticMesh receipts stay offline while their live contents remain disabled', async () => {
  const reports = [
    { schema: 'ue427-editor-receipt-v1', status: 'ok', request_id: 'historical-registry', project, session: 's', build_id: HISTORICAL_BUILD_ID, asset: '/Game/Test', view: 'registry', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1'], complete_for_scope: true, scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', limitations: ['Historical disk Registry evidence.'], registry: { assets: [{ object_path: '/Game/Test.Test', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Test', asset_class: 'Blueprint' }], dependencies: ['/Game/Dependency'], referencers: [], is_loading_assets: false, dependencies_available: true, referencers_available: false } },
    { schema: 'ue427-editor-receipt-v1', status: 'ok', request_id: 'historical-mesh', project, session: 's', build_id: HISTORICAL_BUILD_ID, asset: '/Game/Mesh', view: 'static_mesh', asset_class: '/Script/Engine.StaticMesh', asset_kind: 'static_mesh', dirty: false, report_version: 'ue427-static-mesh-report-v1', capabilities: ['static_mesh_inspect_v1', 'load_if_needed_v1'], complete_for_scope: true, scope: 'static-mesh-material-slots-authored-section-map-and-existing-render-lod-sections', limitations: ['Historical authored and existing render-data evidence.'], load_if_needed: true, was_loaded: true, loaded_by_request: false, static_mesh: { materials: [], section_info_map: [], render_data: { state: 'available', lods: [] } } },
  ];
  for (const report of reports) {
    const f = fixture({ readText: JSON.stringify(report) });
    const result = await f.service.execute('ue427_read', { source: reference(report), content: report.view });
    assert.ok(result.facts, JSON.stringify(result));
    assert.deepEqual(result.facts[report.view][report.view], report[report.view]);
    assert.equal(result.freshness, 'historical');
    assert.deepEqual(f.calls.map(c => c[0]), ['receipt']);
    await assert.rejects(f.service.execute('ue427_read', { project, target: report.asset, content: report.view }), /disabled/i);
  }
  const [registry, mesh] = reports;
  registry.registry.dependencies = Array.from({ length: 3000 }, (_, i) => `/Game/Dependencies/Asset_${i}`);
  mesh.static_mesh.materials = Array.from({ length: 800 }, (_, index) => ({ index, slot_name: `Body_${index}`, imported_slot_name: `Body_${index}`, material: { state: 'null', path: null } }));
  for (const [report, pointer, expected] of [
    [registry, '/registry/dependencies/0', '/Game/Dependencies/Asset_0'],
    [mesh, '/static_mesh/materials/0/slot_name', 'Body_0'],
  ]) {
    const f = fixture({ readText: JSON.stringify(report) });
    const result = await f.service.execute('ue427_read', { source: reference(report), projection: { pointer }, maxOutputBytes: 65536 });
    assert.equal(result.facts?.[report.view]?.value, expected, JSON.stringify(result.error));
    assert.ok(!Object.hasOwn(result.observation, report.view));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 65536);
  }
});

test('offline row and property ambiguity never chooses the first duplicate value', async () => {
  const report = { ...structuredClone(dataTable), data: structuredClone(dataTable.data) };
  report.data.rows.push(structuredClone(report.data.rows[0]));
  const source = reference(report, { propertyNames: ['Speed'], rowNames: ['Example'] });
  const f = fixture({ readText: () => JSON.stringify(report) });
  let result = await f.service.execute('ue427_read', { source, content: 'data.rows', rows: ['Example'], fields: ['Speed'] });
  assert.equal(result.facts['data.rows'].rows[0].state, 'ambiguous');
  assert.equal(result.facts['data.rows'].rows[0].properties, undefined);
  report.data.rows.pop(); report.data.rows[0].properties.push({ name: 'Speed', value: 99 });
  result = await f.service.execute('ue427_read', { source, content: 'data.rows', rows: ['Example'], fields: ['Speed'] });
  assert.equal(result.facts['data.rows'].rows[0].properties[0].state, 'ambiguous');
  assert.equal(result.facts['data.rows'].rows[0].properties[0].value, undefined);
  report.data.rows[0].properties[1].name = 'SPEED';
  result = await f.service.execute('ue427_read', { source, rows: ['example'], fields: ['speed'] });
  assert.equal(result.facts['data.rows'].rows[0].properties[0].state, 'ambiguous');
});

test('cursor binds the entire source and selection, and malformed source selectors fail before I/O', async () => {
  const request = planRead({ project, target, fields: Array.from({ length: 20 }, (_, i) => `X${i}`) }).request;
  const report = propertyReport(request);
  report.read.fields = report.read.fields.map(f => ({ ...f, type: 'StrProperty', value: 'x'.repeat(300) }));
  const source = reference(report, { target: request.target, discover: false, propertyNames: request.propertyNames, readBudget: request.readBudget });
  const f = fixture({ readText: JSON.stringify(report) });
  const result = await f.service.execute('ue427_read', { source, maxOutputBytes: 4096 });
  assert.ok(result.nextCursor, JSON.stringify(result));
  const before = f.calls.length;
  for (const change of [
    { source: { ...source, receiptPath: path.resolve('another.json') } },
    { fields: ['X0'] },
    { source: { ...source, selection: { ...source.selection, discover: 'false' } } },
    { subject: { kind: 'row', rowName: 'wrong' } },
  ]) await assert.rejects(f.service.execute('ue427_read', { source, cursor: result.nextCursor, ...change }));
  assert.equal(f.calls.length, before);
});
