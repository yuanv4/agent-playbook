import { readOfflineObservation } from '../protocol.mjs';
import { indexDataAssetFields } from '../reading/recipes/offline/data-asset-field-index.mjs';
import { indexDataTableFields } from '../reading/recipes/offline/data-table-field-index.mjs';
import { receiptQueryArguments, RECEIPT_QUERY_LIMITS, receiptFact, finishReceiptQuery } from '../receipt-query-internal.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const matches = (items, name) => items.filter(item => object(item) && typeof item.name === 'string' && item.name.toLowerCase() === name.toLowerCase());
const present = value => ({ state: 'present', value });

export function queryDataReceipt(input, receiptText) {
  const args = receiptQueryArguments(input);
  if (args.domain !== 'data') throw new TypeError('data receipt query requires data domain');
  if (typeof receiptText !== 'string') throw new TypeError('receipt must be a string');
  if (Buffer.byteLength(receiptText, 'utf8') > RECEIPT_QUERY_LIMITS.maxInputBytes) throw new RangeError('input byte budget exceeded');
  const report = readOfflineObservation(receiptText, header => {
    for (const [key, expected] of [['project', args.project], ['asset', args.asset], ['session', args.session], ['build_id', args.build], ['request_id', args.requestId]]) {
      if (header?.[key] !== expected) throw new Error(`receipt ${key} mismatch`);
    }
    const request = { operation: 'inspect', view: 'data', project: args.project, asset: args.asset, session: args.session };
    if (Object.hasOwn(header, 'requested_property_names')) request.propertyNames = header.requested_property_names;
    if (Object.hasOwn(header, 'requested_row_names')) request.rowNames = header.requested_row_names;
    return { request, requestId: args.requestId, build: args.build };
  });
  const table = report.asset_kind === 'data_table';
  if (table ? args.rowName === undefined : args.rowName !== undefined) throw new TypeError(table ? 'DataTable requires rowName' : 'DataAsset forbids rowName');
  const data = report.data;
  const rows = table ? matches(data.rows, args.rowName) : [];
  const selectedRow = rows.length === 1 && rows[0].name === args.rowName ? rows[0] : undefined;
  const properties = table ? (Array.isArray(selectedRow?.properties) ? selectedRow.properties : []) : data.properties;
  const schemas = matches(data.schema, args.propertyName);
  const props = matches(properties, args.propertyName);
  const schema = schemas.length === 1 && schemas[0].name === args.propertyName ? schemas[0] : undefined;
  const property = props.length === 1 && props[0].name === args.propertyName ? props[0] : undefined;
  const ambiguous = rows.length > 1 || schemas.length > 1 || props.length > 1;
  const status = ambiguous ? 'ambiguous' : property && (!table || selectedRow) ? 'found' : 'unmatched';
  const reasons = [];
  const add = reason => { if (!reasons.includes(reason)) reasons.push(reason); };
  const scope = (kind, name) => {
    const requested = report[`requested_${kind}_names`];
    const unmatched = report[`unmatched_${kind}_names`];
    const unexamined = report[`unexamined_${kind}_names`];
    const includes = names => Array.isArray(names) && names.some(item => item.toLowerCase() === name.toLowerCase());
    if (Array.isArray(requested) && !includes(requested)) add(`${kind}_outside_filter`);
    if (includes(unmatched)) add(`${kind}_unmatched`);
    if (includes(unexamined)) add(`${kind}_unexamined`);
    if (requested !== undefined && !Array.isArray(unexamined)) add(`${kind}_unexamined_unknown`);
  };
  scope('property', args.propertyName);
  if (table) scope('row', args.rowName);
  if (table && !selectedRow) add(rows.length ? 'row_name_mismatch_or_ambiguous' : 'row_missing');
  if (!schema) add(schemas.length ? 'schema_name_mismatch_or_ambiguous' : 'schema_missing');
  if (!property) add(props.length ? 'property_name_mismatch_or_ambiguous' : 'property_missing');
  if (ambiguous) add('ambiguous_selection');
  if (data.schema_complete !== true) add('schema_incomplete');
  if (data.budget_exhausted !== false) add('receipt_budget_exhausted_or_unknown');
  if (table && data.rows_truncated !== false) add('rows_truncated_or_unknown');
  if (report.complete_for_scope !== true) add('scope_incomplete');
  let value = receiptFact(property, 'value');
  if (value.state === 'present' && object(value.value) && Object.hasOwn(value.value, 'omitted')) value = { state: 'omitted', reason: value.value.omitted };
  if (value.state !== 'present') add(`value_${value.state}`);
  const indexArgs = { text: receiptText, project: args.project, asset: args.asset, session: args.session, build: args.build, requestId: args.requestId, maxInputBytes: RECEIPT_QUERY_LIMITS.maxInputBytes, maxFields: data.schema.length + properties.length };
  const index = table ? indexDataTableFields({ ...indexArgs, rowName: args.rowName }) : indexDataAssetFields(indexArgs);
  const candidate = !ambiguous ? index.fields.find(field => field.name === args.propertyName) : undefined;
  if (candidate?.status !== 'observed_name_match') add('field_identity_unknown');
  const selectedFacts = {
    propertyName: property ? present(property.name) : { state: 'missing' },
    ...(table ? { rowName: selectedRow ? present(selectedRow.name) : { state: 'missing' } } : {}),
    value,
    schemaType: receiptFact(schema, 'type'),
    arrayDim: receiptFact(schema, 'array_dim'),
    indexCandidate: candidate ? present(candidate) : { state: 'missing' },
  };
  return finishReceiptQuery(args, report, { status, coverage: { complete: false, reasons }, selectedFacts: ambiguous ? {} : selectedFacts, adjacent: { assetKind: report.asset_kind } }, [
    'Index candidates are exact ASCII receipt-local name/type observations, not proof of identity, freshness, completeness or edit safety.',
    ...(table ? ['DataTable field GUID uniqueness covers reported fields only; unselected-field uniqueness relies on the unauthenticated schema_identity claim.'] : []),
    'Receipt-declared filters do not prove the original request. Missing, ambiguous, omitted, incomplete or unsupported evidence remains unknown.',
    'Stored values are raw receipt evidence; their type and usability are not validated, and nested omission markers are not proof of a usable value.',
    'Budgets bound receipt UTF-8 input and returned JSON bytes, not parsing heap or prior UE acquisition.',
  ]);
}
