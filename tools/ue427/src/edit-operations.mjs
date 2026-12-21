import { ALLOWED_FUNCTIONS, operationFields, pinFields, linkFields } from './edit-schemas.mjs';

const text = (v, max = 1024) => typeof v === 'string' && v.length > 0 && v.length <= max && v.trim() === v && !/[\x00-\x1f\x7f-\x9f]/.test(v);
const position = (v) => Number.isInteger(v) && Math.abs(v) <= 1000000;
const guid = (v) => typeof v === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(v);
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
const pin = (v) => exact(v, pinFields) && guid(v.node_guid) && guid(v.id) && text(v.pin_name, 128) && ['input', 'output'].includes(v.direction) && ['category', 'subcategory', 'subcategory_object'].every((k) => typeof v[k] === 'string' && v[k].length <= 1024 && !/[\x00-\x1f\x7f-\x9f]/.test(v[k])) && Number.isInteger(v.container) && v.container >= 0 && v.container <= 3 && typeof v.is_reference === 'boolean' && typeof v.is_const === 'boolean';
const links = (v) => Array.isArray(v) && v.length <= 128 && Array.from(v).every((x) => exact(x, linkFields) && guid(x.node_guid) && guid(x.pin_id) && text(x.pin_name, 128) && ['input', 'output'].includes(x.direction));
// This accepts ordinary, behavior-free JS/JSON data, not hostile same-process Proxies.
const operationName = (item) => {
  if (!item || typeof item !== 'object') throw new TypeError('invalid edit operation');
  const descriptor = Object.getOwnPropertyDescriptor(item, 'op');
  if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('invalid edit operation');
  return descriptor.value;
};
const ownData = (value, key) => {
  if (!value || typeof value !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
};
const arrayLength = (value) => Array.isArray(value) ? ownData(value, 'length') : undefined;

// These known edit limits are not an aggregate resource bound for arbitrary inputs.
export function preflightEdit(item) {
  const op = ownData(item, 'op');
  if (op === 'widget_add' && arrayLength(ownData(item, 'expected_children')) > 10000) throw new TypeError('invalid widget edit fields');
  if (op === 'graph_add_call_node' && arrayLength(ownData(item, 'expected_parameters')) > 0) throw new TypeError('invalid graph edit expected_parameters');
  if (op === 'graph_connect' || op === 'graph_disconnect') {
    for (const key of ['expected_a_links', 'expected_b_links']) {
      if (arrayLength(ownData(item, key)) > 128) throw new TypeError(`invalid graph edit ${key}`);
    }
  }
}

export function preflightEditRequest(input) {
  const operations = ownData(input, 'operations');
  if (Array.isArray(operations)) {
    if (arrayLength(operations) !== 1) throw new TypeError('edit requires exactly one operation');
    preflightEdit(ownData(operations, '0'));
  }
}

export const snapshot = (value, depth = 0, path = 'request', maxDepth = 5) => {
  if (value === null || ['undefined', 'string', 'boolean', 'number'].includes(typeof value)) return value;
  if (typeof value !== 'object') throw new TypeError('invalid request data value');
  if (depth > maxDepth) throw new TypeError('invalid request data depth');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError('invalid edit data prototype');
  for (let p = value; p; p = Object.getPrototypeOf(p)) {
    if (Object.getOwnPropertyDescriptor(p, 'toJSON')) throw new TypeError('invalid edit data toJSON');
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (array) {
    const length = descriptors.length.value;
    if (keys.length !== length + 1) throw new TypeError(`invalid ${path} array`);
    const result = [];
    for (let i = 0; i < length; i++) {
      const descriptor = descriptors[String(i)];
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError(`invalid ${path} array`);
      Object.defineProperty(result, String(i), { value: snapshot(descriptor.value, depth + 1, `${path}[${i}]`, maxDepth), enumerable: true, configurable: true, writable: true });
    }
    return Object.freeze(result);
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError('invalid edit data property');
    Object.defineProperty(result, key, { value: snapshot(descriptor.value, depth + 1, `${path}.${key}`, maxDepth), enumerable: true });
  }
  return Object.freeze(result);
};

const plainSnapshot = (value) => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Object.freeze(value.map(plainSnapshot));
  const result = {};
  for (const key of Object.keys(value)) Object.defineProperty(result, key, { value: plainSnapshot(value[key]), enumerable: true });
  return Object.freeze(result);
};

export function widgetEdit(item) {
  if (operationName(item) !== 'widget_add') return null;
  preflightEdit(item);
  item = snapshot(item);
  const keys = operationFields(item.op);
  const path = (value) => text(value) && value.startsWith('/') && !value.includes('\\');
  const number = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 3.4028234663852886e38;
  if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' || !path(item.parent_path) || item.expected_parent_class !== '/Script/UMG.CanvasPanel' ||
      !Array.isArray(item.expected_children) || item.expected_children.length > 10000 ||
      Array.from(item.expected_children).some((value) => !path(value)) ||
      typeof item.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.name) ||
      !['TextBlock', 'SpinBox', 'Button'].includes(item.widget_class) || typeof item.is_variable !== 'boolean' ||
      typeof item.text !== 'string' || item.text.length > 4096 || /[\x00-\x1f\x7f-\x9f]/.test(item.text) ||
      (item.widget_class !== 'TextBlock' && item.text !== '') || !number(item.spin_value) ||
      (item.widget_class !== 'SpinBox' && item.spin_value !== 0) ||
      !['x', 'y', 'width', 'height'].every((key) => number(item[key])) ||
      Math.fround(item.width) <= 0 || Math.fround(item.height) <= 0) throw new TypeError('invalid widget edit fields');
  return plainSnapshot(item);
}

