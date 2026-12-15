import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { offlineIO, performance } from '../src/cli/offline.mjs';
import { createUE427Service } from '../src/core/index.js';
import { analyzePerformanceEvidence } from '../src/performance-evidence.mjs';
import { fixture, args as evidenceBytes } from './fixtures/performance-evidence.mjs';
import { dataAsset } from './fixtures/receipts.mjs';
import { runNode } from './subprocess.mjs';

const bin = resolve(import.meta.dirname, '../src/cli/ue427.mjs');
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ue427-offline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, '项目 甲');
  mkdirSync(cwd);
  const put = (name, data) => {
    const path = join(cwd, name);
    writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return path;
  };
  const invoke = (args, input, status = 0) => {
    if (input) args = [...args, '--input', put('参数 文件.json', input)];
    const child = runNode([bin, ...args], { cwd, env: {} });
    assert.equal(child.status, status, child.stderr + child.stdout.slice(0, 600));
    const body = JSON.parse(child.stdout);
    assert.equal(body.command, args[0]);
    assert.equal(body.ok, status === 0);
    return body;
  };
  return { root, cwd, put, invoke };
}

function receipt(put, project = dataAsset.project) {
  const report = { ...dataAsset, project, load_if_needed: false };
  const descriptor = { receiptPath: put('回执.json', report), asset: report.asset, session: report.session,
    build: report.build_id, requestId: report.request_id, view: report.view };
  const source = { ...descriptor, project, operation: 'inspect', selection: { propertyNames: ['Speed'] } };
  return { report, descriptor, source };
}

test('CLI reads historical evidence without an installed project and rejects forged or missing receipts', t => {
  const { cwd, put, invoke } = workspace(t);
  const { source, report } = receipt(put);
  const args = { content: 'data.asset', fields: ['Speed'], source };
  const { result } = invoke(['read'], args);
  assert.equal(result.freshness, 'historical');
  assert.equal(result.facts['data.asset'].properties[0].value, 1.5);
  assert.deepEqual(result.source, source);
  put('回执.json', { ...report, request_id: 'forged' });
  const failure = invoke(['read'], args, 5).result;
  assert.equal(failure.status, 'failed');
  assert.equal(failure.recovery.automaticRetry, false);
  assert.equal(failure.facts, undefined);
  source.receiptPath = join(cwd, 'missing.json');
  assert.equal(invoke(['read'], args, 4).result.error.code, 'ENOENT');
  const project = put('../Demo.uproject', {});
  source.project = project;
  source.receiptPath = put('../outside.json', { ...report, project });
  assert.match(invoke(['read'], args, 5).result.error.message, /outside/);
  assert.equal(invoke(['read', '--project', project], args).result.freshness, 'historical');
});

test('CLI inventory joins validated receipts and records skipped links and bounded coverage', t => {
  const { cwd, root, put, invoke } = workspace(t);
  const project = put('Demo.uproject', {}).replaceAll('\\', '/');
  const { descriptor } = receipt(put, project);
  const directory = join(cwd, 'Content');
  mkdirSync(join(directory, 'Data'), { recursive: true });
  put('Content/Data/DA_Test.uasset', '');
  put('Content/Level.umap', '');
  put('../outside.uasset', '');
  symlinkSync(root, join(directory, 'link'), 'junction');
  const roots = [{ directory, mountPath: '/Game' }];
  const args = { project, roots, receipts: [descriptor] };
  const cmd = ['search', 'inventory'];
  const { result } = invoke(cmd, args);
  assert.deepEqual(result.entries.map(e => e.packagePath), ['/Game/Level', '/Game/Data/DA_Test']);
  assert.equal(result.entries[1].readByView[0].view, 'data');
  assert.equal(result.entries[1].current, 'unknown');
  assert.ok(result.coverage.reasons.includes('skipped_reparse'));
  assert.ok(invoke(cmd, { ...args, maxDepth: 1 }).result.coverage.truncated);
  for (const denied of [
    [{ directory: root, mountPath: '/Game' }],
    [...roots, { directory: join(directory, 'Data'), mountPath: '/Other' }],
    [{ directory: join(directory, 'link'), mountPath: '/Game' }],
  ]) {
    assert.equal(invoke(cmd, { project, roots: denied }, 2).error.code, 'invalid_args');
  }
});

