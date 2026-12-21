import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOfflineReceipt } from '../../tools/ue427/src/protocol.mjs';
import { HISTORICAL_BUILD_ID, VIEW_CONTRACTS, contractFor } from '../../tools/ue427/src/contract/wire.mjs';
import { BUILD_ID, makeReceipt, makeRequest, parseWith } from '../fixtures/support.mjs';

// Scoped reports must identify their view's declared coverage.

const scopedContracts = Object.entries(VIEW_CONTRACTS).filter(([, contract]) => contract.requiresScope);

test('every scoped view declares one unique exact scope; legacy views keep it optional', () => {
  const scopes = [];
  for (const [key, contract] of scopedContracts) {
    assert.equal(typeof contract.scope, 'string', `${key} declares a scope string`);
    assert.ok(contract.scope.trim().length > 0, `${key} scope is non-empty`);
    scopes.push(contract.scope);
  }
  assert.equal(new Set(scopes).size, scopes.length, 'contract scopes are unique');
  for (const legacy of ['inspect/full', 'inspect/functions']) {
    const contract = VIEW_CONTRACTS[legacy];
    assert.equal(contract.requiresScope, false, `${legacy} does not require a scope`);
    assert.equal(contract.scope, undefined, `${legacy} keeps no exact scope requirement`);
  }
});

// ---------------------------------------------------------------- live data
const dataRequest = makeRequest({ operation: 'inspect', asset: '/Game/Table', view: 'data', loadIfNeeded: true });
const dataReceipt = {
  ...makeReceipt({ asset: '/Game/Table', status: 'ok', view: 'data' }),
  report_version: 'ue427-data-report-v1', build_id: BUILD_ID,
  capabilities: ['data_assets_v1', 'load_if_needed_v1'], asset_kind: 'data_table',
  complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection',
  limitations: ['Explicit omissions'], load_if_needed: true, was_loaded: true, loaded_by_request: false,
  data: { row_struct: '/Script/Test.Row', schema: [], rows: [] },
};

test('data receipt with its own scope passes host validation', () => {
  assert.equal(parseWith(dataReceipt, dataRequest).asset_kind, 'data_table');
});

test('data receipt cannot claim another view scope', () => {
  const otherScopes = [
    contractFor('inspect', 'material').scope,
    contractFor('inspect', 'defaults').scope,
    contractFor('inspect', 'world').scope,
    contractFor('inspect', 'registry').scope,
    contractFor('inspect', 'static_mesh').scope,
    contractFor('inspect_niagara', 'full').scope,
    contractFor('discover_registry', 'full').scope,
    contractFor('cached_registry_subpaths', 'full').scope,
  ];
  for (const scope of otherScopes) {
    assert.notEqual(scope, dataReceipt.scope);
    assert.throws(
      () => parseWith({ ...dataReceipt, scope }, dataRequest),
      /Data receipt kind, structure, or bounded scope metadata invalid/,
      `data receipt accepted material-style scope ${scope}`,
    );
  }
  assert.throws(() => parseWith({ ...dataReceipt, scope: 'bounded' }, dataRequest), /Data receipt kind, structure, or bounded scope metadata invalid/);
  assert.throws(() => parseWith({ ...dataReceipt, scope: '' }, dataRequest), /Data receipt kind, structure, or bounded scope metadata invalid/);
});

// ------------------------------------------------------------ live material
const materialRequest = makeRequest({ operation: 'inspect', asset: '/Game/M', view: 'material', loadIfNeeded: true });
const materialReceipt = {
  ...makeReceipt({ asset: '/Game/M', status: 'ok', view: 'material' }),
  report_version: 'ue427-material-report-v1', build_id: BUILD_ID,
  capabilities: ['material_inspect_v1', 'load_if_needed_v1'], asset_kind: 'material',
  material: { properties: {}, expressions: [], inputs: [], truncated: true },
  complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides',
  limitations: ['Explicit omissions'], load_if_needed: true, was_loaded: true, loaded_by_request: false,
};

test('material receipt rejects the data scope and keeps its own', () => {
  assert.equal(parseWith(materialReceipt, materialRequest).asset_kind, 'material');
  assert.throws(
    () => parseWith({ ...materialReceipt, scope: contractFor('inspect', 'data').scope }, materialRequest),
    /Material receipt kind, structure, or bounded scope metadata invalid/,
  );
});

// -------------------------------------------------- legacy and offline shapes
test('legacy full and functions still accept an omitted or historical scope', () => {
  const fullRequest = makeRequest({ operation: 'inspect', asset: '/Game/BP_Test', view: 'full', loadIfNeeded: false });
  const full = makeReceipt({ asset: '/Game/BP_Test', status: 'ok', view: 'full', complete_for_scope: true });
  assert.equal(parseWith(full, fullRequest).view, 'full');
  assert.equal(parseWith({ ...full, scope: 'loaded-blueprint-generated-functions-and-selected-inherited-contracts' }, fullRequest).scope.length > 0, true);
  const functionsRequest = makeRequest({ operation: 'inspect', asset: '/Game/BP_Test', view: 'functions', loadIfNeeded: false });
  const functions = { ...makeReceipt({ asset: '/Game/BP_Test', status: 'ok', view: 'functions' }), complete_for_scope: true, generated_functions: [] };
  assert.equal(parseWith(functions, functionsRequest).view, 'functions');
});

test('historical offline evidence is held to the same exact scope', () => {
  // No historical bridge build in this repo is evidenced to have emitted a different
  // scope string for this view, so an unverified legacy wording is not an exemption.
  const offlineRequest = { operation: 'inspect', view: 'world', project: 'C:/Fixture/Fixture.uproject', session: 's', asset: '/Game/Test' };
  const offlineReceipt = {
    schema: 'ue427-editor-receipt-v1', request_id: 'fixture', status: 'ok',
    project: offlineRequest.project, session: 's', asset: '/Game/Test',
    build_id: HISTORICAL_BUILD_ID, view: 'world', report_version: 'ue427-world-report-v1',
    capabilities: ['editor_world_v1'], complete_for_scope: true,
    scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', limitations: ['Snapshot only'],
    world: { object_path: '/Game/Test.Test', package_name: '/Game/Test', levels: [] },
  };
  const expected = { request: offlineRequest, requestId: 'fixture', build: HISTORICAL_BUILD_ID };
  assert.equal(parseOfflineReceipt(JSON.stringify(offlineReceipt), expected).scope, contractFor('inspect', 'world').scope);
  for (const scope of ['legacy stored scope wording', contractFor('inspect', 'data').scope, '']) {
    assert.throws(() => parseOfflineReceipt(JSON.stringify({ ...offlineReceipt, scope }), expected), /World receipt structure or scope metadata invalid/);
  }
});
