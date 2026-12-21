import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { assessRuntimeIdentity } from '../../tools/ue427/src/runtime-identity.mjs';
import { createAutoMaintenance } from '../../tools/ue427/src/auto-maintenance.js';
import { createUE427Service, renderToolResult, toolDefinitions } from '../../tools/ue427/src/core/index.js';
import { BUILD_ID, BASE_CAPABILITIES, RUNTIME_IDENTITY_CAPABILITY } from '../../tools/ue427/src/contract/wire.mjs';

const pluginPath = 'C:/UE/Engine/Plugins/UE427EditorBridge';
const modulePath = `${pluginPath}/Binaries/Win64/UE4Editor-UE427EditorBridge.dll`;
const report = () => ({ status: 'ready', build_id: BUILD_ID, session: 'session', request_id: 'status-id',
  capabilities: [...BASE_CAPABILITIES, RUNTIME_IDENTITY_CAPABILITY],
  runtime_identity: { module_path: modulePath, module_manager_path: modulePath, plugin_root: pluginPath, unavailable: [] } });

test('runtime identity compares independent records with the checked plugin, not guessed install paths', () => {
  const live = report();
  assert.equal(assessRuntimeIdentity(live, { pluginPath }).state, 'matched');
  live.runtime_identity.module_path = modulePath.toUpperCase().replaceAll('/', '\\');
  assert.equal(assessRuntimeIdentity(live, { pluginPath }).state, 'matched');
  live.runtime_identity.module_path = live.runtime_identity.module_manager_path = modulePath.replace('.dll', '-1234.dll');
  assert.equal(assessRuntimeIdentity(live, { pluginPath }).state, 'matched');
  assert.equal(assessRuntimeIdentity(live).state, 'unknown');
  assert.equal(assessRuntimeIdentity(live, { pluginPath }).assurance, 'path_strings_only');
});

test('identity absence, malformed evidence, unknown builds and aliases remain unknown', () => {
  for (const change of [
    live => { live.capabilities = BASE_CAPABILITIES; },
    live => { delete live.runtime_identity; },
    live => { live.build_id = 'unverified'; },
    live => { delete live.session; },
    live => { live.runtime_identity.unavailable = ['platform_not_windows']; live.runtime_identity.module_path = null; },
    live => { live.runtime_identity.unavailable = 'not an array'; },
    live => { live.runtime_identity.plugin_root = ''; },
    live => { live.runtime_identity.module_path = 'C:/UE/../other/Bridge.dll'; },
    live => { live.runtime_identity.module_path = 'C:/PROGRA~1/Bridge.dll'; },
    live => { live.runtime_identity.module_path = '\\\\server\\share\\Bridge.dll'; },
    live => { live.runtime_identity.module_path = 'C:/UE/UE4Editor.exe'; },
    live => { live.runtime_identity.module_path = 'relative.dll'; },
  ]) {
    const live = report(); change(live);
    assert.equal(assessRuntimeIdentity(live, { pluginPath }).state, 'unknown');
  }
});

test('different loader, manager and plugin records expose specific conflicts', () => {
  const different = 'C:/Other/UE427EditorBridge';
  for (const [change, reason] of [
    [live => { live.runtime_identity.module_manager_path = modulePath.replace('C:/UE', 'D:/UE'); }, 'module_records_disagree'],
    [live => { live.runtime_identity.plugin_root = different; }, 'plugin_record_differs_from_check'],
    [live => { live.runtime_identity.module_path = live.runtime_identity.module_manager_path = `${different}/Binaries/Win64/UE4Editor-UE427EditorBridge.dll`; }, 'loaded_module_outside_checked_plugin'],
  ]) {
    const live = report(); change(live);
    const actual = assessRuntimeIdentity(live, { pluginPath });
    assert.equal(actual.state, 'conflict');
    assert.deepEqual(actual.reasons, [reason]);
  }
});

function preflight(live, conflicts = []) {
  const calls = [];
  const run = createAutoMaintenance({
    manageBridge: async input => {
      calls.push(input.action);
      return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts, pluginPath };
    },
    editorRequest: async input => {
      calls.push(input.operation);
      if (input.operation === 'status') return { report: live, receiptPath: 'status-receipt' };
      assert.equal(input.session, live.session);
      return { report: { status: 'ok' }, receiptPath: 'inspect-receipt' };
    },
  });
  return { calls, run: () => run({ operation: 'inspect', view: 'full', asset: '/Game/Test', project: path.resolve('Test.uproject') }) };
}

