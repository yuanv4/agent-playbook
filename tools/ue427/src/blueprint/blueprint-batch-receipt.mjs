import { componentScalar, frameRange } from './blueprint-batch.mjs';

const kinds = Object.freeze({ add_variable: 'variable', add_function: 'graph', add_getter: 'node', add_call: 'node', connect: null, delete_nodes: null, widget_add: 'widget', widget_detach: null, widget_slot_add: 'widget', widget_slot_clear: null, widget_set_variable: null, widget_animation_playback_range: null, widget_move: null, widget_slot_padding: null, component_set: null, component_add: 'component', unlua_bind: null });
const guid = value => typeof value === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value) && /[1-9a-f]/i.test(value);
const optionalGuid = value => value === '' || guid(value);
const normGuid = value => value.replace(/-/g, '').toUpperCase();
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v, required, optional = []) => object(v) && required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const finiteNum = v => typeof v === 'number' && Number.isFinite(v);
const equalJson = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equalJson(v, b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equalJson(a[k], b[k]));
};

function selectorKey(sel, kind, completed) {
  if (Object.hasOwn(sel, '$ref')) {
    const id = completed.get(sel.$ref.opId);
    if (id !== undefined) return 'id:' + (kind === 'widget' ? id : normGuid(id));
    return 'ref:' + sel.$ref.opId;
  }
  if (Object.hasOwn(sel, 'guid')) return 'id:' + normGuid(sel.guid);
  if (Object.hasOwn(sel, 'path')) return 'id:' + sel.path;
  return 'name:' + sel.name;
}

function pinKey(pin, completed) {
  return selectorKey(pin.node, 'node', completed) + ':' + pin.name + ':' + pin.direction;
}

function buildProjection(ops, results) {
  const completed = new Map();
  for (let i = 0; i < ops.length; i++) {
    if (results[i].status === 'ok' && results[i].identity !== undefined) completed.set(ops[i].opId, results[i].identity);
  }
  const projected = [];
  const keys = [];
  const pushKey = (op, key, extraDropKey = '', extraDropKey2 = '') => {
    for (let j = keys.length - 1; j >= 0; j--) {
      if (keys[j] === key || (extraDropKey && keys[j] === extraDropKey) || (extraDropKey2 && keys[j] === extraDropKey2)) {
        keys.splice(j, 1);
        projected.splice(j, 1);
      }
    }
    keys.push(key);
    projected.push(op);
  };
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i], id = results[i].identity;
    if (op.op === 'add_variable') pushKey(op, 'variable|id:' + normGuid(id));
    else if (op.op === 'add_function') pushKey(op, 'graph|id:' + normGuid(id));
    else if (op.op === 'add_getter' || op.op === 'add_call') pushKey(op, 'node|' + selectorKey(op.graph, 'graph', completed) + '|id:' + normGuid(id));
    else if (op.op === 'connect') pushKey(op, 'connect|' + selectorKey(op.graph, 'graph', completed) + '|' + pinKey(op.a, completed) + '|' + pinKey(op.b, completed));
    else if (op.op === 'delete_nodes') pushKey(op, 'delete_nodes|' + op.opId);
    else if (op.op === 'widget_add') pushKey(op, 'widget|id:' + id);
    else if (op.op === 'widget_detach') {
      const wKey = selectorKey(op.widget, 'widget', completed);
      pushKey(op, 'widget|' + wKey, 'widget_padding|' + wKey, 'widget_variable|' + wKey);
    }
    else if (op.op === 'widget_move') pushKey(op, 'widget|' + selectorKey(op.widget, 'widget', completed));
    else if (op.op === 'widget_slot_add' || op.op === 'widget_slot_clear') pushKey(op, 'widget_slot|' + selectorKey(op.host, 'widget', completed) + '|' + op.slot);
    else if (op.op === 'widget_slot_padding') pushKey(op, 'widget_padding|' + selectorKey(op.widget, 'widget', completed));
    else if (op.op === 'widget_set_variable') pushKey(op, 'widget_variable|' + selectorKey(op.widget, 'widget', completed));
    else if (op.op === 'widget_animation_playback_range') pushKey(op, 'widget_animation_playback_range|' + selectorKey(op.animation, 'widget_animation', completed));
    else if (op.op === 'component_add') pushKey(op, 'component|id:' + normGuid(id));
    else if (op.op === 'component_set') pushKey(op, 'component_set|' + selectorKey(op.component, 'component', completed) + '|' + op.property);
    else if (op.op === 'unlua_bind') pushKey(op, 'unlua_binding');
  }
  return projected;
}

