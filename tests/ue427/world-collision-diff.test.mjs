import test from 'node:test';
import assert from 'node:assert/strict';
import { diffWorldCollision } from '../../tools/ue427/src/reading/recipes/offline/world-collision-diff.mjs';
import * as collisionIndex from '../../tools/ue427/src/reading/recipes/offline/world-collision-index.mjs';
import { getWorldCollisionIdentities } from '../../tools/ue427/src/reading/recipes/offline/world-collision-identities-internal.mjs';
const { indexWorldCollision } = collisionIndex;
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const fields = ['primitive_collision_enabled', 'primitive_collision_object_type', 'primitive_collision_responses', 'primitive_notify_rigid_body_collision', 'primitive_body_physics'];
const fixture = () => ({ schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'world_actor_collision_flag_v1', 'world_primitive_collision_v1', 'world_primitive_object_type_v1', 'world_primitive_responses_v1', 'world_primitive_notify_collision_v1', 'world_primitive_body_physics_v1'], complete_for_scope: true, limitations: ['producer limitation'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, actor_enable_collision: false, components: [{ object_path: 'component', class_path: 'Primitive', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform }, primitive_collision_enabled: 'query_and_physics', primitive_collision_object_type: 255, primitive_collision_responses: Array(32).fill(0), primitive_notify_rigid_body_collision: false, primitive_body_physics: { simulate_physics: false, enable_gravity: true, use_ccd: false } }] }] }] } });
const actor = r => r.world.levels[0].actors[0];
const component = r => actor(r).components[0];
const run = (a, b, options = {}) => diffWorldCollision({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxActors: 10, maxComponents: 10, maxChanges: 100, ...options });

test('reports only raw changed fields and response indexes in both directions', () => {
  const a = fixture(), b = structuredClone(a);
  actor(b).actor_enable_collision = true;
  component(b).primitive_collision_object_type = 3;
  component(b).primitive_collision_responses[31] = 255;
  component(b).primitive_body_physics.enable_gravity = false;
  const changes = run(a, b).changes;
  assert.deepEqual(changes.map(({ field, response_index, before, after }) => [field, response_index, before, after]), [
    ['actor_enable_collision', undefined, false, true], ['primitive_collision_object_type', undefined, 255, 3], ['primitive_collision_responses', 31, 0, 255], ['primitive_body_physics.enable_gravity', undefined, true, false],
  ]);
  assert.deepEqual(run(b, a).changes.map(({ before, after }) => [before, after]), [[true, false], [3, 255], [255, 0], [false, true]]);
  assert.deepEqual(run(a, a).changes, []);
  assert.ok(run(a, b).limitations.some(s => s.includes('ABA')));
});

test('limitations describe labels, raw values, identity scanning and budget ordering', () => {
  const limitations = run(fixture(), fixture()).limitations.join(' ');
  for (const expected of ['caller-provided labels', 'chronological order', 'independent sampling', 'raw configuration', 'not effective', 'beyond actor and component budgets', 'case-fold path conflicts throw TypeError', 'non-ASCII identities suppress', 'Receipt order affects output order', 'does not prove absence of changes']) {
    assert.ok(limitations.includes(expected), expected);
  }
});

