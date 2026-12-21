import { dataScalarContainerValue, dataScalarValue } from './data-scalar-container.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, required, optional = []) => object(value) && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const path = value => text(value, 1024) && value.startsWith('/');
const guid = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && /[1-9a-f]/.test(value);
export function dataStructValue(value, counter = { work: 0 }, depth = 0) {
  if (++counter.work > 512 || depth > 4 || !object(value)) return false;
  if (value.type !== 'struct' && dataScalarContainerValue(value)) { counter.work += value.values.length * 2; return counter.work <= 512; }
  if (value.type !== 'struct') return dataScalarValue(value);
  if (!exact(value, ['type', 'structPath', 'fields'], ['structGuid']) || !path(value.structPath) || (Object.hasOwn(value, 'structGuid') && !guid(value.structGuid)) || !object(value.fields)) return false;
  const keys = Object.keys(value.fields); if (keys.length < 1 || keys.length > 16 || new Set(keys.map(key => key.toLowerCase())).size !== keys.length) return false;
  return keys.every(key => { const field = value.fields[key]; return text(key, 256) && exact(field, ['owner', 'value'], ['fieldGuid']) && path(field.owner) && Object.hasOwn(value, 'structGuid') === Object.hasOwn(field, 'fieldGuid') && (!Object.hasOwn(field, 'fieldGuid') || guid(field.fieldGuid)) && dataStructValue(field.value, counter, depth + 1); });
}
export function sameDataStructShape(a, b) {
  if (!object(a) || !object(b) || a.type !== b.type) return false;
  if (a.type !== 'struct') return a.enumPath === b.enumPath && a.elementType === b.elementType && a.keyType === b.keyType && a.valueType === b.valueType;
  if (a.structPath !== b.structPath || a.structGuid !== b.structGuid) return false;
  const names = Object.keys(a.fields); return names.length === Object.keys(b.fields).length && names.every(name => Object.hasOwn(b.fields, name) && a.fields[name].owner === b.fields[name].owner && a.fields[name].fieldGuid === b.fields[name].fieldGuid && sameDataStructShape(a.fields[name].value, b.fields[name].value));
}
