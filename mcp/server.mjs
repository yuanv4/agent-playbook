import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import Ajv from 'ajv/dist/2019.js';
import { stat } from 'node:fs/promises';
import { isStrictAbsolute, localPath } from './ue427/files.mjs';
import { callTool, toolDefinitions } from './ue427/run.mjs';
import { batchSchemas } from '../src/edit-catalog.mjs';
import manifest from './package.json' with { type: 'json' };

const { UE427_ROOT, UE427_IPC, UE427_MANIFEST, UE427_ARTIFACT_ROOT } = process.env;
let engineRoot;
if (UE427_ROOT !== undefined && UE427_ROOT !== '') {
  if (!isStrictAbsolute(UE427_ROOT)) {
    throw new Error('Set UE427_ROOT to an absolute local UE4.27 engine directory');
  }
  const checkedEngine = await localPath(UE427_ROOT);
  if (!(await stat(checkedEngine)).isDirectory()) {
    throw new Error('Set UE427_ROOT to an absolute local UE4.27 engine directory');
  }
  // Keep the raw validated path so runtime symlink/junction swaps are caught on subsequent calls.
  engineRoot = UE427_ROOT;
}
const server = new Server({ name: 'ue427', version: manifest.version }, { capabilities: { tools: {} } });
const tools = toolDefinitions.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters }));
const ajv = new Ajv({ strict: false, ownProperties: true, discriminator: true });
const validators = new Map(tools.map(tool => [tool.name, ajv.compile(tool.inputSchema)]));

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal, requestId }) => {
  const validate = validators.get(params.name);
  const args = params.arguments ?? {};
  const result = (text, isError) => ({ content: [{ type: 'text', text }], isError });
  if (!validate) return result('Unknown UE4.27 tool', true);
  if (Buffer.byteLength(JSON.stringify(args)) > 1048576) return result('Tool input exceeds 1 MiB', true);
  if (!validate(args)) return result(ajv.errorsText(validate.errors?.slice(0, 4)), true);
  const edit = params.name === 'ue427_edit' ? args : params.name === 'ue427_read' && args.action === 'validate_edit' ? args.edit : undefined;
  // Keep full nested validation, compiling only the requested batch on first use (Ajv caches by schema).
  if (edit?.batch && typeof edit.action === 'string' && Object.hasOwn(batchSchemas, edit.action)) {
    const validateBatch = ajv.compile(batchSchemas[edit.action]);
    if (!validateBatch(edit.batch)) return result(`Invalid ${edit.action}. ${ajv.errorsText(validateBatch.errors?.slice(0, 4))}. Use ue427_read with action=discover and editAction=${edit.action}.`, true);
  }
  const { json, category } = await callTool(params.name, args, {
    engineRoot, signal, ipc: UE427_IPC === '1', manifest: UE427_MANIFEST, artifactRoot: UE427_ARTIFACT_ROOT,
    async confirm(scope, stepSignal) {
      if (!server.getClientCapabilities()?.elicitation?.form) return false;
      const display = JSON.stringify(scope).replace(/[\p{Cf}\u007f-\u009f\u2028\u2029]/gu, char =>
        char.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
      const answer = await server.elicitInput({
        mode: 'form', message: `Approve this UE4.27 step only? ${display}`,
        requestedSchema: { type: 'object', properties: { approve: { type: 'boolean', title: 'Approve this step', default: false } }, required: ['approve'] },
      }, { signal: stepSignal, relatedRequestId: requestId });
      return answer.action === 'accept' && answer.content?.approve === true;
    },
  });
  return result(json, category !== 'ok');
});

process.stdin.once('end', () => server.close());
await server.connect(new StdioServerTransport());
