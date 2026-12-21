import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';

const project = resolve('Fixture.uproject'), session = 'session-A', requestId = 'request-A', asset = '/Game/Maps/TestMap';
const actorPath = '/Game/Maps/TestMap.TestMap:PersistentLevel.ActorA';
const parentPath = '/Game/Maps/TestMap.TestMap:PersistentLevel.ParentA';
const base = {
  schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory',
  status: 'ok', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.actor_batch],
  asset: asset + '.TestMap', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false,
  saved: false, possibly_modified: true, possibly_modified_asset: asset, undo: 'single_group_not_rollback',
};

for (const op of [
  { opId: 'spawn', op: 'spawn_actor', classPath: '/Script/Engine.Actor' },
  { opId: 'delete', op: 'delete_actor', actor: { objectPath: actorPath } },
]) {
  test(`${op.op} accepts native lifecycle receipts and detects changed existence`, () => {
    const req = publicRequest('ue427_actor_batch', { project, session, asset, batch: { expectedDirty: false, operations: [op] } });
    const observation = { kind: op.op === 'spawn_actor' ? 'spawn' : 'delete', actor_path: actorPath, exists: op.op === 'spawn_actor' };
    const receipt = {
      ...base,
      operation_results: [{ op_id: op.opId, status: 'ok', actor_path: actorPath, mutation_attempted: true, write_attempted: true }],
      end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: op.opId, status: 'observed', baseline: observation, actual: observation }] },
    };
    const parse = value => parseReceipt(JSON.stringify(value), { request: req, requestId });
    assert.equal(parse(receipt).status, 'ok');
    const wrongBaseline = structuredClone(receipt);
    wrongBaseline.end_boundary.observations[0].baseline = { ...observation, exists: !observation.exists };
    assert.throws(() => parse(wrongBaseline), /invalid actor lifecycle baseline/);
    const changed = structuredClone(receipt);
    changed.status = 'error';
    changed.error = 'actor_batch_end_boundary_changed';
    changed.end_boundary.status = 'changed';
    changed.end_boundary.observations[0].actual = { ...observation, exists: !observation.exists };
    assert.equal(parse(changed).end_boundary.status, 'changed');
    changed.end_boundary.observations[0].actual.exists = 'false';
    assert.throws(() => parse(changed), /invalid actor end boundary value/);
    const missingPath = structuredClone(receipt);
    delete missingPath.operation_results[0].actor_path;
    assert.throws(() => parse(missingPath), /invalid actor batch ok operation/);
    if (op.actor) {
      const wrongPath = structuredClone(receipt);
      wrongPath.operation_results[0].actor_path = parentPath;
      assert.throws(() => parse(wrongPath), /actor batch operation path mismatch/);
    }
  });
}