test('candidate identity includes raw level package and treats aliases conservatively', () => {
  const a = fixture(), b = structuredClone(a);
  actor(b).actor_enable_collision = true;
  const indexed = indexWorldCollision({ project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', receipt: JSON.stringify(a), maxInputBytes: 100000, maxActors: 10, maxComponents: 10 });
  assert.equal(indexed.actors[0].level_package_name, '/Game/Map');
  assert.equal(run(a, b).changes[0].status, 'reported_to_reported');
  b.world.levels[0].package_name = '/Game/Other';
  for (const [x, y] of [[a, b], [b, a]]) {
    const result = run(x, y);
    assert.ok(result.changes.some(c => c.status === 'unknown'));
    assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
  }
  b.world.levels[0].package_name = '/game/map';
  assert.ok(run(a, b).changes.every(c => c.status === 'unknown'));
  b.world.levels[0].package_name = '/Game/Map';
  actor(b).object_path = 'Actor';
  assert.ok(run(a, b).changes.every(c => c.status === 'unknown'));
});

test('index JSON excludes identities beyond actor budget and private maps resist caller mutation', () => {
  const receipt = fixture(); actor(receipt).object_path = 'hidden_actor_path'; component(receipt).object_path = 'hidden_component_path';
  const options = { project: 'P', session: 'S', build: BUILD_ID, asset: '/Game/Map', receipt: JSON.stringify(receipt), maxInputBytes: 100000, maxActors: 0, maxComponents: 0 };
  const result = indexWorldCollision(options), other = indexWorldCollision(options);
  const json = JSON.stringify(result);
  assert.ok(!json.includes('hidden_actor_path')); assert.ok(!json.includes('hidden_component_path'));
  assert.ok(!Object.hasOwn(result, 'identity_map'));
  assert.ok(!Object.hasOwn(collisionIndex, 'getWorldCollisionIdentities'));
  assert.ok(result.limitations.some(s => s.includes('prescanning') && s.includes('memory not bounded')));
  const identities = getWorldCollisionIdentities(result);
  identities.object_path.length = 0;
  result.identity_map = {};
  assert.ok(getWorldCollisionIdentities(result).object_path.some(([key]) => key === 'hidden_actor_path'));
  assert.ok(getWorldCollisionIdentities(other).object_path.some(([key]) => key === 'hidden_actor_path'));
  assert.throws(() => getWorldCollisionIdentities({ ...result }), TypeError);
});

test('cross-receipt case aliases suppress other differences, including beyond budgets', () => {
  const a = fixture(), b = structuredClone(a);
  const extra = structuredClone(component(a)); extra.object_path = 'second';
  actor(a).components.push(extra); actor(b).components.push(structuredClone(extra));
  component(b).primitive_collision_object_type = 3;
  assert.ok(run(a, b).changes.some(c => c.status === 'reported_to_reported'));
  actor(b).components[1].object_path = 'Second';
  for (const [x, y] of [[a, b], [b, a]]) for (const options of [{}, { maxComponents: 1 }, { maxActors: 0 }, { maxChanges: 0 }]) {
    const result = run(x, y, options);
    assert.ok(result.reasons.includes('cross_receipt_case_alias'));
    assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
    if (options.maxChanges !== 0) assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === 'cross_receipt_case_alias'));
  }
  const c = structuredClone(a); actor(c).components[1].class_path = 'primitive';
  assert.ok(run(a, c, { maxComponents: 1 }).reasons.includes('same_receipt_case_alias'));
  const d = structuredClone(a); d.world.levels[0].package_name = '/game/map';
  assert.ok(run(a, d).reasons.includes('cross_receipt_case_alias'));
});

test('same-receipt class and package aliases suppress unrelated differences even beyond budgets', () => {
  for (const kind of ['class', 'package']) {
    const a = fixture(), b = structuredClone(a);
    component(b).primitive_collision_object_type = 3;
    assert.ok(run(a, b).changes.some(c => c.status === 'reported_to_reported'));
    if (kind === 'class') {
      for (const [name, cls] of [['extra1', 'HiddenClass'], ['extra2', 'hiddenclass']]) {
        const extra = structuredClone(component(a)); extra.object_path = name; extra.class_path = cls; actor(a).components.push(extra);
      }
    } else {
      a.world.levels.push({ object_path: 'extra_level1', package_name: '/Game/Hidden', actors: [] }, { object_path: 'extra_level2', package_name: '/game/hidden', actors: [] });
    }
    for (const [x, y] of [[a, b], [b, a]]) for (const options of [{}, { maxActors: 1, maxComponents: 1 }, { maxActors: 0 }, { maxChanges: 0 }]) {
      const result = run(x, y, options);
      assert.ok(result.reasons.includes('same_receipt_case_alias'));
      assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
      if (options.maxChanges === 0) { assert.equal(result.truncated, true); assert.ok(result.reasons.includes('budget_changes')); }
      else assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === 'same_receipt_case_alias'));
    }
  }
});

test('non-ASCII identity anywhere in either receipt blocks reported comparisons even beyond budgets', () => {
  const a = fixture();
  for (const mutate of [
    r => { r.world.levels[0].package_name = '/Game/地'; },
    r => { actor(r).object_path = 'actör'; },
    r => { actor(r).class_path = 'Äctor'; },
    r => { component(r).object_path = 'componént'; },
    r => { component(r).class_path = 'Primitivé'; },
  ]) {
    const b = structuredClone(a); mutate(b); actor(b).actor_enable_collision = true;
    for (const [x, y] of [[a, b], [b, a]]) {
      const result = run(x, y);
      assert.ok(result.reasons.includes('non_ascii_identity'));
      assert.ok(result.changes.some(c => c.status === 'unknown' && c.reason === 'non_ascii_identity'));
      assert.ok(result.changes.every(c => c.status !== 'reported_to_reported'));
      assert.equal(result.coverage, 'unknown');
      assert.ok(run(x, y, { maxActors: 0 }).reasons.includes('non_ascii_identity'));
    }
  }
});

