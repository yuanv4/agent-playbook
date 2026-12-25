import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt, parseOfflineReceipt, readOfflineObservation } from '../../src/protocol.mjs';
import { BUILD_ID, PREVIOUS_READ_BUILD_ID, BASE_CAPABILITIES } from '../../src/contract/wire.mjs';
import { isCompatibleBridge } from '../../src/bridge-compatibility.js';
import { full } from '../fixtures/receipts.mjs';

// --- offline-history-protocol.test.mjs ---
{
const old = 'UE427EditorBridge-0.10.0-world-lifecycle-guard-v1';
const current = BUILD_ID;
const formerCurrent = 'UE427EditorBridge-0.10.0-widget-stored-visibility-v1';
const unverifiedCandidate = 'UE427EditorBridge-0.10.0-registry-sync-guard-v1';
const dataBuild = 'UE427EditorBridge-0.10.0-world-static-mesh-v1';
const request = { operation: 'inspect', view: 'full', project: 'C:/Test.uproject', session: 'session', asset: '/Game/Test' };
const expected = (r, build) => ({ request, requestId: 'id', build, ...r });
const full = build_id => ({ schema: 'ue427-editor-receipt-v1', request_id: 'id', project: request.project, session: request.session, asset: request.asset, status: 'ok', build_id, capabilities: ['blueprint_graph_node_slots_v1'], graphs: [{ node_slot_count: 0, null_node_count: 0, nodes: [] }] });
const parse = (receipt, opts) => parseOfflineReceipt(JSON.stringify(receipt), opts);

test('offline accepts explicit current and supported historical builds without rewriting receipts', () => {
  assert.equal(BUILD_ID, current);
  for (const build of [old, current]) {
    const receipt = full(build);
    assert.deepEqual(parse(receipt, expected({}, build)), receipt);
    if (build !== current) assert.throws(() => parseReceipt(JSON.stringify(receipt), expected({}, build)));
    else assert.deepEqual(parseReceipt(JSON.stringify(receipt), expected({}, old)), receipt);
    assert.throws(() => parse(receipt, expected({}, build === old ? current : old)));
    assert.throws(() => parse(receipt, expected({}, 'unknown')));
  }
  assert.throws(() => parse(full('unknown'), expected({}, 'unknown')));
  assert.throws(() => parse(full(formerCurrent), expected({}, formerCurrent)));
});

test('unverified registry-sync candidate is neither live-compatible nor accepted offline', () => {
  const receipt = full(unverifiedCandidate);
  assert.throws(() => parse(receipt, expected({}, unverifiedCandidate)));
  assert.throws(() => parseReceipt(JSON.stringify(receipt), expected({}, unverifiedCandidate)));
  assert.equal(isCompatibleBridge({ status: 'ready', build_id: unverifiedCandidate, capabilities: BASE_CAPABILITIES }), false);
});

test('live legacy full and functions may omit build but reject any wrong build', () => {
  for (const view of ['full', 'functions']) {
    const req = { ...request, view };
    const receipt = { ...full(current), view };
    delete receipt.build_id;
    delete receipt.capabilities;
    delete receipt.graphs;
    if (view === 'functions') Object.assign(receipt, { complete_for_scope: true, generated_functions: [] });
    assert.deepEqual(parseReceipt(JSON.stringify(receipt), { request: req, requestId: 'id' }), receipt);
    for (const build_id of [old, 'unknown', null]) {
      assert.throws(() => parseReceipt(JSON.stringify({ ...receipt, build_id }), { request: req, requestId: 'id' }));
    }
    assert.throws(() => parse(receipt, expected({ request: req }, old)));
  }
});

test('offline binds request identity and validates advertised capabilities', () => {
  const receipt = full(old);
  for (const change of [
    r => { r.request_id = 'other'; }, r => { r.project = 'C:/other'; },
    r => { r.session = 'other'; }, r => { r.asset = '/Game/Other'; },
    r => { r.schema = 'other'; }, r => { r.capabilities = null; },
    r => { r.capabilities = ['blueprint_graph_node_slots_v1', 2]; },
    r => { r.graphs[0].node_slot_count = 2; },
  ]) {
    const invalid = structuredClone(receipt); change(invalid);
    assert.throws(() => parse(invalid, expected({}, old)));
  }
  for (const key of ['project', 'session', 'asset']) {
    const missing = { ...request }; delete missing[key];
    assert.throws(() => parse(receipt, expected({ request: missing }, old)));
  }
  for (const complete_for_scope of [null, 'false', 0, {}, []]) {
    assert.throws(() => parse({ ...receipt, complete_for_scope }, expected({}, old)));
  }
  for (const complete_for_scope of [true, false]) {
    assert.equal(parse({ ...receipt, complete_for_scope }, expected({}, old)).complete_for_scope, complete_for_scope);
  }
  assert.throws(() => parse(receipt, expected({ requestId: '' }, old)));
  assert.throws(() => parse({ ...receipt, project: 'C:/Other.uproject' }, expected({ project: 'C:/Other.uproject' }, old)));
  assert.deepEqual(parse(receipt, expected({ project: 'C:/Other.uproject' }, old)), receipt);
});

test('offline rejects status, edit, and non-inspection operations', () => {
  for (const operation of ['status', 'blueprint_batch', 'data_batch', 'edit_blueprint', 'edit_data_table', 'discover_registry', 'cached_registry_subpaths']) {
    assert.throws(() => parse(full(old), expected({ request: { ...request, operation } }, old)));
  }
});

test('world and registry historical receipts retain their scoped contract', () => {
  for (const view of ['world', 'registry']) {
    // The historical build is pinned to the scope its view contract declares today;
    // this repo has no evidence the historical native build emitted a different one.
    const scope = view === 'world'
      ? 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms'
      : 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers';
    const scoped = { ...full(old), view, capabilities: [view === 'world' ? 'editor_world_v1' : 'asset_registry_v1'], report_version: `ue427-${view}-report-v1`, scope, limitations: ['limitation'], complete_for_scope: true };
    delete scoped.graphs;
    if (view === 'world') scoped.world = { object_path: '/Game/Test.Test', package_name: '/Game/Test', levels: [] };
    else scoped.registry = { is_loading_assets: false, dependencies_available: true, referencers_available: true, assets: [{ object_path: '/Game/Test.Test', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Test', asset_class: 'Blueprint' }], dependencies: [], referencers: [] };
    const opts = expected({ request: { ...request, view } }, old);
    assert.deepEqual(parse(scoped, opts), scoped);
    assert.throws(() => parse({ ...scoped, capabilities: [null] }, opts));
    const incomplete = { ...scoped, complete_for_scope: false };
    assert.deepEqual(parse(incomplete, opts), incomplete);
    assert.throws(() => parse({ ...incomplete, [view]: null }, opts));
    assert.throws(() => parse({ ...incomplete, complete_for_scope: 'false' }, opts));
    assert.throws(() => parseReceipt(JSON.stringify({ ...incomplete, build_id: current }), opts));
    assert.throws(() => parse({ ...scoped, report_version: 'other' }, opts));
  }
});

test('static-mesh historical build is offline data-only and keeps existing validation', () => {
  const req = { ...request, view: 'data', propertyNames: ['Mass'], rowNames: ['Row'], loadIfNeeded: false };
  const receipt = {
    ...full(dataBuild), view: 'data', report_version: 'ue427-data-report-v1',
    capabilities: ['data_assets_v1', 'load_if_needed_v1'], asset_kind: 'data_table',
    scope: 'data-asset-instance-or-ordinary-data-table-reflection', limitations: ['Explicit omissions'], complete_for_scope: true,
    data: { row_struct: '/Game/Row.Row', schema: [{ name: 'Mass' }], rows: [] },
    requested_property_names: ['Mass'], unmatched_property_names: [],
    requested_row_names: ['Row'], unmatched_row_names: [],
    load_if_needed: false, was_loaded: true, loaded_by_request: false,
  };
  delete receipt.graphs;
  const opts = expected({ request: req }, dataBuild);
  assert.deepEqual(parse(receipt, opts), receipt);
  for (const change of [
    r => { r.schema = 'wrong'; }, r => { r.request_id = 'wrong'; },
    r => { r.project = 'wrong'; }, r => { r.session = 'wrong'; }, r => { r.asset = '/Game/Wrong'; },
    r => { r.build_id += '-wrong'; }, r => { r.status = 'error'; }, r => { r.view = 'full'; },
    r => { r.report_version = 'wrong'; }, r => { r.capabilities = ['data_assets_v1']; },
    r => { r.complete_for_scope = false; }, r => { r.data.rows = null; },
    r => { r.requested_property_names = []; }, r => { r.unmatched_row_names = ['Other']; },
    r => { r.load_if_needed = true; }, r => { r.was_loaded = false; },
    r => { delete r.loaded_by_request; },
  ]) {
    const invalid = structuredClone(receipt); change(invalid);
    assert.throws(() => parse(invalid, opts));
  }
  for (const build of [old, current, dataBuild + '-wrong']) {
    assert.throws(() => parse(receipt, expected({ request: req }, build)));
  }
  for (const view of [undefined, 'full', 'functions', 'defaults', 'material', 'static_mesh', 'world', 'registry', 'unknown']) {
    assert.throws(() => parse({ ...receipt, view }, expected({ request: { ...req, view } }, dataBuild)));
  }
  for (const operation of ['inspect_niagara', 'status', 'blueprint_batch', 'data_batch', 'edit_blueprint', 'edit_data_table', 'discover_registry', 'cached_registry_subpaths']) {
    assert.throws(() => parse(receipt, expected({ request: { ...req, operation } }, dataBuild)));
  }
  assert.throws(() => parseReceipt(JSON.stringify(receipt), opts));
  const live = { status: 'ready', build_id: dataBuild, capabilities: [...BASE_CAPABILITIES, 'data_assets_v1'] };
  assert.equal(isCompatibleBridge(live, 'inspect', 'data'), false);
  assert.equal(isCompatibleBridge({ ...live, build_id: current }, 'inspect', 'data'), true);
  for (const build of [old, current]) {
    const prior = { ...receipt, build_id: build };
    assert.deepEqual(parse(prior, expected({ request: req }, build)), prior);
  }
  const assetReq = { ...req }; delete assetReq.rowNames;
  const asset = { ...receipt, asset_kind: 'data_asset', data: { schema: [], properties: [] } };
  delete asset.requested_row_names; delete asset.unmatched_row_names;
  for (const build of [old, current]) {
    const prior = { ...asset, build_id: build };
    assert.deepEqual(parse(prior, expected({ request: assetReq }, build)), prior);
  }
  assert.throws(() => parse(asset, expected({ request: assetReq }, dataBuild)));
  for (const kind of [undefined, 'unknown']) {
    assert.throws(() => parse({ ...receipt, asset_kind: kind }, opts));
  }
});

test('offline snapshots expected and nested request without invoking accessors', () => {
  let calls = 0;
  for (const key of ['request', 'requestId', 'build']) {
    const opts = expected({}, dataBuild);
    Object.defineProperty(opts, key, { enumerable: true, get() { calls++; return key === 'request' ? { ...request, view: 'data' } : 'id'; } });
    assert.throws(() => parse(full(dataBuild), opts), TypeError);
  }
  for (const key of ['operation', 'view', 'project', 'session', 'asset', 'propertyNames']) {
    const req = { ...request, view: 'data' };
    Object.defineProperty(req, key, { enumerable: true, get() { calls++; return key === 'view' ? (calls === 1 ? 'data' : 'full') : 'x'; } });
    assert.throws(() => parse(full(dataBuild), expected({ request: req }, dataBuild)), TypeError);
  }
  const names = ['Mass'];
  Object.defineProperty(names, '0', { enumerable: true, get() { calls++; return 'Mass'; } });
  assert.throws(() => parse(full(dataBuild), expected({ request: { ...request, view: 'data', propertyNames: names } }, dataBuild)), TypeError);
  assert.equal(calls, 0);
});

test('offline snapshot rejects ordinary cycles and excessive depth but accepts shared subgraphs', () => {
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => parse(full(old), expected({ extra: cyclic }, old)), TypeError);
  const deep = { next: { next: { next: { next: { next: { next: {} } } } } } };
  assert.throws(() => parse(full(old), expected({ extra: deep }, old)), TypeError);
  const shared = { label: 'shared' };
  const opts = expected({ extra: { first: shared, second: shared } }, old);
  assert.deepEqual(parse(full(old), opts), full(old));
});

test('Niagara historical receipt validates selectors and loading contract', () => {
  const req = { ...request, operation: 'inspect_niagara', loadIfNeeded: false };
  const receipt = { ...full(old), view: 'full', report_version: 'ue427-niagara-report-v2', capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'], scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['limitation'], complete_for_scope: true, asset_kind: 'niagara_system', niagara: {}, requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [], load_if_needed: false, was_loaded: true, loaded_by_request: false };
  delete receipt.graphs;
  const opts = expected({ request: req }, old);
  assert.deepEqual(parse(receipt, opts), receipt);
  assert.throws(() => parse({ ...receipt, requested_sections: [] }, opts));
  assert.throws(() => parse({ ...receipt, capabilities: ['niagara_selective_v1', null] }, opts));
});
}

// --- offline-observation-security.test.mjs ---
{
const expected = r => ({ request: { operation: 'inspect', view: 'full', project: r.project, session: r.session, asset: r.asset }, requestId: r.request_id, build: r.build_id });

test('offline validation does not trust callback mutation or behavioral expected values', () => {
  const invalid = { ...full, schema: 'invalid' };
  assert.throws(() => readOfflineObservation(JSON.stringify(invalid), r => {
    r.schema = 'ue427-editor-receipt-v1';
    return expected(r);
  }), /receipt schema\/request mismatch/);
  let invoked = false;
  assert.throws(() => readOfflineObservation(JSON.stringify(full), r => {
    const result = expected(r);
    Object.defineProperty(result, 'requestId', { enumerable: true, get() { invoked = true; return r.request_id; } });
    return result;
  }), TypeError);
  assert.equal(invoked, false);
  assert.deepEqual(readOfflineObservation(JSON.stringify(full), expected), full);
});
}
