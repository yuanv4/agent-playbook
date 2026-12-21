import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runBuildTool, parseBuildParams } from '../../tools/ue427/src/build/build-runner.mjs';
import { BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';
import { createRequest, isRequest } from '../../tools/ue427/src/request.mjs';
import { makeReceipt, parseWith } from '../fixtures/support.mjs';

function makeProject(t, withStaticBug = false) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427 build runner-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'Source', 'Demo'), { recursive: true });
  writeFileSync(join(dir, 'Demo.uproject'), JSON.stringify({
    FileVersion: 3,
    EngineAssociation: '{TEST-427}',
    Modules: [{ Name: 'Demo', Type: 'Runtime' }],
  }));
  writeFileSync(join(dir, 'Source', 'Demo.Target.cs'), 'public class DemoTarget : TargetRules { public DemoTarget(TargetInfo T) : base(T) { Type = TargetType.Game; } }');
  writeFileSync(join(dir, 'Source', 'DemoEditor.Target.cs'), 'public class DemoEditorTarget : TargetRules { public DemoEditorTarget(TargetInfo T) : base(T) { Type = TargetType.Editor; } }');
  writeFileSync(join(dir, 'Source', 'Demo', 'Demo.Build.cs'), 'public class Demo : ModuleRules { public Demo(ReadOnlyTargetRules T) : base(T) { PublicDependencyModuleNames.Add("Core"); } }');
  writeFileSync(join(dir, 'Source', 'Demo', 'Actor.h'), withStaticBug
    ? '#include "Actor.generated.h"\n#include "CoreMinimal.h"\nTObjectPtr<AActor> X;'
    : '#include "CoreMinimal.h"\n#include "Actor.generated.h"\nUCLASS() class ADemoActor : public AActor {};');
  return { dir, project: join(dir, 'Demo.uproject') };
}

test('parseBuildParams rejects unknown fields and relative paths', () => {
  assert.throws(() => parseBuildParams({ action: 'plan', project: 'Demo.uproject' }), /absolute/);
  assert.throws(() => parseBuildParams({ action: 'diagnose_log', logPath: 'ubt.log' }), /absolute/);
  assert.throws(() => parseBuildParams({ action: 'plan', project: 'C:\\Demo.uproject', extra: 1 }), /Unsupported/);
});

test('runBuildTool plan discovers targets, engineRoot, and Live Coding availability', async t => {
  const { project } = makeProject(t);
  const res = await runBuildTool(
    { action: 'plan', project, session: 'sess-1' },
    {
      registryEngine: async () => 'C:\\UE_4.27',
      findEditorPids: async () => [4242],
      editorRequest: async (req) => {
        if (req.operation === 'status') {
          return { report: { status: 'ready', session: 'sess-1', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.live_coding] } };
        }
        return { report: { status: 'ok', action: 'status', available: true, enabled_for_session: true, has_started: true, compiling: false, pie_active: false } };
      },
    }
  );
  assert.equal(res.target, 'DemoEditor');
  assert.equal(res.route, 'live_coding');
  assert.equal(res.hotReloadFallback, false);
});

test('unavailable Live Coding results block plans and compiles without side effects', async t => {
  const { project } = makeProject(t);
  const request = { operation: 'live_coding', project, session: 'sess-1' };
  assert.throws(() => createRequest({ ...request, liveCoding: { action: 'other' } }), /live.coding/i);
  const compile = createRequest({ ...request, liveCoding: { action: 'compile' } });
  assert.ok(isRequest(compile) && Object.isFrozen(compile.liveCoding));
  const requests = [];
  const effects = [];
  const deps = {
    registryEngine: async () => 'C:\\UE_4.27',
    findEditorPids: async () => [4242],
    closeEditor: async () => effects.push('close'),
    runProcess: async () => effects.push('ubt'),
    editorRequest: async req => {
      requests.push(req);
      if (req.operation === 'status') return { report: { status: 'ready', session: 'sess-1', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.live_coding] } };
      const receipt = makeReceipt({ project, session: 'sess-1', build_id: BUILD_ID, capabilities: ['live_coding_v1'], action: 'status', available: true, enabled_for_session: true, has_started: true, compiling: false, pie_active: false, compile_supported: false });
      return { report: parseWith(receipt, req) };
    },
  };
  for (const action of ['plan', 'compile']) {
    const result = await runBuildTool({ action, project, session: 'sess-1', closeEditor: true }, deps);
    const plan = action === 'plan' ? result : result.plan;
    assert.equal(plan.route, 'blocked');
    assert.equal(plan.blockedReason, 'live_coding_result_unavailable');
    if (action === 'compile') {
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, 'live_coding_result_unavailable');
    }
  }
  assert.deepEqual(effects, []);
  assert.ok(requests.every(isRequest));
  assert.equal(requests.filter(req => req.liveCoding?.action === 'compile').length, 0);
});

test('runBuildTool compile blocks before UBT when static check catches UE5 symbol or header order', async t => {
  const { dir, project } = makeProject(t, true);
  let ranProcess = false;
  const res = await runBuildTool(
    { action: 'compile', project, engineRoot: join(dir, 'UE 4.27') },
    {
      findEditorPids: async () => [],
      runProcess: async () => { ranProcess = true; return { exitCode: 0, output: '', timedOut: false }; },
    }
  );
  assert.equal(res.ok, false);
  assert.equal(res.stage, 'static_check');
  assert.equal(res.errorCode, 'static_check_failed');
  assert.equal(ranProcess, false);
});

