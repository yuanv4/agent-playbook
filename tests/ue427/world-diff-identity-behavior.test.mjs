import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { diffWorldRelativeTransform } from '../../tools/ue427/src/reading/recipes/offline/world-relative-transform-diff.mjs';
import { diffWorldRender } from '../../tools/ue427/src/reading/recipes/offline/world-render-diff.mjs';
import { diffWorldSceneVisibility } from '../../tools/ue427/src/reading/recipes/offline/world-scene-visibility-diff.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const fixture = () => ({
  schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID,
  asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms',
  report_version: 'ue427-world-report-v1', complete_for_scope: true, limitations: ['synthetic'],
  capabilities: ['editor_world_v1', 'editor_world_components_v1', 'world_actor_collision_flag_v1', 'world_primitive_collision_v1', 'world_primitive_object_type_v1', 'world_primitive_responses_v1', 'world_primitive_notify_collision_v1', 'world_primitive_body_physics_v1', 'world_primitive_shadow_v1', 'world_primitive_render_pass_v1', 'world_primitive_custom_depth_v1', 'world_primitive_owner_visibility_v1', 'world_primitive_draw_distance_v1', 'world_primitive_decals_v1', 'editor_world_scene_visibility_v1', 'editor_world_scene_flags_v1', 'editor_world_relative_transform_v1'],
  world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'Level', package_name: '/Game/Map', actors: [{
    object_path: 'Actor', class_path: 'ActorClass', root_component_path: '', ...transform, actor_enable_collision: false,
    components: [{ object_path: 'Component', class_path: 'PrimitiveClass', registered: true,
      scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform, visible_flag: true, hidden_in_game: false, absolute_location: true, absolute_rotation: false, absolute_scale: true, mobility: 'movable', relative_transform: { location: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      primitive_collision_enabled: 'query_and_physics', primitive_collision_object_type: 0, primitive_collision_responses: Array(32).fill(0), primitive_notify_rigid_body_collision: false, primitive_body_physics: { simulate_physics: false, enable_gravity: true, use_ccd: false },
      primitive_shadow: { cast_shadow: true, cast_dynamic_shadow: true, cast_static_shadow: true }, primitive_render_pass: { render_in_main_pass: true, render_in_depth_pass: true, render_custom_depth: false }, primitive_custom_depth: { stencil_value: 0, stencil_write_mask: 0 }, primitive_owner_visibility: { owner_no_see: false, only_owner_see: false }, primitive_draw_distance: { min_draw_distance: 0, desired_max_draw_distance: 0, cached_max_draw_distance: 0, never_distance_cull: false, allow_cull_distance_volume: true }, primitive_receives_decals: true,
    }],
  }] }] },
});
const level = r => r.world.levels[0];
const actor = r => level(r).actors[0];
const component = r => actor(r).components[0];
const change = r => { component(r).primitive_collision_object_type = 1; component(r).primitive_receives_decals = false; component(r).scene.visible_flag = false; component(r).scene.relative_transform.location[0] = 7; };
const engines = [
  ['relative', diffWorldRelativeTransform, 'casefold'],
  ['render', diffWorldRender, 'casefold'],
  ['visibility', diffWorldSceneVisibility, 'casefold'],
];
const run = (fn, before, after, options = {}) => fn({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: JSON.stringify(before), after: JSON.stringify(after), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, maxChanges: 100, ...options });
const cases = [
  ['world object', r => { r.world.object_path = '/Game/Map.map'; }, 'path'],
  ['level object', r => { level(r).object_path = 'level'; }, 'path'],
  ['actor object', r => { actor(r).object_path = 'actor'; }, 'path'],
  ['component object', r => { component(r).object_path = 'component'; }, 'path'],
  ['world package', r => { r.world.package_name = '/game/map'; r.world.object_path = '/game/map.Map'; }, 'package_name'],
  ['level package', r => { level(r).package_name = '/game/map'; }, 'package_name'],
  ['actor class', r => { actor(r).class_path = 'actorclass'; }, 'class_path'],
  ['component class', r => { component(r).class_path = 'primitiveclass'; }, 'class_path'],
];

