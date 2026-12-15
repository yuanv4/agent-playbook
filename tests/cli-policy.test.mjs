import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { confirmTerminal } from '../src/cli/policy.mjs';
import { fixture } from './cli-fixture.mjs';
import { runNode } from './subprocess.mjs';

const modify = [
  ['search', 'graph'], ...['blueprint.structure', 'data.structure', 'material.structure'].map(content => ['read', '--content', content]),
  ['inspect', 'screenshot'], ['python'], ['build', 'compile'], ['bridge', 'prepare'], ['bridge', 'deploy'],
  ...['batch', 'create_blueprint', 'save', 'data_batch', 'material_batch', 'actor_batch'].map(action => ['edit', action]),
  ...['pie_start', 'pie_stop', 'automation_run', 'automation_stop'].map(action => ['play', action]),
];

test('CLI refuses every effect, even with --ipc, before any bridge, Editor or build request', async t => {
  const { cli, phases, dir, calls } = fixture(t);
  const files = readdirSync(dir);
  for (const action of modify) {
    const denied = await cli([...action, '--ipc'], 3);
    assert.equal(denied.error.code, 'approval_denied');
  }
  assert.deepEqual(phases, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(dir), files);
});

test('CLI ignores ambient approval and refuses to use piped input as human confirmation', t => {
  const { dir } = fixture(t);
  const child = runNode([join(import.meta.dirname, '../src/cli/ue427.mjs'), 'edit', 'save', '--confirm', '--session', 's', '--input', '-'],
    { cwd: dir, env: { ...process.env, UE427_APPROVE: 'yes' }, input: JSON.stringify({ packages: ['/Game/Test'] }) });
  assert.equal(child.status, 3, child.stdout);
  assert.equal(JSON.parse(child.stdout).error.code, 'approval_denied');
  assert.deepEqual(readdirSync(dir), ['模拟工程.uproject']);
});

const editor = ['--confirm', '--session', 's'];
const asset = '/Game/Test';
const material = { kind: 'scalar', name: 'Amount', association: 'global', index: -1 };
const blueprint = { expectedDirty: false, operations: [{ opId: 'v', op: 'add_variable', name: 'Score', type: { category: 'int', container: 'none' } }] };
const dataOp = { opId: 'field', op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' }, expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } };

test('CLI obtains separate loading consent and refuses outdated capabilities for every structure reader', async t => {
  const { cli, phases, calls, ready, deps } = fixture(t);
  const root = 'C:/Test/Plugins/UE427EditorBridge';
  const dll = root + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  ready.capabilities.push('runtime_identity_v1');
  ready.runtime_identity = { unavailable: [], module_path: dll, module_manager_path: dll, plugin_root: root };
  const all = ready.capabilities;
  const yes = deps.confirm;
  for (const [args, input, op] of [
    [['search', 'graph'], { asset, graph: { name: 'Graph' } }, 'discover_blueprint_graph'],
    [['read'], { content: 'data.structure', target: asset }, 'read_data_structure'],
    [['read'], { content: 'material.structure', target: asset, ...material }, 'read_material_structure'],
    [['read'], { content: 'blueprint.structure', target: asset }, 'read_blueprint_structure'],
  ]) {
    deps.confirm = () => false;
    await cli([...args, ...editor], 3, input);
    assert.deepEqual(calls, []);
    deps.confirm = yes;
    await cli([...args, ...editor], 0, input);
    assert.deepEqual(calls.splice(0), ['status', op]);
    ready.capabilities = [];
    await cli([...args, ...editor], op === 'read_blueprint_structure' ? 4 : 5, input);
    assert.deepEqual(calls.splice(0), ['status']);
    ready.capabilities = all;
  }
  assert.equal(phases.length, 8);
});

test('CLI asks about implicit and default compilation independently from editing, and never saves a batch', async t => {
  const { cli, phases, calls, deps } = fixture(t);
  for (const [action, input, op] of [
    ['batch', { asset, batch: blueprint }, 'blueprint_batch'],
    ['batch', { asset, batch: { ...blueprint, compileAfter: false } }, 'blueprint_batch'],
    ['create_blueprint', { asset, parentClass: '/Script/Engine.Actor' }, 'create_blueprint'],
  ]) {
    const args = ['edit', action, ...editor];
    const yes = deps.confirm;
    deps.confirm = item => item.phase !== 'blueprint.compile';
    await cli(args, 3, input);
    assert.deepEqual(calls, []);
    deps.confirm = yes;
    await cli(args, 0, input);
    assert.deepEqual(phases.splice(0), ['edit.' + action, 'blueprint.compile']);
    assert.deepEqual(calls.splice(0), ['status', op]);
  }
  for (const packages of [[], [asset, asset], ['*']]) await cli(['edit', 'save', ...editor], 2, { packages });
  assert.deepEqual(calls, []);
  await cli(['edit', 'save', ...editor], 0, { packages: [asset] });
  assert.deepEqual(phases, ['edit.save']);
  assert.deepEqual(calls, ['status', 'save_packages']);
});

test('CLI preserves CAS observations, compares by domain, and retains partial results without replay', async t => {
  const { cli, calls, deps } = fixture(t);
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
    const { result } = await cli(['edit', action, ...editor], 5, { asset, batch });
    assert.deepEqual(structuredClone(received.operations[0]), op);
    assert.equal(result.report.operation_results[1].status, 'failed');
    assert.equal(result.report.saved, false);
    assert.deepEqual(calls.splice(0), ['status', action]);
  }
  await cli(['edit', 'material_batch', ...editor], 2, { asset, batch: { expectedDirty: false, operations: [{ ...materialOp, value: 1.1 }] } });
  assert.deepEqual(calls, []);
});

