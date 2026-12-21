import { dataStructValue, sameDataStructShape } from './data-struct.mjs';
import { dataScalarContainerValue, sameDataScalarContainerValue } from './data-scalar-container.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 && !Object.is(value, -0);
const path = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value && value.startsWith('/') && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const guid = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && /[1-9a-f]/.test(value);
const pair = value => object(value) && Object.keys(value).length === 2 && Object.hasOwn(value, 'key') && Object.hasOwn(value, 'value') && integer(value.key);
export function dataContainerValue(value) {
  if (dataScalarContainerValue(value)) return true;
  if (!object(value) || !Object.hasOwn(value, 'type') || !Object.hasOwn(value, 'values') || !Array.isArray(value.values) || value.values.length > 64 || Object.keys(value.values).length !== value.values.length) return false;
  const isStruct = value.type === 'struct_array' || value.type === 'int_struct_map';
  if (isStruct) {
    if (Object.keys(value).length !== (Object.hasOwn(value, 'structGuid') ? 4 : 3) || !Object.hasOwn(value, 'structPath') || Object.keys(value).some(key => !['type', 'values', 'structPath', 'structGuid'].includes(key)) || !path(value.structPath) || (Object.hasOwn(value, 'structGuid') && !guid(value.structGuid))) return false;
    const counter = { work: 0 }, matches = item => object(item) && item.type === 'struct' && item.structPath === value.structPath && item.structGuid === value.structGuid && dataStructValue(item, counter);
    if (value.type === 'struct_array') return value.values.every(matches);
    return value.values.every(entry => pair(entry) && matches(entry.value)) && new Set(value.values.map(entry => entry.key)).size === value.values.length;
  }
  return false;
}
export function sameDataContainerValue(a, b) {
  if (dataScalarContainerValue(a) || dataScalarContainerValue(b)) return sameDataScalarContainerValue(a, b);
  if (!dataContainerValue(a) || !dataContainerValue(b) || a.type !== b.type || a.values.length !== b.values.length || a.structPath !== b.structPath || a.structGuid !== b.structGuid) return false;
  if (a.type === 'struct_array') return a.values.every((value, index) => sameDataStructShape(value, b.values[index]));
  const values = new Map(b.values.map(entry => [entry.key, entry.value]));
  return a.values.every(entry => values.has(entry.key) && sameDataStructShape(entry.value, values.get(entry.key)));
}
