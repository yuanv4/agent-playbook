import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import os from 'node:os';
import { runNode } from '../fixtures/subprocess.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { editorRequest, lookupEditorRequest } from '../../src/client.js';
import { createServer } from 'node:http';
import { summarize } from '../../src/presentation.mjs';
import { createRequest, statusRequest, publicRequest, withSession, isRequest } from '../../src/request.mjs';
import { MAX_MODEL_BYTES, MAX_REQUEST_BYTES } from '../../src/contract/wire.mjs';
import { BUILD_ID } from '../fixtures/support.mjs';

async function fixture(t) {
  // Repo-local fixtures leak; keep the mailbox in the OS temporary directory.
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-mailbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(root, 'Fixture.uproject');
  const mailbox = await installTransport(t, project);
  return { root, project, mailbox };
}
async function nextRequest(mailbox) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const names = await readdir(resolve(mailbox, 'requests')).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
    const name = names.find((name) => name.endsWith('.json'));
    if (name) return JSON.parse(await readFile(resolve(mailbox, 'requests', name), 'utf8')).request;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error('test request not published');
}
async function respond(mailbox, request, extra = {}) {
  const path = resolve(mailbox, 'receipts', `${request.request_id}.json`);
  await writeFile(`${path}.tmp`, JSON.stringify({ schema: 'ue427-editor-receipt-v1', request_id: request.request_id, project: request.project, session: 'session-A', status: request.operation === 'status' ? 'ready' : 'ok', ...(request.operation === 'inspect' ? { capabilities: ['load_if_needed_v1'], load_if_needed: request.load_if_needed, was_loaded: true, loaded_by_request: false } : {}), ...extra }));
  await rename(`${path}.tmp`, path);
  return path;
}

test('lookup rejection after published edit leaves outcome unknown', async t => {
  const { project, mailbox } = await fixture(t);
  let submitted, submissions = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    const body = req.url === '/request' ? input.request : input;
    if (req.url === '/request') { submitted = body; submissions++; }
    res.end(JSON.stringify({ schema: 'ue427.execution.v2', project: body.project, session: body.session, request_id: body.request_id, state: req.url === '/request' ? 'accepted' : 'rejected', error: 'unauthorized' }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  const path = resolve(mailbox, 'endpoint.json'), endpoint = JSON.parse(await readFile(path, 'utf8'));
  endpoint.http_url = 'http://127.0.0.1:' + server.address().port; endpoint.ws_url = 'ws://127.0.0.1:' + server.address().port; await writeFile(path, JSON.stringify(endpoint));
  const batch = { expectedDirty: false, operations: [{ opId: 'fn', op: 'add_function', name: 'Test' }] };
  await assert.rejects(editorRequest(createRequest({ project, operation: 'blueprint_batch', asset: '/Game/Test', session: 'session-A', batch })), error => {
    assert.equal(error.recovery.outcome, 'unknown'); assert.equal(error.recovery.mayHaveModifiedAsset, true); assert.equal(error.recovery.replayAllowed, false); assert.equal(error.requestId, submitted.request_id); return true;
  });
  assert.equal(submissions, 1);
});

test('lookup API recovers historical identity and treats damaged receipts and rejection as unknown', async t => {
  const { project, mailbox } = await fixture(t);
  let mode = 'completed';
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk); const q = JSON.parse(Buffer.concat(chunks));
    const receipt = { schema: 'ue427-editor-receipt-v1', project: q.project, session: q.session, request_id: q.request_id, status: 'ok' };
    if (mode === 'damaged') receipt.session = 'wrong';
    res.end(JSON.stringify({ schema: 'ue427.execution.v2', project: q.project, session: q.session, request_id: q.request_id, state: mode === 'rejected' ? 'rejected' : 'completed', ...(mode === 'rejected' ? { error: 'unauthorized' } : { receipt }) }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  const path = resolve(mailbox, 'endpoint.json'), endpoint = JSON.parse(await readFile(path, 'utf8')); endpoint.http_url = 'http://127.0.0.1:' + server.address().port; endpoint.ws_url = 'ws://127.0.0.1:' + server.address().port; await writeFile(path, JSON.stringify(endpoint));
  const query = { project, session: 'old-session', requestId: '00000000-0000-4000-8000-000000000001' };
  assert.equal((await lookupEditorRequest(query)).state, 'completed');
  mode = 'damaged'; const damaged = await lookupEditorRequest(query); assert.equal(damaged.state, 'unknown'); assert.equal(damaged.receipt, undefined);
  mode = 'rejected'; assert.equal((await lookupEditorRequest(query)).state, 'unknown');
});

test('mailbox enforces exact UTF-8 serialized request byte boundary', async (t) => {
  assert.equal(MAX_REQUEST_BYTES, 65536);
  const { project, mailbox } = await fixture(t);
  const normalizedProject = resolve(project).replace(/\\/g, '/');
  const wire = objectPath => ({ schema: 'ue427-editor-request-v1', request_id: '00000000-0000-4000-8000-000000000000', operation: 'inspect_niagara', project: normalizedProject, session: 'session-A', load_if_needed: false, asset: '/Game/Test', view: 'full', object_paths: [objectPath] });
  const prefix = '/Game/Test.Test:节点';
  const baseBytes = Buffer.byteLength(JSON.stringify(wire(prefix)), 'utf8');
  const path = prefix + 'a'.repeat(MAX_REQUEST_BYTES - baseBytes);
  const exact = createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/Test', objectPaths: [path] });
  assert.equal(Buffer.byteLength(JSON.stringify(wire(path)), 'utf8'), MAX_REQUEST_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(wire(path)), 'utf8') > JSON.stringify(wire(path)).length);
  const pending = editorRequest(exact);
  const published = await nextRequest(mailbox);
  const raw = await readFile(resolve(mailbox, 'requests', `${published.request_id}.json`), 'utf8');
  assert.equal(Buffer.byteLength(JSON.stringify(JSON.parse(raw).request), 'utf8'), MAX_REQUEST_BYTES);
  assert.deepEqual(published.object_paths, [path]);
  const cancelled = assert.rejects(pending);
  await respond(mailbox, published, { status: 'error', error: 'fixture_failure' });
  await cancelled;
  const before = await readdir(resolve(mailbox, 'requests'));
  const oversized = createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/Test', objectPaths: [path + 'a'] });
  assert.equal(Buffer.byteLength(JSON.stringify(wire(path + 'a')), 'utf8'), MAX_REQUEST_BYTES + 1);
  await assert.rejects(editorRequest(oversized), /request exceeds local limit/);
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), before);
});

