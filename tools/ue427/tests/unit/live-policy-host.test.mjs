import { readArguments } from '../../src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { resolve } from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequest, publicRequest } from '../../src/request.mjs';
import { editorRequest } from '../../src/client.js';
import { project } from '../fixtures/support.mjs';

test('disabled registry inputs reject accessors without invoking them', () => {
  let accessed = 0;
  const args = { target: '/Game/Test', content: 'registry', get project() { accessed++; throw new Error('getter'); } };
  assert.throws(() => readArguments(args), TypeError);
  assert.equal(accessed, 0);
});

test('retired edits and stray top-level operations fail before publication', () => {
  const base = { project, asset: '/Game/Test', session: 's' };
  for (const operation of ['edit_blueprint', 'edit_data_table']) {
    assert.throws(() => createRequest({ ...base, operation }), /unsupported bridge operation/);
  }
  for (const input of [
    { project, operation: 'status' }, { ...base, operation: 'inspect' }, { ...base, operation: 'inspect_niagara' },
    { ...base, operation: 'blueprint_batch', batch: { expectedDirty: false, operations: [{ opId: 'fn', op: 'add_function', name: 'Test' }] } },
  ]) {
    assert.doesNotThrow(() => createRequest(input));
    for (const operations of [[], undefined, null]) assert.throws(() => createRequest({ ...input, operations }), /top-level operations/);
    assert.throws(() => createRequest({ ...input, get operations() { assert.fail('getter invoked'); } }), /top-level operations/);
  }
  assert.throws(() => publicRequest('ue427_editor_status', { project, operations: [] }), /Unsupported argument: operations/);
});

test('publish refusals precede signal validation and do not create mailbox', async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue-live-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = { project: resolve(root, 'Test.uproject'), asset: '/Game/Test' };
  const requests = [
    [createRequest({ ...base, operation: 'inspect', view: 'static_mesh', loadIfNeeded: true }), 'static_mesh_inspection_disabled_pending_synchronization'],
    [createRequest({ ...base, operation: 'inspect', view: 'data', loadIfNeeded: true }), 'asset_loading_disabled_pending_registry_synchronization; request not published'],
  ];
  for (const [request, message] of requests) await assert.rejects(editorRequest(request, { signal: 'invalid' }), { message });
  assert.deepEqual(await readdir(root), []);
});
