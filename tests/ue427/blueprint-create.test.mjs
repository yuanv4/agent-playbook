import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';

const args = project => ({ action: 'create_blueprint', project, session: 'session-A', asset: '/Game/NewBP', parentClass: '/Script/Engine.Actor' });

test('creation approval includes loading and full compilation and denial stops publication', async () => {
  let approvals = 0, requests = 0;
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: context => { approvals++; assert.match(context.reason, /PostLoad/); assert.match(context.reason, /full compile/); assert.match(context.reason, /Undo does not guarantee/); return false; } }, editorRequest: () => { requests++; throw Error('unexpected publication'); } });
  await assert.rejects(service.execute('ue427_edit', args(resolve('test.uproject'))));
  assert.equal(approvals, 1); assert.equal(requests, 0);
});

for (const submitRejected of [false, true]) test('creation distinguishes lookup rejection from submit rejection ' + submitRejected, async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-create-recovery-')); t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(root, 'Fixture.uproject'), mailbox = await installTransport(t, project);
  let submitted, submissions = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk); const input = JSON.parse(Buffer.concat(chunks));
    const body = req.url === '/request' ? input.request : input;
    if (req.url === '/request') { submitted = body; submissions++; }
    res.end(JSON.stringify({ schema: 'ue427.execution.v2', project: body.project, session: body.session, request_id: body.request_id, state: req.url === '/request' && !submitRejected ? 'accepted' : 'rejected', error: 'unauthorized' }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  const path = resolve(mailbox, 'endpoint.json'), endpoint = JSON.parse(await readFile(path, 'utf8'));
  endpoint.http_url = 'http://127.0.0.1:' + server.address().port; endpoint.ws_url = 'ws://127.0.0.1:' + server.address().port; await writeFile(path, JSON.stringify(endpoint));
  await assert.rejects(editorRequest(publicRequest('ue427_edit', args(project))), error => {
    assert.equal(error.recovery.outcome, submitRejected ? 'rejected' : 'unknown');
    assert.equal(error.recovery.mayHaveModifiedAsset, !submitRejected); assert.equal(error.recovery.replayAllowed, false); assert.equal(error.requestId, submitted.request_id); return true;
  });
  assert.equal(submissions, 1); assert.equal(submitted.operation, 'create_blueprint'); assert.equal(submitted.parent_class, '/Script/Engine.Actor');
});

test('WidgetBlueprint creation requires its verified parent before publication', () => {
  const project = resolve('test.uproject');
  const widget = publicRequest('ue427_edit', { ...args(project), kind: 'widget_blueprint', parentClass: '/Script/UMG.UserWidget' });
  assert.equal(widget.kind, 'widget_blueprint');
  assert.throws(() => publicRequest('ue427_edit', { ...args(project), kind: 'widget_blueprint' }));
  assert.throws(() => publicRequest('ue427_edit', { ...args(project), parentClass: '/Script/UMG.UserWidget' }));
  assert.throws(() => publicRequest('ue427_edit', { ...args(project), kind: 'other' }));
});