function validObservationValue(v, op) {
  if (!object(v) || typeof v.kind !== 'string') return false;
  if (op.op === 'unlua_bind') return v.kind === 'unlua_binding' && exactKeys(v, ['kind', 'module']) && typeof v.module === 'string';
  if (op.op === 'add_variable') {
    return v.kind === 'variable' && exactKeys(v, ['kind', 'guid', 'name', 'category', 'subcategory', 'object_path', 'container', 'value_category', 'value_subcategory', 'value_object_path', 'is_const', 'is_weak_pointer', 'is_reference', 'is_uobject_wrapper'])
      && guid(v.guid) && typeof v.name === 'string' && typeof v.category === 'string' && typeof v.subcategory === 'string' && typeof v.object_path === 'string'
      && ['none', 'array', 'set', 'map'].includes(v.container) && typeof v.value_category === 'string' && typeof v.value_subcategory === 'string' && typeof v.value_object_path === 'string'
      && typeof v.is_const === 'boolean' && typeof v.is_weak_pointer === 'boolean' && typeof v.is_reference === 'boolean' && typeof v.is_uobject_wrapper === 'boolean';
  }
  if (op.op === 'add_function') {
    return v.kind === 'graph' && exactKeys(v, ['kind', 'guid', 'name', 'graph_kind']) && guid(v.guid) && typeof v.name === 'string' && v.graph_kind === 'function';
  }
  if (op.op === 'add_getter') {
    return v.kind === 'getter' && exactKeys(v, ['kind', 'graph_guid', 'node_guid', 'pos_x', 'pos_y', 'variable_name', 'variable_guid', 'is_self_context'])
      && guid(v.graph_guid) && guid(v.node_guid) && Number.isInteger(v.pos_x) && Number.isInteger(v.pos_y)
      && typeof v.variable_name === 'string' && optionalGuid(v.variable_guid) && typeof v.is_self_context === 'boolean';
  }
  if (op.op === 'add_call') {
    return v.kind === 'call' && exactKeys(v, ['kind', 'graph_guid', 'node_guid', 'pos_x', 'pos_y', 'function_name', 'member_guid', 'target_function_path'])
      && guid(v.graph_guid) && guid(v.node_guid) && Number.isInteger(v.pos_x) && Number.isInteger(v.pos_y)
      && typeof v.function_name === 'string' && optionalGuid(v.member_guid) && typeof v.target_function_path === 'string';
  }
  if (op.op === 'delete_nodes') {
    return v.kind === 'nodes_absent' && exactKeys(v, ['kind', 'graph_guid', 'graph_name', 'node_guids', 'remaining_count'])
      && guid(v.graph_guid) && typeof v.graph_name === 'string' && Number.isInteger(v.remaining_count) && v.remaining_count >= 0
      && (op.graph.guid ? normGuid(v.graph_guid) === normGuid(op.graph.guid) : v.graph_name.toLowerCase() === op.graph.name.toLowerCase())
      && Array.isArray(v.node_guids) && v.node_guids.length === op.nodeGuids.length
      && v.node_guids.every((id, i) => guid(id) && normGuid(id) === normGuid(op.nodeGuids[i]));
  }
  if (op.op === 'connect') {
    return v.kind === 'connect' && exactKeys(v, ['kind', 'graph_guid', 'a_node_guid', 'a_pin', 'a_dir', 'b_node_guid', 'b_pin', 'b_dir', 'linked'])
      && guid(v.graph_guid) && guid(v.a_node_guid) && typeof v.a_pin === 'string' && ['input', 'output'].includes(v.a_dir)
      && guid(v.b_node_guid) && typeof v.b_pin === 'string' && ['input', 'output'].includes(v.b_dir) && typeof v.linked === 'boolean';
  }
  if (op.op === 'widget_add' || op.op === 'widget_detach' || op.op === 'widget_move') {
    if (v.kind === 'widget_absent') return exactKeys(v, ['kind']);
    return v.kind === 'widget' && exactKeys(v, ['kind', 'path', 'class_path', 'parent_path', 'index', 'is_root'])
      && typeof v.path === 'string' && typeof v.class_path === 'string' && typeof v.parent_path === 'string' && Number.isInteger(v.index) && typeof v.is_root === 'boolean';
  }
  if (op.op === 'widget_slot_add' || op.op === 'widget_slot_clear') {
    return v.kind === 'widget_slot' && exactKeys(v, ['kind', 'host_path', 'slot', 'content_path'])
      && typeof v.host_path === 'string' && typeof v.slot === 'string' && typeof v.content_path === 'string';
  }
  if (op.op === 'widget_slot_padding') {
    return v.kind === 'widget_padding' && exactKeys(v, ['kind', 'path', 'left', 'top', 'right', 'bottom'])
      && typeof v.path === 'string' && finiteNum(v.left) && finiteNum(v.top) && finiteNum(v.right) && finiteNum(v.bottom);
  }
  if (op.op === 'widget_set_variable') {
    return v.kind === 'widget_variable' && exactKeys(v, ['kind', 'path', 'is_variable'])
      && typeof v.path === 'string' && v.path.length > 0 && typeof v.is_variable === 'boolean';
  }
  if (op.op === 'widget_animation_playback_range') {
    return v.kind === 'widget_animation_playback_range' && exactKeys(v, ['kind', 'path', 'playback_range'])
      && typeof v.path === 'string' && v.path.length > 0 && frameRange(v.playback_range, true);
  }
  if (op.op === 'component_add') {
    return v.kind === 'component' && exactKeys(v, ['kind', 'guid', 'name', 'class_path', 'parent_guid', 'parent_name', 'parent_owner_class', 'inherited'])
      && guid(v.guid) && typeof v.name === 'string' && typeof v.class_path === 'string' && optionalGuid(v.parent_guid)
      && typeof v.parent_name === 'string' && typeof v.parent_owner_class === 'string' && typeof v.inherited === 'boolean';
  }
  if (op.op === 'component_set') {
    return v.kind === 'component_set' && exactKeys(v, ['kind', 'guid', 'property', 'value'])
      && guid(v.guid) && v.property === op.property && componentScalar(v.value) && v.value.type === op.value.type && v.value.enumPath === op.value.enumPath;
  }
  return false;
}

