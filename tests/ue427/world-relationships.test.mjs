import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWorldRelationships } from '../../tools/ue427/src/reading/recipes/offline/world-relationships.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const component = (object_path, parent = '', socket = '') => ({ object_path, class_path: '/Script/Engine.SceneComponent', registered: true, scene: { attach_parent_path: parent, attach_socket_name: socket, cached_world_transform: transform } });
const actor = (object_path, owner_actor_path, components = []) => ({ object_path, class_path: '/Script/Engine.Actor', root_component_path: '', ...transform, owner_actor_path, components });
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'r', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_actor_owner_v1'], complete_for_scope: true, limitations: ['snapshot'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [
  { object_path: 'level1', package_name: '/Game/Map', actors: [actor('A', 'B', [component('a', 'b', 'Sock é')]), actor('B', null, [component('b')])] },
  { object_path: 'level2', package_name: '/Game/Sub', actors: [actor('C', 'outside', [component('c', 'outside'), { object_path: 'logic', class_path: '/Script/Engine.ActorComponent', registered: true, scene: null }])] },
] } });
const run = (r = fixture(), options = {}) => indexWorldRelationships({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', receipt: JSON.stringify(r), maxInputBytes: 100000, maxActors: 100, maxComponents: 100, ...options });

test('forward and cross-level owner and cross-actor attachment remain separate and preserve order and socket', () => {
  const r = fixture(); r.world.levels[0].actors[0].owner_actor_path = 'C';
  const result = run(r);
  assert.deepEqual(result.owners.entries.map(x => [x.path, x.target_path, x.status]), [['A', 'C', 'resolved'], ['B', null, 'no_owner'], ['C', 'outside', 'external_unresolved']]);
  assert.deepEqual(result.attachments.entries.map(x => [x.path, x.actor_path, x.level_path, x.target_path, x.socket_name, x.status]), [['a', 'A', 'level1', 'b', 'Sock é', 'resolved'], ['b', 'B', 'level1', null, '', 'no_parent'], ['c', 'C', 'level2', 'outside', '', 'external_unresolved'], ['logic', 'C', 'level2', null, null, 'non_scene']]);
  assert.equal(result.owners.coverage, 'unknown'); assert.equal(result.attachments.coverage, 'unknown');
});

test('cycles, null terminals, duplicates, type conflicts and externally unresolved paths are distinct', () => {
  const r = fixture(); const [a, b] = r.world.levels[0].actors;
  b.owner_actor_path = 'A'; b.components[0].scene.attach_parent_path = 'a';
  let result = run(r);
  assert.deepEqual(result.owners.cycles, [['A', 'B']]); assert.deepEqual(result.attachments.cycles, [['a', 'b']]);
  a.owner_actor_path = 'a';
  result = run(r); assert.equal(result.owners.entries[0].status, 'target_type_conflict');
  a.components[0].scene.attach_parent_path = 'logic';
  assert.throws(() => run(r)); // The receipt protocol rejects known non-scene parents.
  a.components[0].scene.attach_parent_path = '';
  r.world.levels[1].actors.push(structuredClone(b));
  assert.throws(() => run(r)); // The receipt protocol rejects duplicate object paths.
});

test('capabilities and incomplete scope prevent negative conclusions', () => {
  const r = fixture(); r.capabilities = ['editor_world_v1'];
  for (const level of r.world.levels) for (const a of level.actors) { delete a.owner_actor_path; delete a.components; }
  const result = run(r); assert.equal(result.owners.entries[0].status, 'capability_missing'); assert.equal(result.owners.coverage, 'unknown'); assert.equal(result.attachments.coverage, 'unknown');
  const incomplete = fixture(); incomplete.complete_for_scope = false;
  assert.ok(run(incomplete).owners.reasons.includes('receipt_incomplete'));
});

test('rejects colliding world, level and actor paths without component capability', () => {
  const legacy = () => {
    const r = fixture();
    r.capabilities = ['editor_world_v1', 'editor_world_actor_owner_v1'];
    for (const level of r.world.levels) for (const a of level.actors) delete a.components;
    return r;
  };
  for (const mutate of [
    r => { r.world.levels[0].actors[0].object_path = 'level1'; r.world.levels[0].actors[0].owner_actor_path = 'level1'; },
    r => { r.world.levels[1].object_path = 'level1'; },
    r => { r.world.levels[1].actors[0].object_path = 'A'; },
    r => { r.world.levels[0].actors[0].object_path = r.world.object_path; },
    r => { r.world.levels[0].object_path = r.world.object_path; },
  ]) { const r = legacy(); mutate(r); assert.throws(() => run(r), TypeError); }
  const valid = legacy(); valid.world.levels[0].actors[0].owner_actor_path = 'A';
  assert.deepEqual(run(valid).owners.cycles, [['A']]);
  assert.deepEqual(run(valid).owners.cycles, [['A']]);
});

test('budgets preserve unknown coverage, bound output and count UTF-8 input', () => {
  const r = fixture(); const json = JSON.stringify(r), bytes = Buffer.byteLength(json, 'utf8');
  assert.throws(() => run(r, { maxInputBytes: bytes - 1 }), RangeError);
  const cut = run(r, { maxInputBytes: bytes, maxActors: 1, maxComponents: 1 });
  assert.equal(cut.input_bytes, bytes); assert.equal(cut.owners.entries.length, 1); assert.equal(cut.attachments.entries.length, 1);
  assert.equal(cut.owners.entries[0].status, 'resolved'); assert.equal(cut.owners.coverage, 'unknown'); assert.deepEqual(cut.owners.cycles, []);
  assert.equal(cut.attachments.coverage, 'unknown'); assert.throws(() => run(r, { maxActors: -1 }), TypeError);
});

test('validates current build, identity and receipt protocol', () => {
  assert.throws(() => run(fixture(), { build: 'old' }), TypeError);
  assert.throws(() => run(fixture(), { asset: '/Game/Other' }), TypeError);
  const r = fixture(); delete r.world.levels[0].actors[0].owner_actor_path;
  assert.throws(() => run(r));
});
