import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImpactGraph } from '../../tools/ue427/src/reading/recipes/offline/impact-graph.mjs';
import { BUNDLED_BUILD_ID } from '../../tools/ue427/src/bridge-compatibility.js';

const e = (package_name, flags = 1) => ({ package_name, flags, hard: !!(flags & 1), game: !!(flags & 2), build: !!(flags & 4) });
const base = { schema: 'ue427-editor-receipt-v1', request_id: 'request', status: 'ok', project: 'P', session: 'S', build_id: BUNDLED_BUILD_ID, complete_for_scope: true, limitations: ['Snapshot only'] };
const reg = (asset, edges = []) => ({ ...base, asset, view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1', 'asset_registry_package_edges_v1'], registry: { is_loading_assets: false, dependencies_available: true, dependencies: [], dependency_edges: [], referencers_available: true, assets: [{ package_name: asset, package_path: '/Game', asset_name: asset.split('/').at(-1), asset_class: 'StaticMesh', object_path: `${asset}.${asset.split('/').at(-1)}` }], referencers: [...new Set(edges.map(x => x.package_name))], referencer_edges: [...edges].sort((a,b) => a.package_name < b.package_name ? -1 : a.package_name > b.package_name ? 1 : a.flags - b.flags) } });
const world = (...paths) => ({ ...base, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_static_mesh_v1'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: '/Script/Engine.Actor', root_component_path: '', translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1], components: paths.map((asset_path, i) => ({ object_path: `component${i}`, class_path: '/Script/Engine.StaticMeshComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: { translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1] } }, static_mesh: { asset_path } })) }] }] } });
const run = (registryReceipts, overrides = {}) => analyzeImpactGraph({ project: 'P', session: 'S', build: BUNDLED_BUILD_ID, root: '/Game/A', registryReceipts, worldReceipt: world(), maxQueries: 20, maxDepth: 20, maxEdges: 20, maxQueuedNodes: 20, ...overrides });

test('deterministic BFS retains directional distinct flags, cycles and first predecessor', () => {
  const rs = [reg('/Game/A', [e('/Game/C', 2), e('/Game/B', 7), e('/Game/B', 1)]), reg('/Game/B', [e('/Game/D')]), reg('/Game/C', [e('/Game/D')]), reg('/Game/D', [e('/Game/A')])];
  const result = run(rs);
  assert.equal(result.complete, true);
  assert.deepEqual(result.nodes.map(n => [n.package_name, n.depth, n.predecessor]), [['/Game/A', 0, null], ['/Game/B', 1, '/Game/A'], ['/Game/C', 1, '/Game/A'], ['/Game/D', 2, '/Game/B']]);
  assert.deepEqual(result.edges.slice(0, 3), [{ from: '/Game/B', to: '/Game/A', ...(({ flags, hard, game, build }) => ({ flags, hard, game, build }))(e('/Game/B', 1)) }, { from: '/Game/B', to: '/Game/A', flags: 7, hard: true, game: true, build: true }, { from: '/Game/C', to: '/Game/A', flags: 2, hard: false, game: true, build: false }]);
  assert.deepEqual(run([...rs].reverse()).nodes, result.nodes);
});

test('unavailable, missing and incomplete are not empty results', () => {
  const a = reg('/Game/A', [e('/Game/B')]);
  assert.equal(run([a]).reasons[0].code, 'missing_receipt');
  const unavailable = reg('/Game/A'); unavailable.registry.referencers_available = false;
  assert.equal(run([unavailable]).reasons[0].code, 'referencers_unavailable');
  const truncated = reg('/Game/A'); truncated.complete_for_scope = false;
  assert.equal(run([truncated]).reasons[0].code, 'registry_incomplete');
  assert.equal(run([reg('/Game/A')], { worldReceipt: undefined }).reasons[0].code, 'world_missing');
  const w = world(); w.complete_for_scope = false;
  assert.equal(run([reg('/Game/A')], { worldReceipt: w }).reasons[0].code, 'world_incomplete');
});

test('each budget truncates observably without fabricating coverage', () => {
  const rs = [reg('/Game/A', [e('/Game/B'), e('/Game/C')]), reg('/Game/B'), reg('/Game/C')];
  for (const [key, value] of [['maxQueries', 0], ['maxDepth', 0], ['maxEdges', 0], ['maxQueuedNodes', 0], ['maxQueuedNodes', 1]]) {
    const r = run(rs, { [key]: value }); assert.equal(r.complete, false); assert.ok(r.reasons.some(x => x.code === key));
  }
  assert.equal(run(rs, { maxQueries: 0 }).queries, 0);
  assert.equal(run(rs, { maxEdges: 0 }).edges.length, 0);
});

test('a node over any expansion budget emits no partial edge set or frontier', () => {
  const rs = [reg('/Game/A', [e('/Game/B'), e('/Game/C')]), reg('/Game/B'), reg('/Game/C')];
  for (const options of [{ maxEdges: 1 }, { maxDepth: 0 }, { maxQueuedNodes: 1 }]) {
    const r = run(rs, options);
    assert.equal(r.complete, false);
    assert.deepEqual(r.edges, []);
    assert.deepEqual(r.nodes.map(n => n.package_name), ['/Game/A']);
  }
});

test('legacy registry receipts retain edges with unknown flags', () => {
  const a = reg('/Game/A', [e('/Game/B')]);
  a.capabilities.pop(); delete a.registry.referencer_edges; delete a.registry.dependency_edges;
  const r = run([a, reg('/Game/B')]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.edges, [{ from: '/Game/B', to: '/Game/A', flags: null, hard: null, game: null, build: null }]);
});

