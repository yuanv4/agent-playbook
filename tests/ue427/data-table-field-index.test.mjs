import test from 'node:test';
import assert from 'node:assert/strict';
import { indexDataTableFields } from '../../tools/ue427/src/reading/recipes/offline/data-table-field-index.mjs';
import { dataTable } from '../fixtures/receipts.mjs';
import { HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../tools/ue427/src/offline-trust.mjs';

const fixture = () => {
  const r = structuredClone(dataTable);
  r.data.schema_identity = { is_user_defined_struct: true, identity_valid: true, struct_guid: '1'.repeat(32), fields: [{ name: 'Speed', guid: '2'.repeat(32), identity_valid: true }] };
  return r;
};
const run = (r, overrides = {}) => indexDataTableFields({ text: JSON.stringify(r), project: r.project, session: r.session, asset: r.asset, build: r.build_id, requestId: r.request_id, rowName: 'Example', maxInputBytes: 100000, maxFields: 10, ...overrides });
const status = r => run(r).fields.map(x => x.status);

test('observes a receipt-local exact match without returning the value', () => {
  const r = fixture();
  r.data.rows[0].properties[0].value = 'unchanged secret';
  const before = JSON.stringify(r);
  const result = run(r);
  assert.deepEqual(result.fields, [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, struct_guid: '1'.repeat(32), field_guid: '2'.repeat(32), status: 'observed_name_match' }]);
  assert.equal(JSON.stringify(r), before);
  assert.ok(!JSON.stringify(result).includes('unchanged secret'));
  assert.ok(result.limitations.includes(OFFLINE_TRUST_LIMITATION));
  assert.ok(result.limitations.some(x => x.includes('only among reported selected fields') && x.includes('Unselected-field global uniqueness') && x.includes('unauthenticated identity_valid claim')));
});

test('filtered scope requires exact casing, matching names, and no omissions', () => {
  const mutations = [
    r => { r.requested_property_names = ['speed']; },
    r => { r.requested_row_names = ['example']; },
    r => { r.unmatched_property_names = ['Speed']; },
    r => { r.unexamined_row_names = ['Example']; },
    r => { r.data.rows[0].properties[0].name = 'speed'; },
    r => { r.data.rows[0].properties.push({ name: 'Speed', value: 4 }); },
    r => { r.data.rows[0].properties[0].value = { omitted: 'unsupported_property_type' }; },
    r => { r.data.schema[0].type = 'MapProperty'; },
    r => { r.data.schema[0].array_dim = 2; },
    r => { r.data.rows[0].properties[0].type = 'IntProperty'; },
    r => { r.data.rows[0].properties[0].array_dim = 2; },
    r => { r.data.rows[0].properties[0].value_budget_incomplete = true; },
    r => { r.data.schema_complete = false; },
    r => { r.data.rows_truncated = true; },
    r => { r.data.budget_exhausted = true; },
  ];
  for (const mutate of mutations) {
    const r = fixture(); mutate(r);
    assert.deepEqual(status(r), r.data.rows[0].properties[0].name === 'speed' ? ['unknown', 'unknown'] : ['unknown']);
  }
});

test('missing identity, malformed properties, non-ASCII or missing rows remain unknown', () => {
  for (const mutate of [
    r => { delete r.data.schema_identity; },
    r => { r.data.schema_identity = { is_user_defined_struct: false, identity_valid: false }; },
    r => { r.data.schema[0].type = ''; },
    r => { r.data.schema[0].array_dim = 0; },
    r => { delete r.data.rows[0].properties[0].value; },
    r => { r.data.rows[0].properties.push(null); },
    r => { r.data.rows[0].name = '例'; },
    r => { r.data.rows.push({ name: 'example', properties: [] }); },
  ]) {
    const r = fixture(); mutate(r);
    assert.deepEqual(status(r), ['unknown']);
  }
  assert.deepEqual(run(fixture(), { rowName: 'Missing' }).fields.map(f => f.status), ['unknown']);
});

