import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { callTool, toolDefinitions } from '../../mcp/ue427/run.mjs';
import { outcome, formatResult } from '../../mcp/ue427/result.mjs';
import { BASE_CAPABILITIES, BUILD_ID } from '../../src/contract/wire.mjs';

function fixture(t) {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-mcp-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, '工作 目录');
  mkdirSync(root);
  const invoke = async (name, args, status = 'ok', options) => {
    const { category, json } = await callTool(name, args, { root, ...options });
    assert.equal(category, status, json.slice(0, 600));
    return JSON.parse(json);
  };
  return { parent, root, invoke };
}

test('unknown and uncommitted activation stay non-ok with transaction evidence after truncation', () => {
  const evidence = { transactionId: 'tx-1', diskCommitted: false, runtimeActivated: true, candidateManifestSha256: 'f'.repeat(64) };
  for (const [value, category, code] of [['unknown', 'unknown', 'outcome_unknown'], ['activated_not_committed', 'failed', 'activated_not_committed']]) {
    for (const wrap of [data => data, report => ({ report })]) {
      assert.deepEqual(outcome(wrap({ outcome: value })), { category, code });
      const result = wrap({ ...evidence, outcome: value, errorCode: 'manifest_write', details: 'x'.repeat(5000) });
      const status = outcome(result);
      assert.deepEqual(status, { category, code: 'manifest_write' });
      const brief = JSON.parse(formatResult({}, status, result, 512).json);
      assert.equal(brief.ok, false);
      assert.equal(brief.truncated, true);
      assert.equal(brief.outcome, value);
      for (const [key, expected] of Object.entries(evidence)) assert.equal(brief[key], expected);
    }
  }
});

test('offline discovery needs no project and preserves explicit output budgets', async t => {
  const { invoke } = fixture(t);
  const args = { action: 'discover' };
  assert.equal((await invoke('ue427_read', args)).result.freshness, 'offline_catalog');
  assert.equal((await invoke('ue427_read', { ...args, content: 'properties' })).result.contents[0].id, 'properties');
  assert.equal((await invoke('ue427_read', { ...args, maxOutputBytes: 4096 })).result.output.complete, false);
  const small = await invoke('ue427_read', { ...args, maxOutputBytes: 65536 }, 'ok', { outputLimit: 4096 });
  assert.equal(small.truncated, true);
  assert.ok(small.bytes > 4096);
});

test('project discovery stays within the configured root and requires disambiguation', async t => {
  const { parent, root, invoke } = fixture(t);
  const outside = join(parent, 'Outside.uproject');
  writeFileSync(outside, '{}');
  const args = {};
  assert.equal((await invoke('ue427_compile', args, 'invalid')).error.code, 'invalid_args');
  assert.match((await invoke('ue427_compile', { ...args, project: outside }, 'invalid')).error.message, /outside/);
  const first = join(root, '游戏 一.uproject');
  writeFileSync(first, '{}');
  assert.equal((await invoke('ue427_compile', args, 'denied')).project, first.replaceAll(sep, '/'));
  const second = join(root, 'Second.uproject');
  writeFileSync(second, '{}');
  assert.match((await invoke('ue427_compile', args, 'invalid')).error.message, /Multiple projects/);
  assert.equal((await invoke('ue427_compile', { ...args, project: 'Second.uproject' }, 'denied')).project, second.replaceAll(sep, '/'));
  if (sep === '/') {
    const project = join(root, 'folder\\Demo.uproject');
    writeFileSync(project, '{}');
    assert.match((await invoke('ue427_compile', { ...args, project }, 'invalid')).error.message, /Backslashes/);
  }
  const target = join(root, 'nested');
  mkdirSync(target);
  writeFileSync(join(target, 'Redirected.uproject'), '{}');
  const link = join(root, 'alias');
  symlinkSync(target, link, 'junction');
  assert.match((await invoke('ue427_compile', { ...args, project: join(link, 'Redirected.uproject') }, 'invalid')).error.message, /redirected/);
});

