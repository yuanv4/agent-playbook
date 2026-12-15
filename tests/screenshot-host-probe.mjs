import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mount, tool, ready, CAPABILITIES } from './support.mjs';

const [receiptPath, dshPackages] = process.argv.slice(2);
if (!receiptPath || !dshPackages) throw new Error('Usage: node tests/screenshot-host-probe.mjs <receipt.json> <dsh node_modules/@deepseek-ai>');
const load = path => import(pathToFileURL(join(dshPackages, path)).href);
const [{ Context }, { LocalAttachmentStore }, { projectImagesForTextModel }, { validateJsonSchemaValue }] = await Promise.all([
  load('cordis/lib/index.js'), load('dsh-attachment-local/lib/index.js'), load('dsh-llm/lib/index.js'), load('dsh-tools/lib/index.js'),
]);
const report = JSON.parse(await readFile(receiptPath, 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'dsh-screenshot-probe-'));
try {
  const store = new LocalAttachmentStore(new Context(), { dshHome: root });
  const mounted = mount('allowed-once', { editorRequest: async request => request.operation === 'status'
    ? { report: ready({ session: report.session, capabilities: [...CAPABILITIES, 'runtime_inspect_v1'] }) }
    : { report, receiptPath, elapsedMs: 1 } });
  mounted._ctx.get = name => name === 'attachments' ? store : undefined;
  const definition = tool(mounted, 'ue427_inspect_runtime');
  const args = { project: report.project, session: report.session, action: 'screenshot', output_path: report.output_path };
  const value = await definition.execute(args, { agent: { session: {} } });
  const detached = JSON.parse(JSON.stringify(value));
  assert.deepEqual(validateJsonSchemaValue(definition.output.schema, detached), []);
  const content = definition.output.render(args, detached);
  assert.equal(content[1]?.type, 'image', value.imageError);
  const image = await store.readImage(content[1].attachment);
  assert.equal(image.ref.width, report.width);
  assert.equal(image.ref.height, report.height);
  const vision = await store.readImageRequest(content[1].attachment, { width: image.ref.width, height: image.ref.height, maxBytes: 8 * 1024 * 1024 });
  assert.equal(vision.attachment.attachmentId, image.ref.attachmentId);
  assert.ok(vision.data.byteLength > 0);
  const projected = projectImagesForTextModel([{ role: 'tool', content }]);
  assert.match(projected[0].content[1].text, /attachment sha256:/);
  console.log('registered', image.ref.attachmentId, image.ref.width, image.ref.height);
  console.log('consumer', projected[0].content[1].text);
  mounted._ctx.get = () => undefined;
  const fallback = await definition.execute(args, { agent: { session: {} } });
  assert.deepEqual(validateJsonSchemaValue(definition.output.schema, fallback), []);
  assert.match(fallback.imageError, /attachment service is unavailable/);
  assert.equal(definition.output.render(args, fallback).length, 1);
  console.log('schema, vision request, and missing-service fallback passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
