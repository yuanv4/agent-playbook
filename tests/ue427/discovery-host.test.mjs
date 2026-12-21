import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import os from 'node:os';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { mount, tool, BUILD_ID, CAPABILITIES, project, makeReceipt, parseWith } from '../fixtures/support.mjs';
const args = { project, packagePath: '/Game/UI' };
const historicalRequest = (extra = {}) => ({ operation: 'discover_registry', ...args, recursive: false, loadIfNeeded: false, ...extra });
const request = () => historicalRequest();
const asset = { object_path: '/Game/UI/A.A', package_name: '/Game/UI/A', package_path: '/Game/UI', asset_name: 'A', asset_class: 'Blueprint' };
const receipt = () => makeReceipt({ build_id: BUILD_ID, report_version: 'ue427-registry-discovery-report-v1', capabilities: ['asset_registry_discovery_v1'], operation: 'discover_registry', source: 'disk_asset_registry', load_if_needed: false, scope: 'disk-asset-registry-assets-under-package-path', complete_for_scope: true, truncated: false, limitations: ['Disk only'], discovery: { package_path: '/Game/UI', recursive: false, source: 'disk_asset_registry', assets: [asset] } });
test('discovery public boundary fails closed', () => {
  assert.throws(() => planRead({ project, target: '/Game/UI', content: 'registry' }), /Registry.*disabled/i);
});
test('discovery validates complete exact rows and directory scope without rejecting empty results', () => {
  assert.equal(parseWith(receipt(), request()).discovery.assets.length, 1);
  assert.deepEqual(parseWith({ ...receipt(), discovery: { ...receipt().discovery, assets: [] } }, request()).discovery.assets, []);
  for (const assets of [[asset, asset], [{ ...asset, package_path: '/Game/UIElse' }], [{ ...asset, object_path: '/Game/UI/B.B' }]]) assert.throws(() => parseWith({ ...receipt(), discovery: { ...receipt().discovery, assets } }, request()));
  for (const patch of [{ asset: '/Game/UI' }, { view: 'full' }, { load_if_needed: true }, { truncated: true }, { complete_for_scope: false }]) assert.throws(() => parseWith({ ...receipt(), ...patch }, request()));
  const nested = { object_path: '/Game/UI/Sub/A.A', package_name: '/Game/UI/Sub/A', package_path: '/Game/UI/Sub', asset_name: 'A', asset_class: 'Blueprint' };
  const value = { ...receipt(), discovery: { ...receipt().discovery, recursive: true, assets: [nested] } };
  assert.equal(parseWith(value, historicalRequest({ recursive: true })).discovery.assets.length, 1);
  assert.throws(() => parseWith(value, request()));
});
test('class filter is validated, negotiated, echoed and checked against every row', async () => {
  const filtered = historicalRequest({ assetClass: 'bLuEpRiNt' });
  const valid = { ...receipt(), capabilities: [...receipt().capabilities, 'asset_registry_discovery_class_filter_v1'], discovery: { ...receipt().discovery, asset_class: 'bLuEpRiNt' } };
  assert.equal(parseWith(valid, filtered).discovery.assets.length, 1);
  assert.deepEqual(parseWith({ ...valid, discovery: { ...valid.discovery, assets: [] } }, filtered).discovery.assets, []);
  for (const invalid of [receipt(), { ...valid, capabilities: receipt().capabilities }, { ...valid, discovery: { ...valid.discovery, asset_class: 'Blueprint' } }, { ...valid, discovery: { ...valid.discovery, assets: [{ ...asset, asset_class: 'Material' }] } }]) assert.throws(() => parseWith(invalid, filtered));
  assert.throws(() => parseWith(valid, request()));
});
test('discovery model output retains count and receipt not asset list', () => {
  const report = receipt();
  const summary = JSON.parse(summarize({ report, receiptPath: 'complete.json', elapsedMs: 1 }, { operation: 'discover_registry' }));
  assert.equal(summary.discovery.asset_count, 1); assert.equal(summary.receiptPath, 'complete.json'); assert.equal(summary.discovery.assets, undefined);
  assert.equal(report.discovery.assets.length, 1);
  const filteredReport = { ...report, discovery: { ...report.discovery, asset_class: 'bLuEpRiNt' } };
  assert.equal(JSON.parse(summarize({ report: filteredReport, receiptPath: 'complete.json', elapsedMs: 1 }, { operation: 'discover_registry' })).discovery.asset_class, 'bLuEpRiNt');
});

test('tag selection is immutable, validated, negotiated, and receipt shape is exact', async () => {
  const names = ['AssetBundles', 'SomeTag', 'Missing'];
  const req = historicalRequest({ tagNames: names });
  assert.deepEqual(req.tagNames, ['AssetBundles', 'SomeTag', 'Missing']);
  const tags = [{ name: 'AssetBundles', value: null }, { name: 'SomeTag', value: '' }, { name: 'Missing', value: 'value' }];
  const valid = { ...receipt(), capabilities: [...receipt().capabilities, 'asset_registry_discovery_tags_v1'], discovery: { ...receipt().discovery, tag_names: req.tagNames, assets: [{ ...asset, tags }] } };
  assert.deepEqual(parseWith(valid, req).discovery.assets[0].tags, tags);
  for (const bad of [
    receipt(), { ...valid, capabilities: receipt().capabilities },
    { ...valid, discovery: { ...valid.discovery, tag_names: ['assetbundles', 'SomeTag', 'Missing'] } },
    ...[[], tags.slice(1), [...tags].reverse(), [{ name: 'AssetBundles', value: 1 }, ...tags.slice(1)], [{ ...tags[0], extra: 1 }, ...tags.slice(1)]].map(t => ({ ...valid, discovery: { ...valid.discovery, assets: [{ ...asset, tags: t }] } })),
  ]) assert.throws(() => parseWith(bad, req));
  assert.throws(() => parseWith(valid, request()));
  assert.deepEqual(JSON.parse(summarize({ report: valid, receiptPath: 'complete.json', elapsedMs: 1 }, { operation: 'discover_registry' })).discovery.tag_names, req.tagNames);
});

test('discovery summary bounds maximum tag selection while retaining the complete receipt', async t => {
  const tagNames = Array.from({ length: 128 }, (_, i) => `Tag${String(i).padStart(3, '0')}${'x'.repeat(122)}`);
  const req = historicalRequest({ tagNames });
  const report = { ...receipt(), capabilities: [...receipt().capabilities, 'asset_registry_discovery_tags_v1'], discovery: { ...receipt().discovery, tag_names: tagNames, assets: [{ ...asset, tags: tagNames.map(name => ({ name, value: null })) }] } };
  parseWith(report, req);
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-summary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const receiptPath = resolve(root, 'complete.json');
  await writeFile(receiptPath, JSON.stringify(report));
  const text = summarize({ report, receiptPath, elapsedMs: 1 }, { operation: 'discover_registry' });
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 16 * 1024);
  assert.equal(summary.receiptPath, receiptPath);
  assert.equal(summary.discovery.tag_names_truncated, true);
  assert.ok(summary.discovery.tag_names.length < tagNames.length);
  assert.deepEqual(summary.discovery.tag_names, tagNames.slice(0, summary.discovery.tag_names.length));
  assert.equal(summary.discovery.asset_count, 1);
  assert.deepEqual(JSON.parse(await readFile(summary.receiptPath, 'utf8')).discovery.tag_names, tagNames);
});
