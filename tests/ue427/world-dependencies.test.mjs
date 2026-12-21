import test from 'node:test';
import assert from 'node:assert/strict';
import { joinWorldDirectDependencies } from '../../tools/ue427/src/reading/recipes/offline/world-dependencies.mjs';
import { BUNDLED_BUILD_ID } from '../../tools/ue427/src/bridge-compatibility.js';

const base = { schema: 'ue427-editor-receipt-v1', request_id: 'r', status: 'ok', project: 'P', session: 'S', build_id: BUNDLED_BUILD_ID, complete_for_scope: true, limitations: ['snapshot'] };
const edge = (package_name, flags) => ({ package_name, flags, hard: !!(flags & 1), game: !!(flags & 2), build: !!(flags & 4) });
const registry = (asset = '/Game/Mesh', detailed = true) => ({ ...base, asset, view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1', ...(detailed ? ['asset_registry_package_edges_v1'] : [])], registry: { is_loading_assets: false, dependencies_available: true, dependencies: ['/Game/Material'], ...(detailed ? { dependency_edges: [edge('/Game/Material', 1), edge('/Game/Material', 2)], referencer_edges: [] } : {}), referencers_available: true, referencers: [], assets: [{ package_name: asset, package_path: '/Game', asset_name: 'Mesh', asset_class: 'StaticMesh', object_path: `${asset}.Mesh` }] } });
const world = (...paths) => ({ ...base, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_static_mesh_v1'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: '/Script/Engine.Actor', root_component_path: '', translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1], components: paths.map((asset_path, i) => ({ object_path: `component${i}`, class_path: '/Script/Engine.StaticMeshComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: { translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1] } }, static_mesh: { asset_path } })) }] }] } });
const run = (w = world('/Game/Mesh.Mesh'), rs = [registry()], extra = {}) => joinWorldDirectDependencies({ project: 'P', session: 'S', build: BUNDLED_BUILD_ID, worldReceipt: w == null ? null : JSON.stringify(w), registryReceipts: rs.map(JSON.stringify), maxInputBytes: 100000, maxReceipts: 10, maxComponents: 20, maxEdges: 20, ...extra });

test('joins exact mesh object and emits directional property combinations per component', () => {
  const result = run(world('/Game/Mesh.Mesh', '/Game/Mesh.Mesh'));
  assert.equal(result.complete, true);
  assert.deepEqual(result.components.map(c => [c.level_path, c.actor_path, c.component_path, c.status]), [['level', 'actor', 'component0', 'ok'], ['level', 'actor', 'component1', 'ok']]);
  assert.deepEqual(result.components[0].dependencies, [{ from: '/Game/Mesh', to: '/Game/Material', flags: 1, hard: true, game: false, build: false }, { from: '/Game/Mesh', to: '/Game/Material', flags: 2, hard: false, game: true, build: false }]);
  assert.deepEqual(result.components[1].dependencies, result.components[0].dependencies);
});

test('legacy attributes unknown, and valid empty dependency list is distinct', () => {
  assert.deepEqual(run(undefined, [registry('/Game/Mesh', false)]).components[0].dependencies, [{ from: '/Game/Mesh', to: '/Game/Material', flags: null, hard: null, game: null, build: null }]);
  const r = registry(); r.registry.dependencies = []; r.registry.dependency_edges = [];
  assert.deepEqual(run(undefined, [r]).components[0].dependencies, []);
});

test('missing, empty, unmatched, unavailable and clipped are not empty lists', () => {
  const unavailable = registry(); unavailable.registry.dependencies_available = false; unavailable.registry.dependencies = []; unavailable.registry.dependency_edges = [];
  for (const [result, status] of [[run(world(null)), 'empty_mesh'], [run(undefined, []), 'missing_receipt'], [run(world('/Game/Mesh.Other')), 'object_not_found'], [run(undefined, [unavailable]), 'dependencies_unavailable'], [run(undefined, [registry()], { maxEdges: 1 }), 'budget_edges']]) {
    assert.equal(result.components[0].status, status); assert.equal(result.components[0].dependencies, null);
  }
  const nonMesh = world(null); nonMesh.world.levels[0].actors[0].components[0].static_mesh = null;
  assert.equal(run(nonMesh).components[0].status, 'not_static_mesh');
  assert.equal(run(null).world_status, 'missing_receipt');
  const amplified = run(world('/Game/Mesh.Mesh', '/Game/Mesh.Mesh'), [registry()], { maxEdges: 3 });
  assert.equal(amplified.emitted_edges, 2); assert.equal(amplified.components[1].status, 'budget_edges');
  assert.equal(amplified.components[1].dependencies, null);
  const cut = run(world('/Game/Mesh.Mesh', '/Game/Mesh.Mesh'), [registry()], { maxComponents: 1 });
  assert.equal(cut.complete, false); assert.equal(cut.components.length, 1); assert.equal(cut.components_truncated, true);
});

test('identity, capability, malformed protocol and ambiguous paths fail closed', () => {
  for (const mutate of [r => { r.project = 'p'; }, r => { r.session = 'other'; }, r => { r.build_id = 'old'; }, r => { r.scope = 'other'; }, r => { r.registry.dependency_edges[0].hard = false; }, r => { r.registry.assets[0].object_path = '/Game/Mesh.Ä'; }]) {
    const r = registry(); mutate(r); assert.throws(() => run(undefined, [r]));
  }
  const w = world('/Game/Mesh.Mesh'); w.capabilities.pop(); assert.throws(() => run(w));
  assert.throws(() => run(undefined, [registry(), registry()]));
  assert.throws(() => run(world('/game/mesh.Mesh')));
  assert.throws(() => run(undefined, [registry()], { maxInputBytes: 1 }), RangeError);
  assert.throws(() => run(undefined, [registry()], { maxReceipts: 1 }), RangeError);
  assert.throws(() => run(undefined, [registry()], { maxEdges: -1 }), TypeError);
});

test('incomplete unmatched assets remain unconfirmed and registry metadata must be coherent', () => {
  const r = registry(); r.complete_for_scope = false;
  const result = run(world('/Game/Mesh.Other'), [r]);
  assert.equal(result.components[0].status, 'object_unconfirmed');
  assert.equal(result.components[0].dependencies, null);
  assert.ok(result.reasons.includes('registry_incomplete'));
  for (const mutate of [a => { a.asset_name = 'Other'; }, a => { a.package_path = '/Game/Wrong'; }]) {
    const bad = registry(); mutate(bad.registry.assets[0]); assert.throws(() => run(undefined, [bad]));
  }
  for (const name of ['Texture2D', 'CustomStaticMesh']) {
    const ambiguous = registry(); ambiguous.registry.assets[0].asset_class = name;
    const joined = run(undefined, [ambiguous]);
    assert.equal(joined.components[0].registry_asset_class, name);
    assert.equal(joined.components[0].class_verification, 'unverified');
    assert.ok(joined.reasons.includes('asset_class_unverified'));
    assert.equal(joined.complete, false);
  }
});

test('reports receipt incompleteness and scope limitations', () => {
  const w = world('/Game/Mesh.Mesh'); w.complete_for_scope = false;
  const r = registry(); r.complete_for_scope = false;
  const result = run(w, [r]); assert.equal(result.complete, false);
  assert.ok(result.reasons.includes('world_incomplete')); assert.ok(result.reasons.includes('registry_incomplete'));
  assert.match(result.limitations.join(' '), /not an atomic snapshot/);
  assert.match(result.limitations.join(' '), /original.*queries/);
  assert.match(result.limitations.join(' '), /mounted/);
});
