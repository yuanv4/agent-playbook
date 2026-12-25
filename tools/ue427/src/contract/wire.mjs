/**
 * Single source of truth for the mailbox wire contract shared with the native
 * UE4.27 bridge. Everything a caller or test must know about the protocol lives
 * here: schemas, limits, per-view envelope facts, capability sets and the
 * model-facing summary priority. Behaviour (validation, transport, presentation)
 * consumes this table instead of repeating its literals.
 */

export const REQUEST_SCHEMA = 'ue427-editor-request-v1';
export const RECEIPT_SCHEMA = 'ue427-editor-receipt-v1';
export const BLUEPRINT_REPORT_VERSION = 'ue427-editor-report-v2';
export const BLUEPRINT_FULL_SCOPE = 'loaded-blueprint-generated-functions-selected-inherited-contracts-graphs-umg-tree-slots-canvas-text-and-widget-animations';
export const BUILD_ID = 'UE427EditorBridge-0.14.0-ops-v1';
// Historical IDs are only for replaying previously recorded receipts.
export const BLUEPRINT_BUILDS_WITHOUT_WIDGET_ANIMATIONS = Object.freeze([
  'UE427EditorBridge-0.12.3-cpp-query-v1', 'UE427EditorBridge-0.12.2-cpp-query-v1', 'UE427EditorBridge-0.12.1-cpp-query-v1',
]);
export const BLUEPRINT_RECEIPT_BUILDS = Object.freeze([BUILD_ID, 'UE427EditorBridge-0.13.0-cpp-query-v1', 'UE427EditorBridge-0.12.4-cpp-query-v1', ...BLUEPRINT_BUILDS_WITHOUT_WIDGET_ANIMATIONS]);
export const QUERY_READ_BUILDS = Object.freeze([...BLUEPRINT_RECEIPT_BUILDS, 'UE427EditorBridge-0.12.0-cpp-query-v1']);
export const PROPERTY_READ_BUILD_ID = 'UE427EditorBridge-0.11.0-unified-read-v1';
export const PREVIOUS_READ_BUILD_ID = 'UE427EditorBridge-0.10.0-widget-stored-enabled-v1';
export const PROPERTY_READ_CAPABILITY = 'property_read_v1';
export const HISTORICAL_BUILD_ID = 'UE427EditorBridge-0.10.0-world-lifecycle-guard-v1';
export const HISTORICAL_DATA_BUILD_ID = 'UE427EditorBridge-0.10.0-world-static-mesh-v1';
export const OFFLINE_READ_BUILDS = Object.freeze([...QUERY_READ_BUILDS, PROPERTY_READ_BUILD_ID, PREVIOUS_READ_BUILD_ID, HISTORICAL_BUILD_ID]);
export const RUNTIME_IDENTITY_CAPABILITY = 'runtime_identity_v1';
export const DIRTY_PACKAGES_CAPABILITY = 'dirty_packages_v1';
export const BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY = 'blueprint_widget_cached_text_v1';
export const BLUEPRINT_WIDGET_STORED_VISIBILITY_CAPABILITY = 'blueprint_widget_stored_visibility_v1';
export const BLUEPRINT_WIDGET_STORED_ENABLED_CAPABILITY = 'blueprint_widget_stored_enabled_v1';
export const BLUEPRINT_WIDGET_ANIMATION_STRUCTURE_CAPABILITY = 'blueprint_widget_animation_structure_v1';
export const BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY = 'blueprint_graph_node_slots_v1';
export const BLUEPRINT_PIN_RAW_FACTS_CAPABILITY = 'blueprint_pin_raw_facts_v1';
export const BLUEPRINT_NODE_USER_ENABLED_CAPABILITY = 'blueprint_node_user_enabled_v1';
export const BLUEPRINT_NODE_COMMENT_CAPABILITY = 'blueprint_node_comment_v1';
export const BLUEPRINT_PIN_TEXT_SNAPSHOT_CAPABILITY = 'blueprint_pin_text_snapshot_v1';
export const BLUEPRINT_GRAPH_STATE_CAPABILITY = 'blueprint_graph_state_v1';
export const BLUEPRINT_PIN_FLAGS_CAPABILITY = 'blueprint_pin_flags_v1';
export const BLUEPRINT_PIN_DEFAULT_FLAGS_CAPABILITY = 'blueprint_pin_default_flags_v1';
export const BLUEPRINT_MAP_VALUE_TYPE_CAPABILITY = 'blueprint_map_value_type_v1';
export const BLUEPRINT_PIN_TYPE_FLAGS_CAPABILITY = 'blueprint_pin_type_flags_v1';
export const BLUEPRINT_PIN_MEMBER_REFERENCE_CAPABILITY = 'blueprint_pin_member_reference_v1';
export const BLUEPRINT_UNLUA_BIND_CAPABILITY = 'blueprint_unlua_bind_v1';
export const BLUEPRINT_DELETE_NODES_CAPABILITY = 'blueprint_delete_nodes_v1';
export const WIDGET_SET_VARIABLE_CAPABILITY = 'widget_set_variable_v1';
export const WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY = 'widget_animation_playback_range_v1';
export const MAX_DELETE_NODES = 256;
export const UNLUA_MODULE_MAX_LENGTH = 256;
export const UNLUA_MODULE_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)*$';
export const REGISTRY_TAGS_CAPABILITY = 'asset_registry_tags_v1';
export const REGISTRY_PACKAGE_FLAGS_CAPABILITY = 'asset_registry_package_flags_v1';
export const REGISTRY_PACKAGE_EDGES_CAPABILITY = 'asset_registry_package_edges_v1';
export const REGISTRY_DISK_SIZE_CAPABILITY = 'asset_registry_disk_size_v1';
/** Optional world payload extension; never a prerequisite for legacy world receipts. */
export const DISCOVERY_TAGS_CAPABILITY = 'asset_registry_discovery_tags_v1';
export const DISCOVERY_CLASS_CAPABILITY = 'asset_registry_discovery_class_filter_v1';
export const WORLD_COMPONENTS_CAPABILITY = 'editor_world_components_v1';
export const WORLD_COMPONENT_STATE_CAPABILITY = 'editor_world_component_state_v1';
export const WORLD_SCENE_VISIBILITY_CAPABILITY = 'editor_world_scene_visibility_v1';
export const WORLD_SCENE_FLAGS_CAPABILITY = 'editor_world_scene_flags_v1';
export const WORLD_RELATIVE_TRANSFORM_CAPABILITY = 'editor_world_relative_transform_v1';
export const WORLD_STATIC_MESH_CAPABILITY = 'editor_world_static_mesh_v1';
export const WORLD_ACTOR_HIDDEN_CAPABILITY = 'editor_world_actor_hidden_v1';
export const WORLD_OBJECT_TAGS_CAPABILITY = 'editor_world_object_tags_v1';
export const WORLD_ACTOR_OWNER_CAPABILITY = 'editor_world_actor_owner_v1';
export const WORLD_ACTOR_FOLDER_CAPABILITY = 'world_actor_folder_v1';
export const WORLD_ACTOR_LAYERS_CAPABILITY = 'world_actor_layers_v1';
export const WORLD_ACTOR_COLLISION_FLAG_CAPABILITY = 'world_actor_collision_flag_v1';
export const WORLD_ACTOR_EDITOR_ONLY_FLAG_CAPABILITY = 'world_actor_editor_only_flag_v1';
export const WORLD_PRIMITIVE_SHADOW_CAPABILITY = 'world_primitive_shadow_v1';
export const WORLD_PRIMITIVE_RENDER_PASS_CAPABILITY = 'world_primitive_render_pass_v1';
export const WORLD_PRIMITIVE_CUSTOM_DEPTH_CAPABILITY = 'world_primitive_custom_depth_v1';
export const WORLD_PRIMITIVE_OWNER_VISIBILITY_CAPABILITY = 'world_primitive_owner_visibility_v1';
export const WORLD_PRIMITIVE_DRAW_DISTANCE_CAPABILITY = 'world_primitive_draw_distance_v1';
export const WORLD_PRIMITIVE_DECALS_CAPABILITY = 'world_primitive_decals_v1';
export const WORLD_PRIMITIVE_COLLISION_CAPABILITY = 'world_primitive_collision_v1';
export const WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY = 'world_primitive_object_type_v1';
export const WORLD_PRIMITIVE_RESPONSES_CAPABILITY = 'world_primitive_responses_v1';
export const WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY = 'world_primitive_notify_collision_v1';
export const WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY = 'world_primitive_body_physics_v1';
export const WORLD_STREAMING_CAPABILITY = 'editor_world_streaming_v1';
export const WORLD_STREAMING_STATE_CAPABILITY = 'editor_world_streaming_state_v1';
export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_MODEL_BYTES = 16 * 1024;
export const MAX_NAMES = 128;
export const MAX_NAME_LENGTH = 128;

