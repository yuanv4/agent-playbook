import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { callTool } from '../../mcp/ue427/run.mjs';
import { MAX_INLINE_IMAGE_BYTES } from '../../mcp/ue427/result.mjs';
import { fixture } from '../fixtures/mcp-fixture.mjs';

const effects = [
  ['ue427_load', { content: 'graph' }],
  ...['blueprint.structure', 'data.structure', 'material.structure'].map(content => ['ue427_load', { content }]),
  ['ue427_screenshot', {}], ['ue427_python', {}],
  ['ue427_compile', {}],
  ...['prepare', 'deploy'].map(action => ['ue427_bridge_maintain', { action }]),
  ...['batch', 'create_blueprint', 'data_batch', 'material_batch', 'actor_batch'].map(action => ['ue427_edit', { action }]),
  ['ue427_save', { packages: ['/Game/Test'] }],
  ...['pie_start', 'pie_stop', 'automation_run', 'automation_stop'].map(action => ['ue427_play', { action }]),
  ['ue427_native', { mode: 'query', target: '/Game/Test' }],
  ['ue427_native', { mode: 'action', slot: 'edit.bounds', target: '/Game/Test', params: {} }],
];

test('Live and effect tools require IPC before any bridge, Editor or build request', async t => {
  const { invoke, dir, calls } = fixture(t, { ipc: false });
  const files = readdirSync(dir);
  for (const [name, args] of effects) {
    const denied = await invoke(name, args, 'denied');
    assert.equal(denied.error.code, 'approval_denied');
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(dir), files);
});

test('Cross-tool action bypass attempts are rejected before dispatch', async t => {
  const { invoke, calls } = fixture(t, { ipc: true });
  const bypasses = [
    ['ue427_edit', { action: 'save', session: 's', packages: ['/Game/Test'] }],
    ['ue427_edit', { action: 'native', session: 's', slot: 'edit.bounds', target: '/Game/Test', params: {} }],
    ['ue427_bridge', { action: 'prepare' }],
    ['ue427_bridge', { action: 'deploy' }],
    ['ue427_build', { action: 'compile' }],
    ['ue427_search', { action: 'graph', session: 's' }],
    ['ue427_inspect_runtime', { action: 'screenshot', session: 's' }],
    ['ue427_play', { action: 'pie_status', session: 's' }],
    ['ue427_play', { action: 'automation_list', session: 's' }],
    ['ue427_play', { action: 'automation_status', session: 's' }],
    ['ue427_play', { action: 'native', session: 's', slot: 'control.fps', target: 'fps', params: {} }],
    ['ue427_read', { target: '/Game/Test', content: 'blueprint.structure', session: 's' }],
    ['ue427_read', { target: '/Game/Test', content: 'blueprint', session: 's' }],
    ['ue427_read', { target: '/Game/Test', content: 'widget.tree', session: 's', queryCandidate: 'C:/tmp/q.json' }],
    ['ue427_bridge_maintain', { action: 'deploy', closeEditor: true }],
  ];
  for (const [name, args] of bypasses) {
    await invoke(name, args, 'invalid');
  }
  assert.deepEqual(calls, []);
});

