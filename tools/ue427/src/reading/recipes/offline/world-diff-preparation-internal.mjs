import { scanWorldIdentity } from './world-diff-identity-internal.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { WORLD_COMPONENTS_CAPABILITY } from '../../../contract/wire.mjs';

const scope = 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms';
const text = v => typeof v === 'string' && v.trim().length > 0;

export function prepareWorldSide(receipt, { project, session, build, asset, maxActors, maxComponents }) {
  const r = readOfflineObservation(receipt, r => {
    if (!r || typeof r !== 'object' || r.project !== project || r.session !== session || r.build_id !== build || r.asset !== asset || r.status !== 'ok' || r.view !== 'world' || r.scope !== scope || r.report_version !== 'ue427-world-report-v1' || !text(r.request_id) || !Array.isArray(r.capabilities) || typeof r.complete_for_scope !== 'boolean') throw new TypeError('receipt identity or scope mismatch');
    return { request: { operation: 'inspect', view: 'world', asset, project, session }, requestId: r.request_id, build };
  });
  const caps = new Set(r.capabilities), actors = [];
  const { identityIssues, spellings } = scanWorldIdentity(r, caps, [project, session, build, asset]);
  let actorCount = 0, componentCount = 0, eligibleComponents = 0, includedComponents = 0;
  for (const level of r.world.levels) for (const actor of level.actors) {
    actorCount++;
    const included = actorCount <= maxActors;
    const entry = included ? { level_path: level.object_path, actor_path: actor.object_path, actor_class: actor.class_path, components: caps.has(WORLD_COMPONENTS_CAPABILITY) ? [] : null } : null;
    if (entry) actors.push(entry);
    if (!caps.has(WORLD_COMPONENTS_CAPABILITY)) continue;
    for (const component of actor.components) {
      componentCount++;
      if (!included) continue;
      eligibleComponents++;
      if (includedComponents >= maxComponents) continue;
      includedComponents++;
      entry.components.push(component);
    }
  }
  return { r, caps, actors, actorCount, componentCount, eligibleComponents, includedComponents, identityIssues, spellings, provenance: { project, session, build, asset, request_id: r.request_id, world_path: r.world.object_path, scope: r.scope, report_version: r.report_version, complete_for_scope: r.complete_for_scope, capabilities: r.capabilities, limitations: r.limitations } };
}

export function matchExact(a, b, key, loc, visit, emit) {
  const peers = new Map(b.map(v => [key(v), v])), seen = new Set();
  for (const item of a) {
    const k = key(item), peer = peers.get(k);
    if (!peer) emit({ ...loc(item), status: 'unknown', reason: 'entity_not_reported_on_both_sides' });
    else { seen.add(k); visit(item, peer); }
  }
  for (const item of b) if (!seen.has(key(item))) emit({ ...loc(item), status: 'unknown', reason: 'entity_not_reported_on_both_sides' });
}
