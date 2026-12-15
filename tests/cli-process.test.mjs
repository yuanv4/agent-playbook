import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { runCliProcess } from './subprocess.mjs';
import { fixture } from './cli-fixture.mjs';
import { installTransport } from './support-v2-transport.mjs';

// Each child starts from an empty CLI state. Only this test harness supplies a simulated user.
const child = [
  `import {run} from '${new URL('../src/cli/run.mjs', import.meta.url).href}'`,
  'const {exitCode,json}=await run(process.argv.slice(1), {confirm: () => true})',
  'process.exitCode=exitCode',
  'process.stdout.write(json)',
].join('\n');

async function invoke(cwd, args, expected = 0) {
  const result = await runCliProcess(process.execPath, ['--input-type=module', '-e', child, ...args], { cwd });
  assert.equal(result.status, expected, result.stdout);
  return JSON.parse(result.stdout);
}

test('simulated Editor retains PIE and Automation runs across separate CLI invocations', async t => {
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
  writeFileSync(resolve(dir, 'run.json'), JSON.stringify({ tests: ['Fixture.Test'] }));
  for (const section of ['pie', 'automation']) {
    const start = section === 'pie' ? ['pie_start'] : ['automation_run', '--input', 'run.json'];
    const before = await invoke(dir, ['play', ...start, '--session', 's', '--confirm']);
    const id = before.result.report[section].run_id;
    const observed = await invoke(dir, ['play', section + '_status', '--session', 's', '--ipc']);
    assert.equal(observed.result.report[section].run_id, id);
    const stop = ['play', section + '_stop', '--session', 's', '--confirm', '--run-id'];
    await invoke(dir, [...stop, 'wrong'], 5);
    const after = (await invoke(dir, [...stop, id])).result.report;
    assert.equal(after.stop_requested, true);
    assert.equal(after.stopped, false);
  }
  const endpoint = resolve(mailbox, 'endpoint.json');
  writeFileSync(endpoint, JSON.stringify({ ...JSON.parse(readFileSync(endpoint, 'utf8')), session: 'new' }));
  await invoke(dir, ['play', 'pie_stop', '--session', 's', '--confirm', '--run-id', 'pie-id'], 2);
  assert.equal(submitted.length, 8);
});

test('published save times out without a replay, then another process retrieves the late receipt', async t => {
  const { dir, project, ready } = fixture(t);
  const saves = [];
  const mailbox = await installTransport(t, project, 's', req => {
    if (req.operation === 'status') return ready;
    saves.push(req);
  });
  writeFileSync(resolve(dir, 'save.json'), JSON.stringify({ packages: ['/Game/Fixture'] }));
  const { error } = await invoke(dir, ['edit', 'save', '--session', 's', '--input', 'save.json', '--confirm', '--timeout-ms', '700'], 6);
  assert.equal(saves.length, 1);
  assert.equal(error.requestId, saves[0].request_id);
  assert.equal(error.recovery.outcome, 'unknown');
  assert.equal(error.session, 's');
  assert.equal(error.recovery.publication, 'published');
  assert.equal(error.code, 'timeout');
  assert.ok(error.receiptPath);
  const receipt = { ...ready, schema: 'ue427-editor-receipt-v1', request_id: error.requestId, status: 'ok', saved: saves[0].packages, failed: [], skipped: [] };
  writeFileSync(resolve(mailbox, 'receipts', error.requestId + '.json'), JSON.stringify(receipt));
  const lookup = await invoke(dir, ['lookup', '--session', 's', '--request-id', error.requestId, '--ipc']);
  assert.deepEqual(lookup.result.receipt.saved, ['/Game/Fixture']);
  assert.equal(saves.length, 1);
});

test('cancelling after submission retains the request ID and does not submit another save', async t => {
  const { project, ready, cli, deps } = fixture(t);
  const controller = new AbortController();
  deps.signal = controller.signal;
  delete deps.editorRequest;
  const saves = [];
  await installTransport(t, project, 's', req => {
    if (req.operation === 'status') return ready;
    saves.push(req.request_id);
    controller.abort();
  });
  const result = await cli(['edit', 'save', '--session', 's', '--confirm'], 6, { packages: ['/Game/Fixture'] });
  assert.deepEqual(saves, [result.error.requestId]);
  assert.equal(result.error.code, 'cancelled');
  assert.equal(result.error.recovery.outcome, 'unknown');
  assert.equal(result.error.recovery.replayAllowed, false);
  assert.equal(result.project, project);
  assert.ok(result.error.receiptPath);
});