test('CLI validates the original performance bytes and carries invalid samples in the result', t => {
  const { put, invoke } = workspace(t);
  const raw = evidenceBytes(fixture());
  const paths = Object.fromEntries(Object.entries(raw).map(([key, bytes]) => [key, put(key, bytes)]));
  const cmd = ['performance', '--csv', 'csv', '--log', 'log', '--metadata', 'metadata', '--observation-log', 'observationLog'];
  assert.deepEqual(invoke(cmd).result, analyzePerformanceEvidence(raw));
  const total = Object.values(raw).reduce((n, bytes) => n + bytes.length, 0);
  assert.equal(invoke(['performance'], { ...paths, maxInputBytes: total }).result.conclusions.benefit, 'unverified');
  assert.equal(invoke(['performance'], { ...paths, maxInputBytes: total - 1 }, 2).error.code, 'invalid_args');
  assert.equal(invoke([...cmd, '--max-output-bytes', '255'], undefined, 2).error.code, 'invalid_args');
  assert.equal(invoke([...cmd, '--max-output-bytes', '256'], undefined, 5).result.validation.errors[0].code, 'OUTPUT_BUDGET');
  put('observationLog', 'different sample');
  assert.equal(invoke(cmd, undefined, 5).result.validation.errors[0].code, 'HASH_MISMATCH');
  assert.equal(invoke(['performance'], { ...paths, log: put('../outside.log', raw.log) }, 2).error.code, 'invalid_args');
  const sample = fixture();
  delete sample.metadata.files.observationLogSha256;
  put('metadata', sample.metadata);
  assert.equal(invoke(['performance', '--csv', 'csv', '--log', 'log', '--metadata', 'metadata']).result.validation.state, 'valid');
});

test('CLI diagnoses the first causal error offline and rejects logs outside the working directory', t => {
  const { put, invoke } = workspace(t);
  put('编译 日志.log', 'Demo.cpp(7): error C2065: missing variable\nLINK : fatal error LNK1120: 1 unresolved externals');
  const cmd = ['build', 'diagnose_log', '--log-path'];
  const { result } = invoke([...cmd, '编译 日志.log']);
  assert.equal(result.firstCausalError.code, 'C2065');
  assert.equal(result.succeeded, false);
  const outside = put('../outside.log', '');
  assert.equal(invoke([...cmd, outside], undefined, 2).error.code, 'invalid_args');
  assert.equal(invoke([...cmd, outside, '--project', put('../Demo.uproject', {})], undefined, 2).error.code, 'invalid_args');
});

test('local I/O refuses aliases, non-files, invalid UTF-8, cancellation and oversized inputs', async t => {
  const { cwd, put } = workspace(t);
  const { readReceipt, listDirectory } = offlineIO(cwd);
  const path = put('data', '字');
  assert.equal(await readReceipt(path, { maxInputBytes: 3 }), '字');
  await assert.rejects(readReceipt(path, { maxInputBytes: 2 }), RangeError);
  await assert.rejects(readReceipt(cwd, { maxInputBytes: 3 }), /regular file/);
  await assert.rejects(readReceipt(put('invalid', Buffer.from([0xff])), { maxInputBytes: 3 }), TypeError);
  await assert.rejects(readReceipt(path, { maxInputBytes: 3, signal: AbortSignal.abort() }), { name: 'AbortError' });
  const dir = join(cwd, 'content');
  mkdirSync(dir);
  await assert.rejects(listDirectory(cwd, { rootPath: dir }), /outside/);
  await listDirectory(dir, { rootPath: dir });
  assert.equal((await listDirectory(dir, { rootPath: dir })).skipped.aliases, 1);
  symlinkSync(cwd, join(dir, 'alias'), 'junction');
  await assert.rejects(readReceipt(join(dir, 'alias', 'data'), { maxInputBytes: 3 }), /redirected/);
  const args = { csv: path, log: path, metadata: put('metadata', Buffer.alloc(65537)) };
  await assert.rejects(performance(args, cwd), RangeError);
  await assert.rejects(performance({ ...args, maxInputBytes: 64 * 1024 * 1024 + 1 }, cwd), /budget/);
});

test('offline core calls avoid editor, bridge, query preparation, builds and write permissions', async t => {
  const { cwd, put } = workspace(t);
  const project = put('Demo.uproject', {});
  const { source } = receipt(put, project);
  const unexpected = t.mock.fn(() => assert.fail('Unexpected live operation'));
  const core = createUE427Service({
    ...offlineIO(cwd), editorRequest: unexpected, manageBridge: unexpected, prepareQuery: unexpected,
    buildDependencies: { runProcess: unexpected, registryEngine: unexpected, findEditorPids: unexpected },
    policy: { authorize: req => req.viewOnly && req.action === 'diagnose_log', assertWritable: unexpected },
  });
  assert.equal((await core.execute('ue427_read', { source })).identity.requestId, source.requestId);
  await core.execute('ue427_search', { action: 'inventory', project, roots: [{ directory: cwd, mountPath: '/Game' }] });
  const log = await core.execute('ue427_build', { action: 'diagnose_log', logPath: put('build.log', 'Build succeeded') });
  assert.equal(log.succeeded, true);
  assert.equal(unexpected.mock.callCount(), 0);
});
