import { snapshot } from '../edit-operations.mjs';
import { dataScalarValue } from './data-scalar-container.mjs';
import { dataStructValue, sameDataStructShape } from './data-struct.mjs';
import { dataContainerValue } from './data-container.mjs';
import { dataReferenceValue } from './data-reference.mjs';
import { dataRowValue } from './data-row.mjs';

const exact = (v, required, optional = []) => v && typeof v === 'object' && !Array.isArray(v) && required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && v.trim() === v && !/[\x00-\x1f\x7f-\x9f]/.test(v);
const path = v => text(v, 1024) && v.startsWith('/');
const guid = v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) && /[1-9a-f]/.test(v);
function target(v) {
  if (!exact(v, ['field', 'owner'], ['row', 'rowStruct', 'rowStructGuid', 'fieldGuid']) || !text(v.field, 256) || !path(v.owner)) return false;
  if (!Object.hasOwn(v, 'row')) return !['rowStruct', 'rowStructGuid', 'fieldGuid'].some(k => Object.hasOwn(v, k));
  if (!text(v.row, 256) || !path(v.rowStruct)) return false;
  return Object.hasOwn(v, 'rowStructGuid') === Object.hasOwn(v, 'fieldGuid') && (!Object.hasOwn(v, 'fieldGuid') || (guid(v.rowStructGuid) && guid(v.fieldGuid)));
}
const rowTarget = v => exact(v, ['row', 'rowStruct'], ['rowStructGuid']) && text(v.row, 256) && v.row.toLowerCase() !== 'none' && path(v.rowStruct) && (!Object.hasOwn(v, 'rowStructGuid') || guid(v.rowStructGuid));
export function preflightDataBatchInput(input) {
  const seen = new WeakSet(); let remaining = 4096;
  function visit(value, depth) {
    if (--remaining < 0 || depth > 32 || (typeof value === 'string' && value.length > 2048)) throw new TypeError('invalid data batch size');
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) throw new TypeError('invalid data batch data'); seen.add(value);
    if (Array.isArray(value) && value.length > 64) throw new TypeError('invalid data batch data');
    const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
    if (!Array.isArray(value) && keys.length > 16) throw new TypeError('invalid data batch data');
    for (const key of keys) { if (key === 'length' && Array.isArray(value)) continue; const descriptor = descriptors[key]; if (!Object.hasOwn(descriptor, 'value')) throw new TypeError('invalid data batch data'); visit(descriptor.value, depth + 1); }
    seen.delete(value);
  }
  visit(input, 0);
}
export function parseDataBatch(input) {
  preflightDataBatchInput(input);
  const batch = snapshot(input, 0, 'data batch', 32);
  if (!exact(batch, ['expectedDirty', 'operations']) || typeof batch.expectedDirty !== 'boolean' || !Array.isArray(batch.operations) || batch.operations.length < 1 || batch.operations.length > 64) throw new TypeError('invalid data batch');
  const ids = new Set();
  for (const item of batch.operations) {
    const rowOperation = item?.op === 'add_row' || item?.op === 'delete_row';
    if (rowOperation) { const required = item.op === 'add_row' ? ['opId', 'op', 'target', 'sourceRow', 'expected'] : ['opId', 'op', 'target', 'expected']; if (!exact(item, required) || !rowTarget(item.target) || !dataRowValue(item.expected) || item.expected.structPath !== item.target.rowStruct || item.expected.structGuid !== item.target.rowStructGuid || (item.op === 'add_row' && (!text(item.sourceRow, 256) || item.sourceRow.toLowerCase() === 'none' || item.sourceRow.toLowerCase() === item.target.row.toLowerCase()))) throw new TypeError('invalid row operation'); }
    else if (!exact(item, ['opId', 'op', 'target', 'expected', 'value']) || !target(item.target)) throw new TypeError('invalid data operation');
    if (typeof item.opId !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.opId) || ids.has(item.opId)) throw new TypeError('invalid data operation');
    if (rowOperation) { ids.add(item.opId); continue; }
    if (item.op === 'set_scalar') { if (!dataScalarValue(item.expected) || !dataScalarValue(item.value) || item.expected.type !== item.value.type || item.expected.enumPath !== item.value.enumPath) throw new TypeError('invalid data scalar'); }
    else if (item.op === 'set_struct') { const counter = { work: 0 }; if (item.expected?.type !== 'struct' || item.value?.type !== 'struct' || !dataStructValue(item.expected, counter) || !dataStructValue(item.value, counter) || !sameDataStructShape(item.expected, item.value)) throw new TypeError('invalid data structure'); }
    else if (item.op === 'set_container') { if (!dataContainerValue(item.expected) || !dataContainerValue(item.value) || item.expected.type !== item.value.type || item.expected.structPath !== item.value.structPath || item.expected.structGuid !== item.value.structGuid || item.expected.elementType !== item.value.elementType || item.expected.keyType !== item.value.keyType || item.expected.valueType !== item.value.valueType) throw new TypeError('invalid data container'); }
    else if (item.op === 'set_reference') { if (!dataReferenceValue(item.expected) || !dataReferenceValue(item.value) || item.expected.type !== item.value.type || item.expected.classPath !== item.value.classPath) throw new TypeError('invalid data reference'); }
    else throw new TypeError('invalid data operation');
    ids.add(item.opId);
  }
  return Object.freeze(batch);
}