test('mailbox wire ignores toJSON added after request validation', async (t) => {
  const { project, mailbox } = await fixture(t);
  const endpointPath = resolve(mailbox, 'endpoint.json'); const endpoint = JSON.parse(await readFile(endpointPath, 'utf8'));
  endpoint.http_url = 'http://127.0.0.1:1'; endpoint.ws_url = 'ws://127.0.0.1:1'; await writeFile(endpointPath, JSON.stringify(endpoint));
  const clientUrl = new URL('../../src/client.js', import.meta.url).href;
  const requestUrl = new URL('../../src/request.mjs', import.meta.url).href;
  const script = `
    import { editorRequest } from ${JSON.stringify(clientUrl)};
    import { createRequest } from ${JSON.stringify(requestUrl)};
    import { readdir, readFile } from 'node:fs/promises';
    import { resolve } from 'node:path';
    import assert from 'node:assert/strict';
    const project = process.argv[1], mailbox = process.argv[2];
    const batch = { expectedDirty: false, compileAfter: true, operations: [
      { opId: 'health', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } },
    ] };
    const requests = [
      createRequest({ project, operation: 'status' }),
      createRequest({ project, operation: 'inspect', asset: '/Game/Test', view: 'defaults', loadIfNeeded: false, propertyNames: ['Mass'] }),
      createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/FX', sections: ['graphs'], objectPaths: ['/Game/FX.FX:Emitter'] }),
      createRequest({ project, operation: 'blueprint_batch', asset: '/Game/Test', session: 'session-A', batch }),
    ];
    let calls = 0;
    Object.prototype.toJSON = function() { calls++; return 'corrupted'; };
    Array.prototype.toJSON = function() { calls++; return ['corrupted']; };
    const seen = new Set(), bodies = [];
    try {
      for (const request of requests) {
        const controller = new AbortController();
        const pending = editorRequest(request, { signal: controller.signal }).catch(() => {});
        let name;
        for (let i = 0; i < 100 && !name; i++) {
          name = (await readdir(resolve(mailbox, 'requests')).catch(() => [])).find(entry => entry.endsWith('.json') && !seen.has(entry));
          if (!name) await new Promise(done => setTimeout(done, 10));
        }
        if (!name) throw new Error('request not published');
        seen.add(name);
        bodies.push(JSON.parse(await readFile(resolve(mailbox, 'requests', name), 'utf8')).request);
        controller.abort(); await pending;
      }
    } finally { delete Object.prototype.toJSON; delete Array.prototype.toJSON; }
    assert.equal(calls, 0);
    assert.equal(bodies[0].operation, 'status'); assert.equal(bodies[0].session, 'session-A');
    assert.equal(bodies[1].operation, 'inspect'); assert.equal(bodies[1].asset, '/Game/Test'); assert.equal(bodies[1].view, 'defaults'); assert.deepEqual(bodies[1].property_names, ['Mass']);
    assert.equal(bodies[2].operation, 'inspect_niagara'); assert.equal(bodies[2].asset, '/Game/FX'); assert.deepEqual(bodies[2].sections, ['graphs']); assert.deepEqual(bodies[2].object_paths, ['/Game/FX.FX:Emitter']);
    assert.throws(() => createRequest({ project, operation: 'discover_registry', packagePath: '/Game' }), /registry_inspection_disabled_pending_synchronization/);
    assert.equal(bodies[3].operation, 'blueprint_batch'); assert.equal(bodies[3].session, 'session-A'); assert.deepEqual(bodies[3].batch, batch);
    assert.ok(!Object.hasOwn(bodies[3], 'operations'));
  `;
  const child = runNode(['--input-type=module', '-e', script, project, mailbox]);
  assert.equal(child.status, 0, child.stderr);
});

