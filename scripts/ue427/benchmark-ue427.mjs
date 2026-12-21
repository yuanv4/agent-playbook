// Compare the public service against a second checkout.
// The host supplies receipt text or directory entries in memory. Time the complete service call.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { PREVIOUS_READ_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { dataTable } from '../../tests/fixtures/receipts.mjs';

import { existsSync } from 'node:fs';
const baselineCore = process.argv[2] && (existsSync(resolve(process.argv[2], 'tools/ue427/src/core/index.js'))
  ? resolve(process.argv[2], 'tools/ue427/src/core/index.js')
  : resolve(process.argv[2], 'src/core/index.js'));
const baseline = baselineCore && await import(pathToFileURL(baselineCore).href);
const receiptPath = resolve('benchmark.json');
const policy = { authorize: () => false, assertWritable: () => false };

function table(count) {
  const report = structuredClone(dataTable);
  for (const kind of ['row', 'property']) {
    for (const state of ['requested', 'unmatched', 'unexamined']) delete report[`${state}_${kind}_names`];
  }
  report.data.row_count = count;
  report.data.rows = Array.from({ length: count }, (_, i) => ({
    name: `Item_${i}`, properties: [{ name: 'Speed', value: i / 2 }],
  }));
  return { report, asset: report.asset, operation: 'inspect', selection: {}, content: 'data.rows' };
}

function subpaths(count) {
  const operation = 'cached_registry_subpaths';
  const asset = '/Game/UI';
  const report = {
    schema: 'ue427-editor-receipt-v1', request_id: operation, status: 'ok', project: dataTable.project,
    session: dataTable.session, build_id: PREVIOUS_READ_BUILD_ID, report_version: 'ue427-registry-cached-subpaths-report-v1',
    capabilities: ['asset_registry_cached_subpaths_v1'], operation, source: 'cached_registry_paths', load_if_needed: false,
    scope: 'cached-registry-strict-subpaths', complete_for_scope: true, truncated: false, limitations: ['historical fixture'],
    cached_subpaths: { package_path: asset, recursive: false, source: 'cached_registry_paths',
      paths: Array.from({ length: count }, (_, i) => `${asset}/P${String(i).padStart(5, '0')}`) },
  };
  return { report, asset, operation, selection: { packagePath: asset, recursive: false }, content: 'registry.subpaths' };
}

function reader(create, text, args) {
  const service = create({ policy, readReceipt: async () => text });
  return () => service.execute('ue427_read', args);
}

async function sample(run) {
  const start = performance.now();
  const result = await run();
  return { ms: performance.now() - start, result };
}

function median(times) {
  return times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
}

async function benchmarkRead({ report, asset, operation, selection, content }, maxOutputBytes) {
  const text = JSON.stringify(report);
  const source = { receiptPath, project: report.project, asset, session: report.session, build: report.build_id,
    requestId: report.request_id, operation, view: report.view ?? 'full', selection };
  const args = { source, content, maxOutputBytes };
  const current = reader(createUE427Service, text, args);
  const original = baseline && reader(baseline.createUE427Service, text, args);
  const expected = await (original ?? current)();
  assert.equal(expected.freshness, 'historical', JSON.stringify(expected.error));
  const page = expected.output.page;
  const rows = page ? `${page.returned}/${page.total}` : `all ${report.data.row_count}`;
  await compare(`${content} ${maxOutputBytes} ${rows}`, current, original, expected, maxOutputBytes);
}

async function benchmarkInventory(count) {
  const entries = Array.from({ length: count }, (_, i) => ({ name: `Item_${i}.uasset`, type: 'file' }));
  const args = { action: 'inventory', project: resolve('Example.uproject'), maxOutputBytes: 16384,
    roots: [{ mountPath: '/Game', directory: resolve('Content') }] };
  function runner(create) {
    const service = create({ policy, listDirectory: async () => ({ entries, skipped: {} }) });
    return () => service.execute('ue427_search', args);
  }
  const current = runner(createUE427Service);
  const original = baseline && runner(baseline.createUE427Service);
  const expected = await (original ?? current)();
  assert.equal(expected.counts.scannedCandidates, count);
  await compare(`inventory ${count} files`, current, original, expected, args.maxOutputBytes);
}

async function compare(label, current, original, expected, maxOutputBytes) {
  const encoded = JSON.stringify(expected);
  assert.ok(Buffer.byteLength(encoded) <= maxOutputBytes);
  const before = [], after = [];
  for (let i = 0; i < 14; i++) {
    // Alternate order, skip three warmups, compare every complete response outside the timer.
    const runs = [[current, after], [original, before]];
    for (const [run, times] of i % 2 ? runs : runs.reverse()) {
      if (!run) continue;
      const { ms, result } = await sample(run);
      assert.equal(JSON.stringify(result), encoded);
      if (i >= 3) times.push(ms);
    }
  }
  const ms = median(after);
  const previous = baseline && median(before);
  console.log(label, baseline ? `${previous.toFixed(3)} ms -> ${ms.toFixed(3)} ms (${(previous / ms).toFixed(1)}x)` : `${ms.toFixed(3)} ms`);
}

console.log(process.version, 'ue427_read and ue427_search, median of 11 calls, in-memory host');
await benchmarkRead(table(20), 16384);
await benchmarkRead(table(1200), 16384);
await benchmarkRead(table(1200), 65536);
await benchmarkRead(subpaths(4096), 16384);
await benchmarkRead(subpaths(4096), 65536);
await benchmarkInventory(2000);
await benchmarkInventory(20000);