test('ue427_actor_batch validates transform, property, and attachment requests', () => {
  const req = publicRequest('ue427_actor_batch', {
    project, session, asset,
    batch: {
      expectedDirty: false,
      operations: [
        { opId: 't1', op: 'set_transform', actor: { objectPath: actorPath }, space: 'relative', expected: { location: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, value: { location: [10, 20, 30], rotation: [0, 90, 0], scale: [1, 1, 1] } },
        { opId: 'p1', op: 'set_property', actor: { label: 'ActorA' }, property: 'CustomTimeDilation', expected: { type: 'float', value: 1 }, value: { type: 'float', value: 2 } },
        { opId: 'a1', op: 'set_attachment', actor: { objectPath: actorPath }, expectedParent: null, parent: { objectPath: parentPath }, socket: '', keepWorldTransform: true },
      ],
    },
  });
  assert.equal(req.operation, 'actor_batch');
  assert.equal(req.batch.operations.length, 3);
  assert.throws(() => publicRequest('ue427_actor_batch', { project, session, asset: '/Engine/Maps/Entry', batch: req.batch }));
  assert.throws(() => publicRequest('ue427_actor_batch', { project, session, asset, batch: { expectedDirty: false, operations: [{ opId: 'bad', op: 'set_transform', actor: { label: 'A' }, space: 'relative', expected: { location: [0.1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, value: { location: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }] } }));
  assert.throws(() => publicRequest('ue427_actor_batch', { project, session, asset, batch: { expectedDirty: false, operations: [{ opId: 'badSock', op: 'set_attachment', actor: { label: 'A' }, parent: null, socket: 'Hand' }] } }));
});

test('actor_batch_v1 receipt validates end_boundary, projection, and failure semantics', () => {
  const req = publicRequest('ue427_actor_batch', {
    project, session, asset,
    batch: {
      expectedDirty: false,
      operations: [
        { opId: 't1', op: 'set_transform', actor: { objectPath: actorPath }, space: 'relative', expected: { location: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, value: { location: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
        { opId: 't2', op: 'set_transform', actor: { objectPath: actorPath }, space: 'relative', expected: { location: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, value: { location: [25, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
        { opId: 'p1', op: 'set_property', actor: { objectPath: actorPath }, property: 'CustomTimeDilation', expected: { type: 'float', value: 1 }, value: { type: 'float', value: 2 } },
        { opId: 'a1', op: 'set_attachment', actor: { objectPath: actorPath }, expectedParent: null, parent: { objectPath: parentPath } },
      ],
    },
  });
  const tObs = { kind: 'transform', actor_path: actorPath, space: 'relative', transform: { location: [25, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const pObs = { kind: 'property', actor_path: actorPath, target_path: actorPath, property: 'CustomTimeDilation', value: { type: 'float', value: 2 } };
  const aObs = { kind: 'attachment', actor_path: actorPath, parent_path: parentPath, socket: '' };
  const okReceipt = {
    ...base,
    operation_results: [
      { op_id: 't1', status: 'ok', actor_path: actorPath, target_path: actorPath, mutation_attempted: true, write_attempted: true },
      { op_id: 't2', status: 'ok', actor_path: actorPath, target_path: actorPath, mutation_attempted: true, write_attempted: true },
      { op_id: 'p1', status: 'ok', actor_path: actorPath, target_path: actorPath, mutation_attempted: true, write_attempted: true },
      { op_id: 'a1', status: 'ok', actor_path: actorPath, target_path: actorPath, mutation_attempted: true, write_attempted: true },
    ],
    end_boundary: {
      mode: 'end_boundary', status: 'stable',
      observations: [
        { op_id: 't2', status: 'observed', baseline: tObs, actual: tObs },
        { op_id: 'p1', status: 'observed', baseline: pObs, actual: pObs },
        { op_id: 'a1', status: 'observed', baseline: aObs, actual: aObs },
      ],
    },
  };
  assert.equal(parseReceipt(JSON.stringify(okReceipt), { request: req, requestId }).status, 'ok');
  const missingTarget = structuredClone(okReceipt);
  delete missingTarget.operation_results[0].target_path;
  assert.throws(() => parseReceipt(JSON.stringify(missingTarget), { request: req, requestId }), /invalid actor batch ok operation/);
  assert.throws(() => parseReceipt(JSON.stringify({ ...okReceipt, target_load_attempted: true }), { request: req, requestId }));
  assert.throws(() => parseReceipt(JSON.stringify({ ...okReceipt, saved: true }), { request: req, requestId }));
  assert.throws(() => parseReceipt(JSON.stringify({ ...okReceipt, end_boundary: { ...okReceipt.end_boundary, status: 'changed' } }), { request: req, requestId }));
  const changedReceipt = {
    ...okReceipt, status: 'error', error: 'actor_batch_end_boundary_changed',
    end_boundary: {
      mode: 'end_boundary', status: 'changed',
      observations: [
        { op_id: 't2', status: 'observed', baseline: tObs, actual: { ...tObs, transform: { ...tObs.transform, location: [99, 0, 0] } } },
        { op_id: 'p1', status: 'observed', baseline: pObs, actual: pObs },
        { op_id: 'a1', status: 'observed', baseline: aObs, actual: aObs },
      ],
    },
  };
  assert.equal(parseReceipt(JSON.stringify(changedReceipt), { request: req, requestId }).end_boundary.status, 'changed');
  const wrongActorObs = { ...tObs, actor_path: '/Game/OTHER.OTHER:PersistentLevel.B' };
  assert.throws(() => parseReceipt(JSON.stringify({ ...okReceipt, end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 't2', status: 'observed', baseline: wrongActorObs, actual: wrongActorObs }, { op_id: 'p1', status: 'observed', baseline: pObs, actual: pObs }, { op_id: 'a1', status: 'observed', baseline: aObs, actual: aObs }] } }), { request: req, requestId }));
  const badFloatObs = { ...pObs, value: { type: 'float', value: 0.1 } };
  assert.throws(() => parseReceipt(JSON.stringify({ ...okReceipt, end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 't2', status: 'observed', baseline: tObs, actual: tObs }, { op_id: 'p1', status: 'observed', baseline: badFloatObs, actual: badFloatObs }, { op_id: 'a1', status: 'observed', baseline: aObs, actual: aObs }] } }), { request: req, requestId }));
});
