import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequest, publicRequest } from '../../tools/ue427/src/request.mjs';
import { BUILD_ID, makeReceipt, parseWith, project } from '../fixtures/support.mjs';

const request = () => createRequest({ operation: 'inspect', project, asset: '/Game/Map', view: 'world' });
const actor = () => ({
  object_path: '/Game/Map.Map:PersistentLevel.Actor', class_path: '/Script/Engine.Actor',
  root_component_path: '/Game/Map.Map:PersistentLevel.Actor.Root',
  translation: [1, -2, 3.5], rotation: [0, 0, 0, 1], scale: [1, 2, 1],
});
const componentReceipt = () => {
  const value = receipt();
  value.capabilities.push('editor_world_components_v1');
  value.world.levels[0].actors[0].components = [
    {
      object_path: '/Game/Map.Map:PersistentLevel.Actor.Root', class_path: '/Script/Engine.SceneComponent',
      registered: false,
      scene: {
        attach_parent_path: '', attach_socket_name: '',
        cached_world_transform: { translation: [1, -2, 3.5], rotation: [0, 0, 0, 1], scale: [1, 2, 1] },
      },
    },
    {
      object_path: '/Game/Map.Map:PersistentLevel.Actor.Logic', class_path: '/Script/Engine.ActorComponent',
      registered: true, scene: null,
    },
  ];
  return value;
};
const firstActor = (value) => value.world.levels[0].actors[0];
const root = (value) => firstActor(value).components[0];

const receipt = () => makeReceipt({
  asset: '/Game/Map', view: 'world', build_id: BUILD_ID,
  report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1'],
  complete_for_scope: true, scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms',
  limitations: ['No loading, spawning, or updates; not a runtime simulation.'],
  world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [
    { object_path: '/Game/Map.Map:PersistentLevel', package_name: '/Game/Map', actors: [actor()] },
    { object_path: '/Game/Sub.Sub:PersistentLevel', package_name: '/Game/Sub', actors: [] },
  ] },
});

test('primitive shadow capability preserves independent raw bits and enforces its exact shape', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_shadow_v1');
    root(value).primitive_shadow = { cast_shadow: false, cast_dynamic_shadow: true, cast_static_shadow: false };
    firstActor(value).components[1].primitive_shadow = null;
    return value;
  };
  for (let bits = 0; bits < 8; bits++) {
    const value = make();
    Object.keys(root(value).primitive_shadow).forEach((key, i) => { root(value).primitive_shadow[key] = Boolean(bits & (1 << i)); });
    assert.deepEqual(root(parseWith(value, request())).primitive_shadow, root(value).primitive_shadow);
  }
  for (const mutate of [
    v => delete root(v).primitive_shadow,
    v => { root(v).primitive_shadow = false; },
    v => { root(v).primitive_shadow.cast_shadow = 1; },
    v => { delete root(v).primitive_shadow.cast_dynamic_shadow; },
    v => { root(v).primitive_shadow.extra = true; },
    v => { firstActor(v).components[1].primitive_shadow = root(v).primitive_shadow; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_shadow_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-actor-editor-only-v1'; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_shadow'), false);
});

