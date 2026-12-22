import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BLUEPRINT_DELETE_NODES_CAPABILITY, BLUEPRINT_UNLUA_BIND_CAPABILITY, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY, BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';

const project = resolve('Fixture.uproject'), session = 'session-A', requestId = 'request-A', asset = '/Game/NewBP';
const base = capability => ({ schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory', status: 'ok', build_id: BUILD_ID, capabilities: [capability] });
const varGuid = '00112233445566778899aabbccddeeff';
const varObs = { kind: 'variable', guid: varGuid, name: 'Health', category: 'int', subcategory: '', object_path: '', container: 'none', value_category: '', value_subcategory: '', value_object_path: '', is_const: false, is_weak_pointer: false, is_reference: false, is_uobject_wrapper: false };
const stableBoundary = { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 'v', status: 'observed', baseline: varObs, actual: varObs }] };
const notCheckedBoundary = { mode: 'end_boundary', status: 'not_checked', observations: [] };
const inputs = [
  [publicRequest('ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: true, operations: [{ opId: 'v', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } }] } }), { ...base(OPERATION_CAPABILITIES.blueprint_batch), asset: asset + '.NewBP', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, saved: false, dependency_load_side_effects_possible: true, possibly_modified: true, possibly_modified_asset: asset, undo: 'single_group_not_rollback', end_boundary: stableBoundary, operation_results: [{ opId: 'v', status: 'ok', mutation_attempted: true, dependency_load_attempted: false, identity_kind: 'variable', identity: varGuid }], compile: { status: 'ok', errors: 0, warnings: 0, diagnostics: [], truncated: false } }],
  [publicRequest('ue427_edit', { action: 'create_blueprint', project, session, asset, parentClass: '/Script/Engine.Actor' }), { ...base(OPERATION_CAPABILITIES.create_blueprint), asset: asset + '.NewBP', asset_kind: 'blueprint', mutation_attempted: true, parent_was_resident: true, parent_load_attempted: false, parent_loaded_by_request: false, saved: false, asset_creation_undo: 'removal_not_guaranteed', possibly_modified_asset: asset }],
  [publicRequest('ue427_search', { project, session, packagePath: '/Game', recursive: true, limit: 1 }), { ...base(OPERATION_CAPABILITIES.search_assets), scope: 'asset_registry_disk_index', package_path: '/Game', recursive: true, limit: 1, truncated: false, initial_scan_active: false, complete_for_scope: true, results: [] }],
];
for (const [request, receipt] of inputs) test(request.operation + ' receipt routes through its own contract and retains identity checks', () => {
  const parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  assert.equal(parse(receipt).status, 'ok');
  for (const change of [{ request_id: 'other' }, { project: resolve('Other.uproject') }, { session: 'other' }, { build_id: 'other' }, { capabilities: [] }]) assert.throws(() => parse({ ...receipt, ...change }));
});
test('batch receipt requires complete ordered operation results and stable identity', () => {
  const [request, receipt] = inputs[0], parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  for (const result of [undefined, [], [{ ...receipt.operation_results[0], opId: 'other' }], [{ ...receipt.operation_results[0], identity: 'bad' }], [{ ...receipt.operation_results[0], status: 'not_executed' }]]) assert.throws(() => parse({ ...receipt, operation_results: result }));
  assert.throws(() => parse({ ...receipt, asset: '/Game/Other.Other' }));
  assert.throws(() => parse({ ...receipt, compile: { ...receipt.compile, status: 'not_attempted' } }));
  assert.throws(() => parse({ ...receipt, operation_results: [{ ...receipt.operation_results[0], mutation_attempted: false }] }));
  const compileFailure = { ...receipt, status: 'error', error: 'compile_failed', compile: { ...receipt.compile, status: 'failed', errors: 1 } };
  assert.equal(parse(compileFailure).operation_results[0].status, 'ok');
  const loadFailure = { ...receipt, status: 'error', error: 'type_object_mismatch_after_load', target_was_resident: false, target_load_attempted: true, target_loaded_by_request: false, possibly_modified: true, possibly_modified_asset: asset, undo: 'no_group_guaranteed', end_boundary: notCheckedBoundary, operation_results: [{ opId: 'v', status: 'not_executed', mutation_attempted: false, dependency_load_attempted: false }], compile: { status: 'not_attempted' } };
  assert.equal(parse(loadFailure).possibly_modified, true);
  assert.throws(() => parse({ ...loadFailure, possibly_modified: false, possibly_modified_asset: '' }));
  assert.throws(() => parse({ ...loadFailure, target_load_attempted: false, target_loaded_by_request: true }));
  const dependencyFailure = { ...loadFailure, target_was_resident: true, target_load_attempted: false, operation_results: [{ opId: 'v', status: 'failed', error: 'variable_type_not_allowed', mutation_attempted: false, dependency_load_attempted: true }] };
  assert.equal(parse(dependencyFailure).possibly_modified, true);
  assert.throws(() => parse({ ...dependencyFailure, possibly_modified: false, possibly_modified_asset: '' }));
  assert.throws(() => parse({ ...dependencyFailure, operation_results: [{ ...dependencyFailure.operation_results[0], status: 'not_executed' }] }));
});
test('blueprint_batch_v4 enforces end_boundary status, observations, undo, and capability gate', () => {
  const [request, receipt] = inputs[0], parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  assert.equal(OPERATION_CAPABILITIES.blueprint_batch, 'blueprint_batch_v4');
  assert.throws(() => parse({ ...receipt, capabilities: ['blueprint_batch_v3'] }));
  const changedActual = { ...varObs, name: 'Drifted' };
  const changedReceipt = { ...receipt, status: 'error', error: 'blueprint_batch_end_boundary_changed', compile: { status: 'not_attempted' }, end_boundary: { mode: 'end_boundary', status: 'changed', observations: [{ op_id: 'v', status: 'observed', baseline: varObs, actual: changedActual }] } };
  assert.equal(parse(changedReceipt).end_boundary.status, 'changed');
  assert.throws(() => parse({ ...changedReceipt, status: 'ok', error: undefined }));
  assert.throws(() => parse({ ...changedReceipt, compile: receipt.compile }));
  assert.throws(() => parse({ ...changedReceipt, end_boundary: { ...changedReceipt.end_boundary, status: 'stable' } }));
  const unobsReceipt = { ...receipt, status: 'error', error: 'blueprint_batch_end_boundary_changed', compile: { status: 'not_attempted' }, end_boundary: { mode: 'end_boundary', status: 'unobservable', observations: [{ op_id: 'v', status: 'unobservable', baseline: varObs }] } };
  assert.equal(parse(unobsReceipt).end_boundary.status, 'unobservable');
  assert.throws(() => parse({ ...unobsReceipt, end_boundary: { mode: 'end_boundary', status: 'changed', observations: unobsReceipt.end_boundary.observations } }));
  const txLostReceipt = { ...receipt, status: 'error', error: 'blueprint_batch_transaction_changed', undo: 'no_group_guaranteed', compile: { status: 'not_attempted' }, end_boundary: { mode: 'end_boundary', status: 'transaction_changed', observations: [] } };
  assert.equal(parse(txLostReceipt).end_boundary.status, 'transaction_changed');
  assert.throws(() => parse({ ...txLostReceipt, undo: 'single_group_not_rollback' }));
  const compileCbReceipt = { ...receipt, status: 'error', error: 'blueprint_batch_transaction_changed', undo: 'no_group_guaranteed' };
  assert.equal(parse(compileCbReceipt).undo, 'no_group_guaranteed');
  const compGuid = '11223344556677889900aabbccddeeff';
  const widgetPath = asset + '.NewBP:WidgetTree.Btn';
  const rootPath = asset + '.NewBP:WidgetTree.Canvas';
  const dedupReq = publicRequest('ue427_edit', {
    action: 'batch', project, session, asset,
    batch: {
      expectedDirty: true, compileAfter: false,
      operations: [
        { opId: 'w_add', op: 'widget_add', name: 'Btn', class: '/Script/UMG.Button', parent: { path: rootPath }, index: 0 },
        { opId: 'w_pad', op: 'widget_slot_padding', widget: { $ref: { opId: 'w_add', field: 'widget' } }, expectedParent: { path: rootPath }, expected: { left: 0, top: 0, right: 0, bottom: 0 }, value: { left: 4, top: 4, right: 4, bottom: 4 } },
        { opId: 'w_det', op: 'widget_detach', widget: { $ref: { opId: 'w_add', field: 'widget' } }, expectedParent: { path: rootPath } },
        { opId: 'c1', op: 'component_set', component: { guid: compGuid }, property: 'RelativeLocation.X', expected: { type: 'float', value: 0 }, value: { type: 'float', value: 10 } },
        { opId: 'c2', op: 'component_set', component: { guid: compGuid.toUpperCase() }, property: 'RelativeLocation.X', expected: { type: 'float', value: 10 }, value: { type: 'float', value: 20 } },
      ],
    },
  });
  const absentWidget = { kind: 'widget_absent' };
  const compObs = { kind: 'component_set', guid: compGuid.toUpperCase(), property: 'RelativeLocation.X', value: { type: 'float', value: 20 } };
  const dedupReceipt = {
    ...base(OPERATION_CAPABILITIES.blueprint_batch),
    asset: asset + '.NewBP', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, saved: false, dependency_load_side_effects_possible: true, possibly_modified: true, possibly_modified_asset: asset,
    undo: 'single_group_not_rollback', compile: { status: 'not_attempted' },
    operation_results: [
      { opId: 'w_add', status: 'ok', mutation_attempted: true, dependency_load_attempted: false, identity_kind: 'widget', identity: widgetPath },
      { opId: 'w_pad', status: 'ok', mutation_attempted: true, dependency_load_attempted: false },
      { opId: 'w_det', status: 'ok', mutation_attempted: true, dependency_load_attempted: false },
      { opId: 'c1', status: 'ok', mutation_attempted: true, dependency_load_attempted: false },
      { opId: 'c2', status: 'ok', mutation_attempted: true, dependency_load_attempted: false },
    ],
    end_boundary: {
      mode: 'end_boundary', status: 'stable',
      observations: [
        { op_id: 'w_det', status: 'observed', baseline: absentWidget, actual: absentWidget },
        { op_id: 'c2', status: 'observed', baseline: compObs, actual: compObs },
      ],
    },
  };
  assert.equal(parseReceipt(JSON.stringify(dedupReceipt), { request: dedupReq, requestId }).end_boundary.observations.length, 2);
  const gGuid = '22334455667788990011aabbccddeeff', aGuid = '33445566778899001122aabbccddeeff', bGuid = '44556677889900112233aabbccddeeff';
  const connectReq = publicRequest('ue427_edit', {
    action: 'batch', project, session, asset,
    batch: { expectedDirty: true, compileAfter: false, operations: [{ opId: 'link', op: 'connect', graph: { guid: gGuid }, a: { node: { name: 'NodeA' }, name: 'then', direction: 'output' }, b: { node: { name: 'NodeB' }, name: 'execute', direction: 'input' } }] },
  });
  const connectObs = { kind: 'connect', graph_guid: gGuid, a_node_guid: aGuid, a_pin: 'then', a_dir: 'output', b_node_guid: bGuid, b_pin: 'execute', b_dir: 'input', linked: true };
  const connectBase = { ...base(OPERATION_CAPABILITIES.blueprint_batch), asset: asset + '.NewBP', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, saved: false, dependency_load_side_effects_possible: true, possibly_modified: true, possibly_modified_asset: asset, undo: 'single_group_not_rollback', compile: { status: 'not_attempted' }, operation_results: [{ opId: 'link', status: 'ok', mutation_attempted: true, dependency_load_attempted: false }] };
  assert.equal(parseReceipt(JSON.stringify({ ...connectBase, end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 'link', status: 'observed', baseline: connectObs, actual: connectObs }] } }), { request: connectReq, requestId }).end_boundary.status, 'stable');
  assert.throws(() => parseReceipt(JSON.stringify({ ...connectBase, status: 'error', error: 'blueprint_batch_end_boundary_changed', end_boundary: { mode: 'end_boundary', status: 'changed', observations: [{ op_id: 'link', status: 'observed', baseline: connectObs, actual: { ...connectObs, a_node_guid: '00000000000000000000000000000000' } }] } }), { request: connectReq, requestId }));
  assert.equal(parseReceipt(JSON.stringify({ ...connectBase, status: 'error', error: 'blueprint_batch_end_boundary_changed', end_boundary: { mode: 'end_boundary', status: 'unobservable', observations: [{ op_id: 'link', status: 'unobservable', baseline: connectObs }] } }), { request: connectReq, requestId }).end_boundary.status, 'unobservable');
});