test('mailbox rejects inherited and copied request brands before publication', async (t) => {
  const { project, mailbox } = await fixture(t);
  const valid = statusRequest(project);
  const inherited = Object.create(valid);
  Object.defineProperties(inherited, { operation: { value: 'blueprint_batch', enumerable: true }, asset: { value: '/Game/Test', enumerable: true }, batch: { value: { operations: [{ op: 'invalid' }] }, enumerable: true } });
  const copied = { ...valid, operation: 'blueprint_batch', asset: '/Game/Test', batch: { operations: [{ op: 'invalid' }] } };
  for (const symbol of Object.getOwnPropertySymbols(valid)) Object.defineProperty(copied, symbol, Object.getOwnPropertyDescriptor(valid, symbol));
  assert.equal(isRequest(valid), true);
  assert.equal(isRequest(withSession(valid, 'session-A')), true);
  assert.equal(isRequest(publicRequest('ue427_editor_status', { project })), true);
  for (const forged of [inherited, copied]) {
    assert.equal(isRequest(forged), false);
    await assert.rejects(editorRequest(forged), TypeError);
  }
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), []);
  const pending = editorRequest(valid);
  const published = await nextRequest(mailbox);
  await respond(mailbox, published);
  assert.equal((await pending).report.status, 'ready');
});

test('fresh atomic status request and legacy model metadata', async (t) => {
  const { project, mailbox } = await fixture(t);
  const promise = editorRequest(statusRequest(project));
  const request = await nextRequest(mailbox);
  assert.equal(request.schema, 'ue427-editor-request-v1');
  assert.equal(request.session, 'session-A');
  assert.equal(request.view, undefined);
  assert.equal(Object.hasOwn(request, 'load_if_needed'), false);
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
  const receiptPath = await respond(mailbox, request);
  const result = await promise;
  assert.equal(result.receiptPath, receiptPath);
  assert.ok(result.elapsedMs >= 0);
  const model = JSON.parse(summarize(result));
  assert.equal(model.status, 'ready');
  assert.equal(model.build_id, 'unknown');
  assert.equal(model.capability_status, 'unknown');
  assert.equal(model.request_id, undefined);
  assert.equal(model.schema, undefined);
});

test('rejected inspection includes the actual receipt location without replay', async (t) => {
  const { project, mailbox } = await fixture(t);
  const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/Missing', loadIfNeeded: false }));
  const rejected = assert.rejects(pending, (error) => {
    assert.equal(error.code, 'inspection_rejected');
    assert.equal(error.receiptPath, resolve(mailbox, 'receipts', `${request.request_id}.json`));
    assert.ok(error.message.includes(error.receiptPath));
    assert.match(error.message, /asset_not_loaded/);
    return true;
  });
  const request = await nextRequest(mailbox);
  await respond(mailbox, request, { status: 'error', error: 'asset_not_loaded' });
  await rejected;
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
});

test('Blueprint inspection views default to resident-only and reject explicit loading before publication', async t => {
  for (const view of ['full', 'defaults', 'functions']) {
    const { project, root, mailbox } = await fixture(t);
    const loading = createRequest({ project, operation: 'inspect', asset: '/Game/A', view, loadIfNeeded: true });
    await assert.rejects(editorRequest(loading), { message: 'asset_loading_disabled_pending_registry_synchronization; request not published' });
    assert.deepEqual(await readdir(root), ['Saved']);
    const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/A', view }));
    const rejected = assert.rejects(pending, /fixture_failure/);
    const published = await nextRequest(mailbox);
    assert.equal(published.load_if_needed, false);
    assert.equal(published.view ?? 'full', view);
    await respond(mailbox, published, { status: 'error', error: 'fixture_failure' });
    await rejected;
  }
});

test('data, material and Niagara default to resident-only and reject loading before filesystem access', async t => {
  for (const input of [{ operation: 'inspect', view: 'data' }, { operation: 'inspect', view: 'material' }, { operation: 'inspect_niagara' }]) {
    const { project, root, mailbox } = await fixture(t);
    const loading = createRequest({ project, asset: '/Game/A', ...input, loadIfNeeded: true });
    await assert.rejects(editorRequest(loading), { message: 'asset_loading_disabled_pending_registry_synchronization; request not published' });
    assert.deepEqual(await readdir(root), ['Saved']);
    const pending = editorRequest(createRequest({ project, asset: '/Game/A', ...input }));
    const rejected = assert.rejects(pending, /fixture_failure/);
    const published = await nextRequest(mailbox);
    assert.equal(published.load_if_needed, false);
    await respond(mailbox, published, { status: 'error', error: 'fixture_failure' });
    await rejected;
  }
});