export function intDefaultEdit(item) {
  if (operationName(item) !== 'stage_int_variable_default') return null;
  item = snapshot(item);
  const keys = operationFields(item.op);
  const int32 = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
  if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' || !guid(item.guid) ||
      typeof item.expected_name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.expected_name) || item.expected_type !== 'int' ||
      typeof item.expected_pending_default !== 'string' || item.expected_pending_default.length > 4096 ||
      !text(item.expected_generated_class) || !item.expected_generated_class.startsWith('/') || item.expected_generated_class.includes('\\') ||
      !int32(item.expected_cdo_value) || !int32(item.value)) throw new TypeError('invalid int default edit fields');
  return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
}

export function boolDefaultEdit(item) {
  if (operationName(item) !== 'stage_bool_variable_default') return null;
  item = snapshot(item);
  const keys = operationFields(item.op);
  if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' || !guid(item.guid) ||
      typeof item.expected_name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.expected_name) || item.expected_type !== 'bool' ||
      typeof item.expected_pending_default !== 'string' || item.expected_pending_default.length > 4096 ||
      !text(item.expected_generated_class) || !item.expected_generated_class.startsWith('/') || item.expected_generated_class.includes('\\') ||
      typeof item.expected_cdo_value !== 'boolean' || typeof item.value !== 'boolean') throw new TypeError('invalid bool default edit fields');
  return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
}

export function floatDefaultEdit(item) {
  if (operationName(item) !== 'stage_float_variable_default') return null;
  item = snapshot(item);
  const keys = operationFields(item.op);
  const finiteFloatRange = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 3.4028234663852886e38;
  if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' || !guid(item.guid) ||
      typeof item.expected_name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.expected_name) || item.expected_type !== 'float' ||
      typeof item.expected_pending_default !== 'string' || item.expected_pending_default.length > 4096 ||
      !text(item.expected_generated_class) || !item.expected_generated_class.startsWith('/') || item.expected_generated_class.includes('\\') ||
      !finiteFloatRange(item.expected_cdo_value) || Math.fround(item.expected_cdo_value) !== item.expected_cdo_value ||
      !finiteFloatRange(item.value) || (item.value !== 0 && Math.fround(item.value) === 0)) throw new TypeError('invalid float default edit fields');
  return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
}