test('delete_nodes receipts require the capability and all requested identities to be absent', () => {
  const op = { opId: 'remove', op: 'delete_nodes', graph: { name: 'EventGraph' }, expectedNodeCount: 1, nodeGuids: [varGuid] };
  const request = publicRequest('ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, operations: [op] } });
  const parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  const value = { kind: 'nodes_absent', graph_guid: 'a'.repeat(32), graph_name: 'EventGraph', remaining_count: 0, node_guids: [varGuid.toUpperCase()] };
  const observation = { op_id: op.opId, status: 'observed', baseline: value, actual: value };
  const receipt = { ...inputs[0][1], capabilities: [OPERATION_CAPABILITIES.blueprint_batch, BLUEPRINT_DELETE_NODES_CAPABILITY],
    operation_results: [{ opId: op.opId, status: 'ok', mutation_attempted: true, dependency_load_attempted: false }],
    end_boundary: { ...stableBoundary, observations: [observation] } };
  assert.equal(parse(receipt).end_boundary.status, 'stable');
  assert.throws(() => parse({ ...receipt, capabilities: [OPERATION_CAPABILITIES.blueprint_batch] }), /capability/);
  for (const change of [{ graph_name: 'GetModuleName' }, { node_guids: [] }, { node_guids: ['1'.repeat(32)] }, { remaining_count: -1 }]) {
    const invalid = { ...value, ...change };
    assert.throws(() => parse({ ...receipt, end_boundary: { ...stableBoundary, observations: [{ ...observation, baseline: invalid, actual: invalid }] } }), /end boundary/);
  }
});

test('UnLua batch receipts bind the final module and retain end-boundary drift', () => {
  const operations = [
    { opId: 'first', op: 'unlua_bind', expectedModule: '', module: 'Game.First' },
    { opId: 'second', op: 'unlua_bind', expectedModule: 'Game.First', module: 'Game.Second' },
  ];
  const request = publicRequest('ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, compileAfter: false, operations } });
  const parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  const binding = { kind: 'unlua_binding', module: operations[1].module };
  const observed = { op_id: 'second', status: 'observed', baseline: binding, actual: binding };
  const receipt = {
    ...inputs[0][1],
    capabilities: [OPERATION_CAPABILITIES.blueprint_batch, BLUEPRINT_UNLUA_BIND_CAPABILITY],
    operation_results: operations.map(({ opId }) => ({ opId, status: 'ok', mutation_attempted: true, dependency_load_attempted: false })),
    end_boundary: { mode: 'end_boundary', status: 'stable', observations: [observed] },
    compile: { status: 'not_attempted' },
  };
  assert.equal(parse(receipt).end_boundary.status, 'stable');
  assert.throws(() => parse({ ...receipt, capabilities: [OPERATION_CAPABILITIES.blueprint_batch] }), /capability/);
  const duplicateObservation = { ...observed, op_id: 'first' };
  assert.throws(() => parse({ ...receipt, end_boundary: { ...receipt.end_boundary, observations: [duplicateObservation, observed] } }), /projection/);
  const stale = { kind: 'unlua_binding', module: operations[0].module };
  assert.throws(() => parse({ ...receipt, end_boundary: { ...receipt.end_boundary, observations: [{ ...observed, baseline: stale, actual: stale }] } }), /baseline/);
  const drift = { ...receipt, status: 'error', error: 'blueprint_batch_end_boundary_changed', end_boundary: { ...receipt.end_boundary, status: 'changed', observations: [{ ...observed, actual: stale }] } };
  assert.equal(parse(drift).end_boundary.status, 'changed');
  assert.throws(() => parse({ ...drift, capabilities: [OPERATION_CAPABILITIES.blueprint_batch] }), /capability/);
});

test('widget_set_variable and widget_animation_playback_range receipts enforce projection, detach-drop, and capabilities', () => {
  const widgetPath = asset + '.NewBP:WidgetTree.Img';
  const rootPath = asset + '.NewBP:WidgetTree.Canvas';
  const animPath = asset + '.NewBP:animClose';
  const ops = [
    { opId: 'sv1', op: 'widget_set_variable', widget: { name: 'Img' }, expected: true, value: false },
    { opId: 'sv2', op: 'widget_set_variable', widget: { name: 'Img' }, expected: false, value: true },
    { opId: 'sv_det', op: 'widget_set_variable', widget: { path: widgetPath }, expected: true, value: false },
    { opId: 'det', op: 'widget_detach', widget: { path: widgetPath }, expectedParent: { path: rootPath } },
    {
      opId: 'ar', op: 'widget_animation_playback_range', animation: { path: animPath },
      expected: { lower: { type: 'inclusive', frame: -254 }, upper: { type: 'exclusive', frame: 120001 } },
      value: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'exclusive', frame: 120001 } },
    },
  ];
  const request = publicRequest('ue427_edit', { action: 'batch', project, session, asset, batch: { expectedDirty: false, operations: ops } });
  const parse = value => parseReceipt(JSON.stringify(value), { request, requestId });
  const varObs2 = { kind: 'widget_variable', path: widgetPath, is_variable: true };
  const absent = { kind: 'widget_absent' };
  const animObs = { kind: 'widget_animation_playback_range', path: animPath, playback_range: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'exclusive', frame: 120001 } } };
  const receipt = {
    ...inputs[0][1],
    capabilities: [OPERATION_CAPABILITIES.blueprint_batch, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY],
    operation_results: ops.map(({ opId }) => ({ opId, status: 'ok', mutation_attempted: true, dependency_load_attempted: false })),
    end_boundary: {
      mode: 'end_boundary', status: 'stable',
      observations: [
        { op_id: 'sv2', status: 'observed', baseline: varObs2, actual: varObs2 },
        { op_id: 'det', status: 'observed', baseline: absent, actual: absent },
        { op_id: 'ar', status: 'observed', baseline: animObs, actual: animObs },
      ],
    },
  };
  assert.equal(parse(receipt).end_boundary.status, 'stable');
  assert.throws(() => parse({ ...receipt, capabilities: [OPERATION_CAPABILITIES.blueprint_batch, WIDGET_SET_VARIABLE_CAPABILITY] }), /capability/);
  assert.throws(() => parse({ ...receipt, capabilities: [OPERATION_CAPABILITIES.blueprint_batch, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY] }), /capability/);
  assert.throws(() => parse({ ...receipt, end_boundary: { ...receipt.end_boundary, observations: receipt.end_boundary.observations.slice(1) } }), /projection/);
  const badVarObs = { ...varObs2, path: '' };
  assert.throws(() => parse({ ...receipt, end_boundary: { ...receipt.end_boundary, observations: [{ op_id: 'sv2', status: 'observed', baseline: badVarObs, actual: badVarObs }, receipt.end_boundary.observations[1], receipt.end_boundary.observations[2]] } }), /end boundary value/);
  const badAnimObs = { ...animObs, path: '' };
  assert.throws(() => parse({ ...receipt, end_boundary: { ...receipt.end_boundary, observations: [receipt.end_boundary.observations[0], receipt.end_boundary.observations[1], { op_id: 'ar', status: 'observed', baseline: badAnimObs, actual: badAnimObs }] } }), /end boundary value/);
});
