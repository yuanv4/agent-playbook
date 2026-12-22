import { resolve } from 'node:path';
import { assertQueryEcho, logicalQueryRequest, queryRequestData, QUERY_CAPABILITY } from './reading/query-contract.mjs';
import { snapshot } from './edit-operations.mjs';
import { assertPropertyReadReceipt, sameReadSelection, propertyReadSelection } from './property-read-contract.mjs';
import { editCapability } from './edit-schemas.mjs';
import { assertDataBatchReceipt } from './data/data-batch-receipt.mjs';
import { assertMaterialReceipt } from './material/material-receipt.mjs';
import { assertActorBatchReceipt } from './actor/actor-batch-receipt.mjs';
import { assertRuntimeInspectReceipt } from './runtime-inspect.mjs';
import { assertPlayControlReceipt } from './play-control.mjs';
import { assertPythonExecReceipt } from './python-exec.mjs';
import { assertLiveCodingReceipt } from './build/live-coding-receipt.mjs';
import { assertSavePackagesReceipt } from './asset-save.mjs';
import { assertDataStructureReceipt } from './data/data-structure-receipt.mjs';
import { assertBatchReceipt } from './blueprint/blueprint-batch-receipt.mjs';
import { blueprintBatchCapabilities } from './blueprint/blueprint-batch.mjs';
import { assertBlueprintStructureReceipt, assertBlueprintStructureLoadFacts } from './blueprint/blueprint-structure-receipt.mjs';
import { assertBlueprintDiscoveryReceipt } from './blueprint/blueprint-discovery-receipt.mjs';
import { DATA_EDIT_CAPABILITY, dataScalar } from './data/data-edit-operations.mjs';
import {
  OPERATION_CAPABILITIES, BLUEPRINT_WIDGET_STORED_ENABLED_CAPABILITY, BLUEPRINT_WIDGET_STORED_VISIBILITY_CAPABILITY, BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY, BUILD_ID, BLUEPRINT_RECEIPT_BUILDS, QUERY_READ_BUILDS, PROPERTY_READ_BUILD_ID, PREVIOUS_READ_BUILD_ID, OFFLINE_READ_BUILDS, HISTORICAL_BUILD_ID, HISTORICAL_DATA_BUILD_ID, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY, BLUEPRINT_NODE_USER_ENABLED_CAPABILITY, BLUEPRINT_NODE_COMMENT_CAPABILITY, BLUEPRINT_PIN_TEXT_SNAPSHOT_CAPABILITY, BLUEPRINT_GRAPH_STATE_CAPABILITY, BLUEPRINT_PIN_FLAGS_CAPABILITY, BLUEPRINT_PIN_DEFAULT_FLAGS_CAPABILITY, BLUEPRINT_MAP_VALUE_TYPE_CAPABILITY, BLUEPRINT_PIN_TYPE_FLAGS_CAPABILITY, BLUEPRINT_PIN_MEMBER_REFERENCE_CAPABILITY, REGISTRY_TAGS_CAPABILITY, REGISTRY_PACKAGE_FLAGS_CAPABILITY, REGISTRY_PACKAGE_EDGES_CAPABILITY, REGISTRY_DISK_SIZE_CAPABILITY, DISCOVERY_CLASS_CAPABILITY, DISCOVERY_TAGS_CAPABILITY, DEFAULT_NIAGARA_SECTIONS, LOADING_FLAGS, RECEIPT_SCHEMA, WORLD_COMPONENTS_CAPABILITY, WORLD_COMPONENT_STATE_CAPABILITY, WORLD_SCENE_VISIBILITY_CAPABILITY, WORLD_SCENE_FLAGS_CAPABILITY, WORLD_RELATIVE_TRANSFORM_CAPABILITY, WORLD_STATIC_MESH_CAPABILITY, WORLD_ACTOR_HIDDEN_CAPABILITY, WORLD_OBJECT_TAGS_CAPABILITY, WORLD_ACTOR_OWNER_CAPABILITY, WORLD_ACTOR_FOLDER_CAPABILITY, WORLD_ACTOR_LAYERS_CAPABILITY, WORLD_ACTOR_COLLISION_FLAG_CAPABILITY, WORLD_ACTOR_EDITOR_ONLY_FLAG_CAPABILITY, WORLD_PRIMITIVE_SHADOW_CAPABILITY, WORLD_PRIMITIVE_RENDER_PASS_CAPABILITY, WORLD_PRIMITIVE_CUSTOM_DEPTH_CAPABILITY, WORLD_PRIMITIVE_OWNER_VISIBILITY_CAPABILITY, WORLD_PRIMITIVE_DRAW_DISTANCE_CAPABILITY, WORLD_PRIMITIVE_DECALS_CAPABILITY, WORLD_PRIMITIVE_COLLISION_CAPABILITY, WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY, WORLD_PRIMITIVE_RESPONSES_CAPABILITY, WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY, WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY, WORLD_STREAMING_CAPABILITY, WORLD_STREAMING_STATE_CAPABILITY, contractFor,
} from './contract/wire.mjs';

export function requestPaths(mailbox, id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('request id must be a UUID');
  }
  const base = resolve(mailbox);
  return {
    request: resolve(base, 'requests', `${id}.json`),
    temporary: resolve(base, 'requests', `${id}.json.tmp`),
    receipt: resolve(base, 'receipts', `${id}.json`),
  };
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const uniqueCaseInsensitive = (names) => new Set(names.map((name) => name.toLowerCase())).size === names.length;

// One message per view: the envelope check reports which contract failed.
const CAPABILITY_ERROR = {
  properties: 'Property receipt requires current bridge and property_read_v1 capability',
  cached_subpaths: 'Cached subpaths receipt requires current bridge and asset_registry_cached_subpaths_v1 capability',
  discovery: 'Discovery receipt requires current bridge and asset_registry_discovery_v1 capability',
  world: 'World receipt requires current bridge and editor_world_v1 capability',
  registry: 'Registry receipt requires current bridge and asset_registry_v1 capability',
  defaults: 'Defaults receipt requires current bridge and blueprint_defaults_v1 capability; request was not replayed',
  data: 'Data receipt requires current bridge and data_assets_v1 capability; request was not replayed',
  material: 'Material receipt requires current bridge and material_inspect_v1 capability; request was not replayed',
  static_mesh: 'Static Mesh receipt requires current bridge and static_mesh_inspect_v1 capability; request was not replayed',
  niagara: 'Niagara receipt requires current native bridge, ue427-niagara-report-v2 and niagara_selective_v1 capability; request was not replayed',
};
const STRUCTURE_ERROR = {
  properties: 'Property receipt structure or selection invalid',
  full: 'Blueprint receipt structure invalid',
  cached_subpaths: 'Cached subpaths receipt structure or scope metadata invalid',
  discovery: 'Discovery receipt structure or scope metadata invalid',
  world: 'World receipt structure or scope metadata invalid',
  registry: 'Registry receipt structure or scope metadata invalid',
  defaults: 'Defaults receipt structure or bounded scope metadata invalid',
  data: 'Data receipt kind, structure, or bounded scope metadata invalid',
  material: 'Material receipt kind, structure, or bounded scope metadata invalid',
  static_mesh: 'Static Mesh receipt kind, structure, or scope metadata invalid',
  niagara: 'Niagara receipt kind, structure, or bounded scope metadata invalid',
  functions: '当前Editor桥接不支持functions，请更新模块/或使用full',
};
const FILTER_ERROR = {
  defaults: 'Defaults receipt property filter mismatch',
  data: 'Data receipt filter mismatch',
  niagara: 'Niagara receipt selector echo mismatch',
};
const LOADING_LABEL = { defaults: 'Defaults', data: 'Data', material: 'Material', static_mesh: 'Static Mesh', niagara: 'Niagara' };

function assertEnvelope(value, contract, request, expectedBuild, offline) {
  const label = request.operation === 'inspect_niagara' ? 'niagara' : contract.view;
  const failure = CAPABILITY_ERROR[label] ?? STRUCTURE_ERROR[label];
  if (contract.requiresBuildId && value.build_id !== expectedBuild) throw new Error(failure);
  if (contract.reportVersion && value.report_version !== contract.reportVersion) throw new Error(failure);
  if (contract.receiptCapabilities.length &&
      (!Array.isArray(value.capabilities) || !contract.receiptCapabilities.every((cap) => value.capabilities.includes(cap)))) {
    throw new Error(failure);
  }
  if (contract.requiresViewEcho && value.view !== contract.view) throw new Error(STRUCTURE_ERROR[label]);
  if (contract.forbiddenKeys.some((key) => key in value)) throw new Error(STRUCTURE_ERROR[label]);
  // Offline world/registry evidence may be incomplete; preserve that fact while
  // validating its shape. This is not the live always-complete contract.
  if (contract.complete === 'always' && value.complete_for_scope !== true &&
      !(offline && ['world', 'registry'].includes(contract.view) && value.complete_for_scope === false)) throw new Error(STRUCTURE_ERROR[label]);
  if (contract.complete === 'omissions' && typeof value.complete_for_scope !== 'boolean') throw new Error(STRUCTURE_ERROR[label]);
  // Scoped live and offline receipts must identify the selected view's coverage.
  if (contract.requiresScope) {
    const scopeMatches = contract.scope === undefined ? isText(value.scope) : value.scope === contract.scope;
    if (!scopeMatches || (!['discover_registry', 'cached_registry_subpaths'].includes(request.operation) && !isText(value.asset)) || !isText(value.session)) {
      throw new Error(STRUCTURE_ERROR[label]);
    }
  }
  if (contract.requiresLimitations && (!Array.isArray(value.limitations) || value.limitations.length === 0 ||
      !value.limitations.every(isText))) {
    throw new Error(STRUCTURE_ERROR[label]);
  }
}