// Validates a snapshotted request operation; direct validators remain usable by previews.
export function validateEditOperation(item) {
  const graph = graphEdit(item) ?? widgetEdit(item) ?? intDefaultEdit(item) ?? boolDefaultEdit(item) ?? floatDefaultEdit(item);
  if (graph) return graph;
  const modifyFields = { rename_variable: operationFields('rename_variable').slice(2), rename_graph: operationFields('rename_graph').slice(2) }[item.op];
  if (modifyFields) {
    const keys = ['op', 'expected_dirty', ...modifyFields];
    if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' || !guid(item.guid) ||
        typeof item.expected_name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.expected_name) ||
        typeof item.new_name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.new_name) ||
        (item.op === 'rename_variable' && (!['bool', 'int', 'int64', 'float', 'name', 'string'].includes(item.expected_type) ||
          typeof item.expected_default !== 'string' || item.expected_default.length > 4096))) throw new TypeError('invalid edit operation fields');
    return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
  }
  const variable = item.op === 'add_variable';
  const component = item.op === 'add_component';
  const compile = item.op === 'compile';
  if (!variable && !component && !compile && !['add_function_graph', 'add_macro_graph'].includes(item.op)) throw new TypeError('unsupported edit operation');
  const keys = operationFields(item.op);
  if (!exact(item, keys) || typeof item.expected_dirty !== 'boolean' ||
      (!compile && (typeof item.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(item.name))) ||
      (variable && !['bool', 'int', 'int64', 'float', 'name', 'string', 'text'].includes(item.type)) ||
      (component && !['ActorComponent', 'SceneComponent', 'StaticMeshComponent'].includes(item.class))) throw new TypeError('invalid edit operation fields');
  return Object.freeze(Object.fromEntries(keys.map(key => [key, item[key]])));
}

export function graphEdit(item) {
  const op = operationName(item);
  if (typeof op !== 'string' || !op.startsWith('graph_')) return null;
  preflightEdit(item);
  item = snapshot(item);
  const fields = operationFields(item.op)?.filter(key => !['op', 'expected_dirty', 'graph_guid'].includes(key));
  if (!fields || !exact(item, ['op', 'expected_dirty', 'graph_guid', ...fields]) || !guid(item.graph_guid) || typeof item.expected_dirty !== 'boolean' || !text(item.graph_path) || !item.graph_path.startsWith('/')) throw new TypeError('invalid graph edit fields');
  for (const key of fields) {
    const value = item[key];
    if (['x', 'y', 'expected_x', 'expected_y'].includes(key) && !position(value) ||
        ['node_guid', 'variable_guid', 'function_graph_guid'].includes(key) && !guid(value) || key === 'node_kind' && !['branch', 'sequence'].includes(value) ||
        key === 'access' && !['get', 'set'].includes(value) ||
        ['expected_name', 'function_name', 'expected_function_path', 'function_graph_path'].includes(key) && (typeof value !== 'string' || !value.length || value.length > (key.endsWith('_path') ? 1024 : 100) || /[\x00-\x1f\x7f-\x9f]/.test(value)) ||
        key === 'widget_path' && (!text(value) || !value.startsWith('/') || value.includes('\\')) ||
        key === 'widget_name' && !text(value, 100) ||
        key === 'function_path' && !ALLOWED_FUNCTIONS.includes(value) ||
        key === 'expected_flags_hex' && (typeof value !== 'string' || !/^[0-9a-f]{8}$/.test(value)) ||
        key === 'expected_parameters' && (!Array.isArray(value) || value.length !== 0) ||
        key === 'expected_type' && !['bool', 'int', 'int64', 'float', 'name', 'string'].includes(value) ||
        key === 'expected_node_count' && (!Number.isSafeInteger(value) || value < 0 || value > 100000) ||
        key === 'expected_class' && !text(value) || ['a', 'b', 'pin'].includes(key) && !pin(value) ||
        ['expected_a_links', 'expected_b_links'].includes(key) && !links(value) ||
        ['expected_default_value', 'value'].includes(key) && (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(value))) throw new TypeError(`invalid graph edit ${key}`);
  }
  return plainSnapshot(item);
}
