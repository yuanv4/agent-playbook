import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inventoryAssets } from '../src/asset-inventory.mjs';
import { createUE427Service, renderToolResult, toolDefinitions } from '../adapters/dsh/core.js';
import { apply } from '../adapters/dsh/dsh.js';
import { createInventoryDirectoryReader } from '../adapters/dsh/dsh-inventory.mjs';
import { dataAsset } from './fixtures/receipts.mjs';

const forbidden = () => assert.fail('offline inventory must not authorize or contact the Editor');
const installation = process.env.DSH_INSTALL_DIR;

function registered(fs, cwd) {
  const definitions = [];
  apply({ fs, effect: fn => fn(), tools: { register: definition => definitions.push(definition) },
    approval: { request: forbidden }, permissionPresets: { current: () => 'read-only' },
    workingDirectory: { ensure: async () => cwd },
  }, undefined, { editorRequest: forbidden, manageBridge: forbidden });
  return definitions.find(definition => definition.name === 'ue427_search');
}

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

test('inventory probes a bounded batch, respects containment and drains errors in listing order', async () => {
  const directory = path.resolve('Content');
  const names = Array.from({ length: 25 }, (_, i) => `Asset_${i}.uasset`);
  let active = 0, peak = 0;
  const visited = [];
  const fs = {
    resolve: async targetKey => ({ targetKey }),
    contains: (_, target) => target.targetKey !== names[4],
    listDir: async () => names.map(name => ({ name, target: { targetKey: name }, type: 'file' })),
    async lstat(file) {
      if (file === directory) return { type: 'directory' };
      const name = path.basename(file);
      visited.push(name);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return { type: name === names[2] ? 'symlink' : name === names[3] ? 'directory' : 'file' };
    },
  };
  const list = () => createInventoryDirectoryReader({ fs })(directory, { rootPath: directory });
  const result = await list();
  assert.ok(peak > 1 && peak <= 8);
  assert.equal(visited.includes(names[4]), false);
  assert.deepEqual(result.skipped, { outsideRoot: 1, reparse: 1, aliases: 0 });
  assert.deepEqual(result.entries.map(e => e.name), names.filter((_, i) => i !== 2 && i !== 4));
  assert.equal(result.entries.find(e => e.name === names[3]).type, 'other');
  const probe = fs.lstat;
  visited.length = 0;
  fs.lstat = async file => {
    if (path.basename(file) === names[1]) throw new Error('second');
    const info = await probe(file);
    if (path.basename(file) === names[0]) throw new Error('first');
    return info;
  };
  await assert.rejects(list(), /first/);
  assert.equal(active, 0);
  assert.ok(visited.length < 8);
});

