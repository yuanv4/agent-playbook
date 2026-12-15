import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { callTool } from '../mcp/ue427/run.mjs';
import { outcome, formatResult } from '../mcp/ue427/result.mjs';

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'ue427-mcp-'));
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
  const args = { action: 'compile' };
  assert.equal((await invoke('ue427_build', args, 'invalid')).error.code, 'invalid_args');
  assert.match((await invoke('ue427_build', { ...args, project: outside }, 'invalid')).error.message, /outside/);
  const first = join(root, '游戏 一.uproject');
  writeFileSync(first, '{}');
  assert.equal((await invoke('ue427_build', args, 'denied')).project, first.replaceAll(sep, '/'));
  const second = join(root, 'Second.uproject');
  writeFileSync(second, '{}');
  assert.match((await invoke('ue427_build', args, 'invalid')).error.message, /Multiple projects/);
  assert.equal((await invoke('ue427_build', { ...args, project: 'Second.uproject' }, 'denied')).project, second.replaceAll(sep, '/'));
  if (sep === '/') {
    const project = join(root, 'folder\\Demo.uproject');
    writeFileSync(project, '{}');
    assert.match((await invoke('ue427_build', { ...args, project }, 'invalid')).error.message, /Backslashes/);
  }
  const target = join(root, 'nested');
  mkdirSync(target);
  writeFileSync(join(target, 'Redirected.uproject'), '{}');
  const link = join(root, 'alias');
  symlinkSync(target, link, 'junction');
  assert.match((await invoke('ue427_build', { ...args, project: join(link, 'Redirected.uproject') }, 'invalid')).error.message, /redirected/);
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
