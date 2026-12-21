import test from 'node:test';
import assert from 'node:assert/strict';
import { diffRegistryMetadata } from '../../tools/ue427/src/reading/recipes/offline/registry-metadata-diff.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const asset = '/Game/Test';
const make = (session = 'S1') => ({ schema: 'ue427-editor-receipt-v1', request_id: `req-${session}`, status: 'ok', project: 'P', session, build_id: BUILD_ID, asset, view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', complete_for_scope: true, limitations: ['registry'], capabilities: ['asset_registry_v1', 'asset_registry_disk_size_v1', 'asset_registry_package_flags_v1', 'asset_registry_tags_v1'], registry: { is_loading_assets: false, dependencies_available: true, referencers_available: true, dependencies: [], referencers: [], package_data: { disk_size: '9007199254740993' }, assets: [{ object_path: `${asset}.Test`, package_name: asset, package_path: '/Game', asset_name: 'Test', asset_class: 'Blueprint', package_flags: 4294967295, chunk_ids: [7, -1, 7], tags: [{ name: 'A', value: '' }] }] } });
const run = (a, b, opts = {}) => diffRegistryMetadata({ project: 'P', build: BUILD_ID, asset, beforeSession: 'S1', afterSession: 'S2', before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxAssets: 100, maxFields: 100, ...opts });
const field = (r, name) => r.fields.find(x => x.field === name);

test('cross-session exact int64 delta and ordered chunk IDs', () => {
  const a = make(), b = make('S2'); b.registry.package_data.disk_size = '-9223372036854775808'; b.registry.assets[0].chunk_ids = [7, 7, -1]; b.registry.assets[0].package_flags = 0;
  const r = run(a, b); assert.equal(r.before.session, 'S1'); assert.equal(r.after.session, 'S2'); assert.equal(field(r, 'package_data.disk_size').delta, '-9232379236109516801');
  assert.equal(field(r, 'chunk_ids').status, 'different'); assert.equal(field(r, 'package_flags').status, 'different'); assert.equal(r.status, 'different'); assert.match(r.limitations.join(' '), /not live disk/);
});

test('null, missing capability, and empty tags are distinct and unknown where needed', () => {
  const a = make(), b = make('S2'); a.registry.package_data = null; b.capabilities = b.capabilities.filter(x => x !== 'asset_registry_disk_size_v1' && x !== 'asset_registry_tags_v1'); delete b.registry.package_data; delete b.registry.assets[0].tags;
  let r = run(a, b); assert.equal(field(r, 'package_data.disk_size').before.state, 'null'); assert.equal(field(r, 'package_data.disk_size').after.state, 'missing'); assert.equal(field(r, 'tags').status, 'unknown'); assert.equal(r.status, 'unknown');
  const c = make('S2'); c.registry.assets[0].tags = []; r = run(make(), c); assert.equal(field(r, 'tags').status, 'different'); assert.deepEqual(field(r, 'tags').after.value, []);
});

test('ambiguous or one-sided objects never imply removal', () => {
  const a = make(), b = make('S2'); b.registry.assets[0].object_path = `${asset}.test`;
  assert.equal(field(run(a, b), 'asset').reason, 'ambiguous_identity');
  b.registry.assets[0].object_path = `${asset}.Other`; const r = run(a, b); assert.equal(r.fields.filter(x => x.field === 'asset').length, 2); assert.ok(r.fields.filter(x => x.field === 'asset').every(x => x.status === 'unknown'));
  a.registry.assets.push({ ...a.registry.assets[0], object_path: `${asset}.test` }); assert.equal(field(run(a, make('S2')), 'asset').reason, 'ambiguous_identity');
});

test('budgets fail closed, input checked before JSON parsing', () => {
  const a = make(), b = make('S2');
  for (const key of ['maxInputBytes', 'maxAssets', 'maxFields']) { const r = run(a, b, { [key]: 0 }); assert.equal(r.status, 'unknown'); assert.deepEqual(r.fields, []); assert.deepEqual(r.reasons, [key]); }
  assert.deepEqual(run(a, b, { before: '{', maxInputBytes: 0 }).reasons, ['maxInputBytes']);
  assert.throws(() => run(a, b, { maxFields: -1 }));
});

test('missing capabilities still count all seven matched asset fields', () => {
  const a = make(), b = make('S2');
  b.capabilities = ['asset_registry_v1']; delete b.registry.package_data;
  for (const key of ['package_flags', 'chunk_ids', 'tags']) delete b.registry.assets[0][key];
  const over = run(a, b, { maxFields: 7 });
  assert.equal(over.required_fields, 8); assert.deepEqual(over.reasons, ['maxFields']); assert.deepEqual(over.fields, []);
  const exact = run(a, b, { maxFields: 8 });
  assert.equal(exact.fields.length, 8);
  for (const key of ['package_flags', 'chunk_ids', 'tags']) assert.equal(field(exact, key).status, 'unknown');
});

test('simultaneously exceeded budgets report first checked limit', () => {
  const a = make(), b = make('S2');
  for (const [options, reason] of [
    [{ maxInputBytes: 0, maxAssets: 0, maxFields: 0 }, 'maxInputBytes'],
    [{ maxAssets: 0, maxFields: 0 }, 'maxAssets'],
    [{ maxFields: 0 }, 'maxFields'],
  ]) {
    const r = run(a, b, options); assert.equal(r.status, 'unknown'); assert.deepEqual(r.reasons, [reason]); assert.deepEqual(r.fields, []);
  }
});

test('field budget counts matched, ambiguous and one-sided groups before comparing many tags', () => {
  const a = make(), b = make('S2');
  const tags = Array.from({ length: 2000 }, (_, i) => ({ name: `Tag${String(i).padStart(4, '0')}`, value: `value${i}` }));
  a.registry.assets[0].tags = tags; b.registry.assets[0].tags = structuredClone(tags);
  a.registry.assets.push({ ...a.registry.assets[0], object_path: `${asset}.Other` });
  b.registry.assets.push({ ...b.registry.assets[0], object_path: `${asset}.OTHER` });
  a.registry.assets.push({ ...a.registry.assets[0], object_path: `${asset}.Only` });
  const options = { maxInputBytes: 1000000 };
  const over = run(a, b, { ...options, maxFields: 9 });
  assert.equal(over.status, 'unknown'); assert.equal(over.required_fields, 10); assert.deepEqual(over.fields, []); assert.deepEqual(over.reasons, ['maxFields']);
  assert.match(over.limitations.join(' '), /parsing heap, validation, or asset grouping work/);
  const exact = run(a, b, { ...options, maxFields: 10 });
  assert.equal(exact.fields.length, 10); assert.equal(field(exact, 'tags').status, 'equal'); assert.equal(exact.fields.filter(x => x.field === 'asset').length, 2);
});

test('tag member order is irrelevant, scope is limited, and internal identity is not asserted', () => {
  const a = make(), b = make('S2'); b.registry.assets[0].tags = [{ value: '', name: 'A' }];
  b.registry.dependencies = ['/Game/Other']; b.registry.assets[0].asset_name = 'Different';
  const r = run(a, b); assert.equal(field(r, 'tags').status, 'equal'); assert.equal(field(r, 'asset_name').status, 'different');
  assert.match(r.limitations.join(' '), /dependencies and referencers are not compared/); assert.match(r.limitations.join(' '), /consistency with object path is not established/);
  b.registry.assets[0].tags = [{ name: 'a', value: '' }]; assert.equal(field(run(a, b), 'tags').reason, 'ambiguous_tag_identity');
});

test('non-ASCII tag names are unknown but Unicode values remain comparable', () => {
  const a = make(), b = make('S2');
  a.registry.assets[0].tags = [{ name: 'Ä', value: 'x' }]; b.registry.assets[0].tags = [{ name: 'ä', value: 'x' }];
  assert.equal(field(run(a, b), 'tags').status, 'unknown');
  b.registry.assets[0].tags = [{ name: 'Ä', value: 'x' }]; assert.equal(field(run(a, b), 'tags').status, 'unknown');
  a.registry.assets[0].tags = [{ name: 'Label', value: '你好' }]; b.registry.assets[0].tags = [{ name: 'Label', value: '你好' }];
  assert.equal(field(run(a, b), 'tags').status, 'equal');
  b.registry.assets[0].tags[0].value = '再见'; assert.equal(field(run(a, b), 'tags').status, 'different');
});

test('rejects mixed historical and live build labels on either side', () => {
  // Synthetic labels test consistency only; they cannot authenticate receipt origin.
  const historical = make(), live = make('S2');
  historical.build_id = HISTORICAL_BUILD_ID;
  assert.notEqual(HISTORICAL_BUILD_ID, BUILD_ID);
  assert.doesNotThrow(() => run(historical, { ...live, build_id: HISTORICAL_BUILD_ID }, { build: HISTORICAL_BUILD_ID }));
  assert.doesNotThrow(() => run({ ...historical, build_id: BUILD_ID }, live, { build: BUILD_ID }));
  for (const build of [HISTORICAL_BUILD_ID, BUILD_ID]) {
    assert.throws(() => run(historical, live, { build }));
    assert.throws(() => run(live, historical, { build, beforeSession: 'S2', afterSession: 'S1' }));
  }
});

test('protocol and exact identity reject malformed and incompatible receipts', () => {
  for (const mutate of [r => { r.registry.package_data.disk_size = '9223372036854775808'; }, r => { r.registry.assets[0].package_flags = 4294967296; }, r => { r.registry.assets[0].tags = null; }, r => { r.project = 'p'; }, r => { r.asset = '/game/test'; }, r => { r.session = 'S1'; }, r => { r.complete_for_scope = false; }]) { const b = make('S2'); mutate(b); assert.throws(() => run(make(), b)); }
});
