import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from '../fixtures/mcp-fixture.mjs';
import { ACTION_VERSION, BUILD_ID, operationEffect } from '../../tools/ue427/src/contract/wire.mjs';
import { requestBody } from '../../tools/ue427/src/request-body.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { generateActionModule, prepareAction } from '../../scripts/ue427/prepare-action.mjs';
import { confirmStep } from '../../tools/ue427/mcp/ue427/confirmation.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

function setup(t, slot = 'edit.bounds') {
  const f = fixture(t, { ipc: true });
  const { dir, ready, project, deps, invoke } = f;
  const session = ready.session = randomUUID().toUpperCase();
  const root = join(dir, 'Saved/UE427EditorBridge/Actions', session);
  const grants = join(dir, 'UE427EditorBridge/ActionApprovals', session);
  const trust = ready.action_trust = { version: ACTION_VERSION, epoch: 'a'.repeat(32), pins: {}, root,
    engine: '4.27.2-0+Branch|Build', engineBuildId: 'engine' };
  const plugin = 'D:/UE/Engine/Plugins/UE427EditorBridge';
  const module = plugin + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  ready.capabilities.push('runtime_identity_v1');
  ready.runtime_identity = { plugin_root: plugin, module_path: module, module_manager_path: module, unavailable: [] };
  const path = join(dir, 'fixture.dll');
  const actionCandidate = join(dir, 'action-candidate.json');
  function build(data, extra = {}) {
    writeFileSync(path, data);
    writeFileSync(actionCandidate, JSON.stringify({ version: ACTION_VERSION, status: 'compiled', slot,
      bridge: BUILD_ID, sha256: sha(data), sourceSha256: sha('sources'), codeSha256: sha('code'), path,
      imports: ['UE4Editor-Core.dll'], toolchain: 'fixture', entry: 'UE427ActionRun', machine: 'x64',
      delayImports: false, engineBuildId: 'engine', engineVersion: '4.27.2', ...extra }));
  }
  build('one');
  const args = { project, session, action: 'native', slot, target: '/Game/Test', params: { expected: true, value: false } };
  const calls = [];
  deps.approvalBase = dir;
  deps.editorRequest = async (request, options) => {
    if (request.operation === 'status') return { report: ready };
    assert.equal(request.operation, 'native_action');
    const id = randomUUID();
    const cleanup = await options.beforeActionPublish(id);
    try {
      assert.throws(() => options.beforeActionPublish(randomUUID()), /already published/);
      const wire = requestBody(request, id);
      const grant = JSON.parse(readFileSync(join(grants, id + '.json')));
      calls.push({ grant, wire, request });
      trust.pins[slot] = request.manifest;
      return { report: { status: 'ok' } };
    } finally { await cleanup(); }
  };
  const run = (fields, outcome, options) => invoke(slot.startsWith('control.') ? 'ue427_play' : 'ue427_edit',
    { ...args, ...fields }, outcome, options);
  return { ...f, run, root, session, trust, calls, args, actionCandidate, build, grants, path };
}

for (const slot of ['edit.bounds', 'write.note', 'control.fps']) {
  test(slot + ' pins only code and binds each execution to a fresh, exact local decision', async t => {
    const { run, calls, actionCandidate, phases, trust, grants, root, args } = setup(t, slot);
    await run({ actionCandidate });
    await run({ params: { value: 7 } });
    assert.deepEqual(phases, ['action.native', 'action.execute', 'action.execute']);
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0].grant.requestId, calls[1].grant.requestId);
    for (const { grant, wire } of calls) {
      assert.equal(grant.version, 'ue427-action-approval-v1');
      assert.equal(grant.requestId, wire.request_id);
      assert.equal(grant.epoch, trust.epoch);
      assert.equal(grant.project, wire.project);
      assert.equal(grant.manifest, sha(readFileSync(join(root, wire.manifest + '.json'))));
      assert.equal(grant.input, wire.input);
      assert.equal(grant.slot, slot);
      assert.equal(grant.session, args.session);
      assert(!('approve' in wire || 'epoch' in wire || 'previousPin' in wire));
      assert.equal(operationEffect(wire.operation), 'write');
    }
    assert.equal(calls[1].grant.previousPin, calls[0].grant.manifest);
    assert.deepEqual(JSON.parse(calls[1].grant.input).params, { value: 7 });
    assert.deepEqual(readdirSync(grants), []);
  });
}

test('invalid action root and old builds fail runtime verification before asking for consent', async t => {
  const { run, calls, phases, ready, trust, root, actionCandidate } = setup(t);
  for (const value of [undefined, 1, 'relative/path']) {
    trust.root = value;
    assert.equal((await run({ actionCandidate }, 'unavailable')).error.code, 'runtime_mismatch');
  }
  trust.root = root;
  ready.build_id = 'UE427EditorBridge-0.12.2-cpp-query-v1';
  assert.equal((await run({ actionCandidate }, 'unavailable')).error.code, 'runtime_mismatch');
  assert.deepEqual(calls, []);
  assert.deepEqual(phases, []);
});