export function assertBatchReceipt(value, request) {
  if (value.asset !== `${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}` || typeof value.target_was_resident !== 'boolean' || typeof value.target_load_attempted !== 'boolean' || typeof value.target_loaded_by_request !== 'boolean' || (value.target_was_resident && value.target_load_attempted) || (value.target_loaded_by_request && !value.target_load_attempted) || value.saved !== false || value.dependency_load_side_effects_possible !== true || !Array.isArray(value.operation_results) || value.operation_results.length !== request.batch.operations.length || typeof value.possibly_modified !== 'boolean' || !value.compile || !['ok', 'failed', 'not_attempted'].includes(value.compile.status)) throw new Error('invalid Blueprint batch receipt');
  let stopped = false, attempted = false, dependencyAttempted = false, failed = false;
  for (let i = 0; i < value.operation_results.length; i++) {
    const result = value.operation_results[i], op = request.batch.operations[i];
    if (!result || result.opId !== op.opId || typeof result.mutation_attempted !== 'boolean' || typeof result.dependency_load_attempted !== 'boolean' || !['ok', 'failed', 'not_executed'].includes(result.status) || (stopped && result.status !== 'not_executed') || (!stopped && result.status === 'not_executed' && value.status === 'ok')) throw new Error('invalid Blueprint batch operation receipt');
    if ((result.status === 'ok' && !result.mutation_attempted) || (result.status === 'not_executed' && (result.mutation_attempted || result.dependency_load_attempted))) throw new Error('invalid Blueprint batch mutation state');
    if (result.status === 'failed') { if (stopped || typeof result.error !== 'string' || !result.error) throw new Error('invalid Blueprint batch failure'); failed = true; stopped = true; }
    if (result.status === 'not_executed') stopped = true;
    if (result.status === 'ok' && kinds[op.op] && (result.identity_kind !== kinds[op.op] || (kinds[op.op] === 'widget' ? typeof result.identity !== 'string' || !result.identity.startsWith(`${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}:WidgetTree.`) : !guid(result.identity)))) throw new Error('invalid Blueprint batch identity');
    if (result.status === 'ok' && !kinds[op.op] && (result.identity !== undefined || result.identity_kind !== undefined)) throw new Error('invalid Blueprint batch identity');
    if (result.status !== 'ok' && (result.identity !== undefined || result.identity_kind !== undefined)) throw new Error('invalid Blueprint batch identity');
    attempted ||= result.mutation_attempted;
    dependencyAttempted ||= result.dependency_load_attempted;
  }
  if (value.compile.status !== 'not_attempted') {
    if (!Number.isInteger(value.compile.errors) || value.compile.errors < 0 || !Number.isInteger(value.compile.warnings) || value.compile.warnings < 0 || !Array.isArray(value.compile.diagnostics) || value.compile.diagnostics.length > 128 || typeof value.compile.truncated !== 'boolean') throw new Error('invalid Blueprint compile diagnostics');
    for (const diagnostic of value.compile.diagnostics) {
      if (!diagnostic || !['error', 'warning'].includes(diagnostic.severity) || typeof diagnostic.message !== 'string' || diagnostic.message.length > 4096) throw new Error('invalid Blueprint compiler diagnostic');
      const localized = ['graph_guid', 'graph_name', 'node_guid'].filter(key => diagnostic[key] !== undefined);
      if (localized.length && (localized.length !== 3 || !guid(diagnostic.graph_guid) || !guid(diagnostic.node_guid) || typeof diagnostic.graph_name !== 'string')) throw new Error('invalid Blueprint compiler diagnostic identity');
    }
  }
  const boundary = value.end_boundary;
  if (!exactKeys(boundary, ['mode', 'status', 'observations']) || boundary.mode !== 'end_boundary' || !['not_checked', 'stable', 'changed', 'unobservable', 'transaction_changed'].includes(boundary.status) || !Array.isArray(boundary.observations)) throw new Error('invalid Blueprint end boundary');
  const allOk = value.operation_results.every(item => item.status === 'ok');
  if ((!allOk && !['not_checked', 'transaction_changed'].includes(boundary.status)) || (allOk && boundary.status === 'not_checked')) throw new Error('invalid Blueprint end boundary status');
  const expectedProjection = allOk && boundary.status !== 'transaction_changed' ? buildProjection(request.batch.operations, value.operation_results) : [];
  if (boundary.observations.length !== expectedProjection.length) throw new Error('invalid Blueprint end boundary projection');
  let unavailable = false, changed = false;
  for (let i = 0; i < expectedProjection.length; i++) {
    const entry = boundary.observations[i], op = expectedProjection[i];
    if (!exactKeys(entry, ['op_id', 'status'], ['baseline', 'actual']) || entry.op_id !== op.opId || !['observed', 'unobservable'].includes(entry.status)) throw new Error('invalid Blueprint end boundary observation');
    const hasBefore = Object.hasOwn(entry, 'baseline'), hasAfter = Object.hasOwn(entry, 'actual');
    if ((hasBefore && !validObservationValue(entry.baseline, op)) || (hasAfter && !validObservationValue(entry.actual, op)) || (entry.status === 'observed') !== (hasBefore && hasAfter)) throw new Error('invalid Blueprint end boundary value');
    if (op.op === 'unlua_bind' && hasBefore && entry.baseline.module !== op.module) throw new Error('invalid Blueprint UnLua binding baseline');
    if (!hasBefore || !hasAfter) unavailable = true;
    else if (!equalJson(entry.baseline, entry.actual)) changed = true;
  }
  if (expectedProjection.length && boundary.status !== (unavailable ? 'unobservable' : changed ? 'changed' : 'stable')) throw new Error('inconsistent Blueprint end boundary');
  if (!['single_group_not_rollback', 'no_group_guaranteed'].includes(value.undo) || (!attempted && value.undo !== 'no_group_guaranteed') || (boundary.status === 'transaction_changed' && value.undo !== 'no_group_guaranteed') || (value.status === 'ok' && attempted && value.undo !== 'single_group_not_rollback')) throw new Error('inconsistent Blueprint batch undo');
  if ((value.status === 'ok' && boundary.status !== 'stable') || (['changed', 'unobservable', 'transaction_changed'].includes(boundary.status) && value.compile.status !== 'not_attempted')) throw new Error('inconsistent Blueprint end boundary outcome');
  if ((attempted || dependencyAttempted || value.target_load_attempted) !== value.possibly_modified || value.possibly_modified_asset !== (value.possibly_modified ? request.asset : '') || (value.status === 'ok' && (failed || stopped || value.compile.status === 'failed' || (request.batch.compileAfter && attempted && value.compile.status !== 'ok'))) || (!request.batch.compileAfter && value.compile.status !== 'not_attempted') || (value.compile.status !== 'not_attempted' && (!Number.isInteger(value.compile.errors) || !Number.isInteger(value.compile.warnings) || !Array.isArray(value.compile.diagnostics) || typeof value.compile.truncated !== 'boolean'))) throw new Error('invalid Blueprint batch outcome');
}
