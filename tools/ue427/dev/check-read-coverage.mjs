import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Ajv from 'ajv/dist/2019.js';
import { READ_ANALYSES } from '../src/read-analyses.mjs';
import { contents, recipes, readCatalog, readArguments } from '../src/reading/registry.mjs';
import { createUE427Service, toolDefinitions } from '../src/core/index.js';
import { callTool as callMcpTool, toolDefinitions as mcpToolDefinitions } from '../mcp/ue427/run.mjs';
import { prepareQuery, queryEnvelope } from '../tests/fixtures/query-envelope.mjs';
import { planRead } from '../src/reading/reader.mjs';

const ueRoot = fileURLToPath(new URL('../', import.meta.url));
const replaced = ['ue427_editor_inspect', 'ue427_niagara_inspect', 'ue427_receipt_query', 'ue427_widget_query', 'ue427_registry_discover', 'ue427_registry_cached_subpaths'];
assert.equal(toolDefinitions.filter(tool => tool.name === 'ue427_read').length, 1);
assert.ok(!toolDefinitions.some(tool => replaced.includes(tool.name)));
for (const [id, spec] of Object.entries(READ_ANALYSES)) {
  assert.equal(contents[id], spec);
  assert.equal(typeof spec.execute, 'function', id);
  assert.equal(typeof spec.mapInput, 'function', id);
}
for (const content of readCatalog().contents) for (const example of content.examples) readArguments(example);
// Validate every public MCP discover example against BOTH its outer MCP tool schema AND its own catalog entry schema,
// and verify MCP discover respects min/max output byte budgets after projection.
const ajv = new Ajv({ strict: false, ownProperties: true, discriminator: true });
const mcpValidators = new Map(mcpToolDefinitions.map(t => [t.name, ajv.compile(t.parameters)]));
const discoverRes = await callMcpTool('ue427_read', { action: 'discover', maxOutputBytes: 65536 });
assert.equal(discoverRes.category, 'ok', discoverRes.json);
const mcpCatalog = JSON.parse(discoverRes.json).result;
assert.ok(Buffer.byteLength(JSON.stringify(mcpCatalog), 'utf8') <= 65536, 'MCP discover 65536 catalog exceeded maxOutputBytes');
assert.ok(Array.isArray(mcpCatalog.contents) && mcpCatalog.contents.length > 0, 'MCP discover must expose contents');
const mcpByName = new Map(mcpToolDefinitions.map(t => [t.name, t]));
for (const entry of mcpCatalog.contents) {
  const validate = mcpValidators.get(entry.tool);
  const mcpTool = mcpByName.get(entry.tool);
  assert.ok(validate && mcpTool, `MCP discover entry ${entry.id} references unknown tool ${entry.tool}`);
  assert.ok(Array.isArray(entry.examples) && entry.examples.length > 0, `MCP discover entry ${entry.id} missing examples`);
  assert.ok(entry.parameters && typeof entry.parameters === 'object', `MCP discover entry ${entry.id} missing parameters`);
  // Every advertised catalog property and action enum value must be accepted by the target MCP tool schema.
  const toolProps = mcpTool.parameters?.properties ?? {};
  for (const propKey of Object.keys(entry.parameters.properties ?? {})) {
    assert.ok(Object.hasOwn(toolProps, propKey), `MCP discover entry ${entry.id} (${entry.tool}) advertises unsupported property ${propKey}`);
  }
  const entryActionEnum = entry.parameters.properties?.action?.enum;
  const toolActionEnum = toolProps.action?.enum;
  if (Array.isArray(entryActionEnum) && Array.isArray(toolActionEnum)) {
    for (const val of entryActionEnum) {
      assert.ok(toolActionEnum.includes(val), `MCP discover entry ${entry.id} (${entry.tool}) advertises unsupported action=${val}`);
    }
  }
  const validateEntry = ajv.compile({ ...entry.parameters, common: mcpCatalog.common ?? {} });
  for (const example of entry.examples) {
    assert.equal(validate(example), true, `MCP discover example for ${entry.id} (${entry.tool}) failed MCP schema: ${ajv.errorsText(validate.errors)}`);
    assert.equal(validateEntry(example), true, `MCP discover example for ${entry.id} (${entry.tool}) failed own catalog schema: ${ajv.errorsText(validateEntry.errors)}`);
  }
}
const minDiscoverRes = await callMcpTool('ue427_read', { action: 'discover', maxOutputBytes: 4096 });
assert.equal(minDiscoverRes.category, 'ok', minDiscoverRes.json);
const minCatalog = JSON.parse(minDiscoverRes.json).result;
assert.ok(Buffer.byteLength(JSON.stringify(minCatalog), 'utf8') <= 4096, `MCP discover 4096 catalog exceeded maxOutputBytes (${Buffer.byteLength(JSON.stringify(minCatalog), 'utf8')})`);
const projectionPlan = planRead({ project: path.resolve('Fixture.uproject'), target: '/Game/Test', fields: ['Speed'], projection: { pointer: '/fields/0/value' } });
assert.equal(Object.hasOwn(projectionPlan.request, 'projection'), false, 'output projection never changes native acquisition');
const nativeRoot = path.join(ueRoot, 'native/UE427EditorBridge/Source/UE427EditorBridge');
for (const file of ['PropertyInspection.cpp', 'ReflectedFields.cpp', 'ReflectedValueWriter.cpp']) {
  const text = await readFile(path.join(file === 'PropertyInspection.cpp' ? path.join(ueRoot, 'native/QueryRecipes/Source') : nativeRoot, file), 'utf8');
  assert.doesNotMatch(text, /TEXT\("(?:SRGB|LODBias|Filter)"\)/, `${file} cannot specialize the acceptance fields`);
}
assert.ok(!Object.values(recipes).some(recipe => recipe.fields?.includes('Filter')), 'extension field must not be a built-in recipe');
const probeFiles = [];
for (const sub of ['tests/fixtures', 'tests/unit']) {
  const dir = path.join(ueRoot, sub);
  if (!existsSync(dir)) continue;
  for (const file of await readdir(dir)) {
    if (file.endsWith('probe.mjs')) probeFiles.push(path.join(dir, file));
  }
}
assert.ok(probeFiles.length > 0, 'expected at least one *probe.mjs file under tests/fixtures or tests/unit');
for (const filePath of probeFiles) {
  const text = await readFile(filePath, 'utf8');
  assert.ok(!replaced.some(name => text.includes(`'${name}'`) || text.includes(`"${name}"`)), `old reader caller in ${filePath}`);
  const checked = spawnSync(process.execPath, ['--check', filePath], { stdio: 'inherit' });
  assert.equal(checked.error, undefined, `syntax check could not start for ${filePath}`);
  assert.equal(checked.status, 0, `invalid probe syntax in ${filePath}`);
}

