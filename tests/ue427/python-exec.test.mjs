import test from 'node:test';
import assert from 'node:assert/strict';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { BUILD_ID, CAPABILITIES, mountFixture as mount, tool } from '../fixtures/support.mjs';

const project = 'C:/Temp/Sample/Sample.uproject';
const session = '11111111-1111-4111-8111-111111111111';
const requestId = '44444444-4444-4444-8444-444444444444';

test('ue427_python builds valid requests and rejects invalid inputs', () => {
  const req = publicRequest('ue427_python', {
    project, session, code: '1 + 2', execution_mode: 'evaluate_statement', undo_group: true,
  });
  assert.equal(req.operation, 'exec_python');
  assert.equal(req.python.code, '1 + 2');
  assert.throws(() => publicRequest('ue427_python', { project, session, code: '' }), /python code/);
  assert.throws(() => publicRequest('ue427_python', { project, session, code: 'x=1', execution_mode: 'bad' }), /execution_mode/);
});

test('parseReceipt enforces safety disclosures on exec_python receipts', () => {
  const req = publicRequest('ue427_python', { project, session, code: 'print("hi")' });
  const ok = {
    schema: 'ue427-editor-receipt-v1', request_id: requestId, project, session, source: 'editor_memory',
    status: 'ok', build_id: BUILD_ID, capabilities: ['python_exec_v1'],
    executed: true, succeeded: true, execution_mode: 'execute_statement', undo_group_used: true,
    sandboxed: false, undo_guarantees_full_rollback: false, may_have_external_or_disk_side_effects: true,
    timeout_does_not_prove_stopped: true, command_result: 'None',
    log_output: [{ type: 'info', output: 'hi' }], log_output_truncated: false,
  };
  assert.equal(parseReceipt(JSON.stringify(ok), { requestId, project, request: req }).succeeded, true);
  assert.throws(() => parseReceipt(JSON.stringify({ ...ok, sandboxed: true }), { requestId, project, request: req }), /safety disclosures/);
  assert.throws(() => parseReceipt(JSON.stringify({ ...ok, timeout_does_not_prove_stopped: false }), { requestId, project, request: req }), /safety disclosures/);
});

test('ue427_python blocks read-only preset and discloses arbitrary code execution in approval', async () => {
  const ro = mount('allowed-once', { editorRequest: async () => { throw new Error('must not run'); } }, 'read-only');
  await assert.rejects(() => tool(ro, 'ue427_python').execute({ project, session, code: '1+1' }, { agent: { id: 'a1', session: { id: 's1' } }, callId: 'c1' }));

  const rw = mount('allowed-once', {
    async editorRequest(req) {
      if (req.operation === 'status') {
        return { report: { status: 'ready', project, session, build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'python_exec_v1'] }, receiptPath: 's.json', elapsedMs: 1 };
      }
      return {
        report: {
          status: 'ok', project, session, build_id: BUILD_ID, capabilities: ['python_exec_v1'],
          executed: true, succeeded: true, execution_mode: 'evaluate_statement', undo_group_used: true,
          sandboxed: false, undo_guarantees_full_rollback: false, may_have_external_or_disk_side_effects: true,
          timeout_does_not_prove_stopped: true, command_result: '3', log_output: [], log_output_truncated: false,
        },
        receiptPath: 'py.json', elapsedMs: 1,
      };
    },
  });
  const res = await tool(rw, 'ue427_python').execute({ project, session, code: '1+2', execution_mode: 'evaluate_statement' }, { agent: { id: 'a1', session: { id: 's1' } }, callId: 'c2' });
  assert.equal(res.report.command_result, '3');
  assert.equal(rw.requests[0].effects.arbitraryCodeExecution, true);
  assert.equal(rw.requests[0].effects.sandboxed, false);
});
