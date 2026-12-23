import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { callTool } from '../../mcp/ue427/run.mjs';
import { planRead } from '../../src/core/index.js';
import { fixture } from '../fixtures/mcp-fixture.mjs';
import { domainReport } from '../fixtures/support.mjs';
import { queryArtifact, queryEnvelope } from '../fixtures/query-envelope.mjs';
import { BUILD_ID } from '../../src/contract/wire.mjs';
import { parseReceipt } from '../../src/protocol.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const oldBuilds = ['UE427EditorBridge-0.12.2-cpp-query-v1', 'UE427EditorBridge-0.12.1-cpp-query-v1'];

for (const build of oldBuilds) test('old bridge permits diagnostics only over transport: ' + build, async t => {
  const { invoke, project, ready, calls, dir, disk } = fixture(t);
  const published = [];
  await installTransport(t, project, 's', request => {
    published.push(request.operation);
    return { ...ready, build_id: build, project: request.project };
  });
  const options = { ipc: true, editorRequest: undefined };
  const verify = await invoke('ue427_bridge', { action: 'verify' }, 'unavailable', options);
  assert.equal(verify.result.status, 'live_version_mismatch');
  assert.equal(verify.result.buildId, build);
  assert.equal(verify.result.expectedBuildId, BUILD_ID);
  const preflight = await invoke('ue427_bridge', { action: 'preflight' }, 'unavailable', options);
  assert.equal(preflight.result.report.runtimePreflight.compatible, false);
  assert.equal(preflight.result.report.runtimePreflight.expectedBuildId, BUILD_ID);
  await invoke('ue427_bridge', { action: 'status' }, 'unavailable', options);
  await invoke('ue427_search', { action: 'assets', session: 's', packagePath: '/Game' }, 'failed', options);
  await invoke('ue427_inspect_runtime', { action: 'state', session: 's' }, 'failed', options);
  await invoke('ue427_screenshot', { session: 's', output_path: join(dir, 'test.png') }, 'failed', options);
  await invoke('ue427_save', { session: 's', packages: ['/Game/Test'] }, 'failed', options);
  assert.deepEqual(published, Array(7).fill('status'));
  disk.installed = 'outdated_or_incompatible';
  const status = await invoke('ue427_bridge', { action: 'status' }, 'unavailable', options);
  assert.equal(status.code, 'maintenance_required');
  assert.equal(published.length, 7);
  assert.deepEqual(calls, ['check', 'check']);
});

test('approved query requires current artifact, disk, handshake and receipt agreement', async t => {
  const { invoke, project, dir, deps, calls, ready } = fixture(t);
  const build = BUILD_ID;
  const args = { session: 's', content: 'blueprint', target: '/Game/Test' };
  const { recipeId, queryHash } = planRead({ project, ...args }).queryPlan;
  const path = join(dir, 'fixture.dll');
  const manifest = join(dir, 'manifest.json');
  const options = { ipc: true, manifest };
  const image = 'simulated image';
  writeFileSync(path, image);
  function approve(bridge) {
    const entry = { ...queryArtifact, path, bridge, sha256: createHash('sha256').update(image).digest('hex'), session: 's',
      recipeId, queryHash, maxDurationMs: 10, maxOutputBytes: 4096, approvedImports: [] };
    writeFileSync(manifest, JSON.stringify({ schema: 'ue427-query-artifacts-v1', entries: [entry] }));
  }
  const original = deps.editorRequest;
  deps.editorRequest = request => {
    const value = original(request);
    if (request.operation === 'query') {
      const result = { ...domainReport({ ...request, ...request.parameters }), build_id: build };
      value.report = parseReceipt(JSON.stringify(queryEnvelope(request, result)), { request, requestId: 'test' });
    }
    return value;
  };
  approve(build);
  const preview = { ...args, action: 'validate_query' };
  assert.equal(planRead({ project, ...preview }).offline, true);
  const validated = await invoke('ue427_read', preview, 'ok', { manifest });
  assert.equal(validated.result.sha256, createHash('sha256').update(image).digest('hex'));
  assert.equal(validated.result.bridge, build);
  assert.equal(validated.result.published, false);
  assert.equal(validated.result.liveStateChecked, false);
  for (const patch of [{ session: undefined }, { content: 'blueprint.structure' }, { content: 'material.structure' }, { source: {} }]) {
    await invoke('ue427_read', { ...preview, ...patch }, 'invalid', { manifest });
  }
  writeFileSync(path, image + 'changed');
  const stale = await invoke('ue427_read', preview, 'unavailable', { manifest });
  assert.equal(stale.result.recovery.requiresLoadApproval, true);
  assert.equal(stale.result.recovery.suggestedCall.content, 'blueprint.structure');
  assert.deepEqual(calls, []);
  writeFileSync(path, image);
  const { result } = await invoke('ue427_native', { mode: 'query', ...args }, 'ok', options);
  assert.equal(result.source.build, build);
  assert.deepEqual(calls.splice(0), ['check', 'status', 'query']);
  for (const old of oldBuilds) {
    approve(old);
    await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', options);
    assert.deepEqual(calls, []);
    approve(build);
    ready.build_id = old;
    await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', options);
    assert.deepEqual(calls.splice(0), ['check', 'status']);
  }
});

