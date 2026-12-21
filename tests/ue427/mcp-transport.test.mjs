import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { callTool } from '../../tools/ue427/mcp/ue427/run.mjs';
import { fixture } from '../fixtures/mcp-fixture.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

async function invoke(root, name, args, expected = 'ok', options) {
  const { category, json } = await callTool(name, args, { root, ipc: true, confirm: () => true, ...options });
  assert.equal(category, expected, json);
  return JSON.parse(json);
}

test('simulated Editor retains PIE and Automation runs across independent tool calls', async t => {
  const { dir, project, ready } = fixture(t);
  const runs = new Map();
  const submitted = [];
  const mailbox = await installTransport(t, project, 's', request => {
    if (request.operation === 'status') return ready;
    const { action, run_id } = request.play;
    const [scope, task] = action.split('_');
    submitted.push(action);
    const stop = task === 'stop';
    if (task === 'start' || task === 'run') runs.set(scope, `${scope}-id`);
    const id = runs.get(scope);
    if (!id || (stop && id !== run_id)) return { status: 'error', error: 'run_id_mismatch' };
    const data = scope === 'pie' ? { pie: { active: true, paused: false, simulating: false, world_name: 'UEDPIE_Test',
      state: stop ? 'stopping' : 'running', owned_by_bridge: true, run_id: id, stop_requested: stop }, started_requested: true } :
      { automation: { run_id: id, state: 'running', cancel_requested: stop, total_tests: 1, completed_tests: 0, passed_tests: 0, failed_tests: 0, current_test: 'Test', results: [] } };
    return { ...ready, ...data, action, status: 'ok', stop_requested: stop, stopped: false };
  });
  const editor = { project, session: 's' };
  for (const section of ['pie', 'automation']) {
    const start = section === 'pie' ? { action: 'pie_start' } : { action: 'automation_run', tests: ['Fixture.Test'] };
    const before = await invoke(dir, 'ue427_play', { ...editor, ...start });
    const id = before.result.report[section].run_id;
    const observed = await invoke(dir, 'ue427_play', { ...editor, action: section + '_status' });
    assert.equal(observed.result.report[section].run_id, id);
    const stop = { ...editor, action: section + '_stop' };
    await invoke(dir, 'ue427_play', { ...stop, run_id: 'wrong' }, 'failed');
    const after = (await invoke(dir, 'ue427_play', { ...stop, run_id: id })).result.report;
    assert.equal(after.stop_requested, true);
    assert.equal(after.stopped, false);
  }
  const endpoint = resolve(mailbox, 'endpoint.json');
  writeFileSync(endpoint, JSON.stringify({ ...JSON.parse(readFileSync(endpoint, 'utf8')), session: 'new' }));
  await invoke(dir, 'ue427_play', { ...editor, action: 'pie_stop', run_id: 'pie-id' }, 'invalid');
  assert.equal(submitted.length, 8);
});

test('published save times out without a replay, then a subsequent call retrieves the late receipt', async t => {
  const { dir, project, ready } = fixture(t);
  const saves = [];
  const mailbox = await installTransport(t, project, 's', req => {
    if (req.operation === 'status') return ready;
    saves.push(req);
  });
  const args = { action: 'save', project, session: 's', packages: ['/Game/Fixture'] };
  const { error } = await invoke(dir, 'ue427_edit', args, 'unknown', { timeout: 700 });
  assert.equal(saves.length, 1);
  assert.equal(error.requestId, saves[0].request_id);
  assert.equal(error.recovery.outcome, 'unknown');
  assert.equal(error.session, 's');
  assert.equal(error.recovery.publication, 'published');
  assert.equal(error.code, 'timeout');
  assert.ok(error.receiptPath);
  const receipt = { ...ready, schema: 'ue427-editor-receipt-v1', request_id: error.requestId, status: 'ok', saved: saves[0].packages, failed: [], skipped: [] };
  writeFileSync(resolve(mailbox, 'receipts', error.requestId + '.json'), JSON.stringify(receipt));
  const lookup = await invoke(dir, 'ue427_lookup', { project, session: 's', requestId: error.requestId });
  assert.deepEqual(lookup.result.receipt.saved, ['/Game/Fixture']);
  assert.equal(saves.length, 1);
});

test('cancelling after submission retains the request ID and does not submit another save', async t => {
  const { project, ready, invoke, deps } = fixture(t);
  const controller = new AbortController();
  deps.signal = controller.signal;
  delete deps.editorRequest;
  const saves = [];
  await installTransport(t, project, 's', req => {
    if (req.operation === 'status') return ready;
    saves.push(req.request_id);
    controller.abort();
  });
  const result = await invoke('ue427_edit', { action: 'save', session: 's', packages: ['/Game/Fixture'] }, 'unknown', { ipc: true });
  assert.deepEqual(saves, [result.error.requestId]);
  assert.equal(result.error.code, 'cancelled');
  assert.equal(result.error.recovery.outcome, 'unknown');
  assert.equal(result.error.recovery.replayAllowed, false);
  assert.equal(result.project, project);
  assert.ok(result.error.receiptPath);
});
