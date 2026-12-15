import { MAX_NAMES, MAX_NAME_LENGTH } from './contract/wire.mjs';
import { rejectLive } from './live-policy.mjs';

export const PROPERTY_BUDGET_DEFAULTS = Object.freeze({ max_depth: 8, max_elements: 2048, max_bytes: 262144 });
export const PROPERTY_BUDGET_LIMITS = Object.freeze({ max_depth: [1, 32], max_elements: [1, 65536], max_bytes: [1024, 1048576] });
export const DOMAIN_FIELD_SET_KEYS = Object.freeze({
  material: ['material', 'expression', 'instance', 'static_parameters'],
  niagara: ['system', 'emitter', 'script', 'script_version', 'renderer', 'node', 'emitter_handle'],
});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const exactKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
export function sameReadSelection(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameReadSelection(item, b[index]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameReadSelection(a[key], b[key]));
}
const same = sameReadSelection;

export function propertyNameList(value, label = 'propertyNames') {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_NAMES ||
      Array.from(value).some(name => !text(name) || name.length > MAX_NAME_LENGTH) ||
      new Set(value.map(name => name.toLowerCase())).size !== value.length) throw new TypeError(`invalid ${label}`);
  return Object.freeze([...value]);
}

export function propertyReadBudget(value = {}) {
  if (!exactKeys(value, Object.keys(PROPERTY_BUDGET_DEFAULTS))) throw new TypeError('invalid readBudget');
  const budget = { ...PROPERTY_BUDGET_DEFAULTS, ...value };
  for (const [key, [minimum, maximum]] of Object.entries(PROPERTY_BUDGET_LIMITS)) {
    if (!Number.isSafeInteger(budget[key]) || budget[key] < minimum || budget[key] > maximum) throw new TypeError(`invalid readBudget.${key}`);
  }
  return Object.freeze(budget);
}

export function propertyReadTarget(value = { kind: 'object' }, asset) {
  if (!exactKeys(value, ['kind', 'object_path', 'expected_class', 'row_name']) || !['object', 'cdo', 'row'].includes(value.kind)) throw new TypeError('invalid property target');
  const path = value.object_path;
  if (path !== undefined && (value.kind !== 'object' || !text(path) || !path.startsWith(`${asset}.`) || /[\s\\\x00-\x1f]/.test(path) || path.includes('..'))) throw new TypeError('target.object_path must identify an existing object in the asset package');
  if (value.expected_class !== undefined && (!text(value.expected_class) || !/^\/[^\s\\]+\.[^\s\\.:/]+$/.test(value.expected_class))) throw new TypeError('invalid target.expected_class');
  if (value.kind === 'row' ? (!text(value.row_name) || value.row_name.length > MAX_NAME_LENGTH) : value.row_name !== undefined) throw new TypeError('target.row_name requires a row target');
  rejectLive('propertyTarget', { expectedClass: value.expected_class });
  return Object.freeze(Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)));
}

export function propertyReadSelection(input) {
  if (input.view !== undefined && input.view !== 'properties') throw new TypeError('read requires properties view');
  if (input.loadIfNeeded !== undefined && input.loadIfNeeded !== false) throw new TypeError('property reads never load assets');
  if (input.discover !== undefined && typeof input.discover !== 'boolean') throw new TypeError('discover must be boolean');
  const discover = input.discover ?? false;
  const propertyNames = input.propertyNames === undefined && discover ? undefined : propertyNameList(input.propertyNames);
  return {
    view: 'properties', loadIfNeeded: false, discover,
    target: propertyReadTarget(input.target, input.asset), propertyNames,
    readBudget: propertyReadBudget(input.readBudget),
  };
}

export function domainFieldSets(value, domain) {
  if (value === undefined) return undefined;
  const keys = DOMAIN_FIELD_SET_KEYS[domain];
  if (!keys || !exactKeys(value, keys) || Object.keys(value).length === 0) throw new TypeError('invalid fieldSets for provider');
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, names]) => [key, propertyNameList(names, `fieldSets.${key}`)])));
}

export function assertPropertyReadReceipt(report, request) {
  const read = report.read;
  const invalid = () => { throw new Error('Property receipt target, selection, value or budget invalid'); };
  if (!object(read) || report.source !== 'editor_memory' || !object(read.target) ||
      read.target.kind !== request.target.kind || !text(read.target.object_path) || !text(read.target.class_path) ||
      !same(read.requested_target, request.target) || read.discover !== request.discover ||
      !same(read.requested_fields, request.propertyNames ?? []) || !same(read.budget, request.readBudget) ||
      !Array.isArray(read.fields) || read.fields.length > MAX_NAMES ||
      typeof read.schema_complete !== 'boolean' || typeof read.budget_exhausted !== 'boolean') invalid();
  const actual = read.target;
  rejectLive('propertyTarget', { expectedClass: actual.class_path });
  if (request.target.expected_class !== undefined && actual.class_path !== request.target.expected_class) invalid();
  if (actual.kind === 'object') {
    const expectedPath = request.target.object_path ?? `${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}`;
    if (actual.object_path.toLowerCase() !== expectedPath.toLowerCase()) invalid();
  } else if (actual.kind === 'row') {
    const expectedPath = `${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}`;
    if (actual.object_path.toLowerCase() !== expectedPath.toLowerCase() || actual.row_name !== request.target.row_name || !text(actual.row_struct) || !object(actual.schema_identity)) invalid();
  } else if (!actual.object_path.toLowerCase().startsWith(`${request.asset}.`.toLowerCase())) invalid();
  if (read.budget_exhausted && report.complete_for_scope) invalid();
  const seen = new Set();
  const selected = request.propertyNames;
  for (const field of read.fields) {
    if (!object(field) || !text(field.name) || seen.has(field.name) ||
        !['present', 'available', 'missing', 'omitted', 'unexamined'].includes(field.state)) invalid();
    seen.add(field.name);
    if (selected && !selected.includes(field.name)) invalid();
    if (field.state === 'missing' || field.state === 'unexamined') {
      if (Object.hasOwn(field, 'value') || (!selected && field.state === 'missing')) invalid();
      if (field.state === 'unexamined' && read.schema_complete && !read.budget_exhausted) invalid();
      continue;
    }
    if (!text(field.type) || !text(field.declaration_owner) || !Number.isSafeInteger(field.array_dim) || field.array_dim < 1 ||
        typeof field.partial !== 'boolean' || typeof field.unordered !== 'boolean') invalid();
    if (request.discover) {
      if (!['available', 'omitted'].includes(field.state) || Object.hasOwn(field, 'value')) invalid();
    } else if (field.state === 'available' || !Object.hasOwn(field, 'value')) invalid();
    if (field.state === 'omitted' && !text(field.reason)) invalid();
    if (field.state === 'present' && field.array_dim === 1) {
      if (field.type === 'BoolProperty' && typeof field.value !== 'boolean') invalid();
      if (['Int8Property', 'Int16Property', 'IntProperty', 'Int64Property', 'UInt16Property', 'UInt32Property', 'UInt64Property', 'ByteProperty'].includes(field.type) &&
          (typeof field.value !== 'string' || !/^-?(?:0|[1-9][0-9]*)$/.test(field.value))) invalid();
      if (['FloatProperty', 'DoubleProperty'].includes(field.type) && (typeof field.value !== 'number' || !Number.isFinite(field.value))) invalid();
    }
  }
  if (selected && (read.fields.length !== selected.length || selected.some(name => !seen.has(name)))) invalid();
}
