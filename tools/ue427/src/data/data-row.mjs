import { componentScalar } from '../blueprint/blueprint-batch.mjs';
import { dataStructValue, sameDataStructShape } from './data-struct.mjs';
import { dataContainerValue, sameDataContainerValue } from './data-container.mjs';
import { dataReferenceValue, sameDataReferenceValue } from './data-reference.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const guid = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && value !== '0'.repeat(32);
const scalar = value => componentScalar(value) && !(value.type !== 'float' && typeof value.value === 'number' && Object.is(value.value, -0)) && (value.type !== 'float' || value.value === Math.fround(value.value));
export function dataRowValue(value) {
  if (!object(value) || Object.keys(value).some(key => !['type', 'structPath', 'structGuid', 'fields'].includes(key)) || value.type !== 'row' || !text(value.structPath, 1024) || !value.structPath.startsWith('/') || (Object.hasOwn(value, 'structGuid') && !guid(value.structGuid)) || !object(value.fields)) return false;
  const entries = Object.entries(value.fields); if (entries.length < 1 || entries.length > 16) return false;
  return entries.every(([name, field]) => text(name, 256) && object(field) && Object.keys(field).every(key => ['owner', 'fieldGuid', 'value'].includes(key)) && text(field.owner, 1024) && field.owner.startsWith('/') && Object.hasOwn(field, 'value') && (Object.hasOwn(value, 'structGuid') ? guid(field.fieldGuid) : !Object.hasOwn(field, 'fieldGuid')) && (scalar(field.value) || dataStructValue(field.value) || dataContainerValue(field.value) || dataReferenceValue(field.value)));
}
export function sameDataRowValue(actual, expected) {
  if (!dataRowValue(actual) || !dataRowValue(expected) || actual.structPath !== expected.structPath || actual.structGuid !== expected.structGuid) return false;
  const keys = Object.keys(expected.fields); if (keys.length !== Object.keys(actual.fields).length) return false;
  return keys.every(name => { const left = actual.fields[name], right = expected.fields[name]; if (!left || left.owner !== right.owner || left.fieldGuid !== right.fieldGuid || left.value.type !== right.value.type) return false; if (scalar(left.value) && scalar(right.value)) return left.value.enumPath === right.value.enumPath && (['name', 'enum'].includes(left.value.type) || left.value.value === right.value.value); if (left.value.type === 'struct') return sameDataStructShape(left.value, right.value); if (['hard_ref', 'soft_ref'].includes(left.value.type)) return sameDataReferenceValue(left.value, right.value); return sameDataContainerValue(left.value, right.value); });
}