function assertLoadingFlags(value, request, view) {
  const flags = LOADING_FLAGS;
  const capable = Array.isArray(value.capabilities) && value.capabilities.includes('load_if_needed_v1');
  if (request.loadIfNeeded === true && (!capable || !flags.every((key) => typeof value[key] === 'boolean'))) {
    throw new Error('native Editor bridge upgrade required for loadIfNeeded=true: missing load_if_needed_v1 capability or boolean loading metadata; request was not replayed');
  }
  // Legacy loaded-only reports may omit the extension. Partial or advertised
  // extensions must obey the new contract even when loading was not requested.
  if (capable || flags.some((key) => key in value)) {
    if (!flags.every((key) => typeof value[key] === 'boolean')) {
      throw new Error(LOADING_LABEL[view] ? `${LOADING_LABEL[view]} receipt requires boolean loading flags` : 'receipt loading flags must all be booleans');
    }
    if (request.loadIfNeeded !== undefined && value.load_if_needed !== request.loadIfNeeded) {
      throw new Error('receipt load_if_needed mismatch');
    }
    if (value.was_loaded === value.loaded_by_request || (value.loaded_by_request && !value.load_if_needed)) {
      throw new Error('receipt loading flags inconsistent with successful inspection');
    }
  }
}

/** Echo of a name filter: requested order preserved, unmatched a unique subset. */
function assertNameFilterEcho(value, requested, names, label) {
  if (requested === undefined) {
    if (names.some((key) => key in value)) throw new Error(FILTER_ERROR[label]);
    return;
  }
  const [requestedKey, unmatchedKey, unexaminedKey] = names;
  const missing = value[unmatchedKey];
  const deferred = unexaminedKey in value ? value[unexaminedKey] : [];
  if (!sameJson(value[requestedKey], requested) || !Array.isArray(missing) || !Array.isArray(deferred) ||
      ![...missing, ...deferred].every((name) => typeof name === 'string' && requested.includes(name)) ||
      !uniqueCaseInsensitive([...missing, ...deferred])) {
    throw new Error(FILTER_ERROR[label]);
  }
}

const asciiLower = (value) => /[^\x00-\x7f]/.test(value) ? value.replace(/[A-Z]/g, char => char.toLowerCase()) : value.toLowerCase();

const finiteTuple = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

function assertSchemaIdentity(data) {
  const identity = data.schema_identity;
  const fail = () => { throw new Error('Data receipt schema identity invalid'); };
  const exact = (item, keys) => isObject(item) && Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key));
  const guid = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
  const validGuid = (value) => guid(value) && value !== '00000000000000000000000000000000';
  if (!isObject(identity) || typeof identity.is_user_defined_struct !== 'boolean' || typeof identity.identity_valid !== 'boolean') fail();
  if (!identity.is_user_defined_struct) {
    if (!exact(identity, ['is_user_defined_struct', 'identity_valid']) || identity.identity_valid) fail();
    return;
  }
  if (!exact(identity, ['is_user_defined_struct', 'identity_valid', 'struct_guid', 'fields']) ||
      !guid(identity.struct_guid) || (identity.identity_valid && !validGuid(identity.struct_guid)) ||
      !Array.isArray(identity.fields) || identity.fields.length !== data.schema.length) fail();
  const names = new Set();
  const guids = new Set();
  for (let i = 0; i < identity.fields.length; i++) {
    const field = identity.fields[i];
    if (!isObject(field) || !exact(field, 'guid' in field ? ['name', 'guid', 'identity_valid'] : ['name', 'identity_valid']) ||
        !isText(field.name) || !isObject(data.schema[i]) || field.name !== data.schema[i].name ||
        names.has(field.name.toLowerCase()) || typeof field.identity_valid !== 'boolean' ||
        field.identity_valid !== identity.identity_valid || ('guid' in field && !guid(field.guid))) fail();
    names.add(field.name.toLowerCase());
    if (identity.identity_valid && (!validGuid(field.guid) || guids.has(field.guid))) fail();
    if ('guid' in field) guids.add(field.guid);
  }
}

