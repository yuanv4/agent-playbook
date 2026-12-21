import { componentScalar } from '../blueprint/blueprint-batch.mjs';

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v, required, optional = []) => object(v) && required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const text = (v, max, allowEmpty = false) => typeof v === 'string' && (allowEmpty || v.length > 0) && v.length <= max && !/[\x00-\x1f\x7f-\x9f]/.test(v);
const exactFloat32 = n => typeof n === 'number' && Number.isFinite(n) && Number.isFinite(Math.fround(n)) && Math.fround(n) === n;
const exactVec3 = v => Array.isArray(v) && v.length === 3 && v.every(exactFloat32);
const equalJson = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equalJson(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equalJson(a[k], b[k]));
};

function validTransform(v) {
  return exactKeys(v, ['location', 'rotation', 'scale']) && exactVec3(v.location) && exactVec3(v.rotation) && exactVec3(v.scale);
}

function validObservedScalar(v, expected) {
  if (!componentScalar(v) || v.type !== expected.type || v.enumPath !== expected.enumPath) return false;
  if (v.type === 'float') return exactFloat32(v.value);
  return true;
}

function validObservation(v, op, res) {
  if (!object(v)) return false;
  if (op.op === 'set_transform') {
    return exactKeys(v, ['kind', 'actor_path', 'space', 'transform']) && v.kind === 'transform' && v.actor_path === res.actor_path && v.space === op.space && validTransform(v.transform);
  }
  if (op.op === 'set_property') {
    return exactKeys(v, ['kind', 'actor_path', 'target_path', 'property', 'value']) && v.kind === 'property' && v.actor_path === res.actor_path && v.target_path === res.target_path && v.property === op.property && validObservedScalar(v.value, op.value);
  }
  if (op.op === 'set_attachment') {
    return exactKeys(v, ['kind', 'actor_path', 'parent_path', 'socket']) && v.kind === 'attachment' && v.actor_path === res.actor_path && text(v.parent_path, 1024, true) && text(v.socket, 256, true);
  }
  if (op.op === 'spawn_actor') {
    return exactKeys(v, ['kind', 'actor_path', 'exists']) && v.kind === 'spawn' && v.actor_path === res.actor_path && typeof v.exists === 'boolean';
  }
  if (op.op === 'delete_actor') {
    return exactKeys(v, ['kind', 'actor_path', 'exists']) && v.kind === 'delete' && v.actor_path === res.actor_path && typeof v.exists === 'boolean';
  }
  return false;
}

function buildProjection(ops, results) {
  const projected = [];
  const keys = [];
  const pushKey = (entry, key) => {
    for (let j = keys.length - 1; j >= 0; j--) {
      if (keys[j] === key) { keys.splice(j, 1); projected.splice(j, 1); }
    }
    keys.push(key);
    projected.push(entry);
  };
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i], res = results[i];
    if (op.op === 'set_transform') pushKey({ op, res }, 'transform|' + res.actor_path + '|' + op.space);
    else if (op.op === 'set_property') pushKey({ op, res }, 'property|' + res.target_path + '|' + op.property);
    else if (op.op === 'set_attachment') pushKey({ op, res }, 'attachment|' + res.actor_path);
    else if (op.op === 'spawn_actor') pushKey({ op, res }, 'lifecycle|' + res.actor_path);
    else if (op.op === 'delete_actor') pushKey({ op, res }, 'lifecycle|' + res.actor_path);
  }
  return projected;
}

