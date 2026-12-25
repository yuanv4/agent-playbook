import { validBlueprintPinType } from './blueprint-pin-type-receipt.mjs';
import { BLUEPRINT_BUILDS_WITHOUT_WIDGET_ANIMATIONS } from '../contract/wire.mjs';

const guid = value => typeof value === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value);
const text = value => typeof value === 'string';
const int32 = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
const frameRate = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 && int32(value.numerator) && int32(value.denominator);
const frameBound = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.type === 'open') return Object.keys(value).length === 1;
  return ['inclusive', 'exclusive'].includes(value.type) && Object.keys(value).length === 2 && int32(value.frame);
};
const frameRange = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 && frameBound(value.lower) && frameBound(value.upper);
function componentScalar(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.type === 'bool') return typeof value.value === 'boolean';
  if (value.type === 'int') return Number.isInteger(value.value) && value.value >= -2147483648 && value.value <= 2147483647;
  if (value.type === 'float') return typeof value.value === 'number' && Number.isFinite(value.value);
  if (value.type === 'name' || value.type === 'string') return text(value.value) && value.value.length <= 1024;
  if (value.type === 'enum') return text(value.value) && value.value.length > 0 && value.value.length <= 1024 && text(value.enumPath) && value.enumPath.startsWith('/') && value.enumPath.length <= 1024;
  return false;
}
export function assertBlueprintStructureLoadFacts(value, request, success = false) {
  const expected = request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1);
  if (typeof value.asset !== 'string' || value.asset.toLowerCase() !== expected.toLowerCase() || typeof value.target_was_resident !== 'boolean' || typeof value.target_load_attempted !== 'boolean' || typeof value.target_loaded_by_request !== 'boolean' || (value.target_was_resident && value.target_load_attempted) || (value.target_loaded_by_request && !value.target_load_attempted) || (success && (!value.target_was_resident && !value.target_loaded_by_request)) || value.dependency_load_side_effects_possible !== true || value.saved !== false) throw new Error('invalid Blueprint structure load facts');
}
export function assertBlueprintStructureReceipt(value, request) {
  assertBlueprintStructureLoadFacts(value, request, true);
  const o = value.omissions;
  if (!o || !['invalid_graphs', 'invalid_nodes', 'invalid_pins', 'invalid_links'].every(k => Number.isInteger(o[k]) && o[k] >= 0 && o[k] <= 8192) || !['graph_cycle', 'graph_budget'].every(k => typeof o[k] === 'boolean')) throw new Error('invalid Blueprint structure omissions');
  if (!['blueprint', 'widget_blueprint', 'level_script_blueprint'].includes(value.asset_kind)) throw new Error('invalid Blueprint asset kind');
  if (value.asset_kind === 'level_script_blueprint') {
    if (!text(value.blueprint_object_path) || !value.blueprint_object_path.startsWith('/')) throw new Error('invalid LevelScriptBlueprint object path');
  } else if (value.blueprint_object_path !== undefined) throw new Error('unexpected blueprint_object_path');
  let widgetComplete = true;
  let animationsComplete = true;
  if (value.asset_kind === 'widget_blueprint') {
    const tree = value.widget_tree, flags = ['invalid', 'cycle', 'ownership_conflict', 'budget_exhausted', 'unsupported_named_host'];
    if (!tree || tree.scope !== 'reachable_from_root' || !text(tree.root) || !flags.every(key => typeof tree[key] === 'boolean') || tree.complete_for_scope !== !flags.some(key => tree[key]) || !Number.isInteger(tree.shared_edges) || tree.shared_edges < 0 || tree.shared_edges > 2048 || !Array.isArray(tree.widgets) || tree.widgets.length > 1024 || !Array.isArray(tree.edges) || tree.edges.length > 2048) throw new Error('invalid WidgetTree inventory');
    const paths = new Set(); let slotCount = 0;
    for (const item of tree.widgets) {
      if (!text(item?.name) || !item.name || !text(item.path) || !item.path || !text(item.class) || !item.class || typeof item.is_variable !== 'boolean' || paths.has(item.path)) throw new Error('invalid WidgetTree widget');
      if (item.named_slots_known !== undefined) {
        if (typeof item.named_slots_known !== 'boolean' || (item.named_slots_known ? !Array.isArray(item.named_slots) : item.named_slots !== undefined)) throw new Error('invalid Widget named-slot metadata');
        if (item.named_slots_known) { const seen = new Set(); for (const slot of item.named_slots) { if (++slotCount > 2048 || !text(slot) || !slot || seen.has(slot.toLowerCase())) throw new Error('invalid Widget named slot'); seen.add(slot.toLowerCase()); } }
      } else if (item.named_slots !== undefined) throw new Error('invalid Widget named-slot metadata');
      paths.add(item.path);
    }
    for (const edge of tree.edges) {
      if (!text(edge?.parent) || !edge.parent || !text(edge.child) || !edge.child || !['panel', 'named_slot'].includes(edge.kind) || (edge.kind === 'panel' ? !Number.isInteger(edge.index) || edge.index < 0 || edge.slot !== undefined || !text(edge.slot_class) || !edge.slot_class : !text(edge.slot) || !edge.slot || edge.index !== undefined || edge.slot_class !== undefined || edge.padding !== undefined) || (tree.complete_for_scope && (!paths.has(edge.parent) || !paths.has(edge.child)))) throw new Error('invalid WidgetTree edge');
      if (edge.padding !== undefined && (!edge.padding || typeof edge.padding !== 'object' || Object.keys(edge.padding).length !== 4 || !['left', 'top', 'right', 'bottom'].every(key => typeof edge.padding[key] === 'number' && Number.isFinite(edge.padding[key])))) throw new Error('invalid Widget slot padding');
    }
    if (tree.complete_for_scope && (tree.root ? !paths.has(tree.root) : paths.size !== 0)) throw new Error('invalid WidgetTree root');
    widgetComplete = tree.complete_for_scope;
    const anims = value.widget_animations;
    if (anims === undefined) {
      if (!BLUEPRINT_BUILDS_WITHOUT_WIDGET_ANIMATIONS.includes(value.build_id)) throw new Error('missing WidgetAnimation inventory');
    } else {
      const animFlags = ['invalid', 'budget_exhausted'];
      if (!anims || typeof anims !== 'object' || Array.isArray(anims) || anims.scope !== 'authored_widget_animations' || !animFlags.every(key => typeof anims[key] === 'boolean') || anims.complete_for_scope !== !animFlags.some(key => anims[key]) || !Array.isArray(anims.animations) || anims.animations.length > 256) throw new Error('invalid WidgetAnimation inventory');
      const animPaths = new Set();
      const sceneKeys = ['movie_scene_path', 'tick_resolution', 'display_rate', 'playback_range_locked', 'read_only', 'playback_range', 'keyframe_range'];
      for (const item of anims.animations) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || !text(item.name) || !item.name || !text(item.path) || !item.path || typeof item.movie_scene_available !== 'boolean' || animPaths.has(item.path)) throw new Error('invalid WidgetAnimation entry');
        animPaths.add(item.path);
        if (item.movie_scene_available) {
          if (!text(item.movie_scene_path) || !item.movie_scene_path || !frameRate(item.tick_resolution) || !frameRate(item.display_rate) || typeof item.playback_range_locked !== 'boolean' || typeof item.read_only !== 'boolean' || !frameRange(item.playback_range)) throw new Error('invalid WidgetAnimation MovieScene');
          if (item.keyframe_range !== undefined && (!item.keyframe_range || typeof item.keyframe_range !== 'object' || Array.isArray(item.keyframe_range) || Object.keys(item.keyframe_range).length !== 2 || !int32(item.keyframe_range.min_frame) || !int32(item.keyframe_range.max_frame) || item.keyframe_range.min_frame > item.keyframe_range.max_frame)) throw new Error('invalid WidgetAnimation keyframe_range');
        } else if (sceneKeys.some(key => item[key] !== undefined)) throw new Error('unexpected WidgetAnimation MovieScene fields');
      }
      animationsComplete = anims.complete_for_scope;
    }
  } else if (value.widget_tree !== undefined || value.widget_animations !== undefined) throw new Error('unexpected WidgetTree inventory');
  let componentsComplete = true;
  if (value.asset_kind === 'blueprint') {
    const templates = value.component_templates, flags = ['invalid', 'cycle', 'budget_exhausted'];
    if (!templates || templates.scope !== 'reachable_scs_roots' || templates.property_scope !== 'edit_flag_supported_scalars' || !flags.every(key => typeof templates[key] === 'boolean') || templates.complete_for_scope !== !flags.some(key => templates[key]) || !Array.isArray(templates.nodes) || templates.nodes.length > 1024) throw new Error('invalid component template inventory');
    const identities = new Set(); let scalarCount = 0;
    for (const node of templates.nodes) {
      if (!guid(node?.guid) || !['name', 'declaration_class', 'declaration_template', 'effective_template', 'class'].every(key => text(node[key]) && node[key]) || !text(node.parent_guid) || (node.parent_guid && !guid(node.parent_guid)) || !['external_parent_name', 'external_parent_owner', 'attach_socket'].every(key => text(node[key])) || typeof node.external_parent_native !== 'boolean' || typeof node.inherited !== 'boolean' || typeof node.is_override !== 'boolean' || (node.is_override && !node.inherited)) throw new Error('invalid component template');
      if (!Array.isArray(node.properties) || node.properties.length > 128 || typeof node.properties_truncated !== 'boolean') throw new Error('invalid component scalar properties');
      const paths = new Set(); for (const property of node.properties) { if (++scalarCount > 4096 || !text(property?.path) || !property.path || property.path.length > 256 || paths.has(property.path) || !componentScalar(property.value)) throw new Error('invalid component scalar property'); paths.add(property.path); }
      const identity = node.declaration_class + ':' + node.guid.toLowerCase(); if (identities.has(identity)) throw new Error('duplicate component template'); identities.add(identity);
    }
    componentsComplete = templates.complete_for_scope;
  } else if (value.component_templates !== undefined) throw new Error('unexpected component template inventory');
  const complete = !value.truncated && !o.graph_cycle && !o.graph_budget && !o.invalid_graphs && !o.invalid_nodes && !o.invalid_pins && !o.invalid_links && widgetComplete && animationsComplete && componentsComplete;
  if ((value.parent_class !== undefined && !text(value.parent_class)) || value.scope !== 'authored_blueprint_structure' || typeof value.dirty !== 'boolean' || typeof value.truncated !== 'boolean' || value.complete_for_scope !== complete || !Array.isArray(value.variables) || value.variables.length > 128 || !Array.isArray(value.graphs) || value.graphs.length > 64) throw new Error('invalid Blueprint structure receipt');
  for (const item of value.variables) {
    const t = item?.type;
    if (!text(item?.name) || !guid(item?.guid) || !validBlueprintPinType(t)) throw new Error('invalid Blueprint structure variable');
  }
  let nodes = 0, pins = 0, links = 0;
  for (const graph of value.graphs) {
    if (!text(graph?.name) || !guid(graph?.guid) || typeof graph.function !== 'boolean' || !Array.isArray(graph.nodes)) throw new Error('invalid Blueprint structure graph');
    for (const node of graph.nodes) {
      if (++nodes > 256 || !text(node?.name) || !guid(node?.guid) || !text(node?.class) || !Number.isInteger(node.x) || !Number.isInteger(node.y) || !Array.isArray(node.pins)) throw new Error('invalid Blueprint structure node');
      for (const pin of node.pins) {
        if (++pins > 1024 || !text(pin?.name) || !guid(pin?.guid) || !['input', 'output'].includes(pin.direction) || !text(pin.category) || typeof pin.orphaned !== 'boolean' || !Array.isArray(pin.links)) throw new Error('invalid Blueprint structure pin');
        for (const link of pin.links) if (++links > 2048 || !guid(link?.node_guid) || !guid(link?.pin_guid) || !text(link?.pin_name)) throw new Error('invalid Blueprint structure link');
      }
    }
  }
}
