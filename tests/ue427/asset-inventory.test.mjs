import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { inventoryAssets, inventoryArguments, INVENTORY_LIMITS } from '../../tools/ue427/src/asset-inventory.mjs';
import { full, defaults, dataTable, dataAsset, niagaraSystem } from '../fixtures/receipts.mjs';
import { HISTORICAL_DATA_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { readOfflineObservation } from '../../tools/ue427/src/protocol.mjs';

const project = full.project;
const root = path.resolve('synthetic-root');
const file = name => ({ name, type: 'file' });
const dir = name => ({ name, type: 'directory' });
const descriptor = (receipt, view = receipt.view) => ({ receiptPath: path.join(root, `${receipt.request_id}.json`), asset: receipt.asset, session: receipt.session, build: receipt.build_id, requestId: receipt.request_id, view });
const input = extra => ({ project, roots: [{ mountPath: '/Game', directory: root }], ...extra });
function host(entries, receipts = {}) {
  return { listDirectory: async directory => ({ entries: entries[directory] ?? [], skipped: {} }), readReceipt: async p => JSON.stringify(receipts[p]) };
}

test('catalogs only safe package candidates and attaches exact validated observations', async () => {
  const d = descriptor(full);
  const h = host({ [root]: [file('BP_Test.uasset'), file('ignored.txt'), file('bad.name.uasset'), file('../escape.uasset'), dir('Data')], [path.join(root, 'Data')]: [file('DT_Test.UMAP')] }, { [d.receiptPath]: full });
  const result = await inventoryAssets(input({ receipts: [d] }), h);
  assert.deepEqual(result.entries.map(e => e.packagePath), ['/Game/BP_Test', '/Game/Data/DT_Test']);
  assert.equal(result.entries[0].identity, 'candidate_file_only');
  assert.equal(result.entries[0].readByView[0].completeForScope, true);
  assert.equal(result.entries[0].residentAtObservation[0].state, 'already_loaded');
  assert.equal(result.entries[0].current, 'unknown');
  assert.equal(result.coverage.complete, false);
  assert.ok(result.coverage.reasons.includes('invalid_entry'));
});

test('collisions including omitted candidates prevent evidence attachment', async () => {
  const d = descriptor(full);
  const h = host({ [root]: [file('BP_Test.uasset'), file('bp_test.umap')] }, { [d.receiptPath]: full });
  const r = await inventoryAssets(input({ receipts: [d], maxCandidates: 1 }), h);
  assert.equal(r.entries[0].ambiguous, true);
  assert.equal(r.entries[0].readByView.length, 0);
  assert.equal(r.unmatchedReceipts[0].reason, 'ambiguous_package');
  assert.equal(r.counts.scannedCandidates, 2);
  assert.equal(r.counts.returnedEntries, 1);
  assert.equal(r.counts.omittedEntries, 1);
});

test('rejects mismatched identities and validates filtered and Niagara receipts', async () => {
  const receipts = [defaults, dataTable, niagaraSystem].map((r, i) => ({ ...r, request_id: `id${i}` }));
  const ds = receipts.map((r, i) => descriptor(r, i === 2 ? 'niagara' : r.view));
  const h = host({ [root]: [file('BP_Test.uasset'), dir('Data'), dir('FX')], [path.join(root, 'Data')]: [file('DT_Test.uasset')], [path.join(root, 'FX')]: [file('NS_Test.uasset')] }, Object.fromEntries(ds.map((d, i) => [d.receiptPath, receipts[i]])));
  const r = await inventoryAssets(input({ receipts: ds }), h);
  assert.equal(r.unmatchedReceipts.length, 0);
  assert.equal(r.entries.reduce((n, e) => n + e.readByView.length, 0), 3);
  const dataRead = r.entries.find(e => e.packagePath === '/Game/Data/DT_Test').readByView[0];
  assert.deepEqual(dataRead.reportedSelection.requested_property_names, receipts[1].requested_property_names);
  assert.deepEqual(dataRead.reportedSelection.requested_row_names, receipts[1].requested_row_names);
  const niagaraRead = r.entries.find(e => e.packagePath === '/Game/FX/NS_Test').readByView[0];
  assert.deepEqual(niagaraRead.reportedSelection.requested_sections, receipts[2].requested_sections);
  assert.deepEqual(niagaraRead.reportedSelection.requested_object_paths, receipts[2].requested_object_paths);
  receipts[0].project = project.toLowerCase();
  const mismatch = await inventoryAssets(input({ receipts: [ds[0]] }), h);
  assert.equal(mismatch.unmatchedReceipts[0].reason, 'invalid_receipt');
});

test('world observations never assert residency and package-only world assets use their object path', async () => {
  const world = { schema: full.schema, request_id: 'world', status: 'ok', project, session: full.session, build_id: full.build_id, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1'], complete_for_scope: true, limitations: ['snapshot'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [] } };
  const d = descriptor(world);
  const result = await inventoryAssets(input({ receipts: [d] }), host({ [root]: [file('Map.umap')] }, { [d.receiptPath]: world }));
  assert.equal(result.entries[0].readByView.length, 1);
  assert.equal(result.entries[0].residentAtObservation[0].state, 'unknown');
  const mismatched = { ...world, world: { ...world.world, object_path: '/Game/map.map', package_name: '/Game/map' } };
  const rejected = await inventoryAssets(input({ receipts: [d] }), host({ [root]: [file('Map.umap')] }, { [d.receiptPath]: mismatched }));
  assert.equal(rejected.entries[0].readByView.length, 0);
  assert.equal(rejected.unmatchedReceipts[0].reason, 'canonical_object_path_missing');
});

test('validates all arguments before I/O and snapshots nested values', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const args = input({ receipts: [] });
  const h = { listDirectory: async () => { await gate; return { entries: [file('A.uasset')], skipped: {} }; }, readReceipt: async () => '' };
  const pending = inventoryAssets(args, h);
  args.roots[0].mountPath = '/Changed'; release();
  assert.equal((await pending).entries[0].packagePath, '/Game/A');
  let calls = 0;
  await assert.rejects(inventoryAssets(input({ roots: [{ mountPath: '/Game', directory: root, extra: 1 }] }), { listDirectory: () => { calls++; }, readReceipt() {} }), TypeError);
  assert.equal(calls, 0);
  assert.throws(() => inventoryArguments(input({ roots: [{ mountPath: '/Game', directory: root }, { mountPath: '/Game', directory: path.join(root, 'child') }] })), TypeError);
  assert.throws(() => inventoryArguments(input({ receipts: Array(33).fill(descriptor(full)) })), TypeError);
});

test('supports Unicode paths, rejects unsafe directory names, and preserves exact joins', async () => {
  const receipt = { ...full, asset: '/游戏/角色/英雄.英雄', request_id: 'unicode' };
  const d = descriptor(receipt);
  const visited = [];
  const h = host({ [root]: [dir('角色'), dir('C:escape'), dir('bad:name'), dir('CON.txt'), dir('COM¹'), dir('trailing.'), file('坏.名.uasset')], [path.join(root, '角色')]: [file('英雄.uasset')] }, { [d.receiptPath]: receipt });
  const list = h.listDirectory;
  h.listDirectory = async (...args) => { visited.push(args[0]); return list(...args); };
  const result = await inventoryAssets(input({ roots: [{ mountPath: '/游戏', directory: root }], receipts: [d] }), h);
  assert.deepEqual(result.entries.map(e => e.packagePath), ['/游戏/角色/英雄']);
  assert.equal(result.entries[0].readByView.length, 1);
  assert.deepEqual(visited, [root, path.join(root, '角色')]);
  assert.ok(result.coverage.reasons.includes('invalid_package_path'));
  assert.ok(result.coverage.reasons.includes('invalid_entry'));
  const collisionReceipt = { ...full, asset: '/游戏/角色/英雄A.英雄A', request_id: 'collision' };
  const cd = descriptor(collisionReceipt);
  const collision = await inventoryAssets(input({ roots: [{ mountPath: '/游戏', directory: root }], receipts: [cd] }), host({ [root]: [dir('角色')], [path.join(root, '角色')]: [file('英雄A.uasset'), file('英雄a.umap')] }, { [cd.receiptPath]: collisionReceipt }));
  assert.ok(collision.entries.every(e => e.ambiguous && e.readByView.length === 0));
  assert.equal(collision.unmatchedReceipts[0].reason, 'ambiguous_package');
});

test('catalog needs receipt access only when receipts are supplied', async () => {
  let calls = 0;
  const h = { listDirectory: async () => { calls++; return { entries: [file('A.uasset')], skipped: {} }; } };
  assert.equal((await inventoryAssets(input({}), h)).entries.length, 1);
  await assert.rejects(inventoryAssets(input({ receipts: [descriptor(full)] }), h), TypeError);
  assert.equal(calls, 1);
});

test('accepts validated package-only observations without inventing an object', async () => {
  const receipt = { ...full, asset: '/Game/BP_Test', request_id: 'package' };
  const d = descriptor(receipt);
  const raw = JSON.stringify(receipt);
  assert.equal(readOfflineObservation(raw, () => ({ request: { operation: 'inspect', view: 'full', project, asset: d.asset, session: d.session }, requestId: d.requestId, build: d.build })).asset, d.asset);
  const result = await inventoryAssets(input({ receipts: [d] }), host({ [root]: [file('BP_Test.uasset')] }, { [d.receiptPath]: receipt }));
  assert.equal(result.entries[0].readByView[0].object, 'package');
  assert.equal(result.unmatchedReceipts.length, 0);
});

test('attributes access failures and skips to each root', async () => {
  const other = path.resolve('other-synthetic-root');
  const h = { listDirectory: async directory => {
    if (directory === root) return { entries: [dir('A'), dir('B')], skipped: { reparse: 2, outsideRoot: 1, aliases: 1 } };
    if (directory === other) return { entries: [], skipped: {} };
    throw Object.assign(new Error(), { code: 'FS_PERMISSION_DENIED' });
  } };
  const result = await inventoryAssets(input({ roots: [{ mountPath: '/Game', directory: root }, { mountPath: '/Other', directory: other }] }), h);
  assert.deepEqual(new Set(result.scope.roots[0].reasons), new Set(['skipped_reparse', 'skipped_outside_root', 'directory_alias_skipped', 'FS_PERMISSION_DENIED']));
  assert.deepEqual(result.scope.roots[1].reasons, []);
  assert.equal(result.scope.roots[0].access, 'unknown');
  assert.ok(result.limitations.some(s => /view\/scope/.test(s) && /plugin/i.test(s)));
});

test('distinguishes missing and invalid receipts and limits historical data to DataTables', async () => {
  const table = { ...dataTable, build_id: HISTORICAL_DATA_BUILD_ID, request_id: 'table' };
  const asset = { ...dataAsset, build_id: HISTORICAL_DATA_BUILD_ID, request_id: 'asset' };
  const missing = descriptor({ ...full, request_id: 'missing' });
  const invalid = descriptor({ ...full, request_id: 'invalid' });
  const ds = [descriptor(table), descriptor(asset), missing, invalid];
  const h = host({ [root]: [dir('Data')], [path.join(root, 'Data')]: [file('DT_Test.uasset'), file('DA_Test.uasset')] }, { [ds[0].receiptPath]: table, [ds[1].receiptPath]: asset });
  const read = h.readReceipt;
  h.readReceipt = async p => { if (p === missing.receiptPath) throw Object.assign(new Error(), { code: 'FS_NOT_FOUND' }); if (p === invalid.receiptPath) return '{}'; return read(p); };
  const result = await inventoryAssets(input({ receipts: ds }), h);
  assert.equal(result.entries.find(e => e.packagePath.endsWith('DT_Test')).readByView.length, 1);
  assert.deepEqual(result.unmatchedReceipts.map(r => r.reason), ['invalid_receipt', 'FS_NOT_FOUND', 'invalid_receipt']);
  let calls = 0;
  await assert.rejects(inventoryAssets(input({ receipts: [{ ...descriptor(table), view: 'registry' }] }), { listDirectory() { calls++; }, readReceipt() { calls++; } }), TypeError);
  assert.equal(calls, 0);
});

test('entry budget stops before pending directories and roots without inventing access failures', async () => {
  const otherRoot = `${root}-other`;
  const calls = [];
  const h = { listDirectory: async directory => {
    calls.push(directory);
    if (directory !== root) throw Object.assign(new Error('must not probe after budget'), { code: 'FS_PERMISSION_DENIED' });
    return { entries: [file('A.uasset'), dir('B')], skipped: {} };
  } };
  const result = await inventoryAssets(input({ roots: [{ directory: root, mountPath: '/Game' }, { directory: otherRoot, mountPath: '/Other' }], maxEntries: 2 }), h);
  assert.deepEqual(calls, [root]);
  assert.equal(result.entries.length, 1);
  assert.equal(result.coverage.truncated, true);
  assert.ok(result.coverage.reasons.includes('maxEntries'));
  assert.ok(!result.coverage.reasons.includes('FS_PERMISSION_DENIED'));
  assert.deepEqual(result.scope.roots[0].reasons, ['maxEntries']);
  assert.equal(result.scope.roots[1].access, 'unknown');
  assert.deepEqual(result.scope.roots[1].reasons, ['maxEntries']);
  const exact = await inventoryAssets(input({ maxEntries: 1 }), host({ [root]: [file('Only.uasset')] }));
  assert.equal(exact.coverage.truncated, false);
  assert.ok(!exact.coverage.reasons.includes('maxEntries'));
});

test('unreadable receipt targets preserve candidates and other observations', async () => {
  const d = descriptor(full);
  for (const code of ['FS_NOT_REGULAR_FILE', 'FS_IO_ERROR', 'FS_NOT_TEXT']) {
    const h = host({ [root]: [file('BP_Test.uasset')] });
    h.readReceipt = async () => { throw Object.assign(new Error('unreadable receipt'), { code }); };
    const result = await inventoryAssets(input({ receipts: [d] }), h);
    assert.equal(result.entries.length, 1);
    assert.equal(result.unmatchedReceipts[0].reason, code);
    assert.equal(result.coverage.complete, false);
  }
});

test('reports missing roots, bounds output, rejects large receipts and propagates abort', async () => {
  const missing = await inventoryAssets(input({}), { listDirectory: async () => { throw Object.assign(new Error(), { code: 'FS_NOT_FOUND' }); }, readReceipt: async () => '' });
  assert.equal(missing.scope.roots[0].access, 'unknown');
  assert.ok(missing.coverage.reasons.includes('FS_NOT_FOUND'));
  const big = await inventoryAssets(input({ maxOutputBytes: 4096 }), host({ [root]: Array.from({ length: 80 }, (_, i) => file(`Asset_${i}.uasset`)) }));
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 4096);
  assert.ok(big.counts.omittedEntries > 0);
  assert.equal(big.counts.omittedEntries, big.counts.scannedCandidates - big.counts.returnedEntries);
  const both = await inventoryAssets(input({ maxOutputBytes: 4096, maxCandidates: 30 }), host({ [root]: Array.from({ length: 80 }, (_, i) => file(`Asset_${i}.uasset`)) }));
  assert.ok(both.coverage.reasons.includes('maxCandidates') && both.coverage.reasons.includes('output_budget'));
  assert.equal(both.counts.omittedEntries, 80 - both.counts.returnedEntries);
  const d = descriptor(full);
  await assert.rejects(inventoryAssets(input({ receipts: [d] }), { listDirectory: async () => ({ entries: [], skipped: {} }), readReceipt: async () => 'x'.repeat(INVENTORY_LIMITS.maxInputBytes + 1) }), RangeError);
  const controller = new AbortController();
  const h = { listDirectory: async () => { controller.abort(); return { entries: [], skipped: {} }; }, readReceipt: async () => '' };
  await assert.rejects(inventoryAssets(input({}), h, { signal: controller.signal }), { name: 'AbortError' });
});
