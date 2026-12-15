import { scalar } from './blueprint-batch-schema.mjs';
const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const text = { type: 'string', minLength: 1, maxLength: 256 };
const path = { type: 'string', minLength: 1, maxLength: 1024, pattern: '^/' };
const guid = { type: 'string', pattern: '^[0-9a-f]{32}$' };
const field = { field: text, owner: path };
const selector = { oneOf: [object(field, ['field', 'owner']), object({ ...field, row: text, rowStruct: path }, ['field', 'owner', 'row', 'rowStruct']), object({ ...field, row: text, rowStruct: path, rowStructGuid: guid, fieldGuid: guid }, ['field', 'owner', 'row', 'rowStruct', 'rowStructGuid', 'fieldGuid'])] };
const scalarType = { enum: ['bool', 'int', 'float', 'name', 'string'] };
const scalarContainer = { oneOf: [object({ type: { enum: ['scalar_array', 'scalar_set'] }, elementType: scalarType, values: { type: 'array', maxItems: 64, items: scalar } }, ['type', 'elementType', 'values']), object({ type: { enum: ['scalar_map'] }, keyType: scalarType, valueType: scalarType, values: { type: 'array', maxItems: 64, items: object({ key: scalar, value: scalar }, ['key', 'value']) } }, ['type', 'keyType', 'valueType', 'values'])] };
const struct = depth => object({
  type: { enum: ['struct'] }, structPath: path, structGuid: guid,
  fields: { type: 'object', minProperties: 1, maxProperties: 16, additionalProperties: object({ owner: path, fieldGuid: guid, value: depth === 4 ? { oneOf: [scalar, scalarContainer] } : { oneOf: [scalar, scalarContainer, struct(depth + 1)] } }, ['owner', 'value']) },
}, ['type', 'structPath', 'fields']);
const integer = { type: 'integer', minimum: -2147483648, maximum: 2147483647 };
const container = { oneOf: [
  ...scalarContainer.oneOf,
  object({ type: { enum: ['struct_array'] }, structPath: path, structGuid: guid, values: { type: 'array', maxItems: 64, items: struct(0) } }, ['type', 'structPath', 'values']),
  object({ type: { enum: ['int_struct_map'] }, structPath: path, structGuid: guid, values: { type: 'array', maxItems: 64, items: object({ key: integer, value: struct(0) }, ['key', 'value']) } }, ['type', 'structPath', 'values']),
] };
const reference = object({ type: { enum: ['hard_ref', 'soft_ref'] }, classPath: path, objectPath: { type: 'string', maxLength: 1024 } }, ['type', 'classPath', 'objectPath']);
const rowValue = object({ type: { enum: ['row'] }, structPath: path, structGuid: guid, fields: { type: 'object', minProperties: 1, maxProperties: 16, additionalProperties: object({ owner: path, fieldGuid: guid, value: { oneOf: [scalar, struct(0), container, reference] } }, ['owner', 'value']) } }, ['type', 'structPath', 'fields']);
const rowSelector = { oneOf: [object({ row: text, rowStruct: path }, ['row', 'rowStruct']), object({ row: text, rowStruct: path, rowStructGuid: guid }, ['row', 'rowStruct', 'rowStructGuid'])] };
const id = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,99}$' };
const operation = { oneOf: [
  object({ opId: id, op: { enum: ['set_scalar'] }, target: selector, expected: scalar, value: scalar }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_struct'] }, target: selector, expected: struct(0), value: struct(0) }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_container'] }, target: selector, expected: container, value: container }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_reference'] }, target: selector, expected: reference, value: reference }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['add_row'] }, target: rowSelector, sourceRow: text, expected: rowValue }, ['opId', 'op', 'target', 'sourceRow', 'expected']),
  object({ opId: id, op: { enum: ['delete_row'] }, target: rowSelector, expected: rowValue }, ['opId', 'op', 'target', 'expected']),
] };
export const dataBatchSchema = object({ expectedDirty: { type: 'boolean' }, operations: { type: 'array', minItems: 1, maxItems: 64, items: operation } }, ['expectedDirty', 'operations']);