test('simulated mailbox preserves source refusals across views and loading flags without replay', async (t) => {
  for (const input of [{ operation: 'inspect', view: 'data' }, { operation: 'inspect', view: 'material' }, { operation: 'inspect_niagara' }]) {
    for (const sourceError of ['asset_loading_disabled_pending_registry_synchronization', 'asset_not_loaded']) {
      for (const loadIfNeeded of [false]) {
        const { project, mailbox } = await fixture(t);
        const pending = editorRequest(createRequest({ project, ...input, asset: '/Game/A', loadIfNeeded }));
        const rejected = assert.rejects(pending, (error) => {
          const receiptPath = resolve(mailbox, 'receipts', `${request.request_id}.json`);
          assert.equal(error.code, 'inspection_rejected');
          assert.equal(error.requestId, request.request_id);
          assert.equal(error.receiptPath, receiptPath);
          assert.ok(error.message.includes(sourceError)); assert.ok(error.message.includes(receiptPath));
          return true;
        });
        const request = await nextRequest(mailbox);
        assert.equal(request.operation, input.operation);
        assert.equal(request.view, input.view ?? 'full');
        assert.equal(request.load_if_needed, loadIfNeeded);
        await respond(mailbox, request, { status: 'unsupported', error: sourceError });
        await rejected;
        assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
      }
    }
  }
});