test('world matches exact object paths across multiple assets, never package prefix', () => {
  const a = reg('/Game/A'); a.registry.assets.push({ package_name: '/Game/A', package_path: '/Game', asset_name: 'Other', asset_class: 'StaticMesh', object_path: '/Game/A.Other' });
  const r = run([JSON.stringify(a)], { worldReceipt: JSON.stringify(world('/Game/A.Other', '/Game/A.A', '/Game/A.Missing')) });
  assert.deepEqual(r.world_matches.map(x => x.asset_path), ['/Game/A.Other', '/Game/A.A']);
  assert.equal(run([a], { worldReceipt: world('/Game/A.Other'), maxQueries: 0 }).world_matches.length, 0);
});

test('identity, capabilities, scope, projection and path conflicts fail closed', () => {
  for (const mutate of [
    r => { r.session = 'other'; }, r => { r.build_id = 'other'; }, r => { r.project = 'other'; },
    r => { r.scope = 'other'; }, r => { r.capabilities = []; }, r => { r.capabilities.pop(); }, r => { r.registry.is_loading_assets = true; },
    r => { r.registry.referencers_available = false; r.registry.referencer_edges = [e('/Game/B')]; },
    r => { r.registry.referencers = ['/Game/B']; }, r => { r.registry.assets[0].object_path = '/Game/A.Ä'; },
  ]) { const r = reg('/Game/A'); mutate(r); assert.throws(() => run([r])); }
  assert.throws(() => run([reg('/Game/A', [e('/game/a')])]));
  assert.throws(() => run([reg('/Game/A')], { worldReceipt: world('/game/a.A') }));
  const w = world(); w.capabilities.pop(); assert.throws(() => run([reg('/Game/A')], { worldReceipt: w }));
  assert.throws(() => run([reg('/Game/A')], { maxEdges: -1 }));
});

test('nodes expose visit and expansion status when queries run out mid-frontier', () => {
  const rs = [reg('/Game/A', [e('/Game/B'), e('/Game/C')]), reg('/Game/B'), reg('/Game/C')];
  const r = run(rs, { maxQueries: 2, worldReceipt: world('/Game/B.B', '/Game/C.C') });
  assert.deepEqual(r.nodes.map(({ receipt_found, expanded, blocked_reason }) => [receipt_found, expanded, blocked_reason]), [[true, true, null], [true, true, null], [null, false, 'maxQueries']]);
  assert.deepEqual(r.world_matches.map(m => m.asset_path), ['/Game/B.B']);
  assert.match(r.scope, /not a safe-delete/);
  assert.match(r.limitations[2], /not input parsing/);
});

test('missing receipt does not prevent later frontier nodes from matching', () => {
  const r = run([reg('/Game/A', [e('/Game/B'), e('/Game/C')]), reg('/Game/C')], { worldReceipt: world('/Game/C.C') });
  assert.deepEqual(r.nodes.map(({ receipt_found, expanded, blocked_reason }) => [receipt_found, expanded, blocked_reason]), [[true, true, null], [false, false, 'missing_receipt'], [true, true, null]]);
  assert.deepEqual(r.world_matches.map(m => m.asset_path), ['/Game/C.C']);
});

test('visited budget-blocked node still matches its known asset', () => {
  const r = run([reg('/Game/A', [e('/Game/B')]), reg('/Game/B')], { maxEdges: 0, worldReceipt: world('/Game/A.A') });
  assert.deepEqual([r.nodes[0].receipt_found, r.nodes[0].expanded, r.nodes[0].blocked_reason], [true, false, 'maxEdges']);
  assert.deepEqual(r.world_matches.map(m => m.asset_path), ['/Game/A.A']);
});

test('protocol validation rejects malformed world and invalid build', () => {
  for (const mutate of [
    w => { w.world.package_name = '/Game/Other'; },
    w => { delete w.world.object_path; },
    w => { delete w.asset; },
    w => { delete w.world.levels[0].actors[0].class_path; },
    w => { w.limitations = []; },
    w => { w.world.levels[0].actors[0].components[0].scene = null; },
  ]) { const w = world('/Game/A.A'); mutate(w); assert.throws(() => run([reg('/Game/A')], { worldReceipt: w })); }
  assert.throws(() => run([reg('/Game/A')], { build: 'unknown' }));
});

test('parsed receipts retain their original object after serialization', () => {
  const r = reg('/Game/A');
  Object.defineProperty(r, 'toJSON', { value() {
    const snapshot = { ...this };
    this.complete_for_scope = false;
    return snapshot;
  } });
  const result = run([r]);
  assert.equal(result.complete, false);
  assert.equal(result.reasons[0].code, 'registry_incomplete');
});

test('string header validation precedes protocol validation', () => {
  const r = reg('/Game/A'); r.schema = 'wrong'; delete r.asset;
  assert.throws(() => run([JSON.stringify(r)]), { name: 'TypeError', message: 'receipt identity, scope, or capability mismatch' });
  assert.throws(() => run(['{']), SyntaxError);
});

test('different receipt timing is explicitly not an atomic snapshot', () => {
  const a = reg('/Game/A'); a.observed_at = '2020'; const w = world('/Game/A.A'); w.observed_at = '2025';
  const r = run([a], { worldReceipt: w });
  assert.equal(r.world_matches.length, 1);
  assert.match(r.limitations[0], /not an atomic snapshot/);
});