test('CLI enforces distinct screenshot, control and arbitrary Python decisions', async t => {
  const { cli, calls, dir, phases, deps } = fixture(t);
  const path = join(dir, 'image.png');
  await cli(['inspect', 'screenshot', '--output-path', join(dir, '..', 'out.png'), ...editor], 2);
  await cli(['play', 'pie_stop', ...editor], 2);
  await cli(['play', 'automation_stop', ...editor], 2);
  assert.deepEqual(calls, []);
  await cli(['inspect', 'screenshot', '--output-path', path, ...editor]);
  await cli(['play', 'pie_start', ...editor]);
  await cli(['play', 'pie_stop', '--run-id', 'p', ...editor]);
  await cli(['play', 'automation_run', ...editor], 0, { tests: ['Fixture'] });
  await cli(['play', 'automation_stop', '--run-id', 'a', ...editor]);
  await cli(['python', ...editor], 0, { code: 'pass' });
  assert.deepEqual(phases, ['inspect.screenshot', 'play.pie_start', 'play.pie_stop', 'play.automation_run', 'play.automation_stop', 'python.execute']);
  assert.equal(calls.length, 12);
  deps.confirm = () => false;
  await cli(['python', ...editor], 3, { code: 'pass' });
  assert.equal(calls.length, 12);
});

test('CLI keeps project planning offline and confirms compile, skip, close and reopen before running', async t => {
  const { cli, dir, calls, deps, phases } = fixture(t);
  const steps = [];
  let running = true;
  deps.buildDependencies = {
    logDir: dir, findEditorPids: () => running ? [100] : [],
    closeEditor() { steps.push('close'); running = false; },
    reopenEditor() { steps.push('reopen'); },
    runProcess() { steps.push('compile'); return { exitCode: 0, output: 'Build succeeded' }; },
  };
  await cli(['build', 'check']);
  await cli(['build', 'plan', '--engine-root', dir, '--session', 's'], 2);
  const plan = await cli(['build', 'plan', '--engine-root', dir, '--mode', 'ubt'], 5);
  assert.equal(plan.result.blockedReason, 'editor_running_requires_ubt');
  assert.deepEqual(calls, []);
  const argv = ['build', 'compile', '--engine-root', dir, '--confirm', '--mode', 'ubt', '--skip-static-check', 'true', '--close-editor', 'true', '--reopen-editor', 'true'];
  const yes = deps.confirm;
  const required = ['build.compile', 'build.skipStaticCheck', 'editor.close', 'editor.reopen'];
  for (const denied of required) {
    deps.confirm = event => event.phase !== denied;
    await cli(argv, 3);
    assert.deepEqual(steps, []);
  }
  deps.confirm = yes;
  await cli(argv);
  assert.deepEqual(phases, required);
  assert.deepEqual(steps, ['close', 'compile', 'reopen']);
});

