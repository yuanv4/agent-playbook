import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runBuildTool } from '../../tools/ue427/src/build/build-runner.mjs';
import { BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';
import { runNode } from '../fixtures/subprocess.mjs';

const worker = fileURLToPath(new URL('../fixtures/build-worker.mjs', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ue427 build lock-'));
  const project = join(dir, 'demo', '项目.uproject');
  mkdirSync(dirname(project));
  writeFileSync(project, '{}');
  const args = { action: 'compile', project, engineRoot: dir, skipStaticCheck: true };
  const deps = { logDir: dir, findEditorPids: async () => [], runProcess: async () => ({ exitCode: 0, output: '' }) };
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  function start(argv) {
    const child = spawn(process.execPath, argv, { cwd: dir, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
    children.push(child);
    return child;
  }
  return { dir, project, args, deps, start };
}

async function hold(t) {
  const fixtureData = fixture(t);
  const { dir, project, start } = fixtureData;
  const child = start([worker, project, 'hold']);
  const deadline = Date.now() + 10_000;
  while (!existsSync(join(dir, 'started'))) {
    assert.ok(child.exitCode === null && Date.now() < deadline, 'worker did not enter the build');
    await delay(20);
  }
  return { ...fixtureData, child };
}

test('two Node processes cannot build the same project through different paths', async t => {
  const { dir, child, project, args, deps } = await hold(t);
  const alias = join(dir, 'alias');
  symlinkSync(dirname(project), alias, 'junction');
  const probe = runNode([worker, join(alias, '项目.uproject')], { cwd: dir, env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir } });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout).errorCode, 'build_in_progress');
  assert.equal(readFileSync(join(dir, 'started'), 'utf8').trim(), String(child.pid));
  const other = join(dirname(project), 'Other.uproject');
  writeFileSync(other, '{}');
  assert.equal((await runBuildTool({ ...args, project: other }, deps)).ok, true);
  assert.equal((await runBuildTool({ ...args, action: 'plan' }, deps)).route, 'ubt');
  const done = once(child, 'close');
  writeFileSync(join(dir, 'release'), '');
  assert.equal((await done)[0], 0);
  assert.equal((await runBuildTool(args, deps)).ok, true);
});

test('an abruptly terminated owner leaves a diagnostic lock that is never reclaimed', async t => {
  const { child, args, deps } = await hold(t);
  const done = once(child, 'close');
  child.kill();
  await done;
  for (let i = 0; i < 2; i++) {
    const blocked = await runBuildTool({ ...args, closeEditor: true, mode: 'ubt' }, {
      ...deps, findEditorPids: async () => [42], closeEditor: () => assert.fail('closed Editor'),
    });
    assert.equal(blocked.errorCode, 'build_in_progress');
    assert.ok(existsSync(blocked.lockPath));
  }
});

test('a replacement lock survives the original owner releasing its lock', async t => {
  const { args, deps, dir } = fixture(t);
  const result = await runBuildTool(args, { ...deps, async runProcess() {
    const { lockPath } = await runBuildTool(args, deps);
    renameSync(lockPath, join(dir, 'old'));
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'owner'), 'foreign');
    return { exitCode: 0, output: '' };
  } });
  assert.ok(result.lockWarning);
  assert.equal(readFileSync(join(result.lockPath, 'owner'), 'utf8'), 'foreign');
  assert.equal((await runBuildTool(args, deps)).errorCode, 'build_in_progress');
});

test('cancellation before launch and a completed failure both release the lock', async t => {
  const { args, deps } = fixture(t);
  const controller = new AbortController();
  await assert.rejects(runBuildTool(args, { ...deps, findEditorPids: () => { controller.abort(); return []; },
    runProcess: () => assert.fail('started after abort'),
  }, { signal: controller.signal }), { name: 'AbortError' });
  const failed = await runBuildTool(args, { ...deps, runProcess: async () => ({ exitCode: 6, output: 'ERROR: failed' }) });
  assert.equal(failed.exitCode, 6);
  assert.equal((await runBuildTool(args, deps)).ok, true);
});

test('the Windows runner holds the lock until a batch descendant exits', { skip: process.platform !== 'win32' }, async t => {
  const { dir, args, deps } = fixture(t);
  const batch = join(dir, 'Engine', 'Build', 'BatchFiles');
  mkdirSync(batch, { recursive: true });
  writeFileSync(join(batch, 'Build.bat'), [
    '@echo off',
    `start "" /b "${process.execPath}" -e "setTimeout(() => require('node:fs').writeFileSync('finished',''), 400)"`,
    'exit /b 0',
  ].join('\r\n'));
  const result = await runBuildTool(args, { logDir: dir, findEditorPids: deps.findEditorPids });
  assert.equal(result.ok, true);
  assert.ok(existsSync(join(dirname(args.project), 'finished')), 'the runner returned while a descendant was active');
  assert.equal((await runBuildTool(args, deps)).ok, true);
});

