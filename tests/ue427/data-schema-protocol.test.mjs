import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BUILD_ID, makeReceipt, makeRequest } from '../fixtures/support.mjs';

const request = makeRequest({ operation: 'inspect', asset: '/Game/Table', view: 'data', loadIfNeeded: true });
const base = {
  ...makeReceipt({ asset: '/Game/Table', view: 'data' }),
  report_version: 'ue427-data-report-v1', build_id: BUILD_ID,
  capabilities: ['data_assets_v1', 'load_if_needed_v1'],
  asset_kind: 'data_table', complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection', limitations: ['Explicit omissions'],
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
  data: { row_struct: '/Game/Row.Row', schema: [{ name: 'Mass' }, { name: 'Speed' }], rows: [] },
};
const parse = (receipt) => parseReceipt(JSON.stringify(receipt), { request, requestId: 'test' });
const uds = () => ({
  is_user_defined_struct: true, identity_valid: true, struct_guid: '1234567890abcdef1234567890abcdef',
  fields: [
    { name: 'Mass', guid: '11111111111111111111111111111111', identity_valid: true },
    { name: 'Speed', guid: '22222222222222222222222222222222', identity_valid: true },
  ],
});
const withIdentity = (identity, data = base.data) => ({ ...base, data: { ...data, schema_identity: identity } });

test('parses valid UDS, invalid UDS, native and legacy table identities without alteration', () => {
  assert.deepEqual(parse(withIdentity(uds())).data.schema_identity, {
    is_user_defined_struct: true, identity_valid: true, struct_guid: '1234567890abcdef1234567890abcdef',
    fields: [
      { name: 'Mass', guid: '11111111111111111111111111111111', identity_valid: true },
      { name: 'Speed', guid: '22222222222222222222222222222222', identity_valid: true },
    ],
  });
  const invalid = { is_user_defined_struct: true, identity_valid: false, struct_guid: '00000000000000000000000000000000', fields: [
    { name: 'Mass', identity_valid: false }, { name: 'Speed', guid: '00000000000000000000000000000000', identity_valid: false },
  ] };
  assert.deepEqual(parse(withIdentity(invalid)).data.schema_identity, {
    is_user_defined_struct: true, identity_valid: false, struct_guid: '00000000000000000000000000000000', fields: [
      { name: 'Mass', identity_valid: false }, { name: 'Speed', guid: '00000000000000000000000000000000', identity_valid: false },
    ],
  });
  assert.deepEqual(parse(withIdentity({ is_user_defined_struct: false, identity_valid: false })).data.schema_identity,
    { is_user_defined_struct: false, identity_valid: false });
  assert.deepEqual(parse(base).data, { row_struct: '/Game/Row.Row', schema: [{ name: 'Mass' }, { name: 'Speed' }], rows: [] });
});

test('rejects malformed or inconsistent table identities at the receipt boundary', () => {
  const cases = [null, {}, { is_user_defined_struct: 0, identity_valid: false },
    { is_user_defined_struct: false, identity_valid: true },
    { is_user_defined_struct: false, identity_valid: false, fields: [] },
    { ...uds(), identity_valid: 'true' }, { ...uds(), struct_guid: 'ABCDEF7890abcdef1234567890abcdef' },
    { ...uds(), struct_guid: '00000000000000000000000000000000' },
    { ...uds(), fields: [] }, { ...uds(), fields: [...uds().fields].reverse() },
    { ...uds(), fields: [uds().fields[0], { ...uds().fields[1], guid: uds().fields[0].guid }] },
    { ...uds(), fields: [uds().fields[0], { ...uds().fields[1], guid: '00000000000000000000000000000000' }] },
    { ...uds(), fields: [uds().fields[0], { name: 'Speed', identity_valid: true }] },
    { ...uds(), fields: [uds().fields[0], { ...uds().fields[1], identity_valid: false }] },
    { ...uds(), identity_valid: false },
    { ...uds(), identity_valid: false, fields: [{ name: 'Mass', guid: 'invalid', identity_valid: false }, { name: 'Speed', identity_valid: false }] },
    { ...uds(), fields: [uds().fields[0], { ...uds().fields[1], unexpected: 1 }] },
  ];
  for (const identity of cases) assert.throws(() => parse(withIdentity(identity)), /Data receipt schema identity invalid/, JSON.stringify(identity));
  const duplicateNames = { ...base.data, schema: [{ name: 'Mass' }, { name: 'mass' }] };
  assert.throws(() => parse(withIdentity({ ...uds(), fields: [uds().fields[0], { ...uds().fields[1], name: 'mass' }] }, duplicateNames)), /Data receipt schema identity invalid/);
});

test('DataAsset rejects schema identity while accepting its absence', () => {
  const asset = { ...base, asset_kind: 'data_asset', data: { schema: [], properties: [] } };
  assert.equal(parse(asset).asset_kind, 'data_asset');
  assert.throws(() => parse({ ...asset, data: { ...asset.data, schema_identity: { is_user_defined_struct: false, identity_valid: false } } }), /Data receipt kind-specific structure invalid/);
});
