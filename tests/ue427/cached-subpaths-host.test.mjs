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
const req = (extra = {}) => ({ operation: 'cached_registry_subpaths', ...args, recursive: false, loadIfNeeded: false, ...extra });
const receipt = (paths = ['/Game/UI/A', '/Game/UI/B']) => makeReceipt({ build_id: BUILD_ID, report_version: 'ue427-registry-cached-subpaths-report-v1', capabilities: ['asset_registry_cached_subpaths_v1'], operation: 'cached_registry_subpaths', source: 'cached_registry_paths', load_if_needed: false, scope: 'cached-registry-strict-subpaths', complete_for_scope: true, truncated: false, limitations: ['Memory snapshot only'], cached_subpaths: { package_path: '/Game/UI', recursive: false, source: 'cached_registry_paths', paths } });
test('cached paths public boundary fails closed', () => {
  assert.throws(() => planRead({ project, target: '/Game/UI', content: 'registry' }), /Registry.*disabled/i);
});
test('cached path receipt requires exact scoped ordered unique paths', () => {
  assert.deepEqual(parseWith(receipt([]), req()).cached_subpaths.paths, []);
  assert.deepEqual(parseWith(receipt(), req()).cached_subpaths.paths, ['/Game/UI/A', '/Game/UI/B']);
  for (const paths of [['/Game/UI'], ['/Game/UIElse/A'], ['/Game/UI/A/B'], ['/Game/UI/A', '/game/ui/a'], ['/Game/UI/B', '/Game/UI/A'], ['/Game/UI/A//B']]) assert.throws(() => parseWith(receipt(paths), req()));
  const spaced = ['/Game/UI/ Leading', '/Game/UI/A B', '/Game/UI/Trailing '];
  assert.deepEqual(parseWith(receipt(spaced), req()).cached_subpaths.paths, spaced);
  const nested = receipt(['/Game/UI/A B/C D']); nested.cached_subpaths.recursive = true;
  assert.deepEqual(parseWith(nested, req({ recursive: true })).cached_subpaths.paths, ['/Game/UI/A B/C D']);
  for (const path of ['/Game/UI/A B/C', '/Game/UI/A//B', '/Game/UI/A/', '/Game/UI/../B', '/Game/UI/A\\B', '/Game/UI/A\tB', '/Game/UI/A\u0000B', '/Game/UI/A?B', '/Game/UI/A:B']) {
    assert.throws(() => parseWith(receipt([path]), req()), path);
  }
  assert.throws(() => parseWith(receipt(['/Game/UI/A B', '/game/ui/a b']), req()));
  for (const patch of [{ source: 'disk_asset_registry' }, { truncated: true }, { asset: '/Game/UI' }, { capabilities: [] }, { load_if_needed: true }, { complete_for_scope: false }]) assert.throws(() => parseWith({ ...receipt(), ...patch }, req()));
  const summary = JSON.parse(summarize({ report: receipt(), receiptPath: 'full.json', elapsedMs: 1 }, { operation: 'cached_registry_subpaths' }));
  assert.equal(summary.cached_subpaths.path_count, 2); assert.equal(summary.cached_subpaths.paths, undefined); assert.equal(summary.receiptPath, 'full.json');
});
test('cached path comparison folds ASCII only, not distinct Unicode letters', () => {
  const paths = ['/Game/UI/Ä', '/Game/UI/ä'];
  assert.deepEqual(parseWith(receipt(paths), req()).cached_subpaths.paths, paths);
  const value = receipt(['/Game/Ä/Child']);
  value.cached_subpaths.package_path = '/Game/Ä';
  assert.deepEqual(parseWith(value, req({ packagePath: '/Game/Ä' })).cached_subpaths.paths, ['/Game/Ä/Child']);
  value.cached_subpaths.paths = ['/Game/ä/Child'];
  assert.throws(() => parseWith(value, req({ packagePath: '/Game/Ä' })));
  value.cached_subpaths.package_path = '/Game/ä';
  assert.throws(() => parseWith(value, req({ packagePath: '/Game/Ä' })));
});