test('marks missing capabilities, non-primitive, missing candidates and type changes as unknown or not comparable', () => {
  const a = fixture(), b = structuredClone(a);
  b.capabilities = b.capabilities.filter(c => c !== 'world_primitive_object_type_v1');
  delete component(b).primitive_collision_object_type;
  assert.ok(run(a, b).changes.some(c => c.field === 'primitive_collision_object_type' && c.status === 'unknown' && c.after_status === 'capability_missing'));
  const non = structuredClone(a); component(non).scene = null; for (const f of fields) component(non)[f] = null;
  assert.ok(run(non, non).changes.some(c => c.status === 'unknown' && c.before_status === 'non_primitive'));
  assert.ok(run(a, non).changes.some(c => c.reason === 'observed_kind_conflict' && c.status === 'not_comparable'));
  assert.ok(run(non, a).changes.some(c => c.reason === 'observed_kind_conflict' && c.status === 'not_comparable'));
  const unknown = structuredClone(a);
  unknown.capabilities = ['editor_world_v1', 'editor_world_components_v1', 'world_actor_collision_flag_v1'];
  for (const f of fields) delete component(unknown)[f];
  for (const [left, right] of [[unknown, a], [a, unknown]]) {
    const result = run(left, right);
    assert.ok(result.changes.some(c => c.reason === 'component_kind_unknown' && c.status === 'unknown'));
    assert.ok(result.changes.some(c => c.field === 'primitive_collision_object_type' && c.status === 'unknown' && [c.before_status, c.after_status].includes('capability_missing')));
    assert.ok(!result.changes.some(c => c.reason === 'observed_kind_conflict'));
  }
  const cls = structuredClone(a); component(cls).class_path = 'Other';
  assert.ok(run(a, cls).changes.some(c => c.reason === 'class_changed' && c.status === 'not_comparable'));
  const missing = structuredClone(a); actor(missing).components = [];
  assert.ok(run(a, missing).changes.some(c => c.reason === 'entity_not_reported_on_both_sides' && c.status === 'unknown'));
  assert.ok(run(missing, a).changes.some(c => c.reason === 'entity_not_reported_on_both_sides'));
  const absent = structuredClone(a); absent.capabilities = ['editor_world_v1']; delete actor(absent).components; delete actor(absent).actor_enable_collision;
  assert.ok(run(a, absent).changes.some(c => c.reason === 'components_capability_missing'));
});

test('budgets and incompleteness explicitly leave coverage unknown', () => {
  const a = fixture(), b = structuredClone(a); b.complete_for_scope = false; component(b).primitive_collision_responses.fill(1);
  const limited = run(a, b, { maxChanges: 1 });
  assert.equal(limited.changes.length, 1); assert.equal(limited.coverage, 'unknown'); assert.equal(limited.truncated, true);
  assert.ok(limited.reasons.includes('budget_changes')); assert.ok(limited.reasons.includes('receipt_incomplete'));
  assert.ok(run(a, b, { maxActors: 0 }).reasons.includes('budget_actors'));
  assert.ok(run(a, b, { maxComponents: 0 }).reasons.includes('budget_components'));
  const bytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(JSON.stringify(b));
  assert.equal(run(a, b, { maxInputBytes: bytes }).input_bytes, bytes);
  assert.throws(() => run(a, b, { maxInputBytes: bytes - 1 }), RangeError);
  assert.throws(() => run(a, b, { maxChanges: undefined }), TypeError);
});

test('rejects mixed historical and live build labels on either side', () => {
  // Synthetic labels test consistency only; they cannot authenticate receipt origin.
  const historical = fixture(), live = fixture();
  historical.build_id = HISTORICAL_BUILD_ID;
  assert.notEqual(HISTORICAL_BUILD_ID, BUILD_ID);
  assert.doesNotThrow(() => run(historical, { ...live, build_id: HISTORICAL_BUILD_ID }, { build: HISTORICAL_BUILD_ID }));
  assert.doesNotThrow(() => run({ ...historical, build_id: BUILD_ID }, live, { build: BUILD_ID }));
  for (const build of [HISTORICAL_BUILD_ID, BUILD_ID]) {
    assert.throws(() => run(historical, live, { build }));
    assert.throws(() => run(live, historical, { build }));
  }
});

test('rejects malformed and mismatched receipts rather than interpreting invalid data', () => {
  const a = fixture(), b = structuredClone(a); b.session = 'other';
  assert.throws(() => run(a, b), TypeError);
  const invalid = structuredClone(a); delete component(invalid).primitive_collision_enabled;
  assert.throws(() => run(a, invalid));
  const invalidType = structuredClone(a); component(invalidType).primitive_collision_responses[0] = '1';
  assert.throws(() => run(a, invalidType));
});
