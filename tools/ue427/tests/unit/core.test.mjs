import test from 'node:test';
import { OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import assert from 'node:assert/strict';
import { createUE427Service, OPERATIONS } from '../../src/core/index.js';
import { prepareQuery } from '../fixtures/query-envelope.mjs';
import { project, ready, CAPABILITIES, domainReport } from '../fixtures/support.mjs';

const inspect = { project, target: '/Game/Test', content: 'blueprint' };
const editArgs = () => ({
  project, asset: '/Game/Test', session: 's', action: 'batch',
  batch: { expectedDirty: false, operations: [{ opId: 'health', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } }] },
});
const allow = { authorize: () => true, assertWritable: () => true };
const checked = { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] };
const result = report => ({ report, receiptPath: 'receipt.json', elapsedMs: 1 });

function fixture(policy = allow, overrides = {}) {
  const calls = [];
  const service = createUE427Service({
    prepareQuery, policy,
    async manageBridge(input, options) {
      calls.push({ kind: 'manager', input });
      return overrides.manageBridge ? overrides.manageBridge(input, options) : checked;
    },
    async editorRequest(input, options) {
      calls.push({ kind: 'editor', input, signal: options.signal });
      if (overrides.editorRequest) return overrides.editorRequest(input, options);
      return result(input.operation === 'status' ? ready({ capabilities: [...CAPABILITIES, OPERATION_CAPABILITIES.blueprint_batch] }) : domainReport(input));
    },
  });
  return { service, calls };
}

test('core requires both host policy callbacks without requiring DSH services', () => {
  for (const policy of [undefined, {}, { authorize() {} }, { assertWritable() {} }]) {
    assert.throws(() => createUE427Service({ policy }), TypeError);
  }
  assert.equal(typeof createUE427Service({ policy: allow }).execute, 'function');
});

test('legacy edit tools reject before authorization and batch discovery stays offline', async () => {
  const forbidden = () => assert.fail('unexpected authorization');
  const { service, calls } = fixture({ authorize: forbidden, assertWritable: forbidden });
  for (const tool of ['ue427_editor_edit', 'ue427_data_edit', 'ue427_editor_edit_schema']) {
    await assert.rejects(service.execute(tool, { project }), /Unsupported tool/);
  }
  const schema = await service.execute('ue427_read', { action: 'discover', editAction: 'batch', op: 'add_variable' });
  assert.ok(schema.operationSchema.required.includes('name'));
  assert.deepEqual(calls, []);
});

test('validation and disabled operations reject before host authorization or I/O', async () => {
  let authorizations = 0;
  const { service, calls } = fixture({ authorize() { authorizations++; return true; }, assertWritable: () => true });
  for (const [name, args] of [
    ['unknown', inspect],
    ['ue427_read', { ...inspect, loadIfNeeded: true }],
    ['ue427_read', { ...inspect, content: 'registry' }],
    ['ue427_read', { project, target: '/Game/Test', content: 'static_mesh' }],
    ['ue427_edit', { ...editArgs(), operations: [] }],
    ['ue427_edit', { ...editArgs(), batch: { expectedDirty: false, operations: [] } }],
  ]) await assert.rejects(service.execute(name, args));
  assert.equal(authorizations, 0);
  assert.deepEqual(calls, []);
});

test('core requires an explicit true authorization before any read I/O', async () => {
  for (const decision of [false, undefined, null, 'allowed-once']) {
    const { service, calls } = fixture({ authorize: () => decision, assertWritable: () => true });
    assert.equal((await service.execute('ue427_read', inspect)).error.code, 'approval_denied');
    assert.deepEqual(calls, []);
  }
});

