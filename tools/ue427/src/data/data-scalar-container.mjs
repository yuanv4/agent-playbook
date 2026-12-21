import { componentScalar } from '../blueprint/blueprint-batch.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const types = ['bool', 'int', 'float', 'name', 'string'];
export const dataScalarValue = value => componentScalar(value) && !(value.type !== 'float' && typeof value.value === 'number' && Object.is(value.value, -0)) && (value.type !== 'float' || value.value === Math.fround(value.value));
const scalar = (value, type) => dataScalarValue(value) && value.type === type;
const sameScalar = (a, b) => a.type === b.type && (a.type === 'name' || a.value === b.value);
const sameMultiset = (a, b, equal) => { const remaining = [...b]; for (const value of a) { const index = remaining.findIndex(item => equal(value, item)); if (index < 0) return false; remaining.splice(index, 1); } return remaining.length === 0; };
export function dataScalarContainerValue(value) {
  if (!object(value) || !Object.hasOwn(value, 'type') || !Object.hasOwn(value, 'values') || !Array.isArray(value.values) || value.values.length > 64 || Object.keys(value.values).length !== value.values.length) return false;
  if (value.type === 'scalar_array' || value.type === 'scalar_set') return Object.keys(value).length === 3 && Object.hasOwn(value, 'elementType') && types.includes(value.elementType) && value.values.every(item => scalar(item, value.elementType)) && (value.type !== 'scalar_set' || value.elementType === 'name' || new Set(value.values.map(item => item.value)).size === value.values.length);
  if (value.type !== 'scalar_map' || Object.keys(value).length !== 4 || !Object.hasOwn(value, 'keyType') || !Object.hasOwn(value, 'valueType') || !types.includes(value.keyType) || !types.includes(value.valueType)) return false;
  return value.values.every(item => object(item) && Object.keys(item).length === 2 && Object.hasOwn(item, 'key') && Object.hasOwn(item, 'value') && scalar(item.key, value.keyType) && scalar(item.value, value.valueType)) && (value.keyType === 'name' || new Set(value.values.map(item => item.key.value)).size === value.values.length);
}
export function sameDataScalarContainerValue(a, b) {
  if (!dataScalarContainerValue(a) || !dataScalarContainerValue(b) || a.type !== b.type || a.elementType !== b.elementType || a.keyType !== b.keyType || a.valueType !== b.valueType || a.values.length !== b.values.length) return false;
  if (a.type === 'scalar_array') return a.values.every((value, index) => sameScalar(value, b.values[index]));
  if (a.type === 'scalar_set') return sameMultiset(a.values, b.values, sameScalar);
  if (a.keyType === 'name') return sameMultiset(a.values.map(item => item.value), b.values.map(item => item.value), sameScalar);
  return sameMultiset(a.values, b.values, (x, y) => sameScalar(x.key, y.key) && sameScalar(x.value, y.value));
}
