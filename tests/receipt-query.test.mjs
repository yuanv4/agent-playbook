import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { queryReceipt, RECEIPT_QUERY_LIMITS } from '../src/receipt-query.mjs';
import { createUE427Service, renderToolResult, toolDefinitions } from '../adapters/dsh/core.js';
import { apply } from '../adapters/dsh/dsh.js';
import { dataAsset, full } from './fixtures/receipts.mjs';

const args = { domain: 'data', project: dataAsset.project, asset: dataAsset.asset, session: dataAsset.session, build: dataAsset.build_id, requestId: dataAsset.request_id, receiptPath: path.resolve('data-receipt.json'), propertyName: 'Speed' };
const readArgs = { content: 'data.asset', fields: ['Speed'], source: { receiptPath: args.receiptPath, project: args.project, asset: args.asset, session: args.session, build: args.build, requestId: args.requestId, operation: 'inspect', view: 'data', selection: { propertyNames: ['Speed'] } } };
const forbidden = () => { throw new Error('unexpected live access'); };
const service = readReceipt => createUE427Service({ editorRequest: forbidden, manageBridge: forbidden, policy: { authorize: forbidden, assertWritable: forbidden }, readReceipt });

test('public dispatcher and tool expose graph and data without live access', async () => {
  let reads = 0;
  const result = await service((file, options) => {
    reads++;
    assert.equal(file, args.receiptPath);
    assert.equal(options.maxInputBytes, RECEIPT_QUERY_LIMITS.maxInputBytes);
    return JSON.stringify({ ...dataAsset, load_if_needed: false });
  }).execute('ue427_read', readArgs);
  assert.equal(reads, 1);
  assert.equal(result.facts['data.asset'].properties[0].value, 1.5);
  assert.deepEqual(JSON.parse(renderToolResult('ue427_read', readArgs, result)[0].text), JSON.parse(JSON.stringify(result)));
  assert.equal(toolDefinitions.find(definition => definition.name === 'ue427_read').effect, 'read');
  const report = { ...structuredClone(full), graphs: [{ path: '/G', guid: '1'.repeat(32), nodes: [] }], graph_count: 1, node_count: 0, pin_count: 0 };
  const graphArgs = { domain: 'graph', project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id, receiptPath: args.receiptPath, graphPath: '/G' };
  assert.equal(queryReceipt(graphArgs, JSON.stringify(report)).status, 'found');
});

test('invalid arguments and pre-aborted signals never read; cancellation after read never returns facts', async () => {
  const core = service(forbidden);
  await assert.rejects(core.execute('ue427_read', { ...readArgs, graphPath: '/G' }), /argument/);
  await assert.rejects(core.execute('ue427_read', { ...readArgs, maxOutputBytes: 100 }), /maxOutputBytes/);
  const before = new AbortController(); before.abort();
  await assert.rejects(core.execute('ue427_read', readArgs, { signal: before.signal }), { name: 'AbortError' });
  const after = new AbortController();
  await assert.rejects(service(() => { after.abort(); return JSON.stringify({ ...dataAsset, load_if_needed: false }); }).execute('ue427_read', readArgs, { signal: after.signal }), { name: 'AbortError' });
});

test('arguments are detached before the asynchronous receipt read', async () => {
  const input = structuredClone(readArgs);
  const result = await service(async () => { input.fields[0] = 'Wrong'; input.source.requestId = 'wrong'; return JSON.stringify({ ...dataAsset, load_if_needed: false }); }).execute('ue427_read', input);
  assert.equal(result.content, 'data.asset');
  assert.equal(result.facts['data.asset'].properties[0].name, 'Speed');
});

test('registered adapter uses host path resolution and streaming, preserving host denials', async () => {
  const definitions = [], calls = [];
  const ctx = { effect: fn => fn(), tools: { register: definition => definitions.push(definition) }, approval: { request: forbidden },
    workingDirectory: { ensure: async agent => { calls.push('cwd'); return agent.session.cwd; } },
    fs: { resolve: async (file, options) => { calls.push('resolve'); assert.equal(options.cwd, '/fixture'); return { path: file }; },
      streamText: async function* () { calls.push('stream'); const text = JSON.stringify({ ...dataAsset, load_if_needed: false }); yield text.slice(0, 20); yield text.slice(20); } } };
  apply(ctx, undefined, { editorRequest: forbidden, manageBridge: forbidden });
  const tool = definitions.find(definition => definition.name === 'ue427_read');
  const exec = { agent: { session: { cwd: '/fixture' } } };
  assert.equal((await tool.execute(readArgs, exec)).facts['data.asset'].properties[0].value, 1.5);
  assert.deepEqual(calls, ['cwd', 'resolve', 'stream']);
  ctx.fs.resolve = () => { throw Object.assign(new Error('denied'), { code: 'FS_PERMISSION_DENIED' }); };
  assert.equal((await tool.execute(readArgs, exec)).error.code, 'FS_PERMISSION_DENIED');
  ctx.fs.resolve = async file => ({ path: file });
  ctx.fs.streamText = async function* () { yield 'x'.repeat(RECEIPT_QUERY_LIMITS.maxInputBytes); yield '字'; };
  assert.match((await tool.execute(readArgs, exec)).error.message, /input byte budget/);
});
