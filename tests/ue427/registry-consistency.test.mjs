import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRegistryConsistency } from '../../tools/ue427/src/reading/recipes/offline/registry-consistency.mjs';
import { BUNDLED_BUILD_ID } from '../../tools/ue427/src/bridge-compatibility.js';

const A = '/Game/A', B = '/Game/B', C = '/Game/C';
const edge = (package_name, flags) => ({ package_name, flags, hard: !!(flags & 1), game: !!(flags & 2), build: !!(flags & 4) });
const reg = (asset, deps = [], refs = []) => ({ schema: 'ue427-editor-receipt-v1', request_id: asset, status: 'ok', project: 'P', session: 'S', build_id: BUNDLED_BUILD_ID, complete_for_scope: true, limitations: ['snapshot'], asset, view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1', 'asset_registry_package_edges_v1'], registry: { is_loading_assets: false, dependencies_available: true, referencers_available: true, assets: [{ package_name: asset, package_path: '/Game', asset_name: asset.split('/').at(-1), asset_class: 'Blueprint', object_path: `${asset}.${asset.split('/').at(-1)}` }], dependencies: [...new Set(deps.map(x => x.package_name))], dependency_edges: deps, referencers: [...new Set(refs.map(x => x.package_name))], referencer_edges: refs } });
const run = (rs, options = {}) => analyzeRegistryConsistency({ project: 'P', session: 'S', build: BUNDLED_BUILD_ID, registryReceipts: rs.map(JSON.stringify), expectedPackages: [A, B], maxInputBytes: 100000, maxPairs: 100, maxEdges: 100, ...options });
const pair = (result, from = A, to = B) => result.pairs.find(p => p.from === from && p.to === to);

test('compares directed observations and preserves distinct flag combinations', () => {
  const a = reg(A, [edge(B, 1), edge(B, 2)]), b = reg(B, [], [edge(A, 1), edge(A, 2)]);
  const r = run([b, a]);
  assert.equal(r.status, 'consistent');
  assert.deepEqual(pair(r).dependency_flags, [1, 2]);
  assert.deepEqual(pair(r).referencer_flags, [1, 2]);
  assert.equal(pair(r, B, A).dependency_present, false);
  b.registry.referencer_edges = [edge(A, 3)];
  assert.equal(pair(run([a, b])).status, 'mismatch');
  b.registry.referencers = []; b.registry.referencer_edges = [];
  assert.equal(pair(run([a, b])).status, 'mismatch');
});

test('missing, incomplete and unavailable evidence are unknown, not absence', () => {
  const a = reg(A, [edge(B, 1)]), b = reg(B, [], [edge(A, 1)]);
  assert.deepEqual(pair(run([a])).reasons, ['missing_receipt']);
  b.complete_for_scope = false;
  assert.deepEqual(pair(run([a, b])).reasons, ['incomplete_receipt']);
  b.complete_for_scope = true; b.registry.referencers_available = false; b.registry.referencers = []; b.registry.referencer_edges = [];
  assert.deepEqual(pair(run([a, b])).reasons, ['edge_unavailable']);
});

test('legacy capability compares only package projection and reports unknown attributes', () => {
  const a = reg(A, [edge(B, 1)]), b = reg(B, [], [edge(A, 1)]);
  b.capabilities.pop(); delete b.registry.dependency_edges; delete b.registry.referencer_edges;
  const r = run([a, b]);
  assert.equal(pair(r).status, 'consistent'); assert.equal(pair(r).attributes, 'unknown'); assert.equal(r.status, 'unknown');
  b.registry.referencers = [];
  const mismatch = run([a, b]);
  assert.equal(pair(mismatch).status, 'mismatch');
  assert.equal(pair(mismatch).attributes, 'unknown');
  assert.equal(mismatch.status, 'unknown');
  assert.equal(mismatch.has_observed_mismatch, true);
});

test('empty scope and simultaneous missing receipt and mismatch remain explicit', () => {
  const empty = run([], { expectedPackages: [] });
  assert.equal(empty.status, 'unknown');
  assert.deepEqual(empty.reasons, ['empty_scope']);
  assert.equal(empty.has_observed_mismatch, false);
  const r = run([reg(A, [edge(B, 1)]), reg(B)], { expectedPackages: [A, B, C] });
  assert.equal(pair(r).status, 'mismatch');
  assert.equal(pair(r, A, C).status, 'unknown');
  assert.equal(r.status, 'unknown');
  assert.equal(r.has_observed_mismatch, true);
  assert.match(r.limitations.join(' '), /not proof of an error/);
});

test('external edges are observations and timing is non-atomic', () => {
  const r = run([reg(A, [edge(C, 5)]), reg(B)]);
  assert.deepEqual(r.external_edges, [{ from: A, to: C, observed_from: A, flags: 5 }]);
  assert.equal(r.status, 'consistent');
  assert.match(r.limitations.join(' '), /not an atomic snapshot/);
  assert.match(r.limitations.join(' '), /do not limit UE queries, JSON heap/);
});

test('each budget truncates to unknown without claiming consistency', () => {
  const rs = [reg(A, [edge(B, 1)]), reg(B, [], [edge(A, 1)])];
  for (const [key, value] of [['maxInputBytes', 0], ['maxPairs', 3], ['maxEdges', 1]]) {
    const r = run(rs, { [key]: value }); assert.equal(r.status, 'unknown'); assert.equal(r.has_observed_mismatch, false); assert.deepEqual(r.reasons, [key]); assert.deepEqual(r.pairs, []);
    assert.match(r.limitations.join(' '), /no mismatch was observed, not that none exists/);
  }
  assert.equal(run(rs, { maxPairs: 4, maxEdges: 2 }).status, 'consistent');
});

test('dense directed receipts retain all pair flags and isolate an asymmetric mismatch', () => {
  const packages = Array.from({ length: 16 }, (_, i) => `/Game/P${String(i).padStart(2, '0')}`);
  const rs = packages.map(name => reg(name, packages.flatMap(target => [edge(target, 1), edge(target, 6)]), packages.flatMap(source => [edge(source, 1), edge(source, 6)])));
  const options = { expectedPackages: packages, maxInputBytes: 1000000, maxPairs: 256, maxEdges: 1024 };
  const result = run(rs, options);
  assert.equal(result.status, 'consistent');
  assert.equal(result.pairs.length, 256);
  assert.equal(result.evidence_edges, 1024);
  for (const p of result.pairs) {
    assert.deepEqual(p.dependency_flags, [1, 6]);
    assert.deepEqual(p.referencer_flags, [1, 6]);
    assert.equal(p.status, 'consistent');
  }
  rs[4].registry.referencer_edges.find(e => e.package_name === packages[3] && e.flags === 6).flags = 7;
  const changed = rs[4].registry.referencer_edges.find(e => e.package_name === packages[3] && e.flags === 7);
  changed.hard = true;
  const mismatch = run(rs, options);
  assert.equal(mismatch.status, 'mismatch');
  assert.equal(mismatch.pairs.filter(p => p.status === 'mismatch').length, 1);
  assert.deepEqual(pair(mismatch, packages[3], packages[4]).referencer_flags, [1, 7]);
  assert.equal(pair(mismatch, packages[4], packages[3]).status, 'consistent');
  assert.match(result.limitations.join(' '), /receipt parsing and validation before edge and pair budget checks/);
});

test('identity, protocol, duplicate and malformed evidence fail closed', () => {
  const a = reg(A), b = reg(B);
  for (const mutate of [r => { r.project = 'Q'; }, r => { r.session = 'other'; }, r => { r.build_id = 'old'; }, r => { r.scope = 'wrong'; }, r => { r.capabilities = []; }, r => { r.registry.assets[0].object_path = '/Game/A.Other/Invalid'; }, r => { r.registry.dependencies = [B]; }, r => { r.registry.dependency_edges = [edge(B, 1)]; }, r => { r.registry.dependencies_available = false; r.registry.dependencies = [B]; }]) {
    const x = structuredClone(a); mutate(x); assert.throws(() => run([x, b]));
  }
  assert.throws(() => run([a, a]));
  assert.throws(() => run([a, { ...b, request_id: a.request_id }]));
  assert.throws(() => run([a, b], { expectedPackages: [A, '/game/a'] }));
  assert.throws(() => run([a, b], { build: 'unknown' }));
  assert.throws(() => run([a, b], { maxEdges: -1 }));
  assert.throws(() => run([a], { registryReceipts: ['{bad'] }));
});
