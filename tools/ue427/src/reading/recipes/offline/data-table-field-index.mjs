import { defineOfflineRecipe } from './recipe.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { isAsciiName, uniqueNames, sameNames } from '../../../data/data-field-names-internal.mjs';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const guid = x => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x) && x !== '0'.repeat(32);
const supported = new Set(['BoolProperty', 'ByteProperty', 'Int8Property', 'Int16Property', 'IntProperty', 'Int64Property', 'UInt16Property', 'UInt32Property', 'UInt64Property', 'FloatProperty', 'DoubleProperty', 'NameProperty', 'StrProperty', 'EnumProperty', 'ObjectProperty', 'SoftObjectProperty']);

/** Read one unauthenticated offline receipt; budgets do not bound JSON parsing heap. */
export function indexDataTableFields({ text: input, project, session, asset, build, requestId, rowName, maxInputBytes, maxFields }) {
  if (![project, session, asset, build, requestId, rowName].every(text) || typeof input !== 'string') throw new TypeError('invalid identity or receipt');
  if (![maxInputBytes, maxFields].every(n => Number.isSafeInteger(n) && n >= 0)) throw new TypeError('invalid budget');
  const input_bytes = Buffer.byteLength(input, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const request = { operation: 'inspect', view: 'data', project, session, asset };
  const r = readOfflineObservation(input, envelope => {
    if (object(envelope) && Object.hasOwn(envelope, 'requested_property_names')) request.propertyNames = envelope.requested_property_names;
    if (object(envelope) && Object.hasOwn(envelope, 'requested_row_names')) request.rowNames = envelope.requested_row_names;
    return { request, requestId, build };
  });
  if (r.asset_kind !== 'data_table') throw new TypeError('receipt is not a data table');
  const d = r.data;
  const rows = d.rows;
  const schema = d.schema;
  const id = d.schema_identity;
  const rowNames = rows.map(row => object(row) ? row.name : null);
  const row = rows.find(item => object(item) && item.name === rowName);
  const properties = object(row) && Array.isArray(row.properties) ? row.properties : [];
  const propNames = properties.map(p => object(p) ? p.name : null);
  const schemaNames = schema.map(s => object(s) ? s.name : null);
  const filtersValid = (requested, missing, deferred) => requested === undefined ||
    (Array.isArray(requested) && requested.length >= 1 && requested.length <= 128 && uniqueNames(requested) && Array.isArray(missing) && Array.isArray(deferred) && missing.length === 0 && deferred.length === 0);
  const propertyFilterValid = filtersValid(request.propertyNames, r.unmatched_property_names, r.unexamined_property_names);
  const rowFilterValid = filtersValid(request.rowNames, r.unmatched_row_names, r.unexamined_row_names);
  const schemaValid = uniqueNames(schemaNames) && schema.every(s => object(s) && text(s.type) && Number.isSafeInteger(s.array_dim) && s.array_dim > 0);
  const fields = object(id) && Array.isArray(id.fields) ? id.fields : [];
  const identityValid = object(id) && id.is_user_defined_struct === true && id.identity_valid === true && guid(id.struct_guid) && fields.length === schema.length &&
    fields.every((f, i) => object(f) && f.identity_valid === true && guid(f.guid) && f.name === schemaNames[i]) && new Set(fields.map(f => f.guid)).size === fields.length;
  const rowsValid = uniqueNames(rowNames) && rows.every(item => {
    if (!object(item) || !Array.isArray(item.properties)) return false;
    const names = item.properties.map(p => object(p) ? p.name : null);
    return uniqueNames(names) && sameNames(schemaNames, names) && item.properties.every(p =>
      object(p) && Object.keys(p).length === 2 && Object.hasOwn(p, 'name') && Object.hasOwn(p, 'value') &&
      !(object(p.value) && Object.hasOwn(p.value, 'omitted')));
  });
  const shapeValid = isAsciiName(rowName) && rowsValid && row && schemaValid && schema.every(s => supported.has(s.type) && s.array_dim === 1) && identityValid && propertyFilterValid && rowFilterValid &&
    sameNames(schemaNames, propNames) && (request.rowNames === undefined || sameNames(rowNames, request.rowNames)) &&
    (request.propertyNames === undefined || sameNames(schemaNames, request.propertyNames)) &&
    Number.isSafeInteger(d.row_count) && d.row_count >= rows.length && (request.rowNames !== undefined || d.row_count === rows.length) &&
    d.schema_complete === true && d.budget_exhausted === false && d.rows_truncated === false && r.complete_for_scope === true;
  const names = [...new Set([...schemaNames, ...propNames].filter(n => typeof n === 'string'))];
  const output = names.slice(0, maxFields).map(name => {
    const s = schema.find(item => object(item) && item.name === name);
    const p = properties.find(item => object(item) && item.name === name);
    const f = fields.find(item => object(item) && item.name === name);
    const omitted = object(p?.value) && Object.hasOwn(p.value, 'omitted');
    const status = shapeValid && s && p && f && supported.has(s.type) && s.array_dim === 1 && !omitted ? 'observed_name_match' : 'unknown';
    return { name, schema_type: typeof s?.type === 'string' ? s.type : null, array_dim: Number.isSafeInteger(s?.array_dim) ? s.array_dim : null,
      struct_guid: typeof id?.struct_guid === 'string' ? id.struct_guid : null, field_guid: typeof f?.guid === 'string' ? f.guid : null, status };
  });
  return { project, session, asset, build, request_id: requestId, row_name: rowName, input_bytes, fields: output,
    truncated: names.length > maxFields, limitations: [OFFLINE_TRUST_LIMITATION,
      'Exact ASCII name matches are receipt-local candidates, not proof of identity, freshness, completeness, or edit safety. Values are not returned or rewritten; their type and usability are not validated.',
      'Field GUID uniqueness is checked only among reported selected fields. Unselected-field global uniqueness rests solely on the unauthenticated identity_valid claim, not independent proof.',
      'Only selected receipt scope is examined. Missing, ambiguous, omitted, unsupported, filtered or invalid evidence is unknown. Budgets bound receipt text bytes and output field count, not parsing heap or output bytes; caller-supplied identity strings including row_name are echoed outside the receipt byte budget.'] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.data.table-fields', view: 'data', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxFields"],
  selectors: {"rowName":{"type":"string","minLength":1}},
  required: ["rowName"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, text: observations[0].text }),
  execute: indexDataTableFields,
});
