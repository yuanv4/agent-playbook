import { componentScalar } from '../blueprint/blueprint-batch.mjs';
import { dataScalarValue } from './data-scalar-container.mjs';
import { dataStructValue, sameDataStructShape } from './data-struct.mjs';
import { dataContainerValue, sameDataContainerValue } from './data-container.mjs';
import { dataReferenceValue, sameDataReferenceValue, validReferenceVerification } from './data-reference.mjs';
import { dataRowValue, sameDataRowValue } from './data-row.mjs';
const same = (actual, expected) => componentScalar(actual) && actual.type === expected.type && actual.enumPath === expected.enumPath && (['enum', 'name'].includes(actual.type) || (actual.type === 'float' ? actual.value === Math.fround(expected.value) : actual.value === expected.value));
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v, required, optional = []) => object(v) && required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const equalJson = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equalJson(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equalJson(a[k], b[k]));
};
const absentRow = v => exactKeys(v, ['type']) && v.type === 'row_absent';
function observationShape(value, op) {
  if (op.op === 'add_row' || op.op === 'delete_row') {
    if (absentRow(value)) return true;
    if (!dataRowValue(value) || value.structPath !== op.target.rowStruct || value.structGuid !== op.target.rowStructGuid) return false;
    const fields = Object.keys(op.expected.fields);
    return fields.length === Object.keys(value.fields).length && fields.every(name => {
      const a = value.fields[name], b = op.expected.fields[name];
      return a && a.owner === b.owner && a.fieldGuid === b.fieldGuid && observedValueShape(a.value, b.value);
    });
  }
  return observedValueShape(value, op.value);
}
function observedValueShape(value, expected) {
  if (!object(value) || value.type !== expected.type) return false;
  if (expected.type === 'struct') return dataStructValue(value) && sameDataStructShape(value, expected);
  if (expected.type === 'hard_ref' || expected.type === 'soft_ref') return dataReferenceValue(value) && value.classPath === expected.classPath;
  if (Array.isArray(expected.values)) return dataContainerValue(value) && ['structPath', 'structGuid', 'elementType', 'keyType', 'valueType'].every(k => value[k] === expected[k]);
  return dataScalarValue(value) && value.enumPath === expected.enumPath;
}
function projection(ops) {
  const result = [];
  for (const op of ops) {
    const rowOp = op.op === 'add_row' || op.op === 'delete_row'; let covered = false;
    for (let i = result.length - 1; i >= 0; i--) {
      const prior = result[i], sameRow = op.target.row !== undefined && prior.target.row === op.target.row;
      if (rowOp && sameRow) result.splice(i, 1);
      else if (!rowOp && sameRow && prior.op === 'add_row') covered = true;
      else if (!rowOp && (op.target.row === undefined) === (prior.target.row === undefined) && (op.target.row === undefined || sameRow) && op.target.field === prior.target.field && op.target.owner === prior.target.owner) result.splice(i, 1);
    }
    if (!covered) result.push(op);
  }
  return result;
}
export function assertDataBatchReceipt(value, request) {
  const objectPath = request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1);
  if (value.asset !== objectPath || !['target_was_resident', 'target_load_attempted', 'target_loaded_by_request'].every(k => typeof value[k] === 'boolean') || (value.target_was_resident && (value.target_load_attempted || value.target_loaded_by_request)) || (value.target_loaded_by_request && !value.target_load_attempted) || typeof value.dependency_load_attempted !== 'boolean' || value.load_may_modify_other_assets !== (value.target_load_attempted || value.dependency_load_attempted) || value.row_aba_detection !== false || value.saved !== false || typeof value.possibly_modified !== 'boolean' || !Array.isArray(value.operation_results) || value.operation_results.length !== request.batch.operations.length) throw new Error('invalid data batch receipt');
  let failed = false, stopped = false, attempted = value.target_load_attempted || value.dependency_load_attempted, wrote = false, dependencyLoaded = false;
  for (let i = 0; i < value.operation_results.length; i++) {
    const item = value.operation_results[i], op = request.batch.operations[i];
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(k => !['op_id', 'status', 'error', 'mutation_attempted', 'modify_attempted', 'write_attempted', 'pre_notification', 'post_notification', 'value_before', 'value_after', 'reference_verification_before', 'reference_verification_after', 'dependency_path', 'dependency_load_attempted', 'dependency_target_returned'].includes(k)) || item.op_id !== op.opId || !['ok', 'failed', 'not_executed'].includes(item.status) || !['mutation_attempted', 'modify_attempted', 'write_attempted', 'pre_notification', 'post_notification'].every(k => typeof item[k] === 'boolean') || (item.modify_attempted && !item.mutation_attempted) || (item.pre_notification && !item.modify_attempted) || (item.post_notification && !item.pre_notification) || (item.write_attempted && !item.pre_notification)) throw new Error('invalid data batch operation result');
    if (stopped && item.status !== 'not_executed') throw new Error('data batch continued after stopping');
    if (item.status === 'not_executed') stopped = true;
    if (item.status === 'failed') { if (failed || typeof item.error !== 'string' || !item.error) throw new Error('invalid data batch failure'); failed = true; stopped = true; }
    else if (Object.hasOwn(item, 'error')) throw new Error('invalid data batch error');
    if (item.status === 'not_executed' && (item.mutation_attempted || item.modify_attempted || item.write_attempted || item.pre_notification || item.post_notification || Object.hasOwn(item, 'value_before') || Object.hasOwn(item, 'value_after'))) throw new Error('invalid unexecuted data operation');
    const dependencyFields = ['dependency_path', 'dependency_load_attempted', 'dependency_target_returned'].filter(key => Object.hasOwn(item, key));
    if (dependencyFields.length && (dependencyFields.length !== 3 || op.op !== 'set_reference' || op.value.type !== 'hard_ref' || item.dependency_path !== op.value.objectPath || typeof item.dependency_load_attempted !== 'boolean' || typeof item.dependency_target_returned !== 'boolean' || (item.dependency_target_returned && !item.dependency_load_attempted))) throw new Error('invalid dependency load effects');
    dependencyLoaded ||= item.dependency_load_attempted === true;
    if (op.op === 'set_reference') {
      for (const phase of ['before', 'after']) { const observed = Object.hasOwn(item, 'value_' + phase), verified = Object.hasOwn(item, 'reference_verification_' + phase); if (observed !== verified || (observed && !validReferenceVerification(item['value_' + phase], item['reference_verification_' + phase], phase === 'after' && item.status === 'ok'))) throw new Error('invalid reference verification'); }
    } else if (Object.hasOwn(item, 'reference_verification_before') || Object.hasOwn(item, 'reference_verification_after')) throw new Error('unexpected reference verification');
    if (item.status === 'ok') {
      const absent = row => row && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length === 1 && row.type === 'row_absent';
      const valid = op.op === 'add_row' ? absent(item.value_before) && sameDataRowValue(item.value_after, op.expected) : op.op === 'delete_row' ? sameDataRowValue(item.value_before, op.expected) && absent(item.value_after) : op.op === 'set_struct' ? dataStructValue(item.value_before) && dataStructValue(item.value_after) && sameDataStructShape(item.value_before, op.expected) && sameDataStructShape(item.value_after, op.value) : op.op === 'set_container' ? sameDataContainerValue(item.value_before, op.expected) && sameDataContainerValue(item.value_after, op.value) : op.op === 'set_reference' ? sameDataReferenceValue(item.value_before, op.expected) && sameDataReferenceValue(item.value_after, op.value) : same(item.value_before, op.expected) && same(item.value_after, op.value);
      if (!valid || (item.write_attempted && !item.post_notification)) throw new Error('invalid data batch observed value');
    }
    attempted ||= item.mutation_attempted || item.write_attempted || item.pre_notification || item.post_notification;
    wrote ||= item.write_attempted;
  }
  const boundary = value.end_boundary;
  if (!exactKeys(boundary, ['mode', 'status', 'observations']) || boundary.mode !== 'end_boundary' || !['not_checked', 'stable', 'changed', 'unobservable', 'transaction_changed'].includes(boundary.status) || !Array.isArray(boundary.observations)) throw new Error('invalid data end boundary');
  const allOk = value.operation_results.every(item => item.status === 'ok');
  if ((!allOk && !['not_checked', 'transaction_changed'].includes(boundary.status)) || (allOk && boundary.status === 'not_checked')) throw new Error('invalid data end boundary status');
  const expectedProjection = allOk && boundary.status !== 'transaction_changed' ? projection(request.batch.operations) : [];
  if (boundary.observations.length !== expectedProjection.length) throw new Error('invalid data end boundary projection');
  let unavailable = false, changed = false;
  for (let i = 0; i < expectedProjection.length; i++) {
    const entry = boundary.observations[i], op = expectedProjection[i];
    if (!exactKeys(entry, ['op_id', 'status'], ['baseline', 'actual']) || entry.op_id !== op.opId || !['observed', 'unobservable'].includes(entry.status)) throw new Error('invalid data end boundary observation');
    const hasBefore = Object.hasOwn(entry, 'baseline'), hasAfter = Object.hasOwn(entry, 'actual');
    if ((hasBefore && !observationShape(entry.baseline, op)) || (hasAfter && !observationShape(entry.actual, op)) || (entry.status === 'observed') !== (hasBefore && hasAfter)) throw new Error('invalid data end boundary value');
    if (!hasBefore || !hasAfter) unavailable = true; else if (!equalJson(entry.baseline, entry.actual)) changed = true;
  }
  if (expectedProjection.length && boundary.status !== (unavailable ? 'unobservable' : changed ? 'changed' : 'stable')) throw new Error('inconsistent data end boundary');
  if ((value.status === 'ok' && boundary.status !== 'stable') || (value.status !== 'ok' && allOk && !['changed', 'unobservable', 'transaction_changed'].includes(boundary.status)) || (boundary.status === 'transaction_changed' && value.undo !== 'no_group_guaranteed')) throw new Error('inconsistent data end boundary outcome');
  if ((value.status === 'ok' && (failed || value.operation_results.some(i => i.status !== 'ok') || !(value.target_was_resident || value.target_loaded_by_request))) || (value.status !== 'ok' && !failed && !allOk && value.operation_results.some(i => i.status !== 'not_executed')) || dependencyLoaded !== value.dependency_load_attempted || attempted !== value.possibly_modified || value.callbacks_may_modify_other_state !== attempted || value.possibly_modified_asset !== (attempted ? request.asset : '') || (!['single_group_not_rollback', 'no_group_guaranteed'].includes(value.undo) || (!wrote && value.undo !== 'no_group_guaranteed') || (value.status === 'ok' && wrote && value.undo !== 'single_group_not_rollback'))) throw new Error('inconsistent data batch effects');
}