export function assertActorBatchReceipt(value, request) {
  const worldShort = request.asset.slice(request.asset.lastIndexOf('/') + 1);
  const expectedObjectPath = request.asset + '.' + worldShort;
  if (typeof value.asset !== 'string' || value.asset !== expectedObjectPath ||
      typeof value.target_was_resident !== 'boolean' || value.target_load_attempted !== false || value.target_loaded_by_request !== false ||
      value.saved !== false || typeof value.possibly_modified !== 'boolean' || typeof value.possibly_modified_asset !== 'string' ||
      !Array.isArray(value.operation_results) || value.operation_results.length !== request.batch.operations.length) {
    throw new Error('invalid actor batch receipt');
  }
  let stopped = false, failed = false, attempted = false, wrote = false;
  for (let i = 0; i < value.operation_results.length; i++) {
    const item = value.operation_results[i], op = request.batch.operations[i];
    if (!exactKeys(item, ['op_id', 'status', 'mutation_attempted', 'write_attempted'], ['error', 'actor_path', 'target_path']) ||
        item.op_id !== op.opId || !['ok', 'failed', 'not_executed'].includes(item.status) ||
        typeof item.mutation_attempted !== 'boolean' || typeof item.write_attempted !== 'boolean' ||
        (item.write_attempted && !item.mutation_attempted)) {
      throw new Error('invalid actor batch operation receipt');
    }
    if (stopped && item.status !== 'not_executed') throw new Error('actor batch continued after stopping');
    if (item.status === 'not_executed') {
      stopped = true;
      if (item.mutation_attempted || item.write_attempted || Object.hasOwn(item, 'error') || Object.hasOwn(item, 'actor_path') || Object.hasOwn(item, 'target_path')) {
        throw new Error('invalid unexecuted actor operation');
      }
    }
    if (item.status === 'failed') {
      if (failed || !text(item.error, 256)) throw new Error('invalid actor batch failure');
      failed = true; stopped = true;
    } else if (Object.hasOwn(item, 'error')) {
      throw new Error('invalid actor batch error');
    }
    if (item.status === 'ok') {
      const lifecycle = op.op === 'spawn_actor' || op.op === 'delete_actor';
      if (!item.mutation_attempted || !item.write_attempted || !text(item.actor_path, 1024) ||
          ((!lifecycle || Object.hasOwn(item, 'target_path')) && !text(item.target_path, 1024))) {
        throw new Error('invalid actor batch ok operation');
      }
      if (op.op !== 'spawn_actor' && Object.hasOwn(op.actor, 'objectPath') && item.actor_path !== op.actor.objectPath) {
        throw new Error('actor batch operation path mismatch');
      }
    }
    attempted ||= item.mutation_attempted;
    wrote ||= item.write_attempted;
  }
  const boundary = value.end_boundary;
  if (!exactKeys(boundary, ['mode', 'status', 'observations']) || boundary.mode !== 'end_boundary' ||
      !['not_checked', 'stable', 'changed', 'unobservable', 'transaction_changed'].includes(boundary.status) || !Array.isArray(boundary.observations)) {
    throw new Error('invalid actor end boundary');
  }
  const allOk = value.operation_results.every(i => i.status === 'ok');
  if ((!allOk && !['not_checked', 'transaction_changed'].includes(boundary.status)) || (allOk && boundary.status === 'not_checked')) {
    throw new Error('invalid actor end boundary status');
  }
  const expectedProjection = allOk && boundary.status !== 'transaction_changed' ? buildProjection(request.batch.operations, value.operation_results) : [];
  if (boundary.observations.length !== expectedProjection.length) throw new Error('invalid actor end boundary projection');
  let unavailable = false, changed = false;
  for (let i = 0; i < expectedProjection.length; i++) {
    const entry = boundary.observations[i], { op, res } = expectedProjection[i];
    if (!exactKeys(entry, ['op_id', 'status'], ['baseline', 'actual']) || entry.op_id !== op.opId || !['observed', 'unobservable'].includes(entry.status)) {
      throw new Error('invalid actor end boundary observation');
    }
    const hasBefore = Object.hasOwn(entry, 'baseline'), hasAfter = Object.hasOwn(entry, 'actual');
    if (hasBefore && (op.op === 'spawn_actor' || op.op === 'delete_actor') && entry.baseline.exists !== (op.op === 'spawn_actor')) {
      throw new Error('invalid actor lifecycle baseline');
    }
    if ((hasBefore && !validObservation(entry.baseline, op, res)) || (hasAfter && !validObservation(entry.actual, op, res)) || (entry.status === 'observed') !== (hasBefore && hasAfter)) {
      throw new Error('invalid actor end boundary value');
    }
    if (!hasBefore || !hasAfter) unavailable = true;
    else if (!equalJson(entry.baseline, entry.actual)) changed = true;
  }
  if (expectedProjection.length && boundary.status !== (unavailable ? 'unobservable' : changed ? 'changed' : 'stable')) {
    throw new Error('inconsistent actor end boundary');
  }
  if (!['single_group_not_rollback', 'no_group_guaranteed'].includes(value.undo) ||
      (!wrote && value.undo !== 'no_group_guaranteed') ||
      (boundary.status === 'transaction_changed' && value.undo !== 'no_group_guaranteed') ||
      (value.status === 'ok' && wrote && value.undo !== 'single_group_not_rollback')) {
    throw new Error('inconsistent actor batch undo');
  }
  if (attempted !== value.possibly_modified || value.possibly_modified_asset !== (attempted ? request.asset : '')) {
    throw new Error('inconsistent actor batch effects');
  }
  if (value.status === 'ok' && (failed || stopped || !value.target_was_resident || boundary.status !== 'stable')) {
    throw new Error('inconsistent actor batch outcome');
  }
  if (value.status !== 'ok' && allOk && !['changed', 'unobservable', 'transaction_changed'].includes(boundary.status)) {
    throw new Error('inconsistent actor batch failure outcome');
  }
}
