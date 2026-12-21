import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { inventoryAssets } from '../../tools/ue427/src/asset-inventory.mjs';
import { createUE427Service, renderToolResult, toolDefinitions } from '../../tools/ue427/src/core/index.js';

const forbidden = () => assert.fail('offline inventory must not authorize or contact the Editor');

test('public inventory export, core and renderer stay offline', async () => {
  const project = path.resolve('Inventory.uproject');
  const args = { project, roots: [{ directory: path.resolve('Content'), mountPath: '/Game' }] };
  const listDirectory = async () => ({ entries: [{ name: 'A.uasset', type: 'file' }], skipped: {} });
  const core = createUE427Service({ editorRequest: forbidden, manageBridge: forbidden,
    policy: { authorize: forbidden, assertWritable: forbidden }, listDirectory });
  const result = await core.execute('ue427_asset_inventory', args);
  assert.deepEqual(result, await inventoryAssets(args, { listDirectory }));
  assert.deepEqual(JSON.parse(renderToolResult('ue427_asset_inventory', args, result)[0].text), result);
  assert.equal(toolDefinitions.find(def => def.name === 'ue427_search').effect, 'read');
  assert.equal(result.entries[0].packagePath, '/Game/A');
});
