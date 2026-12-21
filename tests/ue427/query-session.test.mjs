import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { stageQuery } from '../../scripts/ue427/stage-query.mjs';
import { prepareQuery } from '../../scripts/ue427/prepare-query.mjs';
import { sessionQueryRoot } from '../../tools/ue427/mcp/ue427/query.mjs';
import { fixture } from '../fixtures/mcp-fixture.mjs';
import { domainReport } from '../fixtures/support.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function sessionFixture(t) {
  const f = fixture(t);
  const { project, ready, dir, deps } = f;
  const session = randomUUID().toUpperCase();
  const root = sessionQueryRoot(project, session);
  ready.session = session;
  ready.query_trust = { version: 'ue427-session-query-v2', epoch: 'b'.repeat(32), root, engine: '4.27.2-0+Branch|Build', engineBuildId: 'engine', pins: {} };
  const candidate = join(dir, 'query-candidate.json');
  const path = join(dir, 'candidate.dll');
  const evidence = { ...await prepareQuery({ recipe: 'widget.tree' }), status: 'compiled', engineVersion: '4.27.2',
    path, entry: 'UE427QueryRun', machine: 'x64', delayImports: false, imports: ['UE4Editor-Core.dll'],
    engineBuildId: 'engine', toolchain: 'tests', sourceSha256: digest('source') };
  async function build(data) {
    await writeFile(path, data);
    await writeFile(candidate, JSON.stringify({ ...evidence, sha256: digest(data) }));
  }
  await build('fixture binary');
  const args = { session, content: 'widget.tree', target: '/Game/W' };
  const stage = (extra = {}) => stageQuery({ project, session, candidate, ...extra }, deps.editorRequest);
  return { ...f, stage, build, args, root, path, candidate };
}

test('staging only handshakes, yields a reviewable exact pin and leaves authorization to first use', async t => {
  const { stage, args, root, invoke, calls, ready, deps, dir } = await sessionFixture(t);
  const result = await stage();
  const { queryHash, sha256 } = result.entry;
  assert.equal(relative(root, result.manifest), queryHash + '.json');
  assert.equal(relative(root, result.entry.path), sha256 + '.dll');
  assert.equal(result.manifestSha256, digest(await readFile(result.manifest)));
  assert.equal(result.approveInEditor, undefined);
  assert.equal(result.loaded, false);
  assert.equal(result.approvalObservedAtHandshake, false);
  assert.deepEqual(ready.query_trust.pins, {});
  const local = await invoke('ue427_read', { ...args, action: 'validate_query' });
  assert.equal(local.result.liveStateChecked, false);
  assert.equal(local.result.sha256, sha256);
  assert.deepEqual(calls, ['status']);
  const original = deps.editorRequest;
  deps.editorRequest = request => {
    if (request.operation === 'query') {
      assert.equal(request.query.artifact.path, result.entry.path);
      calls.push('query');
      throw Object.assign(new Error('unapproved'), { nativeError: 'query_session_approval_required' });
    }
    return original(request);
  };
  const rejected = await invoke('ue427_read', args, 'failed', { ipc: true, approvalBase: join(dir, 'approvals') });
  assert.match(rejected.result.recovery.nextAction, /host/);
  assert.deepEqual(calls, ['status', 'check', 'status', 'status', 'query']);
  assert.equal(rejected.result.recovery.automaticRetry, false);
});

test('a new binary needs explicit replacement and a new pin, with the old binary retained', async t => {
  const { stage, build, ready } = await sessionFixture(t);
  const first = await stage();
  ready.query_trust.pins[first.entry.queryHash] = first.manifestSha256;
  assert.equal((await stage()).approvalObservedAtHandshake, true);
  await build('updated fixture');
  await assert.rejects(stage(), /--replace/);
  assert.equal(digest(await readFile(first.manifest)), first.manifestSha256);
  const next = await stage({ replace: true });
  assert.equal(next.entry.queryHash, first.entry.queryHash);
  assert.notEqual(next.entry.path, first.entry.path);
  assert.notEqual(next.manifestSha256, first.manifestSha256);
  assert.equal(next.approvalObservedAtHandshake, false);
  assert.equal(digest(await readFile(first.entry.path)), first.entry.sha256);
  assert.equal(digest(await readFile(next.entry.path)), next.entry.sha256);
});