test('multi-project mode requires explicit absolute projects and applies optional default engineRoot', async t => {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-multi-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const projADir = join(parent, 'ProjectA');
  const projBDir = join(parent, 'ProjectB');
  const engineDir = join(parent, 'UE_4.27');
  const overrideEngine = join(parent, 'UE_4.27_Alt');
  const cacheDir = join(parent, 'BridgeCache');
  for (const dir of [projADir, projBDir, engineDir, overrideEngine]) mkdirSync(dir);
  const projA = join(projADir, 'Alpha.uproject');
  const projB = join(projBDir, 'Beta.uproject');
  writeFileSync(projA, '{}');
  writeFileSync(projB, '{}');
  const logFile = join(parent, 'build.log');
  writeFileSync(logFile, 'Demo.cpp(7): error C2065: missing variable\n');

  const missing = await callTool('ue427_compile', {});
  assert.equal(missing.category, 'invalid');
  assert.match(JSON.parse(missing.json).error.message, /absolute project/);
  const relativeProj = await callTool('ue427_compile', { project: 'Alpha.uproject' });
  assert.equal(relativeProj.category, 'invalid');
  assert.match(JSON.parse(relativeProj.json).error.message, /absolute path/);

  const seenBridge = [];
  const manageBridge = args => { seenBridge.push(args); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 0, conflicts: [] }; };
  for (const project of [projA, projB]) {
    const res = await callTool('ue427_bridge', { action: 'check', project }, { engineRoot: engineDir, manageBridge });
    assert.equal(res.category, 'ok', res.json);
  }
  assert.equal(seenBridge.length, 2);
  assert.equal(seenBridge[0].engineRoot, engineDir);
  assert.equal(seenBridge[1].engineRoot, engineDir);
  assert.notEqual(seenBridge[0].project, seenBridge[1].project);

  const overridden = await callTool('ue427_bridge', { action: 'check', project: projA, engineRoot: overrideEngine, cacheRoot: cacheDir }, { engineRoot: engineDir, manageBridge });
  assert.equal(overridden.category, 'ok', overridden.json);
  assert.equal(seenBridge[2].engineRoot, overrideEngine);
  assert.equal(seenBridge[2].cacheRoot, cacheDir);

  const statusCall = await callTool('ue427_bridge', { action: 'status', project: projA }, {
    engineRoot: engineDir, ipc: true,
    manageBridge: args => { seenBridge.push(args); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    editorRequest: () => ({ report: { status: 'ready', project: projA.replaceAll(sep, '/'), session: 's', build_id: BUILD_ID, capabilities: BASE_CAPABILITIES }, receiptPath: 'r.json', elapsedMs: 1 }),
  });
  assert.equal(statusCall.category, 'ok', statusCall.json);
  assert.equal(seenBridge[3].engineRoot, engineDir);

  const plan = await callTool('ue427_build', { action: 'plan', project: projB }, {
    engineRoot: engineDir,
    buildDependencies: { findEditorPids: async () => [] },
  });
  assert.equal(plan.category, 'ok', plan.json);
  assert.equal(JSON.parse(plan.json).result.engineRoot, engineDir);

  const diagOk = await callTool('ue427_build', { action: 'diagnose_log', logPath: logFile });
  assert.equal(diagOk.category, 'ok', diagOk.json);
  assert.equal(JSON.parse(diagOk.json).result.firstCausalError.code, 'C2065');
  const diagRel = await callTool('ue427_build', { action: 'diagnose_log', logPath: 'build.log' });
  assert.equal(diagRel.category, 'invalid');
});

