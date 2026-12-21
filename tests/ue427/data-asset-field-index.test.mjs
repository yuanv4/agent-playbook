import test from 'node:test';
import assert from 'node:assert/strict';
import { indexDataAssetFields } from '../../tools/ue427/src/reading/recipes/offline/data-asset-field-index.mjs';
import { dataAsset, dataTable } from '../fixtures/receipts.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID, HISTORICAL_DATA_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../tools/ue427/src/offline-trust.mjs';
import { parseOfflineReceipt } from '../../tools/ue427/src/protocol.mjs';

const fixture = () => structuredClone(dataAsset);
const run = (r, overrides = {}) => indexDataAssetFields({ text: JSON.stringify(r), project: r.project, session: r.session, asset: r.asset, build: r.build_id, requestId: r.request_id, maxInputBytes: 100000, maxFields: 10, ...overrides });
const statuses = r => run(r).fields.map(f => f.status);

test('current and lifecycle builds yield receipt-local matches without values or GUIDs', () => {
  for (const build of [BUILD_ID, HISTORICAL_BUILD_ID]) {
    const r = fixture(); r.build_id = build; r.data.properties[0].value = { nested: { omitted: 'secret' } };
    const result = run(r);
    assert.deepEqual(result.fields, [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'observed_name_match' }]);
    assert.ok(!JSON.stringify(result).includes('secret'));
    assert.ok(!JSON.stringify(result).toLowerCase().includes('guid'));
    assert.ok(result.limitations.includes(OFFLINE_TRUST_LIMITATION));
    assert.ok(result.limitations.some(x => x.includes('does not prove the original request')));
    assert.ok(result.limitations.some(x => x.includes('nested omitted markers are not validated')));
  }
});

test('unfiltered and filtered scopes require exact matching throughout', () => {
  const full = fixture(); delete full.requested_property_names; delete full.unmatched_property_names; delete full.unexamined_property_names;
  full.data.schema.push({ name: 'Count', type: 'IntProperty', array_dim: 2 });
  full.data.properties.push({ name: 'Count', value: 1 });
  assert.deepEqual(statuses(full), ['observed_name_match', 'observed_name_match']);
  const mutations = [
    [r => { r.data.schema[0].name = 'speed'; }, ['speed', 'Speed']],
    [r => { r.data.properties[0].name = 'speed'; }, ['Speed', 'speed']],
    ...[
    r => { r.data.properties = []; },
    r => { r.data.schema = []; },
    r => { r.data.schema.push({ ...r.data.schema[0] }); },
    r => { r.data.schema[0].name = 'None'; r.data.properties[0].name = 'None'; r.requested_property_names = ['None']; },
    r => { r.data.schema[0].type = ''; },
    r => { r.data.schema[0].type = '类型'; },
    r => { r.data.schema[0].array_dim = 0; },
    r => { delete r.data.properties[0].value; },
    r => { r.data.properties[0].extra = 1; },
    r => { r.data.properties[0].value = { omitted: 'unsupported' }; },
    r => { r.data.schema_complete = false; },
    r => { r.data.budget_exhausted = true; },
    r => { r.unmatched_property_names = ['Speed']; },
    r => { r.unexamined_property_names = ['Speed']; },
    r => { delete r.unexamined_property_names; },
    r => { r.requested_property_names = ['speed']; },
    ].map((mutate, i) => [mutate, i === 3 ? ['None'] : ['Speed']]),
    [r => { r.data.properties.push({ name: 'speed', value: 1 }); }, ['Speed', 'speed']],
  ];
  for (const [mutate, names] of mutations) {
    const r = fixture(); mutate(r);
    assert.deepEqual(run(r).fields.map(({ name, status }) => ({ name, status })), names.map(name => ({ name, status: 'unknown' })));
  }
  const bounded = run(full, { maxFields: 1 });
  assert.deepEqual(bounded.fields, [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'observed_name_match' }]);
  assert.equal(bounded.truncated, true);
});

