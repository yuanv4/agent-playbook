import test from 'node:test';
import { OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import assert from 'node:assert/strict';
import { mountFixture as mount, project, ready, tool, CAPABILITIES, domainReport } from '../fixtures/support.mjs';

const agent = { session: {} };
const asset = '/Game/Test';
const edit = { project, asset, session: 's', action: 'batch',
  batch: { expectedDirty: false, operations: [{ opId: 'fn', op: 'add_function', name: 'CheckHealth' }] } };

function fixture(preset, { healthy = true, outcome = 'rejected' } = {}) {
  const calls = [];
  const mounted = mount(outcome, {
    async manageBridge({ action }, { approve }) {
      calls.push(action);
      if (action === 'check') return { outcome: 'checked', installed: healthy ? 'cache_verified' : 'missing', pluginEnabled: healthy, editorCount: healthy ? 1 : 0, conflicts: [] };
      await approve(action, action);
      return { outcome: action === 'prepare' ? 'prepared' : 'deployed', editorCount: 0 };
    },
    async editorRequest(request) {
      calls.push([request.operation, request.operation === 'query' ? request.parameters.loadIfNeeded : request.loadIfNeeded]);
      return { report: request.operation === 'status' ? ready({ capabilities: [...CAPABILITIES, OPERATION_CAPABILITIES.blueprint_batch, 'niagara_inspect_v1', 'niagara_selective_v1'] }) : domainReport(request), receiptPath: 'receipt', elapsedMs: 1 };
    },
  }, preset);
  return { ...mounted, calls, run: (name, args) => tool(mounted, 'ue427_' + name).execute(args, { agent }) };
}

test('read-only limits approved inspections to resident assets and blocks writes', async () => {
  const f = fixture('read-only', { outcome: 'allowed-once' });
  await f.run('read', { project, target: asset, content: 'blueprint' });
  await assert.rejects(f.run('edit', edit), /read-only/);
  for (const action of ['prepare', 'deploy']) await assert.rejects(f.run('bridge', { project, action }), /read-only/);
  assert.deepEqual(f.calls, ['check', ['status', undefined], ['query', false]]);
  assert.equal(f.requests.length, 1);
});

for (const [content, operation] of [['blueprint', 'inspect'], ['niagara.structure', 'inspect_niagara']]) {
  for (const preset of ['read-only', 'workspace-write']) {
    test(`${content} approval describes the resident-only loading policy in ${preset}`, async () => {
      const f = fixture(preset, { outcome: 'allowed-once' });
      const value = await f.run('read', { project, target: asset, content });
      assert.equal(value.content, content);
      const approval = f.requests[0];
      assert.match(approval.reason, /Read resident UE4.27 facts/);
      assert.match(approval.reason, /Never load, compile, save, prepare or deploy/);
      assert.ok(approval.reason.includes(asset));
      assert.deepEqual(f.calls.at(-1), ['query', false]);
    });
  }
}

test('status approval does not claim asset loading', async () => {
  const f = fixture('read-only', { outcome: 'allowed-once' });
  await f.run('bridge', { project, action: 'status' });
  assert.equal(f.requests[0].opId, 'bridge.status');
  assert.equal(f.requests[0].viewOnly, true);
  assert.match(f.requests[0].reason, /Read UE4\.27 status/);
  assert.doesNotMatch(f.requests[0].reason, /load/i);
  assert.match(f.requests[0].reason, /never automatically prepare or deploy/);
  assert.doesNotMatch(f.requests[0].reason, /Asset:/);
  const writable = fixture('workspace-write', { outcome: 'allowed-once' });
  await writable.run('bridge', { project, action: 'status' });
  assert.equal(writable.requests[0].opId, 'bridge.status');
  assert.equal(writable.requests[0].viewOnly, true);
  assert.match(writable.requests[0].reason, /Read UE4\.27 status/);
  assert.match(writable.requests[0].reason, /never automatically prepare or deploy/);
});

test('workspace write honors the explicit approval decision', async () => {
  const denied = fixture('workspace-write');
  await assert.rejects(denied.run('edit', edit), /not approved: rejected/);
  assert.deepEqual(denied.calls, []);
  const allowed = fixture('workspace-write', { outcome: 'allowed-once' });
  await allowed.run('edit', edit);
  assert.equal(allowed.requests.length, 1);
  assert.deepEqual(allowed.calls, [['status', undefined], ['blueprint_batch', undefined]]);
});

for (const preset of ['danger-full-access', 'auto']) {
  test(`${preset} publishes explicit operations without a second approval prompt`, async () => {
    const f = fixture(preset);
    await f.run('read', { project, target: asset, content: 'blueprint' });
    await f.run('read', { project, target: asset, content: 'niagara.structure' });
    await f.run('edit', edit);
    await f.run('bridge', { project, action: 'deploy' });
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.calls, ['check', ['status', undefined], ['query', false], 'check', ['status', undefined], ['query', false], ['status', undefined], ['blueprint_batch', undefined], 'deploy']);
  });
}

test('an unrecognized preset does not inherit no-prompt execution', async () => {
  const f = fixture('custom');
  await assert.rejects(f.run('bridge', { project, action: 'status' }), /not approved: rejected/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.requests.length, 1);
});

test('full access does not publish a cancelled edit', async () => {
  const f = fixture('danger-full-access');
  await assert.rejects(tool(f, 'ue427_edit').execute(edit, { agent, signal: AbortSignal.abort() }), /cancelled/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.requests.length, 0);
});

for (const preset of ['read-only', 'workspace-write', 'auto', 'danger-full-access']) {
  for (const name of ['bridge', 'read']) test(`${preset} ${name} never prepares or deploys an unhealthy bridge`, async () => {
    const f = fixture(preset, { healthy: false, outcome: 'allowed-once' });
    const result = await f.run(name, { project, ...(name === 'read' ? { target: asset, content: 'blueprint' } : { action: 'status' }) });
    assert.equal((name === 'read' ? result.diagnostic : result.report).maintenance.reason, 'explicit_maintenance_required');
    assert.deepEqual(f.calls, ['check']);
    assert.equal(f.requests.length, ['read-only', 'workspace-write'].includes(preset) ? 1 : 0);
  });
}