const editor = { session: 's' };
const asset = '/Game/Test';
const material = { kind: 'scalar', name: 'Amount', association: 'global', index: -1 };
const blueprint = { expectedDirty: false, operations: [{ opId: 'v', op: 'add_variable', name: 'Score', type: { category: 'int', container: 'none' } }] };
const dataOp = { opId: 'field', op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' }, expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } };

test('Load tool executes fixed structure readers and refuses outdated capabilities without server elicitation', async t => {
  const { invoke, calls, ready } = fixture(t, { ipc: true });
  const root = 'C:/Test/Plugins/UE427EditorBridge';
  const dll = root + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  ready.capabilities.push('runtime_identity_v1');
  ready.runtime_identity = { unavailable: [], module_path: dll, module_manager_path: dll, plugin_root: root };
  const all = ready.capabilities;
  for (const [args, op] of [
    [{ content: 'graph', asset, graph: { name: 'Graph' } }, 'discover_blueprint_graph'],
    [{ content: 'graph', target: asset, graph: { name: 'Graph' } }, 'discover_blueprint_graph'],
    [{ content: 'data.structure', target: asset }, 'read_data_structure'],
    [{ content: 'material.structure', target: asset, ...material }, 'read_material_structure'],
    [{ content: 'blueprint.structure', target: asset }, 'read_blueprint_structure'],
    [{ content: 'blueprint.structure', asset }, 'read_blueprint_structure'],
  ]) {
    await invoke('ue427_load', { ...args, ...editor });
    assert.deepEqual(calls.splice(0), ['status', op]);
    ready.capabilities = [];
    await invoke('ue427_load', { ...args, ...editor }, op === 'read_blueprint_structure' ? 'unavailable' : 'failed');
    assert.deepEqual(calls.splice(0), ['status']);
    ready.capabilities = all;
  }
});

test('Edit and save stay separate tools and succeed without server elicitation', async t => {
  const { invoke, calls } = fixture(t, { ipc: true });
  for (const [action, input, op] of [
    ['batch', { asset, batch: blueprint }, 'blueprint_batch'],
    ['batch', { asset, batch: { ...blueprint, compileAfter: false } }, 'blueprint_batch'],
    ['create_blueprint', { asset, parentClass: '/Script/Engine.Actor' }, 'create_blueprint'],
  ]) {
    await invoke('ue427_edit', { action, ...editor, ...input });
    assert.deepEqual(calls.splice(0), ['status', op]);
  }
  for (const packages of [[], [asset, asset], ['*']]) await invoke('ue427_save', { ...editor, packages }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_save', { ...editor, packages: [asset] });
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

test('Split screenshot, control and Python tools enforce parameter guards and succeed without elicitation', async t => {
  const { invoke, calls, dir } = fixture(t, { ipc: true });
  const path = join(dir, 'image.png');
  await invoke('ue427_screenshot', { ...editor, action: 'logs', output_path: path }, 'invalid');
  await invoke('ue427_screenshot', { ...editor, output_path: join(dir, '..', 'out.png') }, 'invalid');
  await invoke('ue427_play', { action: 'pie_stop', ...editor }, 'invalid');
  await invoke('ue427_play', { action: 'automation_stop', ...editor }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_screenshot', { ...editor, output_path: path });
  await invoke('ue427_play', { action: 'pie_start', ...editor });
  await invoke('ue427_play', { action: 'pie_stop', ...editor, run_id: 'p' });
  await invoke('ue427_play', { action: 'automation_run', ...editor, tests: ['Fixture'] });
  await invoke('ue427_play', { action: 'automation_stop', ...editor, run_id: 'a' });
  await invoke('ue427_python', { ...editor, code: 'pass' });
  assert.equal(calls.length, 12);
});

test('Build stays read-only while compile runs with explicit close and reopen options', async t => {
  const { invoke, dir, calls, deps } = fixture(t, { ipc: true });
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
  const args = { engineRoot: dir, mode: 'ubt', skipStaticCheck: true, closeEditor: true, reopenEditor: true };
  await invoke('ue427_compile', args);
  assert.deepEqual(steps, ['close', 'compile', 'reopen']);
});

test('Tool calls keep lock identity after an unconfirmed compile and refuse another invocation', async t => {
  const { invoke, dir, deps } = fixture(t, { ipc: true });
  const runProcess = t.mock.fn(() => ({ timedOut: true, exitCode: 124, output: 'ERROR: Timeout' }));
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const args = { engineRoot: dir };
  const timedOut = await invoke('ue427_compile', args, 'unknown');
  assert.equal(timedOut.code, 'timeout');
  assert.equal(timedOut.result.lockRetained, true);
  assert.equal((await invoke('ue427_compile', args, 'failed')).result.lockPath, timedOut.result.lockPath);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('Tool calls refuse to close or compile when the selected Editor session changed', async t => {
  const { invoke, dir, calls, deps } = fixture(t, { ipc: true });
  const effects = t.mock.fn();
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [100], closeEditor: effects, runProcess: effects };
  const args = { engineRoot: dir, session: 'old', closeEditor: true };
  await invoke('ue427_compile', args, 'unavailable');
  assert.deepEqual(calls, ['status']);
  deps.editorRequest = () => { throw Object.assign(new Error('lost handshake'), { code: 'editor_endpoint_unavailable' }); };
  await invoke('ue427_compile', args, 'unavailable');
  assert.equal(effects.mock.callCount(), 0);
});

test('an interrupted compile retains its lock and returns the original reason without retry', async t => {
  const { invoke, deps, dir } = fixture(t, { ipc: true });
  const interrupt = new AbortController();
  deps.signal = interrupt.signal;
  const runProcess = t.mock.fn((_, __, { signal }) => { interrupt.abort(); signal.throwIfAborted(); });
  deps.buildDependencies = { logDir: dir, findEditorPids: () => [], runProcess };
  const body = await invoke('ue427_compile', { engineRoot: dir }, 'unknown');
  assert.equal(body.error.code, 'cancelled');
  assert.equal(body.error.lockRetained, true);
  assert.ok(body.error.lockPath && body.error.lockWarning);
  assert.equal(runProcess.mock.callCount(), 1);
});

test('Tool calls refuse project redirects and overwrite without explicit overwrite flag for screenshots', async t => {
  const { invoke, calls, dir } = fixture(t, { ipc: true });
  const file = join(dir, 'existing.png');
  writeFileSync(file, 'original');
  await invoke('ue427_screenshot', { ...editor, output_path: file }, 'invalid');
  symlinkSync(dir, join(dir, 'redirect'), 'junction');
  await invoke('ue427_screenshot', { ...editor, output_path: join(dir, 'redirect', 'new.png') }, 'invalid');
  if (process.platform === 'win32') await invoke('ue427_screenshot', { ...editor, output_path: file + ':other.png' }, 'invalid');
  assert.deepEqual(calls, []);
  await invoke('ue427_screenshot', { ...editor, output_path: file, overwrite: true });
  assert.deepEqual(calls, ['status', 'inspect_runtime']);
});

test('an explicit Live Coding request with reflected header changes cannot switch to UBT', async t => {
  const { invoke, calls, dir, deps } = fixture(t, { ipc: true });
  const probe = t.mock.fn(() => [123]);
  const close = t.mock.fn(() => false);
  deps.buildDependencies = { logDir: dir, findEditorPids: probe, closeEditor: close, runProcess: () => assert.fail('UBT ran') };
  const args = { mode: 'live_coding', headerChanged: true, closeEditor: true, engineRoot: dir };
  const planFailure = await invoke('ue427_build', { action: 'plan', ...args }, 'invalid');
  assert.equal(planFailure.error.code, 'invalid_args');
  const compileFailure = await invoke('ue427_compile', args, 'invalid');
  assert.equal(compileFailure.error.code, 'invalid_args');
  assert.deepEqual(calls, []);
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 0);
});

test('screenshot rejects drive-less paths and canonicalizes output_path', async t => {
  const { invoke, calls, dir, deps } = fixture(t, { ipc: true });
  const shotsDir = join(dir, 'Shots');
  const escapeDir = join(dir, '..', 'escape-shots-' + Date.now());
  mkdirSync(shotsDir);
  mkdirSync(escapeDir);
  t.after(() => rmSync(escapeDir, { recursive: true, force: true }));

  if (process.platform === 'win32') {
    for (const bad of ['/Shots/a.png', '\\Shots\\a.png', 'D:a.png', '\\\\server\\share\\a.png']) {
      await invoke('ue427_screenshot', { ...editor, output_path: bad }, 'invalid');
    }
    assert.deepEqual(calls, []);
  }

  const sentRequests = [];
  const origReq = deps.editorRequest;
  deps.editorRequest = req => { sentRequests.push(req); return origReq(req); };
  const nonCanonical = join(shotsDir, 'sub', '..', 'clean.png');
  await invoke('ue427_screenshot', { ...editor, output_path: nonCanonical });
  const shotReq = sentRequests.find(r => r.operation === 'inspect_runtime');
  assert.equal(shotReq.runtime.output_path, join(shotsDir, 'clean.png'));
});

test('compile blocks unsafe registry engines before running UBT', async t => {
  const { invoke, dir, deps } = fixture(t, { ipc: true });
  const engineDir = join(dir, 'Engine427');
  mkdirSync(engineDir);
  deps.buildDependencies = {
    logDir: dir,
    registryEngine: async () => engineDir,
    findEditorPids: async () => [],
    runProcess: async () => ({ exitCode: 0, output: 'Build succeeded', timedOut: false }),
  };
  const ok = await invoke('ue427_compile', { skipStaticCheck: true });
  assert.equal(ok.ok, true);

  const linkEngine = join(dir, 'LinkEngine');
  symlinkSync(engineDir, linkEngine, 'junction');
  deps.buildDependencies = {
    logDir: dir,
    registryEngine: async () => linkEngine,
    findEditorPids: async () => [],
    runProcess: () => assert.fail('UBT should not run'),
  };
  const blocked = await invoke('ue427_compile', { skipStaticCheck: true }, 'failed');
  assert.equal(blocked.result.errorCode, 'unsafe_path');
});

test('ue427_screenshot defaults to JSON path-only and attaches verified PNG only when inlineImage is true', async t => {
  const { project, dir, deps, ready } = fixture(t, { ipc: true });
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const sent = [];
  let behavior = 'png';
  deps.editorRequest = req => {
    sent.push(req);
    if (req.operation === 'status') return { report: ready, receiptPath: 'status.json', elapsedMs: 1 };
    const out = req.runtime.output_path;
    if (behavior === 'png') writeFileSync(out, pngBytes);
    else if (behavior === 'not_png') writeFileSync(out, Buffer.from('NOT_A_PNG_HEADER_PAYLOAD_LONG_ENOUGH_TO_PASS_MIN_SIZE_CHECK'));
    else if (behavior === 'truncated_png') writeFileSync(out, Buffer.from('89504e470d0a1a0a00', 'hex'));
    else if (behavior === 'no_idat_png') {
      // Valid 8B sig + 25B IHDR + 12B IEND = 45 bytes, but zero IDAT chunks.
      writeFileSync(out, Buffer.concat([pngBytes.subarray(0, 33), pngBytes.subarray(pngBytes.length - 12)]));
    } else if (behavior === 'bad_crc_png') {
      const corrupted = Buffer.from(pngBytes);
      corrupted[corrupted.length - 13] ^= 0xff; // flip 1 byte in IDAT CRC without changing length
      writeFileSync(out, corrupted);
    } else if (behavior === 'highbit_chunk_png') {
      // Flip bit 7 of IDAT chunk type ('I' 0x49 -> 0xC9) AND recompute valid CRC32 to verify latin1/raw-byte chunk checks.
      const forged = Buffer.from(pngBytes);
      const idatPos = forged.indexOf(Buffer.from('IDAT', 'latin1'));
      const idatLen = forged.readUInt32BE(idatPos - 4);
      forged[idatPos] = 0xc9;
      let c = 0xffffffff;
      for (const byte of forged.subarray(idatPos, idatPos + 4 + idatLen)) {
        c ^= byte;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      forged.writeUInt32BE((c ^ 0xffffffff) >>> 0, idatPos + 4 + idatLen);
      writeFileSync(out, forged);
    } else if (behavior === 'missing_iend') writeFileSync(out, Buffer.concat([pngBytes.subarray(0, pngBytes.length - 12), Buffer.alloc(12, 0x41)]));
    else if (behavior === 'oversized') writeFileSync(out, Buffer.concat([pngBytes, Buffer.alloc(MAX_INLINE_IMAGE_BYTES)]));
    else if (behavior === 'size_mismatch') {
      writeFileSync(out, pngBytes);
      return { report: { status: 'ok', session: 's', project, request_id: 'r', output_path: out, width: 1, height: 1, bytes: pngBytes.length + 10 }, receiptPath: 'shot.json', elapsedMs: 1 };
    } else if (behavior === 'dim_mismatch') {
      writeFileSync(out, pngBytes);
      return { report: { status: 'ok', session: 's', project, request_id: 'r', output_path: out, width: 99, height: 1, bytes: pngBytes.length }, receiptPath: 'shot.json', elapsedMs: 1 };
    } else if (behavior === 'mismatch') {
      const otherPath = join(dir, 'other.png');
      writeFileSync(out, pngBytes);
      writeFileSync(otherPath, pngBytes);
      return { report: { status: 'ok', session: 's', project, request_id: 'r', output_path: otherPath, width: 1, height: 1, bytes: pngBytes.length }, receiptPath: 'shot.json', elapsedMs: 1 };
    }
    return { report: { status: 'ok', session: 's', project, request_id: 'r', output_path: out, width: 1, height: 1, bytes: behavior === 'png' ? pngBytes.length : undefined }, receiptPath: 'shot.json', elapsedMs: 1 };
  };
  const run = args => callTool('ue427_screenshot', { project, ...editor, ...args }, { root: dir, ipc: true, ...deps });

  // Non-boolean inlineImage is rejected before any Editor request.
  const bad = await run({ output_path: join(dir, 'bad.png'), inlineImage: 'yes' });
  assert.equal(bad.category, 'invalid');
  assert.equal(sent.length, 0);

  // Default (inlineImage omitted) writes PNG but returns only the text block.
  const defaultShot = await run({ output_path: join(dir, 'default.png') });
  assert.equal(defaultShot.category, 'ok');
  assert.equal(defaultShot.content.length, 1);
  assert.equal(defaultShot.content[0].type, 'text');
  assert.equal(JSON.parse(defaultShot.json).result.inlineImageOmitted, undefined);

  // inlineImage: true strips the flag from the wire request and attaches the verified PNG block.
  const inlineShot = await run({ output_path: join(dir, 'inline.png'), inlineImage: true });
  assert.equal(inlineShot.category, 'ok');
  assert.equal(inlineShot.content.length, 2);
  assert.equal(inlineShot.content[1].type, 'image');
  assert.equal(inlineShot.content[1].mimeType, 'image/png');
  assert.equal(inlineShot.content[1].data, pngBytes.toString('base64'));
  const runtimeReq = sent.filter(r => r.operation === 'inspect_runtime').at(-1);
  assert.equal(Object.hasOwn(runtimeReq.runtime, 'inlineImage'), false);

  // Soft-degradation cases keep ok=true, return only the JSON block, and explain why the image was omitted.
  for (const [mode, expectedReason] of [
    ['mismatch', 'path_mismatch'],
    ['not_png', 'invalid_png'],
    ['truncated_png', 'invalid_png'],
    ['no_idat_png', 'invalid_png'],
    ['bad_crc_png', 'invalid_png'],
    ['highbit_chunk_png', 'invalid_png'],
    ['missing_iend', 'invalid_png'],
    ['size_mismatch', 'size_mismatch'],
    ['dim_mismatch', 'invalid_png'],
    ['oversized', 'image_exceeds_budget'],
    ['missing', 'read_failed'],
  ]) {
    behavior = mode;
    const degraded = await run({ output_path: join(dir, `degraded-${mode}.png`), inlineImage: true });
    assert.equal(degraded.category, 'ok', mode);
    assert.equal(degraded.content.length, 1, mode);
    assert.equal(JSON.parse(degraded.json).result.inlineImageOmitted.reason, expectedReason, mode);
  }
});

test('MCP discover enforces maxOutputBytes after projection and aligns native parameters with examples', async () => {
  for (const maxOutputBytes of [4096, 16384, 65536]) {
    const res = await callTool('ue427_read', { action: 'discover', maxOutputBytes });
    assert.equal(res.category, 'ok', `discover ${maxOutputBytes}`);
    const body = JSON.parse(res.json);
    assert.ok(Buffer.byteLength(JSON.stringify(body.result), 'utf8') <= maxOutputBytes, `discover result exceeded ${maxOutputBytes}`);
    if (maxOutputBytes === 65536) {
      const nativeEntries = body.result.contents.filter(e => e.tool === 'ue427_native');
      assert.ok(nativeEntries.length > 0);
      for (const entry of nativeEntries) {
        assert.equal(entry.parameters.properties.mode?.const, 'query', entry.id);
        assert.ok(entry.parameters.required.includes('mode'), entry.id);
        assert.equal(entry.examples[0].mode, 'query', entry.id);
        assert.equal(Object.hasOwn(entry.parameters.properties, 'source'), false, `${entry.id} must not advertise source`);
        assert.ok(!(entry.parameters.properties.action?.enum ?? []).includes('validate_query'), `${entry.id} must not advertise validate_query`);
      }
      for (const entry of body.result.contents.filter(e => e.tool === 'ue427_load')) {
        assert.equal(Object.hasOwn(entry.parameters.properties, 'action'), false, `${entry.id} on ue427_load must not advertise action`);
      }
    }
  }
});
