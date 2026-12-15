import { defineOfflineRecipe } from './recipe.mjs';
import { compareWorldIdentity } from './world-diff-identity-internal.mjs';
import { prepareWorldSide, matchExact } from './world-diff-preparation-internal.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { OFFLINE_READ_BUILDS, WORLD_COMPONENTS_CAPABILITY } from '../../../contract/wire.mjs';

const fields = [
  ['world_primitive_shadow_v1', 'primitive_shadow', ['cast_shadow', 'cast_dynamic_shadow', 'cast_static_shadow']],
  ['world_primitive_render_pass_v1', 'primitive_render_pass', ['render_in_main_pass', 'render_in_depth_pass', 'render_custom_depth']],
  ['world_primitive_custom_depth_v1', 'primitive_custom_depth', ['stencil_value', 'stencil_write_mask']],
  ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility', ['owner_no_see', 'only_owner_see']],
  ['world_primitive_draw_distance_v1', 'primitive_draw_distance', ['min_draw_distance', 'desired_max_draw_distance', 'cached_max_draw_distance', 'never_distance_cull', 'allow_cull_distance_volume']],
  ['world_primitive_decals_v1', 'primitive_receives_decals'],
];
const text = v => typeof v === 'string' && v.trim().length > 0;

/** Compare reported configuration on exact-path/class candidates, not runtime rendering. */
export function diffWorldRender({ project, session, build, asset, before, after, maxInputBytes, maxActors, maxComponents, maxChanges }) {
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
    for (const [cap] of fields) if (!side.caps.has(cap)) reasons.add(`capability_missing:${cap}`);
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
      for (const [cap, field, keys] of fields) {
        const state = (side, c) => !side.caps.has(cap) ? 'capability_missing' : !Object.hasOwn(c, field) ? 'field_missing' : c[field] === null ? 'non_primitive' : 'reported';
        const ls = state(left, x), rs = state(right, y);
        if (ls !== 'reported' || rs !== 'reported') { emit({ ...cloc, field, status: 'unknown', before_status: ls, after_status: rs }); continue; }
        const av = x[field], bv = y[field];
        if (typeof av === 'object') {
          for (const key of keys) if (av[key] !== bv[key]) emit({ ...cloc, field: `${field}.${key}`, status: 'reported_to_reported', before: av[key], after: bv[key] });
        } else if (av !== bv) emit({ ...cloc, field, status: 'reported_to_reported', before: av, after: bv });
      }
    });
  });
  if (omitted) reasons.add('budget_changes');
  return { before: left.provenance, after: right.provenance, input_bytes, changes, coverage: 'unknown', truncated: [...reasons].some(r => r.startsWith('budget_')), reasons: [...reasons], limitations: [OFFLINE_TRUST_LIMITATION, 'Exact level, actor and component paths and classes identify candidates only; same paths may represent rebuilt objects or ABA.', 'Receipts are non-atomic and unauthenticated; before and after are caller labels, not proof of temporal order or independent sampling. Missing or budget-limited observations do not establish object additions, removals, timing or causality; empty output does not prove no change.', 'Raw reported configuration is not effective rendering state; differences do not establish actual rendering or visibility. cached_max_draw_distance is a cached value.', 'Identity pre-scan includes all reported levels, actors and components even outside entity budgets; non-ASCII identity, ASCII case-folded path conflicts within receipts or object path spelling conflicts across receipts, or package name or class path spelling conflicts within or across receipts, suppress all candidate comparisons as unknown. Package names and class paths with identical spelling may be reused. The respective path, package and class conflict reasons are casefold_path_conflict, casefold_package_name_conflict and casefold_class_path_conflict. Same-path level package conflicts also suppress comparisons.', 'The combined UTF-8 byte budget is checked before parsing; actor and component budgets apply per receipt, while the change budget bounds output records. Actors and components retain receipt order, so budgets can select different records when that order differs. budget_components means components were omitted by any entity budget, including an actor budget, and does not imply the component quota was exhausted. These budgets do not bound input allocation or JSON parsing heap.', 'JSON numeric tokens are parsed as JavaScript Number and may round; comparisons use exact Number equality without epsilon, treating +0 and -0 as equal. This describes offline comparison semantics, not a claim about native values'] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.render-diff', view: 'world', operation: 'inspect', mode: 'pair',
  budgetKeys: ["maxInputBytes","maxActors","maxComponents","maxChanges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, before: observations[0].text, after: observations[1].text, beforeSession: observations[0].source.session, afterSession: observations[1].source.session }),
  execute: diffWorldRender,
});
