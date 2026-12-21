import test from 'node:test';
import assert from 'node:assert/strict';
import { diffWorldRelativeTransform } from '../../tools/ue427/src/reading/recipes/offline/world-relative-transform-diff.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID, WORLD_RELATIVE_TRANSFORM_CAPABILITY as cap } from '../../tools/ue427/src/contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../tools/ue427/src/offline-trust.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_scene_flags_v1', cap], complete_for_scope: true, limitations: ['producer limitation'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'SceneComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform, absolute_location: true, absolute_rotation: false, absolute_scale: true, mobility: 'movable', relative_transform: { location: [1, 2, 3], rotation: [725, -270, 33], scale: [-2, 0, 4] } } }] }] }] } });
const actor = r => r.world.levels[0].actors[0];
const component = r => actor(r).components[0];
const run = (a, b, opts = {}) => diffWorldRelativeTransform({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, maxChanges: 100, ...opts });

test('compares all nine raw finite numbers without normalization', () => {
  const a = fixture(), b = structuredClone(a);
  component(b).scene.relative_transform = { location: [-1, -2, -3], rotation: [5, 90, -33], scale: [2, 1, -4] };
  const result = run(a, b);
  assert.deepEqual(result.changes.map(c => [c.field, c.status, c.before, c.after]), [
    ['scene.relative_transform.location[0]', 'reported_to_reported', 1, -1], ['scene.relative_transform.location[1]', 'reported_to_reported', 2, -2], ['scene.relative_transform.location[2]', 'reported_to_reported', 3, -3],
    ['scene.relative_transform.rotation[0]', 'reported_to_reported', 725, 5], ['scene.relative_transform.rotation[1]', 'reported_to_reported', -270, 90], ['scene.relative_transform.rotation[2]', 'reported_to_reported', 33, -33],
    ['scene.relative_transform.scale[0]', 'reported_to_reported', -2, 2], ['scene.relative_transform.scale[1]', 'reported_to_reported', 0, 1], ['scene.relative_transform.scale[2]', 'reported_to_reported', 4, -4],
  ]);
  assert.deepEqual(run(a, a).changes, []);
  const raw = JSON.stringify(a);
  const negativeZero = raw.replace('"scale":[-2,0,4]', '"scale":[-2,-0,4]');
  assert.notEqual(raw, negativeZero); assert.deepEqual(run(a, a, { before: raw, after: negativeZero }).changes, []);
  assert.ok(result.limitations.join(' ').includes('JavaScript Numbers')); assert.ok(result.limitations.join(' ').includes('+0 and -0 compare equal'));
  assert.equal(result.coverage, 'unknown'); assert.ok(result.limitations.includes(OFFLINE_TRUST_LIMITATION));
  for (const phrase of ['parent-space', 'world displacement', 'effective state', 'Root components', 'absolute flags', 'temporal order', 'causality', 'rebuilt objects']) assert.ok(result.limitations.join(' ').includes(phrase), phrase);
});

test('distinct synthetic JSON numeric texts can parse to the same Number', () => {
  const a = fixture(), raw = JSON.stringify(a);
  const before = raw.replace('"location":[1,2,3]', '"location":[9007199254740992,2,3]');
  const after = raw.replace('"location":[1,2,3]', '"location":[9007199254740993,2,3]');
  assert.notEqual(before, after);
  assert.equal(JSON.parse(before).world.levels[0].actors[0].components[0].scene.relative_transform.location[0], JSON.parse(after).world.levels[0].actors[0].components[0].scene.relative_transform.location[0]);
  assert.deepEqual(run(a, a, { before, after }).changes, []);
});

test('missing capability, null scene and identity mismatches are unknown', () => {
  const a = fixture(), missing = structuredClone(a); missing.capabilities = missing.capabilities.filter(c => c !== cap); delete component(missing).scene.relative_transform;
  for (const [x, y] of [[a, missing], [missing, a]]) { const r = run(x, y); assert.equal(r.changes.length, 9); assert.ok(r.changes.every(c => c.status === 'unknown')); assert.ok(r.reasons.includes(`capability_missing:${cap}`)); }
  const non = structuredClone(a); component(non).scene = null;
  assert.ok(run(a, non).changes.every(c => c.status === 'unknown' && c.after_status === 'non_scene'));
  const noComponents = structuredClone(a); noComponents.capabilities = ['editor_world_v1']; delete actor(noComponents).components;
  assert.equal(run(a, noComponents).changes[0].reason, 'components_capability_missing');
  const absent = structuredClone(a); actor(absent).components = []; assert.equal(run(a, absent).changes[0].reason, 'entity_not_reported_on_both_sides');
  const cls = structuredClone(a); component(cls).class_path = 'Other'; assert.equal(run(a, cls).changes[0].reason, 'component_class_conflict');
  const ac = structuredClone(a); actor(ac).class_path = 'Other'; assert.equal(run(a, ac).changes[0].reason, 'actor_class_conflict');
});