test('staging rejects stale sessions, old bridges, different engines, redirected roots and changed images', async t => {
  const { stage, ready, root, path, dir, args } = await sessionFixture(t);
  const original = ready.query_trust;
  for (const trust of [undefined, { ...original, version: 'unknown' }, { ...original, root: dir },
    { ...original, engineBuildId: 'other' }, { ...original, engine: '4.27.1-0|test' }]) {
    ready.query_trust = trust;
    await assert.rejects(stage(), /unavailable or runtime mismatch/);
  }
  ready.query_trust = original;
  await assert.rejects(stage({ session: randomUUID() }), /runtime mismatch/);
  await assert.rejects(stage({ session: '../' + args.session }), /session GUID/);
  await writeFile(path, 'different');
  await assert.rejects(stage(), /digest mismatch/);
  await assert.rejects(access(root), { code: 'ENOENT' });
});

test('session discovery stays scoped to one project and session and respects a configured static manifest', async t => {
  const { invoke, stage, args, dir } = await sessionFixture(t);
  const result = await stage();
  const preview = { ...args, action: 'validate_query' };
  const mismatch = async (...params) => (await invoke('ue427_read', params[0], 'unavailable', params[1])).code;
  assert.equal(await mismatch({ ...preview, session: randomUUID() }), 'query_artifact_unavailable');
  assert.equal(await mismatch(preview, { manifest: join(dir, 'missing.json') }), 'query_artifact_unavailable');
  const bytes = await readFile(result.manifest);
  const original = JSON.parse(bytes.toString('utf8'));
  for (const changed of [{ ...original, project: join(dir, 'other.uproject') },
    { ...original, entries: [...original.entries, ...original.entries] },
    { ...original, entries: [{ ...result.entry, path: join(dir, 'candidate.dll') }] }]) {
    await writeFile(result.manifest, JSON.stringify(changed));
    assert.equal(await mismatch(preview), 'query_artifact_mismatch');
  }
  await writeFile(result.manifest, bytes);
  await writeFile(result.entry.path, 'modified image');
  assert.equal(await mismatch(preview), 'query_artifact_mismatch');
  await assert.rejects(stage(), /Staged DLL digest mismatch/);
});

async function hostFixture(t) {
  const f = await sessionFixture(t);
  const { args, dir, root, deps, invoke, ready, candidate } = f;
  const approvalBase = join(dir, 'approvals');
  const folder = join(approvalBase, 'UE427EditorBridge', 'QueryApprovals', args.session);
  const original = deps.editorRequest;
  const grants = [];
  deps.editorRequest = async (request, context) => {
    const response = original(request);
    if (request.operation !== 'query') return response;
    const { queryHash } = request.query;
    const pin = digest(await readFile(join(root, queryHash + '.json')));
    const trust = ready.query_trust;
    const requestId = randomUUID();
    const cleanup = await context.beforeQueryPublish?.(requestId);
    try {
      if (cleanup) {
        const grant = JSON.parse(await readFile(join(folder, requestId + '.json'), 'utf8'));
        const now = Math.floor(Date.now() / 1000);
        assert.ok(grant.expires > now && grant.expires <= now + 30);
        assert.deepEqual(grant, { version: 'ue427-host-approval-v1', project: request.project, session: args.session,
          requestId, queryHash, manifestSha256: pin, epoch: trust.epoch, previousPin: trust.pins[queryHash] ?? '', expires: grant.expires });
        grants.push(grant);
        trust.pins[queryHash] = pin;
      }
      assert.equal(trust.pins[queryHash], pin);
      response.report = domainReport(request);
      return response;
    } finally { await cleanup?.(); }
  };
  const read = (input = {}, status = 'ok', options = {}) => invoke('ue427_read', { ...args, ...input }, status, { ipc: true, approvalBase, ...options });
  return { ...f, read, fresh: { queryCandidate: candidate }, grants, folder };
}

test('host approves one image once, then another client can reuse it in the same Editor session', async t => {
  const { read, fresh, grants, phases, folder, ready, calls } = await hostFixture(t);
  await read(fresh);
  await read(fresh, 'ok', { confirm: assert.fail });
  await read({}, 'ok', { confirm: undefined });
  assert.deepEqual(phases, ['query.native']);
  assert.equal(grants.length, 1);
  assert.deepEqual(await readdir(folder), []);
  assert.equal(calls.filter(op => op === 'query').length, 3);
  ready.query_trust.pins = {};
  ready.query_trust.epoch = 'c'.repeat(32);
  await read();
  assert.equal(grants.length, 2);
  assert.notEqual(grants[0].requestId, grants[1].requestId);
  assert.deepEqual(await readdir(folder), []);
});