test('CLI keeps lock identity after an unconfirmed compile and refuses another invocation', async t => {
  const { cli, dir, deps } = fixture(t);
  const runProcess = t.mock.fn(() => ({ timedOut: true, exitCode: 124, output: 'ERROR: Timeout' }));
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const argv = ['build', 'compile', '--engine-root', dir, '--confirm'];
  const timedOut = await cli(argv, 6);
  assert.equal(timedOut.code, 'timeout');
  assert.equal(timedOut.result.lockRetained, true);
  assert.equal((await cli(argv, 5)).result.lockPath, timedOut.result.lockPath);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('CLI refuses to close or compile when the selected Editor session changed', async t => {
  const { cli, dir, calls, deps } = fixture(t);
  const effects = t.mock.fn();
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [100], closeEditor: effects, runProcess: effects };
  const cmd = ['build', 'compile', '--engine-root', dir, '--confirm', '--session', 'old', '--close-editor', 'true'];
  await cli(cmd, 4);
  assert.deepEqual(calls, ['status']);
  deps.editorRequest = () => { throw Object.assign(new Error('lost handshake'), { code: 'editor_endpoint_unavailable' }); };
  await cli(cmd, 4);
  assert.equal(effects.mock.callCount(), 0);
});

test('an interrupted compile retains its lock and returns the original reason without retry', async t => {
  const { cli, deps, dir } = fixture(t);
  const interrupt = new AbortController();
  deps.signal = interrupt.signal;
  const runProcess = t.mock.fn((_, __, { signal }) => { interrupt.abort(); signal.throwIfAborted(); });
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const body = await cli(['build', 'compile', '--engine-root', dir, '--confirm'], 6);
  assert.equal(body.error.code, 'cancelled');
  assert.equal(body.error.lockRetained, true);
  assert.ok(body.error.lockPath && body.error.lockWarning);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('CLI refuses project redirects and overwrite without explicit consent for screenshots', async t => {
  const { cli, calls, dir } = fixture(t);
  const file = join(dir, 'existing.png');
  const capture = ['inspect', 'screenshot', ...editor, '--output-path'];
  writeFileSync(file, 'original');
  await cli([...capture, file], 2);
  symlinkSync(dir, join(dir, 'redirect'), 'junction');
  await cli([...capture, join(dir, 'redirect', 'new.png')], 2);
  if (process.platform === 'win32') await cli([...capture, file + ':other.png'], 2);
  assert.deepEqual(calls, []);
  await cli([...capture, file, '--overwrite', 'true']);
  assert.deepEqual(calls, ['status', 'inspect_runtime']);
});

test('an explicit Live Coding request with reflected header changes cannot switch to UBT', async t => {
  const { cli, phases, calls, dir, deps } = fixture(t);
  const probe = t.mock.fn(() => [123]);
  const close = t.mock.fn(() => false);
  deps.buildDependencies = { logDir: dir, findEditorPids: probe, closeEditor: close, runProcess: () => assert.fail('UBT ran') };
  const flags = ['--mode', 'live_coding', '--header-changed', 'true', '--close-editor', 'true', '--engine-root', dir];
  for (const action of ['plan', 'compile']) {
    const failure = await cli(['build', action, ...flags, '--confirm'], 2);
    assert.equal(failure.error.code, 'invalid_args');
  }
  assert.deepEqual(phases, []);
  assert.deepEqual(calls, []);
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 0);
});

test('CLI rejects conflicting confirmation and stdin before waiting for a JSON body', t => {
  const { dir } = fixture(t);
  const child = runNode([join(import.meta.dirname, '../src/cli/ue427.mjs'), 'edit', 'save', '--confirm', '--input', '-'],
    { cwd: dir, input: '' });
  assert.equal(child.status, 3, child.stdout);
  assert.equal(JSON.parse(child.stdout).error.code, 'approval_denied');
});

test('terminal confirmation shows the exact scope, takes a single step and treats Ctrl+C as cancellation', async () => {
  const prompt = { phase: 'edit.save', args: { packages: ['/Game/Fixture'], escaped: '\u001b[2J' }, reason: 'save selected packages' };
  const controller = new AbortController();
  for (const answer of ['edit.save', 'yes', 'edit.batch', '', null, '\x03']) {
    const input = new PassThrough();
    const output = new PassThrough();
    output.isTTY = true;
    const question = confirmTerminal(prompt, controller.signal, { input, output });
    const shown = output.read().toString();
    assert.match(shown, /Game\/Fixture/);
    assert.match(shown, /edit\.save/);
    assert.match(shown, /\\u001b\[2J/);
    if (answer === '\x03') {
      input.write(answer);
      await assert.rejects(question, { code: 'cancelled' });
    } else {
      if (answer === null) input.end();
      else input.write(answer + '\r');
      assert.equal(await question, answer === prompt.phase);
    }
    input.destroy();
    output.destroy();
  }
});
