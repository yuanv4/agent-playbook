import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { fixture } from '../fixtures/mcp-fixture.mjs';

const effects = [
  ['ue427_search', { action: 'graph' }],
  ...['blueprint.structure', 'data.structure', 'material.structure'].map(content => ['ue427_read', { content }]),
  ['ue427_inspect_runtime', { action: 'screenshot' }], ['ue427_python', {}],
  ['ue427_build', { action: 'compile' }],
  ...['prepare', 'deploy'].map(action => ['ue427_bridge', { action }]),
  ...['batch', 'create_blueprint', 'save', 'data_batch', 'material_batch', 'actor_batch'].map(action => ['ue427_edit', { action }]),
  ...['pie_start', 'pie_stop', 'automation_run', 'automation_stop'].map(action => ['ue427_play', { action }]),
];

test('Effects require both IPC and confirmation before any bridge, Editor or build request', async t => {
  const { invoke, phases, dir, calls } = fixture(t, { ipc: true });
  const files = readdirSync(dir);
  for (const [name, args] of effects) {
    for (const options of [{ confirm: undefined }, { ipc: false }]) {
      const denied = await invoke(name, args, 'denied', options);
      assert.equal(denied.error.code, 'approval_denied');
    }
  }
  assert.deepEqual(phases, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(dir), files);
});

