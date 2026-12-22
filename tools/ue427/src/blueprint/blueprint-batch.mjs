import { snapshot } from '../edit-operations.mjs';
import { BLUEPRINT_DELETE_NODES_CAPABILITY, MAX_DELETE_NODES, BLUEPRINT_UNLUA_BIND_CAPABILITY, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY, OPERATION_CAPABILITIES, UNLUA_MODULE_MAX_LENGTH, UNLUA_MODULE_PATTERN } from '../contract/wire.mjs';

const identifier = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(value);
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const guid = value => typeof value === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value) && /[1-9a-f]/i.test(value);
const exact = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const position = value => Number.isInteger(value) && Math.abs(value) <= 1000000;
const fail = message => { throw new TypeError(message); };
const unluaModulePattern = new RegExp(UNLUA_MODULE_PATTERN);
const unluaModule = value => typeof value === 'string' && value.length <= UNLUA_MODULE_MAX_LENGTH && unluaModulePattern.test(value);

const exportsByOperation = Object.freeze({ add_variable: 'variable', add_function: 'graph', add_getter: 'node', add_call: 'node', connect: null, delete_nodes: null, widget_add: 'widget', widget_detach: null, widget_slot_add: 'widget', widget_slot_clear: null, widget_set_variable: null, widget_animation_playback_range: null, widget_move: null, widget_slot_padding: null, component_set: null, component_add: 'component', unlua_bind: null });

function selector(value, kind, previous) {
  const allowed = kind === 'widget_animation' ? ['name', 'path'] : kind === 'widget' ? ['name', 'path', '$ref'] : ['name', 'guid', '$ref'];
  if (!exact(value, [], allowed)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  if (keys[0] === 'name') return name(value.name);
  if (keys[0] === 'guid') return guid(value.guid);
  if (keys[0] === 'path') return (kind === 'widget' || kind === 'widget_animation') && typeof value.path === 'string' && value.path.length <= 1024 && value.path.trim() === value.path && !/[\x00-\x1f\x7f-\x9f]/.test(value.path) && value.path.startsWith('/Game/') && value.path.includes(':');
  return exact(value.$ref, ['opId', 'field']) && identifier(value.$ref.opId) && value.$ref.field === kind && previous.get(value.$ref.opId) === kind;
}
export function parseGraphSelector(input) {
  const value = snapshot(input);
  if (!selector(value, 'graph', new Map())) fail('invalid graph selector');
  return value;
}
function terminal(value) {
  if (value?.subcategory && (value.subcategory !== 'self' || !['object', 'softobject'].includes(value.category) || value.object)) return false;
  if (value?.object && ['bool', 'int', 'int64', 'float', 'name', 'string', 'text'].includes(value.category)) return false;
  return exact(value, ['category'], ['subcategory', 'object', 'isConst', 'isWeakPointer', 'isUObjectWrapper']) && name(value.category) && (value.subcategory === undefined || typeof value.subcategory === 'string' && value.subcategory.length <= 1024) && (value.object === undefined || typeof value.object === 'string' && value.object.length <= 1024 && value.object.startsWith('/') && value.object.trim() === value.object && !/[\x00-\x1f\x7f-\x9f]/.test(value.object)) && ['isConst', 'isWeakPointer', 'isUObjectWrapper'].every(key => value[key] === undefined || value[key] === false);
}
function variableType(value) {
  if (!exact(value, ['category', 'container'], ['subcategory', 'object', 'valueType', 'isConst', 'isWeakPointer', 'isReference', 'isUObjectWrapper', 'member'])) return false;
  const main = Object.fromEntries(Object.entries(value).filter(([key]) => ['category', 'subcategory', 'object', 'isConst', 'isWeakPointer'].includes(key)));
  const member = value.member;
  if (['set', 'map'].includes(value.container) && value.category === 'bool') return false;
  return terminal(main) && ['none', 'array', 'set', 'map'].includes(value.container) && (value.container === 'map' ? terminal(value.valueType) : value.valueType === undefined) && ['isReference', 'isUObjectWrapper'].every(key => value[key] === undefined || value[key] === false) && member === undefined;
}
function functionSelector(value, previous) {
  if (exact(value, ['local'])) return selector(value.local, 'graph', previous);
  if (!exact(value, ['external']) || !exact(value.external, ['owner', 'name'])) return false;
  return name(value.external.owner) && value.external.owner.startsWith('/') && name(value.external.name);
}
function pin(value, previous) {
  return exact(value, ['node', 'name', 'direction']) && selector(value.node, 'node', previous) && name(value.name) && ['input', 'output'].includes(value.direction);
}
const margin = value => exact(value, ['left', 'top', 'right', 'bottom']) && Object.values(value).every(n => typeof n === 'number' && Number.isFinite(n) && Number.isFinite(Math.fround(n)));
const int32 = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
const frameBound = (value, allowOpen) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.type === 'open') return allowOpen && exact(value, ['type']);
  return ['inclusive', 'exclusive'].includes(value.type) && exact(value, ['type', 'frame']) && int32(value.frame);
};
export const frameRange = (value, allowOpen) => exact(value, ['lower', 'upper']) && frameBound(value.lower, allowOpen) && frameBound(value.upper, allowOpen)
  && (allowOpen || (value.lower.type === 'inclusive' && value.upper.type === 'exclusive' && value.lower.frame < value.upper.frame));