function assertWorldComponents(value) {
  if (value.capabilities.includes('editor_world_static_materials_v1')) throw new Error(STRUCTURE_ERROR.world);
  const actors = value.world.levels.flatMap((level) => level.actors);
  const capable = value.capabilities.includes(WORLD_COMPONENTS_CAPABILITY);
  const componentState = value.capabilities.includes(WORLD_COMPONENT_STATE_CAPABILITY);
  const sceneFlags = value.capabilities.includes(WORLD_SCENE_FLAGS_CAPABILITY);
  const sceneVisibility = value.capabilities.includes(WORLD_SCENE_VISIBILITY_CAPABILITY);
  const relativeTransform = value.capabilities.includes(WORLD_RELATIVE_TRANSFORM_CAPABILITY);
  const primitiveShadow = value.capabilities.includes(WORLD_PRIMITIVE_SHADOW_CAPABILITY);
  const primitiveRenderPass = value.capabilities.includes(WORLD_PRIMITIVE_RENDER_PASS_CAPABILITY);
  const primitiveCustomDepth = value.capabilities.includes(WORLD_PRIMITIVE_CUSTOM_DEPTH_CAPABILITY);
  const primitiveOwnerVisibility = value.capabilities.includes(WORLD_PRIMITIVE_OWNER_VISIBILITY_CAPABILITY);
  const primitiveDrawDistance = value.capabilities.includes(WORLD_PRIMITIVE_DRAW_DISTANCE_CAPABILITY);
  const primitiveDecals = value.capabilities.includes(WORLD_PRIMITIVE_DECALS_CAPABILITY);
  const primitiveCollision = value.capabilities.includes(WORLD_PRIMITIVE_COLLISION_CAPABILITY);
  const primitiveObjectType = value.capabilities.includes(WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY);
  const primitiveResponses = value.capabilities.includes(WORLD_PRIMITIVE_RESPONSES_CAPABILITY);
  const primitiveNotifyCollision = value.capabilities.includes(WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY);
  const primitiveBodyPhysics = value.capabilities.includes(WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY);
  const staticMesh = value.capabilities.includes(WORLD_STATIC_MESH_CAPABILITY);
  const objectTags = value.capabilities.includes(WORLD_OBJECT_TAGS_CAPABILITY);
  const validTags = (tags) => Array.isArray(tags) && tags.every((tag) => tag === null || (typeof tag === 'string' && tag.length > 0 && tag.toLowerCase() !== 'none'));
  if (((componentState || sceneFlags || sceneVisibility || staticMesh || objectTags || primitiveShadow || primitiveRenderPass || primitiveCustomDepth || primitiveOwnerVisibility || primitiveDrawDistance || primitiveDecals || primitiveCollision || primitiveObjectType || primitiveResponses || primitiveNotifyCollision || primitiveBodyPhysics) && !capable) || (relativeTransform && !sceneFlags)) throw new Error(STRUCTURE_ERROR.world);
  if (!capable) {
    if (actors.some((actor) => 'components' in actor || 'tags' in actor)) throw new Error(STRUCTURE_ERROR.world);
    return;
  }

  // Ownership comes from nesting; attachment paths may point outside this snapshot.
  const paths = new Set([value.world.object_path]);
  const components = new Map();
  const addPath = (path) => {
    if (paths.has(path)) throw new Error(STRUCTURE_ERROR.world);
    paths.add(path);
  };
  for (const level of value.world.levels) {
    addPath(level.object_path);
    for (const actor of level.actors) {
      addPath(actor.object_path);
      if (objectTags ? !validTags(actor.tags) : 'tags' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (!Array.isArray(actor.components)) throw new Error(STRUCTURE_ERROR.world);
      for (const component of actor.components) {
        if (!isObject(component) || !isText(component.object_path) || !isText(component.class_path) ||
            typeof component.registered !== 'boolean') throw new Error(STRUCTURE_ERROR.world);
        const stateFields = ['creation_method', 'auto_activate', 'is_active', 'is_editor_only'];
        if (componentState ? !['native', 'simple_construction_script', 'user_construction_script', 'instance'].includes(component.creation_method) ||
            stateFields.slice(1).some((key) => typeof component[key] !== 'boolean') :
            stateFields.some((key) => key in component)) throw new Error(STRUCTURE_ERROR.world);
        if (objectTags ? !validTags(component.component_tags) : 'component_tags' in component) throw new Error(STRUCTURE_ERROR.world);
        addPath(component.object_path);
        if (primitiveShadow) {
          const shadow = component.primitive_shadow;
          const keys = ['cast_shadow', 'cast_dynamic_shadow', 'cast_static_shadow'];
          if (!Object.hasOwn(component, 'primitive_shadow') || (shadow !== null &&
              (!isObject(shadow) || Object.keys(shadow).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(shadow, key) && typeof shadow[key] === 'boolean') || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && shadow === null) throw new Error(STRUCTURE_ERROR.world);
        } else if ('primitive_shadow' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveRenderPass) {
          const renderPass = component.primitive_render_pass;
          const keys = ['render_in_main_pass', 'render_in_depth_pass', 'render_custom_depth'];
          if (!Object.hasOwn(component, 'primitive_render_pass') || (renderPass !== null &&
              (!isObject(renderPass) || Object.keys(renderPass).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(renderPass, key) && typeof renderPass[key] === 'boolean') || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && renderPass === null) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveShadow && (component.primitive_shadow === null) !== (renderPass === null)) throw new Error(STRUCTURE_ERROR.world);
        } else if ('primitive_render_pass' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveCustomDepth) {
          const depth = component.primitive_custom_depth;
          const keys = ['stencil_value', 'stencil_write_mask'];
          if (!Object.hasOwn(component, 'primitive_custom_depth') || (depth !== null &&
              (!isObject(depth) || Object.keys(depth).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(depth, key)) ||
               !Number.isInteger(depth.stencil_value) || depth.stencil_value < -2147483648 || depth.stencil_value > 2147483647 ||
               !Number.isInteger(depth.stencil_write_mask) || depth.stencil_write_mask < 0 || depth.stencil_write_mask > 255 ||
               component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && depth === null) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveShadow && (component.primitive_shadow === null) !== (depth === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveRenderPass && (component.primitive_render_pass === null) !== (depth === null)) throw new Error(STRUCTURE_ERROR.world);
        } else if ('primitive_custom_depth' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveOwnerVisibility) {
          const visibility = component.primitive_owner_visibility;
          const keys = ['owner_no_see', 'only_owner_see'];
          if (!Object.hasOwn(component, 'primitive_owner_visibility') || (visibility !== null &&
              (!isObject(visibility) || Object.keys(visibility).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(visibility, key) && typeof visibility[key] === 'boolean') || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && visibility === null) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveShadow && (component.primitive_shadow === null) !== (visibility === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveRenderPass && (component.primitive_render_pass === null) !== (visibility === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveCustomDepth && (component.primitive_custom_depth === null) !== (visibility === null)) throw new Error(STRUCTURE_ERROR.world);
        } else if ('primitive_owner_visibility' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveDrawDistance) {
          const distance = component.primitive_draw_distance;
          const numbers = ['min_draw_distance', 'desired_max_draw_distance', 'cached_max_draw_distance'];
          const flags = ['never_distance_cull', 'allow_cull_distance_volume'];
          const keys = [...numbers, ...flags];
          if (!Object.hasOwn(component, 'primitive_draw_distance') || (distance !== null &&
              (!isObject(distance) || Object.keys(distance).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(distance, key)) ||
               !numbers.every((key) => Number.isFinite(distance[key]) && Math.abs(distance[key]) <= 3.4028234663852886e38) ||
               !flags.every((key) => typeof distance[key] === 'boolean') || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && distance === null) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveShadow && (component.primitive_shadow === null) !== (distance === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveRenderPass && (component.primitive_render_pass === null) !== (distance === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveCustomDepth && (component.primitive_custom_depth === null) !== (distance === null)) throw new Error(STRUCTURE_ERROR.world);
          if (primitiveOwnerVisibility && (component.primitive_owner_visibility === null) !== (distance === null)) throw new Error(STRUCTURE_ERROR.world);
        } else if ('primitive_draw_distance' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveDecals) {
          const decals = component.primitive_receives_decals;
          if (!Object.hasOwn(component, 'primitive_receives_decals') ||
              (decals !== null && (typeof decals !== 'boolean' || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && decals === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance']]) {
            if (enabled && (component[field] === null) !== (decals === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_receives_decals' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveCollision) {
          const collision = component.primitive_collision_enabled;
          if (!Object.hasOwn(component, 'primitive_collision_enabled') ||
              (collision !== null && (!['no_collision', 'query_only', 'physics_only', 'query_and_physics'].includes(collision) || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && collision === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance'], [primitiveDecals, 'primitive_receives_decals']]) {
            if (enabled && (component[field] === null) !== (collision === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_collision_enabled' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveObjectType) {
          const objectType = component.primitive_collision_object_type;
          if (!Object.hasOwn(component, 'primitive_collision_object_type') ||
              (objectType !== null && (!Number.isInteger(objectType) || objectType < 0 || objectType > 255 || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && objectType === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance'], [primitiveDecals, 'primitive_receives_decals'],
            [primitiveCollision, 'primitive_collision_enabled']]) {
            if (enabled && (component[field] === null) !== (objectType === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_collision_object_type' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveResponses) {
          const responses = component.primitive_collision_responses;
          if (!Object.hasOwn(component, 'primitive_collision_responses') ||
              (responses !== null && (!Array.isArray(responses) || responses.length !== 32 ||
               !Array.from(responses).every((response) => Number.isInteger(response) && response >= 0 && response <= 255) || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && responses === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance'], [primitiveDecals, 'primitive_receives_decals'],
            [primitiveCollision, 'primitive_collision_enabled'], [primitiveObjectType, 'primitive_collision_object_type']]) {
            if (enabled && (component[field] === null) !== (responses === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_collision_responses' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveNotifyCollision) {
          const notify = component.primitive_notify_rigid_body_collision;
          if (!Object.hasOwn(component, 'primitive_notify_rigid_body_collision') ||
              (notify !== null && (typeof notify !== 'boolean' || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && notify === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance'], [primitiveDecals, 'primitive_receives_decals'],
            [primitiveCollision, 'primitive_collision_enabled'], [primitiveObjectType, 'primitive_collision_object_type'],
            [primitiveResponses, 'primitive_collision_responses']]) {
            if (enabled && (component[field] === null) !== (notify === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_notify_rigid_body_collision' in component) throw new Error(STRUCTURE_ERROR.world);
        if (primitiveBodyPhysics) {
          const physics = component.primitive_body_physics;
          const keys = ['simulate_physics', 'enable_gravity', 'use_ccd'];
          if (!Object.hasOwn(component, 'primitive_body_physics') || (physics !== null &&
              (!isObject(physics) || Object.keys(physics).length !== keys.length ||
               !keys.every((key) => Object.hasOwn(physics, key) && typeof physics[key] === 'boolean') || component.scene === null))) throw new Error(STRUCTURE_ERROR.world);
          if (staticMesh && component.static_mesh !== null && physics === null) throw new Error(STRUCTURE_ERROR.world);
          for (const [enabled, field] of [[primitiveShadow, 'primitive_shadow'], [primitiveRenderPass, 'primitive_render_pass'],
            [primitiveCustomDepth, 'primitive_custom_depth'], [primitiveOwnerVisibility, 'primitive_owner_visibility'],
            [primitiveDrawDistance, 'primitive_draw_distance'], [primitiveDecals, 'primitive_receives_decals'],
            [primitiveCollision, 'primitive_collision_enabled'], [primitiveObjectType, 'primitive_collision_object_type'],
            [primitiveResponses, 'primitive_collision_responses'], [primitiveNotifyCollision, 'primitive_notify_rigid_body_collision']]) {
            if (enabled && (component[field] === null) !== (physics === null)) throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('primitive_body_physics' in component) throw new Error(STRUCTURE_ERROR.world);
        if (staticMesh) {
          if (!Object.hasOwn(component, 'static_mesh') || (component.static_mesh !== null &&
              (!isObject(component.static_mesh) || Object.keys(component.static_mesh).length !== 1 ||
               !Object.hasOwn(component.static_mesh, 'asset_path') ||
               (component.static_mesh.asset_path !== null && !isText(component.static_mesh.asset_path)) || component.scene === null))) {
            throw new Error(STRUCTURE_ERROR.world);
          }
        } else if ('static_mesh' in component) throw new Error(STRUCTURE_ERROR.world);
        const scene = component.scene;
        if (scene !== null && (!isObject(scene) || typeof scene.attach_parent_path !== 'string' ||
            (scene.attach_parent_path !== '' && !isText(scene.attach_parent_path)) ||
            typeof scene.attach_socket_name !== 'string' ||
            !isObject(scene.cached_world_transform) ||
            !finiteTuple(scene.cached_world_transform.translation, 3) ||
            !finiteTuple(scene.cached_world_transform.rotation, 4) ||
            !finiteTuple(scene.cached_world_transform.scale, 3))) throw new Error(STRUCTURE_ERROR.world);
        if (scene !== null) {
          const relative = scene.relative_transform;
          if (relativeTransform ? !isObject(relative) || Object.keys(relative).length !== 3 ||
              !['location', 'rotation', 'scale'].every((key) => Object.hasOwn(relative, key) && finiteTuple(relative[key], 3))
            : 'relative_transform' in scene) throw new Error(STRUCTURE_ERROR.world);
          const visibility = ['visible_flag', 'hidden_in_game'];
          if (sceneVisibility ? visibility.some((key) => typeof scene[key] !== 'boolean')
            : visibility.some((key) => key in scene)) throw new Error(STRUCTURE_ERROR.world);
          const flags = ['absolute_location', 'absolute_rotation', 'absolute_scale'];
          if (sceneFlags ? flags.some((key) => typeof scene[key] !== 'boolean') || !['static', 'stationary', 'movable'].includes(scene.mobility)
            : [...flags, 'mobility'].some((key) => key in scene)) throw new Error(STRUCTURE_ERROR.world);
        }
        components.set(component.object_path, component);
      }
      if (actor.root_component_path !== '') {
        const root = actor.components.find((component) => component.object_path === actor.root_component_path);
        if (!root?.scene || !['translation', 'rotation', 'scale'].every((key) =>
          sameJson(root.scene.cached_world_transform[key], actor[key]))) throw new Error(STRUCTURE_ERROR.world);
      }
    }
  }
  for (const component of components.values()) {
    const parent = component.scene?.attach_parent_path;
    // A known level/actor path is not an external component reference.
    if (parent && paths.has(parent) && !components.get(parent)?.scene) throw new Error(STRUCTURE_ERROR.world);
  }
}

const PAYLOAD_VALIDATORS = {
  properties(value, _contract, request) {
    assertPropertyReadReceipt(value, request);
    if (value.read.target.kind === 'row') {
      const identity = value.read.target.schema_identity;
      if (Object.hasOwn(identity, 'identity_complete')) {
        if (identity.identity_complete !== false || identity.identity_valid !== false || identity.is_user_defined_struct !== true ||
            !value.read.budget_exhausted || !/^[0-9a-f]{32}$/.test(identity.struct_guid) ||
            Object.keys(identity).some(key => !['identity_complete', 'identity_valid', 'is_user_defined_struct', 'struct_guid'].includes(key))) throw new Error('Property row identity budget state invalid');
      } else assertSchemaIdentity({ schema_identity: identity, schema: value.read.fields.filter(field => !['missing', 'unexamined'].includes(field.state)) });
    }
  },
  cached_subpaths(value, _contract, request) {
    const fail = () => { throw new Error('Cached subpaths receipt structure, identity or scope invalid'); };
    const data = value.cached_subpaths;
    if (value.operation !== 'cached_registry_subpaths' || value.source !== 'cached_registry_paths' || value.load_if_needed !== false || value.truncated !== false || value.scope !== 'cached-registry-strict-subpaths' || !isObject(data) || Object.keys(data).sort().join(',') !== 'package_path,paths,recursive,source' || typeof data.package_path !== 'string' || asciiLower(data.package_path) !== asciiLower(request.packagePath) || data.recursive !== request.recursive || data.source !== 'cached_registry_paths' || !Array.isArray(data.paths)) fail();
    const seen = new Set(); let previous = null;
    const root = asciiLower(request.packagePath);
    for (const path of data.paths) {
      if (typeof path !== 'string' || !/^\/(?:[^.\/\\*?\x00-\x1f\x7f-\x9f]+\/)*[^.\/\\*?\x00-\x1f\x7f-\x9f]+$/.test(path) || /[^\S ]|[:"<>|,;'\[\]{}()&!~@#%^=+]/.test(path)) fail();
      const lower = asciiLower(path);
      if (!lower.startsWith(root + '/') || (!request.recursive && path.slice(root.length + 1).includes('/')) || seen.has(lower) || (previous !== null && previous > path)) fail();
      seen.add(lower); previous = path;
    }
  },
  discovery(value, _contract, request) {
    const fail = () => { throw new Error('Discovery receipt structure, identity or scope invalid'); };
    const data = value.discovery;
    const exact = (item, keys) => isObject(item) && Object.keys(item).length === keys.length && keys.every(key => Object.hasOwn(item, key));
    const filtered = request.assetClass !== undefined;
    const tagged = request.tagNames !== undefined;
    if (tagged && (!value.capabilities.includes(DISCOVERY_TAGS_CAPABILITY) || !Array.isArray(data?.tag_names) || data.tag_names.length !== request.tagNames.length || data.tag_names.some((name, i) => name !== request.tagNames[i]))) fail();
    if (filtered && (!value.capabilities.includes(DISCOVERY_CLASS_CAPABILITY) || data?.asset_class !== request.assetClass)) fail();
    if (value.operation !== 'discover_registry' || value.load_if_needed !== false || value.truncated !== false || value.scope !== 'disk-asset-registry-assets-under-package-path' ||
        !exact(data, ['package_path', 'recursive', 'source', 'assets', ...(filtered ? ['asset_class'] : []), ...(tagged ? ['tag_names'] : [])]) || typeof data.package_path !== 'string' || data.package_path.toLowerCase() !== request.packagePath.toLowerCase() || data.recursive !== request.recursive || data.source !== 'disk_asset_registry' || !Array.isArray(data.assets)) fail();
    const seen = new Set(); let previous = '';
    for (const asset of data.assets) {
      if (!exact(asset, ['object_path', 'package_name', 'package_path', 'asset_name', 'asset_class', ...(tagged ? ['tags'] : [])]) || !['object_path', 'package_name', 'package_path', 'asset_name', 'asset_class'].every(key => isText(asset[key]))) fail();
      if (tagged && (!Array.isArray(asset.tags) || asset.tags.length !== request.tagNames.length || asset.tags.some((tag, i) => !exact(tag, ['name', 'value']) || tag.name !== request.tagNames[i] || !(tag.value === null || typeof tag.value === 'string')))) fail();
      const path = asset.package_path.toLowerCase(); const root = request.packagePath.toLowerCase(); const identity = asset.object_path.toLowerCase();
      if ((filtered && asset.asset_class.toLowerCase() !== request.assetClass.toLowerCase()) || !(path === root || (request.recursive && path.startsWith(root + '/'))) || seen.has(identity) || (previous && previous > asset.object_path) ||
          !asset.package_name.startsWith(asset.package_path + '/') || asset.package_name.slice(asset.package_path.length + 1).includes('/') || asset.object_path !== asset.package_name + '.' + asset.asset_name) fail();
      seen.add(identity); previous = asset.object_path;
    }
  },
  world(value) {
    const world = value.world;
    if (!isObject(world) || !isText(world.object_path) || !isText(world.package_name) ||
        world.package_name.toLowerCase() !== value.asset.toLowerCase() ||
        !world.object_path.startsWith(world.package_name + '.') || world.object_path.length <= world.package_name.length + 1 || !Array.isArray(world.levels) ||
        !world.levels.every((level) => isObject(level) && isText(level.object_path) && isText(level.package_name) &&
          Array.isArray(level.actors) && level.actors.every((actor) => isObject(actor) &&
            isText(actor.object_path) && isText(actor.class_path) && typeof actor.root_component_path === 'string' &&
            (actor.root_component_path === '' || isText(actor.root_component_path)) &&
            finiteTuple(actor.translation, 3) && finiteTuple(actor.rotation, 4) && finiteTuple(actor.scale, 3)))) {
      throw new Error(STRUCTURE_ERROR.world);
    }
    const streaming = value.capabilities.includes(WORLD_STREAMING_CAPABILITY);
    const streamingState = value.capabilities.includes(WORLD_STREAMING_STATE_CAPABILITY);
    if (streamingState && !streaming) throw new Error(STRUCTURE_ERROR.world);
    if (streaming) {
      const keys = ['index', 'object_path', 'class_path', 'world_asset_path', 'loaded_level_path',
        ...(streamingState ? ['current_state', 'should_be_visible_flag', 'should_be_visible_in_editor', 'level_transform'] : [])];
      if (!Array.isArray(world.streaming_levels) || !world.streaming_levels.every((entry, index) => entry === null ||
          (isObject(entry) && Object.keys(entry).length === keys.length && keys.every(key => Object.hasOwn(entry, key)) &&
           entry.index === index && isText(entry.object_path) && isText(entry.class_path) &&
           typeof entry.world_asset_path === 'string' &&
           (entry.loaded_level_path === null || isText(entry.loaded_level_path)) &&
           (!streamingState || (['Removed', 'Unloaded', 'FailedToLoad', 'Loading', 'LoadedNotVisible', 'MakingVisible', 'LoadedVisible', 'MakingInvisible'].includes(entry.current_state) &&
             typeof entry.should_be_visible_flag === 'boolean' && typeof entry.should_be_visible_in_editor === 'boolean' &&
             isObject(entry.level_transform) && Object.keys(entry.level_transform).length === 3 &&
             ['translation', 'rotation', 'scale'].every(key => Object.hasOwn(entry.level_transform, key) && finiteTuple(entry.level_transform[key], key === 'rotation' ? 4 : 3))))))) throw new Error(STRUCTURE_ERROR.world);
    } else if ('streaming_levels' in world) throw new Error(STRUCTURE_ERROR.world);
    const hiddenFields = ['hidden_in_game', 'hidden_in_editor_at_startup', 'hidden_in_editor'];
    const hasHidden = value.capabilities.includes(WORLD_ACTOR_HIDDEN_CAPABILITY);
    const hasOwner = value.capabilities.includes(WORLD_ACTOR_OWNER_CAPABILITY);
    const hasFolder = value.capabilities.includes(WORLD_ACTOR_FOLDER_CAPABILITY);
    const hasLayers = value.capabilities.includes(WORLD_ACTOR_LAYERS_CAPABILITY);
    const hasCollisionFlag = value.capabilities.includes(WORLD_ACTOR_COLLISION_FLAG_CAPABILITY);
    const hasEditorOnlyFlag = value.capabilities.includes(WORLD_ACTOR_EDITOR_ONLY_FLAG_CAPABILITY);
    for (const actor of world.levels.flatMap((level) => level.actors)) {
      if (hasEditorOnlyFlag ? !Object.hasOwn(actor, 'is_editor_only_actor') || typeof actor.is_editor_only_actor !== 'boolean' : 'is_editor_only_actor' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (hasCollisionFlag ? !Object.hasOwn(actor, 'actor_enable_collision') || typeof actor.actor_enable_collision !== 'boolean' : 'actor_enable_collision' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (hasLayers ? !Object.hasOwn(actor, 'layers') || !Array.isArray(actor.layers) || !actor.layers.every((name) => name === null || (typeof name === 'string' && name.length > 0 && name.toLowerCase() !== 'none')) : 'layers' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (hasFolder ? !Object.hasOwn(actor, 'folder_path') || typeof actor.folder_path !== 'string' : 'folder_path' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (hasOwner ? !Object.hasOwn(actor, 'owner_actor_path') || (actor.owner_actor_path !== null && !isText(actor.owner_actor_path)) : 'owner_actor_path' in actor) throw new Error(STRUCTURE_ERROR.world);
      if (hasHidden ? hiddenFields.some((key) => typeof actor[key] !== 'boolean') :
        hiddenFields.some((key) => key in actor)) throw new Error(STRUCTURE_ERROR.world);
    }
    assertWorldComponents(value);
  },
  registry(value) {
    const registry = value.registry;
    if (!isObject(registry) || registry.is_loading_assets !== false ||
        typeof registry.dependencies_available !== 'boolean' || typeof registry.referencers_available !== 'boolean' ||
        !Array.isArray(registry.assets) || registry.assets.length === 0 ||
        !registry.assets.every((asset) => isObject(asset) && ['object_path', 'package_name', 'package_path', 'asset_name', 'asset_class'].every((key) => isText(asset[key])) && asset.package_name.toLowerCase() === value.asset.toLowerCase()) ||
        !['dependencies', 'referencers'].every((key) => Array.isArray(registry[key]) && registry[key].every(isText) && uniqueCaseInsensitive(registry[key]))) {
      throw new Error('Registry receipt structure invalid');
    }
    const hasDiskSize = value.capabilities.includes(REGISTRY_DISK_SIZE_CAPABILITY);
    if (hasDiskSize) {
      const data = registry.package_data;
      if (!Object.hasOwn(registry, 'package_data') || (data !== null &&
          (!isObject(data) || Object.keys(data).length !== 1 || typeof data.disk_size !== 'string' ||
           !/^(?:0|-[1-9][0-9]*|[1-9][0-9]*)$/.test(data.disk_size) || data.disk_size.length > 20 ||
           BigInt(data.disk_size) < -9223372036854775808n || BigInt(data.disk_size) > 9223372036854775807n))) {
        throw new Error('Registry receipt structure invalid');
      }
    } else if ('package_data' in registry) throw new Error('Registry receipt structure invalid');
    const hasEdges = value.capabilities.includes(REGISTRY_PACKAGE_EDGES_CAPABILITY);
    for (const [namesKey, edgesKey, availableKey] of [
      ['dependencies', 'dependency_edges', 'dependencies_available'],
      ['referencers', 'referencer_edges', 'referencers_available'],
    ]) {
      if (!hasEdges) {
        if (edgesKey in registry) throw new Error('Registry receipt structure invalid');
        continue;
      }
      const edges = registry[edgesKey];
      if (!Array.isArray(edges) || (!registry[availableKey] && (edges.length || registry[namesKey].length))) throw new Error('Registry receipt structure invalid');
      const projection = new Set();
      let previousName = null; let previousFlags = -1;
      for (const edge of edges) {
        if (!isObject(edge) || Object.keys(edge).length !== 5 || !['package_name', 'flags', 'hard', 'game', 'build'].every(key => Object.hasOwn(edge, key)) ||
            !isText(edge.package_name) || !Number.isInteger(edge.flags) || edge.flags < 0 || edge.flags > 7 ||
            edge.hard !== Boolean(edge.flags & 1) || edge.game !== Boolean(edge.flags & 2) || edge.build !== Boolean(edge.flags & 4) ||
            (previousName !== null && (edge.package_name < previousName || (edge.package_name === previousName && edge.flags <= previousFlags)))) throw new Error('Registry receipt structure invalid');
        projection.add(edge.package_name.toLowerCase());
        previousName = edge.package_name; previousFlags = edge.flags;
      }
      if (projection.size !== registry[namesKey].length || registry[namesKey].some(name => !projection.has(name.toLowerCase()))) throw new Error('Registry receipt structure invalid');
    }
    const hasTags = value.capabilities.includes(REGISTRY_TAGS_CAPABILITY);
    const hasPackageFlags = value.capabilities.includes(REGISTRY_PACKAGE_FLAGS_CAPABILITY);
    for (const asset of registry.assets) {
      if (hasPackageFlags ? !Number.isInteger(asset.package_flags) || asset.package_flags < 0 || asset.package_flags > 0xffffffff ||
          !Array.isArray(asset.chunk_ids) || !asset.chunk_ids.every(id => Number.isInteger(id) && id >= -0x80000000 && id <= 0x7fffffff) :
          'package_flags' in asset || 'chunk_ids' in asset) throw new Error('Registry receipt structure invalid');
      if (!hasTags) {
        if ('tags' in asset) throw new Error('Registry receipt structure invalid');
        continue;
      }
      if (!Array.isArray(asset.tags)) throw new Error('Registry receipt structure invalid');
      let previous = null;
      for (const tag of asset.tags) {
        if (!isObject(tag) || Object.keys(tag).length !== 2 || typeof tag.name !== 'string' || tag.name.length === 0 ||
            typeof tag.value !== 'string' ||
            (previous !== null && previous >= tag.name)) throw new Error('Registry receipt structure invalid');
        previous = tag.name;
      }
    }
  },
  full(value, _contract, _request, expectedBuild) {
    const cachedText = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY);
    const failCachedText = () => { throw new Error('Blueprint widget cached text receipt invalid'); };
    if (cachedText && (![...QUERY_READ_BUILDS, PREVIOUS_READ_BUILD_ID].includes(value.build_id) || value.build_id !== expectedBuild || !Array.isArray(value.widgets))) failCachedText();
    for (const widget of Array.isArray(value.widgets) ? value.widgets : []) {
      if (!isObject(widget)) { if (cachedText) failCachedText(); else continue; }
      const hasText = Object.hasOwn(widget, 'cached_display_text');
      const hasOmission = Object.hasOwn(widget, 'cached_display_text_omitted');
      if (!cachedText) { if (hasText || hasOmission) failCachedText(); else continue; }
      if (widget.class === '/Script/UMG.TextBlock' || hasText || hasOmission) {
        if (hasText === hasOmission || widget.value_source !== 'asset_widget_tree' ||
            (hasText && typeof widget.cached_display_text !== 'string') ||
            (hasOmission && widget.cached_display_text_omitted !== 'string_table_reference') ||
            ['text', 'text_omitted', 'stored_text', 'stored_text_omitted'].some(key => Object.hasOwn(widget, key))) failCachedText();
      }
    }
    const storedVisibility = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_WIDGET_STORED_VISIBILITY_CAPABILITY);
    const failVisibility = () => { throw new Error('Blueprint widget stored visibility receipt invalid'); };
    const visibilityValues = ['visible', 'collapsed', 'hidden', 'hit_test_invisible', 'self_hit_test_invisible'];
    if (storedVisibility && (![...QUERY_READ_BUILDS, PREVIOUS_READ_BUILD_ID].includes(value.build_id) || value.build_id !== expectedBuild || !Array.isArray(value.widgets))) failVisibility();
    for (const widget of Array.isArray(value.widgets) ? value.widgets : []) {
      if (!isObject(widget)) { if (storedVisibility) failVisibility(); else continue; }
      const fields = ['stored_visibility', 'stored_visibility_source', 'stored_visibility_omitted'];
      if (!storedVisibility) { if (fields.some(key => Object.hasOwn(widget, key))) failVisibility(); continue; }
      if (!visibilityValues.includes(widget.stored_visibility) || widget.stored_visibility_source !== 'asset_widget_tree' ||
          Object.hasOwn(widget, 'stored_visibility_omitted')) failVisibility();
    }
    const storedEnabled = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_WIDGET_STORED_ENABLED_CAPABILITY);
    const failEnabled = () => { throw new Error('Blueprint widget stored enabled receipt invalid'); };
    if (storedEnabled && (![...QUERY_READ_BUILDS, PREVIOUS_READ_BUILD_ID].includes(value.build_id) || value.build_id !== expectedBuild || !Array.isArray(value.widgets))) failEnabled();
    for (const widget of Array.isArray(value.widgets) ? value.widgets : []) {
      if (!isObject(widget)) { if (storedEnabled) failEnabled(); else continue; }
      const fields = ['stored_is_enabled', 'stored_is_enabled_source', 'stored_is_enabled_omitted'];
      if (!storedEnabled) { if (fields.some(key => Object.hasOwn(widget, key))) failEnabled(); continue; }
      if (!Object.hasOwn(widget, fields[0]) || typeof widget.stored_is_enabled !== 'boolean' ||
          !Object.hasOwn(widget, fields[1]) || widget.stored_is_enabled_source !== 'asset_widget_tree' ||
          Object.hasOwn(widget, fields[2])) failEnabled();
    }
    const nodeSlots = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY);
    const failNodeSlots = () => { throw new Error('Blueprint graph node slots receipt invalid'); };
    if (nodeSlots && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failNodeSlots();
    const rawFacts = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_RAW_FACTS_CAPABILITY);
    const failRawFacts = () => { throw new Error('Blueprint pin raw facts receipt invalid'); };
    if (rawFacts && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failRawFacts();
    const userEnabled = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_NODE_USER_ENABLED_CAPABILITY);
    const failUserEnabled = () => { throw new Error('Blueprint node user enabled state receipt invalid'); };
    if (userEnabled && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failUserEnabled();
    const nodeComments = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_NODE_COMMENT_CAPABILITY);
    const failNodeComments = () => { throw new Error('Blueprint node comment receipt invalid'); };
    if (nodeComments && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failNodeComments();
    const textSnapshot = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_TEXT_SNAPSHOT_CAPABILITY);
    const failTextSnapshot = () => { throw new Error('Blueprint pin text snapshot receipt invalid'); };
    const capable = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_GRAPH_STATE_CAPABILITY);
    const pinFlags = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_FLAGS_CAPABILITY);
    const defaultFlags = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_DEFAULT_FLAGS_CAPABILITY);
    const mapValues = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_MAP_VALUE_TYPE_CAPABILITY);
    const typeFlags = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_TYPE_FLAGS_CAPABILITY);
    const memberReferences = Array.isArray(value.capabilities) && value.capabilities.includes(BLUEPRINT_PIN_MEMBER_REFERENCE_CAPABILITY);
    const failMemberReferences = () => { throw new Error('Blueprint pin member reference receipt invalid'); };
    const failTypeFlags = () => { throw new Error('Blueprint pin type flags receipt invalid'); };
    const failMapValues = () => { throw new Error('Blueprint map value type receipt invalid'); };
    const failDefaultFlags = () => { throw new Error('Blueprint pin default flags receipt invalid'); };
    const fail = () => { throw new Error('Blueprint graph state receipt invalid'); };
    const failFlags = () => { throw new Error('Blueprint pin flags receipt invalid'); };
    if (textSnapshot && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failTextSnapshot();
    if (capable && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) fail();
    if (pinFlags && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failFlags();
    if (defaultFlags && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failDefaultFlags();
    if (mapValues && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failMapValues();
    if (typeFlags && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failTypeFlags();
    if (memberReferences && (value.build_id !== expectedBuild || !Array.isArray(value.graphs))) failMemberReferences();
    if (!Array.isArray(value.graphs)) return;
    let rawNodeCount = 0;
    let rawPinCount = 0;
    for (const graph of value.graphs) {
      if (nodeSlots) {
        if (!isObject(graph) || !Array.isArray(graph.nodes) || !Number.isSafeInteger(graph.node_slot_count) || graph.node_slot_count < 0 ||
            !Number.isSafeInteger(graph.null_node_count) || graph.null_node_count < 0 || graph.node_slot_count !== graph.null_node_count + graph.nodes.length) failNodeSlots();
      } else if (isObject(graph) && ('node_slot_count' in graph || 'null_node_count' in graph)) failNodeSlots();
      if (rawFacts && (!isObject(graph) || !Array.isArray(graph.nodes))) failRawFacts();
      if (userEnabled && (!isObject(graph) || !Array.isArray(graph.nodes))) failUserEnabled();
      if (nodeComments && (!isObject(graph) || !Array.isArray(graph.nodes))) failNodeComments();
      if (textSnapshot && (!isObject(graph) || !Array.isArray(graph.nodes))) failTextSnapshot();
      if (capable && (!isObject(graph) || !Array.isArray(graph.nodes))) fail();
      if (pinFlags && (!isObject(graph) || !Array.isArray(graph.nodes))) failFlags();
      if (defaultFlags && (!isObject(graph) || !Array.isArray(graph.nodes))) failDefaultFlags();
      if (mapValues && (!isObject(graph) || !Array.isArray(graph.nodes))) failMapValues();
      if (typeFlags && (!isObject(graph) || !Array.isArray(graph.nodes))) failTypeFlags();
      if (memberReferences && (!isObject(graph) || !Array.isArray(graph.nodes))) failMemberReferences();
      if (!isObject(graph) || !Array.isArray(graph.nodes)) continue;
      for (const node of graph.nodes) {
        if (rawFacts) {
          if (!isObject(node) || !Array.isArray(node.pins) || !Number.isSafeInteger(node.pin_slot_count) || node.pin_slot_count < 0 ||
              !Number.isSafeInteger(node.null_pin_count) || node.null_pin_count < 0 || node.pin_slot_count !== node.null_pin_count + node.pins.length) failRawFacts();
          rawNodeCount++;
          rawPinCount += node.pins.length;
        } else if (isObject(node) && ('pin_slot_count' in node || 'null_pin_count' in node)) failRawFacts();
        if (userEnabled ? !isObject(node) || typeof node.user_set_enabled_state !== 'boolean' : isObject(node) && 'user_set_enabled_state' in node) failUserEnabled();
        if (nodeComments ? !isObject(node) || typeof node.node_comment !== 'string' : isObject(node) && 'node_comment' in node) failNodeComments();
        if (textSnapshot && (!isObject(node) || !Array.isArray(node.pins))) failTextSnapshot();
        if (capable && (!isObject(node) || !['enabled', 'disabled', 'development_only'].includes(node.desired_enabled_state) || !Array.isArray(node.pins))) fail();
        if (pinFlags && (!isObject(node) || !Array.isArray(node.pins))) failFlags();
        if (defaultFlags && (!isObject(node) || !Array.isArray(node.pins))) failDefaultFlags();
        if (mapValues && (!isObject(node) || !Array.isArray(node.pins))) failMapValues();
        if (typeFlags && (!isObject(node) || !Array.isArray(node.pins))) failTypeFlags();
        if (memberReferences && (!isObject(node) || !Array.isArray(node.pins))) failMemberReferences();
        if (!isObject(node)) continue;
        if (!capable && 'desired_enabled_state' in node) fail();
        if (!Array.isArray(node.pins)) continue;
        for (const pin of node.pins) {
          const rawKeys = ['is_trashed', 'owner_is_node', 'default_text_is_empty', 'default_object_is_null', 'raw_link_count'];
          if (rawFacts) {
            if (!isObject(pin) || rawKeys.slice(0, 4).some((key) => typeof pin[key] !== 'boolean') ||
                !Number.isSafeInteger(pin.raw_link_count) || pin.raw_link_count < 0 ||
                !Array.isArray(pin.links) || !Array.isArray(pin.link_identities) ||
                pin.raw_link_count !== pin.links.length || pin.raw_link_count !== pin.link_identities.length) failRawFacts();
          } else if (isObject(pin) && rawKeys.some((key) => key in pin)) failRawFacts();
          if (textSnapshot) {
            if (!isObject(pin) || typeof pin.autogenerated_default_value !== 'string' || !isObject(pin.default_text) ||
                Object.keys(pin.default_text).sort().join(',') !== 'display,export_text' ||
                typeof pin.default_text.display !== 'string' || typeof pin.default_text.export_text !== 'string') failTextSnapshot();
          } else if (isObject(pin) && ('autogenerated_default_value' in pin || 'default_text' in pin)) failTextSnapshot();
          if (capable ? !isObject(pin) || typeof pin.is_orphaned !== 'boolean' : isObject(pin) && 'is_orphaned' in pin) fail();
          if (pinFlags ? !isObject(pin) || typeof pin.hidden !== 'boolean' || typeof pin.not_connectable !== 'boolean' : isObject(pin) && ('hidden' in pin || 'not_connectable' in pin)) failFlags();
          if (defaultFlags ? !isObject(pin) || typeof pin.default_value_is_read_only !== 'boolean' || typeof pin.default_value_is_ignored !== 'boolean' : isObject(pin) && ('default_value_is_read_only' in pin || 'default_value_is_ignored' in pin)) failDefaultFlags();
          if (typeFlags ? !isObject(pin) || typeof pin.is_weak_pointer !== 'boolean' || typeof pin.is_uobject_wrapper !== 'boolean' : isObject(pin) && ('is_weak_pointer' in pin || 'is_uobject_wrapper' in pin)) failTypeFlags();
          if (memberReferences) {
            if (!isObject(pin) || !isObject(pin.subcategory_member_reference)) failMemberReferences();
            const member = pin.subcategory_member_reference;
            if (Object.keys(member).sort().join(',') !== 'guid,name,parent_path' ||
                !(member.parent_path === null || isText(member.parent_path)) ||
                !(member.name === null || (typeof member.name === 'string' && member.name.length > 0 && member.name !== 'None')) ||
                !(member.guid === null || (typeof member.guid === 'string' && /^[0-9a-f]{32}$/i.test(member.guid) && !/^0{32}$/.test(member.guid)))) failMemberReferences();
          } else if (isObject(pin) && 'subcategory_member_reference' in pin) failMemberReferences();
          if (!mapValues) {
            if (isObject(pin) && 'map_value_type' in pin) failMapValues();
            continue;
          }
          if (!isObject(pin) || !Number.isInteger(pin.container) || pin.container < 0 || pin.container > 3 || !('map_value_type' in pin)) failMapValues();
          const terminal = pin.map_value_type;
          if (pin.container !== 3) { if (terminal !== null) failMapValues(); continue; }
          if (!isObject(terminal) || typeof terminal.category !== 'string' || typeof terminal.subcategory !== 'string' ||
              typeof terminal.is_const !== 'boolean' || typeof terminal.is_weak_pointer !== 'boolean' || typeof terminal.is_uobject_wrapper !== 'boolean' ||
              !isObject(terminal.subcategory_object)) failMapValues();
          const object = terminal.subcategory_object;
          if (!['null', 'valid', 'invalid'].includes(object.state) || !('path' in object) ||
              (object.state === 'valid' ? !isText(object.path) : object.path !== null)) failMapValues();
        }
      }
    }
    if (rawFacts && (value.graph_count !== value.graphs.length || value.node_count !== rawNodeCount || value.pin_count !== rawPinCount)) failRawFacts();
  },
  functions(value) {
    if (value.view !== 'functions' || !Array.isArray(value.generated_functions)) {
      throw new Error(STRUCTURE_ERROR.functions);
    }
  },
  defaults(value, _contract, request) {
    if (!isObject(value.defaults)) throw new Error(STRUCTURE_ERROR.defaults);
    assertNameFilterEcho(value, request.propertyNames,
      ['requested_property_names', 'unmatched_property_names', 'unexamined_property_names'], 'defaults');
  },
  data(value, _contract, request) {
    if (!['data_asset', 'data_table'].includes(value.asset_kind) || !isObject(value.data)) {
      throw new Error(STRUCTURE_ERROR.data);
    }
    if (value.asset_kind === 'data_asset' ?
        !Array.isArray(value.data.properties) || !Array.isArray(value.data.schema) ||
          ['row_struct', 'rows', 'schema_identity'].some((key) => key in value.data) || request.rowNames !== undefined :
        !isText(value.data.row_struct) || !Array.isArray(value.data.schema) ||
          !Array.isArray(value.data.rows) || 'properties' in value.data) {
      throw new Error('Data receipt kind-specific structure invalid');
    }
    if (value.asset_kind === 'data_table' && 'schema_identity' in value.data) assertSchemaIdentity(value.data);
    assertNameFilterEcho(value, request.propertyNames,
      ['requested_property_names', 'unmatched_property_names', 'unexamined_property_names'], 'data');
    assertNameFilterEcho(value, request.rowNames,
      ['requested_row_names', 'unmatched_row_names', 'unexamined_row_names'], 'data');
  },
  material(value) {
    if (!['material', 'material_instance'].includes(value.asset_kind) || !isObject(value.material)) {
      throw new Error(STRUCTURE_ERROR.material);
    }
    const material = value.material;
    if (value.asset_kind === 'material' ?
        !isObject(material.properties) || !Array.isArray(material.expressions) || !Array.isArray(material.inputs) ||
          ['parent', 'local_overrides', 'base_property_overrides'].some((key) => key in material) :
        typeof material.parent !== 'string' || !isObject(material.local_overrides) ||
          !isObject(material.base_property_overrides) ||
          ['properties', 'expressions', 'inputs'].some((key) => key in material)) {
      throw new Error('Material receipt kind-specific structure invalid');
    }
  },
  static_mesh(value) {
    const fail = () => { throw new Error(STRUCTURE_ERROR.static_mesh); };
    const exact = (item, keys) => isObject(item) && Object.keys(item).length === keys.length && keys.every(key => Object.hasOwn(item, key));
    const uint = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
    const int32 = n => Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff;
    const flags = ['enable_collision', 'cast_shadow', 'visible_in_ray_tracing', 'force_opaque'];
    const mesh = value.static_mesh;
    if (value.asset_kind !== 'static_mesh' || value.scope !== 'static-mesh-material-slots-authored-section-map-and-existing-render-lod-sections' ||
        !isText(value.asset_class) || typeof value.dirty !== 'boolean' ||
        !exact(mesh, ['materials', 'section_info_map', 'render_data']) ||
        !Array.isArray(mesh.materials) || !Array.isArray(mesh.section_info_map) ||
        !exact(mesh.render_data, ['state', 'lods']) || !Array.isArray(mesh.render_data.lods) ||
        !['available', 'unavailable'].includes(mesh.render_data.state) ||
        value.complete_for_scope !== (mesh.render_data.state === 'available') ||
        (mesh.render_data.state === 'unavailable' && mesh.render_data.lods.length !== 0)) fail();
    for (const [index, slot] of mesh.materials.entries()) {
      if (!exact(slot, ['index', 'slot_name', 'imported_slot_name', 'material']) || slot.index !== index ||
          !uint(slot.index, 0x7fffffff) || typeof slot.slot_name !== 'string' || typeof slot.imported_slot_name !== 'string' ||
          !exact(slot.material, ['state', 'path']) || !['null', 'valid', 'invalid'].includes(slot.material.state) ||
          (slot.material.state === 'valid' ? !isText(slot.material.path) : slot.material.path !== null)) fail();
    }
    const entries = new Map(); let previous = -1;
    for (const entry of mesh.section_info_map) {
      if (!exact(entry, ['key', 'lod_index', 'section_index', 'material_index', ...flags]) ||
          !uint(entry.key, 0xffffffff) || entry.key <= previous || !uint(entry.lod_index, 0xffff) ||
          !uint(entry.section_index, 0xffff) || entry.key !== entry.lod_index * 65536 + entry.section_index ||
          !int32(entry.material_index) || flags.some(key => typeof entry[key] !== 'boolean')) fail();
      entries.set(entry.key, entry); previous = entry.key;
    }
    for (const [lodIndex, lod] of mesh.render_data.lods.entries()) {
      if (!exact(lod, ['lod_index', 'sections']) || lod.lod_index !== lodIndex || !uint(lod.lod_index, 0x7fffffff) || !Array.isArray(lod.sections)) fail();
      for (const [sectionIndex, section] of lod.sections.entries()) {
        if (!exact(section, ['section_index', 'material_index', 'first_index', 'num_triangles', 'min_vertex_index', 'max_vertex_index', ...flags, 'material_slot_valid', 'authored_entry_key']) ||
            section.section_index !== sectionIndex || !uint(section.section_index, 0x7fffffff) || !int32(section.material_index) ||
            !['first_index', 'num_triangles', 'min_vertex_index', 'max_vertex_index'].every(key => uint(section[key], 0xffffffff)) ||
            flags.some(key => typeof section[key] !== 'boolean') ||
            section.material_slot_valid !== (section.material_index >= 0 && section.material_index < mesh.materials.length)) fail();
        const key = lodIndex <= 0xffff && sectionIndex <= 0xffff ? lodIndex * 65536 + sectionIndex : null;
        if (section.authored_entry_key !== (entries.has(key) ? key : null)) fail();
      }
    }
  },
  niagara(value, _contract, request) {
    if (!['niagara_system', 'niagara_emitter', 'niagara_script'].includes(value.asset_kind) || !isObject(value.niagara)) {
      throw new Error(STRUCTURE_ERROR.niagara);
    }
    const sections = request.sections ?? DEFAULT_NIAGARA_SECTIONS;
    const paths = request.objectPaths ?? [];
    if (!sameJson(value.requested_sections, sections) || !sameJson(value.requested_object_paths, paths) ||
        !Array.isArray(value.unmatched_object_paths) ||
        !value.unmatched_object_paths.every((path) => typeof path === 'string' && paths.includes(path)) ||
        !uniqueCaseInsensitive(value.unmatched_object_paths)) {
      throw new Error(FILTER_ERROR.niagara);
    }
  },
};

/**
 * Validate one receipt against the request that produced it. `expected` is
 * `{ request, requestId }`; the request carries the whole contract, so no
 * second copy of the expected shape is threaded through call sites.
 */
export function parseReceipt(text, expected) {
  return parseReceiptWithBuild(text, expected, BUILD_ID);
}

/** Parse a receipt from offline storage, never a live bridge response. */
export function parseOfflineReceipt(text, expected) {
  // Descriptor-based snapshot rejects accessors without invoking them. Its depth
  // limit is not a total width, node, byte or resource bound; it does not defend
  // against hostile same-process JS Proxies.
  expected = offlineExpectation(expected);
  return parseReceiptWithBuild(text, expected, expected.build, true);
}

function offlineExpectation(input) {
  const expected = snapshot(input);
  const { request, requestId, build } = expected ?? {};
  if (request?.operation === 'query') {
    if (!QUERY_READ_BUILDS.includes(build) || !isText(requestId) || !isText(request.session)) throw new TypeError('Query source requires the exact build, request and session');
    return { ...expected, request: queryRequestData(request, build) };
  }
  const discovery = ['discover_registry', 'cached_registry_subpaths'].includes(request?.operation);
  const blueprint = request?.operation === 'read_blueprint_structure';
  const allowedBuild = blueprint ? BLUEPRINT_RECEIPT_BUILDS.includes(build) : OFFLINE_READ_BUILDS.includes(build) ||
    (build === HISTORICAL_DATA_BUILD_ID && request?.operation === 'inspect' && request.view === 'data');
  if (!['read', 'read_blueprint_structure', 'inspect', 'inspect_niagara', 'discover_registry', 'cached_registry_subpaths'].includes(request?.operation) ||
      !isText(requestId) || !isText(request.project) || !isText(request.session) ||
      !(discovery ? isText(request.packagePath) && typeof request.recursive === 'boolean' : isText(request.asset)) ||
      !allowedBuild || request.operation === 'read' && ![...QUERY_READ_BUILDS, PROPERTY_READ_BUILD_ID].includes(build)) {
    throw new TypeError('parseOfflineReceipt requires a reading request, requestId, session, target, project and allowed build');
  }
  if (request.operation === 'read') return { ...expected, request: { ...request, ...propertyReadSelection(request) } };
  return expected;
}

// The consumer inspects a detached copy; only the untouched JSON value is
// validated. The callback cannot manufacture or mutate a trusted receipt.
function copyJson(value) {
  if (value === null || typeof value !== 'object') return value;
  const root = Array.isArray(value) ? [] : {};
  const pending = [[value, root]];
  while (pending.length) {
    const [source, target] = pending.pop();
    for (const key of Object.keys(source)) {
      const item = source[key];
      const copy = item !== null && typeof item === 'object' ? (Array.isArray(item) ? [] : {}) : item;
      Object.defineProperty(target, key, { value: copy, enumerable: true, configurable: true, writable: true });
      if (copy !== item) pending.push([item, copy]);
    }
  }
  return root;
}

export function readOfflineObservation(text, expectationFor, source) {
  let value;
  if (source !== undefined) {
    source = snapshot(source, 0, 'observation source', 10);
    const keys = ['receiptPath', 'project', 'asset', 'session', 'build', 'requestId', 'operation', 'view', 'selection'];
    if (!isObject(source) || Object.keys(source).some(key => !keys.includes(key)) || keys.filter(key => key !== 'selection').some(key => !isText(source[key])) || !isObject(source.selection)) throw new TypeError('Observation requires a complete expected source');
    const request = { ...source.selection, operation: source.operation, view: source.view, project: source.project, asset: ['query', 'read'].includes(source.operation) ? source.asset.split('.')[0] : source.asset, session: source.session };
    const validated = parseOfflineReceipt(text, { request, requestId: source.requestId, build: source.build });
    value = source.operation === 'query' ? validated.result : validated;
  } else {
    try {
      value = JSON.parse(text);
    } catch {
      throw new SyntaxError('receipt JSON invalid');
    }
  }
  // Only top-level envelope fields are projected. Malformed nested values within
  // those fields are also copied, so the projection does not bound memory use.
  let header = value;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    header = {};
    for (const key of ['schema', 'request_id', 'status', 'project', 'session', 'build_id', 'view', 'scope', 'report_version', 'capabilities', 'asset', 'complete_for_scope', 'requested_property_names', 'requested_row_names', 'requested_sections', 'requested_object_paths']) {
      if (Object.hasOwn(value, key)) Object.defineProperty(header, key, { value: copyJson(value[key]), enumerable: true, writable: true, configurable: true });
    }
  } else if (Array.isArray(value)) header = [];
  const expected = offlineExpectation(expectationFor(header));
  return validateReceiptValue(value, expected, expected.build, true);
}

function parseReceiptWithBuild(text, expected, expectedBuild, offline = false) {
  const { request, requestId } = expected ?? {};
  if (!request || typeof requestId !== 'string') throw new TypeError('parseReceipt requires { request, requestId }');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError('receipt JSON invalid');
  }
  return validateReceiptValue(value, expected, expectedBuild, offline);
}

function buildMismatchError(expectedBuild, actualBuild) {
  const actual = typeof actualBuild === 'string' && /^[\x20-\x7e]{1,128}$/.test(actualBuild) ? actualBuild : actualBuild === undefined ? 'missing' : 'invalid';
  return new Error(`receipt build mismatch (expected ${expectedBuild}, got ${actual})`);
}

function validateReceiptValue(value, expected, expectedBuild, offline) {
  const { request, requestId } = expected;
  if (request.operation === 'query') {
    const checked = queryRequestData({ ...request }, expectedBuild);
    const expectedProject = !offline && typeof expected.project === 'string' ? expected.project : checked.project;
    if (!isObject(value) || value.schema !== RECEIPT_SCHEMA || value.request_id !== requestId || value.project?.toLowerCase() !== expectedProject.toLowerCase() || checked.session && value.session !== checked.session || value.build_id !== expectedBuild || value.operation !== 'query' || value.view !== 'query') throw new Error('Query receipt envelope identity mismatch');
    if (value.status !== 'ok') {
      if (offline) throw new Error('Offline query receipt must be successful');
      return value;
    }
    assertQueryEcho(value.query, checked.query);
    assertEnvelope(value, contractFor('query', 'query'), checked, expectedBuild, offline);
    if (!Array.isArray(value.capabilities) || !value.capabilities.includes(QUERY_CAPABILITY) || !isObject(value.result) || typeof value.asset !== 'string' || ![checked.asset, `${checked.asset}.${checked.asset.split('/').at(-1)}`].some(asset => asset.toLowerCase() === value.asset.toLowerCase())) throw new Error('Query receipt result or capability mismatch');
    const logical = logicalQueryRequest(checked);
    if (logical.operation !== 'cpp') {
      if (value.result.status !== 'ok' || typeof value.result.complete_for_scope === 'boolean' && value.complete_for_scope !== value.result.complete_for_scope) throw new Error('Query and domain execution status or coverage mismatch');
      validateReceiptValue(value.result, { ...expected, request: logical }, expectedBuild, offline);
    }
    return value;
  }
  const expectedProject = !offline && typeof expected.project === 'string' ? expected.project : request.project;
  if (value?.schema !== RECEIPT_SCHEMA || value.request_id !== requestId) {
    throw new Error('receipt schema/request mismatch');
  }
  if (typeof value.project !== 'string' || value.project.toLowerCase() !== expectedProject.toLowerCase()) {
    throw new Error('receipt project mismatch');
  }
  if (request.session && value.session !== request.session) throw new Error('receipt session mismatch');
  // A ready handshake must report version mismatches for diagnostics. It
  // never authorizes an operation. Operation receipts require the expected ID.
  const handshake = !offline && request.operation === 'status' && value.status === 'ready' && isText(value.build_id);
  const legacyBuildOptional = !offline && (value.status !== 'ok' || request.operation === 'status' ||
    (request.operation === 'inspect' && ['full', 'functions'].includes(request.view ?? 'full')));
  if (offline && value.build_id !== expectedBuild) throw buildMismatchError(expectedBuild, value.build_id);
  if ((offline || 'capabilities' in value) && (!Array.isArray(value.capabilities) || !value.capabilities.every(isText))) {
    throw new Error('receipt capabilities invalid');
  }
  if (offline) {
    if ('complete_for_scope' in value && typeof value.complete_for_scope !== 'boolean') {
      throw new Error('offline receipt complete_for_scope invalid');
    }
    if (expectedBuild === HISTORICAL_DATA_BUILD_ID && value.asset_kind !== 'data_table') {
      throw new Error('historical data receipt requires data_table asset kind');
    }
    const blueprint = request.operation === 'read_blueprint_structure';
    if (value.status !== 'ok' || (!blueprint && !contractFor(request.operation, request.view)) ||
        ('view' in value && value.view !== (blueprint ? 'structure' : request.view ?? 'full'))) {
      throw new Error('offline receipt status or view mismatch');
    }
    if (!['discover_registry', 'cached_registry_subpaths'].includes(request.operation) && (typeof value.asset !== 'string' ||
        ![request.asset, `${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}`]
          .some((path) => path.toLowerCase() === value.asset.toLowerCase()))) {
      throw new Error('receipt asset mismatch');
    }
  }

  if (request.operation === 'read_blueprint_structure' && value.status !== 'ok' && Object.hasOwn(value, 'target_load_attempted')) {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.read_blueprint_structure)) throw new Error('invalid Blueprint structure capability');
    assertBlueprintStructureLoadFacts(value, request);
  }
  if (['read_material_structure','material_batch'].includes(request.operation) && (value.status === 'ok' || Object.hasOwn(value,'target_load_attempted'))) {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES[request.operation])) throw new Error('invalid material receipt capability');
    assertMaterialReceipt(value,request);
  } else if (request.operation === 'read_data_structure' && value.status === 'ok') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.read_data_structure)) throw new Error('invalid data structure receipt capability');
    assertDataStructureReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'save_packages') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.save_packages)) throw new Error('invalid save packages receipt capability');
    assertSavePackagesReceipt(value, request.packages);
  } else if (value.status === 'ok' && request.operation === 'live_coding') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.live_coding)) throw new Error('invalid live coding receipt capability');
    assertLiveCodingReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'native_action') {
    if (value.operation !== request.operation || value.build_id !== expectedBuild ||
        !value.capabilities?.includes(OPERATION_CAPABILITIES.native_action) || value.slot !== request.slot ||
        value.manifest !== request.manifest || value.sha256 !== request.sha256 || value.possibly_modified !== true ||
        !isObject(value.result) || value.result.status !== 'ok') throw new Error('Native action receipt mismatch');
  } else if (value.status === 'ok' && request.operation === 'exec_python') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.exec_python)) throw new Error('invalid python exec receipt capability');
    assertPythonExecReceipt(value);
  } else if (value.status === 'ok' && request.operation === 'play_control') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.play_control)) throw new Error('invalid play control receipt capability');
    assertPlayControlReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'inspect_runtime') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.inspect_runtime)) throw new Error('invalid runtime inspect receipt capability');
    assertRuntimeInspectReceipt(value, request);
  } else if (request.operation === 'actor_batch' && (value.status === 'ok' || Object.hasOwn(value, 'operation_results'))) {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.actor_batch)) throw new Error('invalid actor batch receipt capability');
    assertActorBatchReceipt(value, request);
  } else if (request.operation === 'data_batch' && (value.status === 'ok' || Object.hasOwn(value, 'operation_results'))) {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.data_batch)) throw new Error('invalid data batch receipt capability');
    assertDataBatchReceipt(value, request);
  } else if (request.operation === 'blueprint_batch' && (value.status === 'ok' || Object.hasOwn(value, 'operation_results'))) {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !blueprintBatchCapabilities(request.batch).every(capability => value.capabilities.includes(capability))) throw new Error('invalid Blueprint batch receipt capability');
    assertBatchReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'discover_blueprint_graph') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.discover_blueprint_graph)) throw new Error('invalid Blueprint graph discovery capability');
    assertBlueprintDiscoveryReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'read_blueprint_structure') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.read_blueprint_structure)) throw new Error('invalid Blueprint structure capability');
    assertBlueprintStructureReceipt(value, request);
  } else if (value.status === 'ok' && request.operation === 'create_blueprint') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.create_blueprint) || typeof value.asset !== 'string' || ![request.asset, request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1)].some(path => path.toLowerCase() === value.asset.toLowerCase()) || value.asset_kind !== request.kind || value.mutation_attempted !== true || typeof value.parent_was_resident !== 'boolean' || typeof value.parent_load_attempted !== 'boolean' || typeof value.parent_loaded_by_request !== 'boolean' || (value.parent_was_resident && value.parent_load_attempted) || (value.parent_loaded_by_request && !value.parent_load_attempted) || value.saved !== false || value.asset_creation_undo !== 'removal_not_guaranteed' || value.possibly_modified_asset !== request.asset) throw new Error('Blueprint creation receipt invalid; inspect the asset before further action');
  } else if (value.status === 'ok' && request.operation === 'search_assets') {
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(OPERATION_CAPABILITIES.search_assets) || value.scope !== 'asset_registry_disk_index' || value.package_path !== request.packagePath || value.recursive !== request.recursive || value.limit !== request.limit || typeof value.truncated !== 'boolean' || typeof value.initial_scan_active !== 'boolean' || typeof value.complete_for_scope !== 'boolean' || value.complete_for_scope !== (!value.truncated && !value.initial_scan_active) || !Array.isArray(value.results) || value.results.length > request.limit || (value.truncated && value.results.length !== request.limit) || !value.results.every(item => isObject(item) && ['object_path', 'package_name', 'asset_name', 'asset_class'].every(key => isText(item[key])) && Object.keys(item).length === 4)) throw new Error('asset index search receipt invalid');
  } else if (value.status === 'ok' && request.operation === 'edit_data_table') {
    const operation = request.operations[0];
    const result = value.operation_result;
    const changed = operation.expected_value !== operation.value;
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(DATA_EDIT_CAPABILITY) ||
        typeof value.asset !== 'string' || ![request.asset, `${request.asset}.${request.asset.slice(request.asset.lastIndexOf('/') + 1)}`].some(path => path.toLowerCase() === value.asset.toLowerCase()) ||
        value.op !== operation.op || !isObject(result) ||
        !dataScalar(result.value_before, operation.expected_type) || !dataScalar(result.value_after, operation.expected_type) ||
        result.value_before !== operation.expected_value || result.value_after !== operation.value ||
        result.changed !== changed || result.mutation_attempted !== changed ||
        result.notifications_started !== changed || result.notifications_completed !== changed ||
        result.saved !== false || result.atomic !== false || result.row_aba_detection !== false) {
      throw new Error('DataTable edit receipt invalid; result may have modified the asset; inspect before taking further action');
    }
  } else if (value.status === 'ok' && request.operation === 'edit_blueprint') {
    const capability = editCapability(request.operations[0].op);
    if (value.build_id !== expectedBuild || !Array.isArray(value.capabilities) || !value.capabilities.includes(capability) ||
        typeof value.asset !== 'string' || value.op !== request.operations[0].op || typeof value.mutation_attempted !== 'boolean' ||
        !Array.isArray(value.side_effects) || !value.side_effects.every((item) => typeof item === 'string') || value.saved !== false || value.atomic !== false ||
        (request.operations[0].op === 'stage_int_variable_default' && value.requires_explicit_compile !== true) ||
        (request.operations[0].op === 'stage_bool_variable_default' &&
          (value.requires_explicit_compile !== true || value.compiled !== false ||
            typeof value.cdo_before !== 'boolean' || typeof value.cdo_after !== 'boolean' ||
            typeof value.pending_before !== 'string' || typeof value.pending_after !== 'string' ||
            typeof value.changed !== 'boolean'))) {
      throw new Error('edit receipt invalid; result may have modified the asset; inspect before taking further action');
    }
    if (request.operations[0].op === 'stage_float_variable_default') {
      const operation = request.operations[0];
      const binary32 = number => typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= 3.4028234663852886e38 && Math.fround(number) === number;
      const pending = value.pending_after;
      const decimal = typeof pending === 'string' && pending.length <= 4096 && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(pending);
      const parsed = decimal ? Number(pending) : NaN;
      if (value.requires_explicit_compile !== true || value.compiled !== false ||
          ![value.cdo_before, value.cdo_after, value.target_value].every(binary32) ||
          value.cdo_before !== operation.expected_cdo_value || value.cdo_after !== operation.expected_cdo_value ||
          value.target_value !== Math.fround(operation.value) || value.pending_before !== operation.expected_pending_default ||
          !decimal || !Number.isFinite(parsed) || Math.fround(parsed) !== value.target_value ||
          (value.target_value === 0 && pending !== '0.0') ||
          typeof value.changed !== 'boolean' || value.changed !== (value.pending_before !== pending) ||
          value.mutation_attempted !== value.changed) {
        throw new Error('edit receipt invalid; result may have modified the asset; inspect before taking further action');
      }
    }
  } else if (value.status === 'ok' && request.operation !== 'status') {
    const contract = contractFor(request.operation, request.view);
    if (!contract) throw new Error(`receipt for unsupported operation ${request.operation}/${request.view}`);
    assertEnvelope(value, contract, request, expectedBuild, offline);
    const payload = request.operation === 'inspect_niagara' ? 'niagara' : contract.view;
    PAYLOAD_VALIDATORS[payload](value, contract, request, expectedBuild);
    if (request.fieldSets !== undefined && !sameReadSelection(value.requested_field_sets, request.fieldSets)) throw new Error('Domain field selection echo mismatch');
    if (!['registry', 'world', 'discovery', 'cached_subpaths'].includes(contract.view)) assertLoadingFlags(value, request, payload);
  }
  if (request.memberNames && value.status === 'ok' &&
      (!Array.isArray(value.requested_member_names) || !sameJson(value.requested_member_names, request.memberNames) ||
       !Array.isArray(value.unmatched_member_names))) {
    throw new Error('当前Editor桥接不支持memberNames，请更新模块');
  }
  if (!handshake && (!legacyBuildOptional || Object.hasOwn(value, 'build_id')) && value.build_id !== expectedBuild) throw buildMismatchError(expectedBuild, value.build_id);
  return value;
}
