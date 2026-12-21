import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BUILD_ID, CAPABILITIES, mountFixture as mount, tool } from '../fixtures/support.mjs';

const project = 'C:/Temp/Sample/Sample.uproject';
const session = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';

test('ue427_inspect_runtime builds bounded logs and state requests and rejects invalid inputs', () => {
  const logsReq = publicRequest('ue427_inspect_runtime', {
    project, session, action: 'logs', cursor: 10, max_entries: 50, max_bytes: 4096,
    min_verbosity: 'warning', categories: ['LogTemp'], contains: 'marker',
  });
  assert.equal(logsReq.operation, 'inspect_runtime');
  assert.equal(logsReq.runtime.action, 'logs');
  assert.equal(logsReq.runtime.cursor, 10);

  const stateReq = publicRequest('ue427_inspect_runtime', {
    project, session, action: 'state', package_prefix: '/Game/UI/', max_blueprints: 25, only_with_issues: false,
  });
  assert.equal(stateReq.operation, 'inspect_runtime');
  assert.equal(stateReq.runtime.action, 'state');
  assert.equal(stateReq.runtime.only_with_issues, false);

  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'logs', max_bytes: 128 }), /max_bytes/);
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'logs', package_prefix: '/Game/' }), /logs fields/);
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'state', cursor: 0 }), /state fields/);
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'state', package_prefix: 'Game/' }), /package_prefix/);
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'unknown' }), /unsupported/);
});

test('validateReceipt accepts valid runtime inspect logs and state receipts and rejects side-effect claims', () => {
  const logsReq = publicRequest('ue427_inspect_runtime', { project, session, action: 'logs', cursor: 0 });
  const validLogs = {
    schema: 'ue427-editor-receipt-v1',
    request_id: requestId,
    project,
    session,
    source: 'editor_memory',
    status: 'ok',
    build_id: BUILD_ID,
    capabilities: ['runtime_inspect_v1'],
    action: 'logs',
    compiled_by_request: false,
    loaded_by_request: false,
    pie_started_by_request: false,
    cursor_in: 0,
    next_cursor: 2,
    head_seq: 2,
    earliest_seq: 1,
    cursor_gap: false,
    truncated: false,
    truncated_reason: 'none',
    returned_bytes: 210,
    entries: [{ seq: 2, timestamp: '2026-12-07T03:00:00.000Z', category: 'LogTemp', verbosity: 'display', message: 'hello' }],
  };
  assert.equal(parseReceipt(JSON.stringify(validLogs), { requestId, project, request: logsReq }).action, 'logs');
  assert.throws(() => parseReceipt(JSON.stringify({ ...validLogs, compiled_by_request: true }), { requestId, project, request: logsReq }), /zero implicit/);
  assert.throws(() => parseReceipt(JSON.stringify({ ...validLogs, action: 'state' }), { requestId, project, request: logsReq }), /action mismatch/);

  const stateReq = publicRequest('ue427_inspect_runtime', { project, session, action: 'state' });
  const validState = {
    schema: 'ue427-editor-receipt-v1',
    request_id: requestId,
    project,
    session,
    source: 'editor_memory',
    status: 'ok',
    build_id: BUILD_ID,
    capabilities: ['runtime_inspect_v1'],
    action: 'state',
    compiled_by_request: false,
    loaded_by_request: false,
    pie_started_by_request: false,
    editor_busy: false,
    busy_reason: '',
    pie: { active: false, simulating: false, paused: false, world_name: '', owned_by_bridge: false, run_id: '' },
    editor_world: { valid: true, name: 'Untitled', package: '/Temp/Untitled_0', dirty: false },
    log_buffer: { earliest_seq: 1, head_seq: 5, buffered_entries: 5, buffered_bytes: 640 },
    compile_diagnostics: { package_prefix: '/Game/', only_with_issues: true, total_loaded_matching: 0, returned_blueprints: 0, truncated: false, blueprints: [] },
  };
  assert.equal(parseReceipt(JSON.stringify(validState), { requestId, project, request: stateReq }).action, 'state');
});

test('ue427_inspect_runtime executes through host policy after live capability check', async () => {
  const seen = [];
  const mounted = mount('allowed-once', {
    async editorRequest(req) {
      seen.push(req.operation);
      if (req.operation === 'status') {
        return {
          report: { status: 'ready', project, session, build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'runtime_inspect_v1'] },
          receiptPath: 'status.json',
          elapsedMs: 1,
        };
      }
      return {
        report: {
          status: 'ok', project, session, build_id: BUILD_ID, capabilities: ['runtime_inspect_v1'],
          action: 'logs', compiled_by_request: false, loaded_by_request: false, pie_started_by_request: false,
          cursor_in: 0, next_cursor: 1, head_seq: 1, earliest_seq: 1, cursor_gap: false,
          truncated: false, truncated_reason: 'none', returned_bytes: 120,
          entries: [{ seq: 1, timestamp: '2026-12-07T03:00:00.000Z', category: 'LogTemp', verbosity: 'display', message: 'ping' }],
        },
        receiptPath: 'logs.json',
        elapsedMs: 2,
      };
    },
  });
  const def = tool(mounted, 'ue427_inspect_runtime');
  const res = await def.execute({ project, session, action: 'logs', cursor: 0 }, { agent: { id: 'a1', session: 's1' }, callId: 'c1' });
  assert.deepEqual(seen, ['status', 'inspect_runtime']);
  assert.equal(res.report.entries[0].message, 'ping');
});

test('ue427_inspect_runtime screenshot requires absolute .png path, blocks read-only preset, and validates receipt', async () => {
  const ssReq = publicRequest('ue427_inspect_runtime', {
    project, session, action: 'screenshot', output_path: 'C:/Temp/shot.png', target: 'pie', overwrite: true,
  });
  assert.equal(ssReq.runtime.action, 'screenshot');
  assert.equal(ssReq.runtime.output_path, 'C:/Temp/shot.png');
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'screenshot', output_path: 'relative.png' }), /output_path/);
  assert.throws(() => publicRequest('ue427_inspect_runtime', { project, session, action: 'screenshot', output_path: 'C:/Temp/shot.jpg' }), /output_path/);

  const validShot = {
    schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory',
    status: 'ok', build_id: BUILD_ID, capabilities: ['runtime_inspect_v1'],
    action: 'screenshot', compiled_by_request: false, loaded_by_request: false, pie_started_by_request: false,
    wrote_file: true, output_path: 'C:/Temp/shot.png', captured_target: 'pie', width: 1280, height: 720, bytes: 12345, format: 'png',
  };
  assert.equal(parseReceipt(JSON.stringify(validShot), { requestId, project, request: ssReq }).width, 1280);
  assert.throws(() => parseReceipt(JSON.stringify({ ...validShot, width: 0 }), { requestId, project, request: ssReq }), /screenshot receipt/);

  const ro = mount('allowed-once', { editorRequest: async () => { throw new Error('should not call editor'); } }, 'read-only');
  await assert.rejects(() => tool(ro, 'ue427_inspect_runtime').execute({ project, session, action: 'screenshot', output_path: 'C:/Temp/shot.png' }, { agent: { id: 'a1', session: { id: 's1' } }, callId: 'c1' }));
});
