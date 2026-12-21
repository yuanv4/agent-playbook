import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { offlineIO, performance } from '../../tools/ue427/mcp/ue427/offline.mjs';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { analyzePerformanceEvidence } from '../../tools/ue427/src/performance-evidence.mjs';
import { fixture, args as evidenceBytes } from '../fixtures/performance-evidence.mjs';
import { dataAsset } from '../fixtures/receipts.mjs';
import { callTool } from '../../tools/ue427/mcp/ue427/run.mjs';
function workspace(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-offline-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, '项目 甲');
  mkdirSync(cwd);
  const put = (name, data) => {
    const path = join(cwd, name);
    writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return path;
  };
  const invoke = async (name, args, status = 'ok') => {
    const { category, json } = await callTool(name, args, { root: cwd });
    assert.equal(category, status, json.slice(0, 600));
    const body = JSON.parse(json);
    assert.equal(body.ok, status === 'ok');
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

test('Reads historical evidence without an installed project and rejects forged or missing receipts', async t => {
  const { cwd, put, invoke } = workspace(t);
  const { source, report } = receipt(put);
  const args = { content: 'data.asset', fields: ['Speed'], source };
  const { result } = await invoke('ue427_read', args);
  assert.equal(result.freshness, 'historical');
  assert.equal(result.facts['data.asset'].properties[0].value, 1.5);
  assert.deepEqual(result.source, source);
  put('回执.json', { ...report, request_id: 'forged' });
  const failure = (await invoke('ue427_read', args, 'failed')).result;
  assert.equal(failure.status, 'failed');
  assert.equal(failure.recovery.automaticRetry, false);
  assert.equal(failure.facts, undefined);
  source.receiptPath = join(cwd, 'missing.json');
  assert.equal((await invoke('ue427_read', args, 'unavailable')).result.error.code, 'ENOENT');
  const project = put('../Demo.uproject', {});
  source.project = project;
  source.receiptPath = put('../outside.json', { ...report, project });
  assert.match((await invoke('ue427_read', args, 'failed')).result.error.message, /outside/);
  assert.equal((await invoke('ue427_read', { ...args, project }, 'invalid')).error.code, 'invalid_args');
});

test('Inventory joins validated receipts and records skipped links and bounded coverage', async t => {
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
  const args = { action: 'inventory', project, roots, receipts: [descriptor] };
  const { result } = await invoke('ue427_search', args);
  assert.deepEqual(result.entries.map(e => e.packagePath), ['/Game/Level', '/Game/Data/DA_Test']);
  assert.equal(result.entries[1].readByView[0].view, 'data');
  assert.equal(result.entries[1].current, 'unknown');
  assert.ok(result.coverage.reasons.includes('skipped_reparse'));
  assert.ok((await invoke('ue427_search', { ...args, maxDepth: 1 })).result.coverage.truncated);
  for (const denied of [
    [{ directory: root, mountPath: '/Game' }],
    [...roots, { directory: join(directory, 'Data'), mountPath: '/Other' }],
    [{ directory: join(directory, 'link'), mountPath: '/Game' }],
  ]) {
    assert.equal((await invoke('ue427_search', { action: 'inventory', project, roots: denied }, 'invalid')).error.code, 'invalid_args');
  }
});

test('Validates the original performance bytes and carries invalid samples in the result', async t => {
  const { put, invoke } = workspace(t);
  const raw = evidenceBytes(fixture());
  const paths = Object.fromEntries(Object.entries(raw).map(([key, bytes]) => [key, put(key, bytes)]));
  const relative = { csv: 'csv', log: 'log', metadata: 'metadata', observationLog: 'observationLog' };
  assert.deepEqual((await invoke('ue427_performance', relative)).result, analyzePerformanceEvidence(raw));
  const total = Object.values(raw).reduce((n, bytes) => n + bytes.length, 0);
  assert.equal((await invoke('ue427_performance', { ...paths, maxInputBytes: total })).result.conclusions.benefit, 'unverified');
  assert.equal((await invoke('ue427_performance', { ...paths, maxInputBytes: total - 1 }, 'invalid')).error.code, 'invalid_args');
  assert.equal((await invoke('ue427_performance', { ...relative, maxOutputBytes: 255 }, 'invalid')).error.code, 'invalid_args');
  assert.equal((await invoke('ue427_performance', { ...relative, maxOutputBytes: 256 }, 'failed')).result.validation.errors[0].code, 'OUTPUT_BUDGET');
  put('observationLog', 'different sample');
  assert.equal((await invoke('ue427_performance', relative, 'failed')).result.validation.errors[0].code, 'HASH_MISMATCH');
  assert.equal((await invoke('ue427_performance', { ...paths, log: put('../outside.log', raw.log) }, 'invalid')).error.code, 'invalid_args');
  const sample = fixture();
  delete sample.metadata.files.observationLogSha256;
  put('metadata', sample.metadata);
  assert.equal((await invoke('ue427_performance', { csv: 'csv', log: 'log', metadata: 'metadata' })).result.validation.state, 'valid');
});

test('Summarizes an existing CSV without a project or corroborating evidence', async t => {
  const { put, invoke } = workspace(t);
  put('frame.csv', 'EVENTS,FrameTime\n,10\n,30\n');
  const args = { action: 'summarize', csv: 'frame.csv', trimEdgeMs: 0 };
  const { result } = await invoke('ue427_performance', args);
  assert.equal(result.window.count, 2);
  assert.equal(result.window.p95Ms, 30);
  assert.equal(result.conclusions, undefined);
  assert.equal((await invoke('ue427_performance', { ...args, maxOutputBytes: 256 }, 'failed')).code, 'OUTPUT_BUDGET');
  assert.equal((await invoke('ue427_performance', { ...args, log: 'other.log' }, 'invalid')).error.code, 'invalid_args');
  assert.equal((await invoke('ue427_performance', { ...args, unknownInput: true }, 'invalid')).error.code, 'invalid_args');
  assert.equal((await invoke('ue427_performance', { ...args, csv: put('../outside.csv', '') }, 'invalid')).error.code, 'invalid_args');
});

test('Diagnoses the first causal error offline and rejects logs outside the working directory', async t => {
  const { put, invoke } = workspace(t);
  put('编译 日志.log', 'Demo.cpp(7): error C2065: missing variable\nLINK : fatal error LNK1120: 1 unresolved externals');
  const args = { action: 'diagnose_log', logPath: '编译 日志.log' };
  assert.match((await invoke('ue427_build', { ...args, logPath: '.' }, 'invalid')).error.message, /regular build log/);
  const { result } = await invoke('ue427_build', args);
  assert.equal(result.firstCausalError.code, 'C2065');
  assert.equal(result.succeeded, false);
  const outside = put('../outside.log', '');
  assert.equal((await invoke('ue427_build', { ...args, logPath: outside }, 'invalid')).error.code, 'invalid_args');
  assert.equal((await invoke('ue427_build', { ...args, logPath: outside, project: put('../Demo.uproject', {}) }, 'invalid')).error.code, 'invalid_args');
});

test('Local I/O refuses aliases, non-files, invalid UTF-8, cancellation and oversized inputs', async t => {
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

test('Offline core calls avoid editor, bridge, query preparation, builds and write permissions', async t => {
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

test('Without a workspace root, receipts stay within the project directory while performance requires absolute paths', async t => {
  const parent = mkdtempSync(join(tmpdir(), 'ue427-global-offline-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const projDir = join(parent, 'GameA');
  const receiptDir = join(projDir, 'Saved', 'UE427EditorBridge');
  const outsideDir = join(parent, 'External');
  mkdirSync(receiptDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  const project = join(projDir, 'GameA.uproject');
  writeFileSync(project, '{}');
  const report = { ...dataAsset, project: project.replaceAll('\\', '/'), load_if_needed: false };
  const insideReceipt = join(receiptDir, 'r.json');
  writeFileSync(insideReceipt, JSON.stringify(report));
  const outsideReceipt = join(outsideDir, 'other.json');
  writeFileSync(outsideReceipt, JSON.stringify(report));
  const source = { receiptPath: insideReceipt, project: report.project, asset: report.asset, session: report.session,
    build: report.build_id, requestId: report.request_id, operation: 'inspect', view: report.view, selection: { propertyNames: ['Speed'] } };

  const okRes = await callTool('ue427_read', { content: 'data.asset', fields: ['Speed'], source });
  assert.equal(okRes.category, 'ok', okRes.json);
  assert.equal(JSON.parse(okRes.json).result.facts['data.asset'].properties[0].value, 1.5);

  const deniedReceipt = await callTool('ue427_read', { content: 'data.asset', fields: ['Speed'], source: { ...source, receiptPath: outsideReceipt } });
  assert.equal(deniedReceipt.category, 'failed', deniedReceipt.json);
  assert.match(JSON.parse(deniedReceipt.json).result.error.message, /outside/);

  const csvPath = join(outsideDir, 'frames.csv');
  writeFileSync(csvPath, 'FrameTime\n10\n30\n');
  const perfOk = await callTool('ue427_performance', { action: 'summarize', csv: csvPath, trimEdgeMs: 0 });
  assert.equal(perfOk.category, 'ok', perfOk.json);
  assert.equal(JSON.parse(perfOk.json).result.window.p95Ms, 30);
  const perfRel = await callTool('ue427_performance', { action: 'summarize', csv: 'frames.csv', trimEdgeMs: 0 });
  assert.equal(perfRel.category, 'invalid');
});

test('Without a workspace root, forged source.project, relatedSources escape, and malformed receipts fail closed without leaking file contents', async t => {
  const parent = mkdtempSync(join(tmpdir(), 'ue427-forged-source-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const projDir = join(parent, 'GameA');
  const outsideDir = join(parent, 'Outside');
  mkdirSync(join(projDir, 'Content'), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  const project = join(projDir, 'GameA.uproject');
  writeFileSync(project, '{}');
  const secretText = 'TOP_SECRET_BANNER_VALUE_12345';
  const secretFile = join(outsideDir, 'secret.txt');
  writeFileSync(secretFile, secretText);
  const nonProject = join(outsideDir, 'fake.txt');
  writeFileSync(nonProject, '{}');
  const report = { ...dataAsset, project: project.replaceAll('\\', '/'), load_if_needed: false };
  const validReceipt = join(projDir, 'r.json');
  writeFileSync(validReceipt, JSON.stringify(report));
  const baseSource = {
    receiptPath: validReceipt, project: report.project, asset: report.asset, session: report.session,
    build: report.build_id, requestId: report.request_id, operation: 'inspect', view: report.view, selection: { propertyNames: ['Speed'] },
  };

  // 1. Forging source.project to a non-.uproject or missing .uproject cannot unlock sibling files.
  for (const forgedProject of [nonProject, join(outsideDir, 'Missing.uproject')]) {
    const res = await callTool('ue427_read', { content: 'data.asset', fields: ['Speed'], source: { ...baseSource, project: forgedProject, receiptPath: secretFile } });
    assert.notEqual(res.category, 'ok', res.json);
    assert.equal(res.json.includes(secretText), false, 'error must not leak target file contents');
  }

  // 2. Redirected source.project via junction is rejected.
  const linkDir = join(parent, 'LinkGame');
  symlinkSync(projDir, linkDir, 'junction');
  const redirected = await callTool('ue427_read', {
    content: 'data.asset', fields: ['Speed'],
    source: { ...baseSource, project: join(linkDir, 'GameA.uproject'), receiptPath: validReceipt },
  });
  assert.equal(redirected.category, 'invalid', redirected.json);

  // 3. Malformed JSON receipt inside the project directory must not leak leading file contents in error messages.
  const badReceipt = join(projDir, 'bad.json');
  writeFileSync(badReceipt, secretText);
  const badRes = await callTool('ue427_read', { content: 'data.asset', fields: ['Speed'], source: { ...baseSource, receiptPath: badReceipt } });
  assert.equal(badRes.category, 'failed', badRes.json);
  assert.equal(badRes.json.includes(secretText), false, 'malformed JSON error must not leak file text');
  assert.match(JSON.parse(badRes.json).result.error.message, /receipt JSON invalid/);

  // 4. relatedSources pointing outside the validated project directory is blocked.
  const outsideReceipt = join(outsideDir, 'after.json');
  writeFileSync(outsideReceipt, JSON.stringify({ ...report, request_id: 'after-req' }));
  const relatedEscape = await callTool('ue427_read', {
    content: 'data.asset', fields: ['Speed'],
    source: baseSource,
    relatedSources: [{ ...baseSource, receiptPath: outsideReceipt, requestId: 'after-req' }],
  });
  assert.notEqual(relatedEscape.category, 'ok', relatedEscape.json);

  // 5. No-root inventory works inside project directory and rejects outside roots.
  writeFileSync(join(projDir, 'Content', 'DA_One.uasset'), '');
  const invOk = await callTool('ue427_search', {
    action: 'inventory', project,
    roots: [{ directory: join(projDir, 'Content'), mountPath: '/Game' }],
  });
  assert.equal(invOk.category, 'ok', invOk.json);
  assert.equal(JSON.parse(invOk.json).result.entries.length, 1);
  const invEscape = await callTool('ue427_search', {
    action: 'inventory', project,
    roots: [{ directory: outsideDir, mountPath: '/Game' }],
  });
  assert.notEqual(invEscape.category, 'ok', invEscape.json);
});
