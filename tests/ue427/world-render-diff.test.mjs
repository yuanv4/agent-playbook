import test from 'node:test';
import assert from 'node:assert/strict';
import { diffWorldRender } from '../../tools/ue427/src/reading/recipes/offline/world-render-diff.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const pairs = [
  ['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'],
  ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'],
  ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals'],
];
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', ...pairs.map(p => p[0])], complete_for_scope: true, limitations: ['producer limitation'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'Primitive', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform }, primitive_shadow: { cast_shadow: true, cast_dynamic_shadow: true, cast_static_shadow: true }, primitive_render_pass: { render_in_main_pass: true, render_in_depth_pass: true, render_custom_depth: false }, primitive_custom_depth: { stencil_value: 0, stencil_write_mask: 0 }, primitive_owner_visibility: { owner_no_see: false, only_owner_see: false }, primitive_draw_distance: { min_draw_distance: 0, desired_max_draw_distance: 0, cached_max_draw_distance: 0, never_distance_cull: false, allow_cull_distance_volume: true }, primitive_receives_decals: true }] }] }] } });
const actor = r => r.world.levels[0].actors[0];
const component = r => actor(r).components[0];
const run = (a, b, opts = {}) => diffWorldRender({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, maxChanges: 100, ...opts });

test('compares six reported fields as configuration only', () => {
  const a = fixture(), b = structuredClone(a), c = component(b);
  c.primitive_shadow.cast_shadow = false; c.primitive_render_pass.render_in_main_pass = false;
  c.primitive_custom_depth.stencil_value = 1; c.primitive_owner_visibility.owner_no_see = true;
  c.primitive_draw_distance.cached_max_draw_distance = 12; c.primitive_receives_decals = false;
  assert.deepEqual(run(a, a).changes, []);
  assert.deepEqual(run(a, b).changes.map(x => x.field), ['primitive_shadow.cast_shadow', 'primitive_render_pass.render_in_main_pass', 'primitive_custom_depth.stencil_value', 'primitive_owner_visibility.owner_no_see', 'primitive_draw_distance.cached_max_draw_distance', 'primitive_receives_decals']);
  assert.equal(run(a, b).coverage, 'unknown');
  const limitations = run(a, b).limitations.join(' ');
  for (const phrase of ['cached value', 'caller labels', 'temporal order', 'independent sampling', 'not effective rendering state', 'empty output does not prove no change', 'outside entity budgets', 'non-ASCII identity', 'case-folded path conflicts', 'level package conflicts', 'suppress all candidate comparisons']) assert.ok(limitations.includes(phrase), phrase);
  assert.deepEqual(run(b, a).changes.map(c => [c.before, c.after]), run(a, b).changes.map(c => [c.after, c.before]));
  const all = structuredClone(a), d = component(all);
  for (const key of Object.keys(d.primitive_shadow)) d.primitive_shadow[key] = !d.primitive_shadow[key];
  for (const key of Object.keys(d.primitive_render_pass)) d.primitive_render_pass[key] = !d.primitive_render_pass[key];
  d.primitive_custom_depth = { stencil_value: -2147483648, stencil_write_mask: 255 };
  for (const key of Object.keys(d.primitive_owner_visibility)) d.primitive_owner_visibility[key] = !d.primitive_owner_visibility[key];
  d.primitive_draw_distance = { min_draw_distance: 1, desired_max_draw_distance: 2, cached_max_draw_distance: 3, never_distance_cull: true, allow_cull_distance_volume: false };
  d.primitive_receives_decals = false;
  const records = run(a, all).changes;
  assert.equal(records.length, 16);
  assert.deepEqual(new Set(records.map(r => r.field.split('.')[0])), new Set(pairs.map(p => p[1])));
  assert.ok(records.some(r => r.field === 'primitive_custom_depth.stencil_write_mask' && r.after === 255));
});

test('subfield order is independent of JSON property order under a record budget', () => {
  const a = fixture(), b = structuredClone(a);
  component(b).primitive_shadow = { cast_static_shadow: false, cast_dynamic_shadow: false, cast_shadow: false };
  const reordered = structuredClone(a);
  component(reordered).primitive_shadow = { cast_static_shadow: true, cast_dynamic_shadow: true, cast_shadow: true };
  const original = run(a, b, { maxChanges: 2 });
  const reversed = run(reordered, b, { maxChanges: 2 });
  assert.deepEqual(original.changes, reversed.changes);
  assert.deepEqual(original.changes.map(c => c.field), ['primitive_shadow.cast_shadow', 'primitive_shadow.cast_dynamic_shadow']);
  assert.ok(original.reasons.includes('budget_changes'));
  assert.ok(original.limitations.some(s => s.includes('retain receipt order')));
});