for (const outcome of ['ok', 'failed', 'cancelled', 'denied']) test('concurrent query waits for the pin, not the first read outcome: ' + outcome, async t => {
  const { read, fresh, deps, calls, grants } = await hostFixture(t);
  const confirmation = Promise.withResolvers();
  const started = Promise.withResolvers();
  let prompts = 0;
  deps.confirm = () => {
    prompts++;
    started.resolve();
    return confirmation.promise;
  };
  const original = deps.editorRequest;
  const first = read({ ...fresh, target: '/Game/A' }, outcome, {
    async editorRequest(request, context) {
      const result = await original(request, context);
      if (request.operation === 'query' && outcome !== 'ok') {
        // The Editor pinned the image but /Game/A failed or its caller cancelled.
        throw Object.assign(new Error('first read only'), {
          code: outcome === 'failed' ? 'asset_unavailable' : outcome, requestId: 'only-A', receiptPath: 'A.json',
        });
      }
      return result;
    },
  });
  await started.promise;
  let handshakes = 0;
  deps.editorRequest = (request, context) => {
    if (request.operation === 'status' && ++handshakes === 2) setImmediate(() => confirmation.resolve(outcome !== 'denied'));
    if (request.operation === 'query') assert.equal(request.asset, '/Game/B');
    return original(request, context);
  };
  const [, second] = await Promise.all([first, read({ ...fresh, target: '/Game/B' }, outcome === 'denied' ? 'denied' : 'ok')]);
  assert.equal(prompts, 1);
  assert.equal(grants.length, outcome === 'denied' ? 0 : 1);
  assert.equal(calls.filter(op => op === 'query').length, outcome === 'denied' ? 0 : 2);
  assert.doesNotMatch(JSON.stringify(second), /only-A|A\.json|first read only/);
  if (outcome !== 'denied') assert.match(second.result.source.asset, /^\/Game\/B/);
});

test('a delayed preflight reuses the exact pin published after candidate planning', async t => {
  const { read, fresh, deps, phases, grants, calls } = await hostFixture(t);
  const planned = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const delayed = read({ ...fresh, target: '/Game/B' }, 'ok', {
    async manageBridge(args) {
      planned.resolve();
      await resume.promise;
      return deps.manageBridge(args);
    },
  });
  await planned.promise;
  try { await read({ ...fresh, target: '/Game/A' }); }
  finally { resume.resolve(); }
  const second = await delayed;
  assert.match(second.result.source.asset, /^\/Game\/B/);
  assert.deepEqual(phases, ['query.native']);
  assert.equal(grants.length, 1);
  assert.equal(calls.filter(op => op === 'query').length, 2);
});

test('a pinned candidate must still match the manifest bytes and image after preflight', async t => {
  const { read, fresh, grants, calls, root, deps, phases } = await hostFixture(t);
  await read(fresh);
  const manifest = join(root, grants[0].queryHash + '.json');
  const original = await readFile(manifest, 'utf8');
  const image = JSON.parse(original).entries[0].path;
  await read(fresh, 'denied', {
    async manageBridge(args) {
      await writeFile(manifest, original + ' ');
      return deps.manageBridge(args);
    },
  });
  await writeFile(manifest, original);
  await writeFile(image, 'modified image');
  const result = await read(fresh, 'unavailable');
  assert.equal(result.code, 'query_artifact_mismatch');
  assert.deepEqual(phases, ['query.native']);
  assert.equal(grants.length, 1);
  assert.equal(calls.filter(op => op === 'query').length, 1);
});

test('restoring a missing manifest for a pinned candidate still requires confirmation', async t => {
  const { read, fresh, grants, root, phases } = await hostFixture(t);
  await read(fresh);
  const { queryHash, manifestSha256 } = grants[0];
  const manifest = join(root, queryHash + '.json');
  await unlink(manifest);
  await read(fresh, 'denied', { confirm: () => false });
  await assert.rejects(access(manifest), { code: 'ENOENT' });
  await read(fresh);
  assert.deepEqual(phases, ['query.native', 'query.native']);
  assert.equal(grants.length, 2);
  assert.equal(digest(await readFile(manifest)), manifestSha256);
});

