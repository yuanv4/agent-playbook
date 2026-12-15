import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const historicalAnalysisPaths = ['graph-link-index', 'widget-tree-index', 'widget-event-index', 'widget-first-hop', 'widget-animation-index', 'blueprint-variable-index', 'blueprint-variable-diff', 'widget-tree-diff', 'data-asset-field-index', 'data-table-field-index', 'niagara-structure-index', 'material-parent-evidence', 'world-relationships', 'world-collision-index', 'world-collision-diff', 'world-render-diff', 'world-scene-visibility-diff', 'world-relative-transform-diff', 'world-dependencies', 'registry-consistency', 'registry-metadata-diff', 'impact-graph'];

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { buildRoot } from './fixtures/build-paths.mjs';
const name = 'dsh-playbook';
const manifestUrl = pathToFileURL(join(buildRoot, 'adapters/dsh/build/package.json'));
const resolve = createRequire(manifestUrl).resolve;
const load = async (id, options) => import(pathToFileURL(resolve(id)), options);
const independent = {
  'asset-inventory': 'inventoryAssets',
  'performance-evidence': 'analyzePerformanceEvidence',
};

test('package exposes unified reading and retains independent filesystem and edit APIs', async () => {
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  const patch = await readFile(pathToFileURL(resolve(`${name}/cordis.patch.yml`)), 'utf8');
  assert.match(patch, /- id: dsh-playbook\s+name: dsh-playbook\s*$/);
  const plugin = await load(name);
  assert.equal(typeof plugin.apply, 'function');
  assert.equal(plugin.Config, undefined);
  assert.equal(manifest.dsh.client, undefined);
  assert.equal(manifest.exports['./client'], undefined);
  assert.doesNotMatch(Object.keys({ ...manifest.devDependencies, ...manifest.peerDependencies }).join(' '), /react|dsh-client-|dsh-subagent|dsh-host-webserver/);
  const core = await load(`${name}/core`);
  assert.equal(typeof core.createUE427Service, 'function');
  assert.equal(typeof core.planRead, 'function');
  const { toolDefinitions } = await import('../adapters/dsh/core.js');
  assert.deepEqual(JSON.parse(JSON.stringify(core.toolDefinitions)), JSON.parse(JSON.stringify(toolDefinitions)));
  for (const [path, symbol] of Object.entries(independent)) {
    const module = await load(`${name}/${path}`);
    assert.equal(typeof module[symbol], 'function', `${path}: ${symbol}`);
  }
  for (const old of ['receipt-query', 'widget-query', 'widget-add-preview', 'blueprint-default-preview', 'blueprint-graph-preview', 'blueprint-link-preview', 'blueprint-edit-draft', ...historicalAnalysisPaths]) {
    await assert.rejects(load(`${name}/${old}`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
    assert.equal(Object.hasOwn(manifest.exports, `./${old}`), false);
  }
  assert.match(await readFile(pathToFileURL(resolve(`${name}/icon`)), 'utf8'), /<svg\b/);
  for (const locale of ['en', 'zh']) {
    const module = await load(`${name}/locale/${locale}.json`, { with: { type: 'json' } });
    assert.equal(module.default.meta.title, locale === 'zh' ? '个人工作手册' : 'Personal playbook');
    assert.match(module.default.meta.description, /UE4\.27/);
    assert.doesNotMatch(module.default.meta.description, /\/playbook\b|角色|\broles?\b/i);
  }
  await assert.rejects(load(`${name}/src/protocol.mjs`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
});