test('matched and unavailable runtime identities preserve disk check and session-bound reads', async () => {
  for (const capability of [true, false]) {
    const live = report();
    if (!capability) live.capabilities = BASE_CAPABILITIES;
    const { calls, run } = preflight(live);
    const result = await run();
    assert.deepEqual(calls, ['check', 'status', 'inspect']);
    assert.equal(result.report.autoMaintenance.runtimeIdentity.state, capability ? 'matched' : 'unknown');
    assert.equal(result.report.autoMaintenance.runtimeIdentity.receiptPath, 'status-receipt');
    assert.equal(result.report.autoMaintenance.runtimeIdentity.requestId, 'status-id');
  }
});

test('observed runtime conflict stops before publishing inspection and retains handshake reference', async () => {
  const live = report();
  live.runtime_identity.plugin_root = 'C:/Other/UE427EditorBridge';
  const { calls, run } = preflight(live);
  const result = await run();
  assert.deepEqual(calls, ['check', 'status']);
  assert.equal(result.report.maintenance.reason, 'runtime_identity_conflict');
  assert.equal(result.receiptPath, 'status-receipt');
  assert.equal(result.report.maintenance.runtimeIdentity.state, 'conflict');
});

test('matching loaded identity never bypasses the existing duplicate-copy guard', async () => {
  const { calls, run } = preflight(report(), [{ kind: 'project_copy' }]);
  assert.equal((await run()).report.maintenance.reason, 'plugin_conflict');
  assert.deepEqual(calls, ['check']);
});

test('explicit runtime preflight authorizes exactly one handshake without disk diagnostics', async () => {
  const calls = [];
  const input = { project: path.resolve('Test.uproject'), session: 'session', expectedPluginPath: pluginPath };
  const core = createUE427Service({
    manageBridge: () => assert.fail('runtime-only check must not inspect installation'),
    editorRequest: async request => {
      calls.push(request.operation);
      assert.equal(request.session, 'session');
      return { report: report(), receiptPath: 'status-receipt', elapsedMs: 1 };
    },
    policy: { assertWritable: () => assert.fail('not a maintenance write'), authorize: async context => {
      calls.push('authorize'); assert.equal(context.viewOnly, true);
      input.expectedPluginPath = 'C:/Other'; input.session = 'mutated';
      return true;
    } },
  });
  const result = await core.execute('ue427_runtime_preflight', input);
  assert.deepEqual(calls, ['authorize', 'status']);
  assert.equal(result.report.runtimePreflight.compatible, true);
  assert.equal(result.report.runtimePreflight.identity.state, 'matched');
  assert.equal(result.report.runtimePreflight.installationCheck, 'not_performed');
  assert.equal(JSON.parse(renderToolResult('ue427_runtime_preflight', input, result)[0].text).runtimePreflight.installationCheck, 'not_performed');
  assert.equal(toolDefinitions.find(def => def.name === 'ue427_bridge').effect, 'write');
});

test('runtime-only entry validates, honors denial/cancellation and never retries failures', async () => {
  let published = 0, approved = 0;
  const input = { project: path.resolve('Test.uproject') };
  const core = allow => createUE427Service({ manageBridge: () => assert.fail('disk check'),
    editorRequest: async () => { published++; throw new Error('handshake timed out'); },
    policy: { assertWritable: () => assert.fail('write'), authorize: async () => { approved++; return allow; } } });
  await assert.rejects(core(true).execute('ue427_runtime_preflight', { ...input, expectedPluginPath: 'relative' }), TypeError);
  await assert.rejects(core(true).execute('ue427_runtime_preflight', { ...input, unknown: true }), TypeError);
  assert.equal(approved, 0);
  await assert.rejects(core(false).execute('ue427_runtime_preflight', input), /not authorized/);
  assert.equal(published, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(core(true).execute('ue427_runtime_preflight', input, { signal: controller.signal }), /cancelled/);
  assert.equal(approved, 1);
  await assert.rejects(core(true).execute('ue427_runtime_preflight', input), /timed out/);
  assert.equal(published, 1);
});
