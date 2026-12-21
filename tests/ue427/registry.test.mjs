import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequest, publicRequest } from '../../tools/ue427/src/request.mjs';
import { BUILD_ID, makeReceipt, parseWith, project, mount, tool } from '../fixtures/support.mjs';

// --- registry.test.mjs ---
{
const request = () => ({ project, operation: 'inspect', asset: '/Game/Test', view: 'registry', loadIfNeeded: false });
const receipt = () => makeReceipt({
  asset: '/Game/Test', view: 'registry', build_id: BUILD_ID,
  report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1'],
  complete_for_scope: true, scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', limitations: ['No loading; on-disk metadata only.'],
  registry: { assets: [{ object_path: '/Game/Test.Test', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Test', asset_class: 'Blueprint' }],
    dependencies: ['/Game/Dependency'], referencers: [], is_loading_assets: false, dependencies_available: true, referencers_available: false },
});

test('registry public and direct requests fail closed', () => {
  assert.throws(() => planRead({ project, target: '/Game/Test', content: 'registry' }), /Registry.*disabled/i);
  assert.throws(() => createRequest(request()), /registry_inspection_disabled_pending_synchronization/);
});

test('registry receipt preserves multiple top-level assets and query availability', () => {
  const value = receipt();
  value.registry.assets.push({ object_path: '/Game/Test.Other', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Other', asset_class: 'Texture2D' });
  const parsed = parseWith(value, request());
  assert.deepEqual(parsed.registry.dependencies, ['/Game/Dependency']);
  assert.equal(parsed.registry.assets.length, 2);
  assert.equal(parsed.registry.referencers_available, false);
});

test('registry tags capability preserves sorted values including empty strings', () => {
  const value = receipt();
  value.capabilities.push('asset_registry_tags_v1');
  value.registry.assets[0].tags = [
    { name: 'Alpha', value: '' }, { name: 'AssetBundles', value: 'ordinary tag value' }, { name: 'Zulu', value: 'sensitive value' }, { name: 'lower', value: ' localized ' },
  ];
  value.registry.assets.push({ object_path: '/Game/Test.Other', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Other', asset_class: 'Texture2D', tags: [] });
  assert.deepEqual(parseWith(value, request()).registry.assets, value.registry.assets);
  const legacy = receipt();
  assert.equal('tags' in parseWith(legacy, request()).registry.assets[0], false);
});

for (const [label, mutate] of [
  ['advertised tags missing', r => { delete r.registry.assets[0].tags; }],
  ['non-array tags', r => { r.registry.assets[0].tags = {}; }],
  ['unsorted tags', r => { r.registry.assets[0].tags = [{ name: 'b', value: '' }, { name: 'A', value: '' }]; }],
  ['duplicate tags', r => { r.registry.assets[0].tags = [{ name: 'A', value: '' }, { name: 'A', value: '' }]; }],
  ['non-string value', r => { r.registry.assets[0].tags = [{ name: 'A', value: null }]; }],
  ['extra tag field', r => { r.registry.assets[0].tags = [{ name: 'A', value: '', extra: true }]; }],
]) test(`registry rejects ${label}`, () => {
  const value = receipt(); value.capabilities.push('asset_registry_tags_v1'); value.registry.assets[0].tags = [];
  mutate(value);
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

test('registry rejects unadvertised tags', () => {
  const value = receipt(); value.registry.assets[0].tags = [];
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

test('registry package flags capability preserves bounds and ordered duplicate chunk ids independently of tags', () => {
  const value = receipt();
  value.capabilities.push('asset_registry_package_flags_v1');
  Object.assign(value.registry.assets[0], { package_flags: 0xffffffff, chunk_ids: [7, -1, 7, -0x80000000, 0x7fffffff] });
  value.registry.assets.push({ object_path: '/Game/Test.Other', package_name: '/Game/Test', package_path: '/Game', asset_name: 'Other', asset_class: 'Texture2D', package_flags: 0, chunk_ids: [] });
  assert.deepEqual(parseWith(value, request()).registry.assets, value.registry.assets);
  assert.equal('package_flags' in parseWith(receipt(), request()).registry.assets[0], false);
});

for (const [label, mutate] of [
  ['missing package flags', a => { delete a.package_flags; }],
  ['missing chunk ids', a => { delete a.chunk_ids; }],
  ['negative flags', a => { a.package_flags = -1; }],
  ['overflow flags', a => { a.package_flags = 0x100000000; }],
  ['fractional flags', a => { a.package_flags = 0.5; }],
  ['string flags', a => { a.package_flags = '0'; }],
  ['non-array chunk ids', a => { a.chunk_ids = null; }],
  ['underflow chunk id', a => { a.chunk_ids = [-0x80000001]; }],
  ['overflow chunk id', a => { a.chunk_ids = [0x80000000]; }],
  ['fractional chunk id', a => { a.chunk_ids = [0.5]; }],
  ['string chunk id', a => { a.chunk_ids = ['1']; }],
]) test(`registry rejects ${label}`, () => {
  const value = receipt(); value.capabilities.push('asset_registry_package_flags_v1');
  Object.assign(value.registry.assets[0], { package_flags: 0, chunk_ids: [] });
  mutate(value.registry.assets[0]);
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

for (const field of ['package_flags', 'chunk_ids']) test(`registry rejects unadvertised ${field}`, () => {
  const value = receipt(); value.registry.assets[0][field] = field === 'package_flags' ? 0 : [];
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

const edge = (package_name, flags) => ({ package_name, flags, hard: !!(flags & 1), game: !!(flags & 2), build: !!(flags & 4) });
const edgeReceipt = () => {
  const value = receipt();
  value.capabilities.push('asset_registry_package_edges_v1');
  value.registry.dependency_edges = [edge('/Game/Dependency', 1), edge('/Game/Dependency', 2)];
  value.registry.referencer_edges = [];
  return value;
};

test('detailed edges retain separate property combinations and legacy shape remains optional', () => {
  const value = edgeReceipt();
  assert.deepEqual(parseWith(value, request()).registry.dependency_edges, [edge('/Game/Dependency', 1), edge('/Game/Dependency', 2)]);
  assert.equal('dependency_edges' in parseWith(receipt(), request()).registry, false);
});
for (const [label, mutate] of [
  ['missing edge array', r => { delete r.registry.referencer_edges; }],
  ['duplicate edge', r => { r.registry.dependency_edges.push(edge('/Game/Dependency', 2)); }],
  ['unsorted flags', r => { r.registry.dependency_edges.reverse(); }],
  ['wrong boolean', r => { r.registry.dependency_edges[0].game = true; }],
  ['unknown bits', r => { r.registry.dependency_edges[0].flags = 8; }],
  ['extra field', r => { r.registry.dependency_edges[0].extra = 0; }],
  ['projection mismatch', r => { r.registry.dependencies = ['/Game/Other']; }],
  ['unavailable nonempty', r => { r.registry.dependencies_available = false; }],
  ['unadvertised edge array', r => { r.capabilities.pop(); }],
]) test(`registry rejects ${label}`, () => {
  const value = edgeReceipt(); mutate(value);
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

test('optional package data preserves null and exact signed int64 strings', () => {
  assert.equal('package_data' in parseWith(receipt(), request()).registry, false);
  for (const data of [null, ...['-1', '0', '9007199254740993', '9223372036854775807', '-9223372036854775808'].map(disk_size => ({ disk_size }))]) {
    const value = receipt(); value.capabilities.push('asset_registry_disk_size_v1'); value.registry.package_data = data;
    assert.deepEqual(parseWith(value, request()).registry.package_data, data);
  }
});

for (const [label, data] of [
  ['missing', undefined], ['number', { disk_size: 1 }], ['extra GUID', { disk_size: '1', package_guid: 'x' }],
  ['extra hash', { disk_size: '1', cooked_hash: 'x' }], ['empty object', {}], ['array', []],
  ...['', '-0', '+1', '01', '1.0', '1e3', ' 1', '9223372036854775808', '-9223372036854775809'].map(s => [s, { disk_size: s }]),
]) test(`registry rejects invalid package data: ${label}`, () => {
  const value = receipt(); value.capabilities.push('asset_registry_disk_size_v1');
  if (data !== undefined) value.registry.package_data = data;
  assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
});

test('registry rejects unadvertised package data', () => {
  for (const data of [null, { disk_size: '-1' }]) {
    const value = receipt(); value.registry.package_data = data;
    assert.throws(() => parseWith(value, request()), /Registry receipt structure invalid/);
  }
});

test('registry retains strict build identity even for legacy shape', () => {
  const value = receipt(); value.build_id = 'UE427EditorBridge-0.10.0-registry-asset-tags-v1';
  assert.throws(() => parseWith(value, request()), /build mismatch|current bridge/);
});

for (const [label, mutate] of [
  ['loading', (r) => { r.registry.is_loading_assets = true; }],
  ['empty package', (r) => { r.registry.assets = []; }],
  ['different package', (r) => { r.registry.assets[0].package_name = '/Game/Other'; }],
  ['duplicate references', (r) => { r.registry.referencers = ['/Game/A', '/game/a']; }],
  ['missing availability', (r) => { delete r.registry.dependencies_available; }],
  ['asset loading flags', (r) => { r.load_if_needed = false; }],
  ['missing capability', (r) => { r.capabilities = []; }],
]) test(`registry rejects ${label}`, () => {
  const value = receipt(); mutate(value);
  assert.throws(() => parseWith(value, request()));
});
}

// --- registry-synchronization-host.test.mjs ---
{
for (const content of ['registry', 'static_mesh']) {
  test(`${content} fails before authorization, asset resolution and mailbox under every preset`, async () => {
    const args = { project, target: '/Game/A', content };
    assert.throws(() => planRead(args), /disabled/i);
    if (content === 'registry') {
      for (const operation of ['inspect', 'discover_registry', 'cached_registry_subpaths']) {
        assert.throws(() => createRequest({ operation, view: 'registry', project: 'invalid', asset: 'invalid' }), /registry_inspection_disabled_pending_synchronization/);
      }
    }
    for (const preset of ['read-only', 'workspace-write', 'danger-full-access', 'auto']) {
      const calls = [];
      const mounted = mount('allowed-once', { async editorRequest() { calls.push('mailbox'); }, async manageBridge() { calls.push('maintenance'); } }, preset);
      const definition = tool(mounted, 'ue427_read');
      assert.ok(definition.parameters.properties.content.enum.includes(content));
      for (const context of [{ agent: { session: {} } }, {}]) await assert.rejects(definition.execute(args, context), /disabled/i);
      assert.deepEqual(calls, []);
      assert.deepEqual(mounted.requests, []);
    }
  });
}
}
