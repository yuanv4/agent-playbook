import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createAutoMaintenance } from '../../tools/ue427/src/auto-maintenance.js';
import { BUNDLED_BUILD_ID } from '../../tools/ue427/src/bridge-compatibility.js';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { createRequest } from '../../tools/ue427/src/request.mjs';
import { withRecovery } from '../../tools/ue427/src/errors.mjs';
import { CAPABILITIES, makeRequest } from '../fixtures/support.mjs';

const project = path.resolve('Test.uproject');
const request = (overrides = {}) => makeRequest({ project, ...overrides });
const checked = (overrides = {}) => ({ outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [], ...overrides });
const prepared = { outcome: 'prepared', editorCount: 1 };

function fixture({ check = {}, live = {}, manager, request: requestHandler } = {}) {
  const calls = [];
  const run = createAutoMaintenance({
    async manageBridge(input, options) {
      calls.push(input.action);
      if (manager) return manager(input, options);
      return input.action === 'check'
        ? checked(check)
        : { outcome: input.action === 'prepare' ? 'prepared' : 'deployed', editorCount: check.editorCount ?? 1 };
    },
    async editorRequest(value, options) {
      calls.push(value);
      if (requestHandler) return requestHandler(value, options);
      return { report: { status: value.operation === 'status' ? 'ready' : 'ok', session: 'session-1', build_id: BUNDLED_BUILD_ID, capabilities: CAPABILITIES, ...live }, receiptPath: 'real-receipt', elapsedMs: 4 };
    },
  });
  return { run, calls };
}
test('read preflight rejects every non-read operation before disk checks or mailbox calls', async () => {
  for (const operation of ['edit_blueprint', 'edit_data_table', 'discover_registry', 'cached_registry_subpaths', 'unknown']) {
    const { run, calls } = fixture();
    await assert.rejects(run({ project, operation }), TypeError);
    assert.deepEqual(calls, []);
  }
});
for (const installed of ['current_unverified', 'cache_verified']) test(`healthy ${installed}: check, handshake, session-bound inspect without mutation`, async () => {
  const { run, calls } = fixture({ check: { installed } });
  const result = await run(request({ view: 'functions', memberNames: ['Foo'], loadIfNeeded: false }), {});
  assert.equal(calls.length, 3);
  assert.equal(calls[0], 'check');
  assert.equal(calls[1].operation, 'status');
  assert.equal(calls[2].operation, 'inspect');
  assert.equal(calls[2].session, 'session-1');
  assert.equal(calls[2].view, 'functions');
  assert.deepEqual(calls[2].memberNames, ['Foo']);
  assert.equal(calls[2].loadIfNeeded, false);
  assert.equal(result.report.autoMaintenance.live, 'verified');
  assert.equal(result.elapsedMs, 4);
});
for (const kind of ['project_plugin', 'engine_copy', 'project_copy', 'additional_copy']) test(`plugin conflict stops before handshake/build/deploy ${kind}`, async () => {
  const { run, calls } = fixture({ check: { conflicts: [{ kind, path: `/fixture/${kind}` }] } });
  const result = await run(request());
  assert.deepEqual(calls, ['check']);
  assert.equal(result.report.maintenance.reason, 'plugin_conflict');
  assert.match(result.report.nextAction, /manually/);
});
for (const receiptPath of ['busy-inspect-receipt', undefined]) test(`busy inspect reports its own receipt path ${String(receiptPath)} without retry`, async () => {
  const { run, calls } = fixture({
    request: async (value) => {
      if (value.operation === 'status') {
        return { report: { status: 'ready', session: 'session-1', build_id: BUNDLED_BUILD_ID, capabilities: CAPABILITIES }, receiptPath: 'handshake', elapsedMs: 1 };
      }
      throw Object.assign(new Error('Editor rejected inspection: pie_active'), { code: 'editor_busy', nativeError: 'pie_active', requestId: 'inspect-id', recovery: { publication: 'published', outcome: 'rejected', replayAllowed: false }, ...(receiptPath === undefined ? {} : { receiptPath }) });
    },
  });
  const result = await run(request(), {});
  assert.equal(result.report.maintenance.reason, 'editor_busy');
  assert.equal(result.receiptPath, receiptPath ?? '');
  assert.equal(result.report.receiptPath, receiptPath ?? '');
  assert.equal(result.report.maintenance.receipt_role, receiptPath ? 'inspection_failure' : undefined);
  assert.equal(JSON.parse(summarize(result)).maintenance.receipt_role, receiptPath ? 'inspection_failure' : undefined);
  assert.match(result.report.maintenance.busy, /pie_active/);
  assert.deepEqual(JSON.parse(summarize(result)).maintenance.failure, { code: 'editor_busy', nativeError: 'pie_active', requestId: 'inspect-id', recovery: { publication: 'published', outcome: 'rejected', replayAllowed: false } });
  assert.match(result.report.nextAction, /not retried/);
  assert.deepEqual(calls.map((call) => call.operation ?? call), ['check', 'status', 'inspect']);
});
test('large native busy errors retain model-visible classification and recovery', async () => {
  const nativeError = '错误'.repeat(20000);
  const error = withRecovery(Object.assign(new Error(nativeError), { code: 'editor_busy', nativeError }), { published: true, operation: 'inspect', requestId: 'inspect-id', receiptPath: 'inspect-receipt', receiptReceived: true });
  const { run, calls } = fixture({ request: async value => {
    if (value.operation === 'status') return { report: { status: 'ready', session: 'session-1', build_id: BUNDLED_BUILD_ID, capabilities: CAPABILITIES }, receiptPath: 'handshake', elapsedMs: 1 };
    throw error;
  } });
  const text = summarize(await run(request()));
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 16384);
  assert.equal(summary.maintenance.reason, 'editor_busy');
  assert.equal(summary.maintenance.failure.code, 'editor_busy');
  assert.equal(summary.maintenance.failure.nativeErrorOmitted, true);
  assert.equal(summary.maintenance.failure.nativeError, undefined);
  assert.equal(summary.maintenance.failure.requestId, 'inspect-id');
  assert.deepEqual(summary.maintenance.failure.recovery, error.recovery);
  assert.equal(summary.receiptPath, 'inspect-receipt');
  assert.equal(error.nativeError, nativeError);
  assert.deepEqual(calls.map(call => call.operation ?? call), ['check', 'status', 'inspect']);
});

