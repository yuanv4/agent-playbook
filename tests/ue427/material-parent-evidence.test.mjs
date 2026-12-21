import test from 'node:test';
import assert from 'node:assert/strict';
import { collectMaterialParentEvidence } from '../../tools/ue427/src/reading/recipes/offline/material-parent-evidence.mjs';
import { material, materialInstance } from '../fixtures/receipts.mjs';

const copy = value => structuredClone(value);
const instance = () => {
  const r = copy(materialInstance);
  Object.assign(r.material.local_overrides, { VectorParameterValues: [], TextureParameterValues: [], RuntimeVirtualTextureParameterValues: [], FontParameterValues: [] });
  Object.assign(r.material.local_overrides.static_parameters, { TerrainLayerWeightParameters: [], MaterialLayersParameters: [] });
  return r;
};
const run = (items, options = {}) => collectMaterialParentEvidence({ project: material.project, session: material.session, build: material.build_id, startAsset: '/Game/Materials/MI_Test', receipts: items.map((item, index) => JSON.stringify({ ...item, request_id: `${item.request_id}-${index}` })), maxInputBytes: 100000, maxDepth: 10, maxRecords: 100, ...options });

test('preserves raw fields and provenance through exact parent chain without interpreting overrides', () => {
  const child = instance();
  const info = { Name: 'X', Association: '2', Index: '-1' };
  const guid = { A: '0', B: '0', C: '0', D: '0' };
  child.material.local_overrides.ScalarParameterValues = [{ ParameterInfo: info, ParameterValue: 2, ExpressionGUID: guid }];
  child.material.local_overrides.static_parameters.StaticSwitchParameters = [{ ParameterInfo: info, ExpressionGUID: guid, bOverride: true, Value: true }, { ParameterInfo: info, ExpressionGUID: guid, bOverride: false, Value: false }];
  const result = run([child, material]);
  assert.equal(result.status, 'observed');
  assert.deepEqual(result.layers.map(x => x.asset), [child.asset, material.asset]);
  assert.deepEqual(result.records.find(x => x.field_path.endsWith('StaticSwitchParameters')), { asset: child.asset, request_id: `${child.request_id}-0`, field_path: 'material.local_overrides.static_parameters.StaticSwitchParameters', raw: [{ ParameterInfo: info, ExpressionGUID: guid, bOverride: true, Value: true }, { ParameterInfo: info, ExpressionGUID: guid, bOverride: false, Value: false }] });
  assert.deepEqual(result.records.at(-1).raw, material.material.expressions);
  assert.ok(!('effective' in result));
});

test('null, omitted, missing fields and partial evidence remain unknown', () => {
  const child = instance();
  child.material.local_overrides.ScalarParameterValues = [null, { omitted: 'field_unavailable' }];
  delete child.material.local_overrides.FontParameterValues;
  child.material.partial = true; child.complete_for_scope = false;
  const result = run([child, material]);
  assert.equal(result.status, 'unknown');
  for (const code of ['null_or_omitted_value', 'field_omitted', 'partial_receipt']) assert.ok(result.reasons.includes(code));
  assert.deepEqual(result.records[0].raw, [null, { omitted: 'field_unavailable' }]);
  assert.equal(result.records.some(x => x.field_path.endsWith('FontParameterValues')), false);
});

test('missing, empty, unsupported, cycles and duplicate receipts are unknown', () => {
  const child = instance();
  assert.ok(run([child]).reasons.includes('parent_receipt_missing'));
  child.material.parent = '';
  assert.ok(run([child]).reasons.includes('parent_unset'));
  child.material.parent = '/Game/Materials/M_Test.Other';
  assert.ok(run([child, material]).reasons.includes('unsupported_parent'));
  child.material.parent = child.asset;
  assert.ok(run([child]).reasons.includes('cycle'));
  assert.ok(run([child, child]).reasons.includes('duplicate_receipt'));
  assert.ok(run([], { startAsset: '/Game/Materials/MI_Test.Other' }).reasons.includes('unsupported_start_asset'));
});

test('rejects mismatched identity and invalid contract using parseReceipt', () => {
  for (const patch of [{ project: 'other' }, { session: 'other' }, { build_id: 'other' }, { status: 'error' }, { report_version: 'other' }, { capabilities: [] }]) {
    const r = Object.assign(instance(), patch);
    assert.throws(() => run([r]));
  }
  const r = instance(); r.material.partial = true;
  assert.throws(() => run([r]));
  assert.throws(() => collectMaterialParentEvidence({ project: material.project, session: material.session, build: material.build_id, startAsset: material.asset, receipts: [material], maxInputBytes: 1000, maxDepth: 1, maxRecords: 1 }), TypeError);
});