test('host policy sees immutable request data and the same cancellation signal', async () => {
  const args = { ...inspect };
  const signal = new AbortController().signal;
  let authorization;
  const { service, calls } = fixture({
    assertWritable: () => true,
    authorize(context) {
      authorization = context;
      assert.equal(context.request.project, project);
      assert.equal(Object.isFrozen(context.request), true);
      args.target = '/Game/Changed';
      return true;
    },
  });
  const value = await service.execute('ue427_read', args, { signal });
  assert.equal(value.identity.asset, '/Game/Test');
  assert.equal(authorization.signal, signal);
  assert.equal(authorization.viewOnly, true);
  assert.deepEqual(calls.map(call => call.input.operation ?? call.input.action), ['check', 'status', 'query']);
  assert.equal(calls.at(-1).input.session, 's');
  assert.equal(calls.at(-1).input.parameters.loadIfNeeded, false);
});

test('core refuses writes without explicit writable permission', async () => {
  for (const decision of [false, undefined, null]) {
    let authorized = false;
    const { service, calls } = fixture({ assertWritable: () => decision, authorize() { authorized = true; return true; } });
    await assert.rejects(service.execute('ue427_edit', editArgs()), { code: 'approval_denied' });
    await assert.rejects(service.execute('ue427_bridge_manage', { project, action: 'deploy' }), { code: 'approval_denied' });
    assert.equal(authorized, false);
    assert.deepEqual(calls, []);
  }
});

test('edit uses the authorized snapshot and requires the matching live bridge', async () => {
  const args = editArgs();
  const { service, calls } = fixture({
    assertWritable: () => true,
    authorize({ request }) { assert.equal(request.batch.operations[0].name, 'Health'); args.batch.operations[0].name = 'Changed'; return true; },
  });
  await service.execute('ue427_edit', args);
  assert.deepEqual(calls.map(call => call.input.operation), ['status', 'blueprint_batch']);
  assert.equal(calls[1].input.batch.operations[0].name, 'Health');
  for (const live of [ready({ session: 'other', capabilities: [OPERATION_CAPABILITIES.blueprint_batch] }), ready({ build_id: 'old', capabilities: [OPERATION_CAPABILITIES.blueprint_batch] }), ready()]) {
    const rejected = fixture(allow, { editorRequest: () => result(live) });
    await assert.rejects(rejected.service.execute('ue427_edit', editArgs()), /mismatch/);
    assert.equal(rejected.calls.length, 1);
  }
});

test('cancellation before or during approval prevents publication', async () => {
  for (const before of [true, false]) {
    const controller = new AbortController();
    if (before) controller.abort();
    const { service, calls } = fixture({ assertWritable: () => true, authorize() { controller.abort(); return true; } });
    await assert.rejects(service.execute('ue427_edit', editArgs(), { signal: controller.signal }), { code: 'cancelled' });
    assert.deepEqual(calls, []);
  }
});

test('cancellation during the live handshake prevents edit publication with a cancellation code', async () => {
  const controller = new AbortController();
  const { service, calls } = fixture(allow, { editorRequest() {
    controller.abort();
    return result(ready({ capabilities: [...CAPABILITIES, OPERATION_CAPABILITIES.blueprint_batch] }));
  } });
  await assert.rejects(service.execute('ue427_edit', editArgs(), { signal: controller.signal }), { code: 'cancelled' });
  assert.deepEqual(calls.map(call => call.input.operation), ['status']);
});

test('published request errors retain identity and are never replayed', async () => {
  const error = Object.assign(new Error('result unknown'), { code: 'request_timeout', requestId: 'original', receiptPath: 'pending.json' });
  const { service, calls } = fixture(allow, { editorRequest(input) {
    if (input.operation === 'status') return result(ready({ capabilities: [...CAPABILITIES, OPERATION_CAPABILITIES.blueprint_batch] }));
    throw error;
  } });
  await assert.rejects(service.execute('ue427_edit', editArgs()), actual => actual === error);
  assert.deepEqual(calls.map(call => call.input.operation), ['status', 'blueprint_batch']);
});

