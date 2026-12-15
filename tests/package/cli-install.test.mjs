import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCliProcess } from '../subprocess.mjs';
import manifest from '../../package.json' with { type: 'json' };
import { BASE_CAPABILITIES, BUILD_ID } from '../../src/contract/wire.mjs';
import { installTransport } from '../support-v2-transport.mjs';

test('the npm archive runs ue427 offline and against a simulated Editor without host dependencies', async t => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:pack');
  const cwd = mkdtempSync(join(tmpdir(), 'ue427 安装-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'package.json'), '{"private":true}');
  const env = {
    PATH: dirname(process.execPath), SystemRoot: process.env.SystemRoot, PATHEXT: '.EXE;.CMD',
    HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
  };

  // File-backed stdout also works when the Windows sandbox disallows child process pipes.
  function run(file, args, childEnv) {
    const stdout = join(cwd, 'stdout');
    const fd = openSync(stdout, 'w');
    try {
      execFileSync(file, args, { cwd, env: childEnv, timeout: 60_000, stdio: ['ignore', fd, 'inherit'] });
    } finally { closeSync(fd); }
    return readFileSync(stdout, 'utf8').trim();
  }

  const npm = (...args) => run(process.execPath, [
    npmCli, ...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier',
    '--cache', join(cwd, 'cache'), '--userconfig', join(cwd, 'user.npmrc'), '--globalconfig', join(cwd, 'global.npmrc'),
  ], env);
  const [{ filename }] = JSON.parse(npm('pack', fileURLToPath(new URL('../../', import.meta.url)), '--json'));
  npm('install', `./${filename}`, '--no-save', '--no-package-lock');

  const modules = join(cwd, 'node_modules');
  const installed = join(modules, manifest.name);
  assert.deepEqual(readdirSync(modules).filter(name => !['.bin', '.package-lock.json'].includes(name)), [manifest.name]);
  assert.equal(existsSync(join(installed, 'node_modules')), false);

  // Prevent resolution from falling back to parent or global node_modules.
  const runtime = { ...env, NODE_OPTIONS: `--no-global-search-paths --permission --allow-fs-read=./node_modules/${manifest.name}` };
  const bin = process.platform === 'win32'
    ? [join(env.SystemRoot, 'System32', 'cmd.exe'), '/d', '/s', '/c', 'node_modules\\.bin\\ue427.cmd']
    : [join(modules, '.bin', 'ue427')];
  for (const [file, ...args] of [[process.execPath, join(installed, manifest.bin.ue427)], bin]) {
    const cli = (...argv) => run(file, [...args, ...argv], runtime);
    assert.match(cli('--help'), /ue427 read discover/);
    assert.equal(cli('--version'), manifest.version);
    assert.partialDeepStrictEqual(JSON.parse(cli('schema', 'read')), { ok: true, command: 'schema', result: { name: 'ue427_read' } });
    assert.partialDeepStrictEqual(JSON.parse(cli('read', 'discover')), { ok: true, command: 'read', result: { freshness: 'offline_catalog' } });
  }

  const project = join(cwd, 'demo', 'Demo.uproject');
  mkdirSync(dirname(project));
  writeFileSync(project, '{}');
  const sample = { ...runtime, NODE_OPTIONS: runtime.NODE_OPTIONS + ' --allow-fs-read=./demo' };
  const exporter = join(installed, 'scripts', 'export-skills.mjs');
  run(process.execPath, [exporter, 'codex', 'demo/workflows'], { ...sample, NODE_OPTIONS: sample.NODE_OPTIONS + ' --allow-fs-write=./demo' });
  const exported = join(cwd, 'demo', 'workflows');
  assert.equal(readdirSync(join(exported, '.agents', 'skills')).length, 12);
  assert.match(readFileSync(join(exported, 'docs', 'cli.md'), 'utf8'), /ue427 schema/);

  const operations = [];
  await installTransport(t, project, 'example', req => {
    operations.push(req.operation);
    return { status: 'ready', build_id: BUILD_ID, capabilities: [...BASE_CAPABILITIES] };
  });
  const [program, ...prefix] = bin;
  const invoke = async (argv, code) => {
    const result = await runCliProcess(program, [...prefix, ...argv, '--project', 'demo/Demo.uproject', '--ipc'], { cwd, env: sample });
    assert.equal(result.status, code, result.stdout);
    return JSON.parse(result.stdout);
  };
  const live = await invoke(['bridge', 'preflight'], 0);
  assert.equal(live.result.report.session, 'example');
  const missing = await invoke(['read', '--content', 'widget.tree', '--target', '/Game/Test', '--session', 'example'], 4);
  assert.equal(missing.code, 'query_artifact_unavailable');
  assert.deepEqual(operations, ['status']);
});
