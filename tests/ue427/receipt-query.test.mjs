import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { queryReceipt, RECEIPT_QUERY_LIMITS } from '../../tools/ue427/src/receipt-query.mjs';
import { createUE427Service, renderToolResult, toolDefinitions } from '../../tools/ue427/src/core/index.js';
import { dataAsset, full } from '../fixtures/receipts.mjs';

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

test('offline receipt read preserves host denial codes and input byte budget errors', async () => {
  const denied = service(() => { throw Object.assign(new Error('denied'), { code: 'FS_PERMISSION_DENIED' }); });
  assert.equal((await denied.execute('ue427_read', readArgs)).error.code, 'FS_PERMISSION_DENIED');
  const oversized = service(() => { throw new RangeError('input byte budget exceeded'); });
  assert.match((await oversized.execute('ue427_read', readArgs)).error.message, /input byte budget/);
});