test('malformed raw shapes and nested omissions cannot be observed', () => {
  for (const expression of [{}, 42]) {
    const root = copy(material); root.material.expressions = [expression];
    const result = run([root], { startAsset: root.asset });
    assert.equal(result.status, 'unknown');
    assert.ok(result.reasons.includes('unsupported_field_shape'));
  }
  const child = instance(); child.material.local_overrides.ScalarParameterValues = 42;
  child.material.base_property_overrides = { nested: { omitted: 'unavailable' } };
  const result = run([child, material]);
  assert.equal(result.status, 'unknown');
  assert.ok(result.reasons.includes('unsupported_field_shape'));
  assert.ok(result.reasons.includes('null_or_omitted_value'));
  assert.equal(result.records[0].raw, 42);
});

test('rejects malformed nested native shapes without discarding raw evidence', () => {
  for (const mutate of [
    r => { r.material.inputs = [42]; },
    r => { r.material.inputs = [{ name: 'Roughness', link: 42 }]; },
    r => { r.material.expressions[0].inputs = [42]; },
    r => { r.material.expressions[0].parameters.ParameterName = 42; },
  ]) {
    const root = copy(material); mutate(root);
    const result = run([root], { startAsset: root.asset });
    assert.equal(result.status, 'unknown');
    assert.ok(result.reasons.includes('unsupported_field_shape'));
    assert.deepEqual(result.records[0].raw, root.material.expressions);
  }
  for (const entry of [42, {}, true, { hello: 'world' }]) {
    const child = instance(); child.material.local_overrides.ScalarParameterValues = [entry];
    const result = run([child, material]);
    assert.equal(result.status, 'unknown');
    assert.ok(result.reasons.includes('unsupported_field_shape'));
    assert.deepEqual(result.records[0].raw, [entry]);
  }
});

test('invalid reflected parameter field types remain unknown with raw evidence', () => {
  const info = { Name: 'Copy', Association: '2', Index: '-1' };
  const guid = { A: '1468538084', B: '1081693931', C: '-1155902844', D: '78214002' };
  const original = { Value: true, ParameterInfo: info, bOverride: true, ExpressionGUID: guid };
  for (const patch of [{ bOverride: 1 }, { ParameterInfo: 4 }, { ExpressionGUID: 4 }, { ParameterInfo: { ...info, Index: 1 } }, { ExpressionGUID: { ...guid, A: 1 } }]) {
    const child = instance();
    const entry = { ...original, ...patch };
    child.material.local_overrides.static_parameters.StaticSwitchParameters = [entry];
    const result = run([child, material]);
    assert.equal(result.status, 'unknown');
    assert.ok(result.reasons.includes('unsupported_field_shape'));
    assert.deepEqual(result.records.find(x => x.field_path.endsWith('StaticSwitchParameters')).raw, [entry]);
  }
});

test('static variants require their native value field shapes', () => {
  const base = { ParameterInfo: { Name: 'X', Association: '2', Index: '-1' }, ExpressionGUID: { A: '0', B: '0', C: '0', D: '0' }, bOverride: true };
  for (const [field, entry] of [
    ['StaticSwitchParameters', { ...base }], ['StaticSwitchParameters', { ...base, Value: 42 }],
    ['StaticComponentMaskParameters', { ...base, R: true, G: true, B: false, A: 1 }],
    ['TerrainLayerWeightParameters', { ...base, WeightmapIndex: 2, bWeightBasedBlend: true }],
    ['MaterialLayersParameters', { ...base, Value: 5 }],
    ['MaterialLayersParameters', { ...base, Value: {} }],
    ['MaterialLayersParameters', { ...base, Value: { Layers: [], Blends: [], LayerStates: [42] } }],
    ['MaterialLayersParameters', { ...base, Value: { Layers: { omitted: 'unavailable' }, Blends: [], LayerStates: [] } }],
    ['StaticSwitchParameters', { ...base, Value: { omitted: 'field_unavailable' } }],
  ]) {
    const child = instance(); child.material.local_overrides.static_parameters[field] = [entry];
    const result = run([child, material]);
    assert.equal(result.status, 'unknown');
    assert.deepEqual(result.records.find(x => x.field_path.endsWith(field)).raw, [entry]);
  }
});

test('duplicate request ids are rejected even for distinct assets', () => {
  assert.throws(() => collectMaterialParentEvidence({ project: material.project, session: material.session, build: material.build_id, startAsset: materialInstance.asset, receipts: [JSON.stringify(instance()), JSON.stringify(material)], maxInputBytes: 100000, maxDepth: 10, maxRecords: 100 }), TypeError);
});

test('budgets bound UTF-8 input, layer count and emitted records', () => {
  const child = instance(); child.material.local_overrides.ScalarParameterValues = ['汉'];
  const input = JSON.stringify({ ...child, request_id: `${child.request_id}-0` });
  assert.ok(run([child], { maxInputBytes: Buffer.byteLength(input, 'utf8') - 1 }).reasons.includes('input_bytes_budget'));
  assert.ok(run([child, material], { maxDepth: 1 }).reasons.includes('depth_budget'));
  const result = run([child, material], { maxRecords: 1 });
  assert.ok(result.reasons.includes('records_budget'));
  assert.equal(result.records.length, 1);
  assert.equal(run([child, material], { maxDepth: 0 }).layers.length, 0);
});