test('simulated Niagara unavailable refusal is preserved without replay', async (t) => {
  const { project, mailbox } = await fixture(t);
  const pending = editorRequest(createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/A' }));
  const rejected = assert.rejects(pending, (error) => {
    const receiptPath = resolve(mailbox, 'receipts', `${request.request_id}.json`);
    assert.equal(error.code, 'inspection_rejected');
    assert.equal(error.requestId, request.request_id);
    assert.equal(error.receiptPath, receiptPath);
    assert.ok(error.message.includes('niagara_unavailable')); assert.ok(error.message.includes(receiptPath));
    return true;
  });
  const request = await nextRequest(mailbox);
  await respond(mailbox, request, { status: 'unsupported', error: 'niagara_unavailable' });
  await rejected;
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
});

test('accepts a Windows backslash project path and normalizes it on the wire', async (t) => {
  const { project, mailbox } = await fixture(t);
  // Windows users type native paths; the request must carry the canonical form and
  // the receipt check must compare against it, not against the raw caller input.
  const windowsProject = project.replaceAll('/', '\\');
  const pending = editorRequest(statusRequest(windowsProject));
  const request = await nextRequest(mailbox);
  assert.equal(request.project, project.replaceAll('\\', '/'));
  await respond(mailbox, request);
  assert.equal((await pending).report.status, 'ready');
});

test('defaults publishes property filter snapshot without member names', async (t) => {
  const { project, mailbox } = await fixture(t);
  const names = ['Mass'];
  const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/BP_Test', session: 'session-A', view: 'defaults', loadIfNeeded: false, propertyNames: names }));
  names.push('Late');
  const request = await nextRequest(mailbox);
  assert.equal(request.view, 'defaults'); assert.equal(request.load_if_needed, false); assert.deepEqual(request.property_names, ['Mass']); assert.equal(request.member_names, undefined);
  await respond(mailbox, request, { asset: '/Game/BP_Test', view: 'defaults', build_id: BUILD_ID, capabilities: ['load_if_needed_v1', 'blueprint_defaults_v1'], defaults: {}, complete_for_scope: true, scope: 'existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records', limitations: ['Not instances'], requested_property_names: ['Mass'], unmatched_property_names: [] });
  assert.equal((await pending).report.view, 'defaults');
});

test('data publishes snapshots of property and row filters on existing inspect operation', async (t) => {
  const { project, mailbox } = await fixture(t);
  const properties = ['Mass'], rows = ['First'];
  const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/Table', session: 'session-A', view: 'data', loadIfNeeded: false, propertyNames: properties, rowNames: rows }));
  properties.push('Late'); rows.push('Late');
  const request = await nextRequest(mailbox);
  assert.equal(request.operation, 'inspect'); assert.equal(request.view, 'data'); assert.equal(request.load_if_needed, false);
  assert.deepEqual(request.property_names, ['Mass']); assert.deepEqual(request.row_names, ['First']);
  await respond(mailbox, request, { asset: '/Game/Table', view: 'data', report_version: 'ue427-data-report-v1', build_id: BUILD_ID, capabilities: ['load_if_needed_v1', 'data_assets_v1'], asset_kind: 'data_table', data: { row_struct: '/Script/Test.Row', schema: [], rows: [] }, complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection', limitations: ['Omissions explicit'], requested_property_names: ['Mass'], unmatched_property_names: [], requested_row_names: ['First'], unmatched_row_names: [] });
  assert.equal((await pending).report.asset_kind, 'data_table');
});

test('material publishes unfiltered inspect request and retains native truncation', async (t) => {
  const { project, mailbox } = await fixture(t);
  const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/M', session: 'session-A', view: 'material', loadIfNeeded: false }));
  const request = await nextRequest(mailbox);
  assert.equal(request.operation, 'inspect'); assert.equal(request.view, 'material'); assert.equal(request.load_if_needed, false);
  for (const key of ['member_names', 'property_names', 'row_names']) assert.equal(request[key], undefined);
  await respond(mailbox, request, { asset: '/Game/M', view: 'material', report_version: 'ue427-material-report-v1', build_id: BUILD_ID, capabilities: ['load_if_needed_v1', 'material_inspect_v1'], asset_kind: 'material', material: { properties: {}, expressions: [], inputs: [], truncated: true }, complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides', limitations: ['Omissions explicit'] });
  const result = await pending; assert.equal(result.report.material.truncated, true);
  assert.equal(JSON.parse(await readFile(result.receiptPath, 'utf8')).material.truncated, true);
});

test('Niagara publishes independent operation and full view with loading metadata', async (t) => {
  const { project, mailbox } = await fixture(t);
  const promise = editorRequest(createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/NS_Test' }));
  const request = await nextRequest(mailbox);
  assert.equal(request.operation, 'inspect_niagara'); assert.equal(request.view, 'full'); assert.equal(request.load_if_needed, false);
  assert.equal(request.member_names, undefined);
  await respond(mailbox, request, { asset: '/Game/NS_Test.NS_Test', report_version: 'ue427-niagara-report-v2', requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [], build_id: BUILD_ID, capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'], view: 'full', asset_kind: 'niagara_system', niagara: {}, complete_for_scope: true, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation'], load_if_needed: false, was_loaded: true, loaded_by_request: false });
  assert.equal((await promise).report.asset_kind, 'niagara_system');
});

test('asset identity accepts UE case variations but rejects different packages and objects', async (t) => {
  for (const [returned, accepted] of [
    ['/Game/GameSeaplane/FX/FXS_SP_Airflow.FXS_SP_AirFlow', true],
    ['/game/gameseaplane/fx/fxs_sp_airflow', true],
    ['/Game/GameSeaplane/FX/Other.FXS_SP_AirFlow', false],
    ['/Game/GameSeaplane/FX/FXS_SP_Airflow.Other', false],
    ['/Game/GameSeaplane/FX/FXS_SP_Airflow.FXS_SP_AirFlow:Subobject', false],
    [42, false],
  ]) {
    const { project, mailbox } = await fixture(t);
    const request = createRequest({ project, operation: 'inspect', loadIfNeeded: false, asset: '/Game/GameSeaplane/FX/FXS_SP_AirFlow' });
    const pending = editorRequest(request);
    const result = accepted ? pending : assert.rejects(pending, (error) => {
      assert.match(error.message, /receipt asset mismatch/);
      assert.equal(error.code, 'receipt_mismatch');
      return true;
    });
    const published = await nextRequest(mailbox);
    await respond(mailbox, published, { asset: returned });
    await result;
  }
});

for (const extra of [{ asset: '/Game/Wrong' }, { report_version: 'ue427-editor-report-v2' }, { status: 'unsupported', error: 'unsupported_operation' }]) test(`Niagara rejects mismatched or old receipt ${JSON.stringify(extra)}`, async (t) => {
  const { project, mailbox } = await fixture(t);
  const promise = editorRequest(createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/NS_Test' }));
  const rejected = assert.rejects(promise);
  const request = await nextRequest(mailbox);
  await respond(mailbox, request, { asset: '/Game/NS_Test', report_version: 'ue427-niagara-report-v2', requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [], build_id: BUILD_ID, capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'], view: 'full', asset_kind: 'niagara_system', niagara: {}, complete_for_scope: true, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation'], load_if_needed: false, was_loaded: true, loaded_by_request: false, ...extra });
  await rejected;
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
});

test('invalid runtime inputs fail before creating a mailbox', async (t) => {
  const { project, root } = await fixture(t);
  for (const input of [
    { project: 12, operation: 'status' }, { project: 'relative.uproject', operation: 'status' }, { project, operation: 'delete' },
    { project, operation: 'inspect' }, { project, operation: 'inspect', asset: '/Game/A.A' }, { project, operation: 'inspect', asset: '/Game/../A' },
    { project, operation: 'inspect', asset: '/Game/A', session: 123 }, { project, operation: 'inspect', asset: '/Game/A', view: 'other' },
    ...[null, 0, 1, 'true', {}, []].map((loadIfNeeded) => ({ project, operation: 'inspect', asset: '/Game/A', loadIfNeeded })),
    ...[[], [''], ['A', 'a'], [1], new Array(1), [' x'], ['x'.repeat(129)], new Array(129).fill('A')].map((memberNames) => ({ project, operation: 'inspect', asset: '/Game/A', memberNames })),
  ]) assert.throws(() => createRequest(input), TypeError);
  await assert.rejects(editorRequest(statusRequest(project), { signal: {} }), TypeError);
  await assert.rejects(editorRequest(createRequest({ project, operation: 'status', session: 'x'.repeat(65536) })), (error) => {
    assert.match(error.message, /request exceeds/);
    assert.equal(error.code, 'invalid_args');
    return true;
  });
  assert.deepEqual(await readdir(root), ['Saved']);
});

test('pre-publication cancellation creates no request', async (t) => {
  const { project, root } = await fixture(t);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(editorRequest(statusRequest(project), { signal: controller.signal }), (error) => {
    assert.match(error.message, /cancelled before publication/);
    assert.equal(error.code, 'cancelled');
    assert.equal(error.recovery.publication, 'not_published');
    assert.equal(error.recovery.outcome, 'not_executed');
    return true;
  });
  assert.deepEqual(await readdir(root), ['Saved']);
});

test('post-publication cancellation preserves single request without temp or replay', async (t) => {
  const { project, mailbox } = await fixture(t);
  const controller = new AbortController();
  const promise = editorRequest(statusRequest(project), { signal: controller.signal });
  const rejected = assert.rejects(promise, (error) => {
    assert.match(error.message, /published request may still complete/);
    assert.equal(error.code, 'cancelled');
    assert.equal(error.recovery.publication, 'published');
    assert.equal(error.recovery.outcome, 'unknown');
    assert.equal(error.recovery.replayAllowed, false);
    return true;
  });
  const request = await nextRequest(mailbox);
  controller.abort();
  await rejected;
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
  assert.deepEqual(await readdir(resolve(mailbox, 'receipts')), []);
});

for (const [name, extra, pattern, code] of [
  ['wrong session', { session: 'wrong' }, /identity is invalid; result unknown/, 'timeout'],
  ['wrong asset', { asset: '/Game/Other' }, /asset mismatch/, 'receipt_mismatch'],
  ['native refusal', { status: 'unsupported', error: 'asset_not_loaded' }, /asset_not_loaded/, 'inspection_rejected'],
  ['stale nonce', { request_id: 'stale' }, /identity is invalid; result unknown/, 'timeout'],
]) test(name, async (t) => {
  const { project, mailbox } = await fixture(t);
  const pending = editorRequest(createRequest({ project, operation: 'inspect', loadIfNeeded: false, asset: '/Game/A', session: 'session-A' }));
  const rejected = assert.rejects(pending, (error) => {
    assert.match(error.message, pattern);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
  const request = await nextRequest(mailbox);
  await respond(mailbox, request, extra);
  await rejected;
});

test('busy editor receipts map to the editor_busy code for status and inspect', async (t) => {
  for (const operation of ['status', 'inspect']) {
    const { project, mailbox } = await fixture(t);
    const pending = editorRequest(createRequest({ project, operation, ...(operation === 'inspect' ? { asset: '/Game/A', loadIfNeeded: false } : {}) }));
    const rejected = assert.rejects(pending, (error) => {
      assert.equal(error.code, 'editor_busy');
      assert.equal(error.nativeError, 'busy');
      assert.equal(error.recovery.outcome, 'rejected');
      assert.equal(error.recovery.publication, 'published');
      assert.match(error.message, /Editor/);
      return true;
    });
    const request = await nextRequest(mailbox);
    await respond(mailbox, request, operation === 'status' ? { status: 'busy' } : { status: 'busy', error: 'busy' });
    await rejected;
  }
});

test('explicit false supports legacy native success', async (t) => {
  const { project, mailbox } = await fixture(t);
  const promise = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/A', loadIfNeeded: false }));
  const request = await nextRequest(mailbox);
  assert.equal(request.load_if_needed, false);
  await respond(mailbox, request, { capabilities: undefined, load_if_needed: undefined, was_loaded: undefined, loaded_by_request: undefined });
  assert.equal((await promise).report.status, 'ok');
});

test('simulated asset_not_loaded preserves the error without guessing an upgrade for either loading flag', async (t) => {
  for (const load of [false]) {
    const { project, mailbox } = await fixture(t);
    const promise = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/A', loadIfNeeded: load }));
    const rejected = assert.rejects(promise, (error) => {
      assert.match(error.message, /asset_not_loaded/);
      assert.equal(error.message.includes('asset_loading_disabled_pending_registry_synchronization'), false);
      assert.equal(error.message.includes('upgrade'), false);
      assert.equal(error.code, 'inspection_rejected');
      assert.equal(error.requestId, request.request_id);
      assert.equal(error.receiptPath, resolve(mailbox, 'receipts', `${request.request_id}.json`));
      return true;
    });
    const request = await nextRequest(mailbox);
    await respond(mailbox, request, { status: 'unsupported', error: 'asset_not_loaded', capabilities: undefined });
    await rejected;
    assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
  }
});

test('loading waits 120 seconds, status and loaded-only wait 15 seconds; timeout includes receipt path', async (t) => {
  for (const [operation, load, timeout] of [['inspect', false, 15000], ['inspect_niagara', false, 15000], ['status', true, 15000]]) {
    const { project, mailbox } = await fixture(t);
    let time = Date.now();
    const promise = editorRequest(createRequest({ project, operation, ...(operation !== 'status' ? { asset: '/Game/A' } : {}), loadIfNeeded: load }), { now: () => time });
    let settled = false;
    const rejected = assert.rejects(promise, (error) => {
      assert.match(error.message, /timed out.*not replayed.*may still complete.*receiptPath:/);
      assert.ok(error.message.includes(resolve(mailbox, 'receipts', `${request.request_id}.json`)));
      assert.equal(error.code, 'timeout');
      assert.equal(error.recovery.outcome, 'unknown');
      assert.equal(error.recovery.replayAllowed, false);
      return true;
    }).finally(() => { settled = true; });
    const request = await nextRequest(mailbox);
    time += timeout - 1000;
    await new Promise((done) => setTimeout(done, 150));
    assert.equal(settled, false);
    time += 2000;
    await rejected;
    assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
  }
});

test('small successful asset reports always summarize without leaking payloads', () => {
  const payload = 'SENTINEL_PAYLOAD';
  const report = { status: 'ok', asset_kind: 'blueprint', view: 'full', project: 'C:/Fixture/Test.uproject', asset: '/Game/BP_Test', generated_functions: [{ name: 'Example', payload }], contract_members: [{ name: 'Event', payload }], graphs: [{ payload }] };
  const text = summarize({ report, receiptPath: 'C:/Fixture/receipt.json', elapsedMs: 1 });
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
  assert.equal(summary.receiptPath, 'C:/Fixture/receipt.json');
  assert.equal(summary.asset_kind, 'blueprint');
  assert.deepEqual(summary.counts, { functions: 1, contract_members: 1 });
  assert.deepEqual(summary.field_directory, ['status', 'asset_kind', 'view', 'project', 'asset', 'generated_functions', 'contract_members', 'graphs']);
  assert.equal(text.includes(payload), false);
});

test('diagnostic reports preserve the receipt path for follow-up inspection', () => {
  for (const status of ['error', 'busy', 'unsupported', 'ready']) {
    const summary = JSON.parse(summarize({
      report: { status, error: 'asset_not_loaded', receiptPath: 'untrusted-report-path' },
      receiptPath: 'C:/Fixture/receipt.json', elapsedMs: 1,
    }));
    assert.equal(summary.receiptPath, 'C:/Fixture/receipt.json');
    assert.equal(summary.status, status);
    assert.equal(summary.error, 'asset_not_loaded');
  }
});

test('loading metadata survives bounded summary', () => {
  const report = { load_if_needed: false, was_loaded: true, loaded_by_request: false, graphs: ['x'.repeat(20000)] };
  const summary = JSON.parse(summarize({ report, receiptPath: 'C:/Fixture/receipt.json', elapsedMs: 1 }));
  assert.equal(summary.truncated, true);
  for (const key of ['load_if_needed', 'was_loaded', 'loaded_by_request']) assert.equal(summary[key], report[key]);
});

test('Niagara selectors are snapshotted into mailbox and echoed in full receipts', async (t) => {
  const { project, mailbox } = await fixture(t);
  const sections = ['graphs'];
  const paths = ['/Game/NS_Test.NS_Test:Emitter'];
  const request = createRequest({ project, operation: 'inspect_niagara', loadIfNeeded: false, asset: '/Game/NS_Test', session: 'session-A', sections, objectPaths: paths });
  sections.push('scripts'); paths.push('/Game/Changed.Changed');
  const promise = editorRequest(request);
  const published = await nextRequest(mailbox);
  assert.deepEqual(published.sections, ['graphs']);
  assert.deepEqual(published.object_paths, ['/Game/NS_Test.NS_Test:Emitter']);
  await respond(mailbox, published, { asset: '/Game/NS_Test', asset_kind: 'niagara_system', report_version: 'ue427-niagara-report-v2', build_id: BUILD_ID, capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'], view: 'full', complete_for_scope: false, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation'], load_if_needed: false, was_loaded: true, loaded_by_request: false, requested_sections: published.sections, requested_object_paths: published.object_paths, unmatched_object_paths: published.object_paths, niagara: { graphs: [] } });
  const result = await promise;
  assert.deepEqual(result.report.requested_sections, ['graphs']);
  assert.equal(result.report.complete_for_scope, false);
});

test('receipt reader preserves data beyond the former 4 MiB cap while model output stays concise', async (t) => {
  const { project, mailbox } = await fixture(t);
  const promise = editorRequest(createRequest({ project, operation: 'inspect', loadIfNeeded: false, asset: '/Game/Large' }));
  const request = await nextRequest(mailbox);
  const payload = '界'.repeat(2 * 1024 * 1024);
  const receiptPath = await respond(mailbox, request, { asset: '/Game/Large', graphs: [{ payload }] });
  const result = await promise;
  assert.equal(result.report.graphs[0].payload, payload);
  assert.equal(JSON.parse(await readFile(receiptPath, 'utf8')).graphs[0].payload, payload);
  const summary = summarize(result);
  assert.ok(Buffer.byteLength(summary) <= MAX_MODEL_BYTES);
  assert.equal(JSON.parse(summary).receiptPath, receiptPath);
});

test('oversized native error text is bounded while original code and receipt identity survive', async t => {
  const { project, mailbox } = await fixture(t);
  const nativeError = '错误'.repeat(10000);
  const pending = editorRequest(createRequest({ project, operation: 'inspect', asset: '/Game/A', loadIfNeeded: false }));
  const rejected = assert.rejects(pending, error => {
    assert.equal(error.code, 'inspection_rejected');
    assert.equal(error.nativeError, nativeError);
    assert.ok(Buffer.byteLength(error.message, 'utf8') <= 4096);
    assert.match(error.message, /message truncated/);
    assert.ok(error.requestId && error.receiptPath);
    assert.ok(error.message.includes(error.requestId));
    assert.ok(error.message.includes(error.receiptPath));
    assert.match(error.message, /publication: published; outcome: rejected/);
    assert.equal(error.recovery.outcome, 'rejected');
    return true;
  });
  const request = await nextRequest(mailbox);
  await respond(mailbox, request, { status: 'error', error: nativeError });
  await rejected;
  assert.deepEqual(await readdir(resolve(mailbox, 'requests')), [`${request.request_id}.json`]);
});

test('large and adversarial reports always produce bounded valid JSON summaries', () => {
  for (const report of [
    { generated_functions: new Array(5000).fill({ name: 'Example' }), node_count: 4 },
    { project: '界'.repeat(10000), scope: { names: ['x'.repeat(20000)] }, capabilities: ['z'.repeat(50000)], graphs: ['x'.repeat(50000)] },
  ]) {
    const text = summarize({ report, receiptPath: 'C:/Fixture/receipt.json', elapsedMs: 10 });
    assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
    const summary = JSON.parse(text);
    assert.equal(summary.truncated, true);
    assert.equal(summary.receiptPath, 'C:/Fixture/receipt.json');
  }
  const text = summarize({ report: { data: 'x'.repeat(20000) }, receiptPath: '界'.repeat(20000), elapsedMs: 0 });
  assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
  assert.equal(JSON.parse(text).receiptPathTruncated, true);
  const nearLimit = summarize({ report: { defaults: {}, data: {}, material: {}, niagara: {}, graphs: ['x'.repeat(20000)] }, receiptPath: 'a'.repeat(16330), elapsedMs: 0 });
  assert.ok(Buffer.byteLength(nearLimit) <= MAX_MODEL_BYTES);
  assert.equal(JSON.parse(nearLimit).receiptPathTruncated, true);
  for (const value of [null, {}, { report: [], receiptPath: 'a', elapsedMs: 0 }, { report: {}, receiptPath: 'a', elapsedMs: NaN }]) assert.throws(() => summarize(value), TypeError);
});

for (const reason of ['ops_generation_changed_while_queued', 'ops_module_unavailable', 'business_rule_failed']) {
  test(reason + ' preserves a completed no-modification failure', async t => {
    const { project, mailbox } = await fixture(t);
    const batch = { expectedDirty: false, operations: [{ opId: 'fn', op: 'add_function', name: 'Test' }] };
    const pending = editorRequest(createRequest({ project, operation: 'blueprint_batch', asset: '/Game/Test', session: 'session-A', batch }));
    const check = assert.rejects(pending, error => {
      assert.equal(error.recovery.mayHaveModifiedAsset, false);
      assert.equal(error.recovery.replayAllowed, false);
      assert.equal(!!error.rejectedBeforeExecution, reason.startsWith('ops_'));
      assert.equal(error.report.saved, false);
      assert.equal(error.report.possibly_modified, false);
      return true;
    });
    await respond(mailbox, await nextRequest(mailbox), { status: 'error', error: reason, possibly_modified: false, saved: false });
    await check;
  });
}

test('ops_reload binds one pre-recorded ID and keeps grant authority off the wire', async t => {
  const { project, mailbox } = await fixture(t);
  const requestId = '12345678-1234-4234-9234-123456789012';
  const transactionId = '22345678-1234-4234-9234-123456789012';
  const request = createRequest({ operation: 'ops_reload', project, session: 'session-A', transactionId,
    manifestSha256: 'a'.repeat(64), expectedRuntimeManifestSha256: '' });
  await assert.rejects(editorRequest(request, { requestId }), /requires a recorded/);
  let grants = 0, cleaned = 0;
  const pending = editorRequest(request, { requestId, beforeOpsReloadPublish: id => {
    assert.equal(id, requestId); grants++; return () => { cleaned++; };
  } });
  const body = await nextRequest(mailbox);
  assert.deepEqual(body, { project: project.replaceAll('\\', '/'), request_id: requestId, operation: 'ops_reload', session: 'session-A',
    schema: 'ue427-editor-request-v1', transaction_id: transactionId, manifest_sha256: request.manifestSha256, expected_runtime_manifest_sha256: '' });
  await respond(mailbox, body, { build_id: BUILD_ID, transaction_id: transactionId, capabilities: ['ops_pack_v1'],
    ops_pack: { epoch: 'a'.repeat(32), activeManifestSha256: request.manifestSha256, abiVersion: 'ue427-ops-abi-v1', bridgeBuildId: BUILD_ID,
      modules: { ActorOps: { generation: 1, dllSha256: 'b'.repeat(64) } } } });
  assert.equal((await pending).report.transaction_id, transactionId);
  assert.equal(grants, 1);
  assert.equal(cleaned, 1);
});
