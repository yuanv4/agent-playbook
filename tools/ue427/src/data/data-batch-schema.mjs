import { opId as id, scalar } from '../blueprint/blueprint-batch-schema.mjs';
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
const structValue = struct(1); // Depth 4 fields must end at a scalar or scalar container.
const integer = { type: 'integer', minimum: -2147483648, maximum: 2147483647 };
const container = { oneOf: [
  ...scalarContainer.oneOf,
  object({ type: { enum: ['struct_array'] }, structPath: path, structGuid: guid, values: { type: 'array', maxItems: 64, items: structValue } }, ['type', 'structPath', 'values']),
  object({ type: { enum: ['int_struct_map'] }, structPath: path, structGuid: guid, values: { type: 'array', maxItems: 64, items: object({ key: integer, value: structValue }, ['key', 'value']) } }, ['type', 'structPath', 'values']),
] };
const reference = object({ type: { enum: ['hard_ref', 'soft_ref'] }, classPath: path, objectPath: { type: 'string', maxLength: 1024 } }, ['type', 'classPath', 'objectPath']);
const rowValue = object({ type: { enum: ['row'] }, structPath: path, structGuid: guid, fields: { type: 'object', minProperties: 1, maxProperties: 16, additionalProperties: object({ owner: path, fieldGuid: guid, value: { oneOf: [scalar, structValue, container, reference] } }, ['owner', 'value']) } }, ['type', 'structPath', 'fields']);
const rowSelector = { oneOf: [object({ row: text, rowStruct: path }, ['row', 'rowStruct']), object({ row: text, rowStruct: path, rowStructGuid: guid }, ['row', 'rowStruct', 'rowStructGuid'])] };
const operation = { discriminator: { propertyName: 'op' }, oneOf: [
  object({ opId: id, op: { enum: ['set_scalar'] }, target: selector, expected: scalar, value: scalar }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_struct'] }, target: selector, expected: structValue, value: structValue }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_container'] }, target: selector, expected: container, value: container }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['set_reference'] }, target: selector, expected: reference, value: reference }, ['opId', 'op', 'target', 'expected', 'value']),
  object({ opId: id, op: { enum: ['add_row'] }, target: rowSelector, sourceRow: text, expected: rowValue }, ['opId', 'op', 'target', 'sourceRow', 'expected']),
  object({ opId: id, op: { enum: ['delete_row'] }, target: rowSelector, expected: rowValue }, ['opId', 'op', 'target', 'expected']),
] };
export const dataBatchSchema = object({ expectedDirty: { type: 'boolean' }, operations: { type: 'array', minItems: 1, maxItems: 64, items: operation } }, ['expectedDirty', 'operations']);

// Reference repeated value shapes by name so even a nested row fits a discovery reply.
export function dataOperationSchema(item) {
  const shared = new Map(Object.entries({ scalar, scalarContainer, structValue, container, rowValue }).map(([key, value]) => [value, key]));
  const definitions = {};
  function encode(root) {
    return JSON.parse(JSON.stringify(root, (key, value) => {
      if (!key || !shared.has(value)) return value;
      const name = shared.get(value);
      definitions[name] ??= encode(value);
      return { $ref: `#/$defs/${name}` };
    }));
  }
  const schema = encode(item);
  if (Object.keys(definitions).length) schema.$defs = definitions;
  return schema;
}