test('installed filesystem inventory scans temporary candidates and streams only supplied receipts', { skip: !installation }, async t => {
  const requireInstalled = createRequire(path.join(installation, 'package.json'));
  const { Context } = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/cordis')));
  const { LocalFileSystem } = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/dsh-fs-local')));
  const root = await mkdtemp(path.join(tmpdir(), 'ue427-inventory-host-'));
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  const context = new Context();
  const local = new LocalFileSystem(context, { cwd: root, diffBasisMaxBytes: 1024 * 1024 });
  try {
    const content = path.join(root, 'Content');
    const outside = path.join(root, 'Outside');
    await mkdir(path.join(content, 'UI'), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(content, 'UI', 'A.uasset'), Buffer.from([0, 255, 1]));
    await writeFile(path.join(content, '配置.umap'), Buffer.from([0, 255, 2]));
    await writeFile(path.join(content, 'ignored.txt'), 'not an asset');
    await writeFile(path.join(outside, 'Hidden.uasset'), Buffer.from([0, 255]));
    const project = path.join(root, 'Fixture.uproject');
    const receipt = { ...structuredClone(dataAsset), project, asset: '/Game/UI/A.A' };
    const receiptPath = path.join(root, 'receipt.json');
    await writeFile(receiptPath, JSON.stringify(receipt));
    const streams = [];
    const fs = {
      resolve: local.resolve.bind(local), contains: local.contains.bind(local),
      lstat: local.lstat.bind(local), listDir: local.listDir.bind(local),
      async *streamText(target, signal) {
        streams.push(local.processPath(target));
        for await (const chunk of await local.streamText(target, signal)) yield chunk;
      },
    };
    const args = { project, roots: [{ directory: content, mountPath: '/Game' }], receipts: [{ receiptPath,
      asset: receipt.asset, session: receipt.session, build: receipt.build_id, requestId: receipt.request_id, view: 'data' }] };
    const exec = { agent: { session: {} }, signal: new AbortController().signal };
    const tool = registered(fs, root);
    const result = await tool.execute({ action: 'inventory', ...args }, exec);
    assert.deepEqual(result.entries.map(entry => entry.packagePath).sort(), ['/Game/UI/A', '/Game/配置'].sort());
    assert.equal(result.entries.find(entry => entry.packagePath === '/Game/UI/A').readByView.length, 1);
    assert.equal(result.coverage.complete, false);
    assert.ok(result.entries.every(entry => entry.current === 'unknown'));
    assert.deepEqual(streams, [receiptPath]);
    assert.deepEqual(await tool.execute({ action: 'inventory', ...args }, exec), result);

    await t.test('known junctions and concealed directory aliases cannot escape or recurse', async sub => {
      try {
        await symlink(outside, path.join(content, 'External'), process.platform === 'win32' ? 'junction' : 'dir');
        await symlink(content, path.join(content, 'Loop'), process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { sub.skip(`link creation unavailable: ${error.code}`); return; }
        throw error;
      }
      const regular = await tool.execute({ action: 'inventory', ...args, receipts: [] }, exec);
      assert.equal(regular.entries.length, 2);
      assert.equal(regular.scope.roots[0].access, 'unknown');
      const hiddenLinks = { ...fs, async lstat(...values) {
        const info = await local.lstat(...values);
        return info?.type === 'symlink' ? { ...info, type: 'directory' } : info;
      } };
      const aliasResult = await registered(hiddenLinks, root).execute({ action: 'inventory', ...args, receipts: [] }, exec);
      assert.equal(aliasResult.entries.length, 2);
      assert.ok(aliasResult.scope.roots[0].reasons.includes('directory_alias_skipped'));
      assert.ok(!aliasResult.entries.some(entry => entry.packagePath.includes('Hidden')));
    });

    await t.test('root absence, wrong type and host denial remain explicit unknown without retries', async () => {
      for (const directory of [path.join(root, 'Missing'), receiptPath]) {
        const actual = await tool.execute({ action: 'inventory', project, roots: [{ directory, mountPath: '/Game' }] }, exec);
        assert.equal(actual.scope.roots[0].access, 'unknown');
        assert.equal(actual.entries.length, 0);
      }
      let calls = 0;
      const denied = registered({ ...fs, listDir: async () => { calls++; throw Object.assign(new Error('denied'), { code: 'FS_SANDBOX_DENIED' }); } }, root);
      const actual = await denied.execute({ action: 'inventory', project, roots: args.roots }, exec);
      assert.equal(calls, 1);
      assert.ok(actual.scope.roots[0].reasons.includes('FS_SANDBOX_DENIED'));
      assert.equal(actual.coverage.complete, false);
    });

    await t.test('non-file and non-text receipts preserve the valid receipt and candidates', async () => {
      const binaryReceipt = path.join(root, 'binary-receipt.json');
      await writeFile(binaryReceipt, Buffer.from([0, 255, 1]));
      for (const [unreadable, reason] of [[content, 'FS_NOT_REGULAR_FILE'], [binaryReceipt, 'FS_NOT_TEXT']]) {
        const actual = await tool.execute({ action: 'inventory', ...args, receipts: [{ ...args.receipts[0], receiptPath: unreadable, requestId: 'unreadable-receipt' }, ...args.receipts] }, exec);
        assert.equal(actual.entries.length, 2);
        assert.equal(actual.unmatchedReceipts[0].reason, reason);
        assert.equal(actual.entries.find(entry => entry.packagePath === '/Game/UI/A').readByView.length, 1);
      }
    });

    await t.test('exact entry budget leaves queued directories unvisited and explicit', async () => {
      const budgetRoot = path.join(root, 'Budget');
      await mkdir(path.join(budgetRoot, 'A'), { recursive: true });
      await mkdir(path.join(budgetRoot, 'B'));
      await writeFile(path.join(budgetRoot, 'X.uasset'), Buffer.from([0]));
      await writeFile(path.join(budgetRoot, 'Y.uasset'), Buffer.from([0]));
      const calls = [];
      const bounded = registered({ ...fs, listDir: async (target, signal) => {
        calls.push(local.processPath(target)); return local.listDir(target, signal);
      } }, root);
      const actual = await bounded.execute({ action: 'inventory', project, roots: [{ directory: budgetRoot, mountPath: '/Game' }], maxEntries: 4 }, exec);
      assert.deepEqual(calls, [budgetRoot]);
      assert.equal(actual.entries.length, 2);
      assert.equal(actual.coverage.truncated, true);
      assert.ok(actual.scope.roots[0].reasons.includes('maxEntries'));
    });

    await t.test('abort after listing prevents a partial result', async () => {
      const controller = new AbortController();
      const cancelled = registered({ ...fs, listDir: async (...values) => {
        const listing = await local.listDir(...values); controller.abort(); return listing;
      } }, root);
      await assert.rejects(cancelled.execute({ action: 'inventory', project, roots: args.roots }, { ...exec, signal: controller.signal }), { name: 'AbortError' });
    });
  } finally {
    await context.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
