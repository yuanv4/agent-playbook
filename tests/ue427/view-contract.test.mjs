import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MODEL_BYTES, PUBLIC_VIEWS, VIEW_CONTRACTS,
  contractFor, liveCapabilitiesFor, summaryKeysFor,
} from '../../tools/ue427/src/contract/wire.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { createRequest, publicRequest } from '../../tools/ue427/src/request.mjs';
import { BUILD_ID, CAPABILITIES, makeReceipt, parseWith, project } from '../fixtures/support.mjs';

const baseReceipt = makeReceipt({
  status: 'ok', capabilities: CAPABILITIES,
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
});
const receiptPath = 'C:/Fixture/Saved/UE427EditorBridge/receipts/receipt.json';

/** One row per (operation, view) contract: a passing receipt and one violation. */
const CASES = [
  {
    name: 'inspect/world',
    input: { operation: 'inspect', asset: '/Game/Map', view: 'world', loadIfNeeded: false },
    hint: { operation: 'inspect', view: 'world' },
    receipt: {
      asset: '/Game/Map', view: 'world', report_version: 'ue427-world-report-v1', build_id: BUILD_ID,
      capabilities: ['editor_world_v1'], complete_for_scope: true,
      scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', limitations: ['No loading, spawning, or updates'],
      world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [] },
    },
    violation: { world: [] },
  },
  {
    name: 'inspect/registry',
    input: { operation: 'inspect', asset: '/Game/Test', view: 'registry', loadIfNeeded: false },
    hint: { operation: 'inspect', view: 'registry' },
    receipt: {
      asset: '/Game/Test', view: 'registry', report_version: 'ue427-registry-report-v1', build_id: BUILD_ID,
      capabilities: ['asset_registry_v1'], complete_for_scope: true,
      scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', limitations: ['No loading'],
      registry: { assets: [{ object_path: '/Game/Test.Test', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Test', asset_class: 'Blueprint' }], dependencies: [], referencers: [], is_loading_assets: false, dependencies_available: true, referencers_available: true },
    },
    violation: { registry: [] },
  },
  {
    name: 'inspect/full',
    input: { operation: 'inspect', asset: '/Game/BP_Test' },
    hint: { operation: 'inspect', view: 'full' },
    receipt: { asset_kind: 'blueprint', view: 'full' },
    violation: { load_if_needed: false },
  },
  {
    name: 'inspect/functions',
    input: { operation: 'inspect', asset: '/Game/BP_Test', view: 'functions' },
    hint: { operation: 'inspect', view: 'functions' },
    receipt: { view: 'functions', complete_for_scope: true, generated_functions: [{ name: 'Get_WorldMatch_Robot', flags: '0x1', parameters: [] }] },
    violation: { graph_count: 3 },
  },
  {
    name: 'inspect/defaults',
    input: { operation: 'inspect', asset: '/Game/BP_Test', view: 'defaults' },
    hint: { operation: 'inspect', view: 'defaults' },
    receipt: {
      asset: '/Game/BP_Test', view: 'defaults', build_id: BUILD_ID,
      capabilities: [...CAPABILITIES, 'blueprint_defaults_v1'],
      complete_for_scope: true, scope: 'existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records', limitations: ['No runtime instances'],
      defaults: {},
    },
    violation: { defaults: [] },
  },
  {
    name: 'inspect/data',
    input: { operation: 'inspect', asset: '/Game/Table', view: 'data' },
    hint: { operation: 'inspect', view: 'data' },
    receipt: {
      asset: '/Game/Table', view: 'data', report_version: 'ue427-data-report-v1', build_id: BUILD_ID,
      capabilities: [...CAPABILITIES, 'data_assets_v1'], asset_kind: 'data_table',
      data: { row_struct: '/Script/Test.Row', schema: [], rows: [] },
      complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection', limitations: ['Explicit omissions'],
    },
    violation: { asset_kind: 'blueprint' },
  },
  {
    name: 'inspect/material',
    input: { operation: 'inspect', asset: '/Game/M', view: 'material' },
    hint: { operation: 'inspect', view: 'material' },
    receipt: {
      asset: '/Game/M', view: 'material', report_version: 'ue427-material-report-v1', build_id: BUILD_ID,
      capabilities: [...CAPABILITIES, 'material_inspect_v1'], asset_kind: 'material',
      material: { properties: {}, expressions: [], inputs: [], truncated: true },
      complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides', limitations: ['Explicit omissions'],
    },
    violation: { material: [] },
  },
  {
    name: 'inspect/static_mesh',
    input: { operation: 'inspect', asset: '/Game/Mesh', view: 'static_mesh' },
    hint: { operation: 'inspect', view: 'static_mesh' },
    receipt: {
      asset: '/Game/Mesh', view: 'static_mesh', report_version: 'ue427-static-mesh-report-v1', build_id: BUILD_ID,
      capabilities: [...CAPABILITIES, 'static_mesh_inspect_v1'], asset_kind: 'static_mesh',
      static_mesh: { materials: [], section_info_map: [], render_data: { state: 'available', lods: [] } },
      asset_class: '/Script/Engine.StaticMesh', dirty: false,
      complete_for_scope: true, scope: 'static-mesh-material-slots-authored-section-map-and-existing-render-lod-sections', limitations: ['No runtime rendering'],
    },
    violation: { static_mesh: [] },
  },
  {
    name: 'inspect_niagara/full',
    input: { operation: 'inspect_niagara', asset: '/Game/NS_Test' },
    hint: { operation: 'inspect_niagara', view: 'full' },
    receipt: {
      asset: '/Game/NS_Test', view: 'full', report_version: 'ue427-niagara-report-v2', build_id: BUILD_ID,
      capabilities: [...CAPABILITIES, 'niagara_inspect_v1', 'niagara_selective_v1'], asset_kind: 'niagara_system',
      requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [],
      niagara: {}, complete_for_scope: true, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation'],
    },
    violation: { asset_kind: 'blueprint' },
  },
];

test('contract table covers exactly the supported operation/view pairs', () => {
  assert.deepEqual(Object.keys(VIEW_CONTRACTS).sort(), ['cached_registry_subpaths/full', 'discover_registry/full', 'inspect/data', 'inspect/defaults', 'inspect/full', 'inspect/functions', 'inspect/material', 'inspect/registry', 'inspect/static_mesh', 'inspect/world', 'inspect_niagara/full', 'query/query', 'read/properties']);
  for (const [operation, view] of Object.entries(CASES).map(([, value]) => [value.input.operation, value.input.view ?? 'full'])) {
    const contract = contractFor(operation, view);
    assert.ok(contract, `${operation}/${view} has a contract`);
    assert.deepEqual(summaryKeysFor(operation, view), contract.summaryKeys);
  }
});

test('live capabilities are a superset of receipt capabilities', () => {
  assert.deepEqual(liveCapabilitiesFor('status'), []);
  for (const contract of Object.values(VIEW_CONTRACTS)) {
    for (const capability of contract.receiptCapabilities) assert.ok(contract.liveCapabilities.includes(capability));
  }
});

for (const entry of CASES) {
  const request = entry.name === 'inspect/registry' ? { project, ...entry.input } : createRequest({ project, loadIfNeeded: true, ...entry.input });
  const base = { ...baseReceipt };
  if (entry.input.loadIfNeeded === false) {
    for (const key of ['load_if_needed', 'was_loaded', 'loaded_by_request']) delete base[key];
  }
  test(`${entry.name} accepts a valid receipt`, () => {
    assert.equal(parseWith({ ...base, ...entry.receipt }, request).status, 'ok');
  });
  test(`${entry.name} rejects one envelope or payload violation`, () => {
    assert.throws(() => parseWith({ ...base, ...entry.receipt, ...entry.violation }, request));
  });
  test(`${entry.name} summary keeps receiptPath and stays bounded`, () => {
    const text = summarize({ report: { ...base, ...entry.receipt }, receiptPath, elapsedMs: 1 }, entry.hint);
    const summary = JSON.parse(text);
    assert.equal(summary.receiptPath, receiptPath);
    assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES, `${entry.name} summary is ${Buffer.byteLength(text)} bytes`);
  });
}

test('static mesh payload is rejected by every other inspection view', () => {
  for (const entry of CASES.filter(value => value.name !== 'inspect/static_mesh')) {
    const request = entry.name === 'inspect/registry' ? { project, ...entry.input } : createRequest({ project, loadIfNeeded: true, ...entry.input });
    const base = { ...baseReceipt };
    if (entry.input.loadIfNeeded === false) {
      for (const key of ['load_if_needed', 'was_loaded', 'loaded_by_request']) delete base[key];
    }
    const valid = { ...base, ...entry.receipt };
    assert.doesNotThrow(() => parseWith(valid, request), entry.name);
    for (const static_mesh of [{ materials: [], section_info_map: [], render_data: { state: 'available', lods: [] } }, null]) {
      assert.throws(() => parseWith({ ...valid, static_mesh }, request), undefined, entry.name);
    }
  }
});

test('static mesh inspection rejects payloads from all other inspection views', () => {
  const entry = CASES.find(value => value.name === 'inspect/static_mesh');
  const request = entry.name === 'inspect/registry' ? { project, ...entry.input } : createRequest({ project, loadIfNeeded: true, ...entry.input });
  const valid = { ...baseReceipt, ...entry.receipt };
  assert.doesNotThrow(() => parseWith(valid, request));
  for (const [key, value] of Object.entries({
    graphs: [], generated_functions: [], defaults: {}, data: {}, material: {}, registry: {}, world: {}, niagara: {},
  })) {
    assert.throws(() => parseWith({ ...valid, [key]: value }, request), undefined, key);
  }
});

test('functions content plans the internal functions wire view', () => {
  assert.equal(contractFor('inspect', 'functions').legacy, true);
  assert.equal(PUBLIC_VIEWS.includes('functions'), false);
  assert.deepEqual([...PUBLIC_VIEWS].sort(), ['data', 'defaults', 'full', 'material', 'world']);
  assert.equal(planRead({ project, target: '/Game/A', content: 'blueprint.functions' }).request.view, 'functions');
  assert.doesNotThrow(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view: 'functions', loadIfNeeded: false }));
  assert.throws(() => parseReceipt('{}', undefined), /parseReceipt requires \{ request, requestId \}/);
});
