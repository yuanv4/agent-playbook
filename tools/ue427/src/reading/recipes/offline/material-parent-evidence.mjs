import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS } from '../../../contract/wire.mjs';

const packagePattern = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+$/;
const objectPattern = /^(\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+)\.([A-Za-z0-9_]+)$/;
const scope = 'local-material-properties-expression-inputs-or-instance-overrides';
const dynamicFields = ['ScalarParameterValues', 'VectorParameterValues', 'TextureParameterValues', 'RuntimeVirtualTextureParameterValues', 'FontParameterValues'];
const staticFields = ['StaticSwitchParameters', 'StaticComponentMaskParameters', 'TerrainLayerWeightParameters', 'MaterialLayersParameters'];
const text = value => typeof value === 'string' && value.trim().length > 0;

// A package request identifies only its same-named top-level object.
function objectForPackage(packageName) {
  return `${packageName}.${packageName.slice(packageName.lastIndexOf('/') + 1)}`;
}
function packageForObject(path) {
  const match = typeof path === 'string' && objectPattern.exec(path);
  return match && objectForPackage(match[1]) === path ? match[1] : null;
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const omitted = value => object(value) && Object.hasOwn(value, 'omitted');
const numericString = value => typeof value === 'string' && /^-?\d+$/.test(value);
const validInfo = value => object(value) && typeof value.Name === 'string' && (typeof value.Association === 'string') && numericString(value.Index);
const validGuid = value => object(value) && ['A', 'B', 'C', 'D'].every(key => numericString(value[key]));
function validParameter(item, field, isStatic) {
  if (omitted(item)) return true;
  if (!object(item) || !validInfo(item.ParameterInfo) || !validGuid(item.ExpressionGUID)) return false;
  if (isStatic) {
    if (typeof item.bOverride !== 'boolean') return false;
    if (field === 'StaticSwitchParameters') return typeof item.Value === 'boolean';
    if (field === 'StaticComponentMaskParameters') return ['R', 'G', 'B', 'A'].every(key => typeof item[key] === 'boolean');
    if (field === 'TerrainLayerWeightParameters') return numericString(item.WeightmapIndex) && typeof item.bWeightBasedBlend === 'boolean';
    return object(item.Value) && !omitted(item.Value) && ['Layers', 'Blends'].every(key => Array.isArray(item.Value[key]) && item.Value[key].every(value => typeof value === 'string')) && Array.isArray(item.Value.LayerStates) && item.Value.LayerStates.every(value => typeof value === 'boolean');
  }
  if (field === 'FontParameterValues') return typeof item.FontValue === 'string' && numericString(item.FontPage);
  if (field === 'ScalarParameterValues') return typeof item.ParameterValue === 'number' && Number.isFinite(item.ParameterValue);
  if (field === 'VectorParameterValues') return object(item.ParameterValue) && ['R', 'G', 'B', 'A'].every(key => typeof item.ParameterValue[key] === 'number' && Number.isFinite(item.ParameterValue[key]));
  return typeof item.ParameterValue === 'string';
}
function validInputs(inputs) {
  const pending = [inputs];
  while (pending.length) {
    const list = pending.pop();
    if (!Array.isArray(list)) return false;
    for (const item of list) {
      if (omitted(item)) continue;
      if (!object(item) || !text(item.name)) return false;
      if (Object.hasOwn(item, 'inputs')) pending.push(item.inputs);
      else if (!Object.hasOwn(item, 'link') || (item.link !== null && !object(item.link))) return false;
    }
  }
  return true;
}
function uncertain(value) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (item === null) return true;
    if (item && typeof item === 'object') {
      if (!Array.isArray(item) && Object.hasOwn(item, 'omitted')) return true;
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return false;
}

/** Join supplied material receipt JSON strings offline. maxDepth counts emitted
 * layers (including the start); maxRecords counts raw field records, not bytes.
 * Invalid receipt contracts/identities throw; incomplete evidence returns unknown.
 */
export function collectMaterialParentEvidence({ project, session, build, startAsset, receipts, maxInputBytes, maxDepth, maxRecords }) {
  if (![project, session, build].every(text) || !OFFLINE_READ_BUILDS.includes(build) || !Array.isArray(receipts)) throw new TypeError('invalid identity or receipts');
  for (const n of [maxInputBytes, maxDepth, maxRecords]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  if (typeof startAsset !== 'string') throw new TypeError('invalid start asset');
  const start = packagePattern.test(startAsset) ? objectForPackage(startAsset) : startAsset;
  const limitations = [OFFLINE_TRUST_LIMITATION,
    'Receipts are separate observations, not an atomic snapshot; matching project, session and build does not establish unchanged objects.',
    'Instance parameter fields and base-material expressions are reported raw; base-material properties and standalone inputs are not emitted. Parameter identity, inheritance, effective values, absence and override semantics are not inferred.',
    'Input byte budget counts UTF-8 text, not preallocated strings, JSON.parse heap or nesting; record and depth budgets do not bound the size of a raw field or UE collection.',
    'Only exact case-sensitive same-named top-level package/object paths are joined; paths do not prove identity across time.',
  ];
  const result = { project, session, build, start_asset: startAsset, status: 'unknown', reasons: [], layers: [], records: [], input_bytes: 0, limitations };
  const reason = code => { if (!result.reasons.includes(code)) result.reasons.push(code); };
  if (!packageForObject(start)) { reason('unsupported_start_asset'); return result; }
  for (const input of receipts) {
    if (typeof input !== 'string') throw new TypeError('receipts must be JSON strings');
    result.input_bytes += Buffer.byteLength(input, 'utf8');
    if (result.input_bytes > maxInputBytes) { reason('input_bytes_budget'); return result; }
  }
  const byPackage = new Map();
  const requestIds = new Set();
  for (const input of receipts) {
    const r = readOfflineObservation(input, header => {
      if (!header || typeof header !== 'object' || Array.isArray(header) || header.status !== 'ok' || header.project !== project || header.session !== session || header.build_id !== build || header.view !== 'material' || header.scope !== scope || !text(header.request_id)) throw new TypeError('receipt identity or scope mismatch');
      return { request: { operation: 'inspect', view: 'material', asset: header.asset, project, session }, requestId: header.request_id, build };
    });
    if (requestIds.has(r.request_id)) throw new TypeError('duplicate request id');
    requestIds.add(r.request_id);
    if (typeof r.material.partial !== 'boolean' || r.complete_for_scope !== !r.material.partial) throw new TypeError('inconsistent material completeness');
    const pkg = packageForObject(r.asset);
    if (!pkg) { reason('unsupported_receipt_asset'); continue; }
    const group = byPackage.get(pkg) ?? [];
    group.push(r); byPackage.set(pkg, group);
  }
  const seen = new Set();
  let current = start;
  while (true) {
    const pkg = packageForObject(current);
    if (!pkg) { reason('unsupported_parent'); break; }
    if (seen.has(current)) { reason('cycle'); break; }
    if (result.layers.length >= maxDepth) { reason('depth_budget'); break; }
    const group = byPackage.get(pkg);
    if (!group) { reason(result.layers.length ? 'parent_receipt_missing' : 'start_receipt_missing'); break; }
    if (group.length !== 1) { reason('duplicate_receipt'); break; }
    const r = group[0];
    if (r.asset !== current) { reason('object_mismatch'); break; }
    seen.add(current);
    const layer = { asset: r.asset, asset_kind: r.asset_kind, request_id: r.request_id, partial: r.material.partial, parent: r.asset_kind === 'material_instance' ? r.material.parent : null };
    result.layers.push(layer);
    if (r.material.partial) reason('partial_receipt');
    if (uncertain(r)) reason('null_or_omitted_value');
    if (r.asset_kind === 'material' && !validInputs(r.material.inputs)) reason('unsupported_field_shape');
    const add = (container, field, fieldPath) => {
      if (result.records.length >= maxRecords) { reason('records_budget'); return false; }
      if (!Object.hasOwn(container, field)) { reason('field_omitted'); return true; }
      const raw = container[field];
      if (uncertain(raw)) reason('null_or_omitted_value');
      if (!Array.isArray(raw)) reason('unsupported_field_shape');
      if (Array.isArray(raw) && field !== 'expressions' && raw.some(item => !validParameter(item, field, fieldPath.includes('.static_parameters.')))) reason('unsupported_field_shape');
      if (field === 'expressions' && Array.isArray(raw) && raw.some(item => item !== null && !(omitted(item) || (object(item) && text(item.path) && text(item.class) && typeof item.guid === 'string' && object(item.parameters) && (!Object.hasOwn(item.parameters, 'ParameterName') || typeof item.parameters.ParameterName === 'string' || omitted(item.parameters.ParameterName)) && validInputs(item.inputs))))) reason('unsupported_field_shape');
      result.records.push({ asset: r.asset, request_id: r.request_id, field_path: fieldPath, raw });
      return true;
    };
    let withinBudget = true;
    if (r.asset_kind === 'material') {
      withinBudget = add(r.material, 'expressions', 'material.expressions');
      // Inputs and properties are not parameter records; this collector does not emit them.
    } else {
      const overrides = r.material.local_overrides;
      for (const field of dynamicFields) if (!add(overrides, field, `material.local_overrides.${field}`)) { withinBudget = false; break; }
      if (withinBudget) {
        const statics = overrides.static_parameters;
        if (!statics || typeof statics !== 'object' || Array.isArray(statics) || Object.hasOwn(statics, 'omitted')) {
          if (result.records.length >= maxRecords) { reason('records_budget'); withinBudget = false; }
          else if (Object.hasOwn(overrides, 'static_parameters')) { result.records.push({ asset: r.asset, request_id: r.request_id, field_path: 'material.local_overrides.static_parameters', raw: statics }); reason('null_or_omitted_value'); }
          else reason('field_omitted');
        } else for (const field of staticFields) if (!add(statics, field, `material.local_overrides.static_parameters.${field}`)) { withinBudget = false; break; }
      }
    }
    if (!withinBudget) break;
    if (r.asset_kind === 'material') break;
    if (r.material.parent === '') { reason('parent_unset'); break; }
    current = r.material.parent;
  }
  if (!result.reasons.length) result.status = 'observed';
  return result;
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.material.parents', view: 'material', operation: 'inspect', mode: 'collection',
  budgetKeys: ["maxInputBytes","maxDepth","maxRecords"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, startAsset: args.source.asset, receipts: observations.map(item => item.text) }),
  execute: collectMaterialParentEvidence,
});
