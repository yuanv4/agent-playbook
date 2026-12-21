import { domainReport } from '../fixtures/support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { createRequest } from '../../tools/ue427/src/request.mjs';
import { createAutoMaintenance } from '../../tools/ue427/src/auto-maintenance.js';
import { MAX_MODEL_BYTES } from '../../tools/ue427/src/contract/wire.mjs';
import {
  BUILD_ID, CAPABILITIES, makeReceipt, makeRequest, mountFixture as mount, parseWith, project, tool,
} from '../fixtures/support.mjs';

// Per-view receipt and selector details. The generic envelope table lives in
// view-contract.test.mjs; this file keeps what is specific to defaults, data and
// material so a view change touches one detail file instead of three.

// ---------------------------------------------------------------- defaults
const defaultsRequest = makeRequest({ operation: 'inspect', asset: '/Game/BP_Test', view: 'defaults', loadIfNeeded: true, propertyNames: ['Mass'] });
const defaultsReceipt = {
  ...makeReceipt({ asset: '/Game/BP_Test', status: 'ok', view: 'defaults' }),
  build_id: BUILD_ID, capabilities: ['blueprint_defaults_v1', 'load_if_needed_v1'],
  complete_for_scope: true, scope: 'existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records', limitations: ['Not runtime instances'],
  defaults: {}, requested_property_names: ['Mass'], unmatched_property_names: [],
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
};
const parseDefaults = (patch = {}) => parseWith({ ...defaultsReceipt, ...patch }, defaultsRequest);

test('defaults accepts scoped success and native errors', () => {
  assert.equal(parseDefaults().view, 'defaults');
  assert.equal(parseDefaults({ status: 'unsupported', defaults: undefined }).status, 'unsupported');
});
for (const patch of [{ build_id: 'old' }, { capabilities: ['load_if_needed_v1'] }, { view: 'full' }, { defaults: [] }, { defaults: null }, { complete_for_scope: false }, { scope: '' }, { limitations: [] }, { limitations: [''] }, { session: undefined }, { asset: undefined }, { was_loaded: undefined }, { graphs: [] }, { requested_property_names: ['Other'] }, { unmatched_property_names: ['Other'] }, { unmatched_property_names: ['Mass', 'Mass'] }]) {
  test(`defaults rejects ${JSON.stringify(patch)}`, () => assert.throws(() => parseDefaults(patch)));
}
test('defaults separates unexamined filters from unmatched', () => {
  const receipt = { ...defaultsReceipt, unexamined_property_names: ['Mass'] };
  assert.deepEqual(parseWith(receipt, defaultsRequest).unexamined_property_names, ['Mass']);
  for (const names of [['Other'], ['Mass', 'Mass']]) assert.throws(() => parseWith({ ...receipt, unexamined_property_names: names }, defaultsRequest));
  assert.throws(() => parseWith({ ...receipt, unmatched_property_names: ['Mass'] }, defaultsRequest));
});
test('defaults loaded-only remains strict', () => {
  const loadedOnly = makeRequest({ operation: 'inspect', asset: '/Game/BP_Test', view: 'defaults', loadIfNeeded: false, propertyNames: ['Mass'] });
  assert.doesNotThrow(() => parseWith({ ...defaultsReceipt, load_if_needed: false }, loadedOnly));
  assert.throws(() => parseWith({ ...defaultsReceipt, load_if_needed: false, was_loaded: undefined }, loadedOnly));
});
test('defaults property selectors validate before side effects', () => {
  const base = { project, operation: 'inspect', asset: '/Game/A', view: 'defaults', loadIfNeeded: true };
  for (const names of [null, [], [''], ['A', 'a'], [' x'], ['x'.repeat(129)], [2], new Array(1), Array(129).fill('A')]) assert.throws(() => createRequest({ ...base, propertyNames: names }));
  for (const [op, view, members, names] of [['inspect', 'defaults', ['A'], undefined], ['inspect', 'full', undefined, ['A']], ['inspect', 'functions', undefined, ['A']], ['status', 'full', undefined, ['A']], ['inspect_niagara', 'full', undefined, ['A']]]) assert.throws(() => createRequest({ project, operation: op, asset: '/Game/A', view, loadIfNeeded: true, memberNames: members, propertyNames: names }));
  assert.doesNotThrow(() => createRequest({ ...base, propertyNames: ['Mass'] }));
});
test('defaults presentation summary remains bounded independently of full receipt size', () => {
  const summary = JSON.parse(summarize({ report: { ...defaultsReceipt, defaults: { huge: '界'.repeat(20000) } }, receiptPath: 'r', elapsedMs: 0 }));
  assert.equal(summary.defaults.omitted, true);
  assert.deepEqual(summary.limitations, defaultsReceipt.limitations);
  assert.deepEqual(summary.requested_property_names, ['Mass']);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= MAX_MODEL_BYTES);
});
test('defaults parser retains receipt values beyond the former four MiB transport cap', () => {
  const value = '界'.repeat(1500000);
  assert.equal(parseWith({ ...defaultsReceipt, defaults: { value } }, defaultsRequest).defaults.value, value);
});