test('an unconfirmed wrapper exit cannot prove success or reopen the Editor', async t => {
  const { args, deps } = fixture(t);
  let closed = false;
  const result = await runBuildTool({ ...args, mode: 'ubt', closeEditor: true, reopenEditor: true }, {
    ...deps, findEditorPids: () => closed ? [] : [42], closeEditor: () => { closed = true; },
    runProcess: () => ({ exitCode: 0, confirmed: false, output: 'Build succeeded' }),
    reopenEditor: () => assert.fail('reopened Editor'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'build_result_unknown');
  assert.equal(result.lockRetained, true);
});

for (const reason of ['timeout', 'cancel']) {
  test(`${reason} with a surviving process keeps the project locked`, async t => {
    const { args, deps, start } = fixture(t);
    const controller = new AbortController();
    let child;
    const pending = runBuildTool(args, { ...deps, async runProcess() {
      child = start(['-e', 'setTimeout(() => {}, 15000)']);
      await once(child, 'spawn');
      if (reason === 'cancel') { controller.abort(); controller.signal.throwIfAborted(); }
      return { exitCode: 124, timedOut: true, output: 'ERROR: interrupted' };
    } }, { signal: controller.signal });
    if (reason === 'cancel') await assert.rejects(pending, { name: 'AbortError', lockRetained: true });
    else {
      const result = await pending;
      assert.equal(result.errorCode, 'timeout');
      assert.equal(result.firstCausalError.message, 'interrupted');
      assert.equal(result.lockRetained, true);
    }
    assert.equal(child.exitCode, null);
    assert.equal((await runBuildTool(args, deps)).errorCode, 'build_in_progress');
  });
}

function runLive({ args, deps }, compile, compiling = false) {
  return runBuildTool({ ...args, mode: 'live_coding', session: 's1' }, {
    ...deps, findEditorPids: async () => [42], runProcess: () => assert.fail('fell back to UBT'),
    async editorRequest(req) {
      if (req.operation === 'status') return { report: { status: 'ready', session: 's1', build_id: BUILD_ID, capabilities: [OPERATION_CAPABILITIES.live_coding] } };
      const report = { status: 'ok', action: req.liveCoding.action, available: true, enabled_for_session: true, has_started: true, compile_supported: true, compiling };
      return report.action === 'status' ? { report } : compile(report);
    },
  });
}

test('Live Coding blocks an active compiler and releases after a definite rejection or completion', async t => {
  const f = fixture(t);
  const busy = await runLive(f, () => assert.fail('issued duplicate compile'), true);
  assert.equal(busy.errorCode, 'live_coding_in_progress');
  await assert.rejects(runLive(f, () => {
    throw Object.assign(new Error('rejected'), { recovery: { publication: 'not_published' } });
  }), /rejected/);
  await assert.rejects(runLive(f, () => {
    throw Object.assign(new Error('unsupported'), { report: { invoked: false } });
  }), /unsupported/);
  assert.equal((await runLive(f, report => ({ report: { ...report, invoked: true, compile_result: 'success' } }))).ok, true);
  assert.equal((await runBuildTool(f.args, f.deps)).ok, true);
});

test('a published Live Coding timeout retains the request identity and never replays', async t => {
  const f = fixture(t);
  let calls = 0;
  await assert.rejects(runLive(f, () => {
    calls++;
    throw Object.assign(new Error('timeout'), { requestId: 'original', recovery: { publication: 'published', outcome: 'unknown' } });
  }), { requestId: 'original', lockRetained: true });
  assert.equal((await runBuildTool(f.args, f.deps)).errorCode, 'build_in_progress');
  assert.equal(calls, 1);
});

test('a successful transport with an unknown compile result leaves a diagnostic lock', async t => {
  const f = fixture(t);
  const result = await runLive(f, report => ({ report: { ...report, compile_result: 'unknown' }, receiptPath: 'original' }));
  assert.equal(result.ok, false);
  assert.equal(result.receiptPath, 'original');
  assert.equal(result.lockRetained, true);
  assert.equal((await runBuildTool(f.args, f.deps)).errorCode, 'build_in_progress');
});

test('a missing final Live Coding result leaves the build pending even after a successful transport', async t => {
  const f = fixture(t);
  const result = await runLive(f, report => ({ report }));
  assert.equal(result.errorCode, 'build_result_unknown');
  assert.equal(result.buildPending, true);
});