test('Bridge check runs on disk while runtime preflight, status and verify require IPC', async t => {
  const { invoke, calls, ready, disk } = fixture(t);
  for (const action of ['status', 'preflight', 'verify']) await invoke('ue427_bridge', { action }, 'denied');
  assert.deepEqual(calls, []);
  assert.equal((await invoke('ue427_bridge', { action: 'check' })).result.installed, disk.installed);
  assert.deepEqual(calls.splice(0), ['check']);
  const preflight = await invoke('ue427_bridge', { action: 'preflight', session: 's' }, 'ok', { ipc: true });
  assert.equal(preflight.result.report.runtimePreflight.identity.state, 'unknown');
  assert.deepEqual(calls.splice(0), ['status']);
  assert.equal((await invoke('ue427_bridge', { action: 'status' }, 'ok', { ipc: true })).result.report.session, 's');
  assert.deepEqual(calls.splice(0), ['check', 'status']);
  ready.build_id = 'old';
  await invoke('ue427_bridge', { action: 'verify' }, 'unavailable', { ipc: true });
  assert.deepEqual(calls.splice(0), ['status']);
  await invoke('ue427_bridge', { action: 'status' }, 'unavailable', { ipc: true });
  assert.ok(!calls.includes('deploy'));
});

test('Read-only operations require a fresh matching session and the expected capability', async t => {
  const { invoke, calls, ready } = fixture(t);
  for (const [name, args] of [
    ['ue427_search', { action: 'assets', packagePath: '/Game' }],
    ['ue427_inspect_runtime', { action: 'pie_status' }],
    ['ue427_inspect_runtime', { action: 'automation_list' }],
    ['ue427_inspect_runtime', { action: 'state' }],
    ['ue427_inspect_runtime', { action: 'logs', cursor: 0 }],
  ]) {
    await invoke(name, { ...args, session: 's' }, 'denied');
    await invoke(name, args, 'invalid', { ipc: true });
    assert.deepEqual(calls, []);
    await invoke(name, { ...args, session: 's' }, 'ok', { ipc: true });
    assert.equal(calls.shift(), 'status');
    assert.equal(calls.splice(0).length, 1);
    await invoke(name, { ...args, session: 'old' }, 'failed', { ipc: true });
    assert.deepEqual(calls.splice(0), ['status']);
  }
  ready.capabilities = [];
  await invoke('ue427_inspect_runtime', { action: 'state', session: 's' }, 'failed', { ipc: true });
  assert.deepEqual(calls, ['status']);
});