test('reports missing capabilities even when the world has no components', () => {
  const a = fixture(), b = structuredClone(a);
  a.world.levels = []; b.world.levels = [];
  b.capabilities = ['editor_world_v1'];
  const result = run(a, b);
  assert.deepEqual(result.changes, []);
  assert.equal(result.coverage, 'unknown');
  assert.ok(result.reasons.includes('components_capability_missing'));
  for (const [cap] of pairs) assert.ok(result.reasons.includes(`capability_missing:${cap}`));
});

test('missing capabilities, null, absent candidates and identity conflicts are unknown', () => {
  const a = fixture(), missing = structuredClone(a);
  missing.capabilities = missing.capabilities.filter(c => c !== pairs[0][0]); delete component(missing).primitive_shadow;
  assert.ok(run(a, missing).changes.some(c => c.field === 'primitive_shadow' && c.after_status === 'capability_missing' && c.status === 'unknown'));
  const non = structuredClone(a); component(non).scene = null; for (const [, field] of pairs) component(non)[field] = null;
  assert.equal(run(non, non).changes.filter(c => c.status === 'unknown').length, 6);
  assert.ok(run(a, non).changes.every(c => c.status === 'unknown'));
  const absent = structuredClone(a); actor(absent).components = [];
  assert.equal(run(a, absent).changes[0].reason, 'entity_not_reported_on_both_sides');
  assert.equal(run(absent, a).changes[0].status, 'unknown');
  const cls = structuredClone(a); component(cls).class_path = 'Other';
  assert.equal(run(a, cls).changes[0].reason, 'component_class_conflict');
  const world = structuredClone(a); world.world.object_path = '/Game/Map.Other';
  assert.equal(run(a, world).changes[0].reason, 'world_identity_conflict');
});

test('ambiguous path identities and level packages suppress candidate differences', () => {
  const a = fixture(), b = structuredClone(a); component(b).primitive_receives_decals = false;
  assert.ok(run(a, b).changes.some(c => c.status === 'reported_to_reported'));
  const actorAlias = structuredClone(b), duplicateActor = structuredClone(actor(actorAlias));
  duplicateActor.object_path = 'Actor'; duplicateActor.components[0].object_path = 'other-component';
  actorAlias.world.levels[0].actors.push(duplicateActor);
  const budgeted = run(a, actorAlias, { maxActors: 1, maxComponents: 1 });
  assert.ok(budgeted.reasons.includes('casefold_path_conflict'));
  assert.ok(budgeted.reasons.includes('budget_actors'));
  assert.ok(budgeted.changes.every(c => c.status === 'unknown'));
  const componentAlias = structuredClone(b), duplicateComponent = structuredClone(component(componentAlias));
  duplicateComponent.object_path = 'Component'; actor(componentAlias).components.push(duplicateComponent);
  const componentBudget = run(a, componentAlias, { maxComponents: 1 });
  assert.ok(componentBudget.reasons.includes('casefold_path_conflict'));
  assert.ok(componentBudget.reasons.includes('budget_components'));
  assert.ok(componentBudget.changes.every(c => c.status === 'unknown'));
  const levelPackage = structuredClone(b); levelPackage.world.levels[0].package_name = '/Game/Other';
  const unicode = structuredClone(b); actor(unicode).class_path = 'Actör';
  for (const [receipt, reason] of [[actorAlias, 'casefold_path_conflict'], [componentAlias, 'casefold_path_conflict'], [levelPackage, 'level_package_conflict'], [unicode, 'non_ascii_identity']]) {
    for (const [left, right] of [[a, receipt], [receipt, a]]) {
      const result = run(left, right);
      assert.ok(result.reasons.includes(reason));
      assert.ok(result.changes.some(c => c.reason === reason && c.status === 'unknown'));
      assert.ok(result.changes.every(c => c.status === 'unknown'));
    }
  }
});

test('cross-receipt aliases suppress other differences, including outside entity budgets', () => {
  const a = fixture(), extra = structuredClone(component(a)); extra.object_path = 'other-component';
  actor(a).components.push(extra);
  const b = structuredClone(a);
  component(b).primitive_receives_decals = false;
  actor(b).components[1].object_path = 'Other-component';
  for (const [left, right] of [[a, b], [b, a]]) for (const maxComponents of [1, 10]) {
    const result = run(left, right, { maxComponents });
    assert.ok(result.reasons.includes('casefold_path_conflict'));
    assert.ok(result.changes.some(c => c.reason === 'casefold_path_conflict' && c.status === 'unknown'));
    assert.ok(result.changes.every(c => c.status === 'unknown'));
    if (maxComponents === 1) assert.ok(result.reasons.includes('budget_components'));
  }
});

