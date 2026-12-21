import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { registerWorldCollisionIdentities } from './world-collision-identities-internal.mjs';
import {
  OFFLINE_READ_BUILDS, WORLD_COMPONENTS_CAPABILITY, WORLD_ACTOR_COLLISION_FLAG_CAPABILITY,
  WORLD_PRIMITIVE_COLLISION_CAPABILITY, WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY,
  WORLD_PRIMITIVE_RESPONSES_CAPABILITY, WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY,
  WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY,
} from '../../../contract/wire.mjs';

const scope = 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms';
const fields = [
  [WORLD_PRIMITIVE_COLLISION_CAPABILITY, 'primitive_collision_enabled'],
  [WORLD_PRIMITIVE_OBJECT_TYPE_CAPABILITY, 'primitive_collision_object_type'],
  [WORLD_PRIMITIVE_RESPONSES_CAPABILITY, 'primitive_collision_responses'],
  [WORLD_PRIMITIVE_NOTIFY_COLLISION_CAPABILITY, 'primitive_notify_rigid_body_collision'],
  [WORLD_PRIMITIVE_BODY_PHYSICS_CAPABILITY, 'primitive_body_physics'],
];
const primitiveEvidence = [
  ...fields, ['world_primitive_shadow_v1', 'primitive_shadow'],
  ['world_primitive_render_pass_v1', 'primitive_render_pass'],
  ['world_primitive_custom_depth_v1', 'primitive_custom_depth'],
  ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'],
  ['world_primitive_draw_distance_v1', 'primitive_draw_distance'],
  ['world_primitive_decals_v1', 'primitive_receives_decals'],
];
const text = value => typeof value === 'string' && value.trim().length > 0;

/** Project raw configuration from one offline World receipt; budgets bound emitted entries, not parsing. */
export function indexWorldCollision({ project, session, build, asset, receipt, maxInputBytes, maxActors, maxComponents }) {
  if (![project, session, build, asset].every(text) || !OFFLINE_READ_BUILDS.includes(build) || typeof receipt !== 'string') throw new TypeError('invalid identity or receipt');
  for (const n of [maxInputBytes, maxActors, maxComponents]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  const input_bytes = Buffer.byteLength(receipt, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const r = readOfflineObservation(receipt, r => {
    if (!r || typeof r !== 'object' || r.project !== project || r.session !== session || r.build_id !== build || r.asset !== asset || r.status !== 'ok' || r.view !== 'world' || r.scope !== scope || r.report_version !== 'ue427-world-report-v1' || !text(r.request_id) || !Array.isArray(r.capabilities) || typeof r.complete_for_scope !== 'boolean') throw new TypeError('receipt identity or scope mismatch');
    return { request: { operation: 'inspect', view: 'world', asset, project, session }, requestId: r.request_id, build };
  });
  const capabilities = new Set(r.capabilities);
  const hasComponents = capabilities.has(WORLD_COMPONENTS_CAPABILITY);
  const evidence = primitiveEvidence.find(([cap]) => capabilities.has(cap));
  const paths = new Set();
  const identityMaps = { object_path: new Map(), package_name: new Map(), class_path: new Map() };
  let nonAsciiIdentity = [project, session, build, asset].some(value => /[^\x00-\x7f]/.test(value));
  const identity = (kind, value) => {
    if (/[^\x00-\x7f]/.test(value)) { nonAsciiIdentity = true; return; }
    const key = value.toLowerCase();
    const names = identityMaps[kind].get(key) ?? new Set();
    names.add(value);
    identityMaps[kind].set(key, names);
  };
  const claim = path => { identity('object_path', path); const key = /^[\x00-\x7f]*$/.test(path) ? path.toLowerCase() : path; if (paths.has(key)) throw new TypeError('duplicate world object path'); paths.add(key); };
  claim(r.world.object_path);
  identity('package_name', r.world.package_name);
  const actors = [];
  let actorCount = 0, componentCount = 0, emittedComponents = 0;
  for (const level of r.world.levels) {
    claim(level.object_path);
    identity('package_name', level.package_name);
    for (const actor of level.actors) {
      claim(actor.object_path);
      identity('class_path', actor.class_path);
      actorCount++;
      const emitActor = actors.length < maxActors;
      const entry = emitActor ? {
        object_path: actor.object_path, class_path: actor.class_path, level_path: level.object_path, level_package_name: level.package_name,
        actor_enable_collision: capabilities.has(WORLD_ACTOR_COLLISION_FLAG_CAPABILITY)
          ? { status: 'reported', value: actor.actor_enable_collision }
          : { status: 'capability_missing' },
        components: hasComponents ? [] : null,
      } : null;
      if (entry) actors.push(entry);
      if (!hasComponents) continue;
      for (const component of actor.components) {
        claim(component.object_path);
        identity('class_path', component.class_path);
        if (!emitActor) continue;
        componentCount++;
        if (emittedComponents >= maxComponents) continue;
        emittedComponents++;
        const kind = evidence ? (component[evidence[1]] === null ? 'non_primitive' : 'primitive')
          : component.scene === null ? 'non_primitive'
            : capabilities.has('editor_world_static_mesh_v1') && component.static_mesh !== null ? 'primitive' : 'unknown';
        const projected = { object_path: component.object_path, class_path: component.class_path, kind };
        for (const [cap, field] of fields) {
          projected[field] = !capabilities.has(cap) ? { status: 'capability_missing' }
            : component[field] === null ? { status: 'non_primitive' }
              : { status: 'reported', value: component[field] };
        }
        entry.components.push(projected);
      }
    }
  }
  const reasons = ['non_atomic_scope'];
  if (!r.complete_for_scope) reasons.push('receipt_incomplete');
  if (!hasComponents) reasons.push('components_capability_missing');
  if (actorCount > maxActors) reasons.push('budget_actors');
  if (componentCount > emittedComponents) reasons.push('budget_components');
  const result = {
    provenance: { project, session, build, asset, request_id: r.request_id, world_path: r.world.object_path, scope: r.scope, report_version: r.report_version, complete_for_scope: r.complete_for_scope, capabilities: r.capabilities, limitations: r.limitations },
    input_bytes, actors, non_ascii_identity: nonAsciiIdentity,
    coverage: 'unknown', reasons,
    truncated: actorCount > maxActors || componentCount > emittedComponents,
    limitations: [OFFLINE_TRUST_LIMITATION,
      'The receipt is a non-atomic observation of valid reported actors and owned components in mounted levels, not the entire world. The request_id is provenance, not authentication of the receipt.',
      'Values are raw actor and base BodyInstance configuration, not actual collisions, events, shapes, profiles or runtime physics state. Response bytes and object channels are not validated as configured channels.',
      'Budgets limit UTF-8 input bytes and emitted actor and component entries, not receipt acquisition, input allocation or JSON parsing heap. Identity prescanning and its retained internal map use memory not bounded by actor or component count budgets.',
    ],
  };
  registerWorldCollisionIdentities(result, identityMaps);
  return result;
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.collision', view: 'world', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxActors","maxComponents"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexWorldCollision,
});