test('maintenance preserves phase approvals and verify uses a fresh handshake', async () => {
  const reasons = [];
  const { service, calls } = fixture({ assertWritable: () => true, authorize(context) { reasons.push([context.opId, context.reason]); return true; } }, {
    async manageBridge(input, { approve }) {
      if (input.action === 'deploy') {
        await approve('build', 'prepare');
        await approve('replace', 'deploy');
        return { outcome: 'deployed' };
      }
      return checked;
    },
  });
  assert.equal((await service.execute('ue427_bridge_manage', { project, action: 'deploy' })).outcome, 'deployed');
  assert.deepEqual(reasons, [['bridge.prepare', 'build'], ['bridge.deploy', 'replace']]);
  assert.equal((await service.execute('ue427_bridge_manage', { project, action: 'verify' })).status, 'live_verified');
  assert.deepEqual(calls.map(call => call.input.action ?? call.input.operation), ['deploy', 'status']);
  await service.execute('ue427_bridge_manage', { project });
  assert.equal(calls.at(-1).input.action, undefined);
});

test('maintenance rejects missing or disallowed bridge sub-steps without invoking authorize', async () => {
  for (const [parentAction, badStep] of [
    ['deploy', undefined],
    ['deploy', 'unknown_step'],
    ['prepare', 'deploy'],
    ['prepare', 'enable_project'],
    ['check', 'prepare'],
  ]) {
    let authorized = 0;
    const { service } = fixture(
      { assertWritable: () => true, authorize() { authorized++; return true; } },
      { async manageBridge(_input, { approve }) { await approve('step', badStep); return { outcome: 'deployed' }; } }
    );
    await assert.rejects(
      service.execute('ue427_bridge_manage', { project, action: parentAction }),
      { code: 'approval_denied' },
      `${parentAction} with step=${String(badStep)}`
    );
    assert.equal(authorized, 0, `${parentAction} with step=${String(badStep)} must not call authorize`);
  }
});

test('maintenance snapshots action and project before writable permission awaits', async () => {
  const args = { project, action: 'prepare' };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { service, calls } = fixture({ authorize: () => true, assertWritable: () => gate });
  const pending = service.execute('ue427_bridge_manage', args);
  args.action = 'deploy';
  args.project = 'changed.uproject';
  release(true);
  await pending;
  assert.equal(calls[0].input.action, 'prepare');
  assert.equal(calls[0].input.project, project);
});

test('maintenance verify uses the project authorized before awaiting approval', async () => {
  const args = { project, action: 'verify' };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let reason;
  const { service, calls } = fixture({ assertWritable: () => true, authorize(context) { reason = context.reason; return gate; } });
  const pending = service.execute('ue427_bridge_manage', args);
  args.project = project.replace('Fixture.uproject', 'Other.uproject');
  release(true);
  const value = await pending;
  assert.match(reason, /Verify the running/);
  assert.ok(reason.includes(project));
  assert.equal(calls[0].input.project, project);
  assert.equal(value.project, project);
});

test('invalid maintenance input causes no policy callbacks or I/O', async () => {
  let callbacks = 0;
  const { service, calls } = fixture({ authorize() { callbacks++; return true; }, assertWritable() { callbacks++; return true; } });
  for (const args of [
    { project: 'relative.uproject', action: 'prepare' },
    { project: 'relative.uproject', action: 'verify' },
    { project, action: 'deploy', engineRoot: 'relative' },
    { project, action: 'deploy', extra: {} },
  ]) {
    const value = await service.execute('ue427_bridge_manage', args).catch(error => error);
    assert.ok(value instanceof Error || value.outcome === 'failed');
  }
  assert.equal(callbacks, 0);
  assert.deepEqual(calls, []);
});

test('service.run dispatches structured domain operations and passes opId to host policy', async () => {
  const seen = [];
  const { service } = fixture({
    assertWritable(context) { seen.push(['writable', context.opId]); return true; },
    authorize(context) { seen.push(['authorize', context.opId, context.viewOnly ?? false]); return true; },
  }, {
    async manageBridge(input, { approve }) {
      if (input.action === 'deploy') {
        await approve('deploy plugin', 'deploy');
        return { outcome: 'deployed' };
      }
      return checked;
    },
  });
  const catalog = await service.run('read.offline', { action: 'discover' });
  assert.equal(catalog.freshness, 'offline_catalog');
  await service.run('bridge.status', { project });
  await service.run('bridge.deploy', { project });
  assert.deepEqual(seen, [
    ['authorize', 'bridge.status', true],
    ['writable', 'bridge.deploy'],
    ['authorize', 'bridge.deploy', false],
  ]);
  await assert.rejects(service.run('unknown.op', {}), /Unsupported domain operation/);
  assert.ok(OPERATIONS['bridge.deploy'].mcpTool === 'ue427_bridge_maintain');
});