// -------------------------------------------------------------------- data
const dataRequest = makeRequest({ operation: 'inspect', asset: '/Game/Table', view: 'data', loadIfNeeded: true, propertyNames: ['Mass'], rowNames: ['First', 'Missing'] });
const dataReceipt = {
  ...makeReceipt({ asset: '/Game/Table', status: 'ok', view: 'data' }),
  report_version: 'ue427-data-report-v1', build_id: BUILD_ID, capabilities: ['data_assets_v1', 'load_if_needed_v1'],
  asset_kind: 'data_table', data: { row_struct: '/Script/Test.Row', schema: [], rows: [] },
  complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection', limitations: ['Explicit omissions'],
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
  requested_property_names: ['Mass'], unmatched_property_names: [],
  requested_row_names: ['First', 'Missing'], unmatched_row_names: ['Missing'],
};
const parseData = (patch = {}, target = dataRequest) => parseWith({ ...dataReceipt, ...patch }, target);

test('data reports accept table and asset with matching filters; errors survive', () => {
  assert.equal(parseData().asset_kind, 'data_table');
  const asset = { ...dataReceipt, asset_kind: 'data_asset', data: { schema: [], properties: [] } };
  delete asset.requested_row_names; delete asset.unmatched_row_names;
  const assetRequest = makeRequest({ operation: 'inspect', asset: '/Game/Table', view: 'data', loadIfNeeded: true, propertyNames: ['Mass'] });
  assert.equal(parseWith(asset, assetRequest).asset_kind, 'data_asset');
  assert.throws(() => parseWith({ ...asset, requested_row_names: dataRequest.rowNames, unmatched_row_names: [] }, dataRequest));
  assert.equal(parseData({ status: 'unsupported', data: undefined }).status, 'unsupported');
});
for (const patch of [
  { report_version: 'old' }, { build_id: 'old' }, { capabilities: ['load_if_needed_v1'] }, { capabilities: ['data_assets_v1'] }, { asset_kind: 'blueprint' }, { data: null }, { data: [] }, { view: 'full' }, { scope: '' }, { limitations: [] }, { complete_for_scope: false }, { asset: '' }, { session: '' }, { was_loaded: undefined }, { was_loaded: true, loaded_by_request: true }, { load_if_needed: false },
  { data: { row_struct: '', schema: [], rows: [] } }, { data: { row_struct: 'x', schema: {}, rows: [] } }, { data: { row_struct: 'x', schema: [], rows: {} } }, { data: { row_struct: 'x', schema: [], rows: [], properties: [] } }, { asset_kind: 'data_asset', data: { properties: [], rows: [] } }, { graphs: [] },
  { requested_property_names: ['Other'] }, { unmatched_property_names: ['Other'] }, { unmatched_property_names: ['Mass', 'Mass'] }, { requested_row_names: ['First'] }, { unmatched_row_names: ['Other'] }, { unmatched_row_names: ['First', 'First'] }, { unmatched_row_names: null }, { unexamined_row_names: ['Other'] }, { unexamined_row_names: ['Missing'] }, { unexamined_row_names: ['First', 'First'] }, { unexamined_property_names: ['Other'] }, { unexamined_row_names: null },
]) test(`data rejects ${JSON.stringify(patch)}`, () => assert.throws(() => parseData(patch)));
test('data rejects unexpected filter echoes', () => {
  assert.throws(() => parseData({}, makeRequest({ operation: 'inspect', asset: '/Game/Table', view: 'data', loadIfNeeded: true, propertyNames: ['Mass'] })));
});
test('data selectors validate bounds and scope', () => {
  for (const n of [null, [], [''], ['A', 'a'], [' x'], ['x\u007f'], ['x'.repeat(129)], [2], new Array(1), Array(129).fill('a')]) {
    assert.throws(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view: 'data', loadIfNeeded: true, propertyNames: n }));
    assert.throws(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view: 'data', loadIfNeeded: true, rowNames: n }));
  }
  for (const view of ['full', 'functions', 'defaults']) assert.throws(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view, loadIfNeeded: true, rowNames: ['row'] }));
  assert.throws(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view: 'data', loadIfNeeded: true, memberNames: ['F'] }));
  assert.throws(() => createRequest({ project, operation: 'inspect_niagara', asset: '/Game/A', view: 'data', loadIfNeeded: true }));
  assert.doesNotThrow(() => createRequest({ project, operation: 'inspect', asset: '/Game/A', view: 'data', loadIfNeeded: true, propertyNames: ['Mass'], rowNames: ['row'] }));
});
test('data bounded summary preserves filters and omission', () => {
  const report = { ...dataReceipt, unexamined_property_names: [], unexamined_row_names: ['First'], data: { rows: ['界'.repeat(20000)] } };
  const text = summarize({ report, receiptPath: 'receipt', elapsedMs: 1 });
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
  assert.equal(summary.receiptPath, 'receipt');
  assert.equal(summary.data.omitted, true);
  for (const key of ['requested_property_names', 'unmatched_property_names', 'unexamined_property_names', 'requested_row_names', 'unmatched_row_names', 'unexamined_row_names']) assert.deepEqual(summary[key], report[key]);
});

