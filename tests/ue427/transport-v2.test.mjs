import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { statusRequest } from '../../tools/ue427/src/request.mjs';

const token = 'a'.repeat(64), session = 'fixture-session';
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function fixture(t, port) {
  const root = await mkdtemp(resolve(tmpdir(), 'ue427-v2-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(root, 'Fixture.uproject').replace(/\\/g, '/'), dir = resolve(root, 'Saved', 'UE427EditorBridge');
  await mkdir(resolve(dir, 'requests'), { recursive: true });
  await writeFile(resolve(dir, 'endpoint.json'), JSON.stringify({ schema: 'ue427.endpoint.v2', project, session, pid: process.pid, http_url: 'http://127.0.0.1:' + port, ws_url: 'ws://127.0.0.1:' + port, token }));
  return { root, project, dir };
}
async function requestFile(dir) {
  for (let i = 0; i < 300; i++) {
    const name = (await readdir(resolve(dir, 'requests'))).find(value => value.endsWith('.json'));
    if (name) return { name, envelope: JSON.parse(await readFile(resolve(dir, 'requests', name), 'utf8')) };
    await sleep(5);
  }
  throw new Error('request was not published');
}
function snapshot(request, state, extra = {}) { return { schema: 'ue427.execution.v2', project: request.project, session: request.session, request_id: request.request_id, state, ...extra }; }

test('mailbox rejection is acknowledged for this submission without a lookup or replay', async t => {
  const { project, dir } = await fixture(t, 1);
  const pending = editorRequest(statusRequest(project)); const rejection = assert.rejects(pending, error => {
    assert.equal(error.code, 'inspection_rejected'); assert.equal(error.nativeError, 'request_id_conflict'); assert.equal(error.recovery.outcome, 'rejected'); assert.ok(!error.message.includes(token)); return true;
  });
  const { name, envelope } = await requestFile(dir); assert.equal(envelope.token, token);
  const output = resolve(dir, 'submission-results', envelope.submission_id + '.json');
  await writeFile(output, JSON.stringify(snapshot(envelope.request, 'rejected', { error: 'request_id_conflict' })));
  await rejection;
  assert.deepEqual(await readdir(resolve(dir, 'requests')), [name]);
  assert.deepEqual(await readdir(resolve(dir, 'submission-results')), []);
  await assert.rejects(readdir(resolve(dir, 'lookups')), { code: 'ENOENT' });
});

test('invalid mailbox acknowledgement cannot turn an older receipt into success', async t => {
  const { project, dir } = await fixture(t, 1);
  const pending = editorRequest(statusRequest(project)); const rejection = assert.rejects(pending, error => error.code === 'timeout' && error.recovery.publication === 'uncertain' && /unknown/.test(error.message));
  const { envelope } = await requestFile(dir);
  await writeFile(resolve(dir, 'submission-results', envelope.submission_id + '.json'), JSON.stringify(snapshot(envelope.request, 'completed', { receipt: { schema: 'ue427-editor-receipt-v1', project: 'different', session, request_id: envelope.request.request_id, status: 'ready' } })));
  await rejection; await assert.rejects(readdir(resolve(dir, 'lookups')), { code: 'ENOENT' });
});

test('pending snapshots poll promptly, back off and never resubmit', async t => {
  const requests = [];
  const states = ['accepted', 'running', 'running', 'running', 'running', 'completed'];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const value = JSON.parse(Buffer.concat(chunks));
    const body = value.request ?? value;
    const state = states[requests.length];
    requests.push({ url: req.url, id: body.request_id });
    const receipt = { schema: 'ue427-editor-receipt-v1', project: body.project, session, request_id: body.request_id, status: 'ready' };
    res.end(JSON.stringify(snapshot(body, state, state === 'completed' ? { receipt } : {})));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  const { project } = await fixture(t, server.address().port);
  const timer = t.mock.method(globalThis, 'setTimeout');
  const result = await editorRequest(statusRequest(project));
  assert.equal(result.report.status, 'ready');
  assert.deepEqual(requests.map(r => r.url), ['/request', ...Array(5).fill('/lookup')]);
  assert.ok(requests.every(r => r.id === result.report.request_id));
  assert.deepEqual(timer.mock.calls.map(c => c.arguments[1]), [16, 32, 64, 100, 100]);
});

test('connection loss after publication uses lookup without another submit', async t => {
  let submitted, submits = 0, lookups = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk); const value = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/request') { submits++; submitted = value.request; req.socket.destroy(); return; }
    lookups++; const receipt = { schema: 'ue427-editor-receipt-v1', project: submitted.project, session: submitted.session, request_id: submitted.request_id, status: 'ready' };
    const text = JSON.stringify(snapshot(submitted, 'completed', { receipt })); res.writeHead(200, { 'content-length': Buffer.byteLength(text) }); res.end(text);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  const { project, dir } = await fixture(t, server.address().port);
  const result = await editorRequest(statusRequest(project)); assert.equal(result.report.status, 'ready'); assert.equal(submits, 1); assert.ok(lookups >= 1);
  assert.deepEqual(await readdir(resolve(dir, 'requests')), []);
});
