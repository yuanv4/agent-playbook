import { snapshot } from '../edit-operations.mjs';

export const DATA_EDIT_CAPABILITY = 'datatable_scalar_edit_v1';
export const UDS_IDENTITY_CAPABILITY = 'uds_schema_identity_v1';
export const validDataGuid = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && value !== '00000000000000000000000000000000';
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export const dataScalar = (value, type) => type === 'BoolProperty' ? typeof value === 'boolean' : type === 'IntProperty' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;

export function dataEdit(item) {
  item = snapshot(item);
  const keys = ['op', 'expected_dirty', 'row_struct', 'row_struct_guid', 'row_name', 'property_name', 'property_guid', 'expected_type', 'expected_value', 'value'];
  if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== keys.length || keys.some(key => !Object.hasOwn(item, key)) ||
      item.op !== 'set_existing_row_scalar' || typeof item.expected_dirty !== 'boolean' ||
      typeof item.row_struct !== 'string' || item.row_struct.length > 1024 || !/^\/(?:[^\s./\\\x00-\x1f\x7f-\x9f]+\/)*[^\s./\\\x00-\x1f\x7f-\x9f]+\.[^\s./\\\x00-\x1f\x7f-\x9f]+$/.test(item.row_struct) ||
      !validDataGuid(item.row_struct_guid) || !validDataGuid(item.property_guid) || !name(item.row_name) || !name(item.property_name) ||
      !dataScalar(item.expected_value, item.expected_type) || !dataScalar(item.value, item.expected_type)) throw new TypeError('invalid DataTable scalar edit fields');
  return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
}

export const dataEditSchemas = ['IntProperty', 'BoolProperty'].map(type => {
  const scalar = type === 'BoolProperty' ? { type: 'boolean' } : { type: 'integer', minimum: -2147483648, maximum: 2147483647 };
  const guid = { type: 'string', pattern: '^[0-9a-f]{32}$', description: 'Exact nonzero lowercase digits32 GUID from data inspection.' };
  const properties = {
    op: { type: 'string', enum: ['set_existing_row_scalar'] }, expected_dirty: { type: 'boolean' },
    row_struct: { type: 'string', description: 'Exact loaded UserDefinedStruct object path from data inspection.' }, row_struct_guid: guid,
    row_name: { type: 'string', minLength: 1, maxLength: 128 }, property_name: { type: 'string', minLength: 1, maxLength: 128, description: 'Real top-level reflected property name, not display name.' }, property_guid: guid,
    expected_type: { type: 'string', enum: [type] }, expected_value: scalar, value: scalar,
  };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
});
