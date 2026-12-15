import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS, WORLD_ACTOR_OWNER_CAPABILITY, WORLD_COMPONENTS_CAPABILITY } from '../../../contract/wire.mjs';

const scope = 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms';
const text = value => typeof value === 'string' && value.trim().length > 0;
const add = (map, path, value) => { const entries = map.get(path) ?? []; entries.push(value); map.set(path, entries); };

// A functional graph can be walked iteratively without recursion, even for long chains.
function cycles(items) {
  const byPath = new Map(items.map(item => [item.path, item]));
  const done = new Set(), found = [];
  for (const item of items) {
    if (done.has(item.path)) continue;
    const chain = [], positions = new Map();
    let current = item;
    while (current && !done.has(current.path) && !positions.has(current.path)) {
      positions.set(current.path, chain.length);
      chain.push(current.path);
      current = current.status === 'resolved' ? byPath.get(current.target_path) : null;
    }
    if (current && positions.has(current.path)) found.push(chain.slice(positions.get(current.path)));
    for (const path of chain) done.add(path);
  }
  return found;
}

/** Offline index of one receipt. Output budgets count unique actor and component paths. */
export function indexWorldRelationships({ project, session, build, asset, receipt, maxInputBytes, maxActors, maxComponents }) {
  if (![project, session, build, asset].every(text) || !OFFLINE_READ_BUILDS.includes(build) || typeof receipt !== 'string') throw new TypeError('invalid identity or receipt');
  for (const n of [maxInputBytes, maxActors, maxComponents]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  const input_bytes = Buffer.byteLength(receipt, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const r = readOfflineObservation(receipt, r => {
    if (!r || typeof r !== 'object' || r.project !== project || r.session !== session || r.build_id !== build || r.asset !== asset || r.status !== 'ok' || r.view !== 'world' || r.scope !== scope || r.report_version !== 'ue427-world-report-v1' || !text(r.request_id) || !Array.isArray(r.capabilities) || typeof r.complete_for_scope !== 'boolean') throw new TypeError('receipt identity or scope mismatch');
    return { request: { operation: 'inspect', view: 'world', asset, project, session }, requestId: r.request_id, build };
  });
  const hasOwner = r.capabilities.includes(WORLD_ACTOR_OWNER_CAPABILITY);
  const hasComponents = r.capabilities.includes(WORLD_COMPONENTS_CAPABILITY);
  const actors = new Map(), components = new Map(), levels = new Set(), paths = new Set();
  const claim = path => { if (paths.has(path)) throw new TypeError('duplicate world object path'); paths.add(path); };
  claim(r.world.object_path);
  for (const level of r.world.levels) {
    claim(level.object_path);
    levels.add(level.object_path);
    for (const actor of level.actors) {
      claim(actor.object_path);
      add(actors, actor.object_path, { actor, level_path: level.object_path });
      if (hasComponents) for (const component of actor.components) {
        claim(component.object_path);
        add(components, component.object_path, { component, actor_path: actor.object_path, level_path: level.object_path });
      }
    }
  }
  const actorCut = actors.size > maxActors, componentCut = components.size > maxComponents;
  const owners = [], attachments = [];
  for (const [path, entries] of actors) {
    if (owners.length >= maxActors) break;
    const { actor, level_path } = entries[0];
    let status, target_path = hasOwner ? actor.owner_actor_path : null;
    if (entries.length > 1) status = 'duplicate_path';
    else if (!hasOwner) status = 'capability_missing';
    else if (target_path === null) status = 'no_owner';
    else if (actors.has(target_path) && components.has(target_path)) status = 'target_type_conflict';
    else if (actors.has(target_path)) status = actors.get(target_path).length === 1 ? 'resolved' : 'ambiguous_target';
    else if (components.has(target_path) || levels.has(target_path) || target_path === r.world.object_path) status = 'target_type_conflict';
    else status = 'external_unresolved';
    owners.push({ path, level_path, target_path, status });
  }
  for (const [path, entries] of components) {
    if (attachments.length >= maxComponents) break;
    const { component, actor_path, level_path } = entries[0];
    const target_path = component.scene?.attach_parent_path || null;
    let status;
    if (entries.length > 1) status = 'duplicate_path';
    else if (component.scene === null) status = 'non_scene';
    else if (target_path === null) status = 'no_parent';
    else if (actors.has(target_path) && components.has(target_path)) status = 'target_type_conflict';
    else if (components.has(target_path)) {
      const target = components.get(target_path);
      status = target.length > 1 ? 'ambiguous_target' : target[0].component.scene === null ? 'target_type_conflict' : 'resolved';
    } else if (actors.has(target_path) || levels.has(target_path) || target_path === r.world.object_path) status = 'target_type_conflict';
    else status = 'external_unresolved';
    attachments.push({ path, actor_path, level_path, target_path, socket_name: component.scene?.attach_socket_name ?? null, status });
  }
  const ownerReasons = [], attachmentReasons = [];
  if (!r.complete_for_scope) { ownerReasons.push('receipt_incomplete'); attachmentReasons.push('receipt_incomplete'); }
  if (!hasOwner) ownerReasons.push('capability_missing');
  if (!hasComponents) attachmentReasons.push('capability_missing');
  if (actorCut) { ownerReasons.push('budget_actors'); attachmentReasons.push('budget_actors'); }
  if (componentCut) { ownerReasons.push('budget_components'); attachmentReasons.push('budget_components'); }
  for (const [items, reasons] of [[owners, ownerReasons], [attachments, attachmentReasons]]) {
    for (const item of items) if (['duplicate_path', 'ambiguous_target', 'target_type_conflict', 'external_unresolved'].includes(item.status) && !reasons.includes(item.status)) reasons.push(item.status);
  }
  return { project, session, build, asset, input_bytes,
    owners: { entries: owners, cycles: cycles(owners), coverage: ownerReasons.length ? 'unknown' : 'complete', reasons: ownerReasons, truncated: actorCut },
    attachments: { entries: attachments, cycles: cycles(attachments), coverage: attachmentReasons.length ? 'unknown' : 'complete', reasons: attachmentReasons, truncated: componentCut },
    limitations: [OFFLINE_TRUST_LIMITATION,
      'A single receipt is not an atomic snapshot; producer filters invalid actor and component slots, so complete coverage is only for the reported scope.',
      'Cycles are detected iteratively only in the resolved emitted subgraph; unknown coverage is not evidence of no other cycle. External paths are unresolved, not missing.',
      'Actor owner and scene attachment are independent observations, not equivalent; neither implies runtime state or a valid transform.',
      'Budgets count input JSON UTF-8 bytes and emitted unique actor and component paths, including their one relationship each and cycle paths; they do not bound acquisition, input allocation or JSON.parse heap.',
    ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.relationships', view: 'world', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxActors","maxComponents"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexWorldRelationships,
});
