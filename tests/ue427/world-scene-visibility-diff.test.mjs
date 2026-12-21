import test from 'node:test';
import assert from 'node:assert/strict';
import { diffWorldSceneVisibility } from '../../tools/ue427/src/reading/recipes/offline/world-scene-visibility-diff.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../tools/ue427/src/offline-trust.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const capability = 'editor_world_scene_visibility_v1';
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', capability], complete_for_scope: true, limitations: ['producer limitation'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'SceneComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform, visible_flag: true, hidden_in_game: false } }] }] }] } });
const actor = r => r.world.levels[0].actors[0];
const component = r => actor(r).components[0];
const run = (a, b, opts = {}) => diffWorldSceneVisibility({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, maxChanges: 100, ...opts });

test('compares both raw flags, with unknown coverage and explicit limitations', () => {
  const a = fixture(), b = structuredClone(a); component(b).scene.visible_flag = false; component(b).scene.hidden_in_game = true;
  assert.deepEqual(run(a, a).changes, []);
  const result = run(a, b);
  assert.deepEqual(result.changes.map(c => [c.field, c.status, c.before, c.after]), [['scene.visible_flag', 'reported_to_reported', true, false], ['scene.hidden_in_game', 'reported_to_reported', false, true]]);
  assert.deepEqual(run(b, a).changes.map(c => [c.before, c.after]), [[false, true], [true, false]]);
  assert.equal(result.coverage, 'unknown'); assert.ok(result.limitations.includes(OFFLINE_TRUST_LIMITATION));
  for (const phrase of ['not effective visibility', 'native state', 'temporal order', 'independent sampling', 'causality', 'rebuilt objects', 'empty output does not prove no change']) assert.ok(result.limitations.join(' ').includes(phrase), phrase);
});

test('missing capabilities, non-scene, one-sided candidates and class conflicts remain unknown', () => {
  const a = fixture(), missing = structuredClone(a); missing.capabilities = missing.capabilities.filter(c => c !== capability); delete component(missing).scene.visible_flag; delete component(missing).scene.hidden_in_game;
  assert.ok(run(a, missing).changes.every(c => c.status === 'unknown' && c.after_status === 'capability_missing'));
  assert.ok(run(a, missing).reasons.includes(`capability_missing:${capability}`));
  const non = structuredClone(a); component(non).scene = null;
  for (const [l, r] of [[a, non], [non, non]]) assert.ok(run(l, r).changes.every(c => c.status === 'unknown' && c.after_status === 'non_scene'));
  const missingComponents = structuredClone(a); missingComponents.capabilities = ['editor_world_v1']; delete actor(missingComponents).components;
  assert.ok(run(a, missingComponents).changes.some(c => c.reason === 'components_capability_missing'));
  const absent = structuredClone(a); actor(absent).components = [];
  for (const [l, r] of [[a, absent], [absent, a]]) assert.equal(run(l, r).changes[0].reason, 'entity_not_reported_on_both_sides');
  const noActor = structuredClone(a); noActor.world.levels[0].actors = []; assert.equal(run(a, noActor).changes[0].reason, 'entity_not_reported_on_both_sides');
  const cls = structuredClone(a); component(cls).class_path = 'Other'; assert.equal(run(a, cls).changes[0].reason, 'component_class_conflict');
  const ac = structuredClone(a); actor(ac).class_path = 'Other'; assert.equal(run(a, ac).changes[0].reason, 'actor_class_conflict');
  const empty = structuredClone(missingComponents); empty.world.levels = []; const result = run(empty, empty);
  assert.ok(result.reasons.includes('components_capability_missing')); assert.ok(result.reasons.includes(`capability_missing:${capability}`));
});

test('full identity scan suppresses changes for conflicts beyond budgets', () => {
  const a = fixture(), b = structuredClone(a); component(b).scene.visible_flag = false;
  const duplicate = structuredClone(actor(b)); duplicate.object_path = 'Actor'; duplicate.components[0].object_path = 'other-component'; b.world.levels[0].actors.push(duplicate);
  let result = run(a, b, { maxActors: 1 }); assert.ok(result.reasons.includes('casefold_path_conflict')); assert.ok(result.reasons.includes('budget_actors')); assert.ok(result.changes.every(c => c.status === 'unknown'));
  const c = structuredClone(a); component(c).scene.visible_flag = false; const extra = structuredClone(component(c)); extra.object_path = 'Component'; actor(c).components.push(extra);
  result = run(a, c, { maxComponents: 1 }); assert.ok(result.reasons.includes('casefold_path_conflict')); assert.ok(result.reasons.includes('budget_components')); assert.ok(result.changes.every(x => x.status === 'unknown'));
  const crossCase = structuredClone(a); component(crossCase).object_path = 'Component';
  result = run(a, crossCase); assert.ok(result.reasons.includes('casefold_path_conflict')); assert.ok(result.changes.every(x => x.status === 'unknown'));
  const unicode = structuredClone(a); const hidden = structuredClone(actor(unicode)); hidden.object_path = 'other'; hidden.class_path = 'Actör'; hidden.components[0].object_path = 'else'; unicode.world.levels[0].actors.push(hidden);
  const level = structuredClone(a); level.world.levels[0].package_name = '/Game/Other';
  const world = structuredClone(a); world.world.object_path = '/Game/Map.Other';
  for (const [r, reason] of [[unicode, 'non_ascii_identity'], [level, 'level_package_conflict'], [world, 'world_identity_conflict']]) for (const [l, right] of [[a, r], [r, a]]) {
    const compared = run(l, right, { maxActors: 1 }); assert.ok(compared.reasons.includes(reason)); assert.ok(compared.changes.some(x => x.reason === reason && x.status === 'unknown')); assert.ok(compared.changes.every(x => x.status === 'unknown'));
  }
});