test('filter, completeness and budget combinations have explicit outcomes', async t => {
  const matched = [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'observed_name_match' }];
  const unknown = [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'unknown' }];
  const cases = [
    { name: 'filtered complete', fields: matched },
    { name: 'filtered incomplete schema', mutate: r => { r.data.schema_complete = false; }, fields: unknown },
    { name: 'filtered exhausted budget', mutate: r => { r.data.budget_exhausted = true; }, fields: unknown },
    { name: 'filtered incomplete scope', mutate: r => { r.complete_for_scope = false; }, error: Error },
    { name: 'filtered missing unmatched', mutate: r => { delete r.unmatched_property_names; }, error: Error },
    { name: 'filtered missing unexamined', mutate: r => { delete r.unexamined_property_names; }, fields: unknown },
    { name: 'filtered contradictory unmatched', mutate: r => { r.unmatched_property_names = ['Speed']; }, fields: unknown },
    { name: 'filtered contradictory unexamined', mutate: r => { r.unexamined_property_names = ['Speed']; }, fields: unknown },
    { name: 'filtered overlapping omissions', mutate: r => { r.unmatched_property_names = ['Speed']; r.unexamined_property_names = ['Speed']; }, error: Error },
    { name: 'filtered omissions outside request', mutate: r => { r.unmatched_property_names = ['Other']; }, error: Error },
    { name: 'filtered empty requested list', mutate: r => { r.requested_property_names = []; }, fields: unknown },
    { name: 'filtered empty schema and properties', mutate: r => { r.data.schema = []; r.data.properties = []; }, fields: [] },
    { name: 'unfiltered complete', unfiltered: true, fields: matched },
    { name: 'unfiltered incomplete schema', unfiltered: true, mutate: r => { r.data.schema_complete = false; }, fields: unknown },
    { name: 'unfiltered exhausted budget', unfiltered: true, mutate: r => { r.data.budget_exhausted = true; }, fields: unknown },
    { name: 'unfiltered incomplete scope', unfiltered: true, mutate: r => { r.complete_for_scope = false; }, error: Error },
    { name: 'unfiltered stray unmatched', unfiltered: true, mutate: r => { r.unmatched_property_names = []; }, error: Error },
    { name: 'unfiltered stray unexamined', unfiltered: true, mutate: r => { r.unexamined_property_names = []; }, error: Error },
    { name: 'unfiltered empty schema and properties', unfiltered: true, mutate: r => { r.data.schema = []; r.data.properties = []; }, fields: [] },
    { name: 'empty schema with property', unfiltered: true, mutate: r => { r.data.schema = []; }, fields: [{ name: 'Speed', schema_type: null, array_dim: null, status: 'unknown' }] },
    { name: 'empty properties with schema', unfiltered: true, mutate: r => { r.data.properties = []; }, fields: unknown },
    { name: 'zero field budget', overrides: { maxFields: 0 }, fields: [], truncated: true },
    { name: 'empty result at zero field budget', unfiltered: true, mutate: r => { r.data.schema = []; r.data.properties = []; }, overrides: { maxFields: 0 }, fields: [] },
  ];
  for (const c of cases) await t.test(c.name, () => {
    const r = fixture();
    if (c.unfiltered) { delete r.requested_property_names; delete r.unmatched_property_names; delete r.unexamined_property_names; }
    c.mutate?.(r);
    if (c.error) assert.throws(() => run(r, c.overrides), c.error);
    else {
      const result = run(r, c.overrides);
      assert.deepEqual(result.fields, c.fields);
      assert.equal(result.truncated, c.truncated ?? false);
    }
  });
});

test('identity, kind, build and resource boundaries are enforced', () => {
  const r = fixture();
  for (const override of [{ project: 'other' }, { session: 'other' }, { asset: '/Game/Other' }, { requestId: 'other' }, { build: 'other' }]) assert.throws(() => run(r, override));
  const incomplete = fixture(); incomplete.complete_for_scope = false;
  assert.throws(() => run(incomplete));
  const historical = fixture(); historical.build_id = HISTORICAL_DATA_BUILD_ID;
  assert.throws(() => run(historical), { message: 'historical data receipt requires data_table asset kind' });
  const oldTable = structuredClone(dataTable); oldTable.build_id = HISTORICAL_DATA_BUILD_ID;
  const request = { operation: 'inspect', view: 'data', project: oldTable.project, session: oldTable.session, asset: oldTable.asset, propertyNames: oldTable.requested_property_names, rowNames: oldTable.requested_row_names };
  assert.equal(parseOfflineReceipt(JSON.stringify(oldTable), { request, requestId: oldTable.request_id, build: HISTORICAL_DATA_BUILD_ID }).asset_kind, 'data_table');
  for (const build of [BUILD_ID, HISTORICAL_BUILD_ID]) {
    const table = structuredClone(dataTable);
    table.build_id = build;
    delete table.requested_row_names; delete table.unmatched_row_names; delete table.unexamined_row_names;
    delete table.requested_property_names; delete table.unmatched_property_names; delete table.unexamined_property_names;
    assert.throws(() => run(table), { name: 'TypeError', message: 'receipt is not a data asset' });
  }
  assert.throws(() => run(r, { maxInputBytes: Buffer.byteLength(JSON.stringify(r)) - 1 }), RangeError);
  assert.throws(() => run(r, { maxFields: -1 }), TypeError);
  const bounded = run(r, { maxInputBytes: Buffer.byteLength(JSON.stringify(r)), maxFields: 0 });
  assert.deepEqual(bounded.fields, []); assert.equal(bounded.truncated, true);
  assert.ok(bounded.limitations.some(x => x.includes('not parsing heap or output bytes')));
});
