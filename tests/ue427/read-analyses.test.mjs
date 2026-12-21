import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createUE427Service, renderToolResult } from '../../tools/ue427/src/core/index.js';
import { READ_ANALYSES, validateAnalysisSelection } from '../../tools/ue427/src/read-analyses.mjs';
import { contents, readArguments } from '../../tools/ue427/src/reading/registry.mjs';
import { dataAsset, dataTable, full, materialInstance, material, niagaraSystem } from '../fixtures/receipts.mjs';
import { PREVIOUS_READ_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const forbidden = () => { throw new Error('Analysis must not contact Editor, maintenance or authorization'); };
function ref(report, name = report.request_id) {
  return { receiptPath: path.resolve(`${name}.json`), project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id, operation: 'inspect', view: report.view, selection: { ...(report.requested_property_names ? { propertyNames: report.requested_property_names } : {}), ...(report.requested_row_names ? { rowNames: report.requested_row_names } : {}) } };
}
function service(reports) {
  const accesses = [];
  return { accesses, core: createUE427Service({ policy: { authorize: forbidden, assertWritable: forbidden }, editorRequest: forbidden, manageBridge: forbidden, readReceipt: async (file, options) => { accesses.push(file); const text = reports[file]; assert.ok(text, `explicit source only ${file}`); assert.ok(Buffer.byteLength(text, 'utf8') <= options.maxInputBytes); return text; } }) };
}

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const worldFixture = { schema: 'ue427-editor-receipt-v1', request_id: 'world', status: 'ok', project: dataAsset.project, session: dataAsset.session, build_id: dataAsset.build_id, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_actor_owner_v1', 'editor_world_static_mesh_v1'], complete_for_scope: true, limitations: ['fixture'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: '/Game/Map.Map:PersistentLevel', package_name: '/Game/Map', actors: [{ object_path: '/Game/Map.Map:Actor', class_path: '/Script/Engine.Actor', root_component_path: '', owner_actor_path: null, ...transform, components: [] }] }] } };
const registryFixture = { schema: 'ue427-editor-receipt-v1', request_id: 'registry', status: 'ok', project: dataAsset.project, session: dataAsset.session, build_id: dataAsset.build_id, complete_for_scope: true, limitations: ['fixture'], asset: '/Game/A', view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1', 'asset_registry_package_edges_v1'], registry: { is_loading_assets: false, dependencies_available: true, referencers_available: true, assets: [{ package_name: '/Game/A', package_path: '/Game', asset_name: 'A', asset_class: 'Blueprint', object_path: '/Game/A.A' }], dependencies: [], dependency_edges: [], referencers: [], referencer_edges: [] } };
for (const [id, spec] of Object.entries(READ_ANALYSES)) test(`registered analysis route executes ${id} without live access`, async () => {
  const original = spec.operation === 'inspect_niagara' ? niagaraSystem : spec.view === 'world' ? worldFixture : spec.view === 'registry' ? registryFixture : spec.view === 'material' ? materialInstance : spec.view === 'data' ? id.includes('table-') ? dataTable : dataAsset : full;
  const report = structuredClone(original);
  report.request_id = `route-${id}`;
  const source = ref(report);
  if (spec.operation === 'inspect_niagara') { source.operation = 'inspect_niagara'; source.selection = { sections: report.requested_sections, ...(report.requested_object_paths.length ? { objectPaths: report.requested_object_paths } : {}) }; }
  const args = { content: id, source, ...(id === 'analysis.data.table-fields' ? { selector: { rowName: 'Example' } } : {}) };
  const texts = { [source.receiptPath]: JSON.stringify(report) };
  if (spec.mode === 'pair') {
    const second = { ...structuredClone(report), request_id: `after-${id}` };
    const reference = ref(second); args.relatedSources = [reference]; texts[reference.receiptPath] = JSON.stringify(second);
  }
  const { core } = service(texts);
  const result = await core.execute('ue427_read', args);
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  assert.ok(result.facts?.[id], id);
  assert.notEqual(result.facts[id].state, 'omitted', id);
  assert.equal(result.freshness, 'historical');
});

test('every analysis is discoverable as an executable recipe with its own input and source contract', async () => {
  for (const [id, spec] of Object.entries(READ_ANALYSES)) {
    assert.equal(contents[id], spec);
    assert.equal(spec.id, id);
    assert.equal(typeof spec.execute, 'function');
    assert.equal(typeof spec.mapInput, 'function');
    assert.deepEqual(spec.sources.primary.views, [spec.view]);
    assert.equal(spec.sources.primary.operation, spec.operation);
    assert.equal(spec.selector.additionalProperties, false);
    assert.equal(Object.hasOwn(spec, 'module'), false);
    assert.equal(Object.hasOwn(spec, 'symbol'), false);
  }
  const { core, accesses } = service({});
  const catalog = await core.execute('ue427_read', { action: 'discover', content: 'analysis.data.table-fields', maxOutputBytes: 65536 });
  assert.equal(catalog.contents[0].id, 'analysis.data.table-fields');
  assert.deepEqual(catalog.contents[0].parameters.properties.selector.required, ['rowName']);
  assert.deepEqual(accesses, []);
});

test('recipe source contracts enforce single, pair and collection cardinalities and declared views before I/O', () => {
  for (const [id, spec] of Object.entries(READ_ANALYSES)) {
    const source = { ...ref(dataAsset), operation: spec.operation, view: spec.view };
    const related = { ...source, operation: spec.sources.related.operation, view: spec.sources.related.views[0] };
    const args = { action: 'read', content: id, source, selector: id === 'analysis.data.table-fields' ? { rowName: 'Example' } : {}, relatedSources: Array(spec.sources.related.minimum).fill(related) };
    assert.equal(validateAnalysisSelection(args), spec, id);
    assert.throws(() => validateAnalysisSelection({ ...args, relatedSources: Array(spec.sources.related.maximum + 1).fill(related) }), TypeError, id);
    assert.throws(() => validateAnalysisSelection({ ...args, source: { ...source, view: 'undeclared' } }), TypeError, id);
    if (spec.sources.related.minimum) assert.throws(() => validateAnalysisSelection({ ...args, relatedSources: [] }), TypeError, id);
    if (spec.sources.related.maximum) assert.throws(() => validateAnalysisSelection({ ...args, relatedSources: [{ ...related, view: 'undeclared' }] }), TypeError, id);
  }
  const source = { ...ref(registryFixture) };
  assert.throws(() => validateAnalysisSelection({ action: 'read', content: 'analysis.impact', source, relatedSources: [ref(worldFixture), ref(worldFixture)] }), /at most 1 world/);
});

test('analysis reads typed source identity once and preserves the existing conservative data result', async () => {
  const source = ref(dataAsset);
  const { core, accesses } = service({ [source.receiptPath]: JSON.stringify(dataAsset) });
  const args = { content: 'analysis.data.asset-fields', source };
  const result = await core.execute('ue427_read', args);
  assert.ok(result.facts?.[args.content], JSON.stringify(result));
  assert.equal(result.freshness, 'historical');
  assert.deepEqual(accesses, [source.receiptPath]);
  const raw = result.facts[args.content];
  const { indexDataAssetFields } = await import('../../tools/ue427/src/reading/recipes/offline/data-asset-field-index.mjs');
  assert.deepEqual(raw, indexDataAssetFields({ text: JSON.stringify(dataAsset), project: source.project, session: source.session, asset: source.asset, build: source.build, requestId: source.requestId, maxInputBytes: 67108864, maxFields: 4096 }));
  assert.ok(Buffer.byteLength(renderToolResult('ue427_read', args, result)[0].text, 'utf8') <= 16384);
});

test('multi-source analysis validates each expected identity and preserves parent-chain unknowns', async () => {
  const child = structuredClone(materialInstance), parent = structuredClone(material);
  child.request_id = 'child'; parent.request_id = 'parent';
  const source = ref(child), related = ref(parent);
  source.selection.fieldSets = { instance: ['ScalarParameterValues', 'BasePropertyOverrides'] };
  child.requested_field_sets = source.selection.fieldSets;
  const args = { content: 'analysis.material.parents', source, relatedSources: [related], selector: { maxDepth: 4 } };
  const { core, accesses } = service({ [source.receiptPath]: JSON.stringify(child), [related.receiptPath]: JSON.stringify(parent) });
  const result = await core.execute('ue427_read', args);
  assert.equal(result.facts?.[args.content]?.status, 'unknown', JSON.stringify(result));
  assert.equal(result.facts[args.content].layers.length, 2);
  assert.deepEqual(accesses, [source.receiptPath, related.receiptPath]);
  const bad = structuredClone(args); bad.relatedSources[0].requestId = 'different';
  const rejected = await core.execute('ue427_read', bad);
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.recovery.automaticRetry, false);
});

test('analysis rejects malformed requests before file or live I/O', async () => {
  const { core, accesses } = service({});
  for (const args of [
    { project: dataAsset.project, target: '/Game/Data/DA_Test', content: 'analysis.data.asset-fields' },
    { content: 'analysis.data.table-fields', source: ref(dataTable) },
    { content: 'analysis.widget.tree-diff', source: ref(full) },
    { content: 'analysis.data.asset-fields', source: ref(dataAsset), relatedSources: [ref(dataAsset)] },
    { content: 'analysis.data.asset-fields', source: ref(dataAsset), selector: { maxFields: -1 } },
    { content: 'analysis.data.asset-fields', source: ref(dataAsset), selector: { operation: 'anything' } },
    { content: 'analysis.material.parents', source: ref(materialInstance), relatedSources: [{ ...ref(material), selection: { unknown: true } }] },
  ]) await assert.rejects(core.execute('ue427_read', args));
  assert.deepEqual(accesses, []);
});

test('previous-build sources remain historical and mismatched receipt identities never become facts', async () => {
  const report = { ...structuredClone(dataAsset), build_id: PREVIOUS_READ_BUILD_ID };
  const source = ref(report);
  const { core } = service({ [source.receiptPath]: JSON.stringify(report) });
  const result = await core.execute('ue427_read', { content: 'analysis.data.asset-fields', source });
  assert.ok(result.facts?.['analysis.data.asset-fields'], JSON.stringify(result));
  const wrong = { ...source, asset: '/Game/Other.Other' };
  const rejected = await core.execute('ue427_read', { content: 'analysis.data.asset-fields', source: wrong });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.facts, undefined);
  assert.throws(() => validateAnalysisSelection({ ...readArguments({ content: 'analysis.data.asset-fields', source }), relatedSources: [source] }));
});

for (const cached of [false, true]) test(`disabled Registry ${cached ? 'subpaths' : 'discovery'} supports strict historical expansion only`, async () => {
  const operation = cached ? 'cached_registry_subpaths' : 'discover_registry';
  const content = cached ? 'registry.subpaths' : 'registry.discovery';
  const report = { schema: 'ue427-editor-receipt-v1', request_id: operation, status: 'ok', project: dataAsset.project, session: dataAsset.session, build_id: PREVIOUS_READ_BUILD_ID, report_version: cached ? 'ue427-registry-cached-subpaths-report-v1' : 'ue427-registry-discovery-report-v1', capabilities: [cached ? 'asset_registry_cached_subpaths_v1' : 'asset_registry_discovery_v1'], operation, source: cached ? 'cached_registry_paths' : 'disk_asset_registry', load_if_needed: false, scope: cached ? 'cached-registry-strict-subpaths' : 'disk-asset-registry-assets-under-package-path', complete_for_scope: true, truncated: false, limitations: ['historical fixture'], ...(cached ? { cached_subpaths: { package_path: '/Game/UI', recursive: false, source: 'cached_registry_paths', paths: ['/Game/UI/A'] } } : { discovery: { package_path: '/Game/UI', recursive: false, source: 'disk_asset_registry', assets: [{ object_path: '/Game/UI/A.A', package_name: '/Game/UI/A', package_path: '/Game/UI', asset_name: 'A', asset_class: 'Blueprint' }] } }) };
  const source = { receiptPath: path.resolve(`${operation}.json`), project: report.project, asset: '/Game/UI', session: report.session, build: report.build_id, requestId: report.request_id, operation, view: 'full', selection: { packagePath: '/Game/UI', recursive: false } };
  const { core, accesses } = service({ [source.receiptPath]: JSON.stringify(report) });
  await assert.rejects(core.execute('ue427_read', { project: report.project, target: '/Game/UI', content }), /disabled/);
  assert.deepEqual(accesses, []);
  const result = await core.execute('ue427_read', { source });
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  assert.equal(result.content, content);
  assert.equal(result.identity.asset, '/Game/UI');
  assert.equal(result.freshness, 'historical');
  assert.deepEqual(result.facts[content], cached ? report.cached_subpaths : report.discovery);
  const wrong = { ...source, selection: { ...source.selection, recursive: true } };
  const rejected = await core.execute('ue427_read', { source: wrong });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.facts, undefined);
});