test('missing default engineRoot does not break discover or explicit overrides, and non-directory/drive-less paths are rejected', async t => {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-engine-edge-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const projDir = join(parent, 'Proj');
  const overrideEngine = join(parent, 'UE_Override');
  const missingDefault = join(parent, 'Deleted_UE_4.27');
  const engineFile = join(parent, 'not-a-dir.txt');
  mkdirSync(projDir);
  mkdirSync(overrideEngine);
  const project = join(projDir, 'Proj.uproject');
  writeFileSync(project, '{}');
  writeFileSync(engineFile, 'file');

  // Offline discover succeeds even when default engineRoot has disappeared.
  const disc = await callTool('ue427_read', { action: 'discover' }, { engineRoot: missingDefault });
  assert.equal(disc.category, 'ok', disc.json);

  // Explicit engineRoot override succeeds even when default engineRoot has disappeared.
  const seen = [];
  const manageBridge = args => { seen.push(args); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 0, conflicts: [] }; };
  const chk = await callTool('ue427_bridge', { action: 'check', project, engineRoot: overrideEngine }, { engineRoot: missingDefault, manageBridge });
  assert.equal(chk.category, 'ok', chk.json);
  assert.equal(seen[0].engineRoot, overrideEngine);

  // Explicit engineRoot pointing to a regular file is rejected.
  const fileEngine = await callTool('ue427_bridge', { action: 'check', project, engineRoot: engineFile }, { manageBridge });
  assert.equal(fileEngine.category, 'invalid', fileEngine.json);
  assert.match(JSON.parse(fileEngine.json).error.message, /directory/);

  // No-root defaults apply to prepare, deploy, and compile.
  const prep = await callTool('ue427_bridge_maintain', { action: 'prepare', project }, { ipc: true, engineRoot: overrideEngine, manageBridge });
  assert.equal(prep.category, 'ok', prep.json);
  assert.equal(seen[1].engineRoot, overrideEngine);
  const dep = await callTool('ue427_bridge_maintain', { action: 'deploy', project }, { ipc: true, engineRoot: overrideEngine, manageBridge });
  assert.equal(dep.category, 'ok', dep.json);
  assert.equal(seen[2].engineRoot, overrideEngine);
  const compiledArgs = [];
  const comp = await callTool('ue427_compile', { project, skipStaticCheck: true }, {
    ipc: true, engineRoot: overrideEngine,
    buildDependencies: {
      logDir: parent,
      findEditorPids: async () => [],
      runProcess: async (cmd, args) => { compiledArgs.push({ cmd, args }); return { exitCode: 0, output: 'Build succeeded', timedOut: false }; },
    },
  });
  assert.equal(comp.category, 'ok', comp.json);
  assert.equal(compiledArgs.length, 1);
  assert.ok(compiledArgs[0].cmd.startsWith(overrideEngine));

  // Windows drive-less paths, drive-relative paths, UNC, and ADS are rejected.
  if (process.platform === 'win32') {
    for (const badPath of ['/Proj/Proj.uproject', '\\Proj\\Proj.uproject', 'D:Proj.uproject', '\\\\server\\share\\Proj.uproject', `${project}:stream`]) {
      const badProj = await callTool('ue427_build', { action: 'plan', project: badPath });
      assert.equal(badProj.category, 'invalid', `expected invalid for ${badPath}: ${badProj.json}`);
    }
    for (const badEngine of ['/UE_4.27', '\\UE_4.27', 'D:UE_4.27', '\\\\server\\share\\UE_4.27']) {
      const badEng = await callTool('ue427_bridge', { action: 'check', project, engineRoot: badEngine }, { manageBridge });
      assert.equal(badEng.category, 'invalid', `expected invalid for ${badEngine}: ${badEng.json}`);
    }
  }

  // Tool schema required fields stay accurate for project-scoped tools.
  const byName = new Map(toolDefinitions.map(d => [d.name, d]));
  assert.equal(toolDefinitions.length, 16);
  for (const name of ['ue427_search', 'ue427_inspect_runtime', 'ue427_bridge', 'ue427_lookup', 'ue427_load', 'ue427_screenshot', 'ue427_edit', 'ue427_save', 'ue427_play', 'ue427_compile', 'ue427_bridge_maintain', 'ue427_native', 'ue427_python']) {
    assert.ok(byName.get(name).parameters.required?.includes('project'), `${name} should require project`);
  }
  assert.ok(!byName.get('ue427_read').parameters.required?.includes('project'));
  assert.deepEqual(byName.get('ue427_build').parameters.then.required, ['logPath']);
  assert.deepEqual(byName.get('ue427_build').parameters.else.required, ['project']);
});

