import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { confirmStep } from '../../tools/ue427/mcp/ue427/confirmation.mjs';

const sdk = createRequire(new URL('../../tools/ue427/mcp/package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { Server } = sdk('@modelcontextprotocol/sdk/server/index.js');
const { InMemoryTransport } = sdk('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolRequestSchema, ElicitRequestSchema } = sdk('@modelcontextprotocol/sdk/types.js');

const scope = { phase: 'query.native', project: 'C:/项目/测试.uproject', session: 'test', recipeId: 'widget.tree',
  image: 'C:/候选/模块.dll', target: '/Game/W\n\u202eFake', sha256: 'a'.repeat(64), manifestSha256: 'b'.repeat(64), staging: true };

async function dialog(t, elicitation, respond, fallback, prompt = scope) {
  const capabilities = elicitation ? { elicitation } : {};
  const client = new Client({ name: 'test-host', version: '1' }, { capabilities });
  const server = new Server({ name: 'test-server', version: '1' }, { capabilities: { tools: {} } });
  t.after(async () => { await client.close(); await server.close(); });
  if (respond) client.setRequestHandler(ElicitRequestSchema, ({ params }) => respond(params));
  server.setRequestHandler(CallToolRequestSchema, async (_, { signal, requestId }) => {
    const allowed = await confirmStep(server, prompt, signal, requestId, fallback);
    return { content: [{ type: 'text', text: String(allowed) }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return (await client.callTool({ name: 'test', arguments: {} })).content[0].text;
}

test('SDK form and legacy elicitation clients each receive one native query consent form', async t => {
  for (const mode of [{ form: {} }, {}]) {
    const forms = [];
    const result = await dialog(t, mode, params => {
      forms.push(params);
      return { action: 'accept', content: { approve: true } };
    }, assert.fail);
    assert.equal(result, 'true');
    assert.equal(forms.length, 1);
    const [{ message, requestedSchema }] = forms;
    assert.equal(requestedSchema.properties.approve.default, false);
    assert.deepEqual(requestedSchema.required, ['approve']);
    for (const value of [scope.project, scope.recipeId, scope.image, scope.sha256, scope.manifestSha256, '\\n\\u202e']) assert.ok(message.includes(value));
    assert.ok(!message.includes('\u202e'));
  }
});

test('a negative or cancelled client decision never starts a second dialog', async t => {
  for (const answer of [{ action: 'cancel' }, { action: 'decline' }, { action: 'accept', content: { approve: false } }]) {
    let calls = 0;
    assert.equal(await dialog(t, { form: {} }, () => { calls++; return answer; }, assert.fail), 'false');
    assert.equal(calls, 1);
  }
});

test('without a form, only native queries can opt into a separate dialog', async t => {
  for (const mode of [undefined, { url: {} }]) {
    await assert.rejects(dialog(t, mode), /UE427_QUERY_DIALOG=windows/);
    let calls = 0;
    assert.equal(await dialog(t, mode, undefined, message => {
      calls++;
      assert.ok(message.includes(scope.image));
      return true;
    }), 'true');
    assert.equal(calls, 1);
    assert.equal(await dialog(t, mode, undefined, () => false), 'false');
    assert.equal(await dialog(t, mode, undefined, assert.fail, { phase: 'edit.batch' }), 'false');
  }
});
