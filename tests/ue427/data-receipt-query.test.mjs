import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { queryDataReceipt } from '../../tools/ue427/src/data/data-receipt-query.mjs';
import { RECEIPT_QUERY_LIMITS } from '../../tools/ue427/src/receipt-query-internal.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID, HISTORICAL_DATA_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { dataAsset, dataTable } from '../fixtures/receipts.mjs';

const fixture = table => structuredClone(table ? dataTable : dataAsset);
const args = (r, extra = {}) => ({ domain: 'data', project: r.project, asset: r.asset, session: r.session, build: r.build_id, requestId: r.request_id, receiptPath: path.resolve('synthetic-receipt.json'), propertyName: 'Speed', ...(r.asset_kind === 'data_table' ? { rowName: 'Example' } : {}), ...extra });
const run = (r, extra = {}) => queryDataReceipt(args(r, extra), JSON.stringify(r));

test('returns raw asset and table facts and conservative index candidates', () => {
  for (const table of [false, true]) {
    const r = fixture(table);
    if (table) r.data.schema_identity = { is_user_defined_struct: true, identity_valid: true, struct_guid: '1'.repeat(32), fields: [{ name: 'Speed', guid: '2'.repeat(32), identity_valid: true }] };
    const result = run(r);
    assert.equal(result.status, 'found');
    assert.equal(result.coverage.complete, false);
    assert.deepEqual(result.selectedFacts.value, { state: 'present', value: 1.5 });
    assert.equal(result.selectedFacts.schemaType.value, 'FloatProperty');
    assert.equal(result.selectedFacts.arrayDim.value, 1);
    assert.equal(result.selectedFacts.indexCandidate.value.status, 'observed_name_match');
    if (table) assert.equal(result.selectedFacts.indexCandidate.value.field_guid, '2'.repeat(32));
    assert.ok(result.limitations.some(s => s.includes('nested omission')));
  }
});

test('strictly verifies every identity and the domain and selectors', () => {
  const r = fixture(false);
  for (const key of ['project', 'asset', 'session', 'build', 'requestId']) assert.throws(() => run(r, { [key]: key === 'build' ? HISTORICAL_BUILD_ID : args(r)[key].toUpperCase() + 'x' }));
  assert.throws(() => run(r, { project: r.project.toUpperCase() }));
  assert.throws(() => run(r, { asset: r.asset.toLowerCase() }));
  assert.throws(() => run(r, { rowName: 'Example' }), /forbids/);
  const table = fixture(true); const a = args(table); delete a.rowName;
  assert.throws(() => queryDataReceipt(a, JSON.stringify(table)), /requires rowName/);
  assert.throws(() => queryDataReceipt({ ...args(r), domain: 'graph', propertyName: undefined }, JSON.stringify(r)));
  assert.throws(() => queryDataReceipt(args(r), null), TypeError);
});

test('distinguishes missing, filtered, unexamined, case mismatches and ambiguous selections', () => {
  const r = fixture(false);
  let result = run(r, { propertyName: 'Other' });
  assert.equal(result.status, 'unmatched');
  assert.ok(result.coverage.reasons.includes('property_outside_filter'));
  assert.ok(result.coverage.reasons.includes('schema_missing'));
  result = run(r, { propertyName: 'speed' });
  assert.equal(result.status, 'unmatched');
  assert.equal(result.selectedFacts.value.state, 'missing');
  const unexamined = fixture(false); unexamined.requested_property_names = ['Speed', 'Other']; unexamined.unexamined_property_names = ['Other'];
  assert.ok(run(unexamined, { propertyName: 'Other' }).coverage.reasons.includes('property_unexamined'));
  const unmatched = fixture(false); unmatched.requested_property_names = ['Speed', 'Other']; unmatched.unmatched_property_names = ['Other'];
  assert.ok(run(unmatched, { propertyName: 'Other' }).coverage.reasons.includes('property_unmatched'));
  for (const name of ['Speed', 'speed']) {
    const duplicate = fixture(false); duplicate.data.properties.push({ name, value: 8 });
    result = run(duplicate); assert.equal(result.status, 'ambiguous'); assert.deepEqual(result.selectedFacts, {});
  }
  const dupSchema = fixture(false); dupSchema.data.schema.push({ ...dupSchema.data.schema[0] });
  assert.equal(run(dupSchema).status, 'ambiguous');
  const table = fixture(true); table.data.rows.push({ name: 'example', properties: [{ name: 'Speed', value: 8 }] });
  result = run(table); assert.equal(result.status, 'ambiguous'); assert.deepEqual(result.selectedFacts, {});
  const missingSchema = fixture(false); missingSchema.data.schema = [];
  result = run(missingSchema); assert.equal(result.status, 'found'); assert.ok(result.coverage.reasons.includes('schema_missing'));
  const missingProperty = fixture(false); missingProperty.data.properties = [];
  result = run(missingProperty); assert.equal(result.status, 'unmatched'); assert.ok(result.coverage.reasons.includes('property_missing'));
});

