import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { READ_ANALYSES } from '../src/read-analyses.mjs';
import { contents, recipes, readCatalog, readArguments } from '../src/reading/registry.mjs';
import { toolDefinitions } from '../adapters/dsh/core.js';
import { prepareQuery, queryEnvelope } from '../tests/fixtures/query-envelope.mjs';
import { planRead } from '../src/reading/reader.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const replaced = ['ue427_editor_inspect', 'ue427_niagara_inspect', 'ue427_receipt_query', 'ue427_widget_query', 'ue427_registry_discover', 'ue427_registry_cached_subpaths'];
assert.equal(toolDefinitions.filter(tool => tool.name === 'ue427_read').length, 1);
assert.ok(!toolDefinitions.some(tool => replaced.includes(tool.name)));
const manifest = JSON.parse(await readFile(new URL('../adapters/dsh/package.json', import.meta.url), 'utf8'));
for (const [id, spec] of Object.entries(READ_ANALYSES)) {
  assert.equal(contents[id], spec);
  assert.equal(typeof spec.execute, 'function', id);
  assert.equal(typeof spec.mapInput, 'function', id);
}
for (const old of ['graph-link-index', 'widget-tree-index', 'widget-event-index', 'widget-first-hop', 'widget-animation-index', 'blueprint-variable-index', 'blueprint-variable-diff', 'widget-tree-diff', 'data-asset-field-index', 'data-table-field-index', 'niagara-structure-index', 'material-parent-evidence', 'world-relationships', 'world-collision-index', 'world-collision-diff', 'world-render-diff', 'world-scene-visibility-diff', 'world-relative-transform-diff', 'world-dependencies', 'registry-consistency', 'registry-metadata-diff', 'impact-graph']) assert.equal(manifest.exports[`./${old}`], undefined, `${old} has one public reading route`);
assert.equal(manifest.exports['./receipt-query'], undefined);
assert.equal(manifest.exports['./widget-query'], undefined);
for (const content of readCatalog().contents) for (const example of content.examples) readArguments(example);
const projectionPlan = planRead({ project: path.resolve('Fixture.uproject'), target: '/Game/Test', fields: ['Speed'], projection: { pointer: '/fields/0/value' } });
assert.equal(Object.hasOwn(projectionPlan.request, 'projection'), false, 'output projection never changes native acquisition');
const nativeRoot = path.join(root, 'native/UE427EditorBridge/Source/UE427EditorBridge');
for (const file of ['PropertyInspection.cpp', 'ReflectedFields.cpp', 'ReflectedValueWriter.cpp']) {
  const text = await readFile(path.join(file === 'PropertyInspection.cpp' ? path.join(root, 'native/QueryRecipes/Source') : nativeRoot, file), 'utf8');
  assert.doesNotMatch(text, /TEXT\("(?:SRGB|LODBias|Filter)"\)/, `${file} cannot specialize the acceptance fields`);
}
assert.ok(!Object.values(recipes).some(recipe => recipe.fields?.includes('Filter')), 'extension field must not be a built-in recipe');
for (const file of await readdir(path.join(root, 'tests'))) if (file.endsWith('probe.mjs')) {
  const filePath = path.join(root, 'tests', file);
  const text = await readFile(filePath, 'utf8');
  assert.ok(!replaced.some(name => text.includes(`'${name}'`) || text.includes(`"${name}"`)), `old reader caller in ${file}`);
  const checked = spawnSync(process.execPath, ['--check', filePath], { stdio: 'inherit' });
  assert.equal(checked.error, undefined, `syntax check could not start for ${file}`);
  assert.equal(checked.status, 0, `invalid probe syntax in ${file}`);
}