// ---------------------------------------------------------------- material
const materialRequest = makeRequest({ operation: 'inspect', asset: '/Game/M', view: 'material', loadIfNeeded: true });
const materialReceipt = {
  ...makeReceipt({ asset: '/Game/M', status: 'ok', view: 'material' }),
  report_version: 'ue427-material-report-v1', build_id: BUILD_ID, capabilities: ['material_inspect_v1', 'load_if_needed_v1'],
  asset_kind: 'material', material: { properties: {}, expressions: [], inputs: [], truncated: true },
  complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides', limitations: ['Explicit omissions'],
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
};
const parseMaterial = (patch = {}, target = materialRequest) => parseWith({ ...materialReceipt, ...patch }, target);
const materialInstance = { parent: '', local_overrides: {}, base_property_overrides: {}, truncated: true };

test('both material kinds preserve native truncation and errors', () => {
  assert.equal(parseMaterial().material.truncated, true);
  assert.equal(parseMaterial({ complete_for_scope: false }).complete_for_scope, false);
  assert.equal(parseMaterial({ asset_kind: 'material_instance', material: materialInstance }).material.parent, '');
  assert.equal(parseMaterial({ status: 'unsupported', material: undefined }).status, 'unsupported');
});
for (const patch of [
  { report_version: 'old' }, { build_id: 'old' }, { capabilities: ['load_if_needed_v1'] }, { capabilities: ['material_inspect_v1'] }, { asset_kind: 'data_asset' }, { material: null }, { material: [] }, { view: 'data' }, { scope: ' ' }, { limitations: [] }, { limitations: [''] }, { complete_for_scope: 'false' }, { complete_for_scope: undefined }, { asset: '' }, { session: '' }, { was_loaded: undefined }, { was_loaded: true, loaded_by_request: true }, { load_if_needed: false }, { data: {} }, { requested_member_names: [] }, { requested_property_names: [] }, { requested_row_names: [] },
  { material: { properties: [], expressions: [], inputs: [] } }, { material: { properties: {}, expressions: {}, inputs: [] } }, { material: { properties: {}, expressions: [], inputs: {} } }, { material: { ...materialReceipt.material, parent: '' } }, { material: { ...materialReceipt.material, local_overrides: {} } }, { material: { ...materialReceipt.material, base_property_overrides: {} } },
  { asset_kind: 'material_instance', material: { ...materialInstance, parent: null } }, { asset_kind: 'material_instance', material: { ...materialInstance, local_overrides: [] } }, { asset_kind: 'material_instance', material: { ...materialInstance, base_property_overrides: null } }, { asset_kind: 'material_instance', material: { ...materialInstance, properties: {} } }, { asset_kind: 'material_instance', material: { ...materialInstance, expressions: [] } }, { asset_kind: 'material_instance', material: { ...materialInstance, inputs: [] } },
]) test(`material rejects ${JSON.stringify(patch)}`, () => assert.throws(() => parseMaterial(patch)));
test('material rejects every filter before mailbox activity', () => {
  for (const filter of [{ memberNames: ['F'] }, { propertyNames: ['P'] }, { rowNames: ['R'] }]) {
    assert.throws(() => createRequest({ project, operation: 'inspect', asset: '/Game/M', view: 'material', loadIfNeeded: true, ...filter }));
  }
  for (const echo of [{ requested_member_names: [] }, { requested_property_names: [] }, { requested_row_names: [] }]) assert.throws(() => parseMaterial(echo));
  assert.doesNotThrow(() => createRequest({ project, operation: 'inspect', asset: '/Game/M', view: 'material', loadIfNeeded: true }));
});
test('large material summary points to the complete receipt', () => {
  const report = { ...materialReceipt, material: { ...materialReceipt.material, expressions: ['界'.repeat(20000)] } };
  const text = summarize({ report, receiptPath: 'receipt', elapsedMs: 1 });
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
  assert.equal(summary.receiptPath, 'receipt');
  assert.equal(summary.material.omitted, true);
  assert.equal(report.material.truncated, true);
});