const sameFrameBound = (a, b) => a.type === b.type && (a.type === 'open' || a.frame === b.frame);
const sameFrameRange = (a, b) => sameFrameBound(a.lower, b.lower) && sameFrameBound(a.upper, b.upper);
export function componentScalar(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.type === 'enum') return exact(value, ['type', 'enumPath', 'value']) && typeof value.enumPath === 'string' && value.enumPath.length > 0 && value.enumPath.length <= 1024 && value.enumPath.trim() === value.enumPath && !/[\x00-\x1f\x7f-\x9f]/.test(value.enumPath) && value.enumPath.startsWith('/') && name(value.value);
  if (!exact(value, ['type', 'value'])) return false;
  if (value.type === 'bool') return typeof value.value === 'boolean';
  if (value.type === 'int') return Number.isInteger(value.value) && value.value >= -2147483648 && value.value <= 2147483647;
  if (value.type === 'float') return typeof value.value === 'number' && Number.isFinite(value.value) && Number.isFinite(Math.fround(value.value));
  if (value.type === 'name' || value.type === 'string') return typeof value.value === 'string' && value.value.length <= 1024 && !/[\x00-\x1f\x7f-\x9f]/.test(value.value);
  return false;
}
const cases = {
  unlua_bind: item => exact(item, ['opId', 'op', 'expectedModule', 'module']) && (item.expectedModule === '' || unluaModule(item.expectedModule)) && unluaModule(item.module) && item.expectedModule !== item.module,
  add_variable: (item) => exact(item, ['opId', 'op', 'name', 'type']) && name(item.name) && item.name.length <= 100 && variableType(item.type),
  add_function: (item) => exact(item, ['opId', 'op', 'name']) && name(item.name) && item.name.length <= 100,
  add_getter: (item, previous) => exact(item, ['opId', 'op', 'graph', 'variable', 'x', 'y']) && selector(item.graph, 'graph', previous) && selector(item.variable, 'variable', previous) && position(item.x) && position(item.y),
  add_call: (item, previous) => exact(item, ['opId', 'op', 'graph', 'function', 'x', 'y']) && selector(item.graph, 'graph', previous) && functionSelector(item.function, previous) && position(item.x) && position(item.y),
  connect: (item, previous) => exact(item, ['opId', 'op', 'graph', 'a', 'b']) && selector(item.graph, 'graph', previous) && pin(item.a, previous) && pin(item.b, previous),
  delete_nodes: item => exact(item, ['opId', 'op', 'graph', 'expectedNodeCount', 'nodeGuids']) && selector(item.graph, 'graph', new Map())
    && Number.isInteger(item.expectedNodeCount) && item.expectedNodeCount <= MAX_DELETE_NODES
    && Array.isArray(item.nodeGuids) && item.nodeGuids.length > 0 && item.nodeGuids.length <= item.expectedNodeCount
    && item.nodeGuids.every(guid) && new Set(item.nodeGuids.map(id => id.replace(/-/g, '').toUpperCase())).size === item.nodeGuids.length,
  widget_add: (item, previous) => exact(item, ['opId', 'op', 'name', 'class'], ['parent', 'index']) && name(item.name) && item.name.length <= 100 && typeof item.class === 'string' && item.class.length > 0 && item.class.length <= 1024 && item.class.trim() === item.class && !/[\x00-\x1f\x7f-\x9f]/.test(item.class) && item.class.startsWith('/') && (item.parent === undefined ? item.index === undefined : selector(item.parent, 'widget', previous) && Number.isInteger(item.index) && item.index >= 0 && item.index <= 1024),
  widget_detach: (item, previous) => exact(item, ['opId', 'op', 'widget'], ['expectedParent']) && selector(item.widget, 'widget', previous) && (item.expectedParent === undefined || selector(item.expectedParent, 'widget', previous)),
  widget_slot_add: (item, previous) => exact(item, ['opId', 'op', 'host', 'slot', 'name', 'class'], ['expectedContent']) && selector(item.host, 'widget', previous) && name(item.slot) && name(item.name) && item.name.length <= 100 && typeof item.class === 'string' && item.class.length > 0 && item.class.length <= 1024 && item.class.trim() === item.class && !/[\x00-\x1f\x7f-\x9f]/.test(item.class) && item.class.startsWith('/') && (item.expectedContent === undefined || selector(item.expectedContent, 'widget', previous)),
  widget_slot_clear: (item, previous) => exact(item, ['opId', 'op', 'host', 'slot', 'expectedContent']) && selector(item.host, 'widget', previous) && name(item.slot) && selector(item.expectedContent, 'widget', previous),
  widget_set_variable: (item, previous) => exact(item, ['opId', 'op', 'widget', 'expected', 'value']) && selector(item.widget, 'widget', previous) && typeof item.expected === 'boolean' && typeof item.value === 'boolean' && item.expected !== item.value,
  widget_animation_playback_range: (item, previous) => exact(item, ['opId', 'op', 'animation', 'expected', 'value']) && selector(item.animation, 'widget_animation', previous) && frameRange(item.expected, true) && frameRange(item.value, false) && !sameFrameRange(item.expected, item.value),
  component_set: (item, previous) => exact(item, ['opId', 'op', 'component', 'property', 'expected', 'value']) && selector(item.component, 'component', previous) && !Object.hasOwn(item.component, 'name') && name(item.property) && componentScalar(item.expected) && componentScalar(item.value) && item.expected.type === item.value.type && item.expected.enumPath === item.value.enumPath,
  component_add: (item, previous) => exact(item, ['opId', 'op', 'name', 'class'], ['parent']) && name(item.name) && item.name.length <= 100 && typeof item.class === 'string' && item.class.length > 0 && item.class.length <= 1024 && item.class.trim() === item.class && !/[\x00-\x1f\x7f-\x9f]/.test(item.class) && item.class.startsWith('/') && (item.parent === undefined || selector(item.parent, 'component', previous) && !Object.hasOwn(item.parent, 'name')),
  widget_slot_padding: (item, previous) => exact(item, ['opId', 'op', 'widget', 'expectedParent', 'expected', 'value']) && selector(item.widget, 'widget', previous) && selector(item.expectedParent, 'widget', previous) && margin(item.expected) && margin(item.value),
  widget_move: (item, previous) => exact(item, ['opId', 'op', 'widget', 'expectedParent', 'parent', 'index']) && selector(item.widget, 'widget', previous) && selector(item.expectedParent, 'widget', previous) && selector(item.parent, 'widget', previous) && Number.isInteger(item.index) && item.index >= 0 && item.index <= 1024,
};