test('tool results map nested failures, cancellation and uncertain outcomes without losing request identity', async () => {
  for (const [result, expected] of [[{ ok: false }, 'failed'], [{ status: 'failed' }, 'failed'], [{ error: { code: 'approval_denied' } }, 'denied'],
    [{ report: { status: 'maintenance_required' } }, 'unavailable'], [{ report: { status: 'ok', succeeded: false } }, 'failed'],
    [{ outcome: 'deployed', reopen: { errorCode: 'reopen_failed' } }, 'failed'], [{ error: { recovery: { outcome: 'unknown' } } }, 'unknown']]) {
    assert.equal(outcome(result).category, expected);
  }
  const interrupt = AbortSignal.abort(Object.assign(new Error('test'), { code: 'cancelled' }));
  assert.equal((await callTool('ue427_read', { action: 'discover' }, { signal: interrupt })).category, 'cancelled');
  const result = { requestId: 'id', session: 's', receiptPath: '/r', message: 'x'.repeat(8192), recovery: { outcome: 'unknown', replayAllowed: false } };
  const body = JSON.parse(formatResult({ project: 'P' }, { category: 'unknown', error: result }, undefined, 4096).json);
  assert.equal(body.requestId, 'id');
  assert.equal(body.receiptPath, '/r');
  assert.equal(body.recovery.replayAllowed, false);
});

test('output limits count UTF-8 bytes and include an exact fit', () => {
  const result = { data: '验'.repeat(1500) };
  const status = outcome(result);
  const full = formatResult({}, status, result).json;
  const size = Buffer.byteLength(full);
  assert.equal(formatResult({}, status, result, size + 1).json, full);
  assert.equal(formatResult({}, status, result, size).json, full);
  assert.deepEqual(JSON.parse(formatResult({}, status, result, size - 1).json), { ok: true, truncated: true, bytes: size });
});

test('tool results keep request identity even for oversized nested recovery and lookup responses', () => {
  const common = { project: 'P', session: 's', request_id: 'r', state: 'completed' };
  const huge = '超'.repeat(4096);
  for (const [receipt, expected] of [[{ status: 'unsupported' }, 'failed'], [{ status: 'partial' }, 'failed'], [{ status: 'failed' }, 'failed'], [{}, 'unknown'], [{ status: 'ok' }, 'ok']]) {
    const result = { ...common, receipt: { ...receipt, data: huge } };
    const status = outcome(result, 'lookup');
    assert.equal(status.category, expected);
    const { json } = formatResult({ command: 'lookup', project: 'P', session: 's' }, status, result, 4096);
    assert.ok(Buffer.byteLength(json) <= 4096);
    assert.equal(JSON.parse(json).requestId, 'r');
  }
  const result = { error: { code: 'timeout', requestId: 'r', receiptPath: 'saved', recovery: { outcome: 'unknown', nextAction: huge } } };
  const body = JSON.parse(formatResult({ command: 'read' }, outcome(result), result, 4096).json);
  assert.equal(body.requestId, 'r');
  assert.equal(body.receiptPath, 'saved');
  assert.equal(body.recovery.outcome, 'unknown');
});

test('MCP load preserves unknown category and lookup identity when published request fails under 4096-byte budget', async t => {
  const { withRecovery } = await import('../../src/errors.mjs');
  const { fixture } = await import('../fixtures/mcp-fixture.mjs');
  const { invoke, project, ready, deps } = fixture(t, { ipc: true });
  const root = 'C:/Test/Plugins/UE427EditorBridge';
  const dll = root + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  ready.capabilities.push('runtime_identity_v1');
  ready.runtime_identity = { unavailable: [], module_path: dll, module_manager_path: dll, plugin_root: root };
  const original = deps.editorRequest;
  deps.editorRequest = req => {
    if (req.operation === 'status') return original(req);
    throw withRecovery(Object.assign(new Error('timeout ' + 'y'.repeat(3500)), {
      code: 'timeout', session: 's', diagnostic: { huge: 'z'.repeat(6000) },
    }), { published: true, operation: 'read_blueprint_structure', requestId: 'req-mcp-4096', receiptPath: 'C:/Demo/Saved/r-' + 'p'.repeat(200) + '.json' });
  };
  const body = await invoke('ue427_load', {
    project, session: 's', content: 'blueprint.structure', target: '/Game/BP_Test', maxOutputBytes: 4096,
  }, 'unknown');
  assert.equal(body.result.error.requestId, 'req-mcp-4096');
  assert.equal(body.result.error.session, 's');
  assert.equal(body.result.error.recovery.outcome, 'unknown');
  assert.equal(body.result.error.recovery.replayAllowed, false);
  assert.match(body.result.recovery.nextAction, /ue427_lookup/);
});