test('filter echoes require explicit empty unexamined and 1 to 128 names', () => {
  for (const key of ['unexamined_property_names', 'unexamined_row_names']) {
    const r = fixture(); delete r[key];
    assert.deepEqual(status(r), ['unknown']);
  }
  for (const key of ['property', 'row']) {
    const empty = fixture(); empty[`requested_${key}_names`] = [];
    assert.deepEqual(status(empty), ['unknown']);
    const many = fixture();
    many[`requested_${key}_names`] = Array.from({ length: 129 }, (_, i) => `${key}${i}`);
    assert.deepEqual(status(many), ['unknown']);
  }
  const unfiltered = fixture();
  for (const key of ['requested_property_names', 'unmatched_property_names', 'unexamined_property_names', 'requested_row_names', 'unmatched_row_names', 'unexamined_row_names']) delete unfiltered[key];
  assert.deepEqual(status(unfiltered), ['observed_name_match']);
});

test('all reported rows must agree with selected schema and have no omission', () => {
  const makeRows = () => {
    const r = fixture();
    r.requested_row_names = ['Example', 'Other'];
    r.data.row_count = 2;
    r.data.rows.push({ name: 'Other', properties: [{ name: 'Speed', value: 5 }] });
    return r;
  };
  assert.deepEqual(status(makeRows()), ['observed_name_match']);
  for (const mutate of [
    r => { r.data.rows[1].properties = []; },
    r => { r.data.rows[1].properties[0].value = { omitted: 'unsupported_property_type' }; },
    r => { r.data.rows[1].properties[0].value_budget_incomplete = true; },
  ]) {
    const r = makeRows(); mutate(r);
    assert.deepEqual(status(r), ['unknown']);
  }
});

test('None in any ASCII case is not a row or field name', () => {
  for (const name of ['None', 'none', 'NONE']) {
    const row = fixture();
    row.data.rows[0].name = name;
    row.requested_row_names = [name];
    assert.deepEqual(run(row, { rowName: name }).fields.map(f => f.status), ['unknown']);
    const field = fixture();
    field.data.schema[0].name = name;
    field.data.schema_identity.fields[0].name = name;
    field.data.rows[0].properties[0].name = name;
    field.requested_property_names = [name];
    assert.deepEqual(status(field), ['unknown']);
  }
});

test('arbitrary non-omitted values are not checked or returned', () => {
  const r = fixture();
  r.data.rows[0].properties[0].value = { nested: ['not a float'] };
  const result = run(r);
  assert.equal(result.fields[0].status, 'observed_name_match');
  assert.ok(!JSON.stringify(result).includes('not a float'));
  assert.ok(result.limitations.some(x => x.includes('type and usability are not validated')));
});

test('the existing parser rejects malformed GUID and mismatched identity', () => {
  for (const mutate of [
    r => { r.data.schema_identity.struct_guid = '0'.repeat(32); },
    r => { r.data.schema_identity.fields[0].guid = 'invalid'; },
    r => { r.data.schema_identity.fields[0].name = 'speed'; },
  ]) {
    const r = fixture(); mutate(r);
    assert.throws(() => run(r));
  }
});

test('receipt identity, build and budgets are enforced at the boundary', () => {
  const r = fixture();
  assert.throws(() => run(r, { requestId: 'different' }));
  assert.throws(() => run(r, { session: 'different' }));
  assert.throws(() => run(r, { build: 'old-unrecognized-build' }));
  assert.throws(() => run(r, { maxInputBytes: Buffer.byteLength(JSON.stringify(r)) - 1 }), RangeError);
  assert.throws(() => run(r, { maxFields: -1 }), TypeError);
  assert.deepEqual(run(r, { maxFields: 0 }).fields, []);
  assert.equal(run(r, { maxFields: 0 }).truncated, true);
  const longRowName = 'x'.repeat(10000);
  const echoed = run(r, { rowName: longRowName, maxInputBytes: Buffer.byteLength(JSON.stringify(r)), maxFields: 0 });
  assert.equal(echoed.row_name, longRowName);
  assert.deepEqual(echoed.fields, []);
  assert.ok(echoed.limitations.some(x => x.includes('not parsing heap or output bytes') && x.includes('row_name')));
  const incomplete = fixture(); incomplete.data.budget_exhausted = true;
  const bounded = run(incomplete, { maxFields: 1 });
  assert.deepEqual(bounded.fields.map(field => field.status), ['unknown']);
  assert.equal(bounded.truncated, false);
  const historical = fixture(); historical.build_id = HISTORICAL_BUILD_ID;
  assert.equal(status(historical)[0], 'observed_name_match');
});