test('primitive render pass capability preserves raw bits and enforces its exact shape', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_render_pass_v1');
    root(value).primitive_render_pass = { render_in_main_pass: false, render_in_depth_pass: true, render_custom_depth: false };
    firstActor(value).components[1].primitive_render_pass = null;
    return value;
  };
  for (let bits = 0; bits < 8; bits++) {
    const value = make();
    Object.keys(root(value).primitive_render_pass).forEach((key, i) => { root(value).primitive_render_pass[key] = Boolean(bits & (1 << i)); });
    assert.deepEqual(root(parseWith(value, request())).primitive_render_pass, root(value).primitive_render_pass);
  }
  for (const mutate of [
    v => delete root(v).primitive_render_pass,
    v => { root(v).primitive_render_pass = false; },
    v => { root(v).primitive_render_pass.render_in_main_pass = 1; },
    v => { delete root(v).primitive_render_pass.render_in_depth_pass; },
    v => { root(v).primitive_render_pass.extra = true; },
    v => { firstActor(v).components[1].primitive_render_pass = root(v).primitive_render_pass; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_render_pass_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-shadow-v1'; },
    v => { v.capabilities.push('world_primitive_shadow_v1'); root(v).primitive_shadow = null; firstActor(v).components[1].primitive_shadow = null; },
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_render_pass = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_render_pass'), false);
});

test('primitive custom depth retains raw int32 and uint8 and enforces capability and shape', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_custom_depth_v1');
    root(value).primitive_custom_depth = { stencil_value: -2147483648, stencil_write_mask: 255 };
    firstActor(value).components[1].primitive_custom_depth = null;
    return value;
  };
  for (const [stencil_value, stencil_write_mask] of [[-2147483648, 255], [2147483647, 0], [256, 254], [-1, 1]]) {
    const value = make(); root(value).primitive_custom_depth = { stencil_value, stencil_write_mask };
    assert.deepEqual(root(parseWith(value, request())).primitive_custom_depth, { stencil_value, stencil_write_mask });
  }
  for (const mutate of [
    v => delete root(v).primitive_custom_depth,
    v => { root(v).primitive_custom_depth = false; },
    v => { delete root(v).primitive_custom_depth.stencil_value; },
    v => { root(v).primitive_custom_depth.extra = 0; },
    ...[-2147483649, 2147483648, 1.5, '0', null].map(n => v => { root(v).primitive_custom_depth.stencil_value = n; }),
    ...[-1, 256, 0.5, '0', null].map(n => v => { root(v).primitive_custom_depth.stencil_write_mask = n; }),
    v => { firstActor(v).components[1].primitive_custom_depth = root(v).primitive_custom_depth; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_custom_depth_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-render-pass-v1'; },
    v => { v.capabilities.push('world_primitive_shadow_v1'); root(v).primitive_shadow = null; firstActor(v).components[1].primitive_shadow = null; },
    v => { v.capabilities.push('world_primitive_render_pass_v1'); root(v).primitive_render_pass = null; firstActor(v).components[1].primitive_render_pass = null; },
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_custom_depth = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_custom_depth'), false);
});

test('primitive owner visibility preserves independent bits and requires exact advertised fields', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_owner_visibility_v1');
    root(value).primitive_owner_visibility = { owner_no_see: true, only_owner_see: true };
    firstActor(value).components[1].primitive_owner_visibility = null;
    return value;
  };
  for (let bits = 0; bits < 4; bits++) {
    const value = make();
    const flags = { owner_no_see: Boolean(bits & 1), only_owner_see: Boolean(bits & 2) };
    root(value).primitive_owner_visibility = flags;
    assert.deepEqual(root(parseWith(value, request())).primitive_owner_visibility, flags);
  }
  for (const mutate of [
    v => delete root(v).primitive_owner_visibility,
    v => { root(v).primitive_owner_visibility = false; },
    v => { delete root(v).primitive_owner_visibility.owner_no_see; },
    v => { root(v).primitive_owner_visibility.only_owner_see = 1; },
    v => { root(v).primitive_owner_visibility.extra = true; },
    v => { firstActor(v).components[1].primitive_owner_visibility = root(v).primitive_owner_visibility; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_owner_visibility_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-custom-depth-v1'; },
    v => { v.capabilities.push('world_primitive_shadow_v1'); root(v).primitive_shadow = null; firstActor(v).components[1].primitive_shadow = null; },
    v => { v.capabilities.push('world_primitive_render_pass_v1'); root(v).primitive_render_pass = null; firstActor(v).components[1].primitive_render_pass = null; },
    v => { v.capabilities.push('world_primitive_custom_depth_v1'); root(v).primitive_custom_depth = null; firstActor(v).components[1].primitive_custom_depth = null; },
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_owner_visibility = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_owner_visibility'), false);
});

test('primitive draw distance preserves raw finite values and enforces advertised shape', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_draw_distance_v1');
    root(value).primitive_draw_distance = { min_draw_distance: -17.5, desired_max_draw_distance: 0, cached_max_draw_distance: 123.25, never_distance_cull: true, allow_cull_distance_volume: false };
    firstActor(value).components[1].primitive_draw_distance = null;
    return value;
  };
  for (let bits = 0; bits < 4; bits++) {
    const value = make();
    root(value).primitive_draw_distance.never_distance_cull = Boolean(bits & 1);
    root(value).primitive_draw_distance.allow_cull_distance_volume = Boolean(bits & 2);
    assert.deepEqual(root(parseWith(value, request())).primitive_draw_distance, root(value).primitive_draw_distance);
  }
  for (const key of ['min_draw_distance', 'desired_max_draw_distance', 'cached_max_draw_distance']) {
    for (const invalid of [NaN, Infinity, -Infinity, 3.5e38, -3.5e38, null, '1', true]) {
      const value = make(); root(value).primitive_draw_distance[key] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
  }
  for (const mutate of [
    v => delete root(v).primitive_draw_distance,
    v => { root(v).primitive_draw_distance = false; },
    v => { delete root(v).primitive_draw_distance.min_draw_distance; },
    v => { root(v).primitive_draw_distance.extra = true; },
    v => { root(v).primitive_draw_distance.never_distance_cull = 1; },
    v => { root(v).primitive_draw_distance.allow_cull_distance_volume = null; },
    v => { firstActor(v).components[1].primitive_draw_distance = root(v).primitive_draw_distance; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_draw_distance_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-owner-visibility-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_draw_distance = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_draw_distance'), false);
});

test('primitive decals preserves the raw boolean and strictly gates field and capability', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_decals_v1');
    root(value).primitive_receives_decals = true;
    firstActor(value).components[1].primitive_receives_decals = null;
    return value;
  };
  for (const bit of [true, false]) {
    const value = make(); root(value).primitive_receives_decals = bit;
    assert.equal(root(parseWith(value, request())).primitive_receives_decals, bit);
  }
  for (const mutate of [
    v => delete root(v).primitive_receives_decals,
    ...[0, 1, 'true', {}, []].map(invalid => v => { root(v).primitive_receives_decals = invalid; }),
    v => { firstActor(v).components[1].primitive_receives_decals = false; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_decals_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-draw-distance-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_receives_decals = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_receives_decals'), false);
});

test('primitive collision preserves configured mode independently of actor collision and gates its field', () => {
  const make = () => {
    const value = componentReceipt(); value.capabilities.push('world_primitive_collision_v1', 'world_actor_collision_flag_v1');
    firstActor(value).actor_enable_collision = false;
    root(value).primitive_collision_enabled = 'query_and_physics';
    firstActor(value).components[1].primitive_collision_enabled = null;
    return value;
  };
  for (const mode of ['no_collision', 'query_only', 'physics_only', 'query_and_physics']) {
    const value = make(); root(value).primitive_collision_enabled = mode;
    assert.equal(root(parseWith(value, request())).primitive_collision_enabled, mode);
  }
  for (const mutate of [
    v => delete root(v).primitive_collision_enabled,
    ...['', 'QueryOnly', 'invalid', 0, false, {}, []].map(invalid => v => { root(v).primitive_collision_enabled = invalid; }),
    v => { firstActor(v).components[1].primitive_collision_enabled = 'no_collision'; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_collision_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-decals-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_collision_enabled = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_collision_enabled'), false);
});

test('primitive object type preserves raw uint8 and requires its capability', () => {
  const make = () => {
    const value = componentReceipt();
    value.capabilities.push('world_primitive_object_type_v1');
    root(value).primitive_collision_object_type = 0;
    firstActor(value).components[1].primitive_collision_object_type = null;
    return value;
  };
  for (const raw of [0, 1, 31, 32, 254, 255]) {
    const value = make(); root(value).primitive_collision_object_type = raw;
    assert.equal(root(parseWith(value, request())).primitive_collision_object_type, raw);
  }
  for (const mutate of [
    v => delete root(v).primitive_collision_object_type,
    ...[-1, 256, 1.5, '1', false, {}, []].map(invalid => v => { root(v).primitive_collision_object_type = invalid; }),
    v => { firstActor(v).components[1].primitive_collision_object_type = 0; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_object_type_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-collision-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals'], ['world_primitive_collision_v1', 'primitive_collision_enabled']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_collision_object_type = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_collision_object_type'), false);
});

test('primitive responses preserve 32 raw ordered uint8 values and enforce capability', () => {
  const make = () => {
    const value = componentReceipt();
    value.capabilities.push('world_primitive_responses_v1');
    root(value).primitive_collision_responses = Array.from({ length: 32 }, (_, i) => i === 31 ? 255 : i);
    firstActor(value).components[1].primitive_collision_responses = null;
    return value;
  };
  const value = make();
  assert.deepEqual(root(parseWith(value, request())).primitive_collision_responses, root(value).primitive_collision_responses);
  for (const mutate of [
    v => delete root(v).primitive_collision_responses,
    ...[[], Array(31).fill(0), Array(33).fill(0), {}, false, 'response'].map(invalid => v => { root(v).primitive_collision_responses = invalid; }),
    ...[-1, 256, 1.5, '1', false, null, {}, NaN].map(invalid => v => { root(v).primitive_collision_responses[7] = invalid; }),
    v => { delete root(v).primitive_collision_responses[7]; },
    v => { firstActor(v).components[1].primitive_collision_responses = Array(32).fill(0); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_responses_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-object-type-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals'], ['world_primitive_collision_v1', 'primitive_collision_enabled'], ['world_primitive_object_type_v1', 'primitive_collision_object_type']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_collision_responses = null; },
  ]) { const invalid = make(); mutate(invalid); assert.throws(() => parseWith(invalid, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_collision_responses'), false);
});

test('primitive notify collision preserves the raw bit and strictly gates its field', () => {
  const make = () => {
    const value = componentReceipt();
    value.capabilities.push('world_primitive_notify_collision_v1', 'world_actor_collision_flag_v1', 'world_primitive_collision_v1');
    firstActor(value).actor_enable_collision = false;
    root(value).primitive_notify_rigid_body_collision = true;
    root(value).primitive_collision_enabled = 'no_collision';
    firstActor(value).components[1].primitive_notify_rigid_body_collision = null;
    firstActor(value).components[1].primitive_collision_enabled = null;
    return value;
  };
  for (const bit of [true, false]) {
    const value = make(); root(value).primitive_notify_rigid_body_collision = bit;
    assert.equal(root(parseWith(value, request())).primitive_notify_rigid_body_collision, bit);
  }
  for (const mutate of [
    v => delete root(v).primitive_notify_rigid_body_collision,
    ...[0, 1, 'true', {}, []].map(invalid => v => { root(v).primitive_notify_rigid_body_collision = invalid; }),
    v => { firstActor(v).components[1].primitive_notify_rigid_body_collision = false; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_notify_collision_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-responses-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals'], ['world_primitive_object_type_v1', 'primitive_collision_object_type'], ['world_primitive_responses_v1', 'primitive_collision_responses']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { root(v).primitive_collision_enabled = null; },
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_notify_rigid_body_collision = null; root(v).primitive_collision_enabled = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_notify_rigid_body_collision'), false);
});

test('primitive body physics retains raw independent bits and strictly gates its shape', () => {
  const make = () => {
    const value = componentReceipt();
    value.capabilities.push('world_primitive_body_physics_v1');
    root(value).primitive_body_physics = { simulate_physics: false, enable_gravity: true, use_ccd: false };
    firstActor(value).components[1].primitive_body_physics = null;
    return value;
  };
  for (let bits = 0; bits < 8; bits++) {
    const value = make();
    const expected = { simulate_physics: !!(bits & 1), enable_gravity: !!(bits & 2), use_ccd: !!(bits & 4) };
    root(value).primitive_body_physics = expected;
    assert.deepEqual(root(parseWith(value, request())).primitive_body_physics, expected);
  }
  for (const mutate of [
    v => delete root(v).primitive_body_physics,
    ...[false, [], 'physics'].map(invalid => v => { root(v).primitive_body_physics = invalid; }),
    ...['simulate_physics', 'enable_gravity', 'use_ccd'].flatMap(key => [
      v => { delete root(v).primitive_body_physics[key]; },
      v => { root(v).primitive_body_physics[key] = 1; },
    ]),
    v => { root(v).primitive_body_physics.extra = true; },
    v => { firstActor(v).components[1].primitive_body_physics = root(v).primitive_body_physics; },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'editor_world_components_v1'); },
    v => { v.capabilities = v.capabilities.filter(c => c !== 'world_primitive_body_physics_v1'); },
    v => { v.build_id = 'UE427EditorBridge-0.10.0-world-primitive-notify-collision-v1'; },
    ...[['world_primitive_shadow_v1', 'primitive_shadow'], ['world_primitive_render_pass_v1', 'primitive_render_pass'], ['world_primitive_custom_depth_v1', 'primitive_custom_depth'], ['world_primitive_owner_visibility_v1', 'primitive_owner_visibility'], ['world_primitive_draw_distance_v1', 'primitive_draw_distance'], ['world_primitive_decals_v1', 'primitive_receives_decals'], ['world_primitive_collision_v1', 'primitive_collision_enabled'], ['world_primitive_object_type_v1', 'primitive_collision_object_type'], ['world_primitive_responses_v1', 'primitive_collision_responses'], ['world_primitive_notify_collision_v1', 'primitive_notify_rigid_body_collision']].map(([cap, field]) => v => { v.capabilities.push(cap); root(v)[field] = null; firstActor(v).components[1][field] = null; }),
    v => { v.capabilities.push('editor_world_static_mesh_v1'); root(v).static_mesh = { asset_path: null }; firstActor(v).components[1].static_mesh = null; root(v).primitive_body_physics = null; },
  ]) { const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/); }
  const legacy = componentReceipt(); assert.equal(Object.hasOwn(root(parseWith(legacy, request())), 'primitive_body_physics'), false);
});

test('world public request forces loaded-only inspection and rejects all filters', () => {
  assert.equal(request().view, 'world');
  assert.equal(request().loadIfNeeded, false);
  assert.equal(createRequest({ ...request(), loadIfNeeded: false }).loadIfNeeded, false);
  for (const loadIfNeeded of [true, null, 'false', 0]) {
    assert.throws(() => createRequest({ ...request(), loadIfNeeded }), /never loads/);
  }
  for (const field of ['memberNames', 'propertyNames', 'rowNames', 'sections', 'objectPaths']) {
    assert.throws(() => createRequest({ ...request(), [field]: ['X'] }));
    assert.throws(() => createRequest({ operation: 'inspect', project, asset: '/Game/Map', view: 'world', [field]: ['X'] }));
  }
});

test('world receipt preserves mounted levels and finite actor transforms without loading flags', () => {
  const parsed = parseWith(receipt(), request());
  assert.deepEqual(parsed.world.levels[0].actors[0], actor());
  assert.deepEqual(parsed.world.levels[1], {
    object_path: '/Game/Sub.Sub:PersistentLevel', package_name: '/Game/Sub', actors: [],
  });
  const value = receipt();
  value.world.package_name = '/game/map';
  value.world.object_path = '/game/map.Map';
  value.world.levels[0].actors[0].root_component_path = '';
  assert.equal(parseWith(value, request()).world.levels[0].actors[0].root_component_path, '');
  value.world.levels = [];
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

test('streaming extension preserves order, null slots, empty soft paths and external loaded levels', () => {
  const value = receipt(); value.capabilities.push('editor_world_streaming_v1');
  value.world.streaming_levels = [null,
    { index: 1, object_path: '/Game/Map.Map:StreamB', class_path: '/Script/Engine.LevelStreamingDynamic', world_asset_path: '', loaded_level_path: null },
    { index: 2, object_path: '/Game/Map.Map:StreamA', class_path: '/Script/Engine.LevelStreamingDynamic', world_asset_path: '/Game/Missing.Missing', loaded_level_path: '/Game/External.External:PersistentLevel' }, null];
  assert.deepEqual(parseWith(value, request()).world.streaming_levels, value.world.streaming_levels);
  value.world.streaming_levels = [];
  assert.deepEqual(parseWith(value, request()).world.streaming_levels, []);
});

test('streaming extension requires advertised exact entries and valid indexed paths', () => {
  const legacy = receipt(); legacy.world.streaming_levels = [];
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  const make = () => { const r = receipt(); r.capabilities.push('editor_world_streaming_v1'); r.world.streaming_levels = [
    { index: 0, object_path: '/Game/M.Stream', class_path: '/Script/Engine.LevelStreamingDynamic', world_asset_path: '', loaded_level_path: null }]; return r; };
  for (const mutate of [r => delete r.world.streaming_levels, r => { r.world.streaming_levels = null; },
    r => { r.world.streaming_levels = [false]; }, r => { r.world.streaming_levels[0].index = 1; },
    r => { r.world.streaming_levels[0].object_path = ''; }, r => { r.world.streaming_levels[0].class_path = ' '; },
    r => { r.world.streaming_levels[0].world_asset_path = null; }, r => { r.world.streaming_levels[0].loaded_level_path = ''; },
    r => { delete r.world.streaming_levels[0].loaded_level_path; }, r => { r.world.streaming_levels[0].extra = true; }]) {
    const value = make(); mutate(value); assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const noWorld = make(); noWorld.capabilities = ['editor_world_streaming_v1'];
  assert.throws(() => parseWith(noWorld, request()), /World receipt/);
});

const streamingStateReceipt = () => {
  const value = receipt();
  value.capabilities.push('editor_world_streaming_v1', 'editor_world_streaming_state_v1');
  value.world.streaming_levels = [null, { index: 1, object_path: '/Game/M.Stream', class_path: '/Script/Engine.LevelStreamingDynamic', world_asset_path: '', loaded_level_path: null,
    current_state: 'Unloaded', should_be_visible_flag: false, should_be_visible_in_editor: true,
    level_transform: { translation: [1, -2, 3], rotation: [0, 0, 0, 2], scale: [-1, 0, 4] } }, null];
  return value;
};

test('streaming state preserves all states, independent flags, raw transform and null slots', () => {
  for (const state of ['Removed', 'Unloaded', 'FailedToLoad', 'Loading', 'LoadedNotVisible', 'MakingVisible', 'LoadedVisible', 'MakingInvisible']) for (let bits = 0; bits < 4; bits++) {
    const value = streamingStateReceipt();
    Object.assign(value.world.streaming_levels[1], { current_state: state, should_be_visible_flag: Boolean(bits & 1), should_be_visible_in_editor: Boolean(bits & 2) });
    assert.deepEqual(parseWith(value, request()).world.streaming_levels, value.world.streaming_levels);
  }
});

test('streaming state requires its dependency and exact typed fields', () => {
  const dependency = receipt(); dependency.capabilities.push('editor_world_streaming_state_v1');
  assert.throws(() => parseWith(dependency, request()), /World receipt/);
  const unadvertised = streamingStateReceipt(); unadvertised.capabilities.pop();
  assert.throws(() => parseWith(unadvertised, request()), /World receipt/);
  for (const field of ['current_state', 'should_be_visible_flag', 'should_be_visible_in_editor', 'level_transform']) {
    for (const invalid of [undefined, null, 0, 'unknown', [], {}]) {
      const value = streamingStateReceipt(); const entry = value.world.streaming_levels[1];
      if (invalid === undefined) delete entry[field]; else entry[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
  }
  for (const key of ['translation', 'rotation', 'scale']) for (const invalid of [undefined, [], [1, 2], [1, 2, 3, 4, 5], [1, Infinity, 3]]) {
    const value = streamingStateReceipt(); const transform = value.world.streaming_levels[1].level_transform;
    if (invalid === undefined) delete transform[key]; else transform[key] = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const extra = streamingStateReceipt(); extra.world.streaming_levels[1].level_transform.extra = 1;
  assert.throws(() => parseWith(extra, request()), /World receipt/);
  const empty = streamingStateReceipt(); empty.world.streaming_levels = [];
  assert.deepEqual(parseWith(empty, request()).world.streaming_levels, []);
});

test('actor folder capability preserves FName display strings including empty and whitespace', () => {
  const value = receipt(); value.capabilities.push('world_actor_folder_v1');
  for (const folder of ['', 'Snapshot/子Folder_0', '  ']) {
    firstActor(value).folder_path = folder;
    assert.equal(firstActor(parseWith(value, request())).folder_path, folder);
  }
  value.world.levels = [];
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

test('actor folder requires capability and a string on every actor', () => {
  const legacy = receipt();
  assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), 'folder_path'), false);
  firstActor(legacy).folder_path = '';
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  for (const invalid of [undefined, null, false, 0, [], {}]) {
    const value = receipt(); value.capabilities.push('world_actor_folder_v1');
    if (invalid !== undefined) firstActor(value).folder_path = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = receipt(); partial.capabilities.push('world_actor_folder_v1');
  firstActor(partial).folder_path = '';
  partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  assert.throws(() => parseWith(partial, request()), /World receipt/);
  const old = receipt(); old.build_id = 'UE427EditorBridge-0.10.0-blueprint-graph-node-slots-v1';
  assert.throws(() => parseWith(old, request()), /World receipt/);
});

test('actor layers preserve empty arrays, order, duplicates, null and FName display strings', () => {
  const value = receipt(); value.capabilities.push('world_actor_layers_v1');
  firstActor(value).layers = ['Alpha', null, '子Layer_0', 'Alpha', '  '];
  assert.deepEqual(firstActor(parseWith(value, request())).layers, firstActor(value).layers);
  firstActor(value).layers = [];
  assert.deepEqual(firstActor(parseWith(value, request())).layers, []);
  value.world.levels = [];
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

test('actor layers require capability and valid names on every actor', () => {
  const legacy = receipt();
  assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), 'layers'), false);
  firstActor(legacy).layers = [];
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  for (const invalid of [undefined, null, false, 0, {}, '', [''], ['None'], ['nOnE'], [false], [0], [{}], [[]]]) {
    const value = receipt(); value.capabilities.push('world_actor_layers_v1');
    if (invalid !== undefined) firstActor(value).layers = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = receipt(); partial.capabilities.push('world_actor_layers_v1');
  firstActor(partial).layers = [];
  partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  assert.throws(() => parseWith(partial, request()), /World receipt/);
  const old = receipt(); old.build_id = 'UE427EditorBridge-0.10.0-world-actor-folder-v1';
  assert.throws(() => parseWith(old, request()), /World receipt/);
});

test('actor collision flag preserves both booleans and requires capability on every actor', () => {
  const legacy = receipt();
  assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), 'actor_enable_collision'), false);
  firstActor(legacy).actor_enable_collision = false;
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  for (const bit of [true, false]) {
    const value = receipt(); value.capabilities.push('world_actor_collision_flag_v1');
    firstActor(value).actor_enable_collision = bit;
    assert.equal(firstActor(parseWith(value, request())).actor_enable_collision, bit);
  }
  for (const invalid of [undefined, null, 0, 1, '', 'false', [], {}]) {
    const value = receipt(); value.capabilities.push('world_actor_collision_flag_v1');
    if (invalid !== undefined) firstActor(value).actor_enable_collision = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = receipt(); partial.capabilities.push('world_actor_collision_flag_v1');
  firstActor(partial).actor_enable_collision = true;
  partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  assert.throws(() => parseWith(partial, request()), /World receipt/);
  const old = receipt(); old.build_id = 'UE427EditorBridge-0.10.0-world-actor-layers-v1';
  assert.throws(() => parseWith(old, request()), /World receipt/);
});

test('actor editor-only raw flag requires capability and a boolean on every actor', () => {
  const legacy = receipt();
  assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), 'is_editor_only_actor'), false);
  firstActor(legacy).is_editor_only_actor = false;
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  for (const bit of [true, false]) {
    const value = receipt(); value.capabilities.push('world_actor_editor_only_flag_v1');
    firstActor(value).is_editor_only_actor = bit;
    assert.equal(firstActor(parseWith(value, request())).is_editor_only_actor, bit);
  }
  for (const invalid of [undefined, null, 0, 1, '', 'false', [], {}]) {
    const value = receipt(); value.capabilities.push('world_actor_editor_only_flag_v1');
    if (invalid !== undefined) firstActor(value).is_editor_only_actor = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = receipt(); partial.capabilities.push('world_actor_editor_only_flag_v1');
  firstActor(partial).is_editor_only_actor = true;
  partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  assert.throws(() => parseWith(partial, request()), /World receipt/);
  const empty = receipt(); empty.capabilities.push('world_actor_editor_only_flag_v1'); empty.world.levels = [];
  assert.deepEqual(parseWith(empty, request()).world.levels, []);
  const old = receipt(); old.build_id = 'UE427EditorBridge-0.10.0-world-actor-collision-v1';
  assert.throws(() => parseWith(old, request()), /World receipt/);
});

test('actor owner extension preserves null and external actor references independently of components', () => {
  const value = receipt();
  value.capabilities.push('editor_world_actor_owner_v1');
  firstActor(value).owner_actor_path = null;
  assert.equal(firstActor(parseWith(value, request())).owner_actor_path, null);
  firstActor(value).owner_actor_path = '/Game/Outside.Outside:PersistentLevel.Owner';
  assert.equal(firstActor(parseWith(value, request())).owner_actor_path, '/Game/Outside.Outside:PersistentLevel.Owner');
  value.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other', owner_actor_path: firstActor(value).object_path });
  assert.equal(parseWith(value, request()).world.levels[1].actors[0].owner_actor_path, firstActor(value).object_path);
  value.world.levels = [];
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

test('actor owner requires advertisement and a complete nullable nonblank path', () => {
  const legacy = receipt();
  assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), 'owner_actor_path'), false);
  firstActor(legacy).owner_actor_path = null;
  assert.throws(() => parseWith(legacy, request()), /World receipt/);
  for (const invalid of [undefined, '', '   ', false, 0, [], {}]) {
    const value = receipt(); value.capabilities.push('editor_world_actor_owner_v1');
    if (invalid !== undefined) firstActor(value).owner_actor_path = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = receipt(); partial.capabilities.push('editor_world_actor_owner_v1');
  firstActor(partial).owner_actor_path = null;
  partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  assert.throws(() => parseWith(partial, request()), /World receipt/);
  const old = receipt(); old.build_id = 'UE427EditorBridge-0.10.0-registry-cached-paths-v1';
  assert.throws(() => parseWith(old, request()), /World receipt/);
});
test('actor hidden flags preserve every independent boolean combination', () => {
  for (let bits = 0; bits < 8; bits++) {
    const value = receipt(); value.capabilities.push('editor_world_actor_hidden_v1');
    const flags = { hidden_in_game: Boolean(bits & 1), hidden_in_editor_at_startup: Boolean(bits & 2), hidden_in_editor: Boolean(bits & 4) };
    Object.assign(firstActor(value), flags);
    const parsed = firstActor(parseWith(value, request()));
    for (const [field, expected] of Object.entries(flags)) assert.equal(parsed[field], expected);
  }
  const empty = receipt(); empty.world.levels = []; empty.capabilities.push('editor_world_actor_hidden_v1');
  assert.deepEqual(parseWith(empty, request()).world.levels, []);
});

for (const field of ['hidden_in_game', 'hidden_in_editor_at_startup', 'hidden_in_editor']) {
  test(`actor hidden flag ${field} is optional only as a complete advertised extension`, () => {
    const legacy = receipt();
    assert.equal(Object.hasOwn(firstActor(parseWith(legacy, request())), field), false);
    firstActor(legacy)[field] = false;
    assert.throws(() => parseWith(legacy, request()), /World receipt/);
    for (const invalid of [undefined, null, 0, 1, 'false', [], {}]) {
      const value = receipt(); value.capabilities.push('editor_world_actor_hidden_v1');
      Object.assign(firstActor(value), { hidden_in_game: false, hidden_in_editor_at_startup: true, hidden_in_editor: false });
      if (invalid === undefined) delete firstActor(value)[field]; else firstActor(value)[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
    const partial = receipt(); partial.capabilities.push('editor_world_actor_hidden_v1');
    Object.assign(firstActor(partial), { hidden_in_game: false, hidden_in_editor_at_startup: true, hidden_in_editor: false });
    partial.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
    assert.throws(() => parseWith(partial, request()), /World receipt/);
  });
}

const taggedReceipt = () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_object_tags_v1');
  firstActor(value).tags = ['Alpha', null, 'Alpha', 'Other_0', 'None_0'];
  root(value).component_tags = [null, 'Component', 'Component'];
  firstActor(value).components[1].component_tags = [];
  return value;
};

test('object tag arrays preserve order, duplicates, null and empty arrays', () => {
  const parsed = parseWith(taggedReceipt(), request());
  assert.deepEqual(firstActor(parsed).tags, ['Alpha', null, 'Alpha', 'Other_0', 'None_0']);
  assert.deepEqual(root(parsed).component_tags, [null, 'Component', 'Component']);
  assert.deepEqual(firstActor(parsed).components[1].component_tags, []);
  const legacy = parseWith(componentReceipt(), request());
  assert.equal(Object.hasOwn(firstActor(legacy), 'tags'), false);
  assert.equal(Object.hasOwn(root(legacy), 'component_tags'), false);
});

test('object tags require components, advertisement and complete typed arrays', () => {
  const empty = receipt(); empty.world.levels = []; empty.capabilities.push('editor_world_object_tags_v1');
  assert.throws(() => parseWith(empty, request()), /World receipt/);
  empty.capabilities.push('editor_world_components_v1');
  assert.deepEqual(parseWith(empty, request()).world.levels, []);
  for (const [target, key] of [[firstActor, 'tags'], [root, 'component_tags']]) {
    const unadvertised = componentReceipt(); target(unadvertised)[key] = [];
    assert.throws(() => parseWith(unadvertised, request()), /World receipt/);
    for (const invalid of [undefined, null, {}, 'tag', [false], [1], [{}], [''], ['None'], ['nOnE']]) {
      const value = taggedReceipt();
      if (invalid === undefined) delete target(value)[key]; else target(value)[key] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
  }
  const partial = taggedReceipt(); delete firstActor(partial).components[1].component_tags;
  assert.throws(() => parseWith(partial, request()), /World receipt/);
});
test('world component extension preserves unregistered scenes and non-scene components', () => {
  const parsed = parseWith(componentReceipt(), request());
  assert.deepEqual(firstActor(parsed).components, [
    {
      object_path: '/Game/Map.Map:PersistentLevel.Actor.Root', class_path: '/Script/Engine.SceneComponent',
      registered: false,
      scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: {
        translation: [1, -2, 3.5], rotation: [0, 0, 0, 1], scale: [1, 2, 1],
      } },
    },
    {
      object_path: '/Game/Map.Map:PersistentLevel.Actor.Logic', class_path: '/Script/Engine.ActorComponent',
      registered: true, scene: null,
    },
  ]);
});

const stateReceipt = () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_component_state_v1');
  for (const component of firstActor(value).components) Object.assign(component, {
    creation_method: 'native', auto_activate: false, is_active: true, is_editor_only: false,
  });
  return value;
};

test('component state preserves every method and independent boolean combination', () => {
  for (const creation_method of ['native', 'simple_construction_script', 'user_construction_script', 'instance']) {
    for (let bits = 0; bits < 8; bits++) {
      const value = stateReceipt();
      const fields = { creation_method, auto_activate: Boolean(bits & 1), is_active: Boolean(bits & 2), is_editor_only: Boolean(bits & 4) };
      Object.assign(root(value), fields);
      for (const [key, expected] of Object.entries(fields)) assert.equal(root(parseWith(value, request()))[key], expected);
    }
  }
  assert.equal(Object.hasOwn(root(parseWith(componentReceipt(), request())), 'creation_method'), false);
});

test('component state depends on components even for empty worlds', () => {
  const value = receipt(); value.world.levels = []; value.capabilities.push('editor_world_component_state_v1');
  assert.throws(() => parseWith(value, request()), /World receipt/);
  value.capabilities.push('editor_world_components_v1');
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

for (const field of ['creation_method', 'auto_activate', 'is_active', 'is_editor_only']) {
  test(`component state requires advertised valid ${field} on every component`, () => {
    const unadvertised = componentReceipt(); root(unadvertised)[field] = field === 'creation_method' ? 'native' : false;
    assert.throws(() => parseWith(unadvertised, request()), /World receipt/);
    for (const invalid of [undefined, null, 0, 'Native', 'unknown', [], {}]) {
      const value = stateReceipt();
      if (invalid === undefined) delete root(value)[field]; else root(value)[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
    const partial = stateReceipt(); delete firstActor(partial).components[1][field];
    assert.throws(() => parseWith(partial, request()), /World receipt/);
  });
}

const relativeReceipt = () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_scene_flags_v1', 'editor_world_relative_transform_v1');
  Object.assign(root(value).scene, {
    absolute_location: true, absolute_rotation: false, absolute_scale: true, mobility: 'movable',
    relative_transform: { location: [12, -3, 0.5], rotation: [725, -270, 33], scale: [-2, 0, 4] },
  });
  return value;
};

test('relative raw fields preserve native rotator and absolute flags independently of cache', () => {
  const value = relativeReceipt();
  assert.deepEqual(root(parseWith(value, request())).scene.relative_transform,
    { location: [12, -3, 0.5], rotation: [725, -270, 33], scale: [-2, 0, 4] });
  assert.equal(firstActor(parseWith(value, request())).components[1].scene, null);
  assert.equal(Object.hasOwn(root(parseWith(componentReceipt(), request())).scene, 'relative_transform'), false);
});

test('relative extension requires scene flags even for empty worlds and forbids unadvertised fields', () => {
  const value = relativeReceipt();
  value.world.levels = [];
  value.capabilities = ['editor_world_v1', 'editor_world_components_v1', 'editor_world_relative_transform_v1'];
  assert.throws(() => parseWith(value, request()), /World receipt/);
  value.capabilities.push('editor_world_scene_flags_v1');
  assert.deepEqual(parseWith(value, request()).world.levels, []);
  const unadvertised = relativeReceipt(); unadvertised.capabilities.pop();
  assert.throws(() => parseWith(unadvertised, request()), /World receipt/);
});

for (const field of ['location', 'rotation', 'scale']) {
  test(`relative ${field} requires an exact finite triple`, () => {
    for (const invalid of [undefined, null, [], [1, 2], [1, 2, 3, 4], [1, '2', 3], [1, Infinity, 3]]) {
      const value = relativeReceipt();
      if (invalid === undefined) delete root(value).scene.relative_transform[field];
      else root(value).scene.relative_transform[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
  });
}
test('relative transform requires exact object on every scene', () => {
  for (const invalid of [undefined, null, [], {}, { location: [1, 2, 3], rotation: [1, 2, 3], scale: [1, 2, 3], extra: 1 }]) {
    const value = relativeReceipt();
    if (invalid === undefined) delete root(value).scene.relative_transform;
    else root(value).scene.relative_transform = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const partial = relativeReceipt();
  const child = structuredClone(root(partial)); child.object_path += 'Child'; delete child.scene.relative_transform;
  firstActor(partial).components.push(child);
  assert.throws(() => parseWith(partial, request()), /World receipt/);
});

const visibilityReceipt = () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_scene_visibility_v1');
  Object.assign(root(value).scene, { visible_flag: false, hidden_in_game: true });
  return value;
};

test('scene visibility preserves independent flags and null non-scenes', () => {
  for (let bits = 0; bits < 4; bits++) {
    const value = visibilityReceipt();
    Object.assign(root(value).scene, { visible_flag: Boolean(bits & 1), hidden_in_game: Boolean(bits & 2) });
    const parsed = parseWith(value, request());
    assert.equal(root(parsed).scene.visible_flag, Boolean(bits & 1));
    assert.equal(root(parsed).scene.hidden_in_game, Boolean(bits & 2));
    assert.equal(firstActor(parsed).components[1].scene, null);
  }
});

test('scene visibility depends only on components even for an empty world', () => {
  const value = receipt(); value.world.levels = []; value.capabilities.push('editor_world_scene_visibility_v1');
  assert.throws(() => parseWith(value, request()), /World receipt/);
  value.capabilities.push('editor_world_components_v1');
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

for (const field of ['visible_flag', 'hidden_in_game']) {
  test(`scene visibility requires advertised boolean ${field} on every scene`, () => {
    const legacy = componentReceipt();
    assert.equal(Object.hasOwn(root(parseWith(legacy, request())).scene, field), false);
    root(legacy).scene[field] = false;
    assert.throws(() => parseWith(legacy, request()), /World receipt/);
    for (const invalid of [undefined, null, 0, 1, 'false', [], {}]) {
      const value = visibilityReceipt();
      if (invalid === undefined) delete root(value).scene[field]; else root(value).scene[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
    const partial = visibilityReceipt();
    const child = structuredClone(root(partial)); child.object_path += 'Child'; delete child.scene[field];
    firstActor(partial).components.push(child);
    assert.throws(() => parseWith(partial, request()), /World receipt/);
  });
}
test('world scene flags preserve all bit combinations and mobility values without modifying non-scenes', () => {
  for (let bits = 0; bits < 8; bits++) for (const mobility of ['static', 'stationary', 'movable']) {
    const value = componentReceipt();
    value.capabilities.push('editor_world_scene_flags_v1');
    const fields = { absolute_location: Boolean(bits & 1), absolute_rotation: Boolean(bits & 2), absolute_scale: Boolean(bits & 4), mobility };
    Object.assign(root(value).scene, fields);
    const parsed = parseWith(value, request());
    for (const [key, expected] of Object.entries(fields)) assert.equal(root(parsed).scene[key], expected);
    assert.equal(firstActor(parsed).components[1].scene, null);
  }
});

test('world scene flags require components capability even when world is empty', () => {
  const value = receipt(); value.world.levels = [];
  value.capabilities.push('editor_world_scene_flags_v1');
  assert.throws(() => parseWith(value, request()), /World receipt/);
  value.capabilities.push('editor_world_components_v1');
  assert.deepEqual(parseWith(value, request()).world.levels, []);
});

for (const field of ['absolute_location', 'absolute_rotation', 'absolute_scale', 'mobility']) {
  test(`world scene flags reject unadvertised ${field} and never invent legacy defaults`, () => {
    const value = componentReceipt();
    assert.equal(Object.hasOwn(root(parseWith(value, request())).scene, field), false);
    root(value).scene[field] = field === 'mobility' ? 'static' : false;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  });
  test(`world scene flags require strict ${field} with capability`, () => {
    for (const invalid of [undefined, null, 0, 1, 'false', 'Static', 'unknown', [], {}]) {
      const value = componentReceipt(); value.capabilities.push('editor_world_scene_flags_v1');
      Object.assign(root(value).scene, { absolute_location: false, absolute_rotation: true, absolute_scale: false, mobility: 'stationary' });
      if (invalid === undefined) delete root(value).scene[field]; else root(value).scene[field] = invalid;
      assert.throws(() => parseWith(value, request()), /World receipt/);
    }
  });
}

test('static mesh extension distinguishes non-mesh, empty mesh and resident mesh', () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_static_mesh_v1');
  root(value).static_mesh = null;
  firstActor(value).components[1].static_mesh = null;
  for (const [name, asset_path] of [['Empty', null], ['Mesh', '/Game/Meshes/Rock.Rock']]) {
    const mesh = structuredClone(root(value));
    mesh.object_path = `/Game/Map.Map:PersistentLevel.Actor.${name}`;
    mesh.class_path = '/Script/Engine.StaticMeshComponent';
    mesh.static_mesh = { asset_path };
    firstActor(value).components.push(mesh);
  }
  const components = firstActor(parseWith(value, request())).components;
  assert.equal(components[0].static_mesh, null);
  assert.deepEqual(components[2].static_mesh, { asset_path: null });
  assert.deepEqual(components[3].static_mesh, { asset_path: '/Game/Meshes/Rock.Rock' });
  assert.equal(Object.hasOwn(root(parseWith(componentReceipt(), request())), 'static_mesh'), false);
});

test('static mesh extension enforces capability and field shape', () => {
  const empty = receipt(); empty.world.levels = []; empty.capabilities.push('editor_world_static_mesh_v1');
  assert.throws(() => parseWith(empty, request()), /World receipt/);
  empty.capabilities.push('editor_world_components_v1');
  assert.deepEqual(parseWith(empty, request()).world.levels, []);
  const unadvertised = componentReceipt(); root(unadvertised).static_mesh = null;
  assert.throws(() => parseWith(unadvertised, request()), /World receipt/);
  for (const invalid of [undefined, {}, [], { asset_path: '' }, { asset_path: 1 }, { asset_path: null, extra: true }]) {
    const value = componentReceipt(); value.capabilities.push('editor_world_static_mesh_v1');
    firstActor(value).components[1].static_mesh = null;
    if (invalid !== undefined) root(value).static_mesh = invalid;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  const nonScene = componentReceipt(); nonScene.capabilities.push('editor_world_static_mesh_v1');
  root(nonScene).static_mesh = null; firstActor(nonScene).components[1].static_mesh = { asset_path: null };
  assert.throws(() => parseWith(nonScene, request()), /World receipt/);
});

test('world static mesh rejects obsolete material payload and capability', () => {
  const value = componentReceipt();
  value.capabilities.push('editor_world_static_mesh_v1');
  firstActor(value).components[1].static_mesh = null;
  root(value).static_mesh = { asset_path: '/Game/Mesh.Mesh' };
  assert.deepEqual(root(parseWith(value, request())).static_mesh, { asset_path: '/Game/Mesh.Mesh' });
  assert.equal(Object.hasOwn(root(parseWith(value, request())).static_mesh, 'materials'), false);
  for (const materials of [[], null, [{ index: 0 }]]) {
    root(value).static_mesh.materials = materials;
    assert.throws(() => parseWith(value, request()), /World receipt/);
  }
  delete root(value).static_mesh.materials;
  value.capabilities.push('editor_world_static_materials_v1');
  assert.throws(() => parseWith(value, request()), /World receipt/);
  value.world.levels = [];
  assert.throws(() => parseWith(value, request()), /World receipt/);
});
test('world component parents may cross actors and levels or remain external', () => {
  const value = componentReceipt();
  const other = {
    object_path: '/Game/Sub.Sub:PersistentLevel.Other', class_path: '/Script/Engine.Actor',
    root_component_path: '', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    components: [{
      object_path: '/Game/Sub.Sub:PersistentLevel.Other.Parent', class_path: '/Script/Engine.SceneComponent',
      registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: {
        translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      } },
    }],
  };
  value.world.levels[1].actors.push(other);
  root(value).scene.attach_parent_path = other.components[0].object_path;
  root(value).scene.attach_socket_name = 'Grip';
  assert.equal(root(parseWith(value, request())).scene.attach_parent_path, '/Game/Sub.Sub:PersistentLevel.Other.Parent');
  root(value).scene.attach_parent_path = '/Game/External.External:PersistentLevel.Parent.Mesh';
  const scene = root(parseWith(value, request())).scene;
  assert.equal(scene.attach_parent_path, '/Game/External.External:PersistentLevel.Parent.Mesh');
  assert.equal(scene.attach_socket_name, 'Grip');
});

test('world component cache is preserved without quaternion normalization or attachment recomputation', () => {
  const value = componentReceipt();
  const child = structuredClone(root(value));
  child.object_path = '/Game/Map.Map:PersistentLevel.Actor.Child';
  child.scene.attach_parent_path = root(value).object_path;
  child.scene.cached_world_transform = { translation: [-99, 0, 12], rotation: [0, 0, 0, 2], scale: [-1, 0, 3] };
  firstActor(value).components.push(child);
  const parsed = parseWith(value, request());
  assert.deepEqual(firstActor(parsed).components[2].scene, {
    attach_parent_path: '/Game/Map.Map:PersistentLevel.Actor.Root', attach_socket_name: '',
    cached_world_transform: { translation: [-99, 0, 12], rotation: [0, 0, 0, 2], scale: [-1, 0, 3] },
  });
});

test('world extension allows empty worlds and component arrays without inventing legacy data', () => {
  const value = componentReceipt();
  firstActor(value).root_component_path = '';
  firstActor(value).components = [];
  assert.deepEqual(firstActor(parseWith(value, request())).components, []);
  value.world.levels = [];
  const parsed = parseWith(value, request());
  assert.deepEqual(parsed.world.levels, []);
  assert.deepEqual(parsed.capabilities, ['editor_world_v1', 'editor_world_components_v1']);
  assert.equal('components' in firstActor(parseWith(receipt(), request())), false);
});

for (const [label, mutate] of [
  ['components without capability', (r) => { r.capabilities.pop(); }],
  ['missing components with capability', (r) => { delete firstActor(r).components; }],
  ['null components', (r) => { firstActor(r).components = null; }],
  ['null component', (r) => { firstActor(r).components.push(null); }],
  ['missing object path', (r) => { delete root(r).object_path; }],
  ['blank class', (r) => { root(r).class_path = ' '; }],
  ['missing registered', (r) => { delete root(r).registered; }],
  ['nonboolean registered', (r) => { root(r).registered = 0; }],
  ['missing scene', (r) => { delete root(r).scene; }],
  ['array scene', (r) => { root(r).scene = []; }],
  ['missing parent', (r) => { delete root(r).scene.attach_parent_path; }],
  ['blank parent', (r) => { root(r).scene.attach_parent_path = ' '; }],
  ['null parent', (r) => { root(r).scene.attach_parent_path = null; }],
  ['missing socket', (r) => { delete root(r).scene.attach_socket_name; }],
  ['world as parent', (r) => { root(r).scene.attach_parent_path = r.world.object_path; }],
  ['component world collision', (r) => { root(r).object_path = r.world.object_path; firstActor(r).root_component_path = r.world.object_path; }],
  ['null socket', (r) => { root(r).scene.attach_socket_name = null; }],
  ['missing cache', (r) => { delete root(r).scene.cached_world_transform; }],
  ['null cache', (r) => { root(r).scene.cached_world_transform = null; }],
  ['duplicate component', (r) => { firstActor(r).components.push(structuredClone(root(r))); }],
  ['duplicate actor', (r) => { r.world.levels[1].actors.push(structuredClone(firstActor(r))); }],
  ['duplicate component across actors', (r) => {
    r.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other',
      root_component_path: '', components: [structuredClone(root(r))] });
  }],
  ['partial actor extension', (r) => {
    r.world.levels[1].actors.push({ ...actor(), object_path: '/Game/Sub.Sub:PersistentLevel.Other' });
  }],
  ['duplicate level', (r) => { r.world.levels[1].object_path = r.world.levels[0].object_path; }],
  ['component actor collision', (r) => { firstActor(r).components[1].object_path = firstActor(r).object_path; }],
  ['component level collision', (r) => { firstActor(r).components[1].object_path = r.world.levels[1].object_path; }],
  ['missing root component', (r) => { firstActor(r).root_component_path += 'Absent'; }],
  ['non-scene root', (r) => { firstActor(r).root_component_path = firstActor(r).components[1].object_path; }],
  ['root owned by another actor', (r) => {
    const other = { ...actor(), object_path: '/Game/Map.Map:PersistentLevel.Other', components: [] };
    r.world.levels[0].actors.push(other);
  }],
  ['non-scene parent', (r) => { root(r).scene.attach_parent_path = firstActor(r).components[1].object_path; }],
  ['actor as parent', (r) => { root(r).scene.attach_parent_path = firstActor(r).object_path; }],
  ['level as parent', (r) => { root(r).scene.attach_parent_path = r.world.levels[1].object_path; }],
  ['previous build', (r) => { r.build_id = 'UE427EditorBridge-0.10.0-edit-v6'; }],
  ...['translation', 'rotation', 'scale'].flatMap((key) => [
    [`missing cached ${key}`, (r) => { delete root(r).scene.cached_world_transform[key]; }],
    [`short cached ${key}`, (r) => { root(r).scene.cached_world_transform[key].pop(); }],
    [`long cached ${key}`, (r) => { root(r).scene.cached_world_transform[key].push(1); }],
    [`string cached ${key}`, (r) => { root(r).scene.cached_world_transform[key][0] = '1'; }],
    [`nonfinite cached ${key}`, (r) => { root(r).scene.cached_world_transform[key][0] = Infinity; }],
    [`root mismatched ${key}`, (r) => { root(r).scene.cached_world_transform[key][0] += 1; }],
  ]),
]) test(`world component extension rejects ${label}`, () => {
  const value = componentReceipt();
  mutate(value);
  assert.throws(() => parseWith(value, request()), /World receipt/);
});

test('stored whitespace socket name survives parsing unchanged', () => {
  const value = componentReceipt();
  root(value).scene.attach_socket_name = ' ';
  assert.equal(root(parseWith(value, request())).scene.attach_socket_name, ' ');
});

test('legacy world shape still rejects the previous build', () => {
  const value = receipt();
  value.build_id = 'UE427EditorBridge-0.10.0-edit-v6';
  assert.throws(() => parseWith(value, request()), /World receipt/);
});

for (const [label, mutate] of [
  ['world array', (r) => { r.world = []; }],
  ['missing world path', (r) => { delete r.world.object_path; }],
  ['different package', (r) => { r.world.package_name = '/Game/Other'; }],
  ['missing levels', (r) => { delete r.world.levels; }],
  ['null level', (r) => { r.world.levels = [null]; }],
  ['missing level package', (r) => { delete r.world.levels[0].package_name; }],
  ['missing actors', (r) => { delete r.world.levels[0].actors; }],
  ['null actor', (r) => { r.world.levels[0].actors = [null]; }],
  ['missing actor class', (r) => { delete r.world.levels[0].actors[0].class_path; }],
  ['missing root path', (r) => { delete r.world.levels[0].actors[0].root_component_path; }],
  ['null root path', (r) => { r.world.levels[0].actors[0].root_component_path = null; }],
  ['blank root path', (r) => { r.world.levels[0].actors[0].root_component_path = ' '; }],
  ['missing capability', (r) => { r.capabilities = []; }],
  ['old build', (r) => { r.build_id = 'old'; }],
  ['wrong report version', (r) => { r.report_version = 'ue427-registry-report-v1'; }],
  ['wrong view', (r) => { r.view = 'registry'; }],
  ['empty scope', (r) => { r.scope = ''; }],
  ['empty limitations', (r) => { r.limitations = []; }],
  ['incomplete scope', (r) => { r.complete_for_scope = false; }],
  ...['load_if_needed', 'was_loaded', 'loaded_by_request', 'graphs', 'widgets', 'defaults', 'data', 'material'].map((key) =>
    [`forbidden ${key}`, (r) => { r[key] = false; }]),
  ...['translation', 'rotation', 'scale'].flatMap((key) => [
    [`short ${key}`, (r) => { r.world.levels[0].actors[0][key].pop(); }],
    [`long ${key}`, (r) => { r.world.levels[0].actors[0][key].push(1); }],
    [`string ${key}`, (r) => { r.world.levels[0].actors[0][key][0] = '1'; }],
    [`nonfinite ${key}`, (r) => { r.world.levels[0].actors[0][key][0] = Infinity; }],
  ]),
]) test(`world rejects ${label}`, () => {
  const value = receipt();
  mutate(value);
  assert.throws(() => parseWith(value, request()), /World receipt/);
});
