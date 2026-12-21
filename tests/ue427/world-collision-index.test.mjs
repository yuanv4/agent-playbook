import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWorldCollision } from '../../tools/ue427/src/reading/recipes/offline/world-collision-index.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const names = ['primitive_collision_enabled', 'primitive_collision_object_type', 'primitive_collision_responses', 'primitive_notify_rigid_body_collision', 'primitive_body_physics'];
const caps = ['world_primitive_collision_v1', 'world_primitive_object_type_v1', 'world_primitive_responses_v1', 'world_primitive_notify_collision_v1', 'world_primitive_body_physics_v1'];
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'req-é', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'world_actor_collision_flag_v1', ...caps], complete_for_scope: true, limitations: ['producer limitation'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, actor_enable_collision: false, components: [
  { object_path: 'primitive', class_path: 'Primitive', registered: false, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform }, primitive_collision_enabled: 'query_and_physics', primitive_collision_object_type: 255, primitive_collision_responses: Array.from({ length: 32 }, (_, i) => i === 31 ? 255 : i % 3), primitive_notify_rigid_body_collision: false, primitive_body_physics: { simulate_physics: false, enable_gravity: true, use_ccd: false } },
  { object_path: 'logic', class_path: 'ActorComponent', registered: true, scene: null, ...Object.fromEntries(names.map(name => [name, null])) },
] }] }] } });
const run = (r = fixture(), options = {}) => indexWorldCollision({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', receipt: JSON.stringify(r), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, ...options });

test('preserves raw false flags, unrecognized bytes, order and provenance without combining actor and component configuration', () => {
  const result = run(); const actor = result.actors[0]; const [primitive, logic] = actor.components;
  assert.deepEqual(actor.actor_enable_collision, { status: 'reported', value: false });
  assert.equal(actor.level_path, 'level'); assert.equal(primitive.kind, 'primitive');
  assert.deepEqual(primitive.primitive_collision_enabled, { status: 'reported', value: 'query_and_physics' });
  assert.equal(primitive.primitive_collision_object_type.value, 255);
  assert.deepEqual(primitive.primitive_collision_responses.value, Array.from({ length: 32 }, (_, i) => i === 31 ? 255 : i % 3));
  assert.deepEqual(primitive.primitive_notify_rigid_body_collision, { status: 'reported', value: false });
  assert.deepEqual(primitive.primitive_body_physics.value, { simulate_physics: false, enable_gravity: true, use_ccd: false });
  assert.equal(logic.kind, 'non_primitive'); assert.equal(logic.primitive_collision_enabled.status, 'non_primitive');
  assert.equal(result.provenance.request_id, 'req-é'); assert.deepEqual(result.provenance.limitations, ['producer limitation']);
  assert.equal(result.coverage, 'unknown'); assert.ok(result.reasons.includes('non_atomic_scope'));
});

test('distinguishes missing capabilities, unknown component kind and non-primitive evidence', () => {
  const r = fixture(); r.capabilities = ['editor_world_v1', 'editor_world_components_v1'];
  const a = r.world.levels[0].actors[0]; delete a.actor_enable_collision;
  for (const c of a.components) for (const name of names) delete c[name];
  const result = run(r); const [scene, logic] = result.actors[0].components;
  assert.equal(result.actors[0].actor_enable_collision.status, 'capability_missing');
  assert.equal(scene.kind, 'unknown'); assert.equal(logic.kind, 'non_primitive');
  assert.equal(logic.primitive_collision_enabled.status, 'capability_missing');
  r.capabilities = ['editor_world_v1']; delete a.components;
  const noComponents = run(r); assert.equal(noComponents.actors[0].components, null); assert.ok(noComponents.reasons.includes('components_capability_missing'));
});

test('truncation and incompleteness remain unknown; byte and entry budgets are enforced', () => {
  const r = fixture(); r.complete_for_scope = false;
  const bytes = Buffer.byteLength(JSON.stringify(r));
  assert.throws(() => run(r, { maxInputBytes: bytes - 1 }), RangeError);
  const cut = run(r, { maxInputBytes: bytes, maxComponents: 1 });
  assert.equal(cut.input_bytes, bytes); assert.equal(cut.actors[0].components.length, 1); assert.equal(cut.truncated, true);
  assert.ok(cut.reasons.includes('receipt_incomplete')); assert.ok(cut.reasons.includes('budget_components'));
  const none = run(r, { maxActors: 0 }); assert.deepEqual(none.actors, []); assert.ok(none.reasons.includes('budget_actors')); assert.ok(!none.reasons.includes('budget_components'));
  const second = structuredClone(r.world.levels[0].actors[0]); second.object_path = 'actor2'; second.components[0].object_path = 'primitive2'; second.components[1].object_path = 'logic2'; r.world.levels[0].actors.push(second);
  const firstOnly = run(r, { maxActors: 1, maxComponents: 2 }); assert.ok(firstOnly.reasons.includes('budget_actors')); assert.ok(!firstOnly.reasons.includes('budget_components'));
  const bothCut = run(r, { maxActors: 1, maxComponents: 1 }); assert.ok(bothCut.reasons.includes('budget_actors')); assert.ok(bothCut.reasons.includes('budget_components'));
  assert.throws(() => run(r, { maxComponents: -1 }), TypeError);
});

test('rejects wrong identity, malformed protocol and duplicate paths', () => {
  assert.throws(() => run(fixture(), { build: 'old' }), TypeError);
  assert.throws(() => run(fixture(), { session: 'other' }), TypeError);
  for (const mutate of [
    r => { r.world.levels[0].actors[0].components[0].primitive_collision_responses.pop(); },
    r => { r.world.levels[0].actors[0].components[0].primitive_notify_rigid_body_collision = 0; },
    r => { delete r.world.levels[0].actors[0].actor_enable_collision; },
    r => { r.world.levels[0].actors[0].components[1].object_path = 'primitive'; },
    r => { r.world.levels[0].actors[0].components[1].object_path = 'PRIMITIVE'; },
    r => { r.world.levels[0].actors[0].object_path = 'LEVEL'; },
    r => { r.scope = 'other'; },
  ]) { const r = fixture(); mutate(r); assert.throws(() => run(r)); }
});