test('runBuildTool compile refuses silent Hot Reload when Editor runs and headerChanged=true without closeEditor', async t => {
  const { dir, project } = makeProject(t);
  const res = await runBuildTool(
    { action: 'compile', project, engineRoot: join(dir, 'UE 4.27'), headerChanged: true },
    { findEditorPids: async () => [1001] }
  );
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'header_change_requires_editor_restart');
  assert.equal(res.hotReloadFallback, false);
});

test('Windows batch launch preserves paths with spaces and propagates the exit code', { skip: process.platform !== 'win32' }, async t => {
  const { dir, project } = makeProject(t);
  const engineRoot = join(dir, 'UE 4.27');
  const batch = join(engineRoot, 'Engine', 'Build', 'BatchFiles');
  mkdirSync(batch, { recursive: true });
  writeFileSync(join(batch, 'Build.bat'), '@echo off\r\necho ERROR: %~4\r\nexit /b 6\r\n');
  const result = await runBuildTool({ action: 'compile', engineRoot, project }, { logDir: dir, findEditorPids: async () => [] });
  assert.equal(result.exitCode, 6);
  assert.equal(result.firstCausalError.message, `-Project=${project}`);
});

test('a failed, cancelled or unconfirmed editor close prevents UBT', async t => {
  const { dir, project } = makeProject(t);
  const args = { action: 'compile', project, engineRoot: dir, mode: 'ubt', closeEditor: true };
  const deps = { findEditorPids: async () => [4242], runProcess: () => assert.fail('UBT started') };
  const failedProbe = await runBuildTool(args, { ...deps, findEditorPids: async () => { throw new Error('probe failed'); } });
  assert.equal(failedProbe.errorCode, 'process_probe_failed');
  for (const closeEditor of [async () => false, async () => true, async () => { throw new Error('timeout'); }]) {
    const result = await runBuildTool(args, { ...deps, closeEditor });
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'preflight');
  }
  const controller = new AbortController();
  await assert.rejects(runBuildTool(args, { ...deps, closeEditor: () => controller.abort() }, { signal: controller.signal }), { name: 'AbortError' });
});

test('runBuildTool compile executes UBT, parses first causal error, and supports closeEditor+reopenEditor', async t => {
  const { dir, project } = makeProject(t);
  const events = [];
  const failRes = await runBuildTool(
    { action: 'compile', project, engineRoot: join(dir, 'UE 4.27'), closeEditor: true, reopenEditor: true },
    {
      findEditorPids: async () => events.length ? [] : [2002],
      closeEditor: async (pids) => { events.push(['close', pids]); },
      reopenEditor: async () => { events.push(['reopen']); },
      logDir: join(dir, 'logs'),
      runProcess: async () => ({
        exitCode: 6,
        timedOut: false,
        output: 'D:\\Demo\\Source\\Demo\\Foo.cpp(19): error C2065: \'Bar\': undeclared identifier\n',
      }),
    }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.stage, 'compile');
  assert.equal(failRes.firstCausalError.code, 'C2065');
  assert.equal(failRes.closedEditor, true);
  assert.equal(failRes.reopenedEditor, false);
  assert.deepEqual(events, [['close', [2002]]]);
});

test('runBuildTool validates registry-resolved engineRoot, rejects absolute EngineAssociation bypass, and validates Build.bat', async t => {
  const { dir, project } = makeProject(t);
  const realEngine = join(dir, 'UE427Real');
  mkdirSync(realEngine);
  const linkEngine = join(dir, 'UE427Link');
  symlinkSync(realEngine, linkEngine, 'junction');
  const fileEngine = join(dir, 'engine.txt');
  writeFileSync(fileEngine, 'not a dir');

  // 1. Absolute path in EngineAssociation is not trusted directly without registry resolution.
  writeFileSync(project, JSON.stringify({ FileVersion: 3, EngineAssociation: realEngine, Modules: [{ Name: 'Demo', Type: 'Runtime' }] }));
  const planUnregistered = await runBuildTool({ action: 'plan', project }, { findEditorPids: async () => [] });
  assert.equal(planUnregistered.engineRoot, null);

  // 2. Registry returning junction, regular file, or UNC path is blocked.
  const badJunction = await runBuildTool({ action: 'plan', project }, { registryEngine: async () => linkEngine, findEditorPids: async () => [] });
  assert.equal(badJunction.ok, false);
  assert.equal(badJunction.errorCode, 'unsafe_path');
  const badFile = await runBuildTool({ action: 'plan', project }, { registryEngine: async () => fileEngine, findEditorPids: async () => [] });
  assert.equal(badFile.ok, false);
  assert.equal(badFile.errorCode, 'invalid_engine');
  if (process.platform === 'win32') {
    const badUnc = await runBuildTool({ action: 'plan', project }, { registryEngine: async () => '\\\\server\\share\\UE427', findEditorPids: async () => [] });
    assert.equal(badUnc.ok, false);
    assert.equal(badUnc.errorCode, 'unsafe_path');
  }

  // 3. Valid local engine directory from registry works in plan.
  const okPlan = await runBuildTool({ action: 'plan', project }, { registryEngine: async () => realEngine, findEditorPids: async () => [] });
  assert.equal(okPlan.engineRoot, realEngine);

  // 4. Real compile launcher checks Build.bat existence before editor close / UBT.
  const missingBat = await runBuildTool({ action: 'compile', project, engineRoot: realEngine }, { logDir: dir, findEditorPids: async () => [] });
  assert.equal(missingBat.ok, false);
  assert.equal(missingBat.errorCode, 'invalid_engine');
  assert.match(missingBat.message, /Build\.bat/);
});
