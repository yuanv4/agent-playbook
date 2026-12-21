import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { indexWorldCollision } from './world-collision-index.mjs';
import { getWorldCollisionIdentities } from './world-collision-identities-internal.mjs';

const fields = ['primitive_collision_enabled', 'primitive_collision_object_type', 'primitive_collision_responses', 'primitive_notify_rigid_body_collision', 'primitive_body_physics'];

/** Compare candidate observations, not object identity or collision behavior. Byte budget is combined across both UTF-8 inputs. */
export function diffWorldCollision({ project, session, build, asset, before, after, maxInputBytes, maxActors, maxComponents, maxChanges }) {
  for (const n of [maxInputBytes, maxActors, maxComponents, maxChanges]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  }
  if (typeof before !== 'string' || typeof after !== 'string') throw new TypeError('receipts must be strings');
  const bytes = Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8');
  if (bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const index = receipt => indexWorldCollision({ project, session, build, asset, receipt, maxInputBytes, maxActors, maxComponents });
  const left = index(before), right = index(after);
  const leftIdentities = getWorldCollisionIdentities(left), rightIdentities = getWorldCollisionIdentities(right);
  const sameReceiptAlias = [leftIdentities, rightIdentities].some(identity =>
    Object.values(identity).some(entries => entries.some(([, names]) => names.length > 1)));
  const alias = Object.keys(leftIdentities).some(kind => {
    const other = new Map(rightIdentities[kind]);
    return leftIdentities[kind].some(([folded, names]) => {
      const peers = other.get(folded);
      return peers && (names.length !== 1 || peers.length !== 1 || names[0] !== peers[0]);
    });
  });
  const changes = [];
  let omitted = false;
  const emit = record => { if (changes.length < maxChanges) changes.push(record); else omitted = true; };
  const compare = (location, field, a, b) => {
    if (a.status !== 'reported' || b.status !== 'reported') {
      emit({ ...location, field, status: 'unknown', before_status: a.status, after_status: b.status });
      return;
    }
    if (field === 'primitive_collision_responses') {
      for (let i = 0; i < 32; i++) if (a.value[i] !== b.value[i]) emit({ ...location, field, response_index: i, status: 'reported_to_reported', before: a.value[i], after: b.value[i] });
    } else if (field === 'primitive_body_physics') {
      for (const key of ['simulate_physics', 'enable_gravity', 'use_ccd']) if (a.value[key] !== b.value[key]) emit({ ...location, field: `${field}.${key}`, status: 'reported_to_reported', before: a.value[key], after: b.value[key] });
    } else if (a.value !== b.value) emit({ ...location, field, status: 'reported_to_reported', before: a.value, after: b.value });
  };
  const actorKey = a => JSON.stringify([a.level_path, a.level_package_name, a.object_path]);
  const match = (as, bs, key, visit, location) => {
    const other = new Map(bs.map(item => [key(item), item]));
    const leftKeys = new Set(as.map(key));
    const seen = new Set();
    for (const item of as) {
      const k = key(item), peer = other.get(k);
      if (!peer) emit({ ...location(item), status: 'unknown', reason: 'entity_not_reported_on_both_sides' });
      else {
        seen.add(k);
        if (item.class_path !== peer.class_path) emit({ ...location(item), status: 'not_comparable', reason: 'class_changed', before_class: item.class_path, after_class: peer.class_path });
        else visit(item, peer);
      }
    }
    for (const item of bs) if (!seen.has(key(item)) && !leftKeys.has(key(item))) emit({ ...location(item), status: 'unknown', reason: 'entity_not_reported_on_both_sides' });
  };
  if (left.non_ascii_identity || right.non_ascii_identity) {
    emit({ status: 'unknown', reason: 'non_ascii_identity' });
  } else if (sameReceiptAlias) {
    emit({ status: 'unknown', reason: 'same_receipt_case_alias' });
  } else if (alias) {
    emit({ status: 'unknown', reason: 'cross_receipt_case_alias' });
  } else if (left.provenance.world_path !== right.provenance.world_path) {
    emit({ status: 'not_comparable', reason: 'world_path_mismatch', before_world_path: left.provenance.world_path, after_world_path: right.provenance.world_path });
  } else {
    match(left.actors, right.actors, actorKey, (a, b) => {
      const loc = { level_path: a.level_path, level_package_name: a.level_package_name, actor_path: a.object_path, actor_class: a.class_path };
      compare(loc, 'actor_enable_collision', a.actor_enable_collision, b.actor_enable_collision);
      if (a.components === null || b.components === null) {
        emit({ ...loc, status: 'unknown', reason: 'components_capability_missing' });
        return;
      }
      match(a.components, b.components, c => c.object_path, (x, y) => {
        const component = { ...loc, component_path: x.object_path, component_class: x.class_path };
        if (x.kind !== y.kind && x.kind !== 'unknown' && y.kind !== 'unknown') {
          emit({ ...component, status: 'not_comparable', reason: 'observed_kind_conflict', before_kind: x.kind, after_kind: y.kind });
        } else {
          if (x.kind === 'unknown' || y.kind === 'unknown') emit({ ...component, status: 'unknown', reason: 'component_kind_unknown', before_kind: x.kind, after_kind: y.kind });
          for (const field of fields) compare(component, field, x[field], y[field]);
        }
      }, c => ({ ...loc, component_path: c.object_path, component_class: c.class_path }));
    }, a => ({ level_path: a.level_path, level_package_name: a.level_package_name, actor_path: a.object_path, actor_class: a.class_path }));
  }
  const reasons = [...new Set([...left.reasons, ...right.reasons, ...(left.non_ascii_identity || right.non_ascii_identity ? ['non_ascii_identity'] : []), ...(sameReceiptAlias ? ['same_receipt_case_alias'] : []), ...(alias ? ['cross_receipt_case_alias'] : []), ...(omitted ? ['budget_changes'] : [])])];
  return {
    before: left.provenance, after: right.provenance, input_bytes: bytes, changes,
    coverage: 'unknown', truncated: left.truncated || right.truncated || omitted, reasons,
    limitations: [OFFLINE_TRUST_LIMITATION,
      'Exact level path and package name, actor and component paths and classes are candidate associations only; same path may denote a rebuilt object or ABA. Non-ASCII identities prevent comparison.',
      'Before and after are caller-provided labels; they do not establish chronological order or independent sampling. Observations are non-atomic and receipts are not authenticated.',
      'Reported values are raw configuration, not effective collision or physics state; differences do not establish causality, actual collisions, runtime physics behavior or lifecycle events.',
      'Identity prescanning includes entries beyond actor and component budgets; same-receipt ASCII case-fold path conflicts throw TypeError, while same-receipt class or package aliases, cross-receipt ASCII case aliases or non-ASCII identities suppress reported comparisons.',
      'Receipt order affects output order and what budgets truncate. An empty or truncated result does not prove absence of changes.',
      'The combined UTF-8 byte budget bounds accepted input text; it and the per-receipt actor/component and emitted change budgets do not bound input allocation, JSON parsing heap or total preliminary work.',
    ],
  };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.collision-diff', view: 'world', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxActors","maxComponents","maxChanges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffWorldCollision,
});