test('service.run strictly binds opId and rejects conflicting actions, contents, or stray bridge.status fields before policy or I/O', async () => {
  let policyCalls = 0;
  const { service, calls } = fixture({
    assertWritable() { policyCalls++; return true; },
    authorize() { policyCalls++; return true; },
  });
  const conflicts = [
    ['inspect.logs', { project, session: 's', action: 'screenshot', output_path: 'C:/tmp/shot.png' }],
    ['edit.blueprint_batch', { project, session: 's', action: 'save', packages: ['/Game/Test'] }],
    ['edit.save_packages', { project, session: 's', action: 'batch', asset: '/Game/Test', batch: { expectedDirty: false, operations: [] } }],
    ['play.pie_status', { project, session: 's', action: 'pie_start' }],
    ['search.assets', { project, session: 's', action: 'graph', asset: '/Game/Test' }],
    ['build.plan', { project, action: 'compile' }],
    ['bridge.check', { project, action: 'deploy' }],
    ['bridge.status', { project, session: 'unexpected' }],
    ['bridge.preflight', { project, action: 'deploy' }],
    ['read.offline', { project, target: '/Game/Test', fields: ['SRGB'] }],
    ['load.blueprint_structure', { project, target: '/Game/Test', content: 'data.structure' }],
    ['native.query', { action: 'discover' }],
    ['native.query', { project, target: '/Game/Test', content: 'blueprint.structure', session: 's' }],
    ['native.query', { project, target: '/Game/Test', fields: ['SRGB'] }],
    ['load.blueprint_structure', { project, target: '/Game/Test' }],
    ['python.exec', { project, session: 's', code: 'pass', action: 'exec' }],
  ];
  for (const [opId, args] of conflicts) {
    await assert.rejects(service.run(opId, args), TypeError, `${opId} must reject conflicting args`);
  }
  assert.equal(policyCalls, 0);
  assert.deepEqual(calls, []);

  // Behavioral dispatch check: every layer='core' opId in OPERATIONS must pass entry guards and hit a real switch branch.
  for (const [opId, spec] of Object.entries(OPERATIONS)) {
    const probeArgs = spec.requiresSession ? { session: 's' } : {};
    const err = await service.run(opId, probeArgs).then(() => null, e => e);
    if (spec.layer === 'core') {
      assert.doesNotMatch(err?.message ?? '', /Unsupported domain operation|requires a non-empty session/, `core opId ${opId} was not dispatched by service.run`);
    } else {
      assert.match(err?.message ?? '', /Unsupported domain operation/, `non-core opId ${opId} (${spec.layer}) must not be dispatched by service.run`);
    }
  }
});

test('Ops preflight distinguishes an unavailable domain from an outdated kernel and admits the built-in adapter', async () => {
  for (const [pack, accepted] of [[{ modules: {}, builtinDomains: [] }, false],
    [{ modules: {}, builtinDomains: ['BlueprintOps'] }, true],
    [{ modules: { BlueprintOps: { generation: 1 } }, builtinDomains: [] }, true]]) {
    const live = ready({ ops_pack: pack, capabilities: ['ops_pack_v1', OPERATION_CAPABILITIES.blueprint_batch] });
    const { service, calls } = fixture(allow, { editorRequest: () => result(live) });
    const attempt = service.execute('ue427_edit', editArgs());
    if (!accepted) await assert.rejects(attempt, { code: 'ops_module_unavailable', rejectedBeforeExecution: true });
    else await attempt;
    assert.equal(calls.length, accepted ? 2 : 1);
  }
});