async function replay(directory, legacy) {
  const url = name => pathToFileURL(path.join(directory, name)).href;
  const { apply } = await import(url(legacy ? 'index.js' : 'adapters/dsh/dsh.js'));
  const wire = await import(url('src/contract/wire.mjs'));
  const { parseReceipt } = await import(url('src/protocol.mjs'));
  const corpus = await import(url('tests/fixtures/receipts.mjs'));
  const definitions = [], trace = [], receipts = new Map();
  let serial = 0;
  const project = corpus.dataAsset.project;
  const ctx = {
    effect: fn => fn(),
    tools: { register: definition => { definitions.push(definition); return () => {}; } },
    permissionPresets: { current: () => 'danger-full-access' },
    approval: { request: async () => { throw new Error('unexpected permission prompt'); } },
    workingDirectory: { ensure: async () => directory },
    fs: { resolve: async file => file, streamText: async function* (file) { trace.push('receipt_read'); assert.ok(receipts.has(file)); yield receipts.get(file); } },
  };
  apply(ctx, undefined, {
    ...(legacy ? {} : { prepareQuery }),
    manageBridge: async args => { assert.equal(args.action, 'check'); trace.push('disk_check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    editorRequest: async request => {
      trace.push(request.operation);
      if (request.operation === 'status') return { report: { status: 'ready', build_id: wire.BUILD_ID, session: 'fixture-session', capabilities: [...wire.BASE_CAPABILITIES, 'cpp_query_v1', 'data_assets_v1', 'material_inspect_v1', 'property_read_v1'] }, receiptPath: 'C:/Fixture/status.json', elapsedMs: 0 };
      const acquisition = request;
      if (!legacy) { assert.equal(acquisition.operation, 'query'); request = { ...acquisition, ...acquisition.parameters }; }
      let report;
      if (request.operation === 'read') {
        const texture = request.asset.startsWith('/Game/Textures/');
        const values = texture ? { SRGB: ['BoolProperty', false], LODBias: ['IntProperty', '0'], Filter: ['ByteProperty', '2'] } : { Speed: ['FloatProperty', 1.5] };
        const classPath = texture ? '/Script/Engine.Texture2D' : '/Script/Engine.DataAsset';
        const names = request.propertyNames ?? Object.keys(values);
        report = { schema: wire.RECEIPT_SCHEMA, request_id: `replay-${++serial}`, project, session: 'fixture-session', source: 'editor_memory', status: 'ok', asset: `${request.asset}.${request.asset.split('/').at(-1)}`, asset_class: classPath, view: 'properties', build_id: wire.BUILD_ID, report_version: 'ue427-property-report-v1', capabilities: ['property_read_v1'], scope: wire.contractFor('read', 'properties').scope, limitations: ['Offline fixture, not an Editor observation.'], complete_for_scope: true, load_if_needed: false, was_loaded: true, loaded_by_request: false,
          read: { target: { kind: 'object', object_path: `${request.asset}.${request.asset.split('/').at(-1)}`, class_path: classPath }, requested_target: request.target, discover: request.discover, requested_fields: request.propertyNames ?? [], budget: request.readBudget, schema_complete: true, budget_exhausted: false, fields: names.map(name => values[name] ? { name, type: values[name][0], declaration_owner: classPath, array_dim: 1, state: request.discover ? 'available' : 'present', ...(request.discover ? {} : { value: values[name][1] }), partial: false, unordered: false } : { name, state: 'missing' }) } };
      } else if (request.view === 'material') {
        report = structuredClone(corpus.material);
        report.request_id = `replay-${++serial}`;
        report.requested_field_sets = request.fieldSets;
      } else report = structuredClone(corpus.dataAsset);
      report.load_if_needed = false;
      const envelope = legacy ? report : queryEnvelope(acquisition, report);
      const validated = parseReceipt(JSON.stringify(envelope), { request: acquisition, requestId: report.request_id });
      const receiptPath = `C:/Fixture/${report.request_id}.json`;
      receipts.set(receiptPath, JSON.stringify(envelope));
      return { report: validated, receiptPath, elapsedMs: 0 };
    },
  });
  async function invoke(name, args) {
    trace.push(name);
    const tool = definitions.find(definition => definition.name === name);
    assert.ok(tool, name);
    const result = await tool.execute(args, { agent: { id: 'offline-verifier', session: {} } });
    return { value: result, model: JSON.parse(tool.output.render(args, result)[0].text) };
  }
  if (legacy) {
    const { value, model } = await invoke('ue427_editor_inspect', { project, asset: '/Game/Data/DA_Test', view: 'data', propertyNames: ['Speed'] });
    assert.equal(model.data.omitted, true);
    trace.push('manual_receipt_read', 'manual_data_projection');
    const extracted = JSON.parse(receipts.get(value.receiptPath)).data.properties.find(field => field.name === 'Speed').value;
    assert.equal(extracted, 1.5);
    let refusal;
    try { await invoke('ue427_editor_inspect', { project, asset: '/Game/Textures/T_Read', propertyNames: ['SRGB', 'LODBias'] }); } catch (error) { refusal = error.message; }
    assert.match(refusal, /propertyNames/);
    return { kind: 'isolated_baseline_adapter_replay', value: extracted, modelReturnedValue: false, trace, genericFields: 'request_rejected' };
  }
  const data = await invoke('ue427_read', { project, target: '/Game/Data/DA_Test', fields: ['Speed'] });
  assert.equal(data.model.facts.properties.fields[0].value, 1.5);
  assert.ok(!trace.includes('receipt_read'));
  const texture = await invoke('ue427_read', { project, target: '/Game/Textures/T_Read', fields: ['SRGB', 'LODBias', 'Filter'] });
  assert.deepEqual(texture.model.facts.properties.fields.map(field => field.value), [false, '0', '2']);
  const material = await invoke('ue427_read', { project, target: '/Game/Materials/M_Test', content: 'material.graph' });
  assert.deepEqual(material.model.facts['material.graph'].inputs, corpus.material.material.inputs);
  const nativeBefore = trace.filter(item => item === 'status' || item === 'query').length;
  const historical = await invoke('ue427_read', { source: texture.value.source, fields: ['Filter'] });
  assert.equal(historical.model.facts.properties.fields[0].value, '2');
  assert.equal(historical.model.freshness, 'historical');
  assert.equal(trace.filter(item => item === 'status' || item === 'query').length, nativeBefore);
  const missing = await invoke('ue427_read', { project, target: '/Game/Textures/T_Read', fields: ['Typo'] });
  assert.equal(missing.model.facts.properties.fields[0].state, 'missing');
  assert.equal(missing.model.recovery.suggestedCall.action, 'discover');
  return { kind: 'current_adapter_replay', scalar: 1.5, texture: [false, '0', '2'], unlistedField: 'Filter', materialRelationships: 'preserved', historicalExpansion: 'no_native_request', missingField: 'explicit_with_discovery_recovery', trace };
}
const baselineIndex = process.argv.indexOf('--baseline');
const baseline = baselineIndex < 0 ? undefined : await replay(path.resolve(process.argv[baselineIndex + 1]), true);
const current = await replay(root, false);
console.log(JSON.stringify({ coverage: 'passed', nativeExecution: 'not_run', ...(baseline ? { baseline } : {}), current }, null, 2));