test('cross-receipt class and package aliases outside budgets suppress differences', () => {
  const a = fixture(), extra = structuredClone(actor(a));
  extra.object_path = 'other-actor'; extra.class_path = 'OtherClass'; extra.components[0].object_path = 'other-component'; extra.components[0].class_path = 'OtherComponent';
  a.world.levels[0].actors.push(extra);
  a.world.levels.push({ object_path: 'other-level', package_name: '/Game/Other', actors: [] });
  const baseline = structuredClone(a); component(baseline).primitive_receives_decals = false;
  assert.ok(run(a, baseline, { maxActors: 1 }).changes.some(c => c.status === 'reported_to_reported'));
  for (const alias of ['actor', 'component', 'package']) {
    const b = structuredClone(baseline);
    if (alias === 'actor') b.world.levels[0].actors[1].class_path = 'otherclass';
    if (alias === 'component') b.world.levels[0].actors[1].components[0].class_path = 'othercomponent';
    if (alias === 'package') b.world.levels[1].package_name = '/game/other';
    for (const [left, right] of [[a, b], [b, a]]) {
      const result = run(left, right, { maxActors: 1, maxComponents: 1 });
      const reason = alias === 'package' ? 'casefold_package_name_conflict' : 'casefold_class_path_conflict';
      assert.ok(result.reasons.includes(reason), alias);
      assert.ok(!result.reasons.includes('casefold_path_conflict'), alias);
      assert.ok(result.changes.some(c => c.reason === reason && c.status === 'unknown'), alias);
      assert.ok(result.changes.every(c => c.status === 'unknown'), alias);
    }
  }
});

test('synthetic out-of-budget Unicode and cross-layer path conflicts cannot yield positive differences', () => {
  const a = fixture(), b = structuredClone(a);
  component(b).primitive_receives_decals = false;
  const hidden = structuredClone(actor(b)); hidden.object_path = 'other-actor'; hidden.class_path = 'Actör'; hidden.components[0].object_path = 'other-component';
  b.world.levels[0].actors.push(hidden);
  const result = run(a, b, { maxActors: 1 });
  assert.ok(result.reasons.includes('non_ascii_identity'));
  assert.ok(result.reasons.includes('budget_actors'));
  assert.ok(result.changes.every(c => c.status === 'unknown'));
  for (const path of ['/Game/Map.Map', '/game/map.map']) {
    const crossLayer = structuredClone(a); crossLayer.world.levels[0].object_path = path;
    try {
      const compared = run(a, crossLayer);
      assert.ok(compared.reasons.includes('casefold_path_conflict'));
      assert.ok(compared.changes.every(c => c.status === 'unknown'));
    } catch (error) {
      assert.match(error.message, /World receipt structure or scope metadata invalid/);
    }
  }
});

test('strict protocol, matching session and supported matching builds', () => {
  const a = fixture(), b = structuredClone(a); b.session = 'other'; assert.throws(() => run(a, b));
  const bad = structuredClone(a); delete component(bad).primitive_shadow; assert.throws(() => run(a, bad));
  const badType = structuredClone(a); component(badType).primitive_shadow.cast_shadow = 1; assert.throws(() => run(a, badType));
  const historical = structuredClone(a); historical.build_id = HISTORICAL_BUILD_ID;
  assert.doesNotThrow(() => run(historical, historical, { build: HISTORICAL_BUILD_ID }));
  assert.throws(() => run(a, historical)); assert.throws(() => run(historical, a, { build: HISTORICAL_BUILD_ID }));
});