test('Live reads require exactly one pinned compiled artifact and reject offline-only content', async t => {
  const { invoke, dir, project, calls, deps } = fixture(t);
  const args = { session: 's', content: 'blueprint', target: '/Game/Test' };
  const { recipeId, queryHash } = planRead({ project, ...args }).queryPlan;
  const path = join(dir, 'fixture.dll');
  const file = join(dir, 'manifest.json');
  const options = { ipc: true, manifest: file };
  const write = entries => writeFileSync(file, JSON.stringify({ schema: 'ue427-query-artifacts-v1', entries }));
  assert.equal((await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', { ipc: true })).code, 'query_artifact_unavailable');
  await invoke('ue427_native', { mode: 'query', ...args, content: 'static_mesh' }, 'invalid', { ipc: true });
  await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', options);
  const image = 'non-executable test fixture';
  const entry = { ...queryArtifact, path, sha256: createHash('sha256').update(image).digest('hex'), session: 's', recipeId, queryHash, maxDurationMs: 10, maxOutputBytes: 4096, approvedImports: [] };
  write([entry]);
  await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', options);
  writeFileSync(path, image);
  for (const entries of [[], [entry, entry], [{ ...entry, session: 'old' }], [{ ...entry, bridge: 'old' }], [{ ...entry, maxOutputBytes: 1 }], [{ ...entry, sha256: '0'.repeat(64) }]]) {
    write(entries);
    await invoke('ue427_native', { mode: 'query', ...args }, 'unavailable', options);
  }
  assert.deepEqual(calls, []);
  const original = deps.editorRequest;
  deps.editorRequest = request => {
    const value = original(request);
    if (request.operation === 'query') value.report = domainReport(request);
    return value;
  };
  write([entry]);
  const { result } = await invoke('ue427_native', { mode: 'query', ...args }, 'ok', options);
  assert.equal(result.source.project, project);
  assert.equal(result.source.requestId, 'test');
  assert.deepEqual(calls, ['check', 'status', 'query']);
});

test('independent lookups retrieve only the original request across a session change', async t => {
  const { dir, project } = fixture(t);
  const mailbox = await installTransport(t, project, 'new');
  const request_id = randomUUID();
  const args = { project, session: 'old', requestId: request_id };
  const lookup = async expected => {
    const { category, json } = await callTool('ue427_lookup', args, { root: dir, ipc: true });
    assert.equal(category, expected, json);
    return JSON.parse(json).result;
  };
  assert.equal((await lookup('unknown')).state, 'accepted');
  const receipt = { schema: 'ue427-editor-receipt-v1', request_id, project, session: 'old', status: 'ok' };
  const output = join(mailbox, 'receipts', request_id + '.json');
  writeFileSync(output, JSON.stringify(receipt));
  assert.deepEqual((await lookup('ok')).receipt, receipt);
  writeFileSync(output, JSON.stringify({ ...receipt, session: 'different' }));
  assert.ok(!(await lookup('unknown')).receipt);
  writeFileSync(output, JSON.stringify({ ...receipt, status: 'failed' }));
  await lookup('failed');
});

test('Invalid or relative manifest path in no-root mode emits uniform query_artifact_mismatch diagnostic', async t => {
  const { project, ready, disk } = fixture(t);
  const res = await callTool('ue427_native', { mode: 'query', project, session: 's', content: 'blueprint', target: '/Game/Test' }, {
    ipc: true,
    manifest: 'relative-manifest.json',
    manageBridge: () => disk,
    editorRequest: () => ({ report: ready, receiptPath: 'r.json', elapsedMs: 1 }),
  });
  assert.equal(res.category, 'unavailable', res.json);
  const body = JSON.parse(res.json);
  assert.equal(body.code, 'query_artifact_mismatch');
});

test('ue427_search action=assets forwards limit 1..100 while action=inventory rejects limit', async t => {
  const { invoke, dir, deps } = fixture(t, { ipc: true });
  const received = [];
  const original = deps.editorRequest;
  deps.editorRequest = req => {
    if (req.operation === 'search_assets') received.push(req.limit);
    return original(req);
  };
  await invoke('ue427_search', { action: 'assets', session: 's', packagePath: '/Game', limit: 10 }, 'ok');
  assert.deepEqual(received, [10]);
  await invoke('ue427_search', { action: 'assets', session: 's', packagePath: '/Game', limit: 0 }, 'invalid');
  await invoke('ue427_search', { action: 'assets', session: 's', packagePath: '/Game', limit: 101 }, 'invalid');
  await invoke('ue427_search', { action: 'inventory', roots: [{ directory: dir, mountPath: '/Game' }], limit: 10 }, 'invalid');
});