async function replay(directory) {
  const url = name => pathToFileURL(path.join(directory, name)).href;
  const core = await import(url('src/core/index.js'));
  const wire = await import(url('src/contract/wire.mjs'));
  const { parseReceipt } = await import(url('src/protocol.mjs'));
  const corpus = await import(url('tests/fixtures/receipts.mjs'));
  const trace = [], receipts = new Map();
  let serial = 0;
  const project = corpus.dataAsset.project;
  const service = core.createUE427Service({
    prepareQuery,
    policy: { authorize: () => true, assertWritable: () => true },
    readReceipt: async file => { trace.push('receipt_read'); assert.ok(receipts.has(file)); return receipts.get(file); },
    manageBridge: async args => { assert.equal(args.action, 'check'); trace.push('disk_check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    editorRequest: async request => {
      trace.push(request.operation);
      if (request.operation === 'status') return { report: { status: 'ready', build_id: wire.BUILD_ID, session: 'fixture-session', capabilities: [...wire.BASE_CAPABILITIES, 'cpp_query_v1', 'data_assets_v1', 'material_inspect_v1', 'property_read_v1'] }, receiptPath: 'C:/Fixture/status.json', elapsedMs: 0 };
      const acquisition = request;
      assert.equal(acquisition.operation, 'query');
      request = { ...acquisition, ...acquisition.parameters };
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
      const envelope = queryEnvelope(acquisition, report);
      const validated = parseReceipt(JSON.stringify(envelope), { request: acquisition, requestId: report.request_id });
      const receiptPath = `C:/Fixture/${report.request_id}.json`;
      receipts.set(receiptPath, JSON.stringify(envelope));
      return { report: validated, receiptPath, elapsedMs: 0 };
    },
  });
  async function invoke(name, args) {
    trace.push(name);
    const result = await service.execute(name, args);
    return { value: result, model: JSON.parse(JSON.stringify(result)) };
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
  return { kind: 'current_core_replay', scalar: 1.5, texture: [false, '0', '2'], unlistedField: 'Filter', materialRelationships: 'preserved', historicalExpansion: 'no_native_request', missingField: 'explicit_with_discovery_recovery', trace };
}

const current = await replay(ueRoot);
console.log(JSON.stringify({ coverage: 'passed', nativeExecution: 'not_run', current }, null, 2));
