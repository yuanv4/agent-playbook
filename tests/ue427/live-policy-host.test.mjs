import { readArguments } from '../../tools/ue427/src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { resolve } from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequest, publicRequest } from '../../tools/ue427/src/request.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { mount, tool, project } from '../fixtures/support.mjs';

const id = '0123456789abcdef0123456789abcdef';
const call = { op: 'graph_add_call_node', expected_dirty: false, graph_path: '/Game/Test.Test:Graph', graph_guid: id, expected_node_count: 3, x: 0, y: 0, function_name: 'Test', expected_function_path: '/Game/Test.Test_C:Test', expected_flags_hex: '04020401', expected_parameters: [], function_graph_path: '/Game/Test.Test:Test', function_graph_guid: id };

test('disabled registry inputs reject accessors without invoking them', () => {
  let accessed = 0;
  const args = { target: '/Game/Test', content: 'registry', get project() { accessed++; throw new Error('getter'); } };
  assert.throws(() => readArguments(args), TypeError);
  assert.equal(accessed, 0);
});

test('writable permission precedes special graph call refusal and approval', async () => {
  const args = { project, asset: '/Game/Test', session: 's', operations: [call] };
  for (const preset of ['read-only', 'workspace-write']) {
    const mounted = mount('allowed-once', { async editorRequest() { assert.fail('must not publish'); } }, preset);
    const execute = tool(mounted, 'ue427_editor_edit').execute;
    await assert.rejects(execute(args, { agent: { session: {} } }), preset === 'read-only' ? /read.only/i : /live attempt failed after mutation; inspect the asset and do not retry/);
    assert.deepEqual(mounted.requests, []);
  }
});

test('publish refusals precede signal validation and do not create mailbox', async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue-live-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = { project: resolve(root, 'Test.uproject'), asset: '/Game/Test' };
  const requests = [
    [createRequest({ ...base, operation: 'inspect', view: 'static_mesh', loadIfNeeded: true }), 'static_mesh_inspection_disabled_pending_synchronization'],
    [createRequest({ ...base, operation: 'inspect', view: 'data', loadIfNeeded: true }), 'asset_loading_disabled_pending_registry_synchronization; request not published'],
    [createRequest({ ...base, operation: 'edit_blueprint', session: 's', operations: [call] }), 'graph_node_creation_disabled_pending_reentrancy_validation; request not published'],
  ];
  for (const [request, message] of requests) await assert.rejects(editorRequest(request, { signal: 'invalid' }), { message });
  assert.deepEqual(await readdir(root), []);
});