test('identity scan includes out-of-budget aliases and suppresses comparisons', () => {
  const a = fixture(), b = structuredClone(a); component(b).scene.relative_transform.location[0] = 7;
  const duplicate = structuredClone(actor(b)); duplicate.object_path = 'Actor'; duplicate.components[0].object_path = 'other'; b.world.levels[0].actors.push(duplicate);
  const r = run(a, b, { maxActors: 1 }); assert.ok(r.reasons.includes('casefold_path_conflict')); assert.ok(r.reasons.includes('budget_actors')); assert.ok(r.changes.every(c => c.status === 'unknown'));
  const c = structuredClone(a); component(c).scene.relative_transform.rotation[0] = 0; const extra = structuredClone(component(c)); extra.object_path = 'Component'; actor(c).components.push(extra);
  const cr = run(a, c, { maxComponents: 1 }); assert.ok(cr.reasons.includes('casefold_path_conflict')); assert.ok(cr.reasons.includes('budget_components')); assert.ok(cr.changes.every(x => x.status === 'unknown'));
  const unicode = structuredClone(a); const hidden = structuredClone(actor(unicode)); hidden.object_path = 'other'; hidden.class_path = 'Actör'; hidden.components[0].object_path = 'else'; unicode.world.levels[0].actors.push(hidden);
  assert.ok(run(a, unicode, { maxActors: 1 }).reasons.includes('non_ascii_identity'));
  const level = structuredClone(a); level.world.levels[0].package_name = '/Game/Other'; assert.ok(run(a, level).reasons.includes('level_package_conflict'));
});

test('strict protocol rejects invalid shapes, missing prerequisite and mixed builds', () => {
  const a = fixture();
  for (const [key, value] of [['project', 'other'], ['session', 'other'], ['asset', '/Game/Other'], ['status', 'error'], ['view', 'full'], ['scope', 'other']]) { const b = structuredClone(a); b[key] = value; assert.throws(() => run(a, b)); }
  for (const invalid of [null, [1, 2], [1, '2', 3], [1, Infinity, 3]]) { const b = structuredClone(a); component(b).scene.relative_transform.rotation = invalid; assert.throws(() => run(a, b)); }
  const noFlags = structuredClone(a); noFlags.capabilities = noFlags.capabilities.filter(c => c !== 'editor_world_scene_flags_v1'); assert.throws(() => run(a, noFlags));
  const unadvertised = structuredClone(a); unadvertised.capabilities = unadvertised.capabilities.filter(c => c !== cap); assert.throws(() => run(a, unadvertised));
  const historical = structuredClone(a); historical.build_id = HISTORICAL_BUILD_ID; assert.doesNotThrow(() => run(historical, historical, { build: HISTORICAL_BUILD_ID })); assert.throws(() => run(a, historical)); assert.throws(() => run(historical, a, { build: HISTORICAL_BUILD_ID }));
});

test('byte, entity and output budgets signal incomplete coverage', () => {
  const a = fixture(), b = structuredClone(a); component(b).scene.relative_transform.location = [4, 5, 6];
  const bytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(JSON.stringify(b)); assert.equal(run(a, b, { maxInputBytes: bytes }).input_bytes, bytes); assert.throws(() => run(a, b, { maxInputBytes: bytes - 1 }), RangeError);
  for (const [key, reason] of [['maxActors', 'budget_actors'], ['maxComponents', 'budget_components'], ['maxChanges', 'budget_changes']]) { const r = run(a, b, { [key]: 0 }); assert.equal(r.coverage, 'unknown'); assert.equal(r.truncated, true); assert.ok(r.reasons.includes(reason)); }
  const actorOnly = run(a, b, { maxActors: 0, maxComponents: 100 }); assert.ok(actorOnly.reasons.includes('budget_actors')); assert.ok(!actorOnly.reasons.includes('budget_components'));
  const componentOnly = run(a, b, { maxActors: 10, maxComponents: 0 }); assert.ok(componentOnly.reasons.includes('budget_components')); assert.ok(!componentOnly.reasons.includes('budget_actors'));
  const both = structuredClone(a); const extra = structuredClone(actor(both)); extra.object_path = 'other-actor'; extra.components[0].object_path = 'other-component'; both.world.levels[0].actors.push(extra);
  const combined = run(both, both, { maxActors: 1, maxComponents: 0 }); assert.ok(combined.reasons.includes('budget_actors')); assert.ok(combined.reasons.includes('budget_components'));
  assert.equal(run(a, b, { maxChanges: 1 }).changes.length, 1); b.complete_for_scope = false; assert.ok(run(a, b).reasons.includes('receipt_incomplete')); assert.throws(() => run(a, b, { maxChanges: undefined }), TypeError);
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