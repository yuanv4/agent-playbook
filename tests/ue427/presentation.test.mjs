import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { MAX_MODEL_BYTES } from '../../tools/ue427/src/contract/wire.mjs';

const hint = { operation: 'discover_registry' };
const check = (report, receiptPath) => {
  const text = summarize({ report, receiptPath, elapsedMs: 1 }, hint);
  assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_MODEL_BYTES);
  return JSON.parse(text);
};

test('unicode discovery path and large limitations stay bounded and traceable', async t => {
  const packagePath = `/Game/${'界'.repeat(1018)}`;
  assert.equal(packagePath.length, 1024);
  const limitations = ['界'.repeat(4300)];
  const report = { status: 'ok', limitations, discovery: { package_path: packagePath, recursive: true, source: 'registry', assets: [{}, {}] } };
  const root = await mkdtemp(join(tmpdir(), 'presentation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const receiptPath = join(root, 'receipt.json');
  await writeFile(receiptPath, JSON.stringify(report));
  const summary = check(report, receiptPath);
  assert.equal(summary.receiptPath, receiptPath);
  assert.deepEqual(JSON.parse(await readFile(receiptPath, 'utf8')), report);
  assert.equal(summary.discovery.package_path, packagePath);
  assert.equal(summary.discovery.asset_count, 2);
  assert.ok(summary.omitted_metadata?.includes('limitations') || JSON.stringify(summary.limitations) === JSON.stringify(limitations));
  assert.equal(report.limitations, limitations);
});

test('truncated maintenance diagnostics preserve receipt provenance', () => {
  for (const role of ['status_handshake', 'inspection_failure']) {
    const report = { status: 'maintenance_required', maintenance: { receipt_role: role, diagnostic: '界'.repeat(100000) } };
    for (const path of ['receipt.json', '界'.repeat(100000)]) {
      const summary = check(report, path);
      if (path === 'receipt.json') {
        assert.equal(summary.receipt_role, role);
        assert.equal(summary.receiptPath, path);
      } else {
        assert.equal(summary.receiptPath, '');
        assert.equal(summary.receipt_role, undefined);
        assert.equal(summary.maintenance?.receipt_role, undefined);
        assert.equal(summary.receiptPathTruncated, true);
      }
    }
  }
  const shortDiagnostic = check({ status: 'maintenance_required', maintenance: { receipt_role: 'status_handshake' }, diagnostic: 'x'.repeat(100000) }, '界'.repeat(100000));
  assert.equal(shortDiagnostic.receiptPath, '');
  assert.equal(shortDiagnostic.receiptPathTruncated, true);
  assert.equal(shortDiagnostic.maintenance?.receipt_role, undefined);
  const untrusted = check({ status: 'maintenance_required', maintenance: { receipt_role: 'invented', diagnostic: 'x'.repeat(100000) } }, 'receipt');
  assert.equal(untrusted.receipt_role, undefined);
});

test('tiny summary budget never leaves a receipt path without its role', async () => {
  const wire = `export const MAX_MODEL_BYTES = 64; export const ALL_SUMMARY_KEYS = []; export const SUMMARY_COMMON_KEYS = []; export const summaryKeysFor = () => [];`;
  const wireUrl = `data:text/javascript;base64,${Buffer.from(wire).toString('base64')}`;
  const source = (await readFile(new URL('../../tools/ue427/src/presentation.mjs', import.meta.url), 'utf8')).replace("'./contract/wire.mjs'", JSON.stringify(wireUrl));
  const { summarize: tiny } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const text = tiny({ report: { status: 'maintenance_required', maintenance: { receipt_role: 'status_handshake', diagnostic: 'x'.repeat(100000) } }, receiptPath: '界'.repeat(100000), elapsedMs: 1 });
  assert.ok(Buffer.byteLength(text) <= 64);
  const result = JSON.parse(text);
  assert.ok(!result.receiptPath || result.receipt_role === 'status_handshake');
  assert.equal(result.receiptPathTruncated, true);
});

test('extreme metadata and receipt paths produce bounded JSON with explicit omissions', () => {
  const report = { status: 'ok', limitations: ['x'.repeat(50000)], discovery: { package_path: '界'.repeat(50000), recursive: true, source: 'registry', assets: [] }, graphs: [{}] };
  const summary = check(report, '界'.repeat(50000));
  assert.equal(summary.receiptPathTruncated, true);
  assert.equal(summary.truncated, true);
  assert.equal(summary.discovery.omitted, true);
  assert.ok(summary.omitted_metadata.includes('limitations'));
  assert.ok(summary.discovery.omitted_metadata.includes('package_path'));
  for (const receiptPath of ['a' + '😀'.repeat(20000), '\u0000'.repeat(20000), '\\'.repeat(20000)]) {
    const result = check(report, receiptPath);
    assert.equal(result.receiptPathTruncated, true);
    assert.ok(receiptPath.startsWith(result.receiptPath));
    assert.equal(/[\uD800-\uDBFF]$/.test(result.receiptPath), false);
    assert.equal(result.discovery.omitted, true);
    assert.ok(result.discovery.omitted_metadata.includes('package_path'));
  }
});
