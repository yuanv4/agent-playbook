import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { apply, inject } from '../adapters/dsh/dsh.js';
import { toolDefinitions } from '../adapters/dsh/core.js';

function fixture() {
  const directories = new Map();
  const visits = [];
  const listeners = new Map();
  const disposers = [];
  let registry;
  const ctx = {
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); },
    on(event, fn) { listeners.set(event, fn); disposers.push(() => listeners.delete(event)); },
    tools: { include(value) { registry = value; return () => { registry = undefined; }; } },
    workingDirectory: { get(session) { return session.cwd; } },
    fs: {
      async resolve(path, { signal }) { signal.throwIfAborted(); return path; },
      async listDir(path, signal) {
        signal.throwIfAborted();
        visits.push(path);
        const value = directories.get(path) ?? [];
        if (value instanceof Error) throw value;
        return value;
      },
    },
  };
  apply(ctx);
  return { ctx, directories, visits, listeners,
    names: agent => registry?.getAll(agent).map(definition => definition.name) ?? [],
    step: (agent, signal = new AbortController().signal) => listeners.get('agent/pre-step')({ agent, signal }, async () => 'admitted'),
    async dispose() { for (const dispose of disposers.reverse()) await dispose(); },
  };
}

const file = name => ({ name, type: 'file' });
const fault = code => Object.assign(new Error(code), { code });

test('all UE tools follow each agent directory and reuse scans within the cache window', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const fixtureState = fixture();
  const { directories, visits, step, names } = fixtureState;
  t.after(() => fixtureState.dispose());
  assert.ok(inject.includes('workingDirectory') && inject.includes('fs'));
  const root = resolve('activation-fixture');
  const project = join(root, 'project');
  const child = join(project, 'Content', 'UI');
  const ordinary = join(root, 'ordinary');
  directories.set(project, [file('Demo.UPROJECT')]);
  const agent = { session: { cwd: ordinary } };
  await step(agent);
  assert.deepEqual(names(agent), []);
  assert.ok(!visits.includes(project), 'child directories are not scanned');
  visits.length = 0;
  agent.session.cwd = project;
  await step(agent);
  assert.deepEqual(names(agent), toolDefinitions.map(tool => tool.name));
  await step(agent);
  assert.deepEqual(visits, [project], 'repeated steps within one second reuse the scan');
  agent.session.cwd = child;
  await step(agent);
  assert.equal(names(agent).length, 8);
  agent.session.cwd = ordinary;
  await step(agent);
  assert.deepEqual(names(agent), []);
  directories.set(ordinary, [file('New.uproject')]);
  now = 1001;
  await step(agent);
  assert.equal(names(agent).length, 8);
});

test('creation, disposal and regular file markers keep agents independent', async t => {
  const state = fixture();
  t.after(() => state.dispose());
  const good = resolve('activation-good');
  const bad = resolve('activation-bad');
  state.directories.set(good, [file('Real.uproject')]);
  state.directories.set(bad, [{ name: 'fake.uproject', type: 'directory' }, { name: 'link.uproject', type: 'other' }]);
  const a = { session: { cwd: good } };
  const b = { session: { cwd: bad } };
  await state.listeners.get('agent/created')({ agent: a });
  await state.step(b);
  assert.equal(state.names(a).length, 8);
  assert.deepEqual(state.names(b), []);
  state.listeners.get('agent/disposed')({ agent: a });
  assert.deepEqual(state.names(a), []);
});

test('expected filesystem failures continue to parents and unexpected failures propagate', async t => {
  const state = fixture();
  t.after(() => state.dispose());
  const project = resolve('activation-errors');
  const child = join(project, 'child');
  state.directories.set(project, [file('ok.uproject')]);
  for (const code of ['FS_NOT_FOUND', 'FS_NOT_DIRECTORY', 'FS_PERMISSION_DENIED', 'FS_SANDBOX_DENIED']) {
    state.directories.set(child, fault(code));
    const agent = { session: { cwd: child } };
    await state.step(agent);
    assert.equal(state.names(agent).length, 8);
  }
  state.directories.set(child, fault('FS_IO_ERROR'));
  await assert.rejects(state.step({ session: { cwd: child } }), { code: 'FS_IO_ERROR' });
});

test('cancellation and disposal never publish an unfinished activation', async () => {
  const state = fixture();
  const agent = { session: { cwd: resolve('activation-cancel') } };
  const cancelled = new AbortController();
  cancelled.abort(new Error('cancelled before scan'));
  await assert.rejects(state.step(agent, cancelled.signal), /cancelled before scan/);
  const during = new AbortController();
  state.ctx.fs.listDir = async () => { during.abort(new Error('cancelled during scan')); throw fault('FS_PERMISSION_DENIED'); };
  await assert.rejects(state.step(agent, during.signal), /cancelled during scan/);
  let finish;
  let started;
  const scanning = new Promise(resolve => { started = resolve; });
  state.ctx.fs.listDir = () => { started(); return new Promise(resolve => { finish = resolve; }); };
  const pending = state.step(agent);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await scanning;
  const disposing = state.dispose();
  finish([file('Late.uproject')]);
  await Promise.all([disposing, rejected]);
  assert.deepEqual(state.names(agent), []);
});

test('a superseded scan cannot overwrite a newer directory decision', async t => {
  const state = fixture();
  t.after(() => state.dispose());
  const oldDirectory = resolve('activation-old');
  const newDirectory = resolve('activation-new');
  let finish;
  let started;
  const scanning = new Promise(resolve => { started = resolve; });
  state.ctx.fs.listDir = async path => {
    if (path !== oldDirectory) return [];
    started();
    return new Promise(resolve => { finish = resolve; });
  };
  const agent = { session: { cwd: oldDirectory } };
  const pending = state.step(agent);
  await scanning;
  agent.session.cwd = newDirectory;
  await state.step(agent);
  finish([file('Old.uproject')]);
  await pending;
  assert.deepEqual(state.names(agent), []);
});

test('definition-only mocks retain direct offline tool access', () => {
  const definitions = [];
  apply({ effect: fn => fn(), tools: { register: definition => definitions.push(definition) } });
  assert.equal(definitions.length, 8);
  assert.ok(definitions.find(tool => tool.name === 'ue427_search').execute);
});