const editor = { session: 's' };
const asset = '/Game/Test';
const material = { kind: 'scalar', name: 'Amount', association: 'global', index: -1 };
const blueprint = { expectedDirty: false, operations: [{ opId: 'v', op: 'add_variable', name: 'Score', type: { category: 'int', container: 'none' } }] };
const dataOp = { opId: 'field', op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' }, expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } };

test('Tool calls obtain separate loading consent and refuse outdated capabilities for every structure reader', async t => {
  const { invoke, phases, calls, ready, deps } = fixture(t, { ipc: true });
  const root = 'C:/Test/Plugins/UE427EditorBridge';
  const dll = root + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  ready.capabilities.push('runtime_identity_v1');
  ready.runtime_identity = { unavailable: [], module_path: dll, module_manager_path: dll, plugin_root: root };
  const all = ready.capabilities;
  const yes = deps.confirm;
  for (const [name, args, op] of [
    ['ue427_search', { action: 'graph', asset, graph: { name: 'Graph' } }, 'discover_blueprint_graph'],
    ['ue427_read', { content: 'data.structure', target: asset }, 'read_data_structure'],
    ['ue427_read', { content: 'material.structure', target: asset, ...material }, 'read_material_structure'],
    ['ue427_read', { content: 'blueprint.structure', target: asset }, 'read_blueprint_structure'],
  ]) {
    deps.confirm = () => false;
    await invoke(name, { ...args, ...editor }, 'denied');
    assert.deepEqual(calls, []);
    deps.confirm = yes;
    await invoke(name, { ...args, ...editor });
    assert.deepEqual(calls.splice(0), ['status', op]);
    ready.capabilities = [];
    await invoke(name, { ...args, ...editor }, op === 'read_blueprint_structure' ? 'unavailable' : 'failed');
    assert.deepEqual(calls.splice(0), ['status']);
    ready.capabilities = all;
  }
  assert.equal(phases.length, 8);
});

test('Tool calls ask about implicit and default compilation independently from editing, and never save a batch', async t => {
  const { invoke, phases, calls, deps } = fixture(t, { ipc: true });
  for (const [action, input, op] of [
    ['batch', { asset, batch: blueprint }, 'blueprint_batch'],
    ['batch', { asset, batch: { ...blueprint, compileAfter: false } }, 'blueprint_batch'],
    ['create_blueprint', { asset, parentClass: '/Script/Engine.Actor' }, 'create_blueprint'],
  ]) {
    const args = { action, ...editor, ...input };
    const yes = deps.confirm;
    deps.confirm = item => item.phase !== 'blueprint.compile';
    await invoke('ue427_edit', args, 'denied');
    assert.deepEqual(calls, []);
    deps.confirm = yes;
    await invoke('ue427_edit', args);
    assert.deepEqual(phases.splice(0), ['edit.' + action, 'blueprint.compile']);
    assert.deepEqual(calls.splice(0), ['status', op]);
  }
  for (const packages of [[], [asset, asset], ['*']]) await invoke('ue427_edit', { action: 'save', ...editor, packages }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_edit', { action: 'save', ...editor, packages: [asset] });
  assert.deepEqual(phases, ['edit.save']);
  assert.deepEqual(calls, ['status', 'save_packages']);
});

test('Tool calls preserve CAS observations, compare by domain, and retain partial results without replay', async t => {
  const { invoke, calls, deps } = fixture(t, { ipc: true });
  const expected = { ...material, base: '/Game/Base.Base', effective: 2, sources: [{ guid: '1234567890abcdef1234567890abcdef', owner: '/Game/Base.Base', default: 2 }], functions: [], levels: [{ path: '/Game/Inst.Inst', local: false }] };
  const materialOp = { opId: 'm', expected, value: 7 };
  const original = deps.editorRequest;
  let received;
  deps.editorRequest = req => {
    const value = original(req);
    if (req.operation === 'status') return value;
    received = req.batch;
    return { ...value, report: { ...value.report, status: 'failed', error: 'conflict', saved: false, operation_results: [{ status: 'ok' }, { status: 'failed' }] } };
  };
  for (const [action, op] of [['data_batch', dataOp], ['material_batch', materialOp], ['actor_batch', { opId: 'spawn', op: 'spawn_actor', classPath: '/Script/Engine.Actor' }]]) {
    const batch = { expectedDirty: false, operations: [op, { ...op, opId: 'second' }] };
    const { result } = await invoke('ue427_edit', { action, ...editor, asset, batch }, 'failed');
    assert.deepEqual(structuredClone(received.operations[0]), op);
    assert.equal(result.report.operation_results[1].status, 'failed');
    assert.equal(result.report.saved, false);
    assert.deepEqual(calls.splice(0), ['status', action]);
  }
  await invoke('ue427_edit', { action: 'material_batch', ...editor, asset, batch: { expectedDirty: false, operations: [{ ...materialOp, value: 1.1 }] } }, 'invalid');
  assert.deepEqual(calls, []);
});

test('Tool calls enforce distinct screenshot, control and arbitrary Python decisions', async t => {
  const { invoke, calls, dir, phases, deps } = fixture(t, { ipc: true });
  const path = join(dir, 'image.png');
  await invoke('ue427_inspect_runtime', { action: 'screenshot', ...editor, output_path: join(dir, '..', 'out.png') }, 'invalid');
  await invoke('ue427_play', { action: 'pie_stop', ...editor }, 'invalid');
  await invoke('ue427_play', { action: 'automation_stop', ...editor }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_inspect_runtime', { action: 'screenshot', ...editor, output_path: path });
  await invoke('ue427_play', { action: 'pie_start', ...editor });
  await invoke('ue427_play', { action: 'pie_stop', ...editor, run_id: 'p' });
  await invoke('ue427_play', { action: 'automation_run', ...editor, tests: ['Fixture'] });
  await invoke('ue427_play', { action: 'automation_stop', ...editor, run_id: 'a' });
  await invoke('ue427_python', { ...editor, code: 'pass' });
  assert.deepEqual(phases, ['inspect.screenshot', 'play.pie_start', 'play.pie_stop', 'play.automation_run', 'play.automation_stop', 'python.execute']);
  assert.equal(calls.length, 12);
  deps.confirm = () => false;
  await invoke('ue427_python', { ...editor, code: 'pass' }, 'denied');
  assert.equal(calls.length, 12);
});

test('Tool calls keep project planning offline and confirm compile, skip, close and reopen before running', async t => {
  const { invoke, dir, calls, deps, phases } = fixture(t, { ipc: true });
  const steps = [];
  let running = true;
  deps.buildDependencies = {
    logDir: dir, findEditorPids: () => running ? [100] : [],
    closeEditor() { steps.push('close'); running = false; },
    reopenEditor() { steps.push('reopen'); },
    runProcess() { steps.push('compile'); return { exitCode: 0, output: 'Build succeeded' }; },
  };
  await invoke('ue427_build', { action: 'check' });
  await invoke('ue427_build', { action: 'plan', engineRoot: dir, ...editor }, 'invalid');
  const plan = await invoke('ue427_build', { action: 'plan', engineRoot: dir, mode: 'ubt' }, 'failed');
  assert.equal(plan.result.blockedReason, 'editor_running_requires_ubt');
  assert.deepEqual(calls, []);
  const args = { action: 'compile', engineRoot: dir, mode: 'ubt', skipStaticCheck: true, closeEditor: true, reopenEditor: true };
  const yes = deps.confirm;
  const required = ['build.compile', 'build.skipStaticCheck', 'editor.close', 'editor.reopen'];
  for (const denied of required) {
    deps.confirm = event => event.phase !== denied;
    await invoke('ue427_build', args, 'denied');
    assert.deepEqual(steps, []);
  }
  deps.confirm = yes;
  await invoke('ue427_build', args);
  assert.deepEqual(phases, required);
  assert.deepEqual(steps, ['close', 'compile', 'reopen']);
});

test('Tool calls keep lock identity after an unconfirmed compile and refuse another invocation', async t => {
  const { invoke, dir, deps } = fixture(t, { ipc: true });
  const runProcess = t.mock.fn(() => ({ timedOut: true, exitCode: 124, output: 'ERROR: Timeout' }));
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const args = { action: 'compile', engineRoot: dir };
  const timedOut = await invoke('ue427_build', args, 'unknown');
  assert.equal(timedOut.code, 'timeout');
  assert.equal(timedOut.result.lockRetained, true);
  assert.equal((await invoke('ue427_build', args, 'failed')).result.lockPath, timedOut.result.lockPath);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('Tool calls refuse to close or compile when the selected Editor session changed', async t => {
  const { invoke, dir, calls, deps } = fixture(t, { ipc: true });
  const effects = t.mock.fn();
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [100], closeEditor: effects, runProcess: effects };
  const args = { action: 'compile', engineRoot: dir, session: 'old', closeEditor: true };
  await invoke('ue427_build', args, 'unavailable');
  assert.deepEqual(calls, ['status']);
  deps.editorRequest = () => { throw Object.assign(new Error('lost handshake'), { code: 'editor_endpoint_unavailable' }); };
  await invoke('ue427_build', args, 'unavailable');
  assert.equal(effects.mock.callCount(), 0);
});

test('an interrupted compile retains its lock and returns the original reason without retry', async t => {
  const { invoke, deps, dir } = fixture(t, { ipc: true });
  const interrupt = new AbortController();
  deps.signal = interrupt.signal;
  const runProcess = t.mock.fn((_, __, { signal }) => { interrupt.abort(); signal.throwIfAborted(); });
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const body = await invoke('ue427_build', { action: 'compile', engineRoot: dir }, 'unknown');
  assert.equal(body.error.code, 'cancelled');
  assert.equal(body.error.lockRetained, true);
  assert.ok(body.error.lockPath && body.error.lockWarning);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('Tool calls refuse project redirects and overwrite without explicit consent for screenshots', async t => {
  const { invoke, calls, dir } = fixture(t, { ipc: true });
  const file = join(dir, 'existing.png');
  const capture = { action: 'screenshot', ...editor };
  writeFileSync(file, 'original');
  await invoke('ue427_inspect_runtime', { ...capture, output_path: file }, 'invalid');
  symlinkSync(dir, join(dir, 'redirect'), 'junction');
  await invoke('ue427_inspect_runtime', { ...capture, output_path: join(dir, 'redirect', 'new.png') }, 'invalid');
  if (process.platform === 'win32') await invoke('ue427_inspect_runtime', { ...capture, output_path: file + ':other.png' }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_inspect_runtime', { ...capture, output_path: file, overwrite: true });
  assert.deepEqual(calls, ['status', 'inspect_runtime']);
});

test('an explicit Live Coding request with reflected header changes cannot switch to UBT', async t => {
  const { invoke, phases, calls, dir, deps } = fixture(t, { ipc: true });
  const probe = t.mock.fn(() => [123]);
  const close = t.mock.fn(() => false);
  deps.buildDependencies = { logDir: dir, findEditorPids: probe, closeEditor: close, runProcess: () => assert.fail('UBT ran') };
  const args = { mode: 'live_coding', headerChanged: true, closeEditor: true, engineRoot: dir };
  for (const action of ['plan', 'compile']) {
    const failure = await invoke('ue427_build', { action, ...args }, 'invalid');
    assert.equal(failure.error.code, 'invalid_args');
  }
  assert.deepEqual(phases, []);
  assert.deepEqual(calls, []);
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 0);
});

test('screenshot re-verifies target path after confirmation, rejects drive-less paths, and canonicalizes output_path', async t => {
  const { invoke, calls, dir, deps } = fixture(t, { ipc: true });
  const shotsDir = join(dir, 'Shots');
  const escapeDir = join(dir, '..', 'escape-shots-' + Date.now());
  mkdirSync(shotsDir);
  mkdirSync(escapeDir);
  t.after(() => rmSync(escapeDir, { recursive: true, force: true }));

  // Drive-less root paths are rejected on Windows.
  if (process.platform === 'win32') {
    for (const bad of ['/Shots/a.png', '\\Shots\\a.png', 'D:a.png', '\\\\server\\share\\a.png']) {
      await invoke('ue427_inspect_runtime', { action: 'screenshot', ...editor, output_path: bad }, 'invalid');
    }
    assert.deepEqual(calls, []);
  }

  // Swapping parent directory to a junction during confirmation is caught before dispatch.
  const target = join(shotsDir, 'capture.png');
  const originalConfirm = deps.confirm;
  deps.confirm = async (prompt, signal) => {
    rmSync(shotsDir, { recursive: true, force: true });
    symlinkSync(escapeDir, shotsDir, 'junction');
    return originalConfirm(prompt, signal);
  };
  await invoke('ue427_inspect_runtime', { action: 'screenshot', ...editor, output_path: target }, 'invalid');
  assert.deepEqual(calls, []);

  // Valid screenshot sends canonical normalized output_path to Editor.
  rmSync(shotsDir, { recursive: true, force: true });
  mkdirSync(shotsDir);
  deps.confirm = originalConfirm;
  const sentRequests = [];
  const origReq = deps.editorRequest;
  deps.editorRequest = req => { sentRequests.push(req); return origReq(req); };
  const nonCanonical = join(shotsDir, 'sub', '..', 'clean.png');
  await invoke('ue427_inspect_runtime', { action: 'screenshot', ...editor, output_path: nonCanonical });
  const shotReq = sentRequests.find(r => r.operation === 'inspect_runtime');
  assert.equal(shotReq.runtime.output_path, join(shotsDir, 'clean.png'));
});

test('compile confirmation displays resolved engineRoot and buildBat and blocks unsafe registry engines before approval', async t => {
  const { invoke, dir, deps } = fixture(t, { ipc: true });
  const seenPrompts = [];
  deps.confirm = prompt => { seenPrompts.push(prompt); return true; };
  const engineDir = join(dir, 'Engine427');
  mkdirSync(engineDir);
  deps.buildDependencies = {
    logDir: dir,
    registryEngine: async () => engineDir,
    findEditorPids: async () => [],
    runProcess: async () => ({ exitCode: 0, output: 'Build succeeded', timedOut: false }),
  };
  const ok = await invoke('ue427_build', { action: 'compile', skipStaticCheck: true });
  assert.equal(ok.ok, true);
  assert.equal(seenPrompts.length, 2);
  assert.equal(seenPrompts[0].resolvedEngineRoot, engineDir);
  assert.ok(seenPrompts[0].buildBat.endsWith('Build.bat'));
  assert.ok(seenPrompts[0].reason.includes(engineDir));

  // Unsafe registry engine (junction) is blocked before prompting for approval.
  const linkEngine = join(dir, 'LinkEngine');
  symlinkSync(engineDir, linkEngine, 'junction');
  seenPrompts.length = 0;
  deps.buildDependencies = {
    logDir: dir,
    registryEngine: async () => linkEngine,
    findEditorPids: async () => [],
    runProcess: () => assert.fail('UBT should not run'),
  };
  const blocked = await invoke('ue427_build', { action: 'compile', skipStaticCheck: true }, 'failed');
  assert.equal(blocked.result.errorCode, 'unsafe_path');
  assert.equal(seenPrompts.length, 0);
});
