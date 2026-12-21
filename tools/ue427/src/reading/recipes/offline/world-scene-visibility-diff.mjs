import { defineOfflineRecipe } from './recipe.mjs';
import { compareWorldIdentity } from './world-diff-identity-internal.mjs';
import { prepareWorldSide, matchExact } from './world-diff-preparation-internal.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { OFFLINE_READ_BUILDS, WORLD_COMPONENTS_CAPABILITY, WORLD_SCENE_VISIBILITY_CAPABILITY } from '../../../contract/wire.mjs';

const fields = ['visible_flag', 'hidden_in_game'];
const text = v => typeof v === 'string' && v.trim().length > 0;

/** Compare raw scene flags on exact-path/class candidates, not effective visibility. */
export function diffWorldSceneVisibility({ project, session, build, asset, before, after, maxInputBytes, maxActors, maxComponents, maxChanges }) {
  if (![project, session, build, asset].every(text) || !OFFLINE_READ_BUILDS.includes(build) || typeof before !== 'string' || typeof after !== 'string') throw new TypeError('invalid identity or receipt');
  for (const n of [maxInputBytes, maxActors, maxComponents, maxChanges]) if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid budget');
  const input_bytes = Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8');
  if (input_bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  const options = { project, session, build, asset, maxActors, maxComponents };
  const left = prepareWorldSide(before, options), right = prepareWorldSide(after, options), changes = [], reasons = new Set(['non_atomic_scope']);
  let omitted = false;
  const emit = v => { if (changes.length < maxChanges) changes.push(v); else omitted = true; };
  for (const side of [left, right]) {
    if (!side.r.complete_for_scope) reasons.add('receipt_incomplete');
    if (!side.caps.has(WORLD_COMPONENTS_CAPABILITY)) reasons.add('components_capability_missing');
    if (!side.caps.has(WORLD_SCENE_VISIBILITY_CAPABILITY)) reasons.add(`capability_missing:${WORLD_SCENE_VISIBILITY_CAPABILITY}`);
    if (side.actorCount > maxActors) reasons.add('budget_actors');
    if (side.componentCount > side.includedComponents) reasons.add('budget_components');
  }
  const match = (a, b, key, loc, visit) => matchExact(a, b, key, loc, visit, emit);
  const identityIssues = compareWorldIdentity(left, right);
  for (const reason of identityIssues) { reasons.add(reason); emit({ status: 'unknown', reason }); }
  if (identityIssues.size === 0) match(left.actors, right.actors, a => JSON.stringify([a.level_path, a.actor_path]), a => ({ level_path: a.level_path, actor_path: a.actor_path, actor_class: a.actor_class }), (a, b) => {
    const loc = { level_path: a.level_path, actor_path: a.actor_path, actor_class: a.actor_class };
    if (a.actor_class !== b.actor_class) { emit({ ...loc, status: 'unknown', reason: 'actor_class_conflict', after_class: b.actor_class }); return; }
    if (a.components === null || b.components === null) { emit({ ...loc, status: 'unknown', reason: 'components_capability_missing' }); return; }
    match(a.components, b.components, c => c.object_path, c => ({ ...loc, component_path: c.object_path, component_class: c.class_path }), (x, y) => {
      const cloc = { ...loc, component_path: x.object_path, component_class: x.class_path };
      if (x.class_path !== y.class_path) { emit({ ...cloc, status: 'unknown', reason: 'component_class_conflict', after_class: y.class_path }); return; }
      const state = (side, c) => !side.caps.has(WORLD_SCENE_VISIBILITY_CAPABILITY) ? 'capability_missing' : c.scene === null ? 'non_scene' : 'reported';
      const ls = state(left, x), rs = state(right, y);
      for (const key of fields) {
        const field = `scene.${key}`;
        if (ls !== 'reported' || rs !== 'reported') { emit({ ...cloc, field, status: 'unknown', before_status: ls, after_status: rs }); continue; }
        if (x.scene[key] !== y.scene[key]) emit({ ...cloc, field, status: 'reported_to_reported', before: x.scene[key], after: y.scene[key] });
      }
    });
  });
  if (omitted) reasons.add('budget_changes');
  return { before: left.provenance, after: right.provenance, input_bytes, changes, coverage: 'unknown', truncated: [...reasons].some(r => r.startsWith('budget_')), reasons: [...reasons], limitations: [OFFLINE_TRUST_LIMITATION, 'Exact level, actor and component paths and classes identify candidates only; same paths may represent rebuilt objects or ABA.', 'Receipts are non-atomic and unauthenticated; before and after are caller labels, not proof of temporal order or independent sampling. Missing or budget-limited observations do not establish object additions, removals, timing or causality; empty output does not prove no change.', 'Raw reported scene flags are not effective visibility or native state; differences do not establish actual rendering or visibility.', 'Identity pre-scan includes all reported levels, actors and components even outside entity budgets; non-ASCII identity, ASCII case-folded object path conflicts, package name or class path spelling conflicts within or across receipts, or same-path level package conflicts suppress all candidate comparisons as unknown. Package names and class paths with identical spelling may be reused.', 'The combined UTF-8 byte budget is checked before parsing; actor and component budgets apply per receipt, while the change budget bounds output records. Actors and components retain receipt order, so budgets can select different records when that order differs. The budget_components reason means components were excluded by either the actor or component budget; it does not necessarily mean the component quota was exhausted. These budgets do not bound input allocation or JSON parsing heap.'] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.visibility-diff', view: 'world', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxActors","maxComponents","maxChanges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffWorldSceneVisibility,
});
