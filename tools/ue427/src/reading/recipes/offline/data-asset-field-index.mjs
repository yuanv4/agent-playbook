import { defineOfflineRecipe } from './recipe.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { uniqueNames, sameNames } from '../../../data/data-field-names-internal.mjs';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const ascii = x => text(x) && /^[\x20-\x7e]+$/.test(x);

/** Index a single unauthenticated receipt; budgets do not bound JSON parsing heap. */
export function indexDataAssetFields({ text: input, project, session, asset, build, requestId, maxInputBytes, maxFields }) {
  if (![project, session, asset, build, requestId].every(text) || typeof input !== 'string') throw new TypeError('invalid identity or receipt');
  if (![maxInputBytes, maxFields].every(n => Number.isSafeInteger(n) && n >= 0)) throw new TypeError('invalid budget');
  const input_bytes = Buffer.byteLength(input, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const request = { operation: 'inspect', view: 'data', project, session, asset };
  const r = readOfflineObservation(input, envelope => {
    if (object(envelope) && Object.hasOwn(envelope, 'requested_property_names')) request.propertyNames = envelope.requested_property_names;
    return { request, requestId, build };
  });
  if (r.asset_kind !== 'data_asset') throw new TypeError('receipt is not a data asset');
  const { schema, properties } = r.data;
  const schemaNames = schema.map(s => object(s) ? s.name : null);
  const propertyNames = properties.map(p => object(p) ? p.name : null);
  const filterValid = request.propertyNames === undefined ||
    (Array.isArray(request.propertyNames) && request.propertyNames.length > 0 && request.propertyNames.length <= 128 && uniqueNames(request.propertyNames) &&
     sameNames(schemaNames, request.propertyNames) && Array.isArray(r.unmatched_property_names) && r.unmatched_property_names.length === 0 &&
     Array.isArray(r.unexamined_property_names) && r.unexamined_property_names.length === 0);
  const shapeValid = uniqueNames(schemaNames) && uniqueNames(propertyNames) && sameNames(schemaNames, propertyNames) &&
    schema.every(s => object(s) && ascii(s.type) && Number.isSafeInteger(s.array_dim) && s.array_dim > 0) &&
    properties.every(p => object(p) && Object.keys(p).length === 2 && Object.hasOwn(p, 'name') && Object.hasOwn(p, 'value') &&
      !(object(p.value) && Object.hasOwn(p.value, 'omitted'))) && filterValid &&
    r.data.schema_complete === true && r.data.budget_exhausted === false && r.complete_for_scope === true;
  const names = [...new Set([...schemaNames, ...propertyNames].filter(n => typeof n === 'string'))];
  const fields = names.slice(0, maxFields).map(n => {
    const s = schema.find(item => object(item) && item.name === n);
    return { name: n, schema_type: typeof s?.type === 'string' ? s.type : null,
      array_dim: Number.isSafeInteger(s?.array_dim) ? s.array_dim : null,
      status: shapeValid ? 'observed_name_match' : 'unknown' };
  });
  return { project, session, asset, build, request_id: requestId, input_bytes, fields,
    truncated: names.length > maxFields, limitations: [OFFLINE_TRUST_LIMITATION,
      'Exact ASCII name and type candidates are receipt-local, not proof of identity, freshness, completeness, or edit safety. Values are not returned; value types, usability, and nested omitted markers are not validated.',
      'The requested property filter is taken from the receipt and does not prove the original request. Missing, ambiguous, omitted or incomplete evidence is unknown.',
      'Budgets bound receipt text bytes and output field count, not parsing heap or output bytes; caller-supplied identity strings are echoed outside the receipt byte budget.'] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.data.asset-fields', view: 'data', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxFields"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, text: observations[0].text }),
  execute: indexDataAssetFields,
});