for (const [name, fn, alias] of engines) {
  test(`${name}: cross-receipt identity spelling behavior`, () => {
    const before = fixture(), baseline = structuredClone(before); change(baseline);
    assert.ok(run(fn, before, baseline).changes.some(c => c.status === 'reported_to_reported'));
    for (const [label, mutate, kind] of cases) {
      const after = structuredClone(baseline); mutate(after);
      const reason = alias === 'casefold' ? `casefold_${kind}_conflict` : alias;
      for (const [left, right] of [[before, after], [after, before]]) {
        const result = run(fn, left, right);
        assert.ok(result.reasons.includes(reason), label);
        assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === reason), label);
        assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'), label);
      }
    }
  });

  test(`${name}: non-ASCII identity at every layer suppresses reported differences`, () => {
    const before = fixture();
    for (const [label, mutate] of [
      ['world object', r => { r.world.object_path = '/Game/Map.地'; }],
      ['level object', r => { level(r).object_path = 'Lével'; }],
      ['level package', r => { level(r).package_name = '/Game/地'; }],
      ['actor object', r => { actor(r).object_path = 'Actör'; }],
      ['actor class', r => { actor(r).class_path = 'ActörClass'; }],
      ['component object', r => { component(r).object_path = 'Compönent'; }],
      ['component class', r => { component(r).class_path = 'Primitivé'; }],
    ]) {
      const after = structuredClone(before); change(after); mutate(after);
      for (const [left, right] of [[before, after], [after, before]]) {
        const result = run(fn, left, right);
        assert.ok(result.reasons.includes('non_ascii_identity'), label);
        assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === 'non_ascii_identity'), label);
        assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'), label);
      }
    }
  });

  test(`${name}: identity outside budgets and zero change budget`, () => {
    const before = fixture();
    const extra = structuredClone(actor(before)); extra.object_path = 'ExtraActor'; extra.class_path = 'ExtraClass'; extra.components[0].object_path = 'ExtraComponent';
    level(before).actors.push(extra);
    const normal = structuredClone(before); change(normal);
    assert.ok(run(fn, before, normal, { maxActors: 1, maxComponents: 1 }).changes.some(c => c.status === 'reported_to_reported'));
    const after = structuredClone(normal); level(after).actors[1].class_path = 'extraclass';
    for (const [left, right] of [[before, after], [after, before]]) for (const maxChanges of [0, 100]) {
      const result = run(fn, left, right, { maxActors: 1, maxComponents: 1, maxChanges });
      const reason = alias === 'casefold' ? 'casefold_class_path_conflict' : alias;
      assert.ok(result.reasons.includes(reason));
      assert.ok(result.reasons.includes('budget_actors'));
      assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
      if (maxChanges === 0) { assert.deepEqual(result.changes, []); assert.ok(result.reasons.includes('budget_changes')); }
      else assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === reason));
    }
  });

  test(`${name}: same-receipt aliases outside budgets cannot hide behind a missing peer`, () => {
    const before = fixture(), after = structuredClone(before); change(after);
    const first = structuredClone(actor(after)); first.object_path = 'ExtraActorOne'; first.class_path = 'ExtraClass'; first.components[0].object_path = 'ExtraComponentOne';
    const second = structuredClone(first); second.object_path = 'ExtraActorTwo'; second.class_path = 'extraclass'; second.components[0].object_path = 'ExtraComponentTwo';
    level(after).actors.push(first, second);
    for (const [left, right] of [[before, after], [after, before]]) {
      const result = run(fn, left, right, { maxActors: 1 });
      assert.ok(result.reasons.includes('casefold_class_path_conflict'));
      assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === 'casefold_class_path_conflict'));
      assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
    }
  });

  test(`${name}: distinct world and level packages never compare reported values`, () => {
    const before = fixture();
    for (const [label, mutate] of [
      ['world object', r => { r.world.object_path = '/Game/Map.Other'; }],
      ['level package', r => { level(r).package_name = '/Game/Other'; }],
    ]) {
      const after = structuredClone(before); change(after); mutate(after);
      for (const [left, right] of [[before, after], [after, before]]) {
        const result = run(fn, left, right);
        assert.ok(result.changes.length > 0, label);
        assert.ok(result.changes.every(c => c.status === 'unknown' || c.status === 'not_comparable'), label);
      }
    }
  });
}

test('actor exclusion counts components only for render and visibility', () => {
  const before = fixture(), after = structuredClone(before);
  for (const [name, fn] of engines) {
    const actorLimited = run(fn, before, after, { maxActors: 0, maxComponents: 10 });
    assert.ok(actorLimited.reasons.includes('budget_actors'), name);
    assert.equal(actorLimited.reasons.includes('budget_components'), name !== 'relative', name);
    const componentLimited = run(fn, before, after, { maxActors: 10, maxComponents: 0 });
    assert.ok(componentLimited.reasons.includes('budget_components'), name);
  }
});

test('reason order preserves receipt and identity precedence, even with zero output', () => {
  const before = fixture(), after = structuredClone(before); change(after);
  after.complete_for_scope = false; component(after).class_path = 'primitiveclass';
  for (const [name, fn] of engines) {
    const result = run(fn, before, after, { maxChanges: 0 });
    const identity = name === 'collision' ? 'cross_receipt_case_alias' : 'casefold_class_path_conflict';
    assert.deepEqual(result.reasons, ['non_atomic_scope', 'receipt_incomplete', identity, 'budget_changes'], name);
    assert.deepEqual(result.changes, [], name);
    assert.equal(result.truncated, true, name);
  }
});