export function preflightBatchInput(input) {
  const operations = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'operations')?.value : undefined;
  if (Array.isArray(operations) && operations.length > 64) fail('invalid edit batch');
  const seen = new WeakSet(); let remaining = 4096;
  function visit(value, arrayLimit = 0) {
    if (--remaining < 0) fail('invalid edit batch size');
    if (typeof value === 'string' && value.length > 2048) fail('invalid edit batch size');
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) fail('invalid edit batch data'); seen.add(value);
    if (Array.isArray(value) && (!arrayLimit || value.length > arrayLimit)) fail('invalid edit batch data');
    const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
    if (!Array.isArray(value) && keys.length > 16) fail('invalid edit batch data');
    for (const key of keys) {
      if (key === 'length' && Array.isArray(value)) continue;
      const descriptor = descriptors[key];
      if (!Object.hasOwn(descriptor, 'value')) fail('invalid edit batch data');
      const nodeList = key === 'nodeGuids' && descriptors.op?.value === 'delete_nodes';
      visit(descriptor.value, value === input && key === 'operations' ? 64 : nodeList ? MAX_DELETE_NODES : 0);
    }
    seen.delete(value);
  }
  visit(input);
}

export function parseEditBatch(input) {
  preflightBatchInput(input);
  const operations = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'operations')?.value : undefined;
  if (Array.isArray(operations) && operations.length > 64) fail('invalid edit batch');
  const batch = snapshot(input, 0, 'batch', 12);
  if (!exact(batch, ['expectedDirty', 'operations'], ['compileAfter']) || typeof batch.expectedDirty !== 'boolean' || (batch.compileAfter !== undefined && typeof batch.compileAfter !== 'boolean') || !Array.isArray(batch.operations) || batch.operations.length < 1 || batch.operations.length > 64) fail('invalid edit batch');
  const previous = new Map();
  for (const [i, item] of batch.operations.entries()) {
    const at = `batch.operations[${i}]`;
    if (!identifier(item?.opId)) fail(`invalid edit operation or reference at ${at}. Use a unique ASCII identifier for opId`);
    if (previous.has(item.opId)) fail(`invalid edit operation or reference at ${at}. Duplicate opId ${item.opId}`);
    if (typeof item.op !== 'string' || !Object.hasOwn(cases, item.op)) fail(`invalid edit operation or reference at ${at}. Discover editAction=batch for supported operations`);
    if (batch.compileAfter === false && (item.op === 'delete_nodes' || item.op === 'widget_slot_add' || item.op === 'widget_slot_clear' || item.op === 'widget_set_variable' || item.op === 'widget_animation_playback_range')) fail(`invalid edit operation or reference at ${at}. ${item.op} requires compileAfter=true`);
    if (!cases[item.op](item, previous)) fail(`invalid edit operation or reference at ${at}. Discover editAction=batch, op=${item.op} and check references to earlier operations`);
    previous.set(item.opId, exportsByOperation[item.op]);
  }
  return Object.freeze({ expectedDirty: batch.expectedDirty, compileAfter: batch.compileAfter ?? true, operations: batch.operations });
}

