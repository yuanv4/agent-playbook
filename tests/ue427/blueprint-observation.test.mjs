import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWidgetTree } from '../../tools/ue427/src/reading/recipes/offline/widget-tree-index.mjs';
import { indexBlueprintVariables } from '../../tools/ue427/src/reading/recipes/offline/blueprint-variable-index.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const consumers = [
  { name: 'widget tree', index: indexWidgetTree, budgets: { maxWidgets: 20, maxEdges: 20 } },
  { name: 'Blueprint variables', index: indexBlueprintVariables, budgets: { maxVariables: 20, maxNodes: 20 }, asset: full.asset },
];
const inputFor = consumer => ({
  project: full.project, session: full.session, build: BUILD_ID,
  ...(consumer.asset === undefined ? {} : { asset: consumer.asset }),
  receipt: JSON.stringify(full), maxInputBytes: 100000, ...consumer.budgets,
});

for (const consumer of consumers) {
  test(`${consumer.name} retains receipt provenance and exact UTF-8 accounting`, () => {
    const input = inputFor(consumer);
    const output = consumer.index(input);
    assert.equal(output.project, full.project);
    assert.equal(output.session, full.session);
    assert.equal(output.build, BUILD_ID);
    assert.equal(output.asset, full.asset);
    assert.equal(output.input_bytes, Buffer.byteLength(input.receipt, 'utf8'));
    assert.throws(() => consumer.index({ ...input, maxInputBytes: output.input_bytes - 1 }), RangeError);
    assert.deepEqual(consumer.index({ ...input, maxInputBytes: output.input_bytes }), output);
  });

  test(`${consumer.name} rejects mismatched or incomplete full receipt envelopes`, () => {
    for (const [key, value] of Object.entries({
      project: 'C:/Other/Other.uproject', session: 'other-session', build_id: 'other-build',
      status: 'error', view: 'functions', report_version: 'other-report', scope: 'other-scope',
      capabilities: null, request_id: '', complete_for_scope: undefined,
    })) {
      const input = inputFor(consumer);
      input.receipt = JSON.stringify({ ...full, [key]: value });
      assert.throws(() => consumer.index(input), TypeError, key);
    }
    const withoutVersion = structuredClone(full);
    delete withoutVersion.report_version;
    assert.throws(() => consumer.index({ ...inputFor(consumer), receipt: JSON.stringify(withoutVersion) }), TypeError);
  });

  test(`${consumer.name} reads each caller option once`, () => {
    const values = inputFor(consumer);
    const input = {};
    const reads = new Map();
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(input, key, { enumerable: true, get() {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        return value;
      } });
    }
    assert.deepEqual(consumer.index(input), consumer.index(values));
    for (const key of Object.keys(values)) assert.equal(reads.get(key), 1, key);
  });

  test(`${consumer.name} rejects invalid identity before an exhausted byte budget`, () => {
    assert.throws(() => consumer.index({ ...inputFor(consumer), project: '', maxInputBytes: 0 }), TypeError);
    assert.throws(() => consumer.index({ ...inputFor(consumer), maxInputBytes: 0 }), RangeError);
  });
}

test('variable observations require the explicit asset expectation before budget checks', () => {
  const input = inputFor(consumers[1]);
  for (const asset of [undefined, null, '']) {
    assert.throws(() => indexBlueprintVariables({ ...input, asset, maxInputBytes: 0 }), TypeError);
  }
  assert.throws(() => indexBlueprintVariables({ ...input, asset: '/Game/Other.Other' }), TypeError);
  const otherReceipt = JSON.stringify({ ...full, asset: '/Game/Other.Other' });
  assert.throws(() => indexBlueprintVariables({ ...input, receipt: otherReceipt }), TypeError);
});