export const ACTION_VERSION = 'ue427-session-action-v1';
export const ACTION_SLOT = /^(edit|write|control)\.[a-z][a-z0-9_]{0,63}$/;
export const OPERATION_EFFECTS = Object.freeze({
  status: 'read', ops_reload: 'write', query: 'read', read: 'read', read_blueprint_structure: 'read_load', discover_blueprint_graph: 'read_load', inspect: 'read', inspect_niagara: 'read', search_assets: 'read',
  create_blueprint: 'write_load', blueprint_batch: 'write_load', data_batch: 'write_load', read_data_structure: 'read_load', material_batch: 'write_load', read_material_structure: 'read_load', actor_batch: 'write', inspect_runtime: 'read', play_control: 'write', exec_python: 'write', native_action: 'write', live_coding: 'write', save_packages: 'write', discover_registry: 'read', cached_registry_subpaths: 'read',
});
export const OPERATION_CAPABILITIES = Object.freeze({ ops_reload: 'ops_pack_v1', search_assets: 'asset_index_search_v1', create_blueprint: 'blueprint_create_v3', blueprint_batch: 'blueprint_batch_v4', data_batch: 'data_batch_typed_containers_v10', read_data_structure: 'data_structure_typed_containers_v8', material_batch: 'material_batch_v5', actor_batch: 'actor_batch_v1', inspect_runtime: 'runtime_inspect_v1', play_control: 'play_control_v1', exec_python: 'python_exec_v1', native_action: 'native_action_v1', live_coding: 'live_coding_v1', save_packages: 'explicit_save_v1', read_material_structure: 'material_structure_v4', read_blueprint_structure: 'blueprint_structure_v3', discover_blueprint_graph: 'blueprint_graph_discovery_v2' });
export const OPERATIONS = Object.freeze(Object.keys(OPERATION_EFFECTS));
export function operationEffect(operation) {
  if (!Object.hasOwn(OPERATION_EFFECTS, operation)) throw new TypeError('unsupported bridge operation');
  return OPERATION_EFFECTS[operation];
}
export const NIAGARA_SECTIONS = Object.freeze(['system', 'emitters', 'renderers', 'scripts', 'graphs']);
export const DEFAULT_NIAGARA_SECTIONS = Object.freeze(['system', 'emitters', 'renderers']);
export const LOADING_FLAGS = Object.freeze(['load_if_needed', 'was_loaded', 'loaded_by_request']);

