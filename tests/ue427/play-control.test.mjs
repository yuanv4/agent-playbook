import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BUILD_ID, CAPABILITIES, mountFixture as mount, tool } from '../fixtures/support.mjs';

const project = 'C:/Temp/Sample/Sample.uproject';
const session = '11111111-1111-4111-8111-111111111111';
const requestId = '33333333-3333-4333-8333-333333333333';

test('ue427_play builds valid PIE and Automation requests and rejects invalid inputs', () => {
  const startReq = publicRequest('ue427_play', { project, session, action: 'pie_start', simulate: false });
  assert.equal(startReq.operation, 'play_control');
  assert.equal(startReq.play.action, 'pie_start');

  const stopReq = publicRequest('ue427_play', { project, session, action: 'pie_stop', run_id: 'run-1' });
  assert.equal(stopReq.play.run_id, 'run-1');

  const runAuto = publicRequest('ue427_play', { project, session, action: 'automation_run', tests: ['Stage4b.LatentPass'], match_prefix: false });
  assert.deepEqual(runAuto.play.tests, ['Stage4b.LatentPass']);

  assert.throws(() => publicRequest('ue427_play', { project, session, action: 'pie_status', simulate: true }), /pie_status fields/);
  assert.throws(() => publicRequest('ue427_play', { project, session, action: 'automation_run', tests: [] }), /automation_run tests/);
  assert.throws(() => publicRequest('ue427_play', { project, session, action: 'bad_action' }), /invalid play control action/);
});

test('parseReceipt enforces honest stop semantics on pie_stop and automation_stop', () => {
  const pieStopReq = publicRequest('ue427_play', { project, session, action: 'pie_stop' });
  const honestStopping = {
    schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory',
    status: 'ok', build_id: BUILD_ID, capabilities: ['play_control_v1'],
    action: 'pie_stop', stop_requested: true, stopped: false,
    pie: { active: true, simulating: false, paused: false, world_name: 'UEDPIE_0_Untitled', state: 'stopping', owned_by_bridge: true, run_id: 'r1', stop_requested: true },
  };
  assert.equal(parseReceipt(JSON.stringify(honestStopping), { requestId, project, request: pieStopReq }).stopped, false);
  assert.throws(() => parseReceipt(JSON.stringify({ ...honestStopping, stopped: true }), { requestId, project, request: pieStopReq }), /cannot report stopped=true/);
  assert.throws(() => parseReceipt(JSON.stringify({ ...honestStopping, stopped: true, pie: { ...honestStopping.pie, active: false, state: 'starting' } }), { requestId, project, request: pieStopReq }), /cannot report stopped=true/);

  const autoStopReq = publicRequest('ue427_play', { project, session, action: 'automation_stop' });
  const honestAutoStopping = {
    schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory',
    status: 'ok', build_id: BUILD_ID, capabilities: ['play_control_v1'],
    action: 'automation_stop', stop_requested: true, stopped: false,
    automation: { run_id: 'a1', state: 'running', cancel_requested: true, total_tests: 2, completed_tests: 0, passed_tests: 0, failed_tests: 0, current_test: 'T1', results: [] },
  };
  assert.equal(parseReceipt(JSON.stringify(honestAutoStopping), { requestId, project, request: autoStopReq }).stopped, false);
  assert.throws(() => parseReceipt(JSON.stringify({ ...honestAutoStopping, stopped: true }), { requestId, project, request: autoStopReq }), /cannot report stopped=true/);
});

test('ue427_play fails closed in read-only preset and executes in auto preset', async () => {
  const fakeEditor = async (req) => {
    if (req.operation === 'status') {
      return { report: { status: 'ready', project, session, build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'play_control_v1'] }, receiptPath: 's.json', elapsedMs: 1 };
    }
    return {
      report: {
        status: 'ok', project, session, build_id: BUILD_ID, capabilities: ['play_control_v1'],
        action: 'pie_status',
        pie: { active: false, simulating: false, paused: false, world_name: '', state: 'idle', owned_by_bridge: false, run_id: '', stop_requested: false },
      },
      receiptPath: 'p.json',
      elapsedMs: 1,
    };
  };
  const ro = mount('allowed-once', { editorRequest: fakeEditor }, 'read-only');
  await assert.rejects(() => tool(ro, 'ue427_play').execute({ project, session, action: 'pie_start' }, { agent: { id: 'a1', session: { id: 's1' } }, callId: 'c1' }));
  const rw = mount('allowed-once', { editorRequest: fakeEditor }, 'auto');
  const st = await tool(rw, 'ue427_play').execute({ project, session, action: 'pie_status' }, { agent: { id: 'a1', session: { id: 's1' } }, callId: 'c2' });
  assert.equal(st.report.pie.state, 'idle');
});