test('busy status handshake propagates its original error and receipt without retry', async () => {
  const error = Object.assign(new Error('Editor rejected status: editor_busy'), {
    code: 'editor_busy',
    receiptPath: 'busy-status-receipt',
    requestId: 'busy-status-request-id',
  });
  const { run, calls } = fixture({ request: async () => { throw error; } });
  await assert.rejects(run(request()), (actual) => {
    assert.strictEqual(actual, error);
    assert.equal(actual.code, 'editor_busy');
    assert.equal(actual.receiptPath, 'busy-status-receipt');
    assert.equal(actual.requestId, 'busy-status-request-id');
    return true;
  });
  assert.deepEqual(calls.map((call) => call.operation ?? call), ['check', 'status']);
});
test('status returns the one fresh handshake', async () => {
  const { run, calls } = fixture();
  const result = await run(request({ operation: 'status' }));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].operation, 'status');
  assert.equal(result.report.status, 'ready');
  assert.equal(result.receiptPath, 'real-receipt');
});
test('expected session applied before handshake and preserved for inspect', async () => {
  const { run, calls } = fixture();
  await run(request({ session: 'session-1' }));
  assert.equal(calls[1].session, 'session-1');
  assert.equal(calls[2].session, 'session-1');
});
for (const check of [{ installed: 'missing' }, { installed: 'outdated_or_incompatible' }, { pluginEnabled: false }, { installed: 'missing', editorCount: 0 }]) test(`unhealthy disk never prepares or deploys ${JSON.stringify(check)}`, async () => {
  const { run, calls } = fixture({ check });
  const result = await run(request(), { allowMaintenance: true, approve: () => assert.fail('no approval') });
  assert.deepEqual(calls, ['check']);
  assert.equal(result.report.maintenance.reason, 'explicit_maintenance_required');
  assert.match(result.report.nextAction, /current bridge/i);
  assert.equal(result.receiptPath, '');
  assert.equal(result.report.maintenance.receipt_role, undefined);
});test('current disk with stopped Editor returns start action without timeout', async () => {
  const { run, calls } = fixture({ check: { editorCount: 0 } });
  assert.equal((await run(request())).report.maintenance.reason, 'start_editor_required');
  assert.deepEqual(calls, ['check']);
});
for (const live of [{ build_id: 'old' }, { capabilities: [] }, { status: 'not-ready' }]) test(`stale live never prepares or deploys ${JSON.stringify(live)}`, async () => {
  const { run, calls } = fixture({ live });
  const result = await run(request(), { allowMaintenance: true });
  assert.deepEqual(calls.map(call => call.operation ?? call), ['check', 'status']);
  assert.equal(result.report.maintenance.reason, 'explicit_maintenance_required');
  assert.equal(result.report.maintenance.live.expectedBuildId, BUILD_ID);
  if (live.build_id === 'old') assert.match(result.report.nextAction, /does not match the MCP server/);
  assert.equal(result.receiptPath, 'real-receipt');
  assert.equal(result.report.maintenance.receipt_role, 'status_handshake');
  const summary = JSON.parse(summarize(result));
  assert.equal(summary.receiptPath, 'real-receipt');
  assert.equal(summary.maintenance.receipt_role, 'status_handshake');
});
test('server_build_mismatch from check preserves restart nextAction', async () => {
  const check = {
    outcome: 'failed',
    errorCode: 'server_build_mismatch',
    error: 'stale MCP process',
    nextAction: 'Restart or reconnect the ue427 MCP server in the host so the running JS service matches the on-disk bundle, then run check again.',
  };
  const { run, calls } = fixture({ manager: async () => check });
  const result = await run(request());
  assert.equal(result.report.maintenance.reason, 'check_failed');
  assert.equal(result.report.nextAction, check.nextAction);
  assert.deepEqual(calls, ['check']);
});
for (const result of [{ outcome: 'failed', errorCode: 'engine_not_found' }, { installed: 'current_unverified' }, null]) test(`check fails closed ${JSON.stringify(result)}`, async () => {
  const { run, calls } = fixture({ manager: async () => result });
  assert.equal((await run(request())).report.maintenance.reason, 'check_failed');
  assert.deepEqual(calls, ['check']);
});
test('thrown manager error is a structured diagnostic', async () => {
  const { run } = fixture({ manager: async () => { throw Error('probe failed'); } });
  assert.equal((await run(request())).report.maintenance.check.error, 'probe failed');
});
test('cancellation before and after check stops further work', async () => {
  const controller = new AbortController(); controller.abort();
  const { run, calls } = fixture();
  await assert.rejects(run(request(), { signal: controller.signal }), /cancelled/);
  assert.deepEqual(calls, []);
  const second = new AbortController();
  const f = fixture({ manager: async () => { second.abort(); return checked(); } });
  await assert.rejects(f.run(request(), { signal: second.signal }), /cancelled/);
  assert.deepEqual(f.calls, ['check']);
});for (const failingOperation of ['status', 'inspect']) test(`${failingOperation} timeout never builds or replays`, async () => {
  const { run, calls } = fixture({ request: async (value) => {
    if (value.operation === failingOperation) throw Error('receipt timed out; request was not replayed');
    return { report: { status: 'ready', session: 's', build_id: BUNDLED_BUILD_ID, capabilities: CAPABILITIES }, receiptPath: 'receipt', elapsedMs: 1 };
  } });
  await assert.rejects(run(request()), /timed out/);
  assert.equal(calls.filter((call) => typeof call === 'string').length, 1);
  assert.equal(calls.filter((call) => typeof call === 'object' && call.operation === failingOperation).length, 1);
});