export const BASE_CAPABILITIES = Object.freeze([
  'inspect', 'read_editor_memory', 'member_name_filter', 'animations',
  'inherited_contracts', 'graph_node_identity_v1', 'load_if_needed_v1',
]);

/** Capabilities announced by a successful Blueprint-family inspection. */
export const BLUEPRINT_CAPABILITIES = Object.freeze([
  'blueprint_defaults_v1', 'data_assets_v1', 'material_inspect_v1',
  'member_name_filter', 'animations', 'inherited_contracts',
  'graph_node_identity_v1', 'load_if_needed_v1',
]);

const LOAD = 'load_if_needed_v1';

/**
 * Envelope contract per (operation, view).
 *
 * receiptCapabilities: capabilities a successful receipt must advertise.
 * liveCapabilities: capabilities a running bridge must advertise before a
 *   caller may rely on this operation/view (superset of receipt requirements).
 * complete: 'always' (report always claims the declared scope), 'omissions'
 *   (report derives it from payload partial state), 'none' (field not required).
 * scope: the exact `scope` wire string a receipt for this operation/view must
 *   echo. Declared only for scoped views; `inspect/full` and `inspect/functions`
 *   are legacy views whose scope field may be omitted.
 * legacy: reachable only through the internal protocol, never the public tool.
 */
