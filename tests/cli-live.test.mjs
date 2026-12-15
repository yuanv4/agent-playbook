import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runCliProcess } from './subprocess.mjs';
import { planRead } from '../src/core/index.js';
import { fixture } from './cli-fixture.mjs';
import { domainReport } from './support.mjs';
import { queryArtifact } from './fixtures/query-envelope.mjs';
import { installTransport } from './support-v2-transport.mjs';

test('CLI separates disk, explicit IPC, runtime preflight, status and verify', async t => {
  const { cli, calls, ready, disk } = fixture(t);
  for (const action of ['status', 'preflight', 'verify']) await cli(['bridge', action], 3);
  assert.deepEqual(calls, []);
  assert.equal((await cli(['bridge', 'check'])).result.installed, disk.installed);
  assert.deepEqual(calls.splice(0), ['check']);
  const preflight = await cli(['bridge', 'preflight', '--ipc', '--session', 's']);
  assert.equal(preflight.result.report.runtimePreflight.identity.state, 'unknown');
  assert.deepEqual(calls.splice(0), ['status']);
  assert.equal((await cli(['bridge', 'status', '--ipc'])).result.report.session, 's');
  assert.deepEqual(calls.splice(0), ['check', 'status']);
  ready.build_id = 'old';
  await cli(['bridge', 'verify', '--ipc'], 4);
  assert.deepEqual(calls.splice(0), ['status']);
  await cli(['bridge', 'status', '--ipc'], 4);
  assert.ok(!calls.includes('deploy'));
});

test('CLI read-only operations require a fresh matching session and the expected capability', async t => {
  const { cli, calls, ready } = fixture(t);
  for (const args of [['search', 'assets', '--package-path', '/Game'], ['play', 'pie_status'], ['play', 'automation_list'], ['inspect', 'state'], ['inspect', 'logs', '--cursor', '0']]) {
    await cli([...args, '--session', 's'], 3);
    await cli([...args, '--ipc'], 2);
    assert.deepEqual(calls, []);
    await cli([...args, '--session', 's', '--ipc']);
    assert.equal(calls.shift(), 'status');
    assert.equal(calls.splice(0).length, 1);
    await cli([...args, '--session', 'old', '--ipc'], 5);
    assert.deepEqual(calls.splice(0), ['status']);
  }
  ready.capabilities = [];
  await cli(['inspect', 'state', '--session', 's', '--ipc'], 5);
  assert.deepEqual(calls, ['status']);
});

test('CLI reads only a pinned, exact, single compiled artifact and keeps live-disabled content offline', async t => {
  const { cli, dir, project, calls, deps } = fixture(t);
  const args = { session: 's', content: 'blueprint', target: '/Game/Test' };
  const { recipeId, queryHash } = planRead({ project, ...args }).queryPlan;
  const path = join(dir, 'fixture.dll');
  const file = join(dir, 'manifest.json');
  const request = ['read', '--ipc', '--manifest', file];
  const write = entries => writeFileSync(file, JSON.stringify({ schema: 'ue427-query-artifacts-v1', entries }));
  assert.equal((await cli(['read', '--ipc'], 4, args)).code, 'query_artifact_unavailable');
  await cli(['read', '--ipc'], 2, { ...args, content: 'static_mesh' });
  await cli(request, 4, args);
  const image = 'non-executable test fixture';
  const entry = { ...queryArtifact, path, sha256: createHash('sha256').update(image).digest('hex'), session: 's', recipeId, queryHash, maxDurationMs: 10, maxOutputBytes: 4096, approvedImports: [] };
  write([entry]);
  await cli(request, 4, args);
  writeFileSync(path, image);
  for (const entries of [[], [entry, entry], [{ ...entry, session: 'old' }], [{ ...entry, bridge: 'old' }], [{ ...entry, maxOutputBytes: 1 }], [{ ...entry, sha256: '0'.repeat(64) }]]) {
    write(entries);
    await cli(request, 4, args);
  }
  assert.deepEqual(calls, []);
  const original = deps.editorRequest;
  deps.editorRequest = request => {
    const value = original(request);
    if (request.operation === 'query') value.report = domainReport(request);
    return value;
  };
  write([entry]);
  const { result } = await cli(request, 0, args);
  assert.equal(result.source.project, project);
  assert.equal(result.source.requestId, 'test');
  assert.deepEqual(calls, ['check', 'status', 'query']);
});

test('separate CLI processes only look up the original request across a session change', async t => {
  const { dir, project } = fixture(t);
  const mailbox = await installTransport(t, project, 'new');
  const request_id = randomUUID();
  const args = [resolve(import.meta.dirname, '../src/cli/ue427.mjs'), 'lookup', '--ipc', '--session', 'old', '--request-id', request_id];
  const lookup = async expected => {
    const { status, stdout } = await runCliProcess(process.execPath, args, { cwd: dir });
    assert.equal(status, expected, stdout);
    return JSON.parse(stdout).result;
  };
  assert.equal((await lookup(6)).state, 'accepted');
  const receipt = { schema: 'ue427-editor-receipt-v1', request_id, project, session: 'old', status: 'ok' };
  const output = join(mailbox, 'receipts', request_id + '.json');
  writeFileSync(output, JSON.stringify(receipt));
  assert.deepEqual((await lookup(0)).receipt, receipt);
  writeFileSync(output, JSON.stringify({ ...receipt, session: 'different' }));
  assert.ok(!(await lookup(6)).receipt);
  writeFileSync(output, JSON.stringify({ ...receipt, status: 'failed' }));
  await lookup(5);
});
