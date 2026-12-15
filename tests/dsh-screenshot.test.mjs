import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mount, tool, project, ready, CAPABILITIES } from './support.mjs';

const editorRequest = report => async request => request.operation === 'status'
  ? { report: ready({ capabilities: [...CAPABILITIES, 'runtime_inspect_v1'] }) }
  : { report, receiptPath: 'receipt.json', elapsedMs: 1 };

test('DSH screenshot returns a registered image and preserves its receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ue427-shot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output_path = join(dir, 'shot.png');
  const data = Buffer.from('screenshot bytes');
  await writeFile(output_path, data);
  const report = { status: 'ok', output_path };
  const mounted = mount('allowed-once', { editorRequest: editorRequest(report) });
  const attachment = { attachmentId: 'sha256:12345678', mediaType: 'image/png', bytes: data.length, width: 1, height: 1 };
  mounted._ctx.get = name => name === 'attachments' ? { saveImage: async input => {
    assert.deepEqual(input.data, data);
    assert.equal(input.mediaType, 'image/png');
    return attachment;
  } } : undefined;
  const def = tool(mounted, 'ue427_inspect_runtime');
  const args = { project, session: 's', action: 'screenshot', output_path };
  const value = await def.execute(args, { agent: { session: {} } });
  const content = def.output.render(args, JSON.parse(JSON.stringify(value)));
  assert.deepEqual(JSON.parse(content[0].text).report, report);
  assert.deepEqual(content[1], { type: 'image', attachment });
});

test('DSH screenshot without attachment service returns the receipt as text', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ue427-shot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output_path = join(dir, 'shot.png');
  await writeFile(output_path, 'screenshot bytes');
  const mounted = mount('allowed-once', { editorRequest: editorRequest({ status: 'ok', output_path }) });
  const def = tool(mounted, 'ue427_inspect_runtime');
  const args = { project, session: 's', action: 'screenshot', output_path };
  const value = await def.execute(args, { agent: { session: {} } });
  const content = def.output.render(args, value);
  assert.equal(content.length, 1);
  assert.equal(JSON.parse(content[0].text).report.output_path, output_path);
  assert.match(JSON.parse(content[0].text).imageError, /attachment service is unavailable/);
});

test('missing screenshot and attachment errors preserve receipt and explain missing image', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ue427-shot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output_path = join(dir, 'shot.png');
  const report = { status: 'ok', output_path };
  const mounted = mount('allowed-once', { editorRequest: editorRequest(report) });
  mounted._ctx.get = () => ({ saveImage: async () => { throw new Error('store failed'); } });
  const def = tool(mounted, 'ue427_inspect_runtime');
  const args = { project, session: 's', action: 'screenshot', output_path };
  const run = async () => def.output.render(args, await def.execute(args, { agent: { session: {} } }));
  let content = await run();
  assert.equal(content.length, 1);
  assert.match(JSON.parse(content[0].text).imageError, /unavailable/);
  await writeFile(output_path, 'screenshot bytes');
  content = await run();
  assert.equal(content.length, 1);
  assert.deepEqual(JSON.parse(content[0].text).report, report);
  assert.match(JSON.parse(content[0].text).imageError, /store failed/);
  const failed = mount('allowed-once', { editorRequest: editorRequest({ status: 'error', output_path }) });
  const failedDef = tool(failed, 'ue427_inspect_runtime');
  const failedContent = failedDef.output.render(args, await failedDef.execute(args, { agent: { session: {} } }));
  assert.equal(failedContent.length, 1);
  assert.equal(JSON.parse(failedContent[0].text).report.status, 'error');
});