export const VIEW_CONTRACTS = Object.freeze({
  'query/query': Object.freeze({
    view: 'query', reportVersion: 'ue427-cpp-query-report-v1',
    receiptCapabilities: Object.freeze(['cpp_query_v1']),
    liveCapabilities: Object.freeze(['cpp_query_v1']),
    requiresBuildId: true, requiresViewEcho: true, requiresScope: true,
    scope: 'approved-resident-cpp-query', requiresLimitations: true,
    complete: 'omissions', forbiddenKeys: Object.freeze(['graphs', 'widgets', 'defaults', 'data', 'material', 'niagara', 'world', 'registry', 'static_mesh', 'read']), payloadKey: 'result', payloadKind: 'object', legacy: false,
    summaryKeys: Object.freeze(['query', 'diagnostics', 'limitations']),
  }),
  'read/properties': Object.freeze({
    view: 'properties', reportVersion: 'ue427-property-report-v1',
    receiptCapabilities: Object.freeze([PROPERTY_READ_CAPABILITY]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, PROPERTY_READ_CAPABILITY]),
    requiresBuildId: true, requiresViewEcho: true, requiresScope: true,
    scope: 'selected-resident-reflected-storage-properties', requiresLimitations: true,
    complete: 'omissions', forbiddenKeys: Object.freeze(['graphs', 'widgets', 'defaults', 'data', 'material', 'niagara', 'world', 'registry', 'static_mesh']),
    payloadKey: 'read', payloadKind: 'object', legacy: false,
    summaryKeys: Object.freeze(['limitations']),
  }),
  'cached_registry_subpaths/full': Object.freeze({
    view: 'cached_subpaths', disabled: true, reportVersion: 'ue427-registry-cached-subpaths-report-v1',
    receiptCapabilities: Object.freeze(['asset_registry_cached_subpaths_v1']),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'asset_registry_cached_subpaths_v1']),
    requiresBuildId: true, requiresViewEcho: false, requiresScope: true, scope: 'cached-registry-strict-subpaths',
    requiresLimitations: true,
    complete: 'always', forbiddenKeys: Object.freeze(['asset', 'view', 'was_loaded', 'loaded_by_request']),
    payloadKey: 'cached_subpaths', payloadKind: 'object', legacy: false, summaryKeys: Object.freeze(['limitations']),
  }),
  'discover_registry/full': Object.freeze({
    view: 'discovery', disabled: true, reportVersion: 'ue427-registry-discovery-report-v1',
    receiptCapabilities: Object.freeze(['asset_registry_discovery_v1']),
    optionalCapabilities: Object.freeze([DISCOVERY_CLASS_CAPABILITY, DISCOVERY_TAGS_CAPABILITY]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'asset_registry_discovery_v1']),
    requiresBuildId: true, requiresViewEcho: false, requiresScope: true, scope: 'disk-asset-registry-assets-under-package-path',
    requiresLimitations: true,
    complete: 'always', forbiddenKeys: Object.freeze(['asset', 'view', 'was_loaded', 'loaded_by_request']),
    payloadKey: 'discovery', payloadKind: 'object', legacy: false, summaryKeys: Object.freeze(['limitations']),
  }),
  'inspect/world': Object.freeze({
    view: 'world',
    reportVersion: 'ue427-world-report-v1',
    receiptCapabilities: Object.freeze(['editor_world_v1']),
    optionalCapabilities: Object.freeze([WORLD_COMPONENTS_CAPABILITY, WORLD_COMPONENT_STATE_CAPABILITY, WORLD_SCENE_VISIBILITY_CAPABILITY, WORLD_SCENE_FLAGS_CAPABILITY, WORLD_RELATIVE_TRANSFORM_CAPABILITY, WORLD_STATIC_MESH_CAPABILITY, WORLD_ACTOR_HIDDEN_CAPABILITY, WORLD_OBJECT_TAGS_CAPABILITY, WORLD_ACTOR_OWNER_CAPABILITY, WORLD_ACTOR_FOLDER_CAPABILITY, WORLD_ACTOR_LAYERS_CAPABILITY, WORLD_ACTOR_COLLISION_FLAG_CAPABILITY, WORLD_ACTOR_EDITOR_ONLY_FLAG_CAPABILITY, WORLD_PRIMITIVE_SHADOW_CAPABILITY, WORLD_PRIMITIVE_RENDER_PASS_CAPABILITY, WORLD_PRIMITIVE_CUSTOM_DEPTH_CAPABILITY, WORLD_PRIMITIVE_OWNER_VISIBILITY_CAPABILITY, WORLD_PRIMITIVE_DRAW_DISTANCE_CAPABILITY, WORLD_PRIMITIVE_DECALS_CAPABILITY, WORLD_PRIMITIVE_COLLISION_CAPABILITY, WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY, WORLD_PRIMITIVE_RESPONSES_CAPABILITY, WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY, WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY, WORLD_STREAMING_CAPABILITY, WORLD_STREAMING_STATE_CAPABILITY]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'editor_world_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms',
    requiresLimitations: true,
    complete: 'always',
    forbiddenKeys: Object.freeze(['graphs', 'widgets', 'defaults', 'data', 'material', 'static_mesh', 'load_if_needed', 'was_loaded', 'loaded_by_request']),
    payloadKey: 'world',
    payloadKind: 'object',
    legacy: false,
    summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect/registry': Object.freeze({
    view: 'registry', disabled: true,
    reportVersion: 'ue427-registry-report-v1',
    receiptCapabilities: Object.freeze(['asset_registry_v1']),
    optionalCapabilities: Object.freeze([REGISTRY_TAGS_CAPABILITY, REGISTRY_PACKAGE_FLAGS_CAPABILITY, REGISTRY_PACKAGE_EDGES_CAPABILITY, REGISTRY_DISK_SIZE_CAPABILITY]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'asset_registry_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers',
    requiresLimitations: true,
    complete: 'always',
    forbiddenKeys: Object.freeze(['graphs', 'widgets', 'defaults', 'data', 'material', 'static_mesh', 'load_if_needed', 'was_loaded', 'loaded_by_request']),
    payloadKey: 'registry',
    payloadKind: 'object',
    legacy: false,
    summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect/full': Object.freeze({
    view: 'full',
    reportVersion: null,
    receiptCapabilities: Object.freeze([]),
    optionalCapabilities: Object.freeze([BLUEPRINT_WIDGET_ANIMATION_STRUCTURE_CAPABILITY, BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY, BLUEPRINT_WIDGET_STORED_VISIBILITY_CAPABILITY, BLUEPRINT_WIDGET_STORED_ENABLED_CAPABILITY, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY, BLUEPRINT_NODE_USER_ENABLED_CAPABILITY, BLUEPRINT_NODE_COMMENT_CAPABILITY, BLUEPRINT_GRAPH_STATE_CAPABILITY, BLUEPRINT_PIN_FLAGS_CAPABILITY, BLUEPRINT_PIN_DEFAULT_FLAGS_CAPABILITY, BLUEPRINT_MAP_VALUE_TYPE_CAPABILITY, BLUEPRINT_PIN_TYPE_FLAGS_CAPABILITY, BLUEPRINT_PIN_MEMBER_REFERENCE_CAPABILITY, BLUEPRINT_PIN_TEXT_SNAPSHOT_CAPABILITY]),
    liveCapabilities: BASE_CAPABILITIES,
    requiresBuildId: false,
    requiresViewEcho: false,
    requiresScope: false,
    requiresLimitations: false,
    complete: 'none',
    forbiddenKeys: Object.freeze(['static_mesh']),
    payloadKey: null,
    legacy: false,
    summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect/functions': Object.freeze({
    view: 'functions',
    reportVersion: null,
    receiptCapabilities: Object.freeze([]),
    liveCapabilities: BASE_CAPABILITIES,
    requiresBuildId: false,
    requiresViewEcho: true,
    requiresScope: false,
    requiresLimitations: false,
    complete: 'always',
    forbiddenKeys: Object.freeze(['graphs', 'graph_count', 'node_count', 'pin_count', 'widgets', 'animations', 'static_mesh']),
    payloadKey: 'generated_functions',
    payloadKind: 'array',
    legacy: true,
    summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect/defaults': Object.freeze({
    view: 'defaults',
    reportVersion: null,
    receiptCapabilities: Object.freeze(['blueprint_defaults_v1', LOAD]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'blueprint_defaults_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records',
    requiresLimitations: true,
    complete: 'always',
    forbiddenKeys: Object.freeze(['graphs', 'widgets', 'animations', 'generated_functions', 'static_mesh']),
    payloadKey: 'defaults',
    payloadKind: 'object',
    legacy: false,
    summaryKeys: Object.freeze([
      'asset_kind', 'limitations', 'requested_property_names',
      'unmatched_property_names', 'unexamined_property_names',
    ]),
  }),
  'inspect/data': Object.freeze({
    view: 'data',
    reportVersion: 'ue427-data-report-v1',
    receiptCapabilities: Object.freeze(['data_assets_v1', LOAD]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'data_assets_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'data-asset-instance-or-ordinary-data-table-reflection',
    requiresLimitations: true,
    complete: 'always',
    forbiddenKeys: Object.freeze(['defaults', 'niagara', 'graphs', 'widgets', 'animations', 'generated_functions', 'static_mesh']),
    payloadKey: 'data',
    payloadKind: 'object',
    assetKinds: Object.freeze(['data_asset', 'data_table']),
    legacy: false,
    summaryKeys: Object.freeze([
      'asset_kind', 'limitations', 'requested_property_names',
      'unmatched_property_names', 'unexamined_property_names',
      'requested_row_names', 'unmatched_row_names', 'unexamined_row_names',
    ]),
  }),
  'inspect/static_mesh': Object.freeze({
    view: 'static_mesh', reportVersion: 'ue427-static-mesh-report-v1', disabled: true,
    receiptCapabilities: Object.freeze(['static_mesh_inspect_v1', LOAD]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'static_mesh_inspect_v1']),
    requiresBuildId: true, requiresViewEcho: true, requiresScope: true, requiresLimitations: true,
    scope: 'static-mesh-material-slots-authored-section-map-and-existing-render-lod-sections',
    complete: 'omissions',
    forbiddenKeys: Object.freeze([
      'defaults', 'data', 'material', 'niagara', 'registry', 'world', 'graphs', 'widgets', 'animations', 'generated_functions',
      'requested_member_names', 'unmatched_member_names', 'requested_property_names',
      'unmatched_property_names', 'unexamined_property_names', 'requested_row_names',
      'unmatched_row_names', 'unexamined_row_names',
    ]),
    payloadKey: 'static_mesh', payloadKind: 'object', assetKinds: Object.freeze(['static_mesh']),
    legacy: false, summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect/material': Object.freeze({
    view: 'material',
    reportVersion: 'ue427-material-report-v1',
    receiptCapabilities: Object.freeze(['material_inspect_v1', LOAD]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'material_inspect_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'local-material-properties-expression-inputs-or-instance-overrides',
    requiresLimitations: true,
    complete: 'omissions',
    forbiddenKeys: Object.freeze([
      'defaults', 'data', 'niagara', 'graphs', 'widgets', 'animations', 'generated_functions', 'static_mesh',
      'requested_member_names', 'unmatched_member_names', 'requested_property_names',
      'unmatched_property_names', 'unexamined_property_names', 'requested_row_names',
      'unmatched_row_names', 'unexamined_row_names',
    ]),
    payloadKey: 'material',
    payloadKind: 'object',
    assetKinds: Object.freeze(['material', 'material_instance']),
    legacy: false,
    summaryKeys: Object.freeze(['asset_kind', 'limitations']),
  }),
  'inspect_niagara/full': Object.freeze({
    view: 'full',
    reportVersion: 'ue427-niagara-report-v2',
    receiptCapabilities: Object.freeze(['niagara_inspect_v1', 'niagara_selective_v1', LOAD]),
    liveCapabilities: Object.freeze([...BASE_CAPABILITIES, 'niagara_inspect_v1', 'niagara_selective_v1']),
    requiresBuildId: true,
    requiresViewEcho: true,
    requiresScope: true,
    scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects',
    requiresLimitations: true,
    complete: 'omissions',
    forbiddenKeys: Object.freeze(['static_mesh']),
    payloadKey: 'niagara',
    payloadKind: 'object',
    assetKinds: Object.freeze(['niagara_system', 'niagara_emitter', 'niagara_script']),
    legacy: false,
    summaryKeys: Object.freeze([
      'asset_kind', 'limitations', 'requested_sections',
      'requested_object_paths', 'unmatched_object_paths',
    ]),
  }),
});

/** Model-summary keys every report may carry, after the view-specific keys. */
export const SUMMARY_COMMON_KEYS = Object.freeze([
  'op', 'operation_result', 'mutation_attempted', 'requires_explicit_compile', 'side_effects', 'saved', 'atomic', 'may_have_modified', 'node_guid', 'errors', 'warnings', 'compile_status', 'diagnostics',
  'autoMaintenance', 'runtimePreflight', 'runtime_identity', 'maintenance', 'nextAction', 'load_if_needed', 'was_loaded',
  'loaded_by_request', 'project', 'asset', 'session', 'status', 'dirty', 'view',
  'complete_for_scope', 'scope', 'report_version', 'build_id', 'capabilities',
  'capability_status', 'client_elapsed_ms', 'client_elapsed_scope',
]);

/**
 * Full priority order for callers that cannot name the operation (tests,
 * maintenance reports): identical to the historical single list.
 */
export const ALL_SUMMARY_KEYS = Object.freeze([
  'asset_kind', 'limitations', 'requested_sections', 'requested_object_paths',
  'unmatched_object_paths', 'requested_property_names', 'unmatched_property_names',
  'unexamined_property_names', 'requested_row_names', 'unmatched_row_names',
  'unexamined_row_names', ...SUMMARY_COMMON_KEYS,
]);

/** Views the public tool surface exposes. `functions` stays internal. */
export const PUBLIC_VIEWS = Object.freeze(['full', 'defaults', 'data', 'material', 'world']);

export function contractFor(operation, view = 'full') {
  return VIEW_CONTRACTS[`${operation}/${view}`] ?? null;
}

/** Capabilities a live handshake must advertise for this operation/view. */
export function liveCapabilitiesFor(operation = 'status', view = 'full') {
  if (operation === 'status') return [];
  if (Object.hasOwn(OPERATION_CAPABILITIES, operation)) return [OPERATION_CAPABILITIES[operation]];
  return contractFor(operation, view)?.liveCapabilities ?? BASE_CAPABILITIES;
}

/** Fields prioritized in the model-facing summary for this operation/view. */
export function summaryKeysFor(operation, view = 'full') {
  return contractFor(operation, view)?.summaryKeys ?? [];
}