// ------------------------------------------- shared gate and tool routing
// One row per view instead of one near-identical test file per view.
const VIEW_SPECS = [
  { view: 'defaults', capability: 'blueprint_defaults_v1', props: ['Mass'], rows: undefined },
  { view: 'data', capability: 'data_assets_v1', props: ['Mass'], rows: ['First'] },
  { view: 'material', capability: 'material_inspect_v1', props: undefined, rows: undefined },
];
const manager = (calls) => async ({ action }) => {
  calls.push(action);
  return { outcome: action === 'check' ? 'checked' : 'prepared', installed: 'cache_verified', pluginEnabled: true, editorCount: 1 };
};
const handshake = (extra = []) => ({ report: { status: 'ready', session: 's', build_id: BUILD_ID, capabilities: [...CAPABILITIES, ...extra] }, receiptPath: 'r', elapsedMs: 0 });

for (const spec of VIEW_SPECS) test(`capability gate and filter snapshot: ${spec.view}`, async () => {
  for (const enabled of [true, false]) {
    const calls = [];
    const props = spec.props === undefined ? undefined : [...spec.props];
    const rows = spec.rows === undefined ? undefined : [...spec.rows];
    const request = makeRequest({ operation: 'inspect', asset: '/Game/A', view: spec.view, ...(props ? { propertyNames: props } : {}), ...(rows ? { rowNames: rows } : {}) });
    props?.push('Late'); rows?.push('Late');
    const run = createAutoMaintenance({
      manageBridge: manager(calls),
      editorRequest: async (value) => {
        calls.push(value);
        return handshake(enabled ? [spec.capability] : []);
      },
    });
    const result = await run(request);
    if (!enabled) {
      assert.equal(result.report.maintenance.reason, 'explicit_maintenance_required');
      assert.deepEqual(calls.map(call => call.operation ?? call), ['check', 'status']);
      continue;
    }
    assert.equal(calls[1].operation, 'status');
    assert.equal(calls[2].operation, 'inspect');
    assert.equal(calls[2].view, spec.view);
    assert.equal(calls[2].session, 's');
    if (props) assert.deepEqual(calls[2].propertyNames, ['Mass']);
    if (rows) assert.deepEqual(calls[2].rowNames, ['First']);
  }
});

for (const spec of VIEW_SPECS) test(`tool routes ${spec.view} through inspect and snapshots filters before approval`, async () => {
  const props = spec.props === undefined ? undefined : [...spec.props];
  const rows = spec.rows === undefined ? undefined : [...spec.rows];
  let last;
  const mounted = mount(() => {
    props?.push('Late'); rows?.push('Late');
    return 'allowed-once';
  }, {
    manageBridge: manager([]),
    editorRequest: async (value) => {
      last = value;
      return value.operation === 'status' ? handshake([spec.capability]) : { report: domainReport(value), receiptPath: 'receipt' };
    },
  });
  assert.ok(mounted.definitions.some((definition) => definition.name === 'ue427_read'));
  const inspect = tool(mounted, 'ue427_read');
  const content = ({ defaults: 'blueprint.defaults', data: 'data.rows', material: 'material.graph' })[spec.view];
  assert.ok(inspect.parameters.properties.content.enum.includes(content));
  await inspect.execute({ project, target: '/Game/A', content, ...(props ? { fields: props } : {}), ...(rows ? { rows } : {}) }, { agent: { id: 'test' } });
  assert.equal(last.operation, 'query');
  assert.equal(last.parameters.operation, 'inspect');
  assert.equal(last.view, 'query');
  assert.equal(last.parameters.view, spec.view);
  if (props) assert.deepEqual(last.parameters.propertyNames, ['Mass']);
  if (rows) assert.deepEqual(last.parameters.rowNames, ['First']);
});

test('denied mailbox approval prevents preflight for every read view', async () => {
  for (const spec of VIEW_SPECS) {
    let touched = false;
    const mounted = mount('rejected', { manageBridge: async () => { touched = true; return { outcome: 'checked' }; } });
    const content = ({ defaults: 'blueprint.defaults', data: 'data.rows', material: 'material.graph' })[spec.view];
    assert.equal((await tool(mounted, 'ue427_read').execute({ project, target: '/Game/M', content }, { agent: { id: 'test' } })).error.code, 'approval_denied');
    assert.equal(touched, false);
  }
});