test('byte, entity and record budgets have distinct unknown coverage', () => {
  const a = fixture(), b = structuredClone(a); component(b).primitive_receives_decals = false;
  const bytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(JSON.stringify(b));
  assert.equal(run(a, b, { maxInputBytes: bytes }).input_bytes, bytes);
  assert.throws(() => run(a, b, { maxInputBytes: bytes - 1 }), RangeError);
  for (const [key, reason] of [['maxActors', 'budget_actors'], ['maxComponents', 'budget_components'], ['maxChanges', 'budget_changes']]) {
    const result = run(a, b, { [key]: 0 }); assert.equal(result.coverage, 'unknown'); assert.equal(result.truncated, true); assert.ok(result.reasons.includes(reason));
  }
  const actorLimited = run(a, b, { maxActors: 0, maxComponents: 100 });
  assert.ok(actorLimited.reasons.includes('budget_actors'));
  assert.ok(actorLimited.reasons.includes('budget_components'));
  assert.ok(actorLimited.limitations.some(s => s.includes('does not imply the component quota was exhausted')));
  assert.ok(actorLimited.limitations.some(s => s.includes('may round') && s.includes('without epsilon') && s.includes('+0 and -0 as equal')));
  b.complete_for_scope = false; assert.ok(run(a, b).reasons.includes('receipt_incomplete'));
  assert.throws(() => run(a, b, { maxChanges: undefined }), TypeError);
  assert.throws(() => diffWorldRender({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: 'not json', after: 'also not json', maxInputBytes: 1, maxActors: 1, maxComponents: 1, maxChanges: 1 }), RangeError);
});

test('identity conflict reason and record order survives zero change budget', () => {
  const a = fixture(), b = structuredClone(a);
  actor(a).class_path = actor(b).class_path = 'Actör';
  component(b).object_path = 'Component';
  component(b).class_path = component(a).class_path.toLowerCase();
  b.world.package_name = '/game/map';
  b.world.object_path = '/game/map.Other';
  b.world.levels[0].package_name = '/Game/Other';
  const identity = ['non_ascii_identity', 'casefold_path_conflict', 'casefold_package_name_conflict', 'casefold_class_path_conflict', 'level_package_conflict', 'world_identity_conflict'];
  const result = run(a, b, { maxActors: 0 });
  const budgets = result.reasons.filter(reason => reason.startsWith('budget_'));
  assert.deepEqual(result.reasons, ['non_atomic_scope', ...budgets, ...identity]);
  assert.deepEqual(result.changes, identity.map(reason => ({ status: 'unknown', reason })));
  const empty = run(a, b, { maxActors: 0, maxChanges: 0 });
  assert.deepEqual(empty.changes, []);
  assert.deepEqual(empty.reasons, [...result.reasons, 'budget_changes']);
  assert.equal(empty.truncated, true);
  const clean = fixture();
  assert.deepEqual(run(clean, clean, { maxChanges: 0 }).changes, []);
  assert.ok(!run(clean, clean, { maxChanges: 0 }).reasons.includes('budget_changes'));
});
test('same-receipt class and package aliases suppress comparisons outside budgets', () => {
  const before = fixture(), baseline = structuredClone(before);
  const limitations = run(before, before).limitations.join(' ');
  assert.ok(limitations.includes('package name or class path spelling conflicts within or across receipts'));
  assert.ok(limitations.includes('Package names and class paths with identical spelling may be reused'));
  const first = structuredClone(actor(baseline)); first.object_path = 'extra1'; first.class_path = 'Extra'; first.components[0].object_path = 'extra-component1'; first.components[0].class_path = 'ExtraComponent';
  const second = structuredClone(first); second.object_path = 'extra2'; second.components[0].object_path = 'extra-component2';
  baseline.world.levels[0].actors.push(first, second);
  baseline.world.levels.push({ object_path: 'extra-level1', package_name: '/Game/Extra', actors: [] }, { object_path: 'extra-level2', package_name: '/Game/Extra', actors: [] });
  assert.ok(!run(before, baseline, { maxActors: 1, maxComponents: 0 }).reasons.some(r => r.startsWith('casefold_')));
  for (const [mutate, reason] of [
    [r => { r.world.levels[0].actors[2].class_path = 'extra'; }, 'casefold_class_path_conflict'],
    [r => { r.world.levels[0].actors[2].components[0].class_path = 'extracomponent'; }, 'casefold_class_path_conflict'],
    [r => { r.world.levels[2].package_name = '/game/extra'; }, 'casefold_package_name_conflict'],
  ]) {
    const after = structuredClone(baseline); mutate(after);
    for (const [left, right] of [[before, after], [after, before]]) {
      const result = run(left, right, { maxActors: 1, maxComponents: 0 });
      assert.ok(result.reasons.includes(reason));
      assert.deepEqual(result.changes, [{ status: 'unknown', reason }]);
      const zero = run(left, right, { maxActors: 1, maxComponents: 0, maxChanges: 0 });
      assert.deepEqual(zero.changes, []);
      assert.deepEqual(zero.reasons, [...result.reasons, 'budget_changes']);
    }
  }
});