test('replacement rejection keeps old files and pin, revoke requires resubmission and both decisions', async t => {
  const { run, build, calls, actionCandidate, phases, trust, root, args } = setup(t);
  await run({ actionCandidate });
  const prior = trust.pins[args.slot];
  build('two');
  await run({ actionCandidate }, 'denied', { confirm: scope => scope.phase === 'action.native' });
  assert.equal(trust.pins[args.slot], prior);
  assert.equal(readdirSync(root).length, 2);
  await run({});
  assert.equal(calls.at(-1).request.sha256, sha('one'));
  await run({ actionCandidate });
  assert.equal(calls.at(-1).request.sha256, sha('two'));
  assert.notEqual(trust.pins[args.slot], prior);
  delete trust.pins[args.slot];
  await run({}, 'denied');
  await run({ actionCandidate });
  assert.deepEqual(phases.slice(-2), ['action.native', 'action.execute']);
  assert.equal(calls.length, 4);
});

test('failed, cancelled or stale confirmations never stage or invoke actions', async t => {
  const { run, calls, root, actionCandidate, trust } = setup(t);
  await run({ actionCandidate }, 'denied', { confirm: undefined });
  await run({ actionCandidate }, 'denied', { confirm: () => false });
  await run({ actionCandidate }, 'denied', { confirm: scope => {
    if (scope.phase === 'action.execute') trust.epoch = 'b'.repeat(32);
    return true;
  } });
  const interrupt = new AbortController();
  await run({ actionCandidate }, 'cancelled', { signal: interrupt.signal, confirm() { interrupt.abort(); return true; } });
  assert.equal(calls.length, 0);
  assert.equal(existsSync(root), false);
});

test('host errors during either native action decision deny the action before staging', async t => {
  const { run, calls, root, grants, actionCandidate } = setup(t);
  for (const phase of ['action.native', 'action.execute']) {
    const denied = await run({ actionCandidate }, 'denied', {
      async confirm(scope) {
        if (scope.phase === phase) throw new Error('host disconnected');
        return true;
      },
    });
    assert.equal(denied.error.code, 'approval_denied');
    assert.doesNotMatch(denied.error.message, /host disconnected/);
  }
  const refusal = await run({ actionCandidate }, 'denied', {
    confirm() { throw Object.assign(new Error('explicit refusal'), { code: 'approval_denied' }); },
  });
  assert.equal(refusal.error.message, 'explicit refusal');
  assert.deepEqual(calls, []);
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(grants), false);
});

test('old bridges, wrong kinds, forged decisions, oversized inputs and altered DLLs fail closed', async t => {
  const { run, ready, calls, phases, actionCandidate, path, build } = setup(t);
  await run({ slot: 'control.stop', actionCandidate }, 'invalid');
  await run({ slot: 'edit../x', actionCandidate }, 'invalid');
  await run({ approve: true, actionCandidate }, 'invalid');
  await run({ actionCandidate, params: { text: '界'.repeat(3000) } }, 'invalid');
  await run({ actionCandidate }, 'denied', { ipc: false });
  writeFileSync(path, 'changed');
  await run({ actionCandidate }, 'denied');
  build('one', { entry: 'UE427QueryRun' });
  await run({ actionCandidate }, 'invalid');
  build('one');
  delete ready.action_trust;
  await run({ actionCandidate }, 'unavailable');
  assert.deepEqual([calls, phases], [[], []]);
});

test('staged DLL or manifest changes during confirmation fail without publication', async t => {
  const { run, root, calls, actionCandidate } = setup(t);
  await run({ actionCandidate });
  for (const ext of ['.dll', '.json']) {
    const path = join(root, readdirSync(root).find(name => name.endsWith(ext)));
    const original = readFileSync(path);
    await run({}, 'denied', { confirm() { writeFileSync(path, 'different'); return true; } });
    writeFileSync(path, original);
  }
  assert.equal(calls.length, 1);
});

test('a successful receipt must echo the exact slot, manifest, DLL and effect boundary', async t => {
  const { run, calls, actionCandidate } = setup(t);
  await run({ actionCandidate });
  const [{ request, wire }] = calls;
  const receipt = { ...wire, schema: 'ue427-editor-receipt-v1', build_id: BUILD_ID, status: 'ok',
    result: { status: 'ok' }, capabilities: ['native_action_v1'], possibly_modified: true, sha256: request.sha256 };
  const parse = fields => parseReceipt(JSON.stringify({ ...receipt, ...fields }),
    { request, requestId: wire.request_id, project: wire.project });
  assert.equal(parse({}).status, 'ok');
  for (const key of ['operation', 'slot', 'manifest', 'sha256', 'possibly_modified', 'result', 'capabilities']) {
    assert.throws(() => parse({ [key]: undefined }), /mismatch/);
  }
});

test('query dialog fallback never grants native actions', async () => {
  for (const phase of ['action.native', 'action.execute']) {
    const host = { getClientCapabilities: () => ({}) };
    assert.equal(await confirmStep(host, { phase }, new AbortController().signal, 1, () => assert.fail()), false);
  }
});

test('offline action generation binds a reviewed slot and exports only the action ABI', async t => {
  const { dir } = fixture(t);
  const file = 'tools/ue427/native/ActionExamples/ControlFPS.inl';
  const identity = await prepareAction({ slot: 'control.fps', file });
  assert.equal(identity.status, 'planned');
  assert.equal(identity.approved, false);
  await assert.rejects(prepareAction({ slot: 'query.x', file }));
  const { sourceDir, moduleName } = await generateActionModule({ hostParent: dir, identity, source: readFileSync(file, 'utf8') });
  const entry = readFileSync(join(sourceDir, moduleName + '.cpp'), 'utf8');
  assert.match(entry, /UE427ActionRun/);
  assert.match(entry, /control\.fps/);
  assert.doesNotMatch(entry, /UE427QueryRun/);
});