export function batchEffects(batch) {
  return Object.freeze({ loadTarget: true, loadDependenciesAndPostLoad: true, modify: true, widgetCreationCallbacks: batch.operations.some(item => item.op === 'widget_add' || item.op === 'widget_slot_add'), implicitStructuralCompile: batch.operations.some(item => item.op === 'delete_nodes' || item.op === 'add_variable' || item.op === 'add_function' || item.op === 'widget_add' || item.op === 'widget_detach' || item.op === 'widget_slot_add' || item.op === 'widget_slot_clear' || item.op === 'widget_set_variable' || item.op === 'widget_move' || item.op === 'component_add' || item.op === 'unlua_bind'), explicitCompile: batch.compileAfter, save: false });
}

export function blueprintBatchCapabilities(batch) {
  const capabilities = [OPERATION_CAPABILITIES.blueprint_batch];
  if (batch.operations.some(item => item.op === 'unlua_bind')) capabilities.push(BLUEPRINT_UNLUA_BIND_CAPABILITY);
  if (batch.operations.some(item => item.op === 'delete_nodes')) capabilities.push(BLUEPRINT_DELETE_NODES_CAPABILITY);
  if (batch.operations.some(item => item.op === 'widget_set_variable')) capabilities.push(WIDGET_SET_VARIABLE_CAPABILITY);
  if (batch.operations.some(item => item.op === 'widget_animation_playback_range')) capabilities.push(WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY);
  return capabilities;
}