test('cross-receipt class and package case aliases are detected beyond budgets', () => {
  const a = fixture();
  const second = structuredClone(actor(a)); second.object_path = 'second-actor'; second.class_path = 'SecondActor'; second.components[0].object_path = 'second-component'; second.components[0].class_path = 'SecondComponent'; actor(a).components.push({ ...structuredClone(component(a)), object_path: 'extra-component', class_path: 'ExtraComponent' }); a.world.levels[0].actors.push(second);
  const extraLevel = { object_path: 'extra-level', package_name: '/Game/Extra', actors: [] }; a.world.levels.push(extraLevel);
  const normal = structuredClone(a); component(normal).scene.visible_flag = false;
  assert.ok(run(a, normal, { maxActors: 1, maxComponents: 1 }).changes.some(c => c.status === 'reported_to_reported'));
  for (const [mutate, reason] of [
    [r => { r.world.levels[0].actors[1].class_path = 'secondactor'; }, 'casefold_class_path_conflict'],
    [r => { actor(r).components[1].class_path = 'extracomponent'; }, 'casefold_class_path_conflict'],
    [r => { r.world.levels[1].package_name = '/game/extra'; }, 'casefold_package_name_conflict'],
  ]) {
    const changed = structuredClone(normal); mutate(changed);
    for (const [left, right] of [[a, changed], [changed, a]]) {
      const result = run(left, right, { maxActors: 1, maxComponents: 1 });
      assert.ok(result.reasons.includes(reason)); assert.ok(result.changes.some(c => c.reason === reason && c.status === 'unknown')); assert.ok(result.changes.every(c => c.status === 'unknown'));
    }
  }
});

test('strict receipt identity, structure and supported matching builds', () => {
  const a = fixture();
  for (const [key, value] of [['project', 'other'], ['session', 'other'], ['asset', '/Game/Other'], ['status', 'error'], ['view', 'full'], ['scope', 'other']]) { const b = structuredClone(a); b[key] = value; assert.throws(() => run(a, b)); }
  const bad = structuredClone(a); component(bad).scene.visible_flag = 1; assert.throws(() => run(a, bad));
  const absent = structuredClone(a); delete component(absent).scene.hidden_in_game; assert.throws(() => run(a, absent));
  const historical = structuredClone(a); historical.build_id = HISTORICAL_BUILD_ID;
  assert.doesNotThrow(() => run(historical, historical, { build: HISTORICAL_BUILD_ID }));
  assert.throws(() => run(a, historical)); assert.throws(() => run(historical, a, { build: HISTORICAL_BUILD_ID }));
});

test('byte, actor, component and output budgets signal incomplete coverage', () => {
  const a = fixture(), b = structuredClone(a); component(b).scene.visible_flag = false; component(b).scene.hidden_in_game = true;
  const bytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(JSON.stringify(b));
  assert.equal(run(a, b, { maxInputBytes: bytes }).input_bytes, bytes); assert.throws(() => run(a, b, { maxInputBytes: bytes - 1 }), RangeError);
  for (const [key, reason] of [['maxActors', 'budget_actors'], ['maxComponents', 'budget_components'], ['maxChanges', 'budget_changes']]) { const result = run(a, b, { [key]: 0 }); assert.equal(result.coverage, 'unknown'); assert.equal(result.truncated, true); assert.ok(result.reasons.includes(reason)); }
  const actorLimited = run(a, b, { maxActors: 0, maxComponents: 100 });
  assert.ok(actorLimited.reasons.includes('budget_actors')); assert.ok(actorLimited.reasons.includes('budget_components'));
  assert.ok(actorLimited.limitations.some(s => s.includes('excluded by either the actor or component budget') && s.includes('does not necessarily mean the component quota was exhausted')));
  const limited = run(a, b, { maxChanges: 1 }); assert.equal(limited.changes[0].field, 'scene.visible_flag'); assert.ok(limited.reasons.includes('budget_changes'));
  b.complete_for_scope = false; assert.ok(run(a, b).reasons.includes('receipt_incomplete'));
  assert.throws(() => run(a, b, { maxChanges: undefined }), TypeError);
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