test('aborting a waiter leaves the original native query decision active', async t => {
  const { read, fresh, deps, grants, calls } = await hostFixture(t);
  const started = Promise.withResolvers();
  const decision = Promise.withResolvers();
  const first = read(fresh, 'ok', { confirm() { started.resolve(); return decision.promise; } });
  await started.promise;
  const abort = new AbortController();
  let handshakes = 0;
  try {
    await read({ ...fresh, target: '/Game/B' }, 'cancelled', {
      signal: abort.signal,
      editorRequest(request, context) {
        if (request.operation === 'status' && ++handshakes === 2) setImmediate(() => abort.abort());
        return deps.editorRequest(request, context);
      },
    });
    assert.equal(grants.length, 0);
  } finally { decision.resolve(true); }
  await first;
  assert.equal(grants.length, 1);
  assert.equal(calls.filter(op => op === 'query').length, 1);
});

test('decline and cancellation leave no files, no grant and no published query', async t => {
  const { read, fresh, calls, root, path, folder } = await hostFixture(t);
  const scopes = [];
  const denied = await read(fresh, 'denied', { confirm: scope => { scopes.push(scope); return false; } });
  assert.equal(denied.result.recovery.automaticRetry, false);
  assert.equal(relative(scopes[0].image, path), '');
  assert.equal(scopes[0].staging, true);
  const failure = await read(fresh, 'denied', { confirm: () => { throw new Error('disconnected'); } });
  assert.equal(failure.result.recovery.automaticRetry, false);
  const abort = new AbortController();
  await read(fresh, 'cancelled', { signal: abort.signal, confirm: () => {
    abort.abort();
    return new Promise(() => {});
  } });
  assert.equal(calls.includes('query'), false);
  for (const dir of [root, folder]) await assert.rejects(access(dir), { code: 'ENOENT' });
});

test('declining replacement preserves the prior image and decision, accepting binds both pins', async t => {
  const { read, fresh, build, grants, root, folder } = await hostFixture(t);
  await read(fresh);
  const { queryHash, manifestSha256 } = grants[0];
  await build('replacement');
  let replacement;
  await read(fresh, 'denied', { confirm: scope => { replacement = scope; return false; } });
  assert.equal(replacement.replacing, true);
  assert.equal(digest(await readFile(join(root, queryHash + '.json'))), manifestSha256);
  await read({}, 'ok', { confirm: assert.fail });
  await read(fresh);
  assert.equal(grants.length, 2);
  assert.equal(grants[1].previousPin, manifestSha256);
  assert.equal(grants[1].manifestSha256, replacement.manifestSha256);
  assert.notEqual(grants[1].manifestSha256, manifestSha256);
  assert.deepEqual(await readdir(folder), []);
});

test('a revocation or a manifest change during confirmation prevents publication', async t => {
  const { read, fresh, stage, calls, ready, root } = await hostFixture(t);
  await read(fresh, 'denied', { confirm: () => { ready.query_trust.epoch = 'c'.repeat(32); return true; } });
  await assert.rejects(access(root), { code: 'ENOENT' });
  const { manifest } = await stage();
  await read({}, 'denied', { confirm: async () => {
    await writeFile(manifest, (await readFile(manifest, 'utf8')) + ' ');
    return true;
  } });
  assert.equal(calls.includes('query'), false);
});

test('malformed query roots are runtime or approval failures, never bad caller arguments', async t => {
  const { read, fresh, stage, ready, grants, phases } = await hostFixture(t);
  await stage();
  for (const root of [undefined, 7, 'relative/path']) {
    ready.query_trust.root = root;
    assert.equal((await read(fresh, 'unavailable')).code, 'runtime_mismatch');
    assert.equal((await read({}, 'denied')).code, 'approval_denied');
  }
  assert.deepEqual(grants, []);
  assert.deepEqual(phases, []);
});

test('candidate scope excludes offline reads, fixed reads, static manifests and tool-provided consent', async t => {
  const { read, fresh, dir, calls, ready, phases } = await hostFixture(t);
  for (const input of [{ action: 'discover' }, { action: 'validate_query' }, { content: 'blueprint.structure' },
    { content: 'data.structure' }, { content: 'material.structure' }, { approve: true }, { queryCandidate: 'relative.json' }]) {
    await read({ ...fresh, ...input }, 'invalid');
  }
  await read(fresh, 'invalid', { manifest: join(dir, 'fixed.json') });
  assert.deepEqual(calls, []);
  delete ready.query_trust;
  assert.equal((await read(fresh, 'unavailable')).code, 'runtime_mismatch');
  assert.deepEqual(phases, []);
  assert.equal(calls.includes('query'), false);
});