test('filter coverage follows request spelling without relaxing exact target selection', () => {
  for (const table of [false, true]) {
    const r = fixture(table);
    r.requested_property_names = ['speed'];
    if (table) r.requested_row_names = ['example'];
    const result = run(r);
    assert.equal(result.status, 'found');
    assert.equal(result.selectedFacts.value.value, 1.5);
    assert.ok(!result.coverage.reasons.includes('property_outside_filter'));
    assert.ok(!result.coverage.reasons.includes('row_outside_filter'));
    assert.equal(run(r, { propertyName: 'speed' }).status, 'unmatched');
    for (const state of ['unmatched', 'unexamined']) {
      const missing = fixture(table);
      missing.requested_property_names.push('other');
      missing[`${state}_property_names`] = ['other'];
      const propertyResult = run(missing, { propertyName: 'Other' });
      assert.ok(propertyResult.coverage.reasons.includes(`property_${state}`));
      assert.ok(!propertyResult.coverage.reasons.includes('property_outside_filter'));
      if (table) {
        missing.requested_row_names.push('other');
        missing[`${state}_row_names`] = ['other'];
        const rowResult = run(missing, { rowName: 'Other' });
        assert.ok(rowResult.coverage.reasons.includes(`row_${state}`));
        assert.ok(!rowResult.coverage.reasons.includes('row_outside_filter'));
      }
    }
  }
});

test('preserves null, false, empty and nested values, while marking top-level omission', () => {
  for (const value of [null, false, '', [], {}, { nested: { omitted: 'limited' } }]) {
    const r = fixture(false); r.data.properties[0].value = value;
    assert.deepEqual(run(r).selectedFacts.value, { state: 'present', value });
  }
  const r = fixture(false); r.data.properties[0].value = { omitted: 'unsupported' };
  assert.deepEqual(run(r).selectedFacts.value, { state: 'omitted', reason: 'unsupported' });
  delete r.data.properties[0].value;
  assert.equal(run(r).selectedFacts.value.state, 'missing');
});

test('bounds UTF-8 input and output while preserving identity and receipt reference', () => {
  const r = fixture(false); r.data.properties[0].value = '界'.repeat(5000);
  const result = run(r, { maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 4096);
  assert.equal(result.selectedFacts.value.reason, 'output_budget');
  assert.equal(result.identity.asset, r.asset);
  assert.equal(result.receiptRef.requestId, r.request_id);
  assert.throws(() => queryDataReceipt(args(r), '界'.repeat(Math.floor(RECEIPT_QUERY_LIMITS.maxInputBytes / 3) + 1)), RangeError);
});

test('historical build allowlist preserves the DataTable-only rule', () => {
  for (const build of [BUILD_ID, HISTORICAL_BUILD_ID, HISTORICAL_DATA_BUILD_ID]) {
    const table = fixture(true); table.build_id = build; assert.equal(run(table).status, 'found');
    const asset = fixture(false); asset.build_id = build;
    if (build === HISTORICAL_DATA_BUILD_ID) assert.throws(() => run(asset), /requires data_table/);
    else assert.equal(run(asset).status, 'found');
  }
});
