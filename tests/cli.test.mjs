import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runNode } from './subprocess.mjs';
import { rawToolDefinitions } from '../src/core/tools.js';
import { run } from '../src/cli/run.mjs';
import { outcome, formatResult } from '../src/cli/result.mjs';

const bin = resolve(import.meta.dirname, '../src/cli/ue427.mjs');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ue427-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, '工作 目录');
  mkdirSync(cwd);
  const invoke = (args, input, status = 0) => {
    const child = runNode([bin, ...args], { cwd, input });
    assert.equal(child.status, status, child.stderr + child.stdout.slice(0, 600));
    assert.equal(child.stdout.trim().split('\n').length, 1);
    const body = JSON.parse(child.stdout);
    assert.equal(body.ok, status === 0);
    return body;
  };
  return { root, cwd, invoke };
}

test('CLI help, version, public schemas and offline discovery need no project', t => {
  const { cwd, invoke } = fixture(t);
  const help = runNode([bin, '--help'], { cwd }).stdout;
  assert.match(help, /ue427 read discover/);
  assert.match(runNode([bin, '--version'], { cwd }).stdout, /^\d+\.\d+\.\d+/);
  const all = invoke(['schema']).result;
  for (const [command, { name }] of Object.entries(all)) {
    const line = help.split('\n').find(row => row.trim().split(' ')[0] === command);
    assert.ok(line && (name === command || line.trimEnd().endsWith(`(${name})`)), `${command} -> ${name}`);
  }
  for (const def of rawToolDefinitions) assert.deepEqual(Object.values(all).find(item => item.name === def.name), JSON.parse(JSON.stringify(def)));
  assert.deepEqual(invoke(['schema', 'read']).result, all.read);
  assert.equal(invoke(['read', 'discover']).result.freshness, 'offline_catalog');
  assert.equal(invoke(['read', '--input', '-'], '{"action":"discover","content":"properties"}').result.contents[0].id, 'properties');
  const file = join(cwd, '参数 文件.json');
  writeFileSync(file, '\ufeff{"maxOutputBytes":4096}');
  assert.equal(invoke(['read', 'discover', '--input', file]).result.output.complete, false);
  const small = invoke(['read', 'discover', '--max-output-bytes', '65536', '--output-limit', '4096']);
  assert.equal(small.truncated, true);
  assert.ok(small.bytes > 4096);
});

test('CLI rejects hidden commands, unknown or duplicate fields, ambiguous options, depth and invalid UTF-8', t => {
  const { invoke } = fixture(t);
  for (const args of [['ue427_editor_status'], ['constructor'], ['schema', 'toString'], ['schema', 'read', 'extra'], ['edit', 'save_all'],
    ['read', 'discover', '--content', 'properties', '--content', 'properties'], ['read', 'discover', '--hidden', 'a'],
    ['read', 'discover', '--asset', '/Game/Demo', '--content', 'data.structure'], ['performance'],
    ['read', 'discover', '--max-output-bytes', '1'], ['read', 'discover', '--timeout-ms', '0'], ['bridge', 'deploy', '--yes']]) {
    assert.equal(invoke(args, undefined, 2).error.code, 'invalid_args');
  }
  for (const input of ['{', '[]', 'null', '{"unknown":1}', '{"action":"discover"}', '{"maxOutputBytes":"4096"}', '{"maxOutputBytes":1e999}',
    '{"content":"properties","con\\u0074ent":"blueprint"}', '{"a":' + '['.repeat(33) + ']'.repeat(33) + '}', Buffer.from([0x80]), Buffer.alloc(1048577)]) {
    assert.equal(invoke(['read', 'discover', '--input', '-'], input, 2).error.code, 'invalid_args');
  }
});

test('CLI uses the nearest project and requires disambiguation without following redirects', t => {
  const { root, cwd, invoke } = fixture(t);
  const first = join(root, '游戏 一.uproject');
  const second = join(root, 'Second.uproject');
  const cmd = ['build', 'compile'];
  assert.match(invoke(cmd, undefined, 2).error.message, /--project/);
  writeFileSync(first, '{}');
  assert.equal(invoke(cmd, undefined, 3).project, first.replaceAll('\\', '/'));
  writeFileSync(second, '{}');
  assert.match(invoke(cmd, undefined, 2).error.message, /Multiple projects/);
  assert.equal(invoke([...cmd, '--project', second], undefined, 3).project, second.replaceAll('\\', '/'));
  const local = join(cwd, 'Nearest.uproject');
  writeFileSync(local, '{}');
  assert.equal(invoke(cmd, undefined, 3).project, local.replaceAll('\\', '/'));
  symlinkSync(cwd, join(root, 'alias'), 'junction');
  assert.match(invoke([...cmd, '--project', join(root, 'alias', 'Nearest.uproject')], undefined, 2).error.message, /redirected/);
});

test('CLI maps nested failures, cancellation and uncertain outcomes without losing request identity', async () => {
  for (const [result, expected] of [[{ ok: false }, 5], [{ status: 'failed' }, 5], [{ error: { code: 'approval_denied' } }, 3],
    [{ report: { status: 'maintenance_required' } }, 4], [{ report: { status: 'ok', succeeded: false } }, 5],
    [{ outcome: 'deployed', reopen: { errorCode: 'reopen_failed' } }, 5], [{ error: { recovery: { outcome: 'unknown' } } }, 6]]) {
    assert.equal(outcome(result).exitCode, expected);
  }
  const interrupt = AbortSignal.abort(Object.assign(new Error('test'), { code: 'cancelled' }));
  assert.equal((await run(['read', 'discover'], { signal: interrupt })).exitCode, 130);
  const result = { requestId: 'id', session: 's', receiptPath: '/r', message: 'x'.repeat(8192), recovery: { outcome: 'unknown', replayAllowed: false } };
  const body = JSON.parse(formatResult({ project: 'P' }, { exitCode: 6, error: result }, undefined, 4096).json);
  assert.equal(body.requestId, 'id');
  assert.equal(body.receiptPath, '/r');
  assert.equal(body.recovery.replayAllowed, false);
});

test('CLI keeps request identity even for oversized nested recovery and lookup responses', () => {
  const common = { project: 'P', session: 's', request_id: 'r', state: 'completed' };
  const huge = '超'.repeat(4096);
  for (const [receipt, expected] of [[{ status: 'unsupported' }, 5], [{ status: 'partial' }, 5], [{ status: 'failed' }, 5], [{}, 6], [{ status: 'ok' }, 0]]) {
    const result = { ...common, receipt: { ...receipt, data: huge } };
    const status = outcome(result, 'lookup');
    assert.equal(status.exitCode, expected);